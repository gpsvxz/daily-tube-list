import { AlertTriangle, Cpu, X } from 'lucide-react';
import type { ApiCostEstimate } from '../lib/apiCost';
import type { QuotaUsageSummary } from '../types';

interface ApiCostConfirmModalProps {
  estimate: ApiCostEstimate | null;
  quotaUsage: QuotaUsageSummary | null;
  isBusy?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

export function ApiCostConfirmModal({
  estimate,
  quotaUsage,
  isBusy = false,
  onConfirm,
  onCancel,
}: ApiCostConfirmModalProps) {
  if (!estimate) return null;

  const remaining = quotaUsage
    ? Math.max(0, quotaUsage.dailyLimit - quotaUsage.estimatedUnitsUsed)
    : null;
  const exceedsQuota =
    remaining !== null && estimate.estimatedUnits > 0 && estimate.estimatedUnits > remaining;
  const unitDisplay =
    estimate.unitLabel ||
    `${estimate.estimatedUnits.toLocaleString()} API unit${estimate.estimatedUnits === 1 ? '' : 's'}`;

  return (
    <div
      className="fixed inset-0 z-[60] flex items-center justify-center bg-slate-950/55 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="api-cost-confirm-title"
    >
      <div className="w-full max-w-lg rounded-xl border border-slate-200 bg-white p-6 shadow-2xl">
        <div className="flex items-start justify-between gap-4">
          <div className="flex items-start gap-3">
            <div
              className={`mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-lg ${
                estimate.isDestructive
                  ? 'bg-red-50 text-red-600'
                  : 'bg-amber-50 text-amber-700'
              }`}
            >
              {estimate.isDestructive ? (
                <AlertTriangle className="h-5 w-5" />
              ) : (
                <Cpu className="h-5 w-5" />
              )}
            </div>
            <div>
              <h2
                id="api-cost-confirm-title"
                className="font-display text-lg font-semibold text-slate-900"
              >
                {estimate.title}
              </h2>
              <p className="mt-1 text-sm leading-relaxed text-slate-600">{estimate.description}</p>
            </div>
          </div>

          <button
            type="button"
            onClick={onCancel}
            disabled={isBusy}
            className="rounded-lg p-2 text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-600 disabled:opacity-40"
            aria-label="Close confirmation dialog"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Prominent API Quota Cost Card */}
        <div className="mt-4 rounded-xl border border-slate-200 bg-slate-900 p-4 text-white">
          <div className="flex items-center justify-between gap-3">
            <span className="text-xs font-semibold uppercase tracking-wide text-slate-300">
              YouTube API Cost Estimate
            </span>
            <span className="font-mono text-base font-bold tabular-nums text-amber-400">
              {unitDisplay}
            </span>
          </div>

          {estimate.breakdown.length > 0 && (
            <ul className="mt-2.5 space-y-1 border-t border-slate-800 pt-2.5 text-xs text-slate-300">
              {estimate.breakdown.map((row, idx) => (
                <li key={`${row.label}-${idx}`} className="flex items-center justify-between gap-3">
                  <span className="truncate">{row.label}</span>
                  <span className="shrink-0 font-mono font-medium text-slate-100 tabular-nums">
                    {row.units}
                  </span>
                </li>
              ))}
            </ul>
          )}

          {estimate.variableNote && (
            <p className="mt-2 text-[11px] text-slate-400">{estimate.variableNote}</p>
          )}

          {quotaUsage && (
            <div className="mt-3 flex items-center justify-between border-t border-slate-800 pt-2.5 text-[11px] text-slate-300">
              <span>Remaining Daily Quota ({quotaUsage.datePt} PT)</span>
              <span
                className={`font-mono font-semibold tabular-nums ${
                  exceedsQuota ? 'text-red-400' : 'text-emerald-400'
                }`}
              >
                {remaining?.toLocaleString()} / {quotaUsage.dailyLimit.toLocaleString()} units left
              </span>
            </div>
          )}

          {exceedsQuota && (
            <p className="mt-2 rounded bg-red-950/90 px-2.5 py-1.5 text-xs text-red-200">
              Warning: Estimated API usage exceeds your remaining daily quota (
              {remaining?.toLocaleString()} units left). You can cancel or switch to Local Mode (0
              API quota).
            </p>
          )}
        </div>

        {estimate.items && estimate.items.length > 0 && (
          <div className="mt-3 max-h-36 overflow-y-auto rounded-lg border border-slate-200 bg-slate-50 p-3">
            <p className="mb-1.5 text-xs font-medium text-slate-500">
              Affected items ({estimate.items.length})
            </p>
            <ul className="space-y-1 text-xs text-slate-800">
              {estimate.items.map((item, idx) => (
                <li key={`${item}-${idx}`} className="truncate font-medium">
                  · {item}
                </li>
              ))}
            </ul>
          </div>
        )}

        <div className="mt-5 flex items-center justify-end gap-3">
          <button
            type="button"
            onClick={onCancel}
            disabled={isBusy}
            className="h-10 whitespace-nowrap shrink-0 rounded-lg border border-slate-300 bg-white px-4 text-sm font-medium text-slate-700 transition-colors hover:bg-slate-50 disabled:opacity-50"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={onConfirm}
            disabled={isBusy}
            className={`h-10 whitespace-nowrap shrink-0 rounded-lg px-4 text-sm font-semibold text-white transition-colors disabled:opacity-50 ${
              estimate.isDestructive
                ? 'bg-red-600 hover:bg-red-700'
                : 'bg-red-600 hover:bg-red-700'
            }`}
          >
            {estimate.confirmLabel || `Confirm (${unitDisplay})`}
          </button>
        </div>
      </div>
    </div>
  );
}
