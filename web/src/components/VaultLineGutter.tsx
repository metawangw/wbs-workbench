import type { CSSProperties } from 'react';

export interface GutterLine {
  key: string | number;
  line: number;
  /** 相对文档内容区顶部的像素位置。 */
  top: number;
}

/**
 * 安全堡垒编辑态左侧行号栏：
 * 默认悬停显示；点击后固定显示，再点击恢复自动隐藏（状态由父组件持久化）。
 * 阅读（渲染）态不显示行号，仅保留标题折叠层级。
 */
export default function VaultLineGutter({
  lines,
  pinned,
  onToggle,
  scrollTop = 0,
  kind = 'reading',
}: {
  lines: GutterLine[];
  pinned: boolean;
  onToggle: () => void;
  /** 编辑态随 textarea 滚动偏移行号。 */
  scrollTop?: number;
  kind?: 'reading' | 'editing';
}) {
  const trackStyle: CSSProperties = {
    transform: `translateY(${-scrollTop}px)`,
  };
  return (
    <div
      className={`vault-line-gutter vault-line-gutter-${kind}${pinned ? ' is-pinned' : ''}`}
      role="button"
      tabIndex={-1}
      aria-label={pinned ? '行号已固定，点击切换为悬停显示' : '悬停显示行号，点击固定显示'}
      aria-pressed={pinned}
      title={pinned ? '点击切换为悬停显示行号' : '点击固定显示行号（当前悬停显示）'}
      onClick={(event) => {
        event.preventDefault();
        event.stopPropagation();
        onToggle();
      }}
      onMouseDown={(event) => event.preventDefault()}
    >
      <div className="vault-line-gutter-track" style={trackStyle}>
        {lines.map((item) => (
          <span
            key={item.key}
            className="vault-gutter-num"
            style={{ top: `${item.top}px` }}
          >
            {item.line}
          </span>
        ))}
      </div>
    </div>
  );
}
