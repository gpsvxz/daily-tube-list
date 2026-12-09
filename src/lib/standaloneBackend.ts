import type {
  AutomationConfig,
  BackgroundJob,
  BackgroundJobLog,
  BellBackfillApplyResult,
  BellBackfillCandidateVideo,
  BellBackfillCheckPayload,
  BellBackfillExcludedVideo,
  BellBackfillFilters,
  DashboardPayload,
  DateFormatOption,
  JobType,
  NotificationsPayload,
  PersistedPlaylistSnapshot,
  PlaylistPrivacy,
  QuotaUsageSummary,
  StorageMode,
  YouTubeNotificationItem,
  YouTubePlaylistSummary,
  YouTubeSubscriptionChannel,
  YouTubeSyncApplyResult,
  YouTubeSyncPreviewPayload,
  YouTubeVideoItem,
} from '../types';
import { auth, getAccessToken } from './auth';

const YOUTUBE_API_BASE = 'https://www.googleapis.com/youtube/v3';

interface LocalPlaylistRecord {
  id: string;
  title: string;
  description: string;
  privacyStatus: PlaylistPrivacy;
  publishedAt: string;
  isDailyGenerated: boolean;
  items: YouTubeVideoItem[];
}

interface CachedYouTubePlaylistRecord {
  id: string;
  title: string;
  description: string;
  privacyStatus: PlaylistPrivacy;
  publishedAt: string;
  thumbnailUrl: string;
  isDailyGenerated: boolean;
  itemCount?: number;
  itemsLoaded?: boolean;
  items: YouTubeVideoItem[];
}

interface StandaloneUserState {
  config: AutomationConfig;
  localPlaylists: LocalPlaylistRecord[];
  cachedYouTubePlaylists: CachedYouTubePlaylistRecord[];
  lastYouTubeSyncAt: string | null;
  quotaUsage: QuotaUsageSummary;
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

const jobsMap = new Map<string, BackgroundJob[]>();
const subscriptionsCache = new Map<string, { fetchedAtMs: number; channels: YouTubeSubscriptionChannel[] }>();
const notificationsCache = new Map<string, { fetchedAtMs: number; payload: NotificationsPayload }>();

function getUid(): string {
  return auth.currentUser?.uid || 'anonymous_user';
}

function makeId(prefix: string): string {
  const rand =
    typeof crypto !== 'undefined' && crypto.randomUUID
      ? crypto.randomUUID().replace(/-/g, '').slice(0, 16)
      : Math.random().toString(36).slice(2, 14);
  return `${prefix}_${rand}`;
}

function formatDateForTimezone(date: Date, timezone: string, format: DateFormatOption): string {
  let validTz = timezone;
  try {
    Intl.DateTimeFormat('en-US', { timeZone: validTz }).format(date);
  } catch {
    validTz = 'UTC';
  }
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: validTz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);
  const year = parts.find((p) => p.type === 'year')?.value || '2026';
  const month = parts.find((p) => p.type === 'month')?.value || '01';
  const day = parts.find((p) => p.type === 'day')?.value || '01';

  if (format === 'YYYY-MM-DD') return `${year}-${month}-${day}`;
  if (format === 'YYYY/MM/DD') return `${year}/${month}/${day}`;
  if (format === 'DD-MM-YYYY') return `${day}-${month}-${year}`;
  return new Intl.DateTimeFormat('en-US', {
    timeZone: validTz,
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  }).format(date);
}

function formatYYYYMMDD(dateStr: string, format: DateFormatOption): string {
  const [year, month, day] = dateStr.split('-');
  if (!year || !month || !day) return dateStr;
  if (format === 'YYYY-MM-DD') return `${year}-${month}-${day}`;
  if (format === 'YYYY/MM/DD') return `${year}/${month}/${day}`;
  if (format === 'DD-MM-YYYY') return `${day}-${month}-${year}`;
  const utcMidday = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day), 12, 0, 0));
  return new Intl.DateTimeFormat('en-US', {
    timeZone: 'UTC',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  }).format(utcMidday);
}

function renderPlaylistTitleForDateString(
  template: string,
  dateFormat: DateFormatOption,
  dateStr: string
): string {
  const formattedDate = formatYYYYMMDD(dateStr, dateFormat);
  const cleanTemplate = template.trim() || 'Daily Feed · {{date}}';
  if (cleanTemplate.includes('{{date}}')) {
    return cleanTemplate.replaceAll('{{date}}', formattedDate).slice(0, 150);
  }
  return `${cleanTemplate} · ${formattedDate}`.slice(0, 150);
}

function renderDailyPlaylistTitle(
  template: string,
  dateFormat: DateFormatOption,
  timezone: string,
  date = new Date()
): string {
  const dateStr = formatDateForTimezone(date, timezone, 'YYYY-MM-DD');
  return renderPlaylistTitleForDateString(template, dateFormat, dateStr);
}

function ptToday(): string {
  return formatDateForTimezone(new Date(), 'America/Los_Angeles', 'YYYY-MM-DD');
}

function loadState(uid: string): StandaloneUserState {
  const key = `queueday_standalone_${uid}`;
  const todayPt = ptToday();
  try {
    const raw = localStorage.getItem(key);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<StandaloneUserState>;
      const quota =
        parsed.quotaUsage && parsed.quotaUsage.datePt === todayPt
          ? parsed.quotaUsage
          : { datePt: todayPt, estimatedUnitsUsed: 0, dailyLimit: 10000, writesToday: 0 };
      const localPlaylists = Array.isArray(parsed.localPlaylists)
        ? parsed.localPlaylists
        : [
            {
              id: makeId('loc'),
              title: 'Watched Archive',
              description: '[QueueDay] Local archive playlist for watched videos (0 API quota).',
              privacyStatus: 'private' as PlaylistPrivacy,
              publishedAt: new Date().toISOString(),
              isDailyGenerated: false,
              items: [],
            },
          ];
      return {
        config: {
          ...DEFAULT_CONFIG,
          ...(parsed.config || {}),
          bellChannelIds: Array.isArray(parsed.config?.bellChannelIds)
            ? parsed.config.bellChannelIds
            : [],
          bellChannels: Array.isArray(parsed.config?.bellChannels) ? parsed.config.bellChannels : [],
          excludedChannelIds: Array.isArray(parsed.config?.excludedChannelIds)
            ? parsed.config.excludedChannelIds
            : [],
          pinnedPlaylistIds: Array.isArray(parsed.config?.pinnedPlaylistIds)
            ? parsed.config.pinnedPlaylistIds
            : [],
          hiddenVideoIds: Array.isArray(parsed.config?.hiddenVideoIds)
            ? parsed.config.hiddenVideoIds
            : [],
          watchedVideoIds: Array.isArray(parsed.config?.watchedVideoIds)
            ? parsed.config.watchedVideoIds
            : [],
        },
        localPlaylists,
        cachedYouTubePlaylists: Array.isArray(parsed.cachedYouTubePlaylists)
          ? parsed.cachedYouTubePlaylists
          : [],
        lastYouTubeSyncAt: parsed.lastYouTubeSyncAt ?? null,
        quotaUsage: quota,
      };
    }
  } catch {
    // ignore storage errors
  }
  const fresh: StandaloneUserState = {
    config: { ...DEFAULT_CONFIG },
    localPlaylists: [
      {
        id: makeId('loc'),
        title: 'Watched Archive',
        description: '[QueueDay] Local archive playlist for watched videos (0 API quota).',
        privacyStatus: 'private',
        publishedAt: new Date().toISOString(),
        isDailyGenerated: false,
        items: [],
      },
    ],
    cachedYouTubePlaylists: [],
    lastYouTubeSyncAt: null,
    quotaUsage: { datePt: todayPt, estimatedUnitsUsed: 0, dailyLimit: 10000, writesToday: 0 },
  };
  saveState(uid, fresh);
  return fresh;
}

function saveState(uid: string, state: StandaloneUserState): void {
  try {
    localStorage.setItem(`queueday_standalone_${uid}`, JSON.stringify(state));
  } catch {
    // ignore quota exceeded
  }
}

function recordQuota(uid: string, units: number, isWrite = false, exhausted = false): void {
  const state = loadState(uid);
  if (exhausted) {
    state.quotaUsage.estimatedUnitsUsed = Math.max(
      state.quotaUsage.estimatedUnitsUsed,
      state.quotaUsage.dailyLimit
    );
  } else if (units > 0) {
    state.quotaUsage.estimatedUnitsUsed += units;
    if (isWrite) state.quotaUsage.writesToday += 1;
  }
  saveState(uid, state);
}

const YT_REQUEST_TIMEOUT_MS = 20_000;

async function ytFetch<T>(path: string, init: RequestInit = {}): Promise<T> {
  const token = getAccessToken();
  if (!token) {
    throw new Error('Please sign in with Google to access your YouTube account.');
  }
  const uid = getUid();
  const method = (init.method || 'GET').toUpperCase();
  const isWrite = method !== 'GET';
  const units = isWrite ? 50 : 1;
  const maxAttempts = isWrite ? 1 : 3;

  let lastError: Error | null = null;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const controller = new AbortController();
    const timeoutId = window.setTimeout(() => controller.abort(), YT_REQUEST_TIMEOUT_MS);

    try {
      const res = await fetch(`${YOUTUBE_API_BASE}${path}`, {
        ...init,
        signal: controller.signal,
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
          ...(init.headers || {}),
        },
      });
      window.clearTimeout(timeoutId);

      if (!res.ok) {
        let message = `YouTube API error (${res.status})`;
        let reason = '';
        try {
          const errBody = (await res.json()) as {
            error?: { message?: string; errors?: Array<{ reason?: string }> };
          };
          reason = errBody.error?.errors?.[0]?.reason || '';
          if (errBody.error?.message) {
            message = reason ? `${errBody.error.message} (${reason})` : errBody.error.message;
          }
        } catch {
          // ignore
        }

        const isTransientStatus = res.status === 429 || res.status >= 500;
        if (!isWrite && isTransientStatus && attempt < maxAttempts) {
          await new Promise((resolve) => setTimeout(resolve, 450 * attempt));
          continue;
        }

        const exhausted =
          reason.toLowerCase().includes('quotaexceeded') ||
          reason.toLowerCase().includes('dailylimitexceeded') ||
          message.toLowerCase().includes('quotaexceeded');
        recordQuota(uid, exhausted ? 0 : units, isWrite, exhausted);
        const err = new Error(message) as Error & { status?: number };
        err.status = res.status;
        throw err;
      }

      recordQuota(uid, units, isWrite, false);
      if (res.status === 204) return {} as T;
      const txt = await res.text();
      return txt.trim() ? (JSON.parse(txt) as T) : ({} as T);
    } catch (err) {
      window.clearTimeout(timeoutId);
      const isAbortOrTimeout =
        err instanceof DOMException && (err.name === 'AbortError' || err.name === 'TimeoutError');
      const rawMsg = err instanceof Error ? err.message : String(err);
      const isNetworkOrTimeout =
        isAbortOrTimeout ||
        rawMsg.includes('Failed to fetch') ||
        rawMsg.includes('NetworkError') ||
        rawMsg.includes('ETIMEDOUT');

      lastError = isAbortOrTimeout
        ? new Error('Request timed out while waiting for YouTube (ETIMEDOUT).')
        : err instanceof Error
          ? err
          : new Error(rawMsg);

      if (!isWrite && isNetworkOrTimeout && attempt < maxAttempts) {
        await new Promise((resolve) => setTimeout(resolve, 450 * attempt));
        continue;
      }
      throw lastError;
    }
  }

  throw lastError || new Error('Request timed out while waiting for YouTube (ETIMEDOUT).');
}

async function runWithConcurrency<T, R>(
  items: T[],
  limit: number,
  worker: (item: T) => Promise<R>
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let idx = 0;
  async function next(): Promise<void> {
    while (idx < items.length) {
      const i = idx++;
      results[i] = await worker(items[i]);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, Math.max(1, items.length)) }, () => next()));
  return results;
}

async function ytListMyPlaylists(): Promise<YouTubePlaylistSummary[]> {
  const playlists: YouTubePlaylistSummary[] = [];
  let pageToken = '';
  do {
    const q = new URLSearchParams({
      part: 'snippet,contentDetails,status',
      mine: 'true',
      maxResults: '50',
    });
    if (pageToken) q.set('pageToken', pageToken);
    const data = await ytFetch<{
      nextPageToken?: string;
      items?: Array<{
        id: string;
        snippet?: {
          title?: string;
          description?: string;
          publishedAt?: string;
          thumbnails?: { medium?: { url?: string }; default?: { url?: string } };
        };
        contentDetails?: { itemCount?: number };
        status?: { privacyStatus?: string };
      }>;
    }>(`/playlists?${q.toString()}`);
    for (const item of data.items || []) {
      const desc = item.snippet?.description || '';
      playlists.push({
        id: item.id,
        title: item.snippet?.title || 'Untitled Playlist',
        description: desc,
        itemCount: item.contentDetails?.itemCount ?? 0,
        privacyStatus: item.status?.privacyStatus || 'private',
        publishedAt: item.snippet?.publishedAt || '',
        thumbnailUrl:
          item.snippet?.thumbnails?.medium?.url || item.snippet?.thumbnails?.default?.url || '',
        isDailyGenerated: desc.includes('[QueueDay]'),
        storageSource: 'youtube',
      });
    }
    pageToken = data.nextPageToken || '';
  } while (pageToken);
  return playlists;
}

async function ytListPlaylistItems(
  playlistId: string,
  maxPages?: number
): Promise<YouTubeVideoItem[]> {
  const items: YouTubeVideoItem[] = [];
  let pageToken = '';
  let page = 0;
  do {
    const q = new URLSearchParams({
      part: 'snippet,contentDetails',
      playlistId,
      maxResults: '50',
    });
    if (pageToken) q.set('pageToken', pageToken);
    const data = await ytFetch<{
      nextPageToken?: string;
      items?: Array<{
        id: string;
        snippet?: {
          title?: string;
          publishedAt?: string;
          position?: number;
          videoOwnerChannelTitle?: string;
          videoOwnerChannelId?: string;
          channelTitle?: string;
          resourceId?: { videoId?: string };
          thumbnails?: {
            medium?: { url?: string };
            high?: { url?: string };
            default?: { url?: string };
          };
        };
        contentDetails?: { videoId?: string; videoPublishedAt?: string };
      }>;
    }>(`/playlistItems?${q.toString()}`);

    for (const row of data.items || []) {
      const videoId = row.contentDetails?.videoId || row.snippet?.resourceId?.videoId;
      if (!videoId) continue;
      items.push({
        playlistItemId: row.id,
        videoId,
        title: row.snippet?.title || 'Untitled Video',
        channelTitle:
          row.snippet?.videoOwnerChannelTitle || row.snippet?.channelTitle || 'YouTube Channel',
        channelId: row.snippet?.videoOwnerChannelId || '',
        publishedAt: row.contentDetails?.videoPublishedAt || row.snippet?.publishedAt || '',
        addedAt: row.snippet?.publishedAt || '',
        thumbnailUrl:
          row.snippet?.thumbnails?.medium?.url ||
          row.snippet?.thumbnails?.high?.url ||
          row.snippet?.thumbnails?.default?.url ||
          '',
        position: row.snippet?.position ?? items.length,
      });
    }
    pageToken = data.nextPageToken || '';
    page += 1;
  } while (pageToken && (maxPages === undefined || page < maxPages));
  return items;
}

async function ytCreatePlaylist(
  title: string,
  description: string,
  privacyStatus: PlaylistPrivacy
): Promise<YouTubePlaylistSummary> {
  const data = await ytFetch<{
    id: string;
    snippet?: { title?: string; description?: string; publishedAt?: string };
    contentDetails?: { itemCount?: number };
    status?: { privacyStatus?: string };
  }>('/playlists?part=snippet,status,contentDetails', {
    method: 'POST',
    body: JSON.stringify({
      snippet: { title: title.slice(0, 150), description },
      status: { privacyStatus },
    }),
  });
  return {
    id: data.id,
    title: data.snippet?.title || title,
    description: data.snippet?.description || description,
    itemCount: data.contentDetails?.itemCount ?? 0,
    privacyStatus: data.status?.privacyStatus || privacyStatus,
    publishedAt: data.snippet?.publishedAt || new Date().toISOString(),
    thumbnailUrl: '',
    isDailyGenerated: description.includes('[QueueDay]'),
    storageSource: 'youtube',
  };
}

async function ytInsertVideo(playlistId: string, videoId: string): Promise<string> {
  const data = await ytFetch<{ id: string }>('/playlistItems?part=snippet', {
    method: 'POST',
    body: JSON.stringify({
      snippet: {
        playlistId,
        resourceId: { kind: 'youtube#video', videoId },
      },
    }),
  });
  return data.id;
}

function parseIsoDurationToSeconds(iso: string): number {
  const match = /^P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/i.exec(iso.trim());
  if (!match) return 0;
  const days = Number(match[1] || 0);
  const hours = Number(match[2] || 0);
  const minutes = Number(match[3] || 0);
  const seconds = Number(match[4] || 0);
  return days * 86400 + hours * 3600 + minutes * 60 + seconds;
}

async function ytFetchVideoDetailsBatch(
  videoIds: string[]
): Promise<Map<string, { durationSeconds?: number; liveBroadcastContent?: string }>> {
  const result = new Map<string, { durationSeconds?: number; liveBroadcastContent?: string }>();
  const uniqueIds = [...new Set(videoIds.filter((id) => typeof id === 'string' && id.length > 0))];
  if (uniqueIds.length === 0) return result;

  const chunks: string[][] = [];
  for (let i = 0; i < uniqueIds.length; i += 50) {
    chunks.push(uniqueIds.slice(i, i + 50));
  }

  await runWithConcurrency(chunks, 4, async (chunk) => {
    const q = new URLSearchParams({
      part: 'snippet,contentDetails',
      id: chunk.join(','),
      maxResults: '50',
    });
    const data = await ytFetch<{
      items?: Array<{
        id?: string;
        snippet?: { liveBroadcastContent?: string };
        contentDetails?: { duration?: string };
      }>;
    }>(`/videos?${q.toString()}`);

    for (const item of data.items || []) {
      if (!item.id) continue;
      const durationSeconds = item.contentDetails?.duration
        ? parseIsoDurationToSeconds(item.contentDetails.duration)
        : undefined;
      result.set(item.id, {
        durationSeconds,
        liveBroadcastContent: item.snippet?.liveBroadcastContent || 'none',
      });
    }
  });

  return result;
}

function recordWatchedIfArchive(
  state: StandaloneUserState,
  targetPlaylistId: string,
  targetPlaylistTitle: string,
  videoIds: string[]
): void {
  if (videoIds.length === 0) return;
  const watchedTitle = (state.config.targetWatchedPlaylistTitle || 'Watched Archive')
    .trim()
    .toLowerCase();
  const titleLower = targetPlaylistTitle.trim().toLowerCase();
  const isArchive =
    (state.config.targetWatchedPlaylistId &&
      targetPlaylistId === state.config.targetWatchedPlaylistId) ||
    titleLower === watchedTitle ||
    titleLower === 'watched archive';
  if (!isArchive) return;

  const existing = state.config.watchedVideoIds || [];
  state.config.watchedVideoIds = [...new Set([...videoIds, ...existing])].slice(0, 1000);
}

function buildUnifiedMembership(state: StandaloneUserState) {
  const map = new Map<string, Array<{ id: string; title: string; storageSource: StorageMode }>>();
  for (const pl of state.localPlaylists) {
    const seen = new Set<string>();
    for (const item of pl.items) {
      if (seen.has(item.videoId)) continue;
      seen.add(item.videoId);
      const arr = map.get(item.videoId) || [];
      arr.push({ id: pl.id, title: pl.title, storageSource: 'local' });
      map.set(item.videoId, arr);
    }
  }
  for (const pl of state.cachedYouTubePlaylists) {
    const seen = new Set<string>();
    for (const item of pl.items) {
      if (seen.has(item.videoId)) continue;
      seen.add(item.videoId);
      const arr = map.get(item.videoId) || [];
      arr.push({ id: pl.id, title: pl.title, storageSource: 'youtube' });
      map.set(item.videoId, arr);
    }
  }
  return map;
}

function createJob(uid: string, type: JobType, label: string): BackgroundJob {
  const job: BackgroundJob = {
    id: makeId('job'),
    userId: uid,
    type,
    trigger: 'manual',
    status: 'queued',
    createdAt: new Date().toISOString(),
    startedAt: null,
    completedAt: null,
    durationMs: null,
    progress: { current: 0, total: 1, label },
    summary: {},
    error: null,
    logs: [{ timestamp: new Date().toISOString(), message: label, level: 'info' }],
  };
  const list = jobsMap.get(uid) || [];
  list.unshift(job);
  if (list.length > 30) list.pop();
  jobsMap.set(uid, list);
  return job;
}

function logJob(job: BackgroundJob, message: string, level: BackgroundJobLog['level'] = 'info') {
  job.logs.push({ timestamp: new Date().toISOString(), message, level });
}

export const standaloneBackend = {
  async registerSession() {
    const uid = getUid();
    const state = loadState(uid);
    return {
      user: {
        userId: uid,
        email: auth.currentUser?.email || 'YouTube Account',
        expiresAtMs: Date.now() + 3600_000,
      },
      config: state.config,
      jobs: [...(jobsMap.get(uid) || [])],
      quotaUsage: state.quotaUsage,
      previewPlaylistName: renderDailyPlaylistTitle(
        state.config.playlistTemplate,
        state.config.dateFormat,
        state.config.timezone
      ),
    };
  },

  async fetchDashboard(): Promise<DashboardPayload> {
    const uid = getUid();
    const state = loadState(uid);
    const computeUpdatedAt = (publishedAt: string, items: YouTubeVideoItem[]): string => {
      let maxMs = Date.parse(publishedAt);
      if (!Number.isFinite(maxMs)) maxMs = 0;
      for (const item of items) {
        const t = Date.parse(item.addedAt || '') || Date.parse(item.publishedAt || '') || 0;
        if (Number.isFinite(t) && t > maxMs) {
          maxMs = t;
        }
      }
      return maxMs > 0 ? new Date(maxMs).toISOString() : publishedAt;
    };

    const localSummaries: YouTubePlaylistSummary[] = [...state.localPlaylists]
      .sort((a, b) => Date.parse(b.publishedAt) - Date.parse(a.publishedAt))
      .map((pl) => ({
        id: pl.id,
        title: pl.title,
        description: pl.description,
        itemCount: pl.items.length,
        privacyStatus: pl.privacyStatus,
        publishedAt: pl.publishedAt,
        updatedAt: computeUpdatedAt(pl.publishedAt, pl.items),
        thumbnailUrl: pl.items[0]?.thumbnailUrl || '',
        isDailyGenerated: pl.isDailyGenerated,
        storageSource: 'local',
        itemsLoaded: true,
      }));
    const ytSummaries: YouTubePlaylistSummary[] = state.cachedYouTubePlaylists.map((pl) => ({
      id: pl.id,
      title: pl.title,
      description: pl.description,
      itemCount: Math.max(pl.itemCount ?? 0, pl.items?.length ?? 0),
      privacyStatus: pl.privacyStatus,
      publishedAt: pl.publishedAt,
      updatedAt: computeUpdatedAt(pl.publishedAt, pl.items || []),
      thumbnailUrl: pl.thumbnailUrl || pl.items[0]?.thumbnailUrl || '',
      isDailyGenerated: pl.isDailyGenerated,
      storageSource: 'youtube',
      itemsLoaded: pl.itemsLoaded,
    }));

    const playlists =
      state.config.storageMode === 'local'
        ? [...localSummaries, ...ytSummaries]
        : [...ytSummaries, ...localSummaries];

    const pinnedIdx = new Map((state.config.pinnedPlaylistIds || []).map((id, i) => [id, i]));
    playlists.sort((a, b) => {
      const aIdx = pinnedIdx.get(a.id);
      const bIdx = pinnedIdx.get(b.id);
      if (aIdx !== undefined && bIdx === undefined) return -1;
      if (aIdx === undefined && bIdx !== undefined) return 1;
      if (aIdx !== undefined && bIdx !== undefined) return aIdx - bIdx;
      return 0;
    });

    return {
      playlists,
      emptyPlaylistCount: playlists.filter((p) => p.itemCount === 0).length,
      config: state.config,
      jobs: [...(jobsMap.get(uid) || [])],
      quotaUsage: state.quotaUsage,
      lastYouTubeSyncAt: state.lastYouTubeSyncAt,
      previewPlaylistName: renderDailyPlaylistTitle(
        state.config.playlistTemplate,
        state.config.dateFormat,
        state.config.timezone
      ),
    };
  },

  async updateConfig(patch: Partial<AutomationConfig>) {
    const uid = getUid();
    const state = loadState(uid);
    state.config = {
      ...state.config,
      ...patch,
      bellChannelIds: Array.isArray(patch.bellChannelIds)
        ? patch.bellChannelIds
        : state.config.bellChannelIds,
      bellChannels: Array.isArray(patch.bellChannels)
        ? patch.bellChannels
        : state.config.bellChannels,
      excludedChannelIds: Array.isArray(patch.excludedChannelIds)
        ? patch.excludedChannelIds
        : state.config.excludedChannelIds,
      pinnedPlaylistIds: Array.isArray(patch.pinnedPlaylistIds)
        ? patch.pinnedPlaylistIds
        : state.config.pinnedPlaylistIds,
      hiddenVideoIds: Array.isArray(patch.hiddenVideoIds)
        ? patch.hiddenVideoIds
        : state.config.hiddenVideoIds,
      watchedVideoIds: Array.isArray(patch.watchedVideoIds)
        ? patch.watchedVideoIds
        : state.config.watchedVideoIds,
    };
    saveState(uid, state);
    return {
      config: state.config,
      quotaUsage: state.quotaUsage,
      previewPlaylistName: renderDailyPlaylistTitle(
        state.config.playlistTemplate,
        state.config.dateFormat,
        state.config.timezone
      ),
    };
  },

  async togglePlaylistPin(playlistId: string) {
    const uid = getUid();
    const state = loadState(uid);
    const pinned = [...(state.config.pinnedPlaylistIds || [])];
    const idx = pinned.indexOf(playlistId);
    if (idx >= 0) pinned.splice(idx, 1);
    else pinned.push(playlistId);
    state.config.pinnedPlaylistIds = pinned;
    saveState(uid, state);
    return { config: state.config };
  },

  async deleteEntirePlaylist(playlistId: string) {
    const uid = getUid();
    const state = loadState(uid);
    if (playlistId.startsWith('loc_') || playlistId.startsWith('local_')) {
      state.localPlaylists = state.localPlaylists.filter((p) => p.id !== playlistId);
    } else {
      await ytFetch(`/playlists?id=${encodeURIComponent(playlistId)}`, { method: 'DELETE' });
      state.cachedYouTubePlaylists = state.cachedYouTubePlaylists.filter((p) => p.id !== playlistId);
    }
    state.config.pinnedPlaylistIds = (state.config.pinnedPlaylistIds || []).filter(
      (id) => id !== playlistId
    );
    saveState(uid, state);
    return { ok: true };
  },

  async fetchSubscriptions(refresh = false) {
    const uid = getUid();
    const existing = subscriptionsCache.get(uid);
    if (!refresh && existing && Date.now() - existing.fetchedAtMs < 900_000) {
      return { subscriptions: existing.channels };
    }
    const channels: YouTubeSubscriptionChannel[] = [];
    let pageToken = '';
    do {
      const q = new URLSearchParams({
        part: 'snippet',
        mine: 'true',
        maxResults: '50',
        order: 'alphabetical',
      });
      if (pageToken) q.set('pageToken', pageToken);
      const data = await ytFetch<{
        nextPageToken?: string;
        items?: Array<{
          snippet?: {
            title?: string;
            description?: string;
            resourceId?: { channelId?: string };
            thumbnails?: { medium?: { url?: string }; default?: { url?: string } };
          };
        }>;
      }>(`/subscriptions?${q.toString()}`);
      for (const item of data.items || []) {
        const channelId = item.snippet?.resourceId?.channelId;
        if (!channelId) continue;
        channels.push({
          channelId,
          title: item.snippet?.title || 'Subscribed Channel',
          description: item.snippet?.description || '',
          thumbnailUrl:
            item.snippet?.thumbnails?.medium?.url || item.snippet?.thumbnails?.default?.url || '',
        });
      }
      pageToken = data.nextPageToken || '';
    } while (pageToken);

    subscriptionsCache.set(uid, { fetchedAtMs: Date.now(), channels });
    return { subscriptions: channels };
  },

  async resolveChannels(inputs: string[]) {
    const resolved: YouTubeSubscriptionChannel[] = [];
    const unresolved: string[] = [];

    for (const raw of inputs.slice(0, 20)) {
      const input = raw.trim();
      if (!input) continue;
      const ucMatch = input.match(/(UC[A-Za-z0-9_-]{20,24})/);
      const handleMatch = input.match(/@([A-Za-z0-9_.-]+)/);
      try {
        const q = new URLSearchParams({ part: 'snippet' });
        if (ucMatch && !input.includes('/@')) {
          q.set('id', ucMatch[1]);
        } else if (handleMatch) {
          q.set('forHandle', `@${handleMatch[1]}`);
        } else {
          unresolved.push(input);
          continue;
        }
        const data = await ytFetch<{
          items?: Array<{
            id: string;
            snippet?: {
              title?: string;
              description?: string;
              thumbnails?: { medium?: { url?: string }; default?: { url?: string } };
            };
          }>;
        }>(`/channels?${q.toString()}`);
        const ch = data.items?.[0];
        if (ch) {
          resolved.push({
            channelId: ch.id,
            title: ch.snippet?.title || ch.id,
            description: ch.snippet?.description || '',
            thumbnailUrl:
              ch.snippet?.thumbnails?.medium?.url || ch.snippet?.thumbnails?.default?.url || '',
          });
        } else {
          unresolved.push(input);
        }
      } catch {
        unresolved.push(input);
      }
    }
    return { channels: resolved, unresolved };
  },

  async importSubscriptionsCsv(csvText: string) {
    const lines = csvText.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    const channels: YouTubeSubscriptionChannel[] = [];
    const seen = new Set<string>();
    for (const line of lines) {
      if (line.toLowerCase().startsWith('channel id,')) continue;
      const cols = line.split(',').map((c) => c.replace(/^"|"$/g, '').trim());
      const match = (cols[0] || '').match(/UC[A-Za-z0-9_-]{20,24}/);
      const channelId = match?.[0] || '';
      if (!channelId || seen.has(channelId)) continue;
      seen.add(channelId);
      channels.push({
        channelId,
        title: (cols[2] || cols[1] || channelId).slice(0, 120),
        description: '',
        thumbnailUrl: '',
      });
    }
    return { channels };
  },

  async createPlaylist(payload: {
    title: string;
    description?: string;
    privacyStatus?: PlaylistPrivacy;
  }): Promise<{ playlist: YouTubePlaylistSummary }> {
    const uid = getUid();
    const state = loadState(uid);
    const privacy = payload.privacyStatus || 'private';
    const desc = (payload.description || '').slice(0, 500);
    if (state.config.storageMode === 'local') {
      const rec: LocalPlaylistRecord = {
        id: makeId('loc'),
        title: payload.title.trim().slice(0, 150),
        description: desc,
        privacyStatus: privacy,
        publishedAt: new Date().toISOString(),
        isDailyGenerated: false,
        items: [],
      };
      state.localPlaylists.unshift(rec);
      saveState(uid, state);
      return {
        playlist: {
          id: rec.id,
          title: rec.title,
          description: rec.description,
          itemCount: 0,
          privacyStatus: rec.privacyStatus,
          publishedAt: rec.publishedAt,
          thumbnailUrl: '',
          isDailyGenerated: false,
          storageSource: 'local',
        },
      };
    }

    const created = await ytCreatePlaylist(payload.title.trim(), desc, privacy);
    state.cachedYouTubePlaylists.unshift({
      id: created.id,
      title: created.title,
      description: created.description,
      privacyStatus: (created.privacyStatus as PlaylistPrivacy) || 'private',
      publishedAt: created.publishedAt,
      thumbnailUrl: created.thumbnailUrl,
      isDailyGenerated: created.isDailyGenerated,
      itemCount: 0,
      itemsLoaded: true,
      items: [],
    });
    saveState(uid, state);
    return { playlist: created };
  },

  async fetchPlaylistItems(playlistId: string, refresh = false) {
    const uid = getUid();
    const state = loadState(uid);
    const membership = buildUnifiedMembership(state);

    if (playlistId.startsWith('loc_')) {
      const local = state.localPlaylists.find((p) => p.id === playlistId);
      if (!local) throw new Error('Local playlist could not be found.');
      return {
        items: local.items.map((item, idx) => ({
          ...item,
          position: idx,
          inPlaylists: membership.get(item.videoId) || [],
        })),
      };
    }

    const idx = state.cachedYouTubePlaylists.findIndex((p) => p.id === playlistId);
    const cached = idx >= 0 ? state.cachedYouTubePlaylists[idx] : undefined;
    let rawItems: YouTubeVideoItem[];

    const isComplete =
      cached &&
      cached.itemsLoaded &&
      (cached.items.length > 0 || (cached.itemCount ?? 0) === 0);

    if (!refresh && isComplete) {
      rawItems = cached.items;
    } else {
      rawItems = await ytListPlaylistItems(playlistId);
      if (cached) {
        const latestState = loadState(uid);
        const latestIdx = latestState.cachedYouTubePlaylists.findIndex((p) => p.id === playlistId);
        if (latestIdx >= 0) {
          const latestCached = latestState.cachedYouTubePlaylists[latestIdx];
          latestState.cachedYouTubePlaylists[latestIdx] = {
            ...latestCached,
            itemCount: Math.max(latestCached.itemCount ?? 0, rawItems.length),
            itemsLoaded: true,
            items: rawItems,
            thumbnailUrl: latestCached.thumbnailUrl || rawItems[0]?.thumbnailUrl || '',
          };
          saveState(uid, latestState);
        }
      }
    }

    const updatedMembership = buildUnifiedMembership(loadState(uid));
    return {
      items: rawItems.map((item, pos) => ({
        ...item,
        position: pos,
        inPlaylists: updatedMembership.get(item.videoId) || [],
      })),
    };
  },

  async addVideoToPlaylist(
    playlistId: string,
    videoId: string,
    meta?: { title?: string; channelTitle?: string; thumbnailUrl?: string }
  ) {
    const uid = getUid();
    const state = loadState(uid);
    if (playlistId.startsWith('loc_')) {
      const pl = state.localPlaylists.find((p) => p.id === playlistId);
      if (!pl) throw new Error('Local playlist could not be found.');
      const existing = pl.items.find((i) => i.videoId === videoId);
      if (existing) return { playlistItemId: existing.playlistItemId };
      const playlistItemId = makeId('litem');
      const nowIso = new Date().toISOString();
      pl.items.unshift({
        playlistItemId,
        videoId,
        title: (meta?.title || `YouTube Video (${videoId})`).slice(0, 200),
        channelTitle: (meta?.channelTitle || 'YouTube').slice(0, 120),
        channelId: '',
        publishedAt: nowIso,
        addedAt: nowIso,
        thumbnailUrl: meta?.thumbnailUrl || `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
        position: 0,
      });
      pl.items.forEach((it, i) => {
        it.position = i;
      });
      saveState(uid, state);
      return { playlistItemId };
    }

    const playlistItemId = await ytInsertVideo(playlistId, videoId);
    const updatedItems = await ytListPlaylistItems(playlistId);
    const latestState = loadState(uid);
    const idx = latestState.cachedYouTubePlaylists.findIndex((p) => p.id === playlistId);
    if (idx >= 0) {
      latestState.cachedYouTubePlaylists[idx].items = updatedItems;
      latestState.cachedYouTubePlaylists[idx].itemsLoaded = true;
      latestState.cachedYouTubePlaylists[idx].itemCount = Math.max(
        latestState.cachedYouTubePlaylists[idx].itemCount ?? 0,
        updatedItems.length
      );
      saveState(uid, latestState);
    }
    return { playlistItemId };
  },

  async fetchNotifications(refresh = false): Promise<NotificationsPayload> {
    const uid = getUid();
    const existing = notificationsCache.get(uid);
    if (!refresh && existing && Date.now() - existing.fetchedAtMs < 120_000) {
      return existing.payload;
    }

    const notifications: YouTubeNotificationItem[] = [];
    let channelId: string | null = null;
    try {
      const myCh = await ytFetch<{ items?: Array<{ id: string }> }>('/channels?part=id&mine=true');
      channelId = myCh.items?.[0]?.id || null;
    } catch {
      channelId = null;
    }

    try {
      const liked = await ytFetch<{
        items?: Array<{
          id: string;
          snippet?: {
            title?: string;
            channelTitle?: string;
            publishedAt?: string;
            thumbnails?: { medium?: { url?: string }; default?: { url?: string } };
          };
        }>;
      }>('/videos?part=snippet&myRating=like&maxResults=15');
      for (const vid of liked.items || []) {
        notifications.push({
          id: `like-${vid.id}`,
          category: 'likes',
          title: vid.snippet?.title || 'Liked Video',
          subtitle: `Liked video from ${vid.snippet?.channelTitle || 'YouTube'}`,
          timestamp: vid.snippet?.publishedAt || new Date().toISOString(),
          videoId: vid.id,
          channelTitle: vid.snippet?.channelTitle,
          thumbnailUrl:
            vid.snippet?.thumbnails?.medium?.url || vid.snippet?.thumbnails?.default?.url,
        });
      }
    } catch {
      // ignore non-fatal
    }

    if (channelId) {
      try {
        const threads = await ytFetch<{
          items?: Array<{
            id: string;
            snippet?: {
              videoId?: string;
              totalReplyCount?: number;
              topLevelComment?: {
                snippet?: {
                  textOriginal?: string;
                  authorDisplayName?: string;
                  authorChannelId?: { value?: string };
                  likeCount?: number;
                  publishedAt?: string;
                };
              };
            };
          }>;
        }>(
          `/commentThreads?part=snippet&allThreadsRelatedToChannelId=${encodeURIComponent(
            channelId
          )}&maxResults=20&order=time`
        );
        for (const t of threads.items || []) {
          const top = t.snippet?.topLevelComment?.snippet;
          if (!top) continue;
          const isMine = top.authorChannelId?.value === channelId;
          notifications.push({
            id: `comment-${t.id}`,
            category: isMine ? 'comment_likes' : 'comments',
            title: isMine
              ? `${top.likeCount ?? 0} likes on your comment`
              : `${top.authorDisplayName || 'Viewer'} commented`,
            subtitle: (top.textOriginal || '').slice(0, 180),
            timestamp: top.publishedAt || new Date().toISOString(),
            videoId: t.snippet?.videoId,
            channelTitle: top.authorDisplayName,
            likeCount: top.likeCount ?? 0,
            replyCount: t.snippet?.totalReplyCount ?? 0,
          });
        }
      } catch {
        // ignore non-fatal
      }
    }

    notifications.sort((a, b) => Date.parse(b.timestamp) - Date.parse(a.timestamp));
    const payload: NotificationsPayload = {
      items: notifications,
      channelId,
      notes: {
        lovedUnsupportedReason:
          'YouTube Data API v3 does not expose creator comment hearts ("Loved" notifications) or the private YouTube bell inbox to third-party apps.',
      },
    };
    notificationsCache.set(uid, { fetchedAtMs: Date.now(), payload });
    return payload;
  },

  async previewYouTubeSync(): Promise<YouTubeSyncPreviewPayload> {
    const uid = getUid();
    const state = loadState(uid);
    const quotaBefore = state.quotaUsage.estimatedUnitsUsed;
    const isAppEmpty =
      state.cachedYouTubePlaylists.length === 0 &&
      state.localPlaylists.every((p) => p.items.length === 0);

    const liveYt = await ytListMyPlaylists();

    if (isAppEmpty) {
      const imported: CachedYouTubePlaylistRecord[] = [];
      let videosImported = 0;

      await runWithConcurrency(liveYt, 4, async (pl) => {
        let items: YouTubeVideoItem[] = [];
        let itemsLoaded = pl.itemCount === 0;
        if (pl.itemCount > 0 && pl.itemCount <= 500) {
          try {
            items = await ytListPlaylistItems(pl.id);
            itemsLoaded = true;
          } catch {
            items = [];
            itemsLoaded = false;
          }
        }
        videosImported += items.length;
        imported.push({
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

      const orderMap = new Map(liveYt.map((p, i) => [p.id, i]));
      imported.sort((a, b) => (orderMap.get(a.id) ?? 0) - (orderMap.get(b.id) ?? 0));

      const nowIso = new Date().toISOString();
      const updatedState = loadState(uid);
      updatedState.cachedYouTubePlaylists = imported;
      updatedState.lastYouTubeSyncAt = nowIso;
      saveState(uid, updatedState);

      const apiUnitsUsed = Math.max(1, updatedState.quotaUsage.estimatedUnitsUsed - quotaBefore);
      return {
        appliedImmediately: true,
        isAppEmpty: true,
        hasChanges: imported.length > 0,
        apiUnitsUsedSoFar: apiUnitsUsed,
        estimatedApiUnitsToApply: 0,
        summary: {
          newPlaylists: imported.map((p) => ({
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
          playlistsImported: imported.length,
          playlistsUpdated: 0,
          playlistsRemoved: 0,
          videosImported,
          localPlaylistsPushed: 0,
          lastYouTubeSyncAt: nowIso,
          quotaUsage: updatedState.quotaUsage,
        },
        quotaUsage: updatedState.quotaUsage,
      };
    }

    const cachedMap = new Map(state.cachedYouTubePlaylists.map((p) => [p.id, p]));
    const liveMap = new Map(liveYt.map((p) => [p.id, p]));
    const newPlaylists: Array<{ id: string; title: string; itemCount: number }> = [];
    const updatedPlaylists: Array<{
      id: string;
      title: string;
      oldCount: number;
      newCount: number;
    }> = [];
    const removedPlaylists: Array<{ id: string; title: string }> = [];

    for (const live of liveYt) {
      const prev = cachedMap.get(live.id);
      if (!prev) {
        newPlaylists.push({ id: live.id, title: live.title, itemCount: live.itemCount });
      } else {
        const prevCount = Math.max(prev.itemCount ?? 0, prev.items.length);
        if (
          prevCount !== live.itemCount ||
          prev.title !== live.title ||
          prev.privacyStatus !== live.privacyStatus
        ) {
          updatedPlaylists.push({
            id: live.id,
            title: live.title,
            oldCount: prevCount,
            newCount: live.itemCount,
          });
        }
      }
    }

    for (const prev of state.cachedYouTubePlaylists) {
      if (!liveMap.has(prev.id)) {
        removedPlaylists.push({ id: prev.id, title: prev.title });
      }
    }

    const localQueuesAvailableToPush = state.localPlaylists
      .filter((l) => l.items.length > 0)
      .map((l) => {
        const matchYt = liveYt.find((y) => y.title === l.title);
        const matchCached = matchYt ? cachedMap.get(matchYt.id) : undefined;
        const existingSet = new Set((matchCached?.items || []).map((i) => i.videoId));
        const newCount = matchYt
          ? l.items.filter((i) => !existingSet.has(i.videoId)).length
          : l.items.length;
        return {
          id: l.id,
          title: l.title,
          itemCount: l.items.length,
          estimatedPushUnits: (matchYt ? 0 : 50) + newCount * 50 + (matchYt ? 1 : 0),
        };
      });

    const pullReads =
      Math.max(1, Math.ceil(liveYt.length / 50)) +
      newPlaylists
        .filter((p) => p.itemCount > 0 && p.itemCount <= 500)
        .reduce((acc, p) => acc + Math.max(1, Math.ceil(p.itemCount / 50)), 0) +
      updatedPlaylists
        .filter((p) => p.newCount > 0 && p.newCount <= 500)
        .reduce((acc, p) => acc + Math.max(1, Math.ceil(p.newCount / 50)), 0);
    const hasChanges =
      newPlaylists.length > 0 || updatedPlaylists.length > 0 || removedPlaylists.length > 0;
    const updatedState = loadState(uid);
    const apiUnitsUsedSoFar = Math.max(1, updatedState.quotaUsage.estimatedUnitsUsed - quotaBefore);

    return {
      appliedImmediately: false,
      isAppEmpty: false,
      hasChanges,
      apiUnitsUsedSoFar,
      estimatedApiUnitsToApply: hasChanges ? pullReads : 0,
      summary: {
        newPlaylists,
        updatedPlaylists,
        removedPlaylists,
        localQueuesAvailableToPush,
      },
      quotaUsage: updatedState.quotaUsage,
    };
  },

  async applyYouTubeSync(pushLocalIds: string[] = []): Promise<YouTubeSyncApplyResult> {
    const uid = getUid();
    const stateBefore = loadState(uid);
    const quotaBefore = stateBefore.quotaUsage.estimatedUnitsUsed;
    const cachedMap = new Map(stateBefore.cachedYouTubePlaylists.map((p) => [p.id, p]));
    const liveYt = await ytListMyPlaylists();
    const liveMap = new Map(liveYt.map((p) => [p.id, p]));

    let playlistsImported = 0;
    let playlistsUpdated = 0;
    let playlistsRemoved = 0;
    let videosImported = 0;
    let localPlaylistsPushed = 0;

    for (const prev of stateBefore.cachedYouTubePlaylists) {
      if (!liveMap.has(prev.id)) playlistsRemoved += 1;
    }

    const nextRecords: CachedYouTubePlaylistRecord[] = [];
    const toFetch: YouTubePlaylistSummary[] = [];

    for (const live of liveYt) {
      const prev = cachedMap.get(live.id);
      if (!prev) {
        playlistsImported += 1;
        toFetch.push(live);
      } else {
        const prevCount = Math.max(prev.itemCount ?? 0, prev.items.length);
        if (
          prevCount !== live.itemCount ||
          prev.title !== live.title ||
          prev.privacyStatus !== live.privacyStatus
        ) {
          playlistsUpdated += 1;
          toFetch.push(live);
        } else {
          nextRecords.push(prev);
        }
      }
    }

    await runWithConcurrency(toFetch, 4, async (pl) => {
      const prevRecord = cachedMap.get(pl.id);
      const prevItems = prevRecord?.items || [];
      let items: YouTubeVideoItem[] = [];
      let itemsLoaded = pl.itemCount === 0;
      if (pl.itemCount > 0 && pl.itemCount <= 500) {
        try {
          items = await ytListPlaylistItems(pl.id);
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

    for (const localId of pushLocalIds) {
      const localPl = stateBefore.localPlaylists.find((l) => l.id === localId);
      if (!localPl || localPl.items.length === 0) continue;
      let ytPl = liveYt.find((y) => y.title === localPl.title);
      if (!ytPl) {
        ytPl = await ytCreatePlaylist(
          localPl.title,
          localPl.description || '[QueueDay] Synced from Local Queue.',
          localPl.privacyStatus
        );
        liveYt.unshift(ytPl);
      }
      const existing = await ytListPlaylistItems(ytPl.id);
      const existingSet = new Set(existing.map((i) => i.videoId));
      for (const item of localPl.items) {
        if (!existingSet.has(item.videoId)) {
          await ytInsertVideo(ytPl.id, item.videoId);
        }
      }
      const refreshed = await ytListPlaylistItems(ytPl.id);
      const idx = nextRecords.findIndex((r) => r.id === ytPl!.id);
      const rec: CachedYouTubePlaylistRecord = {
        id: ytPl.id,
        title: ytPl.title,
        description: ytPl.description,
        privacyStatus: (ytPl.privacyStatus as PlaylistPrivacy) || 'private',
        publishedAt: ytPl.publishedAt || new Date().toISOString(),
        thumbnailUrl: ytPl.thumbnailUrl || refreshed[0]?.thumbnailUrl || '',
        isDailyGenerated: ytPl.isDailyGenerated,
        itemCount: refreshed.length,
        itemsLoaded: true,
        items: refreshed,
      };
      if (idx >= 0) nextRecords[idx] = rec;
      else nextRecords.unshift(rec);
      localPlaylistsPushed += 1;
    }

    const orderMap = new Map(liveYt.map((p, i) => [p.id, i]));
    nextRecords.sort((a, b) => (orderMap.get(a.id) ?? 0) - (orderMap.get(b.id) ?? 0));

    const nowIso = new Date().toISOString();
    const stateAfter = loadState(uid);
    stateAfter.cachedYouTubePlaylists = nextRecords;
    stateAfter.lastYouTubeSyncAt = nowIso;
    saveState(uid, stateAfter);

    const apiUnitsUsed = Math.max(1, stateAfter.quotaUsage.estimatedUnitsUsed - quotaBefore);
    return {
      apiUnitsUsed,
      playlistsImported,
      playlistsUpdated,
      playlistsRemoved,
      videosImported,
      localPlaylistsPushed,
      lastYouTubeSyncAt: nowIso,
      quotaUsage: stateAfter.quotaUsage,
    };
  },

  async fetchFullStateSnapshot() {
    const uid = getUid();
    const state = loadState(uid);
    const local: PersistedPlaylistSnapshot[] = state.localPlaylists.map((p) => ({
      id: p.id,
      title: p.title,
      description: p.description,
      privacyStatus: p.privacyStatus,
      publishedAt: p.publishedAt,
      thumbnailUrl: p.items[0]?.thumbnailUrl || '',
      isDailyGenerated: p.isDailyGenerated,
      storageSource: 'local',
      itemCount: p.items.length,
      items: p.items,
    }));
    const yt: PersistedPlaylistSnapshot[] = state.cachedYouTubePlaylists.map((p) => ({
      id: p.id,
      title: p.title,
      description: p.description,
      privacyStatus: p.privacyStatus,
      publishedAt: p.publishedAt,
      thumbnailUrl: p.thumbnailUrl || p.items[0]?.thumbnailUrl || '',
      isDailyGenerated: p.isDailyGenerated,
      storageSource: 'youtube',
      itemCount: Math.max(p.itemCount ?? 0, p.items?.length ?? 0),
      items: p.items,
    }));
    return {
      config: state.config,
      playlists: [...local, ...yt],
      lastYouTubeSyncAt: state.lastYouTubeSyncAt,
    };
  },

  async hydrateState(payload: {
    config?: Partial<AutomationConfig>;
    playlists?: PersistedPlaylistSnapshot[];
    lastYouTubeSyncAt?: string | null;
  }) {
    const uid = getUid();
    const state = loadState(uid);
    if (payload.config) {
      state.config = { ...state.config, ...payload.config };
    }
    if (Array.isArray(payload.playlists)) {
      const locals: LocalPlaylistRecord[] = [];
      const yts: CachedYouTubePlaylistRecord[] = [];
      for (const p of payload.playlists) {
        if (p.storageSource === 'local' || p.id.startsWith('loc_')) {
          locals.push({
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
          yts.push({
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
      state.localPlaylists = locals;
      state.cachedYouTubePlaylists = yts;
    }
    if (payload.lastYouTubeSyncAt !== undefined) {
      state.lastYouTubeSyncAt = payload.lastYouTubeSyncAt;
    }
    saveState(uid, state);
    return { ok: true };
  },

  async triggerDailySync(): Promise<{ job: BackgroundJob }> {
    const uid = getUid();
    const state = loadState(uid);
    const todayStr = formatDateForTimezone(new Date(), state.config.timezone, 'YYYY-MM-DD');
    return standaloneBackend.triggerSyncSelectedDays({ dates: [todayStr], createEmptyIfNone: false });
  },

  async triggerSyncSelectedDays(payload: {
    dates: string[];
    createEmptyIfNone?: boolean;
  }): Promise<{ job: BackgroundJob }> {
    const uid = getUid();
    const dates = [...new Set(payload.dates)].sort();
    const job = createJob(uid, 'sync_days', `Syncing ${dates.length} day(s)`);
    queueMicrotask(async () => {
      const start = Date.now();
      job.status = 'running';
      job.startedAt = new Date().toISOString();
      try {
        const state = loadState(uid);
        const channelIds =
          state.config.channelFilterMode === 'bell_only'
            ? state.config.bellChannelIds
            : (await standaloneBackend.fetchSubscriptions()).subscriptions
                .map((s) => s.channelId)
                .filter((id) => !state.config.excludedChannelIds.includes(id));

        if (channelIds.length === 0) {
          throw new Error(
            'No notification-bell channels selected yet. Open Automation -> Notification Bell Channels first.'
          );
        }

        const dateSet = new Set(dates);
        const cutoffMs = Date.parse(`${dates[0]}T00:00:00Z`) - 36 * 3600 * 1000;
        const videosByDay = new Map<
          string,
          Map<string, { videoId: string; title: string; channelTitle: string; publishedAt: string }>
        >();
        for (const d of dates) videosByDay.set(d, new Map());

        let scanned = 0;
        await runWithConcurrency(channelIds, 5, async (chId) => {
          const uploadsId = chId.startsWith('UC') ? `UU${chId.slice(2)}` : '';
          if (uploadsId) {
            try {
              const data = await ytFetch<{
                items?: Array<{
                  snippet?: { title?: string; publishedAt?: string; channelTitle?: string };
                  contentDetails?: { videoId?: string; videoPublishedAt?: string };
                }>;
              }>(`/playlistItems?part=snippet,contentDetails&playlistId=${uploadsId}&maxResults=20`);
              for (const item of data.items || []) {
                const videoId = item.contentDetails?.videoId;
                const publishedAt =
                  item.contentDetails?.videoPublishedAt || item.snippet?.publishedAt || '';
                if (!videoId || !publishedAt) continue;
                const pubMs = Date.parse(publishedAt);
                if (Number.isNaN(pubMs) || pubMs < cutoffMs) continue;
                const dayKey = formatDateForTimezone(
                  new Date(publishedAt),
                  state.config.timezone,
                  'YYYY-MM-DD'
                );
                if (dateSet.has(dayKey)) {
                  const dayMap = videosByDay.get(dayKey);
                  if (dayMap && !dayMap.has(videoId)) {
                    dayMap.set(videoId, {
                      videoId,
                      title: item.snippet?.title || 'Untitled Video',
                      channelTitle: item.snippet?.channelTitle || chId,
                      publishedAt,
                    });
                  }
                }
              }
            } catch {
              // skip missing/empty uploads playlists
            }
          }
          scanned += 1;
          job.progress = {
            current: scanned,
            total: channelIds.length,
            label: `Scanned ${scanned} / ${channelIds.length} channels`,
          };
        });

        let totalAdded = 0;
        let totalCreated = 0;
        const latestState = loadState(uid);
        for (const dateStr of dates) {
          const dayVids = [...(videosByDay.get(dateStr)?.values() || [])].sort(
            (a, b) => Date.parse(b.publishedAt) - Date.parse(a.publishedAt)
          );
          if (dayVids.length === 0 && !payload.createEmptyIfNone) continue;
          const title = renderPlaylistTitleForDateString(
            latestState.config.playlistTemplate,
            latestState.config.dateFormat,
            dateStr
          );

          if (latestState.config.storageMode === 'local') {
            let localPl = latestState.localPlaylists.find((p) => p.title === title);
            if (!localPl) {
              localPl = {
                id: makeId('loc'),
                title,
                description: `[QueueDay] Automated local daily feed for ${dateStr}`,
                privacyStatus: latestState.config.playlistPrivacy,
                publishedAt: new Date().toISOString(),
                isDailyGenerated: true,
                items: [],
              };
              latestState.localPlaylists.unshift(localPl);
              totalCreated += 1;
            }
            const existingIds = new Set(localPl.items.map((i) => i.videoId));
            for (const v of dayVids) {
              if (!existingIds.has(v.videoId)) {
                localPl.items.push({
                  playlistItemId: makeId('litem'),
                  videoId: v.videoId,
                  title: v.title,
                  channelTitle: v.channelTitle,
                  channelId: '',
                  publishedAt: v.publishedAt,
                  addedAt: new Date().toISOString(),
                  thumbnailUrl: `https://i.ytimg.com/vi/${v.videoId}/hqdefault.jpg`,
                  position: localPl.items.length,
                });
                totalAdded += 1;
              }
            }
          } else {
            let ytPl = latestState.cachedYouTubePlaylists.find((p) => p.title === title);
            if (!ytPl) {
              const created = await ytCreatePlaylist(
                title,
                `[QueueDay] Automated daily feed for ${dateStr}`,
                latestState.config.playlistPrivacy
              );
              ytPl = {
                id: created.id,
                title: created.title,
                description: created.description,
                privacyStatus: latestState.config.playlistPrivacy,
                publishedAt: created.publishedAt,
                thumbnailUrl: '',
                isDailyGenerated: true,
                itemCount: 0,
                itemsLoaded: true,
                items: [],
              };
              latestState.cachedYouTubePlaylists.unshift(ytPl);
              totalCreated += 1;
            }
            const existingIds = new Set(ytPl.items.map((i) => i.videoId));
            for (const v of dayVids) {
              if (!existingIds.has(v.videoId)) {
                await ytInsertVideo(ytPl.id, v.videoId);
                totalAdded += 1;
              }
            }
            const refreshed = await ytListPlaylistItems(ytPl.id);
            ytPl.items = refreshed;
            ytPl.itemCount = refreshed.length;
            ytPl.itemsLoaded = true;
          }
        }
        saveState(uid, latestState);

        job.status = 'completed';
        job.completedAt = new Date().toISOString();
        job.durationMs = Date.now() - start;
        job.summary = { videosAdded: totalAdded, playlistsCreated: totalCreated };
        logJob(job, `Added ${totalAdded} video(s) across ${dates.length} day(s).`, 'success');
      } catch (err) {
        job.status = 'failed';
        job.completedAt = new Date().toISOString();
        job.durationMs = Date.now() - start;
        job.error = err instanceof Error ? err.message : 'Sync failed';
        logJob(job, job.error, 'error');
      }
    });
    return { job };
  },

  async triggerMoveVideos(payload: {
    sourcePlaylistId: string;
    targetPlaylistId?: string;
    newTargetPlaylistTitle?: string;
    items: Array<{ playlistItemId: string; videoId: string; title?: string }>;
    deleteEmptySource?: boolean;
  }): Promise<{ job: BackgroundJob }> {
    const uid = getUid();
    const job = createJob(uid, 'move_videos', `Moving ${payload.items.length} video(s)`);
    queueMicrotask(async () => {
      const start = Date.now();
      job.status = 'running';
      job.startedAt = new Date().toISOString();
      try {
        const state = loadState(uid);
        const isSourceLocal = payload.sourcePlaylistId.startsWith('loc_');
        const isTargetLocal = payload.targetPlaylistId?.startsWith('loc_') ?? isSourceLocal;
        const movedSet = new Set(payload.items.map((i) => i.playlistItemId));

        // Gather source item metadata before removing
        const sourceLocal = isSourceLocal
          ? state.localPlaylists.find((p) => p.id === payload.sourcePlaylistId)
          : undefined;
        const sourceYt = !isSourceLocal
          ? state.cachedYouTubePlaylists.find((p) => p.id === payload.sourcePlaylistId)
          : undefined;

        const sourceItemsMap = new Map(
          (sourceLocal?.items || sourceYt?.items || []).map((i) => [i.playlistItemId, i])
        );

        // Insert into target
        if (isTargetLocal) {
          let targetLocal = payload.targetPlaylistId
            ? state.localPlaylists.find((p) => p.id === payload.targetPlaylistId)
            : undefined;
          if (!targetLocal && payload.newTargetPlaylistTitle) {
            targetLocal = {
              id: makeId('loc'),
              title: payload.newTargetPlaylistTitle.trim(),
              description: '[QueueDay] Local archive playlist.',
              privacyStatus: state.config.playlistPrivacy,
              publishedAt: new Date().toISOString(),
              isDailyGenerated: false,
              items: [],
            };
            state.localPlaylists.unshift(targetLocal);
          }
          if (!targetLocal) throw new Error('Target playlist not found.');
          const existingIds = new Set(targetLocal.items.map((i) => i.videoId));
          for (const reqItem of payload.items) {
            if (existingIds.has(reqItem.videoId)) continue;
            const meta = sourceItemsMap.get(reqItem.playlistItemId);
            targetLocal.items.push({
              playlistItemId: makeId('litem'),
              videoId: reqItem.videoId,
              title: meta?.title || reqItem.title || `Video (${reqItem.videoId})`,
              channelTitle: meta?.channelTitle || 'YouTube',
              channelId: meta?.channelId || '',
              publishedAt: meta?.publishedAt || new Date().toISOString(),
              addedAt: new Date().toISOString(),
              thumbnailUrl:
                meta?.thumbnailUrl || `https://i.ytimg.com/vi/${reqItem.videoId}/hqdefault.jpg`,
              position: targetLocal.items.length,
            });
            existingIds.add(reqItem.videoId);
          }
        } else {
          let targetYtId = payload.targetPlaylistId || '';
          if (!targetYtId && payload.newTargetPlaylistTitle) {
            const created = await ytCreatePlaylist(
              payload.newTargetPlaylistTitle.trim(),
              '[QueueDay] Archive playlist.',
              state.config.playlistPrivacy
            );
            targetYtId = created.id;
            state.cachedYouTubePlaylists.unshift({
              id: created.id,
              title: created.title,
              description: created.description,
              privacyStatus: state.config.playlistPrivacy,
              publishedAt: created.publishedAt,
              thumbnailUrl: '',
              isDailyGenerated: false,
              itemCount: 0,
              itemsLoaded: true,
              items: [],
            });
          }
          if (!targetYtId) throw new Error('Target YouTube playlist not found.');
          const existing = await ytListPlaylistItems(targetYtId);
          const existingSet = new Set(existing.map((i) => i.videoId));
          for (const reqItem of payload.items) {
            if (!existingSet.has(reqItem.videoId)) {
              await ytInsertVideo(targetYtId, reqItem.videoId);
              existingSet.add(reqItem.videoId);
            }
          }
          const ytTargetIdx = state.cachedYouTubePlaylists.findIndex((p) => p.id === targetYtId);
          if (ytTargetIdx >= 0) {
            const refreshed = await ytListPlaylistItems(targetYtId);
            state.cachedYouTubePlaylists[ytTargetIdx].items = refreshed;
            state.cachedYouTubePlaylists[ytTargetIdx].itemCount = refreshed.length;
            state.cachedYouTubePlaylists[ytTargetIdx].itemsLoaded = true;
          }
        }

        // Remove from source
        if (isSourceLocal && sourceLocal) {
          sourceLocal.items = sourceLocal.items.filter((i) => !movedSet.has(i.playlistItemId));
          if (payload.deleteEmptySource && sourceLocal.items.length === 0) {
            state.localPlaylists = state.localPlaylists.filter((p) => p.id !== sourceLocal.id);
          }
        } else {
          for (const item of payload.items) {
            await ytFetch(`/playlistItems?id=${encodeURIComponent(item.playlistItemId)}`, {
              method: 'DELETE',
            });
          }
          if (sourceYt) {
            sourceYt.items = sourceYt.items.filter((i) => !movedSet.has(i.playlistItemId));
            sourceYt.itemCount = sourceYt.items.length;
            if (payload.deleteEmptySource && sourceYt.items.length === 0) {
              await ytFetch(`/playlists?id=${encodeURIComponent(sourceYt.id)}`, {
                method: 'DELETE',
              });
              state.cachedYouTubePlaylists = state.cachedYouTubePlaylists.filter(
                (p) => p.id !== sourceYt.id
              );
            }
          }
        }

        // Record watched IDs when moving to Watched Archive
        let destTitle = payload.newTargetPlaylistTitle || '';
        const destId = payload.targetPlaylistId || '';
        if (!destTitle && destId) {
          destTitle =
            state.localPlaylists.find((p) => p.id === destId)?.title ||
            state.cachedYouTubePlaylists.find((p) => p.id === destId)?.title ||
            '';
        }
        recordWatchedIfArchive(
          state,
          destId,
          destTitle,
          payload.items.map((i) => i.videoId)
        );

        saveState(uid, state);
        job.status = 'completed';
        job.completedAt = new Date().toISOString();
        job.durationMs = Date.now() - start;
        job.summary = { videosMoved: payload.items.length };
        logJob(job, `Moved ${payload.items.length} video(s).`, 'success');
      } catch (err) {
        job.status = 'failed';
        job.completedAt = new Date().toISOString();
        job.durationMs = Date.now() - start;
        job.error = err instanceof Error ? err.message : 'Move failed';
        logJob(job, job.error, 'error');
      }
    });
    return { job };
  },

  async triggerRemoveVideos(payload: {
    sourcePlaylistId: string;
    items: Array<{ playlistItemId: string; title?: string }>;
    deleteEmptySource?: boolean;
  }): Promise<{ job: BackgroundJob }> {
    const uid = getUid();
    const job = createJob(uid, 'remove_videos', `Removing ${payload.items.length} video(s)`);
    queueMicrotask(async () => {
      const start = Date.now();
      job.status = 'running';
      job.startedAt = new Date().toISOString();
      try {
        const state = loadState(uid);
        const removeSet = new Set(payload.items.map((i) => i.playlistItemId));
        if (payload.sourcePlaylistId.startsWith('loc_')) {
          const pl = state.localPlaylists.find((p) => p.id === payload.sourcePlaylistId);
          if (!pl) throw new Error('Local playlist not found.');
          pl.items = pl.items.filter((i) => !removeSet.has(i.playlistItemId));
          if (payload.deleteEmptySource && pl.items.length === 0) {
            state.localPlaylists = state.localPlaylists.filter((p) => p.id !== pl.id);
          }
        } else {
          for (const item of payload.items) {
            await ytFetch(`/playlistItems?id=${encodeURIComponent(item.playlistItemId)}`, {
              method: 'DELETE',
            });
          }
          const ytPl = state.cachedYouTubePlaylists.find((p) => p.id === payload.sourcePlaylistId);
          if (ytPl) {
            ytPl.items = ytPl.items.filter((i) => !removeSet.has(i.playlistItemId));
            ytPl.itemCount = ytPl.items.length;
            if (payload.deleteEmptySource && ytPl.items.length === 0) {
              await ytFetch(`/playlists?id=${encodeURIComponent(ytPl.id)}`, { method: 'DELETE' });
              state.cachedYouTubePlaylists = state.cachedYouTubePlaylists.filter(
                (p) => p.id !== ytPl.id
              );
            }
          }
        }
        saveState(uid, state);
        job.status = 'completed';
        job.completedAt = new Date().toISOString();
        job.durationMs = Date.now() - start;
        job.summary = { videosRemoved: payload.items.length };
        logJob(job, `Removed ${payload.items.length} video(s).`, 'success');
      } catch (err) {
        job.status = 'failed';
        job.completedAt = new Date().toISOString();
        job.durationMs = Date.now() - start;
        job.error = err instanceof Error ? err.message : 'Remove failed';
        logJob(job, job.error, 'error');
      }
    });
    return { job };
  },

  async triggerDeleteEmptyPlaylists(playlistIds: string[]): Promise<{ job: BackgroundJob }> {
    const uid = getUid();
    const job = createJob(uid, 'delete_empty', `Deleting ${playlistIds.length} empty playlist(s)`);
    queueMicrotask(async () => {
      const start = Date.now();
      job.status = 'running';
      job.startedAt = new Date().toISOString();
      try {
        const state = loadState(uid);
        let deleted = 0;
        for (const id of playlistIds) {
          if (id.startsWith('loc_')) {
            const pl = state.localPlaylists.find((p) => p.id === id);
            if (pl && pl.items.length === 0) {
              state.localPlaylists = state.localPlaylists.filter((p) => p.id !== id);
              deleted += 1;
            }
          } else {
            await ytFetch(`/playlists?id=${encodeURIComponent(id)}`, { method: 'DELETE' });
            state.cachedYouTubePlaylists = state.cachedYouTubePlaylists.filter((p) => p.id !== id);
            deleted += 1;
          }
          state.config.pinnedPlaylistIds = (state.config.pinnedPlaylistIds || []).filter(
            (p) => p !== id
          );
        }
        saveState(uid, state);
        job.status = 'completed';
        job.completedAt = new Date().toISOString();
        job.durationMs = Date.now() - start;
        job.summary = { playlistsDeleted: deleted };
        logJob(job, `Deleted ${deleted} empty playlist(s).`, 'success');
      } catch (err) {
        job.status = 'failed';
        job.completedAt = new Date().toISOString();
        job.durationMs = Date.now() - start;
        job.error = err instanceof Error ? err.message : 'Delete failed';
        logJob(job, job.error, 'error');
      }
    });
    return { job };
  },

  async exportLocalPlaylistToYouTube(playlistId: string): Promise<{ job: BackgroundJob }> {
    const uid = getUid();
    const job = createJob(uid, 'export_youtube', 'Exporting local playlist to YouTube');
    queueMicrotask(async () => {
      const start = Date.now();
      job.status = 'running';
      job.startedAt = new Date().toISOString();
      try {
        const state = loadState(uid);
        const localPl = state.localPlaylists.find((p) => p.id === playlistId);
        if (!localPl || localPl.items.length === 0) {
          throw new Error('Local playlist not found or empty.');
        }
        const live = await ytListMyPlaylists();
        let ytPl = live.find((p) => p.title === localPl.title);
        if (!ytPl) {
          ytPl = await ytCreatePlaylist(
            localPl.title,
            localPl.description || '[QueueDay] Exported from Local Queue.',
            localPl.privacyStatus
          );
        }
        const existing = await ytListPlaylistItems(ytPl.id);
        const existingSet = new Set(existing.map((i) => i.videoId));
        let added = 0;
        for (const item of localPl.items) {
          if (!existingSet.has(item.videoId)) {
            await ytInsertVideo(ytPl.id, item.videoId);
            added += 1;
          }
        }
        const refreshed = await ytListPlaylistItems(ytPl.id);
        const latest = loadState(uid);
        const idx = latest.cachedYouTubePlaylists.findIndex((p) => p.id === ytPl!.id);
        const rec: CachedYouTubePlaylistRecord = {
          id: ytPl.id,
          title: ytPl.title,
          description: ytPl.description,
          privacyStatus: localPl.privacyStatus,
          publishedAt: ytPl.publishedAt,
          thumbnailUrl: refreshed[0]?.thumbnailUrl || ytPl.thumbnailUrl,
          isDailyGenerated: ytPl.isDailyGenerated,
          itemCount: refreshed.length,
          itemsLoaded: true,
          items: refreshed,
        };
        if (idx >= 0) latest.cachedYouTubePlaylists[idx] = rec;
        else latest.cachedYouTubePlaylists.unshift(rec);
        saveState(uid, latest);

        job.status = 'completed';
        job.completedAt = new Date().toISOString();
        job.durationMs = Date.now() - start;
        job.summary = { videosAdded: added, targetPlaylistId: ytPl.id, targetPlaylistTitle: ytPl.title };
        logJob(job, `Exported ${added} video(s) to "${ytPl.title}".`, 'success');
      } catch (err) {
        job.status = 'failed';
        job.completedAt = new Date().toISOString();
        job.durationMs = Date.now() - start;
        job.error = err instanceof Error ? err.message : 'Export failed';
        logJob(job, job.error, 'error');
      }
    });
    return { job };
  },

  async fetchTasks() {
    return { jobs: [...(jobsMap.get(getUid()) || [])] };
  },

  async checkPlaylistBellBackfill(
    playlistId: string,
    days: number,
    filters: BellBackfillFilters = {}
  ): Promise<BellBackfillCheckPayload> {
    const uid = getUid();
    const safeDays = Math.max(1, Math.min(365, Math.round(days)));
    const state = loadState(uid);
    const bellIds = state.config.bellChannelIds || [];
    if (bellIds.length === 0) {
      throw new Error(
        'No notification-bell channels selected yet. Open Automation -> Notification Bell Channels and add or check your bell channels first.'
      );
    }

    const quotaBefore = state.quotaUsage.estimatedUnitsUsed;
    const savedMetaMap = new Map((state.config.bellChannels || []).map((c) => [c.channelId, c]));
    const allBellChannels = bellIds.map(
      (id) =>
        savedMetaMap.get(id) || {
          channelId: id,
          title: id,
          description: '',
          thumbnailUrl: '',
        }
    );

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

    const isLocal = playlistId.startsWith('loc_') || playlistId.startsWith('local_');
    let playlistTitle = '';
    let existingVideoIds = new Set<string>();
    let willCreateYouTubePlaylist = false;
    let youtubeTargetPlaylistId: string | null = null;

    if (isLocal) {
      const localPl = state.localPlaylists.find((p) => p.id === playlistId);
      if (!localPl) throw new Error('Selected local playlist could not be found.');
      playlistTitle = localPl.title;
      existingVideoIds = new Set(localPl.items.map((i) => i.videoId));

      const matchingYt = state.cachedYouTubePlaylists.find((y) => y.title === localPl.title);
      if (matchingYt) {
        youtubeTargetPlaylistId = matchingYt.id;
        willCreateYouTubePlaylist = false;
      } else {
        willCreateYouTubePlaylist = true;
      }
    } else {
      let ytIdx = state.cachedYouTubePlaylists.findIndex((p) => p.id === playlistId);
      let ytTitle = ytIdx >= 0 ? state.cachedYouTubePlaylists[ytIdx].title : '';
      if (!ytTitle) {
        const live = await ytListMyPlaylists();
        const found = live.find((p) => p.id === playlistId);
        if (!found) throw new Error('Selected YouTube playlist could not be found.');
        ytTitle = found.title;
        state.cachedYouTubePlaylists.unshift({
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
        });
        ytIdx = 0;
      }

      playlistTitle = ytTitle;
      youtubeTargetPlaylistId = playlistId;
      const liveItems = await ytListPlaylistItems(playlistId);
      existingVideoIds = new Set(liveItems.map((i) => i.videoId));

      const latest = loadState(uid);
      const targetIdx = latest.cachedYouTubePlaylists.findIndex((p) => p.id === playlistId);
      if (targetIdx >= 0) {
        latest.cachedYouTubePlaylists[targetIdx].items = liveItems;
        latest.cachedYouTubePlaylists[targetIdx].itemCount = liveItems.length;
        latest.cachedYouTubePlaylists[targetIdx].itemsLoaded = true;
        saveState(uid, latest);
      }
    }

    const collectIdsForPlaylist = async (pid: string): Promise<string[]> => {
      const cur = loadState(uid);
      if (pid.startsWith('loc_') || pid.startsWith('local_')) {
        const lp = cur.localPlaylists.find((p) => p.id === pid);
        return lp ? lp.items.map((i) => i.videoId) : [];
      }
      const cached = cur.cachedYouTubePlaylists.find((p) => p.id === pid);
      if (cached && cached.itemsLoaded) {
        return cached.items.map((i) => i.videoId);
      }
      const fetched = await ytListPlaylistItems(pid);
      if (cached) {
        cached.items = fetched;
        cached.itemCount = fetched.length;
        cached.itemsLoaded = true;
        saveState(uid, cur);
      }
      return fetched.map((i) => i.videoId);
    };

    const excludeWatched = filters.excludeWatched !== false;
    const watchedSet = new Set<string>();
    let watchedPlaylistTitle: string | null = null;
    if (excludeWatched) {
      for (const vid of state.config.watchedVideoIds || []) {
        watchedSet.add(vid);
      }
      const targetWatchedTitleLower = (state.config.targetWatchedPlaylistTitle || 'Watched Archive')
        .trim()
        .toLowerCase();
      const watchedIds = new Set<string>();
      if (state.config.targetWatchedPlaylistId && state.config.targetWatchedPlaylistId !== playlistId) {
        watchedIds.add(state.config.targetWatchedPlaylistId);
      }
      for (const lp of state.localPlaylists) {
        const t = lp.title.trim().toLowerCase();
        if (lp.id !== playlistId && (t === targetWatchedTitleLower || t === 'watched archive')) {
          watchedIds.add(lp.id);
          if (!watchedPlaylistTitle) watchedPlaylistTitle = lp.title;
        }
      }
      for (const yp of state.cachedYouTubePlaylists) {
        const t = yp.title.trim().toLowerCase();
        if (yp.id !== playlistId && (t === targetWatchedTitleLower || t === 'watched archive')) {
          watchedIds.add(yp.id);
          if (!watchedPlaylistTitle) watchedPlaylistTitle = yp.title;
        }
      }
      for (const wpid of watchedIds) {
        try {
          const ids = await collectIdsForPlaylist(wpid);
          for (const vid of ids) watchedSet.add(vid);
        } catch {
          // ignore unavailable watched playlist
        }
      }
    }

    const excludePlaylistIds = Array.isArray(filters.excludePlaylistIds)
      ? [...new Set(filters.excludePlaylistIds)].filter((id) => id && id !== playlistId)
      : [];
    const playlistTitleMap = new Map<string, string>();
    for (const lp of state.localPlaylists) {
      playlistTitleMap.set(lp.id, lp.title);
    }
    for (const yp of state.cachedYouTubePlaylists) {
      if (!playlistTitleMap.has(yp.id)) {
        playlistTitleMap.set(yp.id, yp.title);
      }
    }
    const otherPlaylistsMap = new Map<string, string[]>();
    for (const epid of excludePlaylistIds) {
      try {
        const ids = await collectIdsForPlaylist(epid);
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
        // ignore unavailable playlist
      }
    }

    const excludeHidden = filters.excludeHidden !== false;
    const hiddenSet = new Set<string>(excludeHidden ? state.config.hiddenVideoIds || [] : []);

    const cutoffMs = Date.now() - safeDays * 86_400_000;
    const cutoffIso = new Date(cutoffMs).toISOString();
    const foundMap = new Map<string, BellBackfillCandidateVideo>();

    await runWithConcurrency(bellChannels, 5, async (ch) => {
      let uploadsId = ch.channelId.startsWith('UC') ? `UU${ch.channelId.slice(2)}` : '';
      if (!uploadsId) {
        try {
          const chData = await ytFetch<{
            items?: Array<{ contentDetails?: { relatedPlaylists?: { uploads?: string } } }>;
          }>(`/channels?part=contentDetails&id=${encodeURIComponent(ch.channelId)}`);
          uploadsId = chData.items?.[0]?.contentDetails?.relatedPlaylists?.uploads || '';
        } catch {
          uploadsId = '';
        }
      }
      if (!uploadsId) return;

      let pageToken = '';
      let page = 0;
      try {
        do {
          const q = new URLSearchParams({
            part: 'snippet,contentDetails',
            playlistId: uploadsId,
            maxResults: '50',
          });
          if (pageToken) q.set('pageToken', pageToken);
          const data = await ytFetch<{
            nextPageToken?: string;
            items?: Array<{
              snippet?: { title?: string; publishedAt?: string; channelTitle?: string };
              contentDetails?: { videoId?: string; videoPublishedAt?: string };
            }>;
          }>(`/playlistItems?${q.toString()}`);

          let reachedOlder = false;
          for (const item of data.items || []) {
            const videoId = item.contentDetails?.videoId;
            const publishedAt =
              item.contentDetails?.videoPublishedAt || item.snippet?.publishedAt || '';
            if (!videoId || !publishedAt) continue;
            const pubMs = Date.parse(publishedAt);
            if (Number.isNaN(pubMs)) continue;
            if (pubMs >= cutoffMs) {
              if (!foundMap.has(videoId)) {
                foundMap.set(videoId, {
                  videoId,
                  title: item.snippet?.title || 'Untitled Video',
                  channelId: ch.channelId,
                  channelTitle: item.snippet?.channelTitle || ch.title,
                  publishedAt,
                  thumbnailUrl: `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
                });
              }
            } else {
              reachedOlder = true;
            }
          }

          if (reachedOlder) break;
          pageToken = data.nextPageToken || '';
          page += 1;
        } while (pageToken && page < 50);
      } catch {
        // skip empty/unavailable uploads playlists
      }
    });

    const allInWindow = [...foundMap.values()].sort(
      (a, b) => Date.parse(b.publishedAt) - Date.parse(a.publishedAt)
    );

    const parseKw = (raw?: string) =>
      typeof raw === 'string'
        ? raw
            .split(',')
            .map((s) => s.trim().toLowerCase())
            .filter(Boolean)
        : [];
    const includeTerms = parseKw(filters.includeKeywords);
    const excludeTerms = parseKw(filters.excludeKeywords);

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
      if (includeTerms.length > 0 && !includeTerms.some((t) => haystack.includes(t))) {
        excludedByFiltersCount += 1;
        continue;
      }
      if (excludeTerms.length > 0 && excludeTerms.some((t) => haystack.includes(t))) {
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
      const detailsMap = await ytFetchVideoDetailsBatch(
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
        const isShortByDuration =
          durationSeconds !== undefined && durationSeconds > 0 && durationSeconds <= 61;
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

    const latestState = loadState(uid);
    const checkApiUnitsUsed = Math.max(0, latestState.quotaUsage.estimatedUnitsUsed - quotaBefore);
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
      quotaUsage: latestState.quotaUsage,
    };
  },

  async applyPlaylistBellBackfill(
    playlistId: string,
    mode: StorageMode,
    videos: BellBackfillCandidateVideo[]
  ): Promise<BellBackfillApplyResult> {
    const uid = getUid();
    const state = loadState(uid);
    const quotaBefore = state.quotaUsage.estimatedUnitsUsed;
    const isLocalSource = playlistId.startsWith('loc_') || playlistId.startsWith('local_');

    const uniqueMap = new Map<string, BellBackfillCandidateVideo>();
    for (const v of videos) {
      if (!uniqueMap.has(v.videoId)) uniqueMap.set(v.videoId, v);
    }
    const uniqueVideos = [...uniqueMap.values()];

    if (mode === 'local') {
      if (!isLocalSource) {
        throw new Error('Local input mode can only write to a Local Queue playlist.');
      }
      const target = state.localPlaylists.find((p) => p.id === playlistId);
      if (!target) throw new Error('Selected local playlist could not be found.');
      const existingIds = new Set(target.items.map((i) => i.videoId));
      const nowIso = new Date().toISOString();
      let videosAdded = 0;

      for (const v of uniqueVideos) {
        if (existingIds.has(v.videoId)) continue;
        existingIds.add(v.videoId);
        target.items.push({
          playlistItemId: makeId('litem'),
          videoId: v.videoId,
          title: v.title,
          channelTitle: v.channelTitle,
          channelId: v.channelId || '',
          publishedAt: v.publishedAt || nowIso,
          addedAt: nowIso,
          thumbnailUrl: v.thumbnailUrl || `https://i.ytimg.com/vi/${v.videoId}/hqdefault.jpg`,
          position: target.items.length,
        });
        videosAdded += 1;
      }
      target.items.forEach((it, idx) => {
        it.position = idx;
      });
      saveState(uid, state);
      return {
        mode: 'local',
        targetPlaylistId: target.id,
        targetPlaylistTitle: target.title,
        videosAdded,
        duplicatesSkipped: uniqueVideos.length - videosAdded,
        createdYouTubePlaylist: false,
        apiUnitsUsed: 0,
        quotaUsage: state.quotaUsage,
      };
    }

    let ytPlaylistId = playlistId;
    let ytTitle = '';
    let ytPrivacy: PlaylistPrivacy = state.config.playlistPrivacy;
    let createdYouTubePlaylist = false;

    if (isLocalSource) {
      const localPl = state.localPlaylists.find((p) => p.id === playlistId);
      if (!localPl) throw new Error('Selected local playlist could not be found.');
      const localExisting = new Set(localPl.items.map((i) => i.videoId));
      const nowIso = new Date().toISOString();
      for (const v of uniqueVideos) {
        if (localExisting.has(v.videoId)) continue;
        localExisting.add(v.videoId);
        localPl.items.push({
          playlistItemId: makeId('litem'),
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
      saveState(uid, state);

      const live = await ytListMyPlaylists();
      let ytPl = live.find((p) => p.title === localPl.title);
      if (!ytPl) {
        ytPl = await ytCreatePlaylist(
          localPl.title,
          localPl.description || '[QueueDay] Synced from Notification Bell backfill.',
          localPl.privacyStatus || state.config.playlistPrivacy
        );
        createdYouTubePlaylist = true;
      }
      ytPlaylistId = ytPl.id;
      ytTitle = ytPl.title;
      ytPrivacy = (ytPl.privacyStatus as PlaylistPrivacy) || state.config.playlistPrivacy;
    } else {
      const cached = state.cachedYouTubePlaylists.find((p) => p.id === playlistId);
      if (cached) {
        ytTitle = cached.title;
        ytPrivacy = cached.privacyStatus;
      } else {
        const live = await ytListMyPlaylists();
        const found = live.find((p) => p.id === playlistId);
        if (!found) throw new Error('Selected YouTube playlist could not be found.');
        ytTitle = found.title;
        ytPrivacy = (found.privacyStatus as PlaylistPrivacy) || 'private';
      }
    }

    const existingItems = createdYouTubePlaylist
      ? []
      : await ytListPlaylistItems(ytPlaylistId);
    const existingSet = new Set(existingItems.map((i) => i.videoId));
    const toInsert = uniqueVideos.filter((v) => !existingSet.has(v.videoId));
    let videosAdded = 0;
    for (const v of toInsert) {
      await ytInsertVideo(ytPlaylistId, v.videoId);
      videosAdded += 1;
    }

    const refreshed = await ytListPlaylistItems(ytPlaylistId);
    const latest = loadState(uid);
    const idx = latest.cachedYouTubePlaylists.findIndex((p) => p.id === ytPlaylistId);
    const rec: CachedYouTubePlaylistRecord = {
      id: ytPlaylistId,
      title: ytTitle,
      description: idx >= 0 ? latest.cachedYouTubePlaylists[idx].description : '',
      privacyStatus: ytPrivacy,
      publishedAt:
        idx >= 0 ? latest.cachedYouTubePlaylists[idx].publishedAt : new Date().toISOString(),
      thumbnailUrl: refreshed[0]?.thumbnailUrl || '',
      isDailyGenerated: idx >= 0 ? latest.cachedYouTubePlaylists[idx].isDailyGenerated : false,
      itemCount: refreshed.length,
      itemsLoaded: true,
      items: refreshed,
    };
    if (idx >= 0) latest.cachedYouTubePlaylists[idx] = rec;
    else latest.cachedYouTubePlaylists.unshift(rec);
    saveState(uid, latest);

    const apiUnitsUsed = Math.max(0, latest.quotaUsage.estimatedUnitsUsed - quotaBefore);
    return {
      mode: 'youtube',
      targetPlaylistId: ytPlaylistId,
      targetPlaylistTitle: ytTitle,
      videosAdded,
      duplicatesSkipped: uniqueVideos.length - videosAdded,
      createdYouTubePlaylist,
      apiUnitsUsed,
      quotaUsage: latest.quotaUsage,
    };
  },
};
