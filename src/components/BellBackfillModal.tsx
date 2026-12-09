import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Bell,
  Check,
  CheckSquare,
  ChevronDown,
  ChevronUp,
  Clock,
  Eye,
  EyeOff,
  ExternalLink,
  Film,
  Filter,
  Folder,
  HardDrive,
  Loader2,
  Plus,
  Search,
  Square,
  UploadCloud,
  X,
} from 'lucide-react';
import {
  applyPlaylistBellBackfillApi,
  checkPlaylistBellBackfillApi,
} from '../lib/api';
import {
  estimateBellBackfillApplyCost,
  estimateBellBackfillCheckCost,
  type ApiCostEstimate,
} from '../lib/apiCost';
import type {
  AutomationConfig,
  BellBackfillApplyResult,
  BellBackfillCheckPayload,
  BellBackfillExcludedVideo,
  BellBackfillFilters,
  BellChannelFolder,
  QuotaUsageSummary,
  StorageMode,
  YouTubePlaylistSummary,
} from '../types';

interface BellBackfillModalProps {
  isOpen: boolean;
  playlists: YouTubePlaylistSummary[];
  initialPlaylistId: string;
  config: AutomationConfig | null;
  bellFolders?: BellChannelFolder[];
  quotaUsage: QuotaUsageSummary | null;
  onClose: () => void;
  onGoToAutomation: () => void;
  onQuotaUpdated: (quota: QuotaUsageSummary) => void;
  onUpdateConfig: (patch: Partial<AutomationConfig>) => Promise<void>;
  onLoadBellFolder?: (folder: BellChannelFolder, merge?: boolean) => Promise<void>;
  onLoadBellFolders?: (folders: BellChannelFolder[], merge?: boolean) => Promise<void>;
  onConfirmApiCost: (estimate: ApiCostEstimate) => Promise<boolean>;
  onCompleted: (result: BellBackfillApplyResult) => Promise<void>;
  onError: (err: unknown) => void;
}

const PRESET_DAYS = [1, 3, 7, 14, 30];

type ResultSortOption = 'newest' | 'oldest' | 'channel' | 'shortest' | 'longest';

function formatDurationBadge(seconds?: number): string | null {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds <= 0) return null;
  const hrs = Math.floor(seconds / 3600);
  const mins = Math.floor((seconds % 3600) / 60);
  const secs = Math.floor(seconds % 60);
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

export function BellBackfillModal({
  isOpen,
  playlists,
  initialPlaylistId,
  config,
  bellFolders = [],
  quotaUsage,
  onClose,
  onGoToAutomation,
  onQuotaUpdated,
  onUpdateConfig,
  onLoadBellFolder,
  onLoadBellFolders,
  onConfirmApiCost,
  onCompleted,
  onError,
}: BellBackfillModalProps) {
  const [targetPlaylistId, setTargetPlaylistId] = useState(initialPlaylistId);
  const [daysInput, setDaysInput] = useState('7');
  const [selectedFolderIds, setSelectedFolderIds] = useState<string[]>([]);
  const [isLoadingFolder, setIsLoadingFolder] = useState(false);
  const [isChecking, setIsChecking] = useState(false);
  const [isApplying, setIsApplying] = useState(false);
  const [isSavingAction, setIsSavingAction] = useState(false);
  const [checkResult, setCheckResult] = useState<BellBackfillCheckPayload | null>(null);
  const [selectedVideoIds, setSelectedVideoIds] = useState<string[]>([]);

  // Filter controls state
  const [filtersOpen, setFiltersOpen] = useState(true);
  const [excludeWatched, setExcludeWatched] = useState(true);
  const [excludeHidden, setExcludeHidden] = useState(true);
  const [excludeShorts, setExcludeShorts] = useState(false);
  const [excludeLivestreams, setExcludeLivestreams] = useState(false);
  const [includeVideoDetails, setIncludeVideoDetails] = useState(false);
  const [excludePlaylistIds, setExcludePlaylistIds] = useState<string[]>([]);
  const [includeKeywords, setIncludeKeywords] = useState('');
  const [excludeKeywords, setExcludeKeywords] = useState('');
  const [minDurationMin, setMinDurationMin] = useState('');
  const [maxDurationMin, setMaxDurationMin] = useState('');
  const [selectedChannelIds, setSelectedChannelIds] = useState<string[] | null>(null);
  const [channelFilterOpen, setChannelFilterOpen] = useState(false);

  // Live result filtering & sorting (0 API)
  const [resultSearch, setResultSearch] = useState('');
  const [resultSort, setResultSort] = useState<ResultSortOption>('newest');
  const [showOtherPlaylistExcluded, setShowOtherPlaylistExcluded] = useState(false);
  const [otherPlaylistExcludedSearch, setOtherPlaylistExcludedSearch] = useState('');

  useEffect(() => {
    if (!isOpen) return;
    setTargetPlaylistId((prev) => {
      if (initialPlaylistId && playlists.some((p) => p.id === initialPlaylistId)) {
        return initialPlaylistId;
      }
      if (prev && playlists.some((p) => p.id === prev)) {
        return prev;
      }
      return playlists[0]?.id || '';
    });
    setSelectedFolderIds((prev) => {
      const validIds = new Set(bellFolders.map((f) => f.id));
      const kept = prev.filter((id) => validIds.has(id));
      if (kept.length > 0) return kept;
      return bellFolders[0]?.id ? [bellFolders[0].id] : [];
    });
  }, [isOpen, initialPlaylistId, playlists, bellFolders]);

  const parsedDays = useMemo(() => {
    const num = Number(daysInput);
    if (!Number.isFinite(num) || num < 1) return 1;
    return Math.min(365, Math.round(num));
  }, [daysInput]);

  const bellChannelIds = config?.bellChannelIds || [];
  const bellCount = bellChannelIds.length;
  const bellChannelsList = useMemo(() => {
    const metaMap = new Map((config?.bellChannels || []).map((c) => [c.channelId, c]));
    return bellChannelIds.map((id) => ({
      channelId: id,
      title: metaMap.get(id)?.title || id,
    }));
  }, [bellChannelIds, config?.bellChannels]);

  const otherPlaylists = useMemo(
    () => playlists.filter((p) => p.id !== targetPlaylistId),
    [playlists, targetPlaylistId]
  );

  const hiddenCount = config?.hiddenVideoIds?.length ?? 0;
  const trackedWatchedCount = config?.watchedVideoIds?.length ?? 0;

  const needsDetailsLookup =
    includeVideoDetails ||
    excludeShorts ||
    excludeLivestreams ||
    (minDurationMin.trim() !== '' && Number(minDurationMin) > 0) ||
    (maxDurationMin.trim() !== '' && Number(maxDurationMin) > 0);

  const activeFilterSummaryCount = useMemo(() => {
    let count = 0;
    if (excludeWatched) count += 1;
    if (excludeHidden) count += 1;
    if (excludeShorts) count += 1;
    if (excludeLivestreams) count += 1;
    if (excludePlaylistIds.length > 0) count += 1;
    if (includeKeywords.trim()) count += 1;
    if (excludeKeywords.trim()) count += 1;
    if (minDurationMin.trim() || maxDurationMin.trim()) count += 1;
    if (selectedChannelIds !== null && selectedChannelIds.length < bellCount) count += 1;
    return count;
  }, [
    excludeWatched,
    excludeHidden,
    excludeShorts,
    excludeLivestreams,
    excludePlaylistIds.length,
    includeKeywords,
    excludeKeywords,
    minDurationMin,
    maxDurationMin,
    selectedChannelIds,
    bellCount,
  ]);

  const visibleResultVideos = useMemo(() => {
    if (!checkResult) return [];
    const q = resultSearch.trim().toLowerCase();
    const filtered = q
      ? checkResult.videosToInput.filter(
          (v) =>
            v.title.toLowerCase().includes(q) || v.channelTitle.toLowerCase().includes(q)
        )
      : [...checkResult.videosToInput];

    filtered.sort((a, b) => {
      if (resultSort === 'oldest') {
        return Date.parse(a.publishedAt) - Date.parse(b.publishedAt);
      }
      if (resultSort === 'channel') {
        return a.channelTitle.localeCompare(b.channelTitle);
      }
      if (resultSort === 'shortest') {
        return (a.durationSeconds ?? 999999) - (b.durationSeconds ?? 999999);
      }
      if (resultSort === 'longest') {
        return (b.durationSeconds ?? -1) - (a.durationSeconds ?? -1);
      }
      return Date.parse(b.publishedAt) - Date.parse(a.publishedAt);
    });
    return filtered;
  }, [checkResult, resultSearch, resultSort]);

  const selectedVideos = useMemo(() => {
    if (!checkResult) return [];
    const idSet = new Set(selectedVideoIds);
    return checkResult.videosToInput.filter((v) => idSet.has(v.videoId));
  }, [checkResult, selectedVideoIds]);

  const estimatedPushTokens = useMemo(() => {
    if (!checkResult || selectedVideos.length === 0) return 0;
    const isLocal = checkResult.playlistStorageSource === 'local';
    const createCost = checkResult.willCreateYouTubePlaylist ? 50 : 0;
    const lookupRefreshCost = isLocal ? 2 : 1;
    return selectedVideos.length * 50 + createCost + lookupRefreshCost;
  }, [checkResult, selectedVideos.length]);

  const activeQuota = checkResult?.quotaUsage || quotaUsage;
  const remainingQuota = activeQuota
    ? Math.max(0, activeQuota.dailyLimit - activeQuota.estimatedUnitsUsed)
    : null;
  const exceedsRemainingQuota =
    remainingQuota !== null && estimatedPushTokens > 0 && estimatedPushTokens > remainingQuota;

  if (!isOpen) return null;

  const buildFiltersPayload = (): BellBackfillFilters => {
    const minVal = minDurationMin.trim() ? Number(minDurationMin) : null;
    const maxVal = maxDurationMin.trim() ? Number(maxDurationMin) : null;
    return {
      excludeWatched,
      excludeHidden,
      excludeShorts,
      excludeLivestreams,
      includeVideoDetails,
      excludePlaylistIds: excludePlaylistIds.filter((id) => id !== targetPlaylistId),
      includeKeywords: includeKeywords.trim(),
      excludeKeywords: excludeKeywords.trim(),
      minDurationMin: minVal !== null && Number.isFinite(minVal) && minVal > 0 ? minVal : null,
      maxDurationMin: maxVal !== null && Number.isFinite(maxVal) && maxVal > 0 ? maxVal : null,
      channelIds:
        selectedChannelIds !== null && selectedChannelIds.length > 0
          ? selectedChannelIds
          : undefined,
    };
  };

  const handleCheck = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (!targetPlaylistId) return;
    if (selectedChannelIds !== null && selectedChannelIds.length === 0) {
      onError(new Error('Select at least one Notification Bell channel in the filters.'));
      return;
    }

    const targetPl = playlists.find((p) => p.id === targetPlaylistId);
    const activeChannels =
      selectedChannelIds !== null ? selectedChannelIds.length : bellCount;
    const checkEstimate = estimateBellBackfillCheckCost(
      targetPl,
      parsedDays,
      activeChannels,
      excludePlaylistIds.filter((id) => id !== targetPlaylistId),
      playlists,
      needsDetailsLookup
    );
    const confirmed = await onConfirmApiCost(checkEstimate);
    if (!confirmed) return;

    setIsChecking(true);
    try {
      const res = await checkPlaylistBellBackfillApi(
        targetPlaylistId,
        parsedDays,
        buildFiltersPayload()
      );
      setCheckResult(res);
      setSelectedVideoIds(res.videosToInput.map((v) => v.videoId));
      setResultSearch('');
      setOtherPlaylistExcludedSearch('');
      setShowOtherPlaylistExcluded(
        res.videosToInput.length === 0 && (res.excludedByOtherPlaylistsVideos?.length ?? 0) > 0
      );
      setFiltersOpen(false);
      onQuotaUpdated(res.quotaUsage);
    } catch (err) {
      onError(err);
    } finally {
      setIsChecking(false);
    }
  };

  const handleApply = async (mode: StorageMode) => {
    if (!checkResult || selectedVideos.length === 0) return;

    const applyEstimate = estimateBellBackfillApplyCost(
      mode,
      checkResult.playlistTitle,
      selectedVideos.length,
      checkResult.willCreateYouTubePlaylist,
      checkResult.playlistStorageSource
    );
    const confirmed = await onConfirmApiCost(applyEstimate);
    if (!confirmed) return;

    setIsApplying(true);
    try {
      const result = await applyPlaylistBellBackfillApi(
        checkResult.playlistId,
        mode,
        selectedVideos
      );
      onQuotaUpdated(result.quotaUsage);
      await onCompleted(result);
      setCheckResult(null);
      setSelectedVideoIds([]);
      onClose();
    } catch (err) {
      onError(err);
    } finally {
      setIsApplying(false);
    }
  };

  const handleHideVideo = async (videoId: string) => {
    if (isSavingAction) return;
    setIsSavingAction(true);
    try {
      const nextHidden = [...new Set([videoId, ...(config?.hiddenVideoIds || [])])].slice(0, 1000);
      await onUpdateConfig({ hiddenVideoIds: nextHidden });
      setCheckResult((prev) =>
        prev
          ? {
              ...prev,
              excludedByHiddenCount: prev.excludedByHiddenCount + 1,
              videosToInput: prev.videosToInput.filter((v) => v.videoId !== videoId),
            }
          : null
      );
      setSelectedVideoIds((prev) => prev.filter((id) => id !== videoId));
    } catch (err) {
      onError(err);
    } finally {
      setIsSavingAction(false);
    }
  };

  const handleMarkVideoWatched = async (videoId: string) => {
    if (isSavingAction) return;
    setIsSavingAction(true);
    try {
      const nextWatched = [...new Set([videoId, ...(config?.watchedVideoIds || [])])].slice(
        0,
        1000
      );
      await onUpdateConfig({ watchedVideoIds: nextWatched });
      setCheckResult((prev) =>
        prev
          ? {
              ...prev,
              excludedByWatchedCount: prev.excludedByWatchedCount + 1,
              videosToInput: prev.videosToInput.filter((v) => v.videoId !== videoId),
            }
          : null
      );
      setSelectedVideoIds((prev) => prev.filter((id) => id !== videoId));
    } catch (err) {
      onError(err);
    } finally {
      setIsSavingAction(false);
    }
  };

  const handleClearHidden = async () => {
    if (isSavingAction || hiddenCount === 0) return;
    setIsSavingAction(true);
    try {
      await onUpdateConfig({ hiddenVideoIds: [] });
    } catch (err) {
      onError(err);
    } finally {
      setIsSavingAction(false);
    }
  };

  const handleClearTrackedWatched = async () => {
    if (isSavingAction || trackedWatchedCount === 0) return;
    setIsSavingAction(true);
    try {
      await onUpdateConfig({ watchedVideoIds: [] });
    } catch (err) {
      onError(err);
    } finally {
      setIsSavingAction(false);
    }
  };

  const allVisibleChecked =
    visibleResultVideos.length > 0 &&
    visibleResultVideos.every((v) => selectedVideoIds.includes(v.videoId));

  const toggleAllVisible = () => {
    const visibleIds = visibleResultVideos.map((v) => v.videoId);
    if (allVisibleChecked) {
      const visibleSet = new Set(visibleIds);
      setSelectedVideoIds((prev) => prev.filter((id) => !visibleSet.has(id)));
    } else {
      setSelectedVideoIds((prev) => [...new Set([...prev, ...visibleIds])]);
    }
  };

  const toggleOne = (videoId: string) => {
    setSelectedVideoIds((prev) =>
      prev.includes(videoId) ? prev.filter((id) => id !== videoId) : [...prev, videoId]
    );
  };

  const handleIncludeOtherPlaylistVideo = (vid: BellBackfillExcludedVideo) => {
    setCheckResult((prev) => {
      if (!prev) return null;
      const { matchedPlaylistTitles: _ignored, ...candidate } = vid;
      const alreadyInList = prev.videosToInput.some((v) => v.videoId === vid.videoId);
      const nextExcluded = (prev.excludedByOtherPlaylistsVideos || []).filter(
        (v) => v.videoId !== vid.videoId
      );
      return {
        ...prev,
        excludedByOtherPlaylistsCount: Math.max(0, prev.excludedByOtherPlaylistsCount - 1),
        excludedByOtherPlaylistsVideos: nextExcluded,
        videosToInput: alreadyInList ? prev.videosToInput : [candidate, ...prev.videosToInput],
      };
    });
    setSelectedVideoIds((prev) => (prev.includes(vid.videoId) ? prev : [vid.videoId, ...prev]));
  };

  const toggleExcludePlaylist = (pid: string) => {
    setExcludePlaylistIds((prev) =>
      prev.includes(pid) ? prev.filter((id) => id !== pid) : [...prev, pid]
    );
  };

  const toggleChannelSelection = (cid: string) => {
    const current = selectedChannelIds ?? bellChannelIds;
    const next = current.includes(cid) ? current.filter((id) => id !== cid) : [...current, cid];
    setSelectedChannelIds(next.length === bellChannelIds.length ? null : next);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="bell-backfill-title"
    >
      <div className="flex max-h-[92vh] w-full max-w-4xl flex-col rounded-xl border border-slate-200 bg-white shadow-xl">
        {/* Modal Header */}
        <div className="flex items-start justify-between gap-4 border-b border-slate-200 px-6 py-4">
          <div className="flex items-start gap-3">
            <div className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-red-50 text-red-600">
              <Bell className="h-5 w-5" />
            </div>
            <div>
              <h2
                id="bell-backfill-title"
                className="font-display text-lg font-semibold text-slate-900"
              >
                Input Missing Bell Videos into Playlist
              </h2>
              <p className="mt-0.5 text-xs text-slate-600">
                Scans your Notification Bell channels within custom days and filters out watched,
                hidden, already-queued, Shorts, live streams, duration, or keyword matches.
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            disabled={isChecking || isApplying}
            className="rounded-lg p-2 text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-700 disabled:opacity-40"
            aria-label="Close"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 space-y-4 overflow-y-auto px-6 py-5">
          {bellCount === 0 && (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-900">
              <div className="flex items-center gap-2">
                <AlertTriangle className="h-4 w-4 shrink-0 text-amber-700" />
                <span>
                  {bellFolders.length > 0
                    ? 'No active bell channels loaded. Pick a saved folder below or open Automation.'
                    : 'Your Notification Bell list is empty. Add your bell channels in Automation first.'}
                </span>
              </div>
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onGoToAutomation();
                }}
                className="rounded-md bg-amber-900 px-3 py-1.5 font-semibold text-white hover:bg-amber-950"
              >
                Open Automation
              </button>
            </div>
          )}

          {bellFolders.length > 0 && (onLoadBellFolders || onLoadBellFolder) && (
            <div className="space-y-2.5 rounded-lg border border-slate-200 bg-white px-3.5 py-3 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="inline-flex items-center gap-1.5 font-semibold text-slate-700">
                    <Folder className="h-3.5 w-3.5 text-amber-500" />
                    Bell Folders in Firebase ({selectedFolderIds.length}/{bellFolders.length} selected):
                  </span>
                  <button
                    type="button"
                    onClick={() => setSelectedFolderIds(bellFolders.map((f) => f.id))}
                    className="font-medium text-slate-600 underline hover:text-slate-900"
                  >
                    Select All
                  </button>
                  <button
                    type="button"
                    onClick={() => setSelectedFolderIds([])}
                    disabled={selectedFolderIds.length === 0}
                    className="font-medium text-slate-600 underline hover:text-slate-900 disabled:opacity-40"
                  >
                    Clear
                  </button>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={
                      selectedFolderIds.length === 0 || isLoadingFolder || isChecking || isApplying
                    }
                    onClick={async () => {
                      const chosen = bellFolders.filter((f) => selectedFolderIds.includes(f.id));
                      if (chosen.length === 0) return;
                      setIsLoadingFolder(true);
                      try {
                        if (onLoadBellFolders) {
                          await onLoadBellFolders(chosen, false);
                        } else if (onLoadBellFolder) {
                          for (let i = 0; i < chosen.length; i += 1) {
                            await onLoadBellFolder(chosen[i], i > 0);
                          }
                        }
                        setSelectedChannelIds(null);
                        setCheckResult(null);
                      } finally {
                        setIsLoadingFolder(false);
                      }
                    }}
                    className="inline-flex h-8 items-center gap-1 rounded-md bg-slate-900 px-3 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-40"
                  >
                    {isLoadingFolder && <Loader2 className="h-3 w-3 animate-spin" />}
                    Load Selected ({selectedFolderIds.length})
                  </button>
                  <button
                    type="button"
                    disabled={
                      selectedFolderIds.length === 0 || isLoadingFolder || isChecking || isApplying
                    }
                    onClick={async () => {
                      const chosen = bellFolders.filter((f) => selectedFolderIds.includes(f.id));
                      if (chosen.length === 0) return;
                      setIsLoadingFolder(true);
                      try {
                        if (onLoadBellFolders) {
                          await onLoadBellFolders(chosen, true);
                        } else if (onLoadBellFolder) {
                          for (const folder of chosen) {
                            await onLoadBellFolder(folder, true);
                          }
                        }
                        setSelectedChannelIds(null);
                        setCheckResult(null);
                      } finally {
                        setIsLoadingFolder(false);
                      }
                    }}
                    className="inline-flex h-8 items-center gap-1 rounded-md border border-slate-300 bg-white px-2.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-40"
                  >
                    + Merge Selected ({selectedFolderIds.length})
                  </button>
                </div>
              </div>

              <div className="flex flex-wrap gap-1.5">
                {bellFolders.map((f) => {
                  const checked = selectedFolderIds.includes(f.id);
                  return (
                    <label
                      key={f.id}
                      className={`inline-flex cursor-pointer items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs font-medium transition-colors ${
                        checked
                          ? 'border-red-300 bg-red-50/60 text-slate-900'
                          : 'border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100'
                      }`}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() =>
                          setSelectedFolderIds((prev) =>
                            prev.includes(f.id)
                              ? prev.filter((id) => id !== f.id)
                              : [...prev, f.id]
                          )
                        }
                        className="h-3.5 w-3.5 rounded border-slate-300 text-red-600 focus:ring-red-600"
                      />
                      <span>{f.name}</span>
                      <span className="font-mono text-[11px] text-slate-500">
                        ({f.channels.length})
                      </span>
                    </label>
                  );
                })}
              </div>
            </div>
          )}

          {/* Step 1, 2 & Filters Form */}
          <form
            onSubmit={handleCheck}
            className="space-y-4 rounded-xl border border-slate-200 bg-slate-50 p-4"
          >
            <div className="grid grid-cols-1 gap-4 md:grid-cols-12">
              <div className="md:col-span-6">
                <label
                  htmlFor="backfill-playlist-select"
                  className="block text-xs font-semibold text-slate-700"
                >
                  1. Certain Playlist to Check
                </label>
                <select
                  id="backfill-playlist-select"
                  value={targetPlaylistId}
                  onChange={(e) => {
                    setTargetPlaylistId(e.target.value);
                    setExcludePlaylistIds((prev) => prev.filter((id) => id !== e.target.value));
                    setCheckResult(null);
                    setSelectedVideoIds([]);
                  }}
                  className="mt-1.5 h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-900 focus:border-red-600 focus:outline-none"
                >
                  {playlists.length === 0 ? (
                    <option value="">No playlists available</option>
                  ) : (
                    playlists.map((pl) => {
                      const isPlLocal =
                        pl.storageSource === 'local' ||
                        pl.id.startsWith('loc_') ||
                        pl.id.startsWith('local_');
                      return (
                        <option key={pl.id} value={pl.id}>
                          {isPlLocal ? '[Local] ' : '[YouTube] '}
                          {pl.title} ({pl.itemCount})
                        </option>
                      );
                    })
                  )}
                </select>
              </div>

              <div className="md:col-span-3">
                <label
                  htmlFor="backfill-days-input"
                  className="block text-xs font-semibold text-slate-700"
                >
                  2. Released Within (Days)
                </label>
                <input
                  id="backfill-days-input"
                  type="number"
                  min={1}
                  max={365}
                  value={daysInput}
                  onChange={(e) => setDaysInput(e.target.value)}
                  className="mt-1.5 h-10 w-full rounded-lg border border-slate-300 bg-white px-3 font-mono text-sm text-slate-900 tabular-nums focus:border-red-600 focus:outline-none"
                />
                <div className="mt-1.5 flex flex-wrap gap-1">
                  {PRESET_DAYS.map((d) => (
                    <button
                      key={d}
                      type="button"
                      onClick={() => setDaysInput(String(d))}
                      className={`rounded px-1.5 py-0.5 font-mono text-[11px] font-medium transition-colors ${
                        parsedDays === d
                          ? 'bg-slate-900 text-white'
                          : 'border border-slate-200 bg-white text-slate-600 hover:bg-slate-100'
                      }`}
                    >
                      {d}d
                    </button>
                  ))}
                </div>
              </div>

              <div className="flex flex-col justify-end md:col-span-3">
                <p className="mb-1.5 text-[11px] text-slate-500">
                  Bell channels:{' '}
                  <strong className="font-mono text-slate-800">
                    {selectedChannelIds === null ? bellCount : selectedChannelIds.length}
                  </strong>
                  {selectedChannelIds !== null ? ` / ${bellCount}` : ''}
                </p>
                <button
                  type="submit"
                  disabled={isChecking || isApplying || !targetPlaylistId || bellCount === 0}
                  className="inline-flex h-10 w-full items-center justify-center gap-2 rounded-lg bg-slate-900 px-4 text-xs font-semibold text-white transition-colors hover:bg-slate-800 disabled:opacity-40"
                >
                  {isChecking ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <Search className="h-4 w-4" />
                  )}
                  {isChecking ? 'Checking...' : 'Check Missing Videos'}
                </button>
              </div>
            </div>

            {/* Collapsible Filters & Exclusions */}
            <div className="rounded-lg border border-slate-200 bg-white">
              <button
                type="button"
                onClick={() => setFiltersOpen((o) => !o)}
                className="flex w-full items-center justify-between px-3.5 py-2.5 text-left text-xs font-semibold text-slate-800 hover:bg-slate-50"
              >
                <span className="inline-flex items-center gap-2">
                  <Filter className="h-3.5 w-3.5 text-slate-500" />
                  Filters &amp; Exclusions
                  <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[11px] font-medium text-slate-600">
                    {activeFilterSummaryCount} active
                  </span>
                  {needsDetailsLookup && (
                    <span className="rounded bg-amber-50 px-1.5 py-0.5 font-mono text-[10px] font-medium text-amber-800">
                      +1 API / 50 videos for length &amp; live status
                    </span>
                  )}
                </span>
                {filtersOpen ? (
                  <ChevronUp className="h-4 w-4 text-slate-500" />
                ) : (
                  <ChevronDown className="h-4 w-4 text-slate-500" />
                )}
              </button>

              {filtersOpen && (
                <div className="space-y-4 border-t border-slate-200 p-3.5 text-xs">
                  {/* Primary Checkboxes */}
                  <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
                    <div className="flex items-start justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50/70 p-2.5">
                      <label className="flex cursor-pointer items-start gap-2">
                        <input
                          type="checkbox"
                          checked={excludeWatched}
                          onChange={(e) => setExcludeWatched(e.target.checked)}
                          className="mt-0.5 h-3.5 w-3.5 rounded border-slate-300 text-red-600"
                        />
                        <span>
                          <span className="block font-semibold text-slate-800">
                            Exclude Watched
                          </span>
                          <span className="text-[11px] text-slate-500">
                            Watched Archive + {trackedWatchedCount} marked
                          </span>
                        </span>
                      </label>
                      {trackedWatchedCount > 0 && (
                        <button
                          type="button"
                          onClick={() => void handleClearTrackedWatched()}
                          disabled={isSavingAction}
                          className="shrink-0 text-[11px] font-medium text-slate-500 underline hover:text-red-600"
                        >
                          Clear
                        </button>
                      )}
                    </div>

                    <div className="flex items-start justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50/70 p-2.5">
                      <label className="flex cursor-pointer items-start gap-2">
                        <input
                          type="checkbox"
                          checked={excludeHidden}
                          onChange={(e) => setExcludeHidden(e.target.checked)}
                          className="mt-0.5 h-3.5 w-3.5 rounded border-slate-300 text-red-600"
                        />
                        <span>
                          <span className="block font-semibold text-slate-800">
                            Exclude Hidden
                          </span>
                          <span className="text-[11px] text-slate-500">
                            {hiddenCount} hidden video{hiddenCount === 1 ? '' : 's'}
                          </span>
                        </span>
                      </label>
                      {hiddenCount > 0 && (
                        <button
                          type="button"
                          onClick={() => void handleClearHidden()}
                          disabled={isSavingAction}
                          className="shrink-0 text-[11px] font-medium text-slate-500 underline hover:text-red-600"
                        >
                          Clear
                        </button>
                      )}
                    </div>

                    <label className="flex cursor-pointer items-start gap-2 rounded-lg border border-slate-200 bg-slate-50/70 p-2.5">
                      <input
                        type="checkbox"
                        checked={excludeShorts}
                        onChange={(e) => setExcludeShorts(e.target.checked)}
                        className="mt-0.5 h-3.5 w-3.5 rounded border-slate-300 text-red-600"
                      />
                      <span>
                        <span className="block font-semibold text-slate-800">Exclude Shorts</span>
                        <span className="text-[11px] text-slate-500">
                          #shorts tag or length ≤ 60s
                        </span>
                      </span>
                    </label>

                    <label className="flex cursor-pointer items-start gap-2 rounded-lg border border-slate-200 bg-slate-50/70 p-2.5">
                      <input
                        type="checkbox"
                        checked={excludeLivestreams}
                        onChange={(e) => setExcludeLivestreams(e.target.checked)}
                        className="mt-0.5 h-3.5 w-3.5 rounded border-slate-300 text-red-600"
                      />
                      <span>
                        <span className="block font-semibold text-slate-800">
                          Exclude Live &amp; Premieres
                        </span>
                        <span className="text-[11px] text-slate-500">
                          Active livestreams &amp; upcoming
                        </span>
                      </span>
                    </label>

                    <label className="flex cursor-pointer items-start gap-2 rounded-lg border border-slate-200 bg-slate-50/70 p-2.5">
                      <input
                        type="checkbox"
                        checked={needsDetailsLookup}
                        disabled={
                          excludeShorts ||
                          excludeLivestreams ||
                          Boolean(minDurationMin.trim()) ||
                          Boolean(maxDurationMin.trim())
                        }
                        onChange={(e) => setIncludeVideoDetails(e.target.checked)}
                        className="mt-0.5 h-3.5 w-3.5 rounded border-slate-300 text-red-600"
                      />
                      <span>
                        <span className="block font-semibold text-slate-800">
                          Show Video Durations
                        </span>
                        <span className="text-[11px] text-slate-500">
                          1 API unit per 50 candidate videos
                        </span>
                      </span>
                    </label>
                  </div>

                  {/* Exclude Already in Other Playlists */}
                  {otherPlaylists.length > 0 && (
                    <div className="rounded-lg border border-slate-200 p-3">
                      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                        <span className="font-semibold text-slate-800">
                          Exclude Videos Already in Other Playlists ({excludePlaylistIds.length}{' '}
                          selected)
                        </span>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => setExcludePlaylistIds(otherPlaylists.map((p) => p.id))}
                            className="text-[11px] font-medium text-slate-600 underline hover:text-slate-900"
                          >
                            Select All
                          </button>
                          <button
                            type="button"
                            onClick={() => setExcludePlaylistIds([])}
                            className="text-[11px] font-medium text-slate-600 underline hover:text-slate-900"
                          >
                            Clear
                          </button>
                        </div>
                      </div>
                      <div className="grid max-h-28 grid-cols-1 gap-1.5 overflow-y-auto sm:grid-cols-2 lg:grid-cols-3">
                        {otherPlaylists.map((pl) => {
                          const isPlLocal =
                            pl.storageSource === 'local' ||
                            pl.id.startsWith('loc_') ||
                            pl.id.startsWith('local_');
                          const checked = excludePlaylistIds.includes(pl.id);
                          return (
                            <label
                              key={pl.id}
                              className={`flex cursor-pointer items-center gap-2 rounded border px-2 py-1 text-[11px] ${
                                checked
                                  ? 'border-red-300 bg-red-50/70 text-slate-900'
                                  : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                              }`}
                            >
                              <input
                                type="checkbox"
                                checked={checked}
                                onChange={() => toggleExcludePlaylist(pl.id)}
                                className="h-3.5 w-3.5 shrink-0 rounded border-slate-300 text-red-600"
                              />
                              <span
                                className={`shrink-0 rounded px-1 py-0.5 font-mono text-[9px] font-semibold ${
                                  isPlLocal
                                    ? 'bg-emerald-100 text-emerald-800'
                                    : 'bg-red-100 text-red-800'
                                }`}
                              >
                                {isPlLocal ? 'LOCAL' : 'YT'}
                              </span>
                              <span className="truncate font-medium">{pl.title}</span>
                              <span className="ml-auto shrink-0 font-mono text-slate-500">
                                {pl.itemCount}
                              </span>
                            </label>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {/* Keywords & Duration Inputs */}
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-12">
                    <div className="sm:col-span-4">
                      <label className="block font-semibold text-slate-700">
                        Include Keywords (comma)
                      </label>
                      <input
                        type="text"
                        value={includeKeywords}
                        onChange={(e) => setIncludeKeywords(e.target.value)}
                        placeholder="e.g. review, podcast, deep dive"
                        className="mt-1 h-9 w-full rounded-lg border border-slate-300 bg-white px-2.5 text-xs text-slate-900 focus:border-red-600 focus:outline-none"
                      />
                    </div>
                    <div className="sm:col-span-4">
                      <label className="block font-semibold text-slate-700">
                        Exclude Keywords (comma)
                      </label>
                      <input
                        type="text"
                        value={excludeKeywords}
                        onChange={(e) => setExcludeKeywords(e.target.value)}
                        placeholder="e.g. trailer, clip, teaser"
                        className="mt-1 h-9 w-full rounded-lg border border-slate-300 bg-white px-2.5 text-xs text-slate-900 focus:border-red-600 focus:outline-none"
                      />
                    </div>
                    <div className="sm:col-span-2">
                      <label className="block font-semibold text-slate-700">
                        Min Length (m)
                      </label>
                      <input
                        type="number"
                        min={0}
                        max={1440}
                        value={minDurationMin}
                        onChange={(e) => setMinDurationMin(e.target.value)}
                        placeholder="0"
                        className="mt-1 h-9 w-full rounded-lg border border-slate-300 bg-white px-2.5 font-mono text-xs text-slate-900 focus:border-red-600 focus:outline-none"
                      />
                    </div>
                    <div className="sm:col-span-2">
                      <label className="block font-semibold text-slate-700">
                        Max Length (m)
                      </label>
                      <input
                        type="number"
                        min={0}
                        max={1440}
                        value={maxDurationMin}
                        onChange={(e) => setMaxDurationMin(e.target.value)}
                        placeholder="Any"
                        className="mt-1 h-9 w-full rounded-lg border border-slate-300 bg-white px-2.5 font-mono text-xs text-slate-900 focus:border-red-600 focus:outline-none"
                      />
                    </div>
                  </div>

                  {/* Specific Bell Channels Selector */}
                  {bellChannelsList.length > 0 && (
                    <div className="rounded-lg border border-slate-200 p-2.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <button
                          type="button"
                          onClick={() => setChannelFilterOpen((o) => !o)}
                          className="inline-flex items-center gap-1.5 font-semibold text-slate-800 hover:text-slate-950"
                        >
                          {channelFilterOpen ? (
                            <ChevronUp className="h-3.5 w-3.5" />
                          ) : (
                            <ChevronDown className="h-3.5 w-3.5" />
                          )}
                          Bell Channels Scope:{' '}
                          <span className="font-mono text-slate-600">
                            {selectedChannelIds === null
                              ? `All ${bellCount}`
                              : `${selectedChannelIds.length} of ${bellCount}`}
                          </span>
                        </button>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => setSelectedChannelIds(null)}
                            className="text-[11px] font-medium text-slate-600 underline hover:text-slate-900"
                          >
                            All
                          </button>
                          <button
                            type="button"
                            onClick={() => setSelectedChannelIds([])}
                            className="text-[11px] font-medium text-slate-600 underline hover:text-slate-900"
                          >
                            None
                          </button>
                        </div>
                      </div>
                      {channelFilterOpen && (
                        <div className="mt-2 grid max-h-28 grid-cols-1 gap-1.5 overflow-y-auto sm:grid-cols-2 lg:grid-cols-3">
                          {bellChannelsList.map((ch) => {
                            const checked =
                              selectedChannelIds === null ||
                              selectedChannelIds.includes(ch.channelId);
                            return (
                              <label
                                key={ch.channelId}
                                className="flex cursor-pointer items-center gap-2 rounded border border-slate-200 bg-slate-50 px-2 py-1 text-[11px] text-slate-700 hover:bg-slate-100"
                              >
                                <input
                                  type="checkbox"
                                  checked={checked}
                                  onChange={() => toggleChannelSelection(ch.channelId)}
                                  className="h-3.5 w-3.5 shrink-0 rounded border-slate-300 text-red-600"
                                />
                                <span className="truncate">{ch.title}</span>
                              </label>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>
          </form>

          {/* Step 3 & 4: Check Summary & Listed Videos */}
          {checkResult && (
            <div className="space-y-4">
              {/* Summary Metrics */}
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                <div className="rounded-lg border border-slate-200 bg-white p-3">
                  <p className="text-[11px] font-medium text-slate-500">Total Videos to Input</p>
                  <p className="mt-1 font-mono text-2xl font-bold text-red-600 tabular-nums">
                    {checkResult.videosToInput.length}
                  </p>
                </div>
                <div className="rounded-lg border border-slate-200 bg-white p-3">
                  <p className="text-[11px] font-medium text-slate-500">Already in Playlist</p>
                  <p className="mt-1 font-mono text-xl font-semibold text-slate-900 tabular-nums">
                    {checkResult.alreadyInPlaylistCount}
                  </p>
                  <p className="text-[11px] text-slate-500">
                    {checkResult.existingVideoCount} total in playlist
                  </p>
                </div>
                <div className="rounded-lg border border-slate-200 bg-white p-3">
                  <p className="text-[11px] font-medium text-slate-500">Bell Channels Checked</p>
                  <p className="mt-1 font-mono text-xl font-semibold text-slate-900 tabular-nums">
                    {checkResult.channelsScanned}
                  </p>
                  <p className="text-[11px] text-slate-500">
                    {checkResult.totalFoundInWindow} found in {checkResult.days}d
                  </p>
                </div>
                <div className="rounded-lg border border-slate-200 bg-white p-3">
                  <p className="text-[11px] font-medium text-slate-500">API Used for Check</p>
                  <p className="mt-1 font-mono text-xl font-semibold text-slate-900 tabular-nums">
                    {checkResult.checkApiUnitsUsed}
                  </p>
                  <p className="text-[11px] text-slate-500">API token units</p>
                </div>
              </div>

              {/* Exclusion Breakdown Bar */}
              {(checkResult.excludedByWatchedCount > 0 ||
                checkResult.excludedByOtherPlaylistsCount > 0 ||
                checkResult.excludedByHiddenCount > 0 ||
                checkResult.excludedByFiltersCount > 0) && (
                <div className="space-y-2 rounded-lg border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-xs text-slate-700">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-semibold text-slate-800">Filtered out:</span>
                    {checkResult.excludedByWatchedCount > 0 && (
                      <span className="rounded bg-white px-2 py-0.5 font-mono text-[11px] ring-1 ring-slate-200">
                        Watched: {checkResult.excludedByWatchedCount}
                      </span>
                    )}
                    {checkResult.excludedByOtherPlaylistsCount > 0 && (
                      <button
                        type="button"
                        onClick={() => setShowOtherPlaylistExcluded((v) => !v)}
                        className={`inline-flex items-center gap-1.5 rounded px-2.5 py-0.5 font-mono text-[11px] font-medium ring-1 transition-colors ${
                          showOtherPlaylistExcluded
                            ? 'bg-slate-900 text-white ring-slate-900'
                            : 'bg-white text-slate-800 ring-slate-300 hover:bg-slate-100'
                        }`}
                        title="Click to inspect videos filtered out because they are in other playlists"
                      >
                        <span>
                          In other playlists: {checkResult.excludedByOtherPlaylistsCount}
                        </span>
                        {showOtherPlaylistExcluded ? (
                          <ChevronUp className="h-3.5 w-3.5" />
                        ) : (
                          <ChevronDown className="h-3.5 w-3.5" />
                        )}
                      </button>
                    )}
                    {checkResult.excludedByHiddenCount > 0 && (
                      <span className="rounded bg-white px-2 py-0.5 font-mono text-[11px] ring-1 ring-slate-200">
                        Hidden: {checkResult.excludedByHiddenCount}
                      </span>
                    )}
                    {checkResult.excludedByFiltersCount > 0 && (
                      <span className="rounded bg-white px-2 py-0.5 font-mono text-[11px] ring-1 ring-slate-200">
                        Shorts/Live/Length/Keywords: {checkResult.excludedByFiltersCount}
                      </span>
                    )}
                  </div>

                  {showOtherPlaylistExcluded &&
                    checkResult.excludedByOtherPlaylistsVideos &&
                    checkResult.excludedByOtherPlaylistsVideos.length > 0 && (() => {
                      const q = otherPlaylistExcludedSearch.trim().toLowerCase();
                      const filteredExcluded = q
                        ? checkResult.excludedByOtherPlaylistsVideos.filter(
                            (v) =>
                              v.title.toLowerCase().includes(q) ||
                              v.channelTitle.toLowerCase().includes(q) ||
                              (v.matchedPlaylistTitles || []).some((t) =>
                                t.toLowerCase().includes(q)
                              )
                          )
                        : checkResult.excludedByOtherPlaylistsVideos;

                      return (
                        <div className="overflow-hidden rounded-lg border border-slate-200 bg-white">
                          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-slate-100/70 px-3 py-2">
                            <span className="font-semibold text-slate-800">
                              Videos already in other playlists ({filteredExcluded.length}
                              {q ? ` / ${checkResult.excludedByOtherPlaylistsVideos.length}` : ''})
                            </span>
                            <div className="flex items-center gap-2">
                              <input
                                type="text"
                                value={otherPlaylistExcludedSearch}
                                onChange={(e) => setOtherPlaylistExcludedSearch(e.target.value)}
                                placeholder="Search title, channel, playlist..."
                                className="h-7 w-48 rounded border border-slate-300 bg-white px-2 text-[11px] text-slate-900 focus:border-red-600 focus:outline-none"
                              />
                              <button
                                type="button"
                                onClick={() => setShowOtherPlaylistExcluded(false)}
                                className="rounded border border-slate-300 bg-white px-2 py-1 text-[11px] font-medium text-slate-600 hover:bg-slate-50"
                              >
                                Hide
                              </button>
                            </div>
                          </div>

                          <ul className="max-h-64 divide-y divide-slate-100 overflow-y-auto">
                            {filteredExcluded.map((vid) => {
                              const pubStr = vid.publishedAt
                                ? new Date(vid.publishedAt).toLocaleString()
                                : '';
                              return (
                                <li
                                  key={vid.videoId}
                                  className="flex items-center justify-between gap-3 px-3 py-2 hover:bg-slate-50"
                                >
                                  <div className="flex min-w-0 flex-1 items-center gap-2.5">
                                    <div className="h-9 w-16 shrink-0 overflow-hidden rounded border border-slate-200 bg-slate-100">
                                      {vid.thumbnailUrl ? (
                                        <img
                                          src={vid.thumbnailUrl}
                                          alt={vid.title}
                                          referrerPolicy="no-referrer"
                                          className="h-full w-full object-cover"
                                        />
                                      ) : (
                                        <div className="flex h-full w-full items-center justify-center text-slate-400">
                                          <Film className="h-3.5 w-3.5" />
                                        </div>
                                      )}
                                    </div>
                                    <div className="min-w-0 flex-1">
                                      <p className="truncate text-xs font-medium text-slate-900">
                                        {vid.title}
                                      </p>
                                      <p className="truncate text-[11px] text-slate-500">
                                        <span>{vid.channelTitle}</span>
                                        {pubStr && (
                                          <>
                                            <span className="mx-1" aria-hidden="true">
                                              ·
                                            </span>
                                            <span className="font-mono tabular-nums">{pubStr}</span>
                                          </>
                                        )}
                                      </p>
                                      {vid.matchedPlaylistTitles &&
                                        vid.matchedPlaylistTitles.length > 0 && (
                                          <div className="mt-1 flex flex-wrap gap-1">
                                            {vid.matchedPlaylistTitles.map((plTitle) => (
                                              <span
                                                key={plTitle}
                                                className="inline-block max-w-[200px] truncate rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-medium text-amber-900"
                                              >
                                                In: {plTitle}
                                              </span>
                                            ))}
                                          </div>
                                        )}
                                    </div>
                                  </div>

                                  <div className="flex shrink-0 items-center gap-1.5">
                                    <button
                                      type="button"
                                      onClick={() => handleIncludeOtherPlaylistVideo(vid)}
                                      title="Include this video anyway (0 API)"
                                      className="inline-flex h-7 items-center gap-1 rounded border border-emerald-200 bg-emerald-50 px-2 text-[11px] font-medium text-emerald-800 hover:bg-emerald-100"
                                    >
                                      <Plus className="h-3 w-3" />
                                      Include
                                    </button>
                                    <a
                                      href={`https://www.youtube.com/watch?v=${encodeURIComponent(vid.videoId)}`}
                                      target="_blank"
                                      rel="noreferrer"
                                      className="inline-flex h-7 items-center rounded border border-slate-200 bg-white px-2 text-[11px] text-slate-600 hover:bg-slate-100"
                                      title="Open video on YouTube"
                                    >
                                      <ExternalLink className="h-3 w-3" />
                                    </a>
                                  </div>
                                </li>
                              );
                            })}
                          </ul>
                        </div>
                      );
                    })()}
                </div>
              )}

              {/* Video List */}
              {checkResult.videosToInput.length === 0 ? (
                <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-5 py-8 text-center">
                  <div className="mx-auto flex h-10 w-10 items-center justify-center rounded-full bg-emerald-100 text-emerald-700">
                    <Check className="h-5 w-5" />
                  </div>
                  <p className="mt-3 text-sm font-semibold text-emerald-950">
                    Nothing left to input!
                  </p>
                  <p className="mt-1 text-xs text-emerald-800">
                    All {checkResult.totalFoundInWindow} video(s) in the last {checkResult.days}{' '}
                    day(s) are either already in &ldquo;{checkResult.playlistTitle}&rdquo; or
                    excluded by your active filters.
                  </p>
                </div>
              ) : (
                <div className="overflow-hidden rounded-xl border border-slate-200 bg-white">
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-slate-50 px-4 py-2.5">
                    <button
                      type="button"
                      onClick={toggleAllVisible}
                      className="inline-flex items-center gap-2 text-xs font-semibold text-slate-700 hover:text-slate-900"
                    >
                      {allVisibleChecked ? (
                        <CheckSquare className="h-4 w-4 text-red-600" />
                      ) : (
                        <Square className="h-4 w-4 text-slate-400" />
                      )}
                      <span>
                        {allVisibleChecked
                          ? `Deselect Shown (${visibleResultVideos.length})`
                          : `Select Shown (${visibleResultVideos.length})`}
                      </span>
                    </button>

                    <div className="flex flex-wrap items-center gap-2">
                      <input
                        type="text"
                        value={resultSearch}
                        onChange={(e) => setResultSearch(e.target.value)}
                        placeholder="Filter results (0 API)..."
                        className="h-8 w-44 rounded-md border border-slate-300 bg-white px-2.5 text-xs text-slate-900 focus:border-red-600 focus:outline-none"
                      />
                      <select
                        value={resultSort}
                        onChange={(e) => setResultSort(e.target.value as ResultSortOption)}
                        className="h-8 rounded-md border border-slate-300 bg-white px-2 text-xs text-slate-700 focus:border-red-600 focus:outline-none"
                      >
                        <option value="newest">Newest released</option>
                        <option value="oldest">Oldest released</option>
                        <option value="channel">Channel A-Z</option>
                        <option value="shortest">Shortest first</option>
                        <option value="longest">Longest first</option>
                      </select>
                      <span className="font-mono text-xs text-slate-600 tabular-nums">
                        Selected: {selectedVideos.length} / {checkResult.videosToInput.length}
                      </span>
                    </div>
                  </div>

                  <ul className="max-h-72 divide-y divide-slate-100 overflow-y-auto">
                    {visibleResultVideos.map((vid) => {
                      const isChecked = selectedVideoIds.includes(vid.videoId);
                      const pubStr = vid.publishedAt
                        ? new Date(vid.publishedAt).toLocaleString()
                        : '';
                      const durationBadge = formatDurationBadge(vid.durationSeconds);
                      const isLive =
                        vid.liveBroadcastContent === 'live' ||
                        vid.liveBroadcastContent === 'upcoming';
                      return (
                        <li
                          key={vid.videoId}
                          className="flex items-center justify-between gap-3 px-4 py-2.5 hover:bg-slate-50"
                        >
                          <div className="flex min-w-0 flex-1 items-center gap-3">
                            <button
                              type="button"
                              onClick={() => toggleOne(vid.videoId)}
                              className="shrink-0 text-slate-400 hover:text-slate-700"
                              aria-label={`Select ${vid.title}`}
                            >
                              {isChecked ? (
                                <CheckSquare className="h-4 w-4 text-red-600" />
                              ) : (
                                <Square className="h-4 w-4" />
                              )}
                            </button>

                            <div className="relative h-11 w-20 shrink-0 overflow-hidden rounded border border-slate-200 bg-slate-100">
                              {vid.thumbnailUrl ? (
                                <img
                                  src={vid.thumbnailUrl}
                                  alt={vid.title}
                                  referrerPolicy="no-referrer"
                                  className="h-full w-full object-cover"
                                />
                              ) : (
                                <div className="flex h-full w-full items-center justify-center text-slate-400">
                                  <Film className="h-4 w-4" />
                                </div>
                              )}
                              {isLive ? (
                                <span className="absolute bottom-0.5 right-0.5 rounded bg-red-600 px-1 py-0.5 font-mono text-[9px] font-bold uppercase text-white">
                                  {vid.liveBroadcastContent}
                                </span>
                              ) : durationBadge ? (
                                <span className="absolute bottom-0.5 right-0.5 inline-flex items-center gap-0.5 rounded bg-slate-950/80 px-1 py-0.5 font-mono text-[9px] font-semibold text-white">
                                  <Clock className="h-2.5 w-2.5" />
                                  {durationBadge}
                                </span>
                              ) : null}
                            </div>

                            <div className="min-w-0 flex-1">
                              <p className="truncate text-sm font-medium text-slate-900">
                                {vid.title}
                              </p>
                              <p className="truncate text-xs text-slate-500">
                                <span>{vid.channelTitle}</span>
                                {pubStr && (
                                  <>
                                    <span className="mx-1.5" aria-hidden="true">
                                      ·
                                    </span>
                                    <span className="font-mono tabular-nums">{pubStr}</span>
                                  </>
                                )}
                              </p>
                            </div>
                          </div>

                          <div className="flex shrink-0 items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => void handleMarkVideoWatched(vid.videoId)}
                              disabled={isSavingAction}
                              title="Mark as Watched & Exclude"
                              className="inline-flex h-8 items-center gap-1 rounded-md border border-slate-200 bg-white px-2 text-[11px] font-medium text-slate-600 hover:border-emerald-300 hover:bg-emerald-50 hover:text-emerald-800 disabled:opacity-40"
                            >
                              <Eye className="h-3.5 w-3.5" />
                              <span className="hidden sm:inline">Watched</span>
                            </button>

                            <button
                              type="button"
                              onClick={() => void handleHideVideo(vid.videoId)}
                              disabled={isSavingAction}
                              title="Hide Video Permanently"
                              className="inline-flex h-8 items-center gap-1 rounded-md border border-slate-200 bg-white px-2 text-[11px] font-medium text-slate-600 hover:border-amber-300 hover:bg-amber-50 hover:text-amber-800 disabled:opacity-40"
                            >
                              <EyeOff className="h-3.5 w-3.5" />
                              <span className="hidden sm:inline">Hide</span>
                            </button>

                            <a
                              href={`https://www.youtube.com/watch?v=${encodeURIComponent(vid.videoId)}`}
                              target="_blank"
                              rel="noreferrer"
                              className="inline-flex h-8 items-center gap-1 rounded-md border border-slate-200 bg-white px-2 text-xs font-medium text-slate-600 hover:bg-slate-100"
                              title="Open video on YouTube"
                            >
                              <ExternalLink className="h-3.5 w-3.5" />
                            </a>
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                </div>
              )}

              {/* Step 5: API Token Cost Breakdown */}
              {selectedVideos.length > 0 && (
                <div className="rounded-xl border border-slate-200 bg-slate-900 px-4 py-3.5 text-white">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <p className="text-xs font-semibold">
                        YouTube Push API Token Estimate
                      </p>
                      <p className="mt-0.5 text-[11px] text-slate-300">
                        {selectedVideos.length} video insert(s) × 50 units
                        {checkResult.willCreateYouTubePlaylist
                          ? ' + 50 units to create YouTube playlist'
                          : ''}
                        {checkResult.playlistStorageSource === 'local'
                          ? ' + 2 read/refresh units'
                          : ' + 1 refresh unit'}
                        {remainingQuota !== null && (
                          <>
                            {' '}
                            · Remaining today:{' '}
                            <span className="font-mono font-semibold text-white">
                              {remainingQuota.toLocaleString()}
                            </span>
                          </>
                        )}
                      </p>
                    </div>
                    <div className="text-right">
                      <span className="font-mono text-lg font-bold tabular-nums text-amber-400">
                        ~{estimatedPushTokens.toLocaleString()} API units
                      </span>
                    </div>
                  </div>
                  {exceedsRemainingQuota && (
                    <p className="mt-2 rounded bg-red-950/80 px-2.5 py-1.5 text-xs text-red-200">
                      Warning: Estimated cost exceeds your remaining daily YouTube quota (
                      {remainingQuota?.toLocaleString()} units left today). Uncheck some videos or
                      input into Local Playlist (0 API units).
                    </p>
                  )}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Footer Actions */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 px-6 py-4">
          <button
            type="button"
            onClick={onClose}
            disabled={isChecking || isApplying}
            className="h-10 rounded-lg border border-slate-300 bg-white px-4 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-40"
          >
            Close
          </button>

          {checkResult && selectedVideos.length > 0 && (
            <div className="flex flex-wrap items-center gap-2.5">
              {checkResult.playlistStorageSource === 'local' && (
                <button
                  type="button"
                  disabled={isApplying || isChecking}
                  onClick={() => void handleApply('local')}
                  className="inline-flex h-10 items-center gap-2 rounded-lg border border-emerald-300 bg-emerald-50 px-4 text-sm font-semibold text-emerald-800 transition-colors hover:bg-emerald-100 disabled:opacity-40"
                >
                  {isApplying ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <HardDrive className="h-4 w-4" />
                  )}
                  Input to Local ({selectedVideos.length} · 0 API)
                </button>
              )}

              <button
                type="button"
                disabled={isApplying || isChecking}
                onClick={() => void handleApply('youtube')}
                className="inline-flex h-10 items-center gap-2 rounded-lg bg-red-600 px-5 text-sm font-semibold text-white transition-colors hover:bg-red-700 disabled:opacity-40"
              >
                {isApplying ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <UploadCloud className="h-4 w-4" />
                )}
                Push to YouTube (~{estimatedPushTokens.toLocaleString()} API units)
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
