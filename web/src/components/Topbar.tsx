import { useEffect, useMemo, useRef, useState } from 'react';
import { App as AntApp, Button, Dropdown, Input, Modal, type MenuProps } from 'antd';
import {
  AppstoreOutlined,
  CodeOutlined,
  ColumnWidthOutlined,
  DashboardOutlined,
  EditOutlined,
  FilePdfOutlined,
  FileAddOutlined,
  FileExcelOutlined,
  FileMarkdownOutlined,
  FileTextOutlined,
  FileWordOutlined,
  FolderAddOutlined,
  FolderOpenOutlined,
  LockOutlined,
  MenuFoldOutlined,
  MenuOutlined,
  MenuUnfoldOutlined,
  MoreOutlined,
  PlusOutlined,
  PrinterOutlined,
  PushpinOutlined,
  SaveOutlined,
  SwapOutlined,
  WarningOutlined,
} from '@ant-design/icons';
import { isLockedProjectStatus } from '@wbs/shared';
import { api } from '../api';
import { resolveOverviewTab, useStore, type SidebarMode, type ViewMode } from '../store';
import { buildOverviewDocument, buildViewDocument } from '../lib/exportDoc';
import { buildGanttWorkbook } from '../lib/ganttSheet';
import {
  buildVaultNoteHtml,
  buildVaultPlainMarkdown,
  vaultExportFilename,
} from '../lib/vaultExport';
import { buildVaultNoteDocx } from '../lib/vaultDocx';
import { buildExternalMarkdownHtml, printHtmlDocument } from '../lib/markdownExport';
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
    view: state.view === 'detail' ? 'list' : state.view,
    filters: state.filters,
    boardTypes: state.boardTypes,
    collapsed: state.collapsed,
    listColumns: state.listColumns,
    appearance: state.appearance,
    brandTitle: state.brand.title,
    statuses: state.statuses,
  });
}

/** 任务视图入口：与「详情」互斥，同属一条导航轨道。 */
const TASK_VIEWS: Array<{ key: ViewMode; label: string }> = [
  { key: 'board', label: '看板' },
  { key: 'list', label: '列表' },
  { key: 'gantt', label: '甘特图' },
];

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
  const view = useStore((state) => state.view);
  const setView = useStore((state) => state.setView);
  const openProjectEdit = useStore((state) => state.openProjectEdit);
  const openNewSection = useStore((state) => state.openNewSection);
  const sidebarCollapsed = useStore((state) => state.sidebarCollapsed);
  const sidebarAutoHide = useStore((state) => state.sidebarAutoHide);
  const sidebarOnRight = useStore(
    (state) => (state.appearance.sidebarPosition ?? 'left') === 'right',
  );
  const setSidebarMode = useStore((state) => state.setSidebarMode);
  const showOverview = useStore((state) => state.showOverview);
  const projects = useStore((state) => state.projects);
  const overviewTabRaw = useStore((state) => state.overviewTab);
  const setOverviewTab = useStore((state) => state.setOverviewTab);
  const overviewFocusCount = useMemo(
    () => projects.reduce((total, item) => total + (item.focusTasks?.length ?? 0), 0),
    [projects],
  );
  const overviewTab = resolveOverviewTab(overviewTabRaw, overviewFocusCount);
  const showOverviewKpis = useStore((state) => state.appearance.showOverviewKpis !== false);
  const setAppearance = useStore((state) => state.setAppearance);
  const { message, modal } = AntApp.useApp();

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
  const limitLineWidth = useStore((state) => state.vault.limitLineWidth !== false);
  const setVault = useStore((state) => state.setVault);
  const vaultCanUndo = useStore((state) => state.vaultCanUndo);
  const vaultCanRedo = useStore((state) => state.vaultCanRedo);
  const requestVaultInsertImages = useStore((state) => state.requestVaultInsertImages);
  const requestVaultToggleImageFold = useStore((state) => state.requestVaultToggleImageFold);
  const requestVaultReplace = useStore((state) => state.requestVaultReplace);
  const requestVaultUndo = useStore((state) => state.requestVaultUndo);
  const requestVaultRedo = useStore((state) => state.requestVaultRedo);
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

  const isMarkdown = page === 'markdown';
  const markdownTabs = useStore((state) => state.markdownTabs);
  const markdownActiveId = useStore((state) => state.markdownActiveId);
  const markdownSaving = useStore((state) => state.markdownSaving);
  const markdownCanUndo = useStore((state) => state.markdownCanUndo);
  const markdownCanRedo = useStore((state) => state.markdownCanRedo);
  const markdownLimitLineWidth = useStore((state) => state.markdownLimitLineWidth);
  const setMarkdownLimitLineWidth = useStore((state) => state.setMarkdownLimitLineWidth);
  const beginMarkdownEdit = useStore((state) => state.beginMarkdownEdit);
  const cancelMarkdownEdit = useStore((state) => state.cancelMarkdownEdit);
  const toggleMarkdownSource = useStore((state) => state.toggleMarkdownSource);
  const requestMarkdownUndo = useStore((state) => state.requestMarkdownUndo);
  const requestMarkdownRedo = useStore((state) => state.requestMarkdownRedo);
  const activeMarkdownTab =
    markdownTabs.find((tab) => tab.id === markdownActiveId) ?? null;
  const markdownDirty = activeMarkdownTab
    ? activeMarkdownTab.content !== activeMarkdownTab.savedContent
    : false;
  const [markdownExporting, setMarkdownExporting] = useState(false);

  const requestCancelMarkdownEdit = () => {
    if (!activeMarkdownTab) return;
    const tabId = activeMarkdownTab.id;
    if (!markdownDirty) {
      cancelMarkdownEdit(tabId);
      return;
    }
    modal.confirm({
      title: '放弃未保存的修改？',
      content: '取消后，本次编辑的内容不会保存。',
      okText: '放弃修改',
      cancelText: '继续编辑',
      okButtonProps: { danger: true },
      onOk: () => cancelMarkdownEdit(tabId),
    });
  };

  const runMarkdownSave = async (tabId: string, asNew = false) => {
    const state = useStore.getState();
    if (state.markdownSaving) return;
    try {
      const saved = await state.saveMarkdownTab(
        tabId,
        asNew ? { asNew: true } : undefined,
      );
      if (saved) {
        message.success(asNew ? '已另存为新的 Markdown 文件' : '已保存');
      }
    } catch (error) {
      message.error(
        error instanceof Error ? error.message : asNew ? '另存为失败' : '保存失败',
      );
    }
  };

  const runMarkdownOpen = async () => {
    try {
      const summary = await useStore.getState().openMarkdownPicker();
      if (!summary) return;
      const opened = summary.added + summary.activated;
      if (summary.skipped.length) {
        const detail = summary.skipped
          .slice(0, 3)
          .map((item) => (item.name ? `${item.name}（${item.reason}）` : item.reason))
          .join('、');
        const more = summary.skipped.length > 3 ? ` 等 ${summary.skipped.length} 个` : '';
        if (opened > 0) message.warning(`已打开 ${opened} 份文档，跳过：${detail}${more}`);
        else message.error(`无法打开：${detail}${more}`);
      }
    } catch (error) {
      message.error(error instanceof Error ? error.message : '打开文件失败');
    }
  };

  const runMarkdownExport = (kind: 'html' | 'pdf' | 'print') => {
    const state = useStore.getState();
    const tab = state.markdownTabs.find((item) => item.id === state.markdownActiveId);
    if (!tab || markdownExporting) return;
    setMarkdownExporting(true);
    void (async () => {
      const label =
        kind === 'html'
          ? '正在生成 HTML…'
          : kind === 'pdf'
            ? '正在生成 PDF…'
            : '正在准备打印…';
      const hide = message.loading(label, 0);
      let hidden = false;
      const closeLoading = () => {
        if (hidden) return;
        hidden = true;
        hide();
      };
      try {
        const doc = await buildExternalMarkdownHtml(
          tab.fileName,
          tab.content,
          state.brand.title,
        );
        if (kind === 'html') {
          downloadBlob(
            new Blob([doc.html], { type: 'text/html;charset=utf-8' }),
            `${doc.name}.html`,
          );
          closeLoading();
          message.success('已导出为 HTML');
        } else if (kind === 'pdf') {
          const pdf = await api.exportPdfFromHtml(doc.html, doc.name);
          downloadBlob(pdf, `${doc.name}.pdf`);
          closeLoading();
          message.success('PDF 已导出');
        } else {
          closeLoading();
          await printHtmlDocument(doc.html);
        }
      } catch (error) {
        closeLoading();
        message.error(
          error instanceof Error
            ? error.message
            : kind === 'html'
              ? 'HTML 导出失败'
              : kind === 'pdf'
                ? 'PDF 导出失败'
                : '打印失败',
        );
      } finally {
        setMarkdownExporting(false);
      }
    })();
  };

  const markdownMenuLabel = (label: string, shortcut?: string) => (
    <span className="md-menu-label">
      <span>{label}</span>
      {shortcut ? <span className="md-menu-kbd">{shortcut}</span> : null}
    </span>
  );

  const markdownMoreItems: MenuProps['items'] = [
    {
      key: 'md-open',
      icon: <FolderOpenOutlined />,
      label: markdownMenuLabel('打开文件', 'Ctrl O'),
    },
    {
      key: 'md-save',
      icon: <SaveOutlined />,
      label: markdownMenuLabel('保存', 'Ctrl S'),
      disabled: !activeMarkdownTab || !markdownDirty || markdownSaving,
    },
    {
      key: 'md-save-as',
      icon: <FileAddOutlined />,
      label: markdownMenuLabel('另存为', 'Ctrl Shift S'),
      disabled: !activeMarkdownTab || markdownSaving,
    },
    { type: 'divider' },
    {
      key: 'md-export-html',
      icon: <CodeOutlined />,
      label: markdownMenuLabel('另存为 HTML'),
      disabled: !activeMarkdownTab || markdownExporting,
    },
    {
      key: 'md-export-pdf',
      icon: <FilePdfOutlined />,
      label: markdownMenuLabel('另存为 PDF'),
      disabled: !activeMarkdownTab || markdownExporting,
    },
    { type: 'divider' },
    {
      key: 'md-print',
      icon: <PrinterOutlined />,
      label: markdownMenuLabel('打印', 'Ctrl P'),
      disabled: !activeMarkdownTab || markdownExporting,
    },
  ];

  const handleMarkdownMoreClick: MenuProps['onClick'] = ({ key }) => {
    const state = useStore.getState();
    const tab = state.markdownTabs.find((item) => item.id === state.markdownActiveId);
    if (key === 'md-open') {
      void runMarkdownOpen();
      return;
    }
    if (!tab) return;
    if (key === 'md-save') {
      void runMarkdownSave(tab.id);
      return;
    }
    if (key === 'md-save-as') {
      void runMarkdownSave(tab.id, true);
      return;
    }
    if (key === 'md-export-html') {
      runMarkdownExport('html');
      return;
    }
    if (key === 'md-export-pdf') {
      runMarkdownExport('pdf');
      return;
    }
    if (key === 'md-print') runMarkdownExport('print');
  };

  // Markdown 页全局快捷键：Ctrl+O 打开、Ctrl+S 保存、Ctrl+Shift+S 另存为、Ctrl+P 打印。
  // 编辑器内的 Ctrl+S / Ctrl+Shift+S 由 CodeMirror 最高优先级处理器先行接管（defaultPrevented）。
  const markdownShortcutsRef = useRef({
    open: () => {},
    save: () => {},
    saveAs: () => {},
    print: () => {},
  });
  markdownShortcutsRef.current = {
    open: () => void runMarkdownOpen(),
    save: () => {
      const state = useStore.getState();
      const tab = state.markdownTabs.find((item) => item.id === state.markdownActiveId);
      if (tab) void runMarkdownSave(tab.id);
    },
    saveAs: () => {
      const state = useStore.getState();
      const tab = state.markdownTabs.find((item) => item.id === state.markdownActiveId);
      if (tab) void runMarkdownSave(tab.id, true);
    },
    print: () => runMarkdownExport('print'),
  };

  useEffect(() => {
    if (!isMarkdown) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.altKey) return;
      if (!(event.ctrlKey || event.metaKey)) return;
      const key = event.key.toLowerCase();
      if (key !== 'o' && key !== 's' && key !== 'p') return;
      event.preventDefault();
      if (key === 'o') {
        markdownShortcutsRef.current.open();
      } else if (key === 's') {
        if (event.shiftKey) markdownShortcutsRef.current.saveAs();
        else markdownShortcutsRef.current.save();
      } else {
        markdownShortcutsRef.current.print();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isMarkdown]);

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
    } catch (error) {
      if ((error as { code?: string }).code === 'vault_locked') {
        message.warning('安全堡垒已锁定，请重新输入密码');
      } else {
        message.error(error instanceof Error ? error.message : '保存失败');
      }
    }
  };

  const [vaultExporting, setVaultExporting] = useState(false);

  const vaultMoreItems: MenuProps['items'] = [
    {
      key: 'vault-edit',
      icon: <EditOutlined />,
      label: '编辑',
      disabled: !canEditVaultNote || vaultEditing,
    },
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
    { type: 'divider' },
    {
      key: 'vault-export-md',
      icon: <FileMarkdownOutlined />,
      label: '另存为 Markdown（明文）',
      disabled: !canEditVaultNote || vaultExporting,
    },
    {
      key: 'vault-export-word',
      icon: <FileWordOutlined />,
      label: '另存为 Word',
      disabled: !canEditVaultNote || vaultExporting,
    },
  ];

  const handleVaultMoreClick: MenuProps['onClick'] = ({ key }) => {
    if (key === 'vault-edit') {
      if (canEditVaultNote && !vaultEditing) beginVaultEdit();
      return;
    }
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
    const title = activeVaultNote.title || '安全堡垒资料';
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
      return;
    }
    if (key === 'vault-export-md') {
      const { markdown, images } = buildVaultPlainMarkdown(vaultNoteContent);
      const name = vaultExportFilename(title);
      const save = () => {
        downloadBlob(
          new Blob([markdown], { type: 'text/markdown;charset=utf-8' }),
          `${name}.md`,
        );
        message.success('已导出为明文 Markdown');
      };
      if (!images.length) {
        save();
        return;
      }
      const preview = images.slice(0, 5).join('、');
      const more = images.length > 5 ? ` 等 ${images.length} 张` : '';
      modal.confirm({
        title: '文档中包含图片',
        icon: <WarningOutlined />,
        content: (
          <div className="vault-export-warn">
            <p>明文 Markdown 中图片只提供占位符，无法导出图片本身。</p>
            <p>
              共 {images.length} 张图片：{preview}
              {more}。
            </p>
            <p>是否继续另存为明文 Markdown？</p>
          </div>
        ),
        okText: '继续导出',
        cancelText: '取消',
        onOk: save,
      });
      return;
    }
    if (key === 'vault-export-word') {
      setVaultExporting(true);
      void (async () => {
        const hide = message.loading('正在生成 Word…', 0);
        try {
          const doc = await buildVaultNoteDocx(title, vaultNoteContent, brandTitle);
          downloadBlob(doc.blob, `${doc.name}.docx`);
          hide();
          message.success('已导出为 Word');
        } catch (error) {
          hide();
          message.error(error instanceof Error ? error.message : 'Word 导出失败');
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
      const renamed = await api.vaultRenameNote(activeVaultNote.id, next);
      await loadVaultState();
      if (renamed.id !== activeVaultNote.id) {
        const state = useStore.getState();
        if (state.vaultActiveNoteId === activeVaultNote.id) state.openVaultNote(renamed.id);
      }
      setVaultRenameOpen(false);
      message.success('已重命名');
    } catch (error) {
      message.error(error instanceof Error ? error.message : '重命名失败');
    } finally {
      setVaultRenameBusy(false);
    }
  };

  const isOverview = page === 'overview';
  const isVault = page === 'vault';

  const [overviewExporting, setOverviewExporting] = useState(false);
  const overviewMoreItems: MenuProps['items'] = [
    {
      key: 'toggle-overview-tab',
      icon: <SwapOutlined />,
      label: `切换到${overviewTab === 'focus' ? '历史快讯' : '今日关注'}`,
    },
    {
      key: 'toggle-overview-kpis',
      icon: <DashboardOutlined />,
      label: showOverviewKpis ? '隐藏总览指标卡' : '显示总览指标卡',
    },
    ...(vaultEnabled
      ? ([
          {
            key: 'enter-vault',
            icon: <LockOutlined />,
            label: '进入安全堡垒',
          },
        ] satisfies NonNullable<MenuProps['items']>)
      : []),
    { type: 'divider' as const },
    {
      key: 'overview-export-html',
      icon: <CodeOutlined />,
      label: '另存为 HTML',
      disabled: overviewExporting,
    },
    {
      key: 'overview-export-pdf',
      icon: <FilePdfOutlined />,
      label: '另存为 PDF',
      disabled: overviewExporting,
    },
  ];

  const handleOverviewMoreClick: MenuProps['onClick'] = ({ key }) => {
    if (key === 'toggle-overview-tab') {
      setOverviewTab(overviewTab === 'focus' ? 'projects' : 'focus');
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
    if (key !== 'overview-export-html' && key !== 'overview-export-pdf') return;
    const state = useStore.getState();
    const focusTotal = state.projects.reduce(
      (total, item) => total + (item.focusTasks?.length ?? 0),
      0,
    );
    const doc = buildOverviewDocument({
      projects: state.projects,
      folders: state.folders,
      tab: resolveOverviewTab(state.overviewTab, focusTotal),
      showKpis: state.appearance.showOverviewKpis !== false,
      appearance: state.appearance,
      brandTitle: state.brand.title,
      statuses: state.statuses,
    });
    if (key === 'overview-export-html') {
      downloadBlob(
        new Blob([doc.html], { type: 'text/html;charset=utf-8' }),
        `${doc.name}.html`,
      );
      message.success('已导出总览为 HTML');
      return;
    }
    if (overviewExporting) return;
    setOverviewExporting(true);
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
      } finally {
        setOverviewExporting(false);
      }
    })();
  };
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
      label: '返回项目总览',
    },
    {
      key: 'toggle-overview-kpis',
      icon: <DashboardOutlined />,
      label: showOverviewKpis ? '隐藏总览指标卡' : '显示总览指标卡',
    },
    ...(vaultEnabled
      ? ([
          {
            key: 'enter-vault',
            icon: <LockOutlined />,
            label: '进入安全堡垒',
          },
        ] satisfies NonNullable<MenuProps['items']>)
      : []),
    { type: 'divider' },
    {
      key: 'new-task',
      disabled: locked,
      icon: <PlusOutlined />,
      label: '新建任务',
    },
    { key: 'new-section', icon: <FolderAddOutlined />, label: '新建分组', disabled: locked },
    { type: 'divider' },
    { key: 'open-file', icon: <FileTextOutlined />, label: '打开任务 Markdown 源文件', disabled: locked },
    { key: 'open-folder', icon: <FolderOpenOutlined />, label: '打开文件目录' },
    { type: 'divider' },
    { key: 'export-html', icon: <CodeOutlined />, label: '另存为 HTML' },
    { key: 'export-pdf', icon: <FilePdfOutlined />, label: '另存为 PDF' },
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
              <span className="topbar-title-count">
                {overviewTab === 'focus'
                  ? `${overviewFocusCount} 项标记`
                  : `${projects.length} 个项目`}
              </span>
            </div>
          ) : isMarkdown ? (
            <div className="topbar-title-row">
              <h1>Markdown</h1>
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
                {activeVaultNote?.title ?? '安全堡垒'}
              </h1>
            </div>
          ) : (
            <div className="topbar-title-row">
              <h1
                className="project-title-click"
                role="button"
                tabIndex={0}
                onClick={() => project && openProjectEdit()}
                onKeyDown={(event) => {
                  if ((event.key === 'Enter' || event.key === ' ') && project) {
                    event.preventDefault();
                    openProjectEdit();
                  }
                }}
              >
                {project?.name ?? 'WBS 工作台'}
              </h1>
              {project?.code ? <span className="code-chip">{project.code}</span> : null}
              <ProjectStatusChip status={project?.status} />
              {locked ? <span className="readonly-chip">只读</span> : null}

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
        {isMarkdown ? (
          <>
            {activeMarkdownTab ? (
              <Button
                className={`vault-top-action${
                  activeMarkdownTab.editing ? '' : ' vault-edit-hover'
                }${markdownLimitLineWidth ? ' is-active' : ''}`}
                size="small"
                aria-pressed={markdownLimitLineWidth}
                aria-label={markdownLimitLineWidth ? '取消限制行宽' : '限制行宽'}
                onClick={() => setMarkdownLimitLineWidth(!markdownLimitLineWidth)}
              >
                限制行宽
              </Button>
            ) : null}
            {activeMarkdownTab ? (
              activeMarkdownTab.editing ? (
                <>
                  <Button
                    className="vault-top-action"
                    size="small"
                    disabled={!markdownCanUndo}
                    onClick={requestMarkdownUndo}
                    aria-label="撤销"
                  >
                    撤销
                  </Button>
                  <Button
                    className="vault-top-action"
                    size="small"
                    disabled={!markdownCanRedo}
                    onClick={requestMarkdownRedo}
                    aria-label="恢复"
                  >
                    恢复
                  </Button>
                  <Button
                    className="vault-top-action"
                    size="small"
                    onClick={() => toggleMarkdownSource(activeMarkdownTab.id)}
                  >
                    {activeMarkdownTab.source ? '编辑视图' : '源码视图'}
                  </Button>
                  <Button
                    className="vault-top-action"
                    size="small"
                    onClick={requestCancelMarkdownEdit}
                  >
                    取消
                  </Button>
                  <Button
                    className="vault-top-action"
                    type="primary"
                    size="small"
                    loading={markdownSaving}
                    disabled={!markdownDirty}
                    onClick={() => void runMarkdownSave(activeMarkdownTab.id)}
                  >
                    保存
                  </Button>
                </>
              ) : (
                <Button
                  className="vault-top-action vault-edit-hover"
                  size="small"
                  onClick={() => beginMarkdownEdit(activeMarkdownTab.id)}
                >
                  编辑
                </Button>
              )
            ) : null}
            <Dropdown
              menu={{ items: markdownMoreItems, onClick: handleMarkdownMoreClick }}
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
          </>
        ) : isVault ? (
          <>
            {canEditVaultNote ? (
              <Button
                className={`vault-top-action${vaultEditing ? '' : ' vault-edit-hover'}${
                  limitLineWidth ? ' is-active' : ''
                }`}
                size="small"
                aria-pressed={limitLineWidth}
                aria-label={limitLineWidth ? '取消限制行宽' : '限制行宽'}
                onClick={() => setVault({ limitLineWidth: !limitLineWidth })}
              >
                限制行宽
              </Button>
            ) : null}
            {canEditVaultNote ? (
              vaultEditing ? (
                <>
                  <Button
                    className="vault-top-action"
                    size="small"
                    disabled={!vaultCanUndo}
                    onClick={requestVaultUndo}
                    aria-label="撤销"
                  >
                    撤销
                  </Button>
                  <Button
                    className="vault-top-action"
                    size="small"
                    disabled={!vaultCanRedo}
                    onClick={requestVaultRedo}
                    aria-label="恢复"
                  >
                    恢复
                  </Button>
                  <Button
                    className="vault-top-action"
                    size="small"
                    onClick={requestVaultReplace}
                  >
                    批量替换
                  </Button>
                  <Button
                    className="vault-top-action"
                    size="small"
                    onClick={requestVaultInsertImages}
                  >
                    插入图片
                  </Button>
                  <Button
                    className="vault-top-action"
                    size="small"
                    onClick={requestVaultToggleImageFold}
                  >
                    {vaultImageFolded ? '源码视图' : '编辑视图'}
                  </Button>
                  <Button
                    className="vault-top-action"
                    size="small"
                    onClick={requestCancelVaultEdit}
                  >
                    取消
                  </Button>
                  <Button
                    className="vault-top-action"
                    type="primary"
                    size="small"
                    loading={vaultNoteSaving}
                    disabled={!vaultDirty}
                    onClick={() => void submitVaultSave()}
                  >
                    保存
                  </Button>
                </>
              ) : (
                <Button
                  className="vault-top-action vault-edit-hover"
                  size="small"
                  onClick={beginVaultEdit}
                >
                  编辑
                </Button>
              )
            ) : null}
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
          <>
            <div className="page-nav" role="tablist" aria-label="总览内容">
              <button
                type="button"
                role="tab"
                aria-selected={overviewTab === 'focus'}
                className={`page-nav-item${overviewTab === 'focus' ? ' is-on' : ''}`}
                onClick={() => setOverviewTab('focus')}
              >
                今日关注
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={overviewTab === 'projects'}
                className={`page-nav-item${overviewTab === 'projects' ? ' is-on' : ''}`}
                onClick={() => setOverviewTab('projects')}
              >
                历史快讯
              </button>
            </div>
            <Dropdown
              menu={{ items: overviewMoreItems, onClick: handleOverviewMoreClick }}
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
          </>
        ) : (
          <>
            <div className="page-nav" role="tablist" aria-label="项目导航">
              <button
                type="button"
                role="tab"
                aria-selected={view === 'detail'}
                className={`page-nav-item${view === 'detail' ? ' is-on' : ''}`}
                onClick={() => setView('detail')}
                disabled={!project}
              >
                详情
              </button>
              <span className="page-nav-div" aria-hidden="true" />
              {TASK_VIEWS.map((item) => (
                <button
                  key={item.key}
                  type="button"
                  role="tab"
                  aria-selected={view === item.key}
                  className={`page-nav-item${view === item.key ? ' is-on' : ''}`}
                  onClick={() => setView(item.key)}
                  disabled={!project}
                >
                  {item.label}
                </button>
              ))}
            </div>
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
        title="重命名"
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
