/**
 * 页面脱敏遮罩：雾幕（强模糊半透）、暗化（压暗去饱和）与水幕（Clearwater 实时浅水面）三种整屏渲染层。
 * 脱敏态不显示任何文字提示。
 */
import { useEffect, useState } from 'react';
import { type PrivacyMode } from '@wbs/shared';

/** 水幕实现：web/public/clearwater/index.html（独立 iframe 隔离，WebGL 失败不影响主应用）。 */
const WATER_VEIL_SRC = '/clearwater/index.html';
const WATER_FAIL_MESSAGE = 'wbs-privacy-water-fail';
const WATER_READY_MESSAGE = 'wbs-privacy-water-ready';
/** 首帧就绪等待上限：超时视为渲染异常（GPU 挂死或资源不足），回落雾幕，避免长时间只剩深水底色。 */
const WATER_READY_TIMEOUT_MS = 6000;

/**
 * 探测浏览器是否支持水幕所需的 WebGL2 与浮点渲染目标。
 * 只探测一次；探测后立即释放临时上下文，避免占用 WebGL 上下文配额。
 */
let waterSupported: boolean | null = null;
function supportsWaterVeil(): boolean {
  if (waterSupported !== null) return waterSupported;
  try {
    const probe = document.createElement('canvas');
    const gl = probe.getContext('webgl2');
    waterSupported =
      !!gl &&
      !!(gl.getExtension('EXT_color_buffer_float') || gl.getExtension('EXT_color_buffer_half_float'));
    gl?.getExtension('WEBGL_lose_context')?.loseContext();
  } catch {
    waterSupported = false;
  }
  return waterSupported;
}

function WaterVeil() {
  const [supported] = useState(supportsWaterVeil);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let ready = false;
    const onMessage = (event: MessageEvent) => {
      if (event.origin !== window.location.origin) return;
      const type = (event.data as { type?: string } | null)?.type;
      if (type === WATER_FAIL_MESSAGE) setFailed(true);
      else if (type === WATER_READY_MESSAGE) ready = true;
    };
    window.addEventListener('message', onMessage);
    // 超时兜底：iframe 加载失败、脚本报错前挂死等情况不会发 fail，超时后同样回落雾幕。
    const timer = window.setTimeout(() => {
      if (!ready) setFailed(true);
    }, WATER_READY_TIMEOUT_MS);
    return () => {
      window.removeEventListener('message', onMessage);
      window.clearTimeout(timer);
    };
  }, []);

  // 浏览器不支持 WebGL2 或水面渲染失败：回落雾幕，确保脱敏时页面始终被完全遮挡。
  if (!supported || failed) {
    return <div className="privacy-veil privacy-veil-frost" aria-hidden="true" />;
  }
  return (
    <div className="privacy-veil privacy-veil-water" aria-hidden="true">
      <iframe
        src={WATER_VEIL_SRC}
        title="页面脱敏水幕"
        aria-hidden="true"
        tabIndex={-1}
        onError={() => setFailed(true)}
      />
    </div>
  );
}

export default function PrivacyVeil({
  active,
  mode,
}: {
  active: boolean;
  mode: PrivacyMode;
}) {
  if (!active) return null;
  if (mode === 'water') return <WaterVeil />;
  return <div className={`privacy-veil privacy-veil-${mode}`} aria-hidden="true" />;
}
