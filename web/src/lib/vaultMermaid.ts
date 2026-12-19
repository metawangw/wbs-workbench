import DOMPurify from 'dompurify';

interface MermaidApi {
  initialize: (config: Record<string, unknown>) => void;
  render: (id: string, text: string) => Promise<{ svg: string }>;
}

let mermaidPromise: Promise<MermaidApi> | null = null;
let configured = false;
let seq = 0;

async function loadMermaid(): Promise<MermaidApi> {
  if (!mermaidPromise) {
    mermaidPromise = import('mermaid').then((mod) => {
      const candidate = (mod as { default?: unknown }).default ?? mod;
      return candidate as MermaidApi;
    });
  }
  return mermaidPromise;
}

function configure(mermaid: MermaidApi): void {
  if (configured) return;
  configured = true;
  const fontFamily =
    '-apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", "Segoe UI", sans-serif';
  mermaid.initialize({
    startOnLoad: false,
    securityLevel: 'strict',
    suppressErrorRendering: true,
    theme: 'base',
    fontFamily,
    themeVariables: {
      fontFamily,
      fontSize: '14px',
      primaryColor: '#eef4ff',
      primaryTextColor: '#1f2329',
      primaryBorderColor: '#8aaef5',
      lineColor: '#7c8798',
      secondaryColor: '#f5f7fa',
      tertiaryColor: '#fafbfc',
      background: '#ffffff',
      mainBkg: '#eef4ff',
      nodeBorder: '#8aaef5',
      clusterBkg: '#fafbfc',
      clusterBorder: '#d0d5dd',
      edgeLabelBackground: '#ffffff',
      titleColor: '#1f2329',
      textColor: '#1f2329',
      labelColor: '#1f2329',
      actorBkg: '#eef4ff',
      actorBorder: '#8aaef5',
      actorTextColor: '#1f2329',
      signalColor: '#7c8798',
      signalTextColor: '#1f2329',
      noteBkgColor: '#fafbfc',
      noteBorderColor: '#d0d5dd',
    },
    flowchart: { htmlLabels: false, curve: 'basis' },
    sequence: { useMaxWidth: true },
    gantt: { useMaxWidth: true },
  });
}

/** 渲染一段 Mermaid 源码为经过清理的内联 SVG。 */
export async function renderMermaidSvg(source: string): Promise<string> {
  const code = source.trim();
  if (!code) throw new Error('流程图源码为空');
  const mermaid = await loadMermaid();
  configure(mermaid);
  const id = `wbs-mermaid-${++seq}`;
  const { svg } = await mermaid.render(id, code);
  return DOMPurify.sanitize(svg, {
    USE_PROFILES: { svg: true, svgFilters: true },
    ADD_TAGS: ['style'],
  });
}
