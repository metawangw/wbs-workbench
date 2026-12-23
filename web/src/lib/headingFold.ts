/**
 * 安全堡垒阅读态标题折叠（参考 Obsidian）：
 * 把渲染后的正文当作一组同级块，标题（h1–h6）管辖其后的兄弟块，
 * 直到遇到同级或更高级的标题为止。
 */

export interface HeadingBlockInfo {
  /** 标题在正文同级块中的下标。 */
  blockIndex: number;
  /** 标题在全部标题中的序号（折叠状态按它记录）。 */
  headingIndex: number;
  level: number;
  /** 该标题所辖内容的最后一个兄弟块下标；没有内容时等于 blockIndex。 */
  endIndex: number;
}

export interface HeadingLayout {
  blocks: HTMLElement[];
  headings: HeadingBlockInfo[];
}

const HEADING_RE = /^H([1-6])$/;

export function headingLevel(node: Element): number {
  const match = HEADING_RE.exec(node.tagName);
  return match ? Number(match[1]) : 0;
}

export function getHeadingLayout(doc: HTMLElement): HeadingLayout {
  const blocks = Array.from(doc.children).filter(
    (child): child is HTMLElement => child instanceof HTMLElement,
  );
  const headings: HeadingBlockInfo[] = [];
  for (let index = 0; index < blocks.length; index += 1) {
    const level = headingLevel(blocks[index]);
    if (!level) continue;
    headings.push({
      blockIndex: index,
      headingIndex: headings.length,
      level,
      endIndex: index,
    });
  }
  for (const heading of headings) {
    let end = heading.blockIndex;
    for (let index = heading.blockIndex + 1; index < blocks.length; index += 1) {
      const level = headingLevel(blocks[index]);
      if (level && level <= heading.level) break;
      end = index;
    }
    heading.endIndex = end;
  }
  return { blocks, headings };
}

/** 已折叠标题当前隐藏的所有同级块下标。 */
export function computeHiddenBlockIndexes(
  layout: HeadingLayout,
  folded: ReadonlySet<number>,
): Set<number> {
  const hidden = new Set<number>();
  if (!folded.size) return hidden;
  for (const heading of layout.headings) {
    if (!folded.has(heading.headingIndex)) continue;
    for (let index = heading.blockIndex + 1; index <= heading.endIndex; index += 1) {
      hidden.add(index);
    }
  }
  return hidden;
}

/** 若目标块被某个已折叠标题遮住（或目标本身就是已折叠的标题），返回需要展开的标题序号。 */
export function foldedAncestorsOf(
  layout: HeadingLayout,
  blockIndex: number,
  folded: ReadonlySet<number>,
): number[] {
  const out: number[] = [];
  for (const heading of layout.headings) {
    if (!folded.has(heading.headingIndex)) continue;
    if (blockIndex >= heading.blockIndex && blockIndex <= heading.endIndex) {
      out.push(heading.headingIndex);
    }
  }
  return out;
}
