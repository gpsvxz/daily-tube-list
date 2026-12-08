import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocFromServer,
  getDocs,
  limit,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
} from 'firebase/firestore';
import type {
  AutomationConfig,
  BellChannelFolder,
  ChannelFilterMode,
  DateFormatOption,
  PersistedPlaylistSnapshot,
  PlaylistPrivacy,
  StorageMode,
  YouTubeSubscriptionChannel,
  YouTubeVideoItem,
} from '../types';
import { auth, db } from './auth';

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

export async function testConnection(): Promise<void> {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration.');
    }
  }
}

void testConnection();

const VALID_ID_REGEX = /^[a-zA-Z0-9_-]{1,128}$/;
const TIME_HHMM_REGEX = /^([01]\d|2[0-3]):([0-5]\d)$/;
const VALID_DATE_FORMATS = new Set<DateFormatOption>([
  'YYYY-MM-DD',
  'MMM D, YYYY',
  'YYYY/MM/DD',
  'DD-MM-YYYY',
]);
const VALID_PRIVACY = new Set<PlaylistPrivacy>(['private', 'unlisted', 'public']);
const VALID_FILTER_MODES = new Set<ChannelFilterMode>(['bell_only', 'all_except_excluded']);
const VALID_STORAGE_MODES = new Set<StorageMode>(['local', 'youtube']);

function sanitizeChannels(list: YouTubeSubscriptionChannel[]): YouTubeSubscriptionChannel[] {
  return (Array.isArray(list) ? list : [])
    .filter((c) => c && typeof c.channelId === 'string' && c.channelId.trim().length > 0)
    .slice(0, 500)
    .map((c) => ({
      channelId: String(c.channelId).slice(0, 128),
      title: String(c.title || c.channelId).slice(0, 140),
      description: String(c.description || '').slice(0, 240),
      thumbnailUrl: String(c.thumbnailUrl || '').slice(0, 400),
    }));
}

function sanitizeVideoItems(items: YouTubeVideoItem[]): Array<{
  playlistItemId: string;
  videoId: string;
  title: string;
  channelTitle: string;
  channelId: string;
  publishedAt: string;
  addedAt: string;
  thumbnailUrl: string;
  position: number;
}> {
  const sanitized: Array<{
    playlistItemId: string;
    videoId: string;
    title: string;
    channelTitle: string;
    channelId: string;
    publishedAt: string;
    addedAt: string;
    thumbnailUrl: string;
    position: number;
  }> = [];
  let approxBytes = 0;
  for (const [idx, item] of (Array.isArray(items) ? items : []).slice(0, 2500).entries()) {
    const row = {
      playlistItemId: String(item.playlistItemId || `item_${idx}`).slice(0, 128),
      videoId: String(item.videoId || '').slice(0, 64),
      title: String(item.title || 'Untitled Video').slice(0, 200),
      channelTitle: String(item.channelTitle || 'YouTube').slice(0, 140),
      channelId: String(item.channelId || '').slice(0, 128),
      publishedAt: String(item.publishedAt || '').slice(0, 64),
      addedAt: String(item.addedAt || '').slice(0, 64),
      thumbnailUrl: String(item.thumbnailUrl || '').slice(0, 400),
      position: typeof item.position === 'number' && Number.isFinite(item.position) ? item.position : idx,
    };
    approxBytes +=
      row.playlistItemId.length +
      row.videoId.length +
      row.title.length +
      row.channelTitle.length +
      row.channelId.length +
      row.publishedAt.length +
      row.addedAt.length +
      row.thumbnailUrl.length +
      140;
    if (approxBytes > 820_000) break;
    sanitized.push(row);
  }
  return sanitized;
}

function buildConfigFields(config: AutomationConfig, lastYouTubeSyncAt: string | null) {
  const storageMode: StorageMode = VALID_STORAGE_MODES.has(config.storageMode)
    ? config.storageMode
    : 'local';
  const dateFormat: DateFormatOption = VALID_DATE_FORMATS.has(config.dateFormat)
    ? config.dateFormat
    : 'YYYY-MM-DD';
  const playlistPrivacy: PlaylistPrivacy = VALID_PRIVACY.has(config.playlistPrivacy)
    ? config.playlistPrivacy
    : 'private';
  const channelFilterMode: ChannelFilterMode = VALID_FILTER_MODES.has(config.channelFilterMode)
    ? config.channelFilterMode
    : 'bell_only';
  const scheduleTime = TIME_HHMM_REGEX.test(config.scheduleTime)
    ? config.scheduleTime
    : '00:05';

  return {
    storageMode,
    playlistTemplate: (config.playlistTemplate || 'Daily Feed · {{date}}').trim().slice(0, 100) || 'Daily Feed · {{date}}',
    dateFormat,
    timezone: (config.timezone || 'America/Los_Angeles').trim().slice(0, 64) || 'America/Los_Angeles',
    lookbackHours: Math.max(1, Math.min(168, Math.round(Number(config.lookbackHours) || 24))),
    playlistPrivacy,
    targetWatchedPlaylistId: String(config.targetWatchedPlaylistId || '').slice(0, 128),
    targetWatchedPlaylistTitle: String(config.targetWatchedPlaylistTitle || 'Watched Archive').slice(0, 120),
    scheduleEnabled: Boolean(config.scheduleEnabled),
    scheduleTime,
    autoCheckMidnightPtOnly: Boolean(config.autoCheckMidnightPtOnly),
    autoCleanupEmptySource: Boolean(config.autoCleanupEmptySource),
    channelFilterMode,
    bellChannelIds: (Array.isArray(config.bellChannelIds) ? config.bellChannelIds : [])
      .filter((id): id is string => typeof id === 'string' && id.length <= 128)
      .slice(0, 500),
    bellChannels: sanitizeChannels(config.bellChannels || []),
    excludedChannelIds: (Array.isArray(config.excludedChannelIds) ? config.excludedChannelIds : [])
      .filter((id): id is string => typeof id === 'string' && id.length <= 128)
      .slice(0, 500),
    pinnedPlaylistIds: (Array.isArray(config.pinnedPlaylistIds) ? config.pinnedPlaylistIds : [])
      .filter((id): id is string => typeof id === 'string' && id.length <= 128)
      .slice(0, 2000),
    hiddenVideoIds: (Array.isArray(config.hiddenVideoIds) ? config.hiddenVideoIds : [])
      .filter((id): id is string => typeof id === 'string' && id.length > 0 && id.length <= 64)
      .slice(0, 1000),
    watchedVideoIds: (Array.isArray(config.watchedVideoIds) ? config.watchedVideoIds : [])
      .filter((id): id is string => typeof id === 'string' && id.length > 0 && id.length <= 64)
      .slice(0, 1000),
    lastScheduledRunDate: String(config.lastScheduledRunDate || '').slice(0, 20),
    lastYouTubeSyncAt: String(lastYouTubeSyncAt || '').slice(0, 40),
  };
}

export async function loadBellFoldersFromFirestore(
  uid: string
): Promise<BellChannelFolder[]> {
  if (!auth.currentUser || auth.currentUser.uid !== uid || !VALID_ID_REGEX.test(uid)) {
    return [];
  }

  const foldersPath = `users/${uid}/bellFolders`;
  let folderDocs;
  try {
    const q = query(
      collection(db, 'users', uid, 'bellFolders'),
      where('ownerId', '==', uid),
      limit(100)
    );
    folderDocs = await getDocs(q);
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, foldersPath);
  }

  const folders: BellChannelFolder[] = folderDocs.docs.map((d) => {
    const data = d.data() as Record<string, unknown>;
    const rawUpdated = data.updatedAt as { toDate?: () => Date } | string | undefined;
    let updatedAt = new Date().toISOString();
    if (rawUpdated && typeof rawUpdated === 'object' && typeof rawUpdated.toDate === 'function') {
      updatedAt = rawUpdated.toDate().toISOString();
    } else if (typeof rawUpdated === 'string' && rawUpdated) {
      updatedAt = rawUpdated;
    }

    return {
      id: String(data.id || d.id),
      name: String(data.name || 'Untitled Folder'),
      channels: sanitizeChannels(
        Array.isArray(data.channels) ? (data.channels as YouTubeSubscriptionChannel[]) : []
      ),
      updatedAt,
    };
  });

  folders.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true }));
  return folders;
}

export async function loadUserStateFromFirestore(uid: string): Promise<{
  config: AutomationConfig;
  playlists: PersistedPlaylistSnapshot[];
  bellFolders: BellChannelFolder[];
  lastYouTubeSyncAt: string | null;
} | null> {
  if (!auth.currentUser || auth.currentUser.uid !== uid || !VALID_ID_REGEX.test(uid)) {
    return null;
  }

  const userPath = `users/${uid}`;
  let userSnap;
  try {
    userSnap = await getDoc(doc(db, 'users', uid));
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, userPath);
  }

  if (!userSnap.exists()) {
    return null;
  }

  const raw = userSnap.data() as Record<string, unknown>;
  const config: AutomationConfig = {
    storageMode: raw.storageMode === 'youtube' ? 'youtube' : 'local',
    playlistTemplate:
      typeof raw.playlistTemplate === 'string' && raw.playlistTemplate
        ? raw.playlistTemplate
        : 'Daily Feed · {{date}}',
    dateFormat: VALID_DATE_FORMATS.has(raw.dateFormat as DateFormatOption)
      ? (raw.dateFormat as DateFormatOption)
      : 'YYYY-MM-DD',
    timezone: typeof raw.timezone === 'string' && raw.timezone ? raw.timezone : 'America/Los_Angeles',
    lookbackHours: typeof raw.lookbackHours === 'number' ? raw.lookbackHours : 24,
    playlistPrivacy: VALID_PRIVACY.has(raw.playlistPrivacy as PlaylistPrivacy)
      ? (raw.playlistPrivacy as PlaylistPrivacy)
      : 'private',
    targetWatchedPlaylistId:
      typeof raw.targetWatchedPlaylistId === 'string' ? raw.targetWatchedPlaylistId : '',
    targetWatchedPlaylistTitle:
      typeof raw.targetWatchedPlaylistTitle === 'string'
        ? raw.targetWatchedPlaylistTitle
        : 'Watched Archive',
    scheduleEnabled: Boolean(raw.scheduleEnabled),
    scheduleTime: typeof raw.scheduleTime === 'string' ? raw.scheduleTime : '00:05',
    autoCheckMidnightPtOnly:
      typeof raw.autoCheckMidnightPtOnly === 'boolean' ? raw.autoCheckMidnightPtOnly : true,
    autoCleanupEmptySource: Boolean(raw.autoCleanupEmptySource),
    channelFilterMode: raw.channelFilterMode === 'all_except_excluded' ? 'all_except_excluded' : 'bell_only',
    bellChannelIds: Array.isArray(raw.bellChannelIds) ? (raw.bellChannelIds as string[]) : [],
    bellChannels: Array.isArray(raw.bellChannels)
      ? (raw.bellChannels as YouTubeSubscriptionChannel[])
      : [],
    excludedChannelIds: Array.isArray(raw.excludedChannelIds)
      ? (raw.excludedChannelIds as string[])
      : [],
    pinnedPlaylistIds: Array.isArray(raw.pinnedPlaylistIds)
      ? (raw.pinnedPlaylistIds as string[])
      : [],
    hiddenVideoIds: Array.isArray(raw.hiddenVideoIds)
      ? (raw.hiddenVideoIds as string[])
      : [],
    watchedVideoIds: Array.isArray(raw.watchedVideoIds)
      ? (raw.watchedVideoIds as string[])
      : [],
    lastScheduledRunDate:
      typeof raw.lastScheduledRunDate === 'string' && raw.lastScheduledRunDate
        ? raw.lastScheduledRunDate
        : null,
  };

  const playlistsPath = `users/${uid}/playlists`;
  let playlistDocs;
  try {
    const q = query(
      collection(db, 'users', uid, 'playlists'),
      where('ownerId', '==', uid),
      limit(500)
    );
    playlistDocs = await getDocs(q);
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, playlistsPath);
  }

  const playlists: PersistedPlaylistSnapshot[] = playlistDocs.docs.map((d) => {
    const data = d.data() as Record<string, unknown>;
    const rawItems = Array.isArray(data.items) ? (data.items as YouTubeVideoItem[]) : [];
    const storageSource: StorageMode =
      data.storageSource === 'youtube' || (!String(d.id).startsWith('loc_') && data.storageSource !== 'local')
        ? 'youtube'
        : 'local';
    const itemCount =
      typeof data.itemCount === 'number' && data.itemCount >= 0
        ? data.itemCount
        : rawItems.length;
    return {
      id: String(data.id || d.id),
      title: String(data.title || 'Untitled Playlist'),
      description: String(data.description || ''),
      privacyStatus: VALID_PRIVACY.has(data.privacyStatus as PlaylistPrivacy)
        ? (data.privacyStatus as PlaylistPrivacy)
        : 'private',
      publishedAt: String(data.publishedAt || new Date().toISOString()),
      thumbnailUrl: String(data.thumbnailUrl || ''),
      isDailyGenerated: Boolean(data.isDailyGenerated),
      storageSource,
      itemCount,
      items: rawItems,
    };
  });

  const bellFolders = await loadBellFoldersFromFirestore(uid);

  const lastYouTubeSyncAt =
    typeof raw.lastYouTubeSyncAt === 'string' && raw.lastYouTubeSyncAt
      ? raw.lastYouTubeSyncAt
      : null;

  return { config, playlists, bellFolders, lastYouTubeSyncAt };
}

export async function saveBellFolderToFirestore(
  uid: string,
  folder: { id: string; name: string; channels: YouTubeSubscriptionChannel[] },
  fallbackConfig?: AutomationConfig
): Promise<BellChannelFolder | null> {
  if (
    !auth.currentUser ||
    auth.currentUser.uid !== uid ||
    !auth.currentUser.emailVerified ||
    !VALID_ID_REGEX.test(uid) ||
    !VALID_ID_REGEX.test(folder.id)
  ) {
    return null;
  }

  const userDocRef = doc(db, 'users', uid);
  const userPath = `users/${uid}`;
  let userExists = false;
  try {
    const existingUser = await getDoc(userDocRef);
    userExists = existingUser.exists();
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, userPath);
  }

  if (!userExists && fallbackConfig) {
    try {
      await setDoc(userDocRef, {
        ownerId: uid,
        ...buildConfigFields(fallbackConfig, null),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } catch (error) {
      handleFirestoreError(error, OperationType.CREATE, userPath);
    }
  }

  const cleanName = folder.name.trim().slice(0, 100) || 'Untitled Folder';
  const cleanChannels = sanitizeChannels(folder.channels || []);
  const folderPath = `users/${uid}/bellFolders/${folder.id}`;
  const folderRef = doc(db, 'users', uid, 'bellFolders', folder.id);

  let exists = false;
  try {
    const snap = await getDoc(folderRef);
    exists = snap.exists();
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, folderPath);
  }

  if (exists) {
    try {
      await updateDoc(folderRef, {
        name: cleanName,
        channels: cleanChannels,
        updatedAt: serverTimestamp(),
      });
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, folderPath);
    }
  } else {
    try {
      await setDoc(folderRef, {
        ownerId: uid,
        id: folder.id,
        name: cleanName,
        channels: cleanChannels,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } catch (error) {
      handleFirestoreError(error, OperationType.CREATE, folderPath);
    }
  }

  return {
    id: folder.id,
    name: cleanName,
    channels: cleanChannels,
    updatedAt: new Date().toISOString(),
  };
}

export async function deleteBellFolderFromFirestore(
  uid: string,
  folderId: string
): Promise<void> {
  if (
    !auth.currentUser ||
    auth.currentUser.uid !== uid ||
    !auth.currentUser.emailVerified ||
    !VALID_ID_REGEX.test(uid) ||
    !VALID_ID_REGEX.test(folderId)
  ) {
    return;
  }

  const folderPath = `users/${uid}/bellFolders/${folderId}`;
  try {
    await deleteDoc(doc(db, 'users', uid, 'bellFolders', folderId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, folderPath);
  }
}

export async function saveFullStateToFirestore(
  uid: string,
  snapshot: {
    config: AutomationConfig;
    playlists: PersistedPlaylistSnapshot[];
    lastYouTubeSyncAt: string | null;
  }
): Promise<void> {
  if (!auth.currentUser || auth.currentUser.uid !== uid || !VALID_ID_REGEX.test(uid)) {
    return;
  }
  if (!auth.currentUser.emailVerified) {
    return;
  }

  const userDocRef = doc(db, 'users', uid);
  const userPath = `users/${uid}`;
  const configFields = buildConfigFields(snapshot.config, snapshot.lastYouTubeSyncAt);

  let userExists = false;
  try {
    const existingUser = await getDoc(userDocRef);
    userExists = existingUser.exists();
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, userPath);
  }

  if (!userExists) {
    try {
      await setDoc(userDocRef, {
        ownerId: uid,
        ...configFields,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } catch (error) {
      handleFirestoreError(error, OperationType.CREATE, userPath);
    }
  } else {
    try {
      await updateDoc(userDocRef, {
        ...configFields,
        updatedAt: serverTimestamp(),
      });
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, userPath);
    }
  }

  const playlistsPath = `users/${uid}/playlists`;
  let existingDocs;
  try {
    const q = query(
      collection(db, 'users', uid, 'playlists'),
      where('ownerId', '==', uid),
      limit(500)
    );
    existingDocs = await getDocs(q);
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, playlistsPath);
  }

  const existingIds = new Set(existingDocs.docs.map((d) => d.id));
  const nextIds = new Set<string>();

  for (const pl of snapshot.playlists) {
    if (!VALID_ID_REGEX.test(pl.id)) continue;
    nextIds.add(pl.id);

    const plPath = `users/${uid}/playlists/${pl.id}`;
    const plRef = doc(db, 'users', uid, 'playlists', pl.id);
    const items = sanitizeVideoItems(pl.items || []);
    const rawCount =
      typeof pl.itemCount === 'number' && pl.itemCount >= 0
        ? pl.itemCount
        : Array.isArray(pl.items)
        ? pl.items.length
        : items.length;
    const itemCount = Math.max(0, Math.min(50000, rawCount));
    const privacyStatus: PlaylistPrivacy = VALID_PRIVACY.has(pl.privacyStatus)
      ? pl.privacyStatus
      : 'private';
    const storageSource: StorageMode =
      pl.storageSource === 'youtube' ? 'youtube' : 'local';

    const mutableFields = {
      title: (pl.title || 'Untitled Playlist').trim().slice(0, 160) || 'Untitled Playlist',
      description: String(pl.description || '').slice(0, 600),
      privacyStatus,
      publishedAt: String(pl.publishedAt || new Date().toISOString()).slice(0, 64),
      thumbnailUrl: String(pl.thumbnailUrl || items[0]?.thumbnailUrl || '').slice(0, 500),
      isDailyGenerated: Boolean(pl.isDailyGenerated),
      storageSource,
      itemCount,
      items,
      updatedAt: serverTimestamp(),
    };

    if (existingIds.has(pl.id)) {
      try {
        await updateDoc(plRef, mutableFields);
      } catch (error) {
        handleFirestoreError(error, OperationType.UPDATE, plPath);
      }
    } else {
      try {
        await setDoc(plRef, {
          ownerId: uid,
          id: pl.id,
          ...mutableFields,
          createdAt: serverTimestamp(),
        });
      } catch (error) {
        handleFirestoreError(error, OperationType.CREATE, plPath);
      }
    }
  }

  for (const existingDoc of existingDocs.docs) {
    if (!nextIds.has(existingDoc.id)) {
      const delPath = `users/${uid}/playlists/${existingDoc.id}`;
      try {
        await deleteDoc(doc(db, 'users', uid, 'playlists', existingDoc.id));
      } catch (error) {
        handleFirestoreError(error, OperationType.DELETE, delPath);
      }
    }
  }
}
