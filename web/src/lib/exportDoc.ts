/**
 * WYSIWYG HTML/PDF export.
 *
 * Instead of dumping the raw Markdown, the exported document re-renders the
 * *current view* — board columns or the list table, with the same filters,
 * title-task switch and expanded/collapsed state — so the file looks like what
 * the user is looking at. The Gantt view is exported as the list layout.
 */
import { marked } from 'marked';
import DOMPurify from 'dompurify';
import {
  DEFAULT_CREATED_COLOR,
  DEFAULT_HIGHLIGHT_COLOR,
  DEFAULT_HIGHLIGHT_LINE_STYLE,
  DEFAULT_HIGHLIGHT_LINE_WIDTH,
  DEFAULT_HIGHLIGHT_SHAPE,
  DEFAULT_IMP_HIGH_COLOR,
  DEFAULT_IMP_LOW_COLOR,
  DEFAULT_IMP_MID_COLOR,
  DEFAULT_P0_COLOR,
  DEFAULT_P1_COLOR,
  DEFAULT_P2_COLOR,
  DEFAULT_TITLE_COLOR,
  collectCodes,
  collectStats,
  dueBadge,
  dueDiff,
  importanceTone,
  isTitleTask,
  isVersionTask,
  priorityMeta,
  projectStatusColor,
  showsCreated,
  splitOwners,
  taskStatus,
  buildTaskRefIndex,
  lookupTaskRef,
  type AppearanceSettings,
  type FocusTask,
  type ProgressEntry,
  type ProjectDetail,
  type ProjectStatusDef,
  type ProjectSummary,
  type TaskNode,
  type TaskRefIndex,
} from '@wbs/shared';
import {
  DEFAULT_FILTERS,
  DUE_LABELS,
  STATUS_LABELS,
  TASK_TYPE_LABELS,
  buildBoard,
  filterByTypes,
  filterTree,
  groupBySection,
  type Filters,
  type TaskTypeFilter,
} from './filters';
import { taskRefStaticHtml } from './taskRef';
import { highlightMarkSvg } from './highlightMarkSvg';
import { hoistTableEmbeds } from './embed';
import { DEFAULT_LIST_COLUMNS, type ListColumns } from './columns';

export type ExportView = 'board' | 'list' | 'gantt';

export interface ExportDocInput {
  project: ProjectDetail;
  view: ExportView;
  filters: Filters;
  boardTypes: TaskTypeFilter;
  collapsed: Record<string, boolean>;
  appearance: AppearanceSettings;
  /** 设置里的品牌主名称，用于导出页脚「导出自 …」。 */
  brandTitle?: string;
  /** Configurable project statuses, used for the header chip colour. */
  statuses?: ProjectStatusDef[];
  /** Optional columns shown by the list view; defaults to all. */
  listColumns?: ListColumns;
}

export interface ExportDoc {
  /** Filename without extension. */
  name: string;
  html: string;
  layout: 'board' | 'list';
}

const DUE_SOON = '#b54708';
const DUE_DANGER = '#b42318';

function esc(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** `#rrggbb` + alpha → `rgba(...)` so tinted pills print as real colours. */
function alpha(hex: string, opacity: number): string {
  const match = /^#([0-9a-fA-F]{6})$/.exec(hex.trim());
  if (!match) return hex;
  const num = parseInt(match[1], 16);
  const r = (num >> 16) & 255;
  const g = (num >> 8) & 255;
  const b = num & 255;
  return `rgba(${r}, ${g}, ${b}, ${opacity})`;
}

function safeFilename(name: string): string {
  return name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').trim() || 'wbs';
}

const CALENDAR_ICON =
  '<svg viewBox="0 0 16 16" width="10" height="10" aria-hidden="true"><path fill="currentColor" d="M4.5 1.5v1H3a1.5 1.5 0 0 0-1.5 1.5v8A1.5 1.5 0 0 0 3 13.5h10a1.5 1.5 0 0 0 1.5-1.5V4A1.5 1.5 0 0 0 13 2.5h-1.5v-1h-1.2v1h-5v-1H4.5Zm8.3 4v6.5a.3.3 0 0 1-.3.3H3.5a.3.3 0 0 1-.3-.3V5.5h9.6Z"/></svg>';

function progressTime(entry: ProgressEntry): string {
  return `${entry.date} ${entry.time ?? ''}`.trim();
}

function progressPlainText(entry: ProgressEntry): string {
  return entry.text
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/[*_`>#]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function latestProgress(node: TaskNode): ProgressEntry | null {
  if (!node.progress.length) return null;
  return [...node.progress].sort((a, b) =>
    progressTime(b).localeCompare(progressTime(a)),
  )[0];
}

/** Meta chips shared by the board card and the list cells. */
function priorityPill(priority?: string): string {
  if (!priority) return '';
  const meta = priorityMeta(priority);
  return `<span class="pill ${meta.tone}">${esc(priority)}</span>`;
}

function dueChip(due: string | undefined, done: boolean): string {
  if (!due) return '';
  if (done) {
    return `<span class="due done"><b>${esc(due)}</b><i>·</i>已完成</span>`;
  }
  const badge = dueBadge(due);
  if (!badge) return '';
  return `<span class="due ${badge.tone}"><b>${esc(due)}</b><i>·</i>${esc(badge.label)}</span>`;
}

function createdChip(created?: string): string {
  if (!created || !/^\d{4}-\d{2}-\d{2}$/.test(created)) return '';
  return `<span class="created">${CALENDAR_ICON}${esc(created.slice(5))}</span>`;
}

function ownerChip(name?: string): string {
  const owners = splitOwners(name);
  if (owners.length === 0) return '<span class="muted">—</span>';
  return `<span class="owner">${esc(owners.join('、'))}</span>`;
}

function importanceChip(value?: string): string {
  if (!value) return '';
  // 与页面一致：只用颜色区分等级，不再画五角星。
  return `<span class="imp imp-${importanceTone(value)}">${esc(value)}</span>`;
}

function progressLine(node: TaskNode): string {
  if (node.done) return '';
  // 标题卡片只作分组标识，和页面内一致，不展示最新进展。
  if (isTitleTask(node.fields)) return '';
  const latest = latestProgress(node);
  if (!latest) return '';
  const count = node.progress.length > 1 ? `<em>共 ${node.progress.length} 条</em>` : '';
  return `<div class="prog"><span class="prog-label">最新进展</span><span class="prog-date">${esc(
    latest.date.slice(5),
  )}</span><span class="prog-text">${esc(progressPlainText(latest))}</span>${count}</div>`;
}

function checkBox(done: boolean): string {
  return `<span class="check${done ? ' on' : ''}"></span>`;
}

/* -------------------------------------------------------------------------- */
/* Board layout                                                               */
/* -------------------------------------------------------------------------- */

function renderBoardCard(
  node: TaskNode,
  codes: Map<string, string>,
  collapsed: Record<string, boolean>,
): string {
  const title = isTitleTask(node.fields);
  const classes = ['card'];
  if (title) classes.push('is-title');
  if (isVersionTask(node.fields)) classes.push('is-version-task');
  if (node.done) classes.push('is-done');

  // 优先级 / 重要性跟在编号后面，和页面一处；其余元信息仍占单独一行。
  const badges = [priorityPill(node.fields.priority), importanceChip(node.fields.importance)]
    .filter(Boolean)
    .join('');

  const metaBits = [
    node.fields.cycle ? `<span class="cycle">${esc(node.fields.cycle)}</span>` : '',
    dueChip(node.fields.due, node.done),
    // A card has no empty slots, so an absent owner is simply left out.
    node.fields.owner ? ownerChip(node.fields.owner) : '',
  ]
    .filter(Boolean)
    .join('');

  const expanded = !collapsed[node.id];
  const children =
    node.children.length && expanded
      ? `<div class="children">${node.children
          .map((child) => renderBoardCard(child, codes, collapsed))
          .join('')}</div>`
      : '';

  return `<div class="node"><div class="${classes.join(' ')}">
  <div class="card-line">${checkBox(node.done)}<span class="code">${esc(
    codes.get(node.id) ?? '',
  )}</span>${createdChip(node.fields.created)}${
    badges ? `<span class="badges">${badges}</span>` : ''
  }<span class="title">${esc(node.title)}</span></div>
  ${metaBits ? `<div class="meta">${metaBits}</div>` : ''}
  ${progressLine(node)}
</div>${children}</div>`;
}

function renderBoard(
  project: ProjectDetail,
  input: ExportDocInput,
  codes: Map<string, string>,
): string {
  const groups = buildBoard(project.roots, input.filters, {
    types: input.boardTypes,
  });

  if (groups.length === 0) {
    return '<p class="empty">当前条件下没有任务。</p>';
  }

  const columns = groups
    .map((group) => {
      const meta = priorityMeta(group.priority);
      const stats = collectStats(group.tasks);
      return `<section class="col">
  <div class="col-head"><span class="dot ${meta.tone}"></span><span class="col-title tone-${meta.tone}">${esc(
    meta.label,
  )}</span><span class="col-hint">共 ${stats.total} 项 · 未完成 ${stats.open}</span></div>
  <div class="cards">${group.tasks
    .map((task) => renderBoardCard(task, codes, input.collapsed))
    .join('')}</div>
</section>`;
    })
    .join('');

  return `<div class="board">${columns}</div>`;
}

/* -------------------------------------------------------------------------- */
/* List layout                                                                */
/* -------------------------------------------------------------------------- */

function renderListRow(
  node: TaskNode,
  codes: Map<string, string>,
  collapsed: Record<string, boolean>,
  cols: ListColumns,
): string {
  const level = Math.max(0, Math.floor(node.indent / 2));
  const isTitle = isTitleTask(node.fields);
  const classes: string[] = [];
  if (isTitle) classes.push('is-title');
  if (isVersionTask(node.fields)) classes.push('is-version-task');
  if (node.done) classes.push('is-done');

  // 标题行与普通行共用同一缩进规则，次级标题才不会顶到父级左侧。
  const pad = 8 + level * 15;
  const code = `<span class="code">${esc(codes.get(node.id) ?? '')}</span>`;
  const created = createdChip(node.fields.created);
  const title = `<span class="tt">${esc(node.title)}</span>`;
  // Every row keeps the same left-aligned order (code → created → title), so
  // heading rows sit on the same rail as the tasks below them.
  const taskCell = `<td class="c-task" style="padding-left:${pad}px">${code}${created}${title}</td>`;

  const cells = [taskCell];
  if (cols.owner) {
    cells.push(`<td class="c-owner">${ownerChip(node.fields.owner)}</td>`);
  }
  if (cols.priority) {
    cells.push(
      `<td class="c-prio">${node.fields.priority ? priorityPill(node.fields.priority) : '<span class="muted">—</span>'}</td>`,
    );
  }
  if (cols.importance) {
    cells.push(
      `<td class="c-imp">${node.fields.importance ? importanceChip(node.fields.importance) : '<span class="muted">—</span>'}</td>`,
    );
  }
  if (cols.due) {
    cells.push(
      `<td class="c-due">${node.fields.due ? dueChip(node.fields.due, node.done) : '<span class="muted">—</span>'}</td>`,
    );
  }
  if (cols.cycle) {
    cells.push(
      `<td class="c-cycle">${node.fields.cycle ? `<span class="cycle">${esc(node.fields.cycle)}</span>` : '<span class="muted">—</span>'}</td>`,
    );
  }
  if (cols.status) {
    cells.push(
      `<td class="c-status">${
        node.done
          ? '<span class="status done">已完成</span>'
          : '<span class="status open">进行中</span>'
      }</td>`,
    );
  }

  const row = `<tr${classes.length ? ` class="${classes.join(' ')}"` : ''}>${cells.join('')}</tr>`;

  if (!node.children.length || collapsed[node.id]) return row;
  return (
    row +
    node.children
      .map((child) => renderListRow(child, codes, collapsed, cols))
      .join('')
  );
}

function renderList(project: ProjectDetail, input: ExportDocInput): string {
  // 行序与序号都取文件顺序，和界面上的列表完全一致。
  const roots = filterByTypes(filterTree(project.roots, input.filters), input.boardTypes);
  const groups = groupBySection(roots, project.sections, project.sectionDescriptions);
  const codes = collectCodes(project.roots);
  const cols = input.listColumns ?? DEFAULT_LIST_COLUMNS;

  const heads = ['<th class="c-task">任务</th>'];
  if (cols.owner) heads.push('<th class="c-owner">联系人</th>');
  if (cols.priority) heads.push('<th class="c-prio">优先级</th>');
  if (cols.importance) heads.push('<th class="c-imp">重要性</th>');
  if (cols.due) heads.push('<th class="c-due">截止</th>');
  if (cols.cycle) heads.push('<th class="c-cycle">周期</th>');
  if (cols.status) heads.push('<th class="c-status">状态</th>');

  const rendered = groups
    .filter((group) => group.roots.length > 0)
    .map((group) => {
      const count = group.roots.reduce((total, root) => {
        const walk = (node: TaskNode): number =>
          1 + node.children.reduce((sum, child) => sum + walk(child), 0);
        return total + walk(root);
      }, 0);

      const head = group.hideHead
        ? ''
        : `<h2 class="section-head">${esc(group.name)}<span class="count">共 ${count} 项</span>${
            group.description
              ? `<span class="gdesc">${esc(group.description)}</span>`
              : ''
          }</h2>`;

      const rows = group.roots
        .map((root) => renderListRow(root, codes, input.collapsed, cols))
        .join('');

      return `<section class="group">${head}
<table>
  <thead><tr>
    ${heads.join('\n    ')}
  </tr></thead>
  <tbody>${rows}</tbody>
</table>
</section>`;
    })
    .join('');

  return groups.length === 0 || !rendered
    ? '<p class="empty">当前条件下没有任务。</p>'
    : rendered;
}

/* -------------------------------------------------------------------------- */
/* Document shell                                                             */
/* -------------------------------------------------------------------------- */

function describeFilters(filters: Filters): string {
  const bits: string[] = [];
  if (filters.q.trim()) bits.push(`搜索「${filters.q.trim()}」`);
  if (filters.owner.length > 0) bits.push(`联系人 ${filters.owner.join('、')}`);
  if (filters.due.length > 0) {
    bits.push(filters.due.map((key) => DUE_LABELS[key] ?? key).join(' / '));
  }
  if (filters.status.length > 0) {
    bits.push(filters.status.map((key) => STATUS_LABELS[key] ?? key).join(' / '));
  }
  return bits.length ? bits.join(' · ') : '全部任务';
}

function paletteCss(appearance: AppearanceSettings): string {
  const titleColor = appearance.titleColor || DEFAULT_TITLE_COLOR;
  const createdColor = appearance.createdColor || DEFAULT_CREATED_COLOR;
  const p0 = appearance.p0Color || DEFAULT_P0_COLOR;
  const p1 = appearance.p1Color || DEFAULT_P1_COLOR;
  const p2 = appearance.p2Color || DEFAULT_P2_COLOR;
  const impHigh = appearance.impHighColor || DEFAULT_IMP_HIGH_COLOR;
  const impMid = appearance.impMidColor || DEFAULT_IMP_MID_COLOR;
  const impLow = appearance.impLowColor || DEFAULT_IMP_LOW_COLOR;
  return `:root{
  --ink:#101828; --ink-2:#475467; --ink-3:#667085; --ink-4:#98a2b3;
  --line:#eaecf0; --line-soft:#f2f4f7; --soft:#f9fafb;
  --p0:${p0}; --p0-weak:${alpha(p0, 0.08)};
  --p1:${p1}; --p1-weak:${alpha(p1, 0.08)};
  --p2:${p2}; --p2-weak:${alpha(p2, 0.08)};
  --imp-high:${impHigh}; --imp-high-weak:${alpha(impHigh, 0.08)};
  --imp-mid:${impMid}; --imp-mid-weak:${alpha(impMid, 0.08)};
  --imp-low:${impLow}; --imp-low-weak:${alpha(impLow, 0.08)};
  --title:${titleColor}; --title-weak:${alpha(titleColor, 0.07)};
  --created:${createdColor}; --created-weak:${alpha(createdColor, 0.08)};
}`;
}

const DOC_CSS = `
*{box-sizing:border-box}
body{margin:0;padding:22px 26px 26px;background:#fff;color:var(--ink);
  -webkit-print-color-adjust:exact;print-color-adjust:exact;
  font:13px/1.55 -apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Hiragino Sans GB","Microsoft YaHei",Arial,sans-serif;
  -webkit-font-smoothing:antialiased}
.doc-head{display:flex;flex-wrap:wrap;align-items:baseline;gap:8px;border-bottom:2px solid var(--line);padding-bottom:10px}
h1{margin:0;font-size:20px;font-weight:700;letter-spacing:.2px}
.badge{font-size:11px;font-weight:600;color:#2563eb;background:rgba(37,99,235,.08);
  border:1px solid rgba(37,99,235,.24);border-radius:4px;padding:1px 6px}
.doc-status{font-size:11px;font-weight:600;padding:1px 7px;border-radius:99px;
  border:1px solid var(--line);color:var(--ink-2);background:var(--soft)}
.doc-status.active{color:#2563eb;border-color:rgba(37,99,235,.3);background:rgba(37,99,235,.06)}
.doc-status.ok{color:#067647;border-color:rgba(18,183,106,.35);background:rgba(18,183,106,.08)}
.doc-meta,.doc-scope{margin:6px 0 0;color:var(--ink-3);font-size:11.5px}
.doc-scope{color:var(--ink-4)}
main{margin-top:14px}
.empty{color:var(--ink-3);font-size:12px}
.doc-foot{margin-top:20px;padding-top:8px;border-top:1px solid var(--line-soft);color:var(--ink-4);font-size:10.5px}

/* ---- shared chips ---- */
.pill{display:inline-block;font-size:10.5px;font-weight:600;line-height:16px;padding:0 5px;border-radius:3px}
.pill.p0{color:var(--p0);background:var(--p0-weak)}
.pill.p1{color:var(--p1);background:var(--p1-weak)}
.pill.p2{color:var(--p2);background:var(--p2-weak)}
.pill.other{color:var(--ink-3);background:var(--line-soft)}
.code{font-family:Consolas,"SFMono-Regular",Menlo,monospace;font-size:10.5px;color:var(--ink-4);
  letter-spacing:.01em;min-width:26px;flex:none}
.created{display:inline-flex;align-items:center;gap:3px;font-size:10px;color:var(--created);
  background:var(--created-weak);border:1px solid var(--created-line);border-radius:3px;padding:0 4px;line-height:15px;flex:none}
.due{display:inline-flex;align-items:baseline;gap:3px;font-size:11px;color:var(--ink-3);white-space:nowrap}
.due b{font-weight:600;color:var(--ink-2)}
.due i{color:#d0d5dd;font-style:normal}
.due.soon,.due.soon b{color:${DUE_SOON}}
.due.today,.due.today b,.due.danger,.due.danger b{color:${DUE_DANGER}}
.due.done,.due.done b{color:var(--ink-4);font-weight:500}
.imp{font-size:10px;font-weight:600;border-radius:3px;padding:0 5px;line-height:15px;
  white-space:nowrap}
.imp.imp-high{color:var(--imp-high);background:var(--imp-high-weak)}
.imp.imp-mid{color:var(--imp-mid);background:var(--imp-mid-weak)}
.imp.imp-low{color:var(--imp-low);background:var(--imp-low-weak)}
.cycle{font-size:11px;color:var(--ink-3);white-space:nowrap}
.owner{display:inline-flex;align-items:center;font-size:11px;color:var(--ink-2);white-space:nowrap;
  max-width:100%;overflow:hidden;text-overflow:ellipsis}
.muted{color:var(--ink-4)}
.status{font-size:10.5px;font-weight:600;padding:0 6px;border-radius:99px;line-height:16px;
  display:inline-block;white-space:nowrap}
.status.open{color:#2563eb;background:rgba(37,99,235,.07)}
.status.done{color:#067647;background:rgba(18,183,106,.1)}
.status.terminated{color:var(--ink-4);background:var(--line-soft)}

/* ---- board ---- */
.board{display:flex;align-items:flex-start;border:1px solid var(--line);border-radius:8px;overflow:hidden}
.col{flex:1 1 0;min-width:0}
.col+.col{border-left:1px solid var(--line)}
.col-head{display:flex;align-items:center;gap:6px;padding:5px 10px;background:var(--soft);
  border-bottom:1px solid var(--line-soft)}
.dot{width:6px;height:6px;border-radius:50%;flex:none}
.dot.p0{background:var(--p0)}.dot.p1{background:var(--p1)}.dot.p2{background:var(--p2)}
.dot.other{background:var(--ink-4)}
.col-title{font-size:12px;font-weight:650}
.col-title.tone-p0{color:var(--p0)}.col-title.tone-p1{color:var(--p1)}
.col-title.tone-p2{color:var(--p2)}.col-title.tone-other{color:var(--ink-2)}
.col-hint{margin-left:auto;font-size:10.5px;color:var(--ink-4);white-space:nowrap}
.card{padding:8px 10px 9px;break-inside:avoid;page-break-inside:avoid}
.card+.card{border-top:1px solid var(--line-soft)}
.card.is-title{background:var(--title-weak)}
.card-line{display:flex;align-items:flex-start;gap:6px;min-width:0}
.badges{display:inline-flex;align-items:center;gap:4px;flex:none;margin-top:1px}
.badges .pill,.badges .imp{line-height:14px}
.check{width:11px;height:11px;border:1.5px solid #cfd4dc;border-radius:3px;flex:none;margin-top:3px;
  display:inline-grid;place-items:center;font-size:9px;line-height:1;color:#fff}
.check.on{background:#12b76a;border-color:#12b76a}
.check.on:after{content:"✓"}
.card .title{flex:1;min-width:0;font-size:12.5px;font-weight:600;line-height:1.5;word-break:break-word}
.card.is-done .title{color:var(--ink-4);text-decoration:line-through;text-decoration-color:#d0d5dd}
.card.is-done.is-version-task .title{text-decoration:none}
.meta{display:flex;flex-wrap:wrap;align-items:center;gap:4px 10px;margin-top:5px;padding-left:17px}
.prog{display:flex;align-items:baseline;gap:5px;margin-top:5px;padding-left:17px;
  font-size:10.5px;color:var(--ink-3);min-width:0}
.prog-label{color:#2563eb;background:rgba(37,99,235,.07);border-radius:3px;padding:0 4px;flex:none;line-height:15px}
.prog-date{color:var(--ink-4);flex:none}
.prog-text{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.prog em{flex:none;color:var(--ink-4);font-style:normal}
.children{margin-left:12px;padding-left:6px;border-left:1px dashed var(--line)}
.children .card{border-top:1px solid var(--line-soft)}
.children .card:first-child{border-top:0}

/* ---- list ---- */
.group{margin:0 0 16px}
.section-head{display:flex;align-items:center;gap:8px;margin:0 0 6px;font-size:12.5px;
  font-weight:650;color:var(--ink-2)}
.section-head .count{font-weight:400;color:var(--ink-4);font-size:10.5px}
.section-head .gdesc{font-weight:400;color:var(--ink-3);font-size:10.5px}
table{width:100%;border-collapse:collapse;table-layout:fixed}
thead{display:table-header-group}
th{background:var(--soft);color:var(--ink-3);font-weight:600;font-size:10.5px;text-align:center;
  padding:5px 8px;border-bottom:1px solid var(--line);white-space:nowrap}
td{padding:5px 8px;font-size:12px;border-bottom:1px solid var(--line-soft);vertical-align:top}
tr{break-inside:avoid;page-break-inside:avoid}
tr.is-title td{background:var(--title-weak)}
.c-task{width:auto}
th.c-owner,td.c-owner{width:88px}th.c-prio,td.c-prio{width:58px}
th.c-imp,td.c-imp{width:56px}
th.c-due,td.c-due{width:132px}
th.c-cycle,td.c-cycle{width:52px}
th.c-status,td.c-status{width:70px}
td.c-task .code{margin-right:6px}
td.c-task .created{margin-right:6px;vertical-align:1px}
.tt{font-weight:600;word-break:break-word}
tr.is-done .tt{color:var(--ink-4);text-decoration:line-through;text-decoration-color:#d0d5dd}
tr.is-done.is-version-task .tt{text-decoration:none}
tr.is-title .tt{color:var(--title)}

@media print{
  body{padding:0}
  .board{border-radius:0}
  .doc-scope{color:#98a2b3}
}
`;


/* -------------------------------------------------------------------------- */
/* 完整项目文档（项目详情 + 任务清单）                                          */
/* -------------------------------------------------------------------------- */

/** Markdown → 安全 HTML；Obsidian 图片语法换成可直接访问的绝对地址。 */
function renderMarkdown(
  text: string,
  imageBase?: string,
  taskRefs?: TaskRefIndex,
): string {
  const withImages = hoistTableEmbeds(text).replace(
    /!\[\[([^\]]+)\]\]/g,
    (whole, inner: string) => {
      // `![[2.1]]` 先按任务序号解析，命中就写成静态的「序号 标题」。
      if (taskRefs) {
        const hit = lookupTaskRef(taskRefs, inner);
        if (hit) return taskRefStaticHtml(hit.task, hit.code);
      }
      if (!imageBase) return whole;
      const [rawName, rawWidth] = inner.split('|');
      const name = (rawName ?? '').trim();
      if (!name) return whole;
      const width = Number(rawWidth);
      const size = Number.isFinite(width) && width > 0 ? ` width="${width}"` : '';
      return `<img src="${imageBase}${encodeURIComponent(name)}" alt="${esc(name)}"${size}>`;
    },
  );
  const html = marked.parse(withImages, { async: false }) as string;
  return DOMPurify.sanitize(html);
}

/** 完整文档里的最新进展：不省略、不隐藏（完成的任务也保留）。 */
function fullProgressLine(node: TaskNode): string {
  const latest = latestProgress(node);
  if (!latest) return '';
  const count = node.progress.length > 1 ? `<em>共 ${node.progress.length} 条</em>` : '';
  return `<div class="prog ft-prog"><span class="prog-label">最新进展</span><span class="prog-date">${esc(
    latest.date.slice(5),
  )}</span><span class="prog-text">${esc(progressPlainText(latest))}</span>${count}</div>`;
}

function renderFullTaskRow(node: TaskNode, codes: Map<string, string>): string {
  const level = Math.max(0, Math.floor(node.indent / 2));
  const isTitle = isTitleTask(node.fields);
  const classes: string[] = [];
  if (isTitle) classes.push('is-title');
  if (isVersionTask(node.fields)) classes.push('is-version-task');
  if (node.done) classes.push('is-done');

  const subBits = [
    node.fields.created ? `<span>创建 ${esc(node.fields.created)}</span>` : '',
    node.fields.start ? `<span>开始 ${esc(node.fields.start)}</span>` : '',
    node.fields.cycle ? `<span>周期 ${esc(node.fields.cycle)}</span>` : '',
    node.fields.confirm ? `<span>确认人 ${esc(node.fields.confirm)}</span>` : '',
  ]
    .filter(Boolean)
    .join('<i>·</i>');

  const row = `<tr${classes.length ? ` class="${classes.join(' ')}"` : ''}>
  <td class="c-id">${esc(codes.get(node.id) ?? '')}</td>
  <td class="c-task">
    <div class="ft-title" style="padding-left:${level * 14}px">${esc(node.title)}</div>
    ${subBits ? `<div class="ft-sub">${subBits}</div>` : ''}
    ${fullProgressLine(node)}
  </td>
  <td class="c-owner">${ownerChip(node.fields.owner)}</td>
  <td class="c-prio">${node.fields.priority ? priorityPill(node.fields.priority) : '<span class="muted">—</span>'}</td>
  <td class="c-imp">${node.fields.importance ? importanceChip(node.fields.importance) : '<span class="muted">—</span>'}</td>
  <td class="c-due">${node.fields.due ? dueChip(node.fields.due, node.done) : '<span class="muted">—</span>'}</td>
  <td class="c-status">${
    taskStatus(node) === 'terminated'
      ? '<span class="status terminated">已终止</span>'
      : node.done
        ? '<span class="status done">已完成</span>'
        : '<span class="status open">进行中</span>'
  }</td>
</tr>`;

  if (!node.children.length) return row;
  return row + node.children.map((child) => renderFullTaskRow(child, codes)).join('');
}

/** 任务清单：所有分组、所有层级、所有字段（含最新进展），不受当前筛选影响。 */
function renderFullTasks(project: ProjectDetail): string {
  const roots = filterTree(project.roots, DEFAULT_FILTERS);
  const groups = groupBySection(
    roots,
    project.sections,
    project.sectionDescriptions,
  ).filter(
    (group) => group.roots.length > 0,
  );
  if (groups.length === 0) return '<p class="empty">项目还没有任务。</p>';

  const codes = collectCodes(project.roots);
  const heads = [
    '<th class="c-id">编号</th>',
    '<th class="c-task">任务</th>',
    '<th class="c-owner">联系人</th>',
    '<th class="c-prio">优先级</th>',
    '<th class="c-imp">重要性</th>',
    '<th class="c-due">截止</th>',
    '<th class="c-status">状态</th>',
  ].join('');

  return groups
    .map((group) => {
      const count = group.roots.reduce((total, root) => {
        const walk = (node: TaskNode): number =>
          1 + node.children.reduce((sum, child) => sum + walk(child), 0);
        return total + walk(root);
      }, 0);
      const title = group.hideHead
        ? ''
        : `<h2 class="section-head">${esc(group.name)}<span class="count">共 ${count} 项</span>${
            group.description
              ? `<span class="gdesc">${esc(group.description)}</span>`
              : ''
          }</h2>`;
      const rows = group.roots
        .map((root) => renderFullTaskRow(root, codes))
        .join('');
      return `<section class="group">${title}
<table class="ft-table">
  <thead><tr>${heads}</tr></thead>
  <tbody>${rows}</tbody>
</table>
</section>`;
    })
    .join('');
}

const PROJECT_CSS = `
.psec{margin:0 0 16px}
.psec-title{display:flex;align-items:baseline;gap:8px;margin:0 0 7px;padding-left:8px;
  border-left:3px solid #2563eb;font-size:14px;font-weight:700;color:var(--ink);line-height:1.4}
.psec-count{font-weight:400;font-size:10.5px;color:var(--ink-4)}
.md{font-size:12px;line-height:1.75;color:var(--ink-2)}
/* 页面里的 ![[2.1]] 引用：导出后是静态的「序号 标题」 */
.task-ref-static{display:inline-block;padding:0 5px;border:1px solid #d0d5dd;border-radius:5px;
  background:#f9fafb;font-size:.94em}
.task-ref-static b{color:#175cd3;font-variant-numeric:tabular-nums}
.md>:first-child{margin-top:0}
.md h1,.md h2,.md h3,.md h4,.md h5,.md h6{margin:12px 0 6px;color:var(--ink);line-height:1.45}
.md h1{font-size:15px}.md h2{font-size:13.5px}.md h3{font-size:12.5px}.md h4{font-size:12px}
.md h5{font-size:11.5px}.md h6{font-size:11px;color:var(--ink-3)}
.md p{margin:0 0 7px}
.md ul,.md ol{margin:0 0 7px;padding-left:20px}
.md li{margin:2px 0}
.md hr{border:0;border-top:1px solid var(--line);margin:10px 0}
.md table{width:100%;border-collapse:collapse;margin:6px 0 10px;table-layout:auto;font-size:11.5px}
.md th{background:var(--soft);text-align:left;padding:5px 8px;border:1px solid var(--line);
  font-weight:600;color:var(--ink-2);white-space:normal}
.md td{padding:5px 8px;border:1px solid var(--line-soft);vertical-align:top}
.md th[align='left'],.md td[align='left']{text-align:left}
.md th[align='center'],.md td[align='center']{text-align:center}
.md th[align='right'],.md td[align='right']{text-align:right}
.md code{font-family:Consolas,"SFMono-Regular",Menlo,monospace;font-size:11px;
  background:var(--line-soft);border-radius:3px;padding:0 4px}
.md pre{background:var(--soft);border:1px solid var(--line);border-radius:6px;padding:8px 10px;
  overflow:auto;font-size:11px}
.md pre code{background:none;padding:0}
.md blockquote{margin:6px 0;padding:2px 0 2px 10px;border-left:2px solid var(--line);color:var(--ink-3)}
.md img{max-width:100%;height:auto;border-radius:6px}
.md a{color:#2563eb}
.ft-table{table-layout:fixed}
.ft-table th.c-id,.ft-table td.c-id{width:64px}
.ft-table th.c-task,.ft-table td.c-task{width:auto}
.ft-table th.c-owner,.ft-table td.c-owner{width:84px}
.ft-table th.c-prio,.ft-table td.c-prio{width:56px}
.ft-table th.c-imp,.ft-table td.c-imp{width:58px}
.ft-table th.c-due,.ft-table td.c-due{width:104px}
.ft-table th.c-status,.ft-table td.c-status{width:68px}
.ft-table td.c-id{font-family:Consolas,"SFMono-Regular",Menlo,monospace;font-size:10px;color:var(--ink-3)}
.ft-title{font-size:12px;font-weight:600;color:var(--ink);word-break:break-word}
.ft-sub{display:flex;flex-wrap:wrap;gap:2px 6px;margin-top:2px;font-size:10px;color:var(--ink-4)}
.ft-sub i{font-style:normal;color:var(--ink-4)}
.ft-prog{padding-left:0;margin-top:3px;white-space:normal}
.ft-prog .prog-text{white-space:normal;overflow:visible;text-overflow:clip;word-break:break-word}
.ft-table tr.is-done .ft-title{color:var(--ink-4);text-decoration:line-through;
  text-decoration-color:#d0d5dd}
.ft-table tr.is-done.is-version-task .ft-title{text-decoration:none}
.ft-table tr.is-title .ft-title{color:var(--title)}
@media print{
  body{padding:12mm 10mm}
  .psec-title,.section-head{break-after:avoid;page-break-after:avoid}
  .psec{break-inside:auto}
}
`;

export interface ProjectDocumentInput {
  project: ProjectDetail;
  appearance: AppearanceSettings;
  statuses?: ProjectStatusDef[];
  /** 设置里的品牌主名称，用于导出页脚「导出自 …」。 */
  brandTitle?: string;
}

function exportBrandTitle(brandTitle?: string): string {
  return (brandTitle ?? '').trim() || 'WBS 工作台';
}

/**
 * 导出「项目完整信息」：项目简介 + 里程碑 / 风险 / 成本 / 相关方（按用户拖动
 * 后的顺序，空的不导出）+ 任务清单（全部分组、全部层级、全部字段）。
 */
export function buildProjectDocument(input: ProjectDocumentInput): ExportDoc {
  const { project } = input;
  const stats = collectStats(project.roots);
  const percent = stats.total ? Math.round((stats.done / stats.total) * 100) : 0;
  const imageBase = `${window.location.origin}/api/projects/${encodeURIComponent(
    project.id,
  )}/images/`;
  // 页面里的 `![[2.1]]` 导出成静态的「序号 标题」。
  const taskRefs = buildTaskRefIndex(project.roots);

  const metaBits: string[] = [];
  if (project.code) metaBits.push(`编号 ${esc(project.code)}`);
  metaBits.push(`共 ${stats.total} 条任务`);
  metaBits.push(`未完成 ${stats.open}`);
  metaBits.push(`已完成 ${stats.done}`);
  metaBits.push(`完成率 ${percent}%`);
  if (project.owners.length) {
    const shown = project.owners.slice(0, 6).join('、');
    metaBits.push(
      `联系人 ${esc(shown)}${project.owners.length > 6 ? ` 等 ${project.owners.length} 人` : ''}`,
    );
  }
  if (project.updated) metaBits.push(`更新 ${esc(project.updated.slice(0, 10))}`);

  const scopeBits = [`文件 ${esc(project.path)}`];
  if (project.tags?.length) scopeBits.push(`标签 ${esc(project.tags.join('、'))}`);
  scopeBits.push(`导出于 ${new Date().toLocaleString('zh-CN', { hour12: false })}`);

  const sections: string[] = [];
  // 按详情子项顺序输出（含自定义子项）；空子项跳过。
  for (const page of project.detailPages ?? []) {
    const text = project.pages?.[page.id]?.trim() ?? '';
    if (!text) continue;
    sections.push(
      `<section class="psec"><h2 class="psec-title">${esc(
        page.title,
      )}</h2><div class="md">${renderMarkdown(text, imageBase, taskRefs)}</div></section>`,
    );
  }
  sections.push(
    `<section class="psec"><h2 class="psec-title">任务清单<span class="psec-count">共 ${stats.total} 项 · 未完成 ${stats.open}</span></h2>${renderFullTasks(
      project,
    )}</section>`,
  );

  const html = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${esc(project.name)} · 项目完整信息</title>
<style>${paletteCss(input.appearance)}
${DOC_CSS}
${PROJECT_CSS}
/* 页边距交给 body 内边距：@page 边距为 0 时浏览器才不会在页边写出
   「日期 / 文件路径 / 页码」这类默认页眉页脚。 */
@page{size:A4 landscape;margin:0}
</style>
</head>
<body>
<header class="doc-head">
  <h1>${esc(project.name)}</h1>
  <span class="badge">项目完整信息</span>
  ${project.status ? statusChipHtml(project.status, input.statuses ?? []) : ''}
  <p class="doc-meta">${metaBits.join(' · ')}</p>
  <p class="doc-scope">${scopeBits.join(' · ')}</p>
</header>
<main>
${sections.join('\n')}
</main>
<footer class="doc-foot">导出自 ${esc(exportBrandTitle(input.brandTitle))} · 含项目详情全部内容与任务清单全部字段</footer>
</body>
</html>
`;

  return {
    name: safeFilename(`${project.name}-完整信息`),
    html,
    layout: 'list',
  };
}

function statusChipHtml(status: string, statuses: ProjectStatusDef[]): string {
  const color = projectStatusColor(status, statuses);
  return `<span class="doc-status" style="color:${color};border-color:${color}47;background:${color}18">${esc(
    status,
  )}</span>`;
}

export function buildViewDocument(input: ExportDocInput): ExportDoc {
  const { project } = input;
  const layout: 'board' | 'list' = input.view === 'board' ? 'board' : 'list';
  const kindLabel = input.view === 'board' ? '看板' : '列表';
  const codes = collectCodes(project.roots);
  const stats = collectStats(project.roots);
  const percent = stats.total ? Math.round((stats.done / stats.total) * 100) : 0;

  const metaBits: string[] = [];
  if (project.code) metaBits.push(`编号 ${esc(project.code)}`);
  metaBits.push(`共 ${stats.total} 条任务`);
  metaBits.push(`未完成 ${stats.open}`);
  metaBits.push(`已完成 ${stats.done}`);
  metaBits.push(`完成率 ${percent}%`);
  if (project.updated) metaBits.push(`更新 ${esc(project.updated.slice(0, 10))}`);

  const scopeBits = [`筛选：${esc(describeFilters(input.filters))}`];
  if (layout === 'board') {
    const typeNames = (['plain', 'title', 'version'] as const)
      .filter((key) => input.boardTypes[key])
      .map((key) => TASK_TYPE_LABELS[key]);
    scopeBits.push(
      typeNames.length === 3 && input.boardTypes.versionChildren
        ? '含全部任务类型'
        : typeNames.length
          ? `仅 ${typeNames.join(' / ')}${
              input.boardTypes.versionChildren ? '' : '（不含版本子任务）'
            }`
          : '不含任何任务类型',
    );
  }
  if (input.view === 'gantt') scopeBits.push('甘特图按列表导出');
  scopeBits.push(
    `导出于 ${new Date().toLocaleString('zh-CN', { hour12: false })}`,
  );

  const groupCount =
    layout === 'board'
      ? buildBoard(project.roots, input.filters, {
          types: input.boardTypes,
        }).length
      : groupBySection(
          filterByTypes(filterTree(project.roots, input.filters), input.boardTypes),
          project.sections,
          project.sectionDescriptions,
        ).filter((group) => group.roots.length > 0).length;
  if (layout === 'board' && groupCount > 0) {
    scopeBits.splice(1, 0, `${groupCount} 个优先级分组`);
  }

  const body =
    layout === 'board'
      ? renderBoard(project, input, codes)
      : renderList(project, input);

  const html = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${esc(project.name)} · ${kindLabel}</title>
<style>${paletteCss(input.appearance)}
${DOC_CSS}
@page{size:A4 ${layout === 'board' ? 'landscape' : 'portrait'};margin:11mm 10mm}
</style>
</head>
<body>
<header class="doc-head">
  <h1>${esc(project.name)}</h1>
  <span class="badge">${kindLabel}</span>
  ${project.status ? statusChipHtml(project.status, input.statuses ?? []) : ''}
  <p class="doc-meta">${metaBits.join(' · ')}</p>
  <p class="doc-scope">${scopeBits.join(' · ')}</p>
</header>
<main>
${body}
</main>
<footer class="doc-foot">导出自 ${esc(exportBrandTitle(input.brandTitle))} · 内容与当前${kindLabel}页面一致</footer>
</body>
</html>
`;

  return {
    name: safeFilename(`${project.name}-${kindLabel}`),
    html,
    layout,
  };
}

/* -------------------------------------------------------------------------- */
/* 项目总览文档（指标卡 + 当前分栏内容）                                        */
/* -------------------------------------------------------------------------- */

export interface OverviewDocumentInput {
  projects: ProjectSummary[];
  folders: string[];
  /** 当前选中的分栏：'focus' 今日关注，'projects' 历史快讯（项目列表）。 */
  tab: 'focus' | 'projects';
  /** 是否按当前页面显示总览指标卡（与设置联动）。 */
  showKpis: boolean;
  appearance: AppearanceSettings;
  brandTitle?: string;
  statuses?: ProjectStatusDef[];
}

function overviewDirOf(project: ProjectSummary): string {
  const parts = project.path.split('/');
  return parts.length > 1 ? parts.slice(0, -1).join('/') : '';
}

/** 与总览页左侧项目栏同一顺序：文件夹分组在前，根目录项目在最后。 */
function sortOverviewProjects(
  projects: ProjectSummary[],
  folders: string[],
): ProjectSummary[] {
  const rank = new Map(folders.map((folder, index) => [folder, index]));
  return projects
    .map((project, index) => ({ project, index }))
    .sort((a, b) => {
      const dirA = overviewDirOf(a.project);
      const dirB = overviewDirOf(b.project);
      if (dirA !== dirB) {
        if (!dirA) return 1;
        if (!dirB) return -1;
        const rankA = rank.get(dirA);
        const rankB = rank.get(dirB);
        if (rankA !== undefined && rankB !== undefined) return rankA - rankB;
        if (rankA !== undefined) return -1;
        if (rankB !== undefined) return 1;
        return dirA.localeCompare(dirB, 'zh-Hans-CN');
      }
      return a.index - b.index;
    })
    .map((entry) => entry.project);
}

const OVERVIEW_PAPER = [
  '#FFF3C4',
  '#E3EEFF',
  '#DFF5E5',
  '#FBE4EF',
  '#E9E4FF',
  '#FFE6D5',
  '#F1F5F9',
];

function overviewPaperColor(task: FocusTask): string {
  if (task.color) return task.color;
  let hash = 0;
  for (let index = 0; index < task.id.length; index += 1) {
    hash = (hash * 31 + task.id.charCodeAt(index)) % 9973;
  }
  return OVERVIEW_PAPER[hash % OVERVIEW_PAPER.length];
}

function overviewInkFor(background: string): string {
  const match = /^#([0-9a-f]{6})$/i.exec(background);
  if (!match) return '#1f2937';
  const value = Number.parseInt(match[1], 16);
  const r = (value >> 16) & 255;
  const g = (value >> 8) & 255;
  const b = value & 255;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b < 132 ? '#f8fafc' : '#1f2937';
}

const OVERVIEW_CSS = `
.ov-kpis{display:grid;grid-template-columns:repeat(4,1fr);gap:10px;margin:0 0 16px}
.ov-kpi{display:flex;align-items:center;justify-content:space-between;gap:10px;
  border:1px solid var(--line);border-radius:8px;padding:10px 12px;background:#fff;
  break-inside:avoid;page-break-inside:avoid}
.ov-kpi-label{font-size:11.5px;font-weight:600;color:var(--ink-2)}
.ov-kpi-sub{margin-top:2px;font-size:10px;color:var(--ink-4)}
.ov-kpi-value{font-size:22px;font-weight:700;line-height:1;color:var(--ink);font-variant-numeric:tabular-nums}
.ov-kpi-value.accent{color:#2563eb}
.ov-kpi-value.danger{color:#b42318}
.ov-sec{margin:0 0 14px}
.ov-sec-title{display:flex;align-items:baseline;gap:8px;margin:0 0 8px;padding-left:8px;
  border-left:3px solid #2563eb;font-size:14px;font-weight:700;color:var(--ink);line-height:1.4}
.ov-sec-count{font-weight:400;font-size:10.5px;color:var(--ink-4)}
.ov-table{table-layout:fixed}
.ov-table th.c-name{width:auto;text-align:left}
.ov-table th.c-tags{width:150px;text-align:left}
.ov-table th.c-status{width:84px}
.ov-table th.c-progress{width:132px}
.ov-table th.c-num{width:52px}
.ov-table td.c-name{text-align:left}
.ov-table td.c-tags{text-align:left}
.ov-table td.c-num{text-align:center;font-variant-numeric:tabular-nums}
.ov-table td.c-num.danger{color:#b42318;font-weight:600}
.ov-table td.c-num.warn{color:#b54708}
.ov-table td.c-num.warn2{color:#667085}
.ov-name{font-size:12px;font-weight:600;color:var(--ink);word-break:break-word}
.ov-code{margin-left:6px;font-family:Consolas,"SFMono-Regular",Menlo,monospace;
  font-size:10px;color:var(--ink-4)}
.ov-tag{display:inline-block;margin:0 3px 2px 0;padding:0 5px;border-radius:3px;
  font-size:10.5px;line-height:16px;color:var(--ink-2);background:var(--line-soft)}
.ov-prog{display:flex;align-items:center;gap:6px}
.ov-prog-track{flex:1;height:5px;border-radius:99px;background:var(--line-soft);overflow:hidden}
.ov-prog-fill{display:block;height:100%;border-radius:99px;background:#2563eb}
.ov-prog-label{flex:none;font-size:10.5px;color:var(--ink-3);font-variant-numeric:tabular-nums}
.ov-focus{display:flex;flex-wrap:wrap;align-items:flex-start;gap:14px}
.focus-col{flex:0 0 calc((100% - 28px) / 3);min-width:0;display:flex;flex-direction:column;gap:10px;
  break-inside:avoid;page-break-inside:avoid}
.focus-col-head{display:flex;align-items:center;gap:7px;height:20px;padding:0 2px}
.focus-col-pin{flex:none;width:11px;height:11px;color:#f79009}
.focus-col-name{min-width:0;overflow:hidden;white-space:nowrap;text-overflow:ellipsis;
  font-size:11.5px;font-weight:700;color:var(--ink)}
.focus-col-body{display:flex;flex-direction:column;gap:14px;padding-top:4px}
.focus-note{position:relative;padding:11px 12px 9px;border-radius:10px;
  border:1px solid rgba(16,24,40,.07);
  box-shadow:0 1px 2px rgba(16,24,40,.07),0 12px 22px -18px rgba(16,24,40,.5);
  color:rgba(var(--note-ink-rgb,31,41,55),1);
  break-inside:avoid;page-break-inside:avoid}
.focus-note.is-highlighted{border-color:var(--hl-color);border-style:var(--hl-style);
  border-width:var(--hl-width);box-shadow:0 12px 22px -16px var(--hl-glow)}
.focus-note.is-done,.focus-note.is-terminated{opacity:.72}
.focus-tape{position:absolute;top:-13px;left:50%;transform:translateX(-50%);
  width:64px;height:26px;display:grid;place-items:center;z-index:3}
.focus-tape-shape{position:absolute;top:50%;left:50%}
.focus-tape-plain{width:46px;height:10px;border-radius:2px;background:rgba(255,255,255,.62);
  box-shadow:0 1px 2px rgba(16,24,40,.08);transform:translate(-50%,-50%) rotate(-1.2deg)}
.focus-tape-mark{color:var(--hl-color);opacity:0;transform:translate(-50%,-50%) scale(.55);
  filter:drop-shadow(0 1px 2px var(--hl-shadow))}
.focus-tape.is-highlighted .focus-tape-plain{opacity:0;
  transform:translate(-50%,-50%) scale(.6) rotate(-1.2deg)}
.focus-tape.is-highlighted .focus-tape-mark{opacity:1;transform:translate(-50%,-50%) scale(1)}
.highlight-mark-bowtie{width:38px;height:19px}
.highlight-mark-bow{width:48px;height:28px}
.highlight-mark-knot{width:42px;height:25px}
.highlight-mark-fret{width:46px;height:27px}
.highlight-mark-band{width:52px;height:13px}
.highlight-mark-fangsheng{width:46px;height:20px}
.highlight-mark-ruyi-a,.highlight-mark-ruyi-b,.highlight-mark-ruyi-d{width:48px;height:26px}
.focus-note-head{display:flex;align-items:center;gap:6px;min-height:20px;margin-bottom:4px}
.focus-note-code{padding:0 5px;border-radius:4px;
  font-family:Consolas,"SFMono-Regular",Menlo,monospace;
  font-size:9.5px;line-height:16px;color:rgba(var(--note-ink-rgb,31,41,55),.72);
  background:rgba(var(--note-ink-rgb,31,41,55),.10)}
.focus-note-done{padding:0 6px;border-radius:99px;
  border:1px solid rgba(var(--note-ink-rgb,31,41,55),.22);
  font-size:9.5px;line-height:15px;color:rgba(var(--note-ink-rgb,31,41,55),.65)}
.focus-note-title{margin:0 0 4px;font-size:12px;font-weight:700;line-height:1.45;word-break:break-word}
.focus-note-latest{margin:0 0 8px;font-size:10.5px;line-height:1.5;word-break:break-word;
  color:rgba(var(--note-ink-rgb,31,41,55),.62)}
.focus-note-foot{display:flex;align-items:center;gap:8px;flex-wrap:wrap;font-size:10px;
  color:rgba(var(--note-ink-rgb,31,41,55),.62)}
.focus-note-priority{font-family:Consolas,"SFMono-Regular",Menlo,monospace;
  font-weight:700;letter-spacing:.02em}
.focus-note-priority.tone-p0{color:#d92d20}
.focus-note-priority.tone-p1{color:#b54708}
.focus-note-priority.tone-p2{color:#475467}
.focus-note-due.tone-done{color:#067647;font-weight:600}
.focus-note-due.tone-danger{color:#d92d20;font-weight:600}
.focus-note-due.tone-today{color:#b54708;font-weight:600}
.focus-note-done.is-terminated{color:var(--ink-4);border-color:var(--line)}

@media print{
  .ov-kpis{gap:8px}
}
`;

function renderOverviewProjects(
  projects: ProjectSummary[],
  statuses: ProjectStatusDef[],
): string {
  const rows = projects
    .map((project) => {
      const stats = project.stats;
      const progress = stats.total ? Math.round((stats.done / stats.total) * 100) : 0;
      const tags = (project.tags ?? []).length
        ? (project.tags ?? []).map((tag) => `<span class="ov-tag">${esc(tag)}</span>`).join('')
        : '<span class="muted">—</span>';
      const p1 = stats.byPriority.P1 ?? 0;
      const p2 = stats.byPriority.P2 ?? 0;
      return `<tr>
  <td class="c-name"><span class="ov-name">${esc(project.name)}</span>${
    project.code ? `<span class="ov-code">${esc(project.code)}</span>` : ''
  }</td>
  <td class="c-tags">${tags}</td>
  <td class="c-status">${project.status ? statusChipHtml(project.status, statuses) : '<span class="muted">—</span>'}</td>
  <td class="c-progress"><span class="ov-prog"><span class="ov-prog-track"><span class="ov-prog-fill" style="width:${progress}%"></span></span><span class="ov-prog-label">${stats.done}/${stats.total}</span></span></td>
  <td class="c-num">${stats.open}</td>
  <td class="c-num${stats.p0 > 0 ? ' danger' : ''}">${stats.p0 || '—'}</td>
  <td class="c-num${p1 > 0 ? ' warn' : ''}">${p1 || '—'}</td>
  <td class="c-num${p2 > 0 ? ' warn2' : ''}">${p2 || '—'}</td>
  <td class="c-num${stats.overdue > 0 ? ' danger' : ''}">${stats.overdue || '—'}</td>
</tr>`;
    })
    .join('\n');
  return `<table class="ov-table">
  <thead><tr><th class="c-name">项目</th><th class="c-tags">标签</th><th class="c-status">状态</th><th class="c-progress">进度</th><th class="c-num">未完成</th><th class="c-num">P0</th><th class="c-num">P1</th><th class="c-num">P2</th><th class="c-num">超时</th></tr></thead>
  <tbody>${rows}</tbody>
</table>`;
}

function renderOverviewFocus(
  projects: ProjectSummary[],
  appearance: AppearanceSettings,
): string {
  const columns = projects.filter((project) => (project.focusTasks?.length ?? 0) > 0);
  if (!columns.length) {
    return '<p class="empty">今日关注暂无标记任务。</p>';
  }
  const shape = appearance.highlightShape ?? DEFAULT_HIGHLIGHT_SHAPE;
  let markSeq = 0;
  return `<div class="ov-focus">${columns
    .map((project) => {
      const notes = (project.focusTasks ?? [])
        .map((task) => {
          const paper = overviewPaperColor(task);
          const ink = overviewInkFor(paper);
          const dark = ink !== '#1f2937';
          const highlighted = Boolean(task.highlight);
          const terminated = Boolean(task.terminated);
          const due = dueBadge(task.due);
          const overdueDays =
            due?.tone === 'danger' && task.due ? -dueDiff(task.due) : Number.NaN;
          const doneDaysLabel =
            task.done && !terminated && Number.isFinite(overdueDays) && overdueDays > 0
              ? `完成 ${overdueDays} 天`
              : null;
          const dueHtml = doneDaysLabel
            ? `<span class="focus-note-due tone-done">${doneDaysLabel}</span>`
            : due
              ? `<span class="focus-note-due tone-${due.tone}">${esc(due.label)}</span>`
              : '';
          const hasFoot = Boolean(task.priority || task.owner || dueHtml);
          const mark = highlighted
            ? highlightMarkSvg(
                shape,
                `ov${(markSeq += 1)}`,
                'focus-tape-shape focus-tape-mark',
              )
            : '';
          return `<article class="focus-note${task.done ? ' is-done' : ''}${
            terminated ? ' is-terminated' : ''
          }${highlighted ? ' is-highlighted' : ''}" style="background-color:${esc(paper)};--note-ink-rgb:${
            dark ? '248,250,252' : '31,41,55'
          }">
  <span class="focus-tape${highlighted ? ' is-highlighted' : ''}"><span class="focus-tape-shape focus-tape-plain"></span>${mark}</span>
  <div class="focus-note-head"><span class="focus-note-code">${esc(task.code)}</span>${
    terminated
      ? '<span class="focus-note-done is-terminated">已终止</span>'
      : task.done
        ? '<span class="focus-note-done">已完成</span>'
        : ''
  }</div>
  <h3 class="focus-note-title">${esc(task.title)}</h3>${
    task.latest ? `\n  <p class="focus-note-latest">${overviewInlineMd(task.latest)}</p>` : ''
  }
  <div class="focus-note-foot">${
    task.priority
      ? `<span class="focus-note-priority tone-${task.priority.toLowerCase()}">${esc(
          task.priority,
        )}</span>`
      : ''
  }${task.owner ? `<span>@${esc(task.owner)}</span>` : ''}${dueHtml}${
    hasFoot ? '' : '<span>—</span>'
  }</div>
</article>`;
        })
        .join('\n');
      return `<section class="focus-col">
  <header class="focus-col-head"><svg class="focus-col-pin" viewBox="64 64 896 896" aria-hidden="true" focusable="false"><path fill="currentColor" d="M878.3 392.1L631.9 145.7c-6.5-6.5-15-9.7-23.5-9.7s-17 3.2-23.5 9.7L423.8 306.9c-12.2-1.4-24.5-2-36.8-2-73.2 0-146.4 24.1-206.5 72.3-15.4 12.3-16.6 35.4-2.7 49.4l181.7 181.7-215.4 215.2a15.8 15.8 0 00-4.6 9.8l-3.4 37.2c-.9 9.4 6.6 17.4 15.9 17.4.5 0 1 0 1.5-.1l37.2-3.4c3.7-.3 7.2-2 9.8-4.6l215.4-215.4 181.7 181.7c6.5 6.5 15 9.7 23.5 9.7 9.7 0 19.3-4.2 25.9-12.4 56.3-70.3 79.7-158.3 70.2-243.4l161.1-161.1c12.9-12.8 12.9-33.8 0-46.8z"/></svg><span class="focus-col-name">${esc(
        project.name,
      )}</span></header>
  <div class="focus-col-body">
  ${notes}
  </div>
</section>`;
    })
    .join('\n')}</div>`;
}

/** 便签「最新进展」与页面一致：按内联 Markdown 渲染（加粗等）。 */
function overviewInlineMd(text: string): string {
  const rendered = marked.parseInline(text, { gfm: true, breaks: false }) as string;
  return DOMPurify.sanitize(rendered, { USE_PROFILES: { html: true } });
}

/** 总览导出（今日关注）的着重标记颜色 / 线型 / 粗细，取自外观设置。 */
function overviewHighlightCss(appearance: AppearanceSettings): string {
  const color = appearance.highlightColor || DEFAULT_HIGHLIGHT_COLOR;
  const style = appearance.highlightLineStyle || DEFAULT_HIGHLIGHT_LINE_STYLE;
  const width = appearance.highlightLineWidth || DEFAULT_HIGHLIGHT_LINE_WIDTH;
  return `:root{--hl-color:${color};--hl-style:${style};--hl-width:${width}px;--hl-shadow:${alpha(
    color,
    0.36,
  )};--hl-glow:${alpha(color, 0.45)}}`;
}

/**
 * 导出「项目总览」：按当前页面所见 —— 指标卡开关、当前分栏（今日关注 /
 * 历史快讯项目列表）原样呈现。
 */
export function buildOverviewDocument(input: OverviewDocumentInput): ExportDoc {
  const sorted = sortOverviewProjects(input.projects, input.folders);
  const totals = input.projects.reduce(
    (acc, project) => ({
      total: acc.total + project.stats.total,
      done: acc.done + project.stats.done,
      open: acc.open + project.stats.open,
      terminated: acc.terminated + (project.stats.terminated ?? 0),
      overdue: acc.overdue + project.stats.overdue,
      today: acc.today + project.stats.today,
    }),
    { total: 0, done: 0, open: 0, terminated: 0, overdue: 0, today: 0 },
  );
  const completion = totals.total ? Math.round((totals.done / totals.total) * 100) : 0;
  const focusCount = input.projects.reduce(
    (total, project) => total + (project.focusTasks?.length ?? 0),
    0,
  );
  const tabLabel = input.tab === 'focus' ? '今日关注' : '历史快讯';

  const metaBits = [
    `共 ${input.projects.length} 个项目`,
    `总任务 ${totals.total}`,
    `已完成 ${totals.done}`,
    ...(totals.terminated ? [`已终止 ${totals.terminated}`] : []),
    `未完成 ${totals.open}`,
    `完成率 ${completion}%`,
  ];
  if (totals.overdue > 0) metaBits.push(`超时 ${totals.overdue}`);
  if (totals.today > 0) metaBits.push(`今日到期 ${totals.today}`);

  const scopeBits = [
    `当前分栏 ${tabLabel}`,
    `导出于 ${new Date().toLocaleString('zh-CN', { hour12: false })}`,
  ];

  const kpis =
    input.showKpis
      ? `<div class="ov-kpis">
  <div class="ov-kpi"><div><div class="ov-kpi-label">项目</div><div class="ov-kpi-sub">本地 Markdown</div></div><div class="ov-kpi-value">${input.projects.length}</div></div>
  <div class="ov-kpi"><div><div class="ov-kpi-label">总任务</div><div class="ov-kpi-sub">已完成 ${totals.done} 项${
    totals.terminated ? ` · 已终止 ${totals.terminated}` : ''
  }</div></div><div class="ov-kpi-value">${totals.total}</div></div>
  <div class="ov-kpi"><div><div class="ov-kpi-label">未完成</div><div class="ov-kpi-sub">完成率 ${completion}%</div></div><div class="ov-kpi-value accent">${totals.open}</div></div>
  <div class="ov-kpi"><div><div class="ov-kpi-label">已超时</div><div class="ov-kpi-sub">今天到期 ${totals.today} 项</div></div><div class="ov-kpi-value${totals.overdue > 0 ? ' danger' : ''}">${totals.overdue}</div></div>
</div>`
      : '';

  const section =
    input.tab === 'focus'
      ? `<section class="ov-sec"><h2 class="ov-sec-title">今日关注<span class="ov-sec-count">${focusCount} 项标记</span></h2>${renderOverviewFocus(
          sorted,
          input.appearance,
        )}</section>`
      : `<section class="ov-sec"><h2 class="ov-sec-title">历史快讯<span class="ov-sec-count">${input.projects.length} 个项目</span></h2>${renderOverviewProjects(
          sorted,
          input.statuses ?? [],
        )}</section>`;

  const html = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>项目总览 · ${tabLabel}</title>
<style>${paletteCss(input.appearance)}
${overviewHighlightCss(input.appearance)}
${DOC_CSS}
${OVERVIEW_CSS}
@page{size:A4 ${input.tab === 'projects' ? 'landscape' : 'portrait'};margin:0}
</style>
</head>
<body>
<header class="doc-head">
  <h1>项目总览</h1>
  <span class="badge">总览</span>
  <p class="doc-meta">${metaBits.join(' · ')}</p>
  <p class="doc-scope">${scopeBits.join(' · ')}</p>
</header>
<main>
${kpis}
${section}
</main>
<footer class="doc-foot">导出自 ${esc(exportBrandTitle(input.brandTitle))} · 内容与当前项目总览页面一致</footer>
</body>
</html>
`;

  return {
    name: safeFilename(`项目总览-${tabLabel}`),
    html,
    layout: input.tab === 'projects' ? 'list' : 'board',
  };
}
