import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { App } from 'antd';
import { EditorState, type StateEffect } from '@codemirror/state';
import { foldedRanges, unfoldEffect } from '@codemirror/language';
import { EditorView } from '@codemirror/view';
import { useStore } from '../store';
import {
  buildVaultBaseExtensions,
  livePreviewCompartment,
  livePreviewExt,
  openSearchPanel,
  redo,
  redoDepth,
  sourceModeExt,
  undo,
  undoDepth,
} from '../lib/vaultCm/extensions';
import {
  HIGHLIGHT_BG_COLORS,
  HIGHLIGHT_FG_COLORS,
  isSelectionInCode,
} from '../lib/markdownHighlight';
import {
  applySourceStyleEdit,
  sourceSelectionStyleState,
  type FoldedStyleOp,
} from '../lib/vaultStyles';
import {
  collectVaultImageAliases,
  imageFilesFromTransfer,
  looksLikeImage,
  nextVaultImageAlias,
  prepareVaultImage,
} from '../lib/vaultImages';
import {
  cloneVaultImageClipboard,
  parseVaultImageClipboard,
  rememberVaultImageClipboard,
  VAULT_IMAGE_CLIPBOARD_MIME,
  type VaultImageClipboard,
} from '../lib/vaultEditor';
import { VAULT_IMAGE_SELECT_EVENT } from '../lib/vaultCm/widgets';
import { foldedImageFoldRanges } from '../lib/vaultCm/folding';
import { outlineDisplayIndexes, splitMarkdownOutline } from '../lib/vaultOutline';

export interface VaultCmHandle {
  undo: () => void;
  redo: () => void;
  toggleMode: () => void;
  openSearch: () => void;
  pickImages: () => void;
  focus: () => void;
  /** 当前编辑器完整 Markdown 原文（目录生成与章节重排的真源）。 */
  getDoc: () => string;
  /** 按 0 起行号定位光标与视口；自动展开覆盖该行的折叠区间。 */
  jumpToLine: (line: number, options?: { smooth?: boolean; focus?: boolean }) => void;
  /** 按滚动比例定位视口（无标题锚点时的兜底）。 */
  scrollToRatio: (ratio: number) => void;
  /** 以最小差异替换整篇文档，可选把光标落到指定行；变更进入 CM 撤销栈。 */
  replaceDoc: (next: string, options?: { caretLine?: number; focus?: boolean }) => void;
  /** 捕获当前视口标题锚点与滚动比例，供保存退出后恢复阅读视图位置。 */
  captureViewPos: () => {
    ratio: number;
    sectionPos: number | null;
    headingText: string | null;
    headingLevel: number | null;
  } | null;
}

/** 与旧编辑器 MAX_MARKDOWN_CHARS 保持一致。 */
const MAX_DOC_CHARS = 6_000_000;

type EditorMode = 'live' | 'source';

interface CmStyleToolState {
  left: number;
  top: number;
  below: boolean;
  disabled: boolean;
  activeBg: string | null;
  activeFg: string | null;
  canClear: boolean;
}

const SOURCE_IMAGE_RE = /!\[[^[\]\r\n]*\]\([^()\r\n]+\)(?:\([^()\r\n]*\))?/g;

/** 选区是否触碰源码里的图片语法（图片卡片不参与文字样式）。 */
function selectionHitsSourceImage(value: string, start: number, end: number): boolean {
  const lineStart = value.lastIndexOf('\n', start - 1) + 1;
  const nextNl = value.indexOf('\n', end);
  const lineEnd = nextNl === -1 ? value.length : nextNl;
  const line = value.slice(lineStart, lineEnd);
  const relStart = start - lineStart;
  const relEnd = end - lineStart;
  for (const match of line.matchAll(SOURCE_IMAGE_RE)) {
    const mfrom = match.index ?? 0;
    const mto = mfrom + match[0].length;
    if (mfrom < relEnd && mto > relStart) return true;
  }
  return false;
}

/** 计算新旧文本的最小差异区间，避免整篇替换导致滚动位置与历史记录抖动。 */
function diffTextChange(
  oldText: string,
  newText: string,
): { from: number; to: number; insert: string } {
  let prefix = 0;
  const maxPrefix = Math.min(oldText.length, newText.length);
  while (prefix < maxPrefix && oldText[prefix] === newText[prefix]) prefix += 1;
  let suffix = 0;
  const maxSuffix = Math.min(oldText.length - prefix, newText.length - prefix);
  while (
    suffix < maxSuffix &&
    oldText[oldText.length - 1 - suffix] === newText[newText.length - 1 - suffix]
  ) {
    suffix += 1;
  }
  return {
    from: prefix,
    to: oldText.length - suffix,
    insert: newText.slice(prefix, newText.length - suffix),
  };
}

/**
 * 安全堡垒 Markdown 编辑器（CodeMirror 6 + Live Preview）。
 * - 文档唯一真源即 EditorState.doc 的 Markdown 原文，保存链路与旧版完全一致；
 * - 显示层只叠加装饰与 Widget，不重写原文；
 * - 顶栏「源码视图 / 编辑视图」切换 Live Preview 与源码视图。
 */
export const VaultCmEditor = forwardRef<
  VaultCmHandle,
  {
    noteId: string | null;
    /** 编辑视口滚动/内容变化时回报视口顶部 0 起行号与滚动比例，供目录焦点跟随与退出位置保持。 */
    onViewPos?: (pos: { line: number; ratio: number }) => void;
  }
>(function VaultCmEditor({ noteId, onViewPos }, ref) {
    const hostRef = useRef<HTMLDivElement>(null);
    const fileRef = useRef<HTMLInputElement>(null);
    const viewRef = useRef<EditorView | null>(null);
    const modeRef = useRef<EditorMode>('live');
    /** 进入编辑后短暂校准视口：图片等异步测量会把目标行往下挤，期间持续对齐目标标题并抑制目录焦点抖动。 */
    const restoringRef = useRef(false);
    const restoreLineRef = useRef<number | null>(null);
    const viewRestoreCancelRef = useRef<((emit?: boolean) => void) | null>(null);
    const stopViewRestore = (emit = false) => {
      const cancel = viewRestoreCancelRef.current;
      if (cancel) cancel(emit);
    };
    const startViewRestoreStabilize = (lineIdx: number) => {
      stopViewRestore(false);
      const view = viewRef.current;
      const host = hostRef.current;
      if (!view || !host) return;
      restoringRef.current = true;
      restoreLineRef.current = lineIdx;
      let raf = 0;
      let active = true;
      const startedAt = performance.now();
      const onUserIntent = () => stopViewRestore(true);
      const cleanup = () => {
        active = false;
        if (raf) window.cancelAnimationFrame(raf);
        host.removeEventListener('wheel', onUserIntent);
        host.removeEventListener('touchstart', onUserIntent);
        host.removeEventListener('pointerdown', onUserIntent, true);
        host.removeEventListener('keydown', onUserIntent, true);
      };
      const cancelFn = (emit = true) => {
        if (!active) return;
        cleanup();
        if (viewRestoreCancelRef.current === cancelFn) viewRestoreCancelRef.current = null;
        restoringRef.current = false;
        restoreLineRef.current = null;
        if (emit) emitViewPosRef.current();
      };
      viewRestoreCancelRef.current = cancelFn;
      host.addEventListener('wheel', onUserIntent, { passive: true });
      host.addEventListener('touchstart', onUserIntent, { passive: true });
      host.addEventListener('pointerdown', onUserIntent, true);
      host.addEventListener('keydown', onUserIntent, true);
      const tick = () => {
        if (!active) return;
        const live = viewRef.current;
        if (!live) {
          cancelFn(false);
          return;
        }
        const lineNo = Math.max(1, Math.min(lineIdx + 1, live.state.doc.lines));
        const pos = live.state.doc.line(lineNo).from;
        const max = Math.max(0, live.scrollDOM.scrollHeight - live.scrollDOM.clientHeight);
        const target = Math.min(max, Math.max(0, live.lineBlockAt(pos).top - 18));
        if (Math.abs(live.scrollDOM.scrollTop - target) > 0.5) {
          live.scrollDOM.scrollTop = target;
        }
        if (performance.now() - startedAt > 1500) {
          cancelFn(true);
          return;
        }
        raf = window.requestAnimationFrame(tick);
      };
      raf = window.requestAnimationFrame(tick);
    };
    const emitViewPosRef = useRef<() => void>(() => {});
    emitViewPosRef.current = () => {
      const view = viewRef.current;
      if (!view || !onViewPos || restoringRef.current) return;
      const max = Math.max(0, view.scrollDOM.scrollHeight - view.scrollDOM.clientHeight);
      const ratio = max ? view.scrollDOM.scrollTop / max : 0;
      const line =
        view.state.doc.lineAt(
          view.lineBlockAtHeight(view.scrollDOM.scrollTop + 18).from,
        ).number - 1;
      onViewPos({ line, ratio });
    };
    const { message } = App.useApp();
    const messageRef = useRef(message);
    messageRef.current = message;

    const bodyRef = useRef<HTMLDivElement>(null);
    const [styleTool, setStyleTool] = useState<CmStyleToolState | null>(null);
    const [stylePalette, setStylePalette] = useState<'bg' | 'fg' | null>(null);
    const styleSyncTimerRef = useRef<number | null>(null);
    const syncStyleToolRef = useRef<() => void>(() => {});
    const scheduleStyleSyncRef = useRef<() => void>(() => {});
    /** 鼠标/触摸拖选过程中为 true：暂不弹出样式浮条，松开后再显示。 */
    const pointerSelectingRef = useRef(false);
    /** 当前点击选中的图片（源码区间）；选中后支持 Delete 删除、Ctrl+C 复制 / Ctrl+V 粘贴。 */
    const selectedImageRef = useRef<{ from: number; to: number } | null>(null);
    const clearSelectedImage = (clearDom = true) => {
      selectedImageRef.current = null;
      if (clearDom) {
        hostRef.current
          ?.querySelectorAll('.vlp-image.is-selected')
          .forEach((node) => node.classList.remove('is-selected'));
      }
    };

    /** 从完整 Markdown 图片片段构造剪贴板内容（文本 + 图片数据）。 */
    const imageClipboardFromSnippet = (snippet: string): VaultImageClipboard | null => {
      const match = /^!\[([^[\]\r\n]*)\]\(([^()\r\n]+)\)(?:\(([^()\r\n]*)\))?$/.exec(snippet);
      if (!match) return null;
      const alias = (match[3] ?? '').trim() || match[1] || 'image';
      return {
        text: snippet,
        images: [
          {
            dataUrl: match[2],
            alt: match[1] || 'image',
            displayAlias: alias,
            initialAlias: alias,
          },
        ],
      };
    };

    // 选中文字后重新计算样式浮条位置与当前样式状态（与旧 textarea 编辑器一致）。
    syncStyleToolRef.current = () => {
      const view = viewRef.current;
      const body = bodyRef.current;
      if (!view || !body) return;
      const main = view.state.selection.main;
      const value = view.state.doc.toString();
      const start = main.from;
      const end = main.to;
      const hide = () => {
        setStyleTool(null);
        setStylePalette(null);
      };
      if (start >= end) {
        hide();
        return;
      }
      const selected = value.slice(start, end);
      if (!selected.trim() || selectionHitsSourceImage(value, start, end)) {
        hide();
        return;
      }
      const startCoords = view.coordsAtPos(start, 1);
      if (!startCoords) {
        hide();
        return;
      }
      const endCoords = view.coordsAtPos(end, -1) ?? startCoords;
      const sameLine = Math.abs(startCoords.top - endCoords.top) < 4;
      const selLeft = startCoords.left;
      const selRight = sameLine ? endCoords.right : startCoords.right;
      const selTop = Math.min(startCoords.top, endCoords.top);
      const selBottom = Math.max(startCoords.bottom, endCoords.bottom);

      const bodyRect = body.getBoundingClientRect();
      const center = (selLeft + selRight) / 2 - bodyRect.left;
      const half = 128;
      const minLeft = Math.min(half, body.clientWidth / 2);
      const maxLeft = Math.max(minLeft, body.clientWidth - half);
      const left = Math.min(Math.max(center, minLeft), maxLeft);
      const topY = selTop - bodyRect.top;
      const bottomY = selBottom - bodyRect.top;
      const below = topY - 8 < 44;
      const top = below
        ? Math.min(bottomY + 8, Math.max(0, body.clientHeight - 38))
        : Math.max(0, topY - 8);

      const disabled = isSelectionInCode(value, start, end);
      if (disabled) setStylePalette((current) => (current ? null : current));
      const state = sourceSelectionStyleState(value, start, end);
      setStyleTool({
        left,
        top,
        below,
        disabled,
        activeBg: state.bg === 'eq' ? '#ffe58f' : state.bg,
        activeFg: state.fg,
        canClear: !disabled && state.wrapped,
      });
    };

    scheduleStyleSyncRef.current = () => {
      if (styleSyncTimerRef.current !== null) {
        window.clearTimeout(styleSyncTimerRef.current);
      }
      styleSyncTimerRef.current = window.setTimeout(() => {
        styleSyncTimerRef.current = null;
        // 拖选过程中不更新浮条位置，避免选择未完成时浮条跟着选区乱跳或遮挡文本。
        if (pointerSelectingRef.current) return;
        syncStyleToolRef.current();
      }, 0);
    };

    const applyStyleOp = (op: FoldedStyleOp) => {
      const view = viewRef.current;
      if (!view) return;
      const value = view.state.doc.toString();
      const main = view.state.selection.main;
      if (main.from >= main.to) {
        setStylePalette(null);
        return;
      }
      if (
        isSelectionInCode(value, main.from, main.to) ||
        selectionHitsSourceImage(value, main.from, main.to)
      ) {
        setStylePalette(null);
        return;
      }
      const result = applySourceStyleEdit(value, main.from, main.to, op);
      setStylePalette(null);
      if (!result || result.value === value) return;
      view.dispatch({
        changes: diffTextChange(value, result.value),
        selection: { anchor: result.selectionStart, head: result.selectionEnd },
      });
      view.focus();
      scheduleStyleSyncRef.current();
    };

    const toggleStylePalette = (kind: 'bg' | 'fg') => {
      setStylePalette((current) => (current === kind ? null : kind));
    };

    useEffect(
      () => () => {
        if (styleSyncTimerRef.current !== null) {
          window.clearTimeout(styleSyncTimerRef.current);
        }
      },
      [],
    );

    const saveRef = useRef<() => void>(() => {});
    saveRef.current = () => {
      const st = useStore.getState();
      if (!st.vaultEditing || st.vaultNoteSaving) return;
      void st.saveVaultNote().catch((error: unknown) => {
        if ((error as { code?: string })?.code === 'vault_locked') {
          messageRef.current.warning('安全堡垒已锁定，请重新输入密码');
        } else {
          messageRef.current.error(error instanceof Error ? error.message : '保存失败');
        }
      });
    };

    const insertFilesRef = useRef<(files: File[]) => Promise<void>>(async () => {});
    insertFilesRef.current = async (files: File[]) => {
      const view = viewRef.current;
      if (!view) return;
      const images = files.filter(looksLikeImage);
      if (!images.length) {
        messageRef.current.warning('仅支持插入图片文件');
        return;
      }
      try {
        const prepared = [];
        for (const file of images) prepared.push(await prepareVaultImage(file));
        const live = viewRef.current;
        if (!live) return;
        const sel = live.state.selection.main;
        const docText = live.state.doc.toString();
        const used = collectVaultImageAliases(docText);
        const snippets = prepared.map((image) => {
          const alias = nextVaultImageAlias(image.alt, used);
          return `![${alias}](${image.dataUrl})(${alias})`;
        });
        const before = live.state.sliceDoc(0, sel.from);
        const after = live.state.sliceDoc(sel.to);
        const prefix = !before
          ? ''
          : before.endsWith('\n\n')
            ? ''
            : before.endsWith('\n')
              ? '\n'
              : '\n\n';
        const suffix = !after
          ? '\n'
          : after.startsWith('\n\n')
            ? ''
            : after.startsWith('\n')
              ? '\n'
              : '\n\n';
        const insert = `${prefix}${snippets.join('\n\n')}${suffix}`;
        if (docText.length + insert.length - (sel.to - sel.from) > MAX_DOC_CHARS) {
          messageRef.current.warning('文档体积过大，无法继续插入图片，请减少图片数量或压缩后再试');
          return;
        }
        live.dispatch({
          changes: { from: sel.from, to: sel.to, insert },
          selection: { anchor: sel.from + insert.length },
        });
        live.focus();
        messageRef.current.success(`已插入 ${prepared.length} 张图片（随文档一起加密保存）`);
      } catch (error) {
        messageRef.current.error(error instanceof Error ? error.message : '图片处理失败');
      }
    };

    useEffect(() => {
      const host = hostRef.current;
      if (!host) return;
      const state = EditorState.create({
        doc: useStore.getState().vaultNoteContent,
        extensions: [
          ...buildVaultBaseExtensions({
            onSave: () => saveRef.current(),
            onSearch: () => {
              const view = viewRef.current;
              return view ? openSearchPanel(view) : false;
            },
          }),
          EditorView.updateListener.of((update) => {
            if (update.docChanged) {
              clearSelectedImage();
              useStore.getState().setVaultNoteDraft(update.state.doc.toString());
            }
            const st = useStore.getState();
            const canUndo = undoDepth(update.state) > 0;
            const canRedo = redoDepth(update.state) > 0;
            if (st.vaultCanUndo !== canUndo || st.vaultCanRedo !== canRedo) {
              st.setVaultHistoryFlags(canUndo, canRedo);
            }
            if (
              update.docChanged ||
              update.selectionSet ||
              update.viewportChanged ||
              update.focusChanged
            ) {
              scheduleStyleSyncRef.current();
            }
            if (update.docChanged || update.viewportChanged) {
              window.requestAnimationFrame(() => emitViewPosRef.current());
            }
          }),
        ],
      });
      const view = new EditorView({ state, parent: host });
      viewRef.current = view;
      modeRef.current = 'live';
      useStore.getState().setVaultImageFolded(true);
      useStore.getState().setVaultHistoryFlags(false, false);

      const onPaste = (event: ClipboardEvent) => {
        const files = imageFilesFromTransfer(event.clipboardData);
        if (files.length) {
          event.preventDefault();
          event.stopPropagation();
          void insertFilesRef.current(files);
          return;
        }
        const rawPayload = event.clipboardData?.getData(VAULT_IMAGE_CLIPBOARD_MIME) ?? '';
        const payload = parseVaultImageClipboard(rawPayload);
        if (!payload || !payload.images.length) return;
        const live = viewRef.current;
        if (!live) return;
        event.preventDefault();
        event.stopPropagation();
        let snippet = payload.text;
        if (!snippet || !/^!\[[^[\]\r\n]*\]\([^()\r\n]+\)/.test(snippet)) {
          const image = payload.images[0];
          const alias = image.displayAlias || image.originalAlias || image.alt || 'image';
          const width = image.width ? `|${image.width}` : '';
          snippet = `![${image.alt || 'image'}${width}](${image.dataUrl})(${alias})`;
        }
        // 粘贴时若别名已存在，自动追加序号避免重名。
        const aliasMatch = /^!\[([^[\]\r\n]*)\]\(([^()\r\n]+)\)(?:\(([^()\r\n]*)\))?$/.exec(snippet);
        if (aliasMatch) {
          const used = collectVaultImageAliases(live.state.doc.toString());
          const currentAlias = (aliasMatch[3] ?? '').trim() || aliasMatch[1] || 'image';
          const nextAlias = nextVaultImageAlias(currentAlias, used);
          if (nextAlias !== currentAlias) {
            snippet = `![${aliasMatch[1]}](${aliasMatch[2]})(${nextAlias})`;
          }
        }
        const sel = live.state.selection.main;
        clearSelectedImage();
        live.dispatch({
          changes: { from: sel.from, to: sel.to, insert: snippet },
          selection: { anchor: sel.from + snippet.length },
        });
        live.focus();
      };
      const onDragOver = (event: DragEvent) => {
        const hasFile = Array.from(event.dataTransfer?.items ?? []).some(
          (item) => item.kind === 'file',
        );
        if (hasFile) event.preventDefault();
      };
      const onDrop = (event: DragEvent) => {
        const files = imageFilesFromTransfer(event.dataTransfer);
        if (!files.length) return;
        event.preventDefault();
        event.stopPropagation();
        void insertFilesRef.current(files);
      };
      const onImageSelect = (event: Event) => {
        const detail = (event as CustomEvent<{ from: number; to: number }>).detail;
        if (!detail) return;
        selectedImageRef.current = { from: detail.from, to: detail.to };
      };
      const onDocumentMouseDown = (event: MouseEvent) => {
        const target = event.target instanceof Element ? event.target : null;
        if (target?.closest('.vlp-image')) return;
        clearSelectedImage();
      };
      // 按下鼠标/触摸开始选择时先收起旧浮条；松开后再统一按最终选区显示样式浮条。
      const onPointerDown = (event: PointerEvent) => {
        if (event.pointerType === 'mouse' && event.button !== 0) return;
        pointerSelectingRef.current = true;
        setStyleTool(null);
        setStylePalette(null);
      };
      const onPointerUp = () => {
        if (!pointerSelectingRef.current) return;
        pointerSelectingRef.current = false;
        scheduleStyleSyncRef.current();
      };
      const onDocumentKeyDown = (event: KeyboardEvent) => {
        if (event.key !== 'Delete' && event.key !== 'Backspace') return;
        const selected = selectedImageRef.current;
        if (!selected || modeRef.current !== 'live') return;
        if (event.metaKey || event.ctrlKey || event.altKey) return;
        const active = document.activeElement;
        if (active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement) return;
        const live = viewRef.current;
        if (!live) return;
        const docLen = live.state.doc.length;
        const from = Math.max(0, Math.min(selected.from, docLen));
        const to = Math.max(from, Math.min(selected.to, docLen));
        if (from >= to) {
          clearSelectedImage();
          return;
        }
        event.preventDefault();
        event.stopPropagation();
        clearSelectedImage(false);
        live.dispatch({
          changes: { from, to, insert: '' },
          selection: { anchor: from },
          scrollIntoView: true,
        });
        live.focus();
      };
      const onDocumentCopy = (event: ClipboardEvent) => {
        const selected = selectedImageRef.current;
        if (!selected || event.defaultPrevented) return;
        const active = document.activeElement;
        if (active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement) {
          return;
        }
        const live = viewRef.current;
        if (!live) return;
        const snippet = live.state.sliceDoc(selected.from, selected.to);
        const payload = imageClipboardFromSnippet(snippet);
        if (!payload) return;
        event.preventDefault();
        event.stopPropagation();
        event.clipboardData?.setData('text/plain', snippet);
        event.clipboardData?.setData(VAULT_IMAGE_CLIPBOARD_MIME, JSON.stringify(payload));
        rememberVaultImageClipboard(cloneVaultImageClipboard(payload));
      };
      host.addEventListener('paste', onPaste, true);
      host.addEventListener('dragover', onDragOver, true);
      host.addEventListener('drop', onDrop, true);
      host.addEventListener(VAULT_IMAGE_SELECT_EVENT, onImageSelect);
      view.dom.addEventListener('pointerdown', onPointerDown);
      window.addEventListener('pointerup', onPointerUp);
      window.addEventListener('pointercancel', onPointerUp);
      window.addEventListener('blur', onPointerUp);
      document.addEventListener('mousedown', onDocumentMouseDown, true);
      document.addEventListener('keydown', onDocumentKeyDown, true);
      // 捕获阶段先于 CodeMirror 自身的内容区 copy 处理，避免选中的图片被当成普通文本选区复制。
      document.addEventListener('copy', onDocumentCopy, true);
      const onScroll = () => {
        scheduleStyleSyncRef.current();
        emitViewPosRef.current();
      };
      view.scrollDOM.addEventListener('scroll', onScroll, { passive: true });
      window.addEventListener('resize', onScroll);
      setStyleTool(null);
      setStylePalette(null);
      view.focus();

      return () => {
        host.removeEventListener('paste', onPaste, true);
        host.removeEventListener('dragover', onDragOver, true);
        host.removeEventListener('drop', onDrop, true);
        host.removeEventListener(VAULT_IMAGE_SELECT_EVENT, onImageSelect);
        view.dom.removeEventListener('pointerdown', onPointerDown);
        window.removeEventListener('pointerup', onPointerUp);
        window.removeEventListener('pointercancel', onPointerUp);
        window.removeEventListener('blur', onPointerUp);
        document.removeEventListener('mousedown', onDocumentMouseDown, true);
        document.removeEventListener('keydown', onDocumentKeyDown, true);
        document.removeEventListener('copy', onDocumentCopy, true);
        view.scrollDOM.removeEventListener('scroll', onScroll);
        window.removeEventListener('resize', onScroll);
        clearSelectedImage(false);
        viewRestoreCancelRef.current?.(false);
        view.destroy();
        if (viewRef.current === view) viewRef.current = null;
      };
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [noteId]);

    useImperativeHandle(
      ref,
      () => ({
        undo: () => {
          const view = viewRef.current;
          if (view) {
            undo(view);
            view.focus();
          }
        },
        redo: () => {
          const view = viewRef.current;
          if (view) {
            redo(view);
            view.focus();
          }
        },
        toggleMode: () => {
          const view = viewRef.current;
          if (!view) return;
          // 切换前记录视口顶部行：源码行（超长 base64 折行）与图片卡片高度相差极大，
          // 切换后若沿用旧 scrollTop，会先看残留源码/空白，再跳到错误位置。
          const anchorLine =
            view.state.doc.lineAt(
              view.lineBlockAtHeight(view.scrollDOM.scrollTop + 18).from,
            ).number - 1;
          const next: EditorMode = modeRef.current === 'live' ? 'source' : 'live';
          modeRef.current = next;
          clearSelectedImage();
          const effects: Array<StateEffect<unknown>> = [
            livePreviewCompartment.reconfigure(
              next === 'live' ? livePreviewExt : sourceModeExt,
            ),
          ];
          // 源码视图折叠的图片源码在切回编辑视图前展开，避免隐藏图片卡片。
          if (next === 'live') {
            for (const range of foldedImageFoldRanges(view.state)) {
              effects.push(unfoldEffect.of(range));
            }
          }
          view.dispatch({ effects });
          // 本轮测量结束后立即按锚点行对齐，消除切换瞬间的旧高度脏帧；
          // 图片卡片异步解码导致的后续高度变化由校准窗口继续收敛。
          view.requestMeasure({
            read: (live) => {
              const lineNo = Math.max(1, Math.min(anchorLine + 1, live.state.doc.lines));
              return Math.max(0, live.lineBlockAt(live.state.doc.line(lineNo).from).top - 18);
            },
            write: (top, live) => {
              const max = Math.max(0, live.scrollDOM.scrollHeight - live.scrollDOM.clientHeight);
              live.scrollDOM.scrollTop = Math.min(max, Math.max(0, top));
            },
          });
          startViewRestoreStabilize(anchorLine);
          useStore.getState().setVaultImageFolded(next === 'live');
          view.focus();
          scheduleStyleSyncRef.current();
        },
        openSearch: () => {
          const view = viewRef.current;
          if (view) openSearchPanel(view);
        },
        pickImages: () => fileRef.current?.click(),
        focus: () => viewRef.current?.focus(),
        getDoc: () => viewRef.current?.state.doc.toString() ?? '',
        jumpToLine: (line, options = {}) => {
          const view = viewRef.current;
          if (!view) return;
          stopViewRestore(false);
          const lineNumber = Math.max(1, Math.min(line + 1, view.state.doc.lines));
          const targetLine = view.state.doc.line(lineNumber);
          const effects: Array<StateEffect<unknown>> = [];
          const seen = new Set<string>();
          foldedRanges(view.state).between(0, view.state.doc.length, (from, to) => {
            const key = `${from}-${to}`;
            if (seen.has(key)) return;
            seen.add(key);
            if (from < targetLine.to && to > targetLine.from) {
              effects.push(unfoldEffect.of({ from, to }));
            }
          });
          view.dispatch({
            effects,
            selection: { anchor: targetLine.from },
          });
          const instant = options.smooth === false;
          // 与阅读视图目录定位一致：目标行距容器顶部 18px。
          const top = Math.max(0, view.lineBlockAt(targetLine.from).top - 18);
          view.scrollDOM.scrollTo({
            top,
            behavior: instant ? 'auto' : 'smooth',
          });
          if (instant) {
            // 刚挂载首帧行高与图片卡片可能尚未测量完，等 CodeMirror 本轮测量结束后按真实布局再对齐。
            view.requestMeasure({
              read: (live) => {
                const ln = Math.max(1, Math.min(line + 1, live.state.doc.lines));
                const pos = live.state.doc.line(ln).from;
                return Math.max(0, live.lineBlockAt(pos).top - 18);
              },
              write: (nextTop, live) => {
                live.scrollDOM.scrollTo({ top: nextTop, behavior: 'auto' });
              },
            });
            // 图片卡片加载/解码会晚于首帧测量，后续几帧继续按目标标题行对齐；用户一操作立即交还控制权。
            startViewRestoreStabilize(Math.max(0, lineNumber - 1));
          }
          if (options.focus !== false) view.focus();
        },
        scrollToRatio: (ratio) => {
          const view = viewRef.current;
          if (!view) return;
          stopViewRestore(false);
          const apply = () => {
            const live = viewRef.current;
            if (!live) return;
            const max = Math.max(0, live.scrollDOM.scrollHeight - live.scrollDOM.clientHeight);
            live.scrollDOM.scrollTop = Math.min(max, Math.max(0, ratio * max));
          };
          apply();
          view.requestMeasure({
            read: (live) =>
              Math.max(0, live.scrollDOM.scrollHeight - live.scrollDOM.clientHeight),
            write: (max, live) => {
              live.scrollDOM.scrollTop = Math.min(max, Math.max(0, ratio * max));
            },
          });
        },
        replaceDoc: (next, options = {}) => {
          const view = viewRef.current;
          if (!view) return;
          stopViewRestore(false);
          const current = view.state.doc.toString();
          if (current === next) return;
          let selection: { anchor: number } | undefined;
          if (options.caretLine !== undefined) {
            const lines = next.split('\n');
            const clamped = Math.max(0, Math.min(options.caretLine, lines.length - 1));
            const anchor = lines
              .slice(0, clamped)
              .reduce((sum, text) => sum + text.length + 1, 0);
            selection = { anchor };
          }
          const effects: Array<StateEffect<unknown>> = [];
          if (selection) {
            foldedRanges(view.state).between(0, view.state.doc.length, (from, to) => {
              if (from <= selection!.anchor && to >= selection!.anchor) {
                effects.push(unfoldEffect.of({ from, to }));
              }
            });
          }
          view.dispatch({
            changes: diffTextChange(current, next),
            ...(selection ? { selection } : {}),
            ...(effects.length ? { effects } : {}),
            scrollIntoView: !!selection,
          });
          if (options.focus !== false) view.focus();
        },
        captureViewPos: () => {
          const view = viewRef.current;
          if (!view) return null;
          const max = Math.max(0, view.scrollDOM.scrollHeight - view.scrollDOM.clientHeight);
          const ratio = max ? view.scrollDOM.scrollTop / max : 0;
          const doc = view.state.doc.toString();
          const split = splitMarkdownOutline(doc);
          const indexes = outlineDisplayIndexes(split);
          const restoringLine =
            restoringRef.current && restoreLineRef.current !== null
              ? restoreLineRef.current + 1
              : null;
          const topLine =
            restoringLine ??
            view.state.doc.lineAt(
              view.lineBlockAtHeight(view.scrollDOM.scrollTop + 18).from,
            ).number;
          let matched: number | undefined;
          for (const i of indexes) {
            if (split.sections[i].startLine <= topLine - 1) matched = i;
            else break;
          }
          const section = matched !== undefined ? split.sections[matched] : null;
          const sectionPos = matched !== undefined ? indexes.indexOf(matched) : -1;
          return {
            ratio,
            sectionPos: sectionPos >= 0 ? sectionPos : null,
            headingText: section?.title ?? null,
            headingLevel: section?.level ?? null,
          };
        },
      }),
      [],
    );

    return (
      <div className="vault-editor-wrap vault-cm-wrap">
        <input
          ref={fileRef}
          type="file"
          accept="image/*"
          multiple
          hidden
          onChange={(event) => {
            const files = Array.from(event.target.files ?? []);
            event.target.value = '';
            void insertFilesRef.current(files);
          }}
        />
        <div ref={bodyRef} className="vault-editor-body vault-cm-body">
          <div ref={hostRef} className="vault-cm-host" />
          {styleTool ? (
            <div
              className={`vault-style-tool${styleTool.below ? ' is-below' : ''}`}
              style={{ left: styleTool.left, top: styleTool.top }}
              role="toolbar"
              aria-label="文字样式"
              onMouseDown={(event) => event.preventDefault()}
            >
              <button
                type="button"
                className="vault-style-btn"
                disabled={styleTool.disabled}
                onClick={() => applyStyleOp({ type: 'highlight' })}
              >
                <span className="vault-style-eq">==</span>
                <span>高亮</span>
              </button>
              <button
                type="button"
                className="vault-style-btn"
                disabled={styleTool.disabled}
                aria-expanded={stylePalette === 'bg'}
                onClick={() => toggleStylePalette('bg')}
              >
                <span
                  className="vault-style-dot"
                  style={{ background: styleTool.activeBg ?? '#ffe58f' }}
                />
                <span>底色</span>
              </button>
              {stylePalette === 'bg' ? (
                <div className="vault-style-palette" role="group" aria-label="底色">
                  {HIGHLIGHT_BG_COLORS.map((color) => (
                    <button
                      key={color.value}
                      type="button"
                      className={`vault-style-swatch${
                        styleTool.activeBg === color.value ? ' is-current' : ''
                      }`}
                      style={{ background: color.value }}
                      title={color.name}
                      aria-label={color.name}
                      disabled={styleTool.disabled}
                      onClick={() => applyStyleOp({ type: 'bg', color: color.value })}
                    />
                  ))}
                </div>
              ) : null}
              <button
                type="button"
                className="vault-style-btn"
                disabled={styleTool.disabled}
                aria-expanded={stylePalette === 'fg'}
                onClick={() => toggleStylePalette('fg')}
              >
                <span
                  className="vault-style-a"
                  style={styleTool.activeFg ? { color: styleTool.activeFg } : undefined}
                >
                  A
                </span>
                <span>字色</span>
              </button>
              {stylePalette === 'fg' ? (
                <div className="vault-style-palette" role="group" aria-label="字色">
                  {HIGHLIGHT_FG_COLORS.map((color) => (
                    <button
                      key={color.value}
                      type="button"
                      className={`vault-style-swatch${
                        styleTool.activeFg === color.value ? ' is-current' : ''
                      }`}
                      style={{ background: color.value }}
                      title={color.name}
                      aria-label={color.name}
                      disabled={styleTool.disabled}
                      onClick={() => applyStyleOp({ type: 'fg', color: color.value })}
                    />
                  ))}
                </div>
              ) : null}
              <span className="vault-style-sep" />
              <button
                type="button"
                className="vault-style-btn is-quiet"
                disabled={!styleTool.canClear}
                onClick={() => applyStyleOp({ type: 'clear' })}
              >
                清除
              </button>
            </div>
          ) : null}
        </div>
      </div>
    );
  },
);
