/**
 * 外部 Markdown 文档目录（大纲）：
 * - 编辑态从源文本切分（ATX / Setext，代码围栏内的 `#` 不算）；
 * - 阅读态从渲染后的 h1–h4 读取并分配锚点 id，两者共用同一套层级压缩规则；
 * - 折叠只在显示层生效，不改正文。
 */
import { outlineDisplayIndexes, outlineLevelRanks, splitMarkdownOutline } from './vaultOutline';

export interface MdTocHeading {
  /** 阅读态锚点 id，同时也是目录项稳定标识。 */
  id: string;
  text: string;
  /** 原始标题级别 1–6。 */
  level: number;
  /** 压缩后的层级（0 起），用于缩进与折叠。 */
  depth: number;
  /** 编辑态：标题在源文本中的行下标（0 起）。 */
  line?: number;
  /** 从根到当前标题的路径标识，用于折叠状态。 */
  pathKey: string;
  hasChildren: boolean;
}

export interface MdTocNode {
  item: MdTocHeading;
  depth: number;
  hasChildren: boolean;
  pathKey: string;
  children: MdTocNode[];
}

/** 把标题里的行内 Markdown 记号去掉，目录里只显示可读文字。 */
export function cleanHeadingText(raw: string): string {
  return raw
    .replace(/!\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_whole, name: string, alias?: string) =>
      (alias || name).trim(),
    )
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/==([^=]+)==/g, '$1')
    .replace(/(\*\*|__)(.+?)\1/g, '$2')
    .replace(/(\*|_)(.+?)\1/g, '$2')
    .replace(/~~(.+?)~~/g, '$1')
    .replace(/<[^>]+>/g, '')
    .replace(/\\([\\`*_{}\[\]()#+\-.!>])/g, '$1')
    .trim();
}

function finalizeHeadings(
  raw: Array<{ text: string; level: number; line?: number }>,
): { headings: MdTocHeading[]; tree: MdTocNode[] } {
  const ranks = outlineLevelRanks(raw.map((item) => item.level));
  const headings: MdTocHeading[] = raw.map((item, index) => ({
    id: `md-h-${index}`,
    text: item.text || '未命名标题',
    level: item.level,
    depth: ranks.get(item.level) ?? 0,
    line: item.line,
    pathKey: '',
    hasChildren: false,
  }));

  const roots: MdTocNode[] = [];
  const nodeById = new Map<string, MdTocNode>();
  const stack: MdTocNode[] = [];
  for (const item of headings) {
    while (stack.length && stack[stack.length - 1].depth >= item.depth) {
      stack.pop();
    }
    const parent = stack[stack.length - 1];
    const node: MdTocNode = {
      item,
      depth: item.depth,
      hasChildren: false,
      pathKey: parent ? `${parent.pathKey}\u0000${item.text}` : item.text,
      children: [],
    };
    item.pathKey = node.pathKey;
    nodeById.set(item.id, node);
    if (parent) {
      parent.hasChildren = true;
      parent.children.push(node);
    } else {
      roots.push(node);
    }
    stack.push(node);
  }
  for (const item of headings) {
    item.hasChildren = nodeById.get(item.id)?.hasChildren ?? false;
  }
  return { headings, tree: roots };
}

/** 编辑态：从 Markdown 源文本提取目录项（h1–h4）。 */
export function headingsFromMarkdown(markdown: string): {
  headings: MdTocHeading[];
  tree: MdTocNode[];
} {
  if (!markdown) return { headings: [], tree: [] };
  const split = splitMarkdownOutline(markdown);
  const indexes = outlineDisplayIndexes(split);
  const raw = indexes
    .map((index) => split.sections[index])
    .filter((section): section is NonNullable<typeof section> => Boolean(section))
    .map((section) => ({
      text: cleanHeadingText(section.title),
      level: section.level,
      line: section.startLine,
    }));
  return finalizeHeadings(raw);
}

/** 阅读态：从渲染后的标题元素生成目录项，并给元素挂上锚点 id。 */
export function headingsFromElements(elements: HTMLElement[]): {
  headings: MdTocHeading[];
  tree: MdTocNode[];
} {
  const raw = elements.map((el, index) => {
    el.id = `md-h-${index}`;
    return {
      text: (el.textContent ?? '').replace(/\s+/g, ' ').trim(),
      level: Number(el.tagName.slice(1)) || 1,
    };
  });
  return finalizeHeadings(raw);
}

/** 展平树为可见节点：跳过被折叠节点的子树。 */
export function flattenTocTree(
  nodes: MdTocNode[],
  collapsed: Set<string>,
  out: MdTocNode[] = [],
): MdTocNode[] {
  for (const node of nodes) {
    out.push(node);
    if (!collapsed.has(node.pathKey) && node.children.length) {
      flattenTocTree(node.children, collapsed, out);
    }
  }
  return out;
}
