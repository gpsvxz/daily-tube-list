import type {
  AutomationConfig,
  BackgroundJob,
  DashboardPayload,
  NotificationsPayload,
  PersistedPlaylistSnapshot,
  PlaylistPrivacy,
  QuotaUsageSummary,
  YouTubePlaylistSummary,
  YouTubeSubscriptionChannel,
  YouTubeSyncApplyResult,
  YouTubeSyncPreviewPayload,
  YouTubeVideoItem,
} from '../types';
import { getAccessToken } from './auth';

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

function isRetryableMethod(path: string, method?: string): boolean {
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
  let lastError: Error | null = null;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 22_000);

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
      const normalized =
        err instanceof Error && err.name === 'AbortError'
          ? new Error('Request timed out while waiting for YouTube (ETIMEDOUT).')
          : err instanceof Error
          ? err
          : new Error('Failed to fetch');
      lastError = normalized;

      if (attempt < maxAttempts) {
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
  return authorizedFetch('/api/session/register', { method: 'POST' });
}

export function fetchDashboard(): Promise<DashboardPayload> {
  return authorizedFetch('/api/dashboard');
}

export function updateConfig(patch: Partial<AutomationConfig>): Promise<{
  config: AutomationConfig;
  quotaUsage: QuotaUsageSummary;
  previewPlaylistName: string;
}> {
  return authorizedFetch('/api/config', {
    method: 'PUT',
    body: JSON.stringify(patch),
  });
}

export function fetchSubscriptions(refresh = false): Promise<{
  subscriptions: YouTubeSubscriptionChannel[];
}> {
  const qs = refresh ? '?refresh=1' : '';
  return authorizedFetch(`/api/subscriptions${qs}`);
}

export function resolveChannelsApi(inputs: string[]): Promise<{
  channels: YouTubeSubscriptionChannel[];
  unresolved: string[];
}> {
  return authorizedFetch('/api/channels/resolve', {
    method: 'POST',
    body: JSON.stringify({ inputs }),
  });
}

export function importSubscriptionsCsvApi(csvText: string): Promise<{
  channels: YouTubeSubscriptionChannel[];
}> {
  return authorizedFetch('/api/channels/import-csv', {
    method: 'POST',
    body: JSON.stringify({ csvText }),
  });
}

export function createPlaylistApi(payload: {
  title: string;
  description?: string;
  privacyStatus?: PlaylistPrivacy;
}): Promise<{ playlist: YouTubePlaylistSummary }> {
  return authorizedFetch('/api/playlists', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function fetchPlaylistItems(
  playlistId: string,
  refresh = false
): Promise<{
  items: YouTubeVideoItem[];
}> {
  const qs = refresh ? '?refresh=1' : '';
  return authorizedFetch(`/api/playlists/${encodeURIComponent(playlistId)}/items${qs}`);
}

export function addVideoToPlaylistApi(
  playlistId: string,
  videoId: string,
  meta?: { title?: string; channelTitle?: string; thumbnailUrl?: string }
): Promise<{ playlistItemId: string }> {
  return authorizedFetch(`/api/playlists/${encodeURIComponent(playlistId)}/add-video`, {
    method: 'POST',
    body: JSON.stringify({
      videoId,
      title: meta?.title,
      channelTitle: meta?.channelTitle,
      thumbnailUrl: meta?.thumbnailUrl,
    }),
  });
}

export function exportLocalPlaylistToYouTubeApi(
  playlistId: string
): Promise<{ job: BackgroundJob }> {
  return authorizedFetch(
    `/api/local-playlists/${encodeURIComponent(playlistId)}/export-youtube`,
    { method: 'POST' }
  );
}

export function fetchNotifications(refresh = false): Promise<NotificationsPayload> {
  const qs = refresh ? '?refresh=1' : '';
  return authorizedFetch(`/api/notifications${qs}`);
}

export function triggerDailySync(): Promise<{ job: BackgroundJob }> {
  return authorizedFetch('/api/tasks/sync-daily', { method: 'POST' });
}

export function triggerSyncSelectedDays(payload: {
  dates: string[];
  createEmptyIfNone?: boolean;
}): Promise<{ job: BackgroundJob }> {
  return authorizedFetch('/api/tasks/sync-days', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function triggerMoveVideos(payload: {
  sourcePlaylistId: string;
  targetPlaylistId?: string;
  newTargetPlaylistTitle?: string;
  items: Array<{ playlistItemId: string; videoId: string; title?: string }>;
  deleteEmptySource?: boolean;
}): Promise<{ job: BackgroundJob }> {
  return authorizedFetch('/api/tasks/move-videos', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function triggerRemoveVideos(payload: {
  sourcePlaylistId: string;
  items: Array<{ playlistItemId: string; title?: string }>;
  deleteEmptySource?: boolean;
}): Promise<{ job: BackgroundJob }> {
  return authorizedFetch('/api/tasks/remove-videos', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function triggerDeleteEmptyPlaylists(playlistIds: string[]): Promise<{ job: BackgroundJob }> {
  return authorizedFetch('/api/tasks/delete-empty', {
    method: 'POST',
    body: JSON.stringify({ playlistIds }),
  });
}

export function fetchTasks(): Promise<{ jobs: BackgroundJob[] }> {
  return authorizedFetch('/api/tasks');
}

export function togglePlaylistPinApi(playlistId: string): Promise<{ config: AutomationConfig }> {
  return authorizedFetch(`/api/playlists/${encodeURIComponent(playlistId)}/pin`, { method: 'POST' });
}

export function deleteEntirePlaylistApi(playlistId: string): Promise<{ ok: boolean }> {
  return authorizedFetch(`/api/playlists/${encodeURIComponent(playlistId)}`, { method: 'DELETE' });
}

export function previewYouTubeSyncApi(): Promise<YouTubeSyncPreviewPayload> {
  return authorizedFetch('/api/sync/youtube-preview', { method: 'POST' });
}

export function applyYouTubeSyncApi(pushLocalIds: string[] = []): Promise<YouTubeSyncApplyResult> {
  return authorizedFetch('/api/sync/youtube-apply', {
    method: 'POST',
    body: JSON.stringify({ pushLocalIds }),
  });
}

export function fetchFullStateSnapshotApi(): Promise<{
  config: AutomationConfig;
  playlists: PersistedPlaylistSnapshot[];
  lastYouTubeSyncAt: string | null;
}> {
  return authorizedFetch('/api/sync/snapshot');
}

export function hydrateStateApi(payload: {
  config?: Partial<AutomationConfig>;
  playlists?: PersistedPlaylistSnapshot[];
  lastYouTubeSyncAt?: string | null;
}): Promise<{ ok: boolean }> {
  return authorizedFetch('/api/sync/hydrate', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

