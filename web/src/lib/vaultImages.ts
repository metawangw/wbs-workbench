/** 保险箱文档插入图片：压缩后转成 base64 data URL，随 md 一起加密保存。 */

import { parseImageAlt, withImageWidth } from './markdownImage';

export interface PreparedVaultImage {
  dataUrl: string;
  alt: string;
  width: number;
  height: number;
}

/** 超过该边长时等比缩小，避免把原始大图整张塞进 md。 */
const MAX_EDGE = 1600;
/** 小于该体积且尺寸合格的图片保留原图字节，避免二次压缩损失文字清晰度。 */
const MAX_KEEP_BYTES = 600 * 1024;
/** 单张图片内嵌后的 Markdown 字符上限（约 1.2MB 二进制）。 */
const MAX_DATA_URL_CHARS = 1_600_000;

export function looksLikeImage(file: File): boolean {
  if (file.type.startsWith('image/')) return true;
  return /\.(png|jpe?g|gif|webp|bmp|svg)$/i.test(file.name || '');
}

function isSvgFile(file: File): boolean {
  return file.type === 'image/svg+xml' || /\.svg$/i.test(file.name || '');
}

function altFromName(name: string): string {
  const base = (name || '')
    .replace(/\.[^.]+$/, '')
    .replace(/[[\]|\r\n]+/g, ' ')
    .trim();
  return base.slice(0, 60) || '图片';
}

function readAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ''));
    reader.onerror = () => reject(new Error('读取图片失败'));
    reader.readAsDataURL(file);
  });
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('无法解析图片'));
    image.src = src;
  });
}

function dataUrlSize(dataUrl: string): number {
  const comma = dataUrl.indexOf(',');
  if (comma < 0) return 0;
  return dataUrl.length - comma - 1;
}

export async function prepareVaultImage(file: File): Promise<PreparedVaultImage> {
  if (!looksLikeImage(file)) throw new Error('仅支持插入图片文件');
  const alt = altFromName(file.name);

  if (isSvgFile(file)) {
    const dataUrl = await readAsDataUrl(file);
    if (dataUrlSize(dataUrl) > MAX_DATA_URL_CHARS) {
      throw new Error('SVG 图片过大，请精简后再插入');
    }
    return { dataUrl, alt, width: 0, height: 0 };
  }

  const src = URL.createObjectURL(file);
  try {
    const image = await loadImage(src);
    const width = image.naturalWidth || image.width;
    const height = image.naturalHeight || image.height;
    if (!width || !height) throw new Error('无法读取图片尺寸');

    let dataUrl: string;
    let outWidth = width;
    let outHeight = height;

    if (width <= MAX_EDGE && height <= MAX_EDGE && file.size <= MAX_KEEP_BYTES) {
      dataUrl = await readAsDataUrl(file);
    } else {
      const scale = Math.min(1, MAX_EDGE / Math.max(width, height));
      outWidth = Math.max(1, Math.round(width * scale));
      outHeight = Math.max(1, Math.round(height * scale));
      const canvas = document.createElement('canvas');
      canvas.width = outWidth;
      canvas.height = outHeight;
      const context = canvas.getContext('2d');
      if (!context) throw new Error('当前浏览器无法处理图片');
      context.fillStyle = '#ffffff';
      context.fillRect(0, 0, outWidth, outHeight);
      context.drawImage(image, 0, 0, outWidth, outHeight);
      const keepPng = file.type === 'image/png' || /\.png$/i.test(file.name || '');
      dataUrl = keepPng
        ? canvas.toDataURL('image/png')
        : canvas.toDataURL('image/jpeg', 0.9);
    }

    if (dataUrlSize(dataUrl) > MAX_DATA_URL_CHARS) {
      throw new Error('图片过大（压缩后仍超过约 1.2MB），请裁剪或压缩后再插入');
    }

    return { dataUrl, alt, width: outWidth, height: outHeight };
  } finally {
    URL.revokeObjectURL(src);
  }
}

function collectImageFiles(list: ArrayLike<File> | null | undefined): File[] {
  if (!list) return [];
  return Array.from(list).filter((file) => file && looksLikeImage(file));
}

/** 从粘贴板或拖放事件的数据里提取图片文件。 */
export function imageFilesFromTransfer(data: DataTransfer | null | undefined): File[] {
  if (!data) return [];
  const direct = collectImageFiles(data.files);
  if (direct.length) return direct;
  const out: File[] = [];
  Array.from(data.items ?? []).forEach((item) => {
    if (item.kind !== 'file' || !item.type.startsWith('image/')) return;
    const file = item.getAsFile();
    if (file) out.push(file);
  });
  return out;
}

export function transferHasImageItem(data: DataTransfer | null | undefined): boolean {
  if (!data) return false;
  return Array.from(data.items ?? []).some(
    (item) => item.kind === 'file' && item.type.startsWith('image/'),
  );
}

/** 保险箱图片别名：紧跟在 `![alt](src)` 之后的独立括号，如 `(架构图)`。 */
const IMAGE_WITH_ALIAS_RE = /!\[([^\]]*)\]\(([^()\r\n]*)\)\(([^()\r\n]*)\)/g;
/** 编辑态折叠后的图片占位（alt 里可带 `|宽度`）：`![image|100]()(别名)`。 */
const FOLDED_IMAGE_RE = /!\[([^\]]*)\]\(\)(?:\(([^()\r\n]*)\))?/g;
/** 源文件中带 data URL 的图片（可带宽度与别名）。 */
const DATA_IMAGE_RE = /!\[([^\]]*)\]\((data:image\/[^()\r\n]+)\)(?:\(([^()\r\n]*)\))?/g;

export interface FoldedVaultImage {
  dataUrl: string;
  /** 原文里的 alt 文本（不含 `|宽度`）。 */
  alt: string;
  /** 原文声明的显示宽度（px）。 */
  width?: number;
  /** 原文里已有的别名；没有则为 undefined。 */
  originalAlias?: string;
  /** 折叠态显示在括号里的别名。 */
  displayAlias: string;
}

export interface FoldedVaultDoc {
  display: string;
  images: FoldedVaultImage[];
}

function sanitizeAlias(value: string): string {
  return value.replace(/[()\r\n]+/g, ' ').trim();
}

function defaultAlias(alt: string, index: number): string {
  const cleaned = sanitizeAlias(alt);
  if (cleaned && cleaned !== 'image') return cleaned;
  return `图片${index + 1}`;
}

/** 读取一段文本中已使用的图片别名，用于自动补全时避免重名。 */
export function collectVaultImageAliases(text: string): Set<string> {
  const used = new Set<string>();
  const add = (alias: string | undefined) => {
    const cleaned = sanitizeAlias(alias ?? '');
    if (cleaned) used.add(cleaned);
  };
  // 完整图片（含 data URL 或普通 URL）+ 别名
  for (const match of text.matchAll(IMAGE_WITH_ALIAS_RE)) add(match[3]);
  // 折叠占位 `![image]()(别名)` 也属于旧格式时兜底扫描
  for (const match of text.matchAll(FOLDED_IMAGE_RE)) add(match[2]);
  return used;
}

/** 为图片生成一个不重复的别名（优先取文件名，否则「图片N」）。 */
export function nextVaultImageAlias(preferred: string | undefined, used: Set<string>): string {
  const base = sanitizeAlias(preferred || '') || '图片';
  if (!used.has(base)) {
    used.add(base);
    return base;
  }
  let index = 2;
  while (used.has(`${base}${index}`)) index += 1;
  const alias = `${base}${index}`;
  used.add(alias);
  return alias;
}

/** 折叠态占位文本：`![image]()(别名)`，声明宽度时写作 `![image|100]()(别名)`。 */
export function foldedImageToken(alias: string, width?: number): string {
  return `![${withImageWidth('image', width)}]()${alias ? `(${alias})` : ''}`;
}

/**
 * 编辑态把 data URL 图片折叠成短占位，避免 base64 侵占编辑区。
 * 占位里保留宽度与别名；真正的 data URL 存在 FoldedVaultImage 中，点击卡片可展开预览。
 */
export function foldVaultImages(source: string): FoldedVaultDoc {
  const images: FoldedVaultImage[] = [];
  const used = new Set<string>();
  const display = source.replace(
    DATA_IMAGE_RE,
    (_whole, altRaw: string, dataUrl: string, alias?: string) => {
      const parsed = parseImageAlt(altRaw ?? '');
      const originalAlias = alias !== undefined ? sanitizeAlias(alias) : undefined;
      let displayAlias = originalAlias || sanitizeAlias(parsed.alt);
      if (!displayAlias || displayAlias === 'image') {
        displayAlias = defaultAlias(parsed.alt, images.length);
      }
      if (used.has(displayAlias)) {
        displayAlias = nextVaultImageAlias(displayAlias, used);
      } else {
        used.add(displayAlias);
      }
      images.push({
        dataUrl,
        alt: parsed.alt || 'image',
        width: parsed.width,
        originalAlias,
        displayAlias,
      });
      return foldedImageToken(displayAlias, parsed.width);
    },
  );
  return { display, images };
}

/**
 * 把折叠占位还原为真正的 Markdown 图片语法。
 * 新插入的图片写成 `![image|宽度](data:...)(别名)`；旧图片未改别名时保持原 alt。
 */
export function expandVaultImages(display: string, images: FoldedVaultImage[]): string {
  let index = 0;
  return display.replace(FOLDED_IMAGE_RE, (whole, rawAlt: string, rawAlias?: string) => {
    const image = images[index];
    index += 1;
    if (!image) return whole;
    const parsedToken = parseImageAlt(rawAlt ?? '');
    const widthSuffix = parsedToken.width ? `|${parsedToken.width}` : '';
    const alias = sanitizeAlias(rawAlias ?? '');
    const tokenAlt =
      parsedToken.alt && parsedToken.alt !== 'image' ? parsedToken.alt : '';
    const baseAlt =
      tokenAlt || (image.alt && image.alt !== 'image' ? image.alt : '') || 'image';
    if (image.originalAlias !== undefined) {
      const finalAlias = alias || image.displayAlias || image.originalAlias;
      return `![${baseAlt}${widthSuffix}](${image.dataUrl})${finalAlias ? `(${finalAlias})` : ''}`;
    }
    if (alias && alias !== image.displayAlias) {
      return `![${baseAlt}${widthSuffix}](${image.dataUrl})(${alias})`;
    }
    return `![${baseAlt}${widthSuffix}](${image.dataUrl})`;
  });
}

/**
 * 修改第 index 个折叠占位里的别名 / 宽度（只改占位文本，不改数组顺序）。
 * width 传 null 表示清除宽度限制。
 */
export function updateFoldedImageToken(
  display: string,
  index: number,
  patch: { alias?: string; width?: number | null },
): string {
  let cursor = 0;
  for (const match of display.matchAll(FOLDED_IMAGE_RE)) {
    if (cursor !== index) {
      cursor += 1;
      continue;
    }
    const start = match.index ?? 0;
    const whole = match[0];
    const parsed = parseImageAlt(match[1] ?? '');
    const alias = patch.alias !== undefined ? sanitizeAlias(patch.alias) : sanitizeAlias(match[2] ?? '');
    const width =
      patch.width === undefined
        ? parsed.width
        : patch.width && patch.width > 0
          ? Math.round(patch.width)
          : undefined;
    const altBase = parsed.alt || 'image';
    const replacement = `![${withImageWidth(altBase, width)}]()${alias ? `(${alias})` : ''}`;
    return display.slice(0, start) + replacement + display.slice(start + whole.length);
  }
  return display;
}

/** 渲染（预览 / 导出 HTML / PDF）前去掉图片别名，别名只在编辑态可见。 */
export function stripVaultImageAliases(markdown: string): string {
  return markdown.replace(
    IMAGE_WITH_ALIAS_RE,
    (_whole, alt: string, src: string) => `![${alt}](${src})`,
  );
}

/** 统计一段折叠文本里已经出现过的折叠图片占位数量（用于按位置插入映射）。 */
export function countFoldedVaultImages(text: string): number {
  return Array.from(text.matchAll(FOLDED_IMAGE_RE)).length;
}

/** 找出所有折叠占位（用于渲染覆盖层与解析别名/宽度），返回顺序与 foldedImages 一致。 */
export interface FoldedTokenInfo {
  start: number;
  end: number;
  raw: string;
  alt: string;
  width?: number;
  alias: string;
}

export function listFoldedTokens(display: string): FoldedTokenInfo[] {
  const out: FoldedTokenInfo[] = [];
  for (const match of display.matchAll(FOLDED_IMAGE_RE)) {
    const parsed = parseImageAlt(match[1] ?? '');
    out.push({
      start: match.index ?? 0,
      end: (match.index ?? 0) + match[0].length,
      raw: match[0],
      alt: parsed.alt || 'image',
      width: parsed.width,
      alias: sanitizeAlias(match[2] ?? ''),
    });
  }
  return out;
}
