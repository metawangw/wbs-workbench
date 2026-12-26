import { syntaxTree } from '@codemirror/language';
import { StateField, type EditorState, type Extension, type Range, type Text } from '@codemirror/state';
import {
  Decoration,
  EditorView,
  ViewPlugin,
  type DecorationSet,
  type ViewUpdate,
} from '@codemirror/view';
import type { SyntaxNode } from '@lezer/common';
import { parseImageAlt } from '../markdownImage';
import {
  BulletWidget,
  HrWidget,
  ImageWidget,
  MermaidWidget,
  TableWidget,
  TaskWidget,
} from './widgets';

interface PendingDeco {
  from: number;
  to: number;
  value: Decoration;
}

export const IMAGE_RE = /!\[([^[\]\r\n]*)\]\(([^()\r\n]+)\)(?:\(([^()\r\n]*)\))?/g;
// 与阅读视图 markdownHighlight.ts 的 HIGHLIGHT_RE 保持同一匹配规则：开闭标记内侧不能紧贴空白或 =，不跨行。
const HIGHLIGHT_RE = /==(?=[^\s=])([^\n]*?[^\s=])==(?!==)/g;
const MARK_TAG_RE = /<mark\b([^>]*)>([^\n]*?)<\/mark>/gi;
const SPAN_TAG_RE = /<span\b([^>]*)>([^\n]*?)<\/span>/gi;

/** 选区是否触碰（含边界）指定区间：触碰时显示 Markdown 源码，离开后恢复渲染。 */
function selectionTouches(state: EditorState, from: number, to: number): boolean {
  for (const range of state.selection.ranges) {
    if (range.from <= to && range.to >= from) return true;
  }
  return false;
}

export function isInCode(state: EditorState, pos: number): boolean {
  let node: SyntaxNode | null = syntaxTree(state).resolveInner(pos, 1);
  while (node) {
    if (node.name === 'InlineCode' || node.name === 'FencedCode' || node.name === 'CodeBlock') {
      return true;
    }
    node = node.parent;
  }
  return false;
}

function extractTagColor(attrs: string): { color?: string; background?: string } {
  const styleMatch = attrs.match(/style\s*=\s*(?:"([^"]*)"|'([^']*)')/i);
  const style = (styleMatch?.[1] ?? styleMatch?.[2] ?? '').replace(/[<>]/g, '');
  const color = style.match(/(?:^|;)\s*color\s*:\s*([^;]+)/i)?.[1]?.trim();
  const background =
    style.match(/(?:^|;)\s*background(?:-color)?\s*:\s*([^;]+)/i)?.[1]?.trim() ?? undefined;
  return { color: color || undefined, background };
}

/** 图片卡片装饰缓存：按 doc 与语法树引用失效，避免每次选区/焦点变化都重扫全文档 base64。 */
interface ImageDecoCache {
  doc: Text | null;
  tree: unknown;
  decos: DecorationSet;
}

/** 全文档扫描图片语法，生成卡片替换装饰（编辑视图下图片始终以卡片呈现）。 */
function buildImageCardDecorations(state: EditorState): DecorationSet {
  const doc = state.doc;
  const list: Array<Range<Decoration>> = [];
  for (const match of doc.toString().matchAll(IMAGE_RE)) {
    const mfrom = match.index ?? 0;
    const mto = mfrom + match[0].length;
    if (isInCode(state, mfrom)) continue;
    const parsed = parseImageAlt(match[1] ?? '');
    const rawAlias = (match[3] ?? '').trim();
    const alias = rawAlias || parsed.alt || 'image';
    list.push(
      Decoration.replace({
        widget: new ImageWidget(
          match[2] ?? '',
          parsed.alt || 'image',
          alias,
          parsed.width,
          mfrom,
          mto,
        ),
      }).range(mfrom, mto),
    );
  }
  return list.length ? Decoration.set(list, true) : Decoration.none;
}

function buildDecorations(view: EditorView, imageCache: ImageDecoCache): DecorationSet {
  const state = view.state;
  const doc = state.doc;
  const pending: PendingDeco[] = [];
  const replaces: Array<[number, number]> = [];

  const covered = (from: number, to: number) =>
    replaces.some(([start, end]) => from < end && to > start);

  const addReplace = (from: number, to: number, deco: Decoration): boolean => {
    if (from < 0 || to > doc.length || from >= to) return false;
    if (covered(from, to)) return false;
    replaces.push([from, to]);
    pending.push({ from, to, value: deco });
    return true;
  };

  const addMark = (from: number, to: number, deco: Decoration): void => {
    if (from < to) pending.push({ from, to, value: deco });
  };

  const addLine = (pos: number, cls: string): void => {
    const line = doc.lineAt(pos);
    pending.push({ from: line.from, to: line.from, value: Decoration.line({ class: cls }) });
  };

  /** 代码块卡片统一装饰：首行/末行各加标记，供 CSS 画圆角与上下边框；围栏标记行不进入卡片。 */
  const addCodeCardLines = (firstLn: number, lastLn: number): void => {
    if (lastLn < firstLn) return;
    for (let ln = firstLn; ln <= lastLn; ln += 1) {
      let cls = 'vlp-code-line';
      if (ln === firstLn) cls += ' vlp-code-first';
      if (ln === lastLn) cls += ' vlp-code-last';
      addLine(doc.line(ln).from, cls);
    }
  };

  const sel = (from: number, to: number) => selectionTouches(state, from, to);
  const tree = syntaxTree(state);
  const visited = new Set<number>();

  // 图片卡片必须全文档一次性替换，不能只装饰 visibleRanges：
  // 源码视图里超长 base64 行折行占上万像素，若视口外的图片行留作源码，
  // CodeMirror 的高度图就会按源码折行高度累计整篇文档，切回编辑视图后
  // 往下翻时高度逐行收缩，滚到底部便露出一大段空白。
  // 语法树后台解析完成后也要失效重建：图片是否位于代码块内依赖完整语法树。
  if (imageCache.doc !== doc || imageCache.tree !== tree) {
    imageCache.doc = doc;
    imageCache.tree = tree;
    imageCache.decos = buildImageCardDecorations(state);
  }
  imageCache.decos.between(0, doc.length, (from, to, value) => {
    addReplace(from, to, value);
  });

  for (const visible of view.visibleRanges) {
    const from = doc.lineAt(visible.from).from;
    const to = doc.lineAt(visible.to).to;
    if (visited.has(from)) continue;
    visited.add(from);

    tree.iterate({
      from,
      to,
      enter(node) {
        const name = node.name;
        const n = node.node;

        // ---- 标题 ----
        if (/^ATXHeading[1-6]$/.test(name)) {
          const level = Number(name.slice(-1));
          const first = doc.lineAt(node.from);
          const last = doc.lineAt(Math.max(node.from, node.to - 1));
          for (let ln = first.number; ln <= last.number; ln += 1) {
            addLine(doc.line(ln).from, `vlp-h${level}`);
          }
          if (!sel(first.from, last.to)) {
            for (const mark of n.getChildren('HeaderMark')) {
              let end = mark.to;
              if (doc.sliceString(end, end + 1) === ' ') end += 1;
              addReplace(mark.from, end, Decoration.replace({}));
            }
          }
          return;
        }
        if (/^SetextHeading[12]$/.test(name)) {
          const level = Number(name.slice(-1));
          const first = doc.lineAt(node.from);
          const last = doc.lineAt(Math.max(node.from, node.to - 1));
          for (let ln = first.number; ln < last.number; ln += 1) {
            addLine(doc.line(ln).from, `vlp-h${level}`);
          }
          if (!sel(first.from, last.to)) {
            for (const mark of n.getChildren('HeaderMark')) {
              addReplace(mark.from, mark.to, Decoration.replace({}));
            }
          }
          return false;
        }

        // ---- 引用 ----
        if (name === 'Blockquote') {
          // 嵌套引用由外层统一装饰，避免重复加类/误标首末行
          if (n.parent?.name !== 'Blockquote') {
            const first = doc.lineAt(node.from);
            const last = doc.lineAt(Math.max(node.from, node.to - 1));
            for (let ln = first.number; ln <= last.number; ln += 1) {
              let cls = 'vlp-quote';
              if (ln === first.number) cls += ' vlp-quote-first';
              if (ln === last.number) cls += ' vlp-quote-last';
              addLine(doc.line(ln).from, cls);
            }
          }
          return;
        }
        if (name === 'QuoteMark') {
          const line = doc.lineAt(node.from);
          if (!sel(line.from, line.to)) {
            // 连 `>` 后面那一个分隔空格一起隐藏：该空格属于引用语法（阅读视图解析时同样被吃掉），
            // 隐藏后引用文字起点与阅读视图一致，内容里输入的空格才按原样显示（所见即所得）。
            let end = node.to;
            if (end < line.to) {
              const next = doc.sliceString(end, end + 1);
              if (next === ' ' || next === '\t') end += 1;
            }
            addReplace(node.from, end, Decoration.replace({}));
          }
          return false;
        }

        // ---- 列表与任务 ----
        if (name === 'ListItem') {
          addLine(node.from, 'vlp-li');
          return;
        }
        if (name === 'ListMark') {
          const symbol = doc.sliceString(node.from, node.to);
          const line = doc.lineAt(node.from);
          // 任务清单在阅读视图里没有列表符号（li list-style: none），这里同样隐藏，只保留复选框。
          if (n.parent?.getChild('Task')) {
            addReplace(node.from, node.to, Decoration.replace({}));
            return false;
          }
          if (/^[-*+]$/.test(symbol) && !sel(line.from, line.to)) {
            addReplace(
              node.from,
              node.to,
              Decoration.replace({ widget: new BulletWidget(symbol, node.from) }),
            );
          } else {
            addMark(node.from, node.to, Decoration.mark({ class: 'vlp-list-mark' }));
          }
          return false;
        }
        if (name === 'Task') {
          addLine(node.from, 'vlp-task-line');
          return;
        }
        if (name === 'TaskMarker') {
          const text = doc.sliceString(node.from, node.to);
          addReplace(
            node.from,
            node.to,
            Decoration.replace({ widget: new TaskWidget(node.from, node.to, /\[[xX]\]/.test(text)) }),
          );
          return false;
        }

        // ---- 行内强调 ----
        if (name === 'Emphasis' || name === 'StrongEmphasis' || name === 'Strikethrough') {
          if (sel(node.from, node.to)) return;
          const markName = name === 'Strikethrough' ? 'StrikethroughMark' : 'EmphasisMark';
          const marks = n.getChildren(markName);
          const contentFrom = marks.length ? marks[0].to : node.from;
          const contentTo = marks.length ? marks[marks.length - 1].from : node.to;
          const cls =
            name === 'Emphasis' ? 'vlp-em' : name === 'StrongEmphasis' ? 'vlp-strong' : 'vlp-strike';
          addMark(contentFrom, contentTo, Decoration.mark({ class: cls }));
          return;
        }
        if (name === 'EmphasisMark' || name === 'StrikethroughMark') {
          let parent: SyntaxNode | null = n.parent;
          let inside = false;
          let active = false;
          while (parent) {
            if (
              parent.name === 'Emphasis' ||
              parent.name === 'StrongEmphasis' ||
              parent.name === 'Strikethrough'
            ) {
              inside = true;
              active = sel(parent.from, parent.to);
              break;
            }
            if (parent.name === 'Paragraph' || parent.name === 'Document') break;
            parent = parent.parent;
          }
          if (inside && !active) {
            addReplace(node.from, node.to, Decoration.replace({}));
          }
          return false;
        }

        // ---- 行内代码 ----
        if (name === 'InlineCode') {
          if (sel(node.from, node.to)) return false;
          const marks = n.getChildren('CodeMark');
          const contentFrom = marks.length ? marks[0].to : node.from;
          const contentTo = marks.length ? marks[marks.length - 1].from : node.to;
          addMark(contentFrom, contentTo, Decoration.mark({ class: 'vlp-inline-code' }));
          for (const mark of marks) addReplace(mark.from, mark.to, Decoration.replace({}));
          return false;
        }

        // ---- 链接（图片由正则单独处理） ----
        if (name === 'Image') return false;
        if (name === 'Link') {
          // Lezer 会把任意 [方括号] 解析成没有目标的 Link（只有 LinkMark），
          // 阅读视图里它只是普通文本；只有带 URL 或引用标签的才是真链接。
          if (!n.getChild('URL') && !n.getChild('LinkLabel')) return false;
          const active = sel(node.from, node.to);
          if (!active) {
            const marks = n.getChildren('LinkMark');
            if (marks.length >= 2) {
              addMark(marks[0].to, marks[1].from, Decoration.mark({ class: 'vlp-link' }));
            }
            for (const mark of marks) addReplace(mark.from, mark.to, Decoration.replace({}));
            for (const url of n.getChildren('URL')) {
              addReplace(url.from, url.to, Decoration.replace({}));
            }
            for (const title of n.getChildren('LinkTitle')) {
              addReplace(title.from, title.to, Decoration.replace({}));
            }
          }
          return;
        }

        // ---- 围栏代码块（Mermaid 整块渲染由 block 状态字段处理） ----
        if (name === 'FencedCode') {
          const first = doc.lineAt(node.from);
          const last = doc.lineAt(Math.max(node.from, node.to - 1));
          const active = sel(first.from, last.to);
          const info = n.getChild('CodeInfo');
          const lang = info ? doc.sliceString(info.from, info.to).trim().split(/\s+/)[0].toLowerCase() : '';
          // 围栏行（``` 所在行）留在卡片外：未选中时围栏被替换成空行，正好充当卡片上下的留白；
          // 选中时围栏以源码形式显示在卡片外，不与代码内容混在一个底色里。
          // 未闭合的围栏没有结束行，最后一行是正文，不能排除。
          const bodyFirst = first.number + 1;
          const lastLineText = doc.sliceString(last.from, last.to).trimStart();
          const hasClosingFence =
            last.number > first.number && /^(`{3,}|~{3,})/.test(lastLineText);
          const bodyLast = hasClosingFence ? last.number - 1 : last.number;
          if (lang === 'mermaid') {
            if (active) addCodeCardLines(bodyFirst, bodyLast);
            return false;
          }
          addCodeCardLines(bodyFirst, bodyLast);
          if (!active) {
            for (const mark of n.getChildren('CodeMark')) {
              addReplace(mark.from, mark.to, Decoration.replace({}));
            }
            if (info) addReplace(info.from, info.to, Decoration.replace({}));
          }
          return false;
        }

        // ---- 缩进代码块（4 空格）：与围栏代码块共用同一套卡片外观 ----
        if (name === 'CodeBlock') {
          const first = doc.lineAt(node.from);
          const last = doc.lineAt(Math.max(node.from, node.to - 1));
          addCodeCardLines(first.number, last.number);
          return false;
        }

        // ---- 分割线 / 表格：整块渲染由 block 状态字段处理，这里只跳过子节点 ----
        if (name === 'HorizontalRule' || name === 'Table') {
          return false;
        }

        return;
      },
    });

    // ---- 自定义语法：==高亮==、<mark> / <span style>（图片卡片已在上方全文档处理） ----
    // 与其他行内语法一致：光标/选区碰触节点（含单击产生的折叠光标）即展开源码，移出后恢复渲染。
    const slice = doc.sliceString(from, to);

    for (const match of slice.matchAll(HIGHLIGHT_RE)) {
      const mfrom = from + (match.index ?? 0);
      const mto = mfrom + match[0].length;
      if (isInCode(state, mfrom) || selectionTouches(state, mfrom, mto)) {
        continue;
      }
      addMark(mfrom + 2, mto - 2, Decoration.mark({ class: 'vlp-hl' }));
      addReplace(mfrom, mfrom + 2, Decoration.replace({}));
      addReplace(mto - 2, mto, Decoration.replace({}));
    }

    for (const match of slice.matchAll(MARK_TAG_RE)) {
      const mfrom = from + (match.index ?? 0);
      const mto = mfrom + match[0].length;
      const openEnd = mfrom + match[0].indexOf('>') + 1;
      const closeStart = mto - '</mark>'.length;
      if (openEnd >= closeStart) continue;
      if (isInCode(state, mfrom) || selectionTouches(state, mfrom, mto)) {
        continue;
      }
      const { color: tagColor, background } = extractTagColor(match[1] ?? '');
      // 与阅读视图一致：默认黄底 + 深墨字（.vlp-hl），style 里的颜色覆盖默认值。
      const styles = [`background-color: ${background ?? '#ffe58f'}`];
      if (tagColor) styles.push(`color: ${tagColor}`);
      addMark(
        openEnd,
        closeStart,
        Decoration.mark({
          class: 'vlp-hl',
          attributes: { style: `${styles.join('; ')};` },
        }),
      );
      addReplace(mfrom, openEnd, Decoration.replace({}));
      addReplace(closeStart, mto, Decoration.replace({}));
    }

    for (const match of slice.matchAll(SPAN_TAG_RE)) {
      const mfrom = from + (match.index ?? 0);
      const mto = mfrom + match[0].length;
      const attrs = match[1] ?? '';
      const { color, background } = extractTagColor(attrs);
      if (!color && !background) continue;
      const openEnd = mfrom + match[0].indexOf('>') + 1;
      const closeStart = mto - '</span>'.length;
      if (openEnd >= closeStart) continue;
      if (isInCode(state, mfrom) || selectionTouches(state, mfrom, mto)) {
        continue;
      }
      const styles: string[] = [];
      if (color) styles.push(`color: ${color}`);
      if (background) styles.push(`background-color: ${background}`);
      addMark(
        openEnd,
        closeStart,
        Decoration.mark({
          class: 'vlp-span-style',
          attributes: { style: `${styles.join('; ')};` },
        }),
      );
      addReplace(mfrom, openEnd, Decoration.replace({}));
      addReplace(closeStart, mto, Decoration.replace({}));
    }
  }

  if (!pending.length) return Decoration.none;
  const ranges = pending.map((item) => item.value.range(item.from, item.to));
  return Decoration.set(ranges, true);
}

/** 整块元素（表格 / Mermaid / 分割线）必须用 StateField 提供 block 装饰。 */
const blockDecorationField = StateField.define<DecorationSet>({
  create(state) {
    return buildBlockDecorations(state);
  },
  update(value, tr) {
    // 后台解析完成会以 Language.setState 效果提交事务；语法树更新后表格/Mermaid/分割线需重建。
    if (
      tr.docChanged ||
      tr.selection ||
      (tr.effects.length > 0 && syntaxTree(tr.state) !== syntaxTree(tr.startState))
    ) {
      return buildBlockDecorations(tr.state);
    }
    return value;
  },
  provide: (field) => EditorView.decorations.from(field),
});

function buildBlockDecorations(state: EditorState): DecorationSet {
  const doc = state.doc;
  const list: PendingDeco[] = [];
  const add = (from: number, to: number, value: Decoration) => {
    if (from < to) list.push({ from, to, value });
  };
  const tree = syntaxTree(state);
  tree.iterate({
    enter(node) {
      const name = node.name;
      const n = node.node;
      if (name === 'Table') {
        const first = doc.lineAt(node.from);
        const last = doc.lineAt(Math.max(node.from, node.to - 1));
        if (!selectionTouches(state, first.from, last.to)) {
          const text = doc.sliceString(first.from, last.to);
          add(
            first.from,
            last.to,
            Decoration.replace({ widget: new TableWidget(first.from, text), block: true }),
          );
        }
        return false;
      }
      if (name === 'HorizontalRule') {
        const line = doc.lineAt(node.from);
        if (!selectionTouches(state, line.from, line.to)) {
          add(
            line.from,
            line.to,
            Decoration.replace({ widget: new HrWidget(line.from), block: true }),
          );
        }
        return false;
      }
      if (name === 'FencedCode') {
        const first = doc.lineAt(node.from);
        const last = doc.lineAt(Math.max(node.from, node.to - 1));
        const info = n.getChild('CodeInfo');
        const lang = info ? doc.sliceString(info.from, info.to).trim().split(/\s+/)[0].toLowerCase() : '';
        if (
          lang === 'mermaid' &&
          last.number > first.number + 1 &&
          !selectionTouches(state, first.from, last.to)
        ) {
          const codeFrom = doc.line(first.number + 1).from;
          const codeTo = doc.line(last.number - 1).to;
          const code = doc.sliceString(codeFrom, codeTo);
          add(
            first.from,
            last.to,
            Decoration.replace({ widget: new MermaidWidget(first.from, code), block: true }),
          );
        }
        return false;
      }
      return;
    },
  });
  if (!list.length) return Decoration.none;
  return Decoration.set(
    list.map((item) => item.value.range(item.from, item.to)),
    true,
  );
}

const inlinePreviewPlugin = ViewPlugin.fromClass(

  class {
    decorations: DecorationSet;
    private imageCache: ImageDecoCache = { doc: null, tree: null, decos: Decoration.none };

    constructor(view: EditorView) {
      this.decorations = buildDecorations(view, this.imageCache);
    }

    update(update: ViewUpdate) {
      if (
        update.docChanged ||
        update.viewportChanged ||
        update.selectionSet ||
        update.focusChanged ||
        // 大文档从深层位置进入编辑时，首次构建可能早于语法树解析到该区域；
        // 后台解析完成后语法树变化，需要重建装饰，否则围栏与行内样式会保持源码态。
        syntaxTree(update.state) !== syntaxTree(update.startState)
      ) {
        this.decorations = buildDecorations(update.view, this.imageCache);
      }
    }
  },
  { decorations: (plugin) => plugin.decorations },
);

/** 编辑视图图片原子区间：光标跳过图片、退格/删除不会误删被隐藏的图片源码片段。 */
function buildImageAtomicRanges(view: EditorView): DecorationSet {
  const state = view.state;
  const doc = state.doc;
  const ranges: Array<Range<Decoration>> = [];
  const seen = new Set<number>();
  for (const visible of view.visibleRanges) {
    const from = doc.lineAt(visible.from).from;
    const to = doc.lineAt(visible.to).to;
    if (seen.has(from)) continue;
    seen.add(from);
    const slice = doc.sliceString(from, to);
    for (const match of slice.matchAll(IMAGE_RE)) {
      const mfrom = from + (match.index ?? 0);
      const mto = mfrom + match[0].length;
      if (mfrom < from || mto > to) continue;
      if (isInCode(state, mfrom)) continue;
      ranges.push(Decoration.replace({}).range(mfrom, mto));
    }
  }
  return ranges.length ? Decoration.set(ranges, true) : Decoration.none;
}

const imageAtomicPlugin = ViewPlugin.fromClass(
  class {
    ranges: DecorationSet;

    constructor(view: EditorView) {
      this.ranges = buildImageAtomicRanges(view);
    }

    update(update: ViewUpdate) {
      if (update.docChanged || update.viewportChanged) {
        this.ranges = buildImageAtomicRanges(update.view);
      }
    }
  },
);

const imageAtomicRanges = EditorView.atomicRanges.of(
  (view) => view.plugin(imageAtomicPlugin)?.ranges ?? Decoration.none,
);

export const livePreviewExtension: Extension = [
  blockDecorationField,
  inlinePreviewPlugin,
  imageAtomicPlugin,
  imageAtomicRanges,
];
