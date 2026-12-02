import { useEffect, useRef, type MutableRefObject } from 'react';
import { EditorState } from '@codemirror/state';
import { EditorView, keymap, placeholder as cmPlaceholder } from '@codemirror/view';
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands';
import { markdown } from '@codemirror/lang-markdown';

/** 在光标/选区处插入文本；传 pos 则按拖放落点插入 */
export type MarkdownInsert = (text: string, pos?: number) => void;

/** CodeMirror 6 Markdown 编辑器，value 受控，onChange 防抖由调用方处理 */
export function MarkdownEditor({
  value,
  onChange,
  onDropImage,
  insertRef,
}: {
  value: string;
  onChange: (v: string) => void;
  onDropImage?: (base64: string, pos?: number) => void;
  insertRef?: MutableRefObject<MarkdownInsert | null>;
}) {
  const host = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const onChangeRef = useRef(onChange);
  const onDropRef = useRef(onDropImage);
  const insertRefRef = useRef(insertRef);
  onChangeRef.current = onChange;
  onDropRef.current = onDropImage;
  insertRefRef.current = insertRef;

  useEffect(() => {
    if (!host.current) return;
    const updateListener = EditorView.updateListener.of((update) => {
      if (update.docChanged) onChangeRef.current(update.state.doc.toString());
    });
    const dropHandler = EditorView.domEventHandlers({
      drop: (event: DragEvent) => {
        const file = event.dataTransfer?.files?.[0];
        if (file?.type.startsWith('image/') && onDropRef.current) {
          event.preventDefault();
          // 拖到正文哪一行就插到哪一行；落在编辑器外时退回当前光标
          const view = viewRef.current;
          const pos = view?.posAtCoords({ x: event.clientX, y: event.clientY }) ?? undefined;
          const reader = new FileReader();
          reader.onload = () => onDropRef.current?.(reader.result as string, pos);
          reader.readAsDataURL(file);
          return true;
        }
        return false;
      },
    });
    const state = EditorState.create({
      doc: value,
      extensions: [
        history(),
        keymap.of([...defaultKeymap, ...historyKeymap]),
        markdown(),
        cmPlaceholder('在这里写需求文档，也可以把截图拖进来…'),
        EditorView.lineWrapping,
        updateListener,
        dropHandler,
        EditorView.theme({
          '&': { fontSize: '14px', height: '100%' },
          '.cm-scroller': { fontFamily: 'var(--font-sans)', lineHeight: '20px' },
          '.cm-content': { padding: '16px', caretColor: 'var(--text)' },
          '.cm-focused': { outline: 'none' },
        }),
      ],
    });
    const view = new EditorView({ state, parent: host.current });
    viewRef.current = view;
    // 用编辑器事务插入，父组件别自己拼字符串：拼到末尾会把光标也顶到末尾
    const insertAt: MarkdownInsert = (text, pos) => {
      const sel = view.state.selection.main;
      const from = pos ?? sel.from;
      const to = pos == null ? sel.to : from;
      view.dispatch({
        changes: { from, to, insert: text },
        selection: { anchor: from + text.length },
      });
      view.focus();
    };
    if (insertRefRef.current) insertRefRef.current.current = insertAt;
    return () => {
      if (insertRefRef.current) insertRefRef.current.current = null;
      view.destroy();
      viewRef.current = null;
    };
    // 编辑器只在挂载时创建，外部 value 变化通过下方 effect 同步
  }, []);

  useEffect(() => {
    const view = viewRef.current;
    if (view && value !== view.state.doc.toString()) {
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: value } });
    }
  }, [value]);

  return <div ref={host} style={{ height: '100%', overflow: 'auto' }} data-testid="markdown-editor" />;
}
