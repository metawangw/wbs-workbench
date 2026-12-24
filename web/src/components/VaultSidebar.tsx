import { useEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties, DragEvent, KeyboardEvent } from 'react';
import { App as AntApp, Input, Modal, Popconfirm } from 'antd';
import {
  DeleteOutlined,
  DownOutlined,
  EditOutlined,
  FileAddOutlined,
  FolderAddOutlined,
  LockOutlined,
  NodeCollapseOutlined,
  NodeExpandOutlined,
  PlusOutlined,
  RightOutlined,
} from '@ant-design/icons';
import type { VaultNoteSummary } from '../api';
import { useStore } from '../store';

const COLLAPSED_STORAGE_KEY = 'wbs.sidebar.collapsedVaultFolders';
/** 安全堡垒资料拖拽使用的私有 MIME：不写入 text/plain，避免浏览器把拖动识别为文本拖拽并弹出「搜索文本」提示。 */
const NOTE_DRAG_MIME = 'application/x-wbs-vault-note';

function readCollapsedFolders(): string[] {
  try {
    const raw = window.localStorage.getItem(COLLAPSED_STORAGE_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed)
      ? parsed.filter((item): item is string => typeof item === 'string')
      : [];
  } catch {
    return [];
  }
}

function persistCollapsedFolders(list: string[]): void {
  try {
    window.localStorage.setItem(COLLAPSED_STORAGE_KEY, JSON.stringify(list));
  } catch {
    /* 本地存储不可用时仅当前会话生效 */
  }
}

function dropSideFor(event: DragEvent<HTMLElement>): 'before' | 'after' {
  const rect = event.currentTarget.getBoundingClientRect();
  return event.clientY < rect.top + rect.height / 2 ? 'before' : 'after';
}

interface VaultFolderNode {
  path: string;
  name: string;
  children: VaultFolderNode[];
  notes: VaultNoteSummary[];
}

/** 由资料与文件夹列表构建目录树：文件夹按名称排序，资料保持原有手动顺序。 */
function buildFolderTree(notes: VaultNoteSummary[], folders: string[]): VaultFolderNode {
  const root: VaultFolderNode = { path: '', name: '', children: [], notes: [] };
  const map = new Map<string, VaultFolderNode>([['', root]]);
  const ensure = (path: string): VaultFolderNode => {
    const existing = map.get(path);
    if (existing) return existing;
    const slash = path.lastIndexOf('/');
    const parentPath = slash >= 0 ? path.slice(0, slash) : '';
    const name = slash >= 0 ? path.slice(slash + 1) : path;
    const parent = ensure(parentPath);
    const node: VaultFolderNode = { path, name, children: [], notes: [] };
    parent.children.push(node);
    map.set(path, node);
    return node;
  };
  for (const folder of folders) {
    if (folder) ensure(folder);
  }
  for (const note of notes) {
    if (note.folder) ensure(note.folder);
  }
  for (const node of map.values()) {
    node.children.sort((a, b) => a.name.localeCompare(b.name, 'zh-Hans-CN'));
  }
  for (const note of notes) {
    (map.get(note.folder) ?? root).notes.push(note);
  }
  return root;
}

type TreeRow =
  | { kind: 'folder'; folder: VaultFolderNode; depth: number }
  | { kind: 'note'; note: VaultNoteSummary; depth: number };

function flattenTree(root: VaultFolderNode, collapsed: Set<string>): TreeRow[] {
  const rows: TreeRow[] = [];
  const emit = (node: VaultFolderNode, depth: number) => {
    for (const child of node.children) {
      rows.push({ kind: 'folder', folder: child, depth });
      if (collapsed.has(child.path)) continue;
      emit(child, depth + 1);
    }
    for (const note of node.notes) rows.push({ kind: 'note', note, depth });
  };
  emit(root, 0);
  return rows;
}

function collectAllFolders(root: VaultFolderNode): string[] {
  const out: string[] = [];
  const visit = (node: VaultFolderNode) => {
    for (const child of node.children) {
      out.push(child.path);
      visit(child);
    }
  };
  visit(root);
  return out;
}

function errorText(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

type DropTarget =
  | { kind: 'folder'; folder: string }
  | { kind: 'note'; id: string; position: 'before' | 'after' }
  | { kind: 'root' };

interface FolderDialogState {
  mode: 'create' | 'rename';
  target?: string;
  value: string;
}

/**
 * 侧边栏安全堡垒分区（参考 Obsidian 文件浏览器）：
 * 折叠箭头 + 缩进 + 层级引导线的树形目录，文件夹/资料悬浮操作，拖拽移动与排序。
 */
export default function VaultSidebar({
  onNavigate,
  query,
  collapsed,
  onToggleSection,
  onExpandSection,
}: {
  onNavigate?: () => void;
  query?: string;
  collapsed: boolean;
  onToggleSection: () => void;
  onExpandSection: () => void;
}) {
  const vaultEnabled = useStore((state) => state.vault.enabled);
  const vaultInitialized = useStore((state) => state.vaultInitialized);
  const vaultUnlocked = useStore((state) => state.vaultUnlocked);
  const vaultNotes = useStore((state) => state.vaultNotes);
  const vaultFolders = useStore((state) => state.vaultFolders);
  const vaultActiveNoteId = useStore((state) => state.vaultActiveNoteId);
  const page = useStore((state) => state.page);
  const openVaultPage = useStore((state) => state.openVaultPage);
  const openVaultNote = useStore((state) => state.openVaultNote);
  const requestNewVaultNote = useStore((state) => state.requestNewVaultNote);
  const vaultLock = useStore((state) => state.vaultLock);
  const reorderVaultNotes = useStore((state) => state.reorderVaultNotes);
  const moveVaultNote = useStore((state) => state.moveVaultNote);
  const vaultDeleteNote = useStore((state) => state.vaultDeleteNote);
  const createVaultFolder = useStore((state) => state.createVaultFolder);
  const renameVaultFolder = useStore((state) => state.renameVaultFolder);
  const deleteVaultFolder = useStore((state) => state.deleteVaultFolder);
  const { message } = AntApp.useApp();

  const [collapsedFolders, setCollapsedFolders] = useState<string[]>(readCollapsedFolders);
  const collapsedSet = useMemo(() => new Set(collapsedFolders), [collapsedFolders]);
  const [dialog, setDialog] = useState<FolderDialogState | null>(null);
  const [dialogBusy, setDialogBusy] = useState(false);
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<DropTarget | null>(null);
  const dragIdRef = useRef<string | null>(null);
  const lastDragEndRef = useRef(0);

  const keyword = (query ?? '').trim().toLowerCase();
  /** 搜索仅在解锁后生效：按资料标题和所在文件夹路径过滤。 */
  const isFiltering = Boolean(keyword) && vaultUnlocked;

  const tree = useMemo(() => {
    if (!isFiltering) return buildFolderTree(vaultNotes, vaultFolders);
    const matched = vaultNotes.filter((note) =>
      `${note.title} ${note.folder ?? ''}`.toLowerCase().includes(keyword),
    );
    // 只保留匹配资料所在的祖先文件夹路径，避免出现无关的空文件夹。
    const ancestors = new Set<string>();
    for (const note of matched) {
      if (!note.folder) continue;
      const parts = note.folder.split('/');
      for (let index = 1; index <= parts.length; index += 1) {
        ancestors.add(parts.slice(0, index).join('/'));
      }
    }
    return buildFolderTree(matched, [...ancestors]);
  }, [vaultNotes, vaultFolders, isFiltering, keyword]);
  const rows = useMemo(
    () => flattenTree(tree, isFiltering ? new Set<string>() : collapsedSet),
    [tree, collapsedSet, isFiltering],
  );
  const allFolders = useMemo(() => collectAllFolders(tree), [tree]);
  const allCollapsed =
    allFolders.length > 0 && allFolders.every((folder) => collapsedSet.has(folder));

  const updateCollapsed = (next: string[]) => {
    setCollapsedFolders(next);
    persistCollapsedFolders(next);
  };

  const toggleFolderCollapsed = (folder: string) => {
    updateCollapsed(
      collapsedSet.has(folder)
        ? collapsedFolders.filter((item) => item !== folder)
        : [...collapsedFolders, folder],
    );
  };

  const toggleCollapseAll = () => {
    updateCollapsed(allCollapsed ? [] : allFolders);
  };

  // 打开资料（含 v 快捷键）时自动展开它的上级文件夹；只在切换资料时触发，
  // 不干扰用户随后手动折叠当前资料的文件夹。
  useEffect(() => {
    if (!vaultUnlocked || !vaultActiveNoteId) return;
    const state = useStore.getState();
    const note = state.vaultNotes.find((item) => item.id === vaultActiveNoteId);
    if (!note?.folder) return;
    const parts = note.folder.split('/');
    const ancestors: string[] = [];
    for (let index = 1; index <= parts.length; index += 1) {
      ancestors.push(parts.slice(0, index).join('/'));
    }
    setCollapsedFolders((previous) => {
      if (!ancestors.some((folder) => previous.includes(folder))) return previous;
      const next = previous.filter((folder) => !ancestors.includes(folder));
      persistCollapsedFolders(next);
      return next;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [vaultActiveNoteId, vaultUnlocked]);

  if (!vaultEnabled) return null;

  const clearDrag = () => {
    dragIdRef.current = null;
    setDraggingId(null);
    setDropTarget(null);
    lastDragEndRef.current = Date.now();
  };

  const startNewNote = (folder: string) => {
    onNavigate?.();
    openVaultPage();
    requestNewVaultNote(folder);
  };

  const submitDialog = async () => {
    if (!dialog) return;
    const value = dialog.value.trim();
    if (!value) {
      message.warning('请输入文件夹名称');
      return;
    }
    setDialogBusy(true);
    try {
      if (dialog.mode === 'create') {
        await createVaultFolder(value);
        message.success(`已创建文件夹「${value}」`);
      } else if (dialog.target) {
        await renameVaultFolder(dialog.target, value);
        message.success('文件夹已重命名');
      }
      setDialog(null);
    } catch (error) {
      message.error(errorText(error, '操作失败'));
    } finally {
      setDialogBusy(false);
    }
  };

  const handleNoteDrop = (event: DragEvent<HTMLElement>, targetNote: VaultNoteSummary) => {
    event.preventDefault();
    event.stopPropagation();
    const sourceId = dragIdRef.current ?? event.dataTransfer.getData(NOTE_DRAG_MIME);
    const position = dropSideFor(event);
    clearDrag();
    if (!sourceId || sourceId === targetNote.id) return;
    const source = vaultNotes.find((note) => note.id === sourceId);
    if (!source) return;
    if (source.folder === targetNote.folder) {
      const ids = vaultNotes.map((note) => note.id).filter((id) => id !== sourceId);
      const targetIndex = ids.indexOf(targetNote.id);
      if (targetIndex < 0) return;
      ids.splice(position === 'before' ? targetIndex : targetIndex + 1, 0, sourceId);
      void reorderVaultNotes(ids).catch((error: unknown) => {
        message.error(errorText(error, '排序失败'));
      });
      return;
    }
    void moveVaultNote(sourceId, targetNote.folder, { id: targetNote.id, position }).catch(
      (error: unknown) => {
        message.error(errorText(error, '移动资料失败'));
      },
    );
  };

  const handleFolderDrop = (event: DragEvent<HTMLElement>, folder: string) => {
    event.preventDefault();
    event.stopPropagation();
    const sourceId = dragIdRef.current ?? event.dataTransfer.getData(NOTE_DRAG_MIME);
    clearDrag();
    if (!sourceId) return;
    const source = vaultNotes.find((note) => note.id === sourceId);
    if (!source || source.folder === folder) return;
    void moveVaultNote(sourceId, folder).catch((error: unknown) => {
      message.error(errorText(error, '移动资料失败'));
    });
  };

  const handleRootDrop = (event: DragEvent<HTMLElement>) => {
    event.preventDefault();
    event.stopPropagation();
    const sourceId = dragIdRef.current ?? event.dataTransfer.getData(NOTE_DRAG_MIME);
    clearDrag();
    if (!sourceId) return;
    const source = vaultNotes.find((note) => note.id === sourceId);
    if (!source || !source.folder) return;
    void moveVaultNote(sourceId, '').catch((error: unknown) => {
      message.error(errorText(error, '移动资料失败'));
    });
  };

  return (
    <div
      className="side-vault"
      onDragOver={(event: DragEvent<HTMLElement>) => {
        if (event.target instanceof Element && event.target.closest('.vt-row')) return;
        const source = vaultNotes.find((note) => note.id === dragIdRef.current);
        if (!source || !source.folder) return;
        event.preventDefault();
        event.stopPropagation();
        event.dataTransfer.dropEffect = 'move';
        setDropTarget({ kind: 'root' });
      }}
      onDragLeave={(event: DragEvent<HTMLElement>) => {
        if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
        setDropTarget((current) => (current?.kind === 'root' ? null : current));
      }}
      onDrop={(event: DragEvent<HTMLElement>) => {
        if (event.target instanceof Element && event.target.closest('.vt-row')) return;
        handleRootDrop(event);
      }}
    >
      <div className="side-section-row">
        <button
          type="button"
          className="side-section-title"
          title={
            !vaultUnlocked
              ? '打开安全堡垒'
              : collapsed
                ? '展开安全堡垒'
                : '折叠安全堡垒'
          }
          aria-label={
            !vaultUnlocked ? '打开安全堡垒' : collapsed ? '展开安全堡垒' : '折叠安全堡垒'
          }
          aria-expanded={vaultUnlocked ? !collapsed : undefined}
          onClick={() => {
            if (!vaultUnlocked) {
              onExpandSection();
              onNavigate?.();
              openVaultPage();
              return;
            }
            onToggleSection();
          }}
        >
          <LockOutlined />
          安全堡垒
        </button>
        <span className="side-row-tools">
          {vaultUnlocked && vaultInitialized ? (
            <>
              {allFolders.length > 0 ? (
                <button
                  type="button"
                  className="side-row-btn"
                  title={allCollapsed ? '展开全部文件夹' : '折叠全部文件夹'}
                  aria-label={allCollapsed ? '展开全部文件夹' : '折叠全部文件夹'}
                  onClick={toggleCollapseAll}
                >
                  {allCollapsed ? <NodeExpandOutlined /> : <NodeCollapseOutlined />}
                </button>
              ) : null}
              <button
                type="button"
                className="side-row-btn"
                title="新建资料"
                aria-label="新建资料"
                onClick={() => startNewNote('')}
              >
                <PlusOutlined />
              </button>
              <button
                type="button"
                className="side-row-btn"
                title="新建文件夹"
                aria-label="新建文件夹"
                onClick={() => setDialog({ mode: 'create', value: '' })}
              >
                <FolderAddOutlined />
              </button>
            </>
          ) : null}
          {vaultInitialized && vaultUnlocked ? null : (
            <button
              type="button"
              className="side-row-btn"
              title="打开安全堡垒"
              aria-label="打开安全堡垒"
              onClick={() => {
                onNavigate?.();
                openVaultPage();
              }}
            >
              <FileAddOutlined />
            </button>
          )}
          {vaultUnlocked && vaultInitialized ? (
            <button
              type="button"
              className="side-row-btn side-row-lock"
              title="锁定安全堡垒"
              aria-label="锁定安全堡垒"
              onClick={() => {
                void vaultLock().then(() => message.success('安全堡垒已锁定'));
              }}
            >
              <LockOutlined />
            </button>
          ) : null}
        </span>
        <span className="side-row-count">{vaultNotes.length}</span>
      </div>

      {vaultUnlocked && (!collapsed || isFiltering) ? (
        <div
          className={`side-vault-list vault-tree${dropTarget?.kind === 'root' ? ' is-root-drop' : ''}`}
          role="tree"
          aria-label="安全堡垒文件"
        >
          {rows.length === 0 ? (
            <div className="side-vault-empty">
              {isFiltering ? '没有匹配的资料' : '暂无资料，悬停右上角按钮新建'}
            </div>
          ) : null}
          {rows.map((row) => {
            if (row.kind === 'folder') {
              const { folder, depth } = row;
              const isCollapsed = collapsedSet.has(folder.path);
              const isDropInto = dropTarget?.kind === 'folder' && dropTarget.folder === folder.path;
              return (
                <div
                  key={`folder:${folder.path}`}
                  className={`vt-row vt-folder${isDropInto ? ' is-drop-into' : ''}`}
                  style={{ '--vt-depth': depth } as CSSProperties}
                  onClick={() => toggleFolderCollapsed(folder.path)}
                  onDragOver={(event: DragEvent<HTMLElement>) => {
                    const sourceId = dragIdRef.current;
                    if (!sourceId) return;
                    const source = vaultNotes.find((note) => note.id === sourceId);
                    if (!source || source.folder === folder.path) return;
                    event.preventDefault();
                    event.stopPropagation();
                    event.dataTransfer.dropEffect = 'move';
                    setDropTarget({ kind: 'folder', folder: folder.path });
                  }}
                  onDragLeave={(event: DragEvent<HTMLElement>) => {
                    if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
                    setDropTarget((current) =>
                      current?.kind === 'folder' && current.folder === folder.path
                        ? null
                        : current,
                    );
                  }}
                  onDrop={(event: DragEvent<HTMLElement>) => handleFolderDrop(event, folder.path)}
                >
                  {Array.from({ length: depth }, (_, index) => (
                    <span
                      key={index}
                      className="vt-guide"
                      style={{ left: 15 + index * 14 }}
                      aria-hidden="true"
                    />
                  ))}
                  <button
                    type="button"
                    className="vt-chevron"
                    aria-label={isCollapsed ? '展开文件夹' : '折叠文件夹'}
                    aria-expanded={!isCollapsed}
                    title={isCollapsed ? '展开' : '折叠'}
                    onClick={(event) => {
                      event.stopPropagation();
                      toggleFolderCollapsed(folder.path);
                    }}
                  >
                    {isCollapsed ? <RightOutlined /> : <DownOutlined />}
                  </button>
                  <span className="vt-name" title={folder.path}>
                    {folder.name}
                  </span>
                  <span className="vt-actions">
                    <button
                      type="button"
                      className="vt-action"
                      title="在此文件夹新建资料"
                      aria-label="在此文件夹新建资料"
                      onClick={(event) => {
                        event.stopPropagation();
                        startNewNote(folder.path);
                      }}
                    >
                      <PlusOutlined />
                    </button>
                    <button
                      type="button"
                      className="vt-action"
                      title="重命名文件夹"
                      aria-label="重命名文件夹"
                      onClick={(event) => {
                        event.stopPropagation();
                        setDialog({
                          mode: 'rename',
                          target: folder.path,
                          value: folder.name,
                        });
                      }}
                    >
                      <EditOutlined />
                    </button>
                    <Popconfirm
                      title="删除文件夹"
                      description="仅删除文件夹，其中的资料会移到上一级，不会删除任何资料。"
                      okText="删除"
                      cancelText="取消"
                      okButtonProps={{ danger: true }}
                      onConfirm={() => {
                        void deleteVaultFolder(folder.path)
                          .then(() => message.success(`文件夹「${folder.name}」已删除`))
                          .catch((error: unknown) => {
                            message.error(errorText(error, '删除文件夹失败'));
                          });
                      }}
                    >
                      <button
                        type="button"
                        className="vt-action vt-action-danger"
                        title="删除文件夹"
                        aria-label="删除文件夹"
                        onClick={(event) => event.stopPropagation()}
                      >
                        <DeleteOutlined />
                      </button>
                    </Popconfirm>
                  </span>
                </div>
              );
            }

            const { note, depth } = row;
            const active = page === 'vault' && vaultActiveNoteId === note.id;
            const dropBefore =
              dropTarget?.kind === 'note' &&
              dropTarget.id === note.id &&
              dropTarget.position === 'before';
            const dropAfter =
              dropTarget?.kind === 'note' &&
              dropTarget.id === note.id &&
              dropTarget.position === 'after';
            return (
              <div
                key={`note:${note.id}`}
                role="treeitem"
                aria-selected={active}
                tabIndex={0}
                draggable
                className={[
                  'vt-row',
                  'vt-note',
                  active ? 'is-active' : '',
                  draggingId === note.id ? 'row-dragging' : '',
                  dropBefore ? 'drop-before' : '',
                  dropAfter ? 'drop-after' : '',
                ]
                  .filter(Boolean)
                  .join(' ')}
                style={{ '--vt-depth': depth } as CSSProperties}
                title={note.title}
                onClick={() => {
                  if (Date.now() - lastDragEndRef.current < 250) return;
                  onNavigate?.();
                  openVaultNote(note.id);
                }}
                onKeyDown={(event: KeyboardEvent<HTMLElement>) => {
                  if (event.key !== 'Enter' && event.key !== ' ') return;
                  event.preventDefault();
                  onNavigate?.();
                  openVaultNote(note.id);
                }}
                onDragStart={(event: DragEvent<HTMLElement>) => {
                  dragIdRef.current = note.id;
                  setDraggingId(note.id);
                  setDropTarget(null);
                  event.dataTransfer.effectAllowed = 'move';
                  event.dataTransfer.setData(NOTE_DRAG_MIME, note.id);
                }}
                onDragOver={(event: DragEvent<HTMLElement>) => {
                  const sourceId = dragIdRef.current;
                  if (!sourceId || sourceId === note.id) return;
                  event.preventDefault();
                  event.stopPropagation();
                  event.dataTransfer.dropEffect = 'move';
                  const position = dropSideFor(event);
                  setDropTarget((previous) =>
                    previous?.kind === 'note' &&
                    previous.id === note.id &&
                    previous.position === position
                      ? previous
                      : { kind: 'note', id: note.id, position },
                  );
                }}
                onDragLeave={(event: DragEvent<HTMLElement>) => {
                  if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
                  setDropTarget((current) =>
                    current?.kind === 'note' && current.id === note.id ? null : current,
                  );
                }}
                onDrop={(event: DragEvent<HTMLElement>) => handleNoteDrop(event, note)}
                onDragEnd={clearDrag}
              >
                {Array.from({ length: depth }, (_, index) => (
                  <span
                    key={index}
                    className="vt-guide"
                    style={{ left: 15 + index * 14 }}
                    aria-hidden="true"
                  />
                ))}
                <span className="vt-chevron-spacer" aria-hidden="true" />
                <span className="vt-name" title={note.title}>
                  {note.title}
                </span>
                <span className="vt-actions">
                  <Popconfirm
                    title="删除资料"
                    description="加密文件将从安全堡垒目录永久删除，无法恢复。"
                    okText="删除"
                    cancelText="取消"
                    okButtonProps={{ danger: true }}
                    onConfirm={() => {
                      void vaultDeleteNote(note.id)
                        .then(() => message.success(`已删除「${note.title}」`))
                        .catch((error: unknown) => {
                          message.error(errorText(error, '删除资料失败'));
                        });
                    }}
                  >
                    <button
                      type="button"
                      className="vt-action vt-action-danger"
                      title="删除资料"
                      aria-label="删除资料"
                      onClick={(event) => event.stopPropagation()}
                    >
                      <DeleteOutlined />
                    </button>
                  </Popconfirm>
                </span>
              </div>
            );
          })}
        </div>
      ) : null}

      <Modal
        open={dialog !== null}
        title={dialog?.mode === 'rename' ? '重命名文件夹' : '新建文件夹'}
        okText={dialog?.mode === 'rename' ? '保存' : '创建'}
        cancelText="取消"
        confirmLoading={dialogBusy}
        destroyOnClose
        onOk={() => void submitDialog()}
        onCancel={() => setDialog(null)}
        width={420}
      >
        <Input
          key={dialog?.mode === 'rename' ? `rename:${dialog.target}` : 'create'}
          autoFocus
          value={dialog?.value ?? ''}
          placeholder="文件夹名称，支持多级路径如 2026/Q4"
          onChange={(event) =>
            setDialog((current) =>
              current ? { ...current, value: event.target.value } : current,
            )
          }
          onPressEnter={() => void submitDialog()}
        />
      </Modal>
    </div>
  );
}
