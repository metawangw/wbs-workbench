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

type CredField = 'clientId' | 'apiKey';

const CRED_META: Record<CredField, { label: string; placeholder: string }> = {
  clientId: { label: 'Client ID', placeholder: 'ima-openapi-clientid' },
  apiKey: { label: 'API Key', placeholder: 'ima-openapi-apikey' },
};

function maskClientId(value: string): string {
  if (!value) return '';
  if (value.length <= 8) return `${value.slice(0, 2)}••••`;
  return `${value.slice(0, 4)}••••••${value.slice(-4)}`;
}

function credPreview(
  field: CredField,
  value: string,
  mode: 'stored' | 'next',
  prev = '',
): string {
  if (!value) return mode === 'stored' ? '未配置' : '将清空';
  if (field === 'clientId') return maskClientId(value);
  if (mode === 'stored') return `已保存 · ${value.length} 位`;
  return `${prev ? '已更换' : '已保存'} · ${value.length} 位`;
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
      <Tooltip title={file.lastMessage || '安全堡垒未解锁，暂未同步'}>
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
              <em>{item.message || (item.status === 'locked' ? '安全堡垒未解锁' : '同步失败')}</em>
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

  const [editing, setEditing] = useState<CredField | null>(null);
  const [clientDraft, setClientDraft] = useState('');
  const [apiKeyDraft, setApiKeyDraft] = useState('');
  const [pendingCred, setPendingCred] = useState<{
    field: CredField;
    prev: string;
    next: string;
  } | null>(null);
  const [kbs, setKbs] = useState<ImaKnowledgeBaseOption[]>([]);
  const [kbLoading, setKbLoading] = useState(false);
  const [status, setStatus] = useState<ImaSyncStatus | null>(null);
  const [statusLoading, setStatusLoading] = useState(false);
  const [syncBusy, setSyncBusy] = useState(false);

  const [pickerOpen, setPickerOpen] = useState(false);
  const [files, setFiles] = useState<ImaFileOption[]>([]);
  const [filesLoaded, setFilesLoaded] = useState(false);
  const [filesLoading, setFilesLoading] = useState(false);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [fileQuery, setFileQuery] = useState('');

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

  // 预先读取文件清单，让「已选文件」按钮直接显示 已选/总数；打开选择器时仍会刷新。
  useEffect(() => {
    if (!ima.enabled) return;
    let cancelled = false;
    api
      .imaFiles()
      .then((result) => {
        if (cancelled) return;
        setFiles(result.files);
        setStatus(result.status);
        setFilesLoaded(true);
      })
      .catch(() => {
        /* 计数读取失败不影响后续手动选择 */
      });
    return () => {
      cancelled = true;
    };
  }, [ima.enabled]);

  const storedClientId = ima.clientId.trim();
  const storedApiKey = ima.apiKey.trim();

  const startEdit = (field: CredField) => {
    if (field === 'clientId') setClientDraft(storedClientId);
    else setApiKeyDraft(storedApiKey);
    setEditing(field);
  };

  const cancelEdit = () => {
    setEditing(null);
    setClientDraft('');
    setApiKeyDraft('');
  };

  const requestSaveCred = (field: CredField) => {
    const prev = field === 'clientId' ? storedClientId : storedApiKey;
    const next = (field === 'clientId' ? clientDraft : apiKeyDraft).trim();
    if (next === prev) {
      cancelEdit();
      return;
    }
    setPendingCred({ field, prev, next });
  };

  const confirmSaveCred = () => {
    if (!pendingCred) return;
    const { field, next } = pendingCred;
    if (field === 'clientId') setIma({ clientId: next });
    else setIma({ apiKey: next });
    cancelEdit();
    setPendingCred(null);
    message.success(`${CRED_META[field].label} 已更新`);
  };

  const loadKnowledgeBases = async (clientId: string, apiKey: string) => {
    if (!clientId || !apiKey) {
      message.warning('请先填写 Client ID 与 API Key');
      return;
    }
    setKbLoading(true);
    try {
      const result = await api.imaKnowledgeBases(clientId, apiKey);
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
      setFilesLoaded(true);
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
    if (!ima.enabled) {
      message.warning('请先启用 ima 同步');
      return;
    }
    if (!storedClientId || !storedApiKey) {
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
          `同步完成：新增 ${result.created}，更新 ${result.updated}，${result.locked} 个安全堡垒资料未解锁跳过`,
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
  const selectedFileCount = useMemo(() => {
    if (!filesLoaded) return ima.files.length;
    const existingKeys = new Set(existingFiles.map((file) => file.key));
    return ima.files.filter((key) => existingKeys.has(key)).length;
  }, [filesLoaded, ima.files, existingFiles]);
  const pickedExistingCount = useMemo(
    () => existingFiles.filter((file) => picked.has(file.key)).length,
    [existingFiles, picked],
  );
  const fileCountLabel = filesLoaded
    ? `${selectedFileCount}/${existingFiles.length}`
    : String(ima.files.length);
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

  const toggleGroup = (list: ImaFileOption[], checked: boolean) => {
    setPicked((previous) => {
      const next = new Set(previous);
      list.forEach((file) => {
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
      title={file.exists ? file.detail : '文件已删除或移动，取消勾选后将从清单移除'}
    >
      <Checkbox
        checked={picked.has(file.key)}
        onChange={(event) => togglePick(file.key, event.target.checked)}
      />
      <span className="ima-file-name">
        {file.kind === 'vault' ? <LockOutlined /> : <FileTextOutlined />}
        <span>{file.exists ? file.name : `${file.name}（已失效）`}</span>
      </span>
      {fileLastBadge(file)}
    </label>
  );

  const renderGroup = (
    title: React.ReactNode,
    icon: React.ReactNode,
    list: ImaFileOption[],
    emptyText: string,
  ) => {
    const all = list.length > 0 && list.every((file) => picked.has(file.key));
    const some = !all && list.some((file) => picked.has(file.key));
    return (
      <div className="ima-file-group">
        <div className="ima-file-group-head">
          <Checkbox
            checked={all}
            indeterminate={some}
            disabled={!list.length}
            onChange={(event) => toggleGroup(list, event.target.checked)}
          >
            <span className="ima-file-group-title">
              {icon} {title}
            </span>
          </Checkbox>
          <em>{list.length}</em>
        </div>
        {list.length ? (
          <div className="ima-file-list">{list.map(renderFileRow)}</div>
        ) : (
          <div className="ima-file-group-empty">{emptyText}</div>
        )}
      </div>
    );
  };

  const renderCredRow = (field: CredField) => {
    const meta = CRED_META[field];
    const stored = field === 'clientId' ? storedClientId : storedApiKey;
    const isEditing = editing === field;
    const draft = field === 'clientId' ? clientDraft : apiKeyDraft;
    const setDraft = field === 'clientId' ? setClientDraft : setApiKeyDraft;
    const displayText =
      field === 'clientId'
        ? stored
          ? maskClientId(stored)
          : '未配置'
        : stored
          ? `已保存 · ${stored.length} 位`
          : '未配置';
    const keyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        cancelEdit();
      }
    };
    return (
      <ImaRow key={field} title={meta.label}>
        {isEditing ? (
          <div className="ima-cred-editor">
            {field === 'apiKey' ? (
              <Input.Password
                autoFocus
                visibilityToggle={false}
                value={draft}
                onChange={(event) => setDraft(event.target.value)}
                onPressEnter={() => requestSaveCred(field)}
                onKeyDown={keyDown}
                placeholder={meta.placeholder}
                autoComplete="new-password"
                spellCheck={false}
              />
            ) : (
              <Input
                autoFocus
                value={draft}
                onChange={(event) => setDraft(event.target.value)}
                onPressEnter={() => requestSaveCred(field)}
                onKeyDown={keyDown}
                placeholder={meta.placeholder}
                autoComplete="off"
                spellCheck={false}
              />
            )}
            <div className="ima-cred-actions">
              <Button size="small" onClick={cancelEdit}>
                取消
              </Button>
              <Button size="small" type="primary" onClick={() => requestSaveCred(field)}>
                保存
              </Button>
            </div>
          </div>
        ) : (
          <div className="ima-cred-box">
            <span className={stored ? 'ima-cred-value' : 'ima-cred-empty'}>
              {displayText}
            </span>
            <Button size="small" onClick={() => startEdit(field)}>
              {stored ? '修改' : '设置'}
            </Button>
          </div>
        )}
      </ImaRow>
    );
  };

  const pendingMeta = pendingCred ? CRED_META[pendingCred.field] : null;
  const pendingClear = !!pendingCred && !pendingCred.next;

  return (
    <div className="settings-pane ob-pane ima-pane">
      <ImaCard title="腾讯 ima 知识库同步">
        <ImaRow title="启用 ima 同步">
          <Switch
            checked={ima.enabled}
            onChange={(enabled) => {
              if (!enabled) {
                cancelEdit();
                setPendingCred(null);
              }
              setIma({ enabled });
            }}
          />
        </ImaRow>

        {ima.enabled ? (
          <>
            {renderCredRow('clientId')}
            {renderCredRow('apiKey')}
            <ImaRow title="目标知识库" stack>
              <div className="ima-kb-row">
                <Button
                  icon={<CloudSyncOutlined />}
                  loading={kbLoading}
                  disabled={!storedClientId || !storedApiKey}
                  onClick={() => void loadKnowledgeBases(storedClientId, storedApiKey)}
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
            <ImaRow title="自动定时同步">
              <Switch
                checked={ima.autoSync}
                onChange={(autoSync) => setIma({ autoSync })}
              />
            </ImaRow>
            <ImaRow title="同步间隔">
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
            <ImaRow title="下次自动同步">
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
            <ImaRow title="已选文件">
              <Button icon={<FolderOutlined />} onClick={() => void openPicker()}>
                选择文件（{fileCountLabel}）
              </Button>
            </ImaRow>
            <ImaRow title="立即同步">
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
                安全堡垒资料按加密原文件同步：直接上传安全堡垒目录中的原始密文 .md，无需解锁安全堡垒，
                同步过程不会解密资料内容。
              </p>
            ) : null}
          </ImaCard>
        </>
      ) : null}

      <Modal
        open={pickerOpen}
        title="选择要同步的文件"
        okText={
          filesLoading
            ? '确定选择'
            : `确定选择（${pickedExistingCount}/${existingFiles.length}）`
        }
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
            已选 {pickedExistingCount}/{existingFiles.length}
          </span>
        </div>

        <div className="ima-picker-body">
          {filesLoading ? (
            <div className="ima-picker-loading">正在读取本地文件列表…</div>
          ) : !existingFiles.length ? (
            <Empty description="没有可同步的项目文件或安全堡垒资料" />
          ) : (
            <>
              {renderGroup(
                '项目文件',
                <FileTextOutlined />,
                projectFiles,
                '没有匹配的项目文件',
              )}
              {renderGroup(
                '安全堡垒资料',
                <LockOutlined />,
                vaultFiles,
                !vaultEnabled
                  ? '安全堡垒未启用；在「常规」中启用后可同步安全堡垒资料'
                  : '没有匹配的安全堡垒资料',
              )}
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

      <Modal
        open={pendingCred !== null}
        title={pendingMeta ? `确认修改 ${pendingMeta.label}` : ''}
        okText={pendingClear ? '确认清空' : '确认保存'}
        cancelText="返回修改"
        okButtonProps={{ danger: pendingClear }}
        onOk={confirmSaveCred}
        onCancel={() => setPendingCred(null)}
        width={420}
        destroyOnClose
      >
        {pendingCred && pendingMeta ? (
          <div className="ima-cred-confirm">
            <div className="ima-cred-diff">
              <div className="ima-cred-diff-row">
                <span>修改前</span>
                <code>{credPreview(pendingCred.field, pendingCred.prev, 'stored')}</code>
              </div>
              <div className="ima-cred-diff-row">
                <span>修改后</span>
                <code className={pendingClear ? 'is-cleared' : ''}>
                  {credPreview(pendingCred.field, pendingCred.next, 'next', pendingCred.prev)}
                </code>
              </div>
            </div>
            {pendingClear ? (
              <p className="ima-cred-warn">
                <WarningOutlined /> 清空后将停止同步，需要重新配置凭证后才能继续使用 ima
                同步。
              </p>
            ) : null}
            <p className="ima-cred-hint">
              确认后立即覆盖本机 .wbs-config.json 中已保存的值；API Key
              不会在任何位置明文显示。
            </p>
          </div>
        ) : null}
      </Modal>
    </div>
  );
}
