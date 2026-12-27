import { useEffect, useRef } from 'react';
import { App } from 'antd';
import { EditorState, Prec, type Extension, type StateEffect } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { unfoldEffect } from '@codemirror/language';
import { redo, redoDepth, undo, undoDepth } from '@codemirror/commands';
import { useStore, type MarkdownTab } from '../store';
import {
  buildVaultBaseExtensions,
  livePreviewCompartment,
  livePreviewExt,
  openSearchPanel,
  sourceModeExt,
} from '../lib/vaultCm/extensions';
import { foldedImageFoldRanges } from '../lib/vaultCm/folding';

type EditorMode = 'live' | 'source';

interface CachedEditor {
  view: EditorView;
  mode: EditorMode;
  scrollTop: number;
  onScroll: () => void;
}

function errorText(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

/**
 * 外部 Markdown 文档的 CodeMirror 编辑器：
 * 复用安全堡垒的 Markdown 解析、围栏代码着色、Live Preview 与源码视图；
 * 每个页签保留独立 EditorView（撤销栈、光标与滚动位置），切换页签 / 视图时不销毁。
 */
interface Props {
  /** 目录点击：跳转到指定行（0 起）。tick 变化即触发。 */
  jumpRequest?: { line: number; tick: number } | null;
  /** 编辑视图滚动时回调视口顶部所在行（0 起），供目录高亮当前章节。 */
  onActiveLineChange?: (line: number) => void;
}

function topVisibleLine(view: EditorView): number {
  return view.state.doc.lineAt(view.lineBlockAtHeight(view.scrollDOM.scrollTop + 18).from).number - 1;
}

export default function MarkdownCmEditor({ jumpRequest, onActiveLineChange }: Props) {
  const stageRef = useRef<HTMLDivElement>(null);
  const cacheRef = useRef<Map<string, CachedEditor>>(new Map());
  const attachedRef = useRef<CachedEditor | null>(null);
  const { message } = App.useApp();
  const messageRef = useRef(message);
  messageRef.current = message;
  const activeLineRef = useRef(onActiveLineChange);
  activeLineRef.current = onActiveLineChange;
  const jumpRef = useRef(jumpRequest);
  jumpRef.current = jumpRequest;
  const jumpTick = jumpRequest?.tick ?? 0;

  const activeId = useStore((state) => state.markdownActiveId);
  const activeTab = useStore(
    (state) => state.markdownTabs.find((tab) => tab.id === state.markdownActiveId) ?? null,
  );
  const activeEditing = activeTab?.editing === true;
  const activeSource = activeTab?.source === true;
  const liveTabsKey = useStore((state) =>
    state.markdownTabs.map((tab) => `${tab.id}:${tab.editing ? 1 : 0}`).join('|'),
  );
  const undoTick = useStore((state) => state.markdownUndoTick);
  const redoTick = useStore((state) => state.markdownRedoTick);

  const saveRef = useRef<(tabId: string) => void>(() => {});
  saveRef.current = (tabId: string) => {
    const store = useStore.getState();
    if (store.markdownSaving) return;
    void store
      .saveMarkdownTab(tabId)
      .then((saved) => {
        if (saved) messageRef.current.success('已保存');
      })
      .catch((error: unknown) => {
        messageRef.current.error(errorText(error, '保存失败'));
      });
  };

  const saveAsRef = useRef<(tabId: string) => void>(() => {});
  saveAsRef.current = (tabId: string) => {
    const store = useStore.getState();
    if (store.markdownSaving) return;
    void store
      .saveMarkdownTab(tabId, { asNew: true })
      .then((saved) => {
        if (saved) messageRef.current.success('已另存为新的 Markdown 文件');
      })
      .catch((error: unknown) => {
        messageRef.current.error(errorText(error, '另存为失败'));
      });
  };

  const createEntry = (tab: MarkdownTab): CachedEditor => {
    let createdView: EditorView | null = null;
    const state = EditorState.create({
      doc: tab.content,
      extensions: [
        // CodeMirror 的字符键绑定会把 Shift 折叠掉（Mod-s 同时命中另存为），
        // 这里用最高优先级的 DOM 事件处理器显式区分保存与另存为。
        Prec.highest(
          EditorView.domEventHandlers({
            keydown(event) {
              if (!(event.ctrlKey || event.metaKey) || event.altKey) return false;
              if (event.key.toLowerCase() !== 's') return false;
              event.preventDefault();
              if (event.shiftKey) saveAsRef.current(tab.id);
              else saveRef.current(tab.id);
              return true;
            },
          }),
        ),
        ...buildVaultBaseExtensions({
          placeholder: '在这里编辑 Markdown 内容',
          onSave: () => saveRef.current(tab.id),
          onSearch: () => (createdView ? openSearchPanel(createdView) : false),
        }),
        EditorView.updateListener.of((update) => {
          const store = useStore.getState();
          if (update.docChanged) {
            store.setMarkdownTabContent(tab.id, update.state.doc.toString());
          }
          if (store.markdownActiveId === tab.id) {
            store.setMarkdownHistoryFlags(
              undoDepth(update.state) > 0,
              redoDepth(update.state) > 0,
            );
          }
        }),
      ] as Extension[],
    });
    const view = new EditorView({ state });
    createdView = view;
    const entry: CachedEditor = {
      view,
      mode: 'live',
      scrollTop: 0,
      onScroll: () => {},
    };
    entry.onScroll = () => {
      if (!view.dom.isConnected) return;
      entry.scrollTop = view.scrollDOM.scrollTop;
      if (useStore.getState().markdownActiveId === tab.id) {
        activeLineRef.current?.(topVisibleLine(view));
      }
    };
    view.scrollDOM.addEventListener('scroll', entry.onScroll, { passive: true });
    if (tab.source) {
      view.dispatch({ effects: livePreviewCompartment.reconfigure(sourceModeExt) });
      entry.mode = 'source';
    }
    cacheRef.current.set(tab.id, entry);
    return entry;
  };

  const destroyEntry = (entry: CachedEditor) => {
    if (entry.view.dom.isConnected) {
      entry.scrollTop = entry.view.scrollDOM.scrollTop;
    }
    entry.view.dom.remove();
    entry.view.scrollDOM.removeEventListener('scroll', entry.onScroll);
    entry.view.destroy();
  };

  const detachEntry = (entry: CachedEditor) => {
    if (entry.view.dom.isConnected) {
      entry.scrollTop = entry.view.scrollDOM.scrollTop;
    }
    entry.view.dom.remove();
  };

  // 切换页签 / 进入或退出编辑：销毁已关闭或已结束编辑的页签编辑器，挂载当前页签的编辑器。
  useEffect(() => {
    const stage = stageRef.current;
    const store = useStore.getState();

    // 1. 页签被关闭，或撤销/保存后退出编辑态：销毁对应编辑器。
    for (const [tabId, entry] of [...cacheRef.current.entries()]) {
      const tab = store.markdownTabs.find((item) => item.id === tabId);
      if (!tab || !tab.editing) {
        if (attachedRef.current === entry) {
          detachEntry(entry);
          attachedRef.current = null;
        }
        destroyEntry(entry);
        cacheRef.current.delete(tabId);
      }
    }

    // 2. 当前页签处于编辑态：挂上它的编辑器并恢复滚动位置。
    const current = store.markdownTabs.find((tab) => tab.id === activeId) ?? null;
    if (current && current.editing && stage) {
      const entry = cacheRef.current.get(current.id) ?? createEntry(current);
      if (attachedRef.current !== entry) {
        if (attachedRef.current) detachEntry(attachedRef.current);
        stage.replaceChildren(entry.view.dom);
        attachedRef.current = entry;
        entry.view.requestMeasure();
        window.requestAnimationFrame(() => {
          if (stage.contains(entry.view.dom)) {
            entry.view.scrollDOM.scrollTop = entry.scrollTop;
            entry.view.focus();
            window.requestAnimationFrame(() => {
              if (entry.view.dom.isConnected) {
                entry.view.scrollDOM.scrollTop = entry.scrollTop;
              }
            });
          }
        });
      }
      store.setMarkdownHistoryFlags(
        undoDepth(entry.view.state) > 0,
        redoDepth(entry.view.state) > 0,
      );
      activeLineRef.current?.(topVisibleLine(entry.view));
    } else if (attachedRef.current) {
      detachEntry(attachedRef.current);
      attachedRef.current = null;
      store.setMarkdownHistoryFlags(false, false);
    }
  }, [activeId, activeEditing, liveTabsKey]);

  // 源码视图 / 编辑视图切换：与安全堡垒相同的 Compartment 重配置，并保持视口锚点行。
  useEffect(() => {
    if (!activeId || !activeEditing) return;
    const store = useStore.getState();
    const tab = store.markdownTabs.find((item) => item.id === activeId);
    const entry = cacheRef.current.get(activeId);
    if (!tab || !entry) return;
    const nextMode: EditorMode = tab.source ? 'source' : 'live';
    if (entry.mode === nextMode) return;
    const view = entry.view;
    const anchorLine =
      view.state.doc.lineAt(view.lineBlockAtHeight(view.scrollDOM.scrollTop + 18).from).number - 1;
    const effects: Array<StateEffect<unknown>> = [
      livePreviewCompartment.reconfigure(nextMode === 'live' ? livePreviewExt : sourceModeExt),
    ];
    if (nextMode === 'live') {
      for (const range of foldedImageFoldRanges(view.state)) {
        effects.push(unfoldEffect.of(range));
      }
    }
    view.dispatch({ effects });
    entry.mode = nextMode;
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
    entry.scrollTop = view.scrollDOM.scrollTop;
    view.focus();
  }, [activeId, activeEditing, activeSource]);

  // 目录点击：把光标投到目标标题行并滚到视口上方。
  useEffect(() => {
    if (!jumpRequest) return;
    const store = useStore.getState();
    const id = store.markdownActiveId;
    const entry = id ? cacheRef.current.get(id) : null;
    if (!entry) return;
    const view = entry.view;
    const lineNo = Math.max(1, Math.min(jumpRequest.line + 1, view.state.doc.lines));
    const line = view.state.doc.line(lineNo);
    view.dispatch({
      selection: { anchor: line.from },
      effects: EditorView.scrollIntoView(line.from, { y: 'start', yMargin: 16 }),
    });
    view.focus();
    activeLineRef.current?.(jumpRequest.line);
    // 只响应点击产生的 tick，避免回调 / 父组件重渲染重复触发。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [jumpTick]);

  // 顶栏撤销 / 恢复按钮。
  useEffect(() => {
    if (!undoTick) return;
    const store = useStore.getState();
    const id = store.markdownActiveId;
    const entry = id ? cacheRef.current.get(id) : null;
    if (!entry || !entry.view.dom.isConnected) return;
    undo(entry.view);
    entry.view.focus();
    store.setMarkdownHistoryFlags(
      undoDepth(entry.view.state) > 0,
      redoDepth(entry.view.state) > 0,
    );
  }, [undoTick]);

  useEffect(() => {
    if (!redoTick) return;
    const store = useStore.getState();
    const id = store.markdownActiveId;
    const entry = id ? cacheRef.current.get(id) : null;
    if (!entry || !entry.view.dom.isConnected) return;
    redo(entry.view);
    entry.view.focus();
    store.setMarkdownHistoryFlags(
      undoDepth(entry.view.state) > 0,
      redoDepth(entry.view.state) > 0,
    );
  }, [redoTick]);

  // 组件卸载（离开 Markdown 视图）：释放所有缓存的编辑器实例；会话内容仍在 store 中。
  useEffect(
    () => () => {
      for (const entry of cacheRef.current.values()) {
        destroyEntry(entry);
      }
      cacheRef.current.clear();
      attachedRef.current = null;
    },
    [],
  );

  return <div ref={stageRef} className="md-cm-stage vault-cm-host" />;
}
