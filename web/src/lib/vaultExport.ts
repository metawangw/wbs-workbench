import { Marked } from 'marked';
import DOMPurify from 'dompurify';
import { renderMermaidSvg } from './vaultMermaid';
import { stripVaultImageAliases } from './vaultImages';
import { imageHtml, parseImageAlt } from './markdownImage';
import { highlightExtension } from './markdownHighlight';
import { highlightHtmlCodeBlocks } from './vaultCodeRender';

const vaultMarkdown = new Marked({
  gfm: true,
  breaks: true,
  extensions: [highlightExtension],
  renderer: {
    image(token) {
      return imageHtml(token.href, token.text ?? '', token.title ?? undefined);
    },
  },
});

function esc(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function safeFilename(value: string): string {
  const cleaned = value
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_')
    .replace(/[. ]+$/g, '')
    .trim();
  return cleaned || '安全堡垒资料';
}

/** 导出文件名（不含扩展名）。 */
export function vaultExportFilename(title: string): string {
  return safeFilename(title.trim() || '安全堡垒资料');
}

/**
 * 安全堡垒里的图片是内嵌 data URL，明文 Markdown 无法直接带走图片：
 * 导出时替换为 `[图片占位符：别名]`，并返回占位数量与名称供界面提示。
 */
const VAULT_DATA_IMAGE_RE = /!\[([^[\]\r\n]*)\]\(data:image\/[^()\r\n]+\)(?:\(([^()\r\n]*)\))?/g;

export interface VaultPlainMarkdown {
  markdown: string;
  /** 被替换为占位符的图片名称（按出现顺序）。 */
  images: string[];
}

export function buildVaultPlainMarkdown(content: string): VaultPlainMarkdown {
  const images: string[] = [];
  const replaced = content.replace(
    VAULT_DATA_IMAGE_RE,
    (_whole: string, altRaw: string, aliasRaw?: string) => {
      const parsed = parseImageAlt(altRaw ?? '');
      const alias = (aliasRaw ?? '').trim() || parsed.alt.trim() || `图片${images.length + 1}`;
      images.push(alias);
      return `[图片占位符：${alias}]`;
    },
  );
  const markdown = stripVaultImageAliases(replaced);
  return {
    markdown: markdown.endsWith('\n') ? markdown : `${markdown}\n`,
    images,
  };
}

/** 把 Markdown 渲染为可独立打开的 HTML 文档片段。 */
export function renderVaultMarkdown(content: string): string {
  const html = vaultMarkdown.parse(stripVaultImageAliases(content), {
    async: false,
  }) as string;
  return DOMPurify.sanitize(html, {
    USE_PROFILES: { html: true },
    ADD_ATTR: ['align', 'style'],
  });
}

/** 导出时把 ```mermaid 代码块预渲染成内联 SVG，HTML / PDF 离线也能看流程图。 */
async function renderMarkdownWithDiagrams(content: string): Promise<string> {
  const html = renderVaultMarkdown(content);
  if (!html.includes('language-mermaid')) return html;

  const template = document.createElement('template');
  template.innerHTML = html;
  const blocks = Array.from(
    template.content.querySelectorAll<HTMLElement>('pre > code.language-mermaid'),
  );
  for (const code of blocks) {
    const pre = code.parentElement;
    if (!pre) continue;
    const source = (code.textContent ?? '').trim();
    const holder = document.createElement('div');
    try {
      holder.className = 'mermaid-figure';
      holder.innerHTML = await renderMermaidSvg(source);
    } catch (error) {
      holder.className = 'mermaid-figure is-error';
      const reason = error instanceof Error ? error.message.split('\n')[0] : '语法有误';
      holder.textContent = `流程图渲染失败：${reason}\n${source}`;
    }
    pre.replaceWith(holder);
  }
  const container = document.createElement('div');
  container.appendChild(template.content);
  return container.innerHTML;
}

const NOTE_CSS = `
*{box-sizing:border-box}
html{background:#f5f6f8}
body{margin:0;padding:32px 20px;background:#f5f6f8;color:#344054;
  font:14px/1.7 -apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif}
.note{max-width:860px;margin:0 auto;padding:36px 44px 44px;background:#fff;
  border:1px solid #e4e7ec;border-radius:12px}
.note-title{margin:0 0 6px;font-size:24px;line-height:1.35;color:#101828;font-weight:700;letter-spacing:-.01em}
.note-meta{margin:0 0 22px;padding-bottom:14px;border-bottom:1px solid #eaecf0;
  font-size:12px;color:#98a2b3}
.md{font-size:14px;line-height:1.75;color:#344054;word-break:break-word}
.md>:first-child{margin-top:0}
.md>:last-child{margin-bottom:0}
.md h1,.md h2,.md h3,.md h4,.md h5,.md h6{margin:20px 0 8px;color:#101828;
  font-weight:650;line-height:1.4;letter-spacing:-.01em}
.md h1{font-size:22px;padding-bottom:6px;border-bottom:1px solid #eaecf0}
.md h2{font-size:18px;padding-bottom:5px;border-bottom:1px solid #eaecf0}
.md h3{font-size:16px}.md h4{font-size:15px}.md h5{font-size:14px}
.md h6{font-size:13px;color:#667085}
.md p{margin:0 0 10px}
.md strong{color:#101828;font-weight:650}
.md del{color:#98a2b3}
.md a{color:#2563eb;text-decoration:none}
.md hr{margin:18px 0;border:0;border-top:1px solid #eaecf0}
.md code{padding:1px 5px;border-radius:4px;background:#f2f4f7;
  font-family:Consolas,"SFMono-Regular",Menlo,monospace;font-size:12.5px;color:#344054}
.md pre{margin:10px 0 14px;padding:12px 14px;border:1px solid #e4e7ec;border-radius:8px;
  background:#f9fafb;overflow-x:auto;line-height:1.6}
.md pre code{padding:0;background:transparent;font-size:12.5px;white-space:pre}
.md pre code .vlt-comment{color:#5d6b7e;font-style:italic}
.md pre code .vlt-keyword{color:#1d4ed8;font-weight:600}
.md pre code .vlt-string{color:#0b7a3e}
.md pre code .vlt-variable{color:#b45309}
.md pre code .vlt-command{color:#0e7490}
.md pre code .vlt-number{color:#b0246b}
.md pre code .vlt-operator{color:#556273}
.md ul,.md ol{margin:6px 0 12px;padding-left:24px}
.md li{margin:3px 0}
.md li>ul,.md li>ol{margin:2px 0}
.md input[type='checkbox']{margin:0 6px 0 0;vertical-align:-1px}
.md blockquote{margin:10px 0;padding:2px 0 2px 14px;border-left:3px solid #d0d5dd;color:#667085}
.md img{max-width:100%;height:auto;border-radius:6px}
.md .mermaid-figure{margin:12px 0 16px;padding:12px;border:1px solid #e4e7ec;border-radius:8px;
  background:#fff;overflow-x:auto;text-align:center;page-break-inside:avoid;break-inside:avoid}
.md .mermaid-figure svg{max-width:100%;height:auto}
.md .mermaid-figure.is-error{padding:12px 14px;background:#fafbfc;color:#667085;
  font:12.5px/1.7 Consolas,"SFMono-Regular",Menlo,monospace;white-space:pre-wrap;text-align:left}
.md table{border-collapse:collapse;margin:12px 0 16px;max-width:100%;font-size:13px}
.md th,.md td{border:1px solid #d0d5dd;padding:7px 10px;text-align:left;vertical-align:top}
.md th[align='left'],.md td[align='left']{text-align:left}
.md th[align='center'],.md td[align='center']{text-align:center}
.md th[align='right'],.md td[align='right']{text-align:right}
.md thead th{background:#f2f4f7;font-weight:650;color:#344054;white-space:normal}
.md tbody tr:nth-child(even) td{background:#fafbfc}
@page{size:A4;margin:16mm 14mm}
@media print{
  html,body{background:#fff}
  body{padding:0}
  .note{max-width:none;margin:0;padding:0;border:0;border-radius:0}
}
@media (max-width:640px){
  body{padding:0}
  .note{border:0;border-radius:0;padding:22px 18px 28px}
}
`;

export async function buildVaultNoteHtml(
  title: string,
  content: string,
  brandTitle?: string,
  options: { sourceLabel?: string } = {},
): Promise<{ html: string; name: string }> {
  const safeTitle = title.trim() || '安全堡垒资料';
  const safeBrand = (brandTitle ?? '').trim() || 'WBS 工作台';
  const sourceLabel = options.sourceLabel?.trim() || '安全堡垒';
  // 阅读视图同一套围栏语言着色：导出 HTML / PDF / 打印也保持代码块高亮。
  const body = highlightHtmlCodeBlocks(await renderMarkdownWithDiagrams(content));
  const html = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${esc(safeTitle)}</title>
<style>${NOTE_CSS}</style>
</head>
<body>
<article class="note">
  <h1 class="note-title">${esc(safeTitle)}</h1>
  <p class="note-meta">导出自 ${esc(safeBrand)} · ${esc(sourceLabel)} · ${esc(
    new Date().toLocaleString('zh-CN', { hour12: false }),
  )}</p>
  <div class="md">${body}</div>
</article>
</body>
</html>
`;
  return { html, name: safeFilename(safeTitle) };
}
