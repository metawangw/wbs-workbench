/**
 * 安全堡垒编辑态辅助：图片占位的选择/删除/复制粘贴/拖动移动，
 * 以及把鼠标坐标映射回 textarea 文本位置（供拖动图片定位）。
 */
import {
  countFoldedVaultImages,
  listFoldedTokens,
  type FoldedTokenInfo,
  type FoldedVaultImage,
} from './vaultImages';

export const VAULT_IMAGE_CLIPBOARD_MIME = 'application/x-wbs-vault-images';

export interface VaultImageClipboard {
  text: string;
  images: FoldedVaultImage[];
}

let imageClipboardMemory: VaultImageClipboard | null = null;

export function rememberVaultImageClipboard(payload: VaultImageClipboard): void {
  imageClipboardMemory = payload;
}

export function recallVaultImageClipboard(): VaultImageClipboard | null {
  return imageClipboardMemory;
}

function cloneImage(image: FoldedVaultImage): FoldedVaultImage {
  const alias = image.displayAlias || image.originalAlias || 'image';
  return {
    ...image,
    displayAlias: alias,
    initialAlias: image.initialAlias || alias,
  };
}

export function parseVaultImageClipboard(raw: string): VaultImageClipboard | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as { text?: unknown; images?: unknown } | null;
    if (!parsed || typeof parsed !== 'object') return null;
    if (typeof parsed.text !== 'string' || !Array.isArray(parsed.images)) return null;
    const images = parsed.images
      .filter((item): item is FoldedVaultImage => {
        if (!item || typeof item !== 'object') return false;
        const image = item as Partial<FoldedVaultImage>;
        return typeof image.dataUrl === 'string' && typeof image.alt === 'string';
      })
      .map((image) =>
        cloneImage({
          ...(image as FoldedVaultImage),
          displayAlias:
            typeof image.displayAlias === 'string' && image.displayAlias
              ? image.displayAlias
              : image.originalAlias || 'image',
          initialAlias:
            typeof image.initialAlias === 'string' && image.initialAlias
              ? image.initialAlias
              : image.displayAlias || image.originalAlias || 'image',
        }),
      );
    if (!images.length) return null;
    return { text: parsed.text, images };
  } catch {
    return null;
  }
}

export function cloneVaultImageClipboard(payload: VaultImageClipboard): VaultImageClipboard {
  return { text: payload.text, images: payload.images.map(cloneImage) };
}

/** 选区只要碰到折叠占位，就扩展到完整占位，避免复制/删除半个图片语法。 */
export function normalizeSelectionToTokens(
  display: string,
  start: number,
  end: number,
): { from: number; to: number; tokens: FoldedTokenInfo[] } {
  const tokens = listFoldedTokens(display);
  let from = Math.max(0, Math.min(start, display.length));
  let to = Math.max(from, Math.min(end, display.length));
  if (from === to) return { from, to, tokens };
  for (const token of tokens) {
    if (token.end > from && token.start < to) {
      from = Math.min(from, token.start);
      to = Math.max(to, token.end);
    }
  }
  return { from, to, tokens };
}

/** 收集选区内的图片与其文本（只包含完整落在选区里的折叠占位）。 */
export function collectSelectionClipboard(
  display: string,
  images: FoldedVaultImage[],
  start: number,
  end: number,
): { from: number; to: number; text: string; images: FoldedVaultImage[] } {
  const { from, to, tokens } = normalizeSelectionToTokens(display, start, end);
  const selected: FoldedVaultImage[] = [];
  tokens.forEach((token, index) => {
    if (token.start >= from && token.end <= to) {
      const image = images[index];
      if (image) selected.push(cloneImage(image));
    }
  });
  return { from, to, text: display.slice(from, to), images: selected };
}

/** 删除任意选区（碰到折叠占位则整块删除并同步图片数组）。 */
export function deleteEditorRange(
  display: string,
  images: FoldedVaultImage[],
  start: number,
  end: number,
): { display: string; images: FoldedVaultImage[]; from: number; to: number } {
  const { from, to, tokens } = normalizeSelectionToTokens(display, start, end);
  const removed = new Set<number>();
  tokens.forEach((token, index) => {
    if (token.start >= from && token.end <= to) removed.add(index);
  });
  const nextImages = images.filter((_, index) => !removed.has(index));
  return {
    display: display.slice(0, from) + display.slice(to),
    images: nextImages,
    from,
    to,
  };
}

/**
 * 删除键（退格/删除）命中折叠占位时：整块移除占位并返回新的图片数组；
 * 没有命中占位时返回 null，走普通文本删除。
 */
export function deleteFoldedImagesForKey(
  display: string,
  images: FoldedVaultImage[],
  start: number,
  end: number,
  key: 'Backspace' | 'Delete' | 'selection',
): { display: string; images: FoldedVaultImage[]; from: number; to: number } | null {
  const tokens = listFoldedTokens(display);
  if (!tokens.length) return null;
  let from = start;
  let to = end;
  if (start === end) {
    if (key === 'selection') return null;
    const hit = tokens.find((token) =>
      key === 'Backspace'
        ? start > token.start && start <= token.end
        : start >= token.start && start < token.end,
    );
    if (!hit) return null;
    from = hit.start;
    to = hit.end;
  } else {
    const hitting = tokens.filter((token) => token.end > from && token.start < to);
    if (!hitting.length) return null;
    from = Math.min(from, hitting[0].start);
    to = Math.max(to, hitting[hitting.length - 1].end);
  }
  const removed = new Set<number>();
  tokens.forEach((token, index) => {
    if (token.start >= from && token.end <= to) removed.add(index);
  });
  return {
    display: display.slice(0, from) + display.slice(to),
    images: images.filter((_, index) => !removed.has(index)),
    from,
    to,
  };
}

/** 在光标处插入剪贴板内容：删除选区（含占位）后写入文本与对应图片数组。 */
export function insertClipboardPayload(
  display: string,
  images: FoldedVaultImage[],
  start: number,
  end: number,
  payload: VaultImageClipboard,
): { display: string; images: FoldedVaultImage[]; selection: number } {
  const deleted = deleteEditorRange(display, images, start, end);
  const before = deleted.display.slice(0, deleted.from);
  const after = deleted.display.slice(deleted.from);
  const beforeImages = countFoldedVaultImages(before);
  const inserted = payload.images.map(cloneImage);
  const nextImages = [
    ...deleted.images.slice(0, beforeImages),
    ...inserted,
    ...deleted.images.slice(beforeImages),
  ];
  return {
    display: before + payload.text + after,
    images: nextImages,
    selection: deleted.from + payload.text.length,
  };
}

/** 在光标处插入纯文本（删除选区遇到占位时同步移除对应图片）。 */
export function insertPlainEditorText(
  display: string,
  images: FoldedVaultImage[],
  start: number,
  end: number,
  text: string,
): { display: string; images: FoldedVaultImage[]; selection: number } {
  const deleted = deleteEditorRange(display, images, start, end);
  const nextDisplay =
    deleted.display.slice(0, deleted.from) + text + deleted.display.slice(deleted.from);
  return {
    display: nextDisplay,
    images: deleted.images,
    selection: deleted.from + text.length,
  };
}

function trailingNewlines(text: string): number {
  let count = 0;
  for (let index = text.length - 1; index >= 0 && text[index] === '\n'; index -= 1) {
    count += 1;
  }
  return count;
}

function leadingNewlines(text: string): number {
  let count = 0;
  while (count < text.length && text[count] === '\n') count += 1;
  return count;
}

/**
 * 把第 fromIndex 张折叠图片的占位拖动到 rawDrop 字符位置：
 * 删除原占位（独占一行时收拾多余空行），再插入到落点并按剩余内容排版。
 */
export function moveFoldedImageToken(
  display: string,
  images: FoldedVaultImage[],
  fromIndex: number,
  rawDrop: number,
): {
  display: string;
  images: FoldedVaultImage[];
  selection: number;
  /** 删除原占位后、插入新占位前的文本；用于同步颜色样式区间。 */
  rest: string;
  /** 新占位在 rest / display 中的插入起点。 */
  insertStart: number;
  /** 插入内容长度（占位 + 可能补充的换行）。 */
  insertLength: number;
} | null {
  const tokens = listFoldedTokens(display);
  const token = tokens[fromIndex];
  const moved = images[fromIndex];
  if (!token || !moved) return null;
  let drop = Math.max(0, Math.min(Math.round(rawDrop), display.length));
  if (drop >= token.start && drop <= token.end) return null;
  for (const other of tokens) {
    if (other === token) continue;
    if (drop > other.start && drop < other.end) {
      const mid = other.start + (other.end - other.start) / 2;
      drop = drop < mid ? other.start : other.end;
    }
  }
  if (drop >= token.start && drop <= token.end) return null;

  const lineStart =
    token.start === 0 ? 0 : display.lastIndexOf('\n', token.start - 1) + 1;
  const nextNL = display.indexOf('\n', token.end);
  const lineEnd = nextNL === -1 ? display.length : nextNL;
  const aloneOnLine =
    display.slice(lineStart, token.start).trim() === '' &&
    display.slice(token.end, lineEnd).trim() === '';

  let rest: string;
  let insertPos: number;
  if (aloneOnLine) {
    const prefix = display.slice(0, token.start);
    const suffix = display.slice(token.end);
    const n1 = trailingNewlines(prefix);
    const n2 = leadingNewlines(suffix);
    const prefixBody = prefix.slice(0, prefix.length - n1);
    const suffixBody = suffix.slice(n2);
    const hasBefore = prefixBody.trim().length > 0;
    const hasAfter = suffixBody.trim().length > 0;
    let keep = 0;
    if (hasBefore && hasAfter) {
      keep = n1 >= 2 || n2 >= 2 ? 2 : n1 > 0 || n2 > 0 ? 1 : 0;
    }
    rest = prefixBody + '\n'.repeat(keep) + suffixBody;
    const boundary = prefixBody.length;
    const removedEnd = token.end + n2;
    if (drop <= boundary) insertPos = drop;
    else if (drop >= removedEnd) insertPos = boundary + keep + (drop - removedEnd);
    else insertPos = boundary + keep;
  } else {
    rest = display.slice(0, token.start) + display.slice(token.end);
    const removedLen = token.end - token.start;
    if (drop > token.end) insertPos = drop - removedLen;
    else if (drop < token.start) insertPos = drop;
    else return null;
  }
  insertPos = Math.max(0, Math.min(insertPos, rest.length));

  const nextNL2 = rest.indexOf('\n', insertPos);
  const insertLineStart =
    insertPos === 0 ? 0 : rest.lastIndexOf('\n', insertPos - 1) + 1;
  const insertLineEnd = nextNL2 === -1 ? rest.length : nextNL2;
  const insertLine = rest.slice(insertLineStart, insertLineEnd);
  let insertion = token.raw;
  let finalInsertPos = insertPos;
  if (insertLine.trim() === '') {
    // 落在空行上：直接占据该空行，不额外制造空行。
    finalInsertPos = insertLineStart;
  } else if (insertPos === insertLineStart) {
    // 段前插入：只补一个换行让占位独占一行，保留原有的段间空行数，不新增空行。
    insertion = `${token.raw}\n`;
  } else if (insertPos === insertLineEnd) {
    // 段后插入：同理只补一个换行。
    insertion = `\n${token.raw}`;
  }
  const nextDisplay =
    rest.slice(0, finalInsertPos) + insertion + rest.slice(finalInsertPos);
  const remainingImages = images.filter((_, index) => index !== fromIndex);
  const newIndex = countFoldedVaultImages(nextDisplay.slice(0, finalInsertPos));
  remainingImages.splice(newIndex, 0, moved);
  return {
    display: nextDisplay,
    images: remainingImages,
    selection: finalInsertPos + insertion.length,
    rest,
    insertStart: finalInsertPos,
    insertLength: insertion.length,
  };
}

export interface ImageDropResolution {
  /** 吸附后的插入字符位置（逻辑行首或行尾）。 */
  index: number;
  /** true = 插到目标段落之前，false = 插到之后。 */
  before: boolean;
  /** 目标段落在视口中的几何范围（用于整段高亮）。 */
  blockTop: number;
  blockBottom: number;
  /** 文本内容区在视口中的左右边界。 */
  left: number;
  right: number;
}

export interface ImageDropMirror {
  syncScroll(scrollTop: number): void;
  resolve(clientX: number, clientY: number): ImageDropResolution | null;
  destroy(): void;
}

/**
 * 拖动图片时的落点测量器（方案 A：精准落点线）。
 *
 * 在 textarea 上覆盖一个透明、同字体/同宽/同滚动的镜像，把内容拆成按逻辑行
 * 堆叠的块。每次拖动都用鼠标纵坐标在镜像行块中定位目标段，并给出该段的
 * 上下边界（用于整段高亮与吸附插入线）和行首/行尾的插入字符位置。
 * 松手时直接使用高亮对应的 index，不再按鼠标坐标二次换算，保证所见即所落。
 */
export function createImageDropMirror(
  textarea: HTMLTextAreaElement,
  display: string,
): ImageDropMirror {
  const style = window.getComputedStyle(textarea);
  const rect = textarea.getBoundingClientRect();
  const borderLeft = parseFloat(style.borderLeftWidth) || 0;
  const borderTop = parseFloat(style.borderTopWidth) || 0;
  const paddingLeft = parseFloat(style.paddingLeft) || 0;
  const paddingRight = parseFloat(style.paddingRight) || 0;
  const paddingTop = parseFloat(style.paddingTop) || 0;
  const lineHeight = parseFloat(style.lineHeight) || 25.2;
  const viewportWidth = Math.max(20, textarea.clientWidth);
  const contentWidth = Math.max(20, viewportWidth - paddingLeft - paddingRight);

  const outer = document.createElement('div');
  outer.setAttribute('aria-hidden', 'true');
  Object.assign(outer.style, {
    position: 'fixed',
    left: `${rect.left + borderLeft}px`,
    top: `${rect.top + borderTop}px`,
    width: `${viewportWidth}px`,
    height: `${textarea.clientHeight}px`,
    margin: '0',
    padding: '0',
    border: '0',
    overflow: 'hidden',
    opacity: '0',
    pointerEvents: 'none',
    zIndex: '2147483647',
    background: 'transparent',
    boxSizing: 'content-box',
  });

  const inner = document.createElement('div');
  Object.assign(inner.style, {
    position: 'absolute',
    left: `${paddingLeft}px`,
    top: `${paddingTop - textarea.scrollTop}px`,
    width: `${contentWidth}px`,
    margin: '0',
    padding: '0',
    border: '0',
    boxSizing: 'content-box',
    background: 'transparent',
  });
  inner.style.fontFamily = style.fontFamily;
  inner.style.fontSize = style.fontSize;
  inner.style.fontWeight = style.fontWeight;
  inner.style.fontStyle = style.fontStyle;
  inner.style.fontVariant = style.fontVariant;
  inner.style.fontStretch = style.fontStretch;
  inner.style.letterSpacing = style.letterSpacing;
  inner.style.wordSpacing = style.wordSpacing;
  inner.style.lineHeight = style.lineHeight;
  inner.style.textAlign = style.textAlign;
  inner.style.textIndent = style.textIndent;
  inner.style.textTransform = style.textTransform;
  inner.style.whiteSpace = 'pre-wrap';
  inner.style.wordBreak = 'break-word';
  inner.style.overflowWrap = 'break-word';
  inner.style.tabSize =
    (style as CSSStyleDeclaration & { tabSize?: string }).tabSize || '4';

  const lines = display.split('\n');
  const lineDivs: HTMLDivElement[] = [];
  const lineStarts: number[] = [];
  const lineEnds: number[] = [];
  let cursor = 0;
  for (const line of lines) {
    const lineDiv = document.createElement('div');
    Object.assign(lineDiv.style, {
      margin: '0',
      padding: '0',
      border: '0',
      minHeight: `${lineHeight}px`,
      whiteSpace: 'pre-wrap',
      wordBreak: 'break-word',
      overflowWrap: 'break-word',
    });
    if (line) lineDiv.textContent = line;
    inner.appendChild(lineDiv);
    lineDivs.push(lineDiv);
    lineStarts.push(cursor);
    lineEnds.push(cursor + line.length);
    cursor += line.length + 1;
  }
  outer.appendChild(inner);
  document.body.appendChild(outer);

  const innerRect = inner.getBoundingClientRect();
  const layout = lineDivs.map((lineDiv) => {
    const box = lineDiv.getBoundingClientRect();
    return { top: box.top - innerRect.top, height: box.height };
  });
  /** 只有非空逻辑行才算“段”，空行只作为段落之间的间隔参与吸附。 */
  const paragraphs = lines
    .map((line, index) => ({
      top: layout[index].top,
      height: layout[index].height,
      start: lineStarts[index],
      end: lineEnds[index],
      empty: line.trim() === '',
    }))
    .filter((item) => !item.empty)
    .map(({ top, height, start, end }) => ({ top, height, start, end }));
  let currentScrollTop = textarea.scrollTop;

  return {
    syncScroll(scrollTop: number) {
      currentScrollTop = scrollTop;
      inner.style.top = `${paddingTop - scrollTop}px`;
    },
    resolve(clientX: number, clientY: number): ImageDropResolution | null {
      const area = outer.getBoundingClientRect();
      if (
        clientX < area.left ||
        clientX > area.right ||
        clientY < area.top ||
        clientY > area.bottom ||
        layout.length === 0
      ) {
        return null;
      }
      const clampedY = Math.min(Math.max(clientY, area.top), area.bottom - 0.5);
      const contentTop = area.top + paddingTop - currentScrollTop;
      const contentY = clampedY - contentTop;

      let target: { top: number; height: number; start: number; end: number } | null =
        null;
      let before = true;
      if (paragraphs.length === 0) {
        // 文档为空或全是空行：落到第一行行首。
        target = {
          top: layout[0]?.top ?? 0,
          height: layout[0]?.height ?? lineHeight,
          start: 0,
          end: 0,
        };
        before = true;
      } else {
        const first = paragraphs[0];
        const last = paragraphs[paragraphs.length - 1];
        if (contentY <= first.top) {
          target = first;
          before = true;
        } else if (contentY >= last.top + last.height) {
          target = last;
          before = false;
        } else {
          for (let index = 0; index < paragraphs.length; index += 1) {
            const current = paragraphs[index];
            const bottom = current.top + current.height;
            if (contentY <= bottom) {
              target = current;
              before = contentY < current.top + current.height / 2;
              break;
            }
            const next = paragraphs[index + 1];
            if (next && contentY < next.top) {
              // 指针在段间空行里：靠近上一段就插在其后，靠近下一段就插在其前。
              const mid = bottom + (next.top - bottom) / 2;
              if (contentY < mid) {
                target = current;
                before = false;
              } else {
                target = next;
                before = true;
              }
              break;
            }
          }
          if (!target) {
            target = last;
            before = false;
          }
        }
      }

      const blockTop = contentTop + target.top;
      const blockBottom = blockTop + target.height;
      return {
        index: before ? target.start : target.end,
        before,
        blockTop,
        blockBottom,
        left: area.left + paddingLeft,
        right: area.left + paddingLeft + contentWidth,
      };
    },
    destroy() {
      outer.remove();
    },
  };
}
