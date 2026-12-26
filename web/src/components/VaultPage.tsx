import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  App as AntApp,
  Button,
  Checkbox,
  Empty,
  Input,
  Modal,
  Spin,
  type InputRef,
} from 'antd';
import {
  CaretDownOutlined,
  CaretRightOutlined,
  CloseOutlined,
  CopyOutlined,
  FileAddOutlined,
  LockOutlined,
  MenuFoldOutlined,
  MenuUnfoldOutlined,
  PictureOutlined,
  SettingOutlined,
  UnlockOutlined,
} from '@ant-design/icons';
import { useStore } from '../store';
import {
  cloneVaultImageClipboard,
  collectSelectionClipboard,
  deleteEditorRange,
  deleteFoldedImagesForKey,
  insertClipboardPayload,
  createImageDropMirror,
  insertPlainEditorText,
  moveFoldedImageToken,
  parseVaultImageClipboard,
  recallVaultImageClipboard,
  rememberVaultImageClipboard,
  VAULT_IMAGE_CLIPBOARD_MIME,
  type ImageDropMirror,
} from '../lib/vaultEditor';
import {
  collectVaultImageAliases,
  countFoldedVaultImages,
  expandVaultImages,
  foldVaultImages,
  foldedImageToken,
  imageFilesFromTransfer,
  listFoldedTokens,
  looksLikeImage,
  nextVaultImageAlias,
  prepareVaultImage,
  reconcileFoldedImages,
  stripVaultImageAliases,
  transferHasImageItem,
  updateFoldedImageToken,
  type FoldedVaultImage,
  type FoldedTokenInfo,
} from '../lib/vaultImages';
import { IMAGE_WIDTH_MAX } from '../lib/markdownImage';
import {
  HIGHLIGHT_BG_COLORS,
  HIGHLIGHT_FG_COLORS,
  backgroundColorEdit,
  clearStyleEdit,
  defaultHighlightEdit,
  foregroundColorEdit,
  isSelectionInCode,
  selectionHitsImageToken,
  selectionStyleState,
  type TextStyleResult,
} from '../lib/markdownHighlight';
import {
  applyFoldedStyleEdit,
  cloneVaultStyles,
  expandVaultContent,
  foldVaultContent,
  foldedStylesEqual,
  mapStylesThroughEdit,
  mapStylesThroughRangeEdit,
  normalizeVaultStyles,
  renderStyledLayerHtml,
  selectionStyleStateFolded,
  type FoldedStyleOp,
  type FoldedVaultStyle,
} from '../lib/vaultStyles';
import {
  computeHiddenBlockIndexes,
  foldedAncestorsOf,
  getHeadingLayout,
} from '../lib/headingFold';
import { renderMermaidSvg } from '../lib/vaultMermaid';
import {
  outlineDisplayIndexes,
  outlineLevelRanks,
  reorderOutline,
  splitMarkdownOutline,
  type DropPosition,
} from '../lib/vaultOutline';
import MarkdownText from './MarkdownText';
import VaultLineGutter, { type GutterLine } from './VaultLineGutter';
import { VaultCmEditor, type VaultCmHandle } from './VaultCmEditor';
import { vaultCmEnabled } from '../lib/vaultCm/flag';

interface TocItem {
  id: string;
  text: string;
  level: number;
  /** 该目录项在源文本「显示章节」数组中的位置，用于拖拽重排映射。 */
  sectionPos: number;
  /** 编辑态：标题在编辑器文本中的行下标（0 起），点击目录时跳到该行。 */
  line?: number;
}

/** 目录折叠：把扁平目录按标题层级构建成树，供同级折叠与指示线使用。 */
interface TocTreeNode {
  item: TocItem;
  depth: number;
  hasChildren: boolean;
  /** 以标题路径作为稳定标识（重排后 sectionPos 会变，路径不变）。 */
  pathKey: string;
  children: TocTreeNode[];
}

/**
 * 由扁平目录（按文档顺序）构建层级树。
 *
 * 层级按「文档中实际出现的标题级别」做相对压缩后再判定，而不是用绝对级别
 * 或「紧邻上级」：例如文档只有 # 与 ### 时，第一层级是 #、第二层级是 ###；
 * 文档存在 #、##、###、#### 时，#### 始终属于第四层级，即使它被拖到 # 后面
 * 也不会被误升为第二层级。父节点取它之前最近的、层级更浅的目录项。
 */
function buildTocTree(items: TocItem[]): TocTreeNode[] {
  const ranks = outlineLevelRanks(items.map((item) => item.level));
  const roots: TocTreeNode[] = [];
  const stack: TocTreeNode[] = [];
  for (const item of items) {
    const depth = ranks.get(item.level) ?? 0;
    while (stack.length && stack[stack.length - 1].depth >= depth) {
      stack.pop();
    }
    const parent = stack[stack.length - 1];
    const node: TocTreeNode = {
      item,
      depth,
      hasChildren: false,
      pathKey: parent ? `${parent.pathKey}\u0000${item.text}` : item.text,
      children: [],
    };
    if (parent) {
      parent.hasChildren = true;
      parent.children.push(node);
    } else {
      roots.push(node);
    }
    stack.push(node);
  }
  return roots;
}

/** 展平树为可见节点：跳过被折叠节点的子树。 */
function flattenTocTree(
  nodes: TocTreeNode[],
  collapsed: Set<string>,
  out: TocTreeNode[] = [],
): TocTreeNode[] {
  for (const node of nodes) {
    out.push(node);
    if (!collapsed.has(node.pathKey) && node.children.length) {
      flattenTocTree(node.children, collapsed, out);
    }
  }
  return out;
}

const TOC_STORAGE_KEY = 'wbs.vault.tocOpen';
const TOC_WIDTH_STORAGE_KEY = 'wbs.vault.tocWidth';
const TOC_GUIDES_STORAGE_KEY = 'wbs.vault.tocGuides';
const TOC_FOLDED_STORAGE_KEY = 'wbs.vault.tocFolded';
const LINE_NUMBER_PINNED_KEY = 'wbs.vault.lineNumbersPinned';
const TOC_WIDTH_DEFAULT = 252;
const TOC_WIDTH_MIN = 180;
const TOC_WIDTH_MAX = 480;
const EMPTY_FOLDED_HEADINGS: number[] = [];

/** 标题锚点匹配用的规范化：去掉行内样式标记，兼容阅读渲染纯文本与 Markdown 源码标题。 */
/**
 * 阅读视图滚动焦点判定：取视口顶部（定位落点 18px + 2px 容差）之上最近的可见标题。
 * 折叠隐藏的标题不参与判定；滚到文档底部时固定为最后一个可见标题。
 */
function headingIdAtScroll(scroller: HTMLElement): string | null {
  const headings = Array.from(
    scroller.querySelectorAll<HTMLElement>('[data-vault-heading="1"]'),
  ).filter((node) => !node.hidden);
  if (!headings.length) return null;
  const threshold = scroller.getBoundingClientRect().top + 20;
  let current = headings[0].id;
  headings.forEach((node) => {
    if (node.getBoundingClientRect().top <= threshold) current = node.id;
  });
  if (scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 4) {
    current = headings[headings.length - 1].id;
  }
  return current;
}

function clampTocWidth(value: number): number {
  if (!Number.isFinite(value)) return TOC_WIDTH_DEFAULT;
  return Math.max(TOC_WIDTH_MIN, Math.min(TOC_WIDTH_MAX, Math.round(value)));
}

function readTocWidth(): number {
  try {
    const raw = Number(window.localStorage.getItem(TOC_WIDTH_STORAGE_KEY));
    return raw ? clampTocWidth(raw) : TOC_WIDTH_DEFAULT;
  } catch {
    return TOC_WIDTH_DEFAULT;
  }
}

/** 文档正文（含内嵌图片 base64）的字符上限，避免超过服务端请求/导出体积限制。 */
const MAX_MARKDOWN_CHARS = 6_000_000;

function readLineNumberPinned(): boolean {
  try {
    return window.localStorage.getItem(LINE_NUMBER_PINNED_KEY) === '1';
  } catch {
    return false;
  }
}

interface ImageTokenBox {
  index: number;
  /** 相对 textarea 内容区（含 padding 起点）的偏移。 */
  x: number;
  y: number;
  width: number;
  height: number;
  alias: string;
  widthPx?: number;
}

interface ExpandedImageState {
  index: number;
  left: number;
  top?: number;
  bottom?: number;
}

interface ImageDropVisual {
  /** 吸附后的插入字符位置（目标逻辑行首或行尾）。 */
  index: number;
  before: boolean;
  /** 以下均为相对编辑区容器的像素坐标。 */
  blockTop: number;
  blockBottom: number;
  lineY: number;
  left: number;
  width: number;
}

interface ImageDragState {
  index: number;
  label: string;
  x: number;
  y: number;
  /** 吸附到真实段落后的目标位置；鼠标移出编辑区时为 null。 */
  target: ImageDropVisual | null;
}

interface VaultHistoryEntry {
  source: string;
  display: string;
  images: FoldedVaultImage[];
  styles: FoldedVaultStyle[];
  imageFolded: boolean;
  selStart: number;
  selEnd: number;
  time: number;
  mergeKey?: string;
}

/** 选中文字后的样式浮条：坐标相对 .vault-editor-body。 */
interface VaultStyleToolState {
  left: number;
  top: number;
  below: boolean;
  disabled: boolean;
  activeBg: string | null;
  activeFg: string | null;
  canClear: boolean;
}

function escapeMirrorHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/**
 * 用同字体的离屏镜像测量每个折叠占位在 textarea 中的位置，
 * 让可点击的图片卡片正好盖住占位文本（textarea 本身无法渲染内联图片）。
 */
function measureImageTokens(
  textarea: HTMLTextAreaElement,
  display: string,
  tokens: FoldedTokenInfo[],
): ImageTokenBox[] {
  if (!tokens.length) return [];
  const style = window.getComputedStyle(textarea);
  const paddingLeft = parseFloat(style.paddingLeft) || 0;
  const paddingTop = parseFloat(style.paddingTop) || 0;
  const paddingRight = parseFloat(style.paddingRight) || 0;
  const lineHeight = parseFloat(style.lineHeight) || 25.2;
  const contentWidth = Math.max(40, textarea.clientWidth - paddingLeft - paddingRight);

  const mirror = document.createElement('div');
  mirror.className = 'vault-measure';
  mirror.style.width = `${contentWidth}px`;
  mirror.style.fontFamily = style.fontFamily;
  mirror.style.fontSize = style.fontSize;
  mirror.style.fontWeight = style.fontWeight;
  mirror.style.fontStyle = style.fontStyle;
  mirror.style.letterSpacing = style.letterSpacing;
  mirror.style.lineHeight = style.lineHeight;
  mirror.style.whiteSpace = 'pre-wrap';
  mirror.style.wordBreak = 'break-word';
  mirror.style.overflowWrap = 'break-word';
  mirror.style.tabSize = (style as CSSStyleDeclaration & { tabSize?: string }).tabSize || '4';

  const spans: HTMLSpanElement[] = [];
  let cursor = 0;
  tokens.forEach((token) => {
    if (token.start > cursor) {
      mirror.appendChild(document.createTextNode(display.slice(cursor, token.start)));
    }
    const span = document.createElement('span');
    span.textContent = display.slice(token.start, token.end);
    mirror.appendChild(span);
    spans.push(span);
    cursor = token.end;
  });
  if (cursor < display.length) {
    mirror.appendChild(document.createTextNode(display.slice(cursor)));
  }

  document.body.appendChild(mirror);
  const base = mirror.getBoundingClientRect();
  const boxes = spans.map((span, index) => {
    const rect = span.getClientRects()[0] ?? span.getBoundingClientRect();
    const halfLeading = Math.max(0, (lineHeight - rect.height) / 2);
    return {
      index,
      x: paddingLeft + (rect.left - base.left),
      y: paddingTop + (rect.top - base.top) - halfLeading,
      width: rect.width,
      height: Math.max(rect.height, lineHeight),
      alias: tokens[index].alias,
      widthPx: tokens[index].width,
    };
  });
  document.body.removeChild(mirror);
  return boxes;
}

function formatModified(iso: string | undefined): string {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function errCode(error: unknown): string | undefined {
  return (error as { code?: string } | null)?.code;
}

function errText(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

function passwordHint(value: string): string {
  if (!value) return '长度不限，建议 12 位以上并混合大小写、数字与符号';
  let score = 0;
  if (value.length >= 8) score += 1;
  if (value.length >= 12) score += 1;
  if (/[a-z]/.test(value) && /[A-Z]/.test(value)) score += 1;
  if (/\d/.test(value)) score += 1;
  if (/[^A-Za-z0-9]/.test(value)) score += 1;
  if (score <= 2) return '密码强度：弱（仍可使用，建议增加长度或混合更多字符）';
  if (score <= 3) return '密码强度：中（可再加入符号或提高长度）';
  return '密码强度：强';
}

/** 恢复密钥只展示一次：必须勾选「已保存」才能关闭。 */
function RecoveryRevealModal({
  value,
  onClose,
}: {
  value: string | null;
  onClose: () => void;
}) {
  const [acked, setAcked] = useState(false);
  const [copied, setCopied] = useState(false);
  const { message } = AntApp.useApp();

  useEffect(() => {
    if (value) {
      setAcked(false);
      setCopied(false);
    }
  }, [value]);

  const copy = async () => {
    if (!value) return;
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      message.success('已复制到剪贴板');
    } catch {
      message.warning('复制失败，请手动选中复制');
    }
  };

  return (
    <Modal
      open={!!value}
      title="请立即保存恢复密钥"
      okText="我已安全保存"
      cancelText={null}
      closable={false}
      maskClosable={false}
      keyboard={false}
      okButtonProps={{ disabled: !acked }}
      cancelButtonProps={{ style: { display: 'none' } }}
      onOk={onClose}
      onCancel={onClose}
      width={560}
    >
      <p className="vault-reveal-tip">
        恢复密钥仅在此刻完整显示一次，关闭后无法再次查看。请抄写或保存到离线安全位置；
        恢复密钥本身不会写入安全堡垒目录，也不会出现在任何日志里。
      </p>
      <Input.TextArea
        className="vault-recovery-key"
        value={value ?? ''}
        readOnly
        autoSize={{ minRows: 3, maxRows: 4 }}
      />
      <div className="vault-reveal-actions">
        <Button icon={<CopyOutlined />} onClick={() => void copy()}>
          {copied ? '已复制' : '复制恢复密钥'}
        </Button>
      </div>
      <Checkbox checked={acked} onChange={(event) => setAcked(event.target.checked)}>
        我已将恢复密钥保存在离线安全的地方
      </Checkbox>
    </Modal>
  );
}

function ResetModal({
  open,
  onCancel,
  onDone,
}: {
  open: boolean;
  onCancel: () => void;
  onDone: (newRecoveryKey?: string) => void;
}) {
  const vaultReset = useStore((state) => state.vaultReset);
  const { message, modal } = AntApp.useApp();
  const [key, setKey] = useState('');
  const [pw, setPw] = useState('');
  const [pw2, setPw2] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (open) {
      setKey('');
      setPw('');
      setPw2('');
    }
  }, [open]);

  const submit = async () => {
    if (!key.trim()) {
      message.warning('请输入恢复密钥');
      return;
    }
    if (!pw) {
      message.warning('请输入新密码');
      return;
    }
    if (pw !== pw2) {
      message.warning('两次输入的新密码不一致');
      return;
    }
    setBusy(true);
    try {
      const result = await vaultReset(key, pw);
      setBusy(false);
      onDone(result.recoveryKey);
    } catch (error) {
      setBusy(false);
      message.error(errText(error, '重置失败'));
    }
  };

  return (
    <Modal
      open={open}
      title="使用恢复密钥重置密码"
      okText="重置密码"
      cancelText="取消"
      confirmLoading={busy}
      onOk={() => void submit()}
      onCancel={onCancel}
      width={480}
    >
      <p className="vault-reveal-tip">
        重置会轮换数据密钥并重新加密全部资料；若已启用恢复密钥，旧的恢复密钥将同时失效，
        并生成一份新的恢复密钥。
      </p>
      <div className="vault-form">
        <label>恢复密钥</label>
        <Input.TextArea
          value={key}
          onChange={(event) => setKey(event.target.value)}
          placeholder="XXXX-XXXX-XXXX-…（13 组 4 位）"
          autoSize={{ minRows: 2, maxRows: 3 }}
        />
        <label>新密码</label>
        <Input.Password
          value={pw}
          onChange={(event) => setPw(event.target.value)}
          placeholder="输入新密码（长度不限）"
          autoComplete="new-password"
        />
        <span className="vault-pw-hint">{passwordHint(pw)}</span>
        <label>确认新密码</label>
        <Input.Password
          value={pw2}
          onChange={(event) => setPw2(event.target.value)}
          placeholder="再次输入新密码"
          autoComplete="new-password"
        />
      </div>
    </Modal>
  );
}

export default function VaultPage() {
  const vaultEnabled = useStore((state) => state.vault.enabled);
  const initialized = useStore((state) => state.vaultInitialized);
  const unlocked = useStore((state) => state.vaultUnlocked);
  const recoveryEnabled = useStore((state) => state.vaultRecoveryEnabled);
  const notes = useStore((state) => state.vaultNotes);
  const activeNoteId = useStore((state) => state.vaultActiveNoteId);
  const lastNoteId = useStore((state) => state.vaultLastNoteId);
  const vaultDir = useStore((state) => state.vaultDir);
  const limitLineWidth = useStore((state) => state.vault.limitLineWidth !== false);
  const loading = useStore((state) => state.vaultLoading);
  const openSettings = useStore((state) => state.openSettings);
  const vaultSetup = useStore((state) => state.vaultSetup);
  const vaultUnlock = useStore((state) => state.vaultUnlock);
  const vaultCreateNote = useStore((state) => state.vaultCreateNote);
  const openVaultNote = useStore((state) => state.openVaultNote);
  const markVaultLocked = useStore((state) => state.markVaultLocked);
  const vaultPendingNew = useStore((state) => state.vaultPendingNew);
  const clearVaultNewRequest = useStore((state) => state.clearVaultNewRequest);
  const noteId = useStore((state) => state.vaultNoteId);
  const noteContent = useStore((state) => state.vaultNoteContent);
  const noteLoading = useStore((state) => state.vaultNoteLoading);
  const saving = useStore((state) => state.vaultNoteSaving);
  const editing = useStore((state) => state.vaultEditing);
  const loadVaultNote = useStore((state) => state.loadVaultNote);
  const setVaultNoteDraft = useStore((state) => state.setVaultNoteDraft);
  const saveVaultNote = useStore((state) => state.saveVaultNote);
  const imageFolded = useStore((state) => state.vaultImageFolded);
  const setImageFolded = useStore((state) => state.setVaultImageFolded);
  const insertImagesTick = useStore((state) => state.vaultInsertImagesTick);
  const toggleFoldTick = useStore((state) => state.vaultToggleFoldTick);
  const replaceTick = useStore((state) => state.vaultReplaceTick);
  const undoTick = useStore((state) => state.vaultUndoTick);
  const redoTick = useStore((state) => state.vaultRedoTick);
  const { message } = AntApp.useApp();

  // 资料读取失败（例如文件由其他口令加密）：保持在侧边栏的选中态，
  // 在主区域展示错误提示，而不是一直转圈。
  const [noteOpenError, setNoteOpenError] = useState<{ id: string; message: string } | null>(
    null,
  );

  // 初始化 / 解锁表单
  const [pw, setPw] = useState('');
  const [pw2, setPw2] = useState('');
  const [enableRecovery, setEnableRecovery] = useState(true);
  const [busy, setBusy] = useState(false);
  const [resetOpen, setResetOpen] = useState(false);
  const [revealKey, setRevealKey] = useState<string | null>(null);

  // 新建资料弹窗
  const [newOpen, setNewOpen] = useState(false);
  const [newTitle, setNewTitle] = useState('');
  const [newContent, setNewContent] = useState('');
  /** 新建资料的目标文件夹（侧边栏文件夹的「+」触发时带入）。 */
  const [newFolder, setNewFolder] = useState('');

  // 文档目录（从渲染后的标题生成，仅用于阅读态）
  const [tocOpen, setTocOpen] = useState(() => {
    try {
      return window.localStorage.getItem(TOC_STORAGE_KEY) !== '0';
    } catch {
      return true;
    }
  });
  // 目录宽度：拖拽调节并持久化到浏览器本地。
  const [tocWidth, setTocWidth] = useState(readTocWidth);
  const [tocResizing, setTocResizing] = useState(false);
  const tocResizeRef = useRef<{ startX: number; startWidth: number } | null>(null);
  const [tocItems, setTocItems] = useState<TocItem[]>([]);
  const [activeTocId, setActiveTocId] = useState<string | null>(null);
  // 目录拖拽排序：源章节位置 + 落点位置（before/after）。
  const [tocDragging, setTocDragging] = useState<number | null>(null);
  const [tocDrop, setTocDrop] = useState<{
    sectionPos: number;
    position: DropPosition;
  } | null>(null);
  const tocDragRef = useRef<number | null>(null);
  // 同级指示线开关：默认打开，持久化到浏览器本地。
  const [tocGuidesOn, setTocGuidesOn] = useState(() => {
    try {
      return window.localStorage.getItem(TOC_GUIDES_STORAGE_KEY) !== '0';
    } catch {
      return true;
    }
  });
  // 目录同级折叠：按资料 id 存已折叠的章节路径集合，持久化到浏览器本地。
  const [tocFoldedByNote, setTocFoldedByNote] = useState<Record<string, string[]>>(() => {
    try {
      const raw = window.localStorage.getItem(TOC_FOLDED_STORAGE_KEY);
      return raw ? (JSON.parse(raw) as Record<string, string[]>) : {};
    } catch {
      return {};
    }
  });
  const tocFoldedPaths = activeNoteId ? tocFoldedByNote[activeNoteId] ?? [] : [];
  // 目录树与可见项：折叠仅影响显示，tocItems 扁平数据保持完整（拖拽排序计数依赖）。
  // 注意：这些 useMemo 必须放在 !unlocked 的 gate return 之前，否则锁定态/解锁态
  // 两次渲染的 hooks 数量不一致，刷新时会触发 React #310「Rendered more hooks」而白屏。
  const tocTree = useMemo(() => buildTocTree(tocItems), [tocItems]);
  const tocCollapsedSet = useMemo(() => new Set(tocFoldedPaths), [tocFoldedPaths]);
  const visibleTocNodes = useMemo(
    () => flattenTocTree(tocTree, tocCollapsedSet),
    [tocTree, tocCollapsedSet],
  );
  const allTocNodes = useMemo(() => flattenTocTree(tocTree, new Set<string>()), [tocTree]);
  // 点击目录后的固定高亮：stopTop 为本次平滑滚动应停下的 scrollTop（展开折叠时暂为 null）。
  const tocPinRef = useRef<{ id: string; stopTop: number | null } | null>(null);
  const tocPinTimerRef = useRef(0);
  const tocListRef = useRef<HTMLElement>(null);
  // 阅读态标题折叠：按资料 id 记录已折叠的标题序号（参考 Obsidian）。
  const [foldedHeadingsByNote, setFoldedHeadingsByNote] = useState<
    Record<string, number[]>
  >({});
  const foldedHeadings = activeNoteId
    ? foldedHeadingsByNote[activeNoteId] ?? EMPTY_FOLDED_HEADINGS
    : EMPTY_FOLDED_HEADINGS;
  const foldedHeadingsKey = foldedHeadings.join(',');
  const docScrollRef = useRef<HTMLDivElement>(null);
  /** 进入编辑态前记录阅读视图定位锚点（目录标题序号 + 比例兜底），用于切换后保持视口位置。 */
  const readViewPosRef = useRef<{
    noteId: string | null;
    ratio: number;
    sectionPos: number | null;
    headingText: string | null;
    headingLevel: number | null;
  } | null>(null);
  /** 退出编辑态前记录编辑视口锚点，用于保存后回到阅读视图保持位置。 */
  const editViewPosRef = useRef<{
    noteId: string | null;
    ratio: number;
    sectionPos: number | null;
    headingText: string | null;
    headingLevel: number | null;
  } | null>(null);
  useEffect(() => () => window.clearTimeout(tocPinTimerRef.current), []);
  const editorRef = useRef<HTMLTextAreaElement>(null);
  const cmRef = useRef<VaultCmHandle>(null);
  /** CodeMirror Live Preview 编辑器（P0–P5 改造）；localStorage `wbs-vault-cm=0` 可回退旧 textarea。 */
  const vaultCm = vaultCmEnabled();
  const editorBodyRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [insertingImages, setInsertingImages] = useState(false);

  // 行号：悬停显示 / 点击固定，状态持久化在浏览器本地。
  const [linePinned, setLinePinned] = useState(readLineNumberPinned);
  const [editorLines, setEditorLines] = useState<GutterLine[]>([]);
  const [editorScrollTop, setEditorScrollTop] = useState(0);
  const [editorSizeTick, setEditorSizeTick] = useState(0);

  // 编辑态默认折叠图片：每个图片显示为可点击展开的卡片（别名 + 可选宽度），
  // 底层仍保留完整 data URL，保存时还原为完整 Markdown。
  const [editorDisplay, setEditorDisplay] = useState('');
  const editorDisplayRef = useRef('');
  const foldedImagesRef = useRef<FoldedVaultImage[]>([]);
  /** 隐藏源码模式下折叠掉的颜色样式区间（与文本同步增减）。 */
  const foldedStylesRef = useRef<FoldedVaultStyle[]>([]);
  const [foldedStyles, setFoldedStyles] = useState<FoldedVaultStyle[]>([]);
  const styleLayerRef = useRef<HTMLDivElement>(null);
  /** 输入法组合输入时暂停隐藏源码的覆盖层，避免候选/预编辑文字不可见。 */
  const [composing, setComposing] = useState(false);
  const [imageBoxes, setImageBoxes] = useState<ImageTokenBox[]>([]);
  const [expandedImage, setExpandedImage] = useState<ExpandedImageState | null>(null);
  /** 编辑态被选中的图片卡片序号：保持蓝色描边与光圈，Ctrl+C 可复制该图片。 */
  const [selectedEditorImage, setSelectedEditorImage] = useState<number | null>(null);
  const selectedEditorImageRef = useRef<number | null>(null);
  /** 阅读态被选中的图片序号（按正文内图片顺序），用于蓝色描边高亮。 */
  const [selectedDocImage, setSelectedDocImage] = useState<number | null>(null);
  const updateEditorImageSelection = (index: number | null) => {
    selectedEditorImageRef.current = index;
    setSelectedEditorImage(index);
  };
  const [aliasDraft, setAliasDraft] = useState('');
  const [widthDraft, setWidthDraft] = useState('');
  const [imageDrag, setImageDrag] = useState<ImageDragState | null>(null);
  const imageDragMovedRef = useRef(false);
  const pendingSelectionRef = useRef<{ start: number; end: number } | null>(null);
  /** 受控 textarea 值更新会先把滚动位置甩到文末，提交后恢复用户原本的视口位置。 */
  const pendingScrollRef = useRef<number | null>(null);
  const [selectionTick, setSelectionTick] = useState(0);
  const historyRef = useRef<VaultHistoryEntry[]>([]);
  const historyIndexRef = useRef(-1);

  // 选中文字后的文字样式浮条（浅色）：状态与测量。
  const styleMirrorRef = useRef<HTMLDivElement>(null);
  const [styleTool, setStyleTool] = useState<VaultStyleToolState | null>(null);
  const [stylePalette, setStylePalette] = useState<'bg' | 'fg' | null>(null);
  const styleSyncTimerRef = useRef<number | null>(null);

  // 批量替换面板
  const [replaceOpen, setReplaceOpen] = useState(false);
  const [replaceFind, setReplaceFind] = useState('');
  const [replaceWith, setReplaceWith] = useState('');
  const [replaceCase, setReplaceCase] = useState(false);
  const [replaceWord, setReplaceWord] = useState(false);
  const [replaceRegex, setReplaceRegex] = useState(false);
  const [replaceScope, setReplaceScope] = useState<'all' | 'selection'>('all');
  const [replaceCurrent, setReplaceCurrent] = useState(0);
  const replaceFindRef = useRef<InputRef>(null);
  /** 打开面板时锁定「仅选中」范围对应的文本区间（相对 editorDisplay）。 */
  const replaceSelectionRef = useRef<{ start: number; end: number } | null>(null);

  const updateEditorDisplay = (value: string) => {
    editorDisplayRef.current = value;
    setEditorDisplay(value);
  };

  const updateFoldedStyles = (styles: FoldedVaultStyle[]) => {
    foldedStylesRef.current = styles;
    setFoldedStyles(styles);
  };

  const closeExpandedImage = () => setExpandedImage(null);

  const queueSelection = (selection: { start: number; end: number }) => {
    pendingSelectionRef.current = selection;
    setSelectionTick((tick) => tick + 1);
  };

  const readEditorSelection = () => {
    const node = editorRef.current;
    const max = editorDisplayRef.current.length;
    const start = Math.max(0, Math.min(node?.selectionStart ?? max, max));
    const end = Math.max(start, Math.min(node?.selectionEnd ?? start, max));
    return { start, end };
  };

  const syncHistoryFlags = () => {
    useStore
      .getState()
      .setVaultHistoryFlags(
        historyIndexRef.current > 0,
        historyIndexRef.current < historyRef.current.length - 1,
      );
  };

  const resetHistory = (entry: VaultHistoryEntry | null) => {
    historyRef.current = entry ? [entry] : [];
    historyIndexRef.current = entry ? 0 : -1;
    syncHistoryFlags();
  };

  const pushHistory = (entry: VaultHistoryEntry, mergeKey?: string) => {
    const stack = historyRef.current;
    const index = historyIndexRef.current;
    const now = Date.now();
    const canMerge =
      !!mergeKey &&
      index >= 0 &&
      index === stack.length - 1 &&
      stack[index].mergeKey === mergeKey &&
      now - stack[index].time < 700;
    if (canMerge) {
      const previous = stack[index];
      stack[index] = {
        ...entry,
        selStart: previous.selStart,
        selEnd: previous.selEnd,
        mergeKey,
        time: now,
      };
    } else {
      stack.splice(index + 1);
      stack.push({ ...entry, mergeKey, time: now });
      if (stack.length > 300) stack.shift();
      historyIndexRef.current = stack.length - 1;
    }
    syncHistoryFlags();
  };

  const applyHistoryEntry = (entry: VaultHistoryEntry) => {
    const foldedMode = useStore.getState().vaultImageFolded;
    setExpandedImage(null);
    updateEditorImageSelection(null);
    setVaultNoteDraft(entry.source);
    if (entry.imageFolded === foldedMode) {
      foldedImagesRef.current = foldedMode ? entry.images.slice() : [];
      updateFoldedStyles(foldedMode ? cloneVaultStyles(entry.styles ?? []) : []);
      updateEditorDisplay(entry.display);
      queueSelection({ start: entry.selStart, end: entry.selEnd });
      return;
    }
    if (foldedMode) {
      const folded = foldVaultContent(entry.source);
      foldedImagesRef.current = folded.images;
      updateFoldedStyles(folded.styles);
      updateEditorDisplay(folded.display);
      const end = folded.display.length;
      queueSelection({ start: end, end });
    } else {
      foldedImagesRef.current = [];
      updateFoldedStyles([]);
      updateEditorDisplay(entry.source);
      const end = entry.source.length;
      queueSelection({ start: end, end });
    }
  };

  const undoEditor = () => {
    if (!useStore.getState().vaultEditing || historyIndexRef.current <= 0) return;
    historyIndexRef.current -= 1;
    applyHistoryEntry(historyRef.current[historyIndexRef.current]);
    syncHistoryFlags();
  };

  const redoEditor = () => {
    if (
      !useStore.getState().vaultEditing ||
      historyIndexRef.current >= historyRef.current.length - 1
    ) {
      return;
    }
    historyIndexRef.current += 1;
    applyHistoryEntry(historyRef.current[historyIndexRef.current]);
    syncHistoryFlags();
  };

  /**
   * 统一提交编辑区变更：同步显示文本、图片数组、资料草稿，记录撤销栈并恢复光标。
   */
  const applyEditorState = (
    next: {
      display: string;
      images?: FoldedVaultImage[];
      styles?: FoldedVaultStyle[];
      source?: string;
      selection?: { start: number; end: number };
    },
    options: { history?: boolean; mergeKey?: string; restoreSelection?: boolean } = {},
  ): boolean => {
    const foldedMode = useStore.getState().vaultImageFolded;
    const previousDisplay = editorDisplayRef.current;
    const images = foldedMode ? (next.images ?? foldedImagesRef.current) : [];
    const styles = foldedMode
      ? normalizeVaultStyles(
          next.display,
          next.styles ?? mapStylesThroughEdit(foldedStylesRef.current, previousDisplay, next.display),
        )
      : [];
    const source =
      next.source ??
      (foldedMode ? expandVaultContent(next.display, images, styles) : next.display);
    if (source.length > MAX_MARKDOWN_CHARS) {
      message.warning('文档体积过大，无法继续修改，请减少图片数量或压缩后再试');
      return false;
    }
    foldedImagesRef.current = foldedMode ? images : [];
    updateFoldedStyles(styles);
    updateEditorDisplay(next.display);
    setVaultNoteDraft(source);
    const selection = next.selection ?? readEditorSelection();
    if (next.selection && options.restoreSelection !== false) {
      pendingScrollRef.current = editorRef.current?.scrollTop ?? null;
      queueSelection(next.selection);
    }
    if (options.history !== false) {
      pushHistory(
        {
          source,
          display: next.display,
          images: foldedMode ? images.slice() : [],
          styles: foldedMode ? cloneVaultStyles(styles) : [],
          imageFolded: foldedMode,
          selStart: selection.start,
          selEnd: selection.end,
          time: Date.now(),
        },
        options.mergeKey,
      );
    }
    return true;
  };

  /** 正则转义：字面量模式下把查找词当作纯文本。 */
  const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

  /**
   * 批量替换的匹配区间（相对 editorDisplay）。纯函数，不改动任何状态。
   * - 查找范围：全文，或打开面板时选中的区间。
   * - 正则 / 区分大小写 / 全字匹配三种选项都在此生效。
   * - 非法正则不抛错，返回 error 交给面板展示。
   */
  const computeReplaceMatches = (
    text: string,
    find: string,
    options: { caseSensitive: boolean; wholeWord: boolean; regex: boolean; scope: 'all' | 'selection' },
    selection: { start: number; end: number } | null,
  ): { ranges: Array<{ start: number; end: number }>; error: string } => {
    if (!find) return { ranges: [], error: '' };
    const from = options.scope === 'selection' && selection ? selection.start : 0;
    const to = options.scope === 'selection' && selection ? selection.end : text.length;
    const scoped = text.slice(from, to);
    let pattern: string;
    if (options.regex) pattern = find;
    else pattern = escapeRegExp(find);
    if (options.wholeWord) pattern = `\\b${pattern}\\b`;
    let re: RegExp;
    try {
      re = new RegExp(pattern, options.caseSensitive ? 'g' : 'gi');
    } catch (error) {
      return { ranges: [], error: error instanceof Error ? error.message : '正则表达式无效' };
    }
    const ranges: Array<{ start: number; end: number }> = [];
    let match: RegExpExecArray | null;
    // 防止零宽匹配造成死循环
    const guard = Math.max(scoped.length, 1) + 1;
    let count = 0;
    while ((match = re.exec(scoped)) !== null && count < guard) {
      ranges.push({ start: from + match.index, end: from + match.index + match[0].length });
      if (match[0].length === 0) re.lastIndex += 1;
      count += 1;
    }
    return { ranges, error: '' };
  };

  /** 正则模式下把替换文本里的 $1/$2 捕获组按原始查找正则展开。 */
  const expandReplacement = (
    replacement: string,
    matched: string,
    find: string,
    options: { caseSensitive: boolean; wholeWord: boolean; regex: boolean },
  ): string => {
    if (!options.regex || !replacement.includes('$')) return replacement;
    try {
      let pattern = find;
      if (options.wholeWord) pattern = `\\b${pattern}\\b`;
      const re = new RegExp(pattern, options.caseSensitive ? '' : 'i');
      return matched.replace(re, replacement);
    } catch {
      return replacement;
    }
  };

  // 状态提交后再应用排队的光标位置，避免受控 textarea 值更新把光标甩到文末。
  useLayoutEffect(() => {
    if (!editing) {
      pendingSelectionRef.current = null;
      return;
    }
    const pending = pendingSelectionRef.current;
    if (!pending) return;
    const node = editorRef.current;
    if (!node) return;
    pendingSelectionRef.current = null;
    const max = node.value.length;
    const start = Math.max(0, Math.min(pending.start, max));
    const end = Math.max(start, Math.min(pending.end, max));
    const restoreScroll = pendingScrollRef.current;
    pendingScrollRef.current = null;
    node.focus();
    node.setSelectionRange(start, end);
    if (restoreScroll !== null) node.scrollTop = restoreScroll;
  }, [editing, editorDisplay, selectionTick]);

  // 顶栏「撤销 / 恢复」按钮信号。
  const lastUndoTickRef = useRef(undoTick);
  useEffect(() => {
    if (undoTick === lastUndoTickRef.current) return;
    lastUndoTickRef.current = undoTick;
    if (vaultCm) cmRef.current?.undo();
    else undoEditor();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [undoTick]);
  const lastRedoTickRef = useRef(redoTick);
  useEffect(() => {
    if (redoTick === lastRedoTickRef.current) return;
    lastRedoTickRef.current = redoTick;
    if (vaultCm) cmRef.current?.redo();
    else redoEditor();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [redoTick]);

  // 顶栏「插入图片」按钮：递增信号到达时打开隐藏的文件选择框。
  const lastInsertTickRef = useRef(insertImagesTick);
  useEffect(() => {
    if (insertImagesTick === lastInsertTickRef.current) return;
    lastInsertTickRef.current = insertImagesTick;
    if (editing) {
      if (vaultCm) cmRef.current?.pickImages();
      else fileInputRef.current?.click();
    }
  }, [insertImagesTick, editing]);

  // 顶栏「批量替换」按钮信号：打开面板并锁定当前选区（若有）。
  const lastReplaceTickRef = useRef(replaceTick);
  useEffect(() => {
    if (replaceTick === lastReplaceTickRef.current) return;
    lastReplaceTickRef.current = replaceTick;
    if (!editing) return;
    if (vaultCm) {
      cmRef.current?.openSearch();
      return;
    }
    const sel = readEditorSelection();
    replaceSelectionRef.current = sel.start !== sel.end ? sel : null;
    setReplaceScope(sel.start !== sel.end ? 'selection' : 'all');
    setReplaceCurrent(0);
    setReplaceOpen(true);
    window.setTimeout(() => replaceFindRef.current?.focus(), 0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [replaceTick, editing]);

  // 退出编辑态时收起替换面板。
  useEffect(() => {
    if (!editing) setReplaceOpen(false);
  }, [editing]);

  // Ctrl+H 打开/关闭批量替换面板（窗口级，焦点不在 textarea 时也可用）。
  useEffect(() => {
    if (!editing) return;
    const onKey = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === 'h') {
        event.preventDefault();
        if (vaultCm) {
          const target = event.target as HTMLElement | null;
          if (target?.closest?.('.vault-cm-host')) return;
          cmRef.current?.openSearch();
          return;
        }
        setReplaceOpen((open) => {
          if (open) return false;
          const sel = readEditorSelection();
          replaceSelectionRef.current = sel.start !== sel.end ? sel : null;
          setReplaceScope(sel.start !== sel.end ? 'selection' : 'all');
          setReplaceCurrent(0);
          window.setTimeout(() => replaceFindRef.current?.focus(), 0);
          return true;
        });
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editing]);

  // 替换面板的匹配结果（基于当前显示文本实时计算）。
  const replaceResult = useMemo(
    () =>
      computeReplaceMatches(editorDisplay, replaceFind, {
        caseSensitive: replaceCase,
        wholeWord: replaceWord,
        regex: replaceRegex,
        scope: replaceScope,
      }, replaceSelectionRef.current),
    [editorDisplay, replaceFind, replaceCase, replaceWord, replaceRegex, replaceScope],
  );
  const replaceRanges = replaceResult.ranges;
  const safeReplaceCurrent = replaceRanges.length
    ? Math.min(replaceCurrent, replaceRanges.length - 1)
    : 0;

  /** 把光标/选区移到第 index 个匹配并滚动到对应行，用原生选中态高亮当前项。 */
  const focusReplaceMatch = (index: number) => {
    if (!replaceRanges.length) return;
    const i = ((index % replaceRanges.length) + replaceRanges.length) % replaceRanges.length;
    const range = replaceRanges[i];
    setReplaceCurrent(i);
    queueSelection({ start: range.start, end: range.end });
    const line = editorDisplay.slice(0, range.start).split('\n').length - 1;
    const textarea = editorRef.current;
    if (textarea && editorLines[line]) {
      const max = Math.max(0, textarea.scrollHeight - textarea.clientHeight);
      const nextTop = Math.min(max, Math.max(0, (editorLines[line].top ?? 0) - 24));
      pendingScrollRef.current = nextTop;
      textarea.scrollTop = nextTop;
    }
  };

  /** 替换单个匹配：只改当前区间，走统一提交（进撤销栈）。 */
  const replaceOneMatch = () => {
    const range = replaceRanges[safeReplaceCurrent];
    if (!range) return;
    const display = editorDisplayRef.current;
    const matched = display.slice(range.start, range.end);
    const insertion = expandReplacement(replaceWith, matched, replaceFind, {
      caseSensitive: replaceCase,
      wholeWord: replaceWord,
      regex: replaceRegex,
    });
    const next = display.slice(0, range.start) + insertion + display.slice(range.end);
    const ok = applyEditorState({
      display: next,
      selection: { start: range.start, end: range.start + insertion.length },
    });
    if (ok) {
      // 替换后匹配集合变化，索引保持在当前位置；下一处会自然落到该位置。
      setReplaceCurrent((current) => Math.min(current, Math.max(0, replaceRanges.length - 2)));
    }
  };

  /** 全部替换：从后往前替换，避免偏移错位；一次提交进撤销栈。 */
  const replaceAllMatches = () => {
    if (!replaceRanges.length) return;
    const display = editorDisplayRef.current;
    const foldedMode = useStore.getState().vaultImageFolded;
    let next = display;
    let nextStyles = foldedStylesRef.current;
    for (let i = replaceRanges.length - 1; i >= 0; i -= 1) {
      const range = replaceRanges[i];
      const matched = display.slice(range.start, range.end);
      const insertion = expandReplacement(replaceWith, matched, replaceFind, {
        caseSensitive: replaceCase,
        wholeWord: replaceWord,
        regex: replaceRegex,
      });
      const replaced = next.slice(0, range.start) + insertion + next.slice(range.end);
      if (foldedMode) {
        nextStyles = mapStylesThroughRangeEdit(
          nextStyles,
          replaced,
          range.start,
          range.end,
          insertion.length,
        );
      }
      next = replaced;
    }
    const ok = applyEditorState({
      display: next,
      ...(foldedMode ? { styles: nextStyles } : {}),
      selection: { start: 0, end: 0 },
    });
    if (ok) message.success(`已替换 ${replaceRanges.length} 处`);
  };

  // 编辑态或显示文本变化时，重新测量每张折叠图片卡片的位置。
  useLayoutEffect(() => {
    if (!editing || !imageFolded) {
      setImageBoxes([]);
      return;
    }
    const textarea = editorRef.current;
    if (!textarea) return;
    const tokens = listFoldedTokens(editorDisplay);
    setImageBoxes(measureImageTokens(textarea, editorDisplay, tokens));
  }, [editing, imageFolded, editorDisplay, editorSizeTick]);

  /** 隐藏源码模式下的颜色覆盖层 HTML：同字体纯文本 + 底色/字色，不含额外占位样式。 */
  const styledLayerHtml = useMemo(
    () => (editing && imageFolded ? renderStyledLayerHtml(editorDisplay, foldedStyles) : ''),
    [editing, imageFolded, editorDisplay, foldedStyles],
  );

  // 覆盖层与 textarea 的可视内容区（扣除滚动条）保持等宽等高，保证自动换行与光标对齐。
  useLayoutEffect(() => {
    if (!editing || !imageFolded) return;
    const textarea = editorRef.current;
    const layer = styleLayerRef.current;
    if (!textarea || !layer) return;
    layer.style.width = `${textarea.clientWidth}px`;
    layer.style.height = `${textarea.clientHeight}px`;
  }, [editing, imageFolded, editorDisplay, editorSizeTick, foldedStyles]);

  // 展开预览打开时：窗口尺寸变化、Esc 或切换资料/退出编辑都收起。
  useEffect(() => {
    if (!expandedImage) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setExpandedImage(null);
        updateEditorImageSelection(null);
      }
    };
    const onResize = () => setExpandedImage(null);
    window.addEventListener('keydown', onKey);
    window.addEventListener('resize', onResize);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('resize', onResize);
    };
  }, [expandedImage]);

  useEffect(() => {
    if (!editing || !imageFolded) {
      setExpandedImage(null);
      updateEditorImageSelection(null);
    }
  }, [editing, imageFolded, noteId]);

  // 点击图片卡片/预览区以外的地方：取消选中并收起预览。
  useEffect(() => {
    if (!editing || selectedEditorImage === null) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target instanceof Element ? event.target : null;
      if (!target) return;
      if (target.closest('.vault-image-chip') || target.closest('.vault-image-preview')) return;
      updateEditorImageSelection(null);
      setExpandedImage(null);
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    return () => document.removeEventListener('pointerdown', onPointerDown, true);
  }, [editing, selectedEditorImage]);

  // 编辑态选中图片后按 Ctrl+C：即使焦点不在 textarea，也复制该图片（文本 + 图片数据一起写入剪贴板）。
  useEffect(() => {
    if (!editing || !imageFolded) return;
    const onCopy = (event: ClipboardEvent) => {
      const index = selectedEditorImageRef.current;
      if (index === null || event.defaultPrevented) return;
      const active = document.activeElement;
      // 在输入框里复制文字时保持浏览器默认行为。
      if (
        active instanceof HTMLInputElement ||
        (active instanceof HTMLTextAreaElement && active !== editorRef.current)
      ) {
        return;
      }
      const node = editorRef.current;
      if (node && node.selectionStart !== node.selectionEnd) return;
      const token = listFoldedTokens(editorDisplayRef.current)[index];
      const image = foldedImagesRef.current[index];
      if (!token || !image) return;
      const payload = cloneVaultImageClipboard({ text: token.raw, images: [image] });
      event.clipboardData?.setData('text/plain', token.raw);
      event.clipboardData?.setData(VAULT_IMAGE_CLIPBOARD_MIME, JSON.stringify(payload));
      rememberVaultImageClipboard(payload);
      event.preventDefault();
    };
    document.addEventListener('copy', onCopy);
    return () => document.removeEventListener('copy', onCopy);
  }, [editing, imageFolded]);

  // 目录宽度拖拽：按住右侧手柄左右拖动。
  useEffect(() => {
    if (!tocResizing) return;
    const onMove = (event: MouseEvent) => {
      const drag = tocResizeRef.current;
      if (!drag) return;
      setTocWidth(clampTocWidth(drag.startWidth + event.clientX - drag.startX));
    };
    const onUp = () => {
      setTocResizing(false);
      tocResizeRef.current = null;
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    const previousCursor = document.body.style.cursor;
    const previousSelect = document.body.style.userSelect;
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      document.body.style.cursor = previousCursor;
      document.body.style.userSelect = previousSelect;
    };
  }, [tocResizing]);

  useEffect(() => {
    if (!tocResizing) return;
    try {
      window.localStorage.setItem(TOC_WIDTH_STORAGE_KEY, String(tocWidth));
    } catch {
      // 本地存储不可用时仅当前会话生效
    }
  }, [tocResizing, tocWidth]);

  const startTocResize = (event: React.MouseEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.stopPropagation();
    tocResizeRef.current = { startX: event.clientX, startWidth: tocWidth };
    setTocResizing(true);
  };

  const resetTocWidth = () => {
    setTocWidth(TOC_WIDTH_DEFAULT);
    try {
      window.localStorage.setItem(TOC_WIDTH_STORAGE_KEY, String(TOC_WIDTH_DEFAULT));
    } catch {
      // ignore
    }
  };

  const toggleLinePinned = () => {
    const next = !linePinned;
    setLinePinned(next);
    try {
      window.localStorage.setItem(LINE_NUMBER_PINNED_KEY, next ? '1' : '0');
    } catch {
      // 本地存储不可用时仅当前会话生效
    }
    message.info(next ? '行号已固定显示' : '行号切换为悬停显示');
  };

  const insertImageFiles = async (files: File[]) => {
    if (!files.length || insertingImages) return;
    const images = files.filter(looksLikeImage);
    if (!images.length) {
      message.warning('仅支持插入图片文件');
      return;
    }
    setInsertingImages(true);
    updateEditorImageSelection(null);
    try {
      const prepared = [];
      for (const file of images) {
        prepared.push(await prepareVaultImage(file));
      }
      const foldedMode = useStore.getState().vaultImageFolded;
      const element = editorRef.current;
      const current = editorDisplayRef.current;
      const max = current.length;
      const start = Math.min(Math.max(element?.selectionStart ?? max, 0), max);
      const end = Math.min(Math.max(element?.selectionEnd ?? start, start), max);
      const before = current.slice(0, start);
      const after = current.slice(end);
      // 图片前后留出空行，成为独立段落。
      const prefix = !before
        ? ''
        : before.endsWith('\n\n')
          ? ''
          : before.endsWith('\n')
            ? '\n'
            : '\n\n';
      const suffix = !after
        ? '\n'
        : after.startsWith('\n\n')
          ? ''
          : after.startsWith('\n')
            ? '\n'
            : '\n\n';
      const usedAliases = collectVaultImageAliases(current);
      const foldedEntries: FoldedVaultImage[] = [];
      const snippets = prepared.map((image) => {
        // 系统自动补全别名；在编辑态紧跟 `![image]()` 之后显示，渲染时不展示。
        const alias = nextVaultImageAlias(image.alt, usedAliases);
        if (foldedMode) {
          foldedEntries.push({
            dataUrl: image.dataUrl,
            alt: 'image',
            originalAlias: alias,
            displayAlias: alias,
            initialAlias: alias,
          });
          return foldedImageToken(alias);
        }
        return `![image](${image.dataUrl})(${alias})`;
      });
      const block = `${prefix}${snippets.join('\n\n')}${suffix}`;
      const nextDisplay = `${before}${block}${after}`;
      const nextImages = foldedMode ? foldedImagesRef.current.slice() : [];
      if (foldedMode) {
        const insertIndex = countFoldedVaultImages(before);
        nextImages.splice(insertIndex, 0, ...foldedEntries);
      }
      const nextStyles = foldedMode
        ? mapStylesThroughEdit(foldedStylesRef.current, current, nextDisplay)
        : [];
      const nextSource = foldedMode
        ? expandVaultContent(nextDisplay, nextImages, nextStyles)
        : nextDisplay;
      if (nextSource.length > MAX_MARKDOWN_CHARS) {
        message.warning('文档体积过大，无法继续插入图片，请减少图片数量或压缩后再试');
        return;
      }
      // 粘贴/插入图片后，光标落在最后一张图片下一行的行首（状态提交后由 layout effect 应用）。
      const lastImageEnd = start + prefix.length + snippets.join('\n\n').length;
      const nextBreak = nextDisplay.indexOf('\n', lastImageEnd);
      const caret = nextBreak === -1 ? nextDisplay.length : nextBreak + 1;
      const applied = applyEditorState(
        {
          display: nextDisplay,
          images: nextImages,
          styles: nextStyles,
          source: nextSource,
          selection: { start: caret, end: caret },
        },
        { history: true },
      );
      if (!applied) return;
      message.success(`已插入 ${prepared.length} 张图片（随文档一起加密保存）`);
    } catch (error) {
      message.error(error instanceof Error ? error.message : '图片处理失败');
    } finally {
      setInsertingImages(false);
    }
  };

  // 进入编辑态：默认隐藏源码——图片折叠为卡片、颜色样式直接渲染；
  // 底层 Markdown 源完整保留，切换「展开源码」时还原。
  useEffect(() => {
    if (!editing) {
      resetHistory(null);
      pendingSelectionRef.current = null;
      setImageDrag(null);
      updateEditorImageSelection(null);
      updateFoldedStyles([]);
      setComposing(false);
      return;
    }
    const source = useStore.getState().vaultNoteContent;
    setExpandedImage(null);
    updateEditorImageSelection(null);
    setImageFolded(true);
    const folded = foldVaultContent(source);
    foldedImagesRef.current = folded.images;
    updateFoldedStyles(folded.styles);
    updateEditorDisplay(folded.display);
    setEditorScrollTop(0);
    setEditorSizeTick((tick) => tick + 1);
    resetHistory({
      source,
      display: folded.display,
      images: folded.images.slice(),
      styles: cloneVaultStyles(folded.styles),
      imageFolded: true,
      selStart: 0,
      selEnd: 0,
      time: Date.now(),
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editing, noteId]);

  // 编辑态在「隐藏源码」（默认）与「展开源码」之间切换：
  // 同时折叠/展开图片占位和文字颜色样式。
  const toggleImageFolded = () => {
    setExpandedImage(null);
    updateEditorImageSelection(null);
    if (imageFolded) {
      const source = expandVaultContent(
        editorDisplayRef.current,
        foldedImagesRef.current,
        foldedStylesRef.current,
      );
      foldedImagesRef.current = [];
      updateFoldedStyles([]);
      setImageBoxes([]);
      setVaultNoteDraft(source);
      updateEditorDisplay(source);
      setImageFolded(false);
      return;
    }
    const source = editorDisplayRef.current;
    const folded = foldVaultContent(source);
    foldedImagesRef.current = folded.images;
    updateFoldedStyles(folded.styles);
    updateEditorDisplay(folded.display);
    setImageFolded(true);
  };

  // 顶栏「展开源码 / 隐藏源码」按钮：信号到达时切换显示与源码两种模式。
  const lastToggleFoldTickRef = useRef(toggleFoldTick);
  useEffect(() => {
    if (toggleFoldTick === lastToggleFoldTickRef.current) return;
    lastToggleFoldTickRef.current = toggleFoldTick;
    if (!editing) return;
    if (vaultCm) cmRef.current?.toggleMode();
    else toggleImageFolded();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [toggleFoldTick, editing]);

  /**
   * 删除图片占位：光标紧邻/位于占位内，或选区与占位相交时，整块移除占位并同步图片数组，
   * 避免逐字删出残缺 Markdown 或让后面的图片错位。
   */
  const removeFoldedImagesInRange = (
    start: number,
    end: number,
    key: 'Backspace' | 'Delete' | 'selection',
  ): boolean => {
    if (!imageFolded) return false;
    const result = deleteFoldedImagesForKey(
      editorDisplayRef.current,
      foldedImagesRef.current,
      start,
      end,
      key,
    );
    if (!result) return false;
    setExpandedImage(null);
    updateEditorImageSelection(null);
    applyEditorState(
      {
        display: result.display,
        images: result.images,
        selection: { start: result.from, end: result.from },
      },
      { history: true },
    );
    return true;
  };

  const handleEditorChange = (
    value: string,
    selectionStart?: number,
    selectionEnd?: number,
  ) => {
    const previous = editorDisplayRef.current;
    if (value === previous) return;
    if (expandedImage) setExpandedImage(null);
    updateEditorImageSelection(null);
    const node = editorRef.current;
    const max = value.length;
    const rawStart = selectionStart ?? node?.selectionStart ?? max;
    const rawEnd = selectionEnd ?? node?.selectionEnd ?? rawStart;
    const start = Math.max(0, Math.min(rawStart, max));
    const end = Math.max(start, Math.min(rawEnd, max));
    const foldedMode = useStore.getState().vaultImageFolded;
    const nextImages = foldedMode
      ? reconcileFoldedImages(previous, value, foldedImagesRef.current)
      : [];
    applyEditorState(
      { display: value, images: nextImages, selection: { start, end } },
      { mergeKey: 'typing', restoreSelection: false },
    );
  };

  const hideStyleTool = () => {
    setStyleTool(null);
    setStylePalette(null);
  };

  /** 用离屏镜像测量选区位置，决定浮条坐标与可用状态。 */
  const syncStyleTool = () => {
    if (!useStore.getState().vaultEditing) {
      hideStyleTool();
      return;
    }
    const node = editorRef.current;
    const body = editorBodyRef.current;
    const mirror = styleMirrorRef.current;
    if (!node || !body || !mirror) return;
    if (document.activeElement !== node) {
      hideStyleTool();
      return;
    }
    const value = editorDisplayRef.current;
    const start = Math.max(0, Math.min(node.selectionStart ?? 0, value.length));
    const end = Math.max(start, Math.min(node.selectionEnd ?? start, value.length));
    if (start >= end) {
      hideStyleTool();
      return;
    }
    const selected = value.slice(start, end);
    if (!selected.trim() || selectionHitsImageToken(value, start, end)) {
      hideStyleTool();
      return;
    }

    const bodyRect = body.getBoundingClientRect();
    const textareaRect = node.getBoundingClientRect();
    mirror.style.left = `${textareaRect.left - bodyRect.left}px`;
    mirror.style.top = `${textareaRect.top - bodyRect.top}px`;
    mirror.style.width = `${node.clientWidth}px`;
    mirror.style.height = `${node.clientHeight}px`;
    mirror.innerHTML =
      escapeMirrorHtml(value.slice(0, start)) +
      `<span data-mirror-sel>${escapeMirrorHtml(selected)}</span>`;

    const marker = mirror.querySelector<HTMLElement>('[data-mirror-sel]');
    if (!marker) {
      hideStyleTool();
      return;
    }
    const rects = marker.getClientRects();
    const first = rects.length ? rects[0] : marker.getBoundingClientRect();
    const last = rects.length ? rects[rects.length - 1] : first;
    const selTop = first.top - bodyRect.top - node.scrollTop;
    const selBottom = last.bottom - bodyRect.top - node.scrollTop;
    const center = first.left - bodyRect.left - node.scrollLeft + first.width / 2;
    const half = 128;
    const minLeft = Math.min(half, body.clientWidth / 2);
    const maxLeft = Math.max(minLeft, body.clientWidth - half);
    const left = Math.min(Math.max(center, minLeft), maxLeft);
    const below = selTop - 8 < 44;
    const top = below
      ? Math.min(selBottom + 8, Math.max(0, body.clientHeight - 38))
      : Math.max(0, selTop - 8);

    const disabled = isSelectionInCode(value, start, end);
    if (disabled) setStylePalette((current) => (current ? null : current));
    const foldedMode = useStore.getState().vaultImageFolded;
    const state = foldedMode
      ? selectionStyleStateFolded(foldedStylesRef.current, start, end)
      : selectionStyleState(value, start, end);
    setStyleTool({
      left,
      top,
      below,
      disabled,
      activeBg: state.bg === 'eq' ? '#ffe58f' : state.bg,
      activeFg: state.fg,
      canClear: !disabled && state.wrapped,
    });
  };

  const scheduleStyleToolSync = () => {
    if (styleSyncTimerRef.current !== null) {
      window.clearTimeout(styleSyncTimerRef.current);
    }
    styleSyncTimerRef.current = window.setTimeout(() => {
      styleSyncTimerRef.current = null;
      syncStyleTool();
    }, 0);
  };

  /** 源码模式下直接改写 Markdown/HTML 标签。 */
  const applyStyleResult = (result: TextStyleResult | null) => {
    if (!result) return;
    const previous = editorDisplayRef.current;
    if (result.value === previous) {
      setStylePalette(null);
      return;
    }
    const foldedMode = useStore.getState().vaultImageFolded;
    const nextImages = foldedMode
      ? reconcileFoldedImages(previous, result.value, foldedImagesRef.current)
      : [];
    const applied = applyEditorState(
      {
        display: result.value,
        images: nextImages,
        source: result.value,
        selection: { start: result.selectionStart, end: result.selectionEnd },
      },
      { history: true },
    );
    if (applied) {
      setExpandedImage(null);
      updateEditorImageSelection(null);
    }
    setStylePalette(null);
  };

  /** 隐藏源码模式下直接修改样式区间，不显示标签源码。 */
  const applyFoldedStyleOp = (op: FoldedStyleOp) => {
    const { start, end } = readEditorSelection();
    const display = editorDisplayRef.current;
    const next = applyFoldedStyleEdit(display, foldedStylesRef.current, start, end, op);
    if (!next || foldedStylesEqual(foldedStylesRef.current, next)) {
      setStylePalette(null);
      return;
    }
    const applied = applyEditorState(
      { display, images: foldedImagesRef.current, styles: next },
      { history: true },
    );
    if (applied) {
      setExpandedImage(null);
      updateEditorImageSelection(null);
      scheduleStyleToolSync();
    }
    setStylePalette(null);
  };

  const applyDefaultHighlight = () => {
    if (useStore.getState().vaultImageFolded) {
      applyFoldedStyleOp({ type: 'highlight' });
      return;
    }
    const { start, end } = readEditorSelection();
    applyStyleResult(defaultHighlightEdit(editorDisplayRef.current, start, end));
  };

  const applyHighlightBg = (color: string) => {
    if (useStore.getState().vaultImageFolded) {
      applyFoldedStyleOp({ type: 'bg', color });
      return;
    }
    const { start, end } = readEditorSelection();
    applyStyleResult(backgroundColorEdit(editorDisplayRef.current, start, end, color));
  };

  const applyHighlightFg = (color: string) => {
    if (useStore.getState().vaultImageFolded) {
      applyFoldedStyleOp({ type: 'fg', color });
      return;
    }
    const { start, end } = readEditorSelection();
    applyStyleResult(foregroundColorEdit(editorDisplayRef.current, start, end, color));
  };

  const clearTextStyle = () => {
    if (useStore.getState().vaultImageFolded) {
      applyFoldedStyleOp({ type: 'clear' });
      return;
    }
    const { start, end } = readEditorSelection();
    applyStyleResult(clearStyleEdit(editorDisplayRef.current, start, end));
  };

  const toggleStylePalette = (kind: 'bg' | 'fg') => {
    setStylePalette((current) => (current === kind ? null : kind));
  };

  // 编辑内容 / 选区变化后（含撤销、应用样式恢复选区）重新测量浮条位置。
  useEffect(() => {
    if (!editing) {
      setStyleTool(null);
      setStylePalette(null);
      return;
    }
    scheduleStyleToolSync();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editing, editorDisplay, selectionTick]);

  useEffect(
    () => () => {
      if (styleSyncTimerRef.current !== null) {
        window.clearTimeout(styleSyncTimerRef.current);
      }
    },
    [],
  );

  /** 复制选中的图片占位：把完整 Markdown 文本和对应图片数据一起写入剪贴板。 */
  const handleEditorCopy = (event: React.ClipboardEvent<HTMLTextAreaElement>) => {
    if (!imageFolded) return;
    const node = event.currentTarget;
    const display = editorDisplayRef.current;
    const selection = collectSelectionClipboard(
      display,
      foldedImagesRef.current,
      node.selectionStart ?? 0,
      node.selectionEnd ?? 0,
    );
    if (!selection.images.length) return;
    event.preventDefault();
    const payload = { text: selection.text, images: selection.images };
    event.clipboardData.setData('text/plain', selection.text);
    event.clipboardData.setData(VAULT_IMAGE_CLIPBOARD_MIME, JSON.stringify(payload));
    rememberVaultImageClipboard(cloneVaultImageClipboard(payload));
  };

  /** 剪切选区：图片占位整块移除并同步图片数组，同时写入剪贴板。 */
  const handleEditorCut = (event: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const node = event.currentTarget;
    updateEditorImageSelection(null);
    const display = editorDisplayRef.current;
    const start = node.selectionStart ?? 0;
    const end = node.selectionEnd ?? start;
    if (start === end) return;
    event.preventDefault();
    const selection = imageFolded
      ? collectSelectionClipboard(display, foldedImagesRef.current, start, end)
      : { from: start, to: end, text: display.slice(start, end), images: [] };
    event.clipboardData.setData('text/plain', selection.text);
    if (selection.images.length) {
      const payload = { text: selection.text, images: selection.images };
      event.clipboardData.setData(VAULT_IMAGE_CLIPBOARD_MIME, JSON.stringify(payload));
      rememberVaultImageClipboard(cloneVaultImageClipboard(payload));
    }
    const deleted = deleteEditorRange(
      display,
      imageFolded ? foldedImagesRef.current : [],
      selection.from,
      selection.to,
    );
    setExpandedImage(null);
    applyEditorState(
      {
        display: deleted.display,
        images: deleted.images,
        selection: { start: deleted.from, end: deleted.from },
      },
      { history: true },
    );
  };

  /** 粘贴：支持图片文件、内部复制的图片占位（含 data URL），并整体进入撤销栈。 */
  const handleEditorPaste = (event: React.ClipboardEvent<HTMLTextAreaElement>) => {
    updateEditorImageSelection(null);
    const clipboard = event.clipboardData;
    const files = imageFilesFromTransfer(clipboard);
    if (files.length) {
      event.preventDefault();
      void insertImageFiles(files);
      return;
    }
    if (transferHasImageItem(clipboard)) {
      event.preventDefault();
      message.warning('无法读取剪贴板图片，请改用「插入图片」按钮');
      return;
    }
    const text = clipboard.getData('text/plain');
    const customRaw = clipboard.getData(VAULT_IMAGE_CLIPBOARD_MIME);
    let payload = parseVaultImageClipboard(customRaw);
    if (!payload && text) {
      const remembered = recallVaultImageClipboard();
      if (remembered && remembered.text === text) payload = remembered;
    }
    if (!payload && !text) return;
    event.preventDefault();
    const node = event.currentTarget;
    const display = editorDisplayRef.current;
    const start = Math.max(0, Math.min(node.selectionStart ?? display.length, display.length));
    const end = Math.max(start, Math.min(node.selectionEnd ?? start, display.length));
    const foldedMode = useStore.getState().vaultImageFolded;
    if (payload && payload.images.length) {
      setExpandedImage(null);
      if (foldedMode) {
        const inserted = insertClipboardPayload(
          display,
          foldedImagesRef.current,
          start,
          end,
          payload,
        );
        applyEditorState(
          {
            display: inserted.display,
            images: inserted.images,
            selection: { start: inserted.selection, end: inserted.selection },
          },
          { history: true },
        );
      } else {
        const expandedText = expandVaultImages(payload.text, payload.images);
        const inserted = insertPlainEditorText(display, [], start, end, expandedText);
        applyEditorState(
          {
            display: inserted.display,
            images: [],
            source: inserted.display,
            selection: { start: inserted.selection, end: inserted.selection },
          },
          { history: true },
        );
      }
      return;
    }
    if (!text) return;
    if (foldedMode && /!\[[^[\]\r\n]*\]\(data:image\//.test(text)) {
      const folded = foldVaultImages(text);
      if (folded.images.length) {
        const inserted = insertClipboardPayload(
          display,
          foldedImagesRef.current,
          start,
          end,
          { text: folded.display, images: folded.images },
        );
        setExpandedImage(null);
        applyEditorState(
          {
            display: inserted.display,
            images: inserted.images,
            selection: { start: inserted.selection, end: inserted.selection },
          },
          { history: true },
        );
        return;
      }
    }
    const inserted = insertPlainEditorText(
      display,
      foldedMode ? foldedImagesRef.current : [],
      start,
      end,
      text,
    );
    const nextImages = foldedMode
      ? reconcileFoldedImages(display, inserted.display, foldedImagesRef.current)
      : [];
    setExpandedImage(null);
    applyEditorState(
      {
        display: inserted.display,
        images: nextImages,
        selection: { start: inserted.selection, end: inserted.selection },
      },
      { history: true },
    );
  };

  /** 按住图片卡片拖动（方案 A）：吸附到目标段落并整段高亮，松手直接使用
   *  高亮对应的位置插入；拖到编辑区上下边缘时自动滚动。 */
  const beginImageDrag = (
    box: ImageTokenBox,
    event: React.MouseEvent<HTMLButtonElement>,
  ) => {
    if (event.button !== 0 || !imageFolded) return;
    event.preventDefault();
    event.stopPropagation();
    const startX = event.clientX;
    const startY = event.clientY;
    const label =
      box.alias || foldedImagesRef.current[box.index]?.displayAlias || '图片';
    let active = false;
    let mirror: ImageDropMirror | null = null;
    let rafId = 0;
    let latestTarget: ImageDropVisual | null = null;
    let cleanupScroll: (() => void) | null = null;
    const pointer = { x: startX, y: startY };

    const computeTarget = (
      clientX: number,
      clientY: number,
    ): ImageDropVisual | null => {
      const textarea = editorRef.current;
      const body = editorBodyRef.current;
      if (!mirror || !textarea || !body) return null;
      const area = textarea.getBoundingClientRect();
      if (
        clientX < area.left ||
        clientX > area.right ||
        clientY < area.top ||
        clientY > area.bottom
      ) {
        return null;
      }
      const resolved = mirror.resolve(clientX, clientY);
      if (!resolved) return null;
      const bodyRect = body.getBoundingClientRect();
      return {
        index: resolved.index,
        before: resolved.before,
        blockTop: resolved.blockTop - bodyRect.top,
        blockBottom: resolved.blockBottom - bodyRect.top,
        lineY:
          (resolved.before ? resolved.blockTop : resolved.blockBottom) -
          bodyRect.top,
        left: resolved.left - bodyRect.left,
        width: resolved.right - resolved.left,
      };
    };

    const updateDrag = (clientX: number, clientY: number) => {
      pointer.x = clientX;
      pointer.y = clientY;
      const target = computeTarget(clientX, clientY);
      latestTarget = target;
      setImageDrag({ index: box.index, label, x: clientX, y: clientY, target });
    };

    const activate = () => {
      const textarea = editorRef.current;
      if (!textarea) return;
      active = true;
      imageDragMovedRef.current = true;
      setExpandedImage(null);
      updateEditorImageSelection(null);
      mirror = createImageDropMirror(textarea, editorDisplayRef.current);

      const handleScroll = () => {
        if (!mirror) return;
        mirror.syncScroll(textarea.scrollTop);
        updateDrag(pointer.x, pointer.y);
      };
      textarea.addEventListener('scroll', handleScroll);
      cleanupScroll = () => textarea.removeEventListener('scroll', handleScroll);

      const tick = () => {
        if (!active) return;
        const area = textarea.getBoundingClientRect();
        const { x, y } = pointer;
        if (
          x >= area.left &&
          x <= area.right &&
          y >= area.top &&
          y <= area.bottom &&
          mirror
        ) {
          const edge = 52;
          let delta = 0;
          if (y < area.top + edge) {
            delta = -Math.ceil(((area.top + edge - y) / edge) * 16);
          } else if (y > area.bottom - edge) {
            delta = Math.ceil(((y - (area.bottom - edge)) / edge) * 16);
          }
          if (delta !== 0) {
            const maxScroll = Math.max(
              0,
              textarea.scrollHeight - textarea.clientHeight,
            );
            const next = Math.max(
              0,
              Math.min(maxScroll, textarea.scrollTop + delta),
            );
            if (next !== textarea.scrollTop) {
              textarea.scrollTop = next;
              mirror.syncScroll(next);
              updateDrag(x, y);
            }
          }
        }
        rafId = window.requestAnimationFrame(tick);
      };
      rafId = window.requestAnimationFrame(tick);
    };

    const onMove = (moveEvent: MouseEvent) => {
      if (!active) {
        if (
          Math.hypot(moveEvent.clientX - startX, moveEvent.clientY - startY) < 5
        ) {
          return;
        }
        activate();
        if (!active) return;
      }
      updateDrag(moveEvent.clientX, moveEvent.clientY);
    };

    const finish = (upEvent: MouseEvent) => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', finish);
      const wasActive = active;
      active = false;
      window.cancelAnimationFrame(rafId);
      cleanupScroll?.();
      cleanupScroll = null;
      mirror?.destroy();
      mirror = null;
      const target = latestTarget;
      latestTarget = null;
      setImageDrag(null);
      if (!wasActive) return;
      window.setTimeout(() => {
        imageDragMovedRef.current = false;
      }, 80);
      const textarea = editorRef.current;
      if (!textarea || !target) return;
      const area = textarea.getBoundingClientRect();
      if (
        upEvent.clientX < area.left ||
        upEvent.clientX > area.right ||
        upEvent.clientY < area.top ||
        upEvent.clientY > area.bottom
      ) {
        return;
      }
      const previousDisplay = editorDisplayRef.current;
      const moved = moveFoldedImageToken(
        previousDisplay,
        foldedImagesRef.current,
        box.index,
        target.index,
      );
      if (!moved) return;
      const withoutToken = mapStylesThroughEdit(
        foldedStylesRef.current,
        previousDisplay,
        moved.rest,
      );
      const nextStyles = mapStylesThroughRangeEdit(
        withoutToken,
        moved.display,
        moved.insertStart,
        moved.insertStart,
        moved.insertLength,
      );
      setExpandedImage(null);
      applyEditorState(
        {
          display: moved.display,
          images: moved.images,
          styles: nextStyles,
          selection: { start: moved.selection, end: moved.selection },
        },
        { history: true },
      );
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', finish);
  };

  /** 展开/收起单张图片的预览卡片。 */
  const toggleImagePreview = (
    box: ImageTokenBox,
    event: React.MouseEvent<HTMLButtonElement>,
  ) => {
    event.preventDefault();
    event.stopPropagation();
    if (expandedImage?.index === box.index) {
      setExpandedImage(null);
      return;
    }
    const image = foldedImagesRef.current[box.index];
    if (!image) return;
    const anchor = event.currentTarget.closest('.vault-image-chip');
    const rect = (anchor ?? event.currentTarget).getBoundingClientRect();
    const POPOVER_W = 380;
    const left = Math.max(12, Math.min(rect.left, window.innerWidth - POPOVER_W - 12));
    const placeAbove = rect.bottom + 360 > window.innerHeight && rect.top > 360;
    setExpandedImage({
      index: box.index,
      left,
      ...(placeAbove
        ? { bottom: Math.max(12, window.innerHeight - rect.top + 8) }
        : { top: rect.bottom + 8 }),
    });
    setAliasDraft(box.alias || image.displayAlias);
    setWidthDraft(box.widthPx ? String(box.widthPx) : '');
  };

  /** 把预览卡片里的别名 / 宽度写回编辑区占位文本与草稿。 */
  const applyTokenPatch = (patch: { alias?: string; width?: number | null }) => {
    if (!expandedImage) return;
    const index = expandedImage.index;
    const image = foldedImagesRef.current[index];
    if (!image) return;
    const next = updateFoldedImageToken(editorDisplayRef.current, index, patch);
    if (next === editorDisplayRef.current) return;
    if (patch.alias !== undefined) {
      const cleaned = patch.alias.replace(/[()[\]|\r\n]+/g, ' ').trim();
      foldedImagesRef.current[index] = { ...image, displayAlias: cleaned || image.displayAlias };
    }
    if (patch.width !== undefined) {
      foldedImagesRef.current[index] = {
        ...foldedImagesRef.current[index],
        width: patch.width && patch.width > 0 ? patch.width : undefined,
      };
    }
    applyEditorState(
      { display: next, images: foldedImagesRef.current.slice() },
      { history: true },
    );
  };

  const commitAliasDraft = () => {
    if (!expandedImage) return;
    const image = foldedImagesRef.current[expandedImage.index];
    if (!image) return;
    const cleaned = aliasDraft.replace(/[()[\]|\r\n]+/g, ' ').trim();
    const currentAlias = image.displayAlias || '';
    if (!cleaned) {
      setAliasDraft(currentAlias);
      return;
    }
    if (cleaned === currentAlias) return;
    applyTokenPatch({ alias: cleaned });
  };

  const commitWidthDraft = () => {
    if (!expandedImage) return;
    const image = foldedImagesRef.current[expandedImage.index];
    if (!image) return;
    const raw = widthDraft.replace(/[^\d]/g, '');
    const currentWidth = image.width;
    if (!raw) {
      if (currentWidth) {
        applyTokenPatch({ width: null });
        setWidthDraft('');
      }
      return;
    }
    const value = Math.max(1, Math.min(IMAGE_WIDTH_MAX, Number(raw)));
    const normalized = String(value);
    if (normalized !== widthDraft) setWidthDraft(normalized);
    if (value === currentWidth) return;
    applyTokenPatch({ width: value });
  };

  const clearImageWidth = () => {
    setWidthDraft('');
    commitWidthDraftValue(null);
  };

  const commitWidthDraftValue = (width: number | null) => {
    applyTokenPatch({ width });
  };

  // 编辑区宽度变化时重新量行号位置（窗口缩放 / 侧栏宽度变化）。
  useEffect(() => {
    if (!editing) return;
    const textarea = editorRef.current;
    if (!textarea) return;
    const observer = new ResizeObserver(() => setEditorSizeTick((tick) => tick + 1));
    observer.observe(textarea);
    return () => observer.disconnect();
  }, [editing]);

  // 编辑态行号：按 textarea 的实际换行宽度测量每一源代码行的显示位置。
  useLayoutEffect(() => {
    if (!editing) {
      setEditorLines([]);
      return;
    }
    const textarea = editorRef.current;
    if (!textarea) return;
    const style = window.getComputedStyle(textarea);
    const paddingLeft = parseFloat(style.paddingLeft) || 0;
    const paddingRight = parseFloat(style.paddingRight) || 0;
    const paddingTop = parseFloat(style.paddingTop) || 0;
    const lineHeight = parseFloat(style.lineHeight) || 25.2;
    const contentWidth = Math.max(
      20,
      textarea.clientWidth - paddingLeft - paddingRight,
    );
    const lines = editorDisplay.split('\n');
    const mirror = document.createElement('div');
    mirror.className = 'vault-measure';
    mirror.style.width = `${contentWidth}px`;
    mirror.style.fontFamily = style.fontFamily;
    mirror.style.fontSize = style.fontSize;
    mirror.style.fontWeight = style.fontWeight;
    mirror.style.fontStyle = style.fontStyle;
    mirror.style.letterSpacing = style.letterSpacing;
    mirror.style.lineHeight = style.lineHeight;
    mirror.style.whiteSpace = 'pre-wrap';
    mirror.style.wordBreak = 'break-word';
    mirror.style.overflowWrap = 'break-word';
    mirror.style.tabSize = (style as CSSStyleDeclaration & { tabSize?: string }).tabSize || '4';
    const rows: HTMLDivElement[] = [];
    for (const line of lines) {
      const row = document.createElement('div');
      row.style.minHeight = `${lineHeight}px`;
      row.textContent = line || '\u200b';
      mirror.appendChild(row);
      rows.push(row);
    }
    document.body.appendChild(mirror);
    let top = paddingTop;
    const next: GutterLine[] = rows.map((row, index) => {
      const height = Math.max(row.getBoundingClientRect().height, lineHeight);
      const item: GutterLine = { key: index, line: index + 1, top };
      top += height;
      return item;
    });
    document.body.removeChild(mirror);
    setEditorLines(next);
  }, [editing, editorDisplay, editorSizeTick]);

  // 阅读态标题折叠（参考 Obsidian）：给每个标题前注入折叠按钮，按折叠状态隐藏其辖区内容。
  useEffect(() => {
    if (!unlocked || editing || !activeNoteId || noteLoading || noteId !== activeNoteId) {
      return;
    }
    const scroller = docScrollRef.current;
    const doc = scroller?.querySelector<HTMLElement>('.vault-doc');
    if (!doc) return;
    const folded = new Set(foldedHeadings);
    let frame = 0;
    const apply = () => {
      const layout = getHeadingLayout(doc);
      const { blocks, headings } = layout;
      headings.forEach((heading) => {
        const element = blocks[heading.blockIndex];
        if (!element) return;
        let button = element.querySelector<HTMLButtonElement>(
          ':scope > .vault-heading-fold',
        );
        if (!button) {
          button = document.createElement('button');
          button.type = 'button';
          button.className = 'vault-heading-fold';
          const icon = document.createElement('span');
          icon.className = 'vault-heading-fold-icon';
          icon.setAttribute('aria-hidden', 'true');
          button.appendChild(icon);
          element.insertBefore(button, element.firstChild);
        }
        const isFolded = folded.has(heading.headingIndex);
        button.dataset.headingFold = String(heading.headingIndex);
        button.setAttribute('aria-expanded', String(!isFolded));
        button.setAttribute(
          'aria-label',
          isFolded ? '展开该标题下的内容' : '折叠该标题下的内容',
        );
        button.title = isFolded ? '展开' : '折叠';
        element.classList.toggle('is-folded', isFolded);
      });
      const hiddenBlocks = computeHiddenBlockIndexes(layout, folded);
      blocks.forEach((block, index) => {
        if (hiddenBlocks.has(index)) block.hidden = true;
        else block.hidden = false;
      });
    };
    apply();
    // Mermaid 等异步渲染会替换正文块：重新套用折叠状态，避免新节点漏隐藏。
    const observer = new MutationObserver(() => {
      window.cancelAnimationFrame(frame);
      frame = window.requestAnimationFrame(apply);
    });
    observer.observe(doc, { childList: true });
    return () => {
      window.cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, [
    noteContent,
    editing,
    unlocked,
    activeNoteId,
    noteId,
    noteLoading,
    foldedHeadings,
  ]);

  // 标题折叠按钮点击（事件委托，按钮随渲染重建也不需要重新绑定）。
  useEffect(() => {
    if (!unlocked || editing || !activeNoteId || noteLoading || noteId !== activeNoteId) {
      return;
    }
    const doc = docScrollRef.current?.querySelector<HTMLElement>('.vault-doc');
    if (!doc || !activeNoteId) return;
    const noteKey = activeNoteId;
    const onClick = (event: MouseEvent) => {
      const target =
        event.target instanceof Element
          ? event.target.closest<HTMLElement>('.vault-heading-fold')
          : null;
      if (!target || !doc.contains(target)) return;
      event.preventDefault();
      event.stopPropagation();
      const headingIndex = Number(target.getAttribute('data-heading-fold'));
      if (!Number.isFinite(headingIndex)) return;
      setFoldedHeadingsByNote((previous) => {
        const current = new Set(previous[noteKey] ?? []);
        if (current.has(headingIndex)) current.delete(headingIndex);
        else current.add(headingIndex);
        return {
          ...previous,
          [noteKey]: [...current].sort((a, b) => a - b),
        };
      });
    };
    doc.addEventListener('click', onClick);
    return () => doc.removeEventListener('click', onClick);
  }, [unlocked, editing, activeNoteId, noteContent, noteId, noteLoading]);

  // 阅读态图片点击选中：高亮当前图片，点击其他位置或按 Esc 取消。
  useEffect(() => {
    if (!unlocked || editing || !activeNoteId || noteLoading || noteId !== activeNoteId) {
      setSelectedDocImage(null);
      return;
    }
    const doc = docScrollRef.current?.querySelector<HTMLElement>('.vault-doc');
    if (!doc) return;
    const images = () => Array.from(doc.querySelectorAll<HTMLImageElement>('img'));
    const onClick = (event: MouseEvent) => {
      const target = event.target instanceof Element ? event.target : null;
      const img = target?.closest('img');
      if (img && doc.contains(img)) {
        event.preventDefault();
        const index = images().indexOf(img as HTMLImageElement);
        setSelectedDocImage(index >= 0 ? index : null);
        return;
      }
      setSelectedDocImage(null);
    };
    const onDragStart = (event: DragEvent) => {
      if (event.target instanceof Element && event.target.closest('img')) {
        event.preventDefault();
      }
    };
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target instanceof Element ? event.target : null;
      if (!target || !doc.contains(target)) setSelectedDocImage(null);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setSelectedDocImage(null);
    };
    doc.addEventListener('click', onClick);
    doc.addEventListener('dragstart', onDragStart);
    document.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      doc.removeEventListener('click', onClick);
      doc.removeEventListener('dragstart', onDragStart);
      document.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [unlocked, editing, activeNoteId, noteId, noteLoading, noteContent]);

  // 选中状态同步到渲染后的图片节点（Markdown 重新渲染后也能恢复）。
  useEffect(() => {
    if (!unlocked || editing) return;
    const doc = docScrollRef.current?.querySelector<HTMLElement>('.vault-doc');
    if (!doc) return;
    const images = Array.from(doc.querySelectorAll<HTMLImageElement>('img'));
    images.forEach((img, index) => {
      img.draggable = false;
      img.classList.toggle('is-selected', index === selectedDocImage);
    });
  }, [
    selectedDocImage,
    unlocked,
    editing,
    noteContent,
    activeNoteId,
    noteId,
    noteLoading,
    foldedHeadingsKey,
  ]);

  const handleError = (error: unknown, fallback: string) => {
    if (errCode(error) === 'vault_locked') {
      markVaultLocked();
      message.warning('安全堡垒已锁定，请重新输入密码');
      return;
    }
    message.error(errText(error, fallback));
  };

  // 侧边栏「新建资料」请求：只在确实请求新建时弹出一次；点击已有资料不会触发。
  useEffect(() => {
    if (!vaultPendingNew) return;
    const folder = vaultPendingNew.folder;
    clearVaultNewRequest();
    if (unlocked) {
      setNewTitle('');
      setNewContent('');
      setNewFolder(folder);
      setNewOpen(true);
    }
  }, [vaultPendingNew, unlocked, clearVaultNewRequest]);

  // 解锁后若没有选中资料：优先恢复最近打开的资料，否则选中第一条。
  useEffect(() => {
    if (unlocked && !activeNoteId && notes.length > 0) {
      const target = notes.find((note) => note.id === lastNoteId) ?? notes[0];
      openVaultNote(target.id);
    }
  }, [unlocked, activeNoteId, notes, lastNoteId, openVaultNote]);

  // 载入当前资料明文（只保存在内存里，磁盘上始终是密文）。
  useEffect(() => {
    if (!unlocked) {
      setNoteOpenError(null);
      return;
    }
    setNoteOpenError(null);
    const targetId = activeNoteId;
    loadVaultNote(targetId).catch((error) => {
      if (errCode(error) === 'vault_locked') {
        message.warning('安全堡垒已锁定，请重新输入密码');
        return;
      }
      const text = errText(error, '读取资料失败');
      if (targetId) setNoteOpenError({ id: targetId, message: text });
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeNoteId, unlocked, loadVaultNote]);

  // 文档目录：阅读态从渲染后的标题（h1–h4）生成；编辑态从编辑器文本实时切分，
  // 这样进入编辑模式后左侧目录继续展示，并跟随正在编辑的内容更新。
  useEffect(() => {
    tocPinRef.current = null;
    window.clearTimeout(tocPinTimerRef.current);
    if (!unlocked || !activeNoteId || noteLoading || noteId !== activeNoteId) {
      setTocItems((prev) => (prev.length ? [] : prev));
      setActiveTocId(null);
      return;
    }

    if (editing) {
      // CM 模式的真源是编辑器文档（已实时同步到 noteContent）；旧 textarea 用折叠显示文本。
      const split = splitMarkdownOutline(vaultCm ? noteContent : editorDisplay);
      const indexes = outlineDisplayIndexes(split);
      const items: TocItem[] = indexes.map((sectionIndex, pos) => {
        const section = split.sections[sectionIndex];
        return {
          id: `vault-edit-h-${pos}`,
          text: section.title,
          level: section.level,
          sectionPos: pos,
          line: section.startLine,
        };
      });
      setTocItems(items);
      // 刚切入编辑时按已同步的目标标题定位焦点，避免先闪到目录第一项再跳回。
      // 进入编辑的目标锚点此刻可能还在 readViewPosRef（恢复 effect 在本 effect 之后执行）。
      const pendingReadPos =
        readViewPosRef.current?.noteId === activeNoteId ? readViewPosRef.current : null;
      const sectionPos =
        (editViewPosRef.current?.noteId === activeNoteId
          ? editViewPosRef.current.sectionPos
          : null) ??
        pendingReadPos?.sectionPos ??
        (vaultCm ? cmRef.current?.captureViewPos()?.sectionPos : null);
      const target = sectionPos !== null && sectionPos !== undefined ? items[sectionPos] : null;
      setActiveTocId((current) =>
        target?.id ??
        (items.some((item) => item.id === current) ? current : (items[0]?.id ?? null)),
      );
      return;
    }

    const scroller = docScrollRef.current;
    if (!scroller) return;
    const nodes = Array.from(scroller.querySelectorAll<HTMLElement>('h1, h2, h3, h4'));
    const items: TocItem[] = nodes.map((node, index) => {
      const id = `vault-h-${index}`;
      node.id = id;
      node.dataset.vaultHeading = '1';
      return {
        id,
        text: (node.textContent ?? '').trim(),
        level: Number(node.tagName.slice(1)),
        sectionPos: index,
      };
    });
    setTocItems(items);
    // 内容刷新（如保存后重新载入）时不要强制把焦点拉回首项，按当前滚动位置准确恢复。
    setActiveTocId(headingIdAtScroll(scroller) ?? items[0]?.id ?? null);
  }, [noteContent, editorDisplay, editing, vaultCm, unlocked, activeNoteId, noteId, noteLoading]);

  // 阅读态把 ```mermaid 代码块渲染成流程图；失败时保留源码并给出提示。
  useEffect(() => {
    if (!unlocked || editing || !activeNoteId || noteLoading || noteId !== activeNoteId) return;
    const scroller = docScrollRef.current;
    if (!scroller) return;
    const blocks = Array.from(
      scroller.querySelectorAll<HTMLElement>('pre > code.language-mermaid'),
    );
    if (!blocks.length) return;
    let cancelled = false;

    const renderAll = async () => {
      for (const code of blocks) {
        if (cancelled) return;
        const pre = code.parentElement;
        if (!pre || pre.dataset.mermaidState) continue;
        pre.dataset.mermaidState = 'pending';
        const source = (code.textContent ?? '').trim();
        const holder = document.createElement('div');
        holder.className = 'vault-mermaid';
        try {
          const svg = await renderMermaidSvg(source);
          if (cancelled) return;
          holder.innerHTML = svg;
        } catch (error) {
          if (cancelled) return;
          holder.classList.add('is-error');
          const tip = document.createElement('div');
          tip.className = 'vault-mermaid-tip';
          const reason = error instanceof Error ? error.message.split('\n')[0] : '语法有误';
          tip.textContent = `流程图渲染失败：${reason}`;
          const preError = document.createElement('pre');
          preError.className = 'vault-mermaid-error';
          preError.textContent = source;
          holder.append(tip, preError);
        }
        if (cancelled) return;
        pre.replaceWith(holder);
      }
    };
    void renderAll();
    return () => {
      cancelled = true;
    };
  }, [noteContent, editing, unlocked, activeNoteId, noteId, noteLoading]);

  const toggleToc = () => {
    setTocOpen((previous) => {
      const next = !previous;
      try {
        window.localStorage.setItem(TOC_STORAGE_KEY, next ? '1' : '0');
      } catch {
        // 本地存储不可用时忽略
      }
      return next;
    });
  };

  const clearTocPin = () => {
    tocPinRef.current = null;
    window.clearTimeout(tocPinTimerRef.current);
  };

  // 目录拖拽排序：在源文本章节上做整段搬家，再写回加密文档。
  const clearTocDragState = () => {
    setTocDragging(null);
    setTocDrop(null);
    tocDragRef.current = null;
  };

  const tocDropSide = (event: React.DragEvent<HTMLElement>): DropPosition => {
    const rect = event.currentTarget.getBoundingClientRect();
    return event.clientY < rect.top + rect.height / 2 ? 'before' : 'after';
  };

  const handleTocDragOver = (
    event: React.DragEvent<HTMLElement>,
    sectionPos: number,
  ) => {
    if (tocDragRef.current === null) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
    const position = tocDropSide(event);
    setTocDrop((current) =>
      current?.sectionPos === sectionPos && current?.position === position
        ? current
        : { sectionPos, position },
    );
  };

  const handleTocDrop = (
    event: React.DragEvent<HTMLElement>,
    sectionPos: number,
  ) => {
    event.preventDefault();
    event.stopPropagation();
    const fromPos = tocDragRef.current;
    clearTocDragState();
    if (fromPos === null) return;
    const position = tocDropSide(event);
    if (fromPos === sectionPos) return;

    if (editing && vaultCm) {
      // CM 模式：直接基于编辑器完整原文重排，最小差异回写 EditorState（保留 CM 撤销栈）。
      const source = cmRef.current?.getDoc() ?? useStore.getState().vaultNoteContent;
      const split = splitMarkdownOutline(source);
      const displayIdx = outlineDisplayIndexes(split);
      if (displayIdx.length !== tocItems.length) {
        message.warning('目录与正文结构不一致，已取消排序');
        return;
      }
      const next = reorderOutline(split, displayIdx, fromPos, sectionPos, position);
      if (next === source) return;
      const movedTitle = split.sections[displayIdx[fromPos]].title;
      const nextSplit = splitMarkdownOutline(next);
      const nextIdx = outlineDisplayIndexes(nextSplit);
      const landed = nextIdx.find((i) => nextSplit.sections[i].title === movedTitle);
      cmRef.current?.replaceDoc(next, {
        caretLine: landed !== undefined ? nextSplit.sections[landed].startLine : undefined,
      });
      void saveVaultNote()
        .then(() => message.success('章节顺序已保存'))
        .catch((error: unknown) => {
          cmRef.current?.replaceDoc(source);
          message.error(error instanceof Error ? error.message : '排序保存失败');
        });
      return;
    }

    if (editing) {
      // 编辑态：编辑器里图片是折叠占位（data URL 在独立数组里）。先把占位还原成完整
      // Markdown 再重排，否则会把占位当正文写回、破坏图片；重排后重新折叠，经统一入口
      // 提交（同步草稿、撤销栈、光标），最后写回加密文档。
      const foldedMode = useStore.getState().vaultImageFolded;
      const display = editorDisplayRef.current;
      const images = foldedImagesRef.current;
      const displaySplit = splitMarkdownOutline(display);
      const displayIdx = outlineDisplayIndexes(displaySplit);
      if (displayIdx.length !== tocItems.length) {
        message.warning('目录与正文结构不一致，已取消排序');
        return;
      }
      const fullSource = foldedMode
        ? expandVaultContent(display, images, foldedStylesRef.current)
        : display;
      const sourceSplit = splitMarkdownOutline(fullSource);
      const sourceIdx = outlineDisplayIndexes(sourceSplit);
      if (sourceIdx.length !== displayIdx.length) {
        message.warning('目录与正文结构不一致，已取消排序');
        return;
      }
      const nextSource = reorderOutline(sourceSplit, sourceIdx, fromPos, sectionPos, position);
      if (nextSource === fullSource) return;
      const nextFolded = foldedMode ? foldVaultContent(nextSource) : null;
      const nextDisplay = nextFolded ? nextFolded.display : nextSource;
      const nextImages = nextFolded ? nextFolded.images : [];
      const nextStyles = nextFolded ? nextFolded.styles : [];

      // 光标落到被移动章节的新位置（标题行首），重复标题时取第一个，仅影响定位。
      const movedTitle = sourceSplit.sections[sourceIdx[fromPos]].title;
      const nextSplit = splitMarkdownOutline(nextDisplay);
      const nextIdx = outlineDisplayIndexes(nextSplit);
      const landed = nextIdx.find((i) => nextSplit.sections[i].title === movedTitle);
      const selection =
        landed !== undefined
          ? (() => {
              const caret = nextSplit.lines
                .slice(0, nextSplit.sections[landed].startLine)
                .reduce((sum, line) => sum + line.length + 1, 0);
              return { start: caret, end: caret };
            })()
          : undefined;

      const ok = applyEditorState(
        { display: nextDisplay, images: nextImages, styles: nextStyles, source: nextSource, selection },
        { history: true },
      );
      if (!ok) return;
      void saveVaultNote()
        .then(() => message.success('章节顺序已保存'))
        .catch((error: unknown) => {
          // 保存失败：撤销刚才压入的历史，恢复重排前的显示文本、图片与草稿。
          undoEditor();
          message.error(error instanceof Error ? error.message : '排序保存失败');
        });
      return;
    }

    const source = useStore.getState().vaultNoteContent;
    const split = splitMarkdownOutline(source);
    const displayIdx = outlineDisplayIndexes(split);
    // 目录项数量与源文本显示章节数量必须一致，否则不重排，避免错位写坏文档。
    if (displayIdx.length !== tocItems.length) {
      message.warning('目录与正文结构不一致，已取消排序');
      return;
    }
    const next = reorderOutline(split, displayIdx, fromPos, sectionPos, position);
    if (next === source) return;
    setVaultNoteDraft(next);
    void saveVaultNote()
      .then(() => message.success('章节顺序已保存'))
      .catch((error: unknown) => {
        // 保存失败时回滚草稿，保持界面与磁盘一致。
        setVaultNoteDraft(source);
        message.error(error instanceof Error ? error.message : '排序保存失败');
      });
  };

  // 用户主动滚动/点击正文时解除固定，交还滚动自动定位。
  const handleManualDocScroll = () => {
    if (tocPinRef.current) clearTocPin();
  };

  /** 记录阅读视图当前定位（标题锚点 + 滚动比例），供切入编辑模式时复现位置。 */
  const captureReadViewPos = (tocId: string | null) => {
    const scroller = docScrollRef.current;
    if (!scroller) return;
    const max = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
    const node = tocId
      ? scroller.querySelector<HTMLElement>(`[id="${tocId}"]`)
      : null;
    const item = tocItems.find((entry) => entry.id === tocId) ?? null;
    const pos =
      item?.sectionPos ??
      (tocId?.startsWith('vault-h-') ? Number(tocId.slice(8)) : Number.NaN);
    readViewPosRef.current = {
      noteId: activeNoteId,
      ratio: max ? scroller.scrollTop / max : 0,
      sectionPos: Number.isFinite(pos) ? pos : null,
      headingText: node ? (node.textContent ?? '').trim() || null : null,
      headingLevel: node ? Number(node.tagName.slice(1)) || null : null,
    };
  };

  const scrollToHeading = (target: HTMLElement, id: string) => {
    const scroller = docScrollRef.current;
    if (!scroller) return;
    const rawTop =
      target.getBoundingClientRect().top -
      scroller.getBoundingClientRect().top +
      scroller.scrollTop -
      18;
    const maxTop = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
    const top = Math.min(maxTop, Math.max(0, rawTop));
    // 记录本次定位目标与终点：平滑滚动途中固定高亮所点条目，不再随滚动事件漂移。
    tocPinRef.current = { id, stopTop: top };
    window.clearTimeout(tocPinTimerRef.current);
    scroller.scrollTo({ top, behavior: 'smooth' });
    captureReadViewPos(id);
  };

  const jumpToHeading = (id: string) => {
    const scroller = docScrollRef.current;
    if (!scroller) return;
    const target = scroller.querySelector<HTMLElement>(`#${id}`);
    if (!target) return;
    tocPinRef.current = { id, stopTop: null };
    window.clearTimeout(tocPinTimerRef.current);
    setActiveTocId(id);
    // 目标标题被折叠的上级标题遮住时，先展开再滚动（与 Obsidian 一致）。
    const doc = scroller.querySelector<HTMLElement>('.vault-doc');
    if (doc && activeNoteId) {
      const layout = getHeadingLayout(doc);
      const targetIndex = layout.blocks.indexOf(target);
      const current = new Set(foldedHeadingsByNote[activeNoteId] ?? []);
      if (targetIndex >= 0 && current.size) {
        const covering = foldedAncestorsOf(layout, targetIndex, current);
        if (covering.length) {
          covering.forEach((headingIndex) => current.delete(headingIndex));
          setFoldedHeadingsByNote((previous) => ({
            ...previous,
            [activeNoteId]: [...current].sort((a, b) => a - b),
          }));
          let attempts = 0;
          const scrollWhenVisible = () => {
            if (target.hidden && attempts < 12) {
              attempts += 1;
              window.requestAnimationFrame(scrollWhenVisible);
              return;
            }
            scrollToHeading(target, id);
          };
          window.requestAnimationFrame(scrollWhenVisible);
          return;
        }
      }
    }
    scrollToHeading(target, id);
  };

  // 目录点击：点当前高亮且有子章节的项 → 折叠/展开（不改变焦点）；
  // 否则阅读态跳到渲染标题、编辑态把光标与视口移到编辑器对应行，并把焦点切过去。
  const jumpToTocItem = (item: TocItem, node?: TocTreeNode) => {
    if (node && activeTocId === item.id && node.hasChildren) {
      toggleTocFold(node);
      return;
    }
    if (!editing) {
      jumpToHeading(item.id);
      return;
    }
    if (item.line === undefined) return;
    // 平滑滚动途中固定高亮所点条目，滚动结束后交还给滚动跟随。
    tocPinRef.current = { id: item.id, stopTop: null };
    window.clearTimeout(tocPinTimerRef.current);
    tocPinTimerRef.current = window.setTimeout(() => {
      if (tocPinRef.current?.id === item.id) tocPinRef.current = null;
    }, 420);
    setActiveTocId(item.id);
    if (vaultCm) {
      cmRef.current?.jumpToLine(item.line);
      return;
    }
    const textarea = editorRef.current;
    if (!textarea) return;
    const lines = editorDisplay.split('\n');
    const caret = lines.slice(0, item.line).reduce((sum, text) => sum + text.length + 1, 0);
    textarea.focus();
    textarea.setSelectionRange(caret, caret);
    const max = Math.max(0, textarea.scrollHeight - textarea.clientHeight);
    textarea.scrollTop = Math.min(max, Math.max(0, (editorLines[item.line]?.top ?? 0) - 24));
    setEditorScrollTop(textarea.scrollTop);
  };

  const syncActiveTocFromScroll = (): string | null => {
    const scroller = docScrollRef.current;
    if (!scroller) return null;
    const current = headingIdAtScroll(scroller);
    if (current) setActiveTocId((prev) => (prev === current ? prev : current));
    return current;
  };

  const handleDocScroll = () => {
    const scroller = docScrollRef.current;
    if (!scroller) return;
    const pin = tocPinRef.current;
    if (pin) {
      // 目录点击触发的定位滚动：全程固定高亮所点条目，避免高亮在滚动途中跳动闪烁。
      setActiveTocId((prev) => (prev === pin.id ? prev : pin.id));
      captureReadViewPos(pin.id);
      if (pin.stopTop !== null) {
        window.clearTimeout(tocPinTimerRef.current);
        tocPinTimerRef.current = window.setTimeout(() => {
          const sc = docScrollRef.current;
          const current = tocPinRef.current;
          if (!sc || !current || current.stopTop === null) return;
          // 停在目标处：保持所点条目的高亮；若滚动停在别处（如拖动滚动条打断），恢复自动定位。
          if (Math.abs(sc.scrollTop - current.stopTop) > 2) {
            clearTocPin();
            captureReadViewPos(syncActiveTocFromScroll());
          }
        }, 160);
      }
      return;
    }
    captureReadViewPos(syncActiveTocFromScroll());
  };

  /**
   * 编辑态视口滚动跟随：取视口顶部行之上最近的目录标题作为焦点；
   * 同时持续记录编辑视口锚点，避免保存退出时 CM 句柄已清理而拿不到位置。
   */
  const syncActiveTocFromEditorPos = ({
    line,
    ratio,
  }: {
    line: number;
    ratio: number;
  }) => {
    if (!editing) return;
    const pin = tocPinRef.current;
    const matched = pin
      ? tocItems.find((item) => item.id === pin.id) ?? null
      : (() => {
          let found: TocItem | null = null;
          for (const item of tocItems) {
            if (item.line === undefined) continue;
            if (item.line <= line) found = item;
            else break;
          }
          return found;
        })();
    if (matched) {
      setActiveTocId((prev) => (prev === matched.id ? prev : matched.id));
    }
    editViewPosRef.current = {
      noteId: activeNoteId,
      ratio,
      sectionPos: matched?.sectionPos ?? null,
      headingText: matched?.text ?? null,
      headingLevel: matched?.level ?? null,
    };
  };

  // 目录焦点变化时把当前项滚入目录可视区（拖拽排序期间不打断）。
  useEffect(() => {
    if (!activeTocId || tocDragging !== null) return;
    const nav = tocListRef.current;
    const item = nav?.querySelector<HTMLElement>(`[data-toc-id="${activeTocId}"]`);
    if (!nav || !item) return;
    const navRect = nav.getBoundingClientRect();
    const itemRect = item.getBoundingClientRect();
    if (itemRect.top < navRect.top + 8 || itemRect.bottom > navRect.bottom - 8) {
      nav.scrollTop += itemRect.top - navRect.top - nav.clientHeight / 2 + itemRect.height / 2;
    }
  }, [activeTocId, tocDragging]);

  // 阅读视图定位到哪里，进入编辑模式后保持位置不变：按目录标题序号对齐同一标题，
  // 比例仅作兜底，避免阅读/编辑行高不同导致同一比例落到不同章节。
  // 必须用 useEffect：CM6 的 EditorView 在其子组件 useEffect 中创建，layout 阶段尚不可用。
  useEffect(() => {
    if (!editing || !readViewPosRef.current) return;
    const snap = readViewPosRef.current;
    readViewPosRef.current = null;
    if (snap.noteId !== activeNoteId) return;
    const split = splitMarkdownOutline(useStore.getState().vaultNoteContent);
    const indexes = outlineDisplayIndexes(split);
    const sectionIndex =
      snap.sectionPos !== null ? indexes[snap.sectionPos] : undefined;
    const targetLine =
      sectionIndex !== undefined ? split.sections[sectionIndex].startLine : null;
    const anchor = {
      noteId: activeNoteId,
      ratio: snap.ratio,
      sectionPos: snap.sectionPos,
      headingText: snap.headingText,
      headingLevel: snap.headingLevel,
    };
    const apply = () => {
      if (vaultCm) {
        if (targetLine !== null) {
          cmRef.current?.jumpToLine(targetLine, { smooth: false, focus: false });
        } else {
          cmRef.current?.scrollToRatio(snap.ratio);
        }
      } else {
        const textarea = editorRef.current;
        if (textarea) {
          const max = Math.max(0, textarea.scrollHeight - textarea.clientHeight);
          const lineTop = targetLine !== null ? editorLines[targetLine]?.top : undefined;
          const nextTop =
            lineTop !== undefined
              ? Math.min(max, Math.max(0, lineTop - 24))
              : Math.min(max, Math.max(0, snap.ratio * max));
          textarea.scrollTop = nextTop;
          setEditorScrollTop(textarea.scrollTop);
        }
      }
      // 立即同步锚点：若用户很快点「取消」，编辑滚动回调可能尚未触发。
      editViewPosRef.current = anchor;
    };
    apply();
    // CM6 刚挂载时首帧可能尚未完成行高测量，下一帧按同一目标校准一次。
    const raf = window.requestAnimationFrame(apply);
    return () => window.cancelAnimationFrame(raf);
  }, [editing, vaultCm, noteId, activeNoteId]);

  // 编辑态卸载前（保存退出、取消编辑等）同步捕获视口锚点；layout cleanup 在 DOM 移除前执行。
  // 注意：阅读态分支不能在此清空 editViewPosRef，它会先于下方阅读恢复 effect 执行，导致退出后回顶。
  useLayoutEffect(() => {
    if (!editing) return;
    return () => {
      if (vaultCm) {
        // 删除子树的 useImperativeHandle 会先于父级 layout cleanup 清空 cmRef.current，
        // 因此以编辑滚动期间持续维护的 editViewPosRef 为准；句柄仍有效时再补充一次。
        const pos = cmRef.current?.captureViewPos();
        if (pos) editViewPosRef.current = { noteId: activeNoteId, ...pos };
        return;
      }
      const textarea = editorRef.current;
      if (!textarea) return;
      if (editViewPosRef.current?.noteId === activeNoteId) return;
      const max = Math.max(0, textarea.scrollHeight - textarea.clientHeight);
      const display = editorDisplayRef.current;
      const split = splitMarkdownOutline(display);
      const indexes = outlineDisplayIndexes(split);
      const approxLine = Math.floor(
        (textarea.scrollTop / Math.max(1, textarea.scrollHeight)) * split.lines.length,
      );
      let matched: number | undefined;
      for (const i of indexes) {
        if (split.sections[i].startLine <= approxLine) matched = i;
        else break;
      }
      const section = matched !== undefined ? split.sections[matched] : null;
      editViewPosRef.current = {
        noteId: activeNoteId,
        ratio: max ? textarea.scrollTop / max : 0,
        sectionPos: matched !== undefined ? indexes.indexOf(matched) : null,
        headingText: section?.title ?? null,
        headingLevel: section?.level ?? null,
      };
    };
  }, [editing, vaultCm, noteId, activeNoteId]);

  // 阅读视图即将卸载（进入编辑）前，实时捕获当前视口，不依赖可能过期的滚动缓存。
  useLayoutEffect(() => {
    if (editing) return;
    return () => {
      const scroller = docScrollRef.current;
      if (!scroller || !activeNoteId) return;
      captureReadViewPos(headingIdAtScroll(scroller));
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editing, activeNoteId]);

  // 编辑完成保存/取消后回到阅读视图：首帧绘制前按目录标题序号对齐同一标题，
  // 瞬时落位（无平滑滚动），比例仅作兜底。
  useLayoutEffect(() => {
    if (editing || !editViewPosRef.current) return;
    const snap = editViewPosRef.current;
    editViewPosRef.current = null;
    if (snap.noteId !== activeNoteId) return;
    const scroller = docScrollRef.current;
    if (!scroller) return;
    // 阅读态标题 id 的常规编号在下方 useEffect 中完成；这里先补齐，供定位与目录焦点判定。
    Array.from(scroller.querySelectorAll<HTMLElement>('h1, h2, h3, h4')).forEach(
      (node, index) => {
        if (!node.id) {
          node.id = `vault-h-${index}`;
          node.dataset.vaultHeading = '1';
        }
      },
    );
    const maxTop = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
    const target =
      snap.sectionPos !== null
        ? scroller.querySelector<HTMLElement>(`[id="vault-h-${snap.sectionPos}"]`)
        : null;
    const restoreTop =
      target && !target.hidden
        ? target.getBoundingClientRect().top -
          scroller.getBoundingClientRect().top +
          scroller.scrollTop -
          18
        : snap.ratio * maxTop;
    // 临时关闭 CSS smooth，瞬时落位；下一帧恢复，目录点击仍保持平滑滚动。
    const prevBehavior = scroller.style.scrollBehavior;
    scroller.style.scrollBehavior = 'auto';
    scroller.scrollTop = Math.min(maxTop, Math.max(0, restoreTop));
    window.requestAnimationFrame(() => {
      scroller.style.scrollBehavior = prevBehavior;
    });
    captureReadViewPos(headingIdAtScroll(scroller));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editing, activeNoteId, noteContent]);

  const submitSetup = async () => {
    if (!pw) {
      message.warning('请设置密码');
      return;
    }
    if (pw !== pw2) {
      message.warning('两次输入的密码不一致');
      return;
    }
    setBusy(true);
    try {
      const result = await vaultSetup(pw, enableRecovery);
      setBusy(false);
      setPw('');
      setPw2('');
      if (result.recoveryKey) setRevealKey(result.recoveryKey);
      message.success('安全堡垒已创建并解锁');
    } catch (error) {
      setBusy(false);
      message.error(errText(error, '创建安全堡垒失败'));
    }
  };

  const submitUnlock = async () => {
    if (!pw) {
      message.warning('请输入密码');
      return;
    }
    setBusy(true);
    try {
      await vaultUnlock(pw);
      setBusy(false);
      setPw('');
    } catch (error) {
      setBusy(false);
      message.error(errText(error, '解锁失败'));
    }
  };

  const createNote = async () => {
    const title = newTitle.trim() || '未命名';
    try {
      const note = await vaultCreateNote(title, newContent, newFolder);
      setNewOpen(false);
      setNewTitle('');
      setNewContent('');
      const folder = newFolder;
      setNewFolder('');
      openVaultNote(note.id);
      message.success(
        folder ? `已在「${folder}」创建「${note.title}」` : `已创建「${note.title}」`,
      );
    } catch (error) {
      handleError(error, '创建资料失败');
    }
  };

  if (!vaultEnabled) {
    return (
      <div className="vault-page">
        <div className="vault-gate">
          <LockOutlined className="vault-gate-icon" />
          <h2>安全堡垒未启用</h2>
          <p>在设置中开启「安全堡垒」后，可在此创建加密资料库。</p>
          <Button type="primary" icon={<SettingOutlined />} onClick={openSettings}>
            打开设置
          </Button>
        </div>
      </div>
    );
  }

  if (loading && !initialized && !vaultDir) {
    return (
      <div className="vault-page vault-page-center">
        <Spin />
      </div>
    );
  }

  // 首次创建：设置密码
  if (!initialized) {
    return (
      <div className="vault-page">
        <div className="vault-gate vault-gate-wide">
          <LockOutlined className="vault-gate-icon" />
          <h2>创建安全堡垒</h2>
          <p>
            资料会加密保存为 <code>.md</code> 文件到：<code>{vaultDir}</code>
          </p>
          <div className="vault-form">
            <label>设置密码</label>
            <Input.Password
              value={pw}
              onChange={(event) => setPw(event.target.value)}
              placeholder="输入密码（长度不限，建议足够强）"
              autoComplete="new-password"
              onPressEnter={() => void submitSetup()}
            />
            <span className="vault-pw-hint">{passwordHint(pw)}</span>
            <label>确认密码</label>
            <Input.Password
              value={pw2}
              onChange={(event) => setPw2(event.target.value)}
              placeholder="再次输入密码"
              autoComplete="new-password"
              onPressEnter={() => void submitSetup()}
            />
            <Checkbox
              checked={enableRecovery}
              onChange={(event) => setEnableRecovery(event.target.checked)}
            >
              同时生成恢复密钥（离线保存，忘记密码时可重置；不启用则忘记密码无法找回）
            </Checkbox>
            <Button type="primary" loading={busy} onClick={() => void submitSetup()}>
              创建并解锁
            </Button>
            <p className="vault-gate-note">
              密码没有找回机制。所有资料使用随机数据密钥加密，只有输入正确密码或恢复密钥才能解密。
            </p>
          </div>
        </div>
      </div>
    );
  }

  // 已创建但未解锁
  if (!unlocked) {
    return (
      <div className="vault-page">
        <div className="vault-gate vault-gate-wide">
          <div className="vault-form">
            <label>输入密码解锁</label>
            <Input.Password
              value={pw}
              onChange={(event) => setPw(event.target.value)}
              placeholder="密码"
              autoFocus
              autoComplete="current-password"
              onPressEnter={() => void submitUnlock()}
            />
            <Button
              type="primary"
              icon={<UnlockOutlined />}
              loading={busy}
              onClick={() => void submitUnlock()}
            >
              解锁
            </Button>
            <div className="vault-gate-links">
              {recoveryEnabled ? (
                <Button type="link" onClick={() => setResetOpen(true)}>
                  忘记密码？使用恢复密钥重置
                </Button>
              ) : (
                <span className="vault-gate-note">未启用恢复密钥，忘记密码将无法找回。</span>
              )}
            </div>
          </div>
        </div>
        <ResetModal
          open={resetOpen}
          onCancel={() => setResetOpen(false)}
          onDone={(newKey) => {
            setResetOpen(false);
            if (newKey) setRevealKey(newKey);
            message.success('密码已重置并解锁');
          }}
        />
        <RecoveryRevealModal value={revealKey} onClose={() => setRevealKey(null)} />
      </div>
    );
  }

  const activeNote = notes.find((note) => note.id === activeNoteId) ?? null;
  const openError =
    noteOpenError && activeNoteId === noteOpenError.id ? noteOpenError : null;
  const waitingNote =
    !!activeNote && !openError && (noteLoading || noteId !== activeNote.id);

  const persistTocFolded = (next: Record<string, string[]>) => {
    setTocFoldedByNote(next);
    try {
      window.localStorage.setItem(TOC_FOLDED_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // 本地存储不可用时忽略
    }
  };

  // 点击当前高亮且有子章节的目录项：切换折叠状态。
  const toggleTocFold = (node: TocTreeNode) => {
    if (!activeNoteId || !node.hasChildren) return;
    const current = new Set(tocFoldedByNote[activeNoteId] ?? []);
    if (current.has(node.pathKey)) current.delete(node.pathKey);
    else current.add(node.pathKey);
    persistTocFolded({
      ...tocFoldedByNote,
      [activeNoteId]: [...current],
    });
  };

  const expandAllToc = () => {
    if (!activeNoteId) return;
    persistTocFolded({ ...tocFoldedByNote, [activeNoteId]: [] });
  };

  const collapseAllToc = () => {
    if (!activeNoteId) return;
    const paths = allTocNodes.filter((node) => node.hasChildren).map((node) => node.pathKey);
    persistTocFolded({ ...tocFoldedByNote, [activeNoteId]: paths });
  };

  const toggleTocGuides = () => {
    setTocGuidesOn((previous) => {
      const next = !previous;
      try {
        window.localStorage.setItem(TOC_GUIDES_STORAGE_KEY, next ? '1' : '0');
      } catch {
        // 本地存储不可用时忽略
      }
      return next;
    });
  };

  const expandedPreview = expandedImage
    ? foldedImagesRef.current[expandedImage.index]
    : undefined;

  return (
    <div
      className={`vault-page vault-page-unlocked${
        limitLineWidth ? '' : ' vault-lines-wide'
      }`}
    >
      {!activeNote ? (
        <div className="vault-editor-empty">
          <Empty description="还没有资料" image={Empty.PRESENTED_IMAGE_SIMPLE}>
            <Button
              type="primary"
              icon={<FileAddOutlined />}
              onClick={() => {
                setNewTitle('');
                setNewContent('');
                setNewFolder('');
                setNewOpen(true);
              }}
            >
              新建资料
            </Button>
          </Empty>
        </div>
      ) : openError ? (
        <div className="vault-editor-empty">
          <div className="vault-note-error" role="alert">
            <span className="vault-note-error-icon" aria-hidden="true">
              <LockOutlined />
            </span>
            <p className="vault-note-error-msg">{openError.message}</p>
          </div>
        </div>
      ) : waitingNote ? (
        <div className="vault-editor-empty">
          <Spin />
        </div>
      ) : (
        <section className="vault-doc-shell">
            <aside
              className={`vault-toc${tocOpen ? ' is-open' : ''}${
                tocResizing ? ' is-resizing' : ''
              }`}
              style={tocOpen ? { width: tocWidth } : undefined}
              aria-label="文档目录"
            >
              {tocOpen ? (
                <div className="vault-toc-panel">
                  <div className="vault-toc-head">
                    <span className="vault-toc-head-title">目录</span>
                    <span className="vault-toc-head-right">
                      <span className="vault-toc-tools">
                        <button
                          type="button"
                          className={`vault-toc-guide-btn${tocGuidesOn ? ' is-on' : ''}`}
                          onClick={toggleTocGuides}
                          aria-label={tocGuidesOn ? '隐藏同级指示线' : '显示同级指示线'}
                          aria-pressed={tocGuidesOn}
                          title={tocGuidesOn ? '隐藏同级指示线' : '显示同级指示线'}
                        >
                          <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round">
                            <path d="M4 3v10M8 3v10M12 3v10" />
                          </svg>
                        </button>
                        <button
                          type="button"
                          className="vault-toc-tool-btn"
                          onClick={expandAllToc}
                          aria-label="展开全部章节"
                          title="展开全部"
                        >
                          <svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
                            <polyline points="3 4 8 8 13 4" />
                            <polyline points="3 9 8 13 13 9" />
                          </svg>
                        </button>
                        <button
                          type="button"
                          className="vault-toc-tool-btn"
                          onClick={collapseAllToc}
                          aria-label="折叠全部章节"
                          title="折叠全部"
                        >
                          <svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
                            <polyline points="3 12 8 8 13 12" />
                            <polyline points="3 7 8 3 13 7" />
                          </svg>
                        </button>
                      </span>
                      <button
                        type="button"
                        className="vault-toc-collapse"
                        onClick={toggleToc}
                        aria-label="收起目录"
                        title="收起目录"
                      >
                        <MenuFoldOutlined />
                      </button>
                    </span>
                  </div>
                  {tocItems.length ? (
                    <nav
                      ref={tocListRef}
                      className={`vault-toc-list${tocGuidesOn ? '' : ' no-guides'}`}
                    >
                      {visibleTocNodes.map((node) => {
                        const item = node.item;
                        return (
                          <button
                            key={item.id}
                            type="button"
                            data-toc-id={item.id}
                            draggable
                            className={[
                              'vault-toc-item',
                              activeTocId === item.id ? 'is-active' : '',
                              tocDragging === item.sectionPos ? 'is-dragging' : '',
                              tocDrop?.sectionPos === item.sectionPos
                                ? `drop-${tocDrop.position}`
                                : '',
                              node.hasChildren && tocCollapsedSet.has(node.pathKey)
                                ? 'is-folded'
                                : '',
                            ]
                              .filter(Boolean)
                              .join(' ')}
                            style={{
                              paddingLeft: 16 + node.depth * 14,
                            }}
                            onClick={() => jumpToTocItem(item, node)}
                            onDragStart={(event) => {
                              tocDragRef.current = item.sectionPos;
                              setTocDragging(item.sectionPos);
                              event.dataTransfer.effectAllowed = 'move';
                              event.dataTransfer.setData('text/plain', String(item.sectionPos));
                            }}
                            onDragOver={(event) => handleTocDragOver(event, item.sectionPos)}
                            onDragLeave={() => {
                              setTocDrop((current) =>
                                current?.sectionPos === item.sectionPos ? null : current,
                              );
                            }}
                            onDrop={(event) => handleTocDrop(event, item.sectionPos)}
                            onDragEnd={clearTocDragState}
                            title={
                              node.hasChildren
                                ? `${item.text}（点击当前章节可折叠/展开，拖动可调整顺序）`
                                : `${item.text}（拖动可调整章节顺序）`
                            }
                          >
                            {Array.from({ length: node.depth }, (_, index) => (
                              <span
                                key={index}
                                className="vault-toc-guide"
                                style={{ left: 15 + index * 14 }}
                              />
                            ))}
                            <span className="vault-toc-item-label">{item.text}</span>
                          </button>
                        );
                      })}
                    </nav>
                  ) : (
                    <div className="vault-toc-empty">暂无目录</div>
                  )}
                </div>
              ) : (
                <button
                  type="button"
                  className="vault-toc-rail"
                  onClick={toggleToc}
                  aria-label="展开目录"
                  title="展开目录"
                >
                  <MenuUnfoldOutlined />
                  <span>目录</span>
                </button>
              )}
              {tocOpen ? (
                <div
                  className="vault-toc-resizer"
                  role="separator"
                  aria-orientation="vertical"
                  aria-label="调整目录宽度"
                  title="拖动调整目录宽度，双击恢复默认"
                  onMouseDown={startTocResize}
                  onDoubleClick={resetTocWidth}
                />
              ) : null}
            </aside>
          {editing ? (
            vaultCm ? (
              <VaultCmEditor
                ref={cmRef}
                noteId={noteId}
                onViewPos={syncActiveTocFromEditorPos}
              />
            ) : (
            <div className="vault-editor-wrap">
              <input
                ref={fileInputRef}
                type="file"
                accept="image/*"
                multiple
                hidden
                onChange={(event) => {
                  const files = Array.from(event.target.files ?? []);
                  event.target.value = '';
                  void insertImageFiles(files);
                }}
              />
              <div className="vault-editor-body" ref={editorBodyRef}>
                <VaultLineGutter
                  kind="editing"
                  lines={editorLines}
                  pinned={linePinned}
                  onToggle={toggleLinePinned}
                  scrollTop={editorScrollTop}
                />
                <div className="vault-editor-input">
                  {imageFolded ? (
                    <div
                      ref={styleLayerRef}
                      className={`vault-style-layer${composing ? ' is-hidden' : ''}`}
                      aria-hidden="true"
                    >
                      <div
                        className="vault-style-layer-inner"
                        style={{ transform: `translateY(${-editorScrollTop}px)` }}
                        dangerouslySetInnerHTML={{ __html: styledLayerHtml }}
                      />
                    </div>
                  ) : null}
                  <textarea
                  ref={editorRef}
                  className={`vault-textarea${imageFolded ? ' has-style-layer' : ''}${
                    composing ? ' is-composing' : ''
                  }`}
                  value={editorDisplay}
                  spellCheck={false}
                  onCompositionStart={() => setComposing(true)}
                  onCompositionEnd={() => setComposing(false)}
                  onChange={(event) =>
                    handleEditorChange(
                      event.target.value,
                      event.target.selectionStart,
                      event.target.selectionEnd,
                    )
                  }
                  onScroll={(event) => {
                    const node = event.currentTarget;
                    setEditorScrollTop(node.scrollTop);
                    if (expandedImage) setExpandedImage(null);
                    scheduleStyleToolSync();
                    const max = Math.max(0, node.scrollHeight - node.clientHeight);
                    let approxLine = 0;
                    for (const g of editorLines) {
                      if (g.top <= node.scrollTop + 18) approxLine = g.line - 1;
                      else break;
                    }
                    const pin = tocPinRef.current;
                    let matched: TocItem | null = pin
                      ? tocItems.find((item) => item.id === pin.id) ?? null
                      : null;
                    if (!pin) {
                      for (const item of tocItems) {
                        if (item.line === undefined) continue;
                        if (item.line <= approxLine) matched = item;
                        else break;
                      }
                    }
                    if (matched) {
                      setActiveTocId((prev) => (prev === matched!.id ? prev : matched!.id));
                    }
                    editViewPosRef.current = {
                      noteId: activeNoteId,
                      ratio: max ? node.scrollTop / max : 0,
                      sectionPos: matched?.sectionPos ?? null,
                      headingText: matched?.text ?? null,
                      headingLevel: matched?.level ?? null,
                    };
                  }}
                  placeholder="在这里写 Markdown 内容，保存时会加密写入 .md 文件"
                  onCopy={handleEditorCopy}
                  onCut={handleEditorCut}
                  onPaste={handleEditorPaste}
                  onSelect={() => {
                    if (selectedEditorImageRef.current !== null) {
                      updateEditorImageSelection(null);
                    }
                    scheduleStyleToolSync();
                  }}
                  onMouseUp={scheduleStyleToolSync}
                  onKeyUp={scheduleStyleToolSync}
                  onBlur={() => {
                    setComposing(false);
                    window.setTimeout(() => {
                      if (document.activeElement !== editorRef.current) hideStyleTool();
                    }, 0);
                  }}
                  onDragOver={(event) => {
                    const hasFile = Array.from(event.dataTransfer?.items ?? []).some(
                      (item) => item.kind === 'file',
                    );
                    if (hasFile) event.preventDefault();
                  }}
                  onDrop={(event) => {
                    const files = Array.from(event.dataTransfer?.files ?? []);
                    if (!files.length) return;
                    event.preventDefault();
                    void insertImageFiles(files);
                  }}
                  onKeyDown={(event) => {
                    if (event.altKey && event.shiftKey && event.key.toLowerCase() === 'h') {
                      event.preventDefault();
                      const value = editorDisplayRef.current;
                      const { start, end } = readEditorSelection();
                      if (
                        start < end &&
                        !isSelectionInCode(value, start, end) &&
                        !selectionHitsImageToken(value, start, end)
                      ) {
                        applyDefaultHighlight();
                      }
                      return;
                    }
                    if (event.key === 'Escape' && stylePalette) {
                      event.preventDefault();
                      setStylePalette(null);
                      return;
                    }
                    const mod = event.ctrlKey || event.metaKey;
                    if (mod && !event.altKey) {
                      const key = event.key.toLowerCase();
                      if (key === 'z') {
                        event.preventDefault();
                        if (event.shiftKey) redoEditor();
                        else undoEditor();
                        return;
                      }
                      if (key === 'y') {
                        event.preventDefault();
                        redoEditor();
                        return;
                      }
                    }
                    if (
                      imageFolded &&
                      (event.key === 'Backspace' || event.key === 'Delete') &&
                      !event.ctrlKey &&
                      !event.metaKey &&
                      !event.altKey &&
                      removeFoldedImagesInRange(
                        event.currentTarget.selectionStart ?? 0,
                        event.currentTarget.selectionEnd ?? 0,
                        event.key,
                      )
                    ) {
                      event.preventDefault();
                      return;
                    }
                    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
                      event.preventDefault();
                      if (saving) return;
                      void saveVaultNote()
                        .catch((error) => {
                          if (errCode(error) === 'vault_locked') {
                            message.warning('安全堡垒已锁定，请重新输入密码');
                          } else {
                            message.error(errText(error, '保存失败'));
                          }
                        });
                    }
                  }}
                />
                </div>
                {imageFolded ? (
                  <div className="vault-image-overlay">
                    {imageBoxes.map((box) => {
                      const image = foldedImagesRef.current[box.index];
                      if (!image) return null;
                      const top = box.y - editorScrollTop;
                      const viewport = editorBodyRef.current?.clientHeight ?? 0;
                      if (viewport > 0 && (top + box.height < 0 || top > viewport)) return null;
                      const expanded = expandedImage?.index === box.index;
                      const selected = selectedEditorImage === box.index;
                      const label = box.alias || image.displayAlias;
                      return (
                        <div
                          key={`${box.index}-${box.x}-${box.y}`}
                          className={`vault-image-slot${selected ? ' is-selected' : ''}`}
                          style={{
                            left: box.x,
                            top,
                            width: box.width,
                            height: box.height,
                          }}
                        >
                          <div
                            className={`vault-image-chip${expanded ? ' is-expanded' : ''}${
                              selected ? ' is-selected' : ''
                            }${imageDrag?.index === box.index ? ' is-dragging' : ''}`}
                            style={{ height: box.height }}
                            role="group"
                          >
                            <button
                              type="button"
                              className="vault-image-chip-main"
                              aria-pressed={selected}
                              onMouseDown={(event) => beginImageDrag(box, event)}
                              onClick={(event) => {
                                if (imageDragMovedRef.current) {
                                  imageDragMovedRef.current = false;
                                  event.preventDefault();
                                  event.stopPropagation();
                                  return;
                                }
                                event.preventDefault();
                                event.stopPropagation();
                                updateEditorImageSelection(selected ? null : box.index);
                              }}
                            >
                              <span className="vault-image-chip-alias">{label}</span>
                              {box.widthPx ? (
                                <span className="vault-image-chip-width">{box.widthPx}px</span>
                              ) : null}
                            </button>
                            <button
                              type="button"
                              className="vault-image-chip-toggle"
                              aria-label={expanded ? '收起图片详情' : '查看图片详情'}
                              aria-expanded={expanded}
                              onMouseDown={(event) => beginImageDrag(box, event)}
                              onClick={(event) => {
                                if (imageDragMovedRef.current) {
                                  imageDragMovedRef.current = false;
                                  event.preventDefault();
                                  event.stopPropagation();
                                  return;
                                }
                                toggleImagePreview(box, event);
                              }}
                            >
                              <span className="vault-image-chip-caret">
                                {expanded ? <CaretDownOutlined /> : <CaretRightOutlined />}
                              </span>
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                ) : null}
                {imageDrag?.target ? (
                  <>
                    <div
                      className="vault-image-drop-band"
                      style={{
                        top: imageDrag.target.blockTop,
                        height: Math.max(
                          imageDrag.target.blockBottom - imageDrag.target.blockTop,
                          8,
                        ),
                        left: imageDrag.target.left,
                        width: imageDrag.target.width,
                      }}
                    />
                    <div
                      className="vault-image-drop-line"
                      style={{
                        top: imageDrag.target.lineY,
                        left: imageDrag.target.left,
                        width: imageDrag.target.width,
                      }}
                    />
                    <div
                      className={`vault-image-drop-preview${
                        imageDrag.target.lineY < 34
                          ? ' is-below'
                          : (editorBodyRef.current?.clientHeight ?? 0) > 0 &&
                              imageDrag.target.lineY >
                                (editorBodyRef.current?.clientHeight ?? 0) - 26
                            ? ' is-above'
                            : ''
                      }`}
                      style={{
                        left: imageDrag.target.left + imageDrag.target.width - 4,
                        top:
                          imageDrag.target.lineY < 34
                            ? imageDrag.target.lineY + 10
                            : imageDrag.target.lineY > (editorBodyRef.current?.clientHeight ?? 0) - 26
                              ? imageDrag.target.lineY - 10
                              : imageDrag.target.lineY,
                      }}
                    >
                      <PictureOutlined />
                      <span className="vault-image-drop-preview-alias">
                        {imageDrag.label}
                      </span>
                      <em>{imageDrag.target.before ? '插入到此段之前' : '插入到此段之后'}</em>
                    </div>
                  </>
                ) : null}
                <div
                  ref={styleMirrorRef}
                  className="vault-style-mirror"
                  aria-hidden="true"
                />
                {styleTool ? (
                  <div
                    className={`vault-style-tool${styleTool.below ? ' is-below' : ''}`}
                    style={{ left: styleTool.left, top: styleTool.top }}
                    role="toolbar"
                    aria-label="文字样式"
                    onMouseDown={(event) => event.preventDefault()}
                  >
                    <button
                      type="button"
                      className="vault-style-btn"
                      disabled={styleTool.disabled}
                      onClick={applyDefaultHighlight}
                    >
                      <span className="vault-style-eq">==</span>
                      <span>高亮</span>
                    </button>
                    <button
                      type="button"
                      className="vault-style-btn"
                      disabled={styleTool.disabled}
                      aria-expanded={stylePalette === 'bg'}
                      onClick={() => toggleStylePalette('bg')}
                    >
                      <span
                        className="vault-style-dot"
                        style={{ background: styleTool.activeBg ?? '#ffe58f' }}
                      />
                      <span>底色</span>
                    </button>
                    {stylePalette === 'bg' ? (
                      <div className="vault-style-palette" role="group" aria-label="底色">
                        {HIGHLIGHT_BG_COLORS.map((color) => (
                          <button
                            key={color.value}
                            type="button"
                            className={`vault-style-swatch${
                              styleTool.activeBg === color.value ? ' is-current' : ''
                            }`}
                            style={{ background: color.value }}
                            title={color.name}
                            aria-label={color.name}
                            disabled={styleTool.disabled}
                            onClick={() => applyHighlightBg(color.value)}
                          />
                        ))}
                      </div>
                    ) : null}
                    <button
                      type="button"
                      className="vault-style-btn"
                      disabled={styleTool.disabled}
                      aria-expanded={stylePalette === 'fg'}
                      onClick={() => toggleStylePalette('fg')}
                    >
                      <span
                        className="vault-style-a"
                        style={styleTool.activeFg ? { color: styleTool.activeFg } : undefined}
                      >
                        A
                      </span>
                      <span>字色</span>
                    </button>
                    {stylePalette === 'fg' ? (
                      <div className="vault-style-palette" role="group" aria-label="字色">
                        {HIGHLIGHT_FG_COLORS.map((color) => (
                          <button
                            key={color.value}
                            type="button"
                            className={`vault-style-swatch${
                              styleTool.activeFg === color.value ? ' is-current' : ''
                            }`}
                            style={{ background: color.value }}
                            title={color.name}
                            aria-label={color.name}
                            disabled={styleTool.disabled}
                            onClick={() => applyHighlightFg(color.value)}
                          />
                        ))}
                      </div>
                    ) : null}
                    <span className="vault-style-sep" />
                    <button
                      type="button"
                      className="vault-style-btn is-quiet"
                      disabled={!styleTool.canClear}
                      onClick={clearTextStyle}
                    >
                      清除
                    </button>
                  </div>
                ) : null}
                {replaceOpen ? (
                  <div className="vault-replace-panel" role="dialog" aria-label="批量替换">
                    <div className="vault-replace-head">
                      <strong>批量替换</strong>
                      <button
                        type="button"
                        className="vault-replace-close"
                        title="关闭 (Esc)"
                        aria-label="关闭批量替换"
                        onClick={() => {
                          setReplaceOpen(false);
                          editorRef.current?.focus();
                        }}
                      >
                        <CloseOutlined />
                      </button>
                    </div>
                    <div className="vault-replace-row">
                      <Input
                        ref={replaceFindRef}
                        size="small"
                        value={replaceFind}
                        placeholder="查找文本…"
                        allowClear
                        onChange={(event) => {
                          setReplaceFind(event.target.value);
                          setReplaceCurrent(0);
                        }}
                        onKeyDown={(event) => {
                          if (event.key === 'Escape') {
                            setReplaceOpen(false);
                            editorRef.current?.focus();
                          } else if (event.key === 'Enter') {
                            event.preventDefault();
                            if (event.shiftKey) focusReplaceMatch(safeReplaceCurrent - 1);
                            else focusReplaceMatch(safeReplaceCurrent + 1);
                          }
                        }}
                      />
                      <span
                        className={`vault-replace-count${
                          replaceRanges.length ? '' : ' is-empty'
                        }`}
                      >
                        {replaceRanges.length ? `${safeReplaceCurrent + 1}/${replaceRanges.length}` : '0 处'}
                      </span>
                    </div>
                    <div className="vault-replace-row">
                      <Input
                        size="small"
                        value={replaceWith}
                        placeholder="替换为…"
                        allowClear
                        onChange={(event) => setReplaceWith(event.target.value)}
                        onKeyDown={(event) => {
                          if (event.key === 'Escape') {
                            setReplaceOpen(false);
                            editorRef.current?.focus();
                          } else if (event.key === 'Enter') {
                            event.preventDefault();
                            replaceOneMatch();
                          }
                        }}
                      />
                      <button
                        type="button"
                        className="vault-replace-swap"
                        title="查找与替换互换"
                        aria-label="查找与替换互换"
                        onClick={() => {
                          setReplaceFind(replaceWith);
                          setReplaceWith(replaceFind);
                          setReplaceCurrent(0);
                        }}
                      >
                        ⇄
                      </button>
                    </div>
                    <div className="vault-replace-opts">
                      <button
                        type="button"
                        className={`vault-replace-opt${replaceCase ? ' is-on' : ''}`}
                        aria-pressed={replaceCase}
                        title="区分大小写"
                        onClick={() => setReplaceCase((v) => !v)}
                      >
                        <span className="vault-replace-opt-sym">Aa</span>
                      </button>
                      <button
                        type="button"
                        className={`vault-replace-opt${replaceWord ? ' is-on' : ''}`}
                        aria-pressed={replaceWord}
                        title="全字匹配"
                        onClick={() => setReplaceWord((v) => !v)}
                      >
                        <span className="vault-replace-opt-sym">ab</span>
                      </button>
                      <button
                        type="button"
                        className={`vault-replace-opt${replaceRegex ? ' is-on' : ''}`}
                        aria-pressed={replaceRegex}
                        title="正则表达式"
                        onClick={() => setReplaceRegex((v) => !v)}
                      >
                        <span className="vault-replace-opt-sym">.*</span>
                      </button>
                      <select
                        className="vault-replace-scope"
                        value={replaceScope}
                        title="查找范围"
                        aria-label="查找范围"
                        onChange={(event) => {
                          setReplaceScope(event.target.value as 'all' | 'selection');
                          setReplaceCurrent(0);
                        }}
                      >
                        <option value="all">全文</option>
                        <option value="selection" disabled={!replaceSelectionRef.current}>
                          仅选中
                        </option>
                      </select>
                    </div>
                    {replaceResult.error ? (
                      <div className="vault-replace-error">{replaceResult.error}</div>
                    ) : null}
                    <div className="vault-replace-actions">
                      <button
                        type="button"
                        className="vault-replace-btn"
                        disabled={!replaceRanges.length}
                        title="上一个 (Shift+Enter)"
                        onClick={() => focusReplaceMatch(safeReplaceCurrent - 1)}
                      >
                        上一个
                      </button>
                      <button
                        type="button"
                        className="vault-replace-btn"
                        disabled={!replaceRanges.length}
                        title="下一个 (Enter)"
                        onClick={() => focusReplaceMatch(safeReplaceCurrent + 1)}
                      >
                        下一个
                      </button>
                      <span className="vault-replace-spacer" />
                      <button
                        type="button"
                        className="vault-replace-btn"
                        disabled={!replaceRanges.length}
                        title="替换当前 (在「替换为」框按 Enter)"
                        onClick={replaceOneMatch}
                      >
                        替换
                      </button>
                      <button
                        type="button"
                        className="vault-replace-btn is-primary"
                        disabled={!replaceRanges.length}
                        onClick={replaceAllMatches}
                      >
                        全部替换
                      </button>
                    </div>
                    <div className="vault-replace-hint">Ctrl+H 开关 · Esc 关闭</div>
                  </div>
                ) : null}
              </div>
            </div>
            )
          ) : (
            <div
              className="vault-doc-scroll"
              ref={docScrollRef}
              onScroll={handleDocScroll}
              onWheel={handleManualDocScroll}
              onTouchStart={handleManualDocScroll}
              onPointerDown={handleManualDocScroll}
              onKeyDown={handleManualDocScroll}
            >
              <div className="vault-doc-inner">
                <div className="vault-doc-meta">
                  最后修改：{formatModified(activeNote.updatedAt)}
                </div>
                <MarkdownText
                  className="vault-doc"
                  text={stripVaultImageAliases(noteContent) || '（空）'}
                  highlightCode
                />
              </div>
            </div>
          )}
        </section>
      )}

      {imageDrag
        ? createPortal(
            <div
              className="vault-image-drag-ghost"
              style={{ left: imageDrag.x + 12, top: imageDrag.y + 12 }}
            >
              <PictureOutlined />
              <span>{imageDrag.label}</span>
            </div>,
            document.body,
          )
        : null}

      {expandedImage && expandedPreview && editing
        ? createPortal(
            <>
              <div
                className="vault-image-preview-backdrop"
                onMouseDown={(event) => {
                  event.preventDefault();
                  setExpandedImage(null);
                  updateEditorImageSelection(null);
                }}
              />
              <div
                className="vault-image-preview"
                role="dialog"
                aria-label="图片预览"
                style={{
                  left: expandedImage.left,
                  top: expandedImage.top,
                  bottom: expandedImage.bottom,
                }}
              >
                <div className="vault-image-preview-head">
                  <span className="vault-image-preview-title">
                    <PictureOutlined />
                    <span>{aliasDraft || expandedPreview.displayAlias || '图片'}</span>
                    {widthDraft ? (
                      <em className="vault-image-preview-size">{widthDraft}px</em>
                    ) : null}
                  </span>
                  <button
                    type="button"
                    className="vault-image-preview-close"
                    aria-label="收起图片预览"
                    title="收起"
                    onClick={() => {
                      setExpandedImage(null);
                      updateEditorImageSelection(null);
                    }}
                  >
                    <CloseOutlined />
                  </button>
                </div>
                <div className="vault-image-preview-stage">
                  <img
                    src={expandedPreview.dataUrl}
                    alt={aliasDraft || '图片'}
                    draggable={false}
                    style={
                      widthDraft
                        ? {
                            maxWidth: `min(100%, ${Math.min(
                              Number(widthDraft) || 360,
                              360,
                            )}px)`,
                          }
                        : undefined
                    }
                  />
                </div>
                <div className="vault-image-preview-fields">
                  <label>
                    <span>别名</span>
                    <Input
                      size="small"
                      value={aliasDraft}
                      maxLength={40}
                      placeholder="图片别名"
                      onChange={(event) => setAliasDraft(event.target.value)}
                      onBlur={commitAliasDraft}
                      onPressEnter={(event) => event.currentTarget.blur()}
                    />
                  </label>
                  <label>
                    <span>宽度</span>
                    <Input
                      size="small"
                      value={widthDraft}
                      maxLength={4}
                      placeholder="原始"
                      suffix="px"
                      onChange={(event) =>
                        setWidthDraft(event.target.value.replace(/[^\d]/g, ''))
                      }
                      onBlur={commitWidthDraft}
                      onPressEnter={(event) => event.currentTarget.blur()}
                    />
                  </label>
                </div>
                <div className="vault-image-preview-foot">
                  <span>按比例缩小；原图小于设定宽度时保持原尺寸</span>
                  {widthDraft ? (
                    <Button type="link" size="small" onClick={clearImageWidth}>
                      清除宽度
                    </Button>
                  ) : null}
                </div>
              </div>
            </>,
            document.body,
          )
        : null}

      <Modal
        open={newOpen}
        title="新建资料"
        okText="创建"
        cancelText="取消"
        onOk={() => void createNote()}
        onCancel={() => {
          setNewOpen(false);
          setNewFolder('');
        }}
        width={440}
      >
        <div className="vault-form">
          {newFolder ? (
            <div className="vault-new-location">
              保存到文件夹：<strong>{newFolder}</strong>
            </div>
          ) : null}
          <label>资料标题（即文件名）</label>
          <Input
            autoFocus
            value={newTitle}
            onChange={(event) => setNewTitle(event.target.value)}
            placeholder="例如：密钥备忘"
            maxLength={80}
            onPressEnter={() => void createNote()}
          />
          <label>初始内容（可选）</label>
          <Input.TextArea
            value={newContent}
            onChange={(event) => setNewContent(event.target.value)}
            placeholder="支持 Markdown，可稍后编辑"
            autoSize={{ minRows: 4, maxRows: 10 }}
          />
        </div>
      </Modal>

      <RecoveryRevealModal value={revealKey} onClose={() => setRevealKey(null)} />
    </div>
  );
}
