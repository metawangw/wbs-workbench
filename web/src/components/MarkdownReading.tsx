import { useEffect, useRef, useState } from 'react';
import {
  getCachedMarkdownHtml,
  highlightCodeBlocksInDom,
  renderMarkdownHtml,
} from '../lib/markdownReader';
import { headingsFromElements, type MdTocHeading, type MdTocNode } from '../lib/markdownToc';

export interface ReadingScrollTarget {
  id: string;
  tick: number;
}

interface Props {
  content: string;
  /** 正文渲染完成并给标题挂好锚点后回调目录（扁平项 + 层级树）。 */
  onHeadingsChange: (headings: MdTocHeading[], tree: MdTocNode[]) => void;
  /** 阅读滚动位置变化时回调当前章节 id。 */
  onActiveHeading: (id: string | null) => void;
  /** 目录点击的滚动目标；tick 变化即触发。 */
  scrollTarget: ReadingScrollTarget | null;
}

/**
 * 外部 Markdown 文档阅读视图：
 * - 首帧先出页签 / 骨架，正文解析放到下一帧，避免「点了没反应」；
 * - 正文 HTML 与代码块着色结果都有缓存，切页签和回访即时显示；
 * - 代码块着色在空闲时间分批进行，不阻塞打开与滚动。
 */
export default function MarkdownReading({
  content,
  onHeadingsChange,
  onActiveHeading,
  scrollTarget,
}: Props) {
  const [rendered, setRendered] = useState<{ source: string; html: string } | null>(() => {
    const cached = getCachedMarkdownHtml(content);
    return cached !== null ? { source: content, html: cached } : null;
  });
  const html = rendered && rendered.source === content ? rendered.html : null;

  const scrollRef = useRef<HTMLDivElement>(null);
  const docRef = useRef<HTMLDivElement>(null);
  const onHeadingsRef = useRef(onHeadingsChange);
  onHeadingsRef.current = onHeadingsChange;
  const onActiveRef = useRef(onActiveHeading);
  onActiveRef.current = onActiveHeading;

  // 正文解析：命中缓存直接渲染；未命中让出首帧（页签/骨架先显示）后再解析。
  useEffect(() => {
    const cached = getCachedMarkdownHtml(content);
    if (cached !== null) {
      setRendered({ source: content, html: cached });
      return;
    }
    let cancelled = false;
    let timer: number | null = null;
    const raf = window.requestAnimationFrame(() => {
      timer = window.setTimeout(() => {
        timer = null;
        const next = renderMarkdownHtml(content);
        if (!cancelled) setRendered({ source: content, html: next });
      }, 0);
    });
    return () => {
      cancelled = true;
      window.cancelAnimationFrame(raf);
      if (timer !== null) window.clearTimeout(timer);
    };
  }, [content]);

  // 正文挂载后：给标题编号、生成目录、开启滚动高亮与空闲代码着色。
  useEffect(() => {
    const doc = docRef.current;
    const scroller = scrollRef.current;
    if (html === null) {
      onHeadingsRef.current([], []);
      onActiveRef.current(null);
      return;
    }
    if (!doc || !scroller) return;

    const elements = Array.from(doc.querySelectorAll<HTMLElement>('h1, h2, h3, h4'));
    const { headings, tree } = headingsFromElements(elements);
    onHeadingsRef.current(headings, tree);

    const cancelHighlight = highlightCodeBlocksInDom(doc);

    let frame = 0;
    const computeActive = () => {
      if (!headings.length) {
        onActiveRef.current(null);
        return;
      }
      const threshold = scroller.getBoundingClientRect().top + 24;
      let current = headings[0].id;
      for (const item of headings) {
        const el = doc.querySelector<HTMLElement>(`#${item.id}`);
        if (el && el.getBoundingClientRect().top <= threshold) current = item.id;
      }
      // 只有正文确实能滚动时，滚到底部才把高亮固定到最后一个标题（短文停在顶部应是第一个标题）。
      if (
        scroller.scrollHeight > scroller.clientHeight + 4 &&
        scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 4
      ) {
        current = headings[headings.length - 1].id;
      }
      onActiveRef.current(current);
    };
    const onScroll = () => {
      if (frame) return;
      frame = window.requestAnimationFrame(() => {
        frame = 0;
        computeActive();
      });
    };
    scroller.addEventListener('scroll', onScroll, { passive: true });
    computeActive();

    return () => {
      cancelHighlight();
      scroller.removeEventListener('scroll', onScroll);
      if (frame) window.cancelAnimationFrame(frame);
    };
  }, [html]);

  // 目录点击：滚动到对应标题（平滑滚动；尊重系统「减少动态效果」）。
  const scrollTick = scrollTarget?.tick;
  useEffect(() => {
    const target = scrollTarget;
    const doc = docRef.current;
    const scroller = scrollRef.current;
    if (!target || html === null || !doc || !scroller) return;
    const el = doc.querySelector<HTMLElement>(`#${target.id}`);
    if (!el) return;
    const reduced =
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const top =
      el.getBoundingClientRect().top -
      scroller.getBoundingClientRect().top +
      scroller.scrollTop -
      16;
    scroller.scrollTo({ top: Math.max(0, top), behavior: reduced ? 'auto' : 'smooth' });
    // 只依赖 tick：避免同一目标重复滚动；内容变化由 tick 递增驱动。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scrollTick, html]);

  return (
    <div
      className="md-reading-scroll"
      ref={scrollRef}
      aria-busy={html === null}
      aria-label="文档正文"
    >
      <div className="md-doc-inner">
        {html === null ? (
          <div className="md-render-skeleton" role="status" aria-label="正在读取文档">
            <span className="md-render-skeleton-bar is-title" />
            <span className="md-render-skeleton-bar is-short" />
            <span className="md-render-skeleton-bar" />
            <span className="md-render-skeleton-bar" />
            <span className="md-render-skeleton-bar is-medium" />
            <span className="md-render-skeleton-bar" />
            <span className="md-render-skeleton-bar is-short" />
          </div>
        ) : (
          <div
            ref={docRef}
            className="markdown-text vault-doc"
            dangerouslySetInnerHTML={{ __html: html }}
          />
        )}
      </div>
    </div>
  );
}
