import { useState, useRef, useEffect } from "react";
import Editor, { useMonaco } from "@monaco-editor/react";

interface CodeEditorProps {
  prompt: string;
  language: string;
  onSubmit: (code: string, language: string) => void;
  onCancel: () => void;
  defaultCode?: string;
}

export function CodeEditor({
  prompt,
  language,
  onSubmit,
  onCancel,
  defaultCode = "",
}: CodeEditorProps) {
  const [code, setCode] = useState(defaultCode);
  const monaco = useMonaco();

  useEffect(() => {
    if (monaco) {
      monaco.editor.defineTheme("sketchtect-dark", {
        base: "vs-dark",
        inherit: true,
        rules: [],
        colors: {
          "editor.background": "#151b21",
          "editor.lineHighlightBackground": "#1c242c",
          "editorLineNumber.foreground": "#56636e",
          "editorIndentGuide.background": "#263039",
          "editor.selectionBackground": "#2f4a5e",
        },
      });
      monaco.editor.setTheme("sketchtect-dark");
    }
  }, [monaco]);

  const handleSubmit = () => {
    if (code.trim()) {
      onSubmit(code, language);
    }
  };

  return (
    <div className="code-editor-overlay">
      <div className="code-editor-panel">
        <div className="code-editor-header">
          <div className="code-editor-brand">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <polyline points="16 18 22 12 16 6" />
              <polyline points="8 6 2 12 8 18" />
            </svg>
            LLD Challenge
          </div>
          <div className="code-editor-actions">
            <button className="secondary-button small" onClick={onCancel}>
              Cancel
            </button>
            <button className="primary-button small" onClick={handleSubmit}>
              Submit code
            </button>
          </div>
        </div>
        
        <div className="code-editor-prompt">
          <div className="prompt-label">Interviewer request:</div>
          <div className="prompt-text">{prompt}</div>
        </div>
        
        <div className="code-editor-workspace">
          <Editor
            height="100%"
            language={language.toLowerCase()}
            theme="sketchtect-dark"
            value={code}
            onChange={(val) => setCode(val ?? "")}
            options={{
              minimap: { enabled: false },
              fontSize: 13,
              fontFamily: "'JetBrains Mono', monospace",
              padding: { top: 16 },
              scrollBeyondLastLine: false,
              wordWrap: "on",
              renderLineHighlight: "all",
            }}
          />
        </div>
      </div>
    </div>
  );
}
