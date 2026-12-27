import React from 'react';
import {
  AlertTriangle,
  Check,
  Loader2,
  Lock,
  RefreshCw,
  WifiOff,
  X,
} from 'lucide-react';
import type { BackgroundJob, UiStateKind } from './types';

/* 1. Splash State */
export const StudioSplashScreen: React.FC<{ onDismiss: () => void }> = ({ onDismiss }) => (
  <div
    role="status"
    aria-label="TSBE Studio Splash"
    className="fixed inset-0 z-50 bg-[#0A0A0B] flex flex-col items-center justify-center p-6"
  >
    <div className="w-full max-w-sm bg-[#141416] border border-[#26262A] rounded-[4px] p-6 text-center space-y-4">
      <div className="mx-auto w-12 h-12 rounded-[4px] bg-[#1E1E22] border border-[#4A9EFF] flex items-center justify-center">
        <svg
          viewBox="0 0 24 24"
          className="w-7 h-7 text-[#4A9EFF]"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
        >
          <polygon points="12 2 21 7 21 17 12 22 3 17 3 7 12 2" />
          <polyline points="3 7 12 12 21 7" />
          <line x1="12" y1="12" x2="12" y2="22" />
        </svg>
      </div>
      <div>
        <div className="text-base font-semibold text-[#FFFFFF] tracking-wide">TSBE STUDIO</div>
        <div className="font-mono text-xs text-[#9A9AA5] mt-1">
          The ShutBerry Engine · Phase A2 Workbench
        </div>
      </div>
      <div className="w-full h-1 bg-[#26262A] rounded-[4px] overflow-hidden">
        <div className="h-full w-2/3 bg-[#4A9EFF]" />
      </div>
      <div className="font-mono text-[11px] text-[#9A9AA5]">
        Initializing Rust Workbench · C++ PBR Renderer · 6-Page Shell
      </div>
      <button
        type="button"
        onClick={onDismiss}
        className="w-full min-h-[40px] px-4 py-2 text-xs font-medium bg-[#1E1E22] border border-[#26262A] hover:border-[#4A9EFF] text-[#FFFFFF] rounded-[4px] cursor-pointer"
      >
        Enter Studio
      </button>
    </div>
  </div>
);

/* 2. Skeleton State (also used as React.Suspense fallback for Lazy Pages) */
export const WorkbenchSkeleton: React.FC<{ label?: string }> = ({ label = 'Loading workbench page' }) => (
  <div
    role="status"
    aria-label={label}
    className="flex-1 min-h-0 flex bg-[#0A0A0B] p-4 gap-4"
  >
    <div className="flex-1 bg-[#141416] border border-[#26262A] rounded-[4px] p-4 flex flex-col justify-between">
      <div className="flex items-center justify-between">
        <div className="h-4 w-40 bg-[#1E1E22] rounded-[4px]" />
        <div className="h-4 w-24 bg-[#1E1E22] rounded-[4px]" />
      </div>
      <div className="flex-1 my-4 bg-[#0A0A0B] border border-[#26262A] rounded-[4px] flex items-center justify-center">
        <span className="font-mono text-xs text-[#9A9AA5]">{label}...</span>
      </div>
      <div className="h-6 w-64 bg-[#1E1E22] rounded-[4px]" />
    </div>
    <div className="hidden md:flex w-[272px] shrink-0 bg-[#141416] border border-[#26262A] rounded-[4px] p-3 flex-col gap-3">
      <div className="h-4 w-28 bg-[#1E1E22] rounded-[4px]" />
      <div className="h-8 w-full bg-[#1E1E22] rounded-[4px]" />
      <div className="h-8 w-full bg-[#1E1E22] rounded-[4px]" />
      <div className="h-8 w-full bg-[#1E1E22] rounded-[4px]" />
      <div className="h-24 w-full bg-[#1E1E22] rounded-[4px]" />
    </div>
  </div>
);

/* 3. Loading State (Active Background Job Queue Strip) */
export const LoadingBanner: React.FC<{ jobs: BackgroundJob[]; forced?: boolean }> = ({
  jobs,
  forced,
}) => {
  const active = jobs.find((j) => j.status === 'running' || j.status === 'queued');
  if (!active && !forced) return null;
  const label = active?.label ?? 'Syncing Rust workbench & WebP texture pipeline';
  const pct = active?.progress ?? 64;

  return (
    <div
      role="status"
      aria-label="Loading"
      className="px-3 py-1.5 bg-[#141416] border-b border-[#26262A] flex items-center justify-between gap-3 text-xs"
    >
      <div className="flex items-center gap-2 min-w-0">
        <Loader2 className="w-3.5 h-3.5 text-[#4A9EFF] animate-spin shrink-0" />
        <span className="text-[#FFFFFF] truncate">{label}</span>
      </div>
      <div className="flex items-center gap-2 shrink-0">
        <div className="w-24 h-1.5 bg-[#26262A] rounded-[4px] overflow-hidden">
          <div className="h-full bg-[#4A9EFF]" style={{ width: `${pct}%` }} />
        </div>
        <span className="font-mono text-[11px] tabular-nums text-[#9A9AA5]">{pct}%</span>
      </div>
    </div>
  );
};

/* 4. Offline State */
export const OfflineBanner: React.FC<{ onRetry?: () => void }> = ({ onRetry }) => (
  <div
    role="status"
    aria-label="Offline mode"
    className="px-3 py-1.5 bg-[#1E1E22] border-b border-[#4A9EFF] flex items-center justify-between gap-3 text-xs"
  >
    <div className="flex items-center gap-2 min-w-0">
      <WifiOff className="w-3.5 h-3.5 text-[#4A9EFF] shrink-0" />
      <span className="text-[#FFFFFF] truncate">
        Offline mode — TSBE Core, WebGL2 viewport, and local VFS remain fully available.
      </span>
    </div>
    {onRetry && (
      <button
        type="button"
        onClick={onRetry}
        className="px-2.5 py-1 text-[11px] font-mono bg-[#141416] border border-[#26262A] hover:border-[#4A9EFF] text-[#FFFFFF] rounded-[4px] shrink-0 cursor-pointer"
      >
        Reconnect
      </button>
    )}
  </div>
);

/* 5. Error State */
export const ErrorBanner: React.FC<{
  message: string;
  onRetry?: () => void;
  onDismiss?: () => void;
}> = ({ message, onRetry, onDismiss }) => (
  <div
    role="alert"
    className="px-3 py-2 bg-[#1E1E22] border-b border-[#FFFFFF] flex items-center justify-between gap-3 text-xs"
  >
    <div className="flex items-center gap-2 min-w-0">
      <AlertTriangle className="w-4 h-4 text-[#FFFFFF] shrink-0" />
      <span className="text-[#FFFFFF] truncate">
        <strong className="font-medium">Error:</strong> {message}
      </span>
    </div>
    <div className="flex items-center gap-1.5 shrink-0">
      {onRetry && (
        <button
          type="button"
          onClick={onRetry}
          className="px-2.5 py-1 text-[11px] bg-[#141416] border border-[#4A9EFF] text-[#FFFFFF] rounded-[4px] flex items-center gap-1 cursor-pointer"
        >
          <RefreshCw className="w-3 h-3" />
          <span>Retry</span>
        </button>
      )}
      {onDismiss && (
        <button
          type="button"
          onClick={onDismiss}
          aria-label="Dismiss error"
          className="p-1 text-[#9A9AA5] hover:text-[#FFFFFF] cursor-pointer"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      )}
    </div>
  </div>
);

/* 6. Success State */
export const SuccessBanner: React.FC<{ message: string; onDismiss?: () => void }> = ({
  message,
  onDismiss,
}) => (
  <div
    role="status"
    aria-label="Success"
    className="px-3 py-1.5 bg-[#141416] border-b border-[#4A9EFF] flex items-center justify-between gap-3 text-xs"
  >
    <div className="flex items-center gap-2 min-w-0">
      <Check className="w-3.5 h-3.5 text-[#4A9EFF] shrink-0" />
      <span className="text-[#FFFFFF] truncate">{message}</span>
    </div>
    {onDismiss && (
      <button
        type="button"
        onClick={onDismiss}
        aria-label="Dismiss notice"
        className="p-1 text-[#9A9AA5] hover:text-[#FFFFFF] cursor-pointer"
      >
        <X className="w-3.5 h-3.5" />
      </button>
    )}
  </div>
);

/* 7. Empty State */
export const EmptyStateCard: React.FC<{
  title: string;
  description: string;
  actionLabel?: string;
  onAction?: () => void;
}> = ({ title, description, actionLabel, onAction }) => (
  <div
    role="status"
    aria-label={title}
    className="flex-1 min-h-[160px] flex items-center justify-center p-6"
  >
    <div className="max-w-sm w-full bg-[#141416] border border-[#26262A] rounded-[4px] p-5 text-center space-y-2.5">
      <div className="text-sm font-medium text-[#FFFFFF]">{title}</div>
      <p className="text-xs text-[#9A9AA5] leading-relaxed">{description}</p>
      {actionLabel && onAction && (
        <button
          type="button"
          onClick={onAction}
          className="mt-1 px-3.5 py-2 min-h-[38px] text-xs font-medium bg-[#1E1E22] border border-[#4A9EFF] text-[#FFFFFF] rounded-[4px] cursor-pointer"
        >
          {actionLabel}
        </button>
      )}
    </div>
  </div>
);

/* 8. Disabled State Banner / Control Wrapper */
export const DisabledStateNotice: React.FC<{ reason: string }> = ({ reason }) => (
  <div
    aria-disabled="true"
    className="px-3 py-1.5 bg-[#141416] border-b border-[#26262A] flex items-center gap-2 text-xs text-[#9A9AA5] opacity-75"
  >
    <Lock className="w-3.5 h-3.5 shrink-0" />
    <span>Read-only / Disabled state active: {reason}</span>
  </div>
);

export const ALL_UI_STATES: Array<{ id: UiStateKind; label: string }> = [
  { id: 'normal', label: 'Live' },
  { id: 'empty', label: 'Empty' },
  { id: 'offline', label: 'Offline' },
  { id: 'loading', label: 'Loading' },
  { id: 'success', label: 'Success' },
  { id: 'disabled', label: 'Disabled' },
  { id: 'error', label: 'Error' },
  { id: 'skeleton', label: 'Skeleton' },
  { id: 'splash', label: 'Splash' },
];
