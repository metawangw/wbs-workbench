/**
 * 阅读视图（marked / CommonMark）的“列表边界”归一化。
 *
 * 现象：作者写下
 *   1. 负责……
 *   2. 负责……
 *   任职要求：
 *   1. 本科以上学历。
 *   2. ……
 * （列表与普通段落之间没有空行）时，CommonMark 会把紧贴列表项、没有缩进的
 * `任职要求：` 当成第 2 项的“惰性续行”，后面的 `1.` 又因为有序列表没有被打断
 * 而并入同一个 <ol> 继续编号（3.、4.…），与编辑视图里看到的源码结构不一致。
 *
 * 处理：在交给 marked 解析前，对下面两类位置补一个空行（引用块内补一行 `>`），
 * 让解析结果回到作者书写的结构：
 *   1. 列表项正文后紧跟的、无缩进的普通行 → 独立段落（列表被它打断）；
 *   2. 同一缩进层级里，编号 `1.` 紧跟在 `2.` 及以后的项后面 → 另起一个新列表。
 *
 * 只做“插入空行”这一种改写，其余内容与行本身原样保留；代码围栏内一律不动。
 * 编辑视图（Lezer 装饰）本来就把这类续行按普通段落行渲染，两侧由此保持一致。
 */

const FENCE_RE = /^[ \t]*(`{3,}|~{3,})/;
const ORDERED_RE = /^([ \t]*)(\d{1,9})([.)])(?:[ \t]+|$)/;
const BULLET_RE = /^([ \t]*)([-*+])(?:[ \t]+|$)/;
const HR_RE = /^[ \t]*([-*_])(?:[ \t]*\1){2,}[ \t]*$/;
const HEADING_RE = /^[ \t]*#{1,6}(?:[ \t]|$)/;
const BLOCK_START_RE = /^[ \t]*(?:<|\||:{3,})/;
const LINK_DEF_RE = /^[ \t]*\[[^\]]+\]:/;

interface PrevListLine {
  kind: 'item' | 'cont';
  depth: number;
  indent: number;
  ordered: boolean;
  number: number;
}

/** 拆出引用前缀（每层最多 3 个前导空格 + `>` + 可选的 1 个空格）与引用内正文。 */
function splitQuotePrefix(line: string): { depth: number; prefix: string; rest: string } {
  let i = 0;
  let depth = 0;
  for (;;) {
    const m = /^ {0,3}> ?/.exec(line.slice(i));
    if (!m) break;
    i += m[0].length;
    depth += 1;
  }
  return { depth, prefix: line.slice(0, i), rest: line.slice(i) };
}

/** 引用块内用来断块的“空行”必须保留 `>` 前缀，否则会被当成引用结束。 */
function separator(prefix: string): string {
  return prefix.trimEnd();
}

export function normalizeMarkdownListBreaks(source: string): string {
  if (!source.includes('\n')) return source;
  if (!/(?:^|\n)(?: {0,3}> ?)*[ \t]*(?:\d{1,9}[.)]|[-*+])(?:[ \t]|$)/.test(source)) return source;

  const lines = source.split('\n');
  const out: string[] = [];
  let fence: { depth: number; char: string; len: number } | null = null;
  let prev: PrevListLine | null = null;

  for (const line of lines) {
    if (fence) {
      out.push(line);
      const body = splitQuotePrefix(line);
      if (body.depth === fence.depth) {
        const m = /^[ \t]*(`{3,}|~{3,})[ \t]*$/.exec(body.rest);
        if (m && m[1][0] === fence.char && m[1].length >= fence.len) fence = null;
      }
      continue;
    }

    const { depth, prefix, rest } = splitQuotePrefix(line);
    if (/^[ \t]*$/.test(rest)) {
      out.push(line);
      prev = null;
      continue;
    }

    const fm = FENCE_RE.exec(rest);
    if (fm) {
      fence = { depth, char: fm[1][0], len: fm[1].length };
      out.push(line);
      prev = null;
      continue;
    }

    const ordered = ORDERED_RE.exec(rest);
    const bullet = ordered ? null : BULLET_RE.exec(rest);
    if (ordered || bullet) {
      const marker = ordered ?? bullet!;
      const indent = marker[1].replace(/\t/g, '    ').length;
      const isOrdered = !!ordered;
      const number = isOrdered ? Number(ordered![2]) : 0;
      // 同层级里重新从 1 开始编号：另起一个新列表（`1. a / 2. b / 1. c` 不该连续编成 1,2,3）
      if (
        isOrdered &&
        number === 1 &&
        indent <= 3 &&
        prev &&
        prev.kind === 'item' &&
        prev.depth === depth &&
        prev.indent === indent &&
        prev.ordered &&
        prev.number >= 2
      ) {
        out.push(separator(prefix));
      }
      out.push(line);
      prev = { kind: 'item', depth, indent, ordered: isOrdered, number };
      continue;
    }

    if (/^[ \t]/.test(rest)) {
      // 缩进行：列表项的续行（或缩进代码），保持原样；仍记作列表块内
      out.push(line);
      if (prev && prev.depth === depth) prev = { ...prev, kind: 'cont' };
      else prev = null;
      continue;
    }

    // 无缩进的普通行：上一行若还在列表项正文里，这里就是作者另起的段落，补空行断开列表
    const isBlockMarkup =
      HR_RE.test(rest) ||
      HEADING_RE.test(rest) ||
      BLOCK_START_RE.test(rest) ||
      LINK_DEF_RE.test(rest);
    if (!isBlockMarkup && prev && prev.depth === depth) {
      out.push(separator(prefix));
    }
    out.push(line);
    prev = null;
  }

  return out.join('\n');
}
