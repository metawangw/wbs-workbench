/**
 * 安全堡垒（加密 Markdown 资料库）服务端实现 —— 全内嵌模式。
 *
 * 每个资料保存为 `<标题>.md`，文件本身即完整的自包含加密文档：
 *   - 文件头含 v / vid / fid / nonce / ord，以及 `sc: 1` + `env:`（加密信封副本：
 *     口令信封 + 可选恢复信封，分别用独立盐 + scrypt 派生 KEK 后以 AES-256-GCM
 *     包裹同一把随机 256 位 DEK）。
 *   - 正文为 AES-256-GCM 密文，AAD 绑定 vid + fid，所以重命名文件不影响解密。
 *   - 目录下不再保存 `.wbs-vault.json`：安全堡垒由目录内的加密 md 文件构成，解锁时
 *     用输入口令依次尝试文件内嵌的口令信封，解出对应 vid 的 DEK。
 *   - 旧版本的 `.wbs-vault.json` 在首次访问时自动迁移（把信封与顺序写入每个 md
 *     的文件头）并删除。
 */
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

export class VaultError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

const META_FILE = '.wbs-vault.json';
const BEGIN = '-----BEGIN WBS VAULT FILE-----';
const DATA_MARK = '-----VAULT DATA-----';
const END = '-----END WBS VAULT FILE-----';
const ENVELOPE_AAD_PREFIX = 'wbs-vault-envelope:v1:';
const NOTE_AAD_PREFIX = 'wbs-vault-note:v1:';

const SCRYPT_N = 32768;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const SCRYPT_DKLEN = 32;
const SCRYPT_MAXMEM = 160 * 1024 * 1024;
const SESSION_TTL_MS = 12 * 60 * 60 * 1000;
const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

interface KdfParams {
  alg: 'scrypt';
  N: number;
  r: number;
  p: number;
  dkLen: number;
  /** base64 */
  salt: string;
}

export interface Envelope {
  v: 1;
  kdf: KdfParams;
  /** base64 */
  nonce: string;
  /** base64 */
  tag: string;
  /** base64 */
  ct: string;
}

interface VaultEnv {
  password: Envelope;
  recovery?: Envelope;
}

/** 旧版目录元数据：仅用于读取并迁移历史 `.wbs-vault.json`。 */
interface VaultMeta {
  format: 'wbs-vault';
  version: 1;
  vaultId: string;
  createdAt: string;
  updatedAt: string;
  envelopes: VaultEnv;
  /** 资料显示顺序（fid 列表）；缺失时按文件名排序。 */
  order?: string[];
}

export interface VaultNoteSummary {
  id: string;
  title: string;
  fileName: string;
  /** 逻辑文件夹路径（相对安全堡垒目录，以 `/` 分隔）；位于根目录时为空字符串。 */
  folder: string;
  updatedAt: string;
  size: number;
}

interface ParsedVaultFile {
  vid: string;
  fid: string;
  nonce: string;
  data: string;
  env?: VaultEnv;
  /** 列表排序序号（全内嵌模式写入文件头，取代旧版 meta.order）。 */
  ord?: number;
}

interface VaultFileEntry {
  fileName: string;
  raw: string;
  parsed: ParsedVaultFile;
}

interface VaultGroup {
  vid: string;
  env: VaultEnv;
  files: VaultFileEntry[];
}

interface MatchedTarget {
  vid: string;
  dek: Buffer;
  env: VaultEnv;
  files?: VaultFileEntry[];
  pending?: PendingVault;
  meta?: VaultMeta;
}

interface Session {
  token: string;
  dir: string;
  /** 每个已解锁安全堡垒（vid）对应的 DEK。 */
  deks: Map<string, Buffer>;
  /** 新建资料默认归属的安全堡垒 vid。 */
  primaryVid: string;
  /**
   * 当前会话的口令（NFKC 规范化后，仅内存保存）。用于在同口令的新 vid 资料
   * 被拷回目录时自动解出对应 DEK；锁定或过期时清零。
   */
  secret: Buffer;
  /** 缓存各文件信封副本能否用当前口令解出 DEK（键：vid + 口令信封内容）。 */
  envChecks: Map<string, Buffer | null>;
  lastUsed: number;
}

/** 尚未落盘的新建安全堡垒：口令/恢复信封暂存于内存，写入第一份资料时随文件内嵌。 */
interface PendingVault {
  dir: string;
  vid: string;
  env: VaultEnv;
}

const sessions = new Map<string, Session>();
const pendingVaults = new Map<string, PendingVault>();
let failedAttempts: { count: number; until: number } = { count: 0, until: 0 };

function checkRateLimit(): void {
  if (failedAttempts.until > Date.now()) {
    throw new VaultError(429, '尝试次数过多，请稍后再试');
  }
  if (failedAttempts.until > 0 && failedAttempts.until <= Date.now()) {
    failedAttempts = { count: 0, until: 0 };
  }
}

function recordFailure(): void {
  failedAttempts.count += 1;
  if (failedAttempts.count >= 8) {
    failedAttempts = { count: 0, until: Date.now() + 60_000 };
  }
}

function clearFailures(): void {
  failedAttempts = { count: 0, until: 0 };
}

// ---------------------------------------------------------------------------
// 密码学工具
// ---------------------------------------------------------------------------

function scryptKey(secret: string, kdf: KdfParams): Buffer {
  return crypto.scryptSync(secret.normalize('NFKC'), Buffer.from(kdf.salt, 'base64'), kdf.dkLen, {
    N: kdf.N,
    r: kdf.r,
    p: kdf.p,
    maxmem: SCRYPT_MAXMEM,
  });
}

function unwrapEnvelope(env: unknown, secret: string, kind: 'password' | 'recovery'): Buffer {
  if (!isEnvelope(env)) throw new VaultError(400, '安全堡垒文件已损坏');
  try {
    const kek = scryptKey(secret.normalize('NFKC'), env.kdf);
    const decipher = crypto.createDecipheriv(
      'aes-256-gcm',
      kek,
      Buffer.from(env.nonce, 'base64'),
    );
    decipher.setAAD(Buffer.from(ENVELOPE_AAD_PREFIX + kind, 'utf8'));
    decipher.setAuthTag(Buffer.from(env.tag, 'base64'));
    return Buffer.concat([decipher.update(Buffer.from(env.ct, 'base64')), decipher.final()]);
  } catch {
    throw new VaultError(400, kind === 'password' ? '密码不正确' : '恢复密钥不正确');
  }
}

/**
 * 直接以「密钥即凭据」的方式包 DEK：secret 是用户口令或恢复密钥。
 * 内部先把 secret 规范化，再作为 scrypt 的输入；信封里已带盐。
 */
function wrapSecretDek(dek: Buffer, secret: string, kind: 'password' | 'recovery'): Envelope {
  const normalized = kind === 'recovery' ? recoveryToSecret(secret) : secret.normalize('NFKC');
  const salt = crypto.randomBytes(16);
  const kdf: KdfParams = {
    alg: 'scrypt',
    N: SCRYPT_N,
    r: SCRYPT_R,
    p: SCRYPT_P,
    dkLen: SCRYPT_DKLEN,
    salt: salt.toString('base64'),
  };
  const kek = scryptKey(normalized, kdf);
  const nonce = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', kek, nonce);
  cipher.setAAD(Buffer.from(ENVELOPE_AAD_PREFIX + kind, 'utf8'));
  const ct = Buffer.concat([cipher.update(dek), cipher.final()]);
  const tag = cipher.getAuthTag();
  return {
    v: 1,
    kdf,
    nonce: nonce.toString('base64'),
    tag: tag.toString('base64'),
    ct: ct.toString('base64'),
  };
}

function generateRecoveryKey(): string {
  const raw = crypto.randomBytes(32);
  const encoded = base32Encode(raw);
  return encoded.replace(/(.{4})/g, '$1-').replace(/-$/, '');
}

function base32Encode(buf: Buffer): string {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += BASE32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += BASE32[(value << (5 - bits)) & 31];
  return out;
}

function base32Decode(text: string): Buffer {
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const char of text) {
    const index = BASE32.indexOf(char);
    if (index < 0) throw new VaultError(400, '恢复密钥格式不正确');
    value = (value << 5) | index;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

function normalizeRecoveryKey(input: string): string {
  const cleaned = input.replace(/[\s-]+/g, '').toUpperCase();
  if (!/^[A-Z2-7]{52}$/.test(cleaned)) {
    throw new VaultError(400, '恢复密钥格式不正确（应为 13 组 4 位字符）');
  }
  return cleaned;
}

function recoveryToSecret(input: string): string {
  const normalized = normalizeRecoveryKey(input);
  // base32Decode 顺带校验字符集，保证与旧密钥格式一致。
  base32Decode(normalized);
  return normalized;
}

function isEnvelope(value: unknown): value is Envelope {
  if (!value || typeof value !== 'object') return false;
  const raw = value as Record<string, unknown>;
  const kdf = raw.kdf as Record<string, unknown> | undefined;
  return (
    raw.v === 1 &&
    typeof raw.nonce === 'string' &&
    typeof raw.tag === 'string' &&
    typeof raw.ct === 'string' &&
    !!kdf &&
    kdf.alg === 'scrypt' &&
    typeof kdf.salt === 'string' &&
    typeof kdf.N === 'number' &&
    typeof kdf.r === 'number' &&
    typeof kdf.p === 'number' &&
    typeof kdf.dkLen === 'number'
  );
}

function normalizeEnv(value: unknown): VaultEnv | null {
  if (!value || typeof value !== 'object') return null;
  const raw = value as { password?: unknown; recovery?: unknown };
  if (!isEnvelope(raw.password)) return null;
  return {
    password: raw.password,
    ...(isEnvelope(raw.recovery) ? { recovery: raw.recovery } : {}),
  };
}

// ---------------------------------------------------------------------------
// 文件格式
// ---------------------------------------------------------------------------

function noteAad(vid: string, fid: string): Buffer {
  return Buffer.from(`${NOTE_AAD_PREFIX}${vid}:${fid}`, 'utf8');
}

function encryptContent(
  dek: Buffer,
  vid: string,
  fid: string,
  plaintext: string,
): { nonce: string; data: string } {
  const nonce = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', dek, nonce);
  cipher.setAAD(noteAad(vid, fid));
  const ct = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return {
    nonce: nonce.toString('base64'),
    data: Buffer.concat([ct, tag]).toString('base64'),
  };
}

function decryptContent(dek: Buffer, file: ParsedVaultFile): string {
  try {
    const raw = Buffer.from(file.data, 'base64');
    if (raw.length < 16) throw new Error('short');
    const ct = raw.subarray(0, raw.length - 16);
    const tag = raw.subarray(raw.length - 16);
    const decipher = crypto.createDecipheriv(
      'aes-256-gcm',
      dek,
      Buffer.from(file.nonce, 'base64'),
    );
    decipher.setAAD(noteAad(file.vid, file.fid));
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ct), decipher.final()]).toString('utf8');
  } catch {
    throw new VaultError(400, '无法解密该资料（密码不匹配或文件已损坏）');
  }
}

function renderVaultFile(parts: ParsedVaultFile, opts?: { chunks?: boolean }): string {
  const lines = [BEGIN, 'v: 1', `vid: ${parts.vid}`, `fid: ${parts.fid}`, `nonce: ${parts.nonce}`];
  if (typeof parts.ord === 'number') lines.push(`ord: ${parts.ord}`);
  if (parts.env) {
    lines.push('sc: 1');
    lines.push(`env: ${Buffer.from(JSON.stringify(parts.env), 'utf8').toString('base64')}`);
  }
  lines.push(DATA_MARK);
  const body = opts?.chunks === false ? [parts.data] : (parts.data.match(/.{1,76}/g) ?? []);
  return [...lines, ...body, END, ''].join('\n');
}

function parseVaultFile(raw: string): ParsedVaultFile | null {
  const text = raw.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
  if (!text.startsWith(BEGIN + '\n')) return null;
  const endIndex = text.indexOf(END);
  if (endIndex < 0) return null;
  const block = text.slice(BEGIN.length + 1, endIndex);
  const dataIndex = block.indexOf(DATA_MARK);
  if (dataIndex < 0) return null;
  const headerText = block.slice(0, dataIndex);
  const data = block
    .slice(dataIndex + DATA_MARK.length)
    .split('\n')
    .map((line) => line.trim())
    .join('');
  const header = new Map<string, string>();
  for (const line of headerText.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const colon = trimmed.indexOf(':');
    if (colon < 0) continue;
    header.set(trimmed.slice(0, colon).trim(), trimmed.slice(colon + 1).trim());
  }
  const vid = header.get('vid') ?? '';
  const fid = header.get('fid') ?? '';
  const nonce = header.get('nonce') ?? '';
  if (!vid || !fid || !nonce || !data) return null;
  let env: VaultEnv | undefined;
  const envRaw = header.get('env');
  if (header.get('sc') === '1' && envRaw) {
    try {
      const decoded = JSON.parse(Buffer.from(envRaw, 'base64').toString('utf8')) as unknown;
      env = normalizeEnv(decoded) ?? undefined;
    } catch {
      env = undefined;
    }
  }
  const ordRaw = header.get('ord');
  const ord = ordRaw !== undefined && /^\d+$/.test(ordRaw) ? Number(ordRaw) : undefined;
  return {
    vid,
    fid,
    nonce,
    data,
    ...(env ? { env } : {}),
    ...(ord !== undefined ? { ord } : {}),
  };
}

// ---------------------------------------------------------------------------
// 目录 / 元数据（旧版元数据仅用于迁移）
// ---------------------------------------------------------------------------

export function metaFilePath(dir: string): string {
  return path.join(dir, META_FILE);
}

async function writeFileAtomic(target: string, content: string): Promise<void> {
  const temp = `${target}.${process.pid}.${Date.now()}.tmp`;
  await fs.writeFile(temp, content, 'utf8');
  let lastError: unknown = null;
  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      await fs.rename(temp, target);
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== 'EPERM' && code !== 'EACCES' && code !== 'EBUSY') {
        lastError = error;
        break;
      }
      lastError = error;
      // Windows 上安全软件/索引器可能短暂占用目标文件，退避重试。
      await new Promise((resolve) => setTimeout(resolve, 40 * (attempt + 1)));
    }
  }
  await fs.unlink(temp).catch(() => undefined);
  throw lastError;
}

async function readMeta(dir: string): Promise<VaultMeta | null> {
  let raw: string;
  try {
    raw = await fs.readFile(metaFilePath(dir), 'utf8');
  } catch {
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return null;
    const meta = parsed as Partial<VaultMeta>;
    if (meta.format !== 'wbs-vault' || meta.version !== 1) return null;
    if (typeof meta.vaultId !== 'string' || !meta.vaultId) return null;
    const envelopes = normalizeEnv(meta.envelopes);
    if (!envelopes) return null;
    const order = Array.isArray(meta.order)
      ? meta.order.filter((id): id is string => typeof id === 'string')
      : undefined;
    return {
      format: 'wbs-vault',
      version: 1,
      vaultId: meta.vaultId,
      createdAt: meta.createdAt ?? new Date().toISOString(),
      updatedAt: meta.updatedAt ?? new Date().toISOString(),
      envelopes,
      ...(order ? { order } : {}),
    };
  } catch {
    return null;
  }
}

async function writeMeta(dir: string, meta: VaultMeta): Promise<void> {
  meta.updatedAt = new Date().toISOString();
  await fs.mkdir(dir, { recursive: true });
  await writeFileAtomic(metaFilePath(dir), JSON.stringify(meta, null, 2) + '\n');
}

function sanitizeTitle(input: unknown): string {
  let value = String(input ?? '')
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\.+/, '')
    .replace(/[. ]+$/g, '')
    .slice(0, 80)
    .trim();
  if (!value) value = '未命名';
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(value)) value = `_${value}`;
  return value;
}

const MAX_FOLDER_DEPTH = 8;

function sanitizeFolderSegment(input: string): string {
  return input
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\.+/, '')
    .replace(/[. ]+$/g, '')
    .slice(0, 60)
    .trim();
}

/** 规范化文件夹路径：统一 `/` 分隔，逐段清洗非法字符与相对路径片段。 */
export function normalizeVaultFolder(input: unknown): string {
  const raw = String(input ?? '').replace(/\\/g, '/');
  const segments: string[] = [];
  for (const part of raw.split('/')) {
    const segment = sanitizeFolderSegment(part);
    if (!segment) continue;
    segments.push(segment);
    if (segments.length >= MAX_FOLDER_DEPTH) break;
  }
  return segments.join('/');
}

function folderOf(fileName: string): string {
  const index = fileName.lastIndexOf('/');
  return index >= 0 ? fileName.slice(0, index) : '';
}

function baseNameOf(fileName: string): string {
  const index = fileName.lastIndexOf('/');
  return index >= 0 ? fileName.slice(index + 1) : fileName;
}

/** 把已规范化的相对文件夹路径解析为绝对目录，避免越出安全堡垒目录。 */
function resolveFolderPath(dir: string, folder: string): string {
  if (!folder) return path.resolve(dir);
  const segments = folder.split('/');
  if (segments.some((segment) => !segment || segment === '.' || segment === '..')) {
    throw new VaultError(400, '文件夹路径不正确');
  }
  return path.join(path.resolve(dir), ...segments);
}

async function uniqueFileNameIn(
  absDir: string,
  title: string,
  ignoreName?: string,
): Promise<string> {
  let candidate = `${title}.md`;
  let index = 2;
  while (candidate !== ignoreName) {
    const exists = await fs
      .stat(path.join(absDir, candidate))
      .then(() => true)
      .catch(() => false);
    if (!exists) break;
    candidate = `${title} (${index}).md`;
    index += 1;
  }
  return candidate;
}

function titleFromFileName(fileName: string): string {
  return baseNameOf(fileName).replace(/\.md$/i, '');
}

const SKIP_VAULT_DIRS = new Set(['node_modules']);

// ---------------------------------------------------------------------------
// 扫描 / 迁移 / 分组
// ---------------------------------------------------------------------------

/** 递归扫描目录下所有可解析的安全堡垒格式 md（不要求带内嵌信封）。 */
async function scanParsedFiles(dir: string): Promise<VaultFileEntry[]> {
  const out: VaultFileEntry[] = [];
  const walk = async (absDir: string, prefix: string) => {
    let entries;
    try {
      entries = await fs.readdir(absDir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.name.startsWith('.') || SKIP_VAULT_DIRS.has(entry.name)) continue;
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      const abs = path.join(absDir, entry.name);
      if (entry.isDirectory()) {
        await walk(abs, rel);
        continue;
      }
      if (!entry.isFile()) continue;
      if (!entry.name.toLowerCase().endsWith('.md')) continue;
      let raw: string;
      try {
        raw = await fs.readFile(abs, 'utf8');
      } catch {
        continue;
      }
      const parsed = parseVaultFile(raw);
      if (!parsed) continue; // 非兼容文件：忽略
      out.push({ fileName: rel, raw, parsed });
    }
  };
  await walk(dir, '');
  out.sort((a, b) => a.fileName.localeCompare(b.fileName, 'zh-Hans-CN'));
  return out;
}

/** 安全堡垒目录下的全部可见文件夹（相对路径，`/` 分隔），包含尚未放入资料的文件夹。 */
export async function listVaultFolders(dir: string): Promise<string[]> {
  const out: string[] = [];
  const walk = async (absDir: string, prefix: string) => {
    let entries;
    try {
      entries = await fs.readdir(absDir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      if (entry.name.startsWith('.') || SKIP_VAULT_DIRS.has(entry.name)) continue;
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      out.push(rel);
      await walk(path.join(absDir, entry.name), rel);
    }
  };
  await walk(dir, '');
  out.sort((a, b) => a.localeCompare(b, 'zh-Hans-CN'));
  return out;
}

/** 递归清理已经空掉的目录（保留仍含其他文件的目录）。 */
async function pruneEmptyDirs(absDir: string): Promise<boolean> {
  let entries;
  try {
    entries = await fs.readdir(absDir, { withFileTypes: true });
  } catch {
    return false;
  }
  for (const entry of entries) {
    if (entry.isDirectory()) {
      await pruneEmptyDirs(path.join(absDir, entry.name));
    }
  }
  const remaining = await fs.readdir(absDir).catch(() => ['x']);
  if (remaining.length > 0) return false;
  await fs.rmdir(absDir).catch(() => undefined);
  return true;
}

/**
 * 旧版 `.wbs-vault.json` 自动迁移：把信封副本与排序写入同目录内属于该安全堡垒的
 * 每个 md 文件头，然后删除 `.wbs-vault.json`。
 * 若目录里没有任何资料文件，则保留旧元数据，直到创建第一份资料时再完成迁移。
 */
async function ensureMigrated(dir: string): Promise<void> {
  const meta = await readMeta(dir);
  if (!meta) return;
  const files = await scanParsedFiles(dir);
  if (files.length === 0) return;
  const order = meta.order ?? [];
  const orderIndex = new Map(order.map((id, i) => [id, i]));
  let migrated = 0;
  let cursor = order.length;
  for (const file of files) {
    const parsed = file.parsed;
    if (parsed.vid !== meta.vaultId) continue;
    const env: VaultEnv =
      parsed.env ?? {
        password: meta.envelopes.password,
        ...(meta.envelopes.recovery ? { recovery: meta.envelopes.recovery } : {}),
      };
    const ord = parsed.ord ?? orderIndex.get(parsed.fid) ?? cursor++;
    const next = renderVaultFile({ ...parsed, env, ord });
    if (next !== file.raw) {
      await writeFileAtomic(path.join(dir, file.fileName), next);
    }
    migrated += 1;
  }
  if (migrated > 0) {
    await fs.unlink(metaFilePath(dir)).catch(() => undefined);
  }
}

function compareEntries(a: VaultFileEntry, b: VaultFileEntry): number {
  const ao = a.parsed.ord;
  const bo = b.parsed.ord;
  if (ao !== undefined && bo !== undefined && ao !== bo) return ao - bo;
  if (ao !== undefined && bo === undefined) return -1;
  if (bo !== undefined && ao === undefined) return 1;
  return a.fileName.localeCompare(b.fileName, 'zh-Hans-CN');
}

/** 目录中的全内嵌资料文件（带内嵌信封，按 ord / 文件名排序）。 */
async function scanEmbeddedFiles(dir: string): Promise<VaultFileEntry[]> {
  await ensureMigrated(dir);
  const files = await scanParsedFiles(dir);
  const out: VaultFileEntry[] = [];
  for (const file of files) {
    const env = normalizeEnv(file.parsed.env);
    if (!env) continue;
    out.push({ fileName: file.fileName, raw: file.raw, parsed: { ...file.parsed, env } });
  }
  out.sort(compareEntries);
  return out;
}

function collectGroups(files: VaultFileEntry[]): VaultGroup[] {
  const groups = new Map<string, VaultGroup>();
  for (const file of files) {
    const env = file.parsed.env;
    if (!env) continue;
    const existing = groups.get(file.parsed.vid);
    if (existing) existing.files.push(file);
    else groups.set(file.parsed.vid, { vid: file.parsed.vid, env, files: [file] });
  }
  return [...groups.values()];
}

function countFids(files: VaultFileEntry[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const file of files) {
    counts.set(file.parsed.fid, (counts.get(file.parsed.fid) ?? 0) + 1);
  }
  return counts;
}

/**
 * 资料对外的唯一 ID：正常情况下就是文件头里的 fid；若目录里出现多份同 fid 的
 * 文件（例如拷贝了同一份加密 md），则用 `fid:文件名` 区分，避免侧边栏/接口串到同一份。
 */
function duplicateNoteId(fid: string, fileName: string): string {
  return `${fid}~${Buffer.from(fileName, 'utf8').toString('base64url')}`;
}

function noteIdFor(file: VaultFileEntry, counts: Map<string, number>): string {
  return (counts.get(file.parsed.fid) ?? 0) > 1
    ? duplicateNoteId(file.parsed.fid, file.fileName)
    : file.parsed.fid;
}

async function summarizeFiles(dir: string, files: VaultFileEntry[]): Promise<VaultNoteSummary[]> {
  const notes: VaultNoteSummary[] = [];
  const counts = countFids(files);
  for (const file of files) {
    const stat = await fs.stat(path.join(dir, file.fileName)).catch(() => null);
    notes.push({
      id: noteIdFor(file, counts),
      title: titleFromFileName(file.fileName),
      fileName: file.fileName,
      folder: folderOf(file.fileName),
      updatedAt: stat ? stat.mtime.toISOString() : new Date().toISOString(),
      size: stat ? stat.size : file.raw.length,
    });
  }
  return notes;
}

export async function listNotes(dir: string): Promise<VaultNoteSummary[]> {
  const files = await scanEmbeddedFiles(dir);
  return summarizeFiles(dir, files);
}

async function buildVaultTree(
  dir: string,
): Promise<{ notes: VaultNoteSummary[]; folders: string[] }> {
  const files = await scanEmbeddedFiles(dir);
  return {
    notes: await summarizeFiles(dir, files),
    folders: await listVaultFolders(dir),
  };
}

export { buildVaultTree };

/** 调整资料顺序：把顺序序号写入每个 md 文件头（ord），不改动密文内容。 */
export async function reorderNotes(
  dir: string,
  token: string | undefined,
  idsInput: unknown,
): Promise<VaultNoteSummary[]> {
  requireSession(token, dir);
  if (!Array.isArray(idsInput)) throw new VaultError(400, '排序参数不正确');
  const files = await scanEmbeddedFiles(dir);
  const counts = countFids(files);
  const byId = new Map<string, VaultFileEntry>();
  const currentOrder: string[] = [];
  for (const file of files) {
    const id = noteIdFor(file, counts);
    if (byId.has(id)) continue;
    byId.set(id, file);
    currentOrder.push(id);
  }
  const next: string[] = [];
  const seen = new Set<string>();
  for (const raw of idsInput) {
    if (typeof raw !== 'string' || !byId.has(raw) || seen.has(raw)) continue;
    seen.add(raw);
    next.push(raw);
  }
  for (const id of currentOrder) {
    if (!seen.has(id)) next.push(id);
  }
  for (let index = 0; index < next.length; index += 1) {
    const entry = byId.get(next[index]);
    if (!entry) continue;
    if (entry.parsed.ord === index) continue;
    const text = renderVaultFile({ ...entry.parsed, ord: index });
    await writeFileAtomic(path.join(dir, entry.fileName), text);
  }
  return listNotes(dir);
}

interface NoteEntry {
  file: VaultFileEntry;
  /** 对外唯一 ID（同 fid 重复时为 `fid:文件名`）。 */
  id: string;
  /** 该 fid 在目录中是否出现多份。 */
  duplicate: boolean;
}

async function findNoteEntry(dir: string, id: string): Promise<NoteEntry> {
  const files = await scanEmbeddedFiles(dir);
  const counts = countFids(files);
  const exact = files.find((file) => noteIdFor(file, counts) === id);
  if (exact) {
    return { file: exact, id: noteIdFor(exact, counts), duplicate: (counts.get(exact.parsed.fid) ?? 0) > 1 };
  }
  // 兼容旧调用/旧书签：只传 fid，命中第一份（fid 唯一时 id 与 fid 相同）。
  const legacy = files.find((file) => file.parsed.fid === id);
  if (legacy) {
    return { file: legacy, id: noteIdFor(legacy, counts), duplicate: (counts.get(legacy.parsed.fid) ?? 0) > 1 };
  }
  throw new VaultError(404, '资料不存在或已被删除');
}

/**
 * 用当前会话口令校验该文件自身的口令信封，并返回对应 DEK。
 * - 信封解不开：说明该文件由其他口令加密（例如混入目录的异口令/被复制的 md），返回 null。
 * - 信封能解开：即使 vid 不在会话缓存中也自动采用（兼容资料拷回后重建堡垒的场景）；
 *   若主堡垒只是刚重新设置、尚未落盘的 pending 堡垒，则切回该资料所属 vid。
 */
function resolveNoteDek(session: Session, file: VaultFileEntry): Buffer | null {
  const env = file.parsed.env;
  if (!env) return null;
  const vid = file.parsed.vid;
  const key = envCheckKey(vid, env);
  let dek: Buffer | null;
  if (session.envChecks.has(key)) {
    dek = session.envChecks.get(key) ?? null;
  } else {
    const secret = session.secret.toString('utf8');
    try {
      dek = secret ? unwrapEnvelope(env.password, secret, 'password') : null;
    } catch {
      dek = null;
    }
    session.envChecks.set(key, dek);
  }
  if (!dek) return null;
  if (!session.deks.has(vid)) {
    session.deks.set(vid, dek);
    const pending = pendingFor(session.dir);
    if (pending && pending.vid === session.primaryVid && pending.vid !== vid) {
      clearPending(session.dir);
      session.deks.delete(pending.vid);
      session.primaryVid = vid;
    }
  }
  return dek;
}

async function findNoteByFileName(dir: string, fileName: string): Promise<VaultFileEntry> {
  const files = await scanEmbeddedFiles(dir);
  const hit = files.find((file) => file.fileName === fileName);
  if (!hit) throw new VaultError(404, '资料不存在或已被删除');
  return hit;
}

// ---------------------------------------------------------------------------
// 未落盘安全堡垒 / 会话
// ---------------------------------------------------------------------------

function pendingFor(dir: string): PendingVault | undefined {
  return pendingVaults.get(path.resolve(dir));
}

function setPending(dir: string, vid: string, env: VaultEnv): void {
  const resolved = path.resolve(dir);
  pendingVaults.set(resolved, { dir: resolved, vid, env });
}

function clearPending(dir: string): void {
  pendingVaults.delete(path.resolve(dir));
}

/** 清除会话并把内存中的口令缓冲区清零。 */
function destroySession(token: string): void {
  const session = sessions.get(token);
  if (!session) return;
  try {
    session.secret.fill(0);
  } catch {
    /* ignore */
  }
  sessions.delete(token);
}

function sweepSessions(): void {
  const now = Date.now();
  for (const [token, session] of sessions) {
    if (now - session.lastUsed > SESSION_TTL_MS) destroySession(token);
  }
}

function createSession(
  dir: string,
  deks: Map<string, Buffer>,
  primaryVid: string,
  password: string,
  envChecks?: Map<string, Buffer | null>,
): string {
  sweepSessions();
  const token = crypto.randomBytes(32).toString('base64url');
  sessions.set(token, {
    token,
    dir: path.resolve(dir),
    deks: new Map(deks),
    primaryVid,
    secret: Buffer.from(password.normalize('NFKC'), 'utf8'),
    envChecks: new Map(envChecks ?? []),
    lastUsed: Date.now(),
  });
  return token;
}

function envCheckKey(vid: string, env: VaultEnv): string {
  return `${vid}:${JSON.stringify(env.password)}`;
}

function findSession(token: string | undefined, dir: string): Session | null {
  if (!token) return null;
  sweepSessions();
  const session = sessions.get(token);
  if (!session) return null;
  if (session.dir !== path.resolve(dir)) return null;
  session.lastUsed = Date.now();
  return session;
}

function requireSession(token: string | undefined, dir: string): Session {
  const session = findSession(token, dir);
  if (!session) throw new VaultError(401, '安全堡垒已锁定，请重新输入密码');
  return session;
}

export function dropSession(token: string | undefined): void {
  if (token) destroySession(token);
}

function dropDirSessions(dir: string): void {
  const resolved = path.resolve(dir);
  for (const [token, session] of sessions) {
    if (session.dir === resolved) destroySession(token);
  }
}

export function clearVaultSessions(): void {
  for (const token of [...sessions.keys()]) destroySession(token);
}

/** 仅校验当前会话是否仍处于解锁状态（不读取任何资料内容）。 */
export async function assertVaultUnlocked(
  dir: string,
  token: string | undefined,
): Promise<void> {
  const session = findSession(token, dir);
  if (!session) throw new VaultError(401, '安全堡垒已锁定，请重新输入密码');
}

function isDirUnlocked(token: string | undefined, dir: string): boolean {
  return findSession(token, dir) !== null;
}

async function dirHasVault(dir: string): Promise<boolean> {
  if (pendingFor(dir)) return true;
  if (await readMeta(dir)) return true;
  const files = await scanParsedFiles(dir);
  return files.some((file) => normalizeEnv(file.parsed.env) !== null);
}

export async function vaultExists(dir: string): Promise<boolean> {
  return dirHasVault(dir);
}

// ---------------------------------------------------------------------------
// 对外业务操作
// ---------------------------------------------------------------------------

export interface VaultPublicState {
  dir: string;
  initialized: boolean;
  unlocked: boolean;
  recoveryEnabled: boolean;
  notes: VaultNoteSummary[];
  folders: string[];
  hasDirSetting: boolean;
}

export async function getPublicState(
  dir: string,
  token?: string,
): Promise<VaultPublicState> {
  const files = await scanEmbeddedFiles(dir);
  const meta = await readMeta(dir);
  const pending = pendingFor(dir);
  const initialized = files.length > 0 || !!pending || !!meta;
  if (!initialized) {
    return {
      dir,
      initialized: false,
      unlocked: false,
      recoveryEnabled: false,
      notes: [],
      folders: await listVaultFolders(dir),
      hasDirSetting: false,
    };
  }
  const groups = collectGroups(files);
  let recoveryEnabled = false;
  if (groups.length > 0) recoveryEnabled = !!groups[0].env.recovery;
  else if (pending) recoveryEnabled = !!pending.env.recovery;
  else if (meta) recoveryEnabled = !!meta.envelopes.recovery;
  return {
    dir,
    initialized: true,
    unlocked: isDirUnlocked(token, dir),
    recoveryEnabled,
    notes: await summarizeFiles(dir, files),
    folders: await listVaultFolders(dir),
    hasDirSetting: false,
  };
}

export async function setupVault(
  dir: string,
  password: string,
  enableRecovery: boolean,
): Promise<{ token: string; recoveryKey?: string }> {
  if (!password || !password.trim()) throw new VaultError(400, '密码不能为空');
  await fs.mkdir(dir, { recursive: true });
  if (await dirHasVault(dir)) throw new VaultError(409, '该目录已存在安全堡垒');
  const dek = crypto.randomBytes(32);
  const vid = crypto.randomUUID();
  const env: VaultEnv = { password: wrapSecretDek(dek, password, 'password') };
  let recoveryKey: string | undefined;
  if (enableRecovery) {
    recoveryKey = generateRecoveryKey();
    env.recovery = wrapSecretDek(dek, recoveryKey, 'recovery');
  }
  setPending(dir, vid, env);
  dropDirSessions(dir);
  const envChecks = new Map<string, Buffer | null>([[envCheckKey(vid, env), dek]]);
  const token = createSession(dir, new Map([[vid, dek]]), vid, password, envChecks);
  return { token, ...(recoveryKey ? { recoveryKey } : {}) };
}

export async function unlockVault(
  dir: string,
  password: string,
  existingToken?: string,
): Promise<{ token: string }> {
  checkRateLimit();
  const files = await scanEmbeddedFiles(dir);
  const candidates: Array<{ vid: string; env: VaultEnv }> = [];
  const seen = new Set<string>();
  // 按文件逐个取口令信封：同一 vid 下若混有异口令副本（同 fid 的重复资料），
  // 不会因为该副本排在前面而只尝试它的信封导致整个堡垒无法解锁。
  for (const file of files) {
    const env = file.parsed.env;
    if (!env) continue;
    const key = envCheckKey(file.parsed.vid, env);
    if (seen.has(key)) continue;
    seen.add(key);
    candidates.push({ vid: file.parsed.vid, env });
  }
  const pending = pendingFor(dir);
  if (pending && !seen.has(envCheckKey(pending.vid, pending.env))) {
    seen.add(envCheckKey(pending.vid, pending.env));
    candidates.push({ vid: pending.vid, env: pending.env });
  }
  if (files.length === 0) {
    const meta = await readMeta(dir);
    if (meta && !seen.has(envCheckKey(meta.vaultId, meta.envelopes))) {
      candidates.push({ vid: meta.vaultId, env: meta.envelopes });
    }
  }
  if (candidates.length === 0) throw new VaultError(404, '安全堡垒尚未创建');

  const deks = new Map<string, Buffer>();
  const envChecks = new Map<string, Buffer | null>();
  let primaryVid: string | null = null;
  for (const candidate of candidates) {
    try {
      const dek = unwrapEnvelope(candidate.env.password, password, 'password');
      deks.set(candidate.vid, dek);
      envChecks.set(envCheckKey(candidate.vid, candidate.env), dek);
      if (!primaryVid) primaryVid = candidate.vid;
    } catch {
      /* 尝试下一个安全堡垒信封 */
    }
  }
  if (!primaryVid) {
    recordFailure();
    throw new VaultError(400, '密码不正确');
  }
  clearFailures();
  if (existingToken) destroySession(existingToken);
  const token = createSession(dir, deks, primaryVid, password, envChecks);
  return { token };
}

export async function lockVault(token: string | undefined): Promise<void> {
  dropSession(token);
}

/**
 * 校验口令并返回匹配的安全堡垒目标（可能命中目录内多个 vid，例如同口令的多个安全堡垒）。
 * 仅使用内嵌信封（或尚未落盘的 pending / 旧元数据）。
 */
async function verifyPasswordTargets(dir: string, password: string): Promise<MatchedTarget[]> {
  checkRateLimit();
  const files = await scanEmbeddedFiles(dir);
  const matches: MatchedTarget[] = [];
  for (const group of collectGroups(files)) {
    try {
      const dek = unwrapEnvelope(group.env.password, password, 'password');
      matches.push({ vid: group.vid, dek, env: group.env, files: group.files });
    } catch {
      /* 不匹配 */
    }
  }
  const pending = pendingFor(dir);
  if (pending && !matches.some((item) => item.vid === pending.vid)) {
    try {
      const dek = unwrapEnvelope(pending.env.password, password, 'password');
      matches.push({ vid: pending.vid, dek, env: pending.env, pending });
    } catch {
      /* 不匹配 */
    }
  }
  if (matches.length === 0 && files.length === 0) {
    const meta = await readMeta(dir);
    if (meta) {
      try {
        const dek = unwrapEnvelope(meta.envelopes.password, password, 'password');
        matches.push({ vid: meta.vaultId, dek, env: meta.envelopes, meta });
      } catch {
        /* 不匹配 */
      }
    }
  }
  if (matches.length === 0) {
    recordFailure();
    throw new VaultError(400, '密码不正确');
  }
  clearFailures();
  return matches;
}

async function applyTargetEnv(
  dir: string,
  target: MatchedTarget,
  env: VaultEnv,
): Promise<void> {
  if (target.files && target.files.length > 0) {
    for (const file of target.files) {
      const text = renderVaultFile({ ...file.parsed, env });
      await writeFileAtomic(path.join(dir, file.fileName), text);
    }
    return;
  }
  if (target.pending) {
    setPending(dir, target.pending.vid, env);
    target.pending.env = env;
    return;
  }
  if (target.meta) {
    target.meta.envelopes = {
      password: env.password,
      ...(env.recovery ? { recovery: env.recovery } : {}),
    };
    await writeMeta(dir, target.meta);
  }
}

export async function changePassword(
  dir: string,
  _token: string | undefined,
  currentPassword: string,
  newPassword: string,
): Promise<void> {
  if (!newPassword || !newPassword.trim()) throw new VaultError(400, '新密码不能为空');
  const targets = await verifyPasswordTargets(dir, currentPassword);
  const resolved = path.resolve(dir);
  for (const target of targets) {
    const env: VaultEnv = {
      password: wrapSecretDek(target.dek, newPassword, 'password'),
      ...(target.env.recovery ? { recovery: target.env.recovery } : {}),
    };
    await applyTargetEnv(dir, target, env);
    for (const session of sessions.values()) {
      if (session.dir !== resolved) continue;
      const previous = session.secret;
      session.secret = Buffer.from(newPassword.normalize('NFKC'), 'utf8');
      previous.fill(0);
      session.envChecks.clear();
      session.envChecks.set(envCheckKey(target.vid, env), target.dek);
    }
  }
}

export async function enableRecovery(
  dir: string,
  _token: string | undefined,
  password: string,
): Promise<{ recoveryKey: string }> {
  const targets = await verifyPasswordTargets(dir, password);
  const target = targets[0];
  if (target.env.recovery) throw new VaultError(409, '恢复密钥已启用，如需更换请使用重新生成');
  const recoveryKey = generateRecoveryKey();
  const env: VaultEnv = {
    password: target.env.password,
    recovery: wrapSecretDek(target.dek, recoveryKey, 'recovery'),
  };
  await applyTargetEnv(dir, target, env);
  return { recoveryKey };
}

export async function regenerateRecovery(
  dir: string,
  _token: string | undefined,
  password: string,
): Promise<{ recoveryKey: string }> {
  const targets = await verifyPasswordTargets(dir, password);
  const target = targets[0];
  const recoveryKey = generateRecoveryKey();
  const env: VaultEnv = {
    password: target.env.password,
    recovery: wrapSecretDek(target.dek, recoveryKey, 'recovery'),
  };
  await applyTargetEnv(dir, target, env);
  return { recoveryKey };
}

export async function disableRecovery(
  dir: string,
  _token: string | undefined,
  password: string,
): Promise<void> {
  const targets = await verifyPasswordTargets(dir, password);
  const target = targets[0];
  if (!target.env.recovery) throw new VaultError(400, '尚未启用恢复密钥');
  await applyTargetEnv(dir, target, { password: target.env.password });
}

/**
 * 用恢复密钥重置密码：轮换 DEK → 重加密该安全堡垒全部资料 → 更新内嵌信封；
 * 同时生成并返回新的恢复密钥（旧的随即失效）。
 */
export async function resetWithRecovery(
  dir: string,
  recoveryKeyInput: string,
  newPassword: string,
): Promise<{ token: string; recoveryKey?: string }> {
  if (!newPassword || !newPassword.trim()) throw new VaultError(400, '新密码不能为空');
  checkRateLimit();
  const recoveryKey = recoveryToSecret(recoveryKeyInput);
  const files = await scanEmbeddedFiles(dir);
  let sawRecovery = false;
  let target: MatchedTarget | null = null;

  for (const group of collectGroups(files)) {
    if (!group.env.recovery) continue;
    sawRecovery = true;
    try {
      const dek = unwrapEnvelope(group.env.recovery, recoveryKey, 'recovery');
      target = { vid: group.vid, dek, env: group.env, files: group.files };
      break;
    } catch {
      /* 尝试下一个 */
    }
  }
  if (!target) {
    const pending = pendingFor(dir);
    if (pending?.env.recovery) {
      sawRecovery = true;
      try {
        const dek = unwrapEnvelope(pending.env.recovery, recoveryKey, 'recovery');
        target = { vid: pending.vid, dek, env: pending.env, pending };
      } catch {
        /* 不匹配 */
      }
    }
  }
  if (!target && files.length === 0) {
    const meta = await readMeta(dir);
    if (meta?.envelopes.recovery) {
      sawRecovery = true;
      try {
        const dek = unwrapEnvelope(meta.envelopes.recovery, recoveryKey, 'recovery');
        target = { vid: meta.vaultId, dek, env: meta.envelopes, meta };
      } catch {
        /* 不匹配 */
      }
    }
  }
  if (!target) {
    if (!sawRecovery) throw new VaultError(400, '未启用恢复密钥，无法重置');
    recordFailure();
    throw new VaultError(400, '恢复密钥不正确');
  }
  clearFailures();

  const vid = target.vid;
  const plaintexts: Array<{ file: VaultFileEntry; content: string }> = [];
  if (target.files) {
    for (const file of target.files) {
      plaintexts.push({ file, content: decryptContent(target.dek, file.parsed) });
    }
  }
  const newDek = crypto.randomBytes(32);
  const newRecoveryKey = generateRecoveryKey();
  const newEnv: VaultEnv = {
    password: wrapSecretDek(newDek, newPassword, 'password'),
    recovery: wrapSecretDek(newDek, newRecoveryKey, 'recovery'),
  };
  for (const item of plaintexts) {
    const encrypted = encryptContent(newDek, vid, item.file.parsed.fid, item.content);
    const text = renderVaultFile({
      vid,
      fid: item.file.parsed.fid,
      nonce: encrypted.nonce,
      data: encrypted.data,
      env: newEnv,
      ...(typeof item.file.parsed.ord === 'number' ? { ord: item.file.parsed.ord } : {}),
    });
    await writeFileAtomic(path.join(dir, item.file.fileName), text);
  }
  if (target.pending) {
    setPending(dir, vid, newEnv);
    target.pending.env = newEnv;
  }
  if (target.meta) {
    target.meta.envelopes = { password: newEnv.password, recovery: newEnv.recovery };
    await writeMeta(dir, target.meta);
  }
  dropDirSessions(dir);
  const envChecks = new Map<string, Buffer | null>([[envCheckKey(vid, newEnv), newDek]]);
  const token = createSession(dir, new Map([[vid, newDek]]), vid, newPassword, envChecks);
  return { token, recoveryKey: newRecoveryKey };
}

export async function getNote(
  dir: string,
  token: string | undefined,
  fid: string,
): Promise<{ id: string; title: string; content: string; updatedAt: string }> {
  const session = requireSession(token, dir);
  const entry = await findNoteEntry(dir, fid);
  const dek = resolveNoteDek(session, entry.file);
  if (!dek) {
    throw new VaultError(400, '该资料由其他口令加密，无法用当前口令打开');
  }
  const stat = await fs.stat(path.join(dir, entry.file.fileName)).catch(() => null);
  return {
    id: entry.id,
    title: titleFromFileName(entry.file.fileName),
    content: decryptContent(dek, entry.file.parsed),
    updatedAt: stat ? stat.mtime.toISOString() : new Date().toISOString(),
  };
}

export async function createNote(
  dir: string,
  token: string | undefined,
  titleInput: unknown,
  content: string,
  folderInput?: unknown,
): Promise<VaultNoteSummary> {
  const session = requireSession(token, dir);
  const files = await scanEmbeddedFiles(dir);
  const vid = session.primaryVid;
  const dek = session.deks.get(vid);
  let env: VaultEnv | undefined;
  const source = files.find((file) => file.parsed.vid === vid);
  if (source) env = source.parsed.env;
  if (!env) {
    const pending = pendingFor(dir);
    if (pending && pending.vid === vid) env = pending.env;
  }
  if (!env) {
    const meta = await readMeta(dir);
    if (meta && meta.vaultId === vid) env = meta.envelopes;
  }
  if (!dek || !env) {
    throw new VaultError(401, '安全堡垒已锁定，请重新输入密码');
  }

  const title = sanitizeTitle(titleInput);
  const folder = normalizeVaultFolder(folderInput);
  const absFolder = resolveFolderPath(dir, folder);
  await fs.mkdir(absFolder, { recursive: true });
  const baseName = await uniqueFileNameIn(absFolder, title);
  const fileName = folder ? `${folder}/${baseName}` : baseName;
  const fid = crypto.randomUUID();
  const encrypted = encryptContent(dek, vid, fid, content ?? '');
  const ordinals = files.map((file) => file.parsed.ord).filter((v): v is number => typeof v === 'number');
  const ord = ordinals.length === 0 ? files.length : Math.max(...ordinals) + 1;
  const text = renderVaultFile({
    vid,
    fid,
    nonce: encrypted.nonce,
    data: encrypted.data,
    env,
    ord,
  });
  await writeFileAtomic(path.join(absFolder, baseName), text);
  clearPending(dir);
  if (await readMeta(dir)) {
    await fs.unlink(metaFilePath(dir)).catch(() => undefined);
  }
  const stat = await fs.stat(path.join(absFolder, baseName));
  return {
    id: fid,
    title: titleFromFileName(baseName),
    fileName,
    folder,
    updatedAt: stat.mtime.toISOString(),
    size: stat.size,
  };
}

export async function updateNote(
  dir: string,
  token: string | undefined,
  fid: string,
  content: string,
): Promise<{ updatedAt: string }> {
  const session = requireSession(token, dir);
  const entry = await findNoteEntry(dir, fid);
  const hit = entry.file;
  const dek = resolveNoteDek(session, hit);
  if (!dek) {
    throw new VaultError(400, '该资料由其他口令加密，无法用当前口令保存');
  }
  const fileFid = hit.parsed.fid;
  const encrypted = encryptContent(dek, hit.parsed.vid, fileFid, content ?? '');
  const text = renderVaultFile({
    vid: hit.parsed.vid,
    fid: fileFid,
    nonce: encrypted.nonce,
    data: encrypted.data,
    env: hit.parsed.env,
    ...(typeof hit.parsed.ord === 'number' ? { ord: hit.parsed.ord } : {}),
  });
  await writeFileAtomic(path.join(dir, hit.fileName), text);
  const stat = await fs.stat(path.join(dir, hit.fileName));
  return { updatedAt: stat.mtime.toISOString() };
}

export async function renameNote(
  dir: string,
  token: string | undefined,
  fid: string,
  titleInput: unknown,
): Promise<VaultNoteSummary> {
  requireSession(token, dir);
  const entry = await findNoteEntry(dir, fid);
  const hit = entry.file;
  const title = sanitizeTitle(titleInput);
  const folder = folderOf(hit.fileName);
  const currentBase = baseNameOf(hit.fileName);
  const absFolder = resolveFolderPath(dir, folder);
  const targetBase = await uniqueFileNameIn(absFolder, title, currentBase);
  if (targetBase !== currentBase) {
    await fs.rename(path.join(absFolder, currentBase), path.join(absFolder, targetBase));
  }
  const target = folder ? `${folder}/${targetBase}` : targetBase;
  const stat = await fs.stat(path.join(dir, ...target.split('/')));
  return {
    id: entry.duplicate ? duplicateNoteId(hit.parsed.fid, target) : hit.parsed.fid,
    title: titleFromFileName(targetBase),
    fileName: target,
    folder,
    updatedAt: stat.mtime.toISOString(),
    size: stat.size,
  };
}

/** 把资料移动到目标文件夹（不动内容与排序号），同名时自动追加序号。 */
export async function moveNote(
  dir: string,
  token: string | undefined,
  fid: string,
  folderInput: unknown,
): Promise<VaultNoteSummary> {
  requireSession(token, dir);
  const entry = await findNoteEntry(dir, fid);
  const hit = entry.file;
  const folder = normalizeVaultFolder(folderInput);
  const currentFolder = folderOf(hit.fileName);
  const currentBase = baseNameOf(hit.fileName);
  const absTargetDir = resolveFolderPath(dir, folder);
  if (folder === currentFolder) {
    const stat = await fs.stat(path.join(dir, ...hit.fileName.split('/')));
    return {
      id: entry.id,
      title: titleFromFileName(currentBase),
      fileName: hit.fileName,
      folder: currentFolder,
      updatedAt: stat.mtime.toISOString(),
      size: stat.size,
    };
  }
  await fs.mkdir(absTargetDir, { recursive: true });
  const targetBase = await uniqueFileNameIn(absTargetDir, titleFromFileName(currentBase));
  const targetRel = folder ? `${folder}/${targetBase}` : targetBase;
  await fs.rename(path.join(dir, ...hit.fileName.split('/')), path.join(absTargetDir, targetBase));
  // 顺手清理被搬空的旧文件夹（仅删除空目录，不动其他文件）。
  if (currentFolder) {
    await pruneEmptyDirs(resolveFolderPath(dir, currentFolder));
  }
  const stat = await fs.stat(path.join(absTargetDir, targetBase));
  return {
    id: entry.duplicate ? duplicateNoteId(hit.parsed.fid, targetRel) : hit.parsed.fid,
    title: titleFromFileName(targetBase),
    fileName: targetRel,
    folder,
    updatedAt: stat.mtime.toISOString(),
    size: stat.size,
  };
}

export async function createVaultFolder(
  dir: string,
  token: string | undefined,
  folderInput: unknown,
): Promise<string[]> {
  requireSession(token, dir);
  const folder = normalizeVaultFolder(folderInput);
  if (!folder) throw new VaultError(400, '请输入文件夹名称');
  await fs.mkdir(resolveFolderPath(dir, folder), { recursive: true });
  return listVaultFolders(dir);
}

export async function renameVaultFolder(
  dir: string,
  token: string | undefined,
  folderInput: unknown,
  nameInput: unknown,
): Promise<string[]> {
  requireSession(token, dir);
  const folder = normalizeVaultFolder(folderInput);
  if (!folder) throw new VaultError(400, '文件夹不存在');
  const rawName = String(nameInput ?? '').trim();
  if (/[\\/]/.test(rawName)) {
    throw new VaultError(400, '文件夹名称不能包含路径分隔符');
  }
  const name = sanitizeFolderSegment(rawName);
  if (!name) throw new VaultError(400, '请输入文件夹名称');
  const parent = folderOf(folder);
  const next = parent ? `${parent}/${name}` : name;
  if (next === folder) return listVaultFolders(dir);
  const absOld = resolveFolderPath(dir, folder);
  const absNew = resolveFolderPath(dir, next);
  const stat = await fs.stat(absOld).catch(() => null);
  if (!stat || !stat.isDirectory()) throw new VaultError(404, '文件夹不存在');
  const exists = await fs
    .stat(absNew)
    .then(() => true)
    .catch(() => false);
  if (exists) throw new VaultError(409, `同级已存在文件夹「${name}」`);
  await fs.mkdir(path.dirname(absNew), { recursive: true });
  await fs.rename(absOld, absNew);
  return listVaultFolders(dir);
}

/** 删除文件夹但不删除资料：其中的资料（含子文件夹）整体上移一级，空目录随之清理。 */
export async function deleteVaultFolder(
  dir: string,
  token: string | undefined,
  folderInput: unknown,
): Promise<void> {
  requireSession(token, dir);
  const folder = normalizeVaultFolder(folderInput);
  if (!folder) throw new VaultError(400, '文件夹不存在');
  const absFolder = resolveFolderPath(dir, folder);
  const stat = await fs.stat(absFolder).catch(() => null);
  if (!stat || !stat.isDirectory()) throw new VaultError(404, '文件夹不存在');
  const files = await scanEmbeddedFiles(dir);
  const parent = folderOf(folder);
  const nested = files.filter((file) => file.fileName.startsWith(`${folder}/`));
  for (const file of nested) {
    const rest = file.fileName.slice(folder.length + 1);
    const slash = rest.lastIndexOf('/');
    const subDir = slash >= 0 ? rest.slice(0, slash) : '';
    const base = slash >= 0 ? rest.slice(slash + 1) : rest;
    const targetFolder = [parent, subDir].filter(Boolean).join('/');
    const absTargetDir = resolveFolderPath(dir, targetFolder);
    await fs.mkdir(absTargetDir, { recursive: true });
    const targetBase = await uniqueFileNameIn(absTargetDir, titleFromFileName(base));
    if (targetFolder !== folderOf(file.fileName) || targetBase !== base) {
      await fs.rename(
        path.join(dir, ...file.fileName.split('/')),
        path.join(absTargetDir, targetBase),
      );
    }
  }
  await pruneEmptyDirs(absFolder);
}

export async function deleteNote(
  dir: string,
  token: string | undefined,
  fid: string,
): Promise<void> {
  requireSession(token, dir);
  const entry = await findNoteEntry(dir, fid);
  await fs.unlink(path.join(dir, entry.file.fileName));
}

/** 导出自包含 md：全内嵌模式下文件本身即自包含，直接返回原文件内容。 */
export async function exportSelfContained(
  dir: string,
  token: string | undefined,
  fid: string,
): Promise<{ fileName: string; content: string }> {
  requireSession(token, dir);
  const entry = await findNoteEntry(dir, fid);
  return { fileName: entry.file.fileName, content: entry.file.raw };
}

/** 解密一个自包含单文件（口令或恢复密钥均可尝试）。 */
export async function decryptSelfContained(
  content: string,
  secret: string,
): Promise<{ title: string; content: string; vid: string; fid: string }> {
  const parsed = parseVaultFile(content);
  if (!parsed || !parsed.env || !parsed.env.password) {
    throw new VaultError(400, '不是有效的自包含安全堡垒文件');
  }
  checkRateLimit();
  const attempts: Array<{ env: Envelope | undefined; kind: 'password' | 'recovery' }> = [
    { env: parsed.env.password, kind: 'password' },
    { env: parsed.env.recovery, kind: 'recovery' },
  ];
  let dek: Buffer | null = null;
  let lastError: unknown;
  for (const attempt of attempts) {
    if (!attempt.env) continue;
    let candidate = secret;
    try {
      if (attempt.kind === 'recovery') candidate = recoveryToSecret(secret);
    } catch (error) {
      lastError = error;
      continue;
    }
    try {
      dek = unwrapEnvelope(attempt.env, candidate, attempt.kind);
      break;
    } catch (error) {
      lastError = error;
    }
  }
  if (!dek) {
    recordFailure();
    throw lastError instanceof VaultError ? lastError : new VaultError(400, '口令或恢复密钥不正确');
  }
  clearFailures();
  const text = decryptContent(dek, parsed);
  return { title: '', content: text, vid: parsed.vid, fid: parsed.fid };
}

export async function importSelfContained(
  dir: string,
  token: string | undefined,
  input: { fileName?: string; content: string; secret: string },
): Promise<VaultNoteSummary> {
  requireSession(token, dir);
  const decrypted = await decryptSelfContained(input.content, input.secret);
  const baseTitle = input.fileName
    ? titleFromFileName(path.basename(input.fileName))
    : '导入的资料';
  return createNote(dir, token, baseTitle, decrypted.content);
}

// ---------------------------------------------------------------------------
// 目录迁移 / 检查
// ---------------------------------------------------------------------------

/**
 * 把当前安全堡垒（所有内嵌加密 md）迁移到目标目录。
 * 目标目录已有安全堡垒或同名文件时抛出 409，避免覆盖用户数据。
 */
export async function migrateVault(fromDir: string, toDir: string): Promise<number> {
  const files = await scanEmbeddedFiles(fromDir);
  const meta = await readMeta(fromDir);
  const pending = pendingFor(fromDir);
  if (files.length === 0 && !meta && !pending) {
    throw new VaultError(404, '当前目录没有可迁移的安全堡垒');
  }
  if (path.resolve(fromDir) === path.resolve(toDir)) return 0;
  await fs.mkdir(toDir, { recursive: true });
  if (await dirHasVault(toDir)) {
    throw new VaultError(409, '目标目录已存在安全堡垒，不能迁移覆盖');
  }
  // 先保留空文件夹（若存在其他非安全堡垒文件则不会移动/删除它们）。
  const folders = await listVaultFolders(fromDir);
  const moving = [...(meta ? [META_FILE] : []), ...files.map((file) => file.fileName)];
  for (const name of moving) {
    const exists = await fs
      .stat(path.join(toDir, name))
      .then(() => true)
      .catch(() => false);
    if (exists) throw new VaultError(409, `目标目录已存在同名文件：${name}`);
  }
  for (const folder of [...folders].sort((a, b) => a.length - b.length)) {
    await fs.mkdir(resolveFolderPath(toDir, folder), { recursive: true });
  }
  for (const name of moving) {
    const source = path.join(fromDir, name);
    const target = path.join(toDir, name);
    await fs.mkdir(path.dirname(target), { recursive: true });
    try {
      await fs.rename(source, target);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EXDEV') throw error;
      await fs.copyFile(source, target);
      await fs.unlink(source);
    }
  }
  // 清掉来源目录中搬空的文件夹（非空目录会保留）。
  for (const folder of [...folders].sort((a, b) => b.length - a.length)) {
    await fs.rmdir(path.join(fromDir, ...folder.split('/'))).catch(() => undefined);
  }
  if (pending) {
    clearPending(fromDir);
    setPending(toDir, pending.vid, pending.env);
  }
  dropDirSessions(fromDir);
  dropDirSessions(toDir);
  return files.length;
}

export async function inspectVaultDir(dir: string): Promise<'compatible' | 'empty' | 'nonempty'> {
  if (await readMeta(dir).catch(() => null)) return 'compatible';
  const parsed = await scanParsedFiles(dir).catch(() => []);
  if (parsed.some((file) => normalizeEnv(file.parsed.env) !== null)) return 'compatible';
  let entries: string[];
  try {
    entries = await fs.readdir(dir);
  } catch {
    return 'empty';
  }
  const visible = entries.filter((name) => !name.startsWith('.'));
  return visible.length === 0 ? 'empty' : 'nonempty';
}

export function listVaultMetaFiles(dir: string): Promise<string[]> {
  return scanEmbeddedFiles(dir).then((files) => files.map((file) => file.fileName));
}
