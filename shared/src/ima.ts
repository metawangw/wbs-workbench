/**
 * 腾讯 ima 知识库同步设置与状态类型（服务端 / 前端共用）。
 */

export const IMA_INTERVAL_OPTIONS = [5, 15, 30, 60, 180, 360, 720, 1440] as const;
export type ImaIntervalMinutes = (typeof IMA_INTERVAL_OPTIONS)[number];

export interface ImaSettings {
  /** 启用 ima 同步能力（总开关）。 */
  enabled: boolean;
  /** ima 智能体接口 Client ID。 */
  clientId: string;
  /** ima 智能体接口 API Key。 */
  apiKey: string;
  /** 目标知识库 ID（来自「读取知识库」）。 */
  knowledgeBaseId: string;
  /** 目标知识库名称（展示用）。 */
  knowledgeBaseName: string;
  /** 是否按间隔自动定时同步。 */
  autoSync: boolean;
  /** 定时同步间隔（分钟）。 */
  intervalMinutes: number;
  /** 选中的同步文件键：`project:<相对路径>` / `vault:<资料 id>`。 */
  files: string[];
}

export const DEFAULT_IMA: ImaSettings = {
  enabled: false,
  clientId: '',
  apiKey: '',
  knowledgeBaseId: '',
  knowledgeBaseName: '',
  autoSync: false,
  intervalMinutes: 60,
  files: [],
};

export function normalizeImaSettings(value: unknown): ImaSettings {
  const raw = value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
  const text = (input: unknown, max = 400): string =>
    typeof input === 'string' ? input.trim().slice(0, max) : '';
  const interval = Number(raw.intervalMinutes);
  const intervalMinutes = (IMA_INTERVAL_OPTIONS as readonly number[]).includes(interval)
    ? interval
    : DEFAULT_IMA.intervalMinutes;
  const files = Array.isArray(raw.files)
    ? Array.from(
        new Set(
          raw.files.filter(
            (item): item is string =>
              typeof item === 'string' &&
              (item.startsWith('project:') || item.startsWith('vault:')) &&
              item.length > 8,
          ),
        ),
      ).slice(0, 2000)
    : [];
  return {
    enabled: raw.enabled === true,
    clientId: text(raw.clientId, 200),
    apiKey: text(raw.apiKey, 500),
    knowledgeBaseId: text(raw.knowledgeBaseId, 200),
    knowledgeBaseName: text(raw.knowledgeBaseName, 200),
    autoSync: raw.autoSync === true,
    intervalMinutes,
    files,
  };
}

export type ImaFileKind = 'project' | 'vault';

/** 可同步文件列表项（合并当前本地文件与选中状态/最近同步结果）。 */
export interface ImaFileOption {
  key: string;
  kind: ImaFileKind;
  /** 展示名称（不含扩展名）。 */
  name: string;
  /** 项目：相对数据目录的路径；安全堡垒：资料文件名。 */
  detail: string;
  /** 本地文件是否仍然存在（已删除的选中项仍列出以便取消勾选）。 */
  exists: boolean;
  /** 是否在同步选择清单中。 */
  selected: boolean;
  /** 上次成功同步时间（ISO）。 */
  syncedAt?: string;
  /** 上次同步状态。 */
  lastStatus?: ImaSyncItemStatus;
  lastMessage?: string;
}

export type ImaSyncItemStatus = 'created' | 'updated' | 'unchanged' | 'failed' | 'locked';

export interface ImaSyncItemResult {
  key: string;
  title: string;
  status: ImaSyncItemStatus;
  message?: string;
}

export interface ImaSyncResult {
  at: string;
  trigger: 'manual' | 'schedule';
  ok: boolean;
  created: number;
  updated: number;
  unchanged: number;
  failed: number;
  locked: number;
  items: ImaSyncItemResult[];
  message?: string;
}

export interface ImaSyncFileState {
  key: string;
  title: string;
  hash: string;
  syncedAt: string;
  mediaId?: string;
  /** 该条记录所属知识库；切换知识库后自动重新上传。 */
  kbId?: string;
}

export interface ImaSyncStatus {
  running: boolean;
  lastRunAt?: string;
  nextRunAt?: string;
  lastResult?: ImaSyncResult;
  ledger: Record<string, ImaSyncFileState>;
}

export interface ImaKnowledgeBaseOption {
  id: string;
  name: string;
}
