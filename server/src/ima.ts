/**
 * 腾讯 ima 知识库同步：
 * - 官方 OpenAPI（https://ima.qq.com/openapi/wiki/v1/*）：列出知识库、查重、
 *   create_media 获取 COS 临时凭证、本地 COS PUT、add_knowledge 入库（同名替换）。
 * - 同步账本保存在 .wbs-config.json 的 imaSync 字段，用于跳过未变化文件与展示状态。
 */

import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { ROOT, resolveProjectPath } from './paths';
import { listProjects } from './store';
import { listNotes } from './vault';
import type {
  AppSettings,
  ImaFileOption,
  ImaKnowledgeBaseOption,
  ImaSettings,
  ImaSyncFileState,
  ImaSyncItemResult,
  ImaSyncResult,
  ImaSyncStatus,
} from '@wbs/shared';

const CONFIG_FILE = path.join(ROOT, '.wbs-config.json');
const IMA_BASE = 'https://ima.qq.com/openapi/wiki/v1';
const IMA_TIMEOUT_MS = 30_000;
const IMA_UPLOAD_TIMEOUT_MS = 60_000;
const MAX_MARKDOWN_BYTES = 10 * 1024 * 1024;

export class ImaError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.name = 'ImaError';
    this.status = status;
  }
}

interface ImaPersistedState {
  ledger: Record<string, ImaSyncFileState>;
  lastAttemptAt?: string;
  lastRunAt?: string;
  lastResult?: ImaSyncResult;
}

function normalizeState(raw: unknown): ImaPersistedState {
  const value = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const ledgerRaw =
    value.ledger && typeof value.ledger === 'object'
      ? (value.ledger as Record<string, unknown>)
      : {};
  const ledger: Record<string, ImaSyncFileState> = {};
  for (const [key, entry] of Object.entries(ledgerRaw)) {
    if (!entry || typeof entry !== 'object') continue;
    const item = entry as Record<string, unknown>;
    if (typeof item.hash !== 'string' || typeof item.title !== 'string') continue;
    ledger[key] = {
      key,
      title: item.title,
      hash: item.hash,
      syncedAt: typeof item.syncedAt === 'string' ? item.syncedAt : '',
      ...(typeof item.mediaId === 'string' ? { mediaId: item.mediaId } : {}),
      ...(typeof item.kbId === 'string' ? { kbId: item.kbId } : {}),
    };
  }
  return {
    ledger,
    ...(typeof value.lastAttemptAt === 'string' ? { lastAttemptAt: value.lastAttemptAt } : {}),
    ...(typeof value.lastRunAt === 'string' ? { lastRunAt: value.lastRunAt } : {}),
    ...(value.lastResult && typeof value.lastResult === 'object'
      ? { lastResult: value.lastResult as ImaSyncResult }
      : {}),
  };
}

async function readConfigFile(): Promise<Record<string, unknown>> {
  try {
    const raw = await fs.readFile(CONFIG_FILE, 'utf8');
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

export async function readImaState(): Promise<ImaPersistedState> {
  const config = await readConfigFile();
  return normalizeState(config.imaSync);
}

async function patchImaState(patch: Partial<ImaPersistedState>): Promise<ImaPersistedState> {
  const config = await readConfigFile();
  const next: ImaPersistedState = { ...normalizeState(config.imaSync), ...patch };
  await fs.writeFile(
    CONFIG_FILE,
    JSON.stringify({ ...config, imaSync: next }, null, 2) + '\n',
    'utf8',
  );
  return next;
}

// ---------------------------------------------------------------------------
// ima OpenAPI
// ---------------------------------------------------------------------------

interface ImaCredentials {
  clientId: string;
  apiKey: string;
}

function credentialsOf(ima: ImaSettings): ImaCredentials {
  if (!ima.enabled) throw new ImaError('请先启用 ima 知识库同步');
  if (!ima.clientId || !ima.apiKey) {
    throw new ImaError('请先填写 ima Client ID 与 API Key');
  }
  return { clientId: ima.clientId, apiKey: ima.apiKey };
}

function errorMessage(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message) return error.message;
  return fallback;
}

async function imaPost(
  endpoint: string,
  body: Record<string, unknown>,
  creds: ImaCredentials,
  timeoutMs = IMA_TIMEOUT_MS,
): Promise<Record<string, unknown>> {
  let response: Response;
  try {
    response = await fetch(`${IMA_BASE}/${endpoint.replace(/^\//, '')}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'ima-openapi-clientid': creds.clientId,
        'ima-openapi-apikey': creds.apiKey,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    throw new ImaError(errorMessage(error, `无法连接 ima 接口（${endpoint}）`), 502);
  }

  const text = await response.text();
  let payload: Record<string, unknown> = {};
  if (text) {
    try {
      const parsed: unknown = JSON.parse(text);
      if (parsed && typeof parsed === 'object') payload = parsed as Record<string, unknown>;
    } catch {
      // 非 JSON 响应（如网关错误页）
    }
  }

  const codeRaw = payload.retcode ?? payload.code;
  const code = typeof codeRaw === 'number' ? codeRaw : Number(codeRaw);
  const message = String(payload.errmsg ?? payload.msg ?? '').trim();

  if (!response.ok) {
    throw new ImaError(
      `ima 接口请求失败（HTTP ${response.status}）${message ? `：${message}` : ''}`,
      502,
    );
  }
  if (Number.isFinite(code) && code !== 0) {
    throw new ImaError(message || `ima 接口错误（${code}）`, 400);
  }
  if (codeRaw === undefined && !payload.data && !payload.media_id) {
    throw new ImaError(message || `ima 接口返回无法识别（${endpoint}）`, 502);
  }
  const data = payload.data;
  if (data && typeof data === 'object' && !Array.isArray(data)) {
    return data as Record<string, unknown>;
  }
  return payload;
}

async function fetchAllPages(
  endpoint: string,
  body: Record<string, unknown>,
  creds: ImaCredentials,
  listKeys: string[],
  maxPages = 10,
): Promise<Record<string, unknown>[]> {
  const out: Record<string, unknown>[] = [];
  let cursor = '';
  for (let page = 0; page < maxPages; page += 1) {
    const data = await imaPost(endpoint, { ...body, cursor, limit: 50 }, creds);
    for (const key of listKeys) {
      const list = data[key];
      if (Array.isArray(list)) out.push(...(list as Record<string, unknown>[]));
    }
    if (data.is_end !== false) break;
    const next = typeof data.next_cursor === 'string' ? data.next_cursor : '';
    if (!next || next === cursor) break;
    cursor = next;
  }
  return out;
}

/** 读取当前账号有权限写入的知识库（供「读取知识库」下拉使用）。 */
export async function listImaKnowledgeBases(
  clientId: string,
  apiKey: string,
): Promise<ImaKnowledgeBaseOption[]> {
  const creds: ImaCredentials = { clientId: clientId.trim(), apiKey: apiKey.trim() };
  if (!creds.clientId || !creds.apiKey) {
    throw new ImaError('请填写 ima Client ID 与 API Key');
  }
  const out = new Map<string, string>();
  const collect = (items: Record<string, unknown>[]) => {
    for (const item of items) {
      const id = typeof item.id === 'string' ? item.id.trim() : '';
      const name = typeof item.name === 'string' ? item.name.trim() : '';
      if (id && name) out.set(id, name);
    }
  };
  let usedAddable = false;
  try {
    const list = await fetchAllPages(
      'get_addable_knowledge_base_list',
      {},
      creds,
      ['addable_knowledge_base_list', 'knowledge_base_list'],
    );
    collect(list);
    usedAddable = list.length > 0;
  } catch (error) {
    if (error instanceof ImaError && error.status === 400 && /110012|接口无效/.test(error.message)) {
      usedAddable = false;
    } else {
      throw error;
    }
  }
  if (!usedAddable) {
    let cursor = '';
    for (let page = 0; page < 10; page += 1) {
      const data = await imaPost(
        'search_knowledge_base',
        { query: '', cursor, limit: 20 },
        creds,
      );
      const list = Array.isArray(data.info_list) ? (data.info_list as Record<string, unknown>[]) : [];
      collect(list);
      if (data.is_end !== false) break;
      const next = typeof data.next_cursor === 'string' ? data.next_cursor : '';
      if (!next || next === cursor) break;
      cursor = next;
    }
  }
  return [...out.entries()].map(([id, name]) => ({ id, name }));
}

// ---------------------------------------------------------------------------
// COS 直传（签名算法与官方 skill 的 cos-upload 脚本一致）
// ---------------------------------------------------------------------------

interface CosCredential {
  secretId: string;
  secretKey: string;
  token: string;
  bucket: string;
  region: string;
  cosKey: string;
  startTime: number;
  expiredTime: number;
  signTime?: string;
}

function str(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function num(value: unknown, fallback: number): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function normalizeCosCredential(
  raw: unknown,
  fallbackKey?: unknown,
): CosCredential | null {
  if (!raw || typeof raw !== 'object') return null;
  const c = raw as Record<string, unknown>;
  const secretId = str(c.secret_id ?? c.secretId);
  const secretKey = str(c.secret_key ?? c.secretKey);
  const token = str(c.token);
  const bucket = str(c.bucket_name ?? c.bucketName ?? c.bucket);
  const region = str(c.region);
  const cosKey = str(c.cos_key ?? c.cosKey) || str(fallbackKey);
  const now = Math.floor(Date.now() / 1000);
  if (!secretId || !secretKey || !token || !bucket || !region || !cosKey) return null;
  return {
    secretId,
    secretKey,
    token,
    bucket,
    region,
    cosKey,
    startTime: num(c.start_time ?? c.startTime, now),
    expiredTime: num(c.expired_time ?? c.expiredTime, now + 3600),
    signTime: str(c.sign_time ?? c.signTime) || undefined,
  };
}

function percentEncode(value: string): string {
  return encodeURIComponent(value).replace(
    /[!'()*]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

function hmacSha1Hex(key: string, data: string): string {
  return crypto.createHmac('sha1', key).update(data, 'utf8').digest('hex');
}

function buildCosAuthorization(cos: CosCredential, host: string, contentType: string): string {
  const keyTime = cos.signTime || `${cos.startTime};${cos.expiredTime}`;
  const httpUri = `/${cos.cosKey
    .replace(/^\/+/, '')
    .split('/')
    .map((part) => percentEncode(part))
    .join('/')}`;
  const headers: Record<string, string> = {
    'content-type': contentType,
    host,
    'x-cos-security-token': cos.token,
  };
  const headerKeys = Object.keys(headers).sort();
  const httpHeaders = headerKeys
    .map((key) => `${key}=${percentEncode(headers[key])}`)
    .join('&');
  const httpString = `put\n${httpUri}\n\n${httpHeaders}\n`;
  const stringToSign = `sha1\n${keyTime}\n${crypto
    .createHash('sha1')
    .update(httpString, 'utf8')
    .digest('hex')}\n`;
  const signKey = hmacSha1Hex(cos.secretKey, keyTime);
  const signature = hmacSha1Hex(signKey, stringToSign);
  return (
    `q-sign-algorithm=sha1&q-ak=${cos.secretId}&q-sign-time=${keyTime}` +
    `&q-key-time=${keyTime}&q-header-list=${headerKeys.join(';')}` +
    `&q-url-param-list=&q-signature=${signature}`
  );
}

async function putObjectToCos(
  cos: CosCredential,
  bytes: Buffer,
  contentType: string,
): Promise<void> {
  const host = `${cos.bucket}.cos.${cos.region}.myqcloud.com`;
  const cosPath = cos.cosKey
    .replace(/^\/+/, '')
    .split('/')
    .map((part) => percentEncode(part))
    .join('/');
  const url = `https://${host}/${cosPath}`;
  const authorization = buildCosAuthorization(cos, host, contentType);
  let response: Response;
  try {
    response = await fetch(url, {
      method: 'PUT',
      headers: {
        Authorization: authorization,
        'x-cos-security-token': cos.token,
        'Content-Type': contentType,
      },
      body: new Uint8Array(bytes),
      signal: AbortSignal.timeout(IMA_UPLOAD_TIMEOUT_MS),
    });
  } catch (error) {
    throw new ImaError(errorMessage(error, 'COS 上传网络错误'), 502);
  }
  if (!response.ok) {
    const detail = (await response.text().catch(() => '')).slice(0, 300);
    throw new ImaError(
      `COS 上传失败（HTTP ${response.status}）${detail ? `：${detail}` : ''}`,
      502,
    );
  }
}

// ---------------------------------------------------------------------------
// 同步源文件收集
// ---------------------------------------------------------------------------

interface SyncFile {
  key: string;
  bytes: Buffer;
  title: string;
}

interface LockedFile {
  key: string;
  title: string;
}

function safeFileNameBase(name: string): string {
  const cleaned = (name || '')
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_')
    .replace(/[. ]+$/g, '')
    .trim()
    .slice(0, 80);
  return cleaned || '未命名';
}

/** 给每个文件分配不重名的 `xxx.md` 标题（ima 用文件名作为知识条目标题）。 */
function assignUniqueTitle(baseName: string, used: Set<string>): string {
  const base = safeFileNameBase(baseName.replace(/\.md$/i, ''));
  let title = `${base}.md`;
  let index = 2;
  while (used.has(title.toLowerCase())) {
    title = `${base}-${index}.md`;
    index += 1;
  }
  used.add(title.toLowerCase());
  return title;
}

function makeSyncResult(
  trigger: 'manual' | 'schedule',
  counts: Omit<ImaSyncResult, 'at' | 'trigger' | 'ok' | 'message'>,
  message?: string,
): ImaSyncResult {
  return {
    at: new Date().toISOString(),
    trigger,
    ok: counts.failed === 0,
    ...counts,
    ...(message ? { message } : {}),
  };
}

async function uploadOneFile(
  creds: ImaCredentials,
  kbId: string,
  title: string,
  bytes: Buffer,
): Promise<{ mediaId: string }> {
  let lastError: unknown = null;
  // 服务端偶发下发损坏的临时密钥（secret_id 含 “-”），重取 create_media 即可恢复。
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const media = await imaPost(
      'create_media',
      {
        file_name: title,
        file_size: bytes.length,
        content_type: 'text/markdown',
        knowledge_base_id: kbId,
        file_ext: 'md',
      },
      creds,
    );
    const mediaId = str(media.media_id ?? media.mediaId);
    const cos = normalizeCosCredential(
      media.cos_credential ?? media.cosCredential,
      media.cos_key ?? media.cosKey,
    );
    if (!mediaId || !cos) {
      lastError = new ImaError('ima create_media 未返回完整的上传凭证');
      continue;
    }
    if (cos.secretId.includes('-')) {
      lastError = new ImaError('ima 返回了无效的临时上传凭证，正在重试');
      continue;
    }
    try {
      await putObjectToCos(cos, bytes, 'text/markdown');
    } catch (error) {
      lastError = error;
      const message = errorMessage(error, '');
      if (/InvalidAccessKeyId|SignatureDoesNotMatch|403/.test(message)) continue;
      throw error;
    }
    await imaPost(
      'add_knowledge',
      {
        media_type: 7,
        media_id: mediaId,
        title,
        knowledge_base_id: kbId,
        file_info: {
          cos_key: cos.cosKey,
          file_size: bytes.length,
          file_name: title,
        },
        duplicate_name_strategy: 'DUPLICATE_NAME_STRATEGY_REPLACE',
      },
      creds,
      IMA_UPLOAD_TIMEOUT_MS,
    );
    return { mediaId };
  }
  throw lastError instanceof Error ? lastError : new ImaError('ima 文件上传失败');
}

// ---------------------------------------------------------------------------
// 同步执行
// ---------------------------------------------------------------------------

let activeSync: Promise<ImaSyncResult> | null = null;

export function isImaSyncRunning(): boolean {
  return activeSync !== null;
}

export async function executeImaSync(
  settings: AppSettings,
  vaultDir: string,
  trigger: 'manual' | 'schedule' = 'manual',
): Promise<ImaSyncResult> {
  if (activeSync) return activeSync;
  const task = runImaSync(settings, vaultDir, trigger).finally(() => {
    activeSync = null;
  });
  activeSync = task;
  return task;
}

async function runImaSync(
  settings: AppSettings,
  vaultDir: string,
  trigger: 'manual' | 'schedule',
): Promise<ImaSyncResult> {
  const ima = settings.ima;
  const creds = credentialsOf(ima);
  if (!ima.knowledgeBaseId) {
    throw new ImaError('请先读取并选择目标知识库');
  }
  if (!ima.files.length) {
    throw new ImaError('请先选择要同步的文件');
  }
  const kbId = ima.knowledgeBaseId;
  const startedIso = new Date().toISOString();
  await patchImaState({ lastAttemptAt: startedIso });

  try {
    const state = await readImaState();
    const selectedKeys = ima.files.slice();
    const selectedSet = new Set(selectedKeys);

    const projects = (await listProjects()).filter((project) =>
      selectedSet.has(`project:${project.path}`),
    );
    const projectByKey = new Map(projects.map((project) => [`project:${project.path}`, project]));

    // 安全堡垒资料直接按加密原文件上传：不要求解锁、不解密，保留磁盘上的原始密文 .md。
    let vaultNotes: Array<{ id: string; title: string; fileName: string }> = [];
    if (settings.vault.enabled && selectedKeys.some((key) => key.startsWith('vault:'))) {
      vaultNotes = await listNotes(vaultDir);
    }
    const noteMetaById = new Map(vaultNotes.map((note) => [note.id, note]));

    const usedTitles = new Set<string>();
    const uploads: SyncFile[] = [];
    const items: ImaSyncItemResult[] = [];
    const counts = { created: 0, updated: 0, unchanged: 0, failed: 0, locked: 0 };

    for (const key of selectedKeys) {
      if (key.startsWith('project:')) {
        const project = projectByKey.get(key);
        if (!project) continue;
        let bytes: Buffer;
        try {
          bytes = await fs.readFile(resolveProjectPath(project.path));
        } catch (error) {
          counts.failed += 1;
          items.push({
            key,
            title: `${project.name || project.path}.md`,
            status: 'failed',
            message: errorMessage(error, '读取项目文件失败'),
          });
          continue;
        }
        const title = assignUniqueTitle(project.name || path.basename(project.path, '.md'), usedTitles);
        uploads.push({ key, bytes, title });
        continue;
      }
      if (key.startsWith('vault:')) {
        const id = key.slice('vault:'.length);
        const meta = noteMetaById.get(id);
        if (!meta) continue; // 资料已删除
        let bytes: Buffer;
        try {
          bytes = await fs.readFile(path.join(vaultDir, meta.fileName));
        } catch (error) {
          counts.failed += 1;
          items.push({
            key,
            title: `${meta.title}.md`,
            status: 'failed',
            message: errorMessage(error, '读取安全堡垒文件失败'),
          });
          continue;
        }
        const title = assignUniqueTitle(meta.title, usedTitles);
        uploads.push({ key, bytes, title });
      }
    }

    // 判断哪些文件内容 / 标题 / 目标知识库没有变化。
    const changed: SyncFile[] = [];
    for (const file of uploads) {
      const hash = crypto.createHash('sha256').update(file.bytes).digest('hex');
      const previous = state.ledger[file.key];
      const unchanged =
        previous &&
        previous.hash === hash &&
        previous.title === file.title &&
        previous.kbId === kbId &&
        !state.lastResult?.items.some(
          (item) => item.key === file.key && item.status === 'failed',
        );
      if (unchanged) {
        counts.unchanged += 1;
        items.push({ key: file.key, title: file.title, status: 'unchanged' });
      } else {
        changed.push(file);
      }
    }

    // 文件大小预检（ima 对 Markdown 的上限为 10MB）。
    const oversizeKeys = new Set<string>();
    const sendable: SyncFile[] = [];
    for (const file of changed) {
      if (file.bytes.length > MAX_MARKDOWN_BYTES) {
        oversizeKeys.add(file.key);
        counts.failed += 1;
        items.push({
          key: file.key,
          title: file.title,
          status: 'failed',
          message: `文件超过 ima 的 10MB 上限（${(file.bytes.length / 1024 / 1024).toFixed(1)}MB）`,
        });
      } else {
        sendable.push(file);
      }
    }

    let repeatedNames = new Set<string>();
    if (sendable.length) {
      const checked = await imaPost(
        'check_repeated_names',
        {
          params: sendable.map((file) => ({ name: file.title, media_type: 7 })),
          knowledge_base_id: kbId,
        },
        creds,
      );
      const results = Array.isArray(checked.results)
        ? (checked.results as Array<Record<string, unknown>>)
        : [];
      results.forEach((entry, index) => {
        if (entry.is_repeated === true) {
          const name = str(entry.name) || sendable[index]?.title;
          if (name) repeatedNames.add(name);
        }
      });
    }

    for (const file of sendable) {
      try {
        const { mediaId } = await uploadOneFile(creds, kbId, file.title, file.bytes);
        const hash = crypto.createHash('sha256').update(file.bytes).digest('hex');
        const wasRepeated = repeatedNames.has(file.title);
        if (wasRepeated) counts.updated += 1;
        else counts.created += 1;
        const status: ImaSyncItemResult['status'] = wasRepeated ? 'updated' : 'created';
        items.push({ key: file.key, title: file.title, status });
        state.ledger[file.key] = {
          key: file.key,
          title: file.title,
          hash,
          syncedAt: new Date().toISOString(),
          mediaId,
          kbId,
        };
      } catch (error) {
        counts.failed += 1;
        items.push({
          key: file.key,
          title: file.title,
          status: 'failed',
          message: errorMessage(error, '上传失败'),
        });
      }
    }

    // 清掉已删除文件对应的选中 key 的账本，避免残留。
    for (const key of Object.keys(state.ledger)) {
      if (!selectedSet.has(key)) delete state.ledger[key];
    }

    const result = makeSyncResult(trigger, { ...counts, items });
    await patchImaState({
      ledger: state.ledger,
      lastRunAt: result.at,
      lastResult: result,
    });
    return result;
  } catch (error) {
    const result: ImaSyncResult = {
      at: new Date().toISOString(),
      trigger,
      ok: false,
      created: 0,
      updated: 0,
      unchanged: 0,
      failed: 0,
      locked: 0,
      items: [],
      message: errorMessage(error, 'ima 同步失败'),
    };
    await patchImaState({ lastRunAt: result.at, lastResult: result }).catch(() => undefined);
    throw error;
  }
}

export async function getImaStatus(settings: AppSettings): Promise<ImaSyncStatus> {
  const state = await readImaState();
  const ima = settings.ima;
  let nextRunAt: string | undefined;
  if (ima.enabled && ima.autoSync && ima.files.length && ima.knowledgeBaseId) {
    const interval = Math.max(1, ima.intervalMinutes) * 60_000;
    if (state.lastAttemptAt) {
      const last = Date.parse(state.lastAttemptAt);
      if (Number.isFinite(last)) nextRunAt = new Date(last + interval).toISOString();
    }
  }
  return {
    running: isImaSyncRunning(),
    ...(state.lastRunAt ? { lastRunAt: state.lastRunAt } : {}),
    ...(state.lastAttemptAt && !nextRunAt && ima.enabled && ima.autoSync
      ? { nextRunAt: state.lastAttemptAt }
      : {}),
    ...(nextRunAt ? { nextRunAt } : {}),
    ...(state.lastResult ? { lastResult: state.lastResult } : {}),
    ledger: state.ledger,
  };
}

/** 同步文件选择列表：当前项目文件 + 安全堡垒资料 + 已失效的选中项。 */
export async function listImaFiles(
  settings: AppSettings,
  vaultDir: string,
): Promise<ImaFileOption[]> {
  const ima = settings.ima;
  const state = await readImaState();
  const selected = new Set(ima.files);
  const lastByKey = new Map<string, ImaSyncItemResult>();
  for (const item of state.lastResult?.items ?? []) lastByKey.set(item.key, item);

  const options: ImaFileOption[] = [];
  const seen = new Set<string>();

  const projects = await listProjects();
  projects.sort((a, b) => a.path.localeCompare(b.path, 'zh-Hans-CN'));
  for (const project of projects) {
    const key = `project:${project.path}`;
    seen.add(key);
    const ledger = state.ledger[key];
    const last = lastByKey.get(key);
    options.push({
      key,
      kind: 'project',
      name: project.name || path.basename(project.path, '.md'),
      detail: project.path,
      exists: true,
      selected: selected.has(key),
      ...(ledger?.syncedAt ? { syncedAt: ledger.syncedAt } : {}),
      ...(last ? { lastStatus: last.status, lastMessage: last.message } : {}),
    });
  }

  if (settings.vault.enabled) {
    const notes = await listNotes(vaultDir).catch(() => []);
    for (const note of notes) {
      const key = `vault:${note.id}`;
      seen.add(key);
      const ledger = state.ledger[key];
      const last = lastByKey.get(key);
      options.push({
        key,
        kind: 'vault',
        name: note.title,
        detail: note.fileName,
        exists: true,
        selected: selected.has(key),
        ...(ledger?.syncedAt ? { syncedAt: ledger.syncedAt } : {}),
        ...(last ? { lastStatus: last.status, lastMessage: last.message } : {}),
      });
    }
  }

  for (const key of ima.files) {
    if (seen.has(key)) continue;
    const ledger = state.ledger[key];
    const last = lastByKey.get(key);
    options.push({
      key,
      kind: key.startsWith('vault:') ? 'vault' : 'project',
      name: '（已删除的文件）',
      detail: key.replace(/^(project|vault):/, ''),
      exists: false,
      selected: true,
      ...(ledger?.syncedAt ? { syncedAt: ledger.syncedAt } : {}),
      ...(last ? { lastStatus: last.status, lastMessage: last.message } : {}),
    });
  }

  return options;
}
