import { AlertCircle, Inbox, Loader2 } from 'lucide-react';

export function LoadingState({ message = 'Loading...' }: { message?: string }) {
  return (
    <div className="p-10 flex flex-col items-center justify-center text-slate-500 dark:text-slate-400" role="status" aria-live="polite">
      <Loader2 className="animate-spin mb-3 text-primary-500" size={28} />
      <span className="text-sm font-medium">{message}</span>
    </div>
  );
}

export function ErrorBanner({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div className="p-4 rounded-xl bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 flex items-center justify-between gap-4 text-sm text-red-700 dark:text-red-300" role="alert">
      <div className="flex items-center gap-2.5">
        <AlertCircle size={18} className="shrink-0 text-red-500" />
        <span>{message}</span>
      </div>
      {onRetry && (
        <button
          type="button"
          onClick={onRetry}
          className="px-3 py-1 rounded-md bg-red-600 hover:bg-red-700 text-white text-xs font-semibold shrink-0"
        >
          Retry
        </button>
      )}
    </div>
  );
}

export function EmptyState({ title, description }: { title: string; description?: string }) {
  return (
    <div className="p-10 text-center text-slate-500 dark:text-slate-400">
      <Inbox size={32} className="mx-auto mb-2.5 text-slate-300 dark:text-slate-600" />
      <p className="font-medium text-slate-700 dark:text-slate-300 text-sm">{title}</p>
      {description && <p className="text-xs mt-1">{description}</p>}
    </div>
  );
}
