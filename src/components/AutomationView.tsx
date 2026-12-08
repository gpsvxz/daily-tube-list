import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Bell,
  Calendar,
  Check,
  ChevronDown,
  ChevronRight,
  Clock,
  Database,
  FileSpreadsheet,
  Folder,
  FolderPlus,
  HardDrive,
  Link2,
  Loader2,
  Pencil,
  Plus,
  RefreshCw,
  Save,
  Search,
  Trash2,
  X,
  Youtube,
} from 'lucide-react';
import {
  fetchSubscriptions,
  importSubscriptionsCsvApi,
  resolveChannelsApi,
  updateConfig,
} from '../lib/api';
import {
  estimateFetchSubscriptionsCost,
  type ApiCostEstimate,
} from '../lib/apiCost';
import type {
  AutomationConfig,
  BellChannelFolder,
  ChannelFilterMode,
  DateFormatOption,
  PlaylistPrivacy,
  QuotaUsageSummary,
  StorageMode,
  YouTubePlaylistSummary,
  YouTubeSubscriptionChannel,
} from '../types';

interface AutomationViewProps {
  config: AutomationConfig;
  quotaUsage: QuotaUsageSummary | null;
  previewPlaylistName: string;
  playlists: YouTubePlaylistSummary[];
  bellFolders: BellChannelFolder[];
  isSyncingBellFirebase?: boolean;
  onConfirmApiCost: (estimate: ApiCostEstimate) => Promise<boolean>;
  onConfigSaved: (
    config: AutomationConfig,
    previewName: string,
    quotaUsage?: QuotaUsageSummary
  ) => void;
  onSaveBellFolder: (
    name: string,
    channels: YouTubeSubscriptionChannel[],
    existingId?: string
  ) => Promise<BellChannelFolder | null>;
  onDeleteBellFolder: (folderId: string) => Promise<void>;
  onActivateBellChannels: (
    channels: YouTubeSubscriptionChannel[],
    options?: { merge?: boolean; folderName?: string; folderNames?: string[] }
  ) => Promise<AutomationConfig | null>;
  onReloadBellFromFirebase: () => Promise<void>;
  onNotify: (message: unknown, type: 'success' | 'error') => void;
}

const DATE_FORMATS: DateFormatOption[] = [
  'YYYY-MM-DD',
  'MMM D, YYYY',
  'YYYY/MM/DD',
  'DD-MM-YYYY',
];

function formatCurrentPacificTime(): string {
  try {
    return new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/Los_Angeles',
      hour: '2-digit',
      minute: '2-digit',
      month: 'short',
      day: 'numeric',
      hour12: true,
    }).format(new Date());
  } catch {
    return '00:00 PT';
  }
}

export function AutomationView({
  config,
  quotaUsage,
  previewPlaylistName,
  playlists,
  bellFolders,
  isSyncingBellFirebase = false,
  onConfirmApiCost,
  onConfigSaved,
  onSaveBellFolder,
  onDeleteBellFolder,
  onActivateBellChannels,
  onReloadBellFromFirebase,
  onNotify,
}: AutomationViewProps) {
  const [draft, setDraft] = useState<AutomationConfig>(config);
  const [livePreview, setLivePreview] = useState(previewPlaylistName);
  const [isSaving, setIsSaving] = useState(false);

  const [subscriptions, setSubscriptions] = useState<YouTubeSubscriptionChannel[]>([]);
  const [loadingSubs, setLoadingSubs] = useState(false);
  const [subsLoaded, setSubsLoaded] = useState(false);
  const [channelQuery, setChannelQuery] = useState('');

  const [handleInput, setHandleInput] = useState('');
  const [resolvingHandles, setResolvingHandles] = useState(false);
  const [importingCsv, setImportingCsv] = useState(false);
  const [newFolderName, setNewFolderName] = useState('');
  const [folderBusyId, setFolderBusyId] = useState<string | null>(null);
  const [renamingFolderId, setRenamingFolderId] = useState<string | null>(null);
  const [renameFolderInput, setRenameFolderInput] = useState('');
  const [selectedFolderIds, setSelectedFolderIds] = useState<string[]>([]);
  const [expandedFolderId, setExpandedFolderId] = useState<string | null>(null);
  const [showQuotaGuide, setShowQuotaGuide] = useState(false);
  const [countdownText, setCountdownText] = useState('');
  const csvInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    const updateCountdown = () => {
      const now = new Date();
      const utcDate = new Date(now.toLocaleString('en-US', { timeZone: 'UTC' }));
      const ptDate = new Date(now.toLocaleString('en-US', { timeZone: 'America/Los_Angeles' }));
      const ptOffsetMs = ptDate.getTime() - utcDate.getTime();

      const ptCurrentMs = now.getTime() + ptOffsetMs;
      const ptCurrentDate = new Date(ptCurrentMs);

      const nextPtMidnight = new Date(
        Date.UTC(
          ptCurrentDate.getUTCFullYear(),
          ptCurrentDate.getUTCMonth(),
          ptCurrentDate.getUTCDate() + 1,
          0,
          0,
          0,
          0
        )
      );

      const nextPtMidnightUtcMs = nextPtMidnight.getTime() - ptOffsetMs;
      const diffMs = Math.max(0, nextPtMidnightUtcMs - now.getTime());

      const totalSecs = Math.floor(diffMs / 1000);
      const hours = Math.floor(totalSecs / 3600);
      const minutes = Math.floor((totalSecs % 3600) / 60);
      const seconds = totalSecs % 60;

      setCountdownText(`${hours}h ${minutes}m ${seconds}s`);
    };

    updateCountdown();
    const timer = setInterval(updateCountdown, 1000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    setDraft(config);
    setLivePreview(previewPlaylistName);
  }, [config, previewPlaylistName]);

  const mergedChannelDirectory = useMemo(() => {
    const map = new Map<string, YouTubeSubscriptionChannel>();
    for (const ch of draft.bellChannels || []) {
      map.set(ch.channelId, ch);
    }
    for (const folder of bellFolders) {
      for (const ch of folder.channels) {
        if (!map.has(ch.channelId)) {
          map.set(ch.channelId, ch);
        }
      }
    }
    for (const ch of subscriptions) {
      map.set(ch.channelId, ch);
    }
    return [...map.values()];
  }, [draft.bellChannels, bellFolders, subscriptions]);

  const channelFolderNames = useMemo(() => {
    const map = new Map<string, string[]>();
    for (const folder of bellFolders) {
      for (const ch of folder.channels) {
        const list = map.get(ch.channelId) || [];
        list.push(folder.name);
        map.set(ch.channelId, list);
      }
    }
    return map;
  }, [bellFolders]);

  useEffect(() => {
    const validIds = new Set(bellFolders.map((f) => f.id));
    setSelectedFolderIds((prev) => prev.filter((id) => validIds.has(id)));
    setExpandedFolderId((prev) => (prev && validIds.has(prev) ? prev : null));
  }, [bellFolders]);

  const loadSubscriptions = async (refresh = false) => {
    const confirmed = await onConfirmApiCost(estimateFetchSubscriptionsCost());
    if (!confirmed) return;

    setLoadingSubs(true);
    try {
      const res = await fetchSubscriptions(refresh);
      setSubscriptions(res.subscriptions);
      setSubsLoaded(true);

      // Enrich saved bellChannels metadata from fetched subscriptions
      const subMap = new Map(res.subscriptions.map((s) => [s.channelId, s]));
      setDraft((prev) => ({
        ...prev,
        bellChannels: prev.bellChannelIds.map(
          (id) =>
            subMap.get(id) ||
            prev.bellChannels?.find((c) => c.channelId === id) || {
              channelId: id,
              title: id,
              description: '',
              thumbnailUrl: '',
            }
        ),
      }));
    } catch (err) {
      onNotify(err, 'error');
    } finally {
      setLoadingSubs(false);
    }
  };

  const handleResolveInputs = async () => {
    const parts = handleInput
      .split(/[\n,]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (parts.length === 0) return;

    setResolvingHandles(true);
    try {
      const res = await resolveChannelsApi(parts);
      if (res.channels.length > 0) {
        setSubscriptions((prev) => {
          const map = new Map(prev.map((c) => [c.channelId, c]));
          for (const ch of res.channels) map.set(ch.channelId, ch);
          return [...map.values()];
        });
        setDraft((prev) => {
          const idSet = new Set(prev.bellChannelIds);
          const metaMap = new Map((prev.bellChannels || []).map((c) => [c.channelId, c]));
          for (const ch of res.channels) {
            idSet.add(ch.channelId);
            metaMap.set(ch.channelId, ch);
          }
          return {
            ...prev,
            channelFilterMode: 'bell_only',
            bellChannelIds: [...idSet],
            bellChannels: [...metaMap.values()],
          };
        });
        setHandleInput('');
      }

      if (res.unresolved.length > 0 && res.channels.length === 0) {
        onNotify(
          `Could not resolve ${res.unresolved.join(', ')}. Use @handle, full youtube.com channel URL, or UC... channel ID.`,
          'error'
        );
      } else if (res.unresolved.length > 0) {
        onNotify(
          `Added ${res.channels.length} channel(s). Could not resolve: ${res.unresolved.join(', ')}. Click Save Settings to persist.`,
          'success'
        );
      } else {
        onNotify(
          `Added ${res.channels.length} bell channel(s) using 0 API quota. Click Save Settings to persist.`,
          'success'
        );
      }
    } catch (err) {
      onNotify(err, 'error');
    } finally {
      setResolvingHandles(false);
    }
  };

  const handleCsvFileSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setImportingCsv(true);
    try {
      const text = await file.text();
      const res = await importSubscriptionsCsvApi(text);
      setSubscriptions(res.channels);
      setSubsLoaded(true);
      onNotify(
        `Loaded ${res.channels.length} subscribed channel(s) from CSV using 0 API quota. Check your bell channels below and click Save Settings.`,
        'success'
      );
    } catch (err) {
      onNotify(err, 'error');
    } finally {
      setImportingCsv(false);
    }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsSaving(true);
    try {
      const directoryMap = new Map(mergedChannelDirectory.map((c) => [c.channelId, c]));
      const persistedBellChannels = draft.bellChannelIds.map(
        (id) =>
          directoryMap.get(id) || {
            channelId: id,
            title: id,
            description: '',
            thumbnailUrl: '',
          }
      );

      const res = await updateConfig({
        storageMode: draft.storageMode,
        playlistTemplate: draft.playlistTemplate,
        dateFormat: draft.dateFormat,
        timezone: draft.timezone,
        lookbackHours: draft.lookbackHours,
        playlistPrivacy: draft.playlistPrivacy,
        targetWatchedPlaylistId: draft.targetWatchedPlaylistId,
        targetWatchedPlaylistTitle: draft.targetWatchedPlaylistTitle,
        scheduleEnabled: draft.scheduleEnabled,
        scheduleTime: draft.scheduleTime,
        autoCheckMidnightPtOnly: draft.autoCheckMidnightPtOnly,
        autoCleanupEmptySource: draft.autoCleanupEmptySource,
        channelFilterMode: draft.channelFilterMode,
        bellChannelIds: draft.bellChannelIds,
        bellChannels: persistedBellChannels,
        excludedChannelIds: draft.excludedChannelIds,
      });
      onConfigSaved(res.config, res.previewPlaylistName, res.quotaUsage);
      setLivePreview(res.previewPlaylistName);
      onNotify('Daily automation settings saved.', 'success');
    } catch (err) {
      onNotify(err, 'error');
    } finally {
      setIsSaving(false);
    }
  };

  const getDraftSelectedChannels = (): YouTubeSubscriptionChannel[] => {
    const dirMap = new Map(mergedChannelDirectory.map((c) => [c.channelId, c]));
    return draft.bellChannelIds.map(
      (id) =>
        dirMap.get(id) || {
          channelId: id,
          title: id,
          description: '',
          thumbnailUrl: '',
        }
    );
  };

  const handleSaveActiveBellToFirebase = async () => {
    setFolderBusyId('__active__');
    try {
      const channelsToSave = getDraftSelectedChannels();
      const updated = await onActivateBellChannels(channelsToSave, { merge: false });
      if (updated) {
        setDraft(updated);
      }
    } finally {
      setFolderBusyId(null);
    }
  };

  const handleCreateBellFolder = async () => {
    const cleanName = newFolderName.trim();
    if (!cleanName) return;
    const channels = getDraftSelectedChannels();
    setFolderBusyId('__create__');
    try {
      const created = await onSaveBellFolder(cleanName, channels);
      if (created) {
        setNewFolderName('');
      }
    } finally {
      setFolderBusyId(null);
    }
  };

  const handleLoadFolder = async (folder: BellChannelFolder, merge: boolean) => {
    setFolderBusyId(folder.id);
    try {
      const updated = await onActivateBellChannels(folder.channels, {
        merge,
        folderName: folder.name,
      });
      if (updated) {
        setDraft(updated);
      }
    } finally {
      setFolderBusyId(null);
    }
  };

  const toggleFolderSelection = (folderId: string) => {
    setSelectedFolderIds((prev) =>
      prev.includes(folderId) ? prev.filter((id) => id !== folderId) : [...prev, folderId]
    );
  };

  const handleLoadSelectedFolders = async (merge: boolean) => {
    const chosen = bellFolders.filter((f) => selectedFolderIds.includes(f.id));
    if (chosen.length === 0) return;
    setFolderBusyId('__batch__');
    try {
      const combined = chosen.flatMap((f) => f.channels);
      const updated = await onActivateBellChannels(combined, {
        merge,
        folderNames: chosen.map((f) => f.name),
      });
      if (updated) {
        setDraft(updated);
      }
    } finally {
      setFolderBusyId(null);
    }
  };

  const handleAddCheckedToFolder = async (folder: BellChannelFolder) => {
    const checked = getDraftSelectedChannels();
    if (checked.length === 0) {
      onNotify('Check at least 1 channel below first to add it to this folder.', 'error');
      return;
    }
    const mergedMap = new Map<string, YouTubeSubscriptionChannel>();
    for (const ch of folder.channels) mergedMap.set(ch.channelId, ch);
    for (const ch of checked) mergedMap.set(ch.channelId, ch);
    setFolderBusyId(folder.id);
    try {
      await onSaveBellFolder(folder.name, [...mergedMap.values()].slice(0, 500), folder.id);
    } finally {
      setFolderBusyId(null);
    }
  };

  const handleRemoveChannelFromFolder = async (
    folder: BellChannelFolder,
    channelId: string
  ) => {
    const nextChannels = folder.channels.filter((c) => c.channelId !== channelId);
    setFolderBusyId(folder.id);
    try {
      await onSaveBellFolder(folder.name, nextChannels, folder.id);
    } finally {
      setFolderBusyId(null);
    }
  };

  const handleUpdateFolderWithDraft = async (folder: BellChannelFolder) => {
    const channels = getDraftSelectedChannels();
    setFolderBusyId(folder.id);
    try {
      await onSaveBellFolder(folder.name, channels, folder.id);
    } finally {
      setFolderBusyId(null);
    }
  };

  const handleConfirmRenameFolder = async (folder: BellChannelFolder) => {
    const clean = renameFolderInput.trim();
    if (!clean) {
      setRenamingFolderId(null);
      return;
    }
    setFolderBusyId(folder.id);
    try {
      await onSaveBellFolder(clean, folder.channels, folder.id);
      setRenamingFolderId(null);
    } finally {
      setFolderBusyId(null);
    }
  };

  const handleDeleteFolder = async (folder: BellChannelFolder) => {
    setFolderBusyId(folder.id);
    try {
      await onDeleteBellFolder(folder.id);
    } finally {
      setFolderBusyId(null);
    }
  };

  const toggleChannel = (channel: YouTubeSubscriptionChannel) => {
    const channelId = channel.channelId;
    setDraft((prev) => {
      if (prev.channelFilterMode === 'bell_only') {
        const isChecked = prev.bellChannelIds.includes(channelId);
        const nextIds = isChecked
          ? prev.bellChannelIds.filter((id) => id !== channelId)
          : [...prev.bellChannelIds, channelId];
        const metaMap = new Map((prev.bellChannels || []).map((c) => [c.channelId, c]));
        if (isChecked) {
          metaMap.delete(channelId);
        } else {
          metaMap.set(channelId, channel);
        }
        return {
          ...prev,
          bellChannelIds: nextIds,
          bellChannels: nextIds
            .map((id) => metaMap.get(id))
            .filter((c): c is YouTubeSubscriptionChannel => Boolean(c)),
        };
      }

      const isExcluded = prev.excludedChannelIds.includes(channelId);
      return {
        ...prev,
        excludedChannelIds: isExcluded
          ? prev.excludedChannelIds.filter((id) => id !== channelId)
          : [...prev.excludedChannelIds, channelId],
      };
    });
  };

  const filteredSubs = mergedChannelDirectory.filter(
    (sub) =>
      sub.title.toLowerCase().includes(channelQuery.toLowerCase()) ||
      sub.channelId.toLowerCase().includes(channelQuery.toLowerCase())
  );

  const selectAllFiltered = () => {
    const visibleIds = filteredSubs.map((s) => s.channelId);
    setDraft((prev) => {
      if (prev.channelFilterMode === 'bell_only') {
        const mergedIds = [...new Set([...prev.bellChannelIds, ...visibleIds])];
        const dirMap = new Map(mergedChannelDirectory.map((c) => [c.channelId, c]));
        return {
          ...prev,
          bellChannelIds: mergedIds,
          bellChannels: mergedIds.map(
            (id) =>
              dirMap.get(id) || {
                channelId: id,
                title: id,
                description: '',
                thumbnailUrl: '',
              }
          ),
        };
      }
      const visibleSet = new Set(visibleIds);
      return {
        ...prev,
        excludedChannelIds: prev.excludedChannelIds.filter((id) => !visibleSet.has(id)),
      };
    });
  };

  const clearAllFiltered = () => {
    const visibleSet = new Set(filteredSubs.map((s) => s.channelId));
    setDraft((prev) => {
      if (prev.channelFilterMode === 'bell_only') {
        const nextIds = prev.bellChannelIds.filter((id) => !visibleSet.has(id));
        return {
          ...prev,
          bellChannelIds: nextIds,
          bellChannels: (prev.bellChannels || []).filter((c) => !visibleSet.has(c.channelId)),
        };
      }
      const merged = new Set([...prev.excludedChannelIds, ...visibleSet]);
      return { ...prev, excludedChannelIds: [...merged] };
    });
  };

  const detectedTz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  const currentPacificTime = formatCurrentPacificTime();
  const quotaPct = quotaUsage
    ? Math.min(100, Math.round((quotaUsage.estimatedUnitsUsed / Math.max(1, quotaUsage.dailyLimit)) * 100))
    : 0;

  return (
    <form onSubmit={handleSave} className="space-y-8">
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-200 pb-6">
        <div>
          <h1 className="font-display text-2xl font-bold tracking-tight text-slate-900">
            Daily Sync &amp; Storage Rules
          </h1>
          <p className="mt-1 text-sm text-slate-600">
            Run unlimited daily playlists with Local Queues (0 YouTube API quota) or sync directly
            to your YouTube account playlists.
          </p>
        </div>
        <button
          type="submit"
          disabled={isSaving}
          className="inline-flex h-10 items-center gap-2 whitespace-nowrap shrink-0 rounded-lg bg-red-600 px-5 text-sm font-semibold text-white transition-colors hover:bg-red-700 focus-visible:outline-2 focus-visible:outline-red-600 disabled:opacity-50"
        >
          {isSaving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
          {isSaving ? 'Saving...' : 'Save Settings'}
        </button>
      </div>

      {/* Storage Mode & API Quota Tracker */}
      <section className="rounded-xl border border-slate-200 bg-white p-6">
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-100 pb-4">
          <div className="flex items-center gap-2.5">
            <HardDrive className="h-4 w-4 text-red-600" />
            <h2 className="font-display text-base font-semibold text-slate-900">
              Queue Storage Mode &amp; Daily YouTube API Quota
            </h2>
          </div>
          {quotaUsage && (
            <span className="font-mono text-xs text-slate-600 tabular-nums">
              {quotaUsage.estimatedUnitsUsed.toLocaleString()} /{' '}
              {quotaUsage.dailyLimit.toLocaleString()} units today PT · {quotaUsage.writesToday}{' '}
              playlist edits
            </span>
          )}
        </div>

        <div className="mt-5 grid grid-cols-1 gap-4 md:grid-cols-2">
          {(
            [
              {
                id: 'local',
                title: 'Local Queues (No API Limit · 0 Quota)',
                desc: 'Scans your bell channels via free YouTube RSS feeds and stores daily playlists locally on the server. Unlimited syncs, moves, and removals — and you can push any playlist to YouTube in 1 click.',
                icon: HardDrive,
              },
              {
                id: 'youtube',
                title: 'Direct YouTube Account Playlists',
                desc: 'Creates and edits playlists directly inside your YouTube account. Google enforces a 10,000 units/day default project quota (50 units per video add/remove, ~200 playlist edits/day).',
                icon: Youtube,
              },
            ] as Array<{
              id: StorageMode;
              title: string;
              desc: string;
              icon: typeof HardDrive;
            }>
          ).map((mode) => {
            const Icon = mode.icon;
            const active = draft.storageMode === mode.id;
            return (
              <button
                key={mode.id}
                type="button"
                onClick={() => setDraft({ ...draft, storageMode: mode.id })}
                className={`flex items-start gap-3.5 rounded-xl border p-4 text-left transition-colors ${
                  active
                    ? 'border-red-600 bg-red-50/40'
                    : 'border-slate-200 bg-white hover:bg-slate-50'
                }`}
              >
                <span
                  className={`mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg ${
                    active ? 'bg-red-600 text-white' : 'bg-slate-100 text-slate-600'
                  }`}
                >
                  <Icon className="h-4 w-4" />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-semibold text-slate-900">{mode.title}</span>
                  <span className="mt-1 block text-xs leading-relaxed text-slate-600">
                    {mode.desc}
                  </span>
                </span>
              </button>
            );
          })}
        </div>

        {quotaUsage && (
          <div className="mt-5 rounded-lg border border-slate-200 bg-slate-50 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <span className="font-semibold text-slate-700">
                Estimated YouTube Data API v3 Quota Used ({quotaUsage.datePt} PT)
              </span>
              <span className="font-mono font-semibold text-slate-900 tabular-nums">
                {quotaPct}% ({quotaUsage.estimatedUnitsUsed.toLocaleString()} /{' '}
                {quotaUsage.dailyLimit.toLocaleString()})
              </span>
            </div>
            <div className="mt-2 h-2 w-full overflow-hidden rounded-full bg-slate-200">
              <div
                className={`h-full transition-all duration-300 ${
                  quotaPct >= 85
                    ? 'bg-red-600'
                    : quotaPct >= 60
                    ? 'bg-amber-500'
                    : 'bg-slate-900'
                }`}
                style={{ width: `${quotaPct}%` }}
              />
            </div>

            <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs text-slate-600">
                Quota resets in{' '}
                <strong className="font-mono font-semibold text-slate-900">
                  {countdownText}
                </strong>{' '}
                (Midnight Pacific Time)
              </span>
              <button
                type="button"
                onClick={() => setShowQuotaGuide((v) => !v)}
                className="inline-flex items-center gap-1 text-xs font-semibold text-red-700 hover:text-red-800"
              >
                {showQuotaGuide ? (
                  <ChevronDown className="h-3.5 w-3.5" />
                ) : (
                  <ChevronRight className="h-3.5 w-3.5" />
                )}
                How to request a higher YouTube API quota
              </button>
            </div>

            {showQuotaGuide && (
              <ol className="mt-3 space-y-1.5 border-t border-slate-200 pt-3 text-xs text-slate-700">
                <li>
                  1. Open Google Cloud Console and go to{' '}
                  <span className="font-medium text-slate-900">
                    APIs &amp; Services -&gt; Enabled APIs &amp; Services -&gt; YouTube Data API v3
                  </span>
                  .
                </li>
                <li>
                  2. Click the <span className="font-medium text-slate-900">Quotas &amp; System Limits</span>{' '}
                  tab and locate <span className="font-mono">Queries per day</span> (default 10,000).
                </li>
                <li>
                  3. Select the checkbox next to Queries per day, click{' '}
                  <span className="font-medium text-slate-900">Edit Quotas</span>, enter your desired
                  daily limit, and submit Google&apos;s quota extension compliance form.
                </li>
                <li>
                  4. Meanwhile, keep <span className="font-medium text-slate-900">Local Queues</span>{' '}
                  selected above for unlimited daily feeds with zero quota cost.
                </li>
              </ol>
            )}
          </div>
        )}
      </section>

      <div className="grid grid-cols-1 gap-8 lg:grid-cols-2">
        {/* Column 1: Dated Playlist Naming */}
        <section className="rounded-xl border border-slate-200 bg-white p-6">
          <div className="flex items-center gap-2.5 border-b border-slate-100 pb-4">
            <Calendar className="h-4 w-4 text-slate-500" />
            <h2 className="font-display text-base font-semibold text-slate-900">
              Dated Playlist Naming
            </h2>
          </div>

          <div className="mt-5 space-y-5">
            <div>
              <label
                htmlFor="playlist-template"
                className="block text-sm font-medium text-slate-700"
              >
                Playlist Title Template
              </label>
              <input
                id="playlist-template"
                type="text"
                value={draft.playlistTemplate}
                onChange={(e) => setDraft({ ...draft, playlistTemplate: e.target.value })}
                placeholder="Daily Feed · {{date}}"
                className="mt-1.5 h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-900 focus:border-red-600 focus:outline-none"
              />
              <p className="mt-1.5 text-xs text-slate-500">
                Use <code className="font-mono text-slate-700">{'{{date}}'}</code> to place the
                formatted date anywhere in the title.
              </p>
            </div>

            <div>
              <span className="block text-sm font-medium text-slate-700">Date Format</span>
              <div className="mt-1.5 grid grid-cols-2 gap-2">
                {DATE_FORMATS.map((fmt) => (
                  <button
                    key={fmt}
                    type="button"
                    onClick={() => setDraft({ ...draft, dateFormat: fmt })}
                    className={`h-10 whitespace-nowrap rounded-lg border px-3 font-mono text-xs font-medium transition-colors ${
                      draft.dateFormat === fmt
                        ? 'border-red-600 bg-red-50 text-red-700'
                        : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                    }`}
                  >
                    {fmt}
                  </button>
                ))}
              </div>
            </div>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div>
                <label
                  htmlFor="playlist-privacy"
                  className="block text-sm font-medium text-slate-700"
                >
                  YouTube Export Visibility
                </label>
                <select
                  id="playlist-privacy"
                  value={draft.playlistPrivacy}
                  onChange={(e) =>
                    setDraft({ ...draft, playlistPrivacy: e.target.value as PlaylistPrivacy })
                  }
                  className="mt-1.5 h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-900 focus:border-red-600 focus:outline-none"
                >
                  <option value="private">Private (Only you)</option>
                  <option value="unlisted">Unlisted</option>
                  <option value="public">Public</option>
                </select>
              </div>

              <div>
                <label
                  htmlFor="schedule-timezone"
                  className="block text-sm font-medium text-slate-700"
                >
                  Calendar Day Timezone
                </label>
                <div className="mt-1.5 flex gap-2">
                  <input
                    id="schedule-timezone"
                    type="text"
                    value={draft.timezone}
                    onChange={(e) => setDraft({ ...draft, timezone: e.target.value })}
                    className="h-10 w-full rounded-lg border border-slate-300 bg-white px-3 font-mono text-xs text-slate-900 focus:border-red-600 focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => setDraft({ ...draft, timezone: detectedTz })}
                    className="h-10 whitespace-nowrap shrink-0 rounded-lg border border-slate-300 bg-white px-3 text-xs font-medium text-slate-700 hover:bg-slate-50"
                  >
                    Local
                  </button>
                </div>
              </div>
            </div>

            <div className="rounded-lg border border-slate-200 bg-slate-50 px-4 py-3">
              <p className="text-xs font-medium text-slate-500">
                Strict Daily Match &amp; Title Preview
              </p>
              <p className="mt-1 font-mono text-sm font-medium text-slate-900">{livePreview}</p>
              <p className="mt-1 text-xs text-slate-500">
                Only videos uploaded on that exact calendar date ({draft.timezone}) are added to
                the playlist for that day.
              </p>
            </div>
          </div>
        </section>

        {/* Column 2: Background Scheduler & Move Target */}
        <section className="rounded-xl border border-slate-200 bg-white p-6">
          <div className="flex items-center gap-2.5 border-b border-slate-100 pb-4">
            <Clock className="h-4 w-4 text-slate-500" />
            <h2 className="font-display text-base font-semibold text-slate-900">
              Midnight PT Auto-Check &amp; Archive Target
            </h2>
          </div>

          <div className="mt-5 space-y-5">
            <label className="flex cursor-pointer items-start justify-between gap-4 rounded-lg border border-slate-200 bg-slate-50 p-4">
              <div>
                <span className="block text-sm font-semibold text-slate-900">
                  Run Daily Auto-Check After Quota Reset
                </span>
                <span className="mt-0.5 block text-xs leading-relaxed text-slate-600">
                  Automatically runs once per day while your session is open. Current Pacific Time:{' '}
                  <span className="font-mono font-medium text-slate-800">{currentPacificTime}</span>
                </span>
              </div>
              <input
                type="checkbox"
                checked={draft.scheduleEnabled}
                onChange={(e) => setDraft({ ...draft, scheduleEnabled: e.target.checked })}
                className="mt-1 h-4 w-4 shrink-0 rounded border-slate-300 text-red-600 focus:ring-red-600"
              />
            </label>

            <label className="flex cursor-pointer items-start justify-between gap-4 rounded-lg border border-slate-200 bg-white p-4">
              <div>
                <span className="block text-sm font-semibold text-slate-900">
                  Midnight Pacific Time Only (00:05 PT after API quota reset)
                </span>
                <span className="mt-0.5 block text-xs leading-relaxed text-slate-600">
                  When enabled, auto-check triggers only between 00:05 and 01:30 America/Los_Angeles
                  right after YouTube resets your daily quota, and compiles the completed day&apos;s
                  uploads.
                </span>
              </div>
              <input
                type="checkbox"
                checked={draft.autoCheckMidnightPtOnly}
                onChange={(e) =>
                  setDraft({ ...draft, autoCheckMidnightPtOnly: e.target.checked })
                }
                className="mt-1 h-4 w-4 shrink-0 rounded border-slate-300 text-red-600 focus:ring-red-600"
              />
            </label>

            {!draft.autoCheckMidnightPtOnly && (
              <div>
                <label
                  htmlFor="schedule-time"
                  className="block text-sm font-medium text-slate-700"
                >
                  Custom Daily Run Time ({draft.timezone})
                </label>
                <input
                  id="schedule-time"
                  type="time"
                  value={draft.scheduleTime}
                  onChange={(e) => setDraft({ ...draft, scheduleTime: e.target.value })}
                  className="mt-1.5 h-10 w-full rounded-lg border border-slate-300 bg-white px-3 font-mono text-sm text-slate-900 tabular-nums focus:border-red-600 focus:outline-none"
                />
              </div>
            )}

            <div>
              <label
                htmlFor="watched-target"
                className="block text-sm font-medium text-slate-700"
              >
                Default Watched Archive Playlist
              </label>
              <select
                id="watched-target"
                value={draft.targetWatchedPlaylistId}
                onChange={(e) => setDraft({ ...draft, targetWatchedPlaylistId: e.target.value })}
                className="mt-1.5 h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-900 focus:border-red-600 focus:outline-none"
              >
                <option value="">Create / choose when moving videos</option>
                {playlists.map((pl) => (
                  <option key={pl.id} value={pl.id}>
                    {pl.title} ({pl.itemCount} videos)
                  </option>
                ))}
              </select>
            </div>

            <label className="flex cursor-pointer items-start gap-3 pt-1">
              <input
                type="checkbox"
                checked={draft.autoCleanupEmptySource}
                onChange={(e) =>
                  setDraft({ ...draft, autoCleanupEmptySource: e.target.checked })
                }
                className="mt-0.5 h-4 w-4 shrink-0 rounded border-slate-300 text-red-600 focus:ring-red-600"
              />
              <span className="text-sm text-slate-700">
                Automatically remove a daily playlist if moving its last watched video leaves it
                empty
              </span>
            </label>
          </div>
        </section>
      </div>

      {/* Notification Bell Channels */}
      <section className="rounded-xl border border-slate-200 bg-white p-6">
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-100 pb-4">
          <div className="flex items-start gap-2.5">
            <Bell className="mt-0.5 h-4 w-4 shrink-0 text-red-600" />
            <div>
              <h2 className="font-display text-base font-semibold text-slate-900">
                Notification Bell Channels
              </h2>
              <p className="mt-0.5 text-xs text-slate-600">
                Add channels with 0 YouTube quota via @handle, channel URL, or Google Takeout{' '}
                <code className="font-mono">subscriptions.csv</code> — or load from your YouTube
                account.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <input
              ref={csvInputRef}
              type="file"
              accept=".csv,text/csv"
              onChange={(e) => void handleCsvFileSelected(e)}
              className="hidden"
            />
            <button
              type="button"
              onClick={() => csvInputRef.current?.click()}
              disabled={importingCsv}
              className="inline-flex h-10 items-center gap-2 whitespace-nowrap shrink-0 rounded-lg border border-slate-300 bg-white px-3.5 text-sm font-medium text-slate-700 transition-colors hover:bg-slate-50 disabled:opacity-50"
            >
              {importingCsv ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <FileSpreadsheet className="h-4 w-4 text-emerald-600" />
              )}
              Import Takeout CSV (0 Quota)
            </button>

            <button
              type="button"
              onClick={() => void loadSubscriptions(subsLoaded)}
              disabled={loadingSubs}
              className="inline-flex h-10 items-center gap-2 whitespace-nowrap shrink-0 rounded-lg border border-slate-300 bg-white px-4 text-sm font-medium text-slate-700 transition-colors hover:bg-slate-50 disabled:opacity-50"
            >
              {loadingSubs ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <RefreshCw className="h-4 w-4" />
              )}
              {subsLoaded ? 'Refresh Subscriptions' : 'Load Subscribed Channels'}
            </button>
          </div>
        </div>

        {/* 0-Quota @handle / Channel URL input */}
        <div className="mt-4 flex flex-wrap items-center gap-2.5">
          <div className="relative min-w-[240px] flex-1">
            <Link2 className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <input
              type="text"
              value={handleInput}
              onChange={(e) => setHandleInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  void handleResolveInputs();
                }
              }}
              placeholder="Add channels by @handle, URL, or UC... ID (comma-separated, 0 quota)"
              className="h-10 w-full rounded-lg border border-slate-300 bg-white pl-9 pr-3 text-sm text-slate-900 focus:border-red-600 focus:outline-none"
            />
          </div>
          <button
            type="button"
            onClick={() => void handleResolveInputs()}
            disabled={resolvingHandles || !handleInput.trim()}
            className="inline-flex h-10 items-center gap-2 whitespace-nowrap shrink-0 rounded-lg bg-slate-900 px-4 text-xs font-semibold text-white transition-colors hover:bg-slate-800 disabled:opacity-40"
          >
            {resolvingHandles && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            Add Channels (0 Quota)
          </button>
        </div>

        {/* Notification Bell Folders (Saved in Firebase) */}
        <div className="mt-5 rounded-xl border border-slate-200 bg-slate-50/80 p-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <Folder className="h-4 w-4 text-emerald-600" />
              <div>
                <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-800">
                  Bell Folders in Firebase ({bellFolders.length})
                </h3>
                <p className="text-[11px] text-slate-500">
                  Save channel groups to Firebase Firestore and load or merge them whenever needed (0 API units).
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => void onReloadBellFromFirebase()}
                disabled={isSyncingBellFirebase || folderBusyId !== null}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 text-xs font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-50"
                title="Reload active bell channels and folders from Firebase Firestore"
              >
                {isSyncingBellFirebase ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin text-emerald-600" />
                ) : (
                  <Database className="h-3.5 w-3.5 text-emerald-600" />
                )}
                Load Bell from Firebase
              </button>

              <button
                type="button"
                onClick={() => void handleSaveActiveBellToFirebase()}
                disabled={isSyncingBellFirebase || folderBusyId !== null}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-emerald-300 bg-emerald-50 px-3 text-xs font-semibold text-emerald-800 hover:bg-emerald-100 disabled:opacity-50"
                title="Persist currently checked bell channels directly to Firebase Firestore"
              >
                {folderBusyId === '__active__' ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Save className="h-3.5 w-3.5" />
                )}
                Save Active ({draft.bellChannelIds.length}) to Firebase
              </button>
            </div>
          </div>

          {/* Create a new Firebase folder (can include checked channels or start empty) */}
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <input
              type="text"
              value={newFolderName}
              onChange={(e) => setNewFolderName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  void handleCreateBellFolder();
                }
              }}
              placeholder="New folder name (e.g. Tech & AI, Gaming, Podcasts)..."
              maxLength={100}
              className="h-9 min-w-[220px] flex-1 rounded-lg border border-slate-300 bg-white px-3 text-xs text-slate-900 focus:border-red-600 focus:outline-none"
            />
            <button
              type="button"
              onClick={() => void handleCreateBellFolder()}
              disabled={!newFolderName.trim() || folderBusyId !== null}
              className="inline-flex h-9 items-center gap-1.5 whitespace-nowrap shrink-0 rounded-lg bg-slate-900 px-3.5 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-40"
            >
              {folderBusyId === '__create__' ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <FolderPlus className="h-3.5 w-3.5" />
              )}
              {draft.bellChannelIds.length > 0
                ? `Create Folder (${draft.bellChannelIds.length} ch)`
                : 'Create Empty Folder'}
            </button>
          </div>

          {bellFolders.length > 0 ? (
            <>
              {/* Multi-folder batch toolbar */}
              <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 bg-white px-3 py-2">
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <span className="font-semibold text-slate-700">
                    Multi-Folder Selection ({selectedFolderIds.length}/{bellFolders.length}):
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
                    onClick={() => void handleLoadSelectedFolders(false)}
                    disabled={selectedFolderIds.length === 0 || folderBusyId !== null}
                    className="inline-flex h-8 items-center gap-1.5 rounded-md bg-slate-900 px-3 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-40"
                    title="Replace active bell channels with all channels from the checked folders"
                  >
                    {folderBusyId === '__batch__' && <Loader2 className="h-3 w-3 animate-spin" />}
                    Load Selected ({selectedFolderIds.length})
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleLoadSelectedFolders(true)}
                    disabled={selectedFolderIds.length === 0 || folderBusyId !== null}
                    className="inline-flex h-8 items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-40"
                    title="Merge checked folders into your currently active bell channels"
                  >
                    + Merge Selected ({selectedFolderIds.length})
                  </button>
                </div>
              </div>

              <div className="mt-3 grid grid-cols-1 gap-2.5 md:grid-cols-2">
                {bellFolders.map((folder) => {
                  const isBusy = folderBusyId === folder.id || folderBusyId === '__batch__';
                  const isRenaming = renamingFolderId === folder.id;
                  const isFolderChecked = selectedFolderIds.includes(folder.id);
                  const isExpanded = expandedFolderId === folder.id;

                  return (
                    <div
                      key={folder.id}
                      className={`flex flex-col justify-between gap-2.5 rounded-lg border p-3 transition-colors ${
                        isFolderChecked
                          ? 'border-red-300 bg-red-50/20'
                          : 'border-slate-200 bg-white'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0 flex-1">
                          {isRenaming ? (
                            <div className="flex items-center gap-1.5">
                              <input
                                type="text"
                                value={renameFolderInput}
                                onChange={(e) => setRenameFolderInput(e.target.value)}
                                onKeyDown={(e) => {
                                  if (e.key === 'Enter') {
                                    e.preventDefault();
                                    void handleConfirmRenameFolder(folder);
                                  } else if (e.key === 'Escape') {
                                    setRenamingFolderId(null);
                                  }
                                }}
                                maxLength={100}
                                autoFocus
                                className="h-7 min-w-0 flex-1 rounded border border-slate-300 px-2 text-xs font-semibold text-slate-900 focus:border-red-600 focus:outline-none"
                              />
                              <button
                                type="button"
                                onClick={() => void handleConfirmRenameFolder(folder)}
                                className="h-7 rounded bg-slate-900 px-2 text-[11px] font-semibold text-white hover:bg-slate-800"
                              >
                                Save
                              </button>
                              <button
                                type="button"
                                onClick={() => setRenamingFolderId(null)}
                                className="h-7 rounded border border-slate-200 px-2 text-[11px] font-medium text-slate-600 hover:bg-slate-50"
                              >
                                Cancel
                              </button>
                            </div>
                          ) : (
                            <div className="flex items-center gap-2">
                              <input
                                type="checkbox"
                                checked={isFolderChecked}
                                onChange={() => toggleFolderSelection(folder.id)}
                                aria-label={`Select folder ${folder.name}`}
                                className="h-4 w-4 shrink-0 cursor-pointer rounded border-slate-300 text-red-600 focus:ring-red-600"
                              />
                              <Folder className="h-4 w-4 shrink-0 text-amber-500" />
                              <span className="truncate text-sm font-semibold text-slate-900">
                                {folder.name}
                              </span>
                              <button
                                type="button"
                                onClick={() =>
                                  setExpandedFolderId((prev) =>
                                    prev === folder.id ? null : folder.id
                                  )
                                }
                                className="inline-flex shrink-0 items-center gap-1 rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[11px] font-medium text-slate-700 tabular-nums hover:bg-slate-200"
                                title="View or remove channels in this folder"
                              >
                                {folder.channels.length} ch
                                {isExpanded ? (
                                  <ChevronDown className="h-3 w-3" />
                                ) : (
                                  <ChevronRight className="h-3 w-3" />
                                )}
                              </button>
                            </div>
                          )}
                          <p className="mt-1 truncate pl-6 text-[11px] text-slate-500">
                            {folder.channels.length > 0
                              ? folder.channels
                                  .slice(0, 4)
                                  .map((c) => c.title)
                                  .join(', ') +
                                (folder.channels.length > 4
                                  ? ` +${folder.channels.length - 4} more`
                                  : '')
                              : 'Empty folder — check channels below and click + Add Checked'}
                          </p>
                        </div>

                        {!isRenaming && (
                          <div className="flex items-center gap-1 shrink-0">
                            <button
                              type="button"
                              onClick={() => {
                                setRenamingFolderId(folder.id);
                                setRenameFolderInput(folder.name);
                              }}
                              disabled={isBusy}
                              title="Rename folder"
                              className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                            >
                              <Pencil className="h-3.5 w-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleDeleteFolder(folder)}
                              disabled={isBusy}
                              title="Delete folder from Firebase"
                              className="rounded p-1 text-slate-400 hover:bg-red-50 hover:text-red-600"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        )}
                      </div>

                      {isExpanded && (
                        <div className="rounded-md border border-slate-200 bg-slate-50 p-2">
                          {folder.channels.length === 0 ? (
                            <p className="text-[11px] text-slate-500">
                              No channels in this folder yet.
                            </p>
                          ) : (
                            <div className="flex max-h-32 flex-wrap gap-1.5 overflow-y-auto">
                              {folder.channels.map((ch) => (
                                <span
                                  key={ch.channelId}
                                  className="inline-flex items-center gap-1 rounded border border-slate-200 bg-white px-2 py-0.5 text-[11px] font-medium text-slate-700"
                                >
                                  <span className="max-w-[160px] truncate">{ch.title}</span>
                                  <button
                                    type="button"
                                    onClick={() =>
                                      void handleRemoveChannelFromFolder(folder, ch.channelId)
                                    }
                                    disabled={isBusy}
                                    title={`Remove ${ch.title} from ${folder.name}`}
                                    className="rounded text-slate-400 hover:text-red-600 disabled:opacity-40"
                                  >
                                    <X className="h-3 w-3" />
                                  </button>
                                </span>
                              ))}
                            </div>
                          )}
                        </div>
                      )}

                      <div className="flex flex-wrap items-center gap-1.5 border-t border-slate-100 pt-2">
                        <button
                          type="button"
                          onClick={() => void handleLoadFolder(folder, false)}
                          disabled={isBusy}
                          className="inline-flex h-7 items-center gap-1 rounded bg-slate-900 px-2.5 text-[11px] font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
                          title="Replace active bell channels with this folder and save"
                        >
                          {isBusy && <Loader2 className="h-3 w-3 animate-spin" />}
                          Load
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleLoadFolder(folder, true)}
                          disabled={isBusy}
                          className="inline-flex h-7 items-center gap-1 rounded border border-slate-300 bg-white px-2.5 text-[11px] font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                          title="Add this folder's channels to your currently active bell channels"
                        >
                          + Merge
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleAddCheckedToFolder(folder)}
                          disabled={isBusy || draft.bellChannelIds.length === 0}
                          className="inline-flex h-7 items-center gap-1 rounded border border-emerald-200 bg-emerald-50 px-2.5 text-[11px] font-medium text-emerald-800 hover:bg-emerald-100 disabled:opacity-40"
                          title="Append currently checked channels into this folder without removing existing ones"
                        >
                          <Plus className="h-3 w-3" />
                          Add Checked
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleUpdateFolderWithDraft(folder)}
                          disabled={isBusy}
                          className="inline-flex h-7 items-center gap-1 rounded border border-slate-200 bg-slate-50 px-2.5 text-[11px] font-medium text-slate-600 hover:bg-slate-100 disabled:opacity-40"
                          title="Replace this folder's channels in Firebase with your currently checked channels"
                        >
                          Overwrite
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </>
          ) : (
            <p className="mt-2.5 text-xs text-slate-500">
              No bell folders saved in Firebase yet. Create multiple folders (e.g. Tech, Gaming,
              News) and load or combine them anytime.
            </p>
          )}
        </div>

        <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-200 bg-slate-50 px-4 py-3">
          <div className="flex flex-wrap items-center gap-3">
            <span className="text-xs font-semibold text-slate-700">Channel Selection Mode:</span>
            {(
              [
                { id: 'bell_only', label: 'Notification Bell Channels Only' },
                { id: 'all_except_excluded', label: 'All Subscriptions (except unchecked)' },
              ] as Array<{ id: ChannelFilterMode; label: string }>
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setDraft({ ...draft, channelFilterMode: opt.id })}
                className={`h-8 rounded-md px-3 text-xs font-medium transition-colors ${
                  draft.channelFilterMode === opt.id
                    ? 'bg-slate-900 text-white'
                    : 'border border-slate-200 bg-white text-slate-700 hover:bg-slate-100'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          <span className="font-mono text-xs font-medium text-slate-700 tabular-nums">
            {draft.channelFilterMode === 'bell_only'
              ? `${draft.bellChannelIds.length} bell channel(s) selected`
              : `${draft.excludedChannelIds.length} excluded`}
          </span>
        </div>

        {mergedChannelDirectory.length === 0 ? (
          <div className="py-8 text-center">
            <p className="text-sm font-medium text-slate-800">
              {draft.channelFilterMode === 'bell_only'
                ? 'No notification-bell channels added yet.'
                : 'Currently scanning all of your YouTube subscriptions.'}
            </p>
            <p className="mt-1 text-xs text-slate-500">
              Paste a YouTube <span className="font-mono text-slate-700">@handle</span> or channel
              URL above, import your Google Takeout{' '}
              <span className="font-mono text-slate-700">subscriptions.csv</span>, or click{' '}
              <span className="font-medium text-slate-700">Load Subscribed Channels</span>.
            </p>
          </div>
        ) : (
          <div className="mt-4 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="relative w-full max-w-sm">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                <input
                  type="text"
                  value={channelQuery}
                  onChange={(e) => setChannelQuery(e.target.value)}
                  placeholder="Filter channels..."
                  className="h-10 w-full rounded-lg border border-slate-300 bg-white pl-9 pr-3 text-sm text-slate-900 focus:border-red-600 focus:outline-none"
                />
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={selectAllFiltered}
                  className="h-9 rounded-lg border border-slate-200 bg-white px-3 text-xs font-medium text-slate-700 hover:bg-slate-50"
                >
                  Check All Shown
                </button>
                <button
                  type="button"
                  onClick={clearAllFiltered}
                  className="h-9 rounded-lg border border-slate-200 bg-white px-3 text-xs font-medium text-slate-700 hover:bg-slate-50"
                >
                  Uncheck All Shown
                </button>
              </div>
            </div>

            <div className="grid max-h-80 grid-cols-1 gap-2 overflow-y-auto pr-1 sm:grid-cols-2 lg:grid-cols-3">
              {filteredSubs.map((sub) => {
                const included =
                  draft.channelFilterMode === 'bell_only'
                    ? draft.bellChannelIds.includes(sub.channelId)
                    : !draft.excludedChannelIds.includes(sub.channelId);
                const folderTags = channelFolderNames.get(sub.channelId) || [];

                return (
                  <button
                    key={sub.channelId}
                    type="button"
                    onClick={() => toggleChannel(sub)}
                    className={`flex items-center gap-3 rounded-lg border px-3 py-2.5 text-left transition-colors ${
                      included
                        ? 'border-red-200 bg-red-50/40 hover:bg-red-50'
                        : 'border-slate-200 bg-white opacity-70 hover:opacity-100'
                    }`}
                  >
                    {sub.thumbnailUrl ? (
                      <img
                        src={sub.thumbnailUrl}
                        alt={sub.title}
                        referrerPolicy="no-referrer"
                        className="h-8 w-8 shrink-0 rounded-full object-cover"
                      />
                    ) : (
                      <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-slate-200 text-xs font-semibold text-slate-700">
                        {sub.title.slice(0, 1).toUpperCase()}
                      </div>
                    )}
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-medium text-slate-900">
                        {sub.title}
                      </span>
                      {folderTags.length > 0 && (
                        <span className="mt-0.5 flex flex-wrap gap-1">
                          {folderTags.slice(0, 2).map((fname) => (
                            <span
                              key={fname}
                              className="inline-block max-w-[110px] truncate rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-medium text-amber-800"
                            >
                              {fname}
                            </span>
                          ))}
                          {folderTags.length > 2 && (
                            <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium text-slate-600">
                              +{folderTags.length - 2}
                            </span>
                          )}
                        </span>
                      )}
                    </span>
                    <span
                      className={`flex h-5 w-5 shrink-0 items-center justify-center rounded border ${
                        included
                          ? 'border-red-600 bg-red-600 text-white'
                          : 'border-slate-300 bg-white'
                      }`}
                    >
                      {included && <Check className="h-3.5 w-3.5" />}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </section>
    </form>
  );
}
