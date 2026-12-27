import { useEffect, useMemo, useRef, useState } from 'react';
import type { DragEvent } from 'react';
import { App as AntApp, Input, Modal, Popconfirm } from 'antd';
import {
  AppstoreOutlined,
  DeleteOutlined,
  DownOutlined,
  EditOutlined,
  FileMarkdownOutlined,
  FolderAddOutlined,
  LockOutlined,
  NodeCollapseOutlined,
  NodeExpandOutlined,
  PlusOutlined,
  ProjectOutlined,
  ReloadOutlined,
  RightOutlined,
  SearchOutlined,
  SettingOutlined,
  UnlockOutlined,
} from '@ant-design/icons';
import type { ProjectSummary } from '@wbs/shared';
import { useStore } from '../store';
import { brandGlyphStyle } from './atoms';
import { ProjectStatusIcon } from './StatusIcon';
import VaultSidebar from './VaultSidebar';

function dirOf(project: ProjectSummary): string {
  const parts = project.path.split('/');
  return parts.length > 1 ? parts.slice(0, -1).join('/') : '';
}

/** 项目拖拽使用的私有 MIME，避免浏览器把拖动识别为文本拖拽并弹出「搜索文本」提示。 */
const PROJECT_DRAG_MIME = 'application/x-wbs-project';

function dropSideFor(event: DragEvent<HTMLElement>): 'before' | 'after' {
  const rect = event.currentTarget.getBoundingClientRect();
  return event.clientY < rect.top + rect.height / 2 ? 'before' : 'after';
}

function groupProjects(
  projects: ProjectSummary[],
  folders: string[],
  query: string,
) {
  const keyword = query.trim().toLowerCase();
  const filtered = projects.filter((project) => {
    if (!keyword) return true;
    return `${project.name} ${project.code ?? ''} ${project.path}`
      .toLowerCase()
      .includes(keyword);
  });

  const groups = new Map<string, ProjectSummary[]>();
  for (const folder of folders) groups.set(folder, []);
  for (const project of filtered) {
    const dir = dirOf(project);
    const list = groups.get(dir) ?? [];
    list.push(project);
    groups.set(dir, list);
  }

  let entries = [...groups.entries()];
  if (keyword) {
    entries = entries.filter(
      ([dir, items]) => items.length > 0 || dir.toLowerCase().includes(keyword),
    );
  }
  entries = entries.filter(([dir, items]) => dir !== '' || items.length > 0);

  // folders arrive from the server in their persisted order; unknown folders
  // (created outside the UI) are appended alphabetically. Folders stay above
  // plain root-level projects.
  const rank = new Map(folders.map((folder, index) => [folder, index]));
  entries.sort(([a], [b]) => {
    if (a === b) return 0;
    if (!a) return 1;
    if (!b) return -1;
    const rankA = rank.get(a);
    const rankB = rank.get(b);
    if (rankA !== undefined && rankB !== undefined) return rankA - rankB;
    if (rankA !== undefined) return -1;
    if (rankB !== undefined) return 1;
    return a.localeCompare(b, 'zh-Hans-CN');
  });

  return entries;
}

export default function Sidebar({ onNavigate }: { onNavigate?: () => void }) {
  const page = useStore((state) => state.page);
  const projects = useStore((state) => state.projects);
  const folders = useStore((state) => state.folders);
  const activeId = useStore((state) => state.activeId);
  const loadingProjects = useStore((state) => state.loadingProjects);
  const brand = useStore((state) => state.brand);
  const selectProject = useStore((state) => state.selectProject);
  const showOverview = useStore((state) => state.showOverview);
  const refreshAll = useStore((state) => state.refreshAll);
  const openNewProject = useStore((state) => state.openNewProject);
  const openNewFolder = useStore((state) => state.openNewFolder);
  const openSettings = useStore((state) => state.openSettings);
  const openMarkdownPage = useStore((state) => state.openMarkdownPage);
  const reorderProjects = useStore((state) => state.reorderProjects);
  const moveProjectToFolder = useStore((state) => state.moveProjectToFolder);
  const reorderFolders = useStore((state) => state.reorderFolders);
  const renameFolder = useStore((state) => state.renameFolder);
  const deleteFolder = useStore((state) => state.deleteFolder);
  const { message } = AntApp.useApp();
  const [query, setQuery] = useState('');
  const [collapsedSections, setCollapsedSections] = useState<string[]>(() => {
    try {
      const raw = window.localStorage.getItem('wbs.sidebar.collapsedSections');
      const parsed: unknown = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed)
        ? parsed.filter((item): item is string => typeof item === 'string')
        : [];
    } catch {
      return [];
    }
  });
  const persistCollapsedSections = (next: string[]) => {
    try {
      window.localStorage.setItem('wbs.sidebar.collapsedSections', JSON.stringify(next));
    } catch {
      /* ignore */
    }
  };
  /** 展开一个区块时互斥折叠另一个（项目列表 / 安全堡垒）。 */
  const expandSection = (key: 'projects' | 'vault') => {
    setCollapsedSections((previous) => {
      const other = key === 'projects' ? 'vault' : 'projects';
      const next = previous.filter((item) => item !== key);
      if (!next.includes(other)) next.push(other);
      persistCollapsedSections(next);
      return next;
    });
  };
  const toggleSection = (key: 'projects' | 'vault') => {
    setCollapsedSections((previous) => {
      const other = key === 'projects' ? 'vault' : 'projects';
      const isCollapsed = previous.includes(key);
      const otherCollapsed = previous.includes(other);
      let next = [...previous];
      if (!isCollapsed && otherCollapsed) {
        // 当前已展开且另一块已折叠：再次点击收起当前区块。
        next.push(key);
      } else {
        // 展开当前区块，并自动折叠另一块。
        next = next.filter((item) => item !== key);
        if (!next.includes(other)) next.push(other);
      }
      persistCollapsedSections(next);
      return next;
    });
  };
  const sidebarReveal = useStore((state) => state.sidebarReveal);
  useEffect(() => {
    if (!sidebarReveal) return;
    expandSection(sidebarReveal.section);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sidebarReveal?.tick]);
  const isSectionCollapsed = (key: string) => collapsedSections.includes(key);
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [dropInfo, setDropInfo] = useState<{
    id: string;
    position: 'before' | 'after';
  } | null>(null);
  /** Folder currently highlighted as a drop target for a project ('' = root). */
  const [folderDrop, setFolderDrop] = useState<string | null>(null);
  /** 拖到项目列表空白处（根目录末尾）时显示的插入线。 */
  const [rootEndDrop, setRootEndDrop] = useState(false);
  /** Folder drag state: folders reorder among themselves, projects still move files. */
  const [draggingFolder, setDraggingFolder] = useState<string | null>(null);
  const [folderOrderDrop, setFolderOrderDrop] = useState<{
    folder: string;
    position: 'before' | 'after';
  } | null>(null);
  const [editingFolder, setEditingFolder] = useState<string | null>(null);
  const [folderDraft, setFolderDraft] = useState('');
  const [folderSaving, setFolderSaving] = useState(false);
  /** 收起的文件夹（按文件夹相对路径记录，刷新后保持）。 */
  const [collapsedFolders, setCollapsedFolders] = useState<string[]>(() => {
    try {
      const raw = window.localStorage.getItem('wbs.sidebar.collapsedFolders');
      const parsed: unknown = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed)
        ? parsed.filter((item): item is string => typeof item === 'string')
        : [];
    } catch {
      return [];
    }
  });
  const dragIdRef = useRef<string | null>(null);
  const dragFolderRef = useRef<string | null>(null);
  const lastDragEndRef = useRef(0);

  const groups = useMemo(
    () => groupProjects(projects, folders, query),
    [projects, folders, query],
  );

  const runMove = (sourceId: string, folder: string) => {
    void moveProjectToFolder(sourceId, folder).catch((error: unknown) => {
      message.error(error instanceof Error ? error.message : '移动项目失败');
    });
  };

  // Drop onto another project: same folder reorders, different folder moves the
  // Markdown file into the target folder and places it before/after the target.
  const reorderRelative = async (
    sourceId: string,
    targetId: string,
    position: 'before' | 'after',
  ) => {
    const ids = useStore.getState().projects.map((project) => project.id);
    if (!ids.includes(sourceId) || !ids.includes(targetId)) return;
    ids.splice(ids.indexOf(sourceId), 1);
    const index = ids.indexOf(targetId);
    ids.splice(position === 'before' ? index : index + 1, 0, sourceId);
    await reorderProjects(ids);
  };

  const applyDrop = (
    sourceId: string,
    targetId: string,
    position: 'before' | 'after',
  ) => {
    const source = projects.find((project) => project.id === sourceId);
    const target = projects.find((project) => project.id === targetId);
    if (!source || !target || sourceId === targetId) return;

    if (dirOf(source) !== dirOf(target)) {
      const targetDir = dirOf(target);
      void (async () => {
        try {
          const movedId = await moveProjectToFolder(sourceId, targetDir);
          await reorderRelative(movedId, targetId, position);
        } catch (error: unknown) {
          message.error(error instanceof Error ? error.message : '移动项目失败');
        }
      })();
      return;
    }

    void reorderRelative(sourceId, targetId, position).catch((error: unknown) => {
      message.error(error instanceof Error ? error.message : '排序失败');
    });
  };

  const clearDragState = () => {
    setDropInfo(null);
    setFolderDrop(null);
    setRootEndDrop(false);
    setDraggingId(null);
    setFolderOrderDrop(null);
    setDraggingFolder(null);
    dragIdRef.current = null;
    dragFolderRef.current = null;
    lastDragEndRef.current = Date.now();
  };

  const applyFolderDrop = (
    source: string,
    target: string,
    position: 'before' | 'after',
  ) => {
    if (source === target) return;
    const next = folders.filter((folder) => folder !== source);
    const index = next.indexOf(target);
    if (index < 0) return;
    next.splice(position === 'before' ? index : index + 1, 0, source);
    void reorderFolders(next).catch((error: unknown) => {
      message.error(error instanceof Error ? error.message : '文件夹排序失败');
    });
  };

  const openFolderRename = (folder: string) => {
    setEditingFolder(folder);
    setFolderDraft(folder);
  };

  const submitFolderRename = async () => {
    if (!editingFolder) return;
    const to = folderDraft.trim();
    if (!to || to === editingFolder) {
      setEditingFolder(null);
      return;
    }
    setFolderSaving(true);
    try {
      await renameFolder(editingFolder, to);
      message.success(`文件夹已改名为「${to}」`);
      setEditingFolder(null);
    } catch (error) {
      message.error(error instanceof Error ? error.message : '改名失败');
    } finally {
      setFolderSaving(false);
    }
  };

  const runFolderDelete = (folder: string) => {
    void deleteFolder(folder)
      .then(() => message.success(`文件夹「${folder}」已删除，项目已移回根目录`))
      .catch((error: unknown) => {
        message.error(error instanceof Error ? error.message : '删除文件夹失败');
      });
  };

  const persistCollapsedFolders = (next: string[]) => {
    try {
      window.localStorage.setItem(
        'wbs.sidebar.collapsedFolders',
        JSON.stringify(next),
      );
    } catch {
      /* 隐私模式等场景写入失败时忽略，折叠仍在本会话生效。 */
    }
  };

  const toggleFolderCollapsed = (dir: string) => {
    setCollapsedFolders((previous) => {
      const next = previous.includes(dir)
        ? previous.filter((item) => item !== dir)
        : [...previous, dir];
      persistCollapsedFolders(next);
      return next;
    });
  };

  const allFoldersCollapsed =
    folders.length > 0 && folders.every((folder) => collapsedFolders.includes(folder));

  const toggleCollapseAll = () => {
    setCollapsedFolders((previous) => {
      const all = folders.length > 0 && folders.every((folder) => previous.includes(folder));
      const next = all ? [] : [...folders];
      persistCollapsedFolders(next);
      return next;
    });
  };

  return (
    <div className={`sidebar-inner${brand.show === false ? ' is-brand-hidden' : ''}`}>
      {brand.show !== false ? (
        <div className="brand">
          <div
            className="brand-mark"
            style={{
              background: brand.iconColor,
              borderRadius: brand.iconRadius,
              ...brandGlyphStyle(brand.icon, 13),
            }}
          >
            {(brand.icon || 'W').slice(0, 2)}
          </div>
          <div>
            <div className="brand-title">{brand.title || 'WBS 工作台'}</div>
            <div className="brand-sub">{brand.subtitle}</div>
          </div>
        </div>
      ) : null}

      <button
        type="button"
        className={`overview-link${page === 'overview' ? ' is-active' : ''}`}
        onClick={() => {
          onNavigate?.();
          showOverview();
        }}
      >
        <span className="overview-link-label">
          <AppstoreOutlined />
          项目总览
        </span>
      </button>

      <div className="side-section-row">
        <button
          type="button"
          className="side-section-title"
          title={isSectionCollapsed('projects') ? '展开项目列表' : '折叠项目列表'}
          aria-label={isSectionCollapsed('projects') ? '展开项目列表' : '折叠项目列表'}
          aria-expanded={!isSectionCollapsed('projects')}
          onClick={() => toggleSection('projects')}
        >
          <ProjectOutlined />
          项目列表
        </button>
        <span className="side-row-tools">
          {folders.length > 0 ? (
            <button
              type="button"
              className="side-row-btn"
              title={allFoldersCollapsed ? '展开全部文件夹' : '折叠全部文件夹'}
              aria-label={allFoldersCollapsed ? '展开全部文件夹' : '折叠全部文件夹'}
              onClick={toggleCollapseAll}
            >
              {allFoldersCollapsed ? <NodeExpandOutlined /> : <NodeCollapseOutlined />}
            </button>
          ) : null}
          <button
            type="button"
            className="side-row-btn"
            title="新建项目"
            aria-label="新建项目"
            onClick={() => {
              onNavigate?.();
              openNewProject();
            }}
          >
            <PlusOutlined />
          </button>
          <button
            type="button"
            className="side-row-btn"
            title="新建文件夹"
            aria-label="新建文件夹"
            onClick={() => {
              onNavigate?.();
              openNewFolder();
            }}
          >
            <FolderAddOutlined />
          </button>
        </span>
        <span className="side-row-count">{projects.length}</span>
      </div>

      {!isSectionCollapsed('projects') ? (
      <div
        className="project-list"
        onDragOver={(event: DragEvent<HTMLDivElement>) => {
          if (dragFolderRef.current) return;
          if (
            event.target instanceof Element &&
            event.target.closest('.folder-label, .project-item')
          ) {
            return;
          }
          const sourceId = dragIdRef.current;
          if (!sourceId) return;
          const source = projects.find((item) => item.id === sourceId);
          if (!source) return;
          event.preventDefault();
          event.dataTransfer.dropEffect = 'move';
          setFolderDrop(null);
          // 空白区域视为插入到根目录末尾：用最后一条根目录项目的前/后线提示位置。
          const rootItems = groups.find(([dir]) => dir === '')?.[1] ?? [];
          const last = rootItems[rootItems.length - 1];
          if (!last || last.id === sourceId) {
            setDropInfo(null);
            setRootEndDrop(false);
            return;
          }
          setRootEndDrop(false);
          setDropInfo((previous) =>
            previous?.id === last.id && previous.position === 'after'
              ? previous
              : { id: last.id, position: 'after' },
          );
        }}
        onDragLeave={(event: DragEvent<HTMLDivElement>) => {
          if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
          setFolderDrop((current) => (current === '' ? null : current));
          setDropInfo(null);
          setRootEndDrop(false);
        }}
        onDrop={(event: DragEvent<HTMLDivElement>) => {
          if (
            event.target instanceof Element &&
            event.target.closest('.folder-label, .project-item')
          ) {
            return;
          }
          event.preventDefault();
          const sourceId =
            dragIdRef.current ?? event.dataTransfer.getData(PROJECT_DRAG_MIME);
          const rootItems = groups.find(([dir]) => dir === '')?.[1] ?? [];
          const last = rootItems[rootItems.length - 1];
          clearDragState();
          if (!sourceId) return;
          const source = projects.find((item) => item.id === sourceId);
          if (!source) return;
          if (last) {
            applyDrop(sourceId, last.id, 'after');
            return;
          }
          if (dirOf(source) !== '') runMove(sourceId, '');
        }}
      >
        {loadingProjects && projects.length === 0 ? (
          <div className="side-skeletons">
            <div className="side-skeleton" />
            <div className="side-skeleton" />
            <div className="side-skeleton" />
          </div>
        ) : null}

        {groups.map(([dir, items], groupIndex) => {
          const isCollapsed = Boolean(dir) && collapsedFolders.includes(dir);
          const visibleItems = isCollapsed ? [] : items;
          // 根目录组前：仅当紧邻的上一个分组是「展开且含项目」的文件夹时，
          // 展示「未归属文件夹」分隔标签；文件夹折叠或为空时不显示，多个文件夹之间不隔离。
          const previous = groupIndex > 0 ? groups[groupIndex - 1] : null;
          const previousDir = previous ? previous[0] : '';
          const previousItems = previous ? previous[1] : [];
          const showRootDivider =
            dir === '' &&
            previousDir !== '' &&
            !collapsedFolders.includes(previousDir) &&
            previousItems.length > 0;

          return (
            <div
              className={['project-group', dir ? 'is-folder' : 'is-root']
                .filter(Boolean)
                .join(' ')}
              key={dir || '__root__'}
            >
              {dir ? (
                <div
                  draggable
                  title="拖动调整文件夹顺序"
                  className={[
                    'folder-label',
                    folderDrop === dir ? 'is-drop-target' : '',
                    draggingFolder === dir ? 'folder-dragging' : '',
                    folderOrderDrop?.folder === dir
                      ? `folder-drop-${folderOrderDrop.position}`
                      : '',
                  ]
                    .filter(Boolean)
                    .join(' ')}
                  onDragStart={(event: DragEvent<HTMLDivElement>) => {
                    event.stopPropagation();
                    dragFolderRef.current = dir;
                    setDraggingFolder(dir);
                    setDropInfo(null);
                    event.dataTransfer.effectAllowed = 'move';
                    event.dataTransfer.setData('application/x-wbs-folder', dir);
                  }}
                  onDragOver={(event: DragEvent<HTMLDivElement>) => {
                    if (dragFolderRef.current) {
                      if (dragFolderRef.current === dir) return;
                      event.preventDefault();
                      event.stopPropagation();
                      event.dataTransfer.dropEffect = 'move';
                      setFolderDrop(null);
                      const position = dropSideFor(event);
                      setFolderOrderDrop((previous) =>
                        previous?.folder === dir && previous.position === position
                          ? previous
                          : { folder: dir, position },
                      );
                      return;
                    }
                    const sourceId = dragIdRef.current;
                    if (!sourceId) return;
                    const source = projects.find((item) => item.id === sourceId);
                    if (!source || dirOf(source) === dir) return;
                    event.preventDefault();
                    event.dataTransfer.dropEffect = 'move';
                    setDropInfo(null);
                    setRootEndDrop(false);
                    setFolderDrop(dir);
                  }}
                  onDragLeave={() => {
                    setFolderDrop((current) => (current === dir ? null : current));
                    setFolderOrderDrop((current) =>
                      current?.folder === dir ? null : current,
                    );
                  }}
                  onDrop={(event: DragEvent<HTMLDivElement>) => {
                    if (dragFolderRef.current) {
                      event.preventDefault();
                      event.stopPropagation();
                      const source = dragFolderRef.current;
                      const position = dropSideFor(event);
                      clearDragState();
                      applyFolderDrop(source, dir, position);
                      return;
                    }
                    event.preventDefault();
                    event.stopPropagation();
                    const sourceId =
                      dragIdRef.current ?? event.dataTransfer.getData(PROJECT_DRAG_MIME);
                    clearDragState();
                    if (sourceId) runMove(sourceId, dir);
                  }}
                  onDragEnd={clearDragState}
                >
                  <button
                    type="button"
                    className="folder-toggle"
                    title={isCollapsed ? '展开文件夹' : '收起文件夹'}
                    aria-label={isCollapsed ? '展开文件夹' : '收起文件夹'}
                    aria-expanded={!isCollapsed}
                    draggable={false}
                    onPointerDown={(event) => event.stopPropagation()}
                    onDragStart={(event) => {
                      event.preventDefault();
                      event.stopPropagation();
                    }}
                    onClick={(event) => {
                      event.stopPropagation();
                      toggleFolderCollapsed(dir);
                    }}
                  >
                    {isCollapsed ? <RightOutlined /> : <DownOutlined />}
                  </button>
                  <span
                    className="folder-label-name"
                    title={dir}
                    onClick={(event) => {
                      event.stopPropagation();
                      toggleFolderCollapsed(dir);
                    }}
                  >
                    {dir.replace(/\//g, ' / ')}
                  </span>
                  <button
                    type="button"
                    className="folder-action-btn"
                    title="在此文件夹新建项目"
                    aria-label="在此文件夹新建项目"
                    onClick={() => {
                      onNavigate?.();
                      openNewProject(dir);
                    }}
                  >
                    <PlusOutlined />
                  </button>
                  <button
                    type="button"
                    className="folder-action-btn"
                    title="重命名文件夹"
                    aria-label="重命名文件夹"
                    onClick={() => openFolderRename(dir)}
                  >
                    <EditOutlined />
                  </button>
                  <Popconfirm
                    title="删除文件夹"
                    description="其中的项目会移回根目录，不会删除项目文件。"
                    okText="删除"
                    cancelText="取消"
                    okButtonProps={{ danger: true }}
                    onConfirm={() => runFolderDelete(dir)}
                  >
                    <button
                      type="button"
                      className="folder-action-btn"
                      title="删除文件夹"
                      aria-label="删除文件夹"
                    >
                      <DeleteOutlined />
                    </button>
                  </Popconfirm>
                </div>
              ) : showRootDivider ? (
                <div
                  className="project-group-divider"
                  role="separator"
                  aria-label="以下项目未归属文件夹"
                >
                  <span className="project-group-divider-label">未归属文件夹</span>
                </div>
              ) : null}

              {visibleItems.map((project) => {
                const percent = project.stats.total
                  ? Math.round((project.stats.done / project.stats.total) * 100)
                  : 0;
                const active = page === 'project' && project.id === activeId;

                return (
                  <button
                    type="button"
                    key={project.id}
                    draggable
                    title="拖动可调整顺序，或拖到其他文件夹移动项目"
                    className={[
                      'project-item',
                      active ? 'is-active' : '',
                      draggingId === project.id ? 'row-dragging' : '',
                      dropInfo?.id === project.id ? `drop-${dropInfo.position}` : '',
                    ]
                      .filter(Boolean)
                      .join(' ')}
                    onClick={() => {
                      if (Date.now() - lastDragEndRef.current < 250) return;
                      onNavigate?.();
                      void selectProject(project.id);
                    }}
                    onDragStart={(event: DragEvent<HTMLElement>) => {
                      dragIdRef.current = project.id;
                      setDraggingId(project.id);
                      setDropInfo(null);
                      setRootEndDrop(false);
                      event.dataTransfer.effectAllowed = 'move';
                      event.dataTransfer.setData(PROJECT_DRAG_MIME, project.id);
                    }}
                    onDragOver={(event: DragEvent<HTMLElement>) => {
                      if (dragFolderRef.current) return;
                      const sourceId = dragIdRef.current;
                      if (!sourceId || sourceId === project.id) return;
                      const source = projects.find((item) => item.id === sourceId);
                      if (!source) return;
                      event.preventDefault();
                      event.dataTransfer.dropEffect = 'move';
                      setFolderDrop(null);
                      setRootEndDrop(false);
                      const position = dropSideFor(event);
                      setDropInfo((previous) =>
                        previous?.id === project.id &&
                        previous.position === position
                          ? previous
                          : { id: project.id, position },
                      );
                    }}
                    onDrop={(event: DragEvent<HTMLElement>) => {
                      event.preventDefault();
                      event.stopPropagation();
                      const sourceId =
                        dragIdRef.current ?? event.dataTransfer.getData(PROJECT_DRAG_MIME);
                      const position = dropSideFor(event);
                      clearDragState();
                      if (!sourceId || sourceId === project.id) return;
                      applyDrop(sourceId, project.id, position);
                    }}
                    onDragEnd={clearDragState}
                  >
                    <div className="project-item-top">
                      <ProjectStatusIcon status={project.status} size={14} />
                      <span className="project-name">
                        {project.name}
                      </span>
                    </div>
                    <div className="mini-progress">
                      <span style={{ width: `${percent}%` }} />
                    </div>
                    {/* 没有填写项目编号时不再回退显示 md 文件名，只保留统计。 */}
                    <div className={`project-meta${project.code ? '' : ' is-plain'}`}>
                      {project.code ? (
                        <span className="project-code">{project.code}</span>
                      ) : null}
                      <span>
                        {project.stats.done} / {project.stats.total}
                      </span>
                    </div>
                  </button>
                );
              })}
            </div>
          );
        })}

        {rootEndDrop ? <div className="project-drop-end" aria-hidden="true" /> : null}

        {!loadingProjects && groups.length === 0 ? (
          <div className="side-empty">
            {projects.length === 0 ? (
              <>
                <p>还没有项目。</p>
                <p>悬停「项目列表」右侧按钮，新建项目或文件夹。</p>
              </>
            ) : (
              <p>没有匹配的项目。</p>
            )}
          </div>
        ) : null}
      </div>
      ) : null}

      <VaultSidebar
        onNavigate={onNavigate}
        query={query}
        collapsed={isSectionCollapsed('vault')}
        onToggleSection={() => toggleSection('vault')}
        onExpandSection={() => expandSection('vault')}
      />

      <button
        type="button"
        className={`overview-link md-side-link${page === 'markdown' ? ' is-active' : ''}`}
        aria-current={page === 'markdown' ? 'page' : undefined}
        onClick={() => {
          onNavigate?.();
          openMarkdownPage();
        }}
      >
        <span className="overview-link-label">
          <FileMarkdownOutlined />
          Markdown
        </span>
      </button>

      <div className="side-foot-row">
        <button
          type="button"
          className="side-foot-btn"
          onClick={openSettings}
          aria-label="设置"
        >
          <SettingOutlined />
        </button>
        <button
          type="button"
          className="side-foot-btn"
          onClick={() => void refreshAll()}
          aria-label="重新扫描项目"
        >
          <ReloadOutlined />
        </button>
        <div className={`side-search-dock${query ? ' has-query' : ''}`}>
          <Input
            className="side-search"
            prefix={<SearchOutlined />}
            placeholder=""
            aria-label="搜索项目与安全堡垒资料"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            allowClear
          />
        </div>
      </div>

      <Modal
        open={editingFolder !== null}
        title="重命名文件夹"
        okText="保存"
        cancelText="取消"
        confirmLoading={folderSaving}
        onCancel={() => setEditingFolder(null)}
        onOk={() => void submitFolderRename()}
        width={420}
      >
        <Input
          autoFocus
          value={folderDraft}
          placeholder="输入新的文件夹名称"
          onChange={(event) => setFolderDraft(event.target.value)}
          onPressEnter={() => void submitFolderRename()}
        />
        <div className="form-hint">
          支持多级路径，例如 2026/Q4。文件夹内的项目会自动跟随改名。
        </div>
      </Modal>
    </div>
  );
}
