/**
 * Client-side settings helpers.
 *
 * Canonical types/defaults/validation live in @wbs/shared and are persisted by
 * the server in `.wbs-config.json`. localStorage is kept only as an
 * instant-paint cache so the first frame does not flash before the server
 * responds; the server config is always the source of truth on `init()`.
 */

import {
  BRAND_ACCENT,
  DEFAULT_APPEARANCE,
  DEFAULT_BRAND,
  DEFAULT_CREATED_COLOR,
  DEFAULT_IMP_HIGH_COLOR,
  DEFAULT_IMP_LOW_COLOR,
  DEFAULT_IMP_MID_COLOR,
  DEFAULT_IMA,
  DEFAULT_P0_COLOR,
  DEFAULT_P1_COLOR,
  DEFAULT_P2_COLOR,
  DEFAULT_PROJECT_STATUSES,
  DEFAULT_SETTINGS,
  DEFAULT_TASK_STATUSES,
  DEFAULT_VAULT,
  DEFAULT_TITLE_COLOR,
  DEFAULT_VERSION_COLOR,
  DEFAULT_FOCUS_CARD_WIDTH,
  DEFAULT_HIGHLIGHT_COLOR,
  DEFAULT_HIGHLIGHT_LINE_STYLE,
  DEFAULT_HIGHLIGHT_LINE_WIDTH,
  DEFAULT_HIGHLIGHT_SHAPE,
  DEFAULT_PRIVACY_IDLE_MINUTES,
  DEFAULT_PRIVACY_MODE,
  PRIVACY_IDLE_MINUTES,
  PRIVACY_MODE_KEYS,
  HIGHLIGHT_SHAPE_KEYS,
  FOCUS_CARD_WIDTH_MAX,
  HIGHLIGHT_LINE_WIDTH_MAX,
  HIGHLIGHT_LINE_WIDTH_MIN,
  FOCUS_CARD_WIDTH_MIN,
  MAX_PROJECT_STATUSES,
  MAX_PROJECT_STATUS_NAME,
  MAX_TASK_STATUS_NAME,
  MAX_TASK_STATUSES,
  PROJECT_STATUS_ICONS,
  STATUS_COLOR_POOL,
  buildFavicon,
  defaultStatusIcon,
  fontSizeBump,
  normalizeAppearance,
  normalizeBrand,
  normalizeProjectStatuses,
  normalizeSettings,
  normalizeTaskStatuses,
  normalizeVaultSettings,
  normalizeImaSettings,
  projectStatusColor,
  projectStatusIcon,
  taskStatusDef,
  type AppearanceSettings,
  type AppSettings,
  type BrandSettings,
  type FontSize,
  type HighlightLineStyle,
  type HighlightShape,
  type ImaSettings,
  type ListProgressAlign,
  type ListProgressDetail,
  type PageStyle,
  type PrivacyMode,
  type ProjectStatusDef,
  type ProjectStatusIconKey,
  type SidebarPosition,
  type TaskStatusDef,
  type TaskStatusKey,
  type VaultSettings,
} from '@wbs/shared';

export {
  BRAND_ACCENT,
  DEFAULT_APPEARANCE,
  DEFAULT_BRAND,
  DEFAULT_CREATED_COLOR,
  DEFAULT_IMP_HIGH_COLOR,
  DEFAULT_IMP_LOW_COLOR,
  DEFAULT_IMP_MID_COLOR,
  DEFAULT_IMA,
  DEFAULT_P0_COLOR,
  DEFAULT_P1_COLOR,
  DEFAULT_P2_COLOR,
  DEFAULT_PROJECT_STATUSES,
  DEFAULT_SETTINGS,
  DEFAULT_TASK_STATUSES,
  DEFAULT_VAULT,
  DEFAULT_TITLE_COLOR,
  DEFAULT_VERSION_COLOR,
  DEFAULT_FOCUS_CARD_WIDTH,
  DEFAULT_HIGHLIGHT_COLOR,
  DEFAULT_HIGHLIGHT_LINE_STYLE,
  DEFAULT_HIGHLIGHT_LINE_WIDTH,
  DEFAULT_HIGHLIGHT_SHAPE,
  DEFAULT_PRIVACY_IDLE_MINUTES,
  DEFAULT_PRIVACY_MODE,
  PRIVACY_IDLE_MINUTES,
  PRIVACY_MODE_KEYS,
  HIGHLIGHT_SHAPE_KEYS,
  FOCUS_CARD_WIDTH_MAX,
  HIGHLIGHT_LINE_WIDTH_MAX,
  HIGHLIGHT_LINE_WIDTH_MIN,
  FOCUS_CARD_WIDTH_MIN,
  MAX_PROJECT_STATUSES,
  MAX_PROJECT_STATUS_NAME,
  MAX_TASK_STATUS_NAME,
  MAX_TASK_STATUSES,
  PROJECT_STATUS_ICONS,
  STATUS_COLOR_POOL,
  buildFavicon,
  defaultStatusIcon,
  fontSizeBump,
  normalizeAppearance,
  normalizeBrand,
  normalizeProjectStatuses,
  normalizeSettings,
  normalizeTaskStatuses,
  normalizeVaultSettings,
  normalizeImaSettings,
  projectStatusColor,
  projectStatusIcon,
  taskStatusDef,
  type AppearanceSettings,
  type AppSettings,
  type BrandSettings,
  type FontSize,
  type HighlightLineStyle,
  type HighlightShape,
  type ImaSettings,
  type ListProgressAlign,
  type ListProgressDetail,
  type PageStyle,
  type PrivacyMode,
  type ProjectStatusDef,
  type ProjectStatusIconKey,
  type SidebarPosition,
  type TaskStatusDef,
  type TaskStatusKey,
  type VaultSettings,
};

export interface PresetColor {
  name: string;
  value: string;
}

export const ICON_COLOR_PRESETS: PresetColor[] = [
  { name: '经典蓝', value: '#2563eb' },
  { name: '靛青', value: '#4f46e5' },
  { name: '优雅紫', value: '#7a5af8' },
  { name: '青碧', value: '#0e9384' },
  { name: '生机绿', value: '#12b76a' },
  { name: '活力橙', value: '#f79009' },
  { name: '热情红', value: '#d92d20' },
];

const KEY_SETTINGS = 'wbs.settings.v2';

function readCache(): AppSettings {
  try {
    const raw = localStorage.getItem(KEY_SETTINGS);
    if (!raw) return normalizeSettings(DEFAULT_SETTINGS);
    return normalizeSettings(JSON.parse(raw));
  } catch {
    return normalizeSettings(DEFAULT_SETTINGS);
  }
}

function writeCache(value: AppSettings): void {
  try {
    localStorage.setItem(KEY_SETTINGS, JSON.stringify(value));
  } catch {
    /* storage may be unavailable; settings still apply for this session */
  }
}

/** Instant-paint cache read (server value overwrites it on init). */
export function loadAppearance(): AppearanceSettings {
  return readCache().appearance;
}

export function loadBrand(): BrandSettings {
  return readCache().brand;
}

export function loadStatuses(): ProjectStatusDef[] {
  return readCache().statuses;
}

export function loadTaskStatuses(): TaskStatusDef[] {
  return readCache().taskStatuses;
}

export function saveTaskStatuses(value: TaskStatusDef[]): void {
  writeCache({ ...readCache(), taskStatuses: value });
}

export function loadVault(): VaultSettings {
  return readCache().vault;
}

export function saveVault(value: VaultSettings): void {
  writeCache({ ...readCache(), vault: value });
}

export function loadIma(): ImaSettings {
  return readCache().ima;
}

export function saveIma(value: ImaSettings): void {
  writeCache({ ...readCache(), ima: value });
}

export function saveAppearance(value: AppearanceSettings): void {
  writeCache({ ...readCache(), appearance: value });
}

export function saveBrand(value: BrandSettings): void {
  writeCache({ ...readCache(), brand: value });
}

export function saveStatuses(value: ProjectStatusDef[]): void {
  writeCache({ ...readCache(), statuses: value });
}

/** Cache the settings received from the server so the next paint is instant. */
export function cacheSettings(value: AppSettings): void {
  writeCache(normalizeSettings(value));
}
