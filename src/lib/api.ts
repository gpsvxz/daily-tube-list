import type {
  AutomationConfig,
  BackgroundJob,
  BellBackfillApplyResult,
  BellBackfillCandidateVideo,
  BellBackfillCheckPayload,
  BellBackfillFilters,
  DashboardPayload,
  NotificationsPayload,
  PersistedPlaylistSnapshot,
  PlaylistPrivacy,
  QuotaUsageSummary,
  StorageMode,
  YouTubePlaylistSummary,
  YouTubeSubscriptionChannel,
  YouTubeSyncApplyResult,
  YouTubeSyncPreviewPayload,
  YouTubeVideoItem,
} from '../types';
import { getAccessToken } from './auth';
import { standaloneBackend } from './standaloneBackend';

let backendAvailable: boolean | null = null;
let backendCheckingPromise: Promise<boolean> | null = null;

async function hasExpressBackend(): Promise<boolean> {
  if (backendAvailable === true) {
    return true;
  }
  if (!backendCheckingPromise) {
    backendCheckingPromise = (async () => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 4000);
      try {
        const res = await fetch('/api/health', {
          method: 'GET',
          signal: controller.signal,
        });
        if (!res.ok) return false;
        const ct = res.headers.get('content-type') || '';
        if (!ct.includes('application/json')) return false;
        const data = (await res.json()) as { ok?: boolean; service?: string };
        const ok = Boolean(data?.ok && data?.service === 'QueueDay');
        if (ok) {
          backendAvailable = true;
        }
        return ok;
      } catch {
        return false;
      } finally {
        clearTimeout(timer);
        backendCheckingPromise = null;
      }
    })();
  }
  return backendCheckingPromise;
}

async function withBackend<T>(
  serverFn: () => Promise<T>,
  standaloneFn: () => Promise<T>
): Promise<T> {
  if (await hasExpressBackend()) {
    return serverFn();
  }
  const token = getAccessToken();
  if (!token) {
    throw new ApiAuthError('Please sign in with Google to access your YouTube account.');
  }
  try {
    return await standaloneFn();
  } catch (err) {
    const status = (err as { status?: number })?.status;
    if (status === 401) {
      throw new ApiAuthError(
        err instanceof Error ? err.message : 'Your Google OAuth2 session expired. Please sign in again.'
      );
    }
    throw err;
  }
}

export class ApiAuthError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ApiAuthError';
  }
}

function safeParseJson(text: string): unknown {
  if (!text.trim()) {
    throw new Error('Empty response body');
  }
  return JSON.parse(text) as unknown;
}

function isLongRunningEndpoint(path: string): boolean {
  return (
    path.includes('/items') ||
    path.includes('/sync/youtube') ||
    path.includes('/bell-backfill/') ||
    path.includes('/hydrate') ||
    path.includes('/export-youtube')
  );
}

function isRetryableMethod(path: string, method?: string): boolean {
  if (isLongRunningEndpoint(path)) {
    return false;
  }
  const upper = (method || 'GET').toUpperCase();
  return upper === 'GET' || upper === 'PUT' || path === '/api/session/register';
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function authorizedFetch<T>(path: string, init: RequestInit = {}): Promise<T> {
  const token = getAccessToken();
  if (!token) {
    throw new ApiAuthError('Please sign in with Google to access your YouTube account.');
  }

  const maxAttempts = isRetryableMethod(path, init.method) ? 3 : 1;
  const timeoutMs = isLongRunningEndpoint(path) ? 180_000 : 45_000;
  let lastError: Error | null = null;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const res = await fetch(path, {
        ...init,
        signal: init.signal || controller.signal,
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
          ...(init.headers || {}),
        },
      });

      const rawText = await res.text();
      let parsedBody: unknown = null;
      let jsonParseFailed = false;

      if (rawText.trim()) {
        try {
          parsedBody = safeParseJson(rawText);
        } catch {
          jsonParseFailed = true;
        }
      } else {
        jsonParseFailed = true;
      }

      if (res.status === 401) {
        const apiErr =
          parsedBody && typeof parsedBody === 'object' && 'error' in parsedBody
            ? (parsedBody as { error?: string }).error
            : undefined;
        throw new ApiAuthError(
          apiErr || 'Your Google OAuth2 session expired. Please sign in again.'
        );
      }

      const isTransientGateway =
        res.status === 502 || res.status === 503 || res.status === 504 || res.status === 408;

      if ((isTransientGateway || jsonParseFailed) && attempt < maxAttempts) {
        lastError = new Error(`Connection to server was interrupted (HTTP ${res.status}).`);
        await delay(700 * attempt);
        continue;
      }

      if (!res.ok) {
        const apiErr =
          parsedBody && typeof parsedBody === 'object' && 'error' in parsedBody
            ? (parsedBody as { error?: string }).error
            : undefined;
        throw new Error(
          apiErr ||
            (isTransientGateway
              ? `Connection to the server was interrupted (HTTP ${res.status}).`
              : jsonParseFailed
              ? `Server returned an unexpected non-JSON response (HTTP ${res.status}).`
              : `Request failed (${res.status})`)
        );
      }

      if (jsonParseFailed) {
        throw new Error(
          `Server returned an unexpected non-JSON response (HTTP ${res.status}). Please wait a moment and try again.`
        );
      }

      return (parsedBody ?? {}) as T;
    } catch (err) {
      if (err instanceof ApiAuthError) {
        throw err;
      }
      const isAbort = err instanceof Error && (err.name === 'AbortError' || err.name === 'TimeoutError');
      const normalized = isAbort
        ? new Error('Request timed out while waiting for YouTube (ETIMEDOUT).')
        : err instanceof Error
        ? err
        : new Error('Failed to fetch');
      lastError = normalized;

      if (!isAbort && attempt < maxAttempts) {
        await delay(700 * attempt);
        continue;
      }
      throw normalized;
    } finally {
      clearTimeout(timeoutId);
    }
  }

  throw lastError || new Error('Failed to fetch');
}

export function registerSession(): Promise<{
  user: { userId: string; email: string; expiresAtMs: number };
  config: AutomationConfig;
  jobs: BackgroundJob[];
  quotaUsage: QuotaUsageSummary;
  previewPlaylistName: string;
}> {
  return withBackend(
    () => authorizedFetch('/api/session/register', { method: 'POST' }),
    () => standaloneBackend.registerSession()
  );
}

export function fetchDashboard(): Promise<DashboardPayload> {
  return withBackend(
    () => authorizedFetch('/api/dashboard'),
    () => standaloneBackend.fetchDashboard()
  );
}

export function updateConfig(patch: Partial<AutomationConfig>): Promise<{
  config: AutomationConfig;
  quotaUsage: QuotaUsageSummary;
  previewPlaylistName: string;
}> {
  return withBackend(
    () =>
      authorizedFetch('/api/config', {
        method: 'PUT',
        body: JSON.stringify(patch),
      }),
    () => standaloneBackend.updateConfig(patch)
  );
}

export function fetchSubscriptions(refresh = false): Promise<{
  subscriptions: YouTubeSubscriptionChannel[];
}> {
  const qs = refresh ? '?refresh=1' : '';
  return withBackend(
    () => authorizedFetch(`/api/subscriptions${qs}`),
    () => standaloneBackend.fetchSubscriptions(refresh)
  );
}

export function resolveChannelsApi(inputs: string[]): Promise<{
  channels: YouTubeSubscriptionChannel[];
  unresolved: string[];
}> {
  return withBackend(
    () =>
      authorizedFetch('/api/channels/resolve', {
        method: 'POST',
        body: JSON.stringify({ inputs }),
      }),
    () => standaloneBackend.resolveChannels(inputs)
  );
}

export function importSubscriptionsCsvApi(csvText: string): Promise<{
  channels: YouTubeSubscriptionChannel[];
}> {
  return withBackend(
    () =>
      authorizedFetch('/api/channels/import-csv', {
        method: 'POST',
        body: JSON.stringify({ csvText }),
      }),
    () => standaloneBackend.importSubscriptionsCsv(csvText)
  );
}

export function createPlaylistApi(payload: {
  title: string;
  description?: string;
  privacyStatus?: PlaylistPrivacy;
}): Promise<{ playlist: YouTubePlaylistSummary }> {
  return withBackend(
    () =>
      authorizedFetch('/api/playlists', {
        method: 'POST',
        body: JSON.stringify(payload),
      }),
    () => standaloneBackend.createPlaylist(payload)
  );
}

export function fetchPlaylistItems(
  playlistId: string,
  refresh = false
): Promise<{
  items: YouTubeVideoItem[];
}> {
  const qs = refresh ? '?refresh=1' : '';
  return withBackend(
    () => authorizedFetch(`/api/playlists/${encodeURIComponent(playlistId)}/items${qs}`),
    () => standaloneBackend.fetchPlaylistItems(playlistId, refresh)
  );
}

export function addVideoToPlaylistApi(
  playlistId: string,
  videoId: string,
  meta?: { title?: string; channelTitle?: string; thumbnailUrl?: string }
): Promise<{ playlistItemId: string }> {
  return withBackend(
    () =>
      authorizedFetch(`/api/playlists/${encodeURIComponent(playlistId)}/add-video`, {
        method: 'POST',
        body: JSON.stringify({
          videoId,
          title: meta?.title,
          channelTitle: meta?.channelTitle,
          thumbnailUrl: meta?.thumbnailUrl,
        }),
      }),
    () => standaloneBackend.addVideoToPlaylist(playlistId, videoId, meta)
  );
}

export function exportLocalPlaylistToYouTubeApi(
  playlistId: string
): Promise<{ job: BackgroundJob }> {
  return withBackend(
    () =>
      authorizedFetch(`/api/local-playlists/${encodeURIComponent(playlistId)}/export-youtube`, {
        method: 'POST',
      }),
    () => standaloneBackend.exportLocalPlaylistToYouTube(playlistId)
  );
}

export function fetchNotifications(refresh = false): Promise<NotificationsPayload> {
  const qs = refresh ? '?refresh=1' : '';
  return withBackend(
    () => authorizedFetch(`/api/notifications${qs}`),
    () => standaloneBackend.fetchNotifications(refresh)
  );
}

export function triggerDailySync(): Promise<{ job: BackgroundJob }> {
  return withBackend(
    () => authorizedFetch('/api/tasks/sync-daily', { method: 'POST' }),
    () => standaloneBackend.triggerDailySync()
  );
}

export function triggerSyncSelectedDays(payload: {
  dates: string[];
  createEmptyIfNone?: boolean;
}): Promise<{ job: BackgroundJob }> {
  return withBackend(
    () =>
      authorizedFetch('/api/tasks/sync-days', {
        method: 'POST',
        body: JSON.stringify(payload),
      }),
    () => standaloneBackend.triggerSyncSelectedDays(payload)
  );
}

export function triggerMoveVideos(payload: {
  sourcePlaylistId: string;
  targetPlaylistId?: string;
  newTargetPlaylistTitle?: string;
  items: Array<{ playlistItemId: string; videoId: string; title?: string }>;
  deleteEmptySource?: boolean;
}): Promise<{ job: BackgroundJob }> {
  return withBackend(
    () =>
      authorizedFetch('/api/tasks/move-videos', {
        method: 'POST',
        body: JSON.stringify(payload),
      }),
    () => standaloneBackend.triggerMoveVideos(payload)
  );
}

export function triggerRemoveVideos(payload: {
  sourcePlaylistId: string;
  items: Array<{ playlistItemId: string; title?: string }>;
  deleteEmptySource?: boolean;
}): Promise<{ job: BackgroundJob }> {
  return withBackend(
    () =>
      authorizedFetch('/api/tasks/remove-videos', {
        method: 'POST',
        body: JSON.stringify(payload),
      }),
    () => standaloneBackend.triggerRemoveVideos(payload)
  );
}

export function triggerDeleteEmptyPlaylists(playlistIds: string[]): Promise<{ job: BackgroundJob }> {
  return withBackend(
    () =>
      authorizedFetch('/api/tasks/delete-empty', {
        method: 'POST',
        body: JSON.stringify({ playlistIds }),
      }),
    () => standaloneBackend.triggerDeleteEmptyPlaylists(playlistIds)
  );
}

export function fetchTasks(): Promise<{ jobs: BackgroundJob[] }> {
  return withBackend(
    () => authorizedFetch('/api/tasks'),
    () => standaloneBackend.fetchTasks()
  );
}

export function togglePlaylistPinApi(playlistId: string): Promise<{ config: AutomationConfig }> {
  return withBackend(
    () => authorizedFetch(`/api/playlists/${encodeURIComponent(playlistId)}/pin`, { method: 'POST' }),
    () => standaloneBackend.togglePlaylistPin(playlistId)
  );
}

export function deleteEntirePlaylistApi(playlistId: string): Promise<{ ok: boolean }> {
  return withBackend(
    () => authorizedFetch(`/api/playlists/${encodeURIComponent(playlistId)}`, { method: 'DELETE' }),
    () => standaloneBackend.deleteEntirePlaylist(playlistId)
  );
}

export function previewYouTubeSyncApi(): Promise<YouTubeSyncPreviewPayload> {
  return withBackend(
    () => authorizedFetch('/api/sync/youtube-preview', { method: 'POST' }),
    () => standaloneBackend.previewYouTubeSync()
  );
}

export function applyYouTubeSyncApi(pushLocalIds: string[] = []): Promise<YouTubeSyncApplyResult> {
  return withBackend(
    () =>
      authorizedFetch('/api/sync/youtube-apply', {
        method: 'POST',
        body: JSON.stringify({ pushLocalIds }),
      }),
    () => standaloneBackend.applyYouTubeSync(pushLocalIds)
  );
}

export function fetchFullStateSnapshotApi(): Promise<{
  config: AutomationConfig;
  playlists: PersistedPlaylistSnapshot[];
  lastYouTubeSyncAt: string | null;
}> {
  return withBackend(
    () => authorizedFetch('/api/sync/snapshot'),
    () => standaloneBackend.fetchFullStateSnapshot()
  );
}

export function hydrateStateApi(payload: {
  config?: Partial<AutomationConfig>;
  playlists?: PersistedPlaylistSnapshot[];
  lastYouTubeSyncAt?: string | null;
}): Promise<{ ok: boolean }> {
  return withBackend(
    () =>
      authorizedFetch('/api/sync/hydrate', {
        method: 'POST',
        body: JSON.stringify(payload),
      }),
    () => standaloneBackend.hydrateState(payload)
  );
}

export function checkPlaylistBellBackfillApi(
  playlistId: string,
  days: number,
  filters: BellBackfillFilters = {}
): Promise<BellBackfillCheckPayload> {
  return withBackend(
    () =>
      authorizedFetch(`/api/playlists/${encodeURIComponent(playlistId)}/bell-backfill/check`, {
        method: 'POST',
        body: JSON.stringify({ days, filters }),
      }),
    () => standaloneBackend.checkPlaylistBellBackfill(playlistId, days, filters)
  );
}

export function applyPlaylistBellBackfillApi(
  playlistId: string,
  mode: StorageMode,
  videos: BellBackfillCandidateVideo[]
): Promise<BellBackfillApplyResult> {
  return withBackend(
    () =>
      authorizedFetch(`/api/playlists/${encodeURIComponent(playlistId)}/bell-backfill/apply`, {
        method: 'POST',
        body: JSON.stringify({ mode, videos }),
      }),
    () => standaloneBackend.applyPlaylistBellBackfill(playlistId, mode, videos)
  );
}


