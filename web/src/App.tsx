import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { Alert, Button, Drawer, Skeleton } from 'antd';
import { findTask, isLockedProjectStatus, type AppSettings } from '@wbs/shared';
import { SIDEBAR_DEFAULT_WIDTH, useStore } from './store';
import { groupBySection } from './lib/filters';
import { DEFAULT_PRIVACY_MODE } from './lib/settings';
import { matchesShortcut } from './lib/shortcuts';
import Sidebar from './components/Sidebar';
import Topbar from './components/Topbar';
import ProjectView from './components/ProjectView';
import OverviewPage from './components/OverviewPage';
import TaskDrawer from './components/TaskDrawer';
import NewTaskModal from './components/NewTaskModal';
import NewProjectModal from './components/NewProjectModal';
import NewFolderModal from './components/NewFolderModal';
import ProjectEditModal from './components/ProjectEditModal';
import ProjectDetailModal from './components/ProjectDetailModal';
import SettingsModal from './components/SettingsModal';
import PrivacyVeil from './components/PrivacyVeil';
import VaultPage from './components/VaultPage';
import MarkdownPage from './components/MarkdownPage';
import { Onboarding } from './components/EmptyStates';

function LoadingState() {
  return (
    <div className="loading-state">
      <Skeleton active title={{ width: 260 }} paragraph={{ rows: 2 }} />
      <div className="loading-cards">
        <div className="loading-card" />
        <div className="loading-card" />
        <div className="loading-card" />
      </div>
      <Skeleton active paragraph={{ rows: 6 }} />
    </div>
  );
}

export default function App() {
  const init = useStore((state) => state.init);
  const page = useStore((state) => state.page);
  const project = useStore((state) => state.project);
  const projects = useStore((state) => state.projects);
  const loadingProject = useStore((state) => state.loadingProject);
  const loadingProjects = useStore((state) => state.loadingProjects);
  const error = useStore((state) => state.error);
  const dataDir = useStore((state) => state.dataDir);
  const sidebarCollapsed = useStore((state) => state.sidebarCollapsed);
  const sidebarAutoHide = useStore((state) => state.sidebarAutoHide);
  const sidebarWidth = useStore((state) => state.sidebarWidth);
  const setSidebarWidth = useStore((state) => state.setSidebarWidth);
  const sidebarPosition = useStore((state) => state.appearance.sidebarPosition ?? 'left');
  const sidebarOnRight = sidebarPosition === 'right';
  const brand = useStore((state) => state.brand);
  const privacyEnabled = useStore((state) => state.appearance.privacyEnabled === true);
  const privacyMode = useStore((state) => state.appearance.privacyMode ?? DEFAULT_PRIVACY_MODE);
  const privacyTimerEnabled = useStore((state) => state.appearance.privacyTimerEnabled === true);
  const privacyIdleMinutes = useStore((state) => state.appearance.privacyIdleMinutes ?? 5);
  const [privacyActive, setPrivacyActive] = useState(false);
  const [navOpen, setNavOpen] = useState(false);
  // Auto-hide mode: the sidebar leaves the layout and only slides in while the
  // pointer sits on the left edge (or on the panel itself). The sidebar shortcut
  // reveals it temporarily; moving into the panel or clicking outside dismisses
  // that temporary state, while pressing the shortcut again also hides it.
  const [sidebarPeek, setSidebarPeek] = useState(false);
  const [sidebarPeekPinned, setSidebarPeekPinned] = useState(false);
  const resizeRef = useRef<{ startX: number; startWidth: number } | null>(null);

  // Drag the 4px handle on the sidebar's right edge to widen/narrow it.
  const startResize = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    resizeRef.current = { startX: event.clientX, startWidth: sidebarWidth };
    document.body.classList.add('is-resizing-sidebar');

    const onMove = (moveEvent: PointerEvent) => {
      const start = resizeRef.current;
      if (!start) return;
      const delta = moveEvent.clientX - start.startX;
      // 右侧停靠时手柄在侧栏左边：向左拖才是变宽。
      setSidebarWidth(start.startWidth + (sidebarOnRight ? -delta : delta));
    };
    const onUp = () => {
      resizeRef.current = null;
      document.body.classList.remove('is-resizing-sidebar');
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  const sidebarResizer = (
    <div
      className="sidebar-resizer"
      role="separator"
      aria-orientation="vertical"
      aria-label="拖动调整项目栏宽度"
      title="拖动调整宽度，双击恢复默认"
      onPointerDown={startResize}
      onDoubleClick={() => setSidebarWidth(SIDEBAR_DEFAULT_WIDTH)}
    />
  );

  useEffect(() => {
    if (!sidebarAutoHide) {
      setSidebarPeek(false);
      setSidebarPeekPinned(false);
      return;
    }
    // Track the pointer globally: opening is limited to the 12px edge strip,
    // while closing waits until the pointer leaves the whole panel. A global
    // listener also survives the panel sliding in under a still cursor, which
    // per-element mouseenter/mouseleave does not.
    const PANEL_WIDTH = sidebarWidth;
    const EDGE = 12;
    const onMove = (event: MouseEvent) => {
      // 今日关注滚动按钮与侧栏热区重叠：此时暂不 peek，避免误触。
      const guard = sidebarOnRight ? 'wbs-focus-right-edge' : 'wbs-focus-left-edge';
      if (document.body.classList.contains(guard)) {
        setSidebarPeek(false);
        setSidebarPeekPinned(false);
        return;
      }
      const x = event.clientX;
      const fromEdge = sidebarOnRight
        ? window.innerWidth - x
        : x;
      // 快捷键调出后，指针在侧栏外移动不收起（避免从页面中央移向侧栏时半路消失）；
      // 一旦进入侧栏就转为常规悬停态，之后移出侧栏即收起。
      if (sidebarPeekPinned) {
        if (fromEdge <= PANEL_WIDTH + 6) {
          setSidebarPeekPinned(false);
          setSidebarPeek(true);
        }
        return;
      }
      setSidebarPeek((previous) =>
        previous ? fromEdge < PANEL_WIDTH + 6 : fromEdge <= EDGE,
      );
    };
    window.addEventListener('mousemove', onMove);
    return () => window.removeEventListener('mousemove', onMove);
  }, [sidebarAutoHide, sidebarWidth, sidebarOnRight, sidebarPeekPinned]);

  // 快捷键临时调出侧栏后，点击侧栏外任意位置即收起；点侧栏内不收起。
  // 用捕获阶段，避免其他组件的 stopPropagation 吞掉这次点击。
  useEffect(() => {
    if (!sidebarAutoHide || !sidebarPeek) return;
    const onMouseDown = (event: MouseEvent) => {
      const target = event.target as HTMLElement | null;
      if (target?.closest('.desktop-sidebar')) return;
      setSidebarPeekPinned(false);
      setSidebarPeek(false);
    };
    document.addEventListener('mousedown', onMouseDown, true);
    return () => document.removeEventListener('mousedown', onMouseDown, true);
  }, [sidebarAutoHide, sidebarPeek]);

  useEffect(() => {
    void init();
  }, [init]);

  // 外部 Markdown 会话：离开/隐藏页面时立即落盘；仍有未保存修改时离开前提示。
  useEffect(() => {
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      const tabs = useStore.getState().markdownTabs;
      if (tabs.some((tab) => tab.content !== tab.savedContent)) {
        event.preventDefault();
        event.returnValue = '';
      }
    };
    const flush = () => useStore.getState().flushMarkdownSession();
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') flush();
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    window.addEventListener('pagehide', flush);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.removeEventListener('beforeunload', onBeforeUnload);
      window.removeEventListener('pagehide', flush);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, []);

  useEffect(() => {
    // `?nostream=1` is an escape hatch for headless screenshots or browsers
    // where an idle SSE connection is undesirable. Normal usage always streams.
    if (new URLSearchParams(window.location.search).has('nostream')) return;

    const source = new EventSource('/api/events');
    let timer: number | undefined;

    source.onmessage = (event) => {
      let payload: { type?: string; settings?: AppSettings } = {};
      try {
        payload = event.data ? JSON.parse(event.data) : {};
      } catch {
        /* non-JSON frames are just keep-alives */
      }
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        // Settings changed in another browser: apply instantly, no refetch.
        if (payload.type === 'settings-changed' && payload.settings) {
          useStore.getState().applyRemoteSettings(payload.settings);
          return;
        }
        void useStore.getState().refreshAll();
      }, 280);
    };

    return () => {
      window.clearTimeout(timer);
      source.close();
    };
  }, []);

  useEffect(() => {
    const brandTitle = brand.title || 'WBS 工作台';
    document.title =
      page === 'overview'
        ? `项目总览 · ${brandTitle}`
        : page === 'vault'
          ? `安全堡垒 · ${brandTitle}`
          : page === 'markdown'
            ? `Markdown · ${brandTitle}`
            : project
              ? `${project.name} · ${brandTitle}`
              : brandTitle;
  }, [page, project?.name, brand.title]);

  // One-shot deep link: /?project=…&task=… opens the task drawer.
  useEffect(() => {
    if (!project) return;
    const params = new URLSearchParams(window.location.search);
    const requested = params.get('task');
    if (!requested) return;

    params.delete('task');
    const url = new URL(window.location.href);
    url.search = params.toString();
    window.history.replaceState(null, '', url);

    if (findTask(project.roots, requested)) {
      useStore.getState().openTask(requested);
    }
  }, [project]);

  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const inTextField = !!target?.closest(
        'input, textarea, [contenteditable="true"], .ant-select, .ant-picker',
      );
      const state = useStore.getState();

      // 返回总览（默认 r / R，可自定义）：总览页切换标签，其他页返回项目总览。
      // Segmented 切换视图后焦点落在其内部隐藏 radio 上，这个不算文本框，需放行。
      if (
        matchesShortcut(event, state.shortcuts.overview) &&
        (!inTextField || !!target?.closest('.ant-segmented-item-input'))
      ) {
        event.preventDefault();
        if (state.page === 'overview') {
          const current = state.overviewTab === 'focus' ? 'focus' : 'projects';
          state.setOverviewTab(current === 'focus' ? 'projects' : 'focus');
        } else {
          state.revealSidebarSection('projects');
          state.showOverview();
        }
        // 主动失焦，避免键盘交互把残留焦点判定为 :focus-visible 而套出轮廓框。
        const focused = document.activeElement;
        if (focused instanceof HTMLElement) focused.blur();
        return;
      }

      // 页面脱敏（默认 h / H，可自定义）；脱敏态的任意键会在捕获阶段被拦截并解除。
      if (
        privacyEnabled &&
        matchesShortcut(event, state.shortcuts.privacy) &&
        !inTextField
      ) {
        event.preventDefault();
        setPrivacyActive(true);
        return;
      }

      // 总览指标卡（默认 g / G，可自定义），仅项目总览页响应，与设置页开关联动。
      if (
        state.page === 'overview' &&
        matchesShortcut(event, state.shortcuts.kpis) &&
        !inTextField
      ) {
        event.preventDefault();
        state.setAppearance({
          showOverviewKpis: state.appearance.showOverviewKpis === false,
        });
        return;
      }

      if (inTextField) {
        return;
      }

      // 侧边栏开关（默认 f / F，可自定义）：常驻与收起之间切换；自动隐藏模式下只在
      // 「临时调出 / 隐藏」间切换，不改变自动隐藏模式本身，也不影响边缘悬停唤出。
      if (matchesShortcut(event, state.shortcuts.sidebar)) {
        event.preventDefault();
        if (state.sidebarAutoHide) {
          if (sidebarPeek || sidebarPeekPinned) {
            setSidebarPeekPinned(false);
            setSidebarPeek(false);
          } else {
            setSidebarPeekPinned(true);
            setSidebarPeek(true);
          }
        } else {
          state.toggleSidebar();
        }
        return;
      }

      // 返回安全堡垒（默认 v / V，可自定义）；未解锁时进入解锁页，未启用安全堡垒时不响应。
      if (matchesShortcut(event, state.shortcuts.vault) && state.vault.enabled) {
        event.preventDefault();
        state.revealSidebarSection('vault');
        if (state.page !== 'vault') state.enterVault();
        return;
      }

      if (matchesShortcut(event, state.shortcuts.search) && !state.drawerTaskId) {
        event.preventDefault();
        document.getElementById('task-search')?.focus();
      }

      if (
        matchesShortcut(event, state.shortcuts.newTask) &&
        !state.drawerTaskId &&
        !state.createDraft.open &&
        state.project &&
        !isLockedProjectStatus(state.project?.status)
      ) {
        event.preventDefault();
        const sections = state.project.sections ?? [];
        if (!sections.length) {
          // 没有分组时维持原行为：建在根目录。
          state.openCreate(null);
        } else {
          // 有分组：从上往下找第一个展开的分组，跳过收起的；全收起时用第一个分组。
          const groups = groupBySection(state.project.roots, sections);
          const target =
            groups.find((group) => !state.collapsedGroups[group.key]) ?? groups[0];
          state.openCreateInSection(target?.key ?? '');
        }
      }
    };

    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [privacyEnabled, sidebarPeek, sidebarPeekPinned]);

  // 关闭脱敏功能时立刻恢复页面。
  useEffect(() => {
    if (!privacyEnabled) setPrivacyActive(false);
  }, [privacyEnabled]);

  // 进入脱敏状态（手动 h / 闲置计时）时，按设置决定是否立即锁定安全堡垒。
  // 关闭该设置时脱敏不触发锁定，解锁会话随浏览器关闭（sessionStorage 清空）失效。
  useEffect(() => {
    if (!privacyActive) return;
    const state = useStore.getState();
    if (state.vaultUnlocked && state.vault.lockOnPrivacy !== false) {
      void state.vaultLock();
    }
  }, [privacyActive]);

  // 脱敏态下任意键或任意点击解除；捕获阶段拦截，避免解除的同时误触按钮或卡片。
  useEffect(() => {
    if (!privacyActive) return;
    const clear = (event: Event) => {
      event.preventDefault();
      event.stopPropagation();
      setPrivacyActive(false);
    };
    const onKey = (event: KeyboardEvent) => clear(event);
    const onPointer = (event: PointerEvent) => clear(event);
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('pointerdown', onPointer, true);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('pointerdown', onPointer, true);
    };
  }, [privacyActive]);

  // 闲置计时：有键鼠活动就重新计时，到点自动脱敏。
  useEffect(() => {
    if (!privacyEnabled || !privacyTimerEnabled || privacyActive) return;
    const delay = privacyIdleMinutes * 60_000;
    let timer = window.setTimeout(() => setPrivacyActive(true), delay);
    const reset = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => setPrivacyActive(true), delay);
    };
    const events: Array<keyof WindowEventMap> = [
      'keydown',
      'pointerdown',
      'mousemove',
      'wheel',
      'touchstart',
      'scroll',
    ];
    for (const name of events) window.addEventListener(name, reset, { passive: true });
    return () => {
      window.clearTimeout(timer);
      for (const name of events) window.removeEventListener(name, reset);
    };
  }, [privacyEnabled, privacyTimerEnabled, privacyIdleMinutes, privacyActive]);

  const retry = () => {
    const state = useStore.getState();
    if (!state.projects.length) void state.init();
    else void state.refreshAll();
  };

  return (
    <div
      className={`app-shell${sidebarCollapsed ? ' sidebar-collapsed' : ''}${
        sidebarOnRight ? ' sidebar-right' : ''
      }`}
      style={{ '--sidebar-w': `${sidebarWidth}px` } as CSSProperties}
    >
      {sidebarAutoHide ? (
        <>
          <div
            className={`sidebar-hover-zone${sidebarOnRight ? ' hover-zone-right' : ''}`}
            aria-hidden="true"
            onMouseEnter={() => setSidebarPeek(true)}
          />
          <aside
            className={`sidebar desktop-sidebar sidebar-overlay${
              sidebarPeek ? ' is-peek' : ''
            }`}
          >
            <Sidebar />
            {sidebarResizer}
          </aside>
        </>
      ) : !sidebarCollapsed ? (
        <aside className="sidebar desktop-sidebar">
          <Sidebar />
          {sidebarResizer}
        </aside>
      ) : null}

      <main className="main">
        <Topbar
          onMenu={() => setNavOpen(true)}
          onCreate={() => useStore.getState().openCreate(null)}
        />

        <div className="content">
          <div className="content-inner">
            {page === 'markdown' ? (
              <MarkdownPage />
            ) : page === 'vault' ? (
              <VaultPage />
            ) : page === 'overview' ? (
              loadingProjects && !projects.length ? (
                <LoadingState />
              ) : error && !projects.length ? (
                <div className="error-state">
                  <Alert
                    type="error"
                    showIcon
                    message="加载失败"
                    description={error}
                    action={
                      <Button size="small" onClick={retry}>
                        重试
                      </Button>
                    }
                  />
                </div>
              ) : (
                <OverviewPage />
              )
            ) : error && !project ? (
              <div className="error-state">
                <Alert
                  type="error"
                  showIcon
                  message="加载失败"
                  description={error}
                  action={
                    <Button size="small" onClick={retry}>
                      重试
                    </Button>
                  }
                />
              </div>
            ) : loadingProject || (!project && loadingProjects) ? (
              <LoadingState />
            ) : project ? (
              <ProjectView />
            ) : (
              <Onboarding
                dataDir={dataDir}
                onRefresh={() => void useStore.getState().refreshAll()}
              />
            )}
          </div>
        </div>
      </main>

      <Drawer
        placement={sidebarOnRight ? 'right' : 'left'}
        open={navOpen}
        onClose={() => setNavOpen(false)}
        width={292}
        className="mobile-nav"
        styles={{ body: { padding: 0 }, header: { display: 'none' } }}
        title={null}
        closable={false}
      >
        <Sidebar onNavigate={() => setNavOpen(false)} />
      </Drawer>

      <TaskDrawer />
      <NewTaskModal />
      <NewProjectModal />
      <NewFolderModal />
      <ProjectEditModal />
      <ProjectDetailModal />
      <SettingsModal />
      <PrivacyVeil active={privacyActive} mode={privacyMode} />
    </div>
  );
}
