import { useMemo } from 'react';
import { Marked } from 'marked';
import DOMPurify from 'dompurify';
import { hoistTableEmbeds } from '../lib/embed';
import { imageHtml } from '../lib/markdownImage';
import { highlightExtension } from '../lib/markdownHighlight';
import { normalizeMarkdownListBreaks } from '../lib/markdownListBreaks';
import { highlightHtmlCodeBlocks } from '../lib/vaultCodeRender';

const markdown = new Marked({
  gfm: true,
  breaks: true,
  extensions: [highlightExtension],
  renderer: {
    image(token) {
      return imageHtml(token.href, token.text ?? '', token.title ?? undefined);
    },
    br(token) {
      // breaks: true 时，marked 把换行前后连续的空格一起并入 br token（raw 形如 "  \n  "）后丢弃。
      // 这里把空格原样输出，引用块启用空白保留样式后才能与编辑视图、代码块一样所见即所得；
      // 普通段落仍是 white-space: normal，这些空格会被浏览器自动折叠，视觉不变。
      // 反斜杠硬换行（raw 以 \ 开头）是语法标记，不保留。
      const raw = token.raw ?? '';
      const nl = raw.indexOf('\n');
      if (nl < 0) return '<br>';
      const before = raw.slice(0, nl);
      const after = raw.slice(nl + 1);
      const keepBefore = /^[ \t]+$/.test(before) ? before : '';
      const keepAfter = /^[ \t]*$/.test(after) ? after : '';
      return `${keepBefore}<br>${keepAfter}`;
    },
  },
});

export interface ResolvedImage {
  src: string;
  width?: number;
}

export type ImageResolver = (name: string) => ResolvedImage | null;

/**
 * 把 `![[...]]` 里的内容变成一段 HTML（任务引用卡片）。返回 null 表示
 * 这条不是它能识别的引用，交给后面的解析器继续试。
 */
export type EmbedResolver = (raw: string) => string | null;

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/**
 * 占位符：`![[...]]` 先换成 `\uE0000\uE001` 这样的纯文本记号，等 Markdown
 * 解析完再换回 HTML。直接把 `<span>` 塞进源码会把块级语法弄坏（比如表格里
 * 夹一行 HTML，整张表就退化成一段文字），占位符只是普通字符，不会影响解析。
 */
const TOKEN_OPEN = '\uE000';
const TOKEN_CLOSE = '\uE001';
const TOKEN_RE = /\uE000(\d+)\uE001/g;

/**
 * Rewrite Obsidian embed syntax (`![[2.1]]` / `![[image.png|100]]`).
 * 任务引用优先：序号能命中本地任务就渲染成任务卡片，否则再按图片名解析。
 * Fence-aware so code blocks are never touched.
 */
function applyEmbeds(
  markdown: string,
  resolveTask?: EmbedResolver,
  resolveImage?: ImageResolver,
): { text: string; embeds: string[] } {
  const embeds: string[] = [];
  if (!resolveTask && !resolveImage) return { text: markdown, embeds };

  const lines = markdown.split('\n');
  let inFence = false;
  const out = lines.map((line) => {
    if (/^[ \t]*(```|~~~)/.test(line)) {
      inFence = !inFence;
      return line;
    }
    if (inFence) return line;

    return line.replace(/!\[\[([^\]]+)\]\]/g, (whole, inner: string) => {
      let html: string | null = resolveTask?.(inner) ?? null;

      if (!html && resolveImage) {
        const resolved = resolveImage(inner);
        if (resolved) {
          const name = inner.split('|')[0].trim();
          const widthAttr = resolved.width ? ` width="${resolved.width}"` : '';
          html = `<img src="${resolved.src}" alt="${escapeHtml(name)}"${widthAttr}>`;
        }
      }

      if (!html) return whole;
      embeds.push(html);
      return `${TOKEN_OPEN}${embeds.length - 1}${TOKEN_CLOSE}`;
    });
  });

  return { text: out.join('\n'), embeds };
}

export default function MarkdownText({
  text,
  className,
  resolveImage,
  resolveTask,
  onTaskClick,
  highlightCode = false,
}: {
  text: string;
  className?: string;
  /** Optional resolver that turns an Obsidian embed name into an <img>. */
  resolveImage?: ImageResolver;
  /** Optional resolver that turns `![[2.1]]` into a task card. */
  resolveTask?: EmbedResolver;
  /** 点了任务引用卡片：带着 `data-task-id` 回调出去。 */
  onTaskClick?: (taskId: string) => void;
  /** 是否给围栏代码块按声明的语言着色（安全堡垒阅读视图启用）。 */
  highlightCode?: boolean;
}) {
  const html = useMemo(() => {
    const { text: prepared, embeds } = applyEmbeds(
      normalizeMarkdownListBreaks(hoistTableEmbeds(text)),
      resolveTask,
      resolveImage,
    );
    let rendered = markdown.parse(prepared, { async: false }) as string;

    if (embeds.length > 0) {
      // 占位符落进 `<td>` / `<p>` 里都没问题：替换后再统一交给 DOMPurify。
      rendered = rendered.replace(TOKEN_RE, (_, index: string) => embeds[Number(index)] ?? '');
    }

    if (highlightCode) {
      rendered = highlightHtmlCodeBlocks(rendered);
    }

    return DOMPurify.sanitize(rendered, {
      USE_PROFILES: { html: true },
      // Keep the explicit width attribute from `![[name|100]]` and the
      // max-width style from `![alt|100](url)`.
      ADD_ATTR: ['width', 'style'],
    });
  }, [text, resolveImage, resolveTask, highlightCode]);

  if (!onTaskClick) {
    return (
      <div
        className={`markdown-text${className ? ` ${className}` : ''}`}
        dangerouslySetInnerHTML={{ __html: html }}
      />
    );
  }

  /** 引用卡片是生成出来的 HTML，用事件委托接管点击 / 回车。 */
  const pick = (target: EventTarget | null): string | null => {
    const el = target instanceof Element ? target.closest('[data-task-id]') : null;
    return el?.getAttribute('data-task-id') ?? null;
  };

  return (
    <div
      className={`markdown-text${className ? ` ${className}` : ''}`}
      dangerouslySetInnerHTML={{ __html: html }}
      onClick={(event) => {
        const id = pick(event.target);
        if (id) {
          event.preventDefault();
          onTaskClick(id);
        }
      }}
      onKeyDown={(event) => {
        if (event.key !== 'Enter' && event.key !== ' ') return;
        const id = pick(event.target);
        if (!id) return;
        event.preventDefault();
        onTaskClick(id);
      }}
    />
  );
}
