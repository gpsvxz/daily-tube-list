import crypto from 'node:crypto';
import {
  getUserCachedYouTubePlaylists,
  getUserLastYouTubeSyncAt,
  getUserLocalPlaylists,
  getUserPersistedState,
  getUserQuotaUsage,
  markUserQuotaExhaustedToday,
  recordUserQuotaUnits,
  saveUserCachedYouTubePlaylists,
  saveUserConfigState,
  saveUserLocalPlaylists,
  type CachedYouTubePlaylistRecord,
  type LocalPlaylistRecord,
} from './store.ts';
import type {
  AutomationConfig,
  BackgroundJob,
  BellBackfillApplyResult,
  BellBackfillCandidateVideo,
  BellBackfillCheckPayload,
  BellBackfillExcludedVideo,
  BellBackfillFilters,
  JobType,
  NotificationsPayload,
  PersistedPlaylistSnapshot,
  PlaylistPrivacy,
  QuotaUsageSummary,
  StorageMode,
  VerifiedUserSession,
  YouTubePlaylistSummary,
  YouTubeSubscriptionChannel,
  YouTubeSyncApplyResult,
  YouTubeSyncPreviewPayload,
  YouTubeVideoItem,
} from './types.ts';
import {
  buildPlaylistMembershipMap,
  createPlaylist,
  deletePlaylistById,
  deletePlaylistItemById,
  fetchRecentUploadsForChannel,
  fetchVideoDetailsBatch,
  fetchYouTubeNotifications,
  formatDateForTimezone,
  formatYYYYMMDD,
  getCurrentTimeHHMM,
  insertVideoIntoPlaylist,
  listAllSubscriptions,
  listMyPlaylists,
  listPlaylistItems,
  registerQuotaRecorder,
  renderPlaylistTitleForDateString,
  runWithConcurrency,
} from './youtubeClient.ts';

registerQuotaRecorder((userId, units, isWrite, exhausted) => {
  const ptTodayStr = formatDateForTimezone(new Date(), 'America/Los_Angeles', 'YYYY-MM-DD');
  if (exhausted) {
    markUserQuotaExhaustedToday(userId, ptTodayStr);
  } else if (units > 0) {
    recordUserQuotaUnits(userId, ptTodayStr, units, isWrite);
  }
});

export function getQuotaUsage(userId: string): QuotaUsageSummary {
  const ptTodayStr = formatDateForTimezone(new Date(), 'America/Los_Angeles', 'YYYY-MM-DD');
  return getUserQuotaUsage(userId, ptTodayStr);
}

const DEFAULT_CONFIG: AutomationConfig = {
  storageMode: 'local',
  playlistTemplate: 'Daily Feed · {{date}}',
  dateFormat: 'YYYY-MM-DD',
  timezone: 'America/Los_Angeles',
  lookbackHours: 24,
  playlistPrivacy: 'private',
  targetWatchedPlaylistId: '',
  targetWatchedPlaylistTitle: 'Watched Archive',
  scheduleEnabled: false,
  scheduleTime: '00:05',
  autoCheckMidnightPtOnly: true,
  autoCleanupEmptySource: false,
  channelFilterMode: 'bell_only',
  bellChannelIds: [],
  bellChannels: [],
  excludedChannelIds: [],
  lastScheduledRunDate: null,
  pinnedPlaylistIds: [],
  hiddenVideoIds: [],
  watchedVideoIds: [],
};

const userConfigs = new Map<string, AutomationConfig>();
const activeSessions = new Map<string, VerifiedUserSession>();
const jobsByUser = new Map<string, BackgroundJob[]>();
const jobsById = new Map<string, BackgroundJob>();
const membershipCache = new Map<
  string,
  { builtAtMs: number; map: Map<string, Array<{ id: string; title: string }>> }
>();
const subscriptionsCache = new Map<
  string,
  { fetchedAtMs: number; channels: YouTubeSubscriptionChannel[] }
>();
const notificationsCache = new Map<
  string,
  { fetchedAtMs: number; payload: NotificationsPayload }
>();

let schedulerInterval: NodeJS.Timeout | null = null;

function makeLocalId(prefix: string): string {
  return `${prefix}_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
}

function computePlaylistUpdatedAt(
  publishedAt: string,
  items: YouTubeVideoItem[]
): string {
  let maxMs = Date.parse(publishedAt);
  if (!Number.isFinite(maxMs)) maxMs = 0;
  for (const item of items) {
    const t = Date.parse(item.addedAt || '') || Date.parse(item.publishedAt || '') || 0;
    if (Number.isFinite(t) && t > maxMs) {
      maxMs = t;
    }
  }
  return maxMs > 0 ? new Date(maxMs).toISOString() : publishedAt;
}

function toPlaylistSummary(pl: LocalPlaylistRecord): YouTubePlaylistSummary {
  return {
    id: pl.id,
    title: pl.title,
    description: pl.description,
    itemCount: pl.items.length,
    privacyStatus: pl.privacyStatus,
    publishedAt: pl.publishedAt,
    updatedAt: computePlaylistUpdatedAt(pl.publishedAt, pl.items),
    thumbnailUrl: pl.items[0]?.thumbnailUrl || '',
    isDailyGenerated: pl.isDailyGenerated,
    storageSource: 'local',
    itemsLoaded: true,
  };
}

function ensureLocalPlaylistsSeeded(userId: string): LocalPlaylistRecord[] {
  const persisted = getUserPersistedState(userId);
  if (!Array.isArray(persisted.localPlaylists)) {
    const archive: LocalPlaylistRecord = {
      id: makeLocalId('loc'),
      title: 'Watched Archive',
      description: '[QueueDay] Local archive playlist for watched videos (0 API quota).',
      privacyStatus: 'private',
      publishedAt: new Date().toISOString(),
      isDailyGenerated: false,
      items: [],
    };
    saveUserLocalPlaylists(userId, [archive]);
    return [archive];
  }
  return persisted.localPlaylists;
}

export function listLocalPlaylistSummaries(userId: string): YouTubePlaylistSummary[] {
  const list = ensureLocalPlaylistsSeeded(userId);
  return [...list]
    .sort((a, b) => Date.parse(b.publishedAt) - Date.parse(a.publishedAt))
    .map(toPlaylistSummary);
}

export function buildUnifiedMembershipMap(
  userId: string
): Map<string, Array<{ id: string; title: string; storageSource: StorageMode }>> {
  const membership = new Map<
    string,
    Array<{ id: string; title: string; storageSource: StorageMode }>
  >();

  const localList = ensureLocalPlaylistsSeeded(userId);
  for (const candidate of localList) {
    const seen = new Set<string>();
    for (const item of candidate.items) {
      if (seen.has(item.videoId)) continue;
      seen.add(item.videoId);
      const arr = membership.get(item.videoId) || [];
      arr.push({ id: candidate.id, title: candidate.title, storageSource: 'local' });
      membership.set(item.videoId, arr);
    }
  }

  const ytCached = getUserCachedYouTubePlaylists(userId);
  for (const candidate of ytCached) {
    const seen = new Set<string>();
    for (const item of candidate.items) {
      if (seen.has(item.videoId)) continue;
      seen.add(item.videoId);
      const arr = membership.get(item.videoId) || [];
      arr.push({ id: candidate.id, title: candidate.title, storageSource: 'youtube' });
      membership.set(item.videoId, arr);
    }
  }

  return membership;
}

export function listCachedYouTubePlaylistSummaries(userId: string): YouTubePlaylistSummary[] {
  const list = getUserCachedYouTubePlaylists(userId);
  return [...list].map((pl) => ({
    id: pl.id,
    title: pl.title,
    description: pl.description,
    itemCount: Math.max(pl.itemCount ?? 0, pl.items?.length ?? 0),
    privacyStatus: pl.privacyStatus,
    publishedAt: pl.publishedAt,
    updatedAt: computePlaylistUpdatedAt(pl.publishedAt, pl.items || []),
    thumbnailUrl: pl.thumbnailUrl || pl.items[0]?.thumbnailUrl || '',
    isDailyGenerated: pl.isDailyGenerated,
    storageSource: 'youtube' as const,
    itemsLoaded: pl.itemsLoaded,
  }));
}

export async function getYouTubePlaylistItemsWithCache(
  userId: string,
  token: string,
  playlistId: string,
  forceRefresh = false
): Promise<YouTubeVideoItem[]> {
  const cachedList = [...getUserCachedYouTubePlaylists(userId)];
  const cachedIndex = cachedList.findIndex((p) => p.id === playlistId);
  const cachedRecord = cachedIndex >= 0 ? cachedList[cachedIndex] : undefined;

  let rawItems: YouTubeVideoItem[] | null = null;
  const isComplete =
    cachedRecord &&
    cachedRecord.itemsLoaded &&
    (cachedRecord.items.length > 0 || (cachedRecord.itemCount ?? 0) === 0);

  if (!forceRefresh && isComplete) {
    rawItems = cachedRecord.items;
  } else {
    rawItems = await listPlaylistItems(token, playlistId);
    if (cachedRecord) {
      cachedList[cachedIndex] = {
        ...cachedRecord,
        itemCount: Math.max(cachedRecord.itemCount ?? 0, rawItems.length),
        itemsLoaded: true,
        items: rawItems,
        thumbnailUrl: cachedRecord.thumbnailUrl || rawItems[0]?.thumbnailUrl || '',
      };
      saveUserCachedYouTubePlaylists(userId, cachedList);
    }
  }

  const membership = buildUnifiedMembershipMap(userId);
  return rawItems.map((item, idx) => ({
    ...item,
    position: idx,
    inPlaylists: membership.get(item.videoId) || [],
  }));
}

export function getLocalPlaylistItems(userId: string, playlistId: string): YouTubeVideoItem[] {
  const list = ensureLocalPlaylistsSeeded(userId);
  const pl = list.find((p) => p.id === playlistId);
  if (!pl) {
    throw new Error('Local playlist could not be found.');
  }

  const membership = buildUnifiedMembershipMap(userId);

  return pl.items.map((item, idx) => ({
    ...item,
    position: idx,
    inPlaylists: membership.get(item.videoId) || [],
  }));
}

export function createLocalPlaylistRecord(
  userId: string,
  title: string,
  description: string,
  privacyStatus: PlaylistPrivacy,
  isDailyGenerated = false
): YouTubePlaylistSummary {
  const list = [...ensureLocalPlaylistsSeeded(userId)];
  const record: LocalPlaylistRecord = {
    id: makeLocalId('loc'),
    title,
    description,
    privacyStatus,
    publishedAt: new Date().toISOString(),
    isDailyGenerated,
    items: [],
  };
  list.unshift(record);
  saveUserLocalPlaylists(userId, list);
  return toPlaylistSummary(record);
}

export function addVideoToLocalPlaylist(
  userId: string,
  playlistId: string,
  video: {
    videoId: string;
    title?: string;
    channelTitle?: string;
    thumbnailUrl?: string;
  }
): string {
  const list = [...ensureLocalPlaylistsSeeded(userId)];
  const target = list.find((p) => p.id === playlistId);
  if (!target) {
    throw new Error('Local playlist could not be found.');
  }

  const existing = target.items.find((i) => i.videoId === video.videoId);
  if (existing) {
    return existing.playlistItemId;
  }

  const playlistItemId = makeLocalId('litem');
  const nowIso = new Date().toISOString();
  target.items.unshift({
    playlistItemId,
    videoId: video.videoId,
    title: (video.title || `YouTube Video (${video.videoId})`).slice(0, 200),
    channelTitle: (video.channelTitle || 'YouTube').slice(0, 120),
    channelId: '',
    publishedAt: nowIso,
    addedAt: nowIso,
    thumbnailUrl:
      video.thumbnailUrl || `https://i.ytimg.com/vi/${video.videoId}/hqdefault.jpg`,
    position: 0,
  });
  target.items.forEach((item, idx) => {
    item.position = idx;
  });

  saveUserLocalPlaylists(userId, list);
  return playlistItemId;
}

function isFatalApiError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  const status = (err as { status?: number }).status;
  const msg = err.message.toLowerCase();
  return (
    status === 401 ||
    msg.includes('quotaexceeded') ||
    msg.includes('dailylimitexceeded') ||
    msg.includes('invalid or expired google oauth2')
  );
}

export async function getCachedSubscriptions(
  userId: string,
  token: string,
  forceRefresh = false
): Promise<YouTubeSubscriptionChannel[]> {
  const existing = subscriptionsCache.get(userId);
  if (!forceRefresh && existing && Date.now() - existing.fetchedAtMs < 900_000) {
    return existing.channels;
  }

  const channels = await listAllSubscriptions(token);
  subscriptionsCache.set(userId, { fetchedAtMs: Date.now(), channels });
  return channels;
}

export async function resolveTargetChannels(
  userId: string,
  token: string,
  config: AutomationConfig,
  requireNonEmptyBell = false
): Promise<{ channels: YouTubeSubscriptionChannel[]; totalSubscribed: number }> {
  if (config.channelFilterMode === 'bell_only') {
    if (config.bellChannelIds.length === 0) {
      if (requireNonEmptyBell) {
        throw new Error(
          'No notification-bell channels selected yet. Open Automation -> Notification Bell Channels and add or check the channels you turned the bell ON for.'
        );
      }
      return { channels: [], totalSubscribed: 0 };
    }

    const savedMetaMap = new Map(
      (config.bellChannels || []).map((c) => [c.channelId, c])
    );
    const cachedSubs = subscriptionsCache.get(userId)?.channels || [];
    const subMap = new Map(cachedSubs.map((c) => [c.channelId, c]));
    const bellChannels: YouTubeSubscriptionChannel[] = config.bellChannelIds.map(
      (id) =>
        savedMetaMap.get(id) ||
        subMap.get(id) || {
          channelId: id,
          title: id,
          description: '',
          thumbnailUrl: '',
        }
    );
    return {
      channels: bellChannels,
      totalSubscribed: cachedSubs.length || bellChannels.length,
    };
  }

  const allSubs = await getCachedSubscriptions(userId, token);
  const excludedSet = new Set(config.excludedChannelIds);
  return {
    channels: allSubs.filter((c) => !excludedSet.has(c.channelId)),
    totalSubscribed: allSubs.length,
  };
}

export async function getCachedNotifications(
  userId: string,
  token: string,
  forceRefresh = false
): Promise<NotificationsPayload> {
  const existing = notificationsCache.get(userId);
  if (!forceRefresh && existing && Date.now() - existing.fetchedAtMs < 120_000) {
    return existing.payload;
  }

  const config = getUserConfig(userId);
  let targetChannels: YouTubeSubscriptionChannel[] = [];
  try {
    const resolved = await resolveTargetChannels(userId, token, config, false);
    targetChannels = resolved.channels;
  } catch {
    targetChannels = [];
  }

  const payload = await fetchYouTubeNotifications(token, targetChannels, {
    fallbackToRssOnQuota: config.storageMode === 'local',
  });
  notificationsCache.set(userId, { fetchedAtMs: Date.now(), payload });
  return payload;
}

export function invalidateMembershipCache(userId: string): void {
  membershipCache.delete(userId);
}

export function patchMembershipAddVideos(
  userId: string,
  playlist: { id: string; title: string },
  videoIds: string[]
): void {
  const existing = membershipCache.get(userId);
  if (!existing || videoIds.length === 0) return;

  for (const videoId of videoIds) {
    const list = existing.map.get(videoId) || [];
    if (!list.some((p) => p.id === playlist.id)) {
      list.push({ id: playlist.id, title: playlist.title });
      existing.map.set(videoId, list);
    }
  }
}

export function patchMembershipDeletePlaylists(userId: string, playlistIds: string[]): void {
  const existing = membershipCache.get(userId);
  if (!existing || playlistIds.length === 0) return;
  const deletedSet = new Set(playlistIds);

  for (const [videoId, list] of existing.map.entries()) {
    const filtered = list.filter((p) => !deletedSet.has(p.id));
    if (filtered.length === 0) {
      existing.map.delete(videoId);
    } else if (filtered.length !== list.length) {
      existing.map.set(videoId, filtered);
    }
  }
}

export async function patchMembershipRefreshPlaylist(
  userId: string,
  token: string,
  playlist: { id: string; title: string }
): Promise<void> {
  const existing = membershipCache.get(userId);
  if (!existing) return;

  try {
    const items = await listPlaylistItems(token, playlist.id);
    const presentIds = new Set(items.map((item) => item.videoId));

    // Remove stale entries for this playlist if the video is no longer in it
    for (const [videoId, list] of existing.map.entries()) {
      if (!presentIds.has(videoId) && list.some((p) => p.id === playlist.id)) {
        const filtered = list.filter((p) => p.id !== playlist.id);
        if (filtered.length === 0) {
          existing.map.delete(videoId);
        } else {
          existing.map.set(videoId, filtered);
        }
      }
    }

    // Ensure present videos have this playlist listed
    for (const videoId of presentIds) {
      const list = existing.map.get(videoId) || [];
      if (!list.some((p) => p.id === playlist.id)) {
        list.push({ id: playlist.id, title: playlist.title });
        existing.map.set(videoId, list);
      }
    }
  } catch {
    // Non-fatal: leave cache as-is
  }
}

export async function getVideoPlaylistMembership(
  userId: string,
  token: string,
  forceRefresh = false
): Promise<Map<string, Array<{ id: string; title: string }>>> {
  const existing = membershipCache.get(userId);
  if (!forceRefresh && existing && Date.now() - existing.builtAtMs < 300_000) {
    return existing.map;
  }

  const playlists = await listMyPlaylists(token);
  const map = await buildPlaylistMembershipMap(token, playlists);
  membershipCache.set(userId, { builtAtMs: Date.now(), map });
  return map;
}

export function getUserConfig(userId: string): AutomationConfig {
  const existing = userConfigs.get(userId);
  if (existing) {
    return existing;
  }
  const persisted = getUserPersistedState(userId).config;
  const initial: AutomationConfig = {
    ...DEFAULT_CONFIG,
    ...(persisted || {}),
    storageMode: persisted?.storageMode === 'youtube' ? 'youtube' : 'local',
    bellChannelIds: Array.isArray(persisted?.bellChannelIds) ? persisted.bellChannelIds : [],
    bellChannels: Array.isArray(persisted?.bellChannels) ? persisted.bellChannels : [],
    excludedChannelIds: Array.isArray(persisted?.excludedChannelIds)
      ? persisted.excludedChannelIds
      : [],
    pinnedPlaylistIds: Array.isArray(persisted?.pinnedPlaylistIds)
      ? persisted.pinnedPlaylistIds
      : [],
    hiddenVideoIds: Array.isArray(persisted?.hiddenVideoIds)
      ? persisted.hiddenVideoIds
      : [],
    watchedVideoIds: Array.isArray(persisted?.watchedVideoIds)
      ? persisted.watchedVideoIds
      : [],
  };
  userConfigs.set(userId, initial);
  return initial;
}

export function updateUserConfig(
  userId: string,
  patch: Partial<AutomationConfig>
): AutomationConfig {
  const current = getUserConfig(userId);
  const next: AutomationConfig = {
    ...current,
    ...patch,
    bellChannelIds: Array.isArray(patch.bellChannelIds)
      ? patch.bellChannelIds
      : current.bellChannelIds,
    bellChannels: Array.isArray(patch.bellChannels)
      ? patch.bellChannels
      : current.bellChannels,
    excludedChannelIds: Array.isArray(patch.excludedChannelIds)
      ? patch.excludedChannelIds
      : current.excludedChannelIds,
    pinnedPlaylistIds: Array.isArray(patch.pinnedPlaylistIds)
      ? patch.pinnedPlaylistIds
      : current.pinnedPlaylistIds,
    hiddenVideoIds: Array.isArray(patch.hiddenVideoIds)
      ? patch.hiddenVideoIds
      : current.hiddenVideoIds,
    watchedVideoIds: Array.isArray(patch.watchedVideoIds)
      ? patch.watchedVideoIds
      : current.watchedVideoIds,
  };
  userConfigs.set(userId, next);
  saveUserConfigState(userId, next);
  return next;
}

function recordWatchedVideosIfArchive(
  userId: string,
  targetPlaylistId: string,
  targetPlaylistTitle: string,
  videoIds: string[]
): void {
  if (videoIds.length === 0) return;
  const config = getUserConfig(userId);
  const watchedTitle = (config.targetWatchedPlaylistTitle || 'Watched Archive').trim().toLowerCase();
  const titleLower = targetPlaylistTitle.trim().toLowerCase();
  const isArchive =
    (config.targetWatchedPlaylistId && targetPlaylistId === config.targetWatchedPlaylistId) ||
    titleLower === watchedTitle ||
    titleLower === 'watched archive';
  if (!isArchive) return;

  const existing = config.watchedVideoIds || [];
  const mergedSet = new Set([...videoIds, ...existing]);
  updateUserConfig(userId, { watchedVideoIds: [...mergedSet].slice(0, 1000) });
}

export function registerActiveSession(session: VerifiedUserSession): void {
  activeSessions.set(session.userId, session);
}

export function clearActiveSession(userId: string): void {
  activeSessions.delete(userId);
  subscriptionsCache.delete(userId);
  membershipCache.delete(userId);
  notificationsCache.delete(userId);
}

export function getUserJobs(userId: string): BackgroundJob[] {
  return [...(jobsByUser.get(userId) || [])].sort(
    (a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt)
  );
}

export function getJobById(userId: string, jobId: string): BackgroundJob | null {
  const job = jobsById.get(jobId);
  if (!job || job.userId !== userId) return null;
  return job;
}

function appendJobLog(
  job: BackgroundJob,
  message: string,
  level: 'info' | 'success' | 'warn' | 'error' = 'info'
): void {
  job.logs.push({
    timestamp: new Date().toISOString(),
    message,
    level,
  });
  if (job.logs.length > 80) {
    job.logs.shift();
  }
}

function createJobRecord(
  userId: string,
  type: JobType,
  trigger: 'manual' | 'scheduled',
  initialLabel: string
): BackgroundJob {
  const job: BackgroundJob = {
    id: crypto.randomUUID(),
    userId,
    type,
    trigger,
    status: 'queued',
    createdAt: new Date().toISOString(),
    startedAt: null,
    completedAt: null,
    durationMs: null,
    progress: {
      current: 0,
      total: 1,
      label: initialLabel,
    },
    summary: {},
    error: null,
    logs: [],
  };

  jobsById.set(job.id, job);
  const list = jobsByUser.get(userId) || [];
  list.unshift(job);
  if (list.length > 40) {
    const removed = list.pop();
    if (removed) jobsById.delete(removed.id);
  }
  jobsByUser.set(userId, list);

  return job;
}

export function enqueueDailySyncJob(
  userId: string,
  token: string,
  trigger: 'manual' | 'scheduled',
  targetDateOverride?: string
): BackgroundJob {
  // Prevent duplicate concurrent daily syncs for the same user
  const active = (jobsByUser.get(userId) || []).find(
    (j) => j.type === 'daily_sync' && (j.status === 'queued' || j.status === 'running')
  );
  if (active) {
    return active;
  }

  const job = createJobRecord(userId, 'daily_sync', trigger, 'Queued daily bell-channel scan');
  appendJobLog(
    job,
    trigger === 'scheduled'
      ? `Triggered automatically after midnight Pacific Time API quota reset${
          targetDateOverride ? ` for ${targetDateOverride}` : ''
        }.`
      : 'Queued manual daily upload sync.'
  );

  queueMicrotask(() => {
    void executeDailySyncJob(job, token, targetDateOverride);
  });

  return job;
}

async function executeDailySyncJob(
  job: BackgroundJob,
  token: string,
  targetDateOverride?: string
): Promise<void> {
  const startMs = Date.now();
  job.status = 'running';
  job.startedAt = new Date().toISOString();

  try {
    const config = getUserConfig(job.userId);
    const isLocalMode = config.storageMode === 'local';
    const targetDateStr =
      targetDateOverride || formatDateForTimezone(new Date(), config.timezone, 'YYYY-MM-DD');
    const playlistTitle = renderPlaylistTitleForDateString(
      config.playlistTemplate,
      config.dateFormat,
      targetDateStr
    );

    job.progress = { current: 0, total: 1, label: 'Loading notification-bell channels' };
    const resolved = await resolveTargetChannels(job.userId, token, config, true);
    const activeSubs = resolved.channels;

    appendJobLog(
      job,
      `${isLocalMode ? '[Local Queue · 0 API Quota] ' : ''}${
        config.channelFilterMode === 'bell_only'
          ? `Scanning ${activeSubs.length} notification-bell channel(s) for uploads on ${targetDateStr}.`
          : `Scanning ${activeSubs.length} of ${resolved.totalSubscribed} subscribed channel(s) for uploads on ${targetDateStr}.`
      }`
    );

    const cutoffIso = new Date(
      Date.parse(`${targetDateStr}T00:00:00Z`) - 36 * 3600 * 1000
    ).toISOString();

    job.progress = {
      current: 0,
      total: Math.max(1, activeSubs.length),
      label: `Scanning ${activeSubs.length} channels in parallel`,
    };

    let scannedCount = 0;
    let channelErrors = 0;
    let fatalChannelError: Error | null = null;

    const perChannelResults = await runWithConcurrency(activeSubs, 6, async (channel) => {
      if (fatalChannelError) return [];
      try {
        const vids = await fetchRecentUploadsForChannel(token, channel, cutoffIso, 20, {
          rssOnly: isLocalMode,
        });
        return vids;
      } catch (err) {
        if (isFatalApiError(err)) {
          fatalChannelError = err instanceof Error ? err : new Error(String(err));
          return [];
        }
        channelErrors += 1;
        return [];
      } finally {
        scannedCount += 1;
        job.progress = {
          current: scannedCount,
          total: Math.max(1, activeSubs.length),
          label: `Scanned ${scannedCount} / ${activeSubs.length} channels`,
        };
      }
    });

    if (fatalChannelError) {
      throw fatalChannelError;
    }

    if (channelErrors > 0) {
      appendJobLog(
        job,
        `${channelErrors} channel feed(s) could not be read and were skipped.`,
        'warn'
      );
    }

    // Keep strictly videos uploaded on targetDateStr in the user's configured timezone
    const videoMap = new Map<
      string,
      { videoId: string; title: string; channelTitle: string; publishedAt: string }
    >();
    for (const group of perChannelResults) {
      for (const vid of group) {
        const uploadDay = formatDateForTimezone(
          new Date(vid.publishedAt),
          config.timezone,
          'YYYY-MM-DD'
        );
        if (uploadDay === targetDateStr && !videoMap.has(vid.videoId)) {
          videoMap.set(vid.videoId, vid);
        }
      }
    }

    const collectedVideos = [...videoMap.values()].sort(
      (a, b) => Date.parse(b.publishedAt) - Date.parse(a.publishedAt)
    );

    job.summary.channelsScanned = activeSubs.length;
    job.summary.videosFound = collectedVideos.length;

    appendJobLog(
      job,
      `Found ${collectedVideos.length} video(s) uploaded on ${targetDateStr} (${config.timezone}).`
    );

    if (collectedVideos.length === 0) {
      job.status = 'completed';
      job.completedAt = new Date().toISOString();
      job.durationMs = Date.now() - startMs;
      job.summary.videosAdded = 0;
      job.summary.duplicatesSkipped = 0;
      job.summary.targetPlaylistTitle = playlistTitle;
      job.progress = { current: 1, total: 1, label: `No uploads found on ${targetDateStr}` };
      appendJobLog(
        job,
        `No uploads found on ${targetDateStr}; skipped creating an empty daily playlist.`,
        'info'
      );
      return;
    }

    if (isLocalMode) {
      const localList = [...ensureLocalPlaylistsSeeded(job.userId)];
      let targetLocal = localList.find((p) => p.title === playlistTitle);
      if (!targetLocal) {
        targetLocal = {
          id: makeLocalId('loc'),
          title: playlistTitle,
          description: `[QueueDay] Automated local daily feed for ${formatYYYYMMDD(
            targetDateStr,
            config.dateFormat
          )} (0 API quota).`,
          privacyStatus: config.playlistPrivacy,
          publishedAt: new Date().toISOString(),
          isDailyGenerated: true,
          items: [],
        };
        localList.unshift(targetLocal);
        appendJobLog(job, `Created new local daily playlist "${targetLocal.title}".`, 'success');
      } else {
        appendJobLog(job, `Reusing existing local daily playlist "${targetLocal.title}".`);
      }

      const existingVideoIds = new Set(targetLocal.items.map((i) => i.videoId));
      const videosToInsert = collectedVideos.filter((v) => !existingVideoIds.has(v.videoId));
      const duplicatesSkipped = collectedVideos.length - videosToInsert.length;
      const nowIso = new Date().toISOString();

      for (const video of videosToInsert) {
        targetLocal.items.push({
          playlistItemId: makeLocalId('litem'),
          videoId: video.videoId,
          title: video.title,
          channelTitle: video.channelTitle,
          channelId: '',
          publishedAt: video.publishedAt,
          addedAt: nowIso,
          thumbnailUrl: `https://i.ytimg.com/vi/${video.videoId}/hqdefault.jpg`,
          position: targetLocal.items.length,
        });
      }
      targetLocal.items.forEach((item, idx) => {
        item.position = idx;
      });
      saveUserLocalPlaylists(job.userId, localList);

      job.status = 'completed';
      job.completedAt = new Date().toISOString();
      job.durationMs = Date.now() - startMs;
      job.progress = {
        current: 1,
        total: 1,
        label: `Added ${videosToInsert.length} video(s) locally`,
      };
      job.summary = {
        channelsScanned: activeSubs.length,
        videosFound: collectedVideos.length,
        videosAdded: videosToInsert.length,
        duplicatesSkipped,
        targetPlaylistId: targetLocal.id,
        targetPlaylistTitle: targetLocal.title,
      };
      appendJobLog(
        job,
        `Local sync finished (0 YouTube quota used): added ${videosToInsert.length} video(s) (${duplicatesSkipped} already in playlist) to "${targetLocal.title}".`,
        'success'
      );
      return;
    }

    // YouTube account playlist mode
    const existingPlaylists = await listMyPlaylists(token);
    let targetPlaylist = existingPlaylists.find((p) => p.title === playlistTitle);

    if (!targetPlaylist) {
      job.progress = {
        current: 0,
        total: collectedVideos.length,
        label: `Creating "${playlistTitle}"`,
      };
      targetPlaylist = await createPlaylist(
        token,
        playlistTitle,
        `[QueueDay] Automated daily subscription feed for ${formatYYYYMMDD(
          targetDateStr,
          config.dateFormat
        )}.`,
        config.playlistPrivacy
      );
      appendJobLog(job, `Created new daily playlist "${targetPlaylist.title}".`, 'success');
    } else {
      appendJobLog(job, `Reusing existing daily playlist "${targetPlaylist.title}".`);
    }

    const existingItems = await listPlaylistItems(token, targetPlaylist.id);
    const existingVideoIds = new Set(existingItems.map((i) => i.videoId));

    const videosToInsert = collectedVideos.filter((v) => !existingVideoIds.has(v.videoId));
    const duplicatesSkipped = collectedVideos.length - videosToInsert.length;

    let added = 0;
    job.progress = {
      current: 0,
      total: Math.max(1, videosToInsert.length),
      label: `Adding ${videosToInsert.length} video(s) to "${targetPlaylist.title}"`,
    };

    for (const video of videosToInsert) {
      await insertVideoIntoPlaylist(token, targetPlaylist.id, video.videoId);
      added += 1;
      job.progress = {
        current: added,
        total: Math.max(1, videosToInsert.length),
        label: `Added ${added} / ${videosToInsert.length} videos`,
      };
    }

    job.status = 'completed';
    job.completedAt = new Date().toISOString();
    job.durationMs = Date.now() - startMs;
    await refreshCachedYouTubePlaylistItems(job.userId, token, targetPlaylist);
    patchMembershipAddVideos(
      job.userId,
      { id: targetPlaylist.id, title: targetPlaylist.title },
      videosToInsert.map((v) => v.videoId)
    );
    job.summary = {
      channelsScanned: activeSubs.length,
      videosFound: collectedVideos.length,
      videosAdded: added,
      duplicatesSkipped,
      targetPlaylistId: targetPlaylist.id,
      targetPlaylistTitle: targetPlaylist.title,
    };

    appendJobLog(
      job,
      `Sync finished: added ${added} video(s) (${duplicatesSkipped} already in playlist) to "${targetPlaylist.title}".`,
      'success'
    );
  } catch (err) {
    job.status = 'failed';
    job.completedAt = new Date().toISOString();
    job.durationMs = Date.now() - startMs;
    job.error = err instanceof Error ? err.message : 'Daily sync task failed';
    appendJobLog(job, job.error, 'error');
  }
}

export interface SyncDaysPayload {
  dates: string[];
  createEmptyIfNone?: boolean;
}

export function enqueueSyncSelectedDaysJob(
  userId: string,
  token: string,
  payload: SyncDaysPayload
): BackgroundJob {
  const uniqueDates = [...new Set(payload.dates)].sort();
  const job = createJobRecord(
    userId,
    'sync_days',
    'manual',
    `Queued playlist sync for ${uniqueDates.length} selected day(s)`
  );
  job.summary.selectedDates = uniqueDates;
  appendJobLog(
    job,
    `Queued background sync for selected day(s): ${uniqueDates.join(', ')}.`
  );

  queueMicrotask(() => {
    void executeSyncSelectedDaysJob(job, token, uniqueDates, Boolean(payload.createEmptyIfNone));
  });

  return job;
}

async function executeSyncSelectedDaysJob(
  job: BackgroundJob,
  token: string,
  dates: string[],
  createEmptyIfNone: boolean
): Promise<void> {
  const startMs = Date.now();
  job.status = 'running';
  job.startedAt = new Date().toISOString();

  try {
    const config = getUserConfig(job.userId);
    const isLocalMode = config.storageMode === 'local';
    const selectedDateSet = new Set(dates);
    const earliestDate = dates[0];
    const cutoffIso = new Date(
      Date.parse(`${earliestDate}T00:00:00Z`) - 36 * 3600 * 1000
    ).toISOString();

    job.progress = { current: 0, total: 1, label: 'Loading notification-bell channels' };
    const resolved = await resolveTargetChannels(job.userId, token, config, true);
    const activeSubs = resolved.channels;

    appendJobLog(
      job,
      `${isLocalMode ? '[Local Queue · 0 API Quota] ' : ''}${
        config.channelFilterMode === 'bell_only'
          ? `Scanning ${activeSubs.length} notification-bell channel(s) for uploads matching ${dates.length} selected day(s).`
          : `Scanning ${activeSubs.length} active channel(s) for uploads matching ${dates.length} selected day(s).`
      }`
    );

    let scannedCount = 0;
    let channelErrors = 0;
    let fatalChannelError: Error | null = null;
    job.progress = {
      current: 0,
      total: Math.max(1, activeSubs.length),
      label: `Scanning ${activeSubs.length} channels in parallel`,
    };

    const perChannelResults = await runWithConcurrency(activeSubs, 6, async (channel) => {
      if (fatalChannelError) return [];
      try {
        return await fetchRecentUploadsForChannel(token, channel, cutoffIso, 25, {
          rssOnly: isLocalMode,
        });
      } catch (err) {
        if (isFatalApiError(err)) {
          fatalChannelError = err instanceof Error ? err : new Error(String(err));
          return [];
        }
        channelErrors += 1;
        return [];
      } finally {
        scannedCount += 1;
        job.progress = {
          current: scannedCount,
          total: Math.max(1, activeSubs.length),
          label: `Scanned ${scannedCount} / ${activeSubs.length} channels`,
        };
      }
    });

    if (fatalChannelError) {
      throw fatalChannelError;
    }

    if (channelErrors > 0) {
      appendJobLog(job, `${channelErrors} channel feed(s) could not be read and were skipped.`, 'warn');
    }

    // Group unique videos by local calendar YYYY-MM-DD in the user's configured timezone
    const videosByDay = new Map<
      string,
      Map<string, { videoId: string; title: string; channelTitle: string; publishedAt: string }>
    >();
    for (const dateStr of dates) {
      videosByDay.set(dateStr, new Map());
    }

    let totalMatched = 0;
    for (const group of perChannelResults) {
      for (const vid of group) {
        const dayKey = formatDateForTimezone(
          new Date(vid.publishedAt),
          config.timezone,
          'YYYY-MM-DD'
        );
        if (selectedDateSet.has(dayKey)) {
          const dayMap = videosByDay.get(dayKey);
          if (dayMap && !dayMap.has(vid.videoId)) {
            dayMap.set(vid.videoId, vid);
            totalMatched += 1;
          }
        }
      }
    }

    if (isLocalMode) {
      const localList = [...ensureLocalPlaylistsSeeded(job.userId)];
      let totalAdded = 0;
      let totalSkipped = 0;
      let totalCreated = 0;
      let lastTargetId = '';
      let lastTargetTitle = '';
      const nowIso = new Date().toISOString();

      for (let i = 0; i < dates.length; i += 1) {
        const dateStr = dates[i];
        const dayVideos = [...(videosByDay.get(dateStr)?.values() || [])].sort(
          (a, b) => Date.parse(b.publishedAt) - Date.parse(a.publishedAt)
        );
        const playlistTitle = renderPlaylistTitleForDateString(
          config.playlistTemplate,
          config.dateFormat,
          dateStr
        );

        if (dayVideos.length === 0 && !createEmptyIfNone) {
          appendJobLog(
            job,
            `${dateStr}: 0 uploads found; skipped creating an empty local playlist.`,
            'info'
          );
          continue;
        }

        let targetLocal = localList.find((p) => p.title === playlistTitle);
        if (!targetLocal) {
          targetLocal = {
            id: makeLocalId('loc'),
            title: playlistTitle,
            description: `[QueueDay] Local daily subscription feed for ${formatYYYYMMDD(
              dateStr,
              config.dateFormat
            )} (0 API quota).`,
            privacyStatus: config.playlistPrivacy,
            publishedAt: nowIso,
            isDailyGenerated: true,
            items: [],
          };
          localList.unshift(targetLocal);
          totalCreated += 1;
          appendJobLog(job, `Created local playlist "${targetLocal.title}".`, 'success');
        } else {
          appendJobLog(job, `Using existing local playlist "${targetLocal.title}".`);
        }

        lastTargetId = targetLocal.id;
        lastTargetTitle = targetLocal.title;

        const existingVideoIds = new Set(targetLocal.items.map((item) => item.videoId));
        const toInsert = dayVideos.filter((v) => !existingVideoIds.has(v.videoId));
        totalSkipped += dayVideos.length - toInsert.length;

        for (const video of toInsert) {
          targetLocal.items.push({
            playlistItemId: makeLocalId('litem'),
            videoId: video.videoId,
            title: video.title,
            channelTitle: video.channelTitle,
            channelId: '',
            publishedAt: video.publishedAt,
            addedAt: nowIso,
            thumbnailUrl: `https://i.ytimg.com/vi/${video.videoId}/hqdefault.jpg`,
            position: targetLocal.items.length,
          });
          totalAdded += 1;
        }
        targetLocal.items.forEach((item, idx) => {
          item.position = idx;
        });

        job.progress = {
          current: i + 1,
          total: Math.max(1, dates.length),
          label: `Populated "${targetLocal.title}" (${toInsert.length} video(s))`,
        };
        appendJobLog(
          job,
          `${dateStr}: added ${toInsert.length} video(s) locally to "${targetLocal.title}".`,
          'success'
        );
      }

      saveUserLocalPlaylists(job.userId, localList);

      job.status = 'completed';
      job.completedAt = new Date().toISOString();
      job.durationMs = Date.now() - startMs;
      job.summary = {
        channelsScanned: activeSubs.length,
        videosFound: totalMatched,
        videosAdded: totalAdded,
        duplicatesSkipped: totalSkipped,
        playlistsCreated: totalCreated,
        selectedDates: dates,
        targetPlaylistId: lastTargetId || undefined,
        targetPlaylistTitle: lastTargetTitle || undefined,
      };
      return;
    }

    const existingPlaylists = await listMyPlaylists(token);
    let totalAdded = 0;
    let totalSkipped = 0;
    let totalCreated = 0;
    let lastTargetId = '';
    let lastTargetTitle = '';

    for (let i = 0; i < dates.length; i += 1) {
      const dateStr = dates[i];
      const dayVideos = [...(videosByDay.get(dateStr)?.values() || [])].sort(
        (a, b) => Date.parse(b.publishedAt) - Date.parse(a.publishedAt)
      );
      const playlistTitle = renderPlaylistTitleForDateString(
        config.playlistTemplate,
        config.dateFormat,
        dateStr
      );

      if (dayVideos.length === 0 && !createEmptyIfNone) {
        appendJobLog(
          job,
          `${dateStr}: 0 uploads found; skipped creating an empty playlist.`,
          'info'
        );
        continue;
      }

      let targetPlaylist = existingPlaylists.find((p) => p.title === playlistTitle);
      if (!targetPlaylist) {
        targetPlaylist = await createPlaylist(
          token,
          playlistTitle,
          `[QueueDay] Daily subscription feed for ${formatYYYYMMDD(dateStr, config.dateFormat)}.`,
          config.playlistPrivacy
        );
        existingPlaylists.push(targetPlaylist);
        totalCreated += 1;
        appendJobLog(job, `Created playlist "${targetPlaylist.title}".`, 'success');
      } else {
        appendJobLog(job, `Using existing playlist "${targetPlaylist.title}".`);
      }

      lastTargetId = targetPlaylist.id;
      lastTargetTitle = targetPlaylist.title;

      const existingItems = await listPlaylistItems(token, targetPlaylist.id);
      const existingVideoIds = new Set(existingItems.map((item) => item.videoId));
      const toInsert = dayVideos.filter((v) => !existingVideoIds.has(v.videoId));
      totalSkipped += dayVideos.length - toInsert.length;

      job.progress = {
        current: i + 1,
        total: Math.max(1, dates.length),
        label: `Populating "${targetPlaylist.title}" (${toInsert.length} video(s))`,
      };

      for (const video of toInsert) {
        await insertVideoIntoPlaylist(token, targetPlaylist.id, video.videoId);
        totalAdded += 1;
      }

      await refreshCachedYouTubePlaylistItems(job.userId, token, targetPlaylist);
      patchMembershipAddVideos(
        job.userId,
        { id: targetPlaylist.id, title: targetPlaylist.title },
        toInsert.map((v) => v.videoId)
      );

      appendJobLog(
        job,
        `${dateStr}: added ${toInsert.length} video(s) to "${targetPlaylist.title}".`,
        'success'
      );
    }

    job.status = 'completed';
    job.completedAt = new Date().toISOString();
    job.durationMs = Date.now() - startMs;
    job.summary = {
      channelsScanned: activeSubs.length,
      videosFound: totalMatched,
      videosAdded: totalAdded,
      duplicatesSkipped: totalSkipped,
      playlistsCreated: totalCreated,
      selectedDates: dates,
      targetPlaylistId: lastTargetId || undefined,
      targetPlaylistTitle: lastTargetTitle || undefined,
    };
  } catch (err) {
    job.status = 'failed';
    job.completedAt = new Date().toISOString();
    job.durationMs = Date.now() - startMs;
    job.error = err instanceof Error ? err.message : 'Selected days sync failed';
    appendJobLog(job, job.error, 'error');
  }
}

export interface MoveVideosPayload {
  sourcePlaylistId: string;
  targetPlaylistId?: string;
  newTargetPlaylistTitle?: string;
  items: Array<{ playlistItemId: string; videoId: string; title?: string }>;
  deleteEmptySource?: boolean;
}

export function enqueueMoveVideosJob(
  userId: string,
  token: string,
  payload: MoveVideosPayload
): BackgroundJob {
  const job = createJobRecord(
    userId,
    'move_videos',
    'manual',
    `Queued move of ${payload.items.length} watched video(s)`
  );
  appendJobLog(
    job,
    `Queued background move for ${payload.items.length} video(s) out of source playlist.`
  );

  queueMicrotask(() => {
    void executeMoveVideosJob(job, token, payload);
  });

  return job;
}

async function executeMoveVideosJob(
  job: BackgroundJob,
  token: string,
  payload: MoveVideosPayload
): Promise<void> {
  const startMs = Date.now();
  job.status = 'running';
  job.startedAt = new Date().toISOString();

  try {
    const config = getUserConfig(job.userId);

    if (payload.sourcePlaylistId.startsWith('loc_') && (!payload.targetPlaylistId || payload.targetPlaylistId.startsWith('loc_'))) {
      let localList = [...ensureLocalPlaylistsSeeded(job.userId)];
      const sourcePlaylist = localList.find((p) => p.id === payload.sourcePlaylistId);
      if (!sourcePlaylist) {
        throw new Error('Source local playlist could not be found.');
      }

      let targetPlaylist = payload.targetPlaylistId
        ? localList.find((p) => p.id === payload.targetPlaylistId)
        : undefined;

      if (!targetPlaylist && payload.newTargetPlaylistTitle) {
        const cleanTitle = payload.newTargetPlaylistTitle.trim();
        targetPlaylist = localList.find((p) => p.title === cleanTitle);
        if (!targetPlaylist) {
          targetPlaylist = {
            id: makeLocalId('loc'),
            title: cleanTitle,
            description: '[QueueDay] Local archive playlist for watched videos.',
            privacyStatus: config.playlistPrivacy,
            publishedAt: new Date().toISOString(),
            isDailyGenerated: false,
            items: [],
          };
          localList.unshift(targetPlaylist);
          appendJobLog(job, `Created local destination "${targetPlaylist.title}".`, 'success');
        }
      }

      if (!targetPlaylist) {
        throw new Error('Please choose or create a valid local destination playlist.');
      }
      if (targetPlaylist.id === sourcePlaylist.id) {
        throw new Error('Source and destination playlists must be different.');
      }

      const existingTargetVideoIds = new Set(targetPlaylist.items.map((i) => i.videoId));
      const sourceMap = new Map(sourcePlaylist.items.map((i) => [i.playlistItemId, i]));
      const removedIds = new Set<string>();
      let movedCount = 0;
      let skippedDupes = 0;

      for (const reqItem of payload.items) {
        const fullItem = sourceMap.get(reqItem.playlistItemId);
        if (!fullItem) continue;
        if (!existingTargetVideoIds.has(fullItem.videoId)) {
          targetPlaylist.items.push({
            ...fullItem,
            playlistItemId: makeLocalId('litem'),
            addedAt: new Date().toISOString(),
            position: targetPlaylist.items.length,
          });
          existingTargetVideoIds.add(fullItem.videoId);
        } else {
          skippedDupes += 1;
        }
        removedIds.add(reqItem.playlistItemId);
        movedCount += 1;
      }

      sourcePlaylist.items = sourcePlaylist.items.filter((i) => !removedIds.has(i.playlistItemId));
      sourcePlaylist.items.forEach((item, idx) => {
        item.position = idx;
      });
      targetPlaylist.items.forEach((item, idx) => {
        item.position = idx;
      });

      let deletedSourceCount = 0;
      if (payload.deleteEmptySource && sourcePlaylist.items.length === 0) {
        localList = localList.filter((p) => p.id !== sourcePlaylist.id);
        deletedSourceCount = 1;
        appendJobLog(
          job,
          `Local playlist "${sourcePlaylist.title}" became empty and was deleted.`,
          'success'
        );
      }

      saveUserLocalPlaylists(job.userId, localList);
      recordWatchedVideosIfArchive(
        job.userId,
        targetPlaylist.id,
        targetPlaylist.title,
        payload.items.map((item) => item.videoId)
      );

      job.status = 'completed';
      job.completedAt = new Date().toISOString();
      job.durationMs = Date.now() - startMs;
      job.progress = {
        current: movedCount,
        total: Math.max(1, payload.items.length),
        label: `Moved ${movedCount} / ${payload.items.length} videos locally`,
      };
      job.summary = {
        videosMoved: movedCount,
        duplicatesSkipped: skippedDupes,
        playlistsDeleted: deletedSourceCount,
        targetPlaylistId: targetPlaylist.id,
        targetPlaylistTitle: targetPlaylist.title,
      };
      appendJobLog(
        job,
        `Moved ${movedCount} video(s) locally (0 YouTube quota) from "${sourcePlaylist.title}" to "${targetPlaylist.title}".`,
        'success'
      );
      return;
    }

    const playlists = await listMyPlaylists(token);

    const sourcePlaylist = playlists.find((p) => p.id === payload.sourcePlaylistId);
    if (!sourcePlaylist) {
      throw new Error('Source playlist could not be found in your YouTube account.');
    }

    let targetPlaylist = payload.targetPlaylistId
      ? playlists.find((p) => p.id === payload.targetPlaylistId)
      : undefined;

    if (!targetPlaylist && payload.newTargetPlaylistTitle) {
      const cleanTitle = payload.newTargetPlaylistTitle.trim();
      targetPlaylist = playlists.find((p) => p.title === cleanTitle);
      if (!targetPlaylist) {
        targetPlaylist = await createPlaylist(
          token,
          cleanTitle,
          '[QueueDay] Archive playlist for watched videos.',
          config.playlistPrivacy
        );
        appendJobLog(job, `Created destination playlist "${targetPlaylist.title}".`, 'success');
      }
    }

    if (!targetPlaylist) {
      throw new Error('Please choose or create a valid destination playlist.');
    }

    if (targetPlaylist.id === sourcePlaylist.id) {
      throw new Error('Source and destination playlists must be different.');
    }

    const existingTargetItems = await listPlaylistItems(token, targetPlaylist.id);
    const existingTargetVideoIds = new Set(existingTargetItems.map((i) => i.videoId));

    let movedCount = 0;
    let skippedDupes = 0;
    job.progress = {
      current: 0,
      total: Math.max(1, payload.items.length),
      label: `Moving videos to "${targetPlaylist.title}"`,
    };

    for (const item of payload.items) {
      if (!existingTargetVideoIds.has(item.videoId)) {
        await insertVideoIntoPlaylist(token, targetPlaylist.id, item.videoId);
        existingTargetVideoIds.add(item.videoId);
      } else {
        skippedDupes += 1;
      }

      await deletePlaylistItemById(token, item.playlistItemId);
      movedCount += 1;
      job.progress = {
        current: movedCount,
        total: Math.max(1, payload.items.length),
        label: `Moved ${movedCount} / ${payload.items.length} videos`,
      };
    }

    let deletedSourceCount = 0;
    if (payload.deleteEmptySource) {
      const refreshedItems = await listPlaylistItems(token, sourcePlaylist.id, 1);
      if (refreshedItems.length === 0) {
        await deletePlaylistById(token, sourcePlaylist.id);
        deletedSourceCount = 1;
        appendJobLog(
          job,
          `Source playlist "${sourcePlaylist.title}" became empty and was deleted.`,
          'success'
        );
      }
    }

    job.status = 'completed';
    job.completedAt = new Date().toISOString();
    job.durationMs = Date.now() - startMs;
    await refreshCachedYouTubePlaylistItems(job.userId, token, targetPlaylist);
    patchMembershipAddVideos(
      job.userId,
      { id: targetPlaylist.id, title: targetPlaylist.title },
      payload.items.map((item) => item.videoId)
    );
    if (deletedSourceCount > 0) {
      removeCachedYouTubePlaylists(job.userId, [sourcePlaylist.id]);
      patchMembershipDeletePlaylists(job.userId, [sourcePlaylist.id]);
    } else {
      await refreshCachedYouTubePlaylistItems(job.userId, token, sourcePlaylist);
      await patchMembershipRefreshPlaylist(job.userId, token, {
        id: sourcePlaylist.id,
        title: sourcePlaylist.title,
      });
    }
    recordWatchedVideosIfArchive(
      job.userId,
      targetPlaylist.id,
      targetPlaylist.title,
      payload.items.map((item) => item.videoId)
    );
    job.summary = {
      videosMoved: movedCount,
      duplicatesSkipped: skippedDupes,
      playlistsDeleted: deletedSourceCount,
      targetPlaylistId: targetPlaylist.id,
      targetPlaylistTitle: targetPlaylist.title,
    };

    appendJobLog(
      job,
      `Moved ${movedCount} video(s) from "${sourcePlaylist.title}" to "${targetPlaylist.title}".`,
      'success'
    );
  } catch (err) {
    job.status = 'failed';
    job.completedAt = new Date().toISOString();
    job.durationMs = Date.now() - startMs;
    job.error = err instanceof Error ? err.message : 'Failed to move watched videos';
    appendJobLog(job, job.error, 'error');
  }
}

export interface RemoveVideosPayload {
  sourcePlaylistId: string;
  items: Array<{ playlistItemId: string; title?: string }>;
  deleteEmptySource?: boolean;
}

export function enqueueRemoveVideosJob(
  userId: string,
  token: string,
  payload: RemoveVideosPayload
): BackgroundJob {
  const job = createJobRecord(
    userId,
    'remove_videos',
    'manual',
    `Queued removal of ${payload.items.length} video(s)`
  );
  appendJobLog(
    job,
    `Queued background removal of ${payload.items.length} video(s) from playlist.`
  );

  queueMicrotask(() => {
    void executeRemoveVideosJob(job, token, payload);
  });

  return job;
}

async function executeRemoveVideosJob(
  job: BackgroundJob,
  token: string,
  payload: RemoveVideosPayload
): Promise<void> {
  const startMs = Date.now();
  job.status = 'running';
  job.startedAt = new Date().toISOString();

  try {
    const config = getUserConfig(job.userId);
    if (payload.sourcePlaylistId.startsWith('loc_')) {
      let localList = [...ensureLocalPlaylistsSeeded(job.userId)];
      const sourcePlaylist = localList.find((p) => p.id === payload.sourcePlaylistId);
      if (!sourcePlaylist) {
        throw new Error('Source local playlist could not be found.');
      }

      const removeSet = new Set(payload.items.map((i) => i.playlistItemId));
      const beforeCount = sourcePlaylist.items.length;
      sourcePlaylist.items = sourcePlaylist.items.filter((i) => !removeSet.has(i.playlistItemId));
      sourcePlaylist.items.forEach((item, idx) => {
        item.position = idx;
      });
      const removedCount = beforeCount - sourcePlaylist.items.length;

      let deletedSourceCount = 0;
      if (payload.deleteEmptySource && sourcePlaylist.items.length === 0) {
        localList = localList.filter((p) => p.id !== sourcePlaylist.id);
        deletedSourceCount = 1;
        appendJobLog(
          job,
          `Local playlist "${sourcePlaylist.title}" became empty and was deleted.`,
          'success'
        );
      }

      saveUserLocalPlaylists(job.userId, localList);

      job.status = 'completed';
      job.completedAt = new Date().toISOString();
      job.durationMs = Date.now() - startMs;
      job.progress = {
        current: removedCount,
        total: Math.max(1, payload.items.length),
        label: `Removed ${removedCount} / ${payload.items.length} videos locally`,
      };
      job.summary = {
        videosRemoved: removedCount,
        playlistsDeleted: deletedSourceCount,
      };
      appendJobLog(
        job,
        `Removed ${removedCount} video(s) locally (0 YouTube quota) from "${sourcePlaylist.title}".`,
        'success'
      );
      return;
    }

    const playlists = await listMyPlaylists(token);
    const sourcePlaylist = playlists.find((p) => p.id === payload.sourcePlaylistId);
    if (!sourcePlaylist) {
      throw new Error('Source playlist could not be found in your YouTube account.');
    }

    let removedCount = 0;
    job.progress = {
      current: 0,
      total: Math.max(1, payload.items.length),
      label: `Removing videos from "${sourcePlaylist.title}"`,
    };

    for (const item of payload.items) {
      await deletePlaylistItemById(token, item.playlistItemId);
      removedCount += 1;
      job.progress = {
        current: removedCount,
        total: Math.max(1, payload.items.length),
        label: `Removed ${removedCount} / ${payload.items.length} videos`,
      };
    }

    let deletedSourceCount = 0;
    if (payload.deleteEmptySource) {
      const refreshedItems = await listPlaylistItems(token, sourcePlaylist.id, 1);
      if (refreshedItems.length === 0) {
        await deletePlaylistById(token, sourcePlaylist.id);
        deletedSourceCount = 1;
        appendJobLog(
          job,
          `Playlist "${sourcePlaylist.title}" became empty and was deleted.`,
          'success'
        );
      }
    }

    job.status = 'completed';
    job.completedAt = new Date().toISOString();
    job.durationMs = Date.now() - startMs;
    if (deletedSourceCount > 0) {
      removeCachedYouTubePlaylists(job.userId, [sourcePlaylist.id]);
      patchMembershipDeletePlaylists(job.userId, [sourcePlaylist.id]);
    } else {
      await refreshCachedYouTubePlaylistItems(job.userId, token, sourcePlaylist);
      await patchMembershipRefreshPlaylist(job.userId, token, {
        id: sourcePlaylist.id,
        title: sourcePlaylist.title,
      });
    }
    job.summary = {
      videosRemoved: removedCount,
      playlistsDeleted: deletedSourceCount,
    };

    appendJobLog(
      job,
      `Removed ${removedCount} video(s) from "${sourcePlaylist.title}".`,
      'success'
    );
  } catch (err) {
    job.status = 'failed';
    job.completedAt = new Date().toISOString();
    job.durationMs = Date.now() - startMs;
    job.error = err instanceof Error ? err.message : 'Failed to remove videos';
    appendJobLog(job, job.error, 'error');
  }
}

export function enqueueDeleteEmptyPlaylistsJob(
  userId: string,
  token: string,
  playlistIds: string[]
): BackgroundJob {
  const job = createJobRecord(
    userId,
    'delete_empty',
    'manual',
    `Queued cleanup of ${playlistIds.length} empty playlist(s)`
  );
  appendJobLog(
    job,
    `Queued background verification and removal for ${playlistIds.length} empty playlist(s).`
  );

  queueMicrotask(() => {
    void executeDeleteEmptyJob(job, token, playlistIds);
  });

  return job;
}

async function executeDeleteEmptyJob(
  job: BackgroundJob,
  token: string,
  playlistIds: string[]
): Promise<void> {
  const startMs = Date.now();
  job.status = 'running';
  job.startedAt = new Date().toISOString();

  try {
    const localIds = playlistIds.filter((id) => id.startsWith('loc_'));
    const youtubeIds = playlistIds.filter((id) => !id.startsWith('loc_'));

    let deletedCount = 0;
    let skippedNonEmpty = 0;
    job.progress = {
      current: 0,
      total: Math.max(1, playlistIds.length),
      label: 'Verifying and removing empty playlists',
    };

    if (localIds.length > 0) {
      let localList = [...ensureLocalPlaylistsSeeded(job.userId)];
      const deletedLocalSet = new Set<string>();

      for (const id of localIds) {
        const pl = localList.find((p) => p.id === id);
        if (!pl) {
          appendJobLog(job, `Skipped local playlist ${id} (not found).`, 'warn');
          continue;
        }
        if (pl.items.length > 0) {
          skippedNonEmpty += 1;
          appendJobLog(
            job,
            `Skipped "${pl.title}" because it currently contains ${pl.items.length} video(s).`,
            'warn'
          );
          continue;
        }
        deletedLocalSet.add(id);
        deletedCount += 1;
        appendJobLog(job, `Deleted empty local playlist "${pl.title}".`, 'success');
      }

      if (deletedLocalSet.size > 0) {
        localList = localList.filter((p) => !deletedLocalSet.has(p.id));
        saveUserLocalPlaylists(job.userId, localList);
      }
    }

    if (youtubeIds.length > 0) {
      const ownedPlaylists = await listMyPlaylists(token);
      const playlistMap = new Map(ownedPlaylists.map((p) => [p.id, p]));

      const deletedYtIds: string[] = [];
      for (let i = 0; i < youtubeIds.length; i += 1) {
        const id = youtubeIds[i];
        const pl = playlistMap.get(id);
        if (!pl) {
          appendJobLog(job, `Skipped playlist ${id} (not found or not owned).`, 'warn');
          continue;
        }

        if (pl.itemCount > 0) {
          skippedNonEmpty += 1;
          appendJobLog(
            job,
            `Skipped "${pl.title}" because it currently contains ${pl.itemCount} video(s).`,
            'warn'
          );
          continue;
        }

        await deletePlaylistById(token, id);
        deletedYtIds.push(id);
        deletedCount += 1;
        appendJobLog(job, `Deleted empty playlist "${pl.title}".`, 'success');
        job.progress = {
          current: i + 1,
          total: Math.max(1, playlistIds.length),
          label: `Removed ${deletedCount} empty playlist(s)`,
        };
      }
      if (deletedYtIds.length > 0) {
        removeCachedYouTubePlaylists(job.userId, deletedYtIds);
        patchMembershipDeletePlaylists(job.userId, deletedYtIds);
      }
    }

    job.status = 'completed';
    job.completedAt = new Date().toISOString();
    job.durationMs = Date.now() - startMs;
    job.progress = {
      current: playlistIds.length,
      total: Math.max(1, playlistIds.length),
      label: `Removed ${deletedCount} empty playlist(s)`,
    };
    job.summary = {
      playlistsDeleted: deletedCount,
    };

    if (skippedNonEmpty > 0) {
      appendJobLog(
        job,
        `Completed with ${deletedCount} deleted and ${skippedNonEmpty} non-empty playlist(s) preserved.`,
        'info'
      );
    }
  } catch (err) {
    job.status = 'failed';
    job.completedAt = new Date().toISOString();
    job.durationMs = Date.now() - startMs;
    job.error = err instanceof Error ? err.message : 'Failed to delete empty playlists';
    appendJobLog(job, job.error, 'error');
  }
}

export function enqueueExportToYouTubeJob(
  userId: string,
  token: string,
  localPlaylistId: string
): BackgroundJob {
  const job = createJobRecord(
    userId,
    'export_youtube',
    'manual',
    'Queued export of local playlist to YouTube'
  );
  appendJobLog(job, 'Queued export from Local Queue to your YouTube account.');

  queueMicrotask(() => {
    void executeExportToYouTubeJob(job, token, localPlaylistId);
  });

  return job;
}

async function executeExportToYouTubeJob(
  job: BackgroundJob,
  token: string,
  localPlaylistId: string
): Promise<void> {
  const startMs = Date.now();
  job.status = 'running';
  job.startedAt = new Date().toISOString();

  try {
    const localList = getUserLocalPlaylists(job.userId);
    const localPlaylist = localList.find((p) => p.id === localPlaylistId);
    if (!localPlaylist) {
      throw new Error('Local playlist could not be found.');
    }

    if (localPlaylist.items.length === 0) {
      throw new Error('Local playlist has 0 videos to push to YouTube.');
    }

    const existingPlaylists = await listMyPlaylists(token);
    let ytPlaylist = existingPlaylists.find((p) => p.title === localPlaylist.title);

    if (!ytPlaylist) {
      ytPlaylist = await createPlaylist(
        token,
        localPlaylist.title,
        localPlaylist.description || '[QueueDay] Exported from Local Queue.',
        localPlaylist.privacyStatus
      );
      appendJobLog(job, `Created YouTube playlist "${ytPlaylist.title}".`, 'success');
    } else {
      appendJobLog(job, `Using existing YouTube playlist "${ytPlaylist.title}".`);
    }

    const existingItems = await listPlaylistItems(token, ytPlaylist.id);
    const existingIds = new Set(existingItems.map((i) => i.videoId));
    const toInsert = localPlaylist.items.filter((v) => !existingIds.has(v.videoId));
    const duplicatesSkipped = localPlaylist.items.length - toInsert.length;

    job.progress = {
      current: 0,
      total: Math.max(1, toInsert.length),
      label: `Pushing ${toInsert.length} video(s) to YouTube`,
    };

    let added = 0;
    for (const item of toInsert) {
      await insertVideoIntoPlaylist(token, ytPlaylist.id, item.videoId);
      added += 1;
      job.progress = {
        current: added,
        total: Math.max(1, toInsert.length),
        label: `Pushed ${added} / ${toInsert.length} videos to YouTube`,
      };
    }

    await refreshCachedYouTubePlaylistItems(job.userId, token, ytPlaylist);
    patchMembershipAddVideos(
      job.userId,
      { id: ytPlaylist.id, title: ytPlaylist.title },
      toInsert.map((v) => v.videoId)
    );

    job.status = 'completed';
    job.completedAt = new Date().toISOString();
    job.durationMs = Date.now() - startMs;
    job.summary = {
      videosFound: localPlaylist.items.length,
      videosAdded: added,
      duplicatesSkipped,
      targetPlaylistId: ytPlaylist.id,
      targetPlaylistTitle: ytPlaylist.title,
    };
    appendJobLog(
      job,
      `Exported ${added} video(s) (${duplicatesSkipped} already present) to YouTube playlist "${ytPlaylist.title}".`,
      'success'
    );
  } catch (err) {
    job.status = 'failed';
    job.completedAt = new Date().toISOString();
    job.durationMs = Date.now() - startMs;
    job.error = err instanceof Error ? err.message : 'Failed to push local playlist to YouTube';
    appendJobLog(job, job.error, 'error');
  }
}

export function startDailyScheduler(): void {
  if (schedulerInterval) return;

  schedulerInterval = setInterval(() => {
    const now = new Date();
    const nowMs = now.getTime();
    const ptTodayStr = formatDateForTimezone(now, 'America/Los_Angeles', 'YYYY-MM-DD');
    const ptYesterdayStr = formatDateForTimezone(
      new Date(nowMs - 86_400_000),
      'America/Los_Angeles',
      'YYYY-MM-DD'
    );
    const ptHHMM = getCurrentTimeHHMM(now, 'America/Los_Angeles');

    for (const [userId, session] of activeSessions.entries()) {
      if (session.expiresAtMs <= nowMs + 30_000) {
        activeSessions.delete(userId);
        continue;
      }

      const config = getUserConfig(userId);
      if (!config.scheduleEnabled) continue;

      if (config.autoCheckMidnightPtOnly) {
        // Trigger ONLY in the post-quota-reset midnight Pacific Time window (00:05–01:30 PT)
        if (config.lastScheduledRunDate === ptTodayStr) continue;
        if (ptHHMM >= '00:05' && ptHHMM < '01:30') {
          updateUserConfig(userId, { lastScheduledRunDate: ptTodayStr });
          enqueueDailySyncJob(userId, session.token, 'scheduled', ptYesterdayStr);
        }
        continue;
      }

      const todayStr = formatDateForTimezone(now, config.timezone, 'YYYY-MM-DD');
      if (config.lastScheduledRunDate === todayStr) continue;

      const currentHHMM = getCurrentTimeHHMM(now, config.timezone);
      if (currentHHMM >= config.scheduleTime) {
        updateUserConfig(userId, { lastScheduledRunDate: todayStr });
        enqueueDailySyncJob(userId, session.token, 'scheduled', todayStr);
      }
    }
  }, 30_000);
}

export function togglePlaylistPin(userId: string, playlistId: string): AutomationConfig {
  const config = getUserConfig(userId);
  const pinned = [...(config.pinnedPlaylistIds || [])];
  const idx = pinned.indexOf(playlistId);
  if (idx >= 0) {
    pinned.splice(idx, 1);
  } else {
    pinned.push(playlistId);
  }
  return updateUserConfig(userId, { pinnedPlaylistIds: pinned });
}

export async function deleteEntirePlaylist(
  userId: string,
  token: string | null,
  playlistId: string
): Promise<void> {
  const config = getUserConfig(userId);
  if (playlistId.startsWith('loc_') || playlistId.startsWith('local_')) {
    let list = getUserLocalPlaylists(userId);
    const exists = list.some((p) => p.id === playlistId);
    if (!exists) {
      throw new Error('Local playlist could not be found.');
    }
    list = list.filter((p) => p.id !== playlistId);
    saveUserLocalPlaylists(userId, list);
  } else {
    if (!token) {
      throw new Error('Google OAuth token is required to delete a YouTube playlist.');
    }
    await deletePlaylistById(token, playlistId);
    const cachedYt = getUserCachedYouTubePlaylists(userId).filter((p) => p.id !== playlistId);
    saveUserCachedYouTubePlaylists(userId, cachedYt);
    patchMembershipDeletePlaylists(userId, [playlistId]);
  }

  if (config.pinnedPlaylistIds?.includes(playlistId)) {
    const pinned = config.pinnedPlaylistIds.filter((id) => id !== playlistId);
    updateUserConfig(userId, { pinnedPlaylistIds: pinned });
  }
}

export function upsertCachedYouTubePlaylistSummary(
  userId: string,
  pl: YouTubePlaylistSummary,
  items: YouTubeVideoItem[] = []
): void {
  const list = [...getUserCachedYouTubePlaylists(userId)];
  const record: CachedYouTubePlaylistRecord = {
    id: pl.id,
    title: pl.title,
    description: pl.description,
    privacyStatus: (pl.privacyStatus as PlaylistPrivacy) || 'private',
    publishedAt: pl.publishedAt || new Date().toISOString(),
    thumbnailUrl: pl.thumbnailUrl || items[0]?.thumbnailUrl || '',
    isDailyGenerated: pl.isDailyGenerated,
    itemCount: items.length > 0 ? items.length : pl.itemCount,
    itemsLoaded: items.length > 0 || pl.itemCount === 0,
    items,
  };
  const idx = list.findIndex((p) => p.id === pl.id);
  if (idx >= 0) {
    list[idx] = record;
  } else {
    list.unshift(record);
  }
  saveUserCachedYouTubePlaylists(userId, list);
}

export function removeCachedYouTubePlaylists(userId: string, playlistIds: string[]): void {
  if (playlistIds.length === 0) return;
  const deletedSet = new Set(playlistIds);
  const next = getUserCachedYouTubePlaylists(userId).filter((p) => !deletedSet.has(p.id));
  saveUserCachedYouTubePlaylists(userId, next);

  const config = getUserConfig(userId);
  const nextPinned = (config.pinnedPlaylistIds || []).filter((id) => !deletedSet.has(id));
  if (nextPinned.length !== (config.pinnedPlaylistIds || []).length) {
    updateUserConfig(userId, { pinnedPlaylistIds: nextPinned });
  }
}

async function refreshCachedYouTubePlaylistItems(
  userId: string,
  token: string,
  pl: YouTubePlaylistSummary
): Promise<void> {
  try {
    const items = await listPlaylistItems(token, pl.id);
    upsertCachedYouTubePlaylistSummary(
      userId,
      { ...pl, itemCount: Math.max(pl.itemCount, items.length) },
      items
    );
  } catch {
    upsertCachedYouTubePlaylistSummary(userId, pl, []);
  }
}

export async function syncYouTubeDataPreview(
  userId: string,
  token: string
): Promise<YouTubeSyncPreviewPayload> {
  const quotaBefore = getQuotaUsage(userId).estimatedUnitsUsed;
  const localList = ensureLocalPlaylistsSeeded(userId);
  const cachedYt = getUserCachedYouTubePlaylists(userId);
  const isAppEmpty =
    cachedYt.length === 0 && localList.every((p) => p.items.length === 0);

  const liveYtPlaylists = await listMyPlaylists(token);

  if (isAppEmpty) {
    // App is empty -> directly take playlists & items from YouTube
    const importedRecords: CachedYouTubePlaylistRecord[] = [];
    let videosImported = 0;

    await runWithConcurrency(liveYtPlaylists, 4, async (pl) => {
      let items: YouTubeVideoItem[] = [];
      let itemsLoaded = pl.itemCount === 0;
      if (pl.itemCount > 0 && pl.itemCount <= 500) {
        try {
          items = await listPlaylistItems(token, pl.id);
          itemsLoaded = true;
        } catch {
          items = [];
          itemsLoaded = false;
        }
      }
      videosImported += items.length;
      importedRecords.push({
        id: pl.id,
        title: pl.title,
        description: pl.description,
        privacyStatus: (pl.privacyStatus as PlaylistPrivacy) || 'private',
        publishedAt: pl.publishedAt || new Date().toISOString(),
        thumbnailUrl: pl.thumbnailUrl || items[0]?.thumbnailUrl || '',
        isDailyGenerated: pl.isDailyGenerated,
        itemCount: Math.max(pl.itemCount, items.length),
        itemsLoaded,
        items,
      });
    });

    // Preserve YouTube order
    const orderMap = new Map(liveYtPlaylists.map((p, i) => [p.id, i]));
    importedRecords.sort((a, b) => (orderMap.get(a.id) ?? 0) - (orderMap.get(b.id) ?? 0));

    const nowIso = new Date().toISOString();
    saveUserCachedYouTubePlaylists(userId, importedRecords, nowIso);
    invalidateMembershipCache(userId);

    const quotaAfter = getQuotaUsage(userId);
    const apiUnitsUsed = Math.max(1, quotaAfter.estimatedUnitsUsed - quotaBefore);

    return {
      appliedImmediately: true,
      isAppEmpty: true,
      hasChanges: importedRecords.length > 0,
      apiUnitsUsedSoFar: apiUnitsUsed,
      estimatedApiUnitsToApply: 0,
      summary: {
        newPlaylists: importedRecords.map((p) => ({
          id: p.id,
          title: p.title,
          itemCount: p.itemCount ?? p.items.length,
        })),
        updatedPlaylists: [],
        removedPlaylists: [],
        localQueuesAvailableToPush: [],
      },
      appliedResult: {
        apiUnitsUsed,
        playlistsImported: importedRecords.length,
        playlistsUpdated: 0,
        playlistsRemoved: 0,
        videosImported,
        localPlaylistsPushed: 0,
        lastYouTubeSyncAt: nowIso,
        quotaUsage: quotaAfter,
      },
      quotaUsage: quotaAfter,
    };
  }

  // App is not empty -> diff live YouTube playlists against cached snapshot without mutating yet
  const cachedMap = new Map(cachedYt.map((p) => [p.id, p]));
  const liveMap = new Map(liveYtPlaylists.map((p) => [p.id, p]));

  const newPlaylists: Array<{ id: string; title: string; itemCount: number }> = [];
  const updatedPlaylists: Array<{
    id: string;
    title: string;
    oldCount: number;
    newCount: number;
  }> = [];
  const removedPlaylists: Array<{ id: string; title: string }> = [];

  for (const live of liveYtPlaylists) {
    const prev = cachedMap.get(live.id);
    if (!prev) {
      newPlaylists.push({ id: live.id, title: live.title, itemCount: live.itemCount });
    } else {
      const prevCount = Math.max(prev.itemCount ?? 0, prev.items.length);
      const countChanged = prevCount !== live.itemCount;
      const metaChanged =
        prev.title !== live.title || prev.privacyStatus !== live.privacyStatus;
      if (countChanged || metaChanged) {
        updatedPlaylists.push({
          id: live.id,
          title: live.title,
          oldCount: prevCount,
          newCount: live.itemCount,
        });
      }
    }
  }

  for (const prev of cachedYt) {
    if (!liveMap.has(prev.id)) {
      removedPlaylists.push({ id: prev.id, title: prev.title });
    }
  }

  // Also check local queues that could be pushed to YouTube if desired
  const localQueuesAvailableToPush = localList
    .filter((l) => l.items.length > 0)
    .map((l) => {
      const matchingYt = liveYtPlaylists.find((y) => y.title === l.title);
      const matchingCached = matchingYt ? cachedMap.get(matchingYt.id) : undefined;
      const cachedVideoIds = new Set((matchingCached?.items || []).map((i) => i.videoId));
      const newVideosCount = matchingYt
        ? l.items.filter((i) => !cachedVideoIds.has(i.videoId)).length
        : l.items.length;
      const estimatedPushUnits =
        (matchingYt ? 0 : 50) + newVideosCount * 50 + (matchingYt ? 1 : 0);
      return {
        id: l.id,
        title: l.title,
        itemCount: l.items.length,
        estimatedPushUnits,
      };
    });

  // 1 list call per 50 playlists + 1 playlistItems.list per 50 items for eagerly synced (<=500) playlists
  const pullPlaylistReads =
    Math.max(1, Math.ceil(liveYtPlaylists.length / 50)) +
    newPlaylists
      .filter((p) => p.itemCount > 0 && p.itemCount <= 500)
      .reduce((acc, p) => acc + Math.max(1, Math.ceil(p.itemCount / 50)), 0) +
    updatedPlaylists
      .filter((p) => p.newCount > 0 && p.newCount <= 500)
      .reduce((acc, p) => acc + Math.max(1, Math.ceil(p.newCount / 50)), 0);

  const hasChanges =
    newPlaylists.length > 0 ||
    updatedPlaylists.length > 0 ||
    removedPlaylists.length > 0;

  const quotaAfter = getQuotaUsage(userId);
  const apiUnitsUsedSoFar = Math.max(1, quotaAfter.estimatedUnitsUsed - quotaBefore);

  return {
    appliedImmediately: false,
    isAppEmpty: false,
    hasChanges,
    apiUnitsUsedSoFar,
    estimatedApiUnitsToApply: hasChanges ? pullPlaylistReads : 0,
    summary: {
      newPlaylists,
      updatedPlaylists,
      removedPlaylists,
      localQueuesAvailableToPush,
    },
    quotaUsage: quotaAfter,
  };
}

export async function applyYouTubeSync(
  userId: string,
  token: string,
  options?: { pushLocalIds?: string[] }
): Promise<YouTubeSyncApplyResult> {
  const quotaBefore = getQuotaUsage(userId).estimatedUnitsUsed;
  const cachedYt = getUserCachedYouTubePlaylists(userId);
  const cachedMap = new Map(cachedYt.map((p) => [p.id, p]));
  let liveYtPlaylists = await listMyPlaylists(token);
  const liveMap = new Map(liveYtPlaylists.map((p) => [p.id, p]));

  let playlistsImported = 0;
  let playlistsUpdated = 0;
  let playlistsRemoved = 0;
  let videosImported = 0;
  let localPlaylistsPushed = 0;

  for (const prev of cachedYt) {
    if (!liveMap.has(prev.id)) {
      playlistsRemoved += 1;
    }
  }

  const nextRecords: CachedYouTubePlaylistRecord[] = [];
  const toFetchItems: YouTubePlaylistSummary[] = [];

  for (const live of liveYtPlaylists) {
    const prev = cachedMap.get(live.id);
    if (!prev) {
      playlistsImported += 1;
      toFetchItems.push(live);
    } else {
      const prevCount = Math.max(prev.itemCount ?? 0, prev.items.length);
      const changed =
        prevCount !== live.itemCount ||
        prev.title !== live.title ||
        prev.privacyStatus !== live.privacyStatus;
      if (changed) {
        playlistsUpdated += 1;
        toFetchItems.push(live);
      } else {
        nextRecords.push(prev);
      }
    }
  }

  await runWithConcurrency(toFetchItems, 4, async (pl) => {
    const prevRecord = cachedMap.get(pl.id);
    const prevItems = prevRecord?.items || [];
    let items: YouTubeVideoItem[] = [];
    let itemsLoaded = pl.itemCount === 0;
    if (pl.itemCount > 0 && pl.itemCount <= 500) {
      try {
        items = await listPlaylistItems(token, pl.id);
        itemsLoaded = true;
      } catch {
        items = prevItems;
        itemsLoaded = Boolean(prevRecord?.itemsLoaded && prevItems.length > 0);
      }
    } else if (pl.itemCount > 500) {
      items = prevItems;
      itemsLoaded = false;
    }
    videosImported += items.length;
    nextRecords.push({
      id: pl.id,
      title: pl.title,
      description: pl.description,
      privacyStatus: (pl.privacyStatus as PlaylistPrivacy) || 'private',
      publishedAt: pl.publishedAt || new Date().toISOString(),
      thumbnailUrl: pl.thumbnailUrl || items[0]?.thumbnailUrl || '',
      isDailyGenerated: pl.isDailyGenerated,
      itemCount: Math.max(pl.itemCount, items.length),
      itemsLoaded,
      items,
    });
  });

  // Optional push of selected local queues to YouTube
  const pushIds = Array.isArray(options?.pushLocalIds) ? options.pushLocalIds : [];
  if (pushIds.length > 0) {
    const localList = getUserLocalPlaylists(userId);
    for (const localId of pushIds) {
      const localPl = localList.find((l) => l.id === localId);
      if (!localPl || localPl.items.length === 0) continue;

      let ytPl = liveYtPlaylists.find((y) => y.title === localPl.title);
      if (!ytPl) {
        ytPl = await createPlaylist(
          token,
          localPl.title,
          localPl.description || '[QueueDay] Synced from Local Queue.',
          localPl.privacyStatus
        );
        liveYtPlaylists.unshift(ytPl);
      }
      const existingItems = await listPlaylistItems(token, ytPl.id);
      const existingSet = new Set(existingItems.map((i) => i.videoId));
      const toInsert = localPl.items.filter((v) => !existingSet.has(v.videoId));

      for (const item of toInsert) {
        await insertVideoIntoPlaylist(token, ytPl.id, item.videoId);
      }

      const refreshedItems = await listPlaylistItems(token, ytPl.id);
      const existingIdx = nextRecords.findIndex((r) => r.id === ytPl!.id);
      const updatedRecord: CachedYouTubePlaylistRecord = {
        id: ytPl.id,
        title: ytPl.title,
        description: ytPl.description,
        privacyStatus: (ytPl.privacyStatus as PlaylistPrivacy) || 'private',
        publishedAt: ytPl.publishedAt || new Date().toISOString(),
        thumbnailUrl: ytPl.thumbnailUrl || refreshedItems[0]?.thumbnailUrl || '',
        isDailyGenerated: ytPl.isDailyGenerated,
        itemCount: refreshedItems.length,
        itemsLoaded: true,
        items: refreshedItems,
      };
      if (existingIdx >= 0) {
        nextRecords[existingIdx] = updatedRecord;
      } else {
        nextRecords.unshift(updatedRecord);
      }
      localPlaylistsPushed += 1;
    }
  }

  const orderMap = new Map(liveYtPlaylists.map((p, i) => [p.id, i]));
  nextRecords.sort((a, b) => (orderMap.get(a.id) ?? 0) - (orderMap.get(b.id) ?? 0));

  const nowIso = new Date().toISOString();
  saveUserCachedYouTubePlaylists(userId, nextRecords, nowIso);
  invalidateMembershipCache(userId);

  const quotaAfter = getQuotaUsage(userId);
  const apiUnitsUsed = Math.max(1, quotaAfter.estimatedUnitsUsed - quotaBefore);

  return {
    apiUnitsUsed,
    playlistsImported,
    playlistsUpdated,
    playlistsRemoved,
    videosImported,
    localPlaylistsPushed,
    lastYouTubeSyncAt: nowIso,
    quotaUsage: quotaAfter,
  };
}

export function getFullStateSnapshot(userId: string): {
  config: AutomationConfig;
  playlists: PersistedPlaylistSnapshot[];
  lastYouTubeSyncAt: string | null;
} {
  const config = getUserConfig(userId);
  const local = ensureLocalPlaylistsSeeded(userId).map((p) => ({
    id: p.id,
    title: p.title,
    description: p.description,
    privacyStatus: p.privacyStatus,
    publishedAt: p.publishedAt,
    thumbnailUrl: p.items[0]?.thumbnailUrl || '',
    isDailyGenerated: p.isDailyGenerated,
    storageSource: 'local' as const,
    itemCount: p.items.length,
    items: p.items,
  }));
  const yt = getUserCachedYouTubePlaylists(userId).map((p) => ({
    id: p.id,
    title: p.title,
    description: p.description,
    privacyStatus: p.privacyStatus,
    publishedAt: p.publishedAt,
    thumbnailUrl: p.thumbnailUrl || p.items[0]?.thumbnailUrl || '',
    isDailyGenerated: p.isDailyGenerated,
    storageSource: 'youtube' as const,
    itemCount: Math.max(p.itemCount ?? 0, p.items?.length ?? 0),
    items: p.items,
  }));
  return {
    config,
    playlists: [...local, ...yt],
    lastYouTubeSyncAt: getUserLastYouTubeSyncAt(userId),
  };
}

export function hydrateStateFromSnapshot(
  userId: string,
  payload: {
    config?: Partial<AutomationConfig>;
    playlists?: PersistedPlaylistSnapshot[];
    lastYouTubeSyncAt?: string | null;
  }
): void {
  if (payload.config) {
    updateUserConfig(userId, payload.config);
  }
  if (Array.isArray(payload.playlists)) {
    const localRecords: LocalPlaylistRecord[] = [];
    const ytRecords: CachedYouTubePlaylistRecord[] = [];
    for (const p of payload.playlists) {
      if (p.storageSource === 'local' || p.id.startsWith('loc_')) {
        localRecords.push({
          id: p.id,
          title: p.title,
          description: p.description || '',
          privacyStatus: p.privacyStatus || 'private',
          publishedAt: p.publishedAt || new Date().toISOString(),
          isDailyGenerated: Boolean(p.isDailyGenerated),
          items: Array.isArray(p.items) ? p.items : [],
        });
      } else {
        const realCount = Math.max(
          typeof p.itemCount === 'number' && p.itemCount >= 0 ? p.itemCount : 0,
          Array.isArray(p.items) ? p.items.length : 0
        );
        const hasAllItems = Array.isArray(p.items) && (p.items.length >= realCount || realCount === 0);
        ytRecords.push({
          id: p.id,
          title: p.title,
          description: p.description || '',
          privacyStatus: p.privacyStatus || 'private',
          publishedAt: p.publishedAt || new Date().toISOString(),
          thumbnailUrl: p.thumbnailUrl || p.items?.[0]?.thumbnailUrl || '',
          isDailyGenerated: Boolean(p.isDailyGenerated),
          itemCount: realCount,
          itemsLoaded: hasAllItems,
          items: Array.isArray(p.items) ? p.items : [],
        });
      }
    }
    saveUserLocalPlaylists(userId, localRecords);
    saveUserCachedYouTubePlaylists(userId, ytRecords, payload.lastYouTubeSyncAt ?? null);
    invalidateMembershipCache(userId);
  }
}

function getBellChannelsForBackfill(
  userId: string,
  config: AutomationConfig
): YouTubeSubscriptionChannel[] {
  if (!Array.isArray(config.bellChannelIds) || config.bellChannelIds.length === 0) {
    throw new Error(
      'No notification-bell channels selected yet. Open Automation -> Notification Bell Channels and add or check your bell channels first.'
    );
  }
  const savedMetaMap = new Map((config.bellChannels || []).map((c) => [c.channelId, c]));
  const cachedSubs = subscriptionsCache.get(userId)?.channels || [];
  const subMap = new Map(cachedSubs.map((c) => [c.channelId, c]));

  return config.bellChannelIds.map(
    (id) =>
      savedMetaMap.get(id) ||
      subMap.get(id) || {
        channelId: id,
        title: id,
        description: '',
        thumbnailUrl: '',
      }
  );
}

async function collectVideoIdsForPlaylistId(
  userId: string,
  token: string,
  pid: string
): Promise<string[]> {
  if (pid.startsWith('loc_') || pid.startsWith('local_')) {
    const localPl = ensureLocalPlaylistsSeeded(userId).find((p) => p.id === pid);
    return localPl ? localPl.items.map((i) => i.videoId) : [];
  }
  const cached = getUserCachedYouTubePlaylists(userId).find((p) => p.id === pid);
  if (cached && cached.itemsLoaded) {
    return cached.items.map((i) => i.videoId);
  }
  const items = await getYouTubePlaylistItemsWithCache(userId, token, pid, false);
  return items.map((i) => i.videoId);
}

function parseKeywordsList(raw?: string): string[] {
  if (!raw || typeof raw !== 'string') return [];
  return raw
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter((s) => s.length > 0);
}

export async function checkPlaylistBellBackfill(
  userId: string,
  token: string,
  playlistId: string,
  days: number,
  filters: BellBackfillFilters = {}
): Promise<BellBackfillCheckPayload> {
  const safeDays = Math.max(1, Math.min(365, Math.round(days)));
  const config = getUserConfig(userId);
  const allBellChannels = getBellChannelsForBackfill(userId, config);
  const channelSubsetSet =
    Array.isArray(filters.channelIds) && filters.channelIds.length > 0
      ? new Set(filters.channelIds)
      : null;
  const bellChannels = channelSubsetSet
    ? allBellChannels.filter((c) => channelSubsetSet.has(c.channelId))
    : allBellChannels;
  if (bellChannels.length === 0) {
    throw new Error('Select at least one Notification Bell channel to scan.');
  }

  const quotaBefore = getQuotaUsage(userId).estimatedUnitsUsed;

  const isLocal = playlistId.startsWith('loc_') || playlistId.startsWith('local_');
  let playlistTitle = '';
  let existingVideoIds = new Set<string>();
  let willCreateYouTubePlaylist = false;
  let youtubeTargetPlaylistId: string | null = null;

  if (isLocal) {
    const localList = ensureLocalPlaylistsSeeded(userId);
    const localPl = localList.find((p) => p.id === playlistId);
    if (!localPl) {
      throw new Error('Selected local playlist could not be found.');
    }
    playlistTitle = localPl.title;
    existingVideoIds = new Set(localPl.items.map((i) => i.videoId));

    const cachedYt = getUserCachedYouTubePlaylists(userId);
    const matchingYt = cachedYt.find((y) => y.title === localPl.title);
    if (matchingYt) {
      youtubeTargetPlaylistId = matchingYt.id;
      willCreateYouTubePlaylist = false;
    } else {
      willCreateYouTubePlaylist = true;
    }
  } else {
    const cachedYt = [...getUserCachedYouTubePlaylists(userId)];
    let ytMeta = cachedYt.find((p) => p.id === playlistId);
    if (!ytMeta) {
      const liveAll = await listMyPlaylists(token);
      const found = liveAll.find((p) => p.id === playlistId);
      if (!found) {
        throw new Error('Selected YouTube playlist could not be found.');
      }
      ytMeta = {
        id: found.id,
        title: found.title,
        description: found.description,
        privacyStatus: (found.privacyStatus as PlaylistPrivacy) || 'private',
        publishedAt: found.publishedAt || new Date().toISOString(),
        thumbnailUrl: found.thumbnailUrl,
        isDailyGenerated: found.isDailyGenerated,
        itemCount: found.itemCount,
        itemsLoaded: false,
        items: [],
      };
    }

    playlistTitle = ytMeta.title;
    youtubeTargetPlaylistId = ytMeta.id;
    const liveItems = await listPlaylistItems(token, playlistId);
    existingVideoIds = new Set(liveItems.map((i) => i.videoId));

    upsertCachedYouTubePlaylistSummary(
      userId,
      {
        id: ytMeta.id,
        title: ytMeta.title,
        description: ytMeta.description,
        itemCount: liveItems.length,
        privacyStatus: ytMeta.privacyStatus,
        publishedAt: ytMeta.publishedAt,
        thumbnailUrl: ytMeta.thumbnailUrl || liveItems[0]?.thumbnailUrl || '',
        isDailyGenerated: ytMeta.isDailyGenerated,
        storageSource: 'youtube',
      },
      liveItems
    );
  }

  // Gather Watched video IDs (Watched Archive playlist + watchedVideoIds config list)
  const excludeWatched = filters.excludeWatched !== false;
  const watchedSet = new Set<string>();
  let watchedPlaylistTitle: string | null = null;
  if (excludeWatched) {
    for (const vid of config.watchedVideoIds || []) {
      watchedSet.add(vid);
    }
    const localAll = ensureLocalPlaylistsSeeded(userId);
    const ytAll = getUserCachedYouTubePlaylists(userId);
    const targetWatchedTitleLower = (config.targetWatchedPlaylistTitle || 'Watched Archive')
      .trim()
      .toLowerCase();

    const watchedPlaylistIds = new Set<string>();
    if (config.targetWatchedPlaylistId && config.targetWatchedPlaylistId !== playlistId) {
      watchedPlaylistIds.add(config.targetWatchedPlaylistId);
    }
    for (const lp of localAll) {
      const t = lp.title.trim().toLowerCase();
      if (lp.id !== playlistId && (t === targetWatchedTitleLower || t === 'watched archive')) {
        watchedPlaylistIds.add(lp.id);
        if (!watchedPlaylistTitle) watchedPlaylistTitle = lp.title;
      }
    }
    for (const yp of ytAll) {
      const t = yp.title.trim().toLowerCase();
      if (yp.id !== playlistId && (t === targetWatchedTitleLower || t === 'watched archive')) {
        watchedPlaylistIds.add(yp.id);
        if (!watchedPlaylistTitle) watchedPlaylistTitle = yp.title;
      }
    }

    for (const wpid of watchedPlaylistIds) {
      try {
        const ids = await collectVideoIdsForPlaylistId(userId, token, wpid);
        for (const vid of ids) watchedSet.add(vid);
      } catch {
        // Ignore unavailable watched playlist
      }
    }
  }

  // Gather video IDs from other selected playlists to exclude (tracking playlist titles)
  const excludePlaylistIds = Array.isArray(filters.excludePlaylistIds)
    ? [...new Set(filters.excludePlaylistIds)].filter((id) => id && id !== playlistId)
    : [];
  const playlistTitleMap = new Map<string, string>();
  for (const lp of ensureLocalPlaylistsSeeded(userId)) {
    playlistTitleMap.set(lp.id, lp.title);
  }
  for (const yp of getUserCachedYouTubePlaylists(userId)) {
    if (!playlistTitleMap.has(yp.id)) {
      playlistTitleMap.set(yp.id, yp.title);
    }
  }
  const otherPlaylistsMap = new Map<string, string[]>();
  for (const epid of excludePlaylistIds) {
    try {
      const ids = await collectVideoIdsForPlaylistId(userId, token, epid);
      const plTitle = playlistTitleMap.get(epid) || epid;
      for (const vid of ids) {
        const list = otherPlaylistsMap.get(vid);
        if (list) {
          if (!list.includes(plTitle)) list.push(plTitle);
        } else {
          otherPlaylistsMap.set(vid, [plTitle]);
        }
      }
    } catch {
      // Ignore unavailable playlist
    }
  }

  const excludeHidden = filters.excludeHidden !== false;
  const hiddenSet = new Set<string>(excludeHidden ? config.hiddenVideoIds || [] : []);

  const cutoffMs = Date.now() - safeDays * 86_400_000;
  const cutoffIso = new Date(cutoffMs).toISOString();
  let fatalErr: Error | null = null;

  const perChannel = await runWithConcurrency(bellChannels, 6, async (ch) => {
    if (fatalErr) return [];
    try {
      const uploads = await fetchRecentUploadsForChannel(token, ch, cutoffIso, 2500, {
        maxPages: 50,
      });
      return uploads.map((u) => ({ ...u, channelId: ch.channelId }));
    } catch (err) {
      if (isFatalApiError(err)) {
        fatalErr = err instanceof Error ? err : new Error(String(err));
        return [];
      }
      return [];
    }
  });

  if (fatalErr) {
    throw fatalErr;
  }

  const foundMap = new Map<string, BellBackfillCandidateVideo>();
  for (const group of perChannel) {
    for (const vid of group) {
      const pubMs = Date.parse(vid.publishedAt);
      if (Number.isNaN(pubMs) || pubMs < cutoffMs) continue;
      if (!foundMap.has(vid.videoId)) {
        foundMap.set(vid.videoId, {
          videoId: vid.videoId,
          title: vid.title,
          channelId: vid.channelId,
          channelTitle: vid.channelTitle,
          publishedAt: vid.publishedAt,
          thumbnailUrl: `https://i.ytimg.com/vi/${vid.videoId}/hqdefault.jpg`,
        });
      }
    }
  }

  const allInWindow = [...foundMap.values()].sort(
    (a, b) => Date.parse(b.publishedAt) - Date.parse(a.publishedAt)
  );

  const includeTerms = parseKeywordsList(filters.includeKeywords);
  const excludeTerms = parseKeywordsList(filters.excludeKeywords);

  let alreadyInPlaylistCount = 0;
  let excludedByWatchedCount = 0;
  let excludedByOtherPlaylistsCount = 0;
  const excludedByOtherPlaylistsVideos: BellBackfillExcludedVideo[] = [];
  let excludedByHiddenCount = 0;
  let excludedByFiltersCount = 0;

  const preDetailCandidates: BellBackfillCandidateVideo[] = [];
  for (const v of allInWindow) {
    if (existingVideoIds.has(v.videoId)) {
      alreadyInPlaylistCount += 1;
      continue;
    }
    if (excludeWatched && watchedSet.has(v.videoId)) {
      excludedByWatchedCount += 1;
      continue;
    }
    const matchedPlaylistTitles = otherPlaylistsMap.get(v.videoId);
    if (matchedPlaylistTitles) {
      excludedByOtherPlaylistsCount += 1;
      excludedByOtherPlaylistsVideos.push({
        ...v,
        matchedPlaylistTitles,
      });
      continue;
    }
    if (excludeHidden && hiddenSet.has(v.videoId)) {
      excludedByHiddenCount += 1;
      continue;
    }

    const haystack = `${v.title} ${v.channelTitle}`.toLowerCase();
    if (includeTerms.length > 0 && !includeTerms.some((term) => haystack.includes(term))) {
      excludedByFiltersCount += 1;
      continue;
    }
    if (excludeTerms.length > 0 && excludeTerms.some((term) => haystack.includes(term))) {
      excludedByFiltersCount += 1;
      continue;
    }
    preDetailCandidates.push(v);
  }

  const excludeShorts = Boolean(filters.excludeShorts);
  const excludeLivestreams = Boolean(filters.excludeLivestreams);
  const minDurationSec =
    typeof filters.minDurationMin === 'number' &&
    Number.isFinite(filters.minDurationMin) &&
    filters.minDurationMin > 0
      ? Math.round(filters.minDurationMin * 60)
      : null;
  const maxDurationSec =
    typeof filters.maxDurationMin === 'number' &&
    Number.isFinite(filters.maxDurationMin) &&
    filters.maxDurationMin > 0
      ? Math.round(filters.maxDurationMin * 60)
      : null;
  const needsVideoDetails =
    Boolean(filters.includeVideoDetails) ||
    excludeShorts ||
    excludeLivestreams ||
    minDurationSec !== null ||
    maxDurationSec !== null;

  let videosToInput = preDetailCandidates;
  if (needsVideoDetails && preDetailCandidates.length > 0) {
    const detailsMap = await fetchVideoDetailsBatch(
      token,
      preDetailCandidates.map((v) => v.videoId)
    );
    const filtered: BellBackfillCandidateVideo[] = [];
    for (const v of preDetailCandidates) {
      const meta = detailsMap.get(v.videoId);
      const durationSeconds = meta?.durationSeconds;
      const liveBroadcastContent = meta?.liveBroadcastContent;
      const enriched: BellBackfillCandidateVideo = {
        ...v,
        ...(durationSeconds !== undefined ? { durationSeconds } : {}),
        ...(liveBroadcastContent ? { liveBroadcastContent } : {}),
      };

      const isShortByTag = /#shorts?\b/i.test(v.title);
      const isShortByDuration = durationSeconds !== undefined && durationSeconds > 0 && durationSeconds <= 61;
      if (excludeShorts && (isShortByTag || isShortByDuration)) {
        excludedByFiltersCount += 1;
        continue;
      }
      if (
        excludeLivestreams &&
        (liveBroadcastContent === 'live' || liveBroadcastContent === 'upcoming')
      ) {
        excludedByFiltersCount += 1;
        continue;
      }
      if (
        minDurationSec !== null &&
        durationSeconds !== undefined &&
        durationSeconds < minDurationSec
      ) {
        excludedByFiltersCount += 1;
        continue;
      }
      if (
        maxDurationSec !== null &&
        durationSeconds !== undefined &&
        durationSeconds > maxDurationSec
      ) {
        excludedByFiltersCount += 1;
        continue;
      }
      filtered.push(enriched);
    }
    videosToInput = filtered;
  }

  const quotaAfter = getQuotaUsage(userId);
  const checkApiUnitsUsed = Math.max(0, quotaAfter.estimatedUnitsUsed - quotaBefore);

  const estimatedPushApiUnits =
    videosToInput.length === 0
      ? 0
      : videosToInput.length * 50 + (willCreateYouTubePlaylist ? 50 : 0) + (isLocal ? 2 : 1);

  return {
    playlistId,
    playlistTitle,
    playlistStorageSource: isLocal ? 'local' : 'youtube',
    days: safeDays,
    cutoffIso,
    bellChannelCount: allBellChannels.length,
    channelsScanned: bellChannels.length,
    existingVideoCount: existingVideoIds.size,
    totalFoundInWindow: allInWindow.length,
    alreadyInPlaylistCount,
    excludedByWatchedCount,
    excludedByOtherPlaylistsCount,
    excludedByOtherPlaylistsVideos,
    excludedByHiddenCount,
    excludedByFiltersCount,
    watchedPlaylistTitle,
    videosToInput,
    checkApiUnitsUsed,
    willCreateYouTubePlaylist,
    youtubeTargetPlaylistId,
    estimatedPushApiUnits,
    quotaUsage: quotaAfter,
  };
}

export async function applyPlaylistBellBackfill(
  userId: string,
  token: string,
  playlistId: string,
  mode: StorageMode,
  videos: BellBackfillCandidateVideo[]
): Promise<BellBackfillApplyResult> {
  const uniqueMap = new Map<string, BellBackfillCandidateVideo>();
  for (const v of videos) {
    if (!uniqueMap.has(v.videoId)) {
      uniqueMap.set(v.videoId, v);
    }
  }
  const uniqueVideos = [...uniqueMap.values()];
  const quotaBefore = getQuotaUsage(userId).estimatedUnitsUsed;
  const config = getUserConfig(userId);
  const isLocalSource = playlistId.startsWith('loc_') || playlistId.startsWith('local_');

  if (mode === 'local') {
    if (!isLocalSource) {
      throw new Error('Local input mode can only write to a Local Queue playlist.');
    }
    const localList = [...ensureLocalPlaylistsSeeded(userId)];
    const targetLocal = localList.find((p) => p.id === playlistId);
    if (!targetLocal) {
      throw new Error('Selected local playlist could not be found.');
    }

    const existingIds = new Set(targetLocal.items.map((i) => i.videoId));
    const nowIso = new Date().toISOString();
    let videosAdded = 0;

    for (const v of uniqueVideos) {
      if (existingIds.has(v.videoId)) continue;
      existingIds.add(v.videoId);
      targetLocal.items.push({
        playlistItemId: makeLocalId('litem'),
        videoId: v.videoId,
        title: v.title,
        channelTitle: v.channelTitle,
        channelId: v.channelId || '',
        publishedAt: v.publishedAt || nowIso,
        addedAt: nowIso,
        thumbnailUrl: v.thumbnailUrl || `https://i.ytimg.com/vi/${v.videoId}/hqdefault.jpg`,
        position: targetLocal.items.length,
      });
      videosAdded += 1;
    }

    targetLocal.items.forEach((item, idx) => {
      item.position = idx;
    });
    saveUserLocalPlaylists(userId, localList);

    return {
      mode: 'local',
      targetPlaylistId: targetLocal.id,
      targetPlaylistTitle: targetLocal.title,
      videosAdded,
      duplicatesSkipped: uniqueVideos.length - videosAdded,
      createdYouTubePlaylist: false,
      apiUnitsUsed: 0,
      quotaUsage: getQuotaUsage(userId),
    };
  }

  // mode === 'youtube'
  let ytPlaylist: YouTubePlaylistSummary | undefined;
  let createdYouTubePlaylist = false;

  if (isLocalSource) {
    const localList = [...ensureLocalPlaylistsSeeded(userId)];
    const localPl = localList.find((p) => p.id === playlistId);
    if (!localPl) {
      throw new Error('Selected local playlist could not be found.');
    }

    // Keep the local playlist updated with the selected missing videos as well
    const localExisting = new Set(localPl.items.map((i) => i.videoId));
    const nowIso = new Date().toISOString();
    for (const v of uniqueVideos) {
      if (localExisting.has(v.videoId)) continue;
      localExisting.add(v.videoId);
      localPl.items.push({
        playlistItemId: makeLocalId('litem'),
        videoId: v.videoId,
        title: v.title,
        channelTitle: v.channelTitle,
        channelId: v.channelId || '',
        publishedAt: v.publishedAt || nowIso,
        addedAt: nowIso,
        thumbnailUrl: v.thumbnailUrl || `https://i.ytimg.com/vi/${v.videoId}/hqdefault.jpg`,
        position: localPl.items.length,
      });
    }
    localPl.items.forEach((item, idx) => {
      item.position = idx;
    });
    saveUserLocalPlaylists(userId, localList);

    const livePlaylists = await listMyPlaylists(token);
    ytPlaylist = livePlaylists.find((p) => p.title === localPl.title);
    if (!ytPlaylist) {
      ytPlaylist = await createPlaylist(
        token,
        localPl.title,
        localPl.description || '[QueueDay] Synced from Notification Bell backfill.',
        localPl.privacyStatus || config.playlistPrivacy
      );
      createdYouTubePlaylist = true;
    }
  } else {
    const cached = getUserCachedYouTubePlaylists(userId).find((p) => p.id === playlistId);
    if (cached) {
      ytPlaylist = {
        id: cached.id,
        title: cached.title,
        description: cached.description,
        itemCount: cached.itemCount ?? cached.items.length,
        privacyStatus: cached.privacyStatus,
        publishedAt: cached.publishedAt,
        thumbnailUrl: cached.thumbnailUrl,
        isDailyGenerated: cached.isDailyGenerated,
        storageSource: 'youtube',
      };
    } else {
      const livePlaylists = await listMyPlaylists(token);
      ytPlaylist = livePlaylists.find((p) => p.id === playlistId);
    }
    if (!ytPlaylist) {
      throw new Error('Selected YouTube playlist could not be found.');
    }
  }

  const existingItems = createdYouTubePlaylist
    ? []
    : await listPlaylistItems(token, ytPlaylist.id);
  const existingSet = new Set(existingItems.map((i) => i.videoId));
  const toInsert = uniqueVideos.filter((v) => !existingSet.has(v.videoId));

  let videosAdded = 0;
  for (const v of toInsert) {
    await insertVideoIntoPlaylist(token, ytPlaylist.id, v.videoId);
    videosAdded += 1;
  }

  await refreshCachedYouTubePlaylistItems(userId, token, ytPlaylist);
  patchMembershipAddVideos(
    userId,
    { id: ytPlaylist.id, title: ytPlaylist.title },
    toInsert.map((v) => v.videoId)
  );

  const quotaAfter = getQuotaUsage(userId);
  const apiUnitsUsed = Math.max(0, quotaAfter.estimatedUnitsUsed - quotaBefore);

  return {
    mode: 'youtube',
    targetPlaylistId: ytPlaylist.id,
    targetPlaylistTitle: ytPlaylist.title,
    videosAdded,
    duplicatesSkipped: uniqueVideos.length - videosAdded,
    createdYouTubePlaylist,
    apiUnitsUsed,
    quotaUsage: quotaAfter,
  };
}



