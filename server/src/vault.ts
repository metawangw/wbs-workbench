/**
 * 保险箱（加密 Markdown 资料库）服务端实现。
 *
 * 加密结构（信封加密）：
 *   - DEK：随机 256 位数据密钥，只存在于解锁后的服务端内存，绝不落盘。
 *   - 口令 / 恢复密钥：各自经过独立盐 + scrypt 派生 KEK，用 AES-256-GCM
 *     「包裹」同一把 DEK，形成两份信封，存放在 <保险箱目录>/.wbs-vault.json。
 *   - 每个资料保存为 `<标题>.md`，内容为 AES-256-GCM 密文；文件头只含
 *     版本、vaultId、文件 id、nonce 等明文信息。文件名（标题）可见且可改，
 *     AAD 绑定 fid 而不是文件名，所以重命名不影响解密。
 *   - 自包含单文件（可选导出）：在文件头额外内嵌加密的信封副本，拿到单个
 *     文件的人只要知道原口令或原恢复密钥即可在任意机器上解密。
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

interface VaultMeta {
  format: 'wbs-vault';
  version: 1;
  vaultId: string;
  createdAt: string;
  updatedAt: string;
  envelopes: {
    password: Envelope;
    recovery?: Envelope;
  };
}

export interface VaultNoteSummary {
  id: string;
  title: string;
  fileName: string;
  updatedAt: string;
  size: number;
}

interface ParsedVaultFile {
  vid: string;
  fid: string;
  nonce: string;
  data: string;
  env?: { password?: Envelope; recovery?: Envelope };
}

interface Session {
  token: string;
  vaultId: string;
  dir: string;
  dek: Buffer;
  lastUsed: number;
}

const sessions = new Map<string, Session>();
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
  if (!isEnvelope(env)) throw new VaultError(400, '保险箱文件已损坏');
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
  const normalized = secret.normalize('NFKC');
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
  return normalizeRecoveryKey(input);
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

function renderVaultFile(
  parts: ParsedVaultFile,
  opts?: { chunks?: boolean },
): string {
  const lines = [BEGIN, 'v: 1', `vid: ${parts.vid}`, `fid: ${parts.fid}`, `nonce: ${parts.nonce}`];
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
  let env: ParsedVaultFile['env'];
  const envRaw = header.get('env');
  if (header.get('sc') === '1' && envRaw) {
    try {
      env = JSON.parse(Buffer.from(envRaw, 'base64').toString('utf8')) as ParsedVaultFile['env'];
    } catch {
      env = undefined;
    }
  }
  return { vid, fid, nonce, data, env };
}

// ---------------------------------------------------------------------------
// 目录 / 元数据
// ---------------------------------------------------------------------------

export function metaFilePath(dir: string): string {
  return path.join(dir, META_FILE);
}

async function writeFileAtomic(target: string, content: string): Promise<void> {
  const temp = `${target}.${process.pid}.${Date.now()}.tmp`;
  await fs.writeFile(temp, content, 'utf8');
  await fs.rename(temp, target);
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
    const envelopes = meta.envelopes;
    if (!envelopes || !isEnvelope(envelopes.password)) return null;
    if (envelopes.recovery !== undefined && !isEnvelope(envelopes.recovery)) return null;
    return {
      format: 'wbs-vault',
      version: 1,
      vaultId: meta.vaultId,
      createdAt: meta.createdAt ?? new Date().toISOString(),
      updatedAt: meta.updatedAt ?? new Date().toISOString(),
      envelopes: {
        password: envelopes.password,
        ...(envelopes.recovery ? { recovery: envelopes.recovery } : {}),
      },
    };
  } catch {
    return null;
  }
}

async function requireMeta(dir: string): Promise<VaultMeta> {
  const meta = await readMeta(dir);
  if (!meta) throw new VaultError(404, '保险箱尚未创建');
  return meta;
}

async function writeMeta(dir: string, meta: VaultMeta): Promise<void> {
  meta.updatedAt = new Date().toISOString();
  await fs.mkdir(dir, { recursive: true });
  await writeFileAtomic(metaFilePath(dir), JSON.stringify(meta, null, 2) + '\n');
}

export async function inspectVaultDir(dir: string): Promise<'compatible' | 'empty' | 'nonempty'> {
  const meta = await readMeta(dir).catch(() => null);
  if (meta) return 'compatible';
  let entries: string[];
  try {
    entries = await fs.readdir(dir);
  } catch {
    return 'empty';
  }
  const visible = entries.filter((name) => !name.startsWith('.'));
  return visible.length === 0 ? 'empty' : 'nonempty';
}

export async function vaultExists(dir: string): Promise<boolean> {
  return (await readMeta(dir)) !== null;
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

async function uniqueFileName(dir: string, title: string, ignoreFile?: string): Promise<string> {
  let candidate = `${title}.md`;
  let index = 2;
  while (candidate !== ignoreFile) {
    const exists = await fs
      .stat(path.join(dir, candidate))
      .then(() => true)
      .catch(() => false);
    if (!exists) break;
    candidate = `${title} (${index}).md`;
    index += 1;
  }
  return candidate;
}

function titleFromFileName(fileName: string): string {
  return fileName.replace(/\.md$/i, '');
}

const SKIP_VAULT_DIRS = new Set(['node_modules']);

async function scanVaultFiles(
  dir: string,
): Promise<Array<{ fileName: string; raw: string; parsed: ParsedVaultFile }>> {
  let entries;
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const out: Array<{ fileName: string; raw: string; parsed: ParsedVaultFile }> = [];
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    if (entry.name.startsWith('.') || SKIP_VAULT_DIRS.has(entry.name)) continue;
    if (!entry.name.toLowerCase().endsWith('.md')) continue;
    const abs = path.join(dir, entry.name);
    let raw: string;
    try {
      raw = await fs.readFile(abs, 'utf8');
    } catch {
      continue;
    }
    const parsed = parseVaultFile(raw);
    if (!parsed) continue; // 非兼容文件：忽略
    out.push({ fileName: entry.name, raw, parsed });
  }
  out.sort((a, b) => a.fileName.localeCompare(b.fileName, 'zh-Hans-CN'));
  return out;
}

export async function listNotes(dir: string): Promise<VaultNoteSummary[]> {
  const files = await scanVaultFiles(dir);
  const notes: VaultNoteSummary[] = [];
  for (const file of files) {
    const stat = await fs.stat(path.join(dir, file.fileName)).catch(() => null);
    notes.push({
      id: file.parsed.fid,
      title: titleFromFileName(file.fileName),
      fileName: file.fileName,
      updatedAt: stat ? stat.mtime.toISOString() : new Date().toISOString(),
      size: stat ? stat.size : file.raw.length,
    });
  }
  return notes;
}

async function findNoteFile(
  dir: string,
  fid: string,
): Promise<{ fileName: string; raw: string; parsed: ParsedVaultFile }> {
  const files = await scanVaultFiles(dir);
  const hit = files.find((file) => file.parsed.fid === fid);
  if (!hit) throw new VaultError(404, '资料不存在或已被删除');
  return hit;
}

// ---------------------------------------------------------------------------
// 会话
// ---------------------------------------------------------------------------

function sweepSessions(): void {
  const now = Date.now();
  for (const [token, session] of sessions) {
    if (now - session.lastUsed > SESSION_TTL_MS) sessions.delete(token);
  }
}

function createSession(dir: string, meta: VaultMeta, dek: Buffer): string {
  sweepSessions();
  const token = crypto.randomBytes(32).toString('base64url');
  sessions.set(token, {
    token,
    vaultId: meta.vaultId,
    dir,
    dek: Buffer.from(dek),
    lastUsed: Date.now(),
  });
  return token;
}

function findSession(token: string | undefined, dir: string, meta: VaultMeta): Session | null {
  if (!token) return null;
  sweepSessions();
  const session = sessions.get(token);
  if (!session) return null;
  if (session.vaultId !== meta.vaultId || session.dir !== dir) return null;
  session.lastUsed = Date.now();
  return session;
}

function requireSession(token: string | undefined, dir: string, meta: VaultMeta): Session {
  const session = findSession(token, dir, meta);
  if (!session) throw new VaultError(401, '保险箱已锁定，请重新输入密码');
  return session;
}

export function dropSession(token: string | undefined): void {
  if (token) sessions.delete(token);
}

export function clearVaultSessions(): void {
  sessions.clear();
}

export function isUnlocked(token: string | undefined, dir: string, vaultId: string): boolean {
  const session = token ? sessions.get(token) : undefined;
  if (!session) return false;
  if (session.vaultId !== vaultId || session.dir !== dir) return false;
  if (Date.now() - session.lastUsed > SESSION_TTL_MS) {
    sessions.delete(session.token);
    return false;
  }
  session.lastUsed = Date.now();
  return true;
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
  hasDirSetting: boolean;
}

export async function getPublicState(
  dir: string,
  token?: string,
): Promise<VaultPublicState> {
  const meta = await readMeta(dir);
  if (!meta) {
    return {
      dir,
      initialized: false,
      unlocked: false,
      recoveryEnabled: false,
      notes: [],
      hasDirSetting: false,
    };
  }
  return {
    dir,
    initialized: true,
    unlocked: isUnlocked(token, dir, meta.vaultId),
    recoveryEnabled: !!meta.envelopes.recovery,
    notes: await listNotes(dir),
    hasDirSetting: false,
  };
}

function verifyPassword(meta: VaultMeta, password: string, expectedDek: Buffer): void {
  const dek = unwrapEnvelope(meta.envelopes.password, password, 'password');
  if (!crypto.timingSafeEqual(dek, expectedDek)) {
    throw new VaultError(400, '密码不正确');
  }
}

export async function setupVault(
  dir: string,
  password: string,
  enableRecovery: boolean,
): Promise<{ token: string; recoveryKey?: string }> {
  if (!password || !password.trim()) throw new VaultError(400, '密码不能为空');
  await fs.mkdir(dir, { recursive: true });
  if (await readMeta(dir)) throw new VaultError(409, '该目录已存在保险箱');
  const dek = crypto.randomBytes(32);
  const now = new Date().toISOString();
  const meta: VaultMeta = {
    format: 'wbs-vault',
    version: 1,
    vaultId: crypto.randomUUID(),
    createdAt: now,
    updatedAt: now,
    envelopes: {
      password: wrapSecretDek(dek, password, 'password'),
    },
  };
  let recoveryKey: string | undefined;
  if (enableRecovery) {
    recoveryKey = generateRecoveryKey();
    meta.envelopes.recovery = wrapSecretDek(dek, recoveryKey, 'recovery');
  }
  await writeMeta(dir, meta);
  clearVaultSessions();
  const token = createSession(dir, meta, dek);
  return { token, ...(recoveryKey ? { recoveryKey } : {}) };
}

/** 用用户凭据派生 KEK 并包裹 DEK（凭据先规范化）。 */
function wrapSecretDek(dek: Buffer, secret: string, kind: 'password' | 'recovery'): Envelope {
  return wrapSecretDek(dek, kind === 'recovery' ? recoveryToSecret(secret) : secret, kind);
}

export async function unlockVault(dir: string, password: string, existingToken?: string): Promise<{ token: string }> {
  checkRateLimit();
  const meta = await requireMeta(dir);
  let dek: Buffer;
  try {
    dek = unwrapEnvelope(meta.envelopes.password, password, 'password');
  } catch (error) {
    recordFailure();
    throw error;
  }
  clearFailures();
  if (existingToken) sessions.delete(existingToken);
  const token = createSession(dir, meta, dek);
  return { token };
}

export async function lockVault(token: string | undefined): Promise<void> {
  dropSession(token);
}

export async function changePassword(
  dir: string,
  token: string | undefined,
  currentPassword: string,
  newPassword: string,
): Promise<void> {
  if (!newPassword || !newPassword.trim()) throw new VaultError(400, '新密码不能为空');
  const meta = await requireMeta(dir);
  const session = requireSession(token, dir, meta);
  checkRateLimit();
  try {
    verifyPassword(meta, currentPassword, session.dek);
  } catch (error) {
    recordFailure();
    throw error;
  }
  clearFailures();
  meta.envelopes.password = wrapSecretDek(session.dek, newPassword, 'password');
  await writeMeta(dir, meta);
}

export async function enableRecovery(
  dir: string,
  token: string | undefined,
  password: string,
): Promise<{ recoveryKey: string }> {
  const meta = await requireMeta(dir);
  const session = requireSession(token, dir, meta);
  checkRateLimit();
  try {
    verifyPassword(meta, password, session.dek);
  } catch (error) {
    recordFailure();
    throw error;
  }
  clearFailures();
  if (meta.envelopes.recovery) throw new VaultError(409, '恢复密钥已启用，如需更换请使用重新生成');
  const recoveryKey = generateRecoveryKey();
  meta.envelopes.recovery = wrapSecretDek(session.dek, recoveryKey, 'recovery');
  await writeMeta(dir, meta);
  return { recoveryKey };
}

export async function regenerateRecovery(
  dir: string,
  token: string | undefined,
  password: string,
): Promise<{ recoveryKey: string }> {
  const meta = await requireMeta(dir);
  const session = requireSession(token, dir, meta);
  checkRateLimit();
  try {
    verifyPassword(meta, password, session.dek);
  } catch (error) {
    recordFailure();
    throw error;
  }
  clearFailures();
  const recoveryKey = generateRecoveryKey();
  meta.envelopes.recovery = wrapSecretDek(session.dek, recoveryKey, 'recovery');
  await writeMeta(dir, meta);
  return { recoveryKey };
}

export async function disableRecovery(
  dir: string,
  token: string | undefined,
  password: string,
): Promise<void> {
  const meta = await requireMeta(dir);
  const session = requireSession(token, dir, meta);
  checkRateLimit();
  try {
    verifyPassword(meta, password, session.dek);
  } catch (error) {
    recordFailure();
    throw error;
  }
  clearFailures();
  if (!meta.envelopes.recovery) throw new VaultError(400, '尚未启用恢复密钥');
  delete meta.envelopes.recovery;
  await writeMeta(dir, meta);
}

/**
 * 用恢复密钥重置密码：轮换 DEK → 重加密全部资料 → 替换口令信封；
 * 若原本启用了恢复密钥，同时生成并返回新的恢复密钥（旧的随即失效）。
 */
export async function resetWithRecovery(
  dir: string,
  recoveryKeyInput: string,
  newPassword: string,
): Promise<{ token: string; recoveryKey?: string }> {
  if (!newPassword || !newPassword.trim()) throw new VaultError(400, '新密码不能为空');
  checkRateLimit();
  const meta = await requireMeta(dir);
  if (!meta.envelopes.recovery) throw new VaultError(400, '未启用恢复密钥，无法重置');
  const recoveryKey = recoveryToSecret(recoveryKeyInput);
  let oldDek: Buffer;
  try {
    oldDek = unwrapEnvelope(meta.envelopes.recovery, recoveryKey, 'recovery');
  } catch (error) {
    recordFailure();
    throw error;
  }
  clearFailures();

  const files = await scanVaultFiles(dir);
  const plain: Array<{ fileName: string; fid: string; content: string }> = [];
  for (const file of files) {
    if (file.parsed.vid !== meta.vaultId) continue;
    plain.push({
      fileName: file.fileName,
      fid: file.parsed.fid,
      content: decryptContent(oldDek, file.parsed),
    });
  }

  const newDek = crypto.randomBytes(32);
  for (const item of plain) {
    const encrypted = encryptContent(newDek, meta.vaultId, item.fid, item.content);
    const text = renderVaultFile({
      vid: meta.vaultId,
      fid: item.fid,
      nonce: encrypted.nonce,
      data: encrypted.data,
    });
    await writeFileAtomic(path.join(dir, item.fileName), text);
  }

  meta.envelopes.password = wrapSecretDek(newDek, newPassword, 'password');
  let newRecoveryKey: string | undefined;
  const hadRecovery = !!meta.envelopes.recovery;
  if (hadRecovery) {
    newRecoveryKey = generateRecoveryKey();
    meta.envelopes.recovery = wrapSecretDek(newDek, newRecoveryKey, 'recovery');
  }
  await writeMeta(dir, meta);
  clearVaultSessions();
  const token = createSession(dir, meta, newDek);
  return { token, ...(newRecoveryKey ? { recoveryKey: newRecoveryKey } : {}) };
}

export async function getNote(
  dir: string,
  token: string | undefined,
  fid: string,
): Promise<{ id: string; title: string; content: string; updatedAt: string }> {
  const meta = await requireMeta(dir);
  const session = requireSession(token, dir, meta);
  const hit = await findNoteFile(dir, fid);
  if (hit.parsed.vid !== meta.vaultId) throw new VaultError(404, '资料不存在或已被删除');
  const stat = await fs.stat(path.join(dir, hit.fileName)).catch(() => null);
  return {
    id: hit.parsed.fid,
    title: titleFromFileName(hit.fileName),
    content: decryptContent(session.dek, hit.parsed),
    updatedAt: stat ? stat.mtime.toISOString() : new Date().toISOString(),
  };
}

export async function createNote(
  dir: string,
  token: string | undefined,
  titleInput: unknown,
  content: string,
): Promise<VaultNoteSummary> {
  const meta = await requireMeta(dir);
  const session = requireSession(token, dir, meta);
  const title = sanitizeTitle(titleInput);
  const fileName = await uniqueFileName(dir, title);
  const fid = crypto.randomUUID();
  const encrypted = encryptContent(session.dek, meta.vaultId, fid, content ?? '');
  const text = renderVaultFile({
    vid: meta.vaultId,
    fid,
    nonce: encrypted.nonce,
    data: encrypted.data,
  });
  await writeFileAtomic(path.join(dir, fileName), text);
  const stat = await fs.stat(path.join(dir, fileName));
  return {
    id: fid,
    title: titleFromFileName(fileName),
    fileName,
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
  const meta = await requireMeta(dir);
  const session = requireSession(token, dir, meta);
  const hit = await findNoteFile(dir, fid);
  if (hit.parsed.vid !== meta.vaultId) throw new VaultError(404, '资料不存在或已被删除');
  const encrypted = encryptContent(session.dek, meta.vaultId, fid, content ?? '');
  const text = renderVaultFile({
    vid: meta.vaultId,
    fid,
    nonce: encrypted.nonce,
    data: encrypted.data,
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
  const meta = await requireMeta(dir);
  requireSession(token, dir, meta);
  const hit = await findNoteFile(dir, fid);
  const title = sanitizeTitle(titleInput);
  const target = await uniqueFileName(dir, title, hit.fileName);
  if (target !== hit.fileName) {
    await fs.rename(path.join(dir, hit.fileName), path.join(dir, target));
  }
  const stat = await fs.stat(path.join(dir, target));
  return {
    id: fid,
    title: titleFromFileName(target),
    fileName: target,
    updatedAt: stat.mtime.toISOString(),
    size: stat.size,
  };
}

export async function deleteNote(
  dir: string,
  token: string | undefined,
  fid: string,
): Promise<void> {
  const meta = await requireMeta(dir);
  requireSession(token, dir, meta);
  const hit = await findNoteFile(dir, fid);
  await fs.unlink(path.join(dir, hit.fileName));
}

/** 导出单个自包含 `.md`：内嵌口令/恢复信封副本，可在别的机器单独解密。 */
export async function exportSelfContained(
  dir: string,
  token: string | undefined,
  fid: string,
): Promise<{ fileName: string; content: string }> {
  const meta = await requireMeta(dir);
  requireSession(token, dir, meta);
  const hit = await findNoteFile(dir, fid);
  const env: { password: Envelope; recovery?: Envelope } = {
    password: meta.envelopes.password,
    ...(meta.envelopes.recovery ? { recovery: meta.envelopes.recovery } : {}),
  };
  const content = renderVaultFile({
    vid: hit.parsed.vid,
    fid: hit.parsed.fid,
    nonce: hit.parsed.nonce,
    data: hit.parsed.data,
    env,
  });
  return { fileName: hit.fileName, content };
}

/** 解密一个自包含单文件（口令或恢复密钥均可尝试）。 */
export async function decryptSelfContained(
  content: string,
  secret: string,
): Promise<{ title: string; content: string; vid: string; fid: string }> {
  const parsed = parseVaultFile(content);
  if (!parsed || !parsed.env || !parsed.env.password) {
    throw new VaultError(400, '不是有效的自包含保险箱文件');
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
  const meta = await requireMeta(dir);
  requireSession(token, dir, meta);
  const decrypted = await decryptSelfContained(input.content, input.secret);
  const baseTitle = input.fileName
    ? titleFromFileName(path.basename(input.fileName))
    : '导入的资料';
  return createNote(dir, token, baseTitle, decrypted.content);
}

// ---------------------------------------------------------------------------
// 目录迁移
// ---------------------------------------------------------------------------

/**
 * 把当前保险箱（元数据 + 加密资料文件）迁移到目标目录。
 * 只搬运兼容文件；目标目录已有同名文件时抛出 409，避免覆盖用户数据。
 */
export async function migrateVault(fromDir: string, toDir: string): Promise<number> {
  const meta = await readMeta(fromDir);
  if (!meta) throw new VaultError(404, '当前目录没有可迁移的保险箱');
  if (fromDir === toDir) return 0;
  await fs.mkdir(toDir, { recursive: true });
  if (await readMeta(toDir)) throw new VaultError(409, '目标目录已存在保险箱，不能迁移覆盖');
  const files = await scanVaultFiles(fromDir);
  const moving = [META_FILE, ...files.map((file) => file.fileName)];
  for (const name of moving) {
    const exists = await fs
      .stat(path.join(toDir, name))
      .then(() => true)
      .catch(() => false);
    if (exists) throw new VaultError(409, `目标目录已存在同名文件：${name}`);
  }
  for (const name of moving) {
    const source = path.join(fromDir, name);
    const target = path.join(toDir, name);
    try {
      await fs.rename(source, target);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EXDEV') throw error;
      await fs.copyFile(source, target);
      await fs.unlink(source);
    }
  }
  clearVaultSessions();
  return files.length;
}

export function listVaultMetaFiles(dir: string): Promise<string[]> {
  return scanVaultFiles(dir).then((files) => files.map((file) => file.fileName));
}
