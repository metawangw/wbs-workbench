import { EditorView } from '@codemirror/view';

/**
 * 安全堡垒 Live Preview 编辑器主题：复用工作台现有 CSS 变量与排版（14px / 1.8 行高），
 * 行号 gutter 与旧 textarea 左侧 64px 留白对齐。
 */
export const vaultCmTheme = EditorView.theme({
  '&': {
    flex: '1',
    minWidth: '0',
    minHeight: '0',
    height: '100%',
    display: 'flex',
    flexDirection: 'column',
    backgroundColor: 'var(--surface)',
    // 正文色与阅读视图 .vault-doc.markdown-text 保持一致（#1f2329），不再用全局 --text（#101828）。
    color: '#1f2329',
    fontSize: '14px',
  },
  '&.cm-focused': {
    outline: 'none',
  },
  '.cm-scroller': {
    flex: '1',
    minHeight: '0',
    overflow: 'auto',
    fontFamily:
      "-apple-system, BlinkMacSystemFont, 'PingFang SC', 'Microsoft YaHei', 'Segoe UI', 'Helvetica Neue', Arial, sans-serif",
    lineHeight: '1.8',
  },
  '.cm-content': {
    // 横向留白必须放在 .cm-line：CodeMirror 计算选区矩形只读取行内 padding，
    // 读不到 .cm-content 的横向 padding；放在 content 上会让整行选区向左多选 24px、向右多选 44px。
    padding: '18px 0 28px 0',
    minHeight: '100%',
    caretColor: 'var(--text)',
  },
  '.cm-line': {
    // 统一左右留白，所有行文字起点一致，选区起点才与文字对齐（左边给悬停折叠按钮留位）。
    // 字距与阅读视图 .vault-doc.markdown-text 的 letter-spacing: 0.01em 对齐。
    padding: '0 44px 0 24px',
    letterSpacing: '0.01em',
  },
  '.cm-gutters': {
    backgroundColor: 'transparent',
    border: 'none',
    color: 'var(--text-4)',
    fontSize: '12px',
    // 顶部留白由 CodeMirror 按内容 padding-top 自动加到首个行号上，这里不再重复添加。
    padding: '0 4px 28px 12px',
    minWidth: '54px',
    userSelect: 'none',
  },
  '.cm-lineNumbers .cm-gutterElement': {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'flex-end',
    padding: '0 8px 0 0',
    minWidth: '30px',
    lineHeight: '1.8',
  },
  '.cm-cursor, .cm-dropCursor': {
    borderLeftColor: 'var(--text)',
  },
  '&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection':
    {
      backgroundColor: 'rgba(37, 99, 235, 0.16)',
    },
  // 选区层默认在内容之下（z-index: -1），会被代码块等不透明底色挡住；提到内容之上，半透明选区叠加在底色上仍能透出文字。
  '.cm-selectionLayer': {
    zIndex: '100 !important',
  },
  '.cm-panels': {
    backgroundColor: 'var(--surface-soft)',
    color: 'var(--text)',
  },
  '.cm-panels.cm-panels-top': {
    borderBottom: '1px solid var(--border)',
  },
  '.cm-search': {
    fontFamily: 'inherit',
    fontSize: '13px',
    padding: '6px 10px',
  },
  '.cm-search input, .cm-search button, .cm-search label': {
    fontFamily: 'inherit',
    fontSize: '12px',
  },
  '.cm-textfield': {
    border: '1px solid var(--border)',
    borderRadius: '6px',
    padding: '2px 8px',
    backgroundColor: 'var(--surface)',
    color: 'var(--text)',
  },
  '.cm-button': {
    border: '1px solid var(--border)',
    borderRadius: '6px',
    padding: '2px 8px',
    backgroundImage: 'none',
    backgroundColor: 'var(--surface)',
    color: 'var(--text-2)',
  },
  '.cm-placeholder': {
    color: 'var(--text-4)',
    fontStyle: 'normal',
  },
});
