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
    color: 'var(--text)',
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
    // 左侧 24px 留白：容纳标题行悬停时出现的折叠按钮，避免落入行号 gutter 下方被遮挡。
    padding: '18px 44px 28px 24px',
    minHeight: '100%',
    caretColor: 'var(--text)',
  },
  '.cm-line': {
    padding: '0',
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
