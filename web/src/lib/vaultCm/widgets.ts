import { EditorView, GutterMarker, WidgetType, lineNumberWidgetMarker } from '@codemirror/view';
import DOMPurify from 'dompurify';
import { Marked } from 'marked';
import { highlightExtension } from '../markdownHighlight';
import {
  IMAGE_WIDTH_MAX,
  IMAGE_WIDTH_MIN,
  parseImageAlt,
  withImageWidth,
} from '../markdownImage';
import { renderMermaidSvg } from '../vaultMermaid';

/** 图片在编辑视图中的呈现方式：卡片（别名在上）。 */
const IMAGE_SOURCE_RE = /^!\[([^[\]\r\n]*)\]\(([^()\r\n]+)\)(?:\(([^()\r\n]*)\))?$/;
const IMAGE_TOKEN_RE = /!\[([^[\]\r\n]*)\]\(([^()\r\n]+)\)(?:\(([^()\r\n]*)\))?/g;

export function sanitizeImageAlias(value: string): string {
  return value.replace(/[()[\]|\r\n]+/g, ' ').trim().slice(0, 60);
}

/** 选中图片后通知编辑器：点击图片本身只选中，不进入源码编辑。 */
export const VAULT_IMAGE_SELECT_EVENT = 'vault-image-select';

export interface ImageAliasTarget {
  from: number;
  to: number;
  alias: string;
  fallback: string;
}

export interface ImageAliasCommitResult {
  changed: boolean;
  /** 提交后应显示的别名（清空别名时回退为 alt）。 */
  alias: string;
}

/**
 * 将图片源码 `![alt](url)(alias)` 的别名写回末尾的 `(alias)` 括号：
 * 已存在则替换、尚未设置则追加、清空则移除括号。位置基于提交时的文档内容校验。
 */
export function commitImageAlias(
  view: EditorView,
  from: number,
  to: number,
  rawAlias: string,
): ImageAliasCommitResult | null {
  const docText = view.state.doc.toString();
  if (from < 0 || to > docText.length || to <= from) return null;
  const raw = docText.slice(from, to);
  const match = IMAGE_SOURCE_RE.exec(raw);
  if (!match) return null;
  const fallback = parseImageAlt(match[1] ?? '').alt || 'image';
  const cleaned = sanitizeImageAlias(rawAlias);
  const hasAlias = match[3] !== undefined;
  const currentAlias = hasAlias ? sanitizeImageAlias(match[3] ?? '') : '';
  if (hasAlias && cleaned === currentAlias) {
    return { changed: false, alias: cleaned || fallback };
  }
  if (!hasAlias && !cleaned) return { changed: false, alias: fallback };
  if (cleaned && hasAlias) {
    const aliasStart = to - (match[3] ?? '').length - 2;
    view.dispatch({ changes: { from: aliasStart + 1, to: to - 1, insert: cleaned } });
  } else if (cleaned) {
    view.dispatch({ changes: { from: to, insert: `(${cleaned})` } });
  } else {
    const aliasStart = to - (match[3] ?? '').length - 2;
    view.dispatch({ changes: { from: aliasStart, to: to, insert: '' } });
  }
  return { changed: true, alias: cleaned || fallback };
}

/**
 * 别名按钮就地编辑：点击别名把按钮替换成输入框，Enter / 失焦提交，Esc 取消并恢复。
 * 提交后无论文档是否发生变化都恢复为按钮（无变化时不会触发 Widget 重建）；
 * resolve 在提交时按当前 DOM 重新定位源码区间，避免文档变动后区间失效。
 */
export function openImageAliasEditor(
  view: EditorView,
  anchor: HTMLElement,
  resolve: (node: HTMLElement) => ImageAliasTarget | null,
  onAliasChange?: (alias: string) => void,
): void {
  if (!anchor.isConnected) return;
  const initial = resolve(anchor);
  if (!initial) return;
  const originalText = anchor.textContent ?? initial.alias;
  const input = document.createElement('input');
  input.type = 'text';
  input.className = 'vlp-image-alias-input';
  input.value = anchor.textContent || initial.alias;
  input.maxLength = 60;
  input.setAttribute('aria-label', '图片别名');
  anchor.replaceWith(input);
  input.focus();
  input.select();
  let settled = false;
  const finish = (commit: boolean, refocus = false) => {
    if (settled) return;
    settled = true;
    let nextText = originalText;
    let changed = false;
    if (commit && input.isConnected) {
      let current: ImageAliasTarget | null = null;
      try {
        current = resolve(input);
      } catch {
        current = null;
      }
      const result = commitImageAlias(
        view,
        (current ?? initial).from,
        (current ?? initial).to,
        input.value,
      );
      if (result) {
        nextText = result.alias;
        changed = result.changed;
      }
    }
    anchor.textContent = nextText;
    anchor.setAttribute('aria-label', `图片别名：${nextText}，点击修改`);
    if (input.isConnected) input.replaceWith(anchor);
    if (changed) onAliasChange?.(nextText);
    if (refocus) view.focus();
  };
  input.addEventListener('keydown', (event) => {
    event.stopPropagation();
    if (event.key === 'Enter') {
      event.preventDefault();
      finish(true, true);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      finish(false, true);
    }
  });
  input.addEventListener('blur', () => finish(true));
  input.addEventListener('mousedown', (event) => event.stopPropagation());
  input.addEventListener('click', (event) => event.stopPropagation());
}

export interface ImageWidthTarget {
  from: number;
  to: number;
}

export interface ImageWidthCommitResult {
  changed: boolean;
  width?: number;
}

/**
 * 把宽度写回 `![alt|宽度](url)(alias)` 的 alt 段，保留原图地址与别名。
 * 清空输入则移除宽度声明；宽度仅用于按比例缩小，原图更小时不放大。
 */
export function commitImageWidth(
  view: EditorView,
  from: number,
  to: number,
  rawWidth: string,
): ImageWidthCommitResult | null {
  const docText = view.state.doc.toString();
  if (from < 0 || to > docText.length || to <= from) return null;
  const raw = docText.slice(from, to);
  const match = IMAGE_SOURCE_RE.exec(raw);
  if (!match) return null;
  const parsed = parseImageAlt(match[1] ?? '');
  const digits = rawWidth.replace(/[^\d]/g, '').slice(0, 4);
  const width = digits ? Math.max(IMAGE_WIDTH_MIN, Math.min(IMAGE_WIDTH_MAX, Number(digits))) : undefined;
  const oldWidth = parsed.width;
  if (width === oldWidth) return { changed: false, width };
  const nextAlt = withImageWidth(parsed.alt, width);
  const aliasPart = match[3] !== undefined ? `(${match[3]})` : '';
  const next = `![${nextAlt}](${match[2]})${aliasPart}`;
  view.dispatch({ changes: { from, to, insert: next } });
  return { changed: true, width };
}

/**
 * 宽度就地编辑：点击卡片头部的宽度按钮换成输入框，Enter / 失焦提交，Esc 取消。
 * 与别名编辑共用同一套源码区间定位策略，避免文档变动后写错位置。
 */
export function openImageWidthEditor(
  view: EditorView,
  anchor: HTMLElement,
  resolve: (node: HTMLElement) => ImageWidthTarget | null,
): void {
  if (!anchor.isConnected) return;
  const input = document.createElement('input');
  input.type = 'text';
  input.inputMode = 'numeric';
  input.className = 'vlp-image-width-input';
  const currentWidth = anchor.dataset.width ?? '';
  input.value = currentWidth;
  input.maxLength = 4;
  input.placeholder = '原图';
  input.setAttribute('aria-label', '图片宽度（px，仅缩小不放大）');
  input.title = '输入宽度（px）；大于等于原图宽度时保持原尺寸，留空恢复原图';
  anchor.replaceWith(input);
  input.focus();
  input.select();
  let settled = false;
  const finish = (commit: boolean, refocus = false) => {
    if (settled) return;
    settled = true;
    let nextWidth = currentWidth;
    if (commit && input.isConnected) {
      let current: ImageWidthTarget | null = null;
      try {
        current = resolve(input);
      } catch {
        current = null;
      }
      if (current) {
        const result = commitImageWidth(view, current.from, current.to, input.value);
        if (result) nextWidth = result.width ? String(result.width) : '';
      }
    }
    anchor.dataset.width = nextWidth;
    anchor.textContent = nextWidth ? `${nextWidth}px` : '宽度';
    anchor.setAttribute('aria-label', nextWidth ? `图片宽度 ${nextWidth}px，点击修改` : '设置图片宽度');
    if (input.isConnected) input.replaceWith(anchor);
    if (refocus) view.focus();
  };
  input.addEventListener('keydown', (event) => {
    event.stopPropagation();
    if (event.key === 'Enter') {
      event.preventDefault();
      finish(true, true);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      finish(false, true);
    }
  });
  input.addEventListener('input', () => {
    input.value = input.value.replace(/[^\d]/g, '').slice(0, 4);
  });
  input.addEventListener('blur', () => finish(true));
  input.addEventListener('mousedown', (event) => event.stopPropagation());
  input.addEventListener('click', (event) => event.stopPropagation());
}

/** 卡片内按内容定位源码区间；文档变化后也能按 dataUrl 找回最近的图片 token。 */
function resolveImageTarget(
  view: EditorView,
  dataUrl: string,
  hintFrom: number,
  hintTo: number,
): ImageWidthTarget | null {
  const docText = view.state.doc.toString();
  const hinted = docText.slice(hintFrom, hintTo);
  if (IMAGE_SOURCE_RE.test(hinted) && hinted.includes(dataUrl)) {
    return { from: hintFrom, to: hintTo };
  }
  let best: ImageWidthTarget | null = null;
  for (const match of docText.matchAll(IMAGE_TOKEN_RE)) {
    if (match[2] !== dataUrl) continue;
    const from = match.index ?? 0;
    const to = from + match[0].length;
    if (!best || Math.abs(from - hintFrom) < Math.abs(best.from - hintFrom)) {
      best = { from, to };
    }
  }
  return best;
}

/**
 * 图片卡片：别名在图片上方，点击别名就地修改；图片本身不可编辑，点击选中。
 * 选中后由编辑器处理 Delete 删除、Ctrl+C 复制与 Ctrl+V 粘贴。
 */
export class ImageWidget extends WidgetType {
  constructor(
    readonly dataUrl: string,
    readonly alt: string,
    readonly alias: string,
    readonly width: number | undefined,
    readonly from: number,
    readonly to: number,
  ) {
    super();
  }

  eq(other: ImageWidget): boolean {
    return (
      other.dataUrl === this.dataUrl &&
      other.alt === this.alt &&
      other.alias === this.alias &&
      other.width === this.width &&
      other.from === this.from &&
      other.to === this.to
    );
  }

  toDOM(view: EditorView): HTMLElement {
    const wrap = document.createElement('span');
    wrap.className = 'vlp-image vlp-image-card';

    const card = document.createElement('span');
    card.className = 'vlp-image-card';

    const head = document.createElement('span');
    head.className = 'vlp-image-head';
    const aliasButton = document.createElement('button');
    aliasButton.type = 'button';
    aliasButton.className = 'vlp-image-meta';
    aliasButton.textContent = this.alias;
    aliasButton.setAttribute('aria-label', `图片别名：${this.alias}，点击修改`);
    aliasButton.addEventListener('mousedown', (event) => {
      event.preventDefault();
      event.stopPropagation();
      openImageAliasEditor(view, aliasButton, () => ({
        from: this.from,
        to: this.to,
        alias: this.alias,
        fallback: this.alt,
      }));
    });
    head.appendChild(aliasButton);
    const widthButton = document.createElement('button');
    widthButton.type = 'button';
    widthButton.className = 'vlp-image-width';
    widthButton.dataset.width = this.width ? String(this.width) : '';
    widthButton.textContent = this.width ? `${this.width}px` : '宽度';
    widthButton.setAttribute(
      'aria-label',
      this.width ? `图片宽度 ${this.width}px，点击修改` : '设置图片宽度',
    );
    widthButton.title = '设置图片宽度（px）：仅按比例缩小，大于等于原图宽度时保持原尺寸';
    widthButton.addEventListener('mousedown', (event) => {
      event.preventDefault();
      event.stopPropagation();
      openImageWidthEditor(view, widthButton, () =>
        resolveImageTarget(view, this.dataUrl, this.from, this.to),
      );
    });
    head.appendChild(widthButton);
    card.appendChild(head);

    const img = document.createElement('img');
    img.src = this.dataUrl;
    img.alt = this.alt || this.alias;
    // 图片是内存中的 data: URL，懒加载只会推迟解码、让卡片高度从 0 突变，
    // 使 CodeMirror 高度图与真实内容脱节（滚到底部出现空白）。
    img.draggable = false;
    img.addEventListener(
      'load',
      () => {
        try {
          view.requestMeasure();
        } catch {
          /* 编辑器可能已销毁 */
        }
      },
      { once: true },
    );
    // 仅缩小不放大：宽度小于原图宽度时按目标宽度等比缩小，否则保持原尺寸展示。
    if (this.width) {
      const applyWidth = () => {
        const natural = img.naturalWidth;
        if (this.width && natural > 0 && this.width < natural) {
          img.style.width = `${this.width}px`;
          img.style.maxWidth = `min(100%, ${this.width}px)`;
        } else {
          img.style.width = '';
          img.style.maxWidth = '';
        }
      };
      if (img.complete && img.naturalWidth) applyWidth();
      else img.addEventListener('load', applyWidth, { once: true });
    }
    card.appendChild(img);
    wrap.appendChild(card);

    const selectSelf = (event: Event) => {
      event.preventDefault();
      event.stopPropagation();
      const root = view.dom;
      root.querySelectorAll('.vlp-image.is-selected').forEach((node) => {
        node.classList.remove('is-selected');
      });
      wrap.classList.add('is-selected');
      view.focus();
      wrap.dispatchEvent(
        new CustomEvent(VAULT_IMAGE_SELECT_EVENT, {
          bubbles: true,
          detail: { from: this.from, to: this.to },
        }),
      );
    };
    wrap.addEventListener('mousedown', (event) => {
      if (
        event.target instanceof Element &&
        event.target.closest(
          '.vlp-image-meta, .vlp-image-alias-input, .vlp-image-width, .vlp-image-width-input',
        )
      ) {
        return;
      }
      selectSelf(event);
    });

    return wrap;
  }

  ignoreEvent(): boolean {
    return true;
  }
}

/** 任务清单复选框：点击直接改写源文本 `[ ]` / `[x]`。 */
export class TaskWidget extends WidgetType {
  constructor(
    readonly from: number,
    readonly to: number,
    readonly checked: boolean,
  ) {
    super();
  }

  eq(other: TaskWidget): boolean {
    return other.from === this.from && other.to === this.to && other.checked === this.checked;
  }

  toDOM(view: EditorView): HTMLElement {
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.className = 'vlp-task-box';
    input.checked = this.checked;
    input.setAttribute('aria-label', this.checked ? '标记为未完成' : '标记为已完成');
    input.addEventListener('mousedown', (event) => event.stopPropagation());
    input.addEventListener('change', () => {
      view.dispatch({
        changes: { from: this.from, to: this.to, insert: input.checked ? '[x]' : '[ ]' },
      });
    });
    return input;
  }

  ignoreEvent(): boolean {
    return true;
  }
}

/** 无序列表标记：`-` / `*` / `+` 渲染为圆点。 */
export class BulletWidget extends WidgetType {
  constructor(readonly symbol: string, readonly from: number) {
    super();
  }

  eq(other: BulletWidget): boolean {
    return other.symbol === this.symbol;
  }

  toDOM(view: EditorView): HTMLElement {
    const dot = document.createElement('span');
    dot.className = 'vlp-bullet';
    dot.textContent = '•';
    dot.title = '点击编辑列表标记';
    dot.addEventListener('mousedown', (event) => {
      event.preventDefault();
      event.stopPropagation();
      view.dispatch({ selection: { anchor: this.from } });
      view.focus();
    });
    return dot;
  }

  ignoreEvent(): boolean {
    return true;
  }
}

/** 分割线 `---` 渲染为横线。 */
export class HrWidget extends WidgetType {
  constructor(readonly from: number) {
    super();
  }

  eq(): boolean {
    return true;
  }

  toDOM(view: EditorView): HTMLElement {
    const wrap = document.createElement('div');
    wrap.className = 'vlp-hr';
    wrap.title = '点击编辑分割线源码';
    const line = document.createElement('hr');
    wrap.appendChild(line);
    wrap.addEventListener('mousedown', (event) => {
      event.preventDefault();
      event.stopPropagation();
      view.dispatch({ selection: { anchor: this.from } });
      view.focus();
    });
    return wrap;
  }

  ignoreEvent(): boolean {
    return true;
  }
}

function splitTableRow(line: string): string[] {
  let text = line.trim();
  if (text.startsWith('|')) text = text.slice(1);
  if (text.endsWith('|')) text = text.slice(0, -1);
  return text.split('|').map((cell) => cell.trim());
}

function isDelimiterRow(cells: string[]): boolean {
  return cells.length > 0 && cells.every((cell) => /^:?-{1,}:?$/.test(cell.replace(/\s+/g, '')));
}

type TableAlign = 'left' | 'center' | 'right';

/** 解析 GFM 分隔行（:--- / :---: / ---:）的列对齐方式，与阅读视图 marked 输出的一致。 */
function parseTableAligns(cells: string[]): Array<TableAlign | null> {
  return cells.map((cell) => {
    const compact = cell.replace(/\s+/g, '');
    if (!/^:?-+:?$/.test(compact)) return null;
    const left = compact.startsWith(':');
    const right = compact.endsWith(':');
    if (left && right) return 'center';
    if (right) return 'right';
    return 'left';
  });
}

/** 表格单元格行内 Markdown 渲染，与阅读视图保持同一套解析与清洗规则。 */
const cellMarkdown = new Marked({
  gfm: true,
  breaks: true,
  extensions: [highlightExtension],
});

function renderTableCell(cell: string): string {
  const html = cellMarkdown.parseInline(cell, { async: false }) as string;
  return DOMPurify.sanitize(html, {
    USE_PROFILES: { html: true },
    ADD_ATTR: ['width', 'style'],
  });
}

/** GFM 表格只读渲染；点击任意位置回到源码表格第一行编辑。 */
export class TableWidget extends WidgetType {
  constructor(readonly from: number, readonly text: string) {
    super();
  }

  eq(other: TableWidget): boolean {
    return other.text === this.text;
  }

  toDOM(view: EditorView): HTMLElement {
    const wrap = document.createElement('div');
    wrap.className = 'vlp-table-wrap';
    wrap.title = '点击编辑表格源码';

    const lines = this.text.split('\n').map((line) => line.trim()).filter(Boolean);
    const rows = lines.map(splitTableRow);
    const hasHeader = rows.length >= 2 && isDelimiterRow(rows[1]);
    const header = hasHeader ? rows[0] : null;
    const aligns = hasHeader ? parseTableAligns(rows[1]) : [];
    const bodyRows = hasHeader ? rows.slice(2) : rows;
    // 列对齐：只有居中/右对齐需要写内联样式，左对齐沿用 CSS 默认值。
    const applyAlign = (cell: HTMLTableCellElement, col: number) => {
      const align = aligns[col];
      if (align === 'center' || align === 'right') cell.style.textAlign = align;
    };

    const table = document.createElement('table');
    table.className = 'vlp-table';
    if (header) {
      const thead = document.createElement('thead');
      const tr = document.createElement('tr');
      header.forEach((cell, col) => {
        const th = document.createElement('th');
        applyAlign(th, col);
        th.innerHTML = renderTableCell(cell);
        tr.appendChild(th);
      });
      thead.appendChild(tr);
      table.appendChild(thead);
    }
    const tbody = document.createElement('tbody');
    for (const row of bodyRows) {
      const tr = document.createElement('tr');
      const cells = header ? row.slice(0, header.length) : row;
      cells.forEach((cell, col) => {
        const td = document.createElement('td');
        applyAlign(td, col);
        td.innerHTML = renderTableCell(cell);
        tr.appendChild(td);
      });
      tbody.appendChild(tr);
    }
    table.appendChild(tbody);
    wrap.appendChild(table);

    wrap.addEventListener('mousedown', (event) => {
      event.preventDefault();
      event.stopPropagation();
      view.dispatch({ selection: { anchor: this.from } });
      view.focus();
    });
    // 单元格内渲染了链接等行内元素：点击只进入表格源码编辑，不触发跳转。
    wrap.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
    });
    return wrap;
  }

  ignoreEvent(): boolean {
    return true;
  }
}

const mermaidCache = new Map<string, Promise<string>>();

function renderMermaid(code: string): Promise<string> {
  const cached = mermaidCache.get(code);
  if (cached) return cached;
  const task = renderMermaidSvg(code).catch((error: unknown) => {
    mermaidCache.delete(code);
    throw error;
  });
  mermaidCache.set(code, task);
  return task;
}

/** Mermaid 代码块：异步渲染为内联 SVG，失败时展示源码。 */
export class MermaidWidget extends WidgetType {
  constructor(readonly from: number, readonly code: string) {
    super();
  }

  eq(other: MermaidWidget): boolean {
    return other.code === this.code;
  }

  toDOM(view: EditorView): HTMLElement {
    const wrap = document.createElement('div');
    wrap.className = 'vlp-mermaid';
    wrap.title = '点击编辑 Mermaid 源码';
    const loading = document.createElement('div');
    loading.className = 'vlp-mermaid-loading';
    loading.textContent = 'Mermaid 渲染中…';
    wrap.appendChild(loading);

    const target = this;
    void renderMermaid(this.code)
      .then((svg) => {
        loading.remove();
        const canvas = document.createElement('div');
        canvas.className = 'vlp-mermaid-svg';
        canvas.innerHTML = svg;
        wrap.appendChild(canvas);
      })
      .catch((error: unknown) => {
        loading.remove();
        loading.className = 'vlp-mermaid-error';
        const pre = document.createElement('pre');
        pre.textContent = target.code;
        // 失败提示与阅读视图一致：容器转浅灰底、左对齐，先给原因再给源码。
        const reason = error instanceof Error ? error.message.split('\n')[0] : '语法有误';
        loading.textContent = `流程图渲染失败：${reason}`;
        wrap.classList.add('is-error');
        wrap.append(loading, pre);
      });

    wrap.addEventListener('mousedown', (event) => {
      event.preventDefault();
      event.stopPropagation();
      view.dispatch({ selection: { anchor: this.from } });
      view.focus();
    });
    return wrap;
  }

  ignoreEvent(): boolean {
    return true;
  }
}

/**
 * 整块 widget（表格 / Mermaid / 分割线）会替换掉多行源码，内置行号只给文本行出号，
 * 被替换的行会整段缺号。这里为这些块补齐对应的源码行号（按正文行高纵向排列）。
 */
class BlockWidgetLineMarker extends GutterMarker {
  constructor(readonly firstLine: number, readonly lastLine: number) {
    super();
  }

  eq(other: GutterMarker): boolean {
    return (
      other instanceof BlockWidgetLineMarker &&
      other.firstLine === this.firstLine &&
      other.lastLine === this.lastLine
    );
  }

  toDOM(): HTMLElement {
    const wrap = document.createElement('div');
    wrap.className = 'vlp-gutter-lines';
    for (let n = this.firstLine; n <= this.lastLine; n += 1) {
      const span = document.createElement('span');
      span.textContent = String(n);
      wrap.appendChild(span);
    }
    return wrap;
  }
}

export const blockWidgetLineNumbers = lineNumberWidgetMarker.of((view, widget, block) => {
  if (
    !(widget instanceof TableWidget) &&
    !(widget instanceof MermaidWidget) &&
    !(widget instanceof HrWidget)
  ) {
    return null;
  }
  const doc = view.state.doc;
  const first = doc.lineAt(block.from);
  const last = doc.lineAt(Math.max(block.from, block.to - 1));
  return new BlockWidgetLineMarker(first.number, last.number);
});
