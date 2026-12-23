import { useEffect, useMemo, useRef, useState } from 'react';
import { App as AntApp, Button, Checkbox, Input, Modal } from 'antd';
import type { TextAreaRef } from 'antd/es/input/TextArea';
import {
  DeleteOutlined,
  EditOutlined,
  HolderOutlined,
  InfoCircleOutlined,
  PlusOutlined,
} from '@ant-design/icons';
import {
  DEFAULT_DETAIL_PAGES,
  MAX_DETAIL_PAGES,
  MAX_DETAIL_TITLE_LENGTH,
  PROJECT_PAGE_TEMPLATES,
  buildTaskRefIndex,
  detailPageDefaultTitle,
  isLockedProjectStatus,
  lookupTaskRef,
  type DetailPage,
} from '@wbs/shared';
import { useStore, type DetailPageInput } from '../store';
import MarkdownText, { type EmbedResolver, type ImageResolver } from './MarkdownText';
import TaskRefPicker from './TaskRefPicker';
import { taskRefCardHtml } from '../lib/taskRef';

/** 默认子项（简介 / 里程碑 / 风险 / 成本 / 相关方 / 变更）带固定 id，自定义子项为 p_xxx。 */
function isDefaultPage(id: string): boolean {
  return detailPageDefaultTitle(id) !== '';
}

/**
 * 项目「详情」：一页查看全部子项。
 *
 * - 顶部一行纯文字页签：「总览」+ 各子项；子项可在「管理子项」中增删、排序。
 * - 总览（可在「管理子项」第一行关闭显示）：只读聚合展示全部子项。
 * - 某个子项页签：就地编辑该子项的 Markdown（里程碑支持插入任务引用）。
 * - 页签行右侧的「编辑 / 管理子项」仅在鼠标悬停时出现，点击后隐藏直至再次悬停。
 */
export default function DetailView() {
  const project = useStore((state) => state.project);
  const detailTab = useStore((state) => state.detailTab);
  const setDetailTab = useStore((state) => state.setDetailTab);
  const saveProjectPage = useStore((state) => state.saveProjectPage);
  const saveDetailPages = useStore((state) => state.saveDetailPages);
  const jumpToTask = useStore((state) => state.jumpToTask);
  const { message, modal } = AntApp.useApp();

  const detailPages = useMemo<DetailPage[]>(
    () => project?.detailPages ?? [],
    [project?.detailPages],
  );
  const pagesKey = useMemo(
    () => detailPages.map((page) => page.id).join('|'),
    [detailPages],
  );
  const pagesRef = useRef(detailPages);
  pagesRef.current = detailPages;

  const locked = isLockedProjectStatus(project?.status);
  const showOverview = project?.showDetailOverview !== false;
  const activeTab =
    detailTab === 'overview'
      ? showOverview
        ? 'overview'
        : detailPages[0]?.id ?? 'overview'
      : detailTab;
  const activePage = detailPages.find((page) => page.id === activeTab) ?? null;
  const activeId = activePage?.id ?? '';

  // ---- 子项编辑状态 ----
  const [editingId, setEditingId] = useState('');
  const [draft, setDraft] = useState('');
  const [saving, setSaving] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const textareaRef = useRef<TextAreaRef>(null);
  const caretRef = useRef<number | null>(null);
  const editing = editingId !== '' && editingId === activeId;

  // ---- 页签行悬停按钮：点击后隐藏，直到鼠标离开再重新悬停 ----
  const [hoverActionsHidden, setHoverActionsHidden] = useState(false);

  // ---- 管理子项弹窗 ----
  const [manageOpen, setManageOpen] = useState(false);

  // 总览被隐藏后不再停留在总览页签；当前子项被删除后回到总览（或第一个子项）。
  useEffect(() => {
    if (!showOverview && detailTab === 'overview') {
      if (detailPages[0]) setDetailTab(detailPages[0].id);
      return;
    }
    if (activeTab !== 'overview' && !detailPages.some((page) => page.id === activeTab)) {
      setDetailTab(showOverview ? 'overview' : detailPages[0]?.id ?? 'overview');
    }
  }, [showOverview, activeTab, pagesKey, detailPages, detailTab, setDetailTab]);

  // 切换项目 / 页签时退出编辑态，避免把上一页的草稿带到新页面。
  useEffect(() => {
    setEditingId('');
    setDraft('');
    setPickerOpen(false);
    caretRef.current = null;
  }, [project?.id, activeTab]);

  const resolveImage = useMemo<ImageResolver | undefined>(() => {
    if (!project) return undefined;
    const baseUrl = `/api/projects/${encodeURIComponent(project.id)}/images/`;
    return (raw: string) => {
      const match = /^([^|]+)(?:\|(\d+))?$/.exec(raw.trim());
      if (!match) return null;
      const file = match[1].trim();
      if (!file) return null;
      return {
        src: `${baseUrl}${encodeURIComponent(file)}`,
        width: match[2] ? Number(match[2]) : undefined,
      };
    };
  }, [project?.id]);

  const refIndex = useMemo(() => buildTaskRefIndex(project?.roots ?? []), [project?.roots]);

  const resolveTask = useMemo<EmbedResolver | undefined>(() => {
    if (!project) return undefined;
    return (raw) => {
      const hit = lookupTaskRef(refIndex, raw);
      return hit ? taskRefCardHtml(hit.task, hit.code) : null;
    };
  }, [project?.id, refIndex]);

  if (!project) return null;

  const stored = activeId ? project.pages?.[activeId] ?? '' : '';
  const template = (PROJECT_PAGE_TEMPLATES as Record<string, string>)[activeId] ?? '';
  const hasTemplate = template.trim().length > 0;
  const onTemplate =
    editing && hasTemplate && !stored.trim() && draft.trim() === template.trim();

  const selectTab = (id: string) => {
    if (editing) {
      setEditingId('');
      setDraft('');
    }
    setDetailTab(id);
  };

  // ---- 子项编辑 ----
  const startEdit = () => {
    if (!activePage) return;
    if (locked) {
      message.info('项目已归档或终止，仅可修改项目信息');
      return;
    }
    setDraft(stored.trim() ? stored : template);
    caretRef.current = null;
    setEditingId(activePage.id);
  };

  const cancelEdit = () => {
    setEditingId('');
    setDraft('');
    caretRef.current = null;
  };

  const submit = async () => {
    if (!activePage || locked || saving) return;
    setSaving(true);
    try {
      const untouched =
        hasTemplate && !stored.trim() && draft.trim() === template.trim();
      await saveProjectPage(activePage.id, untouched ? '' : draft);
      setEditingId('');
      if (untouched) {
        message.info('没有改动示例内容，这一项按空内容处理');
      }
    } catch (error) {
      message.error(error instanceof Error ? error.message : '保存失败');
    } finally {
      setSaving(false);
    }
  };

  const insertRefs = (codes: string[]) => {
    setPickerOpen(false);
    if (codes.length === 0) return;
    const current = editing ? draft : stored;
    const caret = caretRef.current;
    const at0 = caret === null ? current.length : Math.min(caret, current.length);
    const lineStart = current.lastIndexOf('\n', Math.max(at0 - 1, 0)) + 1;
    const lineBreak = current.indexOf('\n', at0);
    const lineEnd = lineBreak === -1 ? current.length : lineBreak;
    const atRowEnd =
      at0 === lineEnd && current.slice(lineStart, lineEnd).trimStart().startsWith('|');
    const at = atRowEnd && current[at0 - 1] === '|' ? at0 - 1 : at0;
    const token = codes.map((code) => `![[${code}]]`).join(' ');
    const before = current.slice(0, at);
    const after = current.slice(at);
    const pad = before && !/\s$/.test(before) ? ' ' : '';
    const inserted = `${pad}${token}`;
    const cursor = at + inserted.length;
    setDraft(`${before}${inserted}${after}`);
    requestAnimationFrame(() => {
      const node = textareaRef.current?.resizableTextArea?.textArea;
      if (!node) return;
      node.focus();
      node.setSelectionRange(cursor, cursor);
      caretRef.current = cursor;
    });
    message.success(`已插入 ${codes.length} 个任务引用`);
  };

  // ---- 管理子项 ----
  const toInputs = (pages: DetailPage[]): DetailPageInput[] =>
    pages.map((page) => ({ id: page.id, title: page.title }));

  const handleAddPage = async (title: string) => {
    await saveDetailPages([...toInputs(detailPages), { title }]);
    message.success(`已新增子项「${title}」`);
  };

  const handleReorderPages = async (next: DetailPage[]) => {
    await saveDetailPages(toInputs(next));
  };

  const handleDeletePage = (id: string) => {
    const page = detailPages.find((item) => item.id === id);
    if (!page) return;
    if (detailPages.length <= 1) {
      message.info('至少保留一个子项');
      return;
    }
    modal.confirm({
      title: `删除子项「${page.title}」？`,
      content: '该子项及内容会从项目文件中移除，内容无法恢复。',
      okText: '删除',
      okButtonProps: { danger: true },
      cancelText: '取消',
      onOk: async () => {
        try {
          await saveDetailPages(
            toInputs(detailPages.filter((item) => item.id !== id)),
            [id],
          );
          message.success(`已删除子项「${page.title}」`);
        } catch (error) {
          message.error(error instanceof Error ? error.message : '删除失败');
          throw error;
        }
      },
    });
  };

  const handleRenamePage = async (id: string, title: string) => {
    await saveDetailPages(
      toInputs(detailPages.map((page) => (page.id === id ? { ...page, title } : page))),
    );
    message.success(`已重命名为「${title}」`);
  };

  const handleToggleOverview = async (next: boolean) => {
    await saveDetailPages(toInputs(detailPages), [], next);
    message.success(next ? '已显示总览' : '已隐藏总览');
  };

  const handleRestoreDefaults = () => {
    const customIds = detailPages
      .filter((page) => !isDefaultPage(page.id))
      .map((page) => page.id);
    modal.confirm({
      title: '恢复默认子项？',
      content:
        '将恢复「简介、里程碑、风险、成本、相关方、变更」六个默认子项，并移除自定义子项及其内容（无法恢复）。',
      okText: '恢复默认',
      cancelText: '取消',
      onOk: async () => {
        try {
          await saveDetailPages(
            DEFAULT_DETAIL_PAGES.map((page) => ({ ...page })),
            customIds,
          );
          setDetailTab('overview');
          message.success('已恢复默认子项');
        } catch (error) {
          message.error(error instanceof Error ? error.message : '恢复失败');
          throw error;
        }
      },
    });
  };

  return (
    <div className="detail-view">
      <div
        className={`detail-tabs${hoverActionsHidden ? ' is-actions-hidden' : ''}`}
        onMouseLeave={() => setHoverActionsHidden(false)}
      >
        <div className="detail-tab-scroll" role="tablist" aria-label="详情子项">
          {showOverview ? (
            <>
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'overview'}
                className={`detail-tab${activeTab === 'overview' ? ' is-on' : ''}`}
                onClick={() => selectTab('overview')}
              >
                总览
              </button>
              <span className="detail-tab-div" aria-hidden="true" />
            </>
          ) : null}
          {detailPages.map((page) => (
            <button
              key={page.id}
              type="button"
              role="tab"
              aria-selected={activeTab === page.id}
              className={`detail-tab${activeTab === page.id ? ' is-on' : ''}`}
              onClick={() => selectTab(page.id)}
            >
              {page.title}
            </button>
          ))}
        </div>
        <div
          className="detail-tab-actions"
          onClick={() => setHoverActionsHidden(true)}
        >
          {activePage ? (
            editing ? (
              <>
                {activeId === 'milestone' ? (
                  <Button size="small" disabled={locked} onClick={() => setPickerOpen(true)}>
                    插入任务
                  </Button>
                ) : null}
                <Button size="small" onClick={cancelEdit}>
                  取消
                </Button>
                <Button
                  size="small"
                  type="primary"
                  loading={saving}
                  onClick={() => void submit()}
                >
                  保存
                </Button>
              </>
            ) : (
              <Button
                className="detail-hover-btn"
                size="small"
                disabled={locked}
                onClick={startEdit}
              >
                编辑
              </Button>
            )
          ) : null}
          {editing ? null : (
            <Button
              size="small"
              className="detail-manage-btn detail-hover-btn"
              disabled={locked || detailPages.length === 0}
              onClick={() => setManageOpen(true)}
            >
              管理子项
            </Button>
          )}
        </div>
      </div>

      {activeTab === 'overview' ? (
        <div
          className="detail-overview"
          onPointerDown={() => setHoverActionsHidden(true)}
        >
          <div className="detail-overview-body">
            {detailPages.every((page) => !(project.pages?.[page.id]?.trim() ?? '')) ? (
              <div className="detail-overview-empty">暂无内容</div>
            ) : (
              detailPages.map((page) => {
                const text = project.pages?.[page.id]?.trim() ?? '';
                if (!text) return null;
                return (
                  <section key={page.id} className="detail-section">
                    <h2 className="detail-section-title">{page.title}</h2>
                    <MarkdownText
                      text={text}
                      resolveImage={resolveImage}
                      resolveTask={resolveTask}
                      onTaskClick={jumpToTask}
                      className="page-md"
                    />
                  </section>
                );
              })
            )}
          </div>
        </div>
      ) : activePage ? (
        editing ? (
          <div
            className="page-view-editor detail-page-editor"
            onPointerDown={() => setHoverActionsHidden(true)}
          >
            {onTemplate ? (
              <div className="page-view-tip">
                <InfoCircleOutlined />
                <span>
                  下面是示例模板，可以直接在示例上改成你要的内容；若不做任何修改就保存，
                  这一项按空内容处理，不会写入文件。
                </span>
              </div>
            ) : null}
            <Input.TextArea
              ref={textareaRef}
              className="page-view-textarea"
              value={draft}
              autoFocus
              spellCheck={false}
              onChange={(event) => {
                setDraft(event.target.value);
                caretRef.current = event.target.selectionStart;
              }}
              onSelect={(event) => {
                caretRef.current = event.currentTarget.selectionStart;
              }}
              onClick={(event) => {
                caretRef.current = event.currentTarget.selectionStart;
              }}
              onKeyDown={(event) => {
                if ((event.ctrlKey || event.metaKey) && event.key === 's') {
                  event.preventDefault();
                  void submit();
                }
              }}
            />
            <div className="page-view-foot">
              <span>
                支持 Markdown
                {activeId === 'milestone' ? '；![[2.1]] 引用任务' : ''}
                ；Ctrl + S 保存
              </span>
            </div>
          </div>
        ) : stored.trim() ? (
          <div
            className="page-view-body detail-page-body"
            onPointerDown={() => setHoverActionsHidden(true)}
          >
            <MarkdownText
              text={stored}
              resolveImage={resolveImage}
              resolveTask={resolveTask}
              onTaskClick={jumpToTask}
              className="page-md"
            />
          </div>
        ) : (
          <div
            className="detail-overview-body detail-page-empty"
            onPointerDown={() => setHoverActionsHidden(true)}
          >
            <div className="detail-overview-empty">暂无内容</div>
          </div>
        )
      ) : null}

      <ManagePagesModal
        open={manageOpen}
        pages={detailPages}
        showOverview={showOverview}
        locked={locked}
        onClose={() => setManageOpen(false)}
        onAdd={handleAddPage}
        onRename={handleRenamePage}
        onDelete={handleDeletePage}
        onReorder={handleReorderPages}
        onRestore={handleRestoreDefaults}
        onToggleOverview={handleToggleOverview}
      />

      {activeId === 'milestone' ? (
        <TaskRefPicker
          open={pickerOpen}
          roots={project.roots}
          onCancel={() => setPickerOpen(false)}
          onInsert={insertRefs}
        />
      ) : null}
    </div>
  );
}

function ManagePagesModal({
  open,
  pages,
  showOverview,
  locked,
  onClose,
  onAdd,
  onRename,
  onDelete,
  onReorder,
  onRestore,
  onToggleOverview,
}: {
  open: boolean;
  pages: DetailPage[];
  showOverview: boolean;
  locked: boolean;
  onClose: () => void;
  onAdd: (title: string) => Promise<void>;
  onRename: (id: string, title: string) => Promise<void>;
  onDelete: (id: string) => void;
  onReorder: (next: DetailPage[]) => Promise<void>;
  onRestore: () => void;
  onToggleOverview: (next: boolean) => Promise<void>;
}) {
  const { message } = AntApp.useApp();
  const [newTitle, setNewTitle] = useState('');
  const [dragId, setDragId] = useState<string | null>(null);
  const [overId, setOverId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [renameId, setRenameId] = useState<string | null>(null);
  const [renameTitle, setRenameTitle] = useState('');
  const skipBlurRef = useRef(false);

  useEffect(() => {
    if (open) {
      setNewTitle('');
      setDragId(null);
      setOverId(null);
      setRenameId(null);
      setRenameTitle('');
    }
  }, [open]);

  const startRename = (page: DetailPage) => {
    if (locked || busy) return;
    skipBlurRef.current = false;
    setRenameId(page.id);
    setRenameTitle(page.title);
  };

  const cancelRename = () => {
    skipBlurRef.current = true;
    setRenameId(null);
    setRenameTitle('');
  };

  const submitRename = async () => {
    const id = renameId;
    if (!id) return;
    const target = pages.find((page) => page.id === id);
    if (!target) {
      setRenameId(null);
      return;
    }
    const title = renameTitle.trim();
    if (!title) {
      message.error('子项名称不能为空');
      return;
    }
    if (title.length > MAX_DETAIL_TITLE_LENGTH) {
      message.error(`子项名称不能超过 ${MAX_DETAIL_TITLE_LENGTH} 个字`);
      return;
    }
    if (title === target.title) {
      setRenameId(null);
      setRenameTitle('');
      return;
    }
    if (pages.some((page) => page.id !== id && page.title === title)) {
      message.error(`已存在名为「${title}」的子项`);
      return;
    }
    setBusy(true);
    try {
      await onRename(id, title);
      setRenameId(null);
      setRenameTitle('');
    } catch (error) {
      message.error(error instanceof Error ? error.message : '重命名失败');
    } finally {
      setBusy(false);
    }
  };

  const submitAdd = async () => {
    const title = newTitle.trim();
    if (!title) return;
    if (title.length > MAX_DETAIL_TITLE_LENGTH) {
      message.error(`子项名称不能超过 ${MAX_DETAIL_TITLE_LENGTH} 个字`);
      return;
    }
    if (pages.some((page) => page.title === title)) {
      message.error(`已存在名为「${title}」的子项`);
      return;
    }
    if (pages.length >= MAX_DETAIL_PAGES) {
      message.error(`最多 ${MAX_DETAIL_PAGES} 个子项`);
      return;
    }
    setBusy(true);
    try {
      await onAdd(title);
      setNewTitle('');
    } catch (error) {
      message.error(error instanceof Error ? error.message : '新增失败');
    } finally {
      setBusy(false);
    }
  };

  const dropOn = async (targetId: string) => {
    if (!dragId || dragId === targetId) {
      setDragId(null);
      setOverId(null);
      return;
    }
    const next = [...pages];
    const from = next.findIndex((page) => page.id === dragId);
    const to = next.findIndex((page) => page.id === targetId);
    if (from < 0 || to < 0) return;
    const [moved] = next.splice(from, 1);
    next.splice(to, 0, moved);
    setDragId(null);
    setOverId(null);
    setBusy(true);
    try {
      await onReorder(next);
    } catch (error) {
      message.error(error instanceof Error ? error.message : '保存顺序失败');
    } finally {
      setBusy(false);
    }
  };

  const toggleOverview = async (next: boolean) => {
    setBusy(true);
    try {
      await onToggleOverview(next);
    } catch (error) {
      message.error(error instanceof Error ? error.message : '保存失败');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open={open}
      onCancel={onClose}
      footer={null}
      width={360}
      title="管理子项"
      className="detail-manage-modal"
    >
      <div className="detail-manage-list">
        <div className="detail-manage-row detail-manage-overview">
          <Checkbox
            checked={showOverview}
            disabled={locked || busy}
            onChange={(event) => void toggleOverview(event.target.checked)}
          >
            显示总览
          </Checkbox>
        </div>
        {pages.map((page) => {
          const dragging = dragId === page.id;
          const dropTarget = overId === page.id && dragId !== null && dragId !== page.id;
          return (
            <div
              key={page.id}
              className={`detail-manage-row${dragging ? ' is-dragging' : ''}${
                dropTarget ? ' is-drop' : ''
              }`}
              draggable={!locked && !busy}
              onDragStart={(event) => {
                setDragId(page.id);
                event.dataTransfer.effectAllowed = 'move';
                event.dataTransfer.setData('text/plain', page.id);
              }}
              onDragOver={(event) => {
                if (!dragId) return;
                event.preventDefault();
                event.dataTransfer.dropEffect = 'move';
                if (overId !== page.id) setOverId(page.id);
              }}
              onDragLeave={() => {
                if (overId === page.id) setOverId(null);
              }}
              onDrop={(event) => {
                event.preventDefault();
                void dropOn(page.id);
              }}
              onDragEnd={() => {
                setDragId(null);
                setOverId(null);
              }}
            >
              <span className="detail-manage-handle" aria-hidden="true">
                <HolderOutlined />
              </span>
              {renameId === page.id ? (
                <Input
                  size="small"
                  className="detail-manage-rename-input"
                  autoFocus
                  value={renameTitle}
                  maxLength={MAX_DETAIL_TITLE_LENGTH}
                  disabled={locked || busy}
                  onChange={(event) => setRenameTitle(event.target.value)}
                  onPressEnter={() => void submitRename()}
                  onBlur={() => {
                    if (skipBlurRef.current) {
                      skipBlurRef.current = false;
                      return;
                    }
                    void submitRename();
                  }}
                  onKeyDown={(event) => {
                    if (event.key === 'Escape') {
                      event.preventDefault();
                      cancelRename();
                    }
                  }}
                />
              ) : (
                <span className="detail-manage-title" title={page.title}>
                  {page.title}
                </span>
              )}
              {isDefaultPage(page.id) ? (
                <span className="detail-manage-badge">默认</span>
              ) : null}
              <button
                type="button"
                className="detail-manage-rename"
                disabled={locked || busy || renameId === page.id}
                onClick={() => startRename(page)}
                aria-label={`重命名${page.title}`}
              >
                <EditOutlined />
              </button>
              <button
                type="button"
                className="detail-manage-del"
                disabled={locked || busy || pages.length <= 1}
                onClick={() => onDelete(page.id)}
                aria-label={`删除${page.title}`}
              >
                <DeleteOutlined />
              </button>
            </div>
          );
        })}
      </div>
      <div className="detail-manage-add">
        <Input
          size="small"
          value={newTitle}
          maxLength={MAX_DETAIL_TITLE_LENGTH}
          placeholder={`新增子项名称（1–${MAX_DETAIL_TITLE_LENGTH} 字）`}
          disabled={locked || busy || pages.length >= MAX_DETAIL_PAGES}
          onChange={(event) => setNewTitle(event.target.value)}
          onPressEnter={() => void submitAdd()}
        />
        <Button
          size="small"
          icon={<PlusOutlined />}
          disabled={
            locked || busy || !newTitle.trim() || pages.length >= MAX_DETAIL_PAGES
          }
          onClick={() => void submitAdd()}
        >
          新增
        </Button>
      </div>
      <div className="detail-manage-foot">
        <Button size="small" disabled={locked || busy} onClick={onRestore}>
          恢复默认
        </Button>
        <Button size="small" onClick={onClose}>
          完成
        </Button>
      </div>
    </Modal>
  );
}
