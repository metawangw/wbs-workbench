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
import { HighlightStyle, syntaxHighlighting } from '@codemirror/language';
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

/**
 * 基础扩展：行号、历史、Markdown（GFM：表格 / 任务清单 / 删除线）、换行、搜索与快捷键。
 * onSave 由组件注入（Ctrl+S 保存草稿）。
 */
export function buildVaultBaseExtensions(options: {
  onSave: () => void;
  onSearch: () => boolean;
}): Extension[] {
  return [
    lineNumbers(),
    blockWidgetLineNumbers,
    drawSelection(),
    dropCursor(),
    history(),
    EditorView.lineWrapping,
    markdown({ base: markdownLanguage }),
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
    placeholder('在这里写 Markdown 内容，保存时会加密写入 .md 文件'),
    livePreviewCompartment.of(livePreviewExt),
    headingFoldingExtension(),
    // 折叠标题行内按回车先展开，避免折叠区间被映射到新空行后与标题错位。
    // 必须用 Prec.highest：markdown() 内置的 markdownKeymap 以 Prec.high 绑定了 Enter
    //（insertNewlineContinueMarkup），普通 keymap 优先级会被它抢先，导致这里收不到回车。
    Prec.highest(
      keymap.of([{ key: 'Enter', run: enterInFoldedHeading, shift: enterInFoldedHeading }]),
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
