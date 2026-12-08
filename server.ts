import express, { type NextFunction, type Request, type Response } from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import {
  getUserLastYouTubeSyncAt,
} from './server/store.ts';
import type {
  ChannelFilterMode,
  DateFormatOption,
  PersistedPlaylistSnapshot,
  PlaylistPrivacy,
  StorageMode,
  YouTubeSubscriptionChannel,
} from './server/types.ts';
import {
  addVideoToLocalPlaylist,
  applyPlaylistBellBackfill,
  applyYouTubeSync,
  checkPlaylistBellBackfill,
  clearActiveSession,
  createLocalPlaylistRecord,
  deleteEntirePlaylist,
  enqueueDailySyncJob,
  enqueueDeleteEmptyPlaylistsJob,
  enqueueExportToYouTubeJob,
  enqueueMoveVideosJob,
  enqueueRemoveVideosJob,
  enqueueSyncSelectedDaysJob,
  getCachedNotifications,
  getCachedSubscriptions,
  getFullStateSnapshot,
  getJobById,
  getLocalPlaylistItems,
  getQuotaUsage,
  getUserConfig,
  getUserJobs,
  getYouTubePlaylistItemsWithCache,
  hydrateStateFromSnapshot,
  invalidateMembershipCache,
  listCachedYouTubePlaylistSummaries,
  listLocalPlaylistSummaries,
  patchMembershipAddVideos,
  registerActiveSession,
  startDailyScheduler,
  syncYouTubeDataPreview,
  togglePlaylistPin,
  updateUserConfig,
  upsertCachedYouTubePlaylistSummary,
} from './server/taskManager.ts';
import {
  associateTokenUser,
  clearCachedToken,
  createPlaylist,
  insertVideoIntoPlaylist,
  parseSubscriptionsCsv,
  renderDailyPlaylistTitle,
  resolveYouTubeChannelFromInput,
  runWithConcurrency,
  verifyGoogleAccessToken,
} from './server/youtubeClient.ts';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const SAFE_ID_REGEX = /^[A-Za-z0-9_-]{2,120}$/;
const VALID_DATE_FORMATS = new Set<DateFormatOption>([
  'YYYY-MM-DD',
  'MMM D, YYYY',
  'YYYY/MM/DD',
  'DD-MM-YYYY',
]);
const VALID_PRIVACY = new Set<PlaylistPrivacy>(['private', 'unlisted', 'public']);
const VALID_FILTER_MODES = new Set<ChannelFilterMode>(['bell_only', 'all_except_excluded']);
const VALID_STORAGE_MODES = new Set<StorageMode>(['local', 'youtube']);
const TIME_HHMM_REGEX = /^([01]\d|2[0-3]):([0-5]\d)$/;

function errorStatusFor(err: unknown): number {
  const status = (err as { status?: unknown })?.status;
  return status === 401 ? 401 : 502;
}

interface AuthenticatedRequest extends Request {
  auth?: {
    userId: string;
    email: string;
    expiresAtMs: number;
    token: string;
  };
}

async function requireGoogleAuth(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): Promise<void> {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Missing Authorization Bearer token.' });
    return;
  }

  const token = header.slice('Bearer '.length).trim();
  if (!token || token.length < 20) {
    res.status(401).json({ error: 'Malformed access token.' });
    return;
  }

  try {
    const verified = await verifyGoogleAccessToken(token);
    associateTokenUser(token, verified.userId);
    req.auth = { ...verified, token };
    registerActiveSession({ ...verified, token });
    next();
  } catch (err) {
    res.status(401).json({
      error: err instanceof Error ? err.message : 'Google OAuth2 verification failed.',
    });
  }
}

function resolveServerPort(isProd: boolean): number {
  const argv = process.argv.slice(2);
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--port' && i + 1 < argv.length) {
      const parsed = Number(argv[i + 1]);
      if (Number.isFinite(parsed) && parsed > 0) return parsed;
    } else if (arg.startsWith('--port=')) {
      const parsed = Number(arg.slice('--port='.length));
      if (Number.isFinite(parsed) && parsed > 0) return parsed;
    }
  }

  const defaultDevPort = Number(process.env.DEFAULT_APP_PORT || 3000) || 3000;
  const nginxPort = Number(process.env.NGINX_PORT || 8080) || 8080;
  const envPort = Number(process.env.PORT);

  if (!isProd) {
    if (!Number.isFinite(envPort) || envPort <= 0 || envPort === nginxPort) {
      return defaultDevPort;
    }
    return envPort;
  }

  return Number.isFinite(envPort) && envPort > 0 ? envPort : defaultDevPort;
}

async function createServer(): Promise<void> {
  const app = express();
  app.set('trust proxy', 1);
  const isProd = process.env.NODE_ENV === 'production';
  const port = resolveServerPort(isProd);

  app.use(express.json({ limit: '2mb' }));

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, service: 'QueueDay' });
  });

  app.post('/api/session/register', requireGoogleAuth, (req: AuthenticatedRequest, res) => {
    const auth = req.auth!;
    const config = getUserConfig(auth.userId);
    const jobs = getUserJobs(auth.userId);
    res.json({
      user: { userId: auth.userId, email: auth.email, expiresAtMs: auth.expiresAtMs },
      config,
      jobs,
      quotaUsage: getQuotaUsage(auth.userId),
      previewPlaylistName: renderDailyPlaylistTitle(
        config.playlistTemplate,
        config.dateFormat,
        config.timezone
      ),
    });
  });

  app.post('/api/session/disconnect', requireGoogleAuth, (req: AuthenticatedRequest, res) => {
    const auth = req.auth!;
    clearActiveSession(auth.userId);
    clearCachedToken(auth.token);
    res.json({ ok: true });
  });

  app.get('/api/dashboard', requireGoogleAuth, (req: AuthenticatedRequest, res) => {
    const auth = req.auth!;
    try {
      const config = getUserConfig(auth.userId);
      const localSummaries = listLocalPlaylistSummaries(auth.userId);
      const ytPlaylists = listCachedYouTubePlaylistSummaries(auth.userId);

      const playlists =
        config.storageMode === 'local'
          ? [...localSummaries, ...ytPlaylists]
          : [...ytPlaylists, ...localSummaries];

      const pinned = config.pinnedPlaylistIds || [];
      const pinnedIndex = new Map(pinned.map((id, i) => [id, i]));
      playlists.sort((a, b) => {
        const aIdx = pinnedIndex.get(a.id);
        const bIdx = pinnedIndex.get(b.id);
        if (aIdx !== undefined && bIdx === undefined) return -1;
        if (aIdx === undefined && bIdx !== undefined) return 1;
        if (aIdx !== undefined && bIdx !== undefined) return aIdx - bIdx;
        return 0;
      });

      const jobs = getUserJobs(auth.userId);
      const emptyPlaylists = playlists.filter((p) => p.itemCount === 0);

      res.json({
        playlists,
        emptyPlaylistCount: emptyPlaylists.length,
        config,
        jobs,
        quotaUsage: getQuotaUsage(auth.userId),
        lastYouTubeSyncAt: getUserLastYouTubeSyncAt(auth.userId),
        previewPlaylistName: renderDailyPlaylistTitle(
          config.playlistTemplate,
          config.dateFormat,
          config.timezone
        ),
      });
    } catch (err) {
      res.status(errorStatusFor(err)).json({
        error: err instanceof Error ? err.message : 'Failed to load playlists.',
      });
    }
  });

  app.post('/api/playlists/:id/pin', requireGoogleAuth, (req: AuthenticatedRequest, res) => {
    const auth = req.auth!;
    const playlistId = req.params.id;
    if (typeof playlistId !== 'string' || !SAFE_ID_REGEX.test(playlistId)) {
      res.status(400).json({ error: 'Invalid playlist ID.' });
      return;
    }
    try {
      const config = togglePlaylistPin(auth.userId, playlistId);
      res.json({ ok: true, config });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to toggle pin.' });
    }
  });

  app.delete('/api/playlists/:id', requireGoogleAuth, async (req: AuthenticatedRequest, res) => {
    const auth = req.auth!;
    const playlistId = req.params.id;
    if (typeof playlistId !== 'string' || !SAFE_ID_REGEX.test(playlistId)) {
      res.status(400).json({ error: 'Invalid playlist ID.' });
      return;
    }
    try {
      await deleteEntirePlaylist(auth.userId, auth.token, playlistId);
      res.json({ ok: true });
    } catch (err) {
      res.status(errorStatusFor(err)).json({ error: err instanceof Error ? err.message : 'Failed to delete playlist.' });
    }
  });

  app.post('/api/sync/youtube-preview', requireGoogleAuth, async (req: AuthenticatedRequest, res) => {
    const auth = req.auth!;
    try {
      const preview = await syncYouTubeDataPreview(auth.userId, auth.token);
      res.json(preview);
    } catch (err) {
      res.status(errorStatusFor(err)).json({ error: err instanceof Error ? err.message : 'Failed to sync YouTube data.' });
    }
  });

  app.post('/api/sync/youtube-apply', requireGoogleAuth, async (req: AuthenticatedRequest, res) => {
    const auth = req.auth!;
    const body = req.body as { pushLocalIds?: unknown };
    const pushLocalIds = Array.isArray(body?.pushLocalIds)
      ? body.pushLocalIds
          .filter((id): id is string => typeof id === 'string' && SAFE_ID_REGEX.test(id))
          .slice(0, 2000)
      : [];
    try {
      const result = await applyYouTubeSync(auth.userId, auth.token, { pushLocalIds });
      res.json(result);
    } catch (err) {
      res.status(errorStatusFor(err)).json({ error: err instanceof Error ? err.message : 'Failed to apply YouTube sync.' });
    }
  });

  app.get('/api/sync/snapshot', requireGoogleAuth, (req: AuthenticatedRequest, res) => {
    const auth = req.auth!;
    res.json(getFullStateSnapshot(auth.userId));
  });

  app.post('/api/sync/hydrate', requireGoogleAuth, (req: AuthenticatedRequest, res) => {
    const auth = req.auth!;
    const body = req.body as {
      config?: Record<string, unknown>;
      playlists?: PersistedPlaylistSnapshot[];
      lastYouTubeSyncAt?: string | null;
    };
    hydrateStateFromSnapshot(auth.userId, {
      config: body?.config as Partial<import('./server/types.ts').AutomationConfig> | undefined,
      playlists: Array.isArray(body?.playlists) ? body.playlists : undefined,
      lastYouTubeSyncAt:
        typeof body?.lastYouTubeSyncAt === 'string' || body?.lastYouTubeSyncAt === null
          ? body.lastYouTubeSyncAt
          : undefined,
    });
    res.json({ ok: true });
  });

  app.put('/api/config', requireGoogleAuth, (req: AuthenticatedRequest, res) => {
    const auth = req.auth!;
    const body = req.body as Record<string, unknown>;
    const patch: Record<string, unknown> = {};

    if (
      typeof body.storageMode === 'string' &&
      VALID_STORAGE_MODES.has(body.storageMode as StorageMode)
    ) {
      patch.storageMode = body.storageMode;
    }

    if (typeof body.playlistTemplate === 'string') {
      const clean = body.playlistTemplate.trim().slice(0, 100);
      if (clean.length > 0) patch.playlistTemplate = clean;
    }

    if (
      typeof body.dateFormat === 'string' &&
      VALID_DATE_FORMATS.has(body.dateFormat as DateFormatOption)
    ) {
      patch.dateFormat = body.dateFormat;
    }

    if (typeof body.timezone === 'string') {
      try {
        Intl.DateTimeFormat('en-US', { timeZone: body.timezone }).format(new Date());
        patch.timezone = body.timezone;
      } catch {
        res.status(400).json({ error: 'Invalid IANA timezone identifier.' });
        return;
      }
    }

    if (typeof body.lookbackHours === 'number' && Number.isFinite(body.lookbackHours)) {
      patch.lookbackHours = Math.max(1, Math.min(168, Math.round(body.lookbackHours)));
    }

    if (
      typeof body.playlistPrivacy === 'string' &&
      VALID_PRIVACY.has(body.playlistPrivacy as PlaylistPrivacy)
    ) {
      patch.playlistPrivacy = body.playlistPrivacy;
    }

    if (typeof body.targetWatchedPlaylistId === 'string') {
      const id = body.targetWatchedPlaylistId.trim();
      if (id === '' || SAFE_ID_REGEX.test(id)) {
        patch.targetWatchedPlaylistId = id;
      }
    }

    if (typeof body.targetWatchedPlaylistTitle === 'string') {
      patch.targetWatchedPlaylistTitle = body.targetWatchedPlaylistTitle.trim().slice(0, 100);
    }

    if (typeof body.scheduleEnabled === 'boolean') {
      patch.scheduleEnabled = body.scheduleEnabled;
    }

    if (typeof body.scheduleTime === 'string' && TIME_HHMM_REGEX.test(body.scheduleTime)) {
      patch.scheduleTime = body.scheduleTime;
    }

    if (typeof body.autoCleanupEmptySource === 'boolean') {
      patch.autoCleanupEmptySource = body.autoCleanupEmptySource;
    }

    if (typeof body.autoCheckMidnightPtOnly === 'boolean') {
      patch.autoCheckMidnightPtOnly = body.autoCheckMidnightPtOnly;
    }

    if (
      typeof body.channelFilterMode === 'string' &&
      VALID_FILTER_MODES.has(body.channelFilterMode as ChannelFilterMode)
    ) {
      patch.channelFilterMode = body.channelFilterMode;
    }

    if (Array.isArray(body.bellChannelIds)) {
      patch.bellChannelIds = body.bellChannelIds
        .filter((id): id is string => typeof id === 'string' && SAFE_ID_REGEX.test(id))
        .slice(0, 1000);
    }

    if (Array.isArray(body.bellChannels)) {
      const sanitized: YouTubeSubscriptionChannel[] = [];
      for (const entry of body.bellChannels.slice(0, 1000)) {
        if (!entry || typeof entry !== 'object') continue;
        const row = entry as Record<string, unknown>;
        if (typeof row.channelId !== 'string' || !SAFE_ID_REGEX.test(row.channelId)) continue;
        sanitized.push({
          channelId: row.channelId,
          title:
            typeof row.title === 'string' && row.title.trim()
              ? row.title.trim().slice(0, 140)
              : row.channelId,
          description: typeof row.description === 'string' ? row.description.slice(0, 240) : '',
          thumbnailUrl: typeof row.thumbnailUrl === 'string' ? row.thumbnailUrl.slice(0, 400) : '',
        });
      }
      patch.bellChannels = sanitized;
    }

    if (Array.isArray(body.excludedChannelIds)) {
      patch.excludedChannelIds = body.excludedChannelIds
        .filter((id): id is string => typeof id === 'string' && SAFE_ID_REGEX.test(id))
        .slice(0, 1000);
    }

    if (Array.isArray(body.pinnedPlaylistIds)) {
      patch.pinnedPlaylistIds = body.pinnedPlaylistIds
        .filter((id): id is string => typeof id === 'string' && SAFE_ID_REGEX.test(id))
        .slice(0, 2000);
    }

    if (Array.isArray(body.hiddenVideoIds)) {
      patch.hiddenVideoIds = body.hiddenVideoIds
        .filter((id): id is string => typeof id === 'string' && /^[A-Za-z0-9_-]{6,32}$/.test(id))
        .slice(0, 1000);
    }

    if (Array.isArray(body.watchedVideoIds)) {
      patch.watchedVideoIds = body.watchedVideoIds
        .filter((id): id is string => typeof id === 'string' && /^[A-Za-z0-9_-]{6,32}$/.test(id))
        .slice(0, 1000);
    }

    const updated = updateUserConfig(auth.userId, patch);
    res.json({
      config: updated,
      quotaUsage: getQuotaUsage(auth.userId),
      previewPlaylistName: renderDailyPlaylistTitle(
        updated.playlistTemplate,
        updated.dateFormat,
        updated.timezone
      ),
    });
  });

  app.get('/api/subscriptions', requireGoogleAuth, async (req: AuthenticatedRequest, res) => {
    const auth = req.auth!;
    const forceRefresh = req.query.refresh === '1';
    try {
      const subscriptions = await getCachedSubscriptions(auth.userId, auth.token, forceRefresh);
      res.json({ subscriptions });
    } catch (err) {
      res.status(errorStatusFor(err)).json({
        error: err instanceof Error ? err.message : 'Failed to fetch YouTube subscriptions.',
      });
    }
  });

  app.post('/api/channels/resolve', requireGoogleAuth, async (req: AuthenticatedRequest, res) => {
    const body = req.body as { inputs?: unknown };
    if (!Array.isArray(body.inputs) || body.inputs.length === 0) {
      res.status(400).json({ error: 'Provide at least one YouTube @handle, channel URL, or UC... ID.' });
      return;
    }

    const rawInputs = body.inputs
      .filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
      .map((v) => v.trim())
      .slice(0, 20);

    if (rawInputs.length === 0) {
      res.status(400).json({ error: 'Provide at least one non-empty channel handle or URL.' });
      return;
    }

    const resolved: YouTubeSubscriptionChannel[] = [];
    const unresolved: string[] = [];

    await runWithConcurrency(rawInputs, 4, async (input) => {
      const ch = await resolveYouTubeChannelFromInput(input);
      if (ch) {
        resolved.push(ch);
      } else {
        unresolved.push(input);
      }
    });

    res.json({ channels: resolved, unresolved });
  });

  app.post('/api/channels/import-csv', requireGoogleAuth, (req: AuthenticatedRequest, res) => {
    const body = req.body as { csvText?: unknown };
    if (typeof body.csvText !== 'string' || body.csvText.trim().length === 0) {
      res.status(400).json({ error: 'Paste or upload a valid Google Takeout subscriptions.csv file.' });
      return;
    }

    const channels = parseSubscriptionsCsv(body.csvText);
    if (channels.length === 0) {
      res.status(400).json({
        error: 'No YouTube channel IDs (UC...) were found in that CSV. Make sure you uploaded Google Takeout subscriptions.csv.',
      });
      return;
    }

    res.json({ channels });
  });

  app.post('/api/playlists', requireGoogleAuth, async (req: AuthenticatedRequest, res) => {
    const auth = req.auth!;
    const { title, description, privacyStatus } = req.body as {
      title?: unknown;
      description?: unknown;
      privacyStatus?: unknown;
    };

    if (typeof title !== 'string' || title.trim().length === 0) {
      res.status(400).json({ error: 'Playlist title is required.' });
      return;
    }

    const privacy: PlaylistPrivacy =
      typeof privacyStatus === 'string' && VALID_PRIVACY.has(privacyStatus as PlaylistPrivacy)
        ? (privacyStatus as PlaylistPrivacy)
        : 'private';

    const cleanTitle = title.trim().slice(0, 150);
    const cleanDescription = typeof description === 'string' ? description.trim().slice(0, 500) : '';

    try {
      const config = getUserConfig(auth.userId);
      if (config.storageMode === 'local') {
        const created = createLocalPlaylistRecord(
          auth.userId,
          cleanTitle,
          cleanDescription,
          privacy
        );
        res.status(201).json({ playlist: created });
        return;
      }

      const created = await createPlaylist(auth.token, cleanTitle, cleanDescription, privacy);
      upsertCachedYouTubePlaylistSummary(auth.userId, { ...created, storageSource: 'youtube' }, []);
      res.status(201).json({ playlist: { ...created, storageSource: 'youtube' } });
    } catch (err) {
      res.status(errorStatusFor(err)).json({
        error: err instanceof Error ? err.message : 'Failed to create playlist.',
      });
    }
  });

  app.get(
    '/api/playlists/:playlistId/items',
    requireGoogleAuth,
    async (req: AuthenticatedRequest, res) => {
      const auth = req.auth!;
      const playlistId = req.params.playlistId;
      if (typeof playlistId !== 'string' || !SAFE_ID_REGEX.test(playlistId)) {
        res.status(400).json({ error: 'Invalid playlist ID.' });
        return;
      }

      if (playlistId.startsWith('loc_')) {
        try {
          const items = getLocalPlaylistItems(auth.userId, playlistId);
          res.json({ items });
        } catch (err) {
          res.status(404).json({
            error: err instanceof Error ? err.message : 'Local playlist not found.',
          });
        }
        return;
      }

      const forceRefresh = req.query.refresh === '1';

      try {
        const enriched = await getYouTubePlaylistItemsWithCache(
          auth.userId,
          auth.token,
          playlistId,
          forceRefresh
        );
        res.json({ items: enriched });
      } catch (err) {
        res.status(errorStatusFor(err)).json({
          error: err instanceof Error ? err.message : 'Failed to load playlist videos.',
        });
      }
    }
  );

  app.post(
    '/api/playlists/:playlistId/add-video',
    requireGoogleAuth,
    async (req: AuthenticatedRequest, res) => {
      const auth = req.auth!;
      const playlistId = req.params.playlistId;
      const { videoId, title, channelTitle, thumbnailUrl } = req.body as {
        videoId?: unknown;
        title?: unknown;
        channelTitle?: unknown;
        thumbnailUrl?: unknown;
      };

      if (typeof playlistId !== 'string' || !SAFE_ID_REGEX.test(playlistId)) {
        res.status(400).json({ error: 'Invalid playlist ID.' });
        return;
      }

      if (typeof videoId !== 'string' || !/^[A-Za-z0-9_-]{6,32}$/.test(videoId)) {
        res.status(400).json({ error: 'Valid videoId is required.' });
        return;
      }

      if (playlistId.startsWith('loc_')) {
        try {
          const playlistItemId = addVideoToLocalPlaylist(auth.userId, playlistId, {
            videoId,
            title: typeof title === 'string' ? title : undefined,
            channelTitle: typeof channelTitle === 'string' ? channelTitle : undefined,
            thumbnailUrl: typeof thumbnailUrl === 'string' ? thumbnailUrl : undefined,
          });
          res.status(201).json({ playlistItemId });
        } catch (err) {
          res.status(404).json({
            error: err instanceof Error ? err.message : 'Failed to add video to local playlist.',
          });
        }
        return;
      }

      try {
        const playlistItemId = await insertVideoIntoPlaylist(auth.token, playlistId, videoId);
        try {
          await getYouTubePlaylistItemsWithCache(auth.userId, auth.token, playlistId, true);
          const matched = listCachedYouTubePlaylistSummaries(auth.userId).find(
            (p) => p.id === playlistId
          );
          if (matched) {
            patchMembershipAddVideos(auth.userId, { id: matched.id, title: matched.title }, [
              videoId,
            ]);
          } else {
            invalidateMembershipCache(auth.userId);
          }
        } catch {
          invalidateMembershipCache(auth.userId);
        }
        res.status(201).json({ playlistItemId });
      } catch (err) {
        res.status(errorStatusFor(err)).json({
          error: err instanceof Error ? err.message : 'Failed to add video to playlist.',
        });
      }
    }
  );

  app.post(
    '/api/local-playlists/:playlistId/export-youtube',
    requireGoogleAuth,
    (req: AuthenticatedRequest, res) => {
      const auth = req.auth!;
      const playlistId = req.params.playlistId;
      if (typeof playlistId !== 'string' || !playlistId.startsWith('loc_') || !SAFE_ID_REGEX.test(playlistId)) {
        res.status(400).json({ error: 'Invalid local playlist ID.' });
        return;
      }

      const job = enqueueExportToYouTubeJob(auth.userId, auth.token, playlistId);
      res.status(202).json({ job });
    }
  );

  app.post(
    '/api/playlists/:playlistId/bell-backfill/check',
    requireGoogleAuth,
    async (req: AuthenticatedRequest, res) => {
      const auth = req.auth!;
      const playlistId = req.params.playlistId;
      if (typeof playlistId !== 'string' || !SAFE_ID_REGEX.test(playlistId)) {
        res.status(400).json({ error: 'Invalid playlist ID.' });
        return;
      }
      const body = req.body as {
        days?: unknown;
        filters?: Record<string, unknown>;
      };
      const rawDays = typeof body?.days === 'number' ? body.days : Number(body?.days ?? 7);
      const days = Number.isFinite(rawDays) ? Math.max(1, Math.min(365, Math.round(rawDays))) : 7;

      const rawFilters = body?.filters && typeof body.filters === 'object' ? body.filters : {};
      const sanitizedFilters = {
        excludeWatched:
          typeof rawFilters.excludeWatched === 'boolean' ? rawFilters.excludeWatched : true,
        excludePlaylistIds: Array.isArray(rawFilters.excludePlaylistIds)
          ? rawFilters.excludePlaylistIds
              .filter((id): id is string => typeof id === 'string' && SAFE_ID_REGEX.test(id))
              .slice(0, 2000)
          : [],
        excludeHidden:
          typeof rawFilters.excludeHidden === 'boolean' ? rawFilters.excludeHidden : true,
        excludeShorts: Boolean(rawFilters.excludeShorts),
        excludeLivestreams: Boolean(rawFilters.excludeLivestreams),
        minDurationMin:
          typeof rawFilters.minDurationMin === 'number' && Number.isFinite(rawFilters.minDurationMin)
            ? Math.max(0, Math.min(1440, rawFilters.minDurationMin))
            : null,
        maxDurationMin:
          typeof rawFilters.maxDurationMin === 'number' && Number.isFinite(rawFilters.maxDurationMin)
            ? Math.max(0, Math.min(1440, rawFilters.maxDurationMin))
            : null,
        includeKeywords:
          typeof rawFilters.includeKeywords === 'string'
            ? rawFilters.includeKeywords.slice(0, 300)
            : '',
        excludeKeywords:
          typeof rawFilters.excludeKeywords === 'string'
            ? rawFilters.excludeKeywords.slice(0, 300)
            : '',
        channelIds: Array.isArray(rawFilters.channelIds)
          ? rawFilters.channelIds
              .filter((id): id is string => typeof id === 'string' && SAFE_ID_REGEX.test(id))
              .slice(0, 1000)
          : [],
        includeVideoDetails: Boolean(rawFilters.includeVideoDetails),
      };

      try {
        const result = await checkPlaylistBellBackfill(
          auth.userId,
          auth.token,
          playlistId,
          days,
          sanitizedFilters
        );
        res.json(result);
      } catch (err) {
        res.status(errorStatusFor(err)).json({
          error:
            err instanceof Error
              ? err.message
              : 'Failed to check playlist and notification bell channels.',
        });
      }
    }
  );

  app.post(
    '/api/playlists/:playlistId/bell-backfill/apply',
    requireGoogleAuth,
    async (req: AuthenticatedRequest, res) => {
      const auth = req.auth!;
      const playlistId = req.params.playlistId;
      if (typeof playlistId !== 'string' || !SAFE_ID_REGEX.test(playlistId)) {
        res.status(400).json({ error: 'Invalid playlist ID.' });
        return;
      }

      const body = req.body as {
        mode?: unknown;
        videos?: unknown;
      };
      const mode: StorageMode = body?.mode === 'local' ? 'local' : 'youtube';
      if (!Array.isArray(body?.videos) || body.videos.length === 0) {
        res.status(400).json({ error: 'Select at least one video to input.' });
        return;
      }

      const sanitizedVideos = [];
      for (const raw of body.videos.slice(0, 5000)) {
        if (!raw || typeof raw !== 'object') continue;
        const item = raw as Record<string, unknown>;
        if (typeof item.videoId !== 'string' || !/^[A-Za-z0-9_-]{6,32}$/.test(item.videoId)) {
          continue;
        }
        sanitizedVideos.push({
          videoId: item.videoId,
          title: typeof item.title === 'string' ? item.title.slice(0, 200) : `Video (${item.videoId})`,
          channelId: typeof item.channelId === 'string' ? item.channelId.slice(0, 64) : '',
          channelTitle:
            typeof item.channelTitle === 'string' ? item.channelTitle.slice(0, 120) : 'YouTube',
          publishedAt:
            typeof item.publishedAt === 'string' ? item.publishedAt.slice(0, 64) : new Date().toISOString(),
          thumbnailUrl:
            typeof item.thumbnailUrl === 'string'
              ? item.thumbnailUrl.slice(0, 300)
              : `https://i.ytimg.com/vi/${item.videoId}/hqdefault.jpg`,
        });
      }

      if (sanitizedVideos.length === 0) {
        res.status(400).json({ error: 'No valid videos were provided.' });
        return;
      }

      try {
        const result = await applyPlaylistBellBackfill(
          auth.userId,
          auth.token,
          playlistId,
          mode,
          sanitizedVideos
        );
        res.json(result);
      } catch (err) {
        res.status(errorStatusFor(err)).json({
          error:
            err instanceof Error
              ? err.message
              : 'Failed to input bell channel videos into playlist.',
        });
      }
    }
  );

  app.get('/api/notifications', requireGoogleAuth, async (req: AuthenticatedRequest, res) => {
    const auth = req.auth!;
    const forceRefresh = req.query.refresh === '1';
    try {
      const payload = await getCachedNotifications(auth.userId, auth.token, forceRefresh);
      res.json(payload);
    } catch (err) {
      res.status(errorStatusFor(err)).json({
        error: err instanceof Error ? err.message : 'Failed to fetch YouTube notifications.',
      });
    }
  });

  app.post('/api/tasks/sync-daily', requireGoogleAuth, (req: AuthenticatedRequest, res) => {
    const auth = req.auth!;
    const job = enqueueDailySyncJob(auth.userId, auth.token, 'manual');
    res.status(202).json({ job });
  });

  app.post('/api/tasks/sync-days', requireGoogleAuth, (req: AuthenticatedRequest, res) => {
    const auth = req.auth!;
    const body = req.body as { dates?: unknown; createEmptyIfNone?: unknown };
    const DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;

    if (!Array.isArray(body.dates) || body.dates.length === 0) {
      res.status(400).json({ error: 'Select at least one valid date (YYYY-MM-DD).' });
      return;
    }

    const validDates = body.dates
      .filter((d): d is string => typeof d === 'string' && DATE_REGEX.test(d))
      .slice(0, 14);

    if (validDates.length === 0) {
      res.status(400).json({ error: 'No valid YYYY-MM-DD dates provided.' });
      return;
    }

    const job = enqueueSyncSelectedDaysJob(auth.userId, auth.token, {
      dates: validDates,
      createEmptyIfNone: Boolean(body.createEmptyIfNone),
    });
    res.status(202).json({ job });
  });

  app.post('/api/tasks/remove-videos', requireGoogleAuth, (req: AuthenticatedRequest, res) => {
    const auth = req.auth!;
    const body = req.body as {
      sourcePlaylistId?: unknown;
      items?: unknown;
      deleteEmptySource?: unknown;
    };

    if (typeof body.sourcePlaylistId !== 'string' || !SAFE_ID_REGEX.test(body.sourcePlaylistId)) {
      res.status(400).json({ error: 'Valid sourcePlaylistId is required.' });
      return;
    }

    if (!Array.isArray(body.items) || body.items.length === 0) {
      res.status(400).json({ error: 'At least one video item is required to remove.' });
      return;
    }

    const validatedItems: Array<{ playlistItemId: string; title?: string }> = [];
    for (const raw of body.items.slice(0, 100)) {
      if (
        raw &&
        typeof raw === 'object' &&
        typeof (raw as { playlistItemId?: unknown }).playlistItemId === 'string'
      ) {
        const item = raw as { playlistItemId: string; title?: string };
        if (SAFE_ID_REGEX.test(item.playlistItemId)) {
          validatedItems.push({
            playlistItemId: item.playlistItemId,
            title: typeof item.title === 'string' ? item.title.slice(0, 150) : undefined,
          });
        }
      }
    }

    if (validatedItems.length === 0) {
      res.status(400).json({ error: 'No valid playlist items were provided.' });
      return;
    }

    const job = enqueueRemoveVideosJob(auth.userId, auth.token, {
      sourcePlaylistId: body.sourcePlaylistId,
      items: validatedItems,
      deleteEmptySource: Boolean(body.deleteEmptySource),
    });

    res.status(202).json({ job });
  });

  app.post('/api/tasks/move-videos', requireGoogleAuth, (req: AuthenticatedRequest, res) => {
    const auth = req.auth!;
    const body = req.body as {
      sourcePlaylistId?: unknown;
      targetPlaylistId?: unknown;
      newTargetPlaylistTitle?: unknown;
      items?: unknown;
      deleteEmptySource?: unknown;
    };

    if (typeof body.sourcePlaylistId !== 'string' || !SAFE_ID_REGEX.test(body.sourcePlaylistId)) {
      res.status(400).json({ error: 'Valid sourcePlaylistId is required.' });
      return;
    }

    const hasTargetId =
      typeof body.targetPlaylistId === 'string' && SAFE_ID_REGEX.test(body.targetPlaylistId);
    const hasNewTitle =
      typeof body.newTargetPlaylistTitle === 'string' &&
      body.newTargetPlaylistTitle.trim().length > 0;

    if (!hasTargetId && !hasNewTitle) {
      res.status(400).json({ error: 'Destination playlist ID or new playlist title is required.' });
      return;
    }

    if (!Array.isArray(body.items) || body.items.length === 0) {
      res.status(400).json({ error: 'At least one video item is required to move.' });
      return;
    }

    const validatedItems: Array<{ playlistItemId: string; videoId: string; title?: string }> = [];
    for (const raw of body.items.slice(0, 100)) {
      if (
        raw &&
        typeof raw === 'object' &&
        typeof (raw as { playlistItemId?: unknown }).playlistItemId === 'string' &&
        typeof (raw as { videoId?: unknown }).videoId === 'string'
      ) {
        const item = raw as { playlistItemId: string; videoId: string; title?: string };
        if (SAFE_ID_REGEX.test(item.playlistItemId) && /^[A-Za-z0-9_-]{6,32}$/.test(item.videoId)) {
          validatedItems.push({
            playlistItemId: item.playlistItemId,
            videoId: item.videoId,
            title: typeof item.title === 'string' ? item.title.slice(0, 150) : undefined,
          });
        }
      }
    }

    if (validatedItems.length === 0) {
      res.status(400).json({ error: 'No valid video items were provided.' });
      return;
    }

    const job = enqueueMoveVideosJob(auth.userId, auth.token, {
      sourcePlaylistId: body.sourcePlaylistId,
      targetPlaylistId: hasTargetId ? (body.targetPlaylistId as string) : undefined,
      newTargetPlaylistTitle: hasNewTitle
        ? (body.newTargetPlaylistTitle as string).trim().slice(0, 150)
        : undefined,
      items: validatedItems,
      deleteEmptySource: Boolean(body.deleteEmptySource),
    });

    res.status(202).json({ job });
  });

  app.post('/api/tasks/delete-empty', requireGoogleAuth, (req: AuthenticatedRequest, res) => {
    const auth = req.auth!;
    const body = req.body as { playlistIds?: unknown };

    if (!Array.isArray(body.playlistIds) || body.playlistIds.length === 0) {
      res.status(400).json({ error: 'At least one empty playlist ID is required.' });
      return;
    }

    const validIds = body.playlistIds
      .filter((id): id is string => typeof id === 'string' && SAFE_ID_REGEX.test(id))
      .slice(0, 2000);

    if (validIds.length === 0) {
      res.status(400).json({ error: 'No valid playlist IDs were provided.' });
      return;
    }

    const job = enqueueDeleteEmptyPlaylistsJob(auth.userId, auth.token, validIds);
    res.status(202).json({ job });
  });

  app.get('/api/tasks', requireGoogleAuth, (req: AuthenticatedRequest, res) => {
    const auth = req.auth!;
    res.json({ jobs: getUserJobs(auth.userId) });
  });

  app.get('/api/tasks/:jobId', requireGoogleAuth, (req: AuthenticatedRequest, res) => {
    const auth = req.auth!;
    const jobId = req.params.jobId;
    if (typeof jobId !== 'string') {
      res.status(400).json({ error: 'Invalid job ID.' });
      return;
    }
    const job = getJobById(auth.userId, jobId);
    if (!job) {
      res.status(404).json({ error: 'Background task not found.' });
      return;
    }
    res.json({ job });
  });

  // Never let unmatched /api/* requests or Express errors fall through to HTML SPA fallback
  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'API endpoint not found.' });
  });

  app.use('/api', (err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    const status =
      typeof (err as { status?: unknown })?.status === 'number'
        ? (err as { status: number }).status
        : 500;
    const message =
      err instanceof Error ? err.message : 'Unexpected server error while processing request.';
    res.status(status).json({ error: message });
  });

  if (!isProd) {
    // Serve a WebSocket-free Vite client shim when HMR is disabled so styles load
    // without triggering @vite/client WebSocket connection errors in the preview iframe.
    app.get('/@vite/client', (_req, res) => {
      res.type('application/javascript').send(`
const sheetsMap = new Map();
export function updateStyle(id, content) {
  let style = sheetsMap.get(id);
  if (!style) {
    style = document.createElement('style');
    style.setAttribute('type', 'text/css');
    style.setAttribute('data-vite-dev-id', id);
    style.textContent = content;
    document.head.appendChild(style);
    sheetsMap.set(id, style);
  } else if (style.textContent !== content) {
    style.textContent = content;
  }
}
export function removeStyle(id) {
  const style = sheetsMap.get(id);
  if (style) {
    style.remove();
    sheetsMap.delete(id);
  }
}
export function createHotContext() {
  const noop = () => {};
  return {
    data: {},
    accept: noop,
    acceptExports: noop,
    dispose: noop,
    prune: noop,
    invalidate: noop,
    on: noop,
    off: noop,
    send: noop,
  };
}
export function injectQuery(id) { return id; }
export class ErrorOverlay extends HTMLElement {}
`);
    });

    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true, hmr: false, ws: false },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  startDailyScheduler();

  app.listen(port, '0.0.0.0', () => {
    console.log(`QueueDay server listening on http://0.0.0.0:${port}`);
  });
}

void createServer();
