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
      monaco.editor.defineTheme("sketchtect-light", {
        base: "vs",
        inherit: true,
        rules: [],
        colors: {
          "editor.background": "#faf9f6",
          "editor.lineHighlightBackground": "#efede7",
          "editorLineNumber.foreground": "#878c87",
          "editorIndentGuide.background": "#dddad0",
          "editor.selectionBackground": "#cfe0de",
        },
      });
      monaco.editor.setTheme("sketchtect-light");
    }
  }, [monaco]);

  const handleSubmit = () => {
    if (code.trim()) {
      onSubmit(code, language);
    }
  };

  return (
    <div className="code-editor-overlay">
      <div className="code-editor-modal">
        <div className="code-editor-header">
          <div>
            <h3>LLD Code Challenge</h3>
            <p>{prompt}</p>
          </div>
          <div className="footer-actions">
            <button type="button" className="btn-secondary-sm" onClick={onCancel}>
              Cancel
            </button>
            <button type="button" className="btn-primary" onClick={handleSubmit}>
              Submit code
            </button>
          </div>
        </div>

        <div className="code-editor-toolbar">
          <span className="inspector-badge">{language}</span>
          <span className="footer-hint">Reviewable implementation snippet</span>
        </div>

        <div className="code-editor-body">
          <Editor
            height="360px"
            language={language.toLowerCase()}
            theme="sketchtect-light"
            value={code}
            onChange={(val) => setCode(val ?? "")}
            options={{
              minimap: { enabled: false },
              fontSize: 13,
              fontFamily: "'IBM Plex Mono', monospace",
              padding: { top: 14 },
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
