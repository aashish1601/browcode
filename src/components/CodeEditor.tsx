"use client";

import { useEffect, useRef, useCallback } from "react";
import { EditorState } from "@codemirror/state";
import { EditorView, keymap, lineNumbers, highlightActiveLine, highlightActiveLineGutter } from "@codemirror/view";
import { defaultKeymap, indentWithTab, history, historyKeymap } from "@codemirror/commands";
import { python } from "@codemirror/lang-python";
import { javascript } from "@codemirror/lang-javascript";
import { sql } from "@codemirror/lang-sql";
import { autocompletion } from "@codemirror/autocomplete";
import { syntaxHighlighting, defaultHighlightStyle, bracketMatching, foldGutter, indentOnInput } from "@codemirror/language";
import { oneDark } from "@codemirror/theme-one-dark";

interface CodeEditorProps {
  initialCode?: string;
  language?: "python" | "javascript" | "sql";
  onChange?: (code: string) => void;
  onRun?: (code: string) => void;
  readOnly?: boolean;
}

const langExtensions = {
  python: () => python(),
  javascript: () => javascript(),
  sql: () => sql(),
};

export default function CodeEditor({
  initialCode = "",
  language = "python",
  onChange,
  onRun,
  readOnly = false,
}: CodeEditorProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const onChangeRef = useRef(onChange);
  const onRunRef = useRef(onRun);

  onChangeRef.current = onChange;
  onRunRef.current = onRun;

  const getCode = useCallback(() => {
    return viewRef.current?.state.doc.toString() || "";
  }, []);

  useEffect(() => {
    if (!containerRef.current) return;

    const runKeymap = keymap.of([
      {
        key: "Shift-Enter",
        run: () => {
          const code = getCode();
          onRunRef.current?.(code);
          return true;
        },
      },
      {
        key: "Mod-Enter",
        run: () => {
          const code = getCode();
          onRunRef.current?.(code);
          return true;
        },
      },
    ]);

    const updateListener = EditorView.updateListener.of((update) => {
      if (update.docChanged) {
        onChangeRef.current?.(update.state.doc.toString());
      }
    });

    const state = EditorState.create({
      doc: initialCode,
      extensions: [
        lineNumbers(),
        highlightActiveLine(),
        highlightActiveLineGutter(),
        history(),
        foldGutter(),
        indentOnInput(),
        bracketMatching(),
        autocompletion(),
        syntaxHighlighting(defaultHighlightStyle, { fallback: true }),
        oneDark,
        langExtensions[language](),
        keymap.of([...defaultKeymap, ...historyKeymap, indentWithTab]),
        runKeymap,
        updateListener,
        EditorView.editable.of(!readOnly),
        EditorView.theme({
          "&": {
            height: "100%",
            fontSize: "14px",
          },
          ".cm-scroller": {
            fontFamily: "var(--font-geist-mono), 'Fira Code', 'JetBrains Mono', monospace",
            overflow: "auto",
          },
          ".cm-content": {
            padding: "12px 0",
          },
          ".cm-gutters": {
            backgroundColor: "#1e1e2e",
            borderRight: "1px solid #313244",
          },
          ".cm-activeLineGutter": {
            backgroundColor: "#313244",
          },
        }),
      ],
    });

    const view = new EditorView({
      state,
      parent: containerRef.current,
    });

    viewRef.current = view;

    return () => {
      view.destroy();
      viewRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [language]);

  return (
    <div
      ref={containerRef}
      className="h-full w-full overflow-hidden rounded-b-lg border border-[#313244] bg-[#1e1e2e]"
    />
  );
}
