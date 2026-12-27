import { useEffect, useMemo, useRef, useState } from 'react';
import type {
  DragEvent,
  KeyboardEvent as ReactKeyboardEvent,
  MouseEvent as ReactMouseEvent,
} from 'react';
import { App as AntApp, Button, Modal } from 'antd';
import { CloseOutlined, FolderOpenOutlined, PlusOutlined } from '@ant-design/icons';
import { stripMarkdownExtension } from '../lib/markdownFiles';
import {
  headingsFromMarkdown,
  type MdTocHeading,
  type MdTocNode,
} from '../lib/markdownToc';
import { useStore, type MarkdownOpenSummary } from '../store';
import MarkdownCmEditor from './MarkdownCmEditor';
import MarkdownReading, { type ReadingScrollTarget } from './MarkdownReading';
import MarkdownToc from './MarkdownToc';

const EMPTY_TOC: { headings: MdTocHeading[]; tree: MdTocNode[] } = {
  headings: [],
  tree: [],
};

/** 页签拖拽使用的私有 MIME，避免浏览器把拖动识别为文本拖拽并弹出「搜索文本」提示。 */
const TAB_DRAG_MIME = 'application/x-wbs-markdown-tab';

function splitSummary(summary: MarkdownOpenSummary): { opened: number; skippedText: string } {
  const opened = summary.added + summary.activated;
  const skipped = summary.skipped;
  if (!skipped.length) return { opened, skippedText: '' };
  const detail = skipped
    .slice(0, 3)
    .map((item) => (item.name ? `${item.name}（${item.reason}）` : item.reason))
    .join('、');
  const more = skipped.length > 3 ? ` 等 ${skipped.length} 个` : '';
  return { opened, skippedText: `${detail}${more}` };
}

export default function MarkdownPage() {
  const tabs = useStore((state) => state.markdownTabs);
  const activeId = useStore((state) => state.markdownActiveId);
  const closeRequestId = useStore((state) => state.markdownCloseRequestId);
  const limitLineWidth = useStore((state) => state.markdownLimitLineWidth);
  const openMarkdownPicker = useStore((state) => state.openMarkdownPicker);
  const importMarkdownFiles = useStore((state) => state.importMarkdownFiles);
  const closeMarkdownTab = useStore((state) => state.closeMarkdownTab);
  const requestMarkdownCloseTab = useStore((state) => state.requestMarkdownCloseTab);
  const cancelMarkdownCloseRequest = useStore((state) => state.cancelMarkdownCloseRequest);
  const setMarkdownActive = useStore((state) => state.setMarkdownActive);
  const reorderMarkdownTabs = useStore((state) => state.reorderMarkdownTabs);
  const saveMarkdownTab = useStore((state) => state.saveMarkdownTab);
  const hydrateMarkdownSession = useStore((state) => state.hydrateMarkdownSession);
  const { message } = AntApp.useApp();

  const activeTab = tabs.find((tab) => tab.id === activeId) ?? tabs[0] ?? null;
  const pendingCloseTab = closeRequestId
    ? tabs.find((tab) => tab.id === closeRequestId) ?? null
    : null;

  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [tabDrop, setTabDrop] = useState<{
    id: string;
    position: 'before' | 'after';
  } | null>(null);
  const [fileDragActive, setFileDragActive] = useState(false);
  const dragHideTimerRef = useRef<number | null>(null);
  const tabElsRef = useRef<Map<string, HTMLDivElement>>(new Map());
  const [closeBusy, setCloseBusy] = useState(false);

  // 目录：阅读态来自渲染后的标题（dom 中分配锚点），编辑态来自源文本（带行号）。
  const [readingToc, setReadingToc] = useState<{
    tabId: string;
    headings: MdTocHeading[];
    tree: MdTocNode[];
  }>({ tabId: '', headings: [], tree: [] });
  const [activeTocId, setActiveTocId] = useState<string | null>(null);
  // 编辑态的目录从源文本实时切分（带行号，点击可跳到编辑器对应行）；阅读态用渲染后的标题，不必解析源码。
  const sourceToc = useMemo(
    () =>
      activeTab?.editing ? headingsFromMarkdown(activeTab.content ?? '') : EMPTY_TOC,
    [activeTab?.editing, activeTab?.content],
  );
  const [scrollTarget, setScrollTarget] = useState<ReadingScrollTarget | null>(null);
  const [editorJump, setEditorJump] = useState<{ line: number; tick: number } | null>(
    null,
  );
  const scrollTickRef = useRef(0);
  const jumpTickRef = useRef(0);
  const tocPinUntilRef = useRef(0);

  const toc = activeTab?.editing
    ? sourceToc
    : readingToc.tabId === activeTab?.id
      ? { headings: readingToc.headings, tree: readingToc.tree }
      : EMPTY_TOC;

  useEffect(() => {
    setActiveTocId(null);
  }, [activeTab?.id]);

  useEffect(() => {
    void hydrateMarkdownSession();
  }, [hydrateMarkdownSession]);

  useEffect(
    () => () => {
      if (dragHideTimerRef.current !== null) {
        window.clearTimeout(dragHideTimerRef.current);
      }
    },
    [],
  );

  // 当前页签切换后把它滚动到可视范围内（页签很多时）。
  useEffect(() => {
    if (!activeId) return;
    const node = tabElsRef.current.get(activeId);
    node?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [activeId]);

  const reportSummary = (summary: MarkdownOpenSummary) => {
    const { opened, skippedText } = splitSummary(summary);
    if (!skippedText) return;
    if (opened > 0) message.warning(`已打开 ${opened} 份文档，跳过：${skippedText}`);
    else message.error(`无法打开：${skippedText}`);
  };

  const handleOpenFiles = async () => {
    try {
      const summary = await openMarkdownPicker();
      if (summary) reportSummary(summary);
    } catch (error) {
      message.error(error instanceof Error ? error.message : '打开文件失败');
    }
  };

  const handleImportFiles = async (files: File[]) => {
    if (!files.length) return;
    try {
      const summary = await importMarkdownFiles(files);
      reportSummary(summary);
    } catch (error) {
      message.error(error instanceof Error ? error.message : '打开文件失败');
    }
  };

  const hasDraggedFiles = (event: DragEvent<HTMLElement>): boolean => {
    const types = event.dataTransfer?.types;
    if (!types) return false;
    return Array.from(types).includes('Files');
  };

  // 文件拖入整页：捕获阶段拦截，避免拖到编辑器时被 CodeMirror 当成文本插入。
  const cancelDragHide = () => {
    if (dragHideTimerRef.current !== null) {
      window.clearTimeout(dragHideTimerRef.current);
      dragHideTimerRef.current = null;
    }
  };

  const handleDragEnter = (event: DragEvent<HTMLDivElement>) => {
    if (!hasDraggedFiles(event)) return;
    event.preventDefault();
    event.stopPropagation();
    cancelDragHide();
    setFileDragActive(true);
  };

  const handleDragOverCapture = (event: DragEvent<HTMLDivElement>) => {
    if (!hasDraggedFiles(event)) return;
    event.preventDefault();
    event.stopPropagation();
    cancelDragHide();
    event.dataTransfer.dropEffect = 'copy';
    setFileDragActive(true);
  };

  const handleDragLeave = (event: DragEvent<HTMLDivElement>) => {
    if (!hasDraggedFiles(event)) return;
    event.preventDefault();
    event.stopPropagation();
    // 子元素间的 dragleave/dragenter 很频繁：延迟收起，期间若仍在页面内拖动会由 dragover 取消。
    cancelDragHide();
    dragHideTimerRef.current = window.setTimeout(() => {
      dragHideTimerRef.current = null;
      setFileDragActive(false);
    }, 120);
  };

  const handleDrop = (event: DragEvent<HTMLDivElement>) => {
    if (!hasDraggedFiles(event)) return;
    event.preventDefault();
    event.stopPropagation();
    cancelDragHide();
    setFileDragActive(false);
    const files = Array.from(event.dataTransfer?.files ?? []);
    void handleImportFiles(files);
  };

  const resetTabDrag = () => {
    setDraggingId(null);
    setTabDrop(null);
  };

  const handleTabDragStart = (event: DragEvent<HTMLDivElement>, tabId: string) => {
    if ((event.target as Element | null)?.closest?.('.md-tab-close')) {
      event.preventDefault();
      return;
    }
    setDraggingId(tabId);
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData(TAB_DRAG_MIME, tabId);
  };

  const handleTabDragOver = (event: DragEvent<HTMLDivElement>, tabId: string) => {
    if (!draggingId || draggingId === tabId) return;
    event.preventDefault();
    event.stopPropagation();
    event.dataTransfer.dropEffect = 'move';
    const rect = event.currentTarget.getBoundingClientRect();
    const position: 'before' | 'after' =
      event.clientX < rect.left + rect.width / 2 ? 'before' : 'after';
    setTabDrop((previous) =>
      previous?.id === tabId && previous.position === position
        ? previous
        : { id: tabId, position },
    );
  };

  const handleTabDrop = (event: DragEvent<HTMLDivElement>, tabId: string) => {
    if (!draggingId) return;
    event.preventDefault();
    event.stopPropagation();
    const sourceId = draggingId || event.dataTransfer.getData(TAB_DRAG_MIME);
    const rect = event.currentTarget.getBoundingClientRect();
    const position: 'before' | 'after' =
      event.clientX < rect.left + rect.width / 2 ? 'before' : 'after';
    resetTabDrag();
    if (sourceId && sourceId !== tabId) {
      reorderMarkdownTabs(sourceId, tabId, position);
    }
  };

  const handleTabKeyDown = (
    event: ReactKeyboardEvent<HTMLDivElement>,
    tabId: string,
  ) => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      setMarkdownActive(tabId);
      return;
    }
    if (event.key === 'Delete' || event.key === 'Backspace') {
      event.preventDefault();
      requestMarkdownCloseTab(tabId);
    }
  };

  const handleTabMouseDown = (
    event: ReactMouseEvent<HTMLDivElement>,
    tabId: string,
  ) => {
    if (event.button !== 1) return;
    event.preventDefault();
    requestMarkdownCloseTab(tabId);
  };

  const confirmSaveAndClose = async () => {
    if (!pendingCloseTab || closeBusy) return;
    setCloseBusy(true);
    try {
      const saved = await saveMarkdownTab(pendingCloseTab.id);
      if (saved) closeMarkdownTab(pendingCloseTab.id);
    } catch (error) {
      message.error(error instanceof Error ? error.message : '保存失败');
    } finally {
      setCloseBusy(false);
    }
  };

  const handleReadingHeadings = (headings: MdTocHeading[], tree: MdTocNode[]) => {
    if (!activeTab) return;
    setReadingToc({ tabId: activeTab.id, headings, tree });
  };

  const handleReadingActive = (id: string | null) => {
    // 目录点击后的平滑滚动期间保持所点章节高亮，避免高亮沿途跳动。
    if (performance.now() < tocPinUntilRef.current) return;
    setActiveTocId((previous) => (previous === id ? previous : id));
  };

  const handleEditorActiveLine = (line: number) => {
    const items = sourceToc.headings;
    if (!items.length) return;
    let current = items[0].id;
    for (const item of items) {
      if ((item.line ?? 0) <= line) current = item.id;
      else break;
    }
    setActiveTocId((previous) => (previous === current ? previous : current));
  };

  const handleTocSelect = (item: MdTocHeading) => {
    if (!activeTab) return;
    setActiveTocId(item.id);
    if (activeTab.editing) {
      jumpTickRef.current += 1;
      setEditorJump({ line: item.line ?? 0, tick: jumpTickRef.current });
      return;
    }
    tocPinUntilRef.current = performance.now() + 700;
    scrollTickRef.current += 1;
    setScrollTarget({ id: item.id, tick: scrollTickRef.current });
  };

  const pageClass = `md-page${limitLineWidth ? '' : ' md-lines-wide'}`;

  return (
    <div
      className={pageClass}
      onDragEnterCapture={handleDragEnter}
      onDragOverCapture={handleDragOverCapture}
      onDragLeaveCapture={handleDragLeave}
      onDropCapture={handleDrop}
    >
      <section className="md-shell">
        {tabs.length > 0 ? (
          <>
            <div className="md-tabbar" role="presentation">
              <div
                className="md-tabs"
                role="tablist"
                aria-label="打开的 Markdown 文档"
                onWheel={(event) => {
                  const el = event.currentTarget;
                  if (el.scrollWidth <= el.clientWidth) return;
                  if (Math.abs(event.deltaY) > Math.abs(event.deltaX)) {
                    el.scrollLeft += event.deltaY;
                  }
                }}
              >
                {tabs.map((tab) => {
                  const name = stripMarkdownExtension(tab.fileName) || tab.fileName;
                  const active = tab.id === activeTab?.id;
                  const dirty = tab.content !== tab.savedContent;
                  const dragging = draggingId === tab.id;
                  const dropClass =
                    tabDrop?.id === tab.id ? ` md-tab-drop-${tabDrop.position}` : '';
                  return (
                    <div
                      key={tab.id}
                      ref={(node) => {
                        if (node) tabElsRef.current.set(tab.id, node);
                        else tabElsRef.current.delete(tab.id);
                      }}
                      role="tab"
                      aria-selected={active}
                      aria-controls="md-doc-panel"
                      tabIndex={active ? 0 : -1}
                      className={`md-tab${active ? ' is-active' : ''}${
                        dirty ? ' is-dirty' : ''
                      }${dragging ? ' is-dragging' : ''}${dropClass}`}
                      title={`${tab.fileName}${dirty ? ' · 未保存' : ''}`}
                      draggable
                      onClick={() => setMarkdownActive(tab.id)}
                      onKeyDown={(event) => handleTabKeyDown(event, tab.id)}
                      onMouseDown={(event) => handleTabMouseDown(event, tab.id)}
                      onAuxClick={(event) => {
                        if (event.button === 1) event.preventDefault();
                      }}
                      onDragStart={(event) => handleTabDragStart(event, tab.id)}
                      onDragOver={(event) => handleTabDragOver(event, tab.id)}
                      onDragLeave={(event) => {
                        if (event.currentTarget.contains(event.relatedTarget as Node | null)) {
                          return;
                        }
                        setTabDrop((previous) =>
                          previous?.id === tab.id ? null : previous,
                        );
                      }}
                      onDrop={(event) => handleTabDrop(event, tab.id)}
                      onDragEnd={resetTabDrag}
                    >
                      <span className="md-tab-name">{name}</span>
                      <span className="md-tab-action">
                        <span className="md-tab-dot" aria-hidden="true" />
                        <button
                          type="button"
                          className="md-tab-close"
                          draggable={false}
                          aria-label={`关闭 ${name}`}
                          title="关闭"
                          onMouseDown={(event) => event.stopPropagation()}
                          onClick={(event) => {
                            event.stopPropagation();
                            requestMarkdownCloseTab(tab.id);
                          }}
                        >
                          <CloseOutlined />
                        </button>
                      </span>
                    </div>
                  );
                })}
              </div>
              <button
                type="button"
                className="md-tab-add"
                aria-label="打开文件"
                title="打开文件"
                onClick={() => void handleOpenFiles()}
              >
                <PlusOutlined />
              </button>
            </div>

            <div
              className="md-content"
              id="md-doc-panel"
              role="tabpanel"
              aria-label={activeTab ? activeTab.fileName : 'Markdown 文档'}
            >
              {activeTab ? (
                <>
                  <MarkdownToc
                    tabKey={activeTab.id}
                    tree={toc.tree}
                    activeId={activeTocId}
                    onSelect={handleTocSelect}
                  />
                  <div className="md-stage">
                    {activeTab.editing ? null : (
                      <MarkdownReading
                        key={activeTab.id}
                        content={activeTab.content || '（空）'}
                        onHeadingsChange={handleReadingHeadings}
                        onActiveHeading={handleReadingActive}
                        scrollTarget={scrollTarget}
                      />
                    )}
                    {/* 编辑器常驻挂载（非编辑态隐藏）：切换页签 / 阅读视图时保留各页签独立的撤销栈与滚动位置。 */}
                    <div className="md-editor-pane" hidden={!activeTab.editing}>
                      <MarkdownCmEditor
                        jumpRequest={editorJump}
                        onActiveLineChange={handleEditorActiveLine}
                      />
                    </div>
                  </div>
                </>
              ) : null}
            </div>
          </>
        ) : (
          <div className="md-empty">
            <h2 className="md-empty-title">打开一份 Markdown 文档</h2>
            <p className="md-empty-desc">
              把 <code>.md</code> 文件拖到这里，或从本机选择
            </p>
            <Button
              className="md-empty-btn"
              type="primary"
              icon={<FolderOpenOutlined />}
              onClick={() => void handleOpenFiles()}
            >
              打开文件
            </Button>
          </div>
        )}
      </section>

      {fileDragActive ? (
        <div className="md-drop-veil" aria-hidden="true">
          <div className="md-drop-veil-inner">
            <FolderOpenOutlined />
            <span>松开以打开 Markdown 文件</span>
          </div>
        </div>
      ) : null}

      {pendingCloseTab ? (
        <Modal
          open
          title="保存修改？"
          onCancel={() => {
            if (!closeBusy) cancelMarkdownCloseRequest();
          }}
          footer={[
            <Button
              key="discard"
              danger
              disabled={closeBusy}
              onClick={() => closeMarkdownTab(pendingCloseTab.id)}
            >
              不保存
            </Button>,
            <Button
              key="cancel"
              disabled={closeBusy}
              onClick={() => cancelMarkdownCloseRequest()}
            >
              取消
            </Button>,
            <Button
              key="save"
              type="primary"
              loading={closeBusy}
              onClick={() => void confirmSaveAndClose()}
            >
              保存
            </Button>,
          ]}
        >
          <p className="md-close-msg">
            「{stripMarkdownExtension(pendingCloseTab.fileName) || pendingCloseTab.fileName}
            」有未保存的修改。关闭前要保存吗？
          </p>
        </Modal>
      ) : null}

    </div>
  );
}
