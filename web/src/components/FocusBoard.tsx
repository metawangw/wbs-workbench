import { App as AntApp, Button, Popover, Tooltip } from 'antd';
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import {
  BgColorsOutlined,
  CheckOutlined,
  CloseOutlined,
  LeftOutlined,
  PushpinFilled,
  PushpinOutlined,
  RightOutlined,
} from '@ant-design/icons';
import {
  DEFAULT_FOCUS_CARD_WIDTH,
  DEFAULT_HIGHLIGHT_SHAPE,
  dueBadge,
  dueDiff,
  isLockedProjectStatus,
  type FocusTask,
  type ProjectSummary,
} from '@wbs/shared';
import { useStore } from '../store';
import HighlightMark from './HighlightMark';
import { InlineMarkdown } from './atoms';

/** 鼠标进入看板左右多少像素内才显现对应滚动按钮。 */
const SCROLL_EDGE_ZONE = 72;

/** 每帧滚动像素数：约 96px/s，慢到能看清贴纸内容。 */
const SCROLL_STEP = 1.6;

/** 点击箭头后切换到快速档的倍数（约 336px/s）。 */
const SCROLL_FAST_MULTIPLIER = 3.5;

/** Soft paper colours used when a sticker has no explicit background. */
const PAPER_COLORS = [
  '#FFF3C4',
  '#E3EEFF',
  '#DFF5E5',
  '#FBE4EF',
  '#E9E4FF',
  '#FFE6D5',
  '#F1F5F9',
];

/** Stable paper colour per task id, so closing one note never recolours others. */
function paperIndex(id: string): number {
  let hash = 0;
  for (let index = 0; index < id.length; index++) {
    hash = (hash * 31 + id.charCodeAt(index)) % 9973;
  }
  return hash % PAPER_COLORS.length;
}

/** Pick light or dark ink so custom paper colours stay readable. */
function inkFor(background: string): string {
  const match = /^#([0-9a-f]{6})$/i.exec(background);
  if (!match) return '#1f2937';
  const value = Number.parseInt(match[1], 16);
  const r = (value >> 16) & 255;
  const g = (value >> 8) & 255;
  const b = value & 255;
  const luminance = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return luminance < 132 ? '#f8fafc' : '#1f2937';
}

function NoteActions({
  project,
  task,
  paper,
}: {
  project: ProjectSummary;
  task: FocusTask;
  paper: string;
}) {
  const setFocusColor = useStore((state) => state.setFocusColor);
  const toggleFocus = useStore((state) => state.toggleFocus);
  const { message } = AntApp.useApp();
  const locked = isLockedProjectStatus(project.status);

  const color = (next: string) => {
    if (locked) {
      message.info('项目已归档或终止，仅可修改项目信息');
      return;
    }
    void setFocusColor(project.id, task.id, next).catch((error: unknown) => {
      message.error(error instanceof Error ? error.message : '设置底色失败');
    });
  };

  const dismiss = () => {
    if (locked) {
      message.info('项目已归档或终止，仅可修改项目信息');
      return;
    }
    void toggleFocus(project.id, task.id, true)
      .then(() => message.success('已从今日关注移除'))
      .catch((error: unknown) => {
        message.error(error instanceof Error ? error.message : '移除失败');
      });
  };

  return (
    <span className="focus-note-actions" onClick={(event) => event.stopPropagation()}>
      <Popover
        trigger="click"
        placement="bottomRight"
        title="贴纸底色"
        content={
          <div className="focus-palette">
            <div className="focus-palette-grid">
              {PAPER_COLORS.map((option) => (
                <button
                  type="button"
                  key={option}
                  title={option}
                  className={`focus-palette-swatch${
                    paper.toLowerCase() === option.toLowerCase() ? ' is-active' : ''
                  }`}
                  style={{ background: option }}
                  onClick={() => color(option)}
                >
                  {paper.toLowerCase() === option.toLowerCase() ? <CheckOutlined /> : null}
                </button>
              ))}
            </div>
            <div className="focus-palette-foot">
              <label className="focus-palette-custom">
                自定义
                <input
                  type="color"
                  value={/^#[0-9a-f]{6}$/i.test(paper) ? paper : '#fff3c4'}
                  onChange={(event) => color(event.target.value)}
                />
              </label>
              <button type="button" className="focus-palette-reset" onClick={() => color('')}>
                自动
              </button>
            </div>
          </div>
        }
      >
        <button type="button" className="focus-note-icon" aria-label="设置贴纸底色" disabled={locked}>
          <BgColorsOutlined />
        </button>
      </Popover>
      <Tooltip title="从今日关注移除">
        <button
          type="button"
          className="focus-note-icon"
          aria-label="从今日关注移除"
          disabled={locked}
          onClick={dismiss}
        >
          <CloseOutlined />
        </button>
      </Tooltip>
    </span>
  );
}

function FocusNote({
  project,
  task,
  paper,
}: {
  project: ProjectSummary;
  task: FocusTask;
  paper: string;
}) {
  const openFocusTask = useStore((state) => state.openFocusTask);
  const toggleHighlight = useStore((state) => state.toggleHighlight);
  const highlightShape = useStore(
    (state) => state.appearance.highlightShape ?? DEFAULT_HIGHLIGHT_SHAPE,
  );
  const { message } = AntApp.useApp();
  const highlighted = Boolean(task.highlight);
  const locked = isLockedProjectStatus(project.status);
  const due = dueBadge(task.due);
  // 已完成任务沿用截止日算出的天数，显示为绿色「完成 N 天」。
  const overdueDays = due?.tone === 'danger' && task.due ? -dueDiff(task.due) : Number.NaN;
  const doneDaysLabel =
    task.done && !task.terminated && Number.isFinite(overdueDays) && overdueDays > 0
      ? `完成 ${overdueDays} 天`
      : null;
  const ink = inkFor(paper);

  const open = () => openFocusTask(project.id, task.id);

  return (
    <article
      className={`focus-note${task.done ? ' is-done' : ''}${
        task.terminated ? ' is-terminated' : ''
      }${highlighted ? ' is-highlighted' : ''}`}
      style={{ backgroundColor: paper, '--ink': ink } as CSSProperties}
      role="button"
      tabIndex={0}
      aria-label={`${task.code} ${task.title}`}
      onClick={open}
      onKeyDown={(event) => {
        if (event.target !== event.currentTarget) return;
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          open();
        }
      }}
    >
      <button
        type="button"
        className={`focus-tape${highlighted ? ' is-highlighted' : ''}`}
        aria-label={highlighted ? '取消着重标记' : '标记为着重'}
        aria-pressed={highlighted}
        onClick={(event) => {
          event.stopPropagation();
          if (locked) {
            message.info('项目已归档或终止，仅可修改项目信息');
            return;
          }
          void toggleHighlight(project.id, task.id, highlighted).catch((error: unknown) => {
            message.error(error instanceof Error ? error.message : '设置着重标记失败');
          });
        }}
        onKeyDown={(event) => {
          if (event.key === 'Enter' || event.key === ' ') event.stopPropagation();
        }}
      >
        <span className="focus-tape-shape focus-tape-plain" aria-hidden="true" />
        <HighlightMark
          shape={highlightShape}
          className="focus-tape-shape focus-tape-mark"
        />
      </button>

      <div className="focus-note-head">
        <span className="focus-note-code">{task.code}</span>
        {task.terminated ? (
          <span className="focus-note-done is-terminated">已终止</span>
        ) : task.done ? (
          <span className="focus-note-done">已完成</span>
        ) : null}
        <NoteActions project={project} task={task} paper={paper} />
      </div>

      <h3 className="focus-note-title" title={task.title}>
        {task.title}
      </h3>

      {task.latest ? (
        <p className="focus-note-latest" title={`${task.latestDate ?? ''} ${task.latest}`}>
          <InlineMarkdown text={task.latest} />
        </p>
      ) : null}

      <div className="focus-note-foot">
        {task.priority ? (
          <span className={`focus-note-priority tone-${task.priority.toLowerCase()}`}>
            {task.priority}
          </span>
        ) : null}
        {task.owner ? <span>@{task.owner}</span> : null}
        {doneDaysLabel ? (
          <span className="focus-note-due tone-done">{doneDaysLabel}</span>
        ) : due ? (
          <span className={`focus-note-due tone-${due.tone}`}>{due.label}</span>
        ) : null}
        {!task.owner && !due && !task.priority ? <span>—</span> : null}
      </div>
    </article>
  );
}

type ScrollEdge = 'left' | 'right' | null;

export default function FocusBoard({
  projects,
  onShowProjects,
}: {
  projects: ProjectSummary[];
  onShowProjects: () => void;
}) {
  const focusCardWidth = useStore((state) => state.appearance.focusCardWidth);
  const sidebarOnRight = useStore(
    (state) => (state.appearance.sidebarPosition ?? 'left') === 'right',
  );
  // 侧栏停靠侧的滚动按钮与自动隐藏热区重叠，需通知 App 暂缓 peek。
  const guardClass = sidebarOnRight ? 'wbs-focus-right-edge' : 'wbs-focus-left-edge';
  const columns = projects.filter((project) => (project.focusTasks?.length ?? 0) > 0);

  const wrapRef = useRef<HTMLDivElement>(null);
  const boardRef = useRef<HTMLDivElement>(null);
  const rafRef = useRef<number | null>(null);
  const speedRef = useRef(SCROLL_STEP);
  const [overflow, setOverflow] = useState(false);
  const [edge, setEdge] = useState<ScrollEdge>(null);
  const [fast, setFast] = useState(false);

  // 速度放在 ref 里，正在运行的 rAF 循环下一帧即可生效。
  useEffect(() => {
    speedRef.current = fast ? SCROLL_STEP * SCROLL_FAST_MULTIPLIER : SCROLL_STEP;
  }, [fast]);

  const stopScroll = useCallback(() => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
  }, []);

  const startScroll = useCallback(
    (direction: -1 | 1) => {
      if (rafRef.current !== null) return;
      const tick = () => {
        const board = boardRef.current;
        if (!board) {
          stopScroll();
          return;
        }
        const max = board.scrollWidth - board.clientWidth;
        const next = Math.max(0, Math.min(max, board.scrollLeft + direction * speedRef.current));
        board.scrollLeft = next;
        if ((direction < 0 && next <= 0) || (direction > 0 && next >= max)) {
          stopScroll();
          return;
        }
        rafRef.current = requestAnimationFrame(tick);
      };
      rafRef.current = requestAnimationFrame(tick);
    },
    [stopScroll],
  );

  useEffect(
    () => () => {
      stopScroll();
      document.body.classList.remove('wbs-focus-left-edge', 'wbs-focus-right-edge');
    },
    [stopScroll],
  );

  // 切换停靠侧时清掉上一次留下的标记，避免另一侧热区被永久抑制。
  useEffect(() => {
    document.body.classList.remove(
      sidebarOnRight ? 'wbs-focus-left-edge' : 'wbs-focus-right-edge',
    );
  }, [sidebarOnRight]);

  // 只有内容真的溢出时才渲染按钮；容器或列宽变化时重算。
  useEffect(() => {
    const board = boardRef.current;
    const wrap = wrapRef.current;
    if (!board || !wrap) return;
    const measure = () => {
      const next = board.scrollWidth > board.clientWidth + 1;
      setOverflow(next);
      if (!next) setEdge(null);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(board);
    observer.observe(wrap);
    board.addEventListener('scroll', measure, { passive: true });
    window.addEventListener('resize', measure);
    return () => {
      observer.disconnect();
      board.removeEventListener('scroll', measure);
      window.removeEventListener('resize', measure);
    };
  }, [columns.length, focusCardWidth]);

  const handlePointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const wrap = wrapRef.current;
    if (!wrap) return;
    const rect = wrap.getBoundingClientRect();
    const x = event.clientX - rect.left;
    const board = boardRef.current;
    if (!board || !overflow) {
      setEdge(null);
      document.body.classList.remove('wbs-focus-left-edge', 'wbs-focus-right-edge');
      return;
    }
    const max = board.scrollWidth - board.clientWidth;
    const canLeft = board.scrollLeft > 1;
    const canRight = board.scrollLeft < max - 1;
    const inLeftZone = canLeft && x <= SCROLL_EDGE_ZONE;
    const inRightZone = canRight && x >= rect.width - SCROLL_EDGE_ZONE;
    // 只有停靠侧那一端的滚动按钮真的会出现时，才通知 App 暂缓侧栏 peek。
    const guardActive = sidebarOnRight ? inRightZone : inLeftZone;
    if (guardActive) document.body.classList.add(guardClass);
    else document.body.classList.remove(guardClass);

    let next: ScrollEdge = null;
    if (inLeftZone) next = 'left';
    else if (inRightZone) next = 'right';
    setEdge(next);
  };

  const handlePointerLeave = () => {
    setEdge(null);
    document.body.classList.remove('wbs-focus-left-edge', 'wbs-focus-right-edge');
    stopScroll();
  };

  // 键盘兜底：Enter/Space 步进一列；鼠标点击已由 pointerenter 接管，不重复步进。
  const stepColumn = (direction: -1 | 1) => {
    const board = boardRef.current;
    if (!board) return;
    const width = Number.parseFloat(
      getComputedStyle(board).getPropertyValue('--focus-card-width'),
    ) || 272;
    board.scrollBy({ left: direction * width, behavior: 'smooth' });
  };

  if (columns.length === 0) {
    return (
      <div className="focus-empty">
        <div className="focus-empty-icon">
          <PushpinOutlined />
        </div>
        <h3>今日关注还是空的</h3>
        <p>
          在项目列表（列表视图）中悬停任务，点击任务编号后的图钉标记，
          它就会以贴纸形式投射到这里。
        </p>
        <Button onClick={onShowProjects}>去项目列表</Button>
      </div>
    );
  }

  return (
    <div
      className="focus-board-wrap"
      ref={wrapRef}
      onPointerMove={handlePointerMove}
      onPointerLeave={handlePointerLeave}
    >
      <div
        className="focus-board"
        ref={boardRef}
        style={
          {
            '--focus-card-width': `${focusCardWidth ?? DEFAULT_FOCUS_CARD_WIDTH}px`,
          } as CSSProperties
        }
      >
        {columns.map((project) => {
          const tasks = project.focusTasks ?? [];
          return (
            <section className="focus-col" key={project.id}>
              <header className="focus-col-head">
                <PushpinFilled className="focus-col-pin" />
                <span className="focus-col-name" title={project.name}>
                  {project.name}
                </span>
              </header>
              <div className="focus-col-body">
                {tasks.map((task) => {
                  const paper = task.color || PAPER_COLORS[paperIndex(task.id)];
                  return (
                    <FocusNote
                      key={task.id}
                      project={project}
                      task={task}
                      paper={paper}
                    />
                  );
                })}
              </div>
            </section>
          );
        })}
      </div>

      {overflow ? (
        <>
          <button
            type="button"
            className={`focus-scroll focus-scroll-left${
              edge === 'left' ? ' is-visible' : ''
            }${fast ? ' is-fast' : ''}`}
            aria-label={fast ? '向左滚动今日关注（快速，点击恢复常速）' : '向左滚动今日关注（点击加速）'}
            title={fast ? '快速滚动中，点击恢复常速' : '点击切换到快速滚动'}
            onPointerEnter={() => startScroll(-1)}
            onPointerLeave={stopScroll}
            onPointerCancel={stopScroll}
            onClick={(event) => {
              if (event.detail === 0) stepColumn(-1);
              else setFast((previous) => !previous);
            }}
          >
            <LeftOutlined />
          </button>
          <button
            type="button"
            className={`focus-scroll focus-scroll-right${
              edge === 'right' ? ' is-visible' : ''
            }${fast ? ' is-fast' : ''}`}
            aria-label={fast ? '向右滚动今日关注（快速，点击恢复常速）' : '向右滚动今日关注（点击加速）'}
            title={fast ? '快速滚动中，点击恢复常速' : '点击切换到快速滚动'}
            onPointerEnter={() => startScroll(1)}
            onPointerLeave={stopScroll}
            onPointerCancel={stopScroll}
            onClick={(event) => {
              if (event.detail === 0) stepColumn(1);
              else setFast((previous) => !previous);
            }}
          >
            <RightOutlined />
          </button>
        </>
      ) : null}
    </div>
  );
}
