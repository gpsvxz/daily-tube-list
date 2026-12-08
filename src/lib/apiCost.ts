import type {
  AutomationConfig,
  StorageMode,
  YouTubePlaylistSummary,
} from '../types';

export interface ApiCostBreakdownRow {
  label: string;
  units: string;
}

export interface ApiCostEstimate {
  title: string;
  description: string;
  estimatedUnits: number;
  unitLabel?: string;
  breakdown: ApiCostBreakdownRow[];
  confirmLabel?: string;
  isDestructive?: boolean;
  items?: string[];
  variableNote?: string;
}

export function isLocalPlaylist(pl: Pick<YouTubePlaylistSummary, 'id' | 'storageSource'> | undefined | null): boolean {
  if (!pl) return false;
  return (
    pl.storageSource === 'local' ||
    pl.id.startsWith('loc_') ||
    pl.id.startsWith('local_')
  );
}

export function estimateLoadOrRefreshPlaylistCost(
  playlist: YouTubePlaylistSummary,
  forceRefresh: boolean
): ApiCostEstimate {
  if (isLocalPlaylist(playlist) || (!forceRefresh && playlist.itemsLoaded === true)) {
    return {
      title: forceRefresh ? `Refresh "${playlist.title}"` : `Load "${playlist.title}"`,
      description: 'Reads from local cache.',
      estimatedUnits: 0,
      breakdown: [],
    };
  }

  const totalVideos = Math.max(0, playlist.itemCount || 0);
  const pages = Math.max(1, Math.ceil(totalVideos / 50));

  return {
    title: forceRefresh
      ? `Refresh "${playlist.title}" from YouTube?`
      : `Load "${playlist.title}" from YouTube?`,
    description: forceRefresh
      ? `Fetches the latest playlist items from YouTube (${totalVideos.toLocaleString()} video${totalVideos === 1 ? '' : 's'}, 50 per API page).`
      : `Downloads all ${totalVideos.toLocaleString()} video${totalVideos === 1 ? '' : 's'} from YouTube into QueueDay cache (50 per API page).`,
    estimatedUnits: pages,
    unitLabel: `${pages} API unit${pages === 1 ? '' : 's'}`,
    breakdown: [
      {
        label: `Read playlist items (${totalVideos.toLocaleString()} videos ÷ 50 per page)`,
        units: `${pages} unit${pages === 1 ? '' : 's'}`,
      },
    ],
    confirmLabel: `${forceRefresh ? 'Refresh' : 'Load'} (${pages} unit${pages === 1 ? '' : 's'})`,
  };
}

export function estimateCreatePlaylistCost(
  storageMode: StorageMode,
  title: string
): ApiCostEstimate {
  if (storageMode === 'local') {
    return {
      title: `Create local playlist "${title}"`,
      description: 'Creates a local queue.',
      estimatedUnits: 0,
      breakdown: [],
    };
  }

  return {
    title: `Create YouTube playlist "${title}"?`,
    description:
      'Creates a new playlist directly in your YouTube account using the YouTube Data API.',
    estimatedUnits: 50,
    unitLabel: '50 API units',
    breakdown: [{ label: 'playlists.insert (create 1 playlist)', units: '50 units' }],
    confirmLabel: 'Create Playlist (50 units)',
  };
}

export function estimateDeleteEntirePlaylistCost(
  playlist: YouTubePlaylistSummary
): ApiCostEstimate {
  if (isLocalPlaylist(playlist)) {
    return {
      title: `Delete entire playlist "${playlist.title}"?`,
      description: 'This removes the local playlist and all its videos from QueueDay.',
      estimatedUnits: 0,
      unitLabel: '0 API units (Local)',
      breakdown: [{ label: 'Local queue deletion', units: '0 units' }],
      items: [playlist.title],
      confirmLabel: 'Delete Entire Playlist',
      isDestructive: true,
    };
  }

  return {
    title: `Delete entire playlist "${playlist.title}"?`,
    description:
      'This permanently deletes this playlist and all its videos from your YouTube account. This action cannot be undone.',
    estimatedUnits: 50,
    unitLabel: '50 API units',
    breakdown: [{ label: 'playlists.delete (delete 1 YouTube playlist)', units: '50 units' }],
    items: [playlist.title],
    confirmLabel: 'Delete Entire Playlist (50 units)',
    isDestructive: true,
  };
}

export function estimateDeleteEmptyPlaylistsCost(
  selectedPlaylists: YouTubePlaylistSummary[],
  allPlaylists: YouTubePlaylistSummary[]
): ApiCostEstimate {
  const ytSelected = selectedPlaylists.filter((p) => !isLocalPlaylist(p));
  const localSelected = selectedPlaylists.filter((p) => isLocalPlaylist(p));

  if (ytSelected.length === 0) {
    return {
      title: `Delete ${selectedPlaylists.length} empty playlist${selectedPlaylists.length === 1 ? '' : 's'}?`,
      description: 'This removes the selected empty local playlists from QueueDay.',
      estimatedUnits: 0,
      unitLabel: '0 API units (Local)',
      breakdown: [{ label: `Delete ${localSelected.length} local playlist(s)`, units: '0 units' }],
      items: selectedPlaylists.map((p) => p.title),
      confirmLabel: `Delete ${selectedPlaylists.length} Playlist${selectedPlaylists.length === 1 ? '' : 's'}`,
      isDestructive: true,
    };
  }

  const allYtCount = allPlaylists.filter((p) => !isLocalPlaylist(p)).length;
  const listCost = Math.max(1, Math.ceil(allYtCount / 50));
  const deleteCost = ytSelected.length * 50;
  const total = listCost + deleteCost;

  const breakdown: ApiCostBreakdownRow[] = [
    { label: 'Verify YouTube playlists are empty (playlists.list)', units: `~${listCost} unit${listCost === 1 ? '' : 's'}` },
    { label: `Delete ${ytSelected.length} YouTube playlist(s) × 50 units`, units: `${deleteCost} units` },
  ];
  if (localSelected.length > 0) {
    breakdown.push({ label: `Delete ${localSelected.length} local playlist(s)`, units: '0 units' });
  }

  return {
    title: `Delete ${selectedPlaylists.length} empty playlist${selectedPlaylists.length === 1 ? '' : 's'}?`,
    description:
      'This permanently removes the selected empty playlists from your YouTube account. This action cannot be undone.',
    estimatedUnits: total,
    unitLabel: `~${total.toLocaleString()} API units`,
    breakdown,
    items: selectedPlaylists.map((p) => p.title),
    confirmLabel: `Delete ${selectedPlaylists.length} Playlist${selectedPlaylists.length === 1 ? '' : 's'} (~${total} units)`,
    isDestructive: true,
  };
}

export function estimateRemoveVideosCost(
  playlist: YouTubePlaylistSummary,
  removeCount: number,
  autoCleanupEmptySource: boolean,
  totalLoadedItems: number
): ApiCostEstimate {
  if (isLocalPlaylist(playlist)) {
    return {
      title: `Remove ${removeCount} video${removeCount === 1 ? '' : 's'} from "${playlist.title}"?`,
      description: `This removes the selected video(s) from "${playlist.title}" locally without copying them to another playlist.`,
      estimatedUnits: 0,
      unitLabel: '0 API units (Local)',
      breakdown: [{ label: `Remove ${removeCount} video(s) from local queue`, units: '0 units' }],
      confirmLabel: 'Remove from Playlist',
      isDestructive: true,
    };
  }

  const deleteItemsCost = removeCount * 50;
  const willEmpty = autoCleanupEmptySource && removeCount >= totalLoadedItems && totalLoadedItems > 0;
  const cleanupCost = willEmpty ? 51 : 0;
  const remaining = Math.max(0, playlist.itemCount - removeCount);
  const refreshCost = willEmpty ? 0 : Math.max(1, Math.ceil(remaining / 50));
  const listCost = 1;
  const total = listCost + deleteItemsCost + cleanupCost + refreshCost;

  const breakdown: ApiCostBreakdownRow[] = [
    { label: `Remove ${removeCount} item(s) × 50 units`, units: `${deleteItemsCost.toLocaleString()} units` },
    { label: 'Playlist lookup & cache refresh', units: `~${listCost + refreshCost} units` },
  ];
  if (willEmpty) {
    breakdown.push({ label: 'Auto-delete empty YouTube playlist', units: '51 units' });
  }

  return {
    title: `Remove ${removeCount} video${removeCount === 1 ? '' : 's'} from "${playlist.title}"?`,
    description: `This removes the selected video(s) from "${playlist.title}" on YouTube without copying them to another playlist.${
      willEmpty
        ? ' Because auto-cleanup is enabled and no videos will remain, the empty playlist will also be deleted.'
        : ''
    }`,
    estimatedUnits: total,
    unitLabel: `~${total.toLocaleString()} API units`,
    breakdown,
    confirmLabel: `Remove from Playlist (~${total.toLocaleString()} units)`,
    isDestructive: true,
  };
}

export function estimateMoveVideosCost(
  source: YouTubePlaylistSummary | undefined,
  target: YouTubePlaylistSummary | undefined,
  videoCount: number,
  autoCleanupEmptySource: boolean,
  totalSourceItemsCount: number
): ApiCostEstimate {
  const sourceLocal = isLocalPlaylist(source);
  const targetLocal = isLocalPlaylist(target);

  if (sourceLocal && targetLocal) {
    return {
      title: `Move ${videoCount} video${videoCount === 1 ? '' : 's'}`,
      description: 'Moves videos between local queues.',
      estimatedUnits: 0,
      unitLabel: '0 API units (Local)',
      breakdown: [{ label: 'Move between local queues', units: '0 units' }],
    };
  }

  const targetCount = target?.itemCount ?? 0;
  const sourceCount = source?.itemCount ?? totalSourceItemsCount;
  const willEmpty = autoCleanupEmptySource && videoCount >= totalSourceItemsCount && totalSourceItemsCount > 0;

  const listPlaylistsCost = 1;
  const readTargetCost = !targetLocal && target ? Math.max(1, Math.ceil(targetCount / 50)) : 0;
  const insertCost = !targetLocal ? videoCount * 50 : 0;
  const deleteSourceItemCost = !sourceLocal ? videoCount * 50 : 0;
  const autoCleanupCost = !sourceLocal && willEmpty ? 51 : 0;
  const refreshTargetCost = !targetLocal ? Math.max(1, Math.ceil((targetCount + videoCount) / 50)) : 0;
  const refreshSourceCost =
    !sourceLocal && !willEmpty ? Math.max(1, Math.ceil(Math.max(0, sourceCount - videoCount) / 50)) : 0;

  const total =
    listPlaylistsCost +
    readTargetCost +
    insertCost +
    deleteSourceItemCost +
    autoCleanupCost +
    refreshTargetCost +
    refreshSourceCost;

  const breakdown: ApiCostBreakdownRow[] = [];
  if (!targetLocal) {
    breakdown.push({
      label: `Insert ${videoCount} video(s) into "${target?.title || 'YouTube target'}" × 50 units`,
      units: `${insertCost.toLocaleString()} units`,
    });
  }
  if (!sourceLocal) {
    breakdown.push({
      label: `Remove ${videoCount} video(s) from "${source?.title || 'YouTube source'}" × 50 units`,
      units: `${deleteSourceItemCost.toLocaleString()} units`,
    });
  }
  if (autoCleanupCost > 0) {
    breakdown.push({ label: 'Auto-delete empty source YouTube playlist', units: '51 units' });
  }
  const readTotal = listPlaylistsCost + readTargetCost + refreshTargetCost + refreshSourceCost;
  breakdown.push({
    label: 'Read duplicate check & refresh playlist caches',
    units: `~${readTotal} unit${readTotal === 1 ? '' : 's'}`,
  });

  return {
    title: `Move ${videoCount} video${videoCount === 1 ? '' : 's'} to "${target?.title || 'Destination'}"?`,
    description: `Moves the selected video(s) from "${source?.title || 'Source'}" to "${target?.title || 'Destination'}".`,
    estimatedUnits: total,
    unitLabel: `~${total.toLocaleString()} API units`,
    breakdown,
    confirmLabel: `Move (~${total.toLocaleString()} units)`,
  };
}

export function estimateExportLocalToYouTubeCost(
  localPlaylist: YouTubePlaylistSummary,
  allPlaylists: YouTubePlaylistSummary[]
): ApiCostEstimate {
  const count = localPlaylist.itemCount;
  const matchingYt = allPlaylists.find(
    (p) => !isLocalPlaylist(p) && p.title === localPlaylist.title
  );
  const ytCount = allPlaylists.filter((p) => !isLocalPlaylist(p)).length;
  const listCost = Math.max(1, Math.ceil(ytCount / 50));
  const createCost = matchingYt ? 0 : 50;
  const existingReadCost = matchingYt ? Math.max(1, Math.ceil(matchingYt.itemCount / 50)) : 1;
  const insertCost = count * 50;
  const refreshCost = Math.max(1, Math.ceil(((matchingYt?.itemCount ?? 0) + count) / 50));
  const total = listCost + createCost + existingReadCost + insertCost + refreshCost;

  const breakdown: ApiCostBreakdownRow[] = [
    ...(createCost > 0
      ? [{ label: `Create YouTube playlist "${localPlaylist.title}"`, units: '50 units' }]
      : [{ label: `Reuse existing YouTube playlist "${localPlaylist.title}"`, units: '0 units' }]),
    { label: `Insert up to ${count} video(s) × 50 units`, units: `${insertCost.toLocaleString()} units` },
    { label: 'Check playlists & refresh cache', units: `~${listCost + existingReadCost + refreshCost} units` },
  ];

  return {
    title: `Push "${localPlaylist.title}" to YouTube?`,
    description: `Exports ${count.toLocaleString()} local video(s) to your YouTube account (${localPlaylist.privacyStatus}).`,
    estimatedUnits: total,
    unitLabel: `~${total.toLocaleString()} API units`,
    breakdown,
    confirmLabel: `Push to YouTube (~${total.toLocaleString()} units)`,
  };
}

export function estimateSyncYouTubePreviewCost(
  playlists: YouTubePlaylistSummary[]
): ApiCostEstimate {
  const ytPlaylists = playlists.filter((p) => !isLocalPlaylist(p));
  const isInitialEmpty = ytPlaylists.length === 0;

  if (isInitialEmpty) {
    return {
      title: 'Sync & Import YouTube Playlists?',
      description:
        'Reads all playlists from your YouTube account and downloads items for playlists up to 500 videos (larger playlists load on demand when opened).',
      estimatedUnits: 1,
      unitLabel: '1+ API units (varies by playlist count)',
      breakdown: [
        { label: 'List your YouTube playlists (playlists.list)', units: '1+ units (1 per 50 playlists)' },
        { label: 'Import items for playlists ≤ 500 videos', units: '1 unit per 50 videos' },
      ],
      variableNote: 'Exact total depends on how many YouTube playlists you own.',
      confirmLabel: 'Scan & Import YouTube',
    };
  }

  const checkCost = Math.max(1, Math.ceil(ytPlaylists.length / 50));
  return {
    title: 'Check YouTube for Playlist Changes?',
    description:
      'Compares your live YouTube playlist list against QueueDay cache first. You will review all detected changes and approve any item downloads in the next step.',
    estimatedUnits: checkCost,
    unitLabel: `~${checkCost} API unit${checkCost === 1 ? '' : 's'}`,
    breakdown: [
      {
        label: `List YouTube playlists metadata (${ytPlaylists.length} cached)`,
        units: `~${checkCost} unit${checkCost === 1 ? '' : 's'}`,
      },
    ],
    confirmLabel: `Check YouTube (~${checkCost} unit${checkCost === 1 ? '' : 's'})`,
  };
}

export function estimateDailySyncCost(
  config: AutomationConfig | null,
  playlists: YouTubePlaylistSummary[]
): ApiCostEstimate {
  const storageMode = config?.storageMode || 'local';
  const filterMode = config?.channelFilterMode || 'bell_only';

  if (storageMode === 'local' && filterMode === 'bell_only') {
    return {
      title: 'Run Daily Sync',
      description: 'Uses free RSS feeds and local storage.',
      estimatedUnits: 0,
      breakdown: [],
    };
  }

  const ytPlaylists = playlists.filter((p) => !isLocalPlaylist(p));
  const listCost = storageMode === 'youtube' ? Math.max(1, Math.ceil(ytPlaylists.length / 50)) : 0;
  const subCost = filterMode === 'all_except_excluded' ? 1 : 0;
  const baseReads = Math.max(1, listCost + subCost);

  const breakdown: ApiCostBreakdownRow[] = [];
  if (filterMode === 'all_except_excluded') {
    breakdown.push({ label: 'Load subscribed channels list (if not cached)', units: '1+ units (1 per 50 subs)' });
  }
  breakdown.push({ label: 'Scan channel uploads via RSS feeds', units: '0 units (RSS)' });
  if (storageMode === 'youtube') {
    breakdown.push({ label: 'Lookup existing YouTube daily playlist', units: `~${listCost} unit(s)` });
    breakdown.push({ label: 'Create today\'s YouTube playlist (if new)', units: '50 units (if created)' });
    breakdown.push({ label: 'Insert each new video found for today', units: '50 units per video' });
  }

  return {
    title: 'Run Daily Subscription Sync?',
    description:
      storageMode === 'youtube'
        ? 'Scans your channels for today\'s uploads and creates/updates today\'s YouTube playlist.'
        : 'Resolves your subscribed channels via YouTube API (if uncached) and saves today\'s feed locally.',
    estimatedUnits: baseReads + (storageMode === 'youtube' ? 50 : 0),
    unitLabel:
      storageMode === 'youtube'
        ? `${baseReads}+ read units + 50/video`
        : `${baseReads}+ API units`,
    breakdown,
    variableNote:
      storageMode === 'youtube'
        ? 'Each new video added to your YouTube playlist uses 50 API units (+50 once if today\'s playlist is created).'
        : undefined,
    confirmLabel: 'Confirm & Run Sync',
  };
}

export function estimateSyncSelectedDaysCost(
  config: AutomationConfig | null,
  selectedDatesCount: number,
  playlists: YouTubePlaylistSummary[]
): ApiCostEstimate {
  const storageMode = config?.storageMode || 'local';
  const filterMode = config?.channelFilterMode || 'bell_only';

  if (storageMode === 'local' && filterMode === 'bell_only') {
    return {
      title: 'Create for Selected Days',
      description: 'Uses RSS + local storage.',
      estimatedUnits: 0,
      breakdown: [],
    };
  }

  const ytPlaylists = playlists.filter((p) => !isLocalPlaylist(p));
  const listCost = storageMode === 'youtube' ? Math.max(1, Math.ceil(ytPlaylists.length / 50)) : 0;
  const subCost = filterMode === 'all_except_excluded' ? 1 : 0;
  const baseReads = Math.max(1, listCost + subCost);
  const maxPlaylistCreates = storageMode === 'youtube' ? selectedDatesCount * 50 : 0;

  const breakdown: ApiCostBreakdownRow[] = [
    { label: 'Channel upload scan (RSS first, API fallback for older dates)', units: '0–1 unit/channel' },
  ];
  if (filterMode === 'all_except_excluded') {
    breakdown.push({ label: 'Load subscriptions list (if uncached)', units: '1+ units' });
  }
  if (storageMode === 'youtube') {
    breakdown.push({ label: 'Check existing playlists', units: `~${listCost} unit(s)` });
    breakdown.push({
      label: `Create up to ${selectedDatesCount} dated YouTube playlist(s)`,
      units: `up to ${maxPlaylistCreates} units`,
    });
    breakdown.push({ label: 'Insert matching uploads into YouTube', units: '50 units per video' });
  }

  return {
    title: `Create Playlists for ${selectedDatesCount} Selected Day${selectedDatesCount === 1 ? '' : 's'}?`,
    description:
      storageMode === 'youtube'
        ? `Scans your channels across ${selectedDatesCount} day(s) and writes dated playlists directly to your YouTube account.`
        : `Loads your YouTube subscriptions list and generates ${selectedDatesCount} local playlist(s).`,
    estimatedUnits: baseReads + maxPlaylistCreates,
    unitLabel:
      storageMode === 'youtube'
        ? `${baseReads}–${baseReads + maxPlaylistCreates}+ units + 50/video`
        : `${baseReads}+ API units`,
    breakdown,
    variableNote:
      storageMode === 'youtube'
        ? 'Actual total depends on how many playlists are newly created (50 units each) and how many videos match those dates (50 units each).'
        : undefined,
    confirmLabel: `Confirm & Sync ${selectedDatesCount} Day${selectedDatesCount === 1 ? '' : 's'}`,
  };
}

export function estimateBellBackfillCheckCost(
  targetPlaylist: YouTubePlaylistSummary | undefined,
  days: number,
  channelsCount: number,
  excludedPlaylistIds: string[],
  playlists: YouTubePlaylistSummary[],
  needsDetailsLookup: boolean
): ApiCostEstimate {
  const isTargetYt = targetPlaylist ? !isLocalPlaylist(targetPlaylist) : false;
  const targetReadCost = isTargetYt
    ? Math.max(1, Math.ceil((targetPlaylist?.itemCount ?? 0) / 50))
    : 0;

  // Watched Archive + explicitly excluded playlists if YouTube & uncached
  const excludedUncachedCost = excludedPlaylistIds.reduce((sum, id) => {
    const pl = playlists.find((p) => p.id === id);
    if (!pl || isLocalPlaylist(pl) || pl.itemsLoaded) return sum;
    return sum + Math.max(1, Math.ceil(pl.itemCount / 50));
  }, 0);

  // For days > 7, channels with >15 uploads in that window may fall back from RSS to playlistItems.list
  const estimatedFallbackChannels = days > 7 ? Math.ceil(channelsCount * 0.4) : 0;
  const minUnits = targetReadCost + excludedUncachedCost + (needsDetailsLookup ? 1 : 0);

  if (minUnits === 0 && estimatedFallbackChannels === 0 && !needsDetailsLookup) {
    // Still may trigger RSS + Watched Archive check; if target is local and no YT lookups needed -> 0 units!
    return {
      title: 'Check Missing Bell Videos',
      description: 'Checks local playlist via free RSS feeds.',
      estimatedUnits: 0,
      breakdown: [],
    };
  }

  const breakdown: ApiCostBreakdownRow[] = [];
  if (isTargetYt && targetPlaylist) {
    breakdown.push({
      label: `Read current videos in "${targetPlaylist.title}"`,
      units: `${targetReadCost} unit${targetReadCost === 1 ? '' : 's'}`,
    });
  }
  if (excludedUncachedCost > 0) {
    breakdown.push({
      label: 'Read uncached excluded YouTube playlists',
      units: `${excludedUncachedCost} unit${excludedUncachedCost === 1 ? '' : 's'}`,
    });
  }
  breakdown.push({
    label: `Scan ${channelsCount} bell channel(s) (${days}d window via RSS${days > 7 ? ' + API fallback if >15 uploads' : ''})`,
    units: estimatedFallbackChannels > 0 ? `0–${estimatedFallbackChannels * 2} units` : '0 units (RSS)',
  });
  if (needsDetailsLookup) {
    breakdown.push({
      label: 'Fetch video durations / Shorts / Live status (videos.list)',
      units: '1 unit per 50 candidate videos',
    });
  }

  const displayMin = Math.max(1, minUnits);
  return {
    title: 'Check Missing Bell Videos?',
    description: `Scans ${channelsCount} Notification Bell channel(s) over the past ${days} day(s) against "${targetPlaylist?.title || 'selected playlist'}".`,
    estimatedUnits: displayMin,
    unitLabel: `~${displayMin}+ API unit${displayMin === 1 ? '' : 's'}`,
    breakdown,
    confirmLabel: `Check Missing (~${displayMin}+ units)`,
  };
}

export function estimateBellBackfillApplyCost(
  mode: StorageMode,
  playlistTitle: string,
  videoCount: number,
  willCreateYouTubePlaylist: boolean,
  playlistStorageSource: StorageMode
): ApiCostEstimate {
  if (mode === 'local') {
    return {
      title: 'Input to Local',
      description: 'Adds videos locally with 0 API units.',
      estimatedUnits: 0,
      breakdown: [],
    };
  }

  const createCost = willCreateYouTubePlaylist ? 50 : 0;
  const readCost = playlistStorageSource === 'local' ? 2 : 1;
  const insertCost = videoCount * 50;
  const total = insertCost + createCost + readCost;

  const breakdown: ApiCostBreakdownRow[] = [
    { label: `Insert ${videoCount} video(s) into YouTube × 50 units`, units: `${insertCost.toLocaleString()} units` },
    ...(createCost > 0
      ? [{ label: `Create YouTube playlist "${playlistTitle}"`, units: '50 units' }]
      : []),
    { label: 'Lookup & refresh YouTube playlist cache', units: `${readCost} unit${readCost === 1 ? '' : 's'}` },
  ];

  return {
    title: `Push ${videoCount} Bell Video${videoCount === 1 ? '' : 's'} to YouTube?`,
    description: `Adds the selected missing videos into YouTube playlist "${playlistTitle}".`,
    estimatedUnits: total,
    unitLabel: `~${total.toLocaleString()} API units`,
    breakdown,
    confirmLabel: `Push to YouTube (~${total.toLocaleString()} units)`,
  };
}

export function estimateFetchSubscriptionsCost(): ApiCostEstimate {
  return {
    title: 'Load Subscribed Channels from YouTube?',
    description:
      'Fetches all channels you subscribe to using the YouTube Data API (1 unit per 50 subscriptions). Tip: You can also add @handles or import Takeout CSV for 0 API quota.',
    estimatedUnits: 2,
    unitLabel: '~1–10 API units (1 per 50 subscriptions)',
    breakdown: [
      { label: 'subscriptions.list (50 channels per page)', units: '1 unit / 50 channels' },
    ],
    confirmLabel: 'Load Subscriptions (~1+ units)',
  };
}

export function estimateFetchNotificationsCost(refresh: boolean): ApiCostEstimate {
  return {
    title: refresh ? 'Refresh YouTube Notifications?' : 'Load YouTube Notifications?',
    description:
      'Queries your YouTube channel info, liked videos, channel comments, comment likes on recent videos, and live/upcoming streams.',
    estimatedUnits: 12,
    unitLabel: '~5–18 API units',
    breakdown: [
      { label: 'channels.list + videos.list (likes & live/premieres)', units: '3–4 units' },
      { label: 'playlists.list + recent playlist items', units: '1–3 units' },
      { label: 'commentThreads.list (channel & up to 10 recent videos)', units: '1–11 units' },
    ],
    confirmLabel: `${refresh ? 'Refresh' : 'Load'} Notifications (~5–18 units)`,
  };
}

export function estimateAddNotificationVideoCost(
  targetPlaylist: YouTubePlaylistSummary | undefined,
  videoTitle: string
): ApiCostEstimate {
  if (!targetPlaylist || isLocalPlaylist(targetPlaylist)) {
    return {
      title: 'Add to Local Playlist',
      description: 'Adds video locally.',
      estimatedUnits: 0,
      breakdown: [],
    };
  }

  const refreshCost = Math.max(1, Math.ceil((targetPlaylist.itemCount + 1) / 50));
  const total = 50 + refreshCost;

  return {
    title: `Add Video to YouTube Playlist "${targetPlaylist.title}"?`,
    description: `Inserts "${videoTitle}" into "${targetPlaylist.title}" on YouTube and refreshes the playlist cache.`,
    estimatedUnits: total,
    unitLabel: `~${total} API units`,
    breakdown: [
      { label: 'playlistItems.insert (add 1 video)', units: '50 units' },
      { label: 'Refresh playlist cache', units: `~${refreshCost} unit${refreshCost === 1 ? '' : 's'}` },
    ],
    confirmLabel: `Add Video (~${total} units)`,
  };
}
