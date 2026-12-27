import type {
  MarkdownEncoding,
  MarkdownEol,
  MarkdownFileHandle,
} from './markdownFiles';

/**
 * 外部 Markdown 文档会话持久化（IndexedDB）：
 * - 页签顺序、当前页签、未保存内容与已保存基线都会保存，下次打开程序自动恢复；
 * - 文件句柄单独存一个 object store（部分环境不支持克隆 FileSystemHandle 时不影响正文保存）；
 * - IndexedDB 不可用时退回 localStorage（仅正文，不含句柄）。
 */

export interface StoredMarkdownTab {
  id: string;
  fileName: string;
  content: string;
  savedContent: string;
  source: boolean;
  encoding: MarkdownEncoding;
  eol: MarkdownEol;
  lastModified?: number;
  size?: number;
}

export interface StoredMarkdownSession {
  tabs: StoredMarkdownTab[];
  activeId: string | null;
}

export interface LoadedMarkdownTab extends StoredMarkdownTab {
  handle?: MarkdownFileHandle;
}

export interface LoadedMarkdownSession {
  tabs: LoadedMarkdownTab[];
  activeId: string | null;
}

export interface MarkdownSessionSnapshot extends StoredMarkdownSession {
  handles: Record<string, MarkdownFileHandle>;
}

const DB_NAME = 'wbs-markdown-docs';
const DB_VERSION = 1;
const SESSION_STORE = 'session';
const HANDLE_STORE = 'handles';
const SESSION_KEY = 'current';
const FALLBACK_KEY = 'wbs.markdown.session.v1';

interface StoredHandleEntry {
  id: string;
  handle: MarkdownFileHandle;
}

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(SESSION_STORE)) {
        db.createObjectStore(SESSION_STORE);
      }
      if (!db.objectStoreNames.contains(HANDLE_STORE)) {
        db.createObjectStore(HANDLE_STORE, { keyPath: 'id' });
      }
    };
    request.onerror = () => reject(request.error ?? new Error('IndexedDB open failed'));
    request.onblocked = () => reject(new Error('IndexedDB blocked'));
    request.onsuccess = () => resolve(request.result);
  });
}

function requestResult<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('IndexedDB request failed'));
  });
}

function transactionDone(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error ?? new Error('IndexedDB transaction failed'));
    transaction.onabort = () => reject(transaction.error ?? new Error('IndexedDB transaction aborted'));
  });
}

function sanitizeSnapshot(snapshot: StoredMarkdownSession): StoredMarkdownSession {
  return {
    activeId: snapshot.activeId,
    tabs: snapshot.tabs.map((tab) => ({
      id: tab.id,
      fileName: tab.fileName,
      content: tab.content,
      savedContent: tab.savedContent,
      source: tab.source,
      encoding: tab.encoding,
      eol: tab.eol,
      lastModified: tab.lastModified,
      size: tab.size,
    })),
  };
}

function readFallback(): LoadedMarkdownSession | null {
  try {
    const raw = window.localStorage.getItem(FALLBACK_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StoredMarkdownSession>;
    if (!parsed || !Array.isArray(parsed.tabs)) return null;
    return {
      tabs: parsed.tabs as LoadedMarkdownTab[],
      activeId: typeof parsed.activeId === 'string' ? parsed.activeId : null,
    };
  } catch {
    return null;
  }
}

function writeFallback(snapshot: StoredMarkdownSession): void {
  try {
    window.localStorage.setItem(FALLBACK_KEY, JSON.stringify(sanitizeSnapshot(snapshot)));
  } catch {
    /* 存储空间不足或隐私模式：忽略，当前会话仍可继续使用 */
  }
}

export async function loadMarkdownSession(): Promise<LoadedMarkdownSession | null> {
  let db: IDBDatabase | null = null;
  try {
    db = await openDatabase();
    const transaction = db.transaction([SESSION_STORE, HANDLE_STORE], 'readonly');
    const [session, handleEntries] = await Promise.all([
      requestResult(
        transaction.objectStore(SESSION_STORE).get(SESSION_KEY) as IDBRequest<
          StoredMarkdownSession | undefined
        >,
      ),
      requestResult(
        transaction.objectStore(HANDLE_STORE).getAll() as IDBRequest<StoredHandleEntry[]>,
      ),
    ]);
    if (!session || !Array.isArray(session.tabs)) {
      return readFallback();
    }
    const handles = new Map<string, MarkdownFileHandle>();
    for (const entry of handleEntries ?? []) {
      if (entry && typeof entry.id === 'string' && entry.handle) {
        handles.set(entry.id, entry.handle);
      }
    }
    return {
      activeId: typeof session.activeId === 'string' ? session.activeId : null,
      tabs: session.tabs.map((tab) => ({
        ...tab,
        handle: handles.get(tab.id),
      })),
    };
  } catch {
    return readFallback();
  } finally {
    db?.close();
  }
}

async function writeSession(snapshot: MarkdownSessionSnapshot): Promise<void> {
  const session = sanitizeSnapshot(snapshot);
  let db: IDBDatabase | null = null;
  try {
    db = await openDatabase();
    // 先保存正文快照；即使后面句柄写入失败，会话也不会丢。
    const sessionTx = db.transaction(SESSION_STORE, 'readwrite');
    sessionTx.objectStore(SESSION_STORE).put(session, SESSION_KEY);
    await transactionDone(sessionTx);

    const entries = Object.entries(snapshot.handles)
      .filter(([, handle]) => Boolean(handle))
      .map(([id, handle]) => ({ id, handle }));
    try {
      const handleTx = db.transaction(HANDLE_STORE, 'readwrite');
      const handleStore = handleTx.objectStore(HANDLE_STORE);
      handleStore.clear();
      for (const entry of entries) handleStore.put(entry);
      await transactionDone(handleTx);
    } catch {
      /* 当前环境不允许持久化文件句柄：仅正文恢复，保存时再重新授权/另存为 */
    }
  } catch {
    writeFallback(session);
  } finally {
    db?.close();
  }
}

let pendingSnapshot: MarkdownSessionSnapshot | null = null;
let pendingTimer: number | null = null;
let saveChain: Promise<void> = Promise.resolve();

async function persistSnapshot(snapshot: MarkdownSessionSnapshot): Promise<void> {
  try {
    await writeSession(snapshot);
  } catch {
    /* 忽略持久化失败，不阻塞编辑与保存 */
  }
}

/**
 * 安排一次会话保存。正文输入用短防抖；打开/关闭/排序/切换等结构变化立即落盘。
 */
export function scheduleMarkdownSessionSave(
  snapshot: MarkdownSessionSnapshot,
  immediate = false,
): void {
  pendingSnapshot = snapshot;
  if (pendingTimer !== null) {
    window.clearTimeout(pendingTimer);
    pendingTimer = null;
  }
  if (immediate) {
    flushMarkdownSessionSave();
    return;
  }
  pendingTimer = window.setTimeout(() => {
    pendingTimer = null;
    flushMarkdownSessionSave();
  }, 160);
}

export function flushMarkdownSessionSave(): void {
  if (pendingTimer !== null) {
    window.clearTimeout(pendingTimer);
    pendingTimer = null;
  }
  if (!pendingSnapshot) return;
  const snapshot = pendingSnapshot;
  pendingSnapshot = null;
  saveChain = saveChain.then(() => persistSnapshot(snapshot));
}
