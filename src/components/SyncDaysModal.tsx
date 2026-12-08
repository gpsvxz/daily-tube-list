import { useMemo, useState } from 'react';
import { Calendar, Check, Loader2, Plus, X } from 'lucide-react';
import type { AutomationConfig, DateFormatOption } from '../types';

interface SyncDaysModalProps {
  isOpen: boolean;
  config: AutomationConfig | null;
  isBusy: boolean;
  onClose: () => void;
  onSubmit: (dates: string[], createEmptyIfNone: boolean) => Promise<boolean | void>;
}

function getLocalYYYYMMDD(date: Date, timezone?: string): string {
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: timezone || undefined,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(date);
    const y = parts.find((p) => p.type === 'year')?.value || '2026';
    const m = parts.find((p) => p.type === 'month')?.value || '01';
    const d = parts.find((p) => p.type === 'day')?.value || '01';
    return `${y}-${m}-${d}`;
  } catch {
    return date.toISOString().slice(0, 10);
  }
}

function formatPreviewTitle(
  template: string,
  dateFormat: DateFormatOption,
  dateStr: string
): string {
  const [year, month, day] = dateStr.split('-');
  if (!year || !month || !day) return dateStr;

  let formattedDate = `${year}-${month}-${day}`;
  if (dateFormat === 'YYYY/MM/DD') {
    formattedDate = `${year}/${month}/${day}`;
  } else if (dateFormat === 'DD-MM-YYYY') {
    formattedDate = `${day}-${month}-${year}`;
  } else if (dateFormat === 'MMM D, YYYY') {
    const utcMidday = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day), 12, 0, 0));
    formattedDate = new Intl.DateTimeFormat('en-US', {
      timeZone: 'UTC',
      month: 'short',
      day: 'numeric',
      year: 'numeric',
    }).format(utcMidday);
  }

  const cleanTemplate = template.trim() || 'Daily Feed · {{date}}';
  if (cleanTemplate.includes('{{date}}')) {
    return cleanTemplate.replaceAll('{{date}}', formattedDate);
  }
  return `${cleanTemplate} · ${formattedDate}`;
}

export function SyncDaysModal({
  isOpen,
  config,
  isBusy,
  onClose,
  onSubmit,
}: SyncDaysModalProps) {
  const tz = config?.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';

  const recentDays = useMemo(() => {
    const days: Array<{ dateStr: string; weekday: string; label: string; isToday: boolean }> = [];
    const now = Date.now();
    for (let offset = 0; offset < 14; offset += 1) {
      const dt = new Date(now - offset * 86_400_000);
      const dateStr = getLocalYYYYMMDD(dt, tz);
      const [y, m, d] = dateStr.split('-').map(Number);
      const utcMidday = new Date(Date.UTC(y, m - 1, d, 12, 0, 0));
      const weekday = new Intl.DateTimeFormat('en-US', {
        timeZone: 'UTC',
        weekday: 'short',
      }).format(utcMidday);
      const label = new Intl.DateTimeFormat('en-US', {
        timeZone: 'UTC',
        month: 'short',
        day: 'numeric',
      }).format(utcMidday);
      days.push({ dateStr, weekday, label, isToday: offset === 0 });
    }
    return days;
  }, [tz]);

  const [selectedDates, setSelectedDates] = useState<string[]>(() =>
    recentDays[0] ? [recentDays[0].dateStr] : []
  );
  const [customDate, setCustomDate] = useState('');
  const [createEmptyIfNone, setCreateEmptyIfNone] = useState(false);

  if (!isOpen) return null;

  const toggleDate = (dateStr: string) => {
    setSelectedDates((prev) =>
      prev.includes(dateStr) ? prev.filter((d) => d !== dateStr) : [...prev, dateStr].sort()
    );
  };

  const addCustomDate = () => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(customDate)) return;
    setSelectedDates((prev) =>
      prev.includes(customDate) ? prev : [...prev, customDate].sort()
    );
    setCustomDate('');
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (selectedDates.length === 0) return;
    const ok = await onSubmit(selectedDates, createEmptyIfNone);
    if (ok !== false) {
      onClose();
    }
  };

  const template = config?.playlistTemplate || 'Daily Feed · {{date}}';
  const dateFormat = config?.dateFormat || 'YYYY-MM-DD';

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="sync-days-title"
    >
      <form
        onSubmit={handleSubmit}
        className="w-full max-w-2xl rounded-xl border border-slate-200 bg-white p-6 shadow-xl"
      >
        <div className="flex items-start justify-between gap-4 border-b border-slate-200 pb-4">
          <div className="flex items-start gap-3">
            <div className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-red-50 text-red-600">
              <Calendar className="h-5 w-5" />
            </div>
            <div>
              <h2
                id="sync-days-title"
                className="font-display text-lg font-semibold text-slate-900"
              >
                Create Playlists for Selected Days
              </h2>
              <p className="mt-1 text-sm text-slate-600">
                Pick specific dates below. Each selected day gets its own dated playlist populated
                with subscription uploads published on that day.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={isBusy}
            className="rounded-lg p-2 text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-700"
            aria-label="Close date selector"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="mt-5 space-y-5">
          <div>
            <div className="mb-2 flex items-center justify-between">
              <span className="text-xs font-semibold text-slate-700">
                Quick Select (Past 14 Days)
              </span>
              <div className="flex items-center gap-3 text-xs">
                <button
                  type="button"
                  onClick={() => setSelectedDates(recentDays.slice(0, 3).map((d) => d.dateStr).sort())}
                  className="font-medium text-slate-600 hover:text-slate-900"
                >
                  Last 3 days
                </button>
                <button
                  type="button"
                  onClick={() => setSelectedDates(recentDays.slice(0, 7).map((d) => d.dateStr).sort())}
                  className="font-medium text-slate-600 hover:text-slate-900"
                >
                  Last 7 days
                </button>
                <button
                  type="button"
                  onClick={() => setSelectedDates([])}
                  className="font-medium text-slate-500 hover:text-slate-900"
                >
                  Clear
                </button>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 md:grid-cols-7">
              {recentDays.map((day) => {
                const active = selectedDates.includes(day.dateStr);
                return (
                  <button
                    key={day.dateStr}
                    type="button"
                    onClick={() => toggleDate(day.dateStr)}
                    className={`flex flex-col items-start rounded-lg border px-3 py-2 text-left transition-colors ${
                      active
                        ? 'border-red-600 bg-red-50 text-red-900'
                        : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                    }`}
                  >
                    <div className="flex w-full items-center justify-between gap-1">
                      <span className="text-[11px] font-medium text-slate-500">
                        {day.isToday ? 'Today' : day.weekday}
                      </span>
                      {active && <Check className="h-3.5 w-3.5 text-red-600" />}
                    </div>
                    <span className="mt-0.5 text-xs font-semibold tabular-nums">
                      {day.label}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Custom Date Picker */}
          <div className="flex flex-wrap items-end gap-3 border-t border-slate-100 pt-4">
            <div>
              <label htmlFor="custom-sync-date" className="block text-xs font-medium text-slate-700">
                Or pick any specific date
              </label>
              <input
                id="custom-sync-date"
                type="date"
                max={recentDays[0]?.dateStr}
                value={customDate}
                onChange={(e) => setCustomDate(e.target.value)}
                className="mt-1 h-9 rounded-lg border border-slate-300 bg-white px-3 font-mono text-xs text-slate-900 focus:border-red-600 focus:outline-none"
              />
            </div>
            <button
              type="button"
              onClick={addCustomDate}
              disabled={!customDate}
              className="inline-flex h-9 items-center gap-1.5 whitespace-nowrap shrink-0 rounded-lg border border-slate-300 bg-white px-3 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-40"
            >
              <Plus className="h-3.5 w-3.5" />
              Add Date
            </button>
          </div>

          {/* Selected Dates Preview */}
          <div className="rounded-lg border border-slate-200 bg-slate-50 p-3.5">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-slate-700">
                Playlists to create or update ({selectedDates.length})
              </span>
              <span className="font-mono text-xs text-slate-500">{tz}</span>
            </div>
            {selectedDates.length === 0 ? (
              <p className="mt-2 text-xs text-slate-500">
                Select at least one day above to preview playlist names.
              </p>
            ) : (
              <ul className="mt-2 flex max-h-28 flex-wrap gap-2 overflow-y-auto">
                {selectedDates.map((d) => (
                  <li
                    key={d}
                    className="inline-flex items-center gap-2 rounded-md border border-slate-200 bg-white px-2.5 py-1 font-mono text-xs text-slate-800"
                  >
                    <span>{formatPreviewTitle(template, dateFormat, d)}</span>
                    <button
                      type="button"
                      onClick={() => toggleDate(d)}
                      className="text-slate-400 hover:text-red-600"
                      aria-label={`Remove ${d}`}
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <label className="flex cursor-pointer items-center gap-2.5 text-sm text-slate-700">
            <input
              type="checkbox"
              checked={createEmptyIfNone}
              onChange={(e) => setCreateEmptyIfNone(e.target.checked)}
              className="h-4 w-4 rounded border-slate-300 text-red-600 focus:ring-red-600"
            />
            <span>Create the dated playlist even if a selected day has 0 new uploads</span>
          </label>
        </div>

        <div className="mt-6 flex items-center justify-end gap-3 border-t border-slate-200 pt-4">
          <button
            type="button"
            onClick={onClose}
            disabled={isBusy}
            className="h-10 whitespace-nowrap shrink-0 rounded-lg border border-slate-300 bg-white px-4 text-sm font-medium text-slate-700 hover:bg-slate-50"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={selectedDates.length === 0 || isBusy}
            className="inline-flex h-10 items-center gap-2 whitespace-nowrap shrink-0 rounded-lg bg-red-600 px-5 text-sm font-semibold text-white transition-colors hover:bg-red-700 disabled:opacity-40"
          >
            {isBusy && <Loader2 className="h-4 w-4 animate-spin" />}
            Create for {selectedDates.length} Day{selectedDates.length === 1 ? '' : 's'}
          </button>
        </div>
      </form>
    </div>
  );
}
