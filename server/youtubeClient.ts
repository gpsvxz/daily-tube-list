import crypto from 'node:crypto';
import type {
  DateFormatOption,
  NotificationsPayload,
  PlaylistPrivacy,
  YouTubeNotificationItem,
  YouTubePlaylistSummary,
  YouTubeSubscriptionChannel,
  YouTubeVideoItem,
} from './types.ts';

const YOUTUBE_API_BASE = 'https://www.googleapis.com/youtube/v3';
const GOOGLE_TOKENINFO_URL = 'https://oauth2.googleapis.com/tokeninfo';
const REQUIRED_YOUTUBE_SCOPE = 'https://www.googleapis.com/auth/youtube';

interface CachedTokenIdentity {
  userId: string;
  email: string;
  expiresAtMs: number;
  cachedAtMs: number;
}

const tokenVerificationCache = new Map<string, CachedTokenIdentity>();

function hashToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

export async function verifyGoogleAccessToken(
  token: string
): Promise<{ userId: string; email: string; expiresAtMs: number }> {
  const tokenKey = hashToken(token);
  const now = Date.now();
  const cached = tokenVerificationCache.get(tokenKey);

  if (cached && cached.expiresAtMs > now + 15_000 && now - cached.cachedAtMs < 120_000) {
    return {
      userId: cached.userId,
      email: cached.email,
      expiresAtMs: cached.expiresAtMs,
    };
  }

  let res: Response;
  try {
    res = await fetch(`${GOOGLE_TOKENINFO_URL}?access_token=${encodeURIComponent(token)}`, {
      signal: AbortSignal.timeout(12_000),
    });
  } catch {
    await new Promise((resolve) => setTimeout(resolve, 400));
    res = await fetch(`${GOOGLE_TOKENINFO_URL}?access_token=${encodeURIComponent(token)}`, {
      signal: AbortSignal.timeout(12_000),
    });
  }
  if (!res.ok) {
    tokenVerificationCache.delete(tokenKey);
    throw new Error('Invalid or expired Google OAuth2 access token. Please sign in again.');
  }

  const rawText = await res.text();
  let info: {
    sub?: string;
    email?: string;
    scope?: string;
    expires_in?: string | number;
    error_description?: string;
  };
  try {
    info = JSON.parse(rawText) as typeof info;
  } catch {
    throw new Error(`Google token verification returned a non-JSON response (${res.status}).`);
  }

  if (!info.sub) {
    throw new Error('Google token verification did not return a valid user subject.');
  }

  const scopes = (info.scope || '').split(/\s+/);
  if (!scopes.includes(REQUIRED_YOUTUBE_SCOPE)) {
    throw new Error('Missing required YouTube account access permission. Please re-authorize.');
  }

  const expiresInSec = Number(info.expires_in || 3600);
  const expiresAtMs = now + Math.max(60, expiresInSec) * 1000;

  const entry: CachedTokenIdentity = {
    userId: info.sub,
    email: info.email || 'Connected YouTube Account',
    expiresAtMs,
    cachedAtMs: now,
  };
  tokenVerificationCache.set(tokenKey, entry);

  // Prune stale cache entries periodically
  if (tokenVerificationCache.size > 200) {
    for (const [key, value] of tokenVerificationCache.entries()) {
      if (value.expiresAtMs <= now) {
        tokenVerificationCache.delete(key);
      }
    }
  }

  return {
    userId: entry.userId,
    email: entry.email,
    expiresAtMs: entry.expiresAtMs,
  };
}

type QuotaRecorder = (tokenHash: string, units: number, isWrite: boolean, exhausted?: boolean) => void;
let quotaRecorder: QuotaRecorder | null = null;
const tokenToUserIdMap = new Map<string, string>();

export function registerQuotaRecorder(recorder: QuotaRecorder): void {
  quotaRecorder = recorder;
}

export function associateTokenUser(token: string, userId: string): void {
  tokenToUserIdMap.set(hashToken(token), userId);
}

export function getUserIdForToken(token: string): string | undefined {
  return tokenToUserIdMap.get(hashToken(token));
}

export function clearCachedToken(token: string): void {
  const hashed = hashToken(token);
  tokenVerificationCache.delete(hashed);
  tokenToUserIdMap.delete(hashed);
}

function stripHtmlTags(input: string): string {
  return input.replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim();
}

async function youtubeFetch<T>(
  path: string,
  token: string,
  init: RequestInit = {}
): Promise<T> {
  const method = (init.method || 'GET').toUpperCase();
  const isWrite = method !== 'GET';
  const estimatedUnits = isWrite ? 50 : 1;
  const userId = tokenToUserIdMap.get(hashToken(token));
  const maxAttempts = isWrite ? 1 : 3;

  let res!: Response;
  let lastFetchError: unknown = null;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      res = await fetch(`${YOUTUBE_API_BASE}${path}`, {
        ...init,
        signal: init.signal || AbortSignal.timeout(20_000),
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
          ...(init.headers || {}),
        },
      });

      if (!isWrite && (res.status === 429 || res.status >= 500) && attempt < maxAttempts) {
        await new Promise((resolve) => setTimeout(resolve, 450 * attempt));
        continue;
      }
      break;
    } catch (err) {
      lastFetchError = err;
      if (attempt < maxAttempts) {
        await new Promise((resolve) => setTimeout(resolve, 450 * attempt));
        continue;
      }
      const code = (err as { cause?: { code?: string }; code?: string })?.cause?.code || (err as { code?: string })?.code;
      const name = err instanceof Error ? err.name : '';
      if (name === 'TimeoutError' || name === 'AbortError' || code === 'ETIMEDOUT') {
        throw new Error('Request timed out while waiting for YouTube (ETIMEDOUT).');
      }
      throw err instanceof Error ? err : new Error(String(lastFetchError || 'YouTube network error.'));
    }
  }

  if (!res.ok) {
    let message = `YouTube API error (${res.status})`;
    let reason = '';
    try {
      const errBody = (await res.json()) as {
        error?: { message?: string; errors?: Array<{ reason?: string; message?: string }> };
      };
      const rawApiMsg = errBody.error?.message;
      const apiMsg = rawApiMsg ? stripHtmlTags(rawApiMsg) : '';
      reason = errBody.error?.errors?.[0]?.reason || '';
      if (apiMsg) {
        message = reason ? `${apiMsg} (${reason})` : apiMsg;
      }
    } catch {
      // Ignore JSON parse errors on error responses
    }
    if (quotaRecorder && userId) {
      const exhausted =
        reason.toLowerCase().includes('quotaexceeded') ||
        reason.toLowerCase().includes('dailylimitexceeded') ||
        message.toLowerCase().includes('quotaexceeded');
      quotaRecorder(userId, exhausted ? 0 : estimatedUnits, isWrite, exhausted);
    }
    const err = new Error(message) as Error & { status?: number };
    err.status = res.status;
    throw err;
  }

  if (quotaRecorder && userId) {
    quotaRecorder(userId, estimatedUnits, isWrite, false);
  }

  if (res.status === 204) {
    return {} as T;
  }

  const rawText = await res.text();
  if (!rawText.trim()) {
    return {} as T;
  }

  try {
    return JSON.parse(rawText) as T;
  } catch {
    throw new Error(`YouTube API returned an unexpected non-JSON response (${res.status}).`);
  }
}

export function formatDateForTimezone(
  date: Date,
  timezone: string,
  format: DateFormatOption
): string {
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

  if (format === 'YYYY-MM-DD') {
    return `${year}-${month}-${day}`;
  }
  if (format === 'YYYY/MM/DD') {
    return `${year}/${month}/${day}`;
  }
  if (format === 'DD-MM-YYYY') {
    return `${day}-${month}-${year}`;
  }

  return new Intl.DateTimeFormat('en-US', {
    timeZone: validTz,
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  }).format(date);
}

export function getCurrentTimeHHMM(date: Date, timezone: string): string {
  let validTz = timezone;
  try {
    Intl.DateTimeFormat('en-US', { timeZone: validTz }).format(date);
  } catch {
    validTz = 'UTC';
  }

  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: validTz,
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(date);

  const hour = parts.find((p) => p.type === 'hour')?.value || '00';
  const minute = parts.find((p) => p.type === 'minute')?.value || '00';
  return `${hour}:${minute}`;
}

export function formatYYYYMMDD(dateStr: string, format: DateFormatOption): string {
  const [year, month, day] = dateStr.split('-');
  if (!year || !month || !day) return dateStr;

  if (format === 'YYYY-MM-DD') {
    return `${year}-${month}-${day}`;
  }
  if (format === 'YYYY/MM/DD') {
    return `${year}/${month}/${day}`;
  }
  if (format === 'DD-MM-YYYY') {
    return `${day}-${month}-${year}`;
  }

  const utcMidday = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day), 12, 0, 0));
  return new Intl.DateTimeFormat('en-US', {
    timeZone: 'UTC',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  }).format(utcMidday);
}

export function renderPlaylistTitleForDateString(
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

export function renderDailyPlaylistTitle(
  template: string,
  dateFormat: DateFormatOption,
  timezone: string,
  date = new Date()
): string {
  const formattedDate = formatDateForTimezone(date, timezone, dateFormat);
  const cleanTemplate = template.trim() || 'Daily Feed · {{date}}';
  if (cleanTemplate.includes('{{date}}')) {
    return cleanTemplate.replaceAll('{{date}}', formattedDate).slice(0, 150);
  }
  return `${cleanTemplate} · ${formattedDate}`.slice(0, 150);
}

export async function runWithConcurrency<T, R>(
  items: T[],
  limit: number,
  worker: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let nextIndex = 0;

  async function next(): Promise<void> {
    while (nextIndex < items.length) {
      const current = nextIndex;
      nextIndex += 1;
      results[current] = await worker(items[current], current);
    }
  }

  const workerCount = Math.min(Math.max(1, limit), Math.max(1, items.length));
  await Promise.all(Array.from({ length: workerCount }, () => next()));
  return results;
}

export async function listMyPlaylists(token: string): Promise<YouTubePlaylistSummary[]> {
  const playlists: YouTubePlaylistSummary[] = [];
  let pageToken = '';

  do {
    const query = new URLSearchParams({
      part: 'snippet,contentDetails,status',
      mine: 'true',
      maxResults: '50',
    });
    if (pageToken) query.set('pageToken', pageToken);

    const data = await youtubeFetch<{
      nextPageToken?: string;
      items?: Array<{
        id: string;
        snippet?: {
          title?: string;
          description?: string;
          publishedAt?: string;
          thumbnails?: {
            medium?: { url?: string };
            default?: { url?: string };
          };
        };
        contentDetails?: { itemCount?: number };
        status?: { privacyStatus?: string };
      }>;
    }>(`/playlists?${query.toString()}`, token);

    for (const item of data.items || []) {
      const description = item.snippet?.description || '';
      playlists.push({
        id: item.id,
        title: item.snippet?.title || 'Untitled Playlist',
        description,
        itemCount: item.contentDetails?.itemCount ?? 0,
        privacyStatus: item.status?.privacyStatus || 'private',
        publishedAt: item.snippet?.publishedAt || '',
        thumbnailUrl:
          item.snippet?.thumbnails?.medium?.url || item.snippet?.thumbnails?.default?.url || '',
        isDailyGenerated: description.includes('[QueueDay]'),
      });
    }

    pageToken = data.nextPageToken || '';
  } while (pageToken);

  return playlists;
}

export async function createPlaylist(
  token: string,
  title: string,
  description: string,
  privacyStatus: PlaylistPrivacy
): Promise<YouTubePlaylistSummary> {
  const data = await youtubeFetch<{
    id: string;
    snippet?: { title?: string; description?: string; publishedAt?: string };
    contentDetails?: { itemCount?: number };
    status?: { privacyStatus?: string };
  }>('/playlists?part=snippet,status,contentDetails', token, {
    method: 'POST',
    body: JSON.stringify({
      snippet: {
        title: title.slice(0, 150),
        description,
      },
      status: {
        privacyStatus,
      },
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
  };
}

export async function deletePlaylistById(token: string, playlistId: string): Promise<void> {
  await youtubeFetch(`/playlists?id=${encodeURIComponent(playlistId)}`, token, {
    method: 'DELETE',
  });
}

export async function listPlaylistItems(
  token: string,
  playlistId: string,
  maxPages?: number
): Promise<YouTubeVideoItem[]> {
  const items: YouTubeVideoItem[] = [];
  let pageToken = '';
  let page = 0;

  do {
    const query = new URLSearchParams({
      part: 'snippet,contentDetails',
      playlistId,
      maxResults: '50',
    });
    if (pageToken) query.set('pageToken', pageToken);

    let data: {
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
        contentDetails?: {
          videoId?: string;
          videoPublishedAt?: string;
        };
      }>;
    };
    try {
      data = await youtubeFetch(`/playlistItems?${query.toString()}`, token);
    } catch (fetchErr) {
      // Retry once on transient network/timeout failure
      await new Promise((resolve) => setTimeout(resolve, 350));
      data = await youtubeFetch(`/playlistItems?${query.toString()}`, token);
    }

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

export async function insertVideoIntoPlaylist(
  token: string,
  playlistId: string,
  videoId: string
): Promise<string> {
  const data = await youtubeFetch<{ id: string }>('/playlistItems?part=snippet', token, {
    method: 'POST',
    body: JSON.stringify({
      snippet: {
        playlistId,
        resourceId: {
          kind: 'youtube#video',
          videoId,
        },
      },
    }),
  });
  return data.id;
}

export async function deletePlaylistItemById(
  token: string,
  playlistItemId: string
): Promise<void> {
  await youtubeFetch(`/playlistItems?id=${encodeURIComponent(playlistItemId)}`, token, {
    method: 'DELETE',
  });
}

export async function listAllSubscriptions(
  token: string
): Promise<YouTubeSubscriptionChannel[]> {
  const channels: YouTubeSubscriptionChannel[] = [];
  let pageToken = '';

  do {
    const query = new URLSearchParams({
      part: 'snippet',
      mine: 'true',
      maxResults: '50',
      order: 'alphabetical',
    });
    if (pageToken) query.set('pageToken', pageToken);

    const data = await youtubeFetch<{
      nextPageToken?: string;
      items?: Array<{
        snippet?: {
          title?: string;
          description?: string;
          resourceId?: { channelId?: string };
          thumbnails?: {
            medium?: { url?: string };
            default?: { url?: string };
          };
        };
      }>;
    }>(`/subscriptions?${query.toString()}`, token);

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

  return channels;
}

function decodeXmlEntities(text: string): string {
  return text
    .replaceAll('&amp;', '&')
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&quot;', '"')
    .replaceAll('&#39;', "'")
    .replaceAll('&#x27;', "'")
    .replaceAll('&apos;', "'");
}

function extractXmlTag(block: string, tagName: string): string {
  const escapedTag = tagName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = block.match(new RegExp(`<${escapedTag}[^>]*>([\\s\\S]*?)</${escapedTag}>`, 'i'));
  return match ? decodeXmlEntities(match[1].trim()) : '';
}

async function fetchChannelUploadsViaRss(channel: YouTubeSubscriptionChannel): Promise<{
  entries: Array<{ videoId: string; title: string; channelTitle: string; publishedAt: string }>;
  oldestPublishedMs: number | null;
} | null> {
  if (!channel.channelId.startsWith('UC')) {
    return null;
  }

  try {
    const res = await fetch(
      `https://www.youtube.com/feeds/videos.xml?channel_id=${encodeURIComponent(channel.channelId)}`,
      {
        signal: AbortSignal.timeout(3500),
        headers: {
          Accept: 'application/atom+xml, application/xml, text/xml',
        },
      }
    );

    if (!res.ok) {
      return null;
    }

    const xml = await res.text();
    if (!xml.includes('<feed')) {
      return null;
    }

    const parts = xml.split('<entry>');
    const entries: Array<{
      videoId: string;
      title: string;
      channelTitle: string;
      publishedAt: string;
    }> = [];
    let oldestPublishedMs: number | null = null;

    for (let i = 1; i < parts.length; i += 1) {
      const entryXml = parts[i].split('</entry>')[0] || '';
      const videoId = extractXmlTag(entryXml, 'yt:videoId');
      const publishedAt = extractXmlTag(entryXml, 'published');
      if (!videoId || !publishedAt) continue;

      const pubMs = Date.parse(publishedAt);
      if (!Number.isNaN(pubMs)) {
        if (oldestPublishedMs === null || pubMs < oldestPublishedMs) {
          oldestPublishedMs = pubMs;
        }
      }

      const title = extractXmlTag(entryXml, 'title') || 'Untitled Video';
      const authorBlock = entryXml.match(/<author>([\s\S]*?)<\/author>/i)?.[1] || '';
      const authorName = extractXmlTag(authorBlock, 'name') || channel.title;

      entries.push({
        videoId,
        title,
        channelTitle: authorName,
        publishedAt,
      });
    }

    return { entries, oldestPublishedMs };
  } catch {
    return null;
  }
}

export async function fetchRecentUploadsForChannel(
  token: string,
  channel: YouTubeSubscriptionChannel,
  cutoffIso: string,
  maxResults = 10,
  options?: { rssOnly?: boolean; maxPages?: number }
): Promise<Array<{ videoId: string; title: string; channelTitle: string; publishedAt: string }>> {
  const cutoffMs = Date.parse(cutoffIso);

  // Use YouTube's free public Atom RSS feed first (0 API quota cost, up to 15 newest uploads).
  const rss = await fetchChannelUploadsViaRss(channel);
  if (rss) {
    const rssCoversCutoff =
      rss.entries.length < 15 ||
      (rss.oldestPublishedMs !== null && !Number.isNaN(cutoffMs) && rss.oldestPublishedMs <= cutoffMs);

    if (rssCoversCutoff || options?.rssOnly) {
      return rss.entries
        .filter((item) => {
          const pubMs = Date.parse(item.publishedAt);
          return !Number.isNaN(pubMs) && pubMs >= cutoffMs;
        })
        .slice(0, maxResults);
    }
  } else if (options?.rssOnly) {
    return [];
  }

  // Fallback to YouTube Data API v3 only when RSS failed or older history beyond 15 videos is needed.
  let uploadsPlaylistId = channel.channelId.startsWith('UC')
    ? `UU${channel.channelId.slice(2)}`
    : '';

  if (!uploadsPlaylistId) {
    const channelRes = await youtubeFetch<{
      items?: Array<{ contentDetails?: { relatedPlaylists?: { uploads?: string } } }>;
    }>(`/channels?part=contentDetails&id=${encodeURIComponent(channel.channelId)}`, token);
    uploadsPlaylistId = channelRes.items?.[0]?.contentDetails?.relatedPlaylists?.uploads || '';
  }

  if (!uploadsPlaylistId) return [];

  const maxPages = Math.max(1, options?.maxPages ?? 1);
  const matches: Array<{
    videoId: string;
    title: string;
    channelTitle: string;
    publishedAt: string;
  }> = [];
  let pageToken = '';
  let page = 0;

  try {
    do {
      const query = new URLSearchParams({
        part: 'snippet,contentDetails',
        playlistId: uploadsPlaylistId,
        maxResults: String(Math.min(50, Math.max(1, maxResults))),
      });
      if (pageToken) query.set('pageToken', pageToken);

      const data = await youtubeFetch<{
        nextPageToken?: string;
        items?: Array<{
          snippet?: { title?: string; publishedAt?: string; channelTitle?: string };
          contentDetails?: { videoId?: string; videoPublishedAt?: string };
        }>;
      }>(`/playlistItems?${query.toString()}`, token);

      let reachedOlderThanCutoff = false;
      for (const item of data.items || []) {
        const videoId = item.contentDetails?.videoId;
        const publishedAt = item.contentDetails?.videoPublishedAt || item.snippet?.publishedAt || '';
        if (!videoId || !publishedAt) continue;

        const pubMs = Date.parse(publishedAt);
        if (!Number.isNaN(pubMs)) {
          if (pubMs >= cutoffMs) {
            matches.push({
              videoId,
              title: item.snippet?.title || 'Untitled Video',
              channelTitle: item.snippet?.channelTitle || channel.title,
              publishedAt,
            });
          } else {
            reachedOlderThanCutoff = true;
          }
        }
      }

      if (reachedOlderThanCutoff || matches.length >= maxResults) {
        break;
      }

      pageToken = data.nextPageToken || '';
      page += 1;
    } while (pageToken && page < maxPages);

    return matches.slice(0, maxResults);
  } catch (err) {
    // Some channels have empty or restricted uploads playlists (404 playlistNotFound)
    const status = (err as { status?: number }).status;
    if (status === 404) {
      return [];
    }
    throw err;
  }
}

export function parseIsoDurationToSeconds(iso: string): number {
  const match = /^P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/i.exec(iso.trim());
  if (!match) return 0;
  const days = Number(match[1] || 0);
  const hours = Number(match[2] || 0);
  const minutes = Number(match[3] || 0);
  const seconds = Number(match[4] || 0);
  return days * 86400 + hours * 3600 + minutes * 60 + seconds;
}

export async function fetchVideoDetailsBatch(
  token: string,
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
    const query = new URLSearchParams({
      part: 'snippet,contentDetails',
      id: chunk.join(','),
      maxResults: '50',
    });
    const data = await youtubeFetch<{
      items?: Array<{
        id?: string;
        snippet?: { liveBroadcastContent?: string };
        contentDetails?: { duration?: string };
      }>;
    }>(`/videos?${query.toString()}`, token);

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

export async function buildPlaylistMembershipMap(
  token: string,
  playlists: YouTubePlaylistSummary[]
): Promise<Map<string, Array<{ id: string; title: string }>>> {
  const nonEmpty = playlists.filter((p) => p.itemCount > 0);
  const membership = new Map<string, Array<{ id: string; title: string }>>();

  await runWithConcurrency(nonEmpty, 6, async (pl) => {
    try {
      const items = await listPlaylistItems(token, pl.id);
      const seenInThisPlaylist = new Set<string>();
      for (const item of items) {
        if (seenInThisPlaylist.has(item.videoId)) continue;
        seenInThisPlaylist.add(item.videoId);
        const list = membership.get(item.videoId) || [];
        list.push({ id: pl.id, title: pl.title });
        membership.set(item.videoId, list);
      }
    } catch {
      // Skip playlists that fail individually
    }
  });

  return membership;
}

function isQuotaOrAuthError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  const status = (err as { status?: number }).status;
  const lower = err.message.toLowerCase();
  return (
    status === 401 ||
    lower.includes('quotaexceeded') ||
    lower.includes('dailylimitexceeded') ||
    lower.includes('invalid or expired google oauth2')
  );
}

interface CommentThreadApiRow {
  id: string;
  snippet?: {
    videoId?: string;
    totalReplyCount?: number;
    topLevelComment?: {
      id?: string;
      snippet?: {
        textOriginal?: string;
        textDisplay?: string;
        authorDisplayName?: string;
        authorChannelId?: { value?: string };
        likeCount?: number;
        publishedAt?: string;
      };
    };
  };
  replies?: {
    comments?: Array<{
      id?: string;
      snippet?: {
        textOriginal?: string;
        textDisplay?: string;
        authorDisplayName?: string;
        authorChannelId?: { value?: string };
        likeCount?: number;
        publishedAt?: string;
      };
    }>;
  };
}

export async function resolveYouTubeChannelFromInput(
  rawInput: string
): Promise<YouTubeSubscriptionChannel | null> {
  const input = rawInput.trim();
  if (!input) return null;

  // 1. Direct channel ID (UC...)
  const ucDirectMatch = input.match(/(UC[A-Za-z0-9_-]{20,24})/);
  if (ucDirectMatch && !input.includes('/@')) {
    const channelId = ucDirectMatch[1];
    try {
      const rssRes = await fetch(
        `https://www.youtube.com/feeds/videos.xml?channel_id=${encodeURIComponent(channelId)}`,
        { signal: AbortSignal.timeout(4500) }
      );
      if (rssRes.ok) {
        const xml = await rssRes.text();
        const header = xml.split('<entry>')[0] || xml;
        const title = extractXmlTag(header, 'title') || channelId;
        return {
          channelId,
          title,
          description: '',
          thumbnailUrl: '',
        };
      }
    } catch {
      // Fall back to returning basic entry with channelId
    }
    return { channelId, title: channelId, description: '', thumbnailUrl: '' };
  }

  // 2. Public YouTube channel URL or @handle (0 API quota!)
  let targetUrl: URL | null = null;
  if (input.startsWith('@')) {
    targetUrl = new URL(`https://www.youtube.com/${input.split(/\s+/)[0]}`);
  } else {
    try {
      const parsed = new URL(input.startsWith('http') ? input : `https://${input}`);
      const host = parsed.hostname.toLowerCase();
      if (host === 'youtube.com' || host === 'www.youtube.com' || host === 'm.youtube.com') {
        targetUrl = parsed;
      }
    } catch {
      return null;
    }
  }

  if (!targetUrl) return null;

  try {
    const res = await fetch(targetUrl.toString(), {
      signal: AbortSignal.timeout(6000),
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; QueueDay/1.0)',
        'Accept-Language': 'en-US,en;q=0.9',
      },
    });
    if (!res.ok) return null;
    const html = await res.text();

    const metaChannelId =
      html.match(/<meta\s+itemprop="channelId"\s+content="(UC[A-Za-z0-9_-]{20,24})"/i)?.[1] ||
      html.match(/<link\s+rel="canonical"\s+href="https:\/\/www\.youtube\.com\/channel\/(UC[A-Za-z0-9_-]{20,24})"/i)?.[1] ||
      html.match(/"externalId":"(UC[A-Za-z0-9_-]{20,24})"/)?.[1] ||
      html.match(/"channelId":"(UC[A-Za-z0-9_-]{20,24})"/)?.[1];

    if (!metaChannelId) return null;

    const rawTitle =
      html.match(/<meta\s+property="og:title"\s+content="([^"]+)"/i)?.[1] ||
      html.match(/<title>([^<]+)<\/title>/i)?.[1] ||
      metaChannelId;
    const cleanTitle = decodeXmlEntities(rawTitle.replace(/\s*-\s*YouTube$/i, '').trim());
    const ogImage =
      html.match(/<meta\s+property="og:image"\s+content="([^"]+)"/i)?.[1] || '';

    return {
      channelId: metaChannelId,
      title: cleanTitle || metaChannelId,
      description: '',
      thumbnailUrl: decodeXmlEntities(ogImage),
    };
  } catch {
    return null;
  }
}

export function parseSubscriptionsCsv(csvText: string): YouTubeSubscriptionChannel[] {
  const lines = csvText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const channels: YouTubeSubscriptionChannel[] = [];
  const seen = new Set<string>();

  for (const line of lines) {
    if (line.toLowerCase().startsWith('channel id,')) continue;

    // Handle CSV quoting cleanly
    const cols: string[] = [];
    let current = '';
    let inQuotes = false;
    for (let i = 0; i < line.length; i += 1) {
      const ch = line[i];
      if (ch === '"') {
        inQuotes = !inQuotes;
      } else if (ch === ',' && !inQuotes) {
        cols.push(current.trim());
        current = '';
      } else {
        current += ch;
      }
    }
    cols.push(current.trim());

    const rawId = cols[0] || '';
    const match = rawId.match(/UC[A-Za-z0-9_-]{20,24}/);
    const channelId = match?.[0] || '';
    if (!channelId || seen.has(channelId)) continue;
    seen.add(channelId);

    const title = cols[2] || cols[1] || channelId;
    channels.push({
      channelId,
      title: title.slice(0, 120),
      description: '',
      thumbnailUrl: '',
    });
  }

  return channels;
}

export async function fetchYouTubeNotifications(
  token: string,
  targetChannelsForLiveScan?: YouTubeSubscriptionChannel[],
  options?: { fallbackToRssOnQuota?: boolean }
): Promise<NotificationsPayload> {
  const notifications: YouTubeNotificationItem[] = [];
  const seenCommentIds = new Set<string>();
  let channelId: string | null = null;
  let commentsNote: string | undefined;
  let myCommentsNote: string | undefined;
  let quotaNote: string | undefined;
  let quotaHit = false;

  const handleApiErr = (err: unknown): void => {
    if (isQuotaOrAuthError(err)) {
      const lower = err instanceof Error ? err.message.toLowerCase() : '';
      if (lower.includes('quotaexceeded') || lower.includes('dailylimitexceeded')) {
        if (options?.fallbackToRssOnQuota) {
          quotaHit = true;
          quotaNote =
            'YouTube Data API daily quota is currently exhausted (resets at midnight Pacific Time). Comment likes, channel comments, live streams, and liked videos will resume after reset; Local Queue daily sync continues working without limits via RSS.';
          return;
        }
      }
      throw err;
    }
  };

  // 1. Identify user's own YouTube channel
  try {
    const myChannels = await youtubeFetch<{
      items?: Array<{ id: string; snippet?: { title?: string } }>;
    }>('/channels?part=id,snippet&mine=true', token);
    channelId = myChannels.items?.[0]?.id || null;
  } catch (err) {
    handleApiErr(err);
    channelId = null;
  }

  // 2. Fetch user's Liked videos (also used to locate comments authored by user on recent videos)
  const videoTitleLookup = new Map<string, string>();
  const videoThumbLookup = new Map<string, string>();
  const candidateVideoIdsForMyComments: string[] = [];

  if (!quotaHit) {
    try {
      const likedData = await youtubeFetch<{
        items?: Array<{
          id: string;
          snippet?: {
            title?: string;
            channelTitle?: string;
            publishedAt?: string;
            thumbnails?: { medium?: { url?: string }; default?: { url?: string } };
          };
          statistics?: { likeCount?: string };
        }>;
      }>('/videos?part=snippet,statistics&myRating=like&maxResults=20', token);

      for (const vid of likedData.items || []) {
        const title = vid.snippet?.title || 'Liked Video';
        const thumb =
          vid.snippet?.thumbnails?.medium?.url || vid.snippet?.thumbnails?.default?.url;
        videoTitleLookup.set(vid.id, title);
        if (thumb) videoThumbLookup.set(vid.id, thumb);
        if (candidateVideoIdsForMyComments.length < 8) {
          candidateVideoIdsForMyComments.push(vid.id);
        }

        notifications.push({
          id: `like-${vid.id}`,
          category: 'likes',
          title,
          subtitle: `Liked video from ${vid.snippet?.channelTitle || 'YouTube'}`,
          timestamp: vid.snippet?.publishedAt || new Date().toISOString(),
          videoId: vid.id,
          channelTitle: vid.snippet?.channelTitle,
          thumbnailUrl: thumb,
          likeCount: vid.statistics?.likeCount ? Number(vid.statistics.likeCount) : undefined,
        });
      }
    } catch (err) {
      handleApiErr(err);
    }
  }

  // Also gather up to 4 recent videos from the user's playlists (e.g. Watched Archive / Daily Feed)
  if (!quotaHit && channelId && candidateVideoIdsForMyComments.length < 10) {
    try {
      const myPlaylists = await listMyPlaylists(token);
      const topPlaylists = myPlaylists.filter((p) => p.itemCount > 0).slice(0, 2);
      for (const pl of topPlaylists) {
        const items = await listPlaylistItems(token, pl.id, 1);
        for (const item of items.slice(0, 5)) {
          if (!videoTitleLookup.has(item.videoId)) {
            videoTitleLookup.set(item.videoId, item.title);
          }
          if (item.thumbnailUrl && !videoThumbLookup.has(item.videoId)) {
            videoThumbLookup.set(item.videoId, item.thumbnailUrl);
          }
          if (
            !candidateVideoIdsForMyComments.includes(item.videoId) &&
            candidateVideoIdsForMyComments.length < 10
          ) {
            candidateVideoIdsForMyComments.push(item.videoId);
          }
        }
      }
    } catch (err) {
      handleApiErr(err);
    }
  }

  // 3. Fetch comments on user's channel AND track likes on comments posted by user
  if (!quotaHit && channelId) {
    try {
      const commentData = await youtubeFetch<{ items?: CommentThreadApiRow[] }>(
        `/commentThreads?part=snippet,replies&allThreadsRelatedToChannelId=${encodeURIComponent(
          channelId
        )}&maxResults=25&order=time`,
        token
      );

      for (const thread of commentData.items || []) {
        const topComment = thread.snippet?.topLevelComment;
        const top = topComment?.snippet;
        const videoId = thread.snippet?.videoId;
        if (top) {
          const commentId = topComment?.id || thread.id;
          const text = stripHtmlTags(top.textOriginal || top.textDisplay || '');
          const isMine = top.authorChannelId?.value === channelId;

          if (isMine && !seenCommentIds.has(commentId)) {
            seenCommentIds.add(commentId);
            notifications.push({
              id: `mycomment-${commentId}`,
              category: 'comment_likes',
              title: `${top.likeCount ?? 0} ${(top.likeCount ?? 0) === 1 ? 'like' : 'likes'} on your comment`,
              subtitle: text.slice(0, 200) || 'Your comment on YouTube',
              timestamp: top.publishedAt || new Date().toISOString(),
              videoId,
              videoTitle: videoId ? videoTitleLookup.get(videoId) : undefined,
              thumbnailUrl: videoId ? videoThumbLookup.get(videoId) : undefined,
              channelTitle: top.authorDisplayName || 'You',
              likeCount: top.likeCount ?? 0,
              replyCount: thread.snippet?.totalReplyCount ?? 0,
            });
          } else if (!isMine) {
            notifications.push({
              id: `comment-${thread.id}`,
              category: 'comments',
              title: `${top.authorDisplayName || 'Viewer'} commented`,
              subtitle: text.slice(0, 180) || 'Comment on your channel video',
              timestamp: top.publishedAt || new Date().toISOString(),
              videoId,
              channelTitle: top.authorDisplayName,
              likeCount: top.likeCount ?? 0,
              replyCount: thread.snippet?.totalReplyCount ?? 0,
            });
          }
        }

        for (const reply of thread.replies?.comments || []) {
          const rSnippet = reply.snippet;
          if (!rSnippet || rSnippet.authorChannelId?.value !== channelId) continue;
          const replyId = reply.id || `${thread.id}-${rSnippet.publishedAt || ''}`;
          if (seenCommentIds.has(replyId)) continue;
          seenCommentIds.add(replyId);
          const text = stripHtmlTags(rSnippet.textOriginal || rSnippet.textDisplay || '');
          notifications.push({
            id: `myreply-${replyId}`,
            category: 'comment_likes',
            title: `${rSnippet.likeCount ?? 0} ${(rSnippet.likeCount ?? 0) === 1 ? 'like' : 'likes'} on your reply`,
            subtitle: text.slice(0, 200) || 'Your reply on YouTube',
            timestamp: rSnippet.publishedAt || new Date().toISOString(),
            videoId,
            videoTitle: videoId ? videoTitleLookup.get(videoId) : undefined,
            thumbnailUrl: videoId ? videoThumbLookup.get(videoId) : undefined,
            channelTitle: rSnippet.authorDisplayName || 'You',
            likeCount: rSnippet.likeCount ?? 0,
            replyCount: 0,
          });
        }
      }
    } catch (err) {
      handleApiErr(err);
      if (!quotaHit) {
        commentsNote =
          err instanceof Error
            ? `Could not load channel comments (${err.message}).`
            : 'Channel comments are unavailable for this account.';
      }
    }

    // Check user's recent liked/playlist videos for comments posted by the user and their like counts
    if (!quotaHit && candidateVideoIdsForMyComments.length > 0) {
      let fatalScanErr: unknown = null;
      await runWithConcurrency(candidateVideoIdsForMyComments, 5, async (vidId) => {
        if (fatalScanErr) return;
        try {
          const data = await youtubeFetch<{ items?: CommentThreadApiRow[] }>(
            `/commentThreads?part=snippet,replies&videoId=${encodeURIComponent(
              vidId
            )}&maxResults=50&order=relevance`,
            token
          );

          for (const thread of data.items || []) {
            const topComment = thread.snippet?.topLevelComment;
            const top = topComment?.snippet;
            if (top && top.authorChannelId?.value === channelId) {
              const commentId = topComment?.id || thread.id;
              if (!seenCommentIds.has(commentId)) {
                seenCommentIds.add(commentId);
                const text = stripHtmlTags(top.textOriginal || top.textDisplay || '');
                notifications.push({
                  id: `mycomment-${commentId}`,
                  category: 'comment_likes',
                  title: `${top.likeCount ?? 0} ${(top.likeCount ?? 0) === 1 ? 'like' : 'likes'} on your comment`,
                  subtitle: text.slice(0, 200) || 'Your comment',
                  timestamp: top.publishedAt || new Date().toISOString(),
                  videoId: vidId,
                  videoTitle: videoTitleLookup.get(vidId),
                  thumbnailUrl: videoThumbLookup.get(vidId),
                  channelTitle: top.authorDisplayName || 'You',
                  likeCount: top.likeCount ?? 0,
                  replyCount: thread.snippet?.totalReplyCount ?? 0,
                });
              }
            }

            for (const reply of thread.replies?.comments || []) {
              const rSnippet = reply.snippet;
              if (!rSnippet || rSnippet.authorChannelId?.value !== channelId) continue;
              const replyId = reply.id || `${thread.id}-${rSnippet.publishedAt || ''}`;
              if (seenCommentIds.has(replyId)) continue;
              seenCommentIds.add(replyId);
              const text = stripHtmlTags(rSnippet.textOriginal || rSnippet.textDisplay || '');
              notifications.push({
                id: `myreply-${replyId}`,
                category: 'comment_likes',
                title: `${rSnippet.likeCount ?? 0} ${(rSnippet.likeCount ?? 0) === 1 ? 'like' : 'likes'} on your reply`,
                subtitle: text.slice(0, 200) || 'Your reply',
                timestamp: rSnippet.publishedAt || new Date().toISOString(),
                videoId: vidId,
                videoTitle: videoTitleLookup.get(vidId),
                thumbnailUrl: videoThumbLookup.get(vidId),
                channelTitle: rSnippet.authorDisplayName || 'You',
                likeCount: rSnippet.likeCount ?? 0,
                replyCount: 0,
              });
            }
          }
        } catch (err) {
          if (isQuotaOrAuthError(err)) {
            fatalScanErr = err;
          }
        }
      });

      if (fatalScanErr) handleApiErr(fatalScanErr);
    }

    myCommentsNote =
      'YouTube Data API v3 has no global "all comments I posted" search endpoint, so QueueDay checks likes on comments you posted across your channel and your recent liked/playlist videos.';
  } else if (!quotaHit) {
    commentsNote =
      'No personal YouTube channel found on this Google account for channel comments.';
    myCommentsNote =
      'Create a YouTube channel on this Google account to match comments you posted and their like counts.';
  }

  // 4. Scan selected bell/subscribed channels via fast free RSS for active Live streams and Premieres
  const channelsToScan = (targetChannelsForLiveScan || []).slice(0, 40);
  if (channelsToScan.length > 0) {
    try {
      const cutoffIso = new Date(Date.now() - 7 * 86_400_000).toISOString();
      const rssScanPromise = runWithConcurrency(channelsToScan, 10, async (ch) => {
        try {
          return await fetchRecentUploadsForChannel(token, ch, cutoffIso, 4, { rssOnly: true });
        } catch {
          return [];
        }
      });

      const perChannel = await Promise.race([
        rssScanPromise,
        new Promise<Array<Array<{ videoId: string; title: string; channelTitle: string; publishedAt: string }>>>(
          (resolve) => setTimeout(() => resolve([]), 6000)
        ),
      ]);

      const rssVideos = perChannel.flat();
      const recentIds = [...new Set(rssVideos.map((v) => v.videoId))];

      if (!quotaHit && recentIds.length > 0) {
        for (let i = 0; i < recentIds.length; i += 50) {
          const batch = recentIds.slice(i, i + 50);
          if (batch.length === 0) continue;

          const details = await youtubeFetch<{
            items?: Array<{
              id: string;
              snippet?: {
                title?: string;
                channelTitle?: string;
                publishedAt?: string;
                liveBroadcastContent?: string;
                thumbnails?: { medium?: { url?: string }; default?: { url?: string } };
              };
              liveStreamingDetails?: {
                scheduledStartTime?: string;
                actualStartTime?: string;
                concurrentViewers?: string;
              };
            }>;
          }>(
            `/videos?part=snippet,liveStreamingDetails&id=${encodeURIComponent(batch.join(','))}`,
            token
          );

          for (const vid of details.items || []) {
            const broadcastState = vid.snippet?.liveBroadcastContent;
            if (broadcastState !== 'live' && broadcastState !== 'upcoming') continue;

            const category = broadcastState === 'live' ? 'live' : 'premier';
            const scheduled = vid.liveStreamingDetails?.scheduledStartTime;
            const viewers = vid.liveStreamingDetails?.concurrentViewers;

            notifications.push({
              id: `${category}-${vid.id}`,
              category,
              title: vid.snippet?.title || (category === 'live' ? 'Live Stream' : 'Premiere'),
              subtitle:
                category === 'live'
                  ? `${vid.snippet?.channelTitle || 'Channel'} is streaming live now`
                  : `${vid.snippet?.channelTitle || 'Channel'} scheduled a premiere / upcoming stream`,
              timestamp:
                vid.liveStreamingDetails?.actualStartTime ||
                scheduled ||
                vid.snippet?.publishedAt ||
                new Date().toISOString(),
              scheduledStartTime: scheduled,
              videoId: vid.id,
              channelTitle: vid.snippet?.channelTitle,
              thumbnailUrl:
                vid.snippet?.thumbnails?.medium?.url || vid.snippet?.thumbnails?.default?.url,
              concurrentViewers: viewers,
            });
          }
        }
      }
    } catch (err) {
      handleApiErr(err);
    }
  }

  notifications.sort((a, b) => Date.parse(b.timestamp) - Date.parse(a.timestamp));

  return {
    items: notifications,
    channelId,
    notes: {
      lovedUnsupportedReason:
        'YouTube Data API v3 does not expose creator comment hearts ("Loved" notifications) or the private YouTube bell inbox to third-party apps. Comment likes, live streams, premieres, channel comments, and liked videos are fetched directly from your YouTube account.',
      commentsNote,
      myCommentsNote,
      quotaNote,
    },
  };
}
