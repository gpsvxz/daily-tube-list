import fs from 'node:fs';
import path from 'node:path';
import type {
  AutomationConfig,
  PlaylistPrivacy,
  QuotaUsageSummary,
  YouTubeVideoItem,
} from './types.ts';

export interface LocalPlaylistRecord {
  id: string;
  title: string;
  description: string;
  privacyStatus: PlaylistPrivacy;
  publishedAt: string;
  isDailyGenerated: boolean;
  items: YouTubeVideoItem[];
}

export interface CachedYouTubePlaylistRecord {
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

export interface UserPersistedState {
  config?: Partial<AutomationConfig>;
  localPlaylists?: LocalPlaylistRecord[];
  cachedYouTubePlaylists?: CachedYouTubePlaylistRecord[];
  lastYouTubeSyncAt?: string | null;
  quotaUsage?: QuotaUsageSummary;
}

interface DiskStore {
  users: Record<string, UserPersistedState>;
}

const DATA_DIR = path.resolve(process.cwd(), 'data');
const STORE_PATH = path.join(DATA_DIR, 'queueday-store.json');

let storeCache: DiskStore | null = null;

function loadStore(): DiskStore {
  if (storeCache) return storeCache;
  try {
    if (fs.existsSync(STORE_PATH)) {
      const raw = fs.readFileSync(STORE_PATH, 'utf8');
      const parsed = JSON.parse(raw) as Partial<DiskStore>;
      if (parsed && typeof parsed === 'object' && parsed.users && typeof parsed.users === 'object') {
        storeCache = { users: parsed.users };
        return storeCache;
      }
    }
  } catch {
    // Fall back to fresh store if disk file is missing or unreadable
  }
  storeCache = { users: {} };
  return storeCache;
}

function saveStore(): void {
  if (!storeCache) return;
  try {
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }
    const tmpPath = `${STORE_PATH}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(storeCache, null, 2), 'utf8');
    fs.renameSync(tmpPath, STORE_PATH);
  } catch {
    // Best-effort persistence
  }
}

export function getUserPersistedState(userId: string): UserPersistedState {
  const store = loadStore();
  if (!store.users[userId]) {
    store.users[userId] = {};
  }
  return store.users[userId];
}

export function saveUserConfigState(userId: string, config: AutomationConfig): void {
  const userState = getUserPersistedState(userId);
  userState.config = config;
  saveStore();
}

export function getUserLocalPlaylists(userId: string): LocalPlaylistRecord[] {
  const userState = getUserPersistedState(userId);
  if (!Array.isArray(userState.localPlaylists)) {
    userState.localPlaylists = [];
  }
  return userState.localPlaylists;
}

export function saveUserLocalPlaylists(
  userId: string,
  playlists: LocalPlaylistRecord[]
): void {
  const userState = getUserPersistedState(userId);
  userState.localPlaylists = playlists;
  saveStore();
}

export function getUserCachedYouTubePlaylists(userId: string): CachedYouTubePlaylistRecord[] {
  const userState = getUserPersistedState(userId);
  if (!Array.isArray(userState.cachedYouTubePlaylists)) {
    userState.cachedYouTubePlaylists = [];
  }
  return userState.cachedYouTubePlaylists;
}

export function saveUserCachedYouTubePlaylists(
  userId: string,
  playlists: CachedYouTubePlaylistRecord[],
  lastYouTubeSyncAt?: string | null
): void {
  const userState = getUserPersistedState(userId);
  userState.cachedYouTubePlaylists = playlists;
  if (lastYouTubeSyncAt !== undefined) {
    userState.lastYouTubeSyncAt = lastYouTubeSyncAt;
  }
  saveStore();
}

export function getUserLastYouTubeSyncAt(userId: string): string | null {
  const userState = getUserPersistedState(userId);
  return userState.lastYouTubeSyncAt ?? null;
}

export function getUserQuotaUsage(userId: string, ptTodayStr: string): QuotaUsageSummary {
  const userState = getUserPersistedState(userId);
  const current = userState.quotaUsage;
  if (!current || current.datePt !== ptTodayStr) {
    const fresh: QuotaUsageSummary = {
      datePt: ptTodayStr,
      estimatedUnitsUsed: 0,
      dailyLimit: 10000,
      writesToday: 0,
    };
    userState.quotaUsage = fresh;
    saveStore();
    return fresh;
  }
  return current;
}

export function recordUserQuotaUnits(
  userId: string,
  ptTodayStr: string,
  units: number,
  isWrite = false
): QuotaUsageSummary {
  const usage = getUserQuotaUsage(userId, ptTodayStr);
  usage.estimatedUnitsUsed += Math.max(0, units);
  if (isWrite) {
    usage.writesToday += 1;
  }
  saveStore();
  return usage;
}

export function markUserQuotaExhaustedToday(userId: string, ptTodayStr: string): QuotaUsageSummary {
  const usage = getUserQuotaUsage(userId, ptTodayStr);
  usage.estimatedUnitsUsed = Math.max(usage.estimatedUnitsUsed, usage.dailyLimit);
  saveStore();
  return usage;
}

