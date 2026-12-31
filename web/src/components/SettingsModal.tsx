import { useEffect, useState } from 'react';
import {
  App as AntApp,
  Button,
  Input,
  Modal,
  Popover,
  Select,
  Slider,
  Switch,
  Tooltip,
} from 'antd';
import {
  AppstoreOutlined,
  ArrowDownOutlined,
  ArrowUpOutlined,
  BgColorsOutlined,
  CheckOutlined,
  CloudSyncOutlined,
  DeleteOutlined,
  DownOutlined,
  FolderOpenOutlined,
  OrderedListOutlined,
  PlusOutlined,
  ReloadOutlined,
  SettingOutlined,
  TagsOutlined,
} from '@ant-design/icons';
import { useStore } from '../store';
import {
  DEFAULT_SHORTCUTS,
  SHORTCUT_DEFS,
  formatShortcut,
  normalizeShortcutKey,
  type ShortcutId,
} from '../lib/shortcuts';
import DirPicker from './DirPicker';
import ImaSettingsPane from './ImaSettingsPane';
import VaultSettingsCard from './VaultSettingsCard';
import { brandGlyphStyle } from './atoms';
import HighlightMark, {
  HIGHLIGHT_SHAPE_GROUPS,
  highlightShapeLabel,
} from './HighlightMark';
import StatusIcon from './StatusIcon';
import {
  DEFAULT_BRAND,
  DEFAULT_CREATED_COLOR,
  DEFAULT_FOCUS_CARD_WIDTH,
  DEFAULT_HIGHLIGHT_COLOR,
  DEFAULT_HIGHLIGHT_LINE_STYLE,
  DEFAULT_HIGHLIGHT_LINE_WIDTH,
  DEFAULT_HIGHLIGHT_SHAPE,
  DEFAULT_PRIVACY_IDLE_MINUTES,
  DEFAULT_PRIVACY_MODE,
  PRIVACY_IDLE_MINUTES,
  FOCUS_CARD_WIDTH_MAX,
  HIGHLIGHT_LINE_WIDTH_MAX,
  HIGHLIGHT_LINE_WIDTH_MIN,
  FOCUS_CARD_WIDTH_MIN,
  DEFAULT_IMP_HIGH_COLOR,
  DEFAULT_IMP_LOW_COLOR,
  DEFAULT_IMP_MID_COLOR,
  DEFAULT_P0_COLOR,
  DEFAULT_P1_COLOR,
  DEFAULT_P2_COLOR,
  DEFAULT_PROJECT_STATUSES,
  DEFAULT_TASK_STATUSES,
  DEFAULT_TITLE_COLOR,
  DEFAULT_VERSION_COLOR,
  ICON_COLOR_PRESETS,
  MAX_PROJECT_STATUSES,
  MAX_PROJECT_STATUS_NAME,
  MAX_TASK_STATUS_NAME,
  MAX_TASK_STATUSES,
  PROJECT_STATUS_ICONS,
  STATUS_COLOR_POOL,
  type FontSize,
  type HighlightLineStyle,
  type HighlightShape,
  type ListProgressAlign,
  type ListProgressDetail,
  type PrivacyMode,
  type ProjectStatusDef,
  type SidebarPosition,
  type TaskStatusDef,
} from '../lib/settings';

type Section = 'general' | 'shortcuts' | 'appearance' | 'sync' | 'statuses' | 'brand';

const SECTIONS: Array<{
  key: Section;
  label: string;
  keywords: string;
  icon: React.ReactNode;
}> = [
  {
    key: 'general',
    label: '常规',
    keywords: '目录 数据源 路径 构建 脱敏 隐私 防窥 快捷键 H 计时器 自动 雾幕 暗化',
    icon: <AppstoreOutlined />,
  },
  {
    key: 'shortcuts',
    label: '快捷键',
    keywords: '快捷键 按键 自定义 键位 恢复默认 返回总览 脱敏 指标卡 侧边栏 安全堡垒 搜索 新建任务',
    icon: <OrderedListOutlined />,
  },
  {
    key: 'appearance',
    label: '外观',
    keywords: '外观 界面 颜色 字号 紧凑 优先级 标记 提示 着重 高亮 票根 最新进展 靠左 靠右 今日关注 贴纸 宽度 侧边栏 左侧 右侧 停靠 位置 线条 线型 粗细 实线 虚线 点线 无线条 描边 图形 形状 款式 领结 蝴蝶结 中国结 回纹 方胜 如意 文档 代码块 换行 自动换行 markdown 代码 折行 横向滚动',
    icon: <BgColorsOutlined />,
  },
  {
    key: 'sync',
    label: '同步',
    keywords: 'ima 腾讯 知识库 同步 定时 自动 文件 项目文件 安全堡垒资料 clientid apikey 凭证 选择 立即同步',
    icon: <CloudSyncOutlined />,
  },
  {
    key: 'statuses',
    label: '状态',
    keywords: '项目状态 任务状态 自定义 名称 颜色 数量 排序 图标 进行中 已完成 终止',
    icon: <TagsOutlined />,
  },
  {
    key: 'brand',
    label: '品牌',
    keywords: '名称 副名称 图标 圆角 颜色',
    icon: <SettingOutlined />,
  },
];

function isAbsoluteDir(value: string): boolean {
  return /^[a-zA-Z]:[\\/]/.test(value) || value.startsWith('/');
}

function parentOfPath(value: string): string | null {
  const trimmed = value.replace(/[\\/]+$/, '');
  if (/^[a-zA-Z]:$/.test(trimmed)) return null;
  const index = Math.max(trimmed.lastIndexOf('\\'), trimmed.lastIndexOf('/'));
  if (index <= 0) return null;
  let parent = trimmed.slice(0, index);
  if (/^[a-zA-Z]:$/.test(parent)) parent += '\\';
  return parent;
}

function SectionCard({
  title,
  children,
  className = '',
}: {
  title: string;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <section className={`ob-card ${className}`.trim()}>
      <h4 className="ob-card-title">{title}</h4>
      <div className="ob-card-body">{children}</div>
    </section>
  );
}

function SettingRow({
  title,
  desc,
  children,
  className = '',
}: {
  title: string;
  desc?: string;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <div className={`ob-row ${className}`.trim()}>
      <div className="ob-row-info">
        <strong>{title}</strong>
        {desc ? <span>{desc}</span> : null}
      </div>
      <div className="ob-row-control">{children}</div>
    </div>
  );
}

/** Obsidian-like colour setting: a round swatch, preset palette and a reset. */
function ColorControl({
  value,
  label,
  onChange,
  onReset,
}: {
  value: string;
  label: string;
  onChange: (color: string) => void;
  onReset: () => void;
}) {
  return (
    <div className="ob-color-control">
      <Popover
        trigger="click"
        placement="bottomRight"
        title={label}
        content={
          <div className="ob-color-popover">
            <div className="color-presets">
              {ICON_COLOR_PRESETS.map((preset) => (
                <button
                  type="button"
                  key={preset.value}
                  title={preset.name}
                  className={`color-swatch${
                    value.toLowerCase() === preset.value.toLowerCase() ? ' is-active' : ''
                  }`}
                  style={{ background: preset.value }}
                  onClick={() => onChange(preset.value)}
                >
                  {value.toLowerCase() === preset.value.toLowerCase() ? <CheckOutlined /> : null}
                </button>
              ))}
            </div>
            <label className="ob-color-custom">
              自定义
              <input
                type="color"
                value={value}
                onChange={(event) => onChange(event.target.value)}
              />
            </label>
          </div>
        }
      >
        <button
          type="button"
          className="ob-color-button"
          style={{ background: value }}
          aria-label={label}
        />
      </Popover>
      <Tooltip title="恢复默认">
        <button
          type="button"
          className="ob-color-reset"
          onClick={onReset}
          aria-label={`恢复默认${label}`}
        >
          <ReloadOutlined />
        </button>
      </Tooltip>
    </div>
  );
}

/** Swatch palette for project statuses: tone pool first, then brand presets. */
const STATUS_SWATCHES = Array.from(
  new Set([...STATUS_COLOR_POOL, ...ICON_COLOR_PRESETS.map((preset) => preset.value)]),
);

function StatusColorPicker({
  value,
  label,
  onChange,
}: {
  value: string;
  label: string;
  onChange: (color: string) => void;
}) {
  const active = (color: string) => value.toLowerCase() === color.toLowerCase();
  return (
    <Popover
      trigger="click"
      placement="bottomLeft"
      title={label}
      content={
        <div className="ob-color-popover">
          <div className="color-presets">
            {STATUS_SWATCHES.map((color) => (
              <button
                type="button"
                key={color}
                title={color}
                className={`color-swatch${active(color) ? ' is-active' : ''}`}
                style={{ background: color }}
                onClick={() => onChange(color)}
              >
                {active(color) ? <CheckOutlined /> : null}
              </button>
            ))}
          </div>
          <label className="ob-color-custom">
            自定义
            <input
              type="color"
              value={value}
              onChange={(event) => onChange(event.target.value)}
            />
          </label>
        </div>
      }
    >
      <button
        type="button"
        className="status-def-swatch"
        style={{ background: value }}
        aria-label={label}
      />
    </Popover>
  );
}

/** 状态图标选择器：图形用状态自定义色绘制，改色后预览即时跟随。 */
function StatusIconPicker({
  value,
  color,
  name,
  onChange,
}: {
  value: string;
  color: string;
  name: string;
  onChange: (icon: string) => void;
}) {
  const label = PROJECT_STATUS_ICONS.find((item) => item.key === value)?.label ?? '空心环';
  return (
    <Popover
      trigger="click"
      placement="bottomLeft"
      title="选择状态图标"
      content={
        <div className="status-icon-grid">
          {PROJECT_STATUS_ICONS.map((item) => (
            <button
              type="button"
              key={item.key}
              title={item.label}
              className={`status-icon-option${item.key === value ? ' is-active' : ''}`}
              onClick={() => onChange(item.key)}
            >
              <StatusIcon icon={item.key} color={color} size={21} />
            </button>
          ))}
        </div>
      }
    >
      <button
        type="button"
        className="status-def-icon-btn"
        title={`${name}的图标：${label}`}
        aria-label={`${name}的图标`}
      >
        <StatusIcon icon={value} color={color} size={15} />
      </button>
    </Popover>
  );
}

/** 一行任务状态配置：颜色 + 图标 + 名称 + 实时胶囊预览 + 上下移动 + 删除。 */
function TaskStatusRow({
  def,
  index,
  total,
  onRename,
  onRecolor,
  onIcon,
  onDelete,
  onMove,
}: {
  def: TaskStatusDef;
  index: number;
  total: number;
  onRename: (key: TaskStatusDef['key'], name: string) => void;
  onRecolor: (key: TaskStatusDef['key'], color: string) => void;
  onIcon: (key: TaskStatusDef['key'], icon: string) => void;
  onDelete: (key: TaskStatusDef['key']) => void;
  onMove: (index: number, delta: number) => void;
}) {
  const [draft, setDraft] = useState(def.name);

  useEffect(() => {
    setDraft(def.name);
  }, [def.name]);

  const commit = () => {
    const name = draft.replace(/\s+/g, ' ').trim().slice(0, MAX_TASK_STATUS_NAME);
    if (!name || name === def.name) {
      setDraft(def.name);
      return;
    }
    onRename(def.key, name);
    setDraft(name);
  };

  const style = {
    color: def.color,
    background: `color-mix(in srgb, ${def.color} 10%, var(--surface))`,
  } as React.CSSProperties;
  return (
    <div className="task-status-def-row">
      <StatusColorPicker
        value={def.color}
        label={`${def.name}的文字色`}
        onChange={(color) => onRecolor(def.key, color)}
      />
      <StatusIconPicker
        value={def.icon}
        color={def.color}
        name={def.name}
        onChange={(icon) => onIcon(def.key, icon)}
      />
      <Input
        className="status-def-name"
        value={draft}
        maxLength={MAX_TASK_STATUS_NAME}
        placeholder="状态名称"
        onChange={(event) => setDraft(event.target.value)}
        onBlur={commit}
        onPressEnter={commit}
      />
      <span className="task-status-def-preview" style={style}>
        <StatusIcon icon={def.icon} color={def.color} size={12} />
        {def.name}
      </span>
      <div className="status-def-actions task-status-actions">
        <Tooltip title="上移">
          <Button
            type="text"
            size="small"
            aria-label="上移"
            icon={<ArrowUpOutlined />}
            disabled={index === 0}
            onClick={() => onMove(index, -1)}
          />
        </Tooltip>
        <Tooltip title="下移">
          <Button
            type="text"
            size="small"
            aria-label="下移"
            icon={<ArrowDownOutlined />}
            disabled={index === total - 1}
            onClick={() => onMove(index, 1)}
          />
        </Tooltip>
        <Tooltip title={total <= 1 ? '至少保留一个状态' : '删除'}>
          <Button
            type="text"
            size="small"
            danger
            aria-label="删除状态"
            icon={<DeleteOutlined />}
            disabled={total <= 1}
            onClick={() => onDelete(def.key)}
          />
        </Tooltip>
      </div>
    </div>
  );
}

/** 图形选择器：与状态图标选择器同款，所有图形在同一个面板里集中展示，按组排列。 */
function HighlightShapePicker({
  value,
  onChange,
}: {
  value: HighlightShape;
  onChange: (shape: HighlightShape) => void;
}) {
  const label = highlightShapeLabel(value);
  return (
    <Popover
      trigger="click"
      placement="bottomRight"
      title="选择图形"
      content={
        <div className="highlight-shape-panel">
          <div className="highlight-shape-grid" role="listbox" aria-label="着重标记图形">
            {HIGHLIGHT_SHAPE_GROUPS.flatMap((group) =>
              group.shapes.map((item) => (
                <button
                  type="button"
                  key={item.value}
                  role="option"
                  title={`${group.title} · ${item.label}`}
                  aria-selected={item.value === value}
                  className={`highlight-shape-option${
                    item.value === value ? ' is-active' : ''
                  }`}
                  onClick={() => onChange(item.value)}
                >
                  <span className="highlight-shape-preview">
                    <HighlightMark shape={item.value} />
                  </span>
                  <span className="highlight-shape-name">{item.label}</span>
                </button>
              )),
            )}
          </div>
        </div>
      }
    >
      <button
        type="button"
        className="highlight-shape-trigger"
        aria-label="选择图形"
        title={`当前图形：${label}`}
      >
        <span className="highlight-shape-preview">
          <HighlightMark shape={value} />
        </span>
        <span className="highlight-shape-current">{label}</span>
        <DownOutlined />
      </button>
    </Popover>
  );
}

/** One editable row: colour, name (commit on blur/enter), chip preview, order. */
function StatusDefRow({
  def,
  index,
  total,
  onRename,
  onRecolor,
  onIcon,
  onDelete,
  onMove,
}: {
  def: ProjectStatusDef;
  index: number;
  total: number;
  onRename: (from: string, to: string) => boolean;
  onRecolor: (name: string, color: string) => void;
  onIcon: (name: string, icon: string) => void;
  onDelete: (name: string) => void;
  onMove: (index: number, delta: number) => void;
}) {
  const [draft, setDraft] = useState(def.name);

  useEffect(() => {
    setDraft(def.name);
  }, [def.name]);

  const commit = () => {
    const name = draft.replace(/\s+/g, ' ').trim().slice(0, MAX_PROJECT_STATUS_NAME);
    if (!name || name === def.name) {
      setDraft(def.name);
      return;
    }
    if (!onRename(def.name, name)) setDraft(def.name);
    else setDraft(name);
  };

  return (
    <div className="status-def-row">
      <StatusColorPicker
        value={def.color}
        label={`${def.name}的颜色`}
        onChange={(color) => onRecolor(def.name, color)}
      />
      <StatusIconPicker
        value={def.icon ?? 'ring'}
        color={def.color}
        name={def.name}
        onChange={(icon) => onIcon(def.name, icon)}
      />
      <Input
        className="status-def-name"
        value={draft}
        maxLength={MAX_PROJECT_STATUS_NAME}
        placeholder="状态名称"
        onChange={(event) => setDraft(event.target.value)}
        onBlur={commit}
        onPressEnter={commit}
      />
      <span className="status-def-chip" style={{ '--sc': def.color } as React.CSSProperties}>
        {def.name}
      </span>
      <div className="status-def-actions">
        <Tooltip title="上移">
          <Button
            type="text"
            size="small"
            aria-label="上移"
            icon={<ArrowUpOutlined />}
            disabled={index === 0}
            onClick={() => onMove(index, -1)}
          />
        </Tooltip>
        <Tooltip title="下移">
          <Button
            type="text"
            size="small"
            aria-label="下移"
            icon={<ArrowDownOutlined />}
            disabled={index === total - 1}
            onClick={() => onMove(index, 1)}
          />
        </Tooltip>
        <Tooltip title={total <= 1 ? '至少保留一个状态' : '删除'}>
          <Button
            type="text"
            size="small"
            danger
            aria-label="删除状态"
            icon={<DeleteOutlined />}
            disabled={total <= 1}
            onClick={() => onDelete(def.name)}
          />
        </Tooltip>
      </div>
    </div>
  );
}

export default function SettingsModal() {
  const settingsOpen = useStore((state) => state.settingsOpen);
  const closeSettings = useStore((state) => state.closeSettings);
  const dataDir = useStore((state) => state.dataDir);
  const builtAt = useStore((state) => state.builtAt);
  const setDataDir = useStore((state) => state.setDataDir);
  const appearance = useStore((state) => state.appearance);
  const setAppearance = useStore((state) => state.setAppearance);
  const brand = useStore((state) => state.brand);
  const setBrand = useStore((state) => state.setBrand);
  const statuses = useStore((state) => state.statuses);
  const setStatuses = useStore((state) => state.setStatuses);
  const taskStatuses = useStore((state) => state.taskStatuses);
  const setTaskStatuses = useStore((state) => state.setTaskStatuses);
  const shortcuts = useStore((state) => state.shortcuts);
  const setShortcut = useStore((state) => state.setShortcut);
  const resetShortcut = useStore((state) => state.resetShortcut);
  const resetShortcuts = useStore((state) => state.resetShortcuts);
  const { message } = AntApp.useApp();

  const [section, setSection] = useState<Section>('general');
  const [dirInput, setDirInput] = useState(dataDir || '');
  const [dirSaving, setDirSaving] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [recording, setRecording] = useState<ShortcutId | null>(null);

  useEffect(() => {
    if (settingsOpen) setDirInput(dataDir || '');
  }, [settingsOpen, dataDir]);

  // 捕获阶段录制单键，避免改动键位时误触发应用快捷键。
  useEffect(() => {
    if (!recording) return;
    if (SHORTCUT_DEFS.find((def) => def.id === recording)?.readOnly) {
      setRecording(null);
      return;
    }
    const onKeyDown = (event: KeyboardEvent) => {
      event.preventDefault();
      event.stopPropagation();
      if (event.key === 'Escape') {
        setRecording(null);
        return;
      }
      if (event.ctrlKey || event.metaKey || event.altKey) {
        message.warning('仅支持单键');
        return;
      }
      const key = normalizeShortcutKey(event.key);
      if (!key) {
        message.warning('请按字母、数字或符号键');
        return;
      }
      const conflict = SHORTCUT_DEFS.find(
        (def) => def.id !== recording && shortcuts[def.id] === key,
      );
      if (conflict) {
        message.warning(`与「${conflict.label}」冲突`);
        setRecording(null);
        return;
      }
      if (setShortcut(recording, key)) message.success('快捷键已更新');
      setRecording(null);
    };
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as HTMLElement | null;
      if (!target?.closest('.ob-key-btn')) setRecording(null);
    };
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('pointerdown', onPointerDown, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('pointerdown', onPointerDown, true);
    };
  }, [recording, shortcuts, setShortcut, message]);

  const submitDir = async () => {
    const value = dirInput.trim();
    if (!value) {
      message.warning('请输入数据目录的绝对路径');
      return;
    }
    if (!isAbsoluteDir(value)) {
      message.warning('请输入绝对路径（如 D:\\WorkBuddy\\data）');
      return;
    }
    setDirSaving(true);
    try {
      await setDataDir(value);
      message.success('数据目录已切换，项目列表已重新扫描');
    } catch (error) {
      message.error(error instanceof Error ? error.message : '切换失败');
    } finally {
      setDirSaving(false);
    }
  };

  const resetMarkerColors = () =>
    setAppearance({
      titleColor: DEFAULT_TITLE_COLOR,
      createdColor: DEFAULT_CREATED_COLOR,
      versionColor: DEFAULT_VERSION_COLOR,
      p0Color: DEFAULT_P0_COLOR,
      p1Color: DEFAULT_P1_COLOR,
      p2Color: DEFAULT_P2_COLOR,
      impHighColor: DEFAULT_IMP_HIGH_COLOR,
      impMidColor: DEFAULT_IMP_MID_COLOR,
      impLowColor: DEFAULT_IMP_LOW_COLOR,
    });

  const addStatus = () => {
    if (statuses.length >= MAX_PROJECT_STATUSES) {
      message.warning(`最多 ${MAX_PROJECT_STATUSES} 个状态`);
      return;
    }
    let index = 1;
    let name = '新状态';
    while (statuses.some((status) => status.name === name)) {
      index += 1;
      name = `新状态 ${index}`;
    }
    const color = STATUS_COLOR_POOL[statuses.length % STATUS_COLOR_POOL.length];
    setStatuses([...statuses, { name, color, icon: 'dot' }]);
  };

  const renameStatus = (from: string, to: string): boolean => {
    if (statuses.some((status) => status.name !== from && status.name === to)) {
      message.warning(`状态「${to}」已存在`);
      return false;
    }
    setStatuses(
      statuses.map((status) => (status.name === from ? { ...status, name: to } : status)),
    );
    return true;
  };

  const recolorStatus = (name: string, color: string) =>
    setStatuses(
      statuses.map((status) => (status.name === name ? { ...status, color } : status)),
    );

  const setStatusIcon = (name: string, icon: string) =>
    setStatuses(
      statuses.map((status) =>
        status.name === name
          ? { ...status, icon: icon as ProjectStatusDef['icon'] }
          : status,
      ),
    );

  const deleteStatus = (name: string) => {
    if (statuses.length <= 1) return;
    setStatuses(statuses.filter((status) => status.name !== name));
  };

  const moveStatus = (index: number, delta: number) => {
    const target = index + delta;
    if (target < 0 || target >= statuses.length) return;
    const next = statuses.slice();
    [next[index], next[target]] = [next[target], next[index]];
    setStatuses(next);
  };

  const patchTaskStatus = (key: TaskStatusDef['key'], patch: Partial<TaskStatusDef>) => {
    setTaskStatuses(
      taskStatuses.map((item) => (item.key === key ? { ...item, ...patch } : item)),
    );
  };

  const moveTaskStatus = (index: number, delta: number) => {
    const target = index + delta;
    if (target < 0 || target >= taskStatuses.length) return;
    const next = taskStatuses.slice();
    [next[index], next[target]] = [next[target], next[index]];
    setTaskStatuses(next);
  };

  const addTaskStatus = () => {
    if (taskStatuses.length >= MAX_TASK_STATUSES) {
      message.warning(`最多 ${MAX_TASK_STATUSES} 个状态`);
      return;
    }
    let seq = 1;
    let key = 's1';
    while (taskStatuses.some((status) => status.key === key)) {
      seq += 1;
      key = `s${seq}`;
    }
    let nameSeq = 1;
    let name = '新状态';
    while (taskStatuses.some((status) => status.name === name)) {
      nameSeq += 1;
      name = `新状态 ${nameSeq}`;
    }
    const color = STATUS_COLOR_POOL[taskStatuses.length % STATUS_COLOR_POOL.length];
    setTaskStatuses([...taskStatuses, { key, name, color, icon: 'dot' }]);
  };

  const deleteTaskStatus = (key: TaskStatusDef['key']) => {
    if (taskStatuses.length <= 1) return;
    setTaskStatuses(taskStatuses.filter((status) => status.key !== key));
  };

  return (
    <Modal
      open={settingsOpen}
      onCancel={closeSettings}
      footer={null}
      width={720}
      wrapClassName="ob-settings-wrap"
      title={<span className="settings-title">设置</span>}
      className="settings-modal ob-settings"
      destroyOnClose
    >
      <div className="settings-layout">
        <nav className="settings-nav">
          {SECTIONS.map((item) => (
            <button
              type="button"
              key={item.key}
              className={`settings-nav-item${section === item.key ? ' is-active' : ''}`}
              onClick={() => setSection(item.key)}
            >
              {item.icon}
              <span>{item.label}</span>
            </button>
          ))}
        </nav>

        <div className="settings-content">
          {section === 'general' ? (
            <div className="settings-pane ob-pane">
              <SectionCard title="项目目录">
                <div className="ob-row ob-dir-row">
                  <div className="ob-row-info">
                    <strong>数据目录</strong>
                  </div>
                  <div className="ob-row-control">
                    <Input
                      className="ob-dir-input"
                      value={dirInput}
                      placeholder="例如 D://MyPM"
                      onChange={(event) => setDirInput(event.target.value)}
                      onPressEnter={() => void submitDir()}
                    />
                    <Button
                      icon={<FolderOpenOutlined />}
                      onClick={() => setPickerOpen(true)}
                    >
                      选择
                    </Button>
                    <Button type="primary" loading={dirSaving} onClick={() => void submitDir()}>
                      应用
                    </Button>
                  </div>
                </div>
              </SectionCard>

              <SectionCard title="页面脱敏">
                <SettingRow
                  title="启用页面脱敏"
                  desc="启用后按 H / h 立即脱敏；脱敏时点击页面任意位置或按任意键解除"
                >
                  <Switch
                    checked={appearance.privacyEnabled === true}
                    onChange={(privacyEnabled) => setAppearance({ privacyEnabled })}
                  />
                </SettingRow>
                <SettingRow
                  title="脱敏方式"
                  desc="雾幕强模糊；暗化压暗并去饱和；水幕为实时浅水水面"
                >
                  <Select<PrivacyMode>
                    disabled={!appearance.privacyEnabled}
                    value={appearance.privacyMode ?? DEFAULT_PRIVACY_MODE}
                    onChange={(privacyMode) => setAppearance({ privacyMode })}
                    options={[
                      { value: 'frost', label: '雾幕' },
                      { value: 'dim', label: '暗化' },
                      { value: 'water', label: '水幕' },
                    ]}
                    style={{ width: 148 }}
                  />
                </SettingRow>
                <SettingRow
                  title="自动脱敏计时器"
                  desc="无操作达到设定时间后自动脱敏，可随时关闭"
                >
                  <Switch
                    disabled={!appearance.privacyEnabled}
                    checked={appearance.privacyTimerEnabled === true}
                    onChange={(privacyTimerEnabled) => setAppearance({ privacyTimerEnabled })}
                  />
                </SettingRow>
                <SettingRow title="无操作时长" desc="鼠标或键盘活动会重新计时">
                  <Select<number>
                    disabled={!appearance.privacyEnabled || !appearance.privacyTimerEnabled}
                    value={appearance.privacyIdleMinutes ?? DEFAULT_PRIVACY_IDLE_MINUTES}
                    onChange={(privacyIdleMinutes) => setAppearance({ privacyIdleMinutes })}
                    options={PRIVACY_IDLE_MINUTES.map((minutes) => ({
                      value: minutes,
                      label: `${minutes} 分钟`,
                    }))}
                    style={{ width: 148 }}
                  />
                </SettingRow>
              </SectionCard>

              <VaultSettingsCard />

              <SectionCard title="关于">
                <SettingRow title="数据源">
                  <span className="ob-value">本地 Markdown · 无数据库</span>
                </SettingRow>
                <SettingRow title="界面构建时间">
                  <span className="ob-value">
                    {builtAt
                      ? new Date(builtAt).toLocaleString('zh-CN', { hour12: false })
                      : '—'}
                  </span>
                </SettingRow>
              </SectionCard>
            </div>
          ) : null}

          {section === 'shortcuts' ? (
            <div className="settings-pane ob-pane">
              <SectionCard title="快捷键">
                {SHORTCUT_DEFS.map((def) => {
                  const value = shortcuts[def.id];
                  const readOnly = def.readOnly === true;
                  return (
                    <SettingRow key={def.id} title={def.label} desc={def.desc}>
                      <button
                        type="button"
                        className={`ob-key-btn${recording === def.id ? ' is-recording' : ''}${readOnly ? ' is-readonly' : ''}`}
                        disabled={readOnly}
                        onClick={() =>
                          setRecording(recording === def.id ? null : def.id)
                        }
                        title={readOnly ? '固定快捷键，不可修改' : '点击后按新键，Esc 取消'}
                      >
                        {recording === def.id ? '请按键…' : formatShortcut(value)}
                      </button>
                      {!readOnly && value !== DEFAULT_SHORTCUTS[def.id] ? (
                        <Tooltip title="恢复默认">
                          <button
                            type="button"
                            className="ob-color-reset"
                            aria-label={`恢复${def.label}默认按键`}
                            onClick={() => resetShortcut(def.id)}
                          >
                            <ReloadOutlined />
                          </button>
                        </Tooltip>
                      ) : null}
                    </SettingRow>
                  );
                })}
                <div className="ob-card-foot marker-foot">
                  <span className="marker-foot-hint">点击按键后按新键，Esc 取消</span>
                  <Button onClick={resetShortcuts}>恢复默认</Button>
                </div>
              </SectionCard>
            </div>
          ) : null}

          {section === 'appearance' ? (
            <div className="settings-pane ob-pane">
              <SectionCard title="界面">
                <SettingRow title="字号" desc="界面文字的整体大小">
                  <Select<FontSize>
                    value={appearance.fontSize}
                    onChange={(value) => setAppearance({ fontSize: value })}
                    options={[
                      { value: 'small', label: '小' },
                      { value: 'normal', label: '标准' },
                      { value: 'large', label: '大' },
                    ]}
                    style={{ width: 130 }}
                  />
                </SettingRow>
                <SettingRow title="紧凑模式" desc="缩小间距，一屏显示更多内容">
                  <Switch
                    checked={appearance.compact}
                    onChange={(value) => setAppearance({ compact: value })}
                  />
                </SettingRow>
                <SettingRow
                  title="显示快捷设置栏"
                  desc="关闭后看板、列表、甘特图顶部不再显示搜索与筛选工具条"
                >
                  <Switch
                    checked={appearance.showQuickBar !== false}
                    onChange={(showQuickBar) => setAppearance({ showQuickBar })}
                  />
                </SettingRow>
                <SettingRow
                  title="显示完成复选框"
                  desc="关闭后任务前的勾选框全部隐藏，完成状态仍可在任务详情里修改"
                >
                  <Switch
                    checked={appearance.showCheckbox !== false}
                    onChange={(showCheckbox) => setAppearance({ showCheckbox })}
                  />
                </SettingRow>
                <SettingRow
                  title="显示总览指标卡"
                  desc="关闭后项目总览顶部不再显示项目、任务、未完成、超时四个统计；快捷键可切换"
                >
                  <Switch
                    checked={appearance.showOverviewKpis !== false}
                    onChange={(showOverviewKpis) => setAppearance({ showOverviewKpis })}
                  />
                </SettingRow>
              </SectionCard>

              <SectionCard title="文档">
                <SettingRow
                  title="代码块自动换行"
                  desc="开启后代码块中过长的代码行自动折行；关闭后保持单行，可横向滚动查看"
                >
                  <Switch
                    checked={appearance.codeBlockWrap !== false}
                    onChange={(codeBlockWrap) => setAppearance({ codeBlockWrap })}
                  />
                </SettingRow>
              </SectionCard>

              <SectionCard title="侧边栏">
                <SettingRow title="停靠位置" desc="切换侧栏显示在窗口左侧或右侧">
                  <Select<SidebarPosition>
                    value={appearance.sidebarPosition ?? 'left'}
                    onChange={(sidebarPosition) => setAppearance({ sidebarPosition })}
                    options={[
                      { value: 'left', label: '左侧' },
                      { value: 'right', label: '右侧' },
                    ]}
                    style={{ width: 148 }}
                  />
                </SettingRow>
              </SectionCard>

              <SectionCard title="今日关注">
                <SettingRow title="贴纸宽度">
                  <Slider
                    className="ob-focus-width-slider"
                    min={FOCUS_CARD_WIDTH_MIN}
                    max={FOCUS_CARD_WIDTH_MAX}
                    step={4}
                    value={appearance.focusCardWidth ?? DEFAULT_FOCUS_CARD_WIDTH}
                    onChange={(focusCardWidth) => setAppearance({ focusCardWidth })}
                  />
                  <Tooltip title="恢复默认">
                    <button
                      type="button"
                      className="ob-color-reset"
                      onClick={() =>
                        setAppearance({ focusCardWidth: DEFAULT_FOCUS_CARD_WIDTH })
                      }
                      aria-label="恢复默认贴纸宽度"
                    >
                      <ReloadOutlined />
                    </button>
                  </Tooltip>
                </SettingRow>
                <SettingRow
                  title="图形"
                  desc="着重标记点击后显示的图形"
                >
                  <HighlightShapePicker
                    value={appearance.highlightShape ?? DEFAULT_HIGHLIGHT_SHAPE}
                    onChange={(highlightShape) => setAppearance({ highlightShape })}
                  />
                </SettingRow>
                <SettingRow
                  title="提示颜色"
                  desc="今日关注着重标记的胶带、描边与淡晕颜色"
                >
                  <ColorControl
                    label="提示颜色"
                    value={appearance.highlightColor || DEFAULT_HIGHLIGHT_COLOR}
                    onChange={(highlightColor) => setAppearance({ highlightColor })}
                    onReset={() => setAppearance({ highlightColor: DEFAULT_HIGHLIGHT_COLOR })}
                  />
                </SettingRow>
                <SettingRow
                  title="线条类型"
                  desc="着重标记卡片描边的线型"
                >
                  <Select<HighlightLineStyle>
                    value={appearance.highlightLineStyle ?? DEFAULT_HIGHLIGHT_LINE_STYLE}
                    onChange={(highlightLineStyle) => setAppearance({ highlightLineStyle })}
                    options={[
                      { value: 'solid', label: '实线' },
                      { value: 'dashed', label: '虚线' },
                      { value: 'dotted', label: '点线' },
                      { value: 'none', label: '无线条' },
                    ]}
                    style={{ width: 148 }}
                  />
                </SettingRow>
                <SettingRow
                  title="线条粗细"
                  desc="着重标记卡片描边的宽度"
                >
                  <Slider
                    className="ob-line-width-slider"
                    min={HIGHLIGHT_LINE_WIDTH_MIN}
                    max={HIGHLIGHT_LINE_WIDTH_MAX}
                    step={1}
                    disabled={
                      (appearance.highlightLineStyle ?? DEFAULT_HIGHLIGHT_LINE_STYLE) === 'none'
                    }
                    value={appearance.highlightLineWidth ?? DEFAULT_HIGHLIGHT_LINE_WIDTH}
                    onChange={(highlightLineWidth) => setAppearance({ highlightLineWidth })}
                  />
                  <Tooltip title="恢复默认">
                    <button
                      type="button"
                      className="ob-color-reset"
                      disabled={
                        (appearance.highlightLineStyle ?? DEFAULT_HIGHLIGHT_LINE_STYLE) === 'none'
                      }
                      onClick={() =>
                        setAppearance({
                          highlightLineWidth: DEFAULT_HIGHLIGHT_LINE_WIDTH,
                        })
                      }
                      aria-label="恢复默认线条粗细"
                    >
                      <ReloadOutlined />
                    </button>
                  </Tooltip>
                </SettingRow>
              </SectionCard>

              <SectionCard title="列表 · 最新进展">
                <SettingRow
                  title="展示内容"
                  desc="列表行里「最新进展」展示到什么程度；正文永远让位于任务描述"
                >
                  <Select<ListProgressDetail>
                    value={appearance.listProgressDetail ?? 'full'}
                    onChange={(listProgressDetail) => setAppearance({ listProgressDetail })}
                    options={[
                      { value: 'label', label: '仅“最新进展”' },
                      { value: 'date', label: '标签 + 日期' },
                      { value: 'full', label: '完整内容' },
                    ]}
                    style={{ width: 148 }}
                  />
                </SettingRow>
                <SettingRow
                  title="展示位置"
                  desc="贴在任务单元格右侧，或紧跟任务描述之后"
                >
                  <Select<ListProgressAlign>
                    value={appearance.listProgressAlign ?? 'right'}
                    onChange={(listProgressAlign) => setAppearance({ listProgressAlign })}
                    options={[
                      { value: 'right', label: '靠右' },
                      { value: 'left', label: '紧跟任务描述' },
                    ]}
                    style={{ width: 148 }}
                  />
                </SettingRow>
              </SectionCard>

              <SectionCard title="任务标记颜色" className="ob-card-markers">
                <SettingRow title="标题类型" desc="分组行（标题类型任务）的文字与底色">
                  <ColorControl
                    label="标题类型颜色"
                    value={appearance.titleColor}
                    onChange={(titleColor) => setAppearance({ titleColor })}
                    onReset={() => setAppearance({ titleColor: DEFAULT_TITLE_COLOR })}
                  />
                </SettingRow>
                <SettingRow title="创建日期" desc="任务编号后日期徽标的文字与底色">
                  <ColorControl
                    label="创建日期颜色"
                    value={appearance.createdColor}
                    onChange={(createdColor) => setAppearance({ createdColor })}
                    onReset={() => setAppearance({ createdColor: DEFAULT_CREATED_COLOR })}
                  />
                </SettingRow>
                <SettingRow title="版本类型" desc="版本任务行与「版本」标识的文字与底色">
                  <ColorControl
                    label="版本类型颜色"
                    value={appearance.versionColor || DEFAULT_VERSION_COLOR}
                    onChange={(versionColor) => setAppearance({ versionColor })}
                    onReset={() => setAppearance({ versionColor: DEFAULT_VERSION_COLOR })}
                  />
                </SettingRow>
                <SettingRow title="优先级 P0" desc="P0（紧急）标记的文字与底色">
                  <ColorControl
                    label="优先级 P0 颜色"
                    value={appearance.p0Color}
                    onChange={(p0Color) => setAppearance({ p0Color })}
                    onReset={() => setAppearance({ p0Color: DEFAULT_P0_COLOR })}
                  />
                </SettingRow>
                <SettingRow title="优先级 P1" desc="P1（重要）标记的文字与底色">
                  <ColorControl
                    label="优先级 P1 颜色"
                    value={appearance.p1Color}
                    onChange={(p1Color) => setAppearance({ p1Color })}
                    onReset={() => setAppearance({ p1Color: DEFAULT_P1_COLOR })}
                  />
                </SettingRow>
                <SettingRow title="优先级 P2" desc="P2（常规）标记的文字与底色">
                  <ColorControl
                    label="优先级 P2 颜色"
                    value={appearance.p2Color}
                    onChange={(p2Color) => setAppearance({ p2Color })}
                    onReset={() => setAppearance({ p2Color: DEFAULT_P2_COLOR })}
                  />
                </SettingRow>
                <SettingRow title="重要性 高" desc="「高」标记的文字与底色">
                  <ColorControl
                    label="重要性「高」颜色"
                    value={appearance.impHighColor}
                    onChange={(impHighColor) => setAppearance({ impHighColor })}
                    onReset={() => setAppearance({ impHighColor: DEFAULT_IMP_HIGH_COLOR })}
                  />
                </SettingRow>
                <SettingRow title="重要性 中" desc="「中」标记的文字与底色">
                  <ColorControl
                    label="重要性「中」颜色"
                    value={appearance.impMidColor}
                    onChange={(impMidColor) => setAppearance({ impMidColor })}
                    onReset={() => setAppearance({ impMidColor: DEFAULT_IMP_MID_COLOR })}
                  />
                </SettingRow>
                <SettingRow title="重要性 低" desc="「低」标记的文字与底色">
                  <ColorControl
                    label="重要性「低」颜色"
                    value={appearance.impLowColor}
                    onChange={(impLowColor) => setAppearance({ impLowColor })}
                    onReset={() => setAppearance({ impLowColor: DEFAULT_IMP_LOW_COLOR })}
                  />
                </SettingRow>
                <div className="ob-card-foot marker-foot">
                  <span className="marker-foot-hint">
                    颜色同时用于看板、列表、甘特图与导出文档
                  </span>
                  <Button onClick={resetMarkerColors}>恢复默认颜色</Button>
                </div>
              </SectionCard>
            </div>
          ) : null}

          {section === 'sync' ? <ImaSettingsPane /> : null}

          {section === 'statuses' ? (
            <div className="settings-pane ob-pane">
              <SectionCard title="项目状态">
                {statuses.length > 0 ? (
                  <div className="status-def-list">
                    {statuses.map((def, index) => (
                      <StatusDefRow
                        key={def.name}
                        def={def}
                        index={index}
                        total={statuses.length}
                        onRename={renameStatus}
                        onRecolor={recolorStatus}
                        onIcon={setStatusIcon}
                        onDelete={deleteStatus}
                        onMove={moveStatus}
                      />
                    ))}
                  </div>
                ) : (
                  <div className="status-def-empty">
                    还没有状态定义，项目将不显示状态标签。点击下方「添加状态」开始。
                  </div>
                )}

                <div className="ob-card-foot status-def-foot">
                  <Button
                    icon={<PlusOutlined />}
                    onClick={addStatus}
                    disabled={statuses.length >= MAX_PROJECT_STATUSES}
                  >
                    添加状态
                  </Button>
                  <Button
                    onClick={() =>
                      setStatuses(DEFAULT_PROJECT_STATUSES.map((status) => ({ ...status })))
                    }
                  >
                    恢复默认
                  </Button>
                </div>
              </SectionCard>

              <SectionCard title="任务状态">
                <div className="task-status-def-list">
                  {taskStatuses.map((def, index) => (
                    <TaskStatusRow
                      key={def.key}
                      def={def}
                      index={index}
                      total={taskStatuses.length}
                      onRename={(key, name) => patchTaskStatus(key, { name })}
                      onRecolor={(key, color) => patchTaskStatus(key, { color })}
                      onIcon={(key, icon) =>
                        patchTaskStatus(key, { icon: icon as TaskStatusDef['icon'] })
                      }
                      onDelete={deleteTaskStatus}
                      onMove={moveTaskStatus}
                    />
                  ))}
                </div>

                <div className="ob-card-foot status-def-foot">
                  <Button
                    icon={<PlusOutlined />}
                    onClick={addTaskStatus}
                    disabled={taskStatuses.length >= MAX_TASK_STATUSES}
                  >
                    添加状态
                  </Button>
                  <Button
                    onClick={() =>
                      setTaskStatuses(DEFAULT_TASK_STATUSES.map((status) => ({ ...status })))
                    }
                  >
                    恢复默认
                  </Button>
                </div>
              </SectionCard>
            </div>
          ) : null}

          {section === 'brand' ? (
            <div className="settings-pane ob-pane">
              <SectionCard title="预览">
                <div className="brand-preview">
                  <div
                    className="brand-preview-mark"
                    style={{
                      background: brand.iconColor,
                      borderRadius: brand.iconRadius,
                      ...brandGlyphStyle(brand.icon, 16),
                    }}
                  >
                    {(brand.icon || 'W').slice(0, 2)}
                  </div>
                  <div>
                    <div className="brand-preview-title">{brand.title || 'WBS 工作台'}</div>
                    <div className="brand-preview-sub">{brand.subtitle}</div>
                  </div>
                </div>
              </SectionCard>

              <SectionCard title="基本信息">
                <SettingRow
                  title="显示品牌区"
                  desc="关闭后侧边栏顶部不再显示图标与名称"
                >
                  <Switch
                    checked={brand.show !== false}
                    onChange={(show) => setBrand({ show })}
                  />
                </SettingRow>
                <SettingRow title="主名称" desc="显示在侧边栏与浏览器标题">
                  <Input
                    value={brand.title}
                    maxLength={40}
                    onChange={(event) => setBrand({ title: event.target.value })}
                    placeholder="WBS 工作台"
                  />
                </SettingRow>
                <SettingRow title="副名称" desc="显示在品牌名称下方">
                  <Input
                    value={brand.subtitle}
                    maxLength={60}
                    onChange={(event) => setBrand({ subtitle: event.target.value })}
                    placeholder="Local-first · Markdown"
                  />
                </SettingRow>
                <SettingRow title="图标" desc="1–2 个字符或 emoji">
                  <Input
                    value={brand.icon}
                    maxLength={2}
                    onChange={(event) => setBrand({ icon: event.target.value })}
                    placeholder="W"
                  />
                </SettingRow>
              </SectionCard>

              <SectionCard title="图标外观">
                <SettingRow title="图标颜色" desc="品牌标记的底色">
                  <ColorControl
                    label="图标颜色"
                    value={brand.iconColor}
                    onChange={(iconColor) => setBrand({ iconColor })}
                    onReset={() => setBrand({ iconColor: DEFAULT_BRAND.iconColor })}
                  />
                </SettingRow>
                <SettingRow title="图标弧度" desc={`当前 ${brand.iconRadius}px`}>
                  <Slider
                    className="ob-radius-slider"
                    min={0}
                    max={24}
                    value={brand.iconRadius}
                    onChange={(value) => setBrand({ iconRadius: value })}
                  />
                </SettingRow>
                <div className="ob-card-foot">
                  <Button onClick={() => setBrand({ ...DEFAULT_BRAND })}>恢复默认</Button>
                </div>
              </SectionCard>
            </div>
          ) : null}
        </div>
      </div>

      <DirPicker
        open={pickerOpen}
        initialPath={dirInput}
        onCancel={() => setPickerOpen(false)}
        onPick={(picked) => {
          setPickerOpen(false);
          setDirInput(picked);
          message.success(`已选择：${picked}（点击应用后生效）`);
        }}
      />
    </Modal>
  );
}
