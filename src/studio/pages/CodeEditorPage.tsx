import React, { useEffect, useState } from 'react';
import { Play, RefreshCw, Save } from 'lucide-react';
import type { VfsFile, VscriptEvalResult } from '../types';

export interface CodeEditorPageProps {
  files: VfsFile[];
  activeFilePath: string;
  disabled: boolean;
  isTouchLayout: boolean;
  vscriptResult: VscriptEvalResult | null;
  onSelectFile: (path: string) => void;
  onSaveAndHotReload: (path: string, content: string) => void;
  onRunVscript: (source: string) => void;
}

const CodeEditorPage: React.FC<CodeEditorPageProps> = ({
  files,
  activeFilePath,
  disabled,
  isTouchLayout,
  vscriptResult,
  onSelectFile,
  onSaveAndHotReload,
  onRunVscript,
}) => {
  const editableFiles = files.filter((f) => f.kind !== 'audio' && f.kind !== 'image');
  const activeFile =
    editableFiles.find((f) => f.path === activeFilePath) ?? editableFiles[0] ?? null;

  const [drafts, setDrafts] = useState<Record<string, string>>({});

  const currentContent = activeFile
    ? drafts[activeFile.path] ?? activeFile.content
    : '';
  const isDirty = activeFile ? currentContent !== activeFile.content : false;
  const lineCount = currentContent.split('\n').length;

  // Ctrl+S / Cmd+S hot-reload keyboard shortcut
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        if (activeFile && !disabled) {
          onSaveAndHotReload(activeFile.path, currentContent);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeFile, currentContent, disabled, onSaveAndHotReload]);

  const btnMin = isTouchLayout ? 'min-h-[40px]' : 'min-h-[28px]';

  if (!activeFile) {
    return (
      <div className="flex-1 flex items-center justify-center bg-[#0A0A0B] text-xs text-[#9A9AA5]">
        No editable files in project. Create one in Files.
      </div>
    );
  }

  const isVscript = activeFile.path.endsWith('.vb.json');

  return (
    <div className="flex-1 min-h-0 flex flex-col bg-[#0A0A0B]">
      {/* Multi-file Tab Strip + Hot-Reload Actions */}
      <div className="px-2 py-1.5 border-b border-[#26262A] bg-[#141416] flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1 overflow-x-auto">
          {editableFiles.map((file) => {
            const active = file.path === activeFile.path;
            const tabDirty = drafts[file.path] !== undefined && drafts[file.path] !== file.content;
            return (
              <button
                key={file.path}
                type="button"
                onClick={() => onSelectFile(file.path)}
                className={`${isTouchLayout ? 'min-h-[38px]' : 'py-1'} px-2.5 text-xs font-mono rounded-[4px] border whitespace-nowrap cursor-pointer ${
                  active
                    ? 'bg-[#1E1E22] border-[#4A9EFF] text-[#FFFFFF]'
                    : 'bg-transparent border-transparent text-[#9A9AA5] hover:text-[#FFFFFF]'
                }`}
              >
                {file.path.split('/').pop()}
                {tabDirty ? ' *' : ''}
              </button>
            );
          })}
        </div>

        <div className="flex items-center gap-1.5">
          {isVscript && (
            <button
              type="button"
              disabled={disabled}
              onClick={() => onRunVscript(currentContent)}
              className={`${btnMin} px-2.5 text-xs font-mono bg-[#1E1E22] border border-[#4A9EFF] text-[#FFFFFF] rounded-[4px] flex items-center gap-1 cursor-pointer disabled:opacity-45`}
            >
              <Play className="w-3 h-3 text-[#4A9EFF]" />
              <span>Run VScript VM</span>
            </button>
          )}
          <button
            type="button"
            disabled={disabled}
            onClick={() => onSaveAndHotReload(activeFile.path, currentContent)}
            className={`${btnMin} px-2.5 text-xs bg-[#4A9EFF] text-[#0A0A0B] font-medium rounded-[4px] flex items-center gap-1 cursor-pointer disabled:opacity-45`}
          >
            {isDirty ? <Save className="w-3.5 h-3.5" /> : <RefreshCw className="w-3.5 h-3.5" />}
            <span>{isDirty ? 'Save & Hot-Reload' : 'Hot-Reload Sync'}</span>
          </button>
        </div>
      </div>

      {/* File Path + Line Count */}
      <div className="px-3 py-1.5 border-b border-[#26262A] bg-[#141416] flex items-center justify-between font-mono text-[11px] text-[#9A9AA5]">
        <span className="truncate">{activeFile.path}</span>
        <span>
          {lineCount} lines · {isDirty ? 'unsaved' : 'synced'}
        </span>
      </div>

      {/* Code Buffer + Optional VScript VM Trace Panel */}
      <div className="flex-1 min-h-0 flex flex-col md:flex-row overflow-hidden">
        <div className="flex-1 min-h-0 flex overflow-hidden">
          <div className="w-11 shrink-0 bg-[#141416] border-r border-[#26262A] py-3 px-2 text-right font-mono text-xs leading-6 text-[#9A9AA5] select-none overflow-hidden">
            {Array.from({ length: lineCount }, (_, idx) => (
              <div key={idx}>{idx + 1}</div>
            ))}
          </div>
          <textarea
            disabled={disabled}
            value={currentContent}
            onChange={(e) =>
              setDrafts((prev) => ({ ...prev, [activeFile.path]: e.target.value }))
            }
            spellCheck={false}
            className="flex-1 h-full bg-[#0A0A0B] text-[#FFFFFF] font-mono text-xs leading-6 p-3 resize-none focus:outline-none overflow-auto disabled:opacity-55"
          />
        </div>

        {/* VScript VM Trace Dock */}
        {vscriptResult && (
          <div className="w-full md:w-[300px] shrink-0 border-t md:border-t-0 md:border-l border-[#26262A] bg-[#141416] p-3 overflow-y-auto space-y-2 font-mono text-[11px]">
            <div className="flex items-center justify-between">
              <span className="text-[#FFFFFF] font-medium">VScript VM Output</span>
              <span className="text-[#4A9EFF]">
                {vscriptResult.ok ? `${vscriptResult.stepsExecuted} steps` : 'ERROR'}
              </span>
            </div>
            {vscriptResult.ok ? (
              <>
                <div className="p-2 bg-[#0A0A0B] border border-[#4A9EFF] rounded-[4px] text-[#FFFFFF]">
                  {vscriptResult.output}
                </div>
                <div className="space-y-1 text-[#9A9AA5]">
                  {vscriptResult.trace.map((t, i) => (
                    <div key={i}>{t}</div>
                  ))}
                </div>
              </>
            ) : (
              <div className="p-2 bg-[#0A0A0B] border border-[#FFFFFF] rounded-[4px] text-[#FFFFFF]">
                {vscriptResult.error}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
};

export default CodeEditorPage;
