import { useMemo, useState } from 'react';
import { App as AntApp, Button, Dropdown, Input, Modal, Segmented, type MenuProps } from 'antd';
import {
  AccountBookOutlined,
  AppstoreOutlined,
  CheckOutlined,
  CloseOutlined,
  CodeOutlined,
  ColumnWidthOutlined,
  DashboardOutlined,
  EditOutlined,
  EyeInvisibleOutlined,
  EyeOutlined,
  FilePdfOutlined,
  FileExcelOutlined,
  FileTextOutlined,
  FlagOutlined,
  FolderAddOutlined,
  FolderOpenOutlined,
  LockOutlined,
  MenuFoldOutlined,
  MenuOutlined,
  MenuUnfoldOutlined,
  MoreOutlined,
  PictureOutlined,
  PlusOutlined,
  ProjectOutlined,
  PushpinOutlined,
  ReloadOutlined,
  TeamOutlined,
  UnorderedListOutlined,
  WarningOutlined,
} from '@ant-design/icons';
import {
  PROJECT_PAGE_KEYS,
  PROJECT_PAGE_LABELS,
  isLockedProjectStatus,
  isProjectPageKey,
  normalizeProjectPageOrder,
  type ProjectPageKey,
} from '@wbs/shared';
import { api } from '../api';
import { useStore, type SidebarMode, type ViewMode } from '../store';
import { buildProjectDocument, buildViewDocument } from '../lib/exportDoc';
import { buildGanttWorkbook } from '../lib/ganttSheet';
import { buildVaultNoteHtml } from '../lib/vaultExport';
import { ProjectStatusChip } from './atoms';

/** Hand a generated blob to the browser as a file download. */
function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.rel = 'noopener';
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  // Give the browser a moment to start the download before revoking.
  window.setTimeout(() => URL.revokeObjectURL(url), 4000);
}

/** Snapshot exactly what the current view shows, as a standalone document. */
function buildExport() {
  const state = useStore.getState();
  if (!state.project) return null;
  return buildViewDocument({
    project: state.project,
    view: isProjectPageKey(state.view) ? 'list' : state.view,
    filters: state.filters,
    boardTypes: state.boardTypes,
    collapsed: state.collapsed,
    listColumns: state.listColumns,
    appearance: state.appearance,
    brandTitle: state.brand.title,
    statuses: state.statuses,
  });
}

/** 简介 / 里程碑 / 风险 / 成本 / 相关方 五个文档页的入口（排在看板切换之前）。 */
const PAGE_ICONS: Record<ProjectPageKey, React.ReactNode> = {
  intro: <FileTextOutlined />,
  milestone: <FlagOutlined />,
  risk: <WarningOutlined />,
  cost: <AccountBookOutlined />,
  stakeholder: <TeamOutlined />,
};

const PAGE_TABS = PROJECT_PAGE_KEYS.map((key) => ({
  key,
  label: PROJECT_PAGE_LABELS[key],
  icon: PAGE_ICONS[key],
}));

export default function Topbar({
  onMenu,
  onCreate,
}: {
  onMenu: () => void;
  onCreate: () => void;
}) {
  const page = useStore((state) => state.page);
  const project = useStore((state) => state.project);
  const locked = isLockedProjectStatus(project?.status);
  const loadingProject = useStore((state) => state.loadingProject);
  const loadingProjects = useStore((state) => state.loadingProjects);
  const view = useStore((state) => state.view);
  const setView = useStore((state) => state.setView);
  const refreshActive = useStore((state) => state.refreshActive);
  const refreshProjects = useStore((state) => state.refreshProjects);
  const openProjectEdit = useStore((state) => state.openProjectEdit);
  const openNewSection = useStore((state) => state.openNewSection);
  const openProjectDetail = useStore((state) => state.openProjectDetail);
  const sidebarCollapsed = useStore((state) => state.sidebarCollapsed);
  const sidebarAutoHide = useStore((state) => state.sidebarAutoHide);
  const sidebarOnRight = useStore(
    (state) => (state.appearance.sidebarPosition ?? 'left') === 'right',
  );
  const setSidebarMode = useStore((state) => state.setSidebarMode);
  const showOverview = useStore((state) => state.showOverview);
  const showOverviewKpis = useStore((state) => state.appearance.showOverviewKpis !== false);
  const setAppearance = useStore((state) => state.setAppearance);
  const { message, modal } = AntApp.useApp();

  // 页面按钮按项目里的 pageOrder 排列，与项目详情保持一致。
  const pageTabs = useMemo(() => {
    const order = normalizeProjectPageOrder(project?.pageOrder);
    return [...PAGE_TABS].sort(
      (a, b) => order.indexOf(a.key) - order.indexOf(b.key),
    );
  }, [project?.pageOrder]);

  const setProjectPageOrder = useStore((state) => state.setProjectPageOrder);
  const [dragPage, setDragPage] = useState<ProjectPageKey | null>(null);
  const [overPage, setOverPage] = useState<ProjectPageKey | null>(null);

  const vaultNotes = useStore((state) => state.vaultNotes);
  const vaultActiveNoteId = useStore((state) => state.vaultActiveNoteId);
  const loadVaultState = useStore((state) => state.loadVaultState);
  const activeVaultNote =
    vaultNotes.find((note) => note.id === vaultActiveNoteId) ?? null;
  const vaultUnlocked = useStore((state) => state.vaultUnlocked);
  const vaultEnabled = useStore((state) => state.vault.enabled);
  const enterVault = useStore((state) => state.enterVault);
  const brandTitle = useStore((state) => state.brand.title);
  const vaultNoteId = useStore((state) => state.vaultNoteId);
  const vaultNoteLoading = useStore((state) => state.vaultNoteLoading);
  const vaultNoteSaving = useStore((state) => state.vaultNoteSaving);
  const vaultEditing = useStore((state) => state.vaultEditing);
  const vaultImageFolded = useStore((state) => state.vaultImageFolded);
  const requestVaultInsertImages = useStore((state) => state.requestVaultInsertImages);
  const requestVaultToggleImageFold = useStore((state) => state.requestVaultToggleImageFold);
  const vaultNoteContent = useStore((state) => state.vaultNoteContent);
  const vaultNoteSaved = useStore((state) => state.vaultNoteSaved);
  const beginVaultEdit = useStore((state) => state.beginVaultEdit);
  const cancelVaultEdit = useStore((state) => state.cancelVaultEdit);
  const saveVaultNote = useStore((state) => state.saveVaultNote);
  const canEditVaultNote =
    page === 'vault' &&
    vaultUnlocked &&
    !!activeVaultNote &&
    vaultNoteId === activeVaultNote.id &&
    !vaultNoteLoading;
  const vaultDirty = vaultNoteContent !== vaultNoteSaved;

  const requestCancelVaultEdit = () => {
    if (!vaultDirty) {
      cancelVaultEdit();
      return;
    }
    modal.confirm({
      title: '放弃未保存的修改？',
      content: '取消后，本次编辑的内容不会保存。',
      okText: '放弃修改',
      cancelText: '继续编辑',
      okButtonProps: { danger: true },
      onOk: () => cancelVaultEdit(),
    });
  };

  const submitVaultSave = async () => {
    try {
      await saveVaultNote();
      message.success('已保存');
    } catch (error) {
      if ((error as { code?: string }).code === 'vault_locked') {
        message.warning('保险箱已锁定，请重新输入密码');
      } else {
        message.error(error instanceof Error ? error.message : '保存失败');
      }
    }
  };

  const [vaultExporting, setVaultExporting] = useState(false);

  const vaultMoreItems: MenuProps['items'] = [
    {
      key: 'vault-open-folder',
      icon: <FolderOpenOutlined />,
      label: '打开文件夹目录',
    },
    { type: 'divider' },
    {
      key: 'vault-export-html',
      icon: <CodeOutlined />,
      label: '另存为 HTML',
      disabled: !canEditVaultNote || vaultExporting,
    },
    {
      key: 'vault-export-pdf',
      icon: <FilePdfOutlined />,
      label: '另存为 PDF',
      disabled: !canEditVaultNote || vaultExporting,
    },
  ];

  const handleVaultMoreClick: MenuProps['onClick'] = ({ key }) => {
    if (key === 'vault-open-folder') {
      void api
        .openVaultFolder()
        .then(() => message.success('已在文件管理器中打开目录'))
        .catch((error: unknown) =>
          message.error(error instanceof Error ? error.message : '打开目录失败'),
        );
      return;
    }
    if (!activeVaultNote || !canEditVaultNote) return;
    const title = activeVaultNote.title || '保险箱资料';
    if (key === 'vault-export-html') {
      setVaultExporting(true);
      void (async () => {
        const hide = message.loading('正在生成 HTML…', 0);
        try {
          const doc = await buildVaultNoteHtml(title, vaultNoteContent, brandTitle);
          downloadBlob(
            new Blob([doc.html], { type: 'text/html;charset=utf-8' }),
            `${doc.name}.html`,
          );
          hide();
          message.success('已导出为 HTML');
        } catch (error) {
          hide();
          message.error(error instanceof Error ? error.message : 'HTML 导出失败');
        } finally {
          setVaultExporting(false);
        }
      })();
      return;
    }
    if (key === 'vault-export-pdf') {
      setVaultExporting(true);
      void (async () => {
        const hide = message.loading('正在生成 PDF…', 0);
        try {
          const doc = await buildVaultNoteHtml(title, vaultNoteContent, brandTitle);
          const pdf = await api.exportPdfFromHtml(doc.html, doc.name);
          downloadBlob(pdf, `${doc.name}.pdf`);
          hide();
          message.success('PDF 已导出');
        } catch (error) {
          hide();
          message.error(error instanceof Error ? error.message : 'PDF 导出失败');
        } finally {
          setVaultExporting(false);
        }
      })();
    }
  };
  const [vaultRenameOpen, setVaultRenameOpen] = useState(false);
  const [vaultRenameValue, setVaultRenameValue] = useState('');
  const [vaultRenameBusy, setVaultRenameBusy] = useState(false);

  const openVaultRename = () => {
    if (!activeVaultNote) return;
    setVaultRenameValue(activeVaultNote.title);
    setVaultRenameOpen(true);
  };

  const submitVaultRename = async () => {
    if (!activeVaultNote) return;
    const next = vaultRenameValue.trim();
    if (!next) {
      message.warning('请输入资料名称');
      return;
    }
    if (next === activeVaultNote.title) {
      setVaultRenameOpen(false);
      return;
    }
    setVaultRenameBusy(true);
    try {
      await api.vaultRenameNote(activeVaultNote.id, next);
      await loadVaultState();
      setVaultRenameOpen(false);
      message.success('已重命名');
    } catch (error) {
      message.error(error instanceof Error ? error.message : '重命名失败');
    } finally {
      setVaultRenameBusy(false);
    }
  };

  /**
   * 顶栏按钮之间拖动排序，与项目详情里拖动板块标题是同一个动作：
   * 写回 Front Matter 的 pageOrder，两处顺序始终一致。
   */
  const movePage = (source: ProjectPageKey, targetKey: ProjectPageKey) => {
    if (!project || source === targetKey) return;
    const current = normalizeProjectPageOrder(project.pageOrder);
    const from = current.indexOf(source);
    const to = current.indexOf(targetKey);
    if (from < 0 || to < 0 || from === to) return;
    const next = [...current];
    next.splice(from, 1);
    next.splice(to, 0, source);
    void setProjectPageOrder(next).catch((error: unknown) => {
      message.error(error instanceof Error ? error.message : '保存顺序失败');
    });
  };

  const isOverview = page === 'overview';
  const isVault = page === 'vault';
  const sidebarMode: SidebarMode = sidebarAutoHide
    ? 'autohide'
    : sidebarCollapsed
      ? 'collapse'
      : 'pin';

  // Only offer the modes that would actually change something: the one already
  // in effect is dropped from the menu instead of being listed as a no-op.
  const sidebarMenuItems: MenuProps['items'] = (() => {
    const pin = { key: 'pin', icon: <PushpinOutlined />, label: '常驻显示' };
    const collapse = {
      key: 'collapse',
      icon: <MenuFoldOutlined />,
      label: '收起侧边栏',
    };
    const autohide = {
      key: 'autohide',
      icon: <ColumnWidthOutlined />,
      label: `自动隐藏（鼠标移到${sidebarOnRight ? '右' : '左'}侧滑出）`,
    };

    const items: NonNullable<MenuProps['items']> = [pin, collapse].filter(
      (item) => item.key !== sidebarMode,
    );
    if (sidebarMode !== 'autohide') {
      if (items.length) items.push({ type: 'divider' });
      items.push(autohide);
    }
    return items;
  })();
  const stats = project?.stats;
  const percent = stats?.total ? Math.round((stats.done / stats.total) * 100) : 0;

  const moreItems: MenuProps['items'] = [
    {
      key: 'show-overview',
      icon: <AppstoreOutlined />,
      label: (
        <span className="menu-item-row">
          <span>返回项目总览</span>
          <kbd className="menu-kbd">r</kbd>
        </span>
      ),
    },
    {
      key: 'toggle-overview-kpis',
      icon: <DashboardOutlined />,
      label: (
        <span className="menu-item-row">
          <span>{showOverviewKpis ? '隐藏总览指标卡' : '显示总览指标卡'}</span>
          <kbd className="menu-kbd">f</kbd>
        </span>
      ),
    },
    ...(vaultEnabled
      ? ([
          {
            key: 'enter-vault',
            icon: <LockOutlined />,
            label: (
              <span className="menu-item-row">
                <span>进入保险箱</span>
                <kbd className="menu-kbd">v</kbd>
              </span>
            ),
          },
        ] satisfies NonNullable<MenuProps['items']>)
      : []),
    { type: 'divider' },
    {
      key: 'new-task',
      disabled: locked,
      icon: <PlusOutlined />,
      label: (
        <span className="menu-item-row">
          <span>新建任务</span>
          <kbd className="menu-kbd">n</kbd>
        </span>
      ),
    },
    { key: 'new-section', icon: <FolderAddOutlined />, label: '新建分组', disabled: locked },
    { type: 'divider' },
    { key: 'open-file', icon: <FileTextOutlined />, label: '打开任务 Markdown 源文件', disabled: locked },
    { key: 'open-folder', icon: <FolderOpenOutlined />, label: '打开文件目录' },
    { type: 'divider' },
    { key: 'export-html', icon: <CodeOutlined />, label: '另存为 HTML（所见即所得）' },
    { key: 'export-pdf', icon: <FilePdfOutlined />, label: '另存为 PDF（所见即所得）' },
    { type: 'divider' },
    {
      key: 'export-full-html',
      icon: <FileTextOutlined />,
      label: '导出项目完整信息（HTML）',
    },
    {
      key: 'export-full-pdf',
      icon: <FilePdfOutlined />,
      label: '导出项目完整信息（PDF）',
    },
    ...(view === 'gantt'
      ? ([
          { type: 'divider' as const },
          {
            key: 'export-xlsx',
            icon: <FileExcelOutlined />,
            label: '另存为 Excel（甘特图）',
          },
        ] satisfies MenuProps['items'])
      : []),
  ];

  const handleMoreClick: MenuProps['onClick'] = ({ key }) => {
    if (key === 'show-overview') {
      showOverview();
      return;
    }
    if (key === 'toggle-overview-kpis') {
      setAppearance({ showOverviewKpis: !showOverviewKpis });
      return;
    }
    if (key === 'enter-vault') {
      enterVault();
      return;
    }
    if (!project) return;
    if (locked && ['new-task', 'new-section', 'open-file'].includes(key)) {
      message.info('项目已归档或终止，仅可修改项目信息');
      return;
    }
    const projectId = project.id;

    if (key === 'new-task') {
      onCreate();
      return;
    }
    if (key === 'new-section') {
      // 分组管理在列表视图里，先切过去再打开弹窗。
      setView('list');
      openNewSection();
      return;
    }

    if (key === 'export-xlsx') {
      const state = useStore.getState();
      const book = state.project
        ? buildGanttWorkbook(state.project, state.appearance, state.brand.title)
        : null;
      if (!book) {
        message.warning('甘特图还没准备好，请稍后再试');
        return;
      }
      downloadBlob(book.blob, book.filename);
      message.success('已导出甘特图 Excel');
      return;
    }

    if (key === 'export-full-html' || key === 'export-full-pdf') {
      const state = useStore.getState();
      const doc = state.project
        ? buildProjectDocument({
            project: state.project,
            appearance: state.appearance,
            brandTitle: state.brand.title,
            statuses: state.statuses,
          })
        : null;
      if (!doc) return;

      if (key === 'export-full-html') {
        downloadBlob(
          new Blob([doc.html], { type: 'text/html;charset=utf-8' }),
          `${doc.name}.html`,
        );
        message.success('已导出项目完整信息（HTML）');
        return;
      }

      void (async () => {
        const hide = message.loading('正在生成 PDF…', 0);
        try {
          const pdf = await api.exportPdfFromHtml(doc.html, doc.name);
          downloadBlob(pdf, `${doc.name}.pdf`);
          hide();
          message.success('项目完整信息 PDF 已导出');
        } catch (error) {
          hide();
          message.error(error instanceof Error ? error.message : 'PDF 导出失败');
        }
      })();
      return;
    }

    if (key === 'export-html' || key === 'export-pdf') {
      const doc = buildExport();
      if (!doc) return;

      if (key === 'export-html') {
        downloadBlob(
          new Blob([doc.html], { type: 'text/html;charset=utf-8' }),
          `${doc.name}.html`,
        );
        message.success(`已导出当前${doc.layout === 'board' ? '看板' : '列表'}为 HTML`);
        return;
      }

      void (async () => {
        const hide = message.loading('正在生成 PDF…', 0);
        try {
          const pdf = await api.exportPdfFromHtml(doc.html, doc.name);
          downloadBlob(pdf, `${doc.name}.pdf`);
          hide();
          message.success('PDF 已导出');
        } catch (error) {
          hide();
          message.error(error instanceof Error ? error.message : 'PDF 导出失败');
        }
      })();
      return;
    }

    void (async () => {
      try {
        if (key === 'open-file') {
          await api.openProjectFile(projectId);
          message.success('已用默认程序打开 Markdown 源文件');
        } else if (key === 'open-folder') {
          await api.openProjectFolder(projectId);
          message.success('已在文件管理器中打开目录');
        }
      } catch (error) {
        message.error(error instanceof Error ? error.message : '操作失败');
      }
    })();
  };

  return (
    <>
      <header className="topbar">
      <div className="topbar-left">
        <Button
          className="mobile-menu"
          type="text"
          icon={<MenuOutlined />}
          onClick={onMenu}
          aria-label="打开项目导航"
        />
        <Dropdown
          trigger={['click']}
          placement="bottomLeft"
          menu={{
            items: sidebarMenuItems,
            onClick: ({ key }) => setSidebarMode(key as SidebarMode),
          }}
        >
          <Button
            className="sidebar-toggle"
            type="text"
            icon={
              sidebarMode === 'pin' ? <MenuFoldOutlined /> : <MenuUnfoldOutlined />
            }
            aria-label="侧边栏显示方式"
          />
        </Dropdown>
        <div className="topbar-heading">
          {isOverview ? (
            <div className="topbar-title-row">
              <h1>项目总览</h1>
            </div>
          ) : isVault ? (
            <div className="topbar-title-row">
              <h1
                className={activeVaultNote ? 'project-title-click' : undefined}
                role={activeVaultNote ? 'button' : undefined}
                tabIndex={activeVaultNote ? 0 : undefined}
                title={
                  activeVaultNote
                    ? `${activeVaultNote.fileName}（点击重命名）`
                    : undefined
                }
                onClick={activeVaultNote ? openVaultRename : undefined}
                onKeyDown={
                  activeVaultNote
                    ? (event) => {
                        if (event.key === 'Enter' || event.key === ' ') {
                          event.preventDefault();
                          openVaultRename();
                        }
                      }
                    : undefined
                }
              >
                {activeVaultNote?.title ?? '保险箱'}
              </h1>
            </div>
          ) : (
            <div className="topbar-title-row">
              <h1
                className="project-title-click"
                role="button"
                tabIndex={0}
                onClick={() => project && openProjectDetail(project.id)}
                onKeyDown={(event) => {
                  if ((event.key === 'Enter' || event.key === ' ') && project) {
                    event.preventDefault();
                    openProjectDetail(project.id);
                  }
                }}
              >
                {project?.name ?? 'WBS 工作台'}
              </h1>
              {project?.code ? <span className="code-chip">{project.code}</span> : null}
              <ProjectStatusChip status={project?.status} />
              {locked ? <span className="readonly-chip">只读</span> : null}
              <Button
                className="project-edit-btn"
                type="text"
                size="small"
                icon={<EditOutlined />}
                onClick={openProjectEdit}
                disabled={!project}
                aria-label="编辑项目信息"
              />

              <span className="topbar-sep" />

              <div className="topbar-stats">
                {project && stats ? (
                  <>
                    {/* 常驻侧边栏占地方，只省掉「共 N 条 / 未完成 N」，P0 与完成率始终保留。 */}
                    {sidebarMode !== 'pin' ? (
                      <>
                        <span className="topbar-stat">
                          共 <b>{stats.total}</b> 条
                        </span>
                        <span className="stat-sep">·</span>
                        <span className="topbar-stat">
                          未完成 <b>{stats.open}</b>
                        </span>
                        <span className="stat-sep">·</span>
                      </>
                    ) : null}
                    <span className={`topbar-stat${stats.p0 > 0 ? ' is-danger' : ''}`}>
                      P0 <b>{stats.p0}</b>
                    </span>
                    {stats.overdue > 0 ? (
                      <>
                        <span className="stat-sep topbar-overdue">·</span>
                        <span className="topbar-stat is-danger topbar-overdue">
                          超时 <b>{stats.overdue}</b>
                        </span>
                      </>
                    ) : null}
                    {stats.today > 0 ? (
                      <>
                        <span className="stat-sep topbar-today">·</span>
                        <span className="topbar-stat is-warning topbar-today">
                          今日 <b>{stats.today}</b>
                        </span>
                      </>
                    ) : null}
                    <span className="stat-sep topbar-completion">·</span>
                    <span className="topbar-stat topbar-completion">
                      完成率 <b>{percent}%</b>
                    </span>
                  </>
                ) : (
                  <span className="topbar-stat">本地 Markdown 项目跟进</span>
                )}
              </div>
            </div>
          )}
        </div>
      </div>

      <div className="topbar-actions">
        {isVault ? (
          <>
            {canEditVaultNote ? (
              vaultEditing ? (
                <>
                  <Button
                    className="vault-top-action"
                    size="small"
                    icon={<PictureOutlined />}
                    onClick={requestVaultInsertImages}
                    title="插入图片（随资料一起加密保存）"
                  >
                    插入图片
                  </Button>
                  <Button
                    className="vault-top-action"
                    size="small"
                    icon={vaultImageFolded ? <EyeOutlined /> : <EyeInvisibleOutlined />}
                    onClick={requestVaultToggleImageFold}
                    title={
                      vaultImageFolded
                        ? '展开全部图片为完整 Markdown 源码'
                        : '折叠图片为可点击展开的卡片'
                    }
                  >
                    {vaultImageFolded ? '展开源码' : '折叠图片'}
                  </Button>
                  <Button
                    className="vault-top-action"
                    size="small"
                    icon={<CloseOutlined />}
                    onClick={requestCancelVaultEdit}
                  >
                    取消
                  </Button>
                  <Button
                    className="vault-top-action"
                    type="primary"
                    size="small"
                    icon={<CheckOutlined />}
                    loading={vaultNoteSaving}
                    disabled={!vaultDirty}
                    onClick={() => void submitVaultSave()}
                  >
                    保存
                  </Button>
                </>
              ) : (
                <Button
                  className="vault-top-action"
                  size="small"
                  icon={<EditOutlined />}
                  onClick={beginVaultEdit}
                >
                  编辑
                </Button>
              )
            ) : null}
            <Button
              className="topbar-icon-btn"
              type="text"
              size="small"
              icon={<ReloadOutlined />}
              onClick={() => void loadVaultState()}
              aria-label="刷新保险箱"
            />
            {vaultUnlocked ? (
              <Dropdown
                menu={{ items: vaultMoreItems, onClick: handleVaultMoreClick }}
                trigger={['click']}
                placement="bottomRight"
              >
                <Button
                  className="topbar-icon-btn"
                  type="text"
                  size="small"
                  icon={<MoreOutlined />}
                  aria-label="更多操作"
                />
              </Dropdown>
            ) : null}
          </>
        ) : isOverview ? (
          <Button
            className="topbar-icon-btn"
            type="text"
            size="small"
            icon={<ReloadOutlined spin={loadingProjects} />}
            onClick={() => void refreshProjects()}
            aria-label="重新读取项目列表"
          />
        ) : (
          <>
            <div className="page-tabs" role="tablist" aria-label="项目文档页">
              {pageTabs.map((tab) => {
                const dragging = dragPage === tab.key;
                const dropTarget =
                  overPage === tab.key && dragPage !== null && dragPage !== tab.key;
                return (
                  <div
                    key={tab.key}
                    className={`page-tab-wrap${dragging ? ' is-dragging' : ''}${dropTarget ? ' is-drop' : ''}`}
                    draggable={Boolean(project) && !locked}
                    onDragStart={(event) => {
                      if (!project) return;
                      setDragPage(tab.key);
                      event.dataTransfer.effectAllowed = 'move';
                      // Firefox 需要写入数据，拖拽才会真正开始。
                      event.dataTransfer.setData('text/plain', tab.key);
                    }}
                    onDragOver={(event) => {
                      if (!project || !dragPage) return;
                      event.preventDefault();
                      event.dataTransfer.dropEffect = 'move';
                      if (overPage !== tab.key) setOverPage(tab.key);
                    }}
                    onDragLeave={() => {
                      if (overPage === tab.key) setOverPage(null);
                    }}
                    onDrop={(event) => {
                      event.preventDefault();
                      if (locked) return;
                      if (dragPage) movePage(dragPage, tab.key);
                      setDragPage(null);
                      setOverPage(null);
                    }}
                    onDragEnd={() => {
                      setDragPage(null);
                      setOverPage(null);
                    }}
                  >
                    <Button
                      type="text"
                      size="small"
                      role="tab"
                      aria-selected={view === tab.key}
                      className={`page-tab${view === tab.key ? ' is-on' : ''}`}
                      icon={tab.icon}
                      onClick={() => setView(tab.key)}
                      disabled={!project}
                    >
                      <span className="btn-label">{tab.label}</span>
                    </Button>
                  </div>
                );
              })}
            </div>
            <Segmented
              className="view-switch"
              size="small"
              value={view}
              onChange={(value) => setView(value as ViewMode)}
              options={[
                {
                  value: 'board',
                  label: (
                    <span className="segment-label">
                      <AppstoreOutlined />
                      看板
                    </span>
                  ),
                },
                {
                  value: 'list',
                  label: (
                    <span className="segment-label">
                      <UnorderedListOutlined />
                      列表
                    </span>
                  ),
                },
                {
                  value: 'gantt',
                  label: (
                    <span className="segment-label">
                      <ProjectOutlined />
                      甘特图
                    </span>
                  ),
                },
              ]}
            />
            <Button
              className="topbar-icon-btn"
              type="text"
              size="small"
              icon={<ReloadOutlined spin={loadingProject} />}
              onClick={() => void refreshActive()}
              disabled={!project}
              aria-label="重新读取当前项目"
            />
            <Dropdown
              menu={{ items: moreItems, onClick: handleMoreClick }}
              trigger={['click']}
              placement="bottomRight"
              disabled={!project}
            >
              <Button
                className="topbar-icon-btn"
                type="text"
                size="small"
                icon={<MoreOutlined />}
                disabled={!project}
                aria-label="更多操作"
              />
            </Dropdown>
          </>
        )}
      </div>
      </header>

      <Modal
        open={vaultRenameOpen}
        title="重命名资料"
        okText="保存"
        cancelText="取消"
        confirmLoading={vaultRenameBusy}
        onOk={() => void submitVaultRename()}
        onCancel={() => {
          if (!vaultRenameBusy) setVaultRenameOpen(false);
        }}
        width={400}
      >
        <Input
          autoFocus
          value={vaultRenameValue}
          onChange={(event) => setVaultRenameValue(event.target.value)}
          placeholder="资料名称（即文件名）"
          maxLength={80}
          onPressEnter={() => void submitVaultRename()}
        />
      </Modal>
    </>
  );
}
