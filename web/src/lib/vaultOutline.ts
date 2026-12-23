/**
 * 安全堡垒文档目录拖拽排序的源文本支撑。
 *
 * 设计要点：
 * - 在【原始 Markdown】（含 `![[别名]]`、图片 data URL）上操作，不碰渲染后的纯文本。
 * - 按 ATX（# ~ ######）与 Setext（=== / ---）标题切分，fence-aware：代码块里的
 *   `#` 伪标题不会被当成章节。
 * - 一个章节 = 标题行 + 其管辖的子树（直到遇到同级或更高级标题），与
 *   `headingFold.getHeadingLayout` 的折叠范围一致。
 * - 重排只做“整段行区间搬家”，逐行原样保留，不重写任何一行内容。
 */

export interface OutlineSection {
  /** 在全量章节数组中的下标。 */
  index: number;
  /** 标题层级 1–6。 */
  level: number;
  /** 标题纯文本（去掉前后 # 与空白）。 */
  title: string;
  /** 标题所在行下标。 */
  startLine: number;
  /** 子树结束行【之后】的行下标（不含），即下一个同级/更高级标题的起始行。 */
  endLine: number;
}

export interface OutlineSplit {
  /** 首个标题之前的行（含 frontmatter、前言），排序时始终固定在顶部。 */
  preamble: string[];
  /** 全量章节，按文档顺序。 */
  sections: OutlineSection[];
  /** 源文本逐行内容。 */
  lines: string[];
}

const ATX_RE = /^ {0,3}(#{1,6})[ \t]+(.*?)[ \t]*#*[ \t]*$/;
const SETEXT_RE = /^ {0,3}(=+|-+)[ \t]*$/;
const FENCE_RE = /^ {0,3}(`{3,}|~{3,})/;

function isBlank(line: string): boolean {
  return line.trim() === '';
}

/**
 * 把 Markdown 切成章节。仅识别文档流顶层的标题；代码块、行内代码内的 `#` 不算。
 */
export function splitMarkdownOutline(markdown: string): OutlineSplit {
  const lines = markdown.split('\n');
  const sections: OutlineSection[] = [];
  let preamble: string[] = [];
  let fenceChar = '';
  let fenceLen = 0;

  // frontmatter：首行是 --- 时，成对 --- 之间的内容整体视为前言，不做 Setext 判定。
  let line = 0;
  if (lines[0]?.trim() === '---') {
    preamble.push(lines[0]);
    line = 1;
    while (line < lines.length) {
      preamble.push(lines[line]);
      const isClose = lines[line].trim() === '---';
      line += 1;
      if (isClose) break;
    }
  }

  let firstHeadingFound = sections.length > 0;

  for (; line < lines.length; line += 1) {
    const current = lines[line];
    const fence = FENCE_RE.exec(current);
    if (fence) {
      const marker = fence[1];
      const ch = marker[0];
      const len = marker.length;
      if (!fenceChar) {
        fenceChar = ch;
        fenceLen = len;
      } else if (ch === fenceChar && len >= fenceLen) {
        fenceChar = '';
        fenceLen = 0;
      }
      continue;
    }
    if (fenceChar) continue;

    const atx = ATX_RE.exec(current);
    if (atx) {
      if (!firstHeadingFound) {
        preamble = lines.slice(0, line);
        firstHeadingFound = true;
      }
      sections.push({
        index: sections.length,
        level: atx[1].length,
        title: atx[2].trim(),
        startLine: line,
        endLine: lines.length,
      });
      continue;
    }

    // Setext：普通文本行 + 紧随其后的 === / --- 下划线。
    const next = lines[line + 1];
    if (next && SETEXT_RE.test(next) && !isBlank(current)) {
      if (!firstHeadingFound) {
        preamble = lines.slice(0, line);
        firstHeadingFound = true;
      }
      sections.push({
        index: sections.length,
        level: next.trim()[0] === '=' ? 1 : 2,
        title: current.trim(),
        startLine: line,
        endLine: lines.length,
      });
      line += 1; // 跳过下划线行
      continue;
    }
  }

  // 计算每个章节的 subtree 结束边界：下一个层级 <= 当前层级的标题起始行。
  for (let i = 0; i < sections.length; i += 1) {
    const section = sections[i];
    let end = lines.length;
    for (let j = i + 1; j < sections.length; j += 1) {
      if (sections[j].level <= section.level) {
        end = sections[j].startLine;
        break;
      }
    }
    section.endLine = end;
  }

  if (!firstHeadingFound) preamble = lines.slice();
  return { preamble, sections, lines };
}

/**
 * 目录里显示的章节（h1–h4）按文档顺序对应的全量章节下标。
 * 返回下标数组，供 TOC 项与源章节一一映射。
 */
export function outlineDisplayIndexes(split: OutlineSplit): number[] {
  return split.sections.filter((section) => section.level <= 4).map((section) => section.index);
}

/**
 * 把文档中实际出现的标题级别按从小到大压缩为连续的层级序号（0 起）。
 * 目录/拖拽层级据此判定：只出现 ## 时它是一级；# 与 ### 并存时 # 一级、### 二级；
 * ## 与 ### 并存时 ## 一级、### 二级；跳级不会把更深标题误升为上一级。
 */
export function outlineLevelRanks(levels: number[]): Map<number, number> {
  const distinct = Array.from(new Set(levels)).sort((a, b) => a - b);
  const ranks = new Map<number, number>();
  distinct.forEach((level, index) => ranks.set(level, index));
  return ranks;
}

export type DropPosition = 'before' | 'after';

/**
 * 按目录项在【显示章节】中的位置重排源文本。
 *
 * @param split         splitMarkdownOutline 的结果
 * @param displayIdx    split.sections 中参与显示的章节下标（来自 outlineDisplayIndexes）
 * @param fromPos       被拖动的显示项位置
 * @param toPos         落点显示项位置
 * @param position      落在目标之前 / 之后
 * @returns 重排后的完整 Markdown；越界时返回原文
 */
export function reorderOutline(
  split: OutlineSplit,
  displayIdx: number[],
  fromPos: number,
  toPos: number,
  position: DropPosition,
): string {
  const { lines, sections } = split;
  const fromIndex = displayIdx[fromPos];
  const toIndex = displayIdx[toPos];
  if (fromIndex === undefined || toIndex === undefined || fromPos === toPos) {
    return lines.join('\n');
  }

  const source = sections[fromIndex];
  const target = sections[toIndex];
  if (!source || !target) return lines.join('\n');

  const block = lines.slice(source.startLine, source.endLine);
  const blockLen = source.endLine - source.startLine;
  const without = lines.slice(0, source.startLine).concat(lines.slice(source.endLine));

  // 源块在目标之前被移除时，目标行号要相应前移。
  const movedUp = source.startLine < target.startLine;
  let insertAt: number;
  if (position === 'before') {
    insertAt = movedUp ? target.startLine - blockLen : target.startLine;
  } else {
    // after：插到目标子树之后，避免把父标题塞进子章节中间。
    insertAt = movedUp ? target.endLine - blockLen : target.endLine;
  }
  insertAt = Math.max(0, Math.min(without.length, insertAt));

  return without.slice(0, insertAt).concat(block, without.slice(insertAt)).join('\n');
}
