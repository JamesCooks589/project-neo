import { useEffect, useRef } from 'react';
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands';
import { json } from '@codemirror/lang-json';
import { bracketMatching, syntaxHighlighting } from '@codemirror/language';
import { Annotation, EditorState } from '@codemirror/state';
import { EditorView, keymap, placeholder } from '@codemirror/view';
import { classHighlighter } from '@lezer/highlight';

/** Marks text replaced from outside, which is not reported as a change. */
const external = Annotation.define<boolean>();

/**
 * A CodeMirror editor for JSON or plain text. The text is owned by the
 * editor; a different value from outside, such as after undo, replaces it.
 * Colours come from the app's CSS variables (see .cm-* in styles.css).
 */
export function CodeEditor({
  label,
  value,
  onChange,
  language = 'json',
  readOnly = false,
  invalid = false,
  placeholderText,
  testId,
}: {
  label: string;
  value: string;
  onChange?(text: string): void;
  language?: 'json' | 'text';
  readOnly?: boolean;
  invalid?: boolean;
  placeholderText?: string;
  testId?: string;
}) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | undefined>(undefined);
  const changed = useRef(onChange);
  changed.current = onChange;

  useEffect(() => {
    const editor = new EditorView({
      parent: host.current!,
      state: EditorState.create({
        doc: value,
        extensions: [
          history(),
          keymap.of([...defaultKeymap, ...historyKeymap]),
          bracketMatching(),
          syntaxHighlighting(classHighlighter),
          EditorView.lineWrapping,
          ...(language === 'json' ? [json()] : []),
          ...(placeholderText === undefined
            ? []
            : [placeholder(placeholderText)]),
          EditorState.readOnly.of(readOnly),
          EditorView.editable.of(!readOnly),
          EditorView.contentAttributes.of({
            'aria-label': label,
            ...(readOnly ? { 'aria-readonly': 'true' } : {}),
          }),
          EditorView.updateListener.of((update) => {
            const fromOutside = update.transactions.some(
              (transaction) => transaction.annotation(external) === true,
            );
            if (update.docChanged && !fromOutside)
              changed.current?.(update.state.doc.toString());
          }),
        ],
      }),
    });
    view.current = editor;
    return () => {
      editor.destroy();
      view.current = undefined;
    };
    // Recreated only when its configuration changes; the text follows value
    // through the effect below.
  }, [label, language, readOnly, placeholderText]);

  useEffect(() => {
    const editor = view.current;
    if (editor === undefined) return;
    const current = editor.state.doc.toString();
    if (current !== value)
      editor.dispatch({
        changes: { from: 0, to: current.length, insert: value },
        annotations: external.of(true),
      });
  }, [value]);

  return (
    <div
      ref={host}
      className={'code-editor' + (invalid ? ' is-invalid' : '')}
      data-testid={testId}
    />
  );
}
