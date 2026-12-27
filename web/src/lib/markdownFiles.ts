/**
 * 外部 Markdown 文档（「Markdown」视图）的本地文件读写工具：
 * - 统一识别编码 / 换行风格，打开时归一成 LF 文本，保存时按原样式写回；
 * - 优先使用 File System Access API 保留原文件句柄（可写回），不可用时退回
 *   隐藏 input 选择文件 + 浏览器下载；
 * - 仅在本机读写，不上传、不经过安全堡垒加密。
 */

export const MARKDOWN_EXTENSIONS = ['.md', '.markdown', '.mdown', '.mkd'];
export const MARKDOWN_ACCEPT = MARKDOWN_EXTENSIONS.join(',');
export const MAX_MARKDOWN_BYTES = 5 * 1024 * 1024;

const MARKDOWN_EXT_RE = /\.(md|markdown|mdown|mkd)$/i;
const PICKER_TYPES = [
  {
    description: 'Markdown 文档',
    accept: { 'text/markdown': MARKDOWN_EXTENSIONS },
  },
];

export type MarkdownEncoding = 'utf-8' | 'utf-8-bom' | 'utf-16le' | 'utf-16be';
export type MarkdownEol = 'lf' | 'crlf';

export interface MarkdownTextFormat {
  encoding: MarkdownEncoding;
  eol: MarkdownEol;
}

export interface MarkdownWritableStream {
  write(data: Blob | BufferSource | string): Promise<void>;
  close(): Promise<void>;
  abort?(): Promise<void>;
}

/** File System Access API 文件句柄的最小结构（避免依赖较新的 DOM 类型声明）。 */
export interface MarkdownFileHandle {
  readonly kind: 'file';
  readonly name: string;
  getFile(): Promise<File>;
  createWritable(options?: { keepExistingData?: boolean }): Promise<MarkdownWritableStream>;
  queryPermission?(descriptor?: { mode?: 'read' | 'readwrite' }): Promise<PermissionState>;
  requestPermission?(descriptor?: { mode?: 'read' | 'readwrite' }): Promise<PermissionState>;
  isSameEntry?(other: MarkdownFileHandle): Promise<boolean>;
}

interface MarkdownPickerWindow extends Window {
  showOpenFilePicker?: (options?: unknown) => Promise<MarkdownFileHandle[]>;
  showSaveFilePicker?: (options?: unknown) => Promise<MarkdownFileHandle>;
}

export class MarkdownFileError extends Error {
  code: string;
  constructor(message: string, code = 'markdown_file_error') {
    super(message);
    this.name = 'MarkdownFileError';
    this.code = code;
  }
}

export function isAbortError(error: unknown): boolean {
  if (!error) return false;
  const name = (error as { name?: string }).name;
  const code = (error as { code?: string }).code;
  return name === 'AbortError' || code === 'ERR_CANCELED';
}

export function isMarkdownFileName(fileName: string): boolean {
  return MARKDOWN_EXT_RE.test(fileName.trim());
}

/** 页签显示名：去掉扩展名，只保留名称。 */
export function stripMarkdownExtension(fileName: string): string {
  const trimmed = (fileName || '').trim();
  const stripped = trimmed.replace(MARKDOWN_EXT_RE, '');
  return stripped || trimmed || '未命名';
}

export function ensureMarkdownExtension(fileName: string): string {
  const trimmed = (fileName || '').trim() || '未命名.md';
  return MARKDOWN_EXT_RE.test(trimmed) ? trimmed : `${trimmed}.md`;
}

export function createMarkdownTabId(): string {
  const uuid = globalThis.crypto?.randomUUID?.();
  if (uuid) return `md-${uuid}`;
  return `md-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 9)}`;
}

function normalizeNewlines(text: string): string {
  return text.replace(/\r\n?/g, '\n');
}

interface DecodedMarkdown {
  content: string;
  format: MarkdownTextFormat;
}

function decodeMarkdownBuffer(buffer: ArrayBuffer): DecodedMarkdown {
  const bytes = new Uint8Array(buffer);
  let text: string;
  let encoding: MarkdownEncoding = 'utf-8';

  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    encoding = 'utf-8-bom';
    text = new TextDecoder('utf-8').decode(bytes.subarray(3));
  } else if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    encoding = 'utf-16le';
    text = new TextDecoder('utf-16le').decode(bytes.subarray(2));
  } else if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    encoding = 'utf-16be';
    text = new TextDecoder('utf-16be').decode(bytes.subarray(2));
  } else {
    const sample = Math.min(bytes.length, 8192);
    for (let index = 0; index < sample; index += 1) {
      if (bytes[index] === 0) {
        throw new MarkdownFileError('文件包含二进制内容，无法按 Markdown 文本打开', 'binary');
      }
    }
    text = new TextDecoder('utf-8').decode(bytes);
  }

  // 部分文件带 BOM 时 TextDecoder 已剥离；这里再兜底去掉行首 \uFEFF。
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  // 只有真的含 CR 时才走正则替换：LF 文件（绝大多数）直接复用解码结果，打开更快。
  const hasCr = text.includes('\r');
  const eol: MarkdownEol = hasCr && text.includes('\r\n') ? 'crlf' : 'lf';
  return {
    content: hasCr ? text.replace(/\r\n?/g, '\n') : text,
    format: { encoding, eol },
  };
}

function encodeUtf16(text: string, littleEndian: boolean): Uint8Array<ArrayBuffer> {
  const buffer = new ArrayBuffer(2 + text.length * 2);
  const view = new DataView(buffer);
  view.setUint16(0, 0xfeff, littleEndian);
  for (let index = 0; index < text.length; index += 1) {
    view.setUint16(2 + index * 2, text.charCodeAt(index), littleEndian);
  }
  return new Uint8Array(buffer);
}

/** 把编辑器里的 LF 文本按原文件编码与换行风格编码为可保存的 Blob。 */
export function encodeMarkdownBlob(content: string, format: MarkdownTextFormat): Blob {
  const normalized = normalizeNewlines(content);
  const text = format.eol === 'crlf' ? normalized.replace(/\n/g, '\r\n') : normalized;
  const encoding = format.encoding;

  if (encoding === 'utf-16le') {
    return new Blob([encodeUtf16(text, true)], { type: 'text/markdown' });
  }
  if (encoding === 'utf-16be') {
    return new Blob([encodeUtf16(text, false)], { type: 'text/markdown' });
  }

  const body = new TextEncoder().encode(text);
  if (encoding === 'utf-8-bom') {
    const withBom = new Uint8Array(body.length + 3);
    withBom.set([0xef, 0xbb, 0xbf], 0);
    withBom.set(body, 3);
    return new Blob([withBom], { type: 'text/markdown;charset=utf-8' });
  }
  return new Blob([body], { type: 'text/markdown;charset=utf-8' });
}

export interface MarkdownOpenedFile {
  fileName: string;
  content: string;
  format: MarkdownTextFormat;
  lastModified: number;
  size: number;
  handle?: MarkdownFileHandle;
}

function assertMarkdownFileSize(size: number): void {
  if (size > MAX_MARKDOWN_BYTES) {
    throw new MarkdownFileError(
      `文件超过 ${Math.round(MAX_MARKDOWN_BYTES / 1024 / 1024)} MB，暂不支持打开`,
      'too_large',
    );
  }
}

function decodeFileBuffer(buffer: ArrayBuffer, fileName: string) {
  assertMarkdownFileSize(buffer.byteLength);
  if (!isMarkdownFileName(fileName)) {
    throw new MarkdownFileError(
      '仅支持 .md / .markdown / .mdown / .mkd 文件',
      'unsupported_extension',
    );
  }
  return decodeMarkdownBuffer(buffer);
}

export async function readMarkdownFile(
  file: File,
  handle?: MarkdownFileHandle,
): Promise<MarkdownOpenedFile> {
  assertMarkdownFileSize(file.size);
  if (!isMarkdownFileName(file.name)) {
    throw new MarkdownFileError(
      '仅支持 .md / .markdown / .mdown / .mkd 文件',
      'unsupported_extension',
    );
  }
  const buffer = await file.arrayBuffer();
  const decoded = decodeFileBuffer(buffer, file.name);
  return {
    fileName: file.name,
    content: decoded.content,
    format: decoded.format,
    lastModified: file.lastModified,
    size: file.size,
    handle,
  };
}

export async function readMarkdownHandle(
  handle: MarkdownFileHandle,
): Promise<MarkdownOpenedFile> {
  if (!isMarkdownFileName(handle.name)) {
    throw new MarkdownFileError(
      '仅支持 .md / .markdown / .mdown / .mkd 文件',
      'unsupported_extension',
    );
  }
  const file = await handle.getFile();
  return readMarkdownFile(file, handle);
}

export type MarkdownSource =
  | { kind: 'handle'; handle: MarkdownFileHandle; fileName: string }
  | { kind: 'file'; file: File; fileName: string };

/** 隐藏 input 选文件（不支持 File System Access API 或 picker 不可用时兜底）。 */
function pickFilesViaInput(): Promise<File[]> {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = MARKDOWN_ACCEPT;
    input.multiple = true;
    input.style.position = 'fixed';
    input.style.left = '-9999px';
    input.style.top = '0';
    input.style.opacity = '0';
    document.body.appendChild(input);

    let settled = false;
    let focusTimer: number | undefined;
    const cleanup = () => {
      if (focusTimer !== undefined) window.clearTimeout(focusTimer);
      window.removeEventListener('focus', onWindowFocus);
      input.remove();
    };
    const finish = (files: File[]) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(files);
    };
    const onWindowFocus = () => {
      // 等文件选择框的 change 事件先送达；没有收到说明用户取消了选择。
      focusTimer = window.setTimeout(() => finish([]), 320);
    };

    input.addEventListener('change', () => {
      finish(Array.from(input.files ?? []));
    });
    input.addEventListener('cancel', () => finish([]));
    window.addEventListener('focus', onWindowFocus);
    input.click();
  });
}

/**
 * 打开文件选择：优先 showOpenFilePicker（拿到可写回的文件句柄），
 * 取消返回 null；不支持或抛出非取消异常时退回 input 选择。
 */
export async function pickMarkdownSources(): Promise<MarkdownSource[] | null> {
  const pickerWindow = window as MarkdownPickerWindow;
  if (typeof pickerWindow.showOpenFilePicker === 'function') {
    try {
      const handles = await pickerWindow.showOpenFilePicker({
        multiple: true,
        excludeAcceptAllOption: false,
        types: PICKER_TYPES,
      });
      return handles.map((handle) => ({
        kind: 'handle' as const,
        handle,
        fileName: handle.name,
      }));
    } catch (error) {
      if (isAbortError(error)) return null;
      // 某些内嵌浏览环境会直接拒绝 File System Access API，继续走 input 兜底。
    }
  }
  const files = await pickFilesViaInput();
  if (!files.length) return null;
  return files.map((file) => ({
    kind: 'file' as const,
    file,
    fileName: file.name,
  }));
}

export type MarkdownSaveTarget =
  | { kind: 'handle'; handle: MarkdownFileHandle }
  | { kind: 'download'; fileName: string };

/** 选择保存位置：支持 showSaveFilePicker 时返回句柄；否则返回下载目标。 */
export async function pickMarkdownSaveTarget(
  suggestedName: string,
): Promise<MarkdownSaveTarget | null> {
  const fileName = ensureMarkdownExtension(suggestedName);
  const pickerWindow = window as MarkdownPickerWindow;
  if (typeof pickerWindow.showSaveFilePicker === 'function') {
    try {
      const handle = await pickerWindow.showSaveFilePicker({
        suggestedName: fileName,
        types: PICKER_TYPES,
      });
      return { kind: 'handle', handle };
    } catch (error) {
      if (isAbortError(error)) return null;
      // 非取消错误（例如嵌入环境限制）退回下载。
    }
  }
  return { kind: 'download', fileName };
}

async function ensureWritablePermission(handle: MarkdownFileHandle): Promise<void> {
  try {
    let permission: PermissionState = 'granted';
    if (handle.queryPermission) {
      permission = await handle.queryPermission({ mode: 'readwrite' });
    }
    if (permission !== 'granted' && handle.requestPermission) {
      permission = await handle.requestPermission({ mode: 'readwrite' });
    }
    if (permission !== 'granted') {
      throw new MarkdownFileError(
        '未获得该文件的写入权限，请重新授权后再保存',
        'permission_denied',
      );
    }
  } catch (error) {
    if (error instanceof MarkdownFileError) throw error;
    // 个别实现不支持权限查询：直接尝试 createWritable，由它决定是否允许写入。
  }
}

export async function writeMarkdownHandle(
  handle: MarkdownFileHandle,
  content: string,
  format: MarkdownTextFormat,
): Promise<{ lastModified: number; size: number }> {
  await ensureWritablePermission(handle);
  const blob = encodeMarkdownBlob(content, format);
  const writable = await handle.createWritable({ keepExistingData: false });
  try {
    await writable.write(blob);
    await writable.close();
  } catch (error) {
    try {
      await writable.abort?.();
    } catch {
      /* ignore abort failure */
    }
    throw error;
  }
  try {
    const latest = await handle.getFile();
    return { lastModified: latest.lastModified, size: latest.size };
  } catch {
    return { lastModified: Date.now(), size: blob.size };
  }
}

export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.rel = 'noopener';
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 4000);
}

export function downloadMarkdownFile(
  fileName: string,
  content: string,
  format: MarkdownTextFormat,
): void {
  downloadBlob(encodeMarkdownBlob(content, format), ensureMarkdownExtension(fileName));
}
