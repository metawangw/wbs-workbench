/**
 * 安全堡垒 Live Preview 编辑器开关。
 * 默认启用；如需紧急回退旧 textarea 编辑器，在浏览器控制台执行：
 *   localStorage.setItem('wbs-vault-cm', '0') 后刷新
 * 恢复：localStorage.removeItem('wbs-vault-cm')
 */
export function vaultCmEnabled(): boolean {
  try {
    return window.localStorage.getItem('wbs-vault-cm') !== '0';
  } catch {
    return true;
  }
}
