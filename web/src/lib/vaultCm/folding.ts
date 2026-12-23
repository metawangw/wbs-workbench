import {
  codeFolding,
  foldEffect,
  foldService,
  foldedRanges,
  unfoldEffect,
} from '@codemirror/language';
import { insertNewlineAndIndent } from '@codemirror/commands';
import type { EditorState, Extension } from '@codemirror/state';
import {
  Decoration,
  EditorView,
  ViewPlugin,
  WidgetType,
  type DecorationSet,
  type ViewUpdate,
} from '@codemirror/view';
import { IMAGE_RE, isInCode } from './livePreview';
import { parseImageAlt } from '../markdownImage';
import {
  openImageAliasEditor,
  type ImageAliasTarget,
} from './widgets';

export interface HeadingFoldInfo {
  level: number;
  /** 标题行（ATX）或标题首行（Setext）的起始位置。 */
  lineFrom: number;
  /** 折叠区间起点：ATX 为标题行末；Setext 为下划线行末。 */
  from: number;
  /** 折叠区间终点：该标题下最后一行内容的行末。 */
  to: number;
}

function escapeRegExp(char: string): string {
  return char.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * 扫描正文中的标题并计算每个标题管辖的折叠区间（到下一个同级或更高级标题为止）。
 * 跳过围栏代码块，行为与阅读视图的标题折叠一致。
 */
export function scanHeadingFolds(state: EditorState): HeadingFoldInfo[] {
  const doc = state.doc;
  const headings: Array<{
    level: number;
    lineNumber: number;
    lineFrom: number;
    lineTo: number;
    endLine: number;
  }> = [];
  let fence: { char: string; len: number } | null = null;
  for (let number = 1; number <= doc.lines; number += 1) {
    const line = doc.line(number);
    const text = line.text;
    if (fence) {
      if (new RegExp(`^[ \\t]*${escapeRegExp(fence.char)}{${fence.len},}[ \\t]*$`).test(text)) {
        fence = null;
      }
      continue;
    }
    const fenceOpen = /^[ \t]*(`{3,}|~{3,})/.exec(text);
    if (fenceOpen) {
      fence = { char: fenceOpen[1][0], len: fenceOpen[1].length };
      continue;
    }
    const atx = /^ {0,3}(#{1,6})(?:[ \t]+|$)/.exec(text);
    if (atx) {
      headings.push({
        level: atx[1].length,
        lineNumber: number,
        lineFrom: line.from,
        lineTo: line.to,
        endLine: number,
      });
      continue;
    }
    // Setext 标题：下划线 `===` / `---` 所在行作为标题的第二行。
    if (
      number > 1 &&
      /^ {0,3}(=+|-+)[ \t]*$/.test(text) &&
      headings[headings.length - 1]?.lineNumber !== number - 1
    ) {
      const prev = doc.line(number - 1);
      if (prev.text.trim()) {
        headings.push({
          level: text.trim().startsWith('=') ? 1 : 2,
          lineNumber: number - 1,
          lineFrom: prev.from,
          lineTo: line.to,
          endLine: number,
        });
      }
    }
  }
  return headings.map((heading, index) => {
    let lastLine = doc.lines;
    for (let next = index + 1; next < headings.length; next += 1) {
      if (headings[next].level <= heading.level) {
        lastLine = headings[next].lineNumber - 1;
        break;
      }
    }
    return {
      level: heading.level,
      lineFrom: heading.lineFrom,
      from: heading.lineTo,
      to: doc.line(Math.max(heading.endLine, lastLine)).to,
    };
  });
}

function isRangeFolded(state: EditorState, from: number, to: number): boolean {
  if (to <= from) return false;
  let found = false;
  foldedRanges(state).between(0, state.doc.length, (foldFrom, foldTo) => {
    if (foldFrom === from && foldTo === to) {
      found = true;
      return false;
    }
    return undefined;
  });
  return found;
}

type FoldKind = 'heading' | 'image';

/** 标题与图片源码共用的折叠箭头按钮；点击切换折叠状态，折叠前若选区在折叠区内先移到行首。 */
function createFoldButton(
  view: EditorView,
  options: {
    kind: FoldKind;
    from: number;
    to: number;
    lineFrom: number;
    folded: boolean;
  },
): HTMLElement {
  const { kind, from, to, lineFrom, folded } = options;
  const button = document.createElement('button');
  button.type = 'button';
  button.className = `vlp-fold-btn vlp-${kind}-fold${folded ? ' is-folded' : ''}`;
  button.setAttribute('aria-expanded', String(!folded));
  const label = kind === 'heading' ? '该标题下的内容' : '图片源码';
  button.setAttribute('aria-label', folded ? `展开${label}` : `折叠${label}`);
  button.title = folded ? '展开' : '折叠';
  const icon = document.createElement('span');
  icon.className = 'vlp-fold-btn-icon';
  icon.setAttribute('aria-hidden', 'true');
  button.appendChild(icon);
  button.addEventListener('mousedown', (event) => {
    event.preventDefault();
    event.stopPropagation();
  });
  button.addEventListener('click', (event) => {
    event.preventDefault();
    event.stopPropagation();
    const state = view.state;
    if (isRangeFolded(state, from, to)) {
      view.dispatch({ effects: unfoldEffect.of({ from, to }) });
    } else {
      const sel = state.selection.main;
      const selectionInside = sel.to >= from && sel.from <= to;
      const effects = foldEffect.of({ from, to });
      if (selectionInside) {
        view.dispatch({
          selection: { anchor: state.doc.lineAt(lineFrom).from },
          effects,
        });
      } else {
        view.dispatch({ effects });
      }
    }
    view.focus();
  });
  return button;
}

class HeadingFoldWidget extends WidgetType {
  constructor(
    readonly from: number,
    readonly to: number,
    readonly lineFrom: number,
    readonly folded: boolean,
  ) {
    super();
  }

  eq(other: HeadingFoldWidget): boolean {
    return (
      other.from === this.from &&
      other.to === this.to &&
      other.lineFrom === this.lineFrom &&
      other.folded === this.folded
    );
  }

  toDOM(view: EditorView): HTMLElement {
    return createFoldButton(view, {
      kind: 'heading',
      from: this.from,
      to: this.to,
      lineFrom: this.lineFrom,
      folded: this.folded,
    });
  }

  ignoreEvent(): boolean {
    return true;
  }
}

class ImageFoldWidget extends WidgetType {
  constructor(
    readonly from: number,
    readonly to: number,
    readonly lineFrom: number,
    readonly folded: boolean,
  ) {
    super();
  }

  eq(other: ImageFoldWidget): boolean {
    return (
      other.from === this.from &&
      other.to === this.to &&
      other.lineFrom === this.lineFrom &&
      other.folded === this.folded
    );
  }

  toDOM(view: EditorView): HTMLElement {
    return createFoldButton(view, {
      kind: 'image',
      from: this.from,
      to: this.to,
      lineFrom: this.lineFrom,
      folded: this.folded,
    });
  }

  ignoreEvent(): boolean {
    return true;
  }
}

function buildHeadingFoldDecorations(view: EditorView): DecorationSet {
  const state = view.state;
  const doc = state.doc;
  const headingLines = new Set<number>();
  // 只为视口内的标题绘制按钮，避免长文档一次性生成过多 widget。
  for (const visible of view.visibleRanges) {
    const from = doc.lineAt(visible.from).number;
    const to = doc.lineAt(visible.to).number;
    for (let number = Math.max(1, from - 1); number <= Math.min(doc.lines, to + 1); number += 1) {
      headingLines.add(number);
    }
  }
  if (!headingLines.size) return Decoration.none;
  const decorations: Array<ReturnType<Decoration['range']>> = [];
  for (const heading of scanHeadingFolds(state)) {
    if (heading.to <= heading.from) continue;
    const line = doc.lineAt(heading.lineFrom);
    if (!headingLines.has(line.number)) continue;
    decorations.push(
      Decoration.widget({
        widget: new HeadingFoldWidget(
          heading.from,
          heading.to,
          heading.lineFrom,
          isRangeFolded(state, heading.from, heading.to),
        ),
        side: -1,
      }).range(heading.lineFrom),
    );
  }
  return Decoration.set(decorations, true);
}

const headingFoldPlugin = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;

    constructor(view: EditorView) {
      this.decorations = buildHeadingFoldDecorations(view);
    }

    update(update: ViewUpdate) {
      const foldChanged = update.transactions.some((tr) =>
        tr.effects.some((effect) => effect.is(foldEffect) || effect.is(unfoldEffect)),
      );
      if (update.docChanged || update.viewportChanged || foldChanged) {
        this.decorations = buildHeadingFoldDecorations(update.view);
      }
    }
  },
  { decorations: (plugin) => plugin.decorations },
);

export interface ImageFoldInfo {
  /** 图片所在行的行首位置。 */
  lineFrom: number;
  /** 折叠区间起点：图片语法起点（`!`）。 */
  from: number;
  /** 折叠区间终点：图片语法末尾（含可选别名括号）。 */
  to: number;
}

/**
 * 扫描源码视图中的图片语法：`![alt](url)(alias)`。
 * 折叠整个图片语法为 `![别名]…`，别名可直接点击修改；跳过代码块内的语法，每行取第一张图片。
 */
export function scanImageFolds(state: EditorState): ImageFoldInfo[] {
  const doc = state.doc;
  const result: ImageFoldInfo[] = [];
  for (let number = 1; number <= doc.lines; number += 1) {
    const line = doc.line(number);
    if (!line.text.includes('![')) continue;
    for (const match of line.text.matchAll(IMAGE_RE)) {
      const mfrom = line.from + (match.index ?? 0);
      if (isInCode(state, mfrom)) continue;
      const mto = mfrom + match[0].length;
      if (mto <= mfrom) continue;
      result.push({ lineFrom: line.from, from: mfrom, to: mto });
      break;
    }
  }
  return result;
}

/** 当前折叠状态中属于图片源码的区间（切换回编辑视图前展开，避免隐藏图片卡片）。 */
export function foldedImageFoldRanges(
  state: EditorState,
): Array<{ from: number; to: number }> {
  const images = scanImageFolds(state);
  if (!images.length) return [];
  const keys = new Set(images.map((info) => `${info.from}:${info.to}`));
  const ranges: Array<{ from: number; to: number }> = [];
  foldedRanges(state).between(0, state.doc.length, (from, to) => {
    if (keys.has(`${from}:${to}`)) ranges.push({ from, to });
  });
  return ranges;
}

function buildImageFoldDecorations(view: EditorView): DecorationSet {
  const state = view.state;
  const doc = state.doc;
  const visibleLines = new Set<number>();
  for (const visible of view.visibleRanges) {
    const from = doc.lineAt(visible.from).number;
    const to = doc.lineAt(visible.to).number;
    for (let number = Math.max(1, from - 1); number <= Math.min(doc.lines, to + 1); number += 1) {
      visibleLines.add(number);
    }
  }
  if (!visibleLines.size) return Decoration.none;
  const decorations: Array<ReturnType<Decoration['range']>> = [];
  for (const info of scanImageFolds(state)) {
    if (!visibleLines.has(doc.lineAt(info.lineFrom).number)) continue;
    decorations.push(
      Decoration.widget({
        widget: new ImageFoldWidget(
          info.from,
          info.to,
          info.lineFrom,
          isRangeFolded(state, info.from, info.to),
        ),
        side: -1,
      }).range(info.lineFrom),
    );
  }
  return Decoration.set(decorations, true);
}

const imageFoldPlugin = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;

    constructor(view: EditorView) {
      this.decorations = buildImageFoldDecorations(view);
    }

    update(update: ViewUpdate) {
      const foldChanged = update.transactions.some((tr) =>
        tr.effects.some((effect) => effect.is(foldEffect) || effect.is(unfoldEffect)),
      );
      if (update.docChanged || update.viewportChanged || foldChanged) {
        this.decorations = buildImageFoldDecorations(update.view);
      }
    }
  },
  { decorations: (plugin) => plugin.decorations },
);

interface FoldPlaceholderValue {
  kind: 'image' | 'heading';
  alias?: string;
}

function imageAtFoldRange(
  state: EditorState,
  range: { from: number; to: number },
): { alt: string; alias: string } | null {
  const line = state.doc.lineAt(range.from);
  for (const match of line.text.matchAll(IMAGE_RE)) {
    const mfrom = line.from + (match.index ?? 0);
    const mto = mfrom + match[0].length;
    if (mfrom !== range.from || mto !== range.to) continue;
    const alt = parseImageAlt(match[1] ?? '').alt || 'image';
    const rawAlias = (match[3] ?? '').trim();
    return { alt, alias: rawAlias || alt };
  }
  return null;
}

function prepareFoldPlaceholder(
  state: EditorState,
  range: { from: number; to: number },
): FoldPlaceholderValue {
  const image = imageAtFoldRange(state, range);
  if (image) return { kind: 'image', alias: image.alias };
  return { kind: 'heading' };
}

function resolveImageAliasAtPos(
  state: EditorState,
  pos: number,
): ImageAliasTarget | null {
  const line = state.doc.lineAt(pos);
  for (const match of line.text.matchAll(IMAGE_RE)) {
    const mfrom = line.from + (match.index ?? 0);
    const mto = mfrom + match[0].length;
    if (pos < mfrom || pos > mto) continue;
    const alt = parseImageAlt(match[1] ?? '').alt || 'image';
    const rawAlias = (match[3] ?? '').trim();
    return { from: mfrom, to: mto, alias: rawAlias || alt, fallback: alt };
  }
  return null;
}

/**
 * 折叠占位符：
 * - 标题折叠保持省略号 `…`；
 * - 图片源码折叠显示 `![别名]…`，别名保留显示并可直接点击就地修改。
 */
function createFoldPlaceholderDOM(
  view: EditorView,
  onclick: (event: Event) => void,
  prepared: FoldPlaceholderValue | null,
): HTMLElement {
  if (!prepared || prepared.kind !== 'image') {
    const element = document.createElement('span');
    element.className = 'cm-foldPlaceholder';
    element.textContent = '…';
    element.setAttribute('aria-label', '展开');
    element.title = '展开';
    element.addEventListener('click', (event) => onclick(event));
    return element;
  }
  const wrap = document.createElement('span');
  wrap.className = 'vlp-image-folded';
  const open = document.createElement('span');
  open.className = 'vlp-image-folded-mark';
  open.textContent = '![';
  open.setAttribute('aria-hidden', 'true');
  const aliasButton = document.createElement('button');
  aliasButton.type = 'button';
  aliasButton.className = 'vlp-image-meta vlp-image-folded-alias';
  aliasButton.textContent = prepared.alias ?? 'image';
  aliasButton.setAttribute('aria-label', `图片别名：${aliasButton.textContent}，点击修改`);
  aliasButton.addEventListener('mousedown', (event) => {
    event.preventDefault();
    event.stopPropagation();
    openImageAliasEditor(
      view,
      aliasButton,
      (node) => {
        try {
          return resolveImageAliasAtPos(view.state, view.posAtDOM(node));
        } catch {
          return null;
        }
      },
      (alias) => {
        prepared.alias = alias;
      },
    );
  });
  const close = document.createElement('span');
  close.className = 'vlp-image-folded-mark';
  close.textContent = ']';
  close.setAttribute('aria-hidden', 'true');
  const ellipsis = document.createElement('span');
  ellipsis.className = 'vlp-image-folded-ellipsis';
  ellipsis.textContent = '…';
  ellipsis.setAttribute('aria-hidden', 'true');
  wrap.append(open, aliasButton, close, ellipsis);
  wrap.addEventListener('click', (event) => {
    if (
      event.target instanceof Element &&
      event.target.closest('.vlp-image-meta, .vlp-image-alias-input')
    ) {
      return;
    }
    onclick(event);
  });
  return wrap;
}

/** 源码视图图片源码折叠：行首显示折叠箭头，折叠后显示 `![别名]…`，别名可直接点击修改。 */
export function imageSourceFoldingExtension(): Extension {
  return [
    foldService.of((state, lineStart) => {
      for (const info of scanImageFolds(state)) {
        if (info.lineFrom === lineStart) return { from: info.from, to: info.to };
      }
      return null;
    }),
    imageFoldPlugin,
  ];
}

/**
 * 折叠标题行内按回车（含 Shift+Enter）时先展开该标题再正常换行。
 * 折叠区间原本从标题行末开始，直接插入换行会让折叠区间被映射到新空行开头，
 * 与重新扫描出的标题区间错位 1 格，箭头与占位符状态随之紊乱。
 * 这里只在光标位于已折叠标题行内时接管，其余位置返回 false 交给后续 keymap。
 */
export function enterInFoldedHeading(view: EditorView): boolean {
  const state = view.state;
  const sel = state.selection.main;
  const heading = scanHeadingFolds(state).find(
    (info) =>
      info.to > info.from &&
      sel.head >= info.lineFrom &&
      sel.head <= info.from &&
      isRangeFolded(state, info.from, info.to),
  );
  if (!heading) return false;
  view.dispatch({ effects: unfoldEffect.of({ from: heading.from, to: heading.to }) });
  return insertNewlineAndIndent(view);
}

/** 标题折叠：源码模式与编辑视图共用，行为参考阅读视图（折叠到下一个同级/高级标题）。 */
export function headingFoldingExtension(): Extension {
  return [
    codeFolding({
      preparePlaceholder: prepareFoldPlaceholder,
      placeholderDOM: createFoldPlaceholderDOM,
    }),
    foldService.of((state, lineStart) => {
      for (const heading of scanHeadingFolds(state)) {
        if (heading.lineFrom === lineStart && heading.to > heading.from) {
          return { from: heading.from, to: heading.to };
        }
      }
      return null;
    }),
    headingFoldPlugin,
  ];
}
