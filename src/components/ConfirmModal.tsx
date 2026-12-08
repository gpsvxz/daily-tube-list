import { AlertTriangle, X } from 'lucide-react';
import type { ApiCostEstimate } from '../lib/apiCost';
import type { QuotaUsageSummary } from '../types';

interface ConfirmModalProps {
  isOpen: boolean;
  title: string;
  description: string;
  items?: string[];
  confirmLabel: string;
  cancelLabel?: string;
  isDestructive?: boolean;
  isBusy?: boolean;
  apiCost?: ApiCostEstimate | null;
  quotaUsage?: QuotaUsageSummary | null;
  onConfirm: () => void;
  onCancel: () => void;
}

export function ConfirmModal({
  isOpen,
  title,
  description,
  items = [],
  confirmLabel,
  cancelLabel = 'Cancel',
  isDestructive = true,
  isBusy = false,
  apiCost = null,
  quotaUsage = null,
  onConfirm,
  onCancel,
}: ConfirmModalProps) {
  if (!isOpen) return null;

  const remaining = quotaUsage
    ? Math.max(0, quotaUsage.dailyLimit - quotaUsage.estimatedUnitsUsed)
    : null;
  const exceedsQuota =
    Boolean(apiCost && remaining !== null && apiCost.estimatedUnits > 0 && apiCost.estimatedUnits > remaining);
  const unitDisplay = apiCost
    ? apiCost.unitLabel ||
      `${apiCost.estimatedUnits.toLocaleString()} API unit${apiCost.estimatedUnits === 1 ? '' : 's'}`
    : null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="confirm-modal-title"
    >
      <div className="w-full max-w-lg rounded-xl border border-slate-200 bg-white p-6 shadow-xl">
        <div className="flex items-start justify-between gap-4">
          <div className="flex items-start gap-3">
            <div
              className={`mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-lg ${
                isDestructive ? 'bg-red-50 text-red-600' : 'bg-slate-100 text-slate-700'
              }`}
            >
              <AlertTriangle className="h-5 w-5" />
            </div>
            <div>
              <h2
                id="confirm-modal-title"
                className="font-display text-lg font-semibold text-slate-900"
              >
                {title}
              </h2>
              <p className="mt-1 text-sm leading-relaxed text-slate-600">{description}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onCancel}
            disabled={isBusy}
            className="rounded-lg p-2 text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-600 focus-visible:outline-2 focus-visible:outline-red-600"
            aria-label="Close confirmation dialog"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {apiCost && (
          <div className="mt-4 rounded-xl border border-slate-200 bg-slate-900 p-3.5 text-white">
            <div className="flex items-center justify-between gap-3">
              <span className="text-xs font-semibold uppercase tracking-wide text-slate-300">
                YouTube API Cost
              </span>
              <span
                className={`font-mono text-sm font-bold tabular-nums ${
                  apiCost.estimatedUnits === 0 ? 'text-emerald-400' : 'text-amber-400'
                }`}
              >
                {unitDisplay}
              </span>
            </div>
            {apiCost.breakdown.length > 0 && (
              <ul className="mt-2 space-y-1 border-t border-slate-800 pt-2 text-[11px] text-slate-300">
                {apiCost.breakdown.map((row, idx) => (
                  <li key={`${row.label}-${idx}`} className="flex items-center justify-between gap-2">
                    <span className="truncate">{row.label}</span>
                    <span className="shrink-0 font-mono text-slate-100 tabular-nums">
                      {row.units}
                    </span>
                  </li>
                ))}
              </ul>
            )}
            {quotaUsage && apiCost.estimatedUnits > 0 && (
              <div className="mt-2 flex items-center justify-between border-t border-slate-800 pt-2 text-[11px] text-slate-300">
                <span>Remaining today ({quotaUsage.datePt} PT)</span>
                <span
                  className={`font-mono font-semibold tabular-nums ${
                    exceedsQuota ? 'text-red-400' : 'text-emerald-400'
                  }`}
                >
                  {remaining?.toLocaleString()} left
                </span>
              </div>
            )}
            {exceedsQuota && (
              <p className="mt-2 rounded bg-red-950/90 px-2.5 py-1 text-[11px] text-red-200">
                Warning: Estimated usage exceeds your remaining daily quota.
              </p>
            )}
          </div>
        )}

        {items.length > 0 && (
          <div className="mt-4 max-h-40 overflow-y-auto rounded-lg border border-slate-200 bg-slate-50 p-3">
            <p className="mb-2 text-xs font-medium text-slate-500">
              Affected items ({items.length})
            </p>
            <ul className="space-y-1.5 text-sm text-slate-800">
              {items.map((item, idx) => (
                <li key={`${item}-${idx}`} className="truncate font-medium">
                  · {item}
                </li>
              ))}
            </ul>
          </div>
        )}

        <div className="mt-6 flex items-center justify-end gap-3">
          <button
            type="button"
            onClick={onCancel}
            disabled={isBusy}
            className="h-10 whitespace-nowrap shrink-0 rounded-lg border border-slate-300 bg-white px-4 text-sm font-medium text-slate-700 transition-colors hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-red-600 disabled:opacity-50"
          >
            {cancelLabel}
          </button>
          <button
            type="button"
            onClick={onConfirm}
            disabled={isBusy}
            className={`h-10 whitespace-nowrap shrink-0 rounded-lg px-4 text-sm font-semibold text-white transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 disabled:opacity-50 ${
              isDestructive
                ? 'bg-red-600 hover:bg-red-700 focus-visible:outline-red-600'
                : 'bg-slate-900 hover:bg-slate-800 focus-visible:outline-slate-900'
            }`}
          >
            {isBusy ? 'Processing...' : confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
