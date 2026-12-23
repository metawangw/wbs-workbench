import type { TokenizerAndRendererExtension, Tokens } from 'marked';

/** 高亮底色的固定字色（浅色方案，深墨字始终可读）。 */
export const HIGHLIGHT_INK = '#1f2937';

export interface HighlightColor {
  name: string;
  value: string;
}

/** 底色（高亮）色板：6 个浅色荧光色。 */
export const HIGHLIGHT_BG_COLORS: HighlightColor[] = [
  { name: '经典黄', value: '#ffe58f' },
  { name: '杏橙', value: '#ffd8a8' },
  { name: '薄荷', value: '#b7eb8f' },
  { name: '天青', value: '#bae0ff' },
  { name: '樱粉', value: '#ffc9de' },
  { name: '丁香', value: '#d3c4ff' },
];

/** 字色色板：6 个中间调，浅底可读。 */
export const HIGHLIGHT_FG_COLORS: HighlightColor[] = [
  { name: '朱红', value: '#e5484d' },
  { name: '琥珀', value: '#d97706' },
  { name: '翠绿', value: '#2fa66a' },
  { name: '湖蓝', value: '#3b82f6' },
  { name: '紫罗兰', value: '#8b5cf6' },
  { name: '石灰', value: '#86909c' },
];

interface HighlightToken extends Tokens.Generic {
  type: 'highlight';
  raw: string;
  text: string;
  tokens: Tokens.Generic[];
}

/** `==文字==`：开闭标记内侧不能紧贴空白或 `=`，不跨行。 */
const HIGHLIGHT_RE = /^==(?=[^\s=])([^\n]*?[^\s=])==(?!=)/;

/**
 * marked 行内扩展：把 `==文字==` 渲染为 `<mark>文字</mark>`，
 * 内容继续按行内 Markdown 解析（支持加粗、斜体等）。
 */
export const highlightExtension: TokenizerAndRendererExtension = {
  name: 'highlight',
  level: 'inline',
  start(src: string) {
    const index = src.indexOf('==');
    return index === -1 ? undefined : index;
  },
  tokenizer(src: string) {
    const match = HIGHLIGHT_RE.exec(src);
    if (!match) return undefined;
    const text = match[1];
    const token: HighlightToken = {
      type: 'highlight',
      raw: match[0],
      text,
      tokens: this.lexer.inlineTokens(text),
    };
    return token;
  },
  renderer(token) {
    const highlight = token as HighlightToken;
    return `<mark>${this.parser.parseInline(highlight.tokens)}</mark>`;
  },
};

export interface TextStyleResult {
  value: string;
  selectionStart: number;
  selectionEnd: number;
}

type WrapperKind = 'mark' | 'span' | 'eq';

interface WrapperInfo {
  start: number;
  end: number;
  open: string;
  close: string;
  content: string;
}

/** 查找紧贴在选区外侧的指定样式标签（选区恰好是标签内容）。 */
function findWrapper(
  value: string,
  start: number,
  end: number,
  kind: WrapperKind,
): WrapperInfo | null {
  if (start >= end) return null;
  const before = value.slice(0, start);
  const after = value.slice(end);
  const content = value.slice(start, end);

  if (kind === 'eq') {
    if (
      before.endsWith('==') &&
      !before.endsWith('===') &&
      after.startsWith('==') &&
      !after.startsWith('===')
    ) {
      return { start: start - 2, end: end + 2, open: '==', close: '==', content };
    }
    return null;
  }

  if (kind === 'mark') {
    const open = /(<mark(?:\s+[^>]*)?>)$/.exec(before);
    if (open && after.startsWith('</mark>')) {
      return { start: start - open[0].length, end: end + 7, open: open[0], close: '</mark>', content };
    }
    return null;
  }

  const open = /(<span(?:\s+[^>]*)?>)$/.exec(before);
  if (open && after.startsWith('</span>')) {
    return { start: start - open[0].length, end: end + 7, open: open[0], close: '</span>', content };
  }
  return null;
}

function wrapSelection(
  value: string,
  start: number,
  end: number,
  open: string,
  close: string,
): TextStyleResult {
  const content = value.slice(start, end);
  return {
    value: value.slice(0, start) + open + content + close + value.slice(end),
    selectionStart: start + open.length,
    selectionEnd: start + open.length + content.length,
  };
}

function replaceWrapper(
  value: string,
  wrapper: WrapperInfo,
  open: string,
  close: string,
): TextStyleResult {
  return {
    value: value.slice(0, wrapper.start) + open + wrapper.content + close + value.slice(wrapper.end),
    selectionStart: wrapper.start + open.length,
    selectionEnd: wrapper.start + open.length + wrapper.content.length,
  };
}

export function backgroundTag(color: string): string {
  return `<mark style="background-color: ${color}; color: ${HIGHLIGHT_INK};">`;
}

export function foregroundTag(color: string): string {
  return `<span style="color: ${color};">`;
}

/** 默认高亮：写入 `==文字==`。 */
export function defaultHighlightEdit(
  value: string,
  start: number,
  end: number,
): TextStyleResult | null {
  if (start >= end) return null;
  if (findWrapper(value, start, end, 'eq')) return null;
  const mark = findWrapper(value, start, end, 'mark');
  if (mark) return replaceWrapper(value, mark, '==', '==');
  return wrapSelection(value, start, end, '==', '==');
}

/** 底色：已有底色/默认高亮时替换外层标签，否则包一层 `<mark>`。 */
export function backgroundColorEdit(
  value: string,
  start: number,
  end: number,
  color: string,
): TextStyleResult | null {
  if (start >= end) return null;
  const open = backgroundTag(color);
  const mark = findWrapper(value, start, end, 'mark');
  if (mark) return replaceWrapper(value, mark, open, '</mark>');
  const eq = findWrapper(value, start, end, 'eq');
  if (eq) return replaceWrapper(value, eq, open, '</mark>');
  return wrapSelection(value, start, end, open, '</mark>');
}

/** 字色：已有字色时替换外层标签，否则包一层 `<span>`。 */
export function foregroundColorEdit(
  value: string,
  start: number,
  end: number,
  color: string,
): TextStyleResult | null {
  if (start >= end) return null;
  const open = foregroundTag(color);
  const span = findWrapper(value, start, end, 'span');
  if (span) return replaceWrapper(value, span, open, '</span>');
  return wrapSelection(value, start, end, open, '</span>');
}

/** 清除：从内到外逐层剥掉选区上的 `mark` / `span` / `==` 标记。 */
export function clearStyleEdit(
  value: string,
  start: number,
  end: number,
): TextStyleResult | null {
  let current = value;
  let selStart = start;
  let selEnd = end;
  for (let guard = 0; guard < 8; guard += 1) {
    const wrapper =
      findWrapper(current, selStart, selEnd, 'mark') ??
      findWrapper(current, selStart, selEnd, 'span') ??
      findWrapper(current, selStart, selEnd, 'eq');
    if (!wrapper) break;
    current =
      current.slice(0, wrapper.start) + wrapper.content + current.slice(wrapper.end);
    selStart = wrapper.start;
    selEnd = wrapper.start + wrapper.content.length;
  }
  if (current === value) return null;
  return { value: current, selectionStart: selStart, selectionEnd: selEnd };
}

export interface SelectionStyleState {
  bg: string | null;
  fg: string | null;
  wrapped: boolean;
}

/** 读取选区外层已有的底色 / 字色（用于工具条状态回显）。 */
export function selectionStyleState(
  value: string,
  start: number,
  end: number,
): SelectionStyleState {
  const mark = findWrapper(value, start, end, 'mark');
  const span = findWrapper(value, start, end, 'span');
  const eq = findWrapper(value, start, end, 'eq');
  let bg: string | null = null;
  if (mark) {
    const match = /background-color\s*:\s*([^;"]+)/i.exec(mark.open);
    bg = match ? match[1].trim().toLowerCase() : null;
  } else if (eq && !span) {
    bg = 'eq';
  }
  let fg: string | null = null;
  if (span) {
    const match = /\bcolor\s*:\s*([^;"]+)/i.exec(span.open);
    fg = match ? match[1].trim().toLowerCase() : null;
  }
  return { bg, fg, wrapped: !!(mark || span || eq) };
}

/** 选区是否落在围栏代码块或行内反引号代码中。 */
export function isSelectionInCode(value: string, start: number, end: number): boolean {
  const countFences = (text: string) =>
    (text.match(/^[ \t]*(?:```|~~~)/gm) ?? []).length;
  if (countFences(value.slice(0, start)) % 2 === 1) return true;
  if (countFences(value.slice(0, end)) % 2 === 1) return true;
  // 选区本身跨过了围栏行（从一个块选到另一个块）
  if (/^[ \t]*(?:```|~~~)/m.test(value.slice(start, end))) return true;

  const lineStart = value.lastIndexOf('\n', start - 1) + 1;
  const lineEnd = value.indexOf('\n', end);
  const lineText = value.slice(lineStart, lineEnd === -1 ? value.length : lineEnd);
  const ticksBefore = (lineText.slice(0, start - lineStart).match(/`/g) ?? []).length;
  const ticksInSelection = (lineText.slice(start - lineStart, end - lineStart).match(/`/g) ?? [])
    .length;
  if (ticksBefore % 2 === 1) return true;
  // 选区完整包住一段行内代码（如 `code` 本身被选中）
  if (ticksInSelection >= 2) {
    const firstTick = lineText.indexOf('`', start - lineStart);
    const lastTick = lineText.lastIndexOf('`');
    if (firstTick !== -1 && lastTick > firstTick && start - lineStart <= firstTick) return true;
  }
  return false;
}

/** 折叠态图片占位 `![别名|宽度]()` 的区间检测：选区覆盖到占位时不提供文字样式。 */
export function selectionHitsImageToken(
  display: string,
  start: number,
  end: number,
): boolean {
  const re = /!\[[^[\]\r\n]*\]\(\)(?:\([^()\r\n]*\))?/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(display)) !== null) {
    const tokenStart = match.index;
    const tokenEnd = tokenStart + match[0].length;
    if (start < tokenEnd && end > tokenStart) return true;
  }
  return false;
}
