import React, { useMemo, useState } from 'react';
import { ChevronLeft, ChevronRight, Terminal as TerminalIcon } from 'lucide-react';
import { paginate, rankAutocomplete, useDebouncedValue, type UsageIndex } from '../performance';
import { EmptyStateCard } from '../UiStates';
import type { TerminalEntry } from '../types';

export interface TerminalPageProps {
  logs: TerminalEntry[];
  history: string[];
  usageIndex: UsageIndex;
  disabled: boolean;
  forceEmpty: boolean;
  isTouchLayout: boolean;
  onRunCommand: (line: string) => void;
}

const KNOWN_COMMANDS = [
  'help',
  'stats',
  'probe',
  'packet',
  'build',
  'ls',
  'tree',
  'add cube',
  'add sphere',
  'add torus',
  'select sentinel',
  'move 0 0 0',
  'rotate 0.5',
  'run Scripts/setup.wb',
  'vscript Scripts/greet.vb.json',
  'cat Scripts/setup.wb',
  'clear',
];

const TerminalPage: React.FC<TerminalPageProps> = ({
  logs,
  history,
  usageIndex,
  disabled,
  forceEmpty,
  isTouchLayout,
  onRunCommand,
}) => {
  const [input, setInput] = useState('');
  const [histCursor, setHistCursor] = useState<number | null>(null);
  const [levelFilter, setLevelFilter] = useState<'all' | 'info' | 'warn' | 'error'>('all');
  const [page, setPage] = useState(1);

  const debouncedInput = useDebouncedValue(input, 300);

  const suggestions = useMemo(() => {
    if (!debouncedInput.trim()) return [];
    return rankAutocomplete(debouncedInput, KNOWN_COMMANDS, usageIndex, 5);
  }, [debouncedInput, usageIndex]);

  const filteredLogs = useMemo(() => {
    if (forceEmpty) return [];
    const list = levelFilter === 'all' ? logs : logs.filter((l) => l.level === levelFilter);
    return [...list].reverse();
  }, [logs, levelFilter, forceEmpty]);

  const pageSlice = useMemo(() => paginate(filteredLogs, page, 18), [filteredLogs, page]);

  const submit = (cmd: string) => {
    if (!cmd.trim() || disabled) return;
    onRunCommand(cmd);
    setInput('');
    setHistCursor(null);
    setPage(1);
  };

  return (
    <div className="flex-1 min-h-0 flex flex-col bg-[#0A0A0B] p-3 md:p-4">
      <div className="flex-1 min-h-0 flex flex-col bg-[#141416] border border-[#26262A] rounded-[4px] overflow-hidden">
        {/* Header + Severity Filter + Quick Commands */}
        <div className="px-3 py-2 border-b border-[#26262A] bg-[#1E1E22] flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 font-mono text-xs text-[#FFFFFF]">
            <TerminalIcon className="w-3.5 h-3.5 text-[#4A9EFF]" />
            <span>Terminal · Session::run_command</span>
          </div>
          <div className="flex flex-wrap items-center gap-1">
            {(['all', 'info', 'warn', 'error'] as const).map((lvl) => (
              <button
                key={lvl}
                type="button"
                onClick={() => {
                  setLevelFilter(lvl);
                  setPage(1);
                }}
                className={`px-2 py-0.5 text-[11px] font-mono rounded-[4px] border cursor-pointer ${
                  levelFilter === lvl
                    ? 'bg-[#141416] border-[#4A9EFF] text-[#FFFFFF]'
                    : 'bg-[#0A0A0B] border-[#26262A] text-[#9A9AA5]'
                }`}
              >
                {lvl}
              </button>
            ))}
            <span className="mx-1 text-[#26262A]">|</span>
            {(['stats', 'run Scripts/setup.wb', 'vscript Scripts/greet.vb.json', 'build'] as const).map((q) => (
              <button
                key={q}
                type="button"
                disabled={disabled}
                onClick={() => submit(q)}
                className="px-2 py-0.5 text-[11px] font-mono bg-[#0A0A0B] border border-[#26262A] hover:border-[#4A9EFF] rounded-[4px] text-[#9A9AA5] hover:text-[#FFFFFF] cursor-pointer disabled:opacity-45"
              >
                {q.split(' ')[0]}
              </button>
            ))}
          </div>
        </div>

        {/* Paginated Log Output */}
        <div className="flex-1 min-h-0 overflow-y-auto p-3 font-mono text-xs space-y-1">
          {pageSlice.items.length === 0 ? (
            <EmptyStateCard
              title="Console buffer is empty"
              description="Run a TSBE Session command such as stats, add torus, or run Scripts/setup.wb."
              actionLabel="Run stats"
              onAction={() => submit('stats')}
            />
          ) : (
            pageSlice.items.map((entry) => (
              <div
                key={entry.seq}
                className={
                  entry.text.startsWith('$')
                    ? 'text-[#4A9EFF]'
                    : entry.level === 'error'
                      ? 'text-[#FFFFFF]'
                      : 'text-[#9A9AA5]'
                }
              >
                <span className="text-[#9A9AA5] mr-2">[{entry.level.toUpperCase()}]</span>
                <span>{entry.text}</span>
              </div>
            ))
          )}
        </div>

        {/* Pagination Footer */}
        {pageSlice.totalPages > 1 && (
          <div className="px-3 py-1.5 border-t border-[#26262A] bg-[#141416] flex items-center justify-between font-mono text-[11px] text-[#9A9AA5]">
            <span>
              Page {pageSlice.page}/{pageSlice.totalPages} · {pageSlice.totalItems} entries
            </span>
            <div className="flex items-center gap-1">
              <button
                type="button"
                disabled={!pageSlice.hasPrev}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                className="p-1 bg-[#0A0A0B] border border-[#26262A] rounded-[4px] text-[#FFFFFF] disabled:opacity-35 cursor-pointer"
              >
                <ChevronLeft className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                disabled={!pageSlice.hasNext}
                onClick={() => setPage((p) => p + 1)}
                className="p-1 bg-[#0A0A0B] border border-[#26262A] rounded-[4px] text-[#FFFFFF] disabled:opacity-35 cursor-pointer"
              >
                <ChevronRight className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        )}

        {/* Autocomplete Strip (300ms Debounced) */}
        {suggestions.length > 0 && (
          <div className="px-3 py-1.5 border-t border-[#26262A] bg-[#1E1E22] flex flex-wrap items-center gap-1.5">
            <span className="font-mono text-[10px] text-[#9A9AA5]">Autocomplete:</span>
            {suggestions.map((s) => (
              <button
                key={s}
                type="button"
                onClick={() => setInput(s)}
                className="px-2 py-0.5 text-[11px] font-mono bg-[#0A0A0B] border border-[#26262A] hover:border-[#4A9EFF] rounded-[4px] text-[#FFFFFF] cursor-pointer"
              >
                {s}
              </button>
            ))}
          </div>
        )}

        {/* Command Input */}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            submit(input);
          }}
          className={`${isTouchLayout ? 'min-h-[48px]' : 'h-10'} px-3 border-t border-[#26262A] bg-[#0A0A0B] flex items-center gap-2`}
        >
          <span className="font-mono text-xs text-[#4A9EFF]">tsbe$</span>
          <input
            type="text"
            disabled={disabled}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'ArrowUp' && history.length > 0) {
                e.preventDefault();
                const next = histCursor === null ? history.length - 1 : Math.max(0, histCursor - 1);
                setHistCursor(next);
                setInput(history[next]);
              } else if (e.key === 'ArrowDown' && histCursor !== null) {
                e.preventDefault();
                const next = histCursor + 1;
                if (next >= history.length) {
                  setHistCursor(null);
                  setInput('');
                } else {
                  setHistCursor(next);
                  setInput(history[next]);
                }
              }
            }}
            placeholder="Run Session command (help, add torus, move 0 1 0, run Scripts/setup.wb)..."
            className="flex-1 bg-transparent font-mono text-xs text-[#FFFFFF] placeholder:text-[#9A9AA5] focus:outline-none disabled:opacity-45"
          />
          <button
            type="submit"
            disabled={disabled || !input.trim()}
            className="px-3 py-1 text-xs font-mono bg-[#1E1E22] border border-[#4A9EFF] rounded-[4px] text-[#FFFFFF] cursor-pointer disabled:opacity-40"
          >
            Run
          </button>
        </form>
      </div>
    </div>
  );
};

export default TerminalPage;
