/**
 * 图片 alt 宽度语法：`![说明|100](src)` 表示渲染时图片最大宽度为 100px。
 * 仅缩小不放大：原图宽度小于 100 时保持原尺寸，大于 100 时按比例缩小。
 */

export interface ParsedImageAlt {
  /** 去掉 `|宽度` 后的展示/替代文本。 */
  alt: string;
  /** 目标最大宽度（px）；未声明时为 undefined。 */
  width?: number;
}

export const IMAGE_WIDTH_MIN = 1;
export const IMAGE_WIDTH_MAX = 4000;

function escapeAttr(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/** 解析 alt 末尾的 `|数字`；不是合法宽度时原样保留 alt。 */
export function parseImageAlt(raw: string): ParsedImageAlt {
  const value = raw ?? '';
  const match = value.match(/^(.*)\|\s*(\d{1,4})\s*$/);
  if (!match) return { alt: value };
  const width = Number(match[2]);
  if (!Number.isFinite(width) || width < IMAGE_WIDTH_MIN || width > IMAGE_WIDTH_MAX) {
    return { alt: value };
  }
  return { alt: match[1], width };
}

/** 把宽度设置回 alt 文本。 */
export function withImageWidth(alt: string, width?: number): string {
  if (!width || width < IMAGE_WIDTH_MIN || width > IMAGE_WIDTH_MAX) return alt;
  return `${alt}|${Math.round(width)}`;
}

/**
 * 生成支持宽度语法的 `<img>` 标签。
 * 使用 `max-width: min(100%, Npx)`：容器更窄时跟随容器，原图更小时不放大。
 */
export function imageHtml(src: string, rawAlt: string, title?: string): string {
  const { alt, width } = parseImageAlt(rawAlt);
  const titleAttr = title ? ` title="${escapeAttr(title)}"` : '';
  const style = width
    ? ` style="max-width:min(100%,${width}px);width:auto;height:auto"`
    : '';
  return `<img src="${escapeAttr(src)}" alt="${escapeAttr(alt)}"${titleAttr}${style}>`;
}
