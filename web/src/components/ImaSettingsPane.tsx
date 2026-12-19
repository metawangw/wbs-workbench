import { useEffect, useMemo, useState } from 'react';
import {
  App as AntApp,
  Button,
  Checkbox,
  Empty,
  Input,
  Modal,
  Select,
  Switch,
  Tag,
  Tooltip,
} from 'antd';
import {
  CheckCircleOutlined,
  CloudSyncOutlined,
  FileTextOutlined,
  FolderOutlined,
  LockOutlined,
  ReloadOutlined,
  SearchOutlined,
  SyncOutlined,
  WarningOutlined,
} from '@ant-design/icons';
import {
  IMA_INTERVAL_OPTIONS,
  type ImaFileOption,
  type ImaKnowledgeBaseOption,
  type ImaSyncResult,
  type ImaSyncStatus,
} from '@wbs/shared';
import { api } from '../api';
import { useStore } from '../store';

const INTERVAL_LABELS: Record<number, string> = {
  5: '每 5 分钟',
  15: '每 15 分钟',
  30: '每 30 分钟',
  60: '每小时',
  180: '每 3 小时',
  360: '每 6 小时',
  720: '每 12 小时',
  1440: '每天',
};

function errText(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

function pad(value: number): string {
  return String(value).padStart(2, '0');
}

function formatDateTime(iso: string | undefined): string {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(
    date.getHours(),
  )}:${pad(date.getMinutes())}`;
}

function formatShort(iso: string | undefined): string {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(
    date.getMinutes(),
  )}`;
}

function ImaCard({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="ob-card">
      <h4 className="ob-card-title">{title}</h4>
      <div className="ob-card-body">{children}</div>
    </section>
  );
}

function ImaRow({
  title,
  desc,
  children,
  stack = false,
}: {
  title: string;
  desc?: React.ReactNode;
  children: React.ReactNode;
  stack?: boolean;
}) {
  return (
    <div className={`ob-row ima-row${stack ? ' is-stack' : ''}`}>
      <div className="ob-row-info">
        <strong>{title}</strong>
        {desc ? <span>{desc}</span> : null}
      </div>
      <div className="ob-row-control">{children}</div>
    </div>
  );
}

function fileLastBadge(file: ImaFileOption): React.ReactNode {
  if (file.lastStatus === 'failed') {
    return (
      <Tooltip title={file.lastMessage || '上次同步失败'}>
        <Tag color="error" icon={<WarningOutlined />}>
          上次失败
        </Tag>
      </Tooltip>
    );
  }
  if (file.lastStatus === 'locked') {
    return (
      <Tooltip title={file.lastMessage || '保险箱未解锁，暂未同步'}>
        <Tag color="warning" icon={<LockOutlined />}>
          未解锁
        </Tag>
      </Tooltip>
    );
  }
  if (file.syncedAt) {
    return (
      <Tooltip title={`最近同步：${formatDateTime(file.syncedAt)}`}>
        <Tag color="success" icon={<CheckCircleOutlined />}>
          {formatShort(file.syncedAt)} 已同步
        </Tag>
      </Tooltip>
    );
  }
  return <Tag>未同步</Tag>;
}

function ResultSummary({ result }: { result: ImaSyncResult }) {
  const failedItems = result.items.filter((item) => item.status === 'failed');
  const lockedItems = result.items.filter((item) => item.status === 'locked');
  return (
    <div className={`ima-result${result.ok ? '' : ' is-error'}`}>
      <div className="ima-result-head">
        <span className="ima-result-title">
          {result.ok ? (
            <CheckCircleOutlined className="ima-result-ok" />
          ) : (
            <WarningOutlined className="ima-result-warn" />
          )}
          上次同步
        </span>
        <span className="ima-result-time">
          {formatDateTime(result.at)} · {result.trigger === 'manual' ? '手动' : '定时'}
        </span>
      </div>
      <div className="ima-result-counts">
        <span>新增 <b>{result.created}</b></span>
        <span>更新 <b>{result.updated}</b></span>
        <span>未变化 <b>{result.unchanged}</b></span>
        <span className={result.failed ? 'is-bad' : ''}>
          失败 <b>{result.failed}</b>
        </span>
        {result.locked ? (
          <span className="is-warn">
            未解锁跳过 <b>{result.locked}</b>
          </span>
        ) : null}
      </div>
      {result.message ? <div className="ima-result-msg">{result.message}</div> : null}
      {failedItems.length || lockedItems.length ? (
        <ul className="ima-result-items">
          {[...failedItems, ...lockedItems].slice(0, 6).map((item) => (
            <li key={`${item.key}-${item.status}`} className={`is-${item.status}`}>
              <span>{item.title}</span>
              <em>{item.message || (item.status === 'locked' ? '保险箱未解锁' : '同步失败')}</em>
            </li>
          ))}
          {failedItems.length + lockedItems.length > 6 ? (
            <li className="ima-result-more">
              另有 {failedItems.length + lockedItems.length - 6} 条未显示…
            </li>
          ) : null}
        </ul>
      ) : null}
    </div>
  );
}

export default function ImaSettingsPane() {
  const ima = useStore((state) => state.ima);
  const setIma = useStore((state) => state.setIma);
  const vaultEnabled = useStore((state) => state.vault.enabled);
  const { message } = AntApp.useApp();

  const [clientId, setClientId] = useState(ima.clientId);
  const [apiKey, setApiKey] = useState(ima.apiKey);
  const [kbs, setKbs] = useState<ImaKnowledgeBaseOption[]>([]);
  const [kbLoading, setKbLoading] = useState(false);
  const [status, setStatus] = useState<ImaSyncStatus | null>(null);
  const [statusLoading, setStatusLoading] = useState(false);
  const [syncBusy, setSyncBusy] = useState(false);

  const [pickerOpen, setPickerOpen] = useState(false);
  const [files, setFiles] = useState<ImaFileOption[]>([]);
  const [filesLoading, setFilesLoading] = useState(false);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [fileQuery, setFileQuery] = useState('');

  useEffect(() => {
    setClientId(ima.clientId);
    setApiKey(ima.apiKey);
  }, [ima.clientId, ima.apiKey]);

  const refreshStatus = async (silent = false) => {
    if (!silent) setStatusLoading(true);
    try {
      setStatus(await api.imaStatus());
    } catch {
      // 状态读取失败不打断设置界面
    } finally {
      if (!silent) setStatusLoading(false);
    }
  };

  useEffect(() => {
    void refreshStatus(true);
    const timer = window.setInterval(() => void refreshStatus(true), 10_000);
    return () => window.clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const commitCredentials = () => {
    const nextClientId = clientId.trim();
    const nextApiKey = apiKey.trim();
    if (nextClientId !== ima.clientId) setIma({ clientId: nextClientId });
    if (nextApiKey !== ima.apiKey) setIma({ apiKey: nextApiKey });
    return { clientId: nextClientId, apiKey: nextApiKey };
  };

  const loadKnowledgeBases = async () => {
    const creds = commitCredentials();
    if (!creds.clientId || !creds.apiKey) {
      message.warning('请先填写 Client ID 与 API Key');
      return;
    }
    setKbLoading(true);
    try {
      const result = await api.imaKnowledgeBases(creds.clientId, creds.apiKey);
      setKbs(result.items);
      if (!result.items.length) {
        message.warning('没有读取到可写入的知识库');
      } else {
        message.success(`已读取 ${result.items.length} 个可写入的知识库`);
      }
      // 若已选中的知识库不在列表里，把它并入下拉选项，避免 Select 显示裸 ID。
      if (
        ima.knowledgeBaseId &&
        !result.items.some((item) => item.id === ima.knowledgeBaseId)
      ) {
        setKbs([
          {
            id: ima.knowledgeBaseId,
            name: ima.knowledgeBaseName || ima.knowledgeBaseId,
          },
          ...result.items,
        ]);
      }
    } catch (error) {
      message.error(errText(error, '读取知识库失败'));
    } finally {
      setKbLoading(false);
    }
  };

  const kbOptions = useMemo(() => {
    const map = new Map<string, string>();
    kbs.forEach((item) => map.set(item.id, item.name));
    if (ima.knowledgeBaseId) {
      if (!map.has(ima.knowledgeBaseId)) {
        map.set(ima.knowledgeBaseId, ima.knowledgeBaseName || ima.knowledgeBaseId);
      }
    }
    return [...map.entries()].map(([value, label]) => ({ value, label }));
  }, [kbs, ima.knowledgeBaseId, ima.knowledgeBaseName]);

  const openPicker = async () => {
    setPickerOpen(true);
    setFileQuery('');
    setPicked(new Set(ima.files));
    setFilesLoading(true);
    try {
      const result = await api.imaFiles();
      setFiles(result.files);
      setStatus(result.status);
      // 只保留仍然有效的已选项 + 当前选中项，避免已删除的旧 key 干扰
      setPicked((prev) => {
        const valid = new Set(result.files.map((file) => file.key));
        const next = new Set<string>();
        prev.forEach((key) => {
          if (valid.has(key)) next.add(key);
        });
        return next;
      });
    } catch (error) {
      message.error(errText(error, '读取文件列表失败'));
    } finally {
      setFilesLoading(false);
    }
  };

  const confirmPicker = () => {
    // 保留文件列表顺序；已失效但用户仍勾选的旧项放最后（文件列表本身也包含它们）
    const ordered = files.filter((file) => picked.has(file.key)).map((file) => file.key);
    const nextKeys = [...ordered, ...Array.from(picked).filter((key) => !ordered.includes(key))];
    setIma({ files: nextKeys });
    setPickerOpen(false);
    message.success(`已选择 ${nextKeys.length} 个同步文件`);
  };

  const runSync = async () => {
    const creds = commitCredentials();
    if (!ima.enabled) {
      message.warning('请先启用 ima 同步');
      return;
    }
    if (!creds.clientId || !creds.apiKey) {
      message.warning('请先填写 ima Client ID 与 API Key');
      return;
    }
    if (!ima.knowledgeBaseId) {
      message.warning('请先读取并选择目标知识库');
      return;
    }
    if (!ima.files.length) {
      message.warning('请先选择要同步的文件');
      return;
    }
    setSyncBusy(true);
    try {
      const result = await api.imaSync();
      await refreshStatus(true);
      if (result.failed > 0) {
        message.warning(
          `同步完成：新增 ${result.created}，更新 ${result.updated}，失败 ${result.failed}`,
        );
      } else if (result.locked > 0) {
        message.warning(
          `同步完成：新增 ${result.created}，更新 ${result.updated}，${result.locked} 个保险箱资料未解锁跳过`,
        );
      } else {
        message.success(
          `同步完成：新增 ${result.created}，更新 ${result.updated}，未变化 ${result.unchanged}`,
        );
      }
    } catch (error) {
      await refreshStatus(true);
      message.error(errText(error, 'ima 同步失败'));
    } finally {
      setSyncBusy(false);
    }
  };

  const existingFiles = useMemo(() => files.filter((file) => file.exists), [files]);
  const projectFiles = useMemo(
    () =>
      existingFiles.filter(
        (file) =>
          file.kind === 'project' &&
          (!fileQuery.trim() ||
            `${file.name} ${file.detail}`
              .toLowerCase()
              .includes(fileQuery.trim().toLowerCase())),
      ),
    [existingFiles, fileQuery],
  );
  const vaultFiles = useMemo(
    () =>
      existingFiles.filter(
        (file) =>
          file.kind === 'vault' &&
          (!fileQuery.trim() ||
            `${file.name} ${file.detail}`
              .toLowerCase()
              .includes(fileQuery.trim().toLowerCase())),
      ),
    [existingFiles, fileQuery],
  );
  const staleFiles = useMemo(
    () => files.filter((file) => !file.exists && picked.has(file.key)),
    [files, picked],
  );
  const visibleExisting = useMemo(
    () => [...projectFiles, ...vaultFiles],
    [projectFiles, vaultFiles],
  );
  const selectedProjectCount = existingFiles.filter(
    (file) => file.kind === 'project' && picked.has(file.key),
  ).length;
  const selectedVaultCount = existingFiles.filter(
    (file) => file.kind === 'vault' && picked.has(file.key),
  ).length;

  const togglePick = (key: string, checked: boolean) => {
    setPicked((previous) => {
      const next = new Set(previous);
      if (checked) next.add(key);
      else next.delete(key);
      return next;
    });
  };

  const toggleVisible = (checked: boolean) => {
    setPicked((previous) => {
      const next = new Set(previous);
      visibleExisting.forEach((file) => {
        if (checked) next.add(file.key);
        else next.delete(file.key);
      });
      return next;
    });
  };

  const allVisibleChecked =
    visibleExisting.length > 0 && visibleExisting.every((file) => picked.has(file.key));
  const someVisibleChecked = visibleExisting.some((file) => picked.has(file.key));

  const isRunning = syncBusy || status?.running === true;
  const lastResult = status?.lastResult;
  const nextRunAt = status?.nextRunAt ? new Date(status.nextRunAt) : null;

  const renderFileRow = (file: ImaFileOption) => (
    <label
      key={file.key}
      className={`ima-file-row${!file.exists ? ' is-stale' : ''}${
        picked.has(file.key) ? ' is-picked' : ''
      }`}
    >
      <Checkbox
        checked={picked.has(file.key)}
        onChange={(event) => togglePick(file.key, event.target.checked)}
      />
      <span className="ima-file-main">
        <span className="ima-file-name">
          {file.kind === 'vault' ? <LockOutlined /> : <FileTextOutlined />}
          <span>{file.name}</span>
        </span>
        <span className="ima-file-detail">
          {file.exists ? file.detail : '文件已删除或移动，勾选取消后将从清单移除'}
        </span>
      </span>
      {fileLastBadge(file)}
    </label>
  );

  return (
    <div className="settings-pane ob-pane ima-pane">
      <ImaCard title="腾讯 ima 知识库同步">
        <ImaRow
          title="启用 ima 同步"
          desc="将选中的项目文件与保险箱资料同步到腾讯 ima 知识库"
        >
          <Switch
            checked={ima.enabled}
            onChange={(enabled) => setIma({ enabled })}
          />
        </ImaRow>

        {ima.enabled ? (
          <>
            <ImaRow
              title="Client ID"
              desc="在 ima 网页版「智能体接口」获取；仅保存在本机 .wbs-config.json"
            >
              <Input
                value={clientId}
                onChange={(event) => setClientId(event.target.value)}
                onBlur={commitCredentials}
                onPressEnter={(event) => event.currentTarget.blur()}
                placeholder="ima-openapi-clientid"
                autoComplete="off"
                spellCheck={false}
              />
            </ImaRow>
            <ImaRow title="API Key" desc="与 Client ID 配套，生成后仅显示一次，请妥善保存">
              <Input.Password
                value={apiKey}
                onChange={(event) => setApiKey(event.target.value)}
                onBlur={commitCredentials}
                onPressEnter={(event) => event.currentTarget.blur()}
                placeholder="ima-openapi-apikey"
                autoComplete="off"
                spellCheck={false}
              />
            </ImaRow>
            <ImaRow
              title="目标知识库"
              desc="通过官方 OpenAPI 读取当前账号可写入的知识库"
              stack
            >
              <div className="ima-kb-row">
                <Button
                  icon={<CloudSyncOutlined />}
                  loading={kbLoading}
                  disabled={!clientId.trim() || !apiKey.trim()}
                  onClick={() => void loadKnowledgeBases()}
                >
                  读取知识库
                </Button>
                <Select
                  className="ima-kb-select"
                  value={ima.knowledgeBaseId || undefined}
                  options={kbOptions}
                  loading={kbLoading}
                  showSearch
                  optionFilterProp="label"
                  placeholder={
                    kbOptions.length ? '选择目标知识库' : '点击左侧按钮读取知识库'
                  }
                  notFoundContent={kbLoading ? '读取中…' : '没有可写入的知识库'}
                  onChange={(id: string) => {
                    const hit = kbOptions.find((item) => item.value === id);
                    setIma({
                      knowledgeBaseId: id,
                      knowledgeBaseName: hit?.label ?? '',
                    });
                  }}
                />
              </div>
              <p className="ima-note">
                凭证直接请求 <code>https://ima.qq.com</code> 官方 OpenAPI；同步时同名文件按
                REPLACE 覆盖更新，不会产生重复条目。
              </p>
            </ImaRow>
          </>
        ) : null}
      </ImaCard>

      {ima.enabled ? (
        <>
          <ImaCard title="定时同步">
            <ImaRow
              title="自动定时同步"
              desc="服务运行期间按间隔检查；仅上传内容有变化的选中文件"
            >
              <Switch
                checked={ima.autoSync}
                onChange={(autoSync) => setIma({ autoSync })}
              />
            </ImaRow>
            <ImaRow title="同步间隔" desc="到点后自动执行一次同步，失败不会中断后续轮次">
              <Select<number>
                value={ima.intervalMinutes}
                disabled={!ima.autoSync}
                options={IMA_INTERVAL_OPTIONS.map((minutes) => ({
                  value: minutes,
                  label: INTERVAL_LABELS[minutes] ?? `每 ${minutes} 分钟`,
                }))}
                onChange={(intervalMinutes) => setIma({ intervalMinutes })}
                style={{ width: 148 }}
              />
            </ImaRow>
            <ImaRow
              title="下次自动同步"
              desc={
                ima.autoSync
                  ? ima.knowledgeBaseId && ima.files.length
                    ? '到达时间后可在 ima 知识库查看结果'
                    : '选择目标知识库与同步文件后生效'
                  : '已关闭自动同步，仅可手动同步'
              }
            >
              <span className="ima-next-run">
                {!ima.autoSync
                  ? '—'
                  : nextRunAt
                    ? nextRunAt.getTime() <= Date.now()
                      ? '即将自动同步'
                      : formatDateTime(status?.nextRunAt)
                    : '启用后首次检查时同步'}
              </span>
            </ImaRow>
          </ImaCard>

          <ImaCard title="同步文件">
            <ImaRow
              title="已选文件"
              desc={
                ima.files.length
                  ? `项目文件 ${selectedProjectCount} 个 · 保险箱资料 ${selectedVaultCount} 个`
                  : '尚未选择要同步的文件'
              }
            >
              <Button icon={<FolderOutlined />} onClick={() => void openPicker()}>
                选择文件（{ima.files.length}）
              </Button>
            </ImaRow>
            <ImaRow
              title="立即同步"
              desc="手动执行一次同步；未变化的文件会跳过，不重复上传"
            >
              <div className="ima-sync-actions">
                <Button
                  type="primary"
                  icon={<SyncOutlined spin={isRunning} />}
                  loading={isRunning}
                  onClick={() => void runSync()}
                >
                  {isRunning ? '正在同步…' : '立即同步'}
                </Button>
                <Tooltip title="刷新同步状态">
                  <Button
                    icon={<ReloadOutlined />}
                    loading={statusLoading}
                    onClick={() => void refreshStatus()}
                    aria-label="刷新同步状态"
                  />
                </Tooltip>
              </div>
            </ImaRow>
            {lastResult ? (
              <ResultSummary result={lastResult} />
            ) : (
              <div className="ima-empty-status">尚未执行过同步</div>
            )}
            {vaultEnabled && ima.files.some((key) => key.startsWith('vault:')) ? (
              <p className="ima-note">
                保险箱资料按加密原文件同步：直接上传保险箱目录中的原始密文 .md，无需解锁保险箱，
                同步过程不会解密资料内容。
              </p>
            ) : null}
          </ImaCard>
        </>
      ) : null}

      <Modal
        open={pickerOpen}
        title="选择要同步的文件"
        okText={`确定选择（${picked.size}）`}
        cancelText="取消"
        onOk={confirmPicker}
        onCancel={() => setPickerOpen(false)}
        width={660}
        destroyOnClose
      >
        <div className="ima-picker-toolbar">
          <Input
            allowClear
            prefix={<SearchOutlined />}
            value={fileQuery}
            onChange={(event) => setFileQuery(event.target.value)}
            placeholder="搜索文件名或路径"
          />
          <Button
            size="small"
            onClick={() => toggleVisible(true)}
            disabled={!visibleExisting.length || allVisibleChecked}
          >
            全选
          </Button>
          <Button
            size="small"
            onClick={() => toggleVisible(false)}
            disabled={!someVisibleChecked}
          >
            清空
          </Button>
          <span className="ima-picker-count">
            已选 {picked.size} / {existingFiles.length}
          </span>
        </div>

        <div className="ima-picker-body">
          {filesLoading ? (
            <div className="ima-picker-loading">正在读取本地文件列表…</div>
          ) : !existingFiles.length ? (
            <Empty description="没有可同步的项目文件或保险箱资料" />
          ) : (
            <>
              <div className="ima-file-group">
                <div className="ima-file-group-head">
                  <span>
                    <FileTextOutlined /> 项目文件
                  </span>
                  <em>{projectFiles.length}</em>
                </div>
                {projectFiles.length ? (
                  <div className="ima-file-list">{projectFiles.map(renderFileRow)}</div>
                ) : (
                  <div className="ima-file-group-empty">没有匹配的项目文件</div>
                )}
              </div>
              <div className="ima-file-group">
                <div className="ima-file-group-head">
                  <span>
                    <LockOutlined /> 保险箱资料
                  </span>
                  <em>{vaultFiles.length}</em>
                </div>
                {!vaultEnabled ? (
                  <div className="ima-file-group-empty">
                    保险箱未启用；在「常规」中启用后可同步保险箱资料
                  </div>
                ) : vaultFiles.length ? (
                  <div className="ima-file-list">{vaultFiles.map(renderFileRow)}</div>
                ) : (
                  <div className="ima-file-group-empty">没有匹配的保险箱资料</div>
                )}
              </div>
              {staleFiles.length ? (
                <div className="ima-file-group">
                  <div className="ima-file-group-head">
                    <span>
                      <WarningOutlined /> 已失效的已选项
                    </span>
                    <em>{staleFiles.length}</em>
                  </div>
                  <div className="ima-file-list">{staleFiles.map(renderFileRow)}</div>
                </div>
              ) : null}
            </>
          )}
        </div>
      </Modal>
    </div>
  );
}
