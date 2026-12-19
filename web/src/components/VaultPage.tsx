import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  App as AntApp,
  Button,
  Checkbox,
  Empty,
  Input,
  Modal,
  Spin,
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
import { marked } from 'marked';
import { useStore } from '../store';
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
  stripVaultImageAliases,
  transferHasImageItem,
  updateFoldedImageToken,
  type FoldedVaultImage,
  type FoldedTokenInfo,
} from '../lib/vaultImages';
import { IMAGE_WIDTH_MAX } from '../lib/markdownImage';
import { renderMermaidSvg } from '../lib/vaultMermaid';
import MarkdownText from './MarkdownText';
import VaultLineGutter, { type GutterLine } from './VaultLineGutter';

interface TocItem {
  id: string;
  text: string;
  level: number;
}

const TOC_STORAGE_KEY = 'wbs.vault.tocOpen';
const TOC_WIDTH_STORAGE_KEY = 'wbs.vault.tocWidth';
const LINE_NUMBER_PINNED_KEY = 'wbs.vault.lineNumbersPinned';
const TOC_WIDTH_DEFAULT = 252;
const TOC_WIDTH_MIN = 180;
const TOC_WIDTH_MAX = 480;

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

interface SourceAnchor {
  line: number;
  token: { type: string; raw: string; items?: Array<{ raw: string }> };
}

/** marked 的词法单元覆盖整段源文：按 raw 里的换行推进真实源代码行号。 */
function sourceLineAnchors(markdown: string): SourceAnchor[] {
  const tokens = marked.lexer(markdown, { gfm: true, breaks: true }) as unknown as Array<{
    type: string;
    raw: string;
    items?: Array<{ raw: string }>;
  }>;
  let line = 1;
  const out: SourceAnchor[] = [];
  for (const token of tokens) {
    const newlines = (token.raw.match(/\n/g) ?? []).length;
    if (token.type !== 'space' && token.type !== 'def') {
      out.push({ line, token });
    }
    line += newlines;
  }
  return out;
}

/**
 * 把渲染后的段落按 `<br>` 拆成视觉行，并返回每一行相对 base 顶部的偏移。
 * 用于给「同一段内多行 Markdown」（换行、连续图片等）逐行显示源代码行号。
 */
function collectInlineLineTops(
  element: HTMLElement,
  base: number,
): Array<number | null> {
  const tops: Array<number | null> = [];
  let currentTop: number | null = null;
  const flush = () => {
    tops.push(currentTop);
    currentTop = null;
  };
  const visit = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      if (!(node.textContent ?? '').trim()) return;
      if (currentTop === null) {
        const range = document.createRange();
        range.selectNodeContents(node);
        const rect = range.getBoundingClientRect();
        if (rect.width > 0 || rect.height > 0) currentTop = rect.top - base;
      }
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const child = node as HTMLElement;
    if (child.tagName === 'BR') {
      flush();
      return;
    }
    if (child.tagName === 'IMG' || child.tagName === 'VIDEO' || child.tagName === 'SVG') {
      if (currentTop === null) currentTop = child.getBoundingClientRect().top - base;
      return;
    }
    for (const grand of Array.from(child.childNodes)) visit(grand);
  };
  for (const child of Array.from(element.childNodes)) visit(child);
  flush();
  return tops;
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
        恢复密钥本身不会写入保险箱目录，也不会出现在任何日志里。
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
  const { message } = AntApp.useApp();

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
  const docScrollRef = useRef<HTMLDivElement>(null);
  const editorRef = useRef<HTMLTextAreaElement>(null);
  const editorBodyRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [insertingImages, setInsertingImages] = useState(false);

  // 行号：悬停显示 / 点击固定，状态持久化在浏览器本地。
  const [linePinned, setLinePinned] = useState(readLineNumberPinned);
  const [readingLines, setReadingLines] = useState<GutterLine[]>([]);
  const [editorLines, setEditorLines] = useState<GutterLine[]>([]);
  const [editorScrollTop, setEditorScrollTop] = useState(0);
  const [editorSizeTick, setEditorSizeTick] = useState(0);

  // 编辑态默认折叠图片：每个图片显示为可点击展开的卡片（别名 + 可选宽度），
  // 底层仍保留完整 data URL，保存时还原为完整 Markdown。
  const [editorDisplay, setEditorDisplay] = useState('');
  const editorDisplayRef = useRef('');
  const foldedImagesRef = useRef<FoldedVaultImage[]>([]);
  const [imageBoxes, setImageBoxes] = useState<ImageTokenBox[]>([]);
  const [expandedImage, setExpandedImage] = useState<ExpandedImageState | null>(null);
  const [aliasDraft, setAliasDraft] = useState('');
  const [widthDraft, setWidthDraft] = useState('');

  const updateEditorDisplay = (value: string) => {
    editorDisplayRef.current = value;
    setEditorDisplay(value);
  };

  const closeExpandedImage = () => setExpandedImage(null);

  // 顶栏「插入图片」按钮：递增信号到达时打开隐藏的文件选择框。
  const lastInsertTickRef = useRef(insertImagesTick);
  useEffect(() => {
    if (insertImagesTick === lastInsertTickRef.current) return;
    lastInsertTickRef.current = insertImagesTick;
    if (editing) fileInputRef.current?.click();
  }, [insertImagesTick, editing]);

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

  // 展开预览打开时：窗口尺寸变化、Esc 或切换资料/退出编辑都收起。
  useEffect(() => {
    if (!expandedImage) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setExpandedImage(null);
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
    if (!editing || !imageFolded) setExpandedImage(null);
  }, [editing, imageFolded, noteId]);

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
    try {
      const prepared = [];
      for (const file of images) {
        prepared.push(await prepareVaultImage(file));
      }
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
        if (imageFolded) {
          foldedEntries.push({
            dataUrl: image.dataUrl,
            alt: 'image',
            originalAlias: alias,
            displayAlias: alias,
          });
          return foldedImageToken(alias);
        }
        return `![image](${image.dataUrl})(${alias})`;
      });
      const block = `${prefix}${snippets.join('\n\n')}${suffix}`;
      const nextDisplay = `${before}${block}${after}`;
      let nextSource: string;
      if (imageFolded) {
        const previousImages = foldedImagesRef.current.slice();
        const insertIndex = countFoldedVaultImages(before);
        foldedImagesRef.current.splice(insertIndex, 0, ...foldedEntries);
        nextSource = expandVaultImages(nextDisplay, foldedImagesRef.current);
        if (nextSource.length > MAX_MARKDOWN_CHARS) {
          foldedImagesRef.current = previousImages;
          message.warning('文档体积过大，无法继续插入图片，请减少图片数量或压缩后再试');
          return;
        }
      } else {
        nextSource = nextDisplay;
        if (nextSource.length > MAX_MARKDOWN_CHARS) {
          message.warning('文档体积过大，无法继续插入图片，请减少图片数量或压缩后再试');
          return;
        }
      }
      updateEditorDisplay(nextDisplay);
      setVaultNoteDraft(nextSource);
      const caret = start + block.length;
      requestAnimationFrame(() => {
        const node = editorRef.current;
        if (!node) return;
        node.focus();
        node.setSelectionRange(caret, caret);
      });
      message.success(`已插入 ${prepared.length} 张图片（随文档一起加密保存）`);
    } catch (error) {
      message.error(error instanceof Error ? error.message : '图片处理失败');
    } finally {
      setInsertingImages(false);
    }
  };

  // 进入编辑态：按当前折叠偏好从真正的 Markdown 源生成编辑区文本。
  useEffect(() => {
    if (!editing) return;
    const source = useStore.getState().vaultNoteContent;
    setExpandedImage(null);
    setImageFolded(true);
    const folded = foldVaultImages(source);
    foldedImagesRef.current = folded.images;
    updateEditorDisplay(folded.display);
    setEditorScrollTop(0);
    setEditorSizeTick((tick) => tick + 1);
  }, [editing, noteId]);

  // 编辑态切换图片折叠 / 展开源码。
  const toggleImageFolded = () => {
    setExpandedImage(null);
    if (imageFolded) {
      const source = expandVaultImages(editorDisplayRef.current, foldedImagesRef.current);
      foldedImagesRef.current = [];
      setImageBoxes([]);
      setVaultNoteDraft(source);
      updateEditorDisplay(source);
      setImageFolded(false);
      return;
    }
    const source = editorDisplayRef.current;
    const folded = foldVaultImages(source);
    foldedImagesRef.current = folded.images;
    updateEditorDisplay(folded.display);
    setImageFolded(true);
  };

  // 顶栏「展开源码 / 折叠图片」按钮：信号到达时在折叠态与完整 Markdown 间切换。
  const lastToggleFoldTickRef = useRef(toggleFoldTick);
  useEffect(() => {
    if (toggleFoldTick === lastToggleFoldTickRef.current) return;
    lastToggleFoldTickRef.current = toggleFoldTick;
    if (editing) toggleImageFolded();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [toggleFoldTick, editing]);

  const handleEditorChange = (value: string) => {
    updateEditorDisplay(value);
    if (imageFolded) {
      setVaultNoteDraft(expandVaultImages(value, foldedImagesRef.current));
    } else {
      setVaultNoteDraft(value);
    }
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
    const rect = event.currentTarget.getBoundingClientRect();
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
      const cleaned = patch.alias.replace(/[()\r\n]+/g, ' ').trim();
      foldedImagesRef.current[index] = { ...image, displayAlias: cleaned || image.displayAlias };
    }
    if (patch.width !== undefined) {
      foldedImagesRef.current[index] = {
        ...foldedImagesRef.current[index],
        width: patch.width && patch.width > 0 ? patch.width : undefined,
      };
    }
    updateEditorDisplay(next);
    setVaultNoteDraft(expandVaultImages(next, foldedImagesRef.current));
  };

  const commitAliasDraft = () => {
    if (!expandedImage) return;
    const image = foldedImagesRef.current[expandedImage.index];
    if (!image) return;
    const cleaned = aliasDraft.replace(/[()\r\n]+/g, ' ').trim();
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

  // 阅读态行号：把顶层渲染块对应回真实 Markdown 源行号，并按位置贴合。
  useEffect(() => {
    if (!unlocked || editing || !activeNoteId || noteLoading || noteId !== activeNoteId) {
      setReadingLines([]);
      return;
    }
    const scroller = docScrollRef.current;
    if (!scroller) return;
    const inner = scroller.querySelector<HTMLElement>('.vault-doc-inner');
    const doc = scroller.querySelector<HTMLElement>('.vault-doc');
    if (!inner || !doc) {
      setReadingLines([]);
      return;
    }
    let cancelled = false;
    let frame = 0;
    const recompute = () => {
      if (cancelled) return;
      const anchors = sourceLineAnchors(stripVaultImageAliases(noteContent));
      const elements = Array.from(doc.children) as HTMLElement[];
      const base = inner.getBoundingClientRect().top;
      const next: GutterLine[] = [];
      elements.forEach((element, index) => {
        const anchor = anchors[index];
        if (!anchor) return;
        const blockTop = element.getBoundingClientRect().top - base;
        if (anchor.token.type === 'code' && element.tagName === 'PRE') {
          // 围栏代码块逐行给出行号（与源代码行一一对应）。
          const rawLines = anchor.token.raw.replace(/\n$/, '').split('\n');
          const fenced = /^(```|~~~)/.test(rawLines[0] ?? '');
          const codeLines = fenced ? rawLines.slice(1) : rawLines;
          const code = element.querySelector<HTMLElement>('code');
          const preStyle = window.getComputedStyle(element);
          const codeStyle = code ? window.getComputedStyle(code) : preStyle;
          const codeLineHeight =
            parseFloat(codeStyle.lineHeight) ||
            parseFloat(codeStyle.fontSize) * 1.8 ||
            23.4;
          const startTop =
            blockTop +
            (parseFloat(preStyle.borderTopWidth) || 0) +
            (parseFloat(preStyle.paddingTop) || 0);
          codeLines.forEach((lineText, lineIndex) => {
            if (fenced && lineText.startsWith('```')) return;
            next.push({
              key: `code-${index}-${lineIndex}`,
              line: anchor.line + (fenced ? 1 : 0) + lineIndex,
              top: startTop + lineIndex * codeLineHeight,
            });
          });
          return;
        }
        if (
          anchor.token.type === 'list' &&
          anchor.token.items?.length &&
          (element.tagName === 'UL' || element.tagName === 'OL')
        ) {
          const items = Array.from(element.children).filter(
            (child): child is HTMLElement => child.tagName === 'LI',
          );
          if (items.length === anchor.token.items.length) {
            let itemLine = anchor.line;
            anchor.token.items.forEach((item, itemIndex) => {
              const li = items[itemIndex];
              if (li) {
                next.push({
                  key: `li-${index}-${itemIndex}`,
                  line: itemLine,
                  top: li.getBoundingClientRect().top - base,
                });
              }
              itemLine += (item.raw.match(/\n/g) ?? []).length;
            });
            return;
          }
        }
        if (anchor.token.type === 'table' && element.tagName === 'TABLE') {
          const headRow = element.querySelector<HTMLElement>('thead tr');
          if (headRow) {
            next.push({
              key: `thead-${index}`,
              line: anchor.line,
              top: headRow.getBoundingClientRect().top - base,
            });
          }
          const bodyRows = Array.from(
            element.querySelectorAll<HTMLElement>('tbody tr'),
          );
          bodyRows.forEach((row, rowIndex) => {
            next.push({
              key: `row-${index}-${rowIndex}`,
              line: anchor.line + 2 + rowIndex,
              top: row.getBoundingClientRect().top - base,
            });
          });
          return;
        }
        // 同一段落内的多行源文（软换行、连续图片等）：逐行给出行号。
        if (anchor.token.type === 'paragraph') {
          const rawLines = anchor.token.raw
            .replace(/\r\n/g, '\n')
            .replace(/\n+$/, '')
            .split('\n');
          if (rawLines.length > 1) {
            const tops = collectInlineLineTops(element, base);
            if (tops.length === rawLines.length) {
              rawLines.forEach((lineText, lineIndex) => {
                if (!lineText.trim()) return;
                const top = lineIndex === 0 ? blockTop : tops[lineIndex];
                if (top === null || top === undefined) return;
                next.push({
                  key: `line-${index}-${lineIndex}`,
                  line: anchor.line + lineIndex,
                  top,
                });
              });
              return;
            }
          }
        }
        next.push({ key: index, line: anchor.line, top: blockTop });
      });
      setReadingLines(next);
    };
    recompute();
    // 图片 / Mermaid 异步布局后重新贴合，但避免反复 setState 触发抖动。
    const schedule = () => {
      window.cancelAnimationFrame(frame);
      frame = window.requestAnimationFrame(recompute);
    };
    const observer = new ResizeObserver(schedule);
    observer.observe(doc);
    observer.observe(inner);
    window.addEventListener('resize', schedule);
    return () => {
      cancelled = true;
      window.cancelAnimationFrame(frame);
      observer.disconnect();
      window.removeEventListener('resize', schedule);
    };
  }, [noteContent, editing, unlocked, activeNoteId, noteId, noteLoading]);

  const handleError = (error: unknown, fallback: string) => {
    if (errCode(error) === 'vault_locked') {
      markVaultLocked();
      message.warning('保险箱已锁定，请重新输入密码');
      return;
    }
    message.error(errText(error, fallback));
  };

  // 侧边栏「新建资料」请求：只在确实请求新建时弹出一次；点击已有资料不会触发。
  useEffect(() => {
    if (!vaultPendingNew) return;
    clearVaultNewRequest();
    if (unlocked) {
      setNewTitle('');
      setNewContent('');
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
    if (!unlocked) return;
    loadVaultNote(activeNoteId).catch((error) => {
      if (errCode(error) === 'vault_locked') {
        message.warning('保险箱已锁定，请重新输入密码');
      } else {
        message.error(errText(error, '读取资料失败'));
      }
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeNoteId, unlocked, loadVaultNote]);

  // 阅读态渲染完成后，从正文标题（h1–h4）生成目录。
  useEffect(() => {
    if (!unlocked || editing || !activeNoteId || noteLoading || noteId !== activeNoteId) {
      setTocItems((prev) => (prev.length ? [] : prev));
      setActiveTocId(null);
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
      };
    });
    setTocItems(items);
    setActiveTocId(items[0]?.id ?? null);
  }, [noteContent, editing, unlocked, activeNoteId, noteId, noteLoading]);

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

  const jumpToHeading = (id: string) => {
    const scroller = docScrollRef.current;
    if (!scroller) return;
    const target = scroller.querySelector<HTMLElement>(`#${id}`);
    if (!target) return;
    const top =
      target.getBoundingClientRect().top -
      scroller.getBoundingClientRect().top +
      scroller.scrollTop -
      18;
    scroller.scrollTo({ top: Math.max(0, top), behavior: 'smooth' });
    setActiveTocId(id);
  };

  const handleDocScroll = () => {
    const scroller = docScrollRef.current;
    if (!scroller) return;
    const headings = scroller.querySelectorAll<HTMLElement>('[data-vault-heading="1"]');
    if (!headings.length) return;
    const threshold = scroller.getBoundingClientRect().top + 84;
    let current = headings[0].id;
    headings.forEach((node) => {
      if (node.getBoundingClientRect().top <= threshold) current = node.id;
    });
    if (scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 4) {
      current = headings[headings.length - 1].id;
    }
    setActiveTocId((prev) => (prev === current ? prev : current));
  };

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
      message.success('保险箱已创建并解锁');
    } catch (error) {
      setBusy(false);
      message.error(errText(error, '创建保险箱失败'));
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
      const note = await vaultCreateNote(title, newContent);
      setNewOpen(false);
      setNewTitle('');
      setNewContent('');
      openVaultNote(note.id);
      message.success(`已创建「${note.title}」`);
    } catch (error) {
      handleError(error, '创建资料失败');
    }
  };

  if (!vaultEnabled) {
    return (
      <div className="vault-page">
        <div className="vault-gate">
          <LockOutlined className="vault-gate-icon" />
          <h2>保险箱未启用</h2>
          <p>在设置中开启「保险箱」后，可在此创建加密资料库。</p>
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
          <h2>创建保险箱</h2>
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
  const waitingNote = !!activeNote && (noteLoading || noteId !== activeNote.id);
  const tocMinLevel = tocItems.length
    ? Math.min(...tocItems.map((item) => item.level))
    : 2;
  const expandedPreview = expandedImage
    ? foldedImagesRef.current[expandedImage.index]
    : undefined;

  return (
    <div className="vault-page vault-page-unlocked">
      {!activeNote ? (
        <div className="vault-editor-empty">
          <Empty description="还没有资料" image={Empty.PRESENTED_IMAGE_SIMPLE}>
            <Button
              type="primary"
              icon={<FileAddOutlined />}
              onClick={() => {
                setNewTitle('');
                setNewContent('');
                setNewOpen(true);
              }}
            >
              新建资料
            </Button>
          </Empty>
        </div>
      ) : waitingNote ? (
        <div className="vault-editor-empty">
          <Spin />
        </div>
      ) : (
        <section className="vault-doc-shell">
          {!editing ? (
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
                    <span>目录</span>
                    <button
                      type="button"
                      className="vault-toc-collapse"
                      onClick={toggleToc}
                      aria-label="收起目录"
                      title="收起目录"
                    >
                      <MenuFoldOutlined />
                    </button>
                  </div>
                  {tocItems.length ? (
                    <nav className="vault-toc-list">
                      {tocItems.map((item) => (
                        <button
                          key={item.id}
                          type="button"
                          className={`vault-toc-item${
                            activeTocId === item.id ? ' is-active' : ''
                          }`}
                          style={{
                            paddingLeft: 16 + (item.level - tocMinLevel) * 14,
                          }}
                          onClick={() => jumpToHeading(item.id)}
                          title={item.text}
                        >
                          {item.text}
                        </button>
                      ))}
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
          ) : null}
          {editing ? (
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
                <textarea
                  ref={editorRef}
                  className="vault-textarea"
                  value={editorDisplay}
                  spellCheck={false}
                  onChange={(event) => handleEditorChange(event.target.value)}
                  onScroll={(event) => {
                    setEditorScrollTop(event.currentTarget.scrollTop);
                    if (expandedImage) setExpandedImage(null);
                  }}
                  placeholder="在这里写 Markdown 内容，保存时会加密写入 .md 文件"
                  onPaste={(event) => {
                    const files = imageFilesFromTransfer(event.clipboardData);
                    if (files.length) {
                      event.preventDefault();
                      void insertImageFiles(files);
                      return;
                    }
                    if (transferHasImageItem(event.clipboardData)) {
                      event.preventDefault();
                      message.warning('无法读取剪贴板图片，请改用「插入图片」按钮');
                    }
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
                    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
                      event.preventDefault();
                      if (saving) return;
                      void saveVaultNote()
                        .then(() => message.success('已保存'))
                        .catch((error) => {
                          if (errCode(error) === 'vault_locked') {
                            message.warning('保险箱已锁定，请重新输入密码');
                          } else {
                            message.error(errText(error, '保存失败'));
                          }
                        });
                    }
                  }}
                />
                {imageFolded ? (
                  <div className="vault-image-overlay">
                    {imageBoxes.map((box) => {
                      const image = foldedImagesRef.current[box.index];
                      if (!image) return null;
                      const top = box.y - editorScrollTop;
                      const viewport = editorBodyRef.current?.clientHeight ?? 0;
                      if (viewport > 0 && (top + box.height < 0 || top > viewport)) return null;
                      const expanded = expandedImage?.index === box.index;
                      const label = box.alias || image.displayAlias;
                      return (
                        <button
                          type="button"
                          key={`${box.index}-${box.x}-${box.y}`}
                          className={`vault-image-chip${expanded ? ' is-expanded' : ''}`}
                          style={{
                            left: box.x,
                            top,
                            width: Math.max(box.width, 64),
                            height: box.height,
                          }}
                          title={`${label}${box.widthPx ? ` · 宽 ${box.widthPx}px` : ''} · 点击${
                            expanded ? '收起' : '展开'
                          }预览`}
                          onMouseDown={(event) => event.preventDefault()}
                          onClick={(event) => toggleImagePreview(box, event)}
                        >
                          <span className="vault-image-chip-alias">{label}</span>
                          {box.widthPx ? (
                            <span className="vault-image-chip-width">{box.widthPx}px</span>
                          ) : null}
                          <span className="vault-image-chip-caret">
                            {expanded ? <CaretDownOutlined /> : <CaretRightOutlined />}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                ) : null}
              </div>
            </div>
          ) : (
            <div
              className="vault-doc-scroll"
              ref={docScrollRef}
              onScroll={handleDocScroll}
            >
              <div className="vault-doc-inner">
                <VaultLineGutter
                  kind="reading"
                  lines={readingLines}
                  pinned={linePinned}
                  onToggle={toggleLinePinned}
                />
                <div className="vault-doc-meta">
                  最后修改：{formatModified(activeNote.updatedAt)}
                </div>
                <MarkdownText
                  className="vault-doc"
                  text={stripVaultImageAliases(noteContent) || '（空）'}
                />
              </div>
            </div>
          )}
        </section>
      )}

      {expandedImage && expandedPreview && editing
        ? createPortal(
            <>
              <div
                className="vault-image-preview-backdrop"
                onMouseDown={(event) => {
                  event.preventDefault();
                  setExpandedImage(null);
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
                    onClick={() => setExpandedImage(null)}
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
        onCancel={() => setNewOpen(false)}
        width={440}
      >
        <div className="vault-form">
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
