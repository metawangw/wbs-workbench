/**
 * 安全堡垒编辑态文字样式折叠：
 * 默认（隐藏源码）模式下，编辑器只显示文字本身，把 `==高亮==`、`<mark>`、`<span>` 的
 * 颜色样式折叠为可渲染的区间；展开源码时再还原为 Markdown/HTML 标签。
 * 与图片折叠相互独立，但共用同一个「展开源码 / 隐藏源码」开关。
 */
import { HIGHLIGHT_INK } from './markdownHighlight';
import {
  expandVaultImages,
  foldVaultImages,
  listFoldedTokens,
  type FoldedVaultImage,
} from './vaultImages';

export interface FoldedVaultStyle {
  /** 折叠显示文本中的起止位置（左闭右开）。 */
  start: number;
  end: number;
  /** 底色：'eq' 表示默认 `==` 高亮，其余为十六进制颜色。 */
  bg?: string;
  /** 字色：十六进制颜色。 */
  fg?: string;
}

export interface FoldedStyleDoc {
  display: string;
  styles: FoldedVaultStyle[];
}

export type FoldedStyleOp =
  | { type: 'highlight' }
  | { type: 'bg'; color: string }
  | { type: 'fg'; color: string }
  | { type: 'clear' };

interface StyleLayer {
  start: number;
  end: number;
  bg?: string;
  fg?: string;
}

const EQ_RE = /==(?=[^\s=])([^\n]*?[^\s=])==(?!=)/y;
const MARK_OPEN_RE = /<mark(?:\s+style="([^"]*)")?\s*>/iy;
const SPAN_OPEN_RE = /<span\s+style="([^"]*)"\s*>/iy;

const SAFE_COLOR_RE = /^(#[0-9a-f]{3,8}|rgba?\([\d\s.,%]+\)|[a-z]{3,20})$/i;

function normalizeColor(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const value = raw.trim().toLowerCase();
  if (!value || !SAFE_COLOR_RE.test(value)) return undefined;
  return value;
}

function parseStyleColor(styleText: string | undefined, prop: 'background-color' | 'color'): string | undefined {
  if (!styleText) return undefined;
  const pattern =
    prop === 'background-color'
      ? /(?:^|;)\s*background-color\s*:\s*([^;]+)/i
      : /(?:^|;)\s*color\s*:\s*([^;]+)/i;
  const match = pattern.exec(styleText);
  return normalizeColor(match?.[1]);
}

function isEscaped(text: string, index: number): boolean {
  let count = 0;
  for (let i = index - 1; i >= 0 && text[i] === '\\'; i -= 1) count += 1;
  return count % 2 === 1;
}

function findInlineCodeEnd(text: string, start: number, ticks: number): number {
  const lineEnd = text.indexOf('\n', start);
  const limit = lineEnd === -1 ? text.length : lineEnd;
  let i = start + ticks;
  while (i < limit) {
    if (text[i] === '`' && !isEscaped(text, i)) {
      let run = 0;
      while (text[i + run] === '`') run += 1;
      if (run === ticks) return i + run;
      i += run;
      continue;
    }
    i += 1;
  }
  return -1;
}

function findClosingTag(text: string, from: number, tag: 'mark' | 'span'): number {
  const lower = text.toLowerCase();
  const openPrefix = `<${tag}`;
  const closeToken = `</${tag}>`;
  let depth = 1;
  let i = from;
  while (i < text.length) {
    const nextOpen = lower.indexOf(openPrefix, i);
    const nextClose = lower.indexOf(closeToken, i);
    if (nextClose === -1) return -1;
    if (nextOpen !== -1 && nextOpen < nextClose) {
      const nextChar = lower[nextOpen + openPrefix.length];
      if (nextChar === ' ' || nextChar === '>' || nextChar === '\t' || nextChar === '\n' || nextChar === '\r') {
        depth += 1;
      }
      i = nextOpen + openPrefix.length;
      continue;
    }
    depth -= 1;
    if (depth === 0) return nextClose;
    i = nextClose + closeToken.length;
  }
  return -1;
}

interface FoldRangeResult {
  display: string;
  layers: StyleLayer[];
  /** 每个 display 字符在原始 text 中的下标（用于源码选区与折叠文本互转）。 */
  positions: number[];
}

function foldRange(text: string): FoldRangeResult {
  let display = '';
  const layers: StyleLayer[] = [];
  const positions: number[] = [];
  let i = 0;

  const pushSlice = (start: number, end: number) => {
    display += text.slice(start, end);
    for (let k = start; k < end; k += 1) positions.push(k);
  };

  const pushInner = (inner: FoldRangeResult, sourceStart: number) => {
    const base = display.length;
    display += inner.display;
    for (const pos of inner.positions) positions.push(sourceStart + pos);
    for (const layer of inner.layers) {
      layers.push({ ...layer, start: layer.start + base, end: layer.end + base });
    }
    return { base, end: display.length };
  };

  while (i < text.length) {
    // 行首围栏代码块：原样保留，不做样式折叠。
    if (i === 0 || text[i - 1] === '\n') {
      const lineEnd = text.indexOf('\n', i);
      const line = text.slice(i, lineEnd === -1 ? text.length : lineEnd);
      const fence = /^[ \t]*(`{3,}|~{3,})/.exec(line);
      if (fence) {
        const marker = fence[1][0];
        const fenceLen = fence[1].length;
        const closing = new RegExp(`^[ \\t]*${marker === '`' ? '`' : '~'}{${fenceLen},}[ \\t]*$`);
        let cursor = lineEnd === -1 ? text.length : lineEnd + 1;
        pushSlice(i, cursor);
        i = cursor;
        while (i < text.length) {
          const nextNl = text.indexOf('\n', i);
          const nextEnd = nextNl === -1 ? text.length : nextNl;
          const nextLine = text.slice(i, nextEnd);
          cursor = nextNl === -1 ? text.length : nextNl + 1;
          pushSlice(i, cursor);
          i = cursor;
          if (closing.test(nextLine)) break;
        }
        continue;
      }
    }

    const ch = text[i];

    // 行内代码：原样保留。
    if (ch === '`' && !isEscaped(text, i)) {
      let run = 0;
      while (text[i + run] === '`') run += 1;
      const end = findInlineCodeEnd(text, i, run);
      if (end !== -1) {
        pushSlice(i, end);
        i = end;
        continue;
      }
      pushSlice(i, i + run);
      i += run;
      continue;
    }

    // `==高亮==`
    if (ch === '=' && text[i + 1] === '=' && !isEscaped(text, i)) {
      EQ_RE.lastIndex = i;
      const match = EQ_RE.exec(text);
      if (match) {
        const inner = foldRange(match[1]);
        const { base, end } = pushInner(inner, i + 2);
        if (end > base) layers.push({ start: base, end, bg: 'eq' });
        i += match[0].length;
        continue;
      }
    }

    if (ch === '<') {
      MARK_OPEN_RE.lastIndex = i;
      const markMatch = MARK_OPEN_RE.exec(text);
      if (markMatch) {
        const styleAttr = markMatch[1];
        const bg = styleAttr === undefined ? 'eq' : parseStyleColor(styleAttr, 'background-color');
        if (bg) {
          const contentStart = i + markMatch[0].length;
          const close = findClosingTag(text, contentStart, 'mark');
          if (close !== -1) {
            const inner = foldRange(text.slice(contentStart, close));
            const { base, end } = pushInner(inner, contentStart);
            if (end > base) layers.push({ start: base, end, bg });
            i = close + '</mark>'.length;
            continue;
          }
        }
      }
      SPAN_OPEN_RE.lastIndex = i;
      const spanMatch = SPAN_OPEN_RE.exec(text);
      if (spanMatch) {
        const fg = parseStyleColor(spanMatch[1], 'color');
        if (fg) {
          const contentStart = i + spanMatch[0].length;
          const close = findClosingTag(text, contentStart, 'span');
          if (close !== -1) {
            const inner = foldRange(text.slice(contentStart, close));
            const { base, end } = pushInner(inner, contentStart);
            if (end > base) layers.push({ start: base, end, fg });
            i = close + '</span>'.length;
            continue;
          }
        }
      }
    }

    display += ch;
    positions.push(i);
    i += 1;
  }

  return { display, layers, positions };
}

/** 把嵌套的样式层压平成互不重叠的样式区间（内层优先）。 */
function flattenLayers(display: string, layers: StyleLayer[]): FoldedVaultStyle[] {
  if (!layers.length) return [];
  const points = new Set<number>([0, display.length]);
  for (const layer of layers) {
    if (layer.start < layer.end) {
      points.add(Math.max(0, Math.min(layer.start, display.length)));
      points.add(Math.max(0, Math.min(layer.end, display.length)));
    }
  }
  const sorted = Array.from(points).sort((a, b) => a - b);
  const runs: FoldedVaultStyle[] = [];
  for (let i = 0; i < sorted.length - 1; i += 1) {
    const start = sorted[i];
    const end = sorted[i + 1];
    if (start >= end) continue;
    let bg: string | undefined;
    let fg: string | undefined;
    for (const layer of layers) {
      if (layer.start > start || layer.end < end) continue;
      if (bg === undefined && layer.bg !== undefined) bg = layer.bg;
      if (fg === undefined && layer.fg !== undefined) fg = layer.fg;
    }
    if (bg === undefined && fg === undefined) continue;
    const previous = runs[runs.length - 1];
    if (previous && previous.end === start && previous.bg === bg && previous.fg === fg) {
      previous.end = end;
    } else {
      runs.push({ start, end, ...(bg !== undefined ? { bg } : {}), ...(fg !== undefined ? { fg } : {}) });
    }
  }
  return runs;
}

/** 规范化样式区间：裁剪越界、按换行拆分、避开折叠图片占位，合并相邻同样式区间。 */
export function normalizeVaultStyles(display: string, styles: FoldedVaultStyle[]): FoldedVaultStyle[] {
  if (!styles.length || !display.length) return [];
  const tokens = listFoldedTokens(display).map((token) => ({ start: token.start, end: token.end }));
  const pieces: FoldedVaultStyle[] = [];

  const addWithoutTokens = (start: number, end: number, bg?: string, fg?: string) => {
    if (start >= end) return;
    let ranges: Array<{ start: number; end: number }> = [{ start, end }];
    for (const token of tokens) {
      const next: Array<{ start: number; end: number }> = [];
      for (const range of ranges) {
        if (token.end <= range.start || token.start >= range.end) {
          next.push(range);
          continue;
        }
        if (token.start > range.start) next.push({ start: range.start, end: token.start });
        if (token.end < range.end) next.push({ start: token.end, end: range.end });
      }
      ranges = next;
    }
    for (const range of ranges) {
      if (range.start >= range.end) continue;
      const previous = pieces[pieces.length - 1];
      if (
        previous &&
        previous.end === range.start &&
        previous.bg === bg &&
        previous.fg === fg
      ) {
        previous.end = range.end;
      } else {
        pieces.push({
          start: range.start,
          end: range.end,
          ...(bg !== undefined ? { bg } : {}),
          ...(fg !== undefined ? { fg } : {}),
        });
      }
    }
  };

  const sorted = styles
    .filter((style) => (style.bg !== undefined || style.fg !== undefined) && style.start < style.end)
    .slice()
    .sort((a, b) => a.start - b.start || b.end - a.end);

  for (const style of sorted) {
    const start = Math.max(0, Math.min(style.start, display.length));
    const end = Math.max(start, Math.min(style.end, display.length));
    if (start >= end) continue;
    let segmentStart = start;
    for (let i = start; i <= end; i += 1) {
      if (i === end || display[i] === '\n') {
        if (segmentStart < i) addWithoutTokens(segmentStart, i, style.bg, style.fg);
        segmentStart = i + 1;
      }
    }
  }

  return pieces;
}

export interface FoldedStyleDocWithPositions extends FoldedStyleDoc {
  /** display 中每个字符对应的原文下标。 */
  positions: number[];
}

function foldVaultStylesDetailed(text: string): FoldedStyleDocWithPositions {
  if (!text) return { display: '', styles: [], positions: [] };
  if (!text.includes('==') && !/<(?:mark|span)\b/i.test(text)) {
    return {
      display: text,
      styles: [],
      positions: Array.from({ length: text.length }, (_, index) => index),
    };
  }
  const { display, layers, positions } = foldRange(text);
  const styles = normalizeVaultStyles(display, flattenLayers(display, layers));
  return { display, styles, positions };
}

/** 折叠一段含样式标签的文本：去掉 `==` / `<mark>` / `<span>` 标签，返回显示文本与样式区间。 */
export function foldVaultStyles(text: string): FoldedStyleDoc {
  const { display, styles } = foldVaultStylesDetailed(text);
  return { display, styles };
}

/** 还原样式区间为 Markdown/HTML：底色 `==` 或 `<mark>`，字色 `<span>`。 */
export function expandVaultStyles(display: string, styles: FoldedVaultStyle[]): string {
  if (!styles.length || !display.length) return display;
  const normalized = normalizeVaultStyles(display, styles);
  let out = '';
  let cursor = 0;
  for (const style of normalized) {
    if (style.start < cursor) continue;
    out += display.slice(cursor, style.start);
    let content = display.slice(style.start, style.end);
    if (style.fg) content = `<span style="color: ${style.fg};">${content}</span>`;
    if (style.bg === 'eq') content = `==${content}==`;
    else if (style.bg) {
      content = `<mark style="background-color: ${style.bg}; color: ${HIGHLIGHT_INK};">${content}</mark>`;
    }
    out += content;
    cursor = style.end;
  }
  out += display.slice(cursor);
  return out;
}

export interface FoldedVaultContent {
  display: string;
  images: FoldedVaultImage[];
  styles: FoldedVaultStyle[];
}

/** 从完整 Markdown 源折叠出编辑态显示文本：先折叠图片，再折叠颜色样式。 */
export function foldVaultContent(source: string): FoldedVaultContent {
  const foldedImages = foldVaultImages(source);
  const foldedStyles = foldVaultStyles(foldedImages.display);
  return {
    display: foldedStyles.display,
    images: foldedImages.images,
    styles: foldedStyles.styles,
  };
}

/** 从编辑态显示文本还原完整 Markdown 源：先还原颜色样式，再还原图片。 */
export function expandVaultContent(
  display: string,
  images: FoldedVaultImage[],
  styles: FoldedVaultStyle[],
): string {
  return expandVaultImages(expandVaultStyles(display, styles), images);
}

function stylesEqual(a: FoldedVaultStyle[], b: FoldedVaultStyle[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (
      a[i].start !== b[i].start ||
      a[i].end !== b[i].end ||
      a[i].bg !== b[i].bg ||
      a[i].fg !== b[i].fg
    ) {
      return false;
    }
  }
  return true;
}

export { stylesEqual as foldedStylesEqual };

/**
 * 把样式区间映射到一次文本编辑（替换 [rs, re) 为 insLen 个字符）之后的新坐标。
 * 用于输入、删除、粘贴、查找替换等操作，保持已有颜色跟随文字。
 */
export function mapStylesThroughRangeEdit(
  styles: FoldedVaultStyle[],
  nextDisplay: string,
  rs: number,
  re: number,
  insLen: number,
): FoldedVaultStyle[] {
  if (!styles.length) return [];
  const out: FoldedVaultStyle[] = [];
  const insertion = rs === re;
  const delta = insLen - (re - rs);
  for (const style of styles) {
    const s = style.start;
    const e = style.end;
    if (insertion) {
      if (rs <= s) {
        out.push({ ...style, start: s + insLen, end: e + insLen });
      } else if (rs >= e) {
        out.push(style);
      } else {
        // 在样式内部插入：新文字继承样式，后续由规范化按换行/图片占位拆分
        out.push({ ...style, end: e + insLen });
      }
      continue;
    }
    if (re <= s) {
      out.push({ ...style, start: s + delta, end: e + delta });
      continue;
    }
    if (rs >= e) {
      out.push(style);
      continue;
    }
    if (rs <= s && re >= e) {
      // 整个样式区间都被替换：替换文本继承该样式
      if (insLen > 0) out.push({ ...style, start: rs, end: rs + insLen });
      continue;
    }
    if (rs >= s && re <= e) {
      // 编辑完全落在样式内部
      const nextEnd = e + delta;
      if (nextEnd > s) out.push({ ...style, end: nextEnd });
      continue;
    }
    if (rs < s && re < e) {
      // 替换从样式左侧开始并覆盖进样式内部
      const nextStart = rs + insLen;
      const nextEnd = e + delta;
      if (nextStart < nextEnd) out.push({ ...style, start: nextStart, end: nextEnd });
      continue;
    }
    // 替换从样式内部开始并延伸到样式右侧
    if (s < rs) out.push({ ...style, end: rs });
  }
  return normalizeVaultStyles(nextDisplay, out);
}

/** 自动推导一次编辑（旧显示文本 → 新显示文本）后的样式区间。 */
export function mapStylesThroughEdit(
  styles: FoldedVaultStyle[],
  previousDisplay: string,
  nextDisplay: string,
): FoldedVaultStyle[] {
  if (!styles.length) return [];
  if (previousDisplay === nextDisplay) return styles;
  const previousLength = previousDisplay.length;
  const nextLength = nextDisplay.length;
  let prefix = 0;
  const maxPrefix = Math.min(previousLength, nextLength);
  while (prefix < maxPrefix && previousDisplay[prefix] === nextDisplay[prefix]) prefix += 1;
  let suffix = 0;
  const maxSuffix = Math.min(previousLength - prefix, nextLength - prefix);
  while (
    suffix < maxSuffix &&
    previousDisplay[previousLength - 1 - suffix] === nextDisplay[nextLength - 1 - suffix]
  ) {
    suffix += 1;
  }
  return mapStylesThroughRangeEdit(
    styles,
    nextDisplay,
    prefix,
    previousLength - suffix,
    nextLength - prefix - suffix,
  );
}

/** 克隆样式区间（用于历史快照）。 */
export function cloneVaultStyles(styles: FoldedVaultStyle[]): FoldedVaultStyle[] {
  return styles.map((style) => ({ ...style }));
}

/** 在选区 [start, end) 上应用样式操作，返回规范化后的新样式列表。 */
export function applyFoldedStyleEdit(
  display: string,
  styles: FoldedVaultStyle[],
  start: number,
  end: number,
  op: FoldedStyleOp,
): FoldedVaultStyle[] | null {
  const from = Math.max(0, Math.min(start, display.length));
  const to = Math.max(from, Math.min(end, display.length));
  if (from >= to) return null;
  const normalized = normalizeVaultStyles(display, styles);

  const splitAt = (list: FoldedVaultStyle[], pos: number): FoldedVaultStyle[] => {
    const result: FoldedVaultStyle[] = [];
    for (const style of list) {
      if (style.start < pos && style.end > pos) {
        result.push({ ...style, end: pos });
        result.push({ ...style, start: pos });
      } else {
        result.push(style);
      }
    }
    return result;
  };
  const pieces = splitAt(splitAt(normalized, from), to);
  const outside = pieces.filter((style) => style.end <= from || style.start >= to);
  if (op.type === 'clear') {
    return normalizeVaultStyles(display, outside);
  }

  const inside = pieces
    .filter((style) => style.start >= from && style.end <= to)
    .sort((a, b) => a.start - b.start);
  const segments: FoldedVaultStyle[] = [];
  let cursor = from;
  for (const style of inside) {
    if (style.start > cursor) segments.push({ start: cursor, end: style.start });
    segments.push({ ...style });
    cursor = style.end;
  }
  if (cursor < to) segments.push({ start: cursor, end: to });

  for (const segment of segments) {
    if (op.type === 'highlight') segment.bg = 'eq';
    else if (op.type === 'bg') segment.bg = op.color;
    else if (op.type === 'fg') segment.fg = op.color;
  }
  return normalizeVaultStyles(display, [...outside, ...segments]);
}

export interface FoldedSelectionStyleState {
  bg: string | null;
  fg: string | null;
  wrapped: boolean;
}

/** 读取选区上已有的底色 / 字色状态（用于工具条回显与「清除」可用判断）。 */
export function selectionStyleStateFolded(
  styles: FoldedVaultStyle[],
  start: number,
  end: number,
): FoldedSelectionStyleState {
  let bg: string | null = null;
  let fg: string | null = null;
  let wrapped = false;
  for (const style of styles) {
    if (style.end <= start || style.start >= end) continue;
    wrapped = true;
    if (bg === null && style.bg !== undefined) bg = style.bg;
    if (fg === null && style.fg !== undefined) fg = style.fg;
  }
  return { bg, fg, wrapped };
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function escapeAttr(value: string): string {
  return escapeHtml(value).replace(/"/g, '&quot;');
}

/**
 * 渲染编辑态颜色覆盖层：只输出与 textarea 同字体的纯文本与底色/字色 span，
 * 不添加内边距或字重变化，保证光标与文字位置严格对齐。
 */
export function renderStyledLayerHtml(
  display: string,
  styles: FoldedVaultStyle[],
): string {
  if (!display) return '';
  const normalized = normalizeVaultStyles(display, styles);
  if (!normalized.length) return escapeHtml(display);
  let html = '';
  let cursor = 0;
  for (const style of normalized) {
    if (style.start < cursor) continue;
    html += escapeHtml(display.slice(cursor, style.start));
    let content = escapeHtml(display.slice(style.start, style.end));
    if (style.fg) {
      content = `<span class="vault-style-fg" style="color: ${escapeAttr(style.fg)};">${content}</span>`;
    }
    if (style.bg === 'eq') {
      content = `<span class="vault-style-bg" style="background-color: #ffe58f; color: ${HIGHLIGHT_INK};">${content}</span>`;
    } else if (style.bg) {
      content = `<span class="vault-style-bg" style="background-color: ${escapeAttr(style.bg)}; color: ${HIGHLIGHT_INK};">${content}</span>`;
    }
    html += content;
    cursor = style.end;
  }
  html += escapeHtml(display.slice(cursor));
  return html;
}

/**
 * 源码坐标的选区样式状态：先把图片 data URL 屏蔽，再映射到折叠显示文本上读取，
 * 这样在编辑视图里选中已着色文字的子集（如整段红字里的两个字）也能正确识别样式。
 */
export function sourceSelectionStyleState(
  source: string,
  start: number,
  end: number,
): FoldedSelectionStyleState {
  if (start >= end) return { bg: null, fg: null, wrapped: false };
  const { masked } = maskSourceImages(source);
  const { display, styles, positions } = foldVaultStylesDetailed(masked);
  const dStart = countPositionsBefore(positions, start);
  const dEnd = countPositionsBefore(positions, end);
  if (dStart >= dEnd) return { bg: null, fg: null, wrapped: false };
  return selectionStyleStateFolded(styles, dStart, dEnd);
}

export interface SourceStyleEditResult {
  value: string;
  selectionStart: number;
  selectionEnd: number;
}

const RAW_IMAGE_RE = /!\[([^[\]\r\n]*)\]\(([^()\r\n]+)\)(?:\(([^()\r\n]*)\))?/g;
const SOURCE_MASK_CHAR = '\uE000';

function maskSourceImages(source: string): { masked: string; images: string[] } {
  const images: string[] = [];
  let masked = '';
  let last = 0;
  for (const match of source.matchAll(RAW_IMAGE_RE)) {
    const index = match.index ?? 0;
    masked += source.slice(last, index);
    const token = match[0];
    images.push(token);
    masked += SOURCE_MASK_CHAR.repeat(token.length);
    last = index + token.length;
  }
  masked += source.slice(last);
  return { masked, images };
}

function unmaskSourceImages(masked: string, images: string[]): string {
  if (!images.length) return masked;
  let out = '';
  let cursor = 0;
  for (const token of images) {
    const placeholder = SOURCE_MASK_CHAR.repeat(token.length);
    const index = masked.indexOf(placeholder, cursor);
    if (index === -1) {
      // 兜底：按顺序拼接剩余部分，避免极端内容导致图片丢失。
      out += masked.slice(cursor);
      return out;
    }
    out += masked.slice(cursor, index) + token;
    cursor = index + token.length;
  }
  return out + masked.slice(cursor);
}

function countPositionsBefore(positions: number[], rawPos: number): number {
  let lo = 0;
  let hi = positions.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (positions[mid] < rawPos) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/**
 * CodeMirror 编辑器中直接对源码选区应用样式操作：
 * 先把图片占位屏蔽（避免 data URL 里的 `==` 误判），再用折叠样式模型统一处理
 * 嵌套标签、跨行拆分与已有样式替换，最后还原为带标签的 Markdown/HTML 源码。
 */
export function applySourceStyleEdit(
  source: string,
  start: number,
  end: number,
  op: FoldedStyleOp,
): SourceStyleEditResult | null {
  if (start >= end) return null;
  const { masked, images } = maskSourceImages(source);
  const { display, styles, positions } = foldVaultStylesDetailed(masked);
  const dStart = countPositionsBefore(positions, start);
  const dEnd = countPositionsBefore(positions, end);
  if (dStart >= dEnd) return null;

  const nextStyles = applyFoldedStyleEdit(display, styles, dStart, dEnd, op);
  if (!nextStyles || stylesEqual(styles, nextStyles)) return null;

  const nextMasked = expandVaultStyles(display, nextStyles);
  const nextSource = unmaskSourceImages(nextMasked, images);

  // 编辑后的选区仍对应同一段展示文字，按新源码重新映射，避免把标签选进来。
  const nextMap = foldVaultStylesDetailed(nextMasked);
  const selectionStart =
    dStart < nextMap.positions.length ? nextMap.positions[dStart] : nextMasked.length;
  const selectionEnd =
    dEnd > 0 ? Math.min(nextMasked.length, (nextMap.positions[dEnd - 1] ?? 0) + 1) : selectionStart;
  return { value: nextSource, selectionStart, selectionEnd };
}
