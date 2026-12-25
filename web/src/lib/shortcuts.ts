/**
 * 全局快捷键定义与本地持久化。
 *
 * 快捷键属于个人键盘习惯，与侧栏收起/自动隐藏一样只存浏览器 localStorage，
 * 不进入服务端 .wbs-config.json，避免旧后台服务丢弃自定义键位。
 */

export type ShortcutId =
  | 'overview'
  | 'privacy'
  | 'kpis'
  | 'sidebar'
  | 'vault'
  | 'search'
  | 'newTask';

export type ShortcutMap = Record<ShortcutId, string>;

export interface ShortcutDef {
  id: ShortcutId;
  label: string;
  desc: string;
  defaultKey: string;
  /** 只读说明项：展示固定键位，不参与录制自定义。 */
  readOnly?: boolean;
}

/** 固定搜索键，不开放自定义。 */
export const SEARCH_SHORTCUT = '/';

/** 设置页展示顺序与默认键位；只读项排在最后。 */
export const SHORTCUT_DEFS: ShortcutDef[] = [
  { id: 'overview', label: '返回总览', desc: '切换总览标签，其他页返回总览', defaultKey: 'r' },
  { id: 'privacy', label: '页面脱敏', desc: '启用页面脱敏后生效', defaultKey: 'h' },
  { id: 'kpis', label: '总览指标卡', desc: '显示 / 隐藏指标卡', defaultKey: 'g' },
  { id: 'sidebar', label: '侧边栏', desc: '切换侧栏，自动隐藏下临时调出', defaultKey: 'f' },
  { id: 'vault', label: '安全堡垒', desc: '返回最近打开的安全堡垒', defaultKey: 'v' },
  { id: 'newTask', label: '新建任务', desc: '在项目页新建任务', defaultKey: 'n' },
  { id: 'search', label: '搜索', desc: '聚焦搜索框', defaultKey: SEARCH_SHORTCUT, readOnly: true },
];

export const DEFAULT_SHORTCUTS: ShortcutMap = Object.fromEntries(
  SHORTCUT_DEFS.map((def) => [def.id, def.defaultKey]),
) as ShortcutMap;

const STORAGE_KEY = 'wbs.shortcuts';

/** 合法键位：单个可打印字符（字母/数字/符号），大小写不敏感。 */
export function normalizeShortcutKey(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const key = raw.trim();
  if (key.length !== 1 || /\s/.test(key)) return '';
  const code = key.charCodeAt(0);
  if (code < 33 || code === 127) return '';
  return key.toLowerCase();
}

/** 过滤非法键位与冲突键位，保证任意两份配置都能安全加载。 */
export function normalizeShortcuts(raw: unknown): ShortcutMap {
  const result = { ...DEFAULT_SHORTCUTS };
  const used = new Set<string>();
  for (const def of SHORTCUT_DEFS) {
    if (def.readOnly) used.add(def.defaultKey);
  }
  if (!raw || typeof raw !== 'object') return result;
  const source = raw as Record<string, unknown>;
  for (const def of SHORTCUT_DEFS) {
    if (def.readOnly) continue;
    const key = normalizeShortcutKey(source[def.id]);
    if (key && !used.has(key)) {
      result[def.id] = key;
      used.add(key);
    }
  }
  return result;
}

const SWAP_MIGRATION_KEY = 'wbs.shortcuts.swapped';

/** 一次性迁移旧默认「指标卡 f / 侧栏 g」，仅调整仍停在旧默认的项。 */
function migrateLegacySwap(raw: unknown): unknown {
  if (!raw || typeof raw !== 'object') return raw;
  const source = raw as Record<string, unknown>;
  const next = { ...source };
  if (source.kpis === 'f' && source.sidebar !== 'f') next.kpis = 'g';
  if (source.sidebar === 'g' && source.kpis !== 'g') next.sidebar = 'f';
  return next;
}

export function loadShortcuts(): ShortcutMap {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (localStorage.getItem(SWAP_MIGRATION_KEY) === '1') {
      return raw ? normalizeShortcuts(JSON.parse(raw)) : { ...DEFAULT_SHORTCUTS };
    }
    const result = raw
      ? normalizeShortcuts(migrateLegacySwap(JSON.parse(raw)))
      : { ...DEFAULT_SHORTCUTS };
    saveShortcuts(result);
    localStorage.setItem(SWAP_MIGRATION_KEY, '1');
    return result;
  } catch {
    return { ...DEFAULT_SHORTCUTS };
  }
}

export function saveShortcuts(value: ShortcutMap): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(value));
  } catch {
    /* storage may be unavailable */
  }
}

/** 设置页按键显示：字母统一大写，符号保持原样。 */
export function formatShortcut(key: string): string {
  return key ? key.toUpperCase() : '—';
}

/** 匹配单键快捷键；Ctrl / Alt / Meta 组合键一律放行给浏览器。 */
export function matchesShortcut(event: KeyboardEvent, key: string): boolean {
  if (!key || event.ctrlKey || event.metaKey || event.altKey) return false;
  return event.key.toLowerCase() === key;
}
