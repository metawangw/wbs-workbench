/**
 * 页面脱敏遮罩：雾幕（强模糊半透）与暗化（压暗去饱和）两种整屏渲染层。
 * 脱敏态不显示任何文字提示。
 */
import { type PrivacyMode } from '@wbs/shared';

export default function PrivacyVeil({
  active,
  mode,
}: {
  active: boolean;
  mode: PrivacyMode;
}) {
  if (!active) return null;
  return <div className={`privacy-veil privacy-veil-${mode}`} aria-hidden="true" />;
}
