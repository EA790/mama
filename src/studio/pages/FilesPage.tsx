import React, { useMemo, useRef, useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  Code2,
  FileAudio,
  FileBox,
  FileCode2,
  FileImage,
  Plus,
  Trash2,
  Upload,
  Volume2,
} from 'lucide-react';
import {
  NATIVE_FILE_PICKER_ACCEPT,
  paginate,
  rankAutocomplete,
  useDebouncedValue,
  type UsageIndex,
} from '../performance';
import { EmptyStateCard } from '../UiStates';
import type { VfsFile } from '../types';

export interface FilesPageProps {
  files: VfsFile[];
  usageIndex: UsageIndex;
  cacheStats: { size: number; capacity: number; hits: number; misses: number; hitRate: number };
  disabled: boolean;
  forceEmpty: boolean;
  isTouchLayout: boolean;
  onImportFiles: (fileList: FileList) => void;
  onCreateFile: (path: string) => void;
  onDeleteFile: (path: string) => void;
  onOpenInCodeEditor: (path: string) => void;
  onImportModelToScene: (file: VfsFile) => void;
  onRecordUsage: (key: string) => void;
}

const FilesPage: React.FC<FilesPageProps> = ({
  files,
  usageIndex,
  cacheStats,
  disabled,
  forceEmpty,
  isTouchLayout,
  onImportFiles,
  onCreateFile,
  onDeleteFile,
  onOpenInCodeEditor,
  onImportModelToScene,
  onRecordUsage,
}) => {
  // Perf #1: Hidden native <input type="file"> triggered by click -> OS file picker
  const nativeFileInputRef = useRef<HTMLInputElement | null>(null);
  const [rawQuery, setRawQuery] = useState('');
  const [showSuggestions, setShowSuggestions] = useState(false);
  const [selectedPath, setSelectedPath] = useState<string>(files[0]?.path ?? '');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(6);
  const [newPath, setNewPath] = useState('');

  // Perf #6: 300ms debounced search
  const debouncedQuery = useDebouncedValue(rawQuery, 300);

  const filtered = useMemo(() => {
    if (forceEmpty) return [];
    const q = debouncedQuery.trim().toLowerCase();
    if (!q) return files;
    return files.filter(
      (f) =>
        f.path.toLowerCase().includes(q) ||
        f.kind.toLowerCase().includes(q) ||
        f.folder.toLowerCase().includes(q),
    );
  }, [files, debouncedQuery, forceEmpty]);

  // Perf #4 & #6: Ranked autocomplete using UsageIndex
  const suggestions = useMemo(
    () =>
      rankAutocomplete(
        rawQuery,
        files.map((f) => f.path),
        usageIndex,
        5,
      ),
    [rawQuery, files, usageIndex],
  );

  // Perf #7: Pagination
  const pageSlice = useMemo(() => paginate(filtered, page, pageSize), [filtered, page, pageSize]);

  const activeFile =
    filtered.find((f) => f.path === selectedPath) ??
    pageSlice.items[0] ??
    filtered[0] ??
    null;

  const mostUsed = usageIndex.top(4);
  const btnMin = isTouchLayout ? 'min-h-[44px]' : 'min-h-[30px]';

  const selectFile = (path: string) => {
    setSelectedPath(path);
    onRecordUsage(path);
  };

  return (
    <div className="flex-1 min-h-0 flex flex-col md:flex-row bg-[#0A0A0B] overflow-hidden">
      {/* Hidden Native File Picker Input (Perf #1) */}
      <input
        ref={nativeFileInputRef}
        type="file"
        multiple
        accept={NATIVE_FILE_PICKER_ACCEPT}
        className="hidden"
        aria-label="Native file picker"
        onChange={(e) => {
          if (e.target.files && e.target.files.length > 0) {
            onImportFiles(e.target.files);
            e.target.value = '';
          }
        }}
      />

      {/* Left Project Tree + Search + Pagination */}
      <div className="w-full md:w-[360px] shrink-0 border-b md:border-b-0 md:border-r border-[#26262A] bg-[#141416] flex flex-col min-h-0">
        {/* Native File Picker Trigger + New File */}
        <div className="p-3 border-b border-[#26262A] space-y-2">
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={disabled}
              onClick={() => nativeFileInputRef.current?.click()}
              className={`${btnMin} flex-1 px-3 text-xs font-medium bg-[#4A9EFF] text-[#0A0A0B] rounded-[4px] flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed`}
            >
              <Upload className="w-3.5 h-3.5" />
              <span>Import Asset (glTF / WAV / Photo→WebP)</span>
            </button>
          </div>

          {/* 300ms Debounced Search + Autocomplete */}
          <div className="relative">
            <input
              type="text"
              value={rawQuery}
              onFocus={() => setShowSuggestions(true)}
              onBlur={() => setTimeout(() => setShowSuggestions(false), 150)}
              onChange={(e) => {
                setRawQuery(e.target.value);
                setPage(1);
              }}
              placeholder="Search project files (300ms debounce)..."
              className="w-full px-2.5 py-2 text-xs bg-[#0A0A0B] border border-[#26262A] rounded-[4px] text-[#FFFFFF] placeholder:text-[#9A9AA5] focus:outline-none focus:border-[#4A9EFF]"
            />
            {showSuggestions && rawQuery.trim().length > 0 && suggestions.length > 0 && (
              <div className="absolute left-0 right-0 top-full mt-1 z-20 bg-[#1E1E22] border border-[#4A9EFF] rounded-[4px] overflow-hidden">
                {suggestions.map((s) => (
                  <button
                    key={s}
                    type="button"
                    onMouseDown={() => {
                      setRawQuery(s);
                      selectFile(s);
                      setShowSuggestions(false);
                    }}
                    className="w-full text-left px-2.5 py-1.5 font-mono text-[11px] text-[#FFFFFF] hover:bg-[#141416] cursor-pointer"
                  >
                    {s}
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* Index Most-Used Quick Access + LRU Cache Hit Rate */}
          <div className="flex items-center justify-between text-[10px] font-mono text-[#9A9AA5]">
            <span>Cache: {cacheStats.size}/{cacheStats.capacity} ({cacheStats.hitRate}% hit)</span>
            <span>Most used: {mostUsed.length}</span>
          </div>
          {mostUsed.length > 0 && (
            <div className="flex flex-wrap gap-1">
              {mostUsed.map((u) => (
                <button
                  key={u.key}
                  type="button"
                  onClick={() => selectFile(u.key)}
                  className="px-2 py-0.5 text-[10px] font-mono bg-[#0A0A0B] border border-[#26262A] hover:border-[#4A9EFF] rounded-[4px] text-[#9A9AA5] hover:text-[#FFFFFF] cursor-pointer"
                >
                  {u.key.split('/').pop()} ({u.count})
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Paginated File List */}
        <div className="flex-1 min-h-0 overflow-y-auto p-2 space-y-1">
          {pageSlice.items.length === 0 ? (
            <EmptyStateCard
              title="No files found"
              description="Import a glTF model, WAV clip, or photo (auto-converted to WebP), or clear your search."
              actionLabel={rawQuery ? 'Clear Search' : 'Open File Picker'}
              onAction={() => {
                if (rawQuery) {
                  setRawQuery('');
                } else {
                  nativeFileInputRef.current?.click();
                }
              }}
            />
          ) : (
            pageSlice.items.map((entry) => {
              const active = entry.path === activeFile?.path;
              const Icon =
                entry.kind === 'audio'
                  ? FileAudio
                  : entry.kind === 'model'
                    ? FileBox
                    : entry.kind === 'image'
                      ? FileImage
                      : FileCode2;
              return (
                <div
                  key={entry.path}
                  onClick={() => selectFile(entry.path)}
                  className={`${
                    isTouchLayout ? 'min-h-[48px]' : 'py-2'
                  } px-2.5 rounded-[4px] border flex items-center justify-between gap-2 cursor-pointer ${
                    active
                      ? 'bg-[#1E1E22] border-[#4A9EFF]'
                      : 'bg-[#0A0A0B] border-[#26262A] hover:border-[#9A9AA5]'
                  }`}
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <Icon className="w-3.5 h-3.5 text-[#4A9EFF] shrink-0" />
                    <div className="min-w-0">
                      <div className="font-mono text-xs text-[#FFFFFF] truncate">
                        {entry.path.split('/').pop()}
                      </div>
                      <div className="font-mono text-[10px] text-[#9A9AA5] truncate">
                        {entry.folder} · {(entry.sizeBytes / 1024).toFixed(1)} KB
                      </div>
                    </div>
                  </div>
                  <button
                    type="button"
                    disabled={disabled}
                    onClick={(e) => {
                      e.stopPropagation();
                      onDeleteFile(entry.path);
                    }}
                    title="Delete file"
                    className="p-1 text-[#9A9AA5] hover:text-[#FFFFFF] cursor-pointer disabled:opacity-35"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              );
            })
          )}
        </div>

        {/* Pagination Controls + Create New File */}
        <div className="p-2.5 border-t border-[#26262A] bg-[#0A0A0B] space-y-2">
          <div className="flex items-center justify-between text-[11px] font-mono">
            <span className="text-[#9A9AA5]">
              Page {pageSlice.page}/{pageSlice.totalPages} ({pageSlice.totalItems})
            </span>
            <div className="flex items-center gap-1">
              <select
                value={pageSize}
                onChange={(e) => {
                  setPageSize(Number(e.target.value));
                  setPage(1);
                }}
                aria-label="Files per page"
                className="bg-[#141416] border border-[#26262A] rounded-[4px] px-1.5 py-0.5 text-[11px] text-[#FFFFFF]"
              >
                <option value={6}>6 / pg</option>
                <option value={12}>12 / pg</option>
                <option value={24}>24 / pg</option>
              </select>
              <button
                type="button"
                disabled={!pageSlice.hasPrev}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                className="p-1 rounded-[4px] bg-[#141416] border border-[#26262A] text-[#FFFFFF] cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed"
              >
                <ChevronLeft className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                disabled={!pageSlice.hasNext}
                onClick={() => setPage((p) => p + 1)}
                className="p-1 rounded-[4px] bg-[#141416] border border-[#26262A] text-[#FFFFFF] cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed"
              >
                <ChevronRight className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (!newPath.trim()) return;
              onCreateFile(newPath.trim());
              setSelectedPath(newPath.trim());
              setNewPath('');
            }}
            className="flex gap-1.5"
          >
            <input
              type="text"
              disabled={disabled}
              value={newPath}
              onChange={(e) => setNewPath(e.target.value)}
              placeholder="New file (e.g. Scripts/ai.wb)"
              className="flex-1 px-2 py-1 text-xs font-mono bg-[#141416] border border-[#26262A] rounded-[4px] text-[#FFFFFF] placeholder:text-[#9A9AA5] focus:outline-none focus:border-[#4A9EFF]"
            />
            <button
              type="submit"
              disabled={disabled || !newPath.trim()}
              className="px-2.5 py-1 text-xs bg-[#1E1E22] border border-[#26262A] hover:border-[#4A9EFF] rounded-[4px] text-[#FFFFFF] cursor-pointer disabled:opacity-40"
            >
              <Plus className="w-3.5 h-3.5" />
            </button>
          </form>
        </div>
      </div>

      {/* Right Preview Pane: glTF / OBJ / WAV Audio / WebP Image / Code */}
      <div className="flex-1 min-w-0 flex flex-col p-4 overflow-y-auto">
        {!activeFile ? (
          <EmptyStateCard
            title="Select or import an asset"
            description="Choose any file from the Rust VFS tree or use the Native File Picker to import glTF, OBJ, WAV, or photos."
            actionLabel="Import Asset"
            onAction={() => nativeFileInputRef.current?.click()}
          />
        ) : (
          <div className="space-y-4">
            <div className="flex flex-wrap items-start justify-between gap-3 pb-3 border-b border-[#26262A]">
              <div className="min-w-0">
                <div className="font-mono text-sm text-[#FFFFFF] truncate">{activeFile.path}</div>
                <div className="font-mono text-[11px] text-[#9A9AA5] mt-0.5">
                  {activeFile.kind} · {activeFile.sizeBytes.toLocaleString()} bytes
                  {activeFile.originalBytes && activeFile.originalBytes > activeFile.sizeBytes
                    ? ` (WebP saved ${Math.round((1 - activeFile.sizeBytes / activeFile.originalBytes) * 100)}%)`
                    : ''}
                </div>
              </div>
              <div className="flex items-center gap-2">
                {activeFile.kind === 'model' && (
                  <button
                    type="button"
                    disabled={disabled}
                    onClick={() => onImportModelToScene(activeFile)}
                    className={`${btnMin} px-3 text-xs bg-[#4A9EFF] text-[#0A0A0B] font-medium rounded-[4px] cursor-pointer disabled:opacity-45`}
                  >
                    Spawn in Viewport
                  </button>
                )}
                {activeFile.kind !== 'audio' && activeFile.kind !== 'image' && (
                  <button
                    type="button"
                    onClick={() => onOpenInCodeEditor(activeFile.path)}
                    className={`${btnMin} px-3 text-xs bg-[#1E1E22] border border-[#4A9EFF] text-[#FFFFFF] rounded-[4px] flex items-center gap-1.5 cursor-pointer`}
                  >
                    <Code2 className="w-3.5 h-3.5 text-[#4A9EFF]" />
                    <span>Edit in Code Editor</span>
                  </button>
                )}
              </div>
            </div>

            {/* glTF / OBJ Preview Card */}
            {activeFile.gltfSummary && (
              <div className="p-3 bg-[#141416] border border-[#26262A] rounded-[4px] space-y-2">
                <div className="text-xs font-medium text-[#FFFFFF]">3D Mesh Preview (glTF / OBJ)</div>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 font-mono text-xs tabular-nums">
                  <div className="p-2 bg-[#0A0A0B] border border-[#26262A] rounded-[4px]">
                    <div className="text-[10px] text-[#9A9AA5]">Meshes</div>
                    <div className="text-[#FFFFFF]">{activeFile.gltfSummary.meshes}</div>
                  </div>
                  <div className="p-2 bg-[#0A0A0B] border border-[#26262A] rounded-[4px]">
                    <div className="text-[10px] text-[#9A9AA5]">Nodes</div>
                    <div className="text-[#FFFFFF]">{activeFile.gltfSummary.nodes}</div>
                  </div>
                  <div className="p-2 bg-[#0A0A0B] border border-[#26262A] rounded-[4px]">
                    <div className="text-[10px] text-[#9A9AA5]">Primitives</div>
                    <div className="text-[#FFFFFF]">{activeFile.gltfSummary.primitives}</div>
                  </div>
                  <div className="p-2 bg-[#0A0A0B] border border-[#26262A] rounded-[4px]">
                    <div className="text-[10px] text-[#9A9AA5]">Triangles</div>
                    <div className="text-[#4A9EFF]">{activeFile.gltfSummary.triangles}</div>
                  </div>
                </div>
              </div>
            )}

            {/* WAV Audio Preview Card */}
            {activeFile.wavSummary && activeFile.audioBufferUrl && (
              <div className="p-4 bg-[#141416] border border-[#26262A] rounded-[4px] space-y-3">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2 text-xs font-medium text-[#FFFFFF]">
                    <Volume2 className="w-4 h-4 text-[#4A9EFF]" />
                    <span>WAV Audio Preview</span>
                  </div>
                  <span className="font-mono text-[11px] text-[#9A9AA5]">
                    {activeFile.wavSummary.sampleRate} Hz · {activeFile.wavSummary.channels}ch ·{' '}
                    {activeFile.wavSummary.durationSec}s
                  </span>
                </div>
                <div className="h-20 bg-[#0A0A0B] border border-[#26262A] rounded-[4px] px-2 py-2 flex items-end gap-0.5">
                  {activeFile.wavSummary.peaks.map((pk, idx) => (
                    <div
                      key={idx}
                      className="flex-1 bg-[#4A9EFF] rounded-[1px]"
                      style={{ height: `${Math.max(8, Math.round(pk * 100))}%` }}
                    />
                  ))}
                </div>
                <audio controls src={activeFile.audioBufferUrl} className="w-full h-9" />
              </div>
            )}

            {/* Image / WebP Preview Card */}
            {activeFile.webpDataUrl && (
              <div className="p-3 bg-[#141416] border border-[#26262A] rounded-[4px] space-y-2">
                <div className="flex items-center justify-between text-xs">
                  <span className="text-[#FFFFFF] font-medium">Texture / WebP Preview</span>
                  <span className="font-mono text-[11px] text-[#4A9EFF]">
                    {activeFile.webpDataUrl.startsWith('data:image/webp') ? 'image/webp' : 'PNG reference'}
                  </span>
                </div>
                <img
                  src={activeFile.webpDataUrl}
                  alt={activeFile.path}
                  className="max-w-full max-h-[280px] rounded-[4px] border border-[#26262A]"
                />
              </div>
            )}

            {/* Source Content */}
            <div className="bg-[#141416] border border-[#26262A] rounded-[4px] p-3 overflow-auto max-h-[320px]">
              <pre className="font-mono text-xs text-[#FFFFFF] whitespace-pre-wrap leading-relaxed">
                {activeFile.content}
              </pre>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};

export default FilesPage;
