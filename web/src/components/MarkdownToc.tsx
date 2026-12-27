import { useEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent } from 'react';
import { MenuFoldOutlined, MenuUnfoldOutlined } from '@ant-design/icons';
import {
  flattenTocTree,
  type MdTocHeading,
  type MdTocNode,
} from '../lib/markdownToc';

const TOC_OPEN_KEY = 'wbs.markdown.tocOpen';
const TOC_WIDTH_KEY = 'wbs.markdown.tocWidth';
const TOC_WIDTH_DEFAULT = 252;
const TOC_WIDTH_MIN = 180;
const TOC_WIDTH_MAX = 420;

function clampWidth(value: number): number {
  if (!Number.isFinite(value)) return TOC_WIDTH_DEFAULT;
  return Math.max(TOC_WIDTH_MIN, Math.min(TOC_WIDTH_MAX, Math.round(value)));
}

function readOpen(): boolean {
  try {
    return window.localStorage.getItem(TOC_OPEN_KEY) !== '0';
  } catch {
    return true;
  }
}

function readWidth(): number {
  try {
    const raw = Number(window.localStorage.getItem(TOC_WIDTH_KEY));
    return raw ? clampWidth(raw) : TOC_WIDTH_DEFAULT;
  } catch {
    return TOC_WIDTH_DEFAULT;
  }
}

interface Props {
  /** 当前页签标识：切换页签时清空折叠状态。 */
  tabKey: string;
  tree: MdTocNode[];
  activeId: string | null;
  onSelect: (heading: MdTocHeading) => void;
}

/**
 * Markdown 页目录（与安全堡垒目录同一套外观）：
 * 左侧可收起面板，支持层级缩进、同级折叠、展开 / 折叠全部、拖拽调宽。
 */
export default function MarkdownToc({ tabKey, tree, activeId, onSelect }: Props) {
  const [open, setOpen] = useState(readOpen);
  const [width, setWidth] = useState(readWidth);
  const [resizing, setResizing] = useState(false);
  const [folded, setFolded] = useState<Set<string>>(() => new Set());
  const resizeRef = useRef<{ startX: number; startWidth: number } | null>(null);
  const listRef = useRef<HTMLElement>(null);

  useEffect(() => {
    setFolded(new Set());
  }, [tabKey]);

  useEffect(() => {
    try {
      window.localStorage.setItem(TOC_WIDTH_KEY, String(width));
    } catch {
      /* ignore */
    }
  }, [width]);

  useEffect(() => {
    if (!resizing) return;
    const onMove = (event: MouseEvent) => {
      const drag = resizeRef.current;
      if (!drag) return;
      setWidth(clampWidth(drag.startWidth + event.clientX - drag.startX));
    };
    const onUp = () => {
      resizeRef.current = null;
      setResizing(false);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  }, [resizing]);

  const visibleNodes = useMemo(() => flattenTocTree(tree, folded), [tree, folded]);
  const allNodes = useMemo(() => flattenTocTree(tree, new Set()), [tree]);

  // 当前章节变化时把对应目录项滚进可视区。
  useEffect(() => {
    if (!open || !activeId) return;
    const node = listRef.current?.querySelector<HTMLElement>(
      `[data-toc-id="${activeId}"]`,
    );
    node?.scrollIntoView({ block: 'nearest' });
  }, [activeId, open, folded]);

  const toggleOpen = () => {
    setOpen((previous) => {
      const next = !previous;
      try {
        window.localStorage.setItem(TOC_OPEN_KEY, next ? '1' : '0');
      } catch {
        /* ignore */
      }
      return next;
    });
  };

  const toggleFold = (pathKey: string) => {
    setFolded((previous) => {
      const next = new Set(previous);
      if (next.has(pathKey)) next.delete(pathKey);
      else next.add(pathKey);
      return next;
    });
  };

  const expandAll = () => setFolded(new Set());
  const collapseAll = () => {
    setFolded(new Set(allNodes.filter((node) => node.hasChildren).map((node) => node.pathKey)));
  };

  const startResize = (event: ReactMouseEvent<HTMLDivElement>) => {
    event.preventDefault();
    resizeRef.current = { startX: event.clientX, startWidth: width };
    setResizing(true);
  };

  const resetWidth = () => {
    setWidth(TOC_WIDTH_DEFAULT);
    resizeRef.current = null;
  };

  return (
    <aside
      className={`vault-toc md-toc${open ? ' is-open' : ''}${resizing ? ' is-resizing' : ''}`}
      style={open ? { width } : undefined}
      aria-label="文档目录"
    >
      {open ? (
        <div className="vault-toc-panel">
          <div className="vault-toc-head">
            <span className="vault-toc-head-title">目录</span>
            <span className="vault-toc-head-right">
              <span className="vault-toc-tools">
                <button
                  type="button"
                  className="vault-toc-tool-btn"
                  onClick={expandAll}
                  aria-label="展开全部章节"
                  title="展开全部"
                >
                  <svg
                    viewBox="0 0 16 16"
                    width="13"
                    height="13"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.5"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    <polyline points="3 4 8 8 13 4" />
                    <polyline points="3 9 8 13 13 9" />
                  </svg>
                </button>
                <button
                  type="button"
                  className="vault-toc-tool-btn"
                  onClick={collapseAll}
                  aria-label="折叠全部章节"
                  title="折叠全部"
                >
                  <svg
                    viewBox="0 0 16 16"
                    width="13"
                    height="13"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.5"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    <polyline points="3 12 8 8 13 12" />
                    <polyline points="3 7 8 3 13 7" />
                  </svg>
                </button>
              </span>
              <button
                type="button"
                className="vault-toc-collapse"
                onClick={toggleOpen}
                aria-label="收起目录"
                title="收起目录"
              >
                <MenuFoldOutlined />
              </button>
            </span>
          </div>
          {visibleNodes.length ? (
            <nav ref={listRef} className="vault-toc-list">
              {visibleNodes.map((node) => {
                const item = node.item;
                const isActive = activeId === item.id;
                const isFolded = node.hasChildren && folded.has(node.pathKey);
                return (
                  <button
                    key={item.id}
                    type="button"
                    data-toc-id={item.id}
                    className={[
                      'vault-toc-item',
                      isActive ? 'is-active' : '',
                      isFolded ? 'is-folded' : '',
                    ]
                      .filter(Boolean)
                      .join(' ')}
                    style={{ paddingLeft: 16 + node.depth * 14 }}
                    title={
                      node.hasChildren
                        ? `${item.text}（点击当前章节可折叠 / 展开）`
                        : item.text
                    }
                    onClick={() => {
                      if (node.hasChildren && isActive) toggleFold(node.pathKey);
                      else onSelect(item);
                    }}
                  >
                    {Array.from({ length: node.depth }, (_, index) => (
                      <span
                        key={index}
                        className="vault-toc-guide"
                        style={{ left: 15 + index * 14 }}
                      />
                    ))}
                    <span className="vault-toc-item-label">{item.text}</span>
                  </button>
                );
              })}
            </nav>
          ) : (
            <div className="vault-toc-empty">暂无目录</div>
          )}
        </div>
      ) : (
        <button
          type="button"
          className="vault-toc-rail"
          onClick={toggleOpen}
          aria-label="展开目录"
          title="展开目录"
        >
          <MenuUnfoldOutlined />
          <span>目录</span>
        </button>
      )}
      {open ? (
        <div
          className="vault-toc-resizer"
          role="separator"
          aria-orientation="vertical"
          aria-label="调整目录宽度"
          title="拖动调整目录宽度，双击恢复默认"
          onMouseDown={startResize}
          onDoubleClick={resetWidth}
        />
      ) : null}
    </aside>
  );
}
