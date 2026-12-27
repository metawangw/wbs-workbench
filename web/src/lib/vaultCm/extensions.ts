import {
  defaultKeymap,
  history,
  historyKeymap,
  redo,
  redoDepth,
  undo,
  undoDepth,
} from '@codemirror/commands';
import { markdown, markdownKeymap, markdownLanguage } from '@codemirror/lang-markdown';
import { HighlightStyle, syntaxHighlighting, syntaxTree } from '@codemirror/language';
import { openSearchPanel, search, searchKeymap } from '@codemirror/search';
import { Compartment, EditorState, Prec, type Extension } from '@codemirror/state';
import {
  EditorView,
  drawSelection,
  dropCursor,
  keymap,
  lineNumbers,
  placeholder,
} from '@codemirror/view';
import { tags } from '@lezer/highlight';
import { livePreviewExtension } from './livePreview';
import { vaultCodeHighlight, vaultCodeLanguage } from './codeHighlight';
import { enterInFoldedHeading, headingFoldingExtension, imageSourceFoldingExtension } from './folding';
import { vaultCmTheme } from './theme';
import { blockWidgetLineNumbers } from './widgets';

/** Live Preview 与源码视图切换用 Compartment。 */
export const livePreviewCompartment = new Compartment();

const sharedHighlight = [
  { tag: tags.heading, fontWeight: '700' },
  { tag: tags.emphasis, fontStyle: 'italic' },
  { tag: tags.strong, fontWeight: '700' },
  { tag: tags.strikethrough, textDecoration: 'line-through' },
  { tag: tags.monospace, fontFamily: 'var(--font-mono)' },
  { tag: tags.quote, color: 'var(--text-3)' },
  { tag: tags.processingInstruction, color: 'var(--text-4)' },
  ...vaultCodeHighlight,
];

/** 源码视图保留 Markdown 链接蓝色。 */
const vaultSourceHighlight = HighlightStyle.define([
  ...sharedHighlight,
  { tag: tags.link, color: 'var(--primary)' },
  { tag: tags.url, color: 'var(--primary)' },
]);

/**
 * Live Preview 不再用 tags.link 上色：Lezer 会把没有目标的 `[方括号]` 也解析成
 * Link 节点，若按 tag 着色会像阅读视图那样把它显示成蓝色；真链接已由 .vlp-link
 * 装饰标记着色，这里省掉 tag 颜色即可让无目标方括号保持正文色。
 */
const vaultLiveHighlight = HighlightStyle.define(sharedHighlight);

export const livePreviewExt: Extension = [syntaxHighlighting(vaultLiveHighlight), livePreviewExtension];
/** 源码视图：纯 Markdown 源码，不渲染图片与行内样式；标题与图片源码支持折叠。 */
export const sourceModeExt: Extension = [
  syntaxHighlighting(vaultSourceHighlight),
  imageSourceFoldingExtension(),
];

/** 水平空白（不含换行）：退格/删除命中这些字符时严格只删这 1 个字符。 */
const HORIZONTAL_SPACE_RE = /^[ \t\u00A0\u1680\u2000-\u200A\u202F\u205F\u3000]$/;

/**
 * 删除光标旁的空白字符时保证“只删 1 个字符”。
 * CodeMirror 默认的 deleteCharBackward/Forward 按字素簇（grapheme cluster）删除：
 * 若空白前/后的字符被 Unicode 连接控制符（如 U+200D）或组合记号并入同一簇，
 * 一次退格会把前一个可见字符（例如「电 」里的「电」）连同空白一起删掉。
 * 这里对空白字符直接按单个 UTF-16 单元删除，不参与簇合并。
 * 行首缩进（按缩进单位删）和块标记后的分隔空格（整级删引用/列表/标题标记）仍交给默认命令处理。
 */
const deleteSpaceOneChar = (forward: boolean) => (view: EditorView): boolean => {
  const { state } = view;
  const range = state.selection.main;
  if (!range.empty || state.readOnly) return false;
  const pos = range.from;
  const from = forward ? pos : pos - 1;
  const to = forward ? pos + 1 : pos;
  if (from < 0 || to > state.doc.length) return false;
  if (!HORIZONTAL_SPACE_RE.test(state.sliceDoc(from, to))) return false;
  if (!forward) {
    const line = state.doc.lineAt(pos);
    // 光标前只有缩进：留给默认命令按缩进单位删除
    if (!/\S/.test(state.sliceDoc(line.from, from))) return false;
    // 紧跟块标记（`> `、`- `、`1. `、`## `、`[ ] `）的分隔空格：留给 markdownKeymap 整级删除标记
    const prevNode = syntaxTree(state).resolveInner(from - 1, 1);
    if (/Mark$/.test(prevNode.name) || prevNode.name === 'TaskMarker') return false;
  }
  view.dispatch({
    changes: { from, to, insert: '' },
    selection: { anchor: forward ? pos : pos - 1 },
    userEvent: forward ? 'delete.forward' : 'delete.backward',
    scrollIntoView: true,
  });
  return true;
};

/**
 * 基础扩展：行号、历史、Markdown（GFM：表格 / 任务清单 / 删除线）、换行、搜索与快捷键。
 * onSave 由组件注入（Ctrl+S 保存草稿）。
 */
export function buildVaultBaseExtensions(options: {
  onSave: () => void;
  onSearch: () => boolean;
  placeholder?: string;
}): Extension[] {
  return [
    lineNumbers(),
    blockWidgetLineNumbers,
    drawSelection(),
    dropCursor(),
    history(),
    EditorView.lineWrapping,
    markdown({ base: markdownLanguage, codeLanguages: (info) => vaultCodeLanguage(info) }),
    search({ top: true }),
    EditorState.phrases.of({
      Find: '查找',
      Replace: '替换为',
      all: '全部',
      'by word': '全字匹配',
      close: '关闭',
      'match case': '区分大小写',
      next: '下一个',
      previous: '上一个',
      regexp: '正则',
      replace: '替换',
      'replace all': '全部替换',
      'current match': '当前匹配',
      'Go to line': '跳转到行',
      'go to line': '跳转到行',
      go: '跳转',
    }),
    placeholder(options.placeholder ?? '在这里写 Markdown 内容，保存时会加密写入 .md 文件'),
    livePreviewCompartment.of(livePreviewExt),
    headingFoldingExtension(),
    // 折叠标题行内按回车先展开，避免折叠区间被映射到新空行后与标题错位。
    // 必须用 Prec.highest：markdown() 内置的 markdownKeymap 以 Prec.high 绑定了 Enter
    //（insertNewlineContinueMarkup），普通 keymap 优先级会被它抢先，导致这里收不到回车。
    Prec.highest(
      keymap.of([
        { key: 'Enter', run: enterInFoldedHeading, shift: enterInFoldedHeading },
        { key: 'Backspace', run: deleteSpaceOneChar(false) },
        { key: 'Delete', run: deleteSpaceOneChar(true) },
      ]),
    ),
    vaultCmTheme,
    keymap.of([
      {
        key: 'Mod-s',
        preventDefault: true,
        run: () => {
          options.onSave();
          return true;
        },
      },
      {
        key: 'Mod-h',
        preventDefault: true,
        run: () => options.onSearch(),
      },
      ...searchKeymap,
      ...markdownKeymap,
      ...historyKeymap,
      ...defaultKeymap,
    ]),
  ];
}

export { redo, redoDepth, undo, undoDepth, openSearchPanel };
