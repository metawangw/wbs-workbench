import { useMemo, useState } from 'react';
import { App as AntApp, Button, Modal, Tag } from 'antd';
import { EditOutlined, FileTextOutlined, HolderOutlined } from '@ant-design/icons';
import {
  DEFAULT_DETAIL_PAGES,
  buildTaskRefIndex,
  lookupTaskRef,
  isLockedProjectStatus,
  type DetailPage,
} from '@wbs/shared';
import MarkdownText, { type EmbedResolver, type ImageResolver } from './MarkdownText';
import { ProjectStatusChip } from './atoms';
import { taskRefCardHtml } from '../lib/taskRef';
import { useStore } from '../store';

/**
 * 项目信息弹窗：点击项目名称时打开。
 *
 * 「详情」的所有子项（默认子项 + 自定义子项）铺在一个页面里顺序阅读，没有
 * 录入内容的板块直接不显示；各板块顺序可在标题上拖动调整，写回 Front Matter
 * 的 `detailPages`，与详情页子页签保持同一顺序。
 */
export default function ProjectDetailModal() {
  const open = useStore((state) => state.projectDetailOpen);
  const detailId = useStore((state) => state.projectDetailId);
  const close = useStore((state) => state.closeProjectDetail);
  const projects = useStore((state) => state.projects);
  const active = useStore((state) => state.project);
  const setView = useStore((state) => state.setView);
  const setDetailTab = useStore((state) => state.setDetailTab);
  const saveDetailPages = useStore((state) => state.saveDetailPages);
  const jumpToTask = useStore((state) => state.jumpToTask);
  const { message } = AntApp.useApp();

  const [dragKey, setDragKey] = useState<string | null>(null);
  const [overKey, setOverKey] = useState<string | null>(null);

  const isActive = Boolean(detailId) && active?.id === detailId;
  const target = useMemo<
    | {
        id: string;
        name: string;
        code?: string;
        status?: string;
        tags?: string[];
        pages?: Record<string, string>;
        detailPages?: DetailPage[];
      }
    | null
  >(() => {
    if (!detailId) return null;
    if (isActive && active) {
      return {
        id: active.id,
        name: active.name,
        code: active.code,
        status: active.status,
        tags: active.tags,
        pages: active.pages,
        detailPages: active.detailPages,
      };
    }
    const summary = projects.find((project) => project.id === detailId);
    return summary
      ? {
          id: summary.id,
          name: summary.name,
          code: summary.code,
          status: summary.status,
          tags: summary.tags,
          // 未打开的项目只有摘要，简介从 description 带过来即可展示。
          pages: summary.description?.trim()
            ? { intro: summary.description }
            : undefined,
          detailPages: undefined,
        }
      : null;
  }, [detailId, projects, active, isActive]);

  const resolveImage = useMemo<ImageResolver | undefined>(() => {
    if (!target) return undefined;
    const baseUrl = `/api/projects/${encodeURIComponent(target.id)}/images/`;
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
  }, [target?.id]);

  const detailPages = useMemo(
    () => target?.detailPages ?? DEFAULT_DETAIL_PAGES,
    [target?.detailPages],
  );

  // `![[2.1]]` → 任务卡片。只有打开的是当前项目时才有任务树可用。
  const refIndex = useMemo(
    () => buildTaskRefIndex(isActive && active ? active.roots : []),
    [isActive, active?.roots],
  );

  const resolveTask = useMemo<EmbedResolver | undefined>(() => {
    if (!isActive || !active) return undefined;
    return (raw) => {
      const hit = lookupTaskRef(refIndex, raw);
      return hit ? taskRefCardHtml(hit.task, hit.code) : null;
    };
  }, [isActive, active?.id, refIndex]);

  const openTaskRef = (taskId: string) => {
    close();
    jumpToTask(taskId);
  };

  const openPage = (id: string) => {
    close();
    setDetailTab(id);
    setView('detail');
  };

  // 只有真正录入了内容的板块才显示。
  const sections = detailPages
    .map((page) => ({ page, text: target?.pages?.[page.id]?.trim() ?? '' }))
    .filter((section) => section.text.length > 0);

  const isEmpty = sections.length === 0;
  const locked = isLockedProjectStatus(target?.status);

  const movePage = (source: string, targetId: string) => {
    if (locked || !isActive || source === targetId) return;
    const next = [...detailPages];
    const from = next.findIndex((page) => page.id === source);
    const to = next.findIndex((page) => page.id === targetId);
    if (from < 0 || to < 0) return;
    const [moved] = next.splice(from, 1);
    next.splice(to, 0, moved);
    void saveDetailPages(next).catch((error: unknown) => {
      message.error(error instanceof Error ? error.message : '保存顺序失败');
    });
  };

  return (
    <Modal
      open={open}
      onCancel={close}
      footer={null}
      width="68vw"
      className="project-detail-modal workspace-modal"
      title={
        <span className="modal-title-row">
          <span className="modal-title">
            {target?.name ?? '项目信息'}
          </span>
          {target?.code ? <span className="code-chip">{target.code}</span> : null}
          <ProjectStatusChip status={target?.status} />
        </span>
      }
    >
      {target?.tags?.length ? (
        <div className="project-detail-tags">
          <span className="project-detail-tags-label">标签</span>
          {target.tags.map((tag) => (
            <Tag key={tag} className="project-detail-tag">
              {tag}
            </Tag>
          ))}
        </div>
      ) : null}

      <div className="pd-body">
        {sections.map((section) => {
          const key = section.page.id;
          const dragging = dragKey === key;
          const hovered = overKey === key && dragKey !== null && dragKey !== key;
          return (
            <section
              key={key}
              className={`pd-section${dragging ? ' is-dragging' : ''}${hovered ? ' is-drop' : ''}`}
              onDragOver={(event) => {
                if (!isActive || !dragKey) return;
                event.preventDefault();
                event.dataTransfer.dropEffect = 'move';
                if (overKey !== key) setOverKey(key);
              }}
              onDragLeave={() => {
                if (overKey === key) setOverKey(null);
              }}
              onDrop={(event) => {
                event.preventDefault();
                if (dragKey) movePage(dragKey, key);
                setDragKey(null);
                setOverKey(null);
              }}
            >
              <h3
                className="pd-section-title is-draggable"
                draggable={isActive && !locked}
                title={
                  isActive && !locked ? '拖动标题可调整这一块的先后顺序' : undefined
                }
                onDragStart={(event) => {
                  if (!isActive) return;
                  setDragKey(key);
                  event.dataTransfer.effectAllowed = 'move';
                  // Firefox 需要写入数据，拖拽才会真正开始。
                  event.dataTransfer.setData('text/plain', key);
                }}
                onDragEnd={() => {
                  setDragKey(null);
                  setOverKey(null);
                }}
              >
                {isActive ? (
                  <span className="pd-drag" aria-hidden="true">
                    <HolderOutlined />
                  </span>
                ) : null}
                <span>{section.page.title}</span>
                {isActive && !locked ? (
                  <Button
                    className="pd-section-edit"
                    type="text"
                    size="small"
                    icon={<EditOutlined />}
                    onClick={(event) => {
                      event.stopPropagation();
                      openPage(key);
                    }}
                  >
                    <span className="btn-label">编辑</span>
                  </Button>
                ) : null}
              </h3>
              <div className="pd-section-body">
                <MarkdownText
                  text={section.text}
                  resolveImage={resolveImage}
                  resolveTask={resolveTask}
                  onTaskClick={openTaskRef}
                  className="project-detail-md"
                />
              </div>
            </section>
          );
        })}

        {isEmpty ? (
          <div className="project-detail-empty pd-empty">
            <FileTextOutlined className="pd-empty-icon" />
            <div>还没有详情内容</div>
            {isActive && !locked && detailPages.length ? (
              <Button
                icon={<EditOutlined />}
                onClick={() => openPage(detailPages[0].id)}
              >
                编辑{detailPages[0].title}
              </Button>
            ) : null}
          </div>
        ) : null}
      </div>

      <div className="project-detail-foot">
        <FileTextOutlined />
        <span>
          内容都保存在项目 Markdown 内；拖动板块标题可调整顺序，顺序写入 Front Matter
        </span>
      </div>
    </Modal>
  );
}
