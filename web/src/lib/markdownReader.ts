/**
 * 外部 Markdown 文档阅读视图的渲染加速：
 * - 正文 HTML 解析（marked + DOMPurify）按正文缓存，切页签 / 重开文档直接复用；
 * - 代码块着色与正文渲染解耦：先显示正文，再在空闲时间按帧分批把代码块换成
 *   带 `vlt-*` 着色 span 的版本；已着色过的代码片段会缓存，回访即时恢复。
 */
import { Marked } from 'marked';
import DOMPurify from 'dompurify';
import { hoistTableEmbeds } from './embed';
import { imageHtml } from './markdownImage';
import { highlightExtension } from './markdownHighlight';
import { normalizeMarkdownListBreaks } from './markdownListBreaks';
import { highlightCodeSnippet } from './vaultCodeRender';

const markdown = new Marked({
  gfm: true,
  breaks: true,
  extensions: [highlightExtension],
  renderer: {
    image(token) {
      return imageHtml(token.href, token.text ?? '', token.title ?? undefined);
    },
    br(token) {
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

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function lruGet(map: Map<string, string>, key: string): string | undefined {
  const value = map.get(key);
  if (value === undefined) return undefined;
  map.delete(key);
  map.set(key, value);
  return value;
}

function lruSet(map: Map<string, string>, key: string, value: string, max: number): void {
  if (map.has(key)) map.delete(key);
  map.set(key, value);
  while (map.size > max) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) break;
    map.delete(oldest);
  }
}

const htmlCache = new Map<string, string>();
const HTML_CACHE_MAX = 12;
const codeCache = new Map<string, string>();
const CODE_CACHE_MAX = 600;

export function getCachedMarkdownHtml(content: string): string | null {
  return lruGet(htmlCache, content) ?? null;
}

/** 正文 Markdown → 已净化的 HTML（不含代码块着色，着色由 DOM 空闲阶段补齐）。 */
export function renderMarkdownHtml(content: string): string {
  const cached = lruGet(htmlCache, content);
  if (cached !== undefined) return cached;
  let html: string;
  try {
    const prepared = normalizeMarkdownListBreaks(hoistTableEmbeds(content));
    const rendered = markdown.parse(prepared, { async: false }) as string;
    html = DOMPurify.sanitize(rendered, {
      USE_PROFILES: { html: true },
      ADD_ATTR: ['width', 'style'],
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : '渲染失败';
    html = `<pre class="md-render-error">${escapeHtml(`无法渲染此文档：${message}`)}</pre>`;
  }
  lruSet(htmlCache, content, html, HTML_CACHE_MAX);
  return html;
}

/**
 * 按空闲时间分批给 DOM 中已接入语言的代码块着色；返回取消函数。
 * 已缓存的代码块在挂载时同步恢复，其余在后续空闲帧逐个替换。
 */
export function highlightCodeBlocksInDom(root: HTMLElement): () => void {
  let cancelled = false;
  let timeoutId: number | null = null;
  const queue: Array<{ el: HTMLElement; lang: string; code: string }> = [];

  root.querySelectorAll<HTMLElement>('pre > code').forEach((el) => {
    if (el.dataset.mdHighlight === '1') return;
    const match = /(?:^|\s)language-([^\s]+)/.exec(el.className);
    if (!match) {
      el.dataset.mdHighlight = '1';
      return;
    }
    const lang = match[1].toLowerCase();
    const code = el.textContent ?? '';
    const key = `${lang}\u0000${code}`;
    const cached = lruGet(codeCache, key);
    if (cached !== undefined) {
      el.innerHTML = cached;
      el.dataset.mdHighlight = '1';
      return;
    }
    queue.push({ el, lang, code });
  });

  if (!queue.length) return () => {};

  const apply = (entry: { el: HTMLElement; lang: string; code: string }) => {
    const html = highlightCodeSnippet(entry.code, entry.lang, 25);
    if (html !== null) {
      lruSet(codeCache, `${entry.lang}\u0000${entry.code}`, html, CODE_CACHE_MAX);
      entry.el.innerHTML = html;
    }
    entry.el.dataset.mdHighlight = '1';
  };

  const run = (budget: number) => {
    if (cancelled) return;
    const started = performance.now();
    // 每片最多占用十几毫秒，给浏览器留出输入 / 绘制时间；普通文档几个代码块一片就处理完。
    const limit = Math.max(4, Math.min(16, budget));
    while (queue.length && performance.now() - started < limit) {
      apply(queue.shift()!);
    }
    if (queue.length) schedule();
  };

  // 用 setTimeout 分片而不是 requestIdleCallback：页面有动画 / 布局时常要等到超时才回调，
  // 分片定时器能稳定按帧推进，同时每片仍远低于长任务阈值。
  const schedule = () => {
    if (cancelled) return;
    timeoutId = window.setTimeout(() => {
      timeoutId = null;
      run(12);
    }, 0);
  };

  schedule();

  return () => {
    cancelled = true;
    if (timeoutId !== null) window.clearTimeout(timeoutId);
  };
}
