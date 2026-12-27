import { buildVaultNoteHtml } from './vaultExport';
import { stripMarkdownExtension } from './markdownFiles';

/** 外部 Markdown 文档导出为独立 HTML（带内联样式、代码块着色与 Mermaid SVG）。 */
export async function buildExternalMarkdownHtml(
  fileName: string,
  content: string,
  brandTitle?: string,
): Promise<{ html: string; name: string }> {
  const title = stripMarkdownExtension(fileName).trim() || 'Markdown 文档';
  return buildVaultNoteHtml(title, content, brandTitle, { sourceLabel: 'Markdown' });
}

/**
 * 打印独立文档（阅读视图同源的 HTML）：
 * 用隐藏 iframe 承载完整文档，避免把工作台侧栏 / 顶栏打印出来。
 */
export function printHtmlDocument(html: string): Promise<void> {
  return new Promise((resolve) => {
    const iframe = document.createElement('iframe');
    iframe.setAttribute('aria-hidden', 'true');
    iframe.tabIndex = -1;
    iframe.style.position = 'fixed';
    iframe.style.right = '0';
    iframe.style.bottom = '0';
    iframe.style.width = '0';
    iframe.style.height = '0';
    iframe.style.border = '0';
    iframe.style.visibility = 'hidden';

    let settled = false;
    const cleanup = (delay: number) => {
      window.setTimeout(() => iframe.remove(), delay);
    };
    const trigger = () => {
      if (settled) return;
      settled = true;
      const win = iframe.contentWindow;
      try {
        win?.focus();
        win?.print();
      } finally {
        cleanup(1500);
        resolve();
      }
    };

    iframe.onload = () => {
      // 等内联图片 / 字体完成一轮布局后再调起打印。
      window.setTimeout(trigger, 180);
    };
    iframe.srcdoc = html;
    document.body.appendChild(iframe);
  });
}
