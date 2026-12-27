import { create } from 'zustand';
import {
  collectStats,
  findTask,
  isFocused,
  isLockedProjectStatus,
  isProjectPageKey,
  isTerminatedTask,
  type ProjectDetail,
  type ProjectSummary,
  type TaskFields,
  type TaskStatus,
} from '@wbs/shared';
import { api, setVaultToken, type VaultNoteSummary } from './api';
import {
  createMarkdownTabId,
  downloadMarkdownFile,
  encodeMarkdownBlob,
  pickMarkdownSaveTarget,
  pickMarkdownSources,
  readMarkdownFile,
  readMarkdownHandle,
  writeMarkdownHandle,
  type MarkdownEncoding,
  type MarkdownEol,
  type MarkdownFileHandle,
  type MarkdownOpenedFile,
  type MarkdownSource,
} from './lib/markdownFiles';
import {
  flushMarkdownSessionSave,
  loadMarkdownSession,
  scheduleMarkdownSessionSave,
  type StoredMarkdownTab,
} from './lib/markdownSession';
import {
  DEFAULT_APPEARANCE,
  DEFAULT_BRAND,
  cacheSettings,
  loadAppearance,
  loadBrand,
  loadIma,
  loadStatuses,
  loadTaskStatuses,
  loadVault,
  saveAppearance,
  saveBrand,
  saveIma,
  saveStatuses,
  saveTaskStatuses,
  saveVault,
  normalizeProjectStatuses,
  normalizeSettings,
  normalizeTaskStatuses,
  type AppearanceSettings,
  type AppSettings,
  type BrandSettings,
  type ImaSettings,
  type ProjectStatusDef,
  type TaskStatusDef,
  type VaultSettings,
} from './lib/settings';
import {
  DEFAULT_FILTERS,
  DEFAULT_TASK_TYPES,
  collectExpandableIds,
  type Filters,
  type TaskTypeFilter,
} from './lib/filters';
import {
  loadListColumns,
  normalizeListColumns,
  saveListColumns,
  type ListColumnKey,
  type ListColumns,
} from './lib/columns';
import {
  DEFAULT_SHORTCUTS,
  SHORTCUT_DEFS,
  loadShortcuts,
  normalizeShortcutKey,
  saveShortcuts,
  type ShortcutId,
  type ShortcutMap,
} from './lib/shortcuts';

export type ViewMode = 'board' | 'list' | 'gantt' | 'detail';

/** 「详情」子项列表的保存入参：带 id 是已有子项，不带 id 由服务端生成新 id。 */
export interface DetailPageInput {
  id?: string;
  title: string;
}
export type PageMode = 'overview' | 'project' | 'vault' | 'markdown';
/** 项目总览的两种内容：今日关注 / 历史快讯（互斥单选，顶栏与总览页共用）。 */
export type OverviewTab = 'focus' | 'projects';

/** 外部 Markdown 视图中的一个页签（本机文件，不写入安全堡垒）。 */
export interface MarkdownTab {
  id: string;
  /** 完整文件名（含扩展名），页签展示时去掉扩展名。 */
  fileName: string;
  /** 当前编辑内容（统一为 LF 换行）。 */
  content: string;
  /** 最近一次打开 / 保存时的内容基线，用于判断未保存状态。 */
  savedContent: string;
  editing: boolean;
  /** 编辑态是否处于源码视图（false = 实时预览编辑视图）。 */
  source: boolean;
  encoding: MarkdownEncoding;
  eol: MarkdownEol;
  lastModified?: number;
  size?: number;
  /** File System Access API 文件句柄（可写回原文件）。 */
  handle?: MarkdownFileHandle;
}

export interface MarkdownOpenSummary {
  added: number;
  activated: number;
  skipped: Array<{ name: string; reason: string }>;
}

const OVERVIEW_TAB_KEY = 'wbs.overviewTab';

function loadOverviewTab(): OverviewTab | null {
  try {
    const saved = localStorage.getItem(OVERVIEW_TAB_KEY);
    if (saved === 'focus' || saved === 'projects') return saved;
  } catch {
    /* storage may be unavailable */
  }
  return null;
}

/** 未手动切换过时：有标记就默认看今日关注，否则看历史快讯（项目列表）。 */
export function resolveOverviewTab(
  tab: OverviewTab | null,
  focusCount: number,
): OverviewTab {
  return tab ?? (focusCount > 0 ? 'focus' : 'projects');
}
/** How the desktop sidebar occupies space: pinned, manually collapsed or auto-hide. */
export type SidebarMode = 'pin' | 'collapse' | 'autohide';

interface CreateDraft {
  open: boolean;
  parentId: string | null;
  /** Section to place a new root task into ('' = ungrouped). */
  section?: string;
}

interface AppState {
  page: PageMode;
  projects: ProjectSummary[];
  folders: string[];
  activeId: string | null;
  project: ProjectDetail | null;
  dataDir: string;
  builtAt?: string;
  sidebarCollapsed: boolean;
  /** True when the sidebar is hidden and slides out on left-edge hover. */
  sidebarAutoHide: boolean;
  /** Desktop sidebar width in px (draggable, persisted). */
  sidebarWidth: number;
  projectDetailOpen: boolean;
  projectDetailId: string | null;
  loadingProjects: boolean;
  loadingProject: boolean;
  error: string | null;
  view: ViewMode;
  /** 项目「详情」当前选中的子项：'overview' 为总览，其余为子项 id。 */
  detailTab: string;
  /** 看板参与分类的任务类型（普通 / 标题 / 版本）。 */
  boardTypes: TaskTypeFilter;
  /** 列表视图的可选列显隐（任务列恒显示）。 */
  listColumns: ListColumns;
  /** 列表视图各列的拖拽宽度（基准字号下的 px）。 */
  filters: Filters;
  collapsed: Record<string, boolean>;
  /** 列表分组的展开/收起状态（跨视图共享，供 n 快捷键选目标分组）。 */
  collapsedGroups: Record<string, boolean>;
  drawerTaskId: string | null;
  createDraft: CreateDraft;
  newProjectOpen: boolean;
  /** Folder preselected when opening the new-project modal from a folder. */
  newProjectFolder: string;
  newFolderOpen: boolean;
  projectEditOpen: boolean;
  /** True when the Topbar "新建分组" button has been clicked. */
  sectionModalOpen: boolean;
  /** Obsidian-style settings dialog. */
  settingsOpen: boolean;
  /** 全局快捷键（本地持久化，可自定义）。 */
  shortcuts: ShortcutMap;
  appearance: AppearanceSettings;
  brand: BrandSettings;
  /** User-defined project statuses (name + colour + order). */
  statuses: ProjectStatusDef[];
  /** 任务三态的图标与颜色（随设置持久化）。 */
  taskStatuses: TaskStatusDef[];
  /** 安全堡垒开关与目录设置（随设置持久化）。 */
  vault: VaultSettings;
  /** 腾讯 ima 知识库同步设置（随设置持久化）。 */
  ima: ImaSettings;
  vaultDir: string;
  vaultDefaultDir: string;
  vaultInitialized: boolean;
  vaultUnlocked: boolean;
  vaultRecoveryEnabled: boolean;
  vaultNotes: VaultNoteSummary[];
  /** 安全堡垒文件夹（相对路径，含尚未放入资料的文件夹）。 */
  vaultFolders: string[];
  vaultActiveNoteId: string | null;
  /** 最近一次打开过的安全堡垒资料（持久化；锁定后仍保留，供 v 快捷键返回）。 */
  vaultLastNoteId: string | null;
  vaultLoading: boolean;
  /** 一次性信号：侧边栏点击「新建资料」后让安全堡垒页面打开新建弹窗（展示后即清除）。 */
  vaultPendingNew: { folder: string } | null;
  /** 当前资料编辑态（顶栏按钮与资料页共用）。 */
  vaultEditing: boolean;
  vaultNoteId: string | null;
  vaultNoteContent: string;
  vaultNoteSaved: string;
  vaultNoteLoading: boolean;
  vaultNoteSaving: boolean;
  /** 编辑态是否隐藏源码：默认 true，图片折叠为卡片且颜色直接渲染；false 时展开完整 Markdown 源码（顶栏「展开源码/隐藏源码」共用）。 */
  vaultImageFolded: boolean;
  /** 顶栏「插入图片」按钮触发隐藏文件选择框的递增信号。 */
  vaultInsertImagesTick: number;
  /** 顶栏「展开源码/隐藏源码」按钮触发实际转换的递增信号。 */
  vaultToggleFoldTick: number;
  /** 顶栏「批量替换」按钮触发展开替换面板的递增信号。 */
  vaultReplaceTick: number;
  /** 编辑区撤销/恢复栈状态（顶栏按钮据此禁用）。 */
  vaultCanUndo: boolean;
  vaultCanRedo: boolean;
  /** 顶栏撤销/恢复按钮的递增信号。 */
  vaultUndoTick: number;
  vaultRedoTick: number;
  /** 外部 Markdown 文档视图：打开的页签、当前页签与会话恢复状态。 */
  markdownTabs: MarkdownTab[];
  markdownActiveId: string | null;
  markdownHydrated: boolean;
  markdownSaving: boolean;
  markdownCanUndo: boolean;
  markdownCanRedo: boolean;
  markdownUndoTick: number;
  markdownRedoTick: number;
  /** 关闭未保存页签时的确认目标（由确认弹窗消费）。 */
  markdownCloseRequestId: string | null;
  /** 外部 Markdown 文档正文是否限制行宽（同安全堡垒「限制行宽」）。 */
  markdownLimitLineWidth: boolean;
  setMarkdownLimitLineWidth: (limit: boolean) => void;
  /** 侧边栏区块展开请求（r/v 快捷键触发，Sidebar 应用后互斥折叠另一块）。 */
  sidebarReveal: { section: 'projects' | 'vault'; tick: number } | null;

  init: () => Promise<void>;
  refreshProjects: () => Promise<void>;
  reorderProjects: (ids: string[]) => Promise<void>;
  moveProjectToFolder: (projectId: string, folder: string) => Promise<string>;
  reorderFolders: (folders: string[]) => Promise<void>;
  renameFolder: (from: string, to: string) => Promise<void>;
  deleteFolder: (folder: string) => Promise<void>;
  refreshActive: (silent?: boolean) => Promise<void>;
  refreshAll: () => Promise<void>;
  selectProject: (id: string) => Promise<void>;
  showOverview: () => void;
  /** 项目总览当前分栏（null = 未手动切换，按有无标记自动判定）。 */
  overviewTab: OverviewTab | null;
  setOverviewTab: (tab: OverviewTab) => void;

  setView: (view: ViewMode) => void;
  setDetailTab: (tab: string) => void;
  /** 保存详情某个子项的内容到项目 Markdown，并同步最新详情。 */
  saveProjectPage: (key: string, text: string) => Promise<void>;
  /** 保存详情子项列表（排序 / 新增 / 删除），返回最新项目详情。 */
  saveDetailPages: (
    pages: DetailPageInput[],
    deleteIds?: string[],
    showDetailOverview?: boolean,
  ) => Promise<ProjectDetail>;
  /** 保存里程碑关联的任务 id（写回 Front Matter 的 milestoneTasks）。 */
  saveMilestoneTasks: (ids: string[]) => Promise<void>;
  /** 从里程碑卡片跳到任务：切到列表、清筛选、展开树并定位高亮。 */
  jumpToTask: (taskId: string) => void;
  /** 刚跳转到的任务 id，列表里据此滚动并闪一下。 */
  highlightTaskId: string | null;
  clearTaskHighlight: () => void;
  /** 鼠标当前停在这条任务上，且它有前置任务 —— 用来点亮它的前置。 */
  depPeek: { src: string; deps: string[] } | null;
  setDepPeek: (peek: { src: string; deps: string[] } | null) => void;
  setBoardType: (key: keyof TaskTypeFilter, value: boolean) => void;
  resetBoardTypes: () => void;
  /** 甘特图里被手动隐藏的任务行（连带子树），切项目时清空。 */
  ganttHidden: Record<string, true>;
  setGanttRowsHidden: (ids: string[], hidden: boolean) => void;
  clearGanttHidden: () => void;
  setFilters: (patch: Partial<Filters>) => void;
  resetFilters: () => void;

  toggleCollapsed: (id: string) => void;
  expandAll: () => void;
  collapseAll: () => void;
  setCollapsedIds: (ids: string[]) => void;
  toggleCollapsedGroup: (key: string) => void;
  resetCollapsedGroups: () => void;

  openTask: (id: string) => void;
  closeTask: () => void;
  openCreate: (parentId?: string | null) => void;
  openCreateInSection: (section: string) => void;
  closeCreate: () => void;

  openNewProject: (folder?: string) => void;
  closeNewProject: () => void;
  openNewFolder: () => void;
  closeNewFolder: () => void;
  openProjectEdit: () => void;
  closeProjectEdit: () => void;
  openNewSection: () => void;
  closeNewSection: () => void;

  toggleSidebar: () => void;
  setSidebarMode: (mode: SidebarMode) => void;
  setSidebarWidth: (width: number) => void;
  setListColumn: (key: ListColumnKey, value: boolean) => void;
  resetListColumns: () => void;
  /** 拖动列宽；persist=false 用于拖动过程中的高频更新。 */
  openSettings: () => void;
  closeSettings: () => void;
  /** 设置单个快捷键；冲突或非法键返回 false。 */
  setShortcut: (id: ShortcutId, key: string) => boolean;
  resetShortcut: (id: ShortcutId) => void;
  resetShortcuts: () => void;
  setAppearance: (patch: Partial<AppearanceSettings>) => void;
  setBrand: (patch: Partial<BrandSettings>) => void;
  setStatuses: (statuses: ProjectStatusDef[]) => void;
  setTaskStatuses: (defs: TaskStatusDef[]) => void;
  setVault: (patch: Partial<VaultSettings>) => void;
  setIma: (patch: Partial<ImaSettings>) => void;
  applyRemoteSettings: (settings: AppSettings) => void;
  openVaultPage: () => void;
  openVaultNote: (id: string) => void;
  /** 非安全堡垒页面按 v / 菜单「进入安全堡垒」：未解锁进解锁页，已解锁回最近资料。 */
  enterVault: () => void;
  requestNewVaultNote: (folder?: string) => void;
  clearVaultNewRequest: () => void;
  loadVaultState: () => Promise<void>;
  markVaultLocked: () => void;
  vaultSetup: (password: string, enableRecovery: boolean) => Promise<{ recoveryKey?: string }>;
  vaultUnlock: (password: string) => Promise<void>;
  vaultLock: () => Promise<void>;
  vaultReset: (recoveryKey: string, newPassword: string) => Promise<{ recoveryKey?: string }>;
  vaultCreateNote: (
    title: string,
    content: string,
    folder?: string,
  ) => Promise<VaultNoteSummary>;
  vaultDeleteNote: (id: string) => Promise<void>;
  reorderVaultNotes: (ids: string[]) => Promise<void>;
  moveVaultNote: (
    id: string,
    folder: string,
    target?: { id: string; position: 'before' | 'after' },
  ) => Promise<void>;
  createVaultFolder: (folder: string) => Promise<void>;
  renameVaultFolder: (folder: string, name: string) => Promise<void>;
  deleteVaultFolder: (folder: string) => Promise<void>;
  loadVaultNote: (id: string | null) => Promise<void>;
  beginVaultEdit: () => void;
  setVaultNoteDraft: (text: string) => void;
  setVaultImageFolded: (folded: boolean) => void;
  requestVaultInsertImages: () => void;
  requestVaultToggleImageFold: () => void;
  requestVaultReplace: () => void;
  requestVaultUndo: () => void;
  requestVaultRedo: () => void;
  setVaultHistoryFlags: (canUndo: boolean, canRedo: boolean) => void;
  /** 让侧边栏展开指定区块并折叠另一块（r / v 快捷键调用）。 */
  revealSidebarSection: (section: 'projects' | 'vault') => void;
  cancelVaultEdit: () => void;
  saveVaultNote: () => Promise<void>;
  /** 进入外部 Markdown 文档视图（同安全堡垒一级入口）。 */
  openMarkdownPage: () => void;
  hydrateMarkdownSession: () => Promise<void>;
  /** 调起本机文件选择并打开 Markdown 文档；取消返回 null。 */
  openMarkdownPicker: () => Promise<MarkdownOpenSummary | null>;
  /** 打开拖入 / input 选择的 Markdown 文件。 */
  importMarkdownFiles: (files: File[]) => Promise<MarkdownOpenSummary>;
  closeMarkdownTab: (id: string) => void;
  /** 关闭页签：有未保存修改时先进入确认弹窗。 */
  requestMarkdownCloseTab: (id: string) => void;
  cancelMarkdownCloseRequest: () => void;
  setMarkdownActive: (id: string) => void;
  reorderMarkdownTabs: (
    sourceId: string,
    targetId: string,
    position: 'before' | 'after',
  ) => void;
  setMarkdownTabContent: (id: string, content: string) => void;
  beginMarkdownEdit: (id: string) => void;
  cancelMarkdownEdit: (id: string) => void;
  toggleMarkdownSource: (id: string) => void;
  /** 保存当前页签到原文件（无句柄或另存为时走文件选择 / 下载）；取消返回 false。 */
  saveMarkdownTab: (id: string, options?: { asNew?: boolean }) => Promise<boolean>;
  requestMarkdownUndo: () => void;
  requestMarkdownRedo: () => void;
  setMarkdownHistoryFlags: (canUndo: boolean, canRedo: boolean) => void;
  flushMarkdownSession: () => void;
  openProjectDetail: (id?: string) => void;
  closeProjectDetail: () => void;
  setDataDir: (dataDir: string) => Promise<void>;

  /** Pin / unpin a task on 项目总览 → 今日关注 (writes the `focus` field). */
  toggleFocus: (projectId: string, taskId: string, focused: boolean) => Promise<void>;
  /** Change (or clear, with '') the sticky-note colour of a focused task. */
  setFocusColor: (projectId: string, taskId: string, color: string) => Promise<void>;
  /** 今日关注着重标记：写入任务的 `highlight` 字段，不改卡片顺序。 */
  toggleHighlight: (projectId: string, taskId: string, highlighted: boolean) => Promise<void>;
  /** Open a focused task: switch project first, then reveal the drawer. */
  openFocusTask: (projectId: string, taskId: string) => void;

  toggleDone: (node: { id: string }) => Promise<void>;
  setTaskStatus: (node: { id: string }, status: TaskStatus) => Promise<void>;
  saveFields: (
    taskId: string,
    patch: { title?: string; fields?: TaskFields },
  ) => Promise<string>;
  addProgress: (taskId: string, text: string, author: string) => Promise<void>;
  updateProgress: (taskId: string, line: number, text: string) => Promise<void>;
  createTask: (input: {
    parentId: string | null;
    title: string;
    fields: TaskFields;
  }) => Promise<string>;
  deleteTask: (taskId: string) => Promise<void>;
  moveTask: (
    taskId: string,
    targetId: string,
    position: 'before' | 'after' | 'child',
  ) => Promise<void>;
  moveTaskToSection: (taskId: string, section: string) => Promise<void>;
  createSection: (section: string) => Promise<void>;
  renameSection: (from: string, to: string) => Promise<void>;
  deleteSection: (section: string) => Promise<void>;
  saveSectionDescription: (section: string, description: string) => Promise<void>;

  createProject: (input: {
    name: string;
    code?: string;
    status?: string;
    folder?: string;
  }) => Promise<string>;
  createFolder: (folder: string) => Promise<string>;
  updateProjectMeta: (input: {
    name?: string;
    code?: string;
    status?: string;
    description?: string;
    tags?: string[];
  }) => Promise<void>;
  /** 在项目总览中直接增删某个项目的标签（不要求该项目处于选中状态）。 */
  setProjectTags: (projectId: string, tags: string[]) => Promise<void>;
}

/** 已归档 / 已终止项目的写入守卫：除项目信息外的内容一律只读。 */
function lockedProject(state: AppState): boolean {
  return isLockedProjectStatus(state.project?.status);
}

function lockedProjectById(state: AppState, projectId: string): boolean {
  if (projectId === state.activeId) return lockedProject(state);
  return isLockedProjectStatus(
    state.projects.find((project) => project.id === projectId)?.status,
  );
}

let booted = false;
let projectSeq = 0;
let vaultNoteSeq = 0;
let markdownHydratePromise: Promise<void> | null = null;
const MARKDOWN_LINE_WIDTH_KEY = 'wbs.markdown.limitLineWidth';

function readMarkdownLimitLineWidth(): boolean {
  try {
    return window.localStorage.getItem(MARKDOWN_LINE_WIDTH_KEY) !== '0';
  } catch {
    return true;
  }
}

const VAULT_NOTE_RESET = {
  vaultEditing: false,
  vaultNoteId: null,
  vaultNoteContent: '',
  vaultNoteSaved: '',
  vaultNoteLoading: false,
  vaultNoteSaving: false,
  vaultCanUndo: false,
  vaultCanRedo: false,
} as const;

const VIEW_MODES: ViewMode[] = ['board', 'list', 'gantt', 'detail'];

const DETAIL_TAB_KEY = 'wbs.detailTab';

function isViewMode(value: unknown): value is ViewMode {
  return typeof value === 'string' && VIEW_MODES.includes(value as ViewMode);
}

function initialView(): ViewMode {
  try {
    const requested = new URLSearchParams(window.location.search).get('view');
    // 兼容旧链接 ?view=intro 等：统一进入「详情」，子项由 initialDetailTab 定位。
    if (isProjectPageKey(requested)) return 'detail';
    if (isViewMode(requested)) return requested;
    const stored = localStorage.getItem('wbs.view');
    if (isProjectPageKey(stored)) return 'detail';
    return isViewMode(stored) ? stored : 'board';
  } catch {
    return 'board';
  }
}

function initialDetailTab(): string {
  try {
    const requested = new URLSearchParams(window.location.search).get('view');
    if (isProjectPageKey(requested)) return requested;
    return localStorage.getItem(DETAIL_TAB_KEY) || 'overview';
  } catch {
    return 'overview';
  }
}

function initialSidebarCollapsed(): boolean {
  try {
    return localStorage.getItem('wbs.sidebarCollapsed') === '1';
  } catch {
    return false;
  }
}

function initialSidebarAutoHide(): boolean {
  try {
    return localStorage.getItem('wbs.sidebarAutoHide') === '1';
  } catch {
    return false;
  }
}

/** Sidebar width is user-resizable; keep it inside a sane band. */
export const SIDEBAR_MIN_WIDTH = 200;
export const SIDEBAR_MAX_WIDTH = 420;
export const SIDEBAR_DEFAULT_WIDTH = 226;

export function clampSidebarWidth(width: number): number {
  if (!Number.isFinite(width)) return SIDEBAR_DEFAULT_WIDTH;
  return Math.min(SIDEBAR_MAX_WIDTH, Math.max(SIDEBAR_MIN_WIDTH, Math.round(width)));
}

function initialSidebarWidth(): number {
  try {
    const stored = Number(localStorage.getItem('wbs.sidebarWidth'));
    return stored ? clampSidebarWidth(stored) : SIDEBAR_DEFAULT_WIDTH;
  } catch {
    return SIDEBAR_DEFAULT_WIDTH;
  }
}

const BOARD_TYPES_KEY = 'wbs.boardTypes';

function initialBoardTypes(): TaskTypeFilter {
  try {
    const raw = localStorage.getItem(BOARD_TYPES_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<TaskTypeFilter>;
      return {
        plain: parsed.plain !== false,
        title: parsed.title !== false,
        version: parsed.version !== false,
        versionChildren: parsed.versionChildren !== false,
      };
    }
    // 旧版本只存了「是否含标题类型」，迁移成完整的三类开关。
    if (localStorage.getItem('wbs.boardTitles') === '0') {
      return { ...DEFAULT_TASK_TYPES, title: false };
    }
    return { ...DEFAULT_TASK_TYPES };
  } catch {
    return { ...DEFAULT_TASK_TYPES };
  }
}

function syncPageUrl(projectId: string | null, page: PageMode): void {
  try {
    const url = new URL(window.location.href);
    if (projectId) {
      url.searchParams.set('project', projectId);
      url.searchParams.delete('page');
    } else {
      url.searchParams.delete('project');
      url.searchParams.delete('task');
      if (page === 'overview') url.searchParams.set('page', 'overview');
      else if (page === 'vault') url.searchParams.set('page', 'vault');
      else if (page === 'markdown') url.searchParams.set('page', 'markdown');
      else url.searchParams.delete('page');
    }
    window.history.replaceState(null, '', url);
  } catch {
    /* ignore */
  }
}

const VAULT_TOKEN_KEY = 'wbs.vault.token';
const VAULT_LAST_NOTE_KEY = 'wbs.vault.lastNote';

function readVaultToken(): string {
  try {
    return window.sessionStorage.getItem(VAULT_TOKEN_KEY) ?? '';
  } catch {
    return '';
  }
}

function writeVaultToken(token: string | null): void {
  try {
    if (token) window.sessionStorage.setItem(VAULT_TOKEN_KEY, token);
    else window.sessionStorage.removeItem(VAULT_TOKEN_KEY);
  } catch {
    /* sessionStorage 不可用时仅保留内存令牌 */
  }
  setVaultToken(token);
}

function readLastVaultNoteId(): string | null {
  try {
    return window.localStorage.getItem(VAULT_LAST_NOTE_KEY) || null;
  } catch {
    return null;
  }
}

function writeLastVaultNoteId(id: string | null): void {
  try {
    if (id) window.localStorage.setItem(VAULT_LAST_NOTE_KEY, id);
    else window.localStorage.removeItem(VAULT_LAST_NOTE_KEY);
  } catch {
    /* localStorage 不可用时仅保留内存记录 */
  }
}

function storedMarkdownTab(tab: MarkdownTab): StoredMarkdownTab {
  return {
    id: tab.id,
    fileName: tab.fileName,
    content: tab.content,
    savedContent: tab.savedContent,
    source: tab.source,
    encoding: tab.encoding,
    eol: tab.eol,
    lastModified: tab.lastModified,
    size: tab.size,
  };
}

/** 把会话写入本地持久化（正文防抖，结构变化立即保存；文件句柄另存）。 */
function persistMarkdownState(
  tabs: MarkdownTab[],
  activeId: string | null,
  immediate = false,
): void {
  const handles: Record<string, MarkdownFileHandle> = {};
  for (const tab of tabs) {
    if (tab.handle) handles[tab.id] = tab.handle;
  }
  scheduleMarkdownSessionSave(
    {
      tabs: tabs.map(storedMarkdownTab),
      activeId,
      handles,
    },
    immediate,
  );
}

async function readMarkdownSources(sources: MarkdownSource[]): Promise<{
  opened: MarkdownOpenedFile[];
  skipped: Array<{ name: string; reason: string }>;
}> {
  const opened: MarkdownOpenedFile[] = [];
  const skipped: Array<{ name: string; reason: string }> = [];
  // 多选文件并行读取（保留选择顺序），避免大文件逐个排队等待。
  const results = await Promise.all(
    sources.map(async (source) => {
      try {
        const file =
          source.kind === 'handle'
            ? await readMarkdownHandle(source.handle)
            : await readMarkdownFile(source.file);
        return { ok: true as const, file };
      } catch (error) {
        return {
          ok: false as const,
          name: source.fileName || '未命名文件',
          reason: error instanceof Error ? error.message : '无法读取文件',
        };
      }
    }),
  );
  for (const result of results) {
    if (result.ok) opened.push(result.file);
    else skipped.push({ name: result.name, reason: result.reason });
  }
  return { opened, skipped };
}

async function sameMarkdownFile(
  tab: MarkdownTab,
  opened: MarkdownOpenedFile,
): Promise<boolean> {
  if (tab.handle && opened.handle) {
    if (tab.handle === opened.handle) return true;
    if (tab.handle.isSameEntry) {
      try {
        if (await tab.handle.isSameEntry(opened.handle)) return true;
      } catch {
        /* 句柄比较失败时退回文件名 + 时间戳比较 */
      }
    }
  }
  if (tab.fileName !== opened.fileName) return false;
  if (tab.lastModified !== undefined && opened.lastModified !== undefined) {
    return tab.lastModified === opened.lastModified && tab.size === opened.size;
  }
  return true;
}

async function applyOpenedMarkdown(
  currentTabs: MarkdownTab[],
  opened: MarkdownOpenedFile[],
): Promise<{ tabs: MarkdownTab[]; activeId: string | null; added: number; activated: number }> {
  const tabs = [...currentTabs];
  let activeId: string | null = null;
  let added = 0;
  let activated = 0;

  for (const file of opened) {
    let existingIndex = -1;
    for (let index = 0; index < tabs.length; index += 1) {
      if (await sameMarkdownFile(tabs[index], file)) {
        existingIndex = index;
        break;
      }
    }
    if (existingIndex >= 0) {
      const existing = tabs[existingIndex];
      activated += 1;
      activeId = existing.id;
      // 没改过且不在编辑态：刷新为磁盘最新内容；有草稿时保留草稿只切换页签。
      if (!existing.editing && existing.content === existing.savedContent) {
        tabs[existingIndex] = {
          ...existing,
          fileName: file.fileName,
          content: file.content,
          savedContent: file.content,
          encoding: file.format.encoding,
          eol: file.format.eol,
          lastModified: file.lastModified,
          size: file.size,
          handle: file.handle ?? existing.handle,
        };
      }
      continue;
    }
    const tab: MarkdownTab = {
      id: createMarkdownTabId(),
      fileName: file.fileName,
      content: file.content,
      savedContent: file.content,
      editing: false,
      source: false,
      encoding: file.format.encoding,
      eol: file.format.eol,
      lastModified: file.lastModified,
      size: file.size,
      handle: file.handle,
    };
    tabs.push(tab);
    added += 1;
    activeId = tab.id;
  }

  return { tabs, activeId, added, activated };
}

export const useStore = create<AppState>((set, get) => ({
  page: 'overview',
  projects: [],
  folders: [],
  activeId: null,
  project: null,
  dataDir: '',
  builtAt: undefined,
  sidebarCollapsed: initialSidebarCollapsed(),
  sidebarAutoHide: initialSidebarAutoHide(),
  sidebarWidth: initialSidebarWidth(),
  projectDetailOpen: false,
  projectDetailId: null,
  loadingProjects: true,
  loadingProject: false,
  error: null,
  view: initialView(),
  detailTab: initialDetailTab(),
  boardTypes: initialBoardTypes(),
  ganttHidden: {},
  listColumns: loadListColumns(),
  filters: { ...DEFAULT_FILTERS },
  collapsed: {},
  collapsedGroups: {},
  highlightTaskId: null,
  depPeek: null,
  drawerTaskId: null,
  createDraft: { open: false, parentId: null },
  newProjectOpen: false,
  newProjectFolder: '',
  newFolderOpen: false,
  projectEditOpen: false,
  sectionModalOpen: false,
  settingsOpen: false,
  shortcuts: loadShortcuts(),
  appearance: loadAppearance(),
  brand: loadBrand(),
  statuses: loadStatuses(),
  taskStatuses: loadTaskStatuses(),
  vault: loadVault(),
  ima: loadIma(),
  vaultDir: '',
  vaultDefaultDir: '',
  vaultInitialized: false,
  vaultUnlocked: false,
  vaultRecoveryEnabled: false,
  vaultNotes: [],
  vaultFolders: [],
  vaultActiveNoteId: null,
  vaultLastNoteId: readLastVaultNoteId(),
  vaultLoading: false,
  vaultPendingNew: null,
  vaultImageFolded: true,
  vaultInsertImagesTick: 0,
  vaultToggleFoldTick: 0,
  vaultReplaceTick: 0,
  vaultUndoTick: 0,
  vaultRedoTick: 0,
  markdownTabs: [],
  markdownActiveId: null,
  markdownHydrated: false,
  markdownSaving: false,
  markdownCanUndo: false,
  markdownCanRedo: false,
  markdownUndoTick: 0,
  markdownRedoTick: 0,
  markdownCloseRequestId: null,
  markdownLimitLineWidth: readMarkdownLimitLineWidth(),
  setMarkdownLimitLineWidth: (limit) => {
    try {
      window.localStorage.setItem(MARKDOWN_LINE_WIDTH_KEY, limit ? '1' : '0');
    } catch {
      /* 本地存储不可用时仅当前会话生效 */
    }
    set({ markdownLimitLineWidth: limit });
  },
  sidebarReveal: null,
  overviewTab: loadOverviewTab(),
  ...VAULT_NOTE_RESET,

  init: async () => {
    if (booted) return;
    booted = true;
    set({ loadingProjects: true, error: null });
    setVaultToken(readVaultToken());

    try {
      const [projects, folders, config] = await Promise.all([
        api.listProjects(),
        api.listFolders(),
        api.config(),
      ]);
      set({
        projects,
        folders,
        dataDir: config.dataDir,
        builtAt: config.builtAt,
        loadingProjects: false,
      });

      // Server config is the source of truth (shared across browsers). The
      // localStorage cache above is only used for the very first paint.
      if (config.settings) {
        const serverSettings = normalizeSettings(config.settings);
        cacheSettings(serverSettings);
        set({
          appearance: serverSettings.appearance,
          brand: serverSettings.brand,
          statuses: serverSettings.statuses,
          taskStatuses: serverSettings.taskStatuses,
          vault: serverSettings.vault,
          ima: serverSettings.ima,
        });
      }

      void get().loadVaultState();
      void get().hydrateMarkdownSession();

      const params = new URLSearchParams(window.location.search);
      const requestedProject = params.get('project');
      const requestedPage = params.get('page');
      const projectExists =
        requestedProject && projects.some((project) => project.id === requestedProject);

      if (requestedPage === 'markdown') {
        projectSeq++;
        set({
          page: 'markdown',
          activeId: null,
          project: null,
          loadingProject: false,
        });
      } else if (requestedPage === 'vault') {
        projectSeq++;
        set({
          page: 'vault',
          activeId: null,
          project: null,
          loadingProject: false,
        });
      } else if (projectExists && requestedPage !== 'overview') {
        await get().selectProject(requestedProject!);
      } else {
        projectSeq++;
        set({
          page: 'overview',
          activeId: null,
          project: null,
          loadingProject: false,
        });
      }
    } catch (error) {
      booted = false;
      set({
        loadingProjects: false,
        loadingProject: false,
        error: (error as Error).message,
      });
    }
  },

  refreshProjects: async () => {
    try {
      const [projects, folders] = await Promise.all([
        api.listProjects(),
        api.listFolders(),
      ]);
      set({ projects, folders });

      const { page, activeId } = get();
      const activeExists =
        activeId && projects.some((project) => project.id === activeId);

      if (page === 'project' && (!activeId || !activeExists)) {
        projectSeq++;
        syncPageUrl(null, 'overview');
        set({
          page: 'overview',
          activeId: null,
          project: null,
          loadingProject: false,
          drawerTaskId: null,
        });
      }
    } catch (error) {
      set({ error: (error as Error).message });
    }
  },

  refreshActive: async (silent = false) => {
    const id = get().activeId;
    if (!id) return;
    const seq = ++projectSeq;
    if (!silent) set({ loadingProject: true });

    try {
      const project = await api.getProject(id);
      if (seq !== projectSeq || get().activeId !== id) return;
      set({ project, loadingProject: false });
    } catch (error) {
      if (seq !== projectSeq || get().activeId !== id) return;
      if (!silent) {
        set({ loadingProject: false, error: (error as Error).message });
      }
    }
  },

  reorderProjects: async (ids) => {
    await api.reorderProjects(ids);
    await get().refreshProjects();
  },

  moveProjectToFolder: async (projectId, folder) => {
    const result = await api.moveProject(projectId, folder);
    const { activeId, page } = get();
    await get().refreshProjects();
    // Moving encodes a new relative path into the id. If the moved project was
    // open, follow it to its new id so the view keeps working.
    if (activeId === projectId && result.id !== projectId) {
      syncPageUrl(result.id, page);
      set({ activeId: result.id });
      await get().refreshActive(true);
    }
    return result.id;
  },

  reorderFolders: async (folders) => {
    const ordered = await api.reorderFolders(folders);
    set({ folders: ordered });
  },

  renameFolder: async (from, to) => {
    const { activeId, projects } = get();
    const active = projects.find((project) => project.id === activeId);
    const oldPath = active?.path ?? '';
    const result = await api.renameFolder(from, to);
    await get().refreshProjects();
    set({ folders: result.folders });

    // Ids encode relative paths; follow the open project to its new id.
    if (active && (oldPath === from || oldPath.startsWith(`${from}/`))) {
      const newPath = to + oldPath.slice(from.length);
      const next = get().projects.find((project) => project.path === newPath);
      if (next) {
        syncPageUrl(next.id, 'project');
        set({ activeId: next.id });
        await get().refreshActive(true);
      }
    }
  },

  deleteFolder: async (folder) => {
    const { activeId, projects } = get();
    const active = projects.find((project) => project.id === activeId);
    const oldPath = active?.path ?? '';
    const result = await api.deleteFolder(folder);
    await get().refreshProjects();
    set({ folders: result.folders });

    if (active && oldPath.startsWith(`${folder}/`)) {
      const newPath = oldPath.slice(folder.length + 1);
      const next = get().projects.find((project) => project.path === newPath);
      if (next) {
        syncPageUrl(next.id, 'project');
        set({ activeId: next.id });
        await get().refreshActive(true);
      }
    }
  },

  refreshAll: async () => {
    await get().refreshProjects();
    const { page, activeId } = get();
    if (page === 'project' && activeId) {
      await get().refreshActive(true);
    } else if (page === 'vault') {
      await get().loadVaultState();
    }
  },

  selectProject: async (id) => {
    const seq = ++projectSeq;
    syncPageUrl(id, 'project');
    set({
      page: 'project',
      activeId: id,
      project: null,
      loadingProject: true,
      drawerTaskId: null,
      projectEditOpen: false,
      sectionModalOpen: false,
      createDraft: { open: false, parentId: null },
      ganttHidden: {},
      error: null,
    });

    try {
      const project = await api.getProject(id);
      if (seq !== projectSeq || get().activeId !== id) return;
      set({ project, loadingProject: false });
    } catch (error) {
      if (seq !== projectSeq || get().activeId !== id) return;
      set({
        project: null,
        loadingProject: false,
        error: (error as Error).message,
      });
    }
  },

  showOverview: () => {
    projectSeq++;
    syncPageUrl(null, 'overview');
    set({
      page: 'overview',
      activeId: null,
      project: null,
      loadingProject: false,
      drawerTaskId: null,
      projectEditOpen: false,
      sectionModalOpen: false,
      createDraft: { open: false, parentId: null },
      error: null,
    });
  },

  setOverviewTab: (tab) => {
    set({ overviewTab: tab });
    try {
      localStorage.setItem(OVERVIEW_TAB_KEY, tab);
    } catch {
      /* storage may be unavailable */
    }
  },

  openVaultPage: () => {
    projectSeq++;
    syncPageUrl(null, 'vault');
    set({
      page: 'vault',
      activeId: null,
      project: null,
      loadingProject: false,
      drawerTaskId: null,
      projectEditOpen: false,
      sectionModalOpen: false,
      createDraft: { open: false, parentId: null },
      vaultPendingNew: null,
      error: null,
    });
    void get().loadVaultState();
  },

  openMarkdownPage: () => {
    projectSeq++;
    syncPageUrl(null, 'markdown');
    set({
      page: 'markdown',
      activeId: null,
      project: null,
      loadingProject: false,
      drawerTaskId: null,
      projectEditOpen: false,
      sectionModalOpen: false,
      createDraft: { open: false, parentId: null },
      error: null,
    });
    void get().hydrateMarkdownSession();
  },

  hydrateMarkdownSession: async () => {
    if (get().markdownHydrated) return;
    if (markdownHydratePromise) return markdownHydratePromise;
    markdownHydratePromise = (async () => {
      const session = await loadMarkdownSession();
      if (session) {
        const tabs: MarkdownTab[] = session.tabs.map((tab) => ({
          id: tab.id,
          fileName: tab.fileName,
                content: tab.content,
          savedContent: tab.savedContent,
          editing: false,
          source: false,
          encoding: tab.encoding ?? 'utf-8',
          eol: tab.eol ?? 'lf',
          lastModified: tab.lastModified,
          size: tab.size,
          handle: tab.handle,
        }));
        const activeId =
          session.activeId && tabs.some((tab) => tab.id === session.activeId)
            ? session.activeId
            : (tabs[0]?.id ?? null);
        set({
          markdownTabs: tabs,
          markdownActiveId: activeId,
          markdownHydrated: true,
          markdownCanUndo: false,
          markdownCanRedo: false,
        });
      } else {
        set({ markdownHydrated: true });
      }
    })()
      .catch(() => {
        set({ markdownHydrated: true });
      })
      .finally(() => {
        markdownHydratePromise = null;
      });
    return markdownHydratePromise;
  },

  openMarkdownPicker: async () => {
    let sources: MarkdownSource[] | null = null;
    try {
      sources = await pickMarkdownSources();
    } catch (error) {
      return {
        added: 0,
        activated: 0,
        skipped: [
          {
            name: '',
            reason: error instanceof Error ? error.message : '打开文件选择器失败',
          },
        ],
      };
    }
    if (!sources || !sources.length) return null;
    const { opened, skipped } = await readMarkdownSources(sources);
    const summary: MarkdownOpenSummary = { added: 0, activated: 0, skipped };
    if (opened.length) {
      const applied = await applyOpenedMarkdown(get().markdownTabs, opened);
      summary.added = applied.added;
      summary.activated = applied.activated;
      if (applied.added || applied.activated) {
        set({
          markdownTabs: applied.tabs,
          markdownActiveId: applied.activeId ?? get().markdownActiveId,
          markdownCloseRequestId: null,
        });
        persistMarkdownState(get().markdownTabs, get().markdownActiveId, true);
      }
    }
    return summary;
  },

  importMarkdownFiles: async (files) => {
    if (!files.length) return { added: 0, activated: 0, skipped: [] };
    const sources: MarkdownSource[] = files.map((file) => ({
      kind: 'file' as const,
      file,
      fileName: file.name,
    }));
    const { opened, skipped } = await readMarkdownSources(sources);
    const summary: MarkdownOpenSummary = { added: 0, activated: 0, skipped };
    if (opened.length) {
      const applied = await applyOpenedMarkdown(get().markdownTabs, opened);
      summary.added = applied.added;
      summary.activated = applied.activated;
      if (applied.added || applied.activated) {
        set({
          markdownTabs: applied.tabs,
          markdownActiveId: applied.activeId ?? get().markdownActiveId,
          markdownCloseRequestId: null,
        });
        persistMarkdownState(get().markdownTabs, get().markdownActiveId, true);
      }
    }
    return summary;
  },

  closeMarkdownTab: (id) => {
    const state = get();
    const index = state.markdownTabs.findIndex((tab) => tab.id === id);
    if (index < 0) return;
    const tabs = state.markdownTabs.filter((tab) => tab.id !== id);
    let activeId = state.markdownActiveId;
    if (activeId === id) {
      activeId = tabs[Math.min(index, tabs.length - 1)]?.id ?? null;
    }
    set({
      markdownTabs: tabs,
      markdownActiveId: activeId,
      markdownCloseRequestId:
        state.markdownCloseRequestId === id ? null : state.markdownCloseRequestId,
      ...(activeId === null ? { markdownCanUndo: false, markdownCanRedo: false } : {}),
    });
    persistMarkdownState(tabs, activeId, true);
  },

  requestMarkdownCloseTab: (id) => {
    const tab = get().markdownTabs.find((item) => item.id === id);
    if (!tab) return;
    if (tab.content !== tab.savedContent) {
      set({ markdownCloseRequestId: id });
      return;
    }
    get().closeMarkdownTab(id);
  },

  cancelMarkdownCloseRequest: () => set({ markdownCloseRequestId: null }),

  setMarkdownActive: (id) => {
    const state = get();
    if (state.markdownActiveId === id) return;
    if (!state.markdownTabs.some((tab) => tab.id === id)) return;
    set({
      markdownActiveId: id,
      markdownCloseRequestId: null,
      markdownCanUndo: false,
      markdownCanRedo: false,
    });
    persistMarkdownState(state.markdownTabs, id, true);
  },

  reorderMarkdownTabs: (sourceId, targetId, position) => {
    const state = get();
    if (sourceId === targetId) return;
    const tabs = [...state.markdownTabs];
    const from = tabs.findIndex((tab) => tab.id === sourceId);
    if (from < 0) return;
    if (!tabs.some((tab) => tab.id === targetId)) return;
    const [moved] = tabs.splice(from, 1);
    const targetIndex = tabs.findIndex((tab) => tab.id === targetId);
    if (targetIndex < 0) return;
    tabs.splice(position === 'before' ? targetIndex : targetIndex + 1, 0, moved);
    set({ markdownTabs: tabs });
    persistMarkdownState(tabs, state.markdownActiveId, true);
  },

  setMarkdownTabContent: (id, content) => {
    const state = get();
    let changed = false;
    const tabs = state.markdownTabs.map((tab) => {
      if (tab.id !== id || tab.content === content) return tab;
      changed = true;
      return { ...tab, content };
    });
    if (!changed) return;
    set({ markdownTabs: tabs });
    persistMarkdownState(tabs, state.markdownActiveId, false);
  },

  beginMarkdownEdit: (id) => {
    const state = get();
    if (!state.markdownTabs.some((tab) => tab.id === id)) return;
    const tabs = state.markdownTabs.map((tab) =>
      tab.id === id ? { ...tab, editing: true, source: false } : tab,
    );
    set({
      markdownTabs: tabs,
      markdownActiveId: id,
      markdownCloseRequestId: null,
      markdownCanUndo: false,
      markdownCanRedo: false,
    });
    persistMarkdownState(tabs, id, true);
  },

  cancelMarkdownEdit: (id) => {
    const state = get();
    const tabs = state.markdownTabs.map((tab) =>
      tab.id === id
        ? { ...tab, editing: false, source: false, content: tab.savedContent }
        : tab,
    );
    set({
      markdownTabs: tabs,
      markdownCanUndo: false,
      markdownCanRedo: false,
    });
    persistMarkdownState(tabs, state.markdownActiveId, true);
  },

  toggleMarkdownSource: (id) => {
    const state = get();
    let changed = false;
    const tabs = state.markdownTabs.map((tab) => {
      if (tab.id !== id) return tab;
      changed = true;
      return { ...tab, source: !tab.source };
    });
    if (!changed) return;
    set({ markdownTabs: tabs });
    persistMarkdownState(tabs, state.markdownActiveId, true);
  },

  saveMarkdownTab: async (id, options = {}) => {
    const state = get();
    const tab = state.markdownTabs.find((item) => item.id === id);
    if (!tab || state.markdownSaving) return false;
    const asNew = options.asNew === true;
    const content = tab.content;
    if (!asNew && content === tab.savedContent) return true;
    set({ markdownSaving: true });
    try {
      const format = { encoding: tab.encoding, eol: tab.eol };
      let targetHandle: MarkdownFileHandle | undefined;
      let fileName = tab.fileName;

      if (asNew || !tab.handle) {
        const target = await pickMarkdownSaveTarget(tab.fileName);
        if (!target) return false;
        if (target.kind === 'download') {
          downloadMarkdownFile(target.fileName, content, format);
          const blob = encodeMarkdownBlob(content, format);
          const current = get();
          const tabs = current.markdownTabs.map((item) =>
            item.id === id
              ? {
                  ...item,
                  fileName: target.fileName,
                  savedContent: content,
                  editing: false,
                  source: false,
                  lastModified: Date.now(),
                  size: blob.size,
                }
              : item,
          );
          set({ markdownTabs: tabs });
          persistMarkdownState(tabs, get().markdownActiveId, true);
          return true;
        }
        targetHandle = target.handle;
        fileName = target.handle.name || fileName;
      } else {
        targetHandle = tab.handle;
      }

      const written = await writeMarkdownHandle(targetHandle!, content, format);
      const current = get();
      const tabs = current.markdownTabs.map((item) =>
        item.id === id
          ? {
              ...item,
              handle: targetHandle,
              fileName,
              savedContent: content,
              editing: false,
              source: false,
              lastModified: written.lastModified,
              size: written.size,
            }
          : item,
      );
      set({ markdownTabs: tabs });
      persistMarkdownState(tabs, get().markdownActiveId, true);
      return true;
    } finally {
      set({ markdownSaving: false });
    }
  },

  requestMarkdownUndo: () => {
    set((state) => ({ markdownUndoTick: state.markdownUndoTick + 1 }));
  },

  requestMarkdownRedo: () => {
    set((state) => ({ markdownRedoTick: state.markdownRedoTick + 1 }));
  },

  setMarkdownHistoryFlags: (canUndo, canRedo) => {
    set((state) =>
      state.markdownCanUndo === canUndo && state.markdownCanRedo === canRedo
        ? {}
        : { markdownCanUndo: canUndo, markdownCanRedo: canRedo },
    );
  },

  flushMarkdownSession: () => {
    flushMarkdownSessionSave();
  },

  openVaultNote: (id) => {
    projectSeq++;
    syncPageUrl(null, 'vault');
    writeLastVaultNoteId(id);
    set({
      page: 'vault',
      activeId: null,
      project: null,
      loadingProject: false,
      drawerTaskId: null,
      vaultActiveNoteId: id,
      vaultLastNoteId: id,
      vaultPendingNew: null,
      error: null,
    });
    void get().loadVaultState();
  },

  enterVault: () => {
    const state = get();
    if (!state.vault.enabled) return;
    if (!state.vaultUnlocked) {
      state.openVaultPage();
      return;
    }
    const exists = (id: string | null): id is string =>
      !!id && state.vaultNotes.some((note) => note.id === id);
    const target = exists(state.vaultLastNoteId)
      ? state.vaultLastNoteId
      : exists(state.vaultActiveNoteId)
        ? state.vaultActiveNoteId
        : state.vaultNotes[0]?.id ?? null;
    if (target) state.openVaultNote(target);
    else state.openVaultPage();
  },

  requestNewVaultNote: (folder = '') => {
    set({ vaultPendingNew: { folder } });
  },

  clearVaultNewRequest: () => {
    set({ vaultPendingNew: null });
  },

  markVaultLocked: () => {
    vaultNoteSeq++;
    writeVaultToken(null);
    set({
      vaultUnlocked: false,
      vaultActiveNoteId: null,
      vaultPendingNew: null,
      ...VAULT_NOTE_RESET,
    });
  },

  loadVaultState: async () => {
    set({ vaultLoading: true });
    try {
      const state = await api.vaultState();
      const hadToken = readVaultToken();
      if (!state.unlocked && hadToken) writeVaultToken(null);
      if (!state.unlocked) vaultNoteSeq++;
      set({
        vaultDir: state.dir,
        vaultDefaultDir: state.defaultDir,
        vaultInitialized: state.initialized,
        vaultUnlocked: state.unlocked,
        vaultRecoveryEnabled: state.recoveryEnabled,
        vaultNotes: state.notes,
        vaultFolders: state.folders ?? [],
        vaultLoading: false,
        ...(state.unlocked ? {} : VAULT_NOTE_RESET),
        ...(state.initialized
          ? {}
          : { vaultActiveNoteId: null }),
      });
    } catch {
      set({ vaultLoading: false });
    }
  },

  vaultSetup: async (password, enableRecovery) => {
    const result = await api.vaultSetup(password, enableRecovery);
    writeVaultToken(result.token);
    set({ vaultActiveNoteId: null });
    await get().loadVaultState();
    return { recoveryKey: result.recoveryKey };
  },

  vaultUnlock: async (password) => {
    try {
      const result = await api.vaultUnlock(password);
      writeVaultToken(result.token);
    } catch (error) {
      if ((error as { code?: string }).code === 'vault_locked') get().markVaultLocked();
      throw error;
    }
    await get().loadVaultState();
  },

  vaultLock: async () => {
    try {
      if (readVaultToken()) await api.vaultLock();
    } catch {
      /* 即使服务端已失效也继续清理本地令牌 */
    }
    writeVaultToken(null);
    vaultNoteSeq++;
    set({ vaultUnlocked: false, vaultActiveNoteId: null, ...VAULT_NOTE_RESET });
  },

  vaultReset: async (recoveryKey, newPassword) => {
    const result = await api.vaultReset(recoveryKey, newPassword);
    writeVaultToken(result.token);
    await get().loadVaultState();
    return { recoveryKey: result.recoveryKey };
  },

  vaultCreateNote: async (title, content, folder = '') => {
    const note = await api.vaultCreateNote(title, content, folder);
    writeLastVaultNoteId(note.id);
    set({ vaultActiveNoteId: note.id, vaultLastNoteId: note.id });
    await get().loadVaultState();
    return note;
  },

  vaultDeleteNote: async (id) => {
    await api.vaultDeleteNote(id);
    if (get().vaultActiveNoteId === id) set({ vaultActiveNoteId: null });
    if (get().vaultLastNoteId === id) {
      writeLastVaultNoteId(null);
      set({ vaultLastNoteId: null });
    }
    await get().loadVaultState();
  },

  reorderVaultNotes: async (ids) => {
    const previous = get().vaultNotes;
    const map = new Map(previous.map((note) => [note.id, note]));
    const optimistic = ids
      .map((id) => map.get(id))
      .filter((note): note is VaultNoteSummary => !!note);
    if (optimistic.length === previous.length) set({ vaultNotes: optimistic });
    try {
      const result = await api.vaultReorderNotes(ids);
      set({ vaultNotes: result.notes });
    } catch (error) {
      set({ vaultNotes: previous });
      throw error;
    }
  },

  moveVaultNote: async (id, folder, target) => {
    const moved = await api.vaultMoveNote(id, folder);
    // 同 fid 的重复资料用「fid:文件名」区分，移动后对外 ID 会随路径变化。
    const newId = moved.note.id;
    let notes = moved.notes;
    const ids = notes.map((note) => note.id).filter((noteId) => noteId !== newId);
    if (target && ids.includes(target.id)) {
      const targetIndex = ids.indexOf(target.id);
      ids.splice(target.position === 'before' ? targetIndex : targetIndex + 1, 0, newId);
    } else {
      // 拖到文件夹上：放到目标文件夹末尾（没有资料时追加到全局末尾）。
      let lastIndex = -1;
      for (const note of notes) {
        if (note.id === newId || note.folder !== folder) continue;
        lastIndex = ids.indexOf(note.id);
      }
      if (lastIndex >= 0) ids.splice(lastIndex + 1, 0, newId);
      else ids.push(newId);
    }
    let reorderedNotes = notes;
    try {
      const reordered = await api.vaultReorderNotes(ids);
      reorderedNotes = reordered.notes;
    } catch (error) {
      set({ vaultNotes: moved.notes, vaultFolders: moved.folders });
      throw error;
    }
    const patch: Partial<Pick<AppState, 'vaultActiveNoteId' | 'vaultLastNoteId'>> = {};
    if (newId !== id) {
      if (get().vaultActiveNoteId === id) patch.vaultActiveNoteId = newId;
      if (get().vaultLastNoteId === id) {
        patch.vaultLastNoteId = newId;
        writeLastVaultNoteId(newId);
      }
    }
    set({ vaultNotes: reorderedNotes, vaultFolders: moved.folders, ...patch });
  },

  createVaultFolder: async (folder) => {
    const result = await api.vaultCreateFolder(folder);
    set({ vaultNotes: result.notes, vaultFolders: result.folders });
  },

  renameVaultFolder: async (folder, name) => {
    const result = await api.vaultRenameFolder(folder, name);
    set({ vaultNotes: result.notes, vaultFolders: result.folders });
  },

  deleteVaultFolder: async (folder) => {
    const result = await api.vaultDeleteFolder(folder);
    set({ vaultNotes: result.notes, vaultFolders: result.folders });
  },

  loadVaultNote: async (id) => {
    const seq = ++vaultNoteSeq;
    if (!id) {
      set({ ...VAULT_NOTE_RESET });
      return;
    }
    set({ vaultNoteLoading: true, vaultEditing: false });
    try {
      const detail = await api.vaultGetNote(id);
      if (seq !== vaultNoteSeq) return;
      set({
        vaultNoteId: detail.id,
        vaultNoteContent: detail.content,
        vaultNoteSaved: detail.content,
        vaultEditing: false,
        vaultNoteLoading: false,
        vaultNoteSaving: false,
      });
    } catch (error) {
      if (seq !== vaultNoteSeq) return;
      set({ ...VAULT_NOTE_RESET });
      if ((error as { code?: string }).code === 'vault_locked') {
        get().markVaultLocked();
        throw error;
      }
      if ((error as { status?: number }).status === 404) {
        void get().loadVaultState();
        return;
      }
      throw error;
    }
  },

  beginVaultEdit: () => {
    const state = get();
    if (!state.vaultUnlocked || !state.vaultNoteId || state.vaultNoteLoading) return;
    set({ vaultEditing: true, vaultNoteContent: state.vaultNoteSaved });
  },

  setVaultNoteDraft: (text) => {
    set({ vaultNoteContent: text });
  },

  setVaultImageFolded: (folded) => {
    set({ vaultImageFolded: folded });
  },

  requestVaultInsertImages: () => {
    set((state) => ({ vaultInsertImagesTick: state.vaultInsertImagesTick + 1 }));
  },

  requestVaultToggleImageFold: () => {
    set((state) => ({ vaultToggleFoldTick: state.vaultToggleFoldTick + 1 }));
  },

  requestVaultReplace: () => {
    set((state) => ({ vaultReplaceTick: state.vaultReplaceTick + 1 }));
  },

  requestVaultUndo: () => {
    set((state) => ({ vaultUndoTick: state.vaultUndoTick + 1 }));
  },

  requestVaultRedo: () => {
    set((state) => ({ vaultRedoTick: state.vaultRedoTick + 1 }));
  },

  setVaultHistoryFlags: (canUndo, canRedo) => {
    set((state) =>
      state.vaultCanUndo === canUndo && state.vaultCanRedo === canRedo
        ? {}
        : { vaultCanUndo: canUndo, vaultCanRedo: canRedo },
    );
  },

  revealSidebarSection: (section) => {
    set((state) => ({
      sidebarReveal: {
        section,
        tick: (state.sidebarReveal?.tick ?? 0) + 1,
      },
    }));
  },

  cancelVaultEdit: () => {
    set((state) => ({
      vaultEditing: false,
      vaultNoteContent: state.vaultNoteSaved,
    }));
  },

  saveVaultNote: async () => {
    const state = get();
    const noteId = state.vaultNoteId;
    if (!noteId || state.vaultNoteSaving) return;
    const text = state.vaultNoteContent;
    if (text === state.vaultNoteSaved) return;
    set({ vaultNoteSaving: true });
    try {
      await api.vaultUpdateNote(noteId, text);
      if (get().vaultNoteId !== noteId) return;
      set((current) => ({
        vaultNoteSaving: false,
        vaultNoteSaved: text,
        vaultEditing: current.vaultNoteContent === text ? false : current.vaultEditing,
      }));
      void get().loadVaultState();
    } catch (error) {
      if (get().vaultNoteId === noteId) set({ vaultNoteSaving: false });
      if ((error as { code?: string }).code === 'vault_locked') get().markVaultLocked();
      throw error;
    }
  },

  saveProjectPage: async (key, text) => {
    if (lockedProject(get())) throw new Error('项目已归档或终止，仅可修改项目信息');
    const current = get().project;
    if (!current) return;
    const detail = await api.saveProjectPage(current.id, key, text);
    set({ project: detail });
  },

  saveDetailPages: async (pages, deleteIds = [], showDetailOverview) => {
    if (lockedProject(get())) throw new Error('项目已归档或终止，仅可修改项目信息');
    const current = get().project;
    if (!current) throw new Error('没有打开的项目');
    const detail = await api.saveDetailPages(
      current.id,
      pages,
      deleteIds,
      showDetailOverview,
    );
    set({ project: detail });
    const tab = get().detailTab;
    if (
      detail.showDetailOverview === false &&
      tab === 'overview' &&
      detail.detailPages[0]
    ) {
      get().setDetailTab(detail.detailPages[0].id);
      return detail;
    }
    if (tab !== 'overview' && !detail.detailPages.some((page) => page.id === tab)) {
      get().setDetailTab('overview');
    }
    return detail;
  },

  setDetailTab: (tab) => {
    set({ detailTab: tab });
    try {
      localStorage.setItem(DETAIL_TAB_KEY, tab);
    } catch {
      /* ignore */
    }
  },

  saveMilestoneTasks: async (ids) => {
    if (lockedProject(get())) throw new Error('项目已归档或终止，仅可修改项目信息');
    const current = get().project;
    if (!current) return;
    const detail = await api.saveMilestoneTasks(current.id, ids);
    set({ project: detail });
  },

  jumpToTask: (taskId) => {
    // 目标任务可能被筛选条件隐藏或被折叠在子层级里，跳转前先还原成完整视图。
    set({
      filters: { ...DEFAULT_FILTERS },
      collapsed: {},
      highlightTaskId: taskId,
    });
    get().setView('list');
  },

  clearTaskHighlight: () => set({ highlightTaskId: null }),

  setDepPeek: (peek) => set({ depPeek: peek }),

  setView: (view) => {
    set({ view });
    try {
      localStorage.setItem('wbs.view', view);
    } catch {
      /* ignore */
    }
  },

  setBoardType: (key, value) => {
    const next = { ...get().boardTypes, [key]: value };
    set({ boardTypes: next });
    try {
      localStorage.setItem(BOARD_TYPES_KEY, JSON.stringify(next));
    } catch {
      /* ignore */
    }
  },

  resetBoardTypes: () => {
    const next = { ...DEFAULT_TASK_TYPES };
    set({ boardTypes: next });
    try {
      localStorage.setItem(BOARD_TYPES_KEY, JSON.stringify(next));
    } catch {
      /* ignore */
    }
  },

  setGanttRowsHidden: (ids, hidden) => {
    if (ids.length === 0) return;
    set((state) => {
      const next = { ...state.ganttHidden };
      for (const id of ids) {
        if (hidden) next[id] = true;
        else delete next[id];
      }
      return { ganttHidden: next };
    });
  },

  clearGanttHidden: () => {
    if (Object.keys(get().ganttHidden).length === 0) return;
    set({ ganttHidden: {} });
  },

  setFilters: (patch) => {
    set((state) => ({ filters: { ...state.filters, ...patch } }));
  },

  resetFilters: () => {
    set({ filters: { ...DEFAULT_FILTERS } });
    // 看板的「任务类型」也是默认态：重置要把三个类型开关一起复位。
    get().resetBoardTypes();
  },

  toggleCollapsed: (id) => {
    set((state) => {
      const collapsed = { ...state.collapsed };
      if (collapsed[id]) delete collapsed[id];
      else collapsed[id] = true;
      return { collapsed };
    });
  },

  expandAll: () => set({ collapsed: {} }),

  collapseAll: () => {
    const ids = collectExpandableIds(get().project?.roots ?? []);
    set({ collapsed: Object.fromEntries(ids.map((id) => [id, true])) });
  },

  setCollapsedIds: (ids) => {
    set({ collapsed: Object.fromEntries(ids.map((id) => [id, true])) });
  },
  toggleCollapsedGroup: (key) => {
    set((state) => ({
      collapsedGroups: {
        ...state.collapsedGroups,
        [key]: !state.collapsedGroups[key],
      },
    }));
  },
  resetCollapsedGroups: () => set({ collapsedGroups: {} }),

  openTask: (id) => set({ drawerTaskId: id }),
  closeTask: () => set({ drawerTaskId: null }),

  openCreate: (parentId = null) =>
    set({ createDraft: { open: true, parentId, section: undefined } }),
  openCreateInSection: (section) =>
    set({ createDraft: { open: true, parentId: null, section } }),
  closeCreate: () => set({ createDraft: { open: false, parentId: null } }),

  openNewProject: (folder = '') => set({ newProjectOpen: true, newProjectFolder: folder }),
  closeNewProject: () => set({ newProjectOpen: false, newProjectFolder: '' }),
  openNewFolder: () => set({ newFolderOpen: true }),
  closeNewFolder: () => set({ newFolderOpen: false }),
  openProjectEdit: () => set({ projectEditOpen: true }),
  closeProjectEdit: () => set({ projectEditOpen: false }),
  openNewSection: () => set({ sectionModalOpen: true }),
  closeNewSection: () => set({ sectionModalOpen: false }),

  toggleSidebar: () => {
    const next = !get().sidebarCollapsed;
    set({ sidebarCollapsed: next, sidebarAutoHide: false });
    try {
      localStorage.setItem('wbs.sidebarCollapsed', next ? '1' : '0');
      localStorage.setItem('wbs.sidebarAutoHide', '0');
    } catch {
      /* ignore */
    }
  },

  setSidebarMode: (mode) => {
    const autoHide = mode === 'autohide';
    const collapsed = mode === 'collapse';
    set({ sidebarAutoHide: autoHide, sidebarCollapsed: collapsed });
    try {
      localStorage.setItem('wbs.sidebarAutoHide', autoHide ? '1' : '0');
      localStorage.setItem('wbs.sidebarCollapsed', collapsed ? '1' : '0');
    } catch {
      /* ignore */
    }
  },

  setSidebarWidth: (width) => {
    const next = clampSidebarWidth(width);
    if (next === get().sidebarWidth) return;
    set({ sidebarWidth: next });
    try {
      localStorage.setItem('wbs.sidebarWidth', String(next));
    } catch {
      /* ignore */
    }
  },

  setListColumn: (key, value) => {
    const next = normalizeListColumns({ ...get().listColumns, [key]: value });
    set({ listColumns: next });
    saveListColumns(next);
  },

  resetListColumns: () => {
    const next = normalizeListColumns(undefined);
    set({ listColumns: next });
    saveListColumns(next);
  },


  openSettings: () => set({ settingsOpen: true }),
  closeSettings: () => set({ settingsOpen: false }),

  setShortcut: (id, key) => {
    const target = SHORTCUT_DEFS.find((def) => def.id === id);
    if (!target || target.readOnly) return false;
    const normalized = normalizeShortcutKey(key);
    if (!normalized) return false;
    const current = get().shortcuts;
    if (
      SHORTCUT_DEFS.some((def) => def.id !== id && current[def.id] === normalized)
    ) {
      return false;
    }
    const next = { ...current, [id]: normalized };
    set({ shortcuts: next });
    saveShortcuts(next);
    return true;
  },
  resetShortcut: (id) => {
    const target = SHORTCUT_DEFS.find((def) => def.id === id);
    if (!target || target.readOnly) return;
    const current = get().shortcuts;
    const next = { ...DEFAULT_SHORTCUTS };
    for (const def of SHORTCUT_DEFS) {
      if (def.id === id) continue;
      const key = current[def.id];
      if (key && key !== DEFAULT_SHORTCUTS[id] && !Object.values(next).includes(key)) {
        next[def.id] = key;
      }
    }
    set({ shortcuts: next });
    saveShortcuts(next);
  },
  resetShortcuts: () => {
    const next = { ...DEFAULT_SHORTCUTS };
    set({ shortcuts: next });
    saveShortcuts(next);
  },

  setAppearance: (patch) => {
    const next = { ...get().appearance, ...patch };
    set({ appearance: next });
    saveAppearance(next);
    // Persist the full settings object so a partial patch never wipes the rest.
    void api
      .saveSettings({
        appearance: next,
        brand: get().brand,
        statuses: get().statuses,
        taskStatuses: get().taskStatuses,
        vault: get().vault,
        ima: get().ima,
      })
      .catch(() => {
        /* keep local value if the server is temporarily unavailable */
      });
  },

  setBrand: (patch) => {
    const next = { ...get().brand, ...patch };
    set({ brand: next });
    saveBrand(next);
    void api
      .saveSettings({
        appearance: get().appearance,
        brand: next,
        statuses: get().statuses,
        taskStatuses: get().taskStatuses,
        vault: get().vault,
        ima: get().ima,
      })
      .catch(() => {
        /* keep local value if the server is temporarily unavailable */
      });
  },

  setStatuses: (statuses) => {
    const next = normalizeProjectStatuses(statuses);
    set({ statuses: next });
    saveStatuses(next);
    void api
      .saveSettings({
        appearance: get().appearance,
        brand: get().brand,
        statuses: next,
        taskStatuses: get().taskStatuses,
        vault: get().vault,
        ima: get().ima,
      })
      .catch(() => {
        /* keep local value if the server is temporarily unavailable */
      });
  },

  setTaskStatuses: (defs) => {
    const next = normalizeTaskStatuses(defs);
    set({ taskStatuses: next });
    saveTaskStatuses(next);
    void api
      .saveSettings({
        appearance: get().appearance,
        brand: get().brand,
        statuses: get().statuses,
        taskStatuses: next,
        vault: get().vault,
        ima: get().ima,
      })
      .catch(() => {
        /* keep local value if the server is temporarily unavailable */
      });
  },

  setVault: (patch) => {
    const next = { ...get().vault, ...patch };
    set({ vault: next });
    saveVault(next);
    void api
      .saveSettings({
        appearance: get().appearance,
        brand: get().brand,
        statuses: get().statuses,
        taskStatuses: get().taskStatuses,
        vault: next,
        ima: get().ima,
      })
      .catch(() => {
        /* keep local value if the server is temporarily unavailable */
      });
  },

  setIma: (patch) => {
    const next = { ...get().ima, ...patch };
    set({ ima: next });
    saveIma(next);
    void api
      .saveSettings({
        appearance: get().appearance,
        brand: get().brand,
        statuses: get().statuses,
        taskStatuses: get().taskStatuses,
        vault: get().vault,
        ima: next,
      })
      .catch(() => {
        /* keep local value if the server is temporarily unavailable */
      });
  },

  applyRemoteSettings: (settings) => {
    const next = normalizeSettings(settings);
    // 兼容尚未升级的服务端：回传状态缺少 icon 时沿用本地已选图标，
    // 否则一次保存广播就会把图标重置为按名称推断的默认值。
    const current = get().statuses;
    const statuses = next.statuses.map((status) => {
      const local = current.find((item) => item.name === status.name);
      return local?.icon && !status.icon ? { ...status, icon: local.icon } : status;
    });
    const merged = { ...next, statuses };
    cacheSettings(merged);
    const dirChanged = merged.vault.dir !== get().vault.dir;
    const enabledChanged = merged.vault.enabled !== get().vault.enabled;
    set({
      appearance: merged.appearance,
      brand: merged.brand,
      statuses,
      taskStatuses: merged.taskStatuses,
      vault: merged.vault,
      ima: merged.ima,
    });
    if (dirChanged || enabledChanged) void get().loadVaultState();
  },

  openProjectDetail: (id) => {
    const detailId = id ?? get().activeId;
    if (!detailId) return;
    set({ projectDetailOpen: true, projectDetailId: detailId });
  },

  closeProjectDetail: () => set({ projectDetailOpen: false }),

  setDataDir: async (dataDir) => {
    const result = await api.setDataDir(dataDir);
    set({ dataDir: result.dataDir, error: null });
    projectSeq++;
    await get().refreshProjects();
    // The active project may no longer exist in the new data root; go home.
    set({
      page: 'overview',
      activeId: null,
      project: null,
      loadingProject: false,
      drawerTaskId: null,
    });
    syncPageUrl(null, 'overview');
  },

  toggleDone: async (node) => {
    const { project } = get();
    const target = project ? findTask(project.roots, node.id) : undefined;
    // 终止任务点勾选框视为「恢复并进行」：先清终止，再置为已完成。
    const next: TaskStatus =
      target && (isTerminatedTask(target.fields) || !target.done) ? 'done' : 'open';
    await get().setTaskStatus(node, next);
  },

  setTaskStatus: async (node, status) => {
    if (lockedProject(get())) throw new Error('项目已归档或终止，仅可修改项目信息');
    const { project, activeId } = get();
    if (!project || !activeId) return;

    const previous = project;
    const nextProject = structuredClone(project);
    const target = findTask(nextProject.roots, node.id);
    if (!target) return;

    const builtin = status === 'open' || status === 'done' || status === 'terminated';
    const custom = builtin ? '' : status;
    target.done = status === 'done';
    if (status === 'terminated') target.fields.terminated = '1';
    else delete target.fields.terminated;
    if (custom) target.fields.tstatus = custom;
    else delete target.fields.tstatus;
    nextProject.stats = collectStats(nextProject.roots);
    set({ project: nextProject });

    try {
      const result = await api.patchTask(activeId, node.id, {
        done: target.done,
        fields: {
          terminated: status === 'terminated' ? '1' : '',
          tstatus: custom,
        },
      });
      if (result.id !== node.id && get().drawerTaskId === node.id) {
        set({ drawerTaskId: result.id });
      }
      await get().refreshActive(true);
    } catch (error) {
      if (get().project === nextProject) set({ project: previous });
      throw error;
    }
  },

  saveFields: async (taskId, patch) => {
    if (lockedProject(get())) throw new Error('项目已归档或终止，仅可修改项目信息');
    const activeId = get().activeId;
    if (!activeId) throw new Error('尚未选择项目');

    const result = await api.patchTask(activeId, taskId, patch);
    if (get().drawerTaskId === taskId) {
      set({ drawerTaskId: result.id });
    }
    await get().refreshActive(true);
    return result.id;
  },

  toggleFocus: async (projectId, taskId, focused) => {
    if (lockedProjectById(get(), projectId)) throw new Error('项目已归档或终止，仅可修改项目信息');
    const next = !focused;
    // 关注状态变化时重置着重标记：取消关注立即清零，重新关注也不会沿用旧蝴蝶结
    // （包含历史上移除时未清理 highlight 的遗留数据）。
    await api.patchTask(projectId, taskId, {
      fields: next ? { focus: '1', highlight: '' } : { focus: '', highlight: '' },
    });
    await Promise.all([
      get().refreshProjects(),
      get().activeId === projectId ? get().refreshActive(true) : Promise.resolve(),
    ]);
    // 后台服务若还跑着旧版本，PATCH 会把 focus / highlight 字段静默丢弃：这里回读一次，
    // 把「点了没反应」变成一条明确提示，而不是什么都不发生。
    const task = findTask(get().project?.roots ?? [], taskId);
    if (task && (isFocused(task.fields) !== next || task.fields.highlight)) {
      throw new Error('标记未能保存：后台服务可能是旧版本，请重启后台服务后再试');
    }
  },

  setFocusColor: async (projectId, taskId, color) => {
    if (lockedProjectById(get(), projectId)) throw new Error('项目已归档或终止，仅可修改项目信息');
    await api.patchTask(projectId, taskId, { fields: { focusColor: color } });
    await Promise.all([
      get().refreshProjects(),
      get().activeId === projectId ? get().refreshActive(true) : Promise.resolve(),
    ]);
  },

  toggleHighlight: async (projectId, taskId, highlighted) => {
    if (lockedProjectById(get(), projectId)) throw new Error('项目已归档或终止，仅可修改项目信息');
    const next = !highlighted;
    await api.patchTask(projectId, taskId, { fields: { highlight: next ? '1' : '' } });
    await Promise.all([
      get().refreshProjects(),
      get().activeId === projectId ? get().refreshActive(true) : Promise.resolve(),
    ]);
  },

  openFocusTask: (projectId, taskId) => {
    void get()
      .selectProject(projectId)
      .then(() => {
        // 从今日关注进入任务详情时，底层页面统一落到列表视图。
        get().setView('list');
        get().openTask(taskId);
      })
      .catch(() => {
        /* selectProject already surfaces load errors */
      });
  },

  addProgress: async (taskId, text, author) => {
    if (lockedProject(get())) throw new Error('项目已归档或终止，仅可修改项目信息');
    const activeId = get().activeId;
    if (!activeId) throw new Error('尚未选择项目');

    await api.addProgress(activeId, taskId, text, author);
    await get().refreshActive(true);
  },

  updateProgress: async (taskId, line, text) => {
    if (lockedProject(get())) throw new Error('项目已归档或终止，仅可修改项目信息');
    const activeId = get().activeId;
    if (!activeId) throw new Error('尚未选择项目');

    await api.updateProgress(activeId, taskId, line, text);
    await get().refreshActive(true);
  },

  createTask: async (input) => {
    if (lockedProject(get())) throw new Error('项目已归档或终止，仅可修改项目信息');
    const activeId = get().activeId;
    if (!activeId) throw new Error('尚未选择项目');

    const result = await api.createTask(activeId, input);
    set({ createDraft: { open: false, parentId: null } });
    await Promise.all([get().refreshActive(true), get().refreshProjects()]);
    // 建完任务直接回列表查看，不再自动弹出任务详情；顺手定位并短暂高亮新任务。
    set({ drawerTaskId: null });
    get().jumpToTask(result.id);
    return result.id;
  },

  deleteTask: async (taskId) => {
    if (lockedProject(get())) throw new Error('项目已归档或终止，仅可修改项目信息');
    const activeId = get().activeId;
    if (!activeId) throw new Error('尚未选择项目');

    await api.deleteTask(activeId, taskId);
    if (get().drawerTaskId === taskId) set({ drawerTaskId: null });
    await Promise.all([get().refreshActive(true), get().refreshProjects()]);
  },

  moveTask: async (taskId, targetId, position) => {
    if (lockedProject(get())) throw new Error('项目已归档或终止，仅可修改项目信息');
    const activeId = get().activeId;
    if (!activeId) throw new Error('尚未选择项目');

    try {
      const result = await api.moveTask(activeId, taskId, { targetId, position });
      if (get().drawerTaskId === taskId && result.id !== taskId) {
        set({ drawerTaskId: result.id });
      }
      await get().refreshActive(true);
    } catch (error) {
      // The Markdown file is the source of truth; reload it so the UI never
      // keeps an optimistic order that the server rejected.
      await get().refreshActive(true);
      throw error;
    }
  },

  moveTaskToSection: async (taskId, section) => {
    if (lockedProject(get())) throw new Error('项目已归档或终止，仅可修改项目信息');
    const activeId = get().activeId;
    if (!activeId) throw new Error('尚未选择项目');

    try {
      const result = await api.moveTaskToSection(activeId, taskId, section);
      if (get().drawerTaskId === taskId && result.id !== taskId) {
        set({ drawerTaskId: result.id });
      }
      await get().refreshActive(true);
    } catch (error) {
      await get().refreshActive(true);
      throw error;
    }
  },

  createSection: async (section) => {
    if (lockedProject(get())) throw new Error('项目已归档或终止，仅可修改项目信息');
    const activeId = get().activeId;
    if (!activeId) throw new Error('尚未选择项目');
    await api.createSection(activeId, section);
    await get().refreshActive(true);
  },

  renameSection: async (from, to) => {
    if (lockedProject(get())) throw new Error('项目已归档或终止，仅可修改项目信息');
    const activeId = get().activeId;
    if (!activeId) throw new Error('尚未选择项目');
    await api.renameSection(activeId, from, to);
    await get().refreshActive(true);
  },

  deleteSection: async (section) => {
    if (lockedProject(get())) throw new Error('项目已归档或终止，仅可修改项目信息');
    const activeId = get().activeId;
    if (!activeId) throw new Error('尚未选择项目');
    await api.deleteSection(activeId, section);
    await get().refreshActive(true);
  },

  saveSectionDescription: async (section, description) => {
    if (lockedProject(get())) throw new Error('项目已归档或终止，仅可修改项目信息');
    const activeId = get().activeId;
    if (!activeId) throw new Error('尚未选择项目');
    await api.saveSectionDescription(activeId, section, description);
    await get().refreshActive(true);
  },

  createProject: async (input) => {
    const result = await api.createProject(input);
    set({ newProjectOpen: false });
    await get().refreshProjects();
    get().resetFilters();
    await get().selectProject(result.id);
    return result.id;
  },

  createFolder: async (folder) => {
    const result = await api.createFolder(folder);
    set({ newFolderOpen: false });
    await get().refreshProjects();
    return result.folder;
  },

  updateProjectMeta: async (input) => {
    const activeId = get().activeId;
    if (!activeId) throw new Error('尚未选择项目');

    await api.updateProject(activeId, input);
    set({ projectEditOpen: false });
    await Promise.all([get().refreshActive(true), get().refreshProjects()]);
  },

  setProjectTags: async (projectId, tags) => {
    // Optimistic: the overview table edits tags inline, and the Select must
    // already show the new list before the round-trip finishes — otherwise a
    // quick second edit would be computed from a stale value and drop a tag.
    const snapshot = get().projects;
    const next = tags.length ? tags : undefined;
    set({
      projects: snapshot.map((project) =>
        project.id === projectId ? { ...project, tags: next } : project,
      ),
    });
    try {
      await api.updateProject(projectId, { tags });
    } catch (error) {
      set({ projects: snapshot });
      throw error;
    }
    await get().refreshProjects();
    if (get().activeId === projectId) await get().refreshActive(true);
  },
}));
