import { useEffect, useState } from 'react';
import { App as AntApp, Button, Checkbox, Input, Modal, Radio, Switch, Tag } from 'antd';
import {
  ArrowRightOutlined,
  FolderOpenOutlined,
  KeyOutlined,
  SafetyCertificateOutlined,
} from '@ant-design/icons';
import { api } from '../api';
import { useStore } from '../store';
import DirPicker from './DirPicker';

function isAbsoluteDir(value: string): boolean {
  return /^[a-zA-Z]:[\\/]/.test(value) || value.startsWith('/');
}

function isVaultLocked(error: unknown): boolean {
  return (error as { code?: string } | null)?.code === 'vault_locked';
}

function errText(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

function RecoveryReveal({
  value,
  onClose,
}: {
  value: string | null;
  onClose: () => void;
}) {
  const [acked, setAcked] = useState(false);
  const { message } = AntApp.useApp();
  useEffect(() => {
    if (value) setAcked(false);
  }, [value]);
  return (
    <Modal
      open={!!value}
      title="请立即保存恢复密钥"
      okText="我已安全保存"
      cancelText={null}
      closable={false}
      maskClosable={false}
      keyboard={false}
      okButtonProps={{ disabled: !acked }}
      cancelButtonProps={{ style: { display: 'none' } }}
      onOk={onClose}
      onCancel={onClose}
      width={560}
    >
      <p className="vault-reveal-tip">
        恢复密钥仅在此刻完整显示一次，关闭后无法再次查看。请离线保存；恢复密钥本身不写入安全堡垒目录。
      </p>
      <Input.TextArea
        className="vault-recovery-key"
        value={value ?? ''}
        readOnly
        autoSize={{ minRows: 3, maxRows: 4 }}
      />
      <div className="vault-reveal-actions">
        <Button
          onClick={() => {
            if (value) {
              void navigator.clipboard
                .writeText(value)
                .then(() => message.success('已复制到剪贴板'))
                .catch(() => message.warning('复制失败，请手动选中复制'));
            }
          }}
        >
          复制恢复密钥
        </Button>
      </div>
      <Checkbox checked={acked} onChange={(event) => setAcked(event.target.checked)}>
        我已将恢复密钥保存在离线安全的地方
      </Checkbox>
    </Modal>
  );
}

/** 需要输入当前密码的弹窗（改密码 / 管理恢复密钥共用）。 */
function PasswordPrompt({
  open,
  title,
  okText,
  withNewPassword,
  onCancel,
  onSubmit,
}: {
  open: boolean;
  title: string;
  okText: string;
  withNewPassword?: boolean;
  onCancel: () => void;
  onSubmit: (password: string, newPassword?: string) => Promise<void>;
}) {
  const [pw, setPw] = useState('');
  const [next, setNext] = useState('');
  const [next2, setNext2] = useState('');
  const [busy, setBusy] = useState(false);
  const { message } = AntApp.useApp();

  useEffect(() => {
    if (open) {
      setPw('');
      setNext('');
      setNext2('');
    }
  }, [open]);

  const submit = async () => {
    if (!pw) {
      message.warning('请输入当前密码');
      return;
    }
    if (withNewPassword) {
      if (!next) {
        message.warning('请输入新密码');
        return;
      }
      if (next !== next2) {
        message.warning('两次输入的新密码不一致');
        return;
      }
    }
    setBusy(true);
    try {
      await onSubmit(pw, withNewPassword ? next : undefined);
      setBusy(false);
    } catch (error) {
      setBusy(false);
      message.error(errText(error, '操作失败'));
    }
  };

  return (
    <Modal
      open={open}
      title={title}
      okText={okText}
      cancelText="取消"
      confirmLoading={busy}
      onOk={() => void submit()}
      onCancel={onCancel}
      width={440}
      destroyOnClose
    >
      <div className="vault-form">
        <label>当前密码</label>
        <Input.Password
          autoFocus
          value={pw}
          onChange={(event) => setPw(event.target.value)}
          placeholder="输入当前密码"
          autoComplete="current-password"
        />
        {withNewPassword ? (
          <>
            <label>新密码</label>
            <Input.Password
              value={next}
              onChange={(event) => setNext(event.target.value)}
              placeholder="输入新密码（长度不限）"
              autoComplete="new-password"
            />
            <span className="vault-pw-hint">
              {next
                ? next.length >= 12 && /[^A-Za-z0-9]/.test(next)
                  ? '密码强度：强'
                  : next.length >= 8
                    ? '密码强度：中（可增加长度或符号）'
                    : '密码强度：弱（仍可使用，建议更长更复杂）'
                : '长度不限，建议 12 位以上并混合大小写、数字与符号'}
            </span>
            <label>确认新密码</label>
            <Input.Password
              value={next2}
              onChange={(event) => setNext2(event.target.value)}
              placeholder="再次输入新密码"
              autoComplete="new-password"
            />
          </>
        ) : null}
      </div>
    </Modal>
  );
}

type PendingChoice = {
  target: string;
  state: 'empty' | 'nonempty' | 'compatible';
};

export default function VaultSettingsCard() {
  const vault = useStore((state) => state.vault);
  const vaultDir = useStore((state) => state.vaultDir);
  const vaultInitialized = useStore((state) => state.vaultInitialized);
  const vaultUnlocked = useStore((state) => state.vaultUnlocked);
  const vaultRecoveryEnabled = useStore((state) => state.vaultRecoveryEnabled);
  const setVault = useStore((state) => state.setVault);
  const loadVaultState = useStore((state) => state.loadVaultState);
  const openVaultPage = useStore((state) => state.openVaultPage);
  const closeSettings = useStore((state) => state.closeSettings);
  const markVaultLocked = useStore((state) => state.markVaultLocked);
  const { message } = AntApp.useApp();

  const [dirInput, setDirInput] = useState(vaultDir || '');
  const [pickerOpen, setPickerOpen] = useState(false);
  const [dirBusy, setDirBusy] = useState(false);
  const [choice, setChoice] = useState<PendingChoice | null>(null);
  const [choiceMode, setChoiceMode] = useState<'new' | 'migrate'>('new');
  const [prompt, setPrompt] = useState<null | {
    title: string;
    okText: string;
    withNewPassword?: boolean;
    action: 'password' | 'enable' | 'regenerate' | 'disable';
  }>(null);
  const [revealKey, setRevealKey] = useState<string | null>(null);

  useEffect(() => {
    if (vaultDir) setDirInput(vaultDir);
  }, [vaultDir]);

  const refresh = () => void loadVaultState();

  const inspectAndApply = async () => {
    const target = dirInput.trim();
    if (!target) {
      message.warning('请输入安全堡垒目录的绝对路径');
      return;
    }
    if (!isAbsoluteDir(target)) {
      message.warning('请输入绝对路径');
      return;
    }
    if (target === vaultDir) {
      message.info('目录没有变化');
      return;
    }
    setDirBusy(true);
    try {
      const result = await api.vaultInspectDir(target);
      setDirBusy(false);
      if (result.state === 'compatible') {
        setChoice({ target: result.target, state: 'compatible' });
        return;
      }
      setChoiceMode('new');
      setChoice({ target: result.target, state: result.state });
    } catch (error) {
      setDirBusy(false);
      message.error(errText(error, '无法读取目标目录'));
    }
  };

  const applyDir = async (action: 'load' | 'new' | 'migrate') => {
    if (!choice) return;
    setDirBusy(true);
    try {
      const result = await api.vaultApplyDir(choice.target, action);
      setDirBusy(false);
      setChoice(null);
      await loadVaultState();
      message.success(
        result.state === 'loaded'
          ? '已加载目标目录中的安全堡垒'
          : result.state === 'migrated'
            ? '已迁移安全堡垒到新目录'
            : '已切换目录，请在新目录创建安全堡垒',
      );
      setDirInput(choice.target);
      if (result.state === 'new' || result.state === 'migrated') {
        closeSettings();
        openVaultPage();
      }
    } catch (error) {
      setDirBusy(false);
      message.error(errText(error, '切换安全堡垒目录失败'));
    }
  };

  const runPromptAction = async (password: string, newPassword?: string) => {
    if (!prompt) return;
    try {
      if (prompt.action === 'password') {
        await api.vaultChangePassword(password, newPassword ?? '');
        message.success('密码已修改');
      } else if (prompt.action === 'enable') {
        const result = await api.vaultEnableRecovery(password);
        setRevealKey(result.recoveryKey);
        message.success('恢复密钥已生成');
      } else if (prompt.action === 'regenerate') {
        const result = await api.vaultRegenerateRecovery(password);
        setRevealKey(result.recoveryKey);
        message.success('恢复密钥已重新生成，旧密钥立即失效');
      } else if (prompt.action === 'disable') {
        await api.vaultDisableRecovery(password);
        message.success('恢复密钥已停用');
      }
      await loadVaultState();
      setPrompt(null);
    } catch (error) {
      if (isVaultLocked(error)) {
        markVaultLocked();
        setPrompt(null);
        message.warning('安全堡垒已锁定，请先在安全堡垒页面重新解锁');
        return;
      }
      throw error;
    }
  };

  return (
    <>
      <section className="ob-card">
        <h4 className="ob-card-title">安全堡垒</h4>
        <div className="ob-card-body">
          <div className="ob-row">
            <div className="ob-row-info">
              <strong>启用安全堡垒</strong>
              <span>在侧边栏显示「安全堡垒」分组；资料以加密的 .md 文件保存</span>
            </div>
            <div className="ob-row-control">
              <Switch
                checked={vault.enabled === true}
                onChange={(enabled) => {
                  setVault({ enabled });
                  void loadVaultState();
                }}
              />
            </div>
          </div>

          {vault.enabled ? (
            <>
              <div className="ob-row">
                <div className="ob-row-info">
                  <strong>脱敏时锁定</strong>
                  <span>
                    开启后按 H 或自动脱敏时立即锁定安全堡垒；关闭后脱敏不触发锁定
                  </span>
                </div>
                <div className="ob-row-control">
                  <Switch
                    checked={vault.lockOnPrivacy !== false}
                    onChange={(lockOnPrivacy) => setVault({ lockOnPrivacy })}
                  />
                </div>
              </div>
              <div className="ob-row ob-dir-row">
                <div className="ob-row-info">
                  <strong>安全堡垒目录</strong>
                  <span>
                    {vaultInitialized
                      ? vaultUnlocked
                        ? '当前已解锁'
                        : '当前已锁定'
                      : '当前目录尚未创建安全堡垒'}
                  </span>
                </div>
                <div className="ob-row-control">
                  <Input
                    className="ob-dir-input"
                    value={dirInput}
                    placeholder="默认：<数据目录>/安全堡垒"
                    onChange={(event) => setDirInput(event.target.value)}
                    onPressEnter={() => void inspectAndApply()}
                  />
                  <Button icon={<FolderOpenOutlined />} onClick={() => setPickerOpen(true)}>
                    选择
                  </Button>
                  <Button type="primary" loading={dirBusy} onClick={() => void inspectAndApply()}>
                    应用
                  </Button>
                </div>
              </div>
              <div className="ob-row">
                <div className="ob-row-info">
                  <span>
                    当前生效目录：<code>{vaultDir}</code>
                  </span>
                </div>
                <div className="ob-row-control">
                  <Button
                    icon={<ArrowRightOutlined />}
                    onClick={() => {
                      closeSettings();
                      openVaultPage();
                    }}
                  >
                    前往安全堡垒
                  </Button>
                </div>
              </div>

              <div className="ob-row">
                <div className="ob-row-info">
                  <strong>访问密码</strong>
                  <span>
                    {vaultInitialized
                      ? '输入当前密码即可修改；只重新包裹数据密钥，不会重新加密资料，恢复密钥不受影响'
                      : '首次创建安全堡垒时定义密码'}
                  </span>
                </div>
                <div className="ob-row-control">
                  <Button
                    icon={<KeyOutlined />}
                    disabled={!vaultInitialized}
                    onClick={() =>
                      setPrompt({
                        title: '修改密码',
                        okText: '保存',
                        withNewPassword: true,
                        action: 'password',
                      })
                    }
                  >
                    修改密码
                  </Button>
                </div>
              </div>

              <div className="ob-row">
                <div className="ob-row-info">
                  <strong>
                    恢复密钥{' '}
                    {vaultRecoveryEnabled ? (
                      <Tag color="gold">已启用</Tag>
                    ) : (
                      <Tag>未启用</Tag>
                    )}
                  </strong>
                  <span>
                    忘记密码时用于重置（会轮换数据密钥并重加密全部资料）；重新生成后旧密钥立即失效
                  </span>
                </div>
                <div className="ob-row-control vault-recovery-btns">
                  {vaultRecoveryEnabled ? (
                    <>
                      <Button
                        icon={<SafetyCertificateOutlined />}
                        disabled={!vaultInitialized}
                        onClick={() =>
                          setPrompt({
                            title: '重新生成恢复密钥',
                            okText: '重新生成',
                            action: 'regenerate',
                          })
                        }
                      >
                        重新生成
                      </Button>
                      <Button
                        danger
                        disabled={!vaultInitialized}
                        onClick={() =>
                          setPrompt({
                            title: '停用恢复密钥',
                            okText: '确认停用',
                            action: 'disable',
                          })
                        }
                      >
                        停用
                      </Button>
                    </>
                  ) : (
                    <Button
                      type="primary"
                      icon={<SafetyCertificateOutlined />}
                      disabled={!vaultInitialized}
                      onClick={() =>
                        setPrompt({
                          title: '生成恢复密钥',
                          okText: '生成',
                          action: 'enable',
                        })
                      }
                    >
                      生成恢复密钥
                    </Button>
                  )}
                </div>
              </div>
            </>
          ) : null}
        </div>
      </section>

      <DirPicker
        open={pickerOpen}
        initialPath={dirInput || vaultDir}
        onCancel={() => setPickerOpen(false)}
        onPick={(picked) => {
          setPickerOpen(false);
          setDirInput(picked);
        }}
      />

      <Modal
        open={!!choice}
        title="切换安全堡垒目录"
        onCancel={() => setChoice(null)}
        footer={null}
        width={480}
      >
        {choice?.state === 'compatible' ? (
          <>
            <p>
              目标目录已存在兼容的安全堡垒文件：<code>{choice.target}</code>
            </p>
            <p className="vault-reveal-tip">将直接加载该安全堡垒，需要输入它对应的密码。</p>
            <div className="vault-modal-actions">
              <Button onClick={() => setChoice(null)}>取消</Button>
              <Button type="primary" loading={dirBusy} onClick={() => void applyDir('load')}>
                直接加载
              </Button>
            </div>
          </>
        ) : (
          <>
            <p>
              目标目录：<code>{choice?.target}</code>
            </p>
            {choice?.state === 'nonempty' ? (
              <p className="vault-reveal-tip">
                目录中已存在其他文件（非兼容文件会被忽略，不会改动它们）。
              </p>
            ) : (
              <p className="vault-reveal-tip">目标目录为空。</p>
            )}
            <Radio.Group
              value={choiceMode}
              onChange={(event) => setChoiceMode(event.target.value)}
              className="vault-dir-options"
            >
              <Radio value="new">在目标目录新建安全堡垒（稍后设置密码）</Radio>
              <Radio value="migrate" disabled={!vaultInitialized}>
                将当前安全堡垒迁移到目标目录{vaultInitialized ? '' : '（当前没有可迁移的安全堡垒）'}
              </Radio>
            </Radio.Group>
            <div className="vault-modal-actions">
              <Button onClick={() => setChoice(null)}>取消</Button>
              <Button type="primary" loading={dirBusy} onClick={() => void applyDir(choiceMode)}>
                确定
              </Button>
            </div>
          </>
        )}
      </Modal>

      <PasswordPrompt
        open={!!prompt}
        title={prompt?.title ?? ''}
        okText={prompt?.okText ?? '确定'}
        withNewPassword={prompt?.withNewPassword}
        onCancel={() => setPrompt(null)}
        onSubmit={runPromptAction}
      />
      <RecoveryReveal value={revealKey} onClose={() => setRevealKey(null)} />
    </>
  );
}
