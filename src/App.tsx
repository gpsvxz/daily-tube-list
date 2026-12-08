import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { User } from 'firebase/auth';
import {
  ArrowUpDown,
  Bell,
  Calendar,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Database,
  ListVideo,
  Loader2,
  LogOut,
  PanelLeftClose,
  PanelLeftOpen,
  Pin,
  Play,
  RefreshCw,
  Search,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { ApiCostConfirmModal } from './components/ApiCostConfirmModal';
import { AutomationView } from './components/AutomationView';
import { BackgroundRunsView } from './components/BackgroundRunsView';
import { BellBackfillModal } from './components/BellBackfillModal';
import { EmptyCleanupView } from './components/EmptyCleanupView';
import { ErrorGuideBanner } from './components/ErrorGuideBanner';
import { NotificationsView } from './components/NotificationsView';
import { PlaylistsView } from './components/PlaylistsView';
import { SyncDaysModal } from './components/SyncDaysModal';
import { VideoPlayerModal } from './components/VideoPlayerModal';
import {
  ApiAuthError,
  applyYouTubeSyncApi,
  createPlaylistApi,
  deleteEntirePlaylistApi,
  exportLocalPlaylistToYouTubeApi,
  fetchDashboard,
  fetchFullStateSnapshotApi,
  fetchPlaylistItems,
  fetchTasks,
  hydrateStateApi,
  previewYouTubeSyncApi,
  registerSession,
  togglePlaylistPinApi,
  triggerDailySync,
  triggerDeleteEmptyPlaylists,
  triggerMoveVideos,
  triggerRemoveVideos,
  triggerSyncSelectedDays,
  updateConfig,
} from './lib/api';
import { clearInMemoryToken, googleSignIn, initAuth, logout } from './lib/auth';
import {
  estimateCreatePlaylistCost,
  estimateDailySyncCost,
  estimateExportLocalToYouTubeCost,
  estimateLoadOrRefreshPlaylistCost,
  estimateMoveVideosCost,
  estimateSyncSelectedDaysCost,
  estimateSyncYouTubePreviewCost,
  isLocalPlaylist,
  type ApiCostEstimate,
} from './lib/apiCost';
import { explainError, type FriendlyError } from './lib/errorGuide';
import {
  deleteBellFolderFromFirestore,
  loadUserStateFromFirestore,
  saveBellFolderToFirestore,
  saveFullStateToFirestore,
} from './lib/firestoreStore';
import {
  isValidPlaylistSortOption,
  PLAYLIST_SORT_OPTIONS,
  sortPlaylists,
  type PlaylistSortOption,
} from './lib/playlistSort';
import {
  isValidVideoSortOption,
  sortVideoItems,
  type VideoSortOption,
} from './lib/videoSort';
import type {
  AutomationConfig,
  BackgroundJob,
  BellBackfillApplyResult,
  BellChannelFolder,
  QuotaUsageSummary,
  YouTubePlaylistSummary,
  YouTubeSubscriptionChannel,
  YouTubeSyncPreviewPayload,
  YouTubeVideoItem,
} from './types';

type ActiveTab = 'playlists' | 'notifications' | 'automation' | 'cleanup' | 'runs';

function GoogleSignInButton({
  onClick,
  disabled,
  label = 'Sign in with Google',
}: {
  onClick: () => void;
  disabled?: boolean;
  label?: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className="gsi-material-button"
    >
      <div className="gsi-material-button-content-wrapper">
        <div className="gsi-material-button-icon">
          <svg
            version="1.1"
            xmlns="http://www.w3.org/2000/svg"
            viewBox="0 0 48 48"
            style={{ display: 'block' }}
          >
            <path
              fill="#EA4335"
              d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"
            />
            <path
              fill="#4285F4"
              d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"
            />
            <path
              fill="#FBBC05"
              d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"
            />
            <path
              fill="#34A853"
              d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"
            />
            <path fill="none" d="M0 0h48v48H0z" />
          </svg>
        </div>
        <span className="gsi-material-button-contents">{label}</span>
      </div>
    </button>
  );
}

export default function App() {
  const [needsAuth, setNeedsAuth] = useState(true);
  const [user, setUser] = useState<User | null>(null);
  const [isLoggingIn, setIsLoggingIn] = useState(false);

  const [activeTab, setActiveTab] = useState<ActiveTab>('playlists');
  const [playlists, setPlaylists] = useState<YouTubePlaylistSummary[]>([]);
  const [selectedPlaylistId, setSelectedPlaylistId] = useState<string>('');
  const [playlistSearch, setPlaylistSearch] = useState('');
  const [playlistSort, setPlaylistSort] = useState<PlaylistSortOption>(() => {
    try {
      const saved = window.localStorage.getItem('queueday_playlist_sort');
      return isValidPlaylistSortOption(saved) ? saved : 'default';
    } catch {
      return 'default';
    }
  });
  const handleChangePlaylistSort = useCallback((nextSort: PlaylistSortOption) => {
    setPlaylistSort(nextSort);
    try {
      window.localStorage.setItem('queueday_playlist_sort', nextSort);
    } catch {
      // Ignore storage quota errors
    }
  }, []);

  const [items, setItems] = useState<YouTubeVideoItem[]>([]);
  const [videoSort, setVideoSort] = useState<VideoSortOption>(() => {
    try {
      const saved = window.localStorage.getItem('queueday_video_sort');
      return isValidVideoSortOption(saved) ? saved : 'playlist';
    } catch {
      return 'playlist';
    }
  });
  const handleChangeVideoSort = useCallback((nextSort: VideoSortOption) => {
    setVideoSort(nextSort);
    try {
      window.localStorage.setItem('queueday_video_sort', nextSort);
    } catch {
      // Ignore storage quota errors
    }
  }, []);
  const sortedItems = useMemo(() => sortVideoItems(items, videoSort), [items, videoSort]);

  const [isLoadingDashboard, setIsLoadingDashboard] = useState(false);
  const [isLoadingItems, setIsLoadingItems] = useState(false);

  const [config, setConfig] = useState<AutomationConfig | null>(null);
  const [quotaUsage, setQuotaUsage] = useState<QuotaUsageSummary | null>(null);
  const [lastYouTubeSyncAt, setLastYouTubeSyncAt] = useState<string | null>(null);
  const [previewPlaylistName, setPreviewPlaylistName] = useState('Daily Feed · 2026-12-06');
  const [jobs, setJobs] = useState<BackgroundJob[]>([]);

  const [targetPlaylistId, setTargetPlaylistId] = useState('');
  const [activePlayerVideo, setActivePlayerVideo] = useState<YouTubeVideoItem | null>(null);
  const [playerQueueOverride, setPlayerQueueOverride] = useState<YouTubeVideoItem[] | null>(null);
  const [syncDaysOpen, setSyncDaysOpen] = useState(false);
  const [bellBackfillOpen, setBellBackfillOpen] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [isMutating, setIsMutating] = useState(false);
  const [isLoadingFirebase, setIsLoadingFirebase] = useState(false);
  const [bellFolders, setBellFolders] = useState<BellChannelFolder[]>([]);
  const [isSyncingBellFirebase, setIsSyncingBellFirebase] = useState(false);
  const [syncPreviewModal, setSyncPreviewModal] = useState<YouTubeSyncPreviewPayload | null>(null);
  const [selectedPushLocalIds, setSelectedPushLocalIds] = useState<string[]>([]);
  const [isApplyingSync, setIsApplyingSync] = useState(false);

  const [apiConfirmState, setApiConfirmState] = useState<{
    estimate: ApiCostEstimate;
    resolve: (accepted: boolean) => void;
  } | null>(null);

  const playlistsRef = useRef<YouTubePlaylistSummary[]>(playlists);
  playlistsRef.current = playlists;

  const confirmApiUsage = useCallback((estimate: ApiCostEstimate): Promise<boolean> => {
    if (estimate.estimatedUnits <= 0) {
      return Promise.resolve(true);
    }
    return new Promise((resolve) => {
      setApiConfirmState((prev) => {
        if (prev) prev.resolve(false);
        return { estimate, resolve };
      });
    });
  }, []);

  const [banner, setBanner] = useState<
    | { type: 'success'; message: string }
    | { type: 'error'; error: FriendlyError }
    | null
  >(null);

  const notify = useCallback((messageOrError: unknown, type: 'success' | 'error') => {
    if (type === 'success') {
      setBanner({ type: 'success', message: String(messageOrError) });
    } else {
      setBanner({ type: 'error', error: explainError(messageOrError) });
    }
  }, []);

  const handleAuthError = useCallback((err: unknown) => {
    if (err instanceof ApiAuthError) {
      clearInMemoryToken();
      setNeedsAuth(true);
      setBanner({ type: 'error', error: explainError(err) });
      return true;
    }
    return false;
  }, []);

  const loadPlaylistVideos = useCallback(
    async (playlistId: string, refresh = false, skipConfirm = false) => {
      if (!playlistId) {
        setItems([]);
        return;
      }
      const pl = playlistsRef.current.find((p) => p.id === playlistId);
      if (!skipConfirm && pl) {
        const est = estimateLoadOrRefreshPlaylistCost(pl, refresh);
        if (est.estimatedUnits > 0) {
          const ok = await confirmApiUsage(est);
          if (!ok) return;
        }
      }

      setIsLoadingItems(true);
      try {
        const res = await fetchPlaylistItems(playlistId, refresh);
        setItems(res.items);
        if (pl && !isLocalPlaylist(pl)) {
          let maxMs = Date.parse(pl.updatedAt || pl.publishedAt || '') || 0;
          for (const item of res.items) {
            const t = Date.parse(item.addedAt || '') || Date.parse(item.publishedAt || '') || 0;
            if (Number.isFinite(t) && t > maxMs) {
              maxMs = t;
            }
          }
          const nextUpdatedAt = maxMs > 0 ? new Date(maxMs).toISOString() : pl.updatedAt || pl.publishedAt;
          setPlaylists((prev) =>
            prev.map((p) =>
              p.id === playlistId
                ? {
                    ...p,
                    itemsLoaded: true,
                    itemCount: Math.max(p.itemCount, res.items.length),
                    updatedAt: nextUpdatedAt,
                  }
                : p
            )
          );
          if (refresh || pl.itemsLoaded === false) {
            void fetchDashboard()
              .then((dash) => setQuotaUsage(dash.quotaUsage))
              .catch(() => {});
          }
        }
      } catch (err) {
        if (!handleAuthError(err)) {
          notify(err, 'error');
        }
      } finally {
        setIsLoadingItems(false);
      }
    },
    [confirmApiUsage, handleAuthError, notify]
  );

  const persistToFirestore = useCallback(
    async (uidOverride?: string) => {
      const uid = uidOverride || user?.uid;
      if (!uid) return;
      try {
        const snapshot = await fetchFullStateSnapshotApi();
        await saveFullStateToFirestore(uid, snapshot);
      } catch (err) {
        console.error('Failed to persist state to Firebase Firestore:', err);
      }
    },
    [user?.uid]
  );

  const refreshDashboard = useCallback(async () => {
    setIsLoadingDashboard(true);
    try {
      const data = await fetchDashboard();
      setPlaylists(data.playlists);
      setConfig(data.config);
      setJobs(data.jobs);
      setQuotaUsage(data.quotaUsage);
      setLastYouTubeSyncAt(data.lastYouTubeSyncAt || null);
      setPreviewPlaylistName(data.previewPlaylistName);
      if (data.config.targetWatchedPlaylistId) {
        setTargetPlaylistId(data.config.targetWatchedPlaylistId);
      }

      setSelectedPlaylistId((prev) => {
        if (prev && data.playlists.some((p) => p.id === prev)) {
          return prev;
        }
        const daily = data.playlists.find((p) => p.isDailyGenerated);
        return daily?.id || data.playlists[0]?.id || '';
      });
    } catch (err) {
      if (!handleAuthError(err)) {
        notify(err, 'error');
      }
    } finally {
      setIsLoadingDashboard(false);
    }
  }, [handleAuthError, notify]);

  const hydrateFromFirestoreAndLoad = useCallback(
    async (authedUser: User) => {
      try {
        const session = await registerSession();
        setQuotaUsage(session.quotaUsage);

        const fsState = await loadUserStateFromFirestore(authedUser.uid);
        if (fsState) {
          setBellFolders(fsState.bellFolders || []);
          await hydrateStateApi(fsState);
        } else {
          setBellFolders([]);
          const localTz = Intl.DateTimeFormat().resolvedOptions().timeZone;
          if (session.config.timezone === 'UTC' && localTz && localTz !== 'UTC') {
            await updateConfig({ timezone: localTz });
          }
        }

        await refreshDashboard();

        if (!fsState) {
          await persistToFirestore(authedUser.uid);
        }
      } catch (err) {
        if (!handleAuthError(err)) {
          notify(err, 'error');
        }
      }
    },
    [handleAuthError, notify, persistToFirestore, refreshDashboard]
  );

  const handleLoadFromFirebase = useCallback(async () => {
    if (!user?.uid) {
      notify('Please sign in with Google before loading from Firebase.', 'error');
      return;
    }
    setIsLoadingFirebase(true);
    setIsLoadingDashboard(true);
    try {
      const fsState = await loadUserStateFromFirestore(user.uid);
      if (!fsState) {
        notify(
          'No saved data found in Firebase Firestore yet for this account.',
          'error'
        );
        return;
      }

      setBellFolders(fsState.bellFolders || []);
      await hydrateStateApi(fsState);
      const data = await fetchDashboard();
      setPlaylists(data.playlists);
      setConfig(data.config);
      setJobs(data.jobs);
      setQuotaUsage(data.quotaUsage);
      setLastYouTubeSyncAt(data.lastYouTubeSyncAt || null);
      setPreviewPlaylistName(data.previewPlaylistName);
      if (data.config.targetWatchedPlaylistId) {
        setTargetPlaylistId(data.config.targetWatchedPlaylistId);
      }

      const nextSelectedId =
        selectedPlaylistId && data.playlists.some((p) => p.id === selectedPlaylistId)
          ? selectedPlaylistId
          : data.playlists.find((p) => p.isDailyGenerated)?.id ||
            data.playlists[0]?.id ||
            '';
      setSelectedPlaylistId(nextSelectedId);

      if (nextSelectedId) {
        const selectedSummary = data.playlists.find((p) => p.id === nextSelectedId);
        if (
          selectedSummary &&
          (isLocalPlaylist(selectedSummary) || selectedSummary.itemsLoaded !== false)
        ) {
          const res = await fetchPlaylistItems(nextSelectedId, false);
          setItems(res.items);
        } else {
          setItems([]);
        }
      } else {
        setItems([]);
      }

      const cachedVideoCount = fsState.playlists.reduce(
        (sum, pl) => sum + (Array.isArray(pl.items) ? pl.items.length : 0),
        0
      );
      notify(
        `Loaded ${fsState.playlists.length} playlist(s) (${cachedVideoCount.toLocaleString()} cached video${cachedVideoCount === 1 ? '' : 's'}), ${(fsState.bellFolders || []).length} bell folder(s), and settings from Firebase (0 YouTube API units).`,
        'success'
      );
    } catch (err) {
      if (!handleAuthError(err)) {
        notify(err, 'error');
      }
    } finally {
      setIsLoadingDashboard(false);
      setIsLoadingFirebase(false);
    }
  }, [user?.uid, selectedPlaylistId, handleAuthError, notify]);

  const handleSaveBellFolder = useCallback(
    async (
      name: string,
      channels: YouTubeSubscriptionChannel[],
      existingId?: string
    ): Promise<BellChannelFolder | null> => {
      if (!user?.uid) {
        notify('Please sign in with Google before saving bell folders to Firebase.', 'error');
        return null;
      }
      const folderId =
        existingId ||
        `bf_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
      try {
        const saved = await saveBellFolderToFirestore(
          user.uid,
          { id: folderId, name, channels },
          config || undefined
        );
        if (!saved) {
          notify('Could not save folder to Firebase.', 'error');
          return null;
        }
        setBellFolders((prev) => {
          const next = prev.some((f) => f.id === saved.id)
            ? prev.map((f) => (f.id === saved.id ? saved : f))
            : [...prev, saved];
          return next.sort((a, b) =>
            a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true })
          );
        });
        notify(
          `${existingId ? 'Updated' : 'Saved'} bell folder "${saved.name}" (${saved.channels.length} channel${saved.channels.length === 1 ? '' : 's'}) in Firebase.`,
          'success'
        );
        return saved;
      } catch (err) {
        notify(err, 'error');
        return null;
      }
    },
    [user?.uid, config, notify]
  );

  const handleDeleteBellFolder = useCallback(
    async (folderId: string): Promise<void> => {
      if (!user?.uid) return;
      const target = bellFolders.find((f) => f.id === folderId);
      try {
        await deleteBellFolderFromFirestore(user.uid, folderId);
        setBellFolders((prev) => prev.filter((f) => f.id !== folderId));
        notify(
          `Deleted bell folder${target ? ` "${target.name}"` : ''} from Firebase.`,
          'success'
        );
      } catch (err) {
        notify(err, 'error');
      }
    },
    [user?.uid, bellFolders, notify]
  );

  const handleActivateBellChannels = useCallback(
    async (
      channels: YouTubeSubscriptionChannel[],
      options?: { merge?: boolean; folderName?: string; folderNames?: string[] }
    ): Promise<AutomationConfig | null> => {
      try {
        const mergedMap = new Map<string, YouTubeSubscriptionChannel>();
        if (options?.merge && config) {
          for (const ch of config.bellChannels || []) {
            mergedMap.set(ch.channelId, ch);
          }
          for (const id of config.bellChannelIds || []) {
            if (!mergedMap.has(id)) {
              mergedMap.set(id, {
                channelId: id,
                title: id,
                description: '',
                thumbnailUrl: '',
              });
            }
          }
        }
        for (const ch of channels) {
          if (ch.channelId) mergedMap.set(ch.channelId, ch);
        }

        const nextChannels = [...mergedMap.values()].slice(0, 500);
        const nextIds = nextChannels.map((c) => c.channelId);

        const res = await updateConfig({
          channelFilterMode: 'bell_only',
          bellChannelIds: nextIds,
          bellChannels: nextChannels,
        });
        setConfig(res.config);
        setQuotaUsage(res.quotaUsage);
        setPreviewPlaylistName(res.previewPlaylistName);
        await persistToFirestore();

        const names = options?.folderNames?.filter(Boolean);
        if (names && names.length > 1) {
          const preview = names.slice(0, 3).map((n) => `"${n}"`).join(', ');
          const extra = names.length > 3 ? ` +${names.length - 3} more` : '';
          notify(
            `${options?.merge ? 'Merged' : 'Loaded'} ${names.length} folders (${preview}${extra}) — ${nextIds.length} active bell channel${nextIds.length === 1 ? '' : 's'} saved to Firebase (0 API units).`,
            'success'
          );
        } else {
          const singleName = names?.[0] || options?.folderName;
          if (singleName) {
            notify(
              `${options?.merge ? 'Merged' : 'Loaded'} folder "${singleName}" (${nextIds.length} active bell channel${nextIds.length === 1 ? '' : 's'}) and saved to Firebase (0 API units).`,
              'success'
            );
          } else {
            notify(
              `Saved ${nextIds.length} active notification-bell channel${nextIds.length === 1 ? '' : 's'} to Firebase (0 API units).`,
              'success'
            );
          }
        }
        return res.config;
      } catch (err) {
        if (!handleAuthError(err)) {
          notify(err, 'error');
        }
        return null;
      }
    },
    [config, handleAuthError, notify, persistToFirestore]
  );

  const handleReloadBellFromFirebase = useCallback(async (): Promise<void> => {
    if (!user?.uid) {
      notify('Please sign in with Google before loading bell data from Firebase.', 'error');
      return;
    }
    setIsSyncingBellFirebase(true);
    try {
      const fsState = await loadUserStateFromFirestore(user.uid);
      if (!fsState) {
        notify('No saved notification bell data found in Firebase yet.', 'error');
        return;
      }
      setBellFolders(fsState.bellFolders || []);
      const res = await updateConfig({
        channelFilterMode: fsState.config.channelFilterMode,
        bellChannelIds: fsState.config.bellChannelIds,
        bellChannels: fsState.config.bellChannels,
        excludedChannelIds: fsState.config.excludedChannelIds,
      });
      setConfig(res.config);
      setQuotaUsage(res.quotaUsage);
      setPreviewPlaylistName(res.previewPlaylistName);
      notify(
        `Loaded ${fsState.config.bellChannelIds.length} active bell channel(s) and ${(fsState.bellFolders || []).length} folder(s) from Firebase (0 API units).`,
        'success'
      );
    } catch (err) {
      if (!handleAuthError(err)) {
        notify(err, 'error');
      }
    } finally {
      setIsSyncingBellFirebase(false);
    }
  }, [user?.uid, handleAuthError, notify]);

  const loginFlowActiveRef = useRef(false);
  const bootedUidRef = useRef<string | null>(null);

  useEffect(() => {
    const unsub = initAuth(
      (authedUser) => {
        setUser(authedUser);
        setNeedsAuth(false);
        if (!loginFlowActiveRef.current && bootedUidRef.current !== authedUser.uid) {
          bootedUidRef.current = authedUser.uid;
          void hydrateFromFirestoreAndLoad(authedUser);
        }
      },
      () => {
        bootedUidRef.current = null;
        setNeedsAuth(true);
      }
    );
    return () => unsub();
  }, [hydrateFromFirestoreAndLoad]);

  useEffect(() => {
    if (!needsAuth && selectedPlaylistId) {
      const pl = playlistsRef.current.find((p) => p.id === selectedPlaylistId);
      if (pl && !isLocalPlaylist(pl) && pl.itemsLoaded === false) {
        // Uncached YouTube playlist: don't consume API units automatically without confirmation
        setItems([]);
        return;
      }
      void loadPlaylistVideos(selectedPlaylistId, false, true);
    } else if (!selectedPlaylistId) {
      setItems([]);
    }
  }, [needsAuth, selectedPlaylistId, loadPlaylistVideos]);

  // Poll background tasks when any job is active
  const hasRunningJobs = useMemo(
    () => jobs.some((j) => j.status === 'queued' || j.status === 'running'),
    [jobs]
  );

  const prevRunningRef = useRef(false);
  useEffect(() => {
    if (needsAuth) return;

    if (prevRunningRef.current && !hasRunningJobs) {
      const latestFailed = jobs.find((j) => j.status === 'failed' && j.error);
      if (latestFailed?.error) {
        notify(latestFailed.error, 'error');
      }
      void refreshDashboard().then(() => persistToFirestore());
      if (selectedPlaylistId) {
        void loadPlaylistVideos(selectedPlaylistId);
      }
    }
    prevRunningRef.current = hasRunningJobs;

    if (!hasRunningJobs) return;

    const timer = setInterval(async () => {
      try {
        const res = await fetchTasks();
        setJobs(res.jobs);
      } catch (err) {
        handleAuthError(err);
      }
    }, 1200);

    return () => clearInterval(timer);
  }, [
    needsAuth,
    hasRunningJobs,
    jobs,
    notify,
    refreshDashboard,
    persistToFirestore,
    loadPlaylistVideos,
    selectedPlaylistId,
    handleAuthError,
  ]);

  const handleLogin = async () => {
    setIsLoggingIn(true);
    loginFlowActiveRef.current = true;
    setBanner(null);
    try {
      const result = await googleSignIn();
      bootedUidRef.current = result.user.uid;
      setUser(result.user);
      setNeedsAuth(false);

      await hydrateFromFirestoreAndLoad(result.user);
    } catch (err) {
      notify(err, 'error');
    } finally {
      loginFlowActiveRef.current = false;
      setIsLoggingIn(false);
    }
  };

  const handleLogout = async () => {
    await logout();
    bootedUidRef.current = null;
    setUser(null);
    setNeedsAuth(true);
    setPlaylists([]);
    setItems([]);
    setJobs([]);
    setBellFolders([]);
    setSelectedPlaylistId('');
    setLastYouTubeSyncAt(null);
    setQuotaUsage(null);
  };

  const handleTogglePin = async (playlistId: string) => {
    try {
      const res = await togglePlaylistPinApi(playlistId);
      setConfig(res.config);
      await refreshDashboard();
      await persistToFirestore();
      notify('Updated pinned playlists.', 'success');
    } catch (err) {
      if (!handleAuthError(err)) {
        notify(err, 'error');
      }
    }
  };

  const handleDeleteEntirePlaylist = async (playlistId: string) => {
    setIsMutating(true);
    try {
      await deleteEntirePlaylistApi(playlistId);
      setSelectedPlaylistId('');
      await refreshDashboard();
      await persistToFirestore();
      notify('Successfully deleted playlist.', 'success');
    } catch (err) {
      if (!handleAuthError(err)) {
        notify(err, 'error');
      }
    } finally {
      setIsMutating(false);
    }
  };

  const handlePreviewSync = async () => {
    const confirmed = await confirmApiUsage(estimateSyncYouTubePreviewCost(playlists));
    if (!confirmed) return;

    setIsMutating(true);
    try {
      const res = await previewYouTubeSyncApi();
      setQuotaUsage(res.quotaUsage);

      if (res.appliedImmediately) {
        await refreshDashboard();
        await persistToFirestore();
        const r = res.appliedResult;
        notify(
          `Imported ${r?.playlistsImported ?? 0} playlist(s) and ${r?.videosImported ?? 0} video(s) from YouTube (${res.apiUnitsUsedSoFar} API unit${res.apiUnitsUsedSoFar === 1 ? '' : 's'} used). Saved to Firebase.`,
          'success'
        );
      } else {
        setSelectedPushLocalIds([]);
        setSyncPreviewModal(res);
      }
    } catch (err) {
      if (!handleAuthError(err)) {
        notify(err, 'error');
      }
    } finally {
      setIsMutating(false);
    }
  };

  const handleConfirmYouTubeSync = async () => {
    if (!syncPreviewModal) return;
    setIsApplyingSync(true);
    try {
      const result = await applyYouTubeSyncApi(selectedPushLocalIds);
      setQuotaUsage(result.quotaUsage);
      setLastYouTubeSyncAt(result.lastYouTubeSyncAt);
      setSyncPreviewModal(null);
      setSelectedPushLocalIds([]);

      await refreshDashboard();
      if (selectedPlaylistId) {
        await loadPlaylistVideos(selectedPlaylistId);
      }
      await persistToFirestore();

      const parts: string[] = [];
      if (result.playlistsImported > 0) parts.push(`${result.playlistsImported} new`);
      if (result.playlistsUpdated > 0) parts.push(`${result.playlistsUpdated} updated`);
      if (result.playlistsRemoved > 0) parts.push(`${result.playlistsRemoved} removed`);
      if (result.localPlaylistsPushed > 0) parts.push(`${result.localPlaylistsPushed} local pushed`);

      notify(
        `YouTube sync complete (${parts.length > 0 ? parts.join(', ') : 'synced'} · ${result.apiUnitsUsed} API unit${result.apiUnitsUsed === 1 ? '' : 's'} used). Saved to Firebase.`,
        'success'
      );
    } catch (err) {
      if (!handleAuthError(err)) {
        notify(err, 'error');
      }
    } finally {
      setIsApplyingSync(false);
    }
  };

  const handleTriggerDailySync = async () => {
    const confirmed = await confirmApiUsage(estimateDailySyncCost(config, playlists));
    if (!confirmed) return;

    setIsMutating(true);
    try {
      const { job } = await triggerDailySync();
      setJobs((prev) => [job, ...prev.filter((j) => j.id !== job.id)]);
      notify(
        'Daily subscription scan queued in background. Monitor progress in Background Runs.',
        'success'
      );
    } catch (err) {
      if (!handleAuthError(err)) {
        notify(err, 'error');
      }
    } finally {
      setIsMutating(false);
    }
  };

  const handleMoveVideos = async (
    itemsToMove: YouTubeVideoItem[],
    destinationPlaylistId: string,
    deleteEmptySource: boolean
  ) => {
    if (!selectedPlaylistId || itemsToMove.length === 0) return;
    setIsMutating(true);
    try {
      const { job } = await triggerMoveVideos({
        sourcePlaylistId: selectedPlaylistId,
        targetPlaylistId: destinationPlaylistId,
        items: itemsToMove.map((v) => ({
          playlistItemId: v.playlistItemId,
          videoId: v.videoId,
          title: v.title,
        })),
        deleteEmptySource,
      });
      setJobs((prev) => [job, ...prev.filter((j) => j.id !== job.id)]);
      // Optimistically remove from current list view while background task finishes
      const movedSet = new Set(itemsToMove.map((i) => i.playlistItemId));
      setItems((prev) => prev.filter((i) => !movedSet.has(i.playlistItemId)));
      notify(
        `Queued background move for ${itemsToMove.length} video(s).`,
        'success'
      );
    } catch (err) {
      if (!handleAuthError(err)) {
        notify(err, 'error');
      }
    } finally {
      setIsMutating(false);
    }
  };

  const handleTriggerSyncDays = async (
    dates: string[],
    createEmptyIfNone: boolean
  ): Promise<boolean> => {
    const confirmed = await confirmApiUsage(
      estimateSyncSelectedDaysCost(config, dates.length, playlists)
    );
    if (!confirmed) return false;

    setIsMutating(true);
    try {
      const { job } = await triggerSyncSelectedDays({ dates, createEmptyIfNone });
      setJobs((prev) => [job, ...prev.filter((j) => j.id !== job.id)]);
      notify(
        `Queued background playlist sync for ${dates.length} selected day(s).`,
        'success'
      );
      return true;
    } catch (err) {
      if (!handleAuthError(err)) {
        notify(err, 'error');
      }
      return true;
    } finally {
      setIsMutating(false);
    }
  };

  const handleRemoveVideos = async (
    itemsToRemove: YouTubeVideoItem[],
    deleteEmptySource: boolean
  ) => {
    if (!selectedPlaylistId || itemsToRemove.length === 0) return;
    setIsMutating(true);
    try {
      const { job } = await triggerRemoveVideos({
        sourcePlaylistId: selectedPlaylistId,
        items: itemsToRemove.map((v) => ({
          playlistItemId: v.playlistItemId,
          title: v.title,
        })),
        deleteEmptySource,
      });
      setJobs((prev) => [job, ...prev.filter((j) => j.id !== job.id)]);
      const removedSet = new Set(itemsToRemove.map((i) => i.playlistItemId));
      setItems((prev) => prev.filter((i) => !removedSet.has(i.playlistItemId)));
      notify(
        `Queued background removal for ${itemsToRemove.length} video(s).`,
        'success'
      );
    } catch (err) {
      if (!handleAuthError(err)) {
        notify(err, 'error');
      }
    } finally {
      setIsMutating(false);
    }
  };

  const handleMoveFromPlayer = async (
    video: YouTubeVideoItem,
    nextVideo: YouTubeVideoItem | null,
    destinationId: string
  ) => {
    const destId =
      destinationId ||
      targetPlaylistId ||
      playlists.find((p) => p.id !== selectedPlaylistId)?.id ||
      '';
    if (!destId) {
      notify('Choose a destination playlist before moving videos.', 'error');
      return;
    }

    const sourcePl = playlists.find((p) => p.id === selectedPlaylistId);
    const destPl = playlists.find((p) => p.id === destId);
    const moveEst = estimateMoveVideosCost(
      sourcePl,
      destPl,
      1,
      Boolean(config?.autoCleanupEmptySource),
      items.length
    );
    const confirmed = await confirmApiUsage(moveEst);
    if (!confirmed) return;

    await handleMoveVideos(
      [video],
      destId,
      Boolean(config?.autoCleanupEmptySource)
    );

    if (nextVideo) {
      setActivePlayerVideo(nextVideo);
    } else {
      setActivePlayerVideo(null);
    }
  };

  const handleDeleteEmptyPlaylists = async (playlistIds: string[]) => {
    setIsMutating(true);
    try {
      const { job } = await triggerDeleteEmptyPlaylists(playlistIds);
      setJobs((prev) => [job, ...prev.filter((j) => j.id !== job.id)]);
      notify(
        `Queued background deletion for ${playlistIds.length} empty playlist(s).`,
        'success'
      );
    } catch (err) {
      if (!handleAuthError(err)) {
        notify(err, 'error');
      }
    } finally {
      setIsMutating(false);
    }
  };

  const handleCreatePlaylist = async (title: string) => {
    const confirmed = await confirmApiUsage(
      estimateCreatePlaylistCost(config?.storageMode || 'local', title)
    );
    if (!confirmed) return null;

    try {
      const res = await createPlaylistApi({
        title,
        description: '[QueueDay] Archive playlist for watched videos.',
        privacyStatus: config?.playlistPrivacy || 'private',
      });
      setPlaylists((prev) => [res.playlist, ...prev]);
      await persistToFirestore();
      notify(`Created playlist "${res.playlist.title}".`, 'success');
      return res.playlist;
    } catch (err) {
      if (!handleAuthError(err)) {
        notify(err, 'error');
      }
      return null;
    }
  };

  const handleExportToYouTube = async (playlistId: string) => {
    const localPl = playlists.find((p) => p.id === playlistId);
    if (localPl) {
      const confirmed = await confirmApiUsage(
        estimateExportLocalToYouTubeCost(localPl, playlists)
      );
      if (!confirmed) return;
    }

    setIsMutating(true);
    try {
      const { job } = await exportLocalPlaylistToYouTubeApi(playlistId);
      setJobs((prev) => [job, ...prev.filter((j) => j.id !== job.id)]);
      notify(
        'Queued background export to your YouTube account. Monitor progress in Background Runs.',
        'success'
      );
    } catch (err) {
      if (!handleAuthError(err)) {
        notify(err, 'error');
      }
    } finally {
      setIsMutating(false);
    }
  };

  const handleSwitchToLocalMode = async () => {
    setIsMutating(true);
    try {
      const res = await updateConfig({ storageMode: 'local' });
      setConfig(res.config);
      setQuotaUsage(res.quotaUsage);
      setPreviewPlaylistName(res.previewPlaylistName);
      setSelectedPlaylistId('');
      notify(
        'Switched to Local Queues mode (0 YouTube API quota limit). Daily syncs and swipe moves now run without API limits.',
        'success'
      );
      await refreshDashboard();
      await persistToFirestore();
    } catch (err) {
      if (!handleAuthError(err)) {
        notify(err, 'error');
      }
    } finally {
      setIsMutating(false);
    }
  };

  const sortedPlaylists = useMemo(
    () => sortPlaylists(playlists, playlistSort, config?.pinnedPlaylistIds || []),
    [playlists, playlistSort, config?.pinnedPlaylistIds]
  );

  const filteredPlaylists = useMemo(() => {
    const q = playlistSearch.trim().toLowerCase();
    if (!q) return sortedPlaylists;
    return sortedPlaylists.filter((p) => p.title.toLowerCase().includes(q));
  }, [sortedPlaylists, playlistSearch]);

  const emptyCount = useMemo(
    () => playlists.filter((p) => p.itemCount === 0).length,
    [playlists]
  );

  const selectedPlaylist = playlists.find((p) => p.id === selectedPlaylistId);
  const playerDestinationOptions = useMemo(
    () => sortedPlaylists.filter((p) => p.id !== selectedPlaylistId),
    [sortedPlaylists, selectedPlaylistId]
  );

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900">
      {/* Sticky Top Header */}
      <header className="sticky top-0 z-30 border-b border-slate-200 bg-white">
        <div className="mx-auto flex h-16 max-w-[1440px] items-center justify-between gap-3 px-4 sm:gap-6 sm:px-6">
          {/* Zone 1: Brand wordmark */}
          <a
            href="#top"
            onClick={(e) => {
              e.preventDefault();
              setActiveTab('playlists');
            }}
            className="font-display text-lg font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0"
          >
            QueueDay
          </a>

          {/* Zone 2: Concise single-line nav links */}
          {!needsAuth ? (
            <nav className="hidden lg:flex items-center gap-6 text-sm font-medium">
              {(
                [
                  { id: 'playlists', label: 'Playlists' },
                  { id: 'notifications', label: 'Notifications' },
                  { id: 'automation', label: 'Automation' },
                  {
                    id: 'cleanup',
                    label: emptyCount > 0 ? `Empty Cleanup (${emptyCount})` : 'Empty Cleanup',
                  },
                  {
                    id: 'runs',
                    label: hasRunningJobs ? 'Background Runs (Active)' : 'Background Runs',
                  },
                ] as const
              ).map((tab) => {
                const isActive = activeTab === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setActiveTab(tab.id)}
                    className={`relative py-2 whitespace-nowrap shrink-0 transition-colors ${
                      isActive
                        ? 'text-slate-900 font-semibold'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    {tab.label}
                    {isActive && (
                      <span className="absolute inset-x-0 -bottom-[17px] h-0.5 bg-red-600" />
                    )}
                  </button>
                );
              })}
            </nav>
          ) : (
            <nav className="hidden lg:flex items-center gap-6 text-sm font-medium text-slate-600">
              <a
                href="#workflow"
                className="hover:text-slate-900 transition-colors whitespace-nowrap shrink-0"
              >
                Daily Digest
              </a>
              <a
                href="#workflow"
                className="hover:text-slate-900 transition-colors whitespace-nowrap shrink-0"
              >
                Watch Queue
              </a>
              <a
                href="#workflow"
                className="hover:text-slate-900 transition-colors whitespace-nowrap shrink-0"
              >
                Empty Cleanup
              </a>
              <a
                href="#workflow"
                className="hover:text-slate-900 transition-colors whitespace-nowrap shrink-0"
              >
                OAuth2 Security
              </a>
            </nav>
          )}

          {/* Zone 3: Always-visible API Quota + Primary action */}
          <div className="flex items-center gap-2.5 sm:gap-3 shrink-0">
            {(() => {
              const used = quotaUsage?.estimatedUnitsUsed ?? 0;
              const limit = quotaUsage?.dailyLimit ?? 10000;
              const pct = Math.min(100, Math.round((used / Math.max(1, limit)) * 100));
              const remaining = Math.max(0, limit - used);
              const barColor =
                pct >= 85 ? 'bg-red-600' : pct >= 60 ? 'bg-amber-500' : 'bg-emerald-600';
              const textColor =
                pct >= 85
                  ? 'text-red-700'
                  : pct >= 60
                  ? 'text-amber-700'
                  : 'text-slate-900';

              return (
                <button
                  type="button"
                  onClick={() => {
                    if (!needsAuth) setActiveTab('automation');
                  }}
                  title={`YouTube Data API v3 Quota (${quotaUsage?.datePt || 'Today'} PT): ${used.toLocaleString()} used / ${limit.toLocaleString()} limit (${remaining.toLocaleString()} left)`}
                  className="flex items-center gap-2 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-left transition-colors hover:bg-slate-100"
                >
                  <div className="leading-tight">
                    <div className="flex items-center gap-1.5 text-[11px] font-medium text-slate-500">
                      <span>API Quota</span>
                      <span className="hidden sm:inline font-mono tabular-nums text-slate-400">
                        ({pct}%)
                      </span>
                    </div>
                    <div className={`font-mono text-xs font-semibold tabular-nums ${textColor}`}>
                      {quotaUsage ? used.toLocaleString() : needsAuth ? '0' : '—'} /{' '}
                      {limit.toLocaleString()}
                    </div>
                  </div>
                  <div className="hidden sm:block h-1.5 w-12 overflow-hidden rounded-full bg-slate-200">
                    <div
                      className={`h-full transition-all duration-300 ${barColor}`}
                      style={{ width: `${pct}%` }}
                    />
                  </div>
                </button>
              );
            })()}

            {needsAuth ? (
              <button
                type="button"
                onClick={handleLogin}
                disabled={isLoggingIn}
                className="inline-flex h-10 items-center gap-2 whitespace-nowrap shrink-0 rounded-lg bg-red-600 px-4 text-sm font-semibold text-white transition-colors hover:bg-red-700 focus-visible:outline-2 focus-visible:outline-red-600 disabled:opacity-60"
              >
                {isLoggingIn ? 'Connecting...' : 'Connect YouTube'}
              </button>
            ) : (
              <button
                type="button"
                onClick={handleTriggerDailySync}
                disabled={isMutating || hasRunningJobs}
                className="inline-flex h-10 items-center gap-2 whitespace-nowrap shrink-0 rounded-lg bg-red-600 px-3.5 sm:px-4 text-sm font-semibold text-white transition-colors hover:bg-red-700 focus-visible:outline-2 focus-visible:outline-red-600 disabled:opacity-60"
              >
                {hasRunningJobs ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Play className="h-4 w-4" />
                )}
                <span className="hidden sm:inline">
                  {hasRunningJobs ? 'Sync Running...' : 'Run Daily Sync'}
                </span>
                <span className="sm:hidden">{hasRunningJobs ? 'Syncing' : 'Sync'}</span>
              </button>
            )}
          </div>
        </div>
      </header>

      {/* Mobile Nav Switcher */}
      {!needsAuth && (
        <div className="border-b border-slate-200 bg-white px-4 py-2 lg:hidden">
          <div className="flex items-center gap-2 overflow-x-auto">
            {(
              [
                { id: 'playlists', label: 'Playlists' },
                { id: 'notifications', label: 'Notifications' },
                { id: 'automation', label: 'Automation' },
                { id: 'cleanup', label: `Cleanup (${emptyCount})` },
                { id: 'runs', label: 'Runs' },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTab(tab.id)}
                className={`h-9 rounded-lg px-3 text-xs font-medium whitespace-nowrap shrink-0 ${
                  activeTab === tab.id
                    ? 'bg-slate-900 text-white'
                    : 'bg-slate-100 text-slate-700'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Inline Feedback & Troubleshooting Banner */}
      {banner && (
        <div className="mx-auto max-w-[1440px] px-6 pt-5">
          {banner.type === 'error' ? (
            <ErrorGuideBanner
              error={banner.error}
              onDismiss={() => setBanner(null)}
              onAction={(action) => {
                if (action === 'signin') {
                  void handleLogin();
                } else if (action === 'automation') {
                  setActiveTab('automation');
                  setBanner(null);
                } else if (action === 'switch_local') {
                  void handleSwitchToLocalMode();
                } else if (action === 'refresh') {
                  void refreshDashboard();
                  if (selectedPlaylistId) {
                    void loadPlaylistVideos(selectedPlaylistId);
                  }
                  setBanner(null);
                }
              }}
            />
          ) : (
            <div className="flex items-center justify-between gap-4 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-900">
              <div className="flex items-center gap-2.5">
                <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" />
                <span>{banner.message}</span>
              </div>
              <button
                type="button"
                onClick={() => setBanner(null)}
                className="text-xs font-semibold underline hover:no-underline"
              >
                Dismiss
              </button>
            </div>
          )}
        </div>
      )}

      {needsAuth ? (
        /* Unauthenticated Editorial Overview */
        <main className="mx-auto max-w-[1200px] px-6 py-16">
          <div className="grid grid-cols-1 items-stretch gap-12 lg:grid-cols-12">
            <div className="flex flex-col justify-center lg:col-span-6">
              <p className="text-xs font-semibold tracking-wide text-red-600">
                YouTube Subscription &amp; Playlist Automation
              </p>
              <h1 className="mt-3 font-display text-4xl font-bold tracking-tight text-slate-900 [text-wrap:balance] sm:text-5xl">
                One dated playlist for every daily YouTube upload.
              </h1>
              <p className="mt-5 max-w-xl text-base leading-relaxed text-slate-600">
                QueueDay collects new videos from your subscribed channels in a concurrent
                background worker, compiles them into a single playlist stamped with today&apos;s
                date, moves watched videos to your archive playlist, and cleans up empty playlists.
              </p>

              <div className="mt-8 flex flex-wrap items-center gap-4">
                <GoogleSignInButton
                  onClick={handleLogin}
                  disabled={isLoggingIn}
                  label={isLoggingIn ? 'Signing in...' : 'Sign in with Google'}
                />
                <span className="text-xs text-slate-500">
                  OAuth2 access token held strictly in memory
                </span>
              </div>
            </div>

            <div id="workflow" className="lg:col-span-6">
              <div className="divide-y divide-slate-200 rounded-xl border border-slate-200 bg-white">
                <div className="p-6">
                  <p className="font-mono text-xs font-medium text-slate-500">01. Daily Sync</p>
                  <h2 className="mt-1 font-display text-lg font-semibold text-slate-900">
                    Dated Subscription Digest
                  </h2>
                  <p className="mt-1.5 text-sm leading-relaxed text-slate-600">
                    Scans your subscribed channels in parallel background batches and creates one
                    playlist with today&apos;s date, such as{' '}
                    <span className="font-mono text-slate-800">Daily Feed · 2026-12-06</span>.
                  </p>
                </div>

                <div className="p-6">
                  <p className="font-mono text-xs font-medium text-slate-500">02. Watch &amp; Move</p>
                  <h2 className="mt-1 font-display text-lg font-semibold text-slate-900">
                    Automatic Archive Transfer
                  </h2>
                  <p className="mt-1.5 text-sm leading-relaxed text-slate-600">
                    Watch videos in the built-in player or batch-select finished items to insert
                    them into your archive playlist and remove them from today&apos;s queue.
                  </p>
                </div>

                <div className="p-6">
                  <p className="font-mono text-xs font-medium text-slate-500">
                    03. Empty Cleanup
                  </p>
                  <h2 className="mt-1 font-display text-lg font-semibold text-slate-900">
                    Zero-Video Playlist Removal
                  </h2>
                  <p className="mt-1.5 text-sm leading-relaxed text-slate-600">
                    Detects empty playlists across your YouTube account and removes them cleanly
                    after explicit confirmation—never touching playlists with remaining videos.
                  </p>
                </div>
              </div>
            </div>
          </div>
        </main>
      ) : (
        /* Authenticated Workspace Layout: Collapsible Sidebar + Main Viewport */
        <div className="mx-auto flex max-w-[1440px] flex-col lg:flex-row">
          {/* Collapsible Playlists Sidebar */}
          <aside
            className={`flex w-full shrink-0 flex-col border-b border-slate-200 bg-white transition-all duration-200 lg:min-h-[calc(100vh-4rem)] lg:border-b-0 lg:border-r ${
              sidebarCollapsed ? 'lg:w-16' : 'lg:w-72'
            }`}
          >
            {/* Sidebar Collapse Header */}
            <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3">
              {!sidebarCollapsed && (
                <span className="text-xs font-semibold text-slate-700">
                  Playlists ({playlists.length})
                </span>
              )}
              <button
                type="button"
                onClick={() => setSidebarCollapsed((c) => !c)}
                aria-expanded={!sidebarCollapsed}
                aria-label={
                  sidebarCollapsed
                    ? 'Expand playlists navigation'
                    : 'Collapse playlists navigation'
                }
                title={
                  sidebarCollapsed
                    ? 'Expand playlists navigation'
                    : 'Collapse playlists navigation'
                }
                className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 text-xs font-medium text-slate-600 transition-colors hover:bg-slate-100 hover:text-slate-900"
              >
                <span className="hidden lg:inline-flex items-center gap-1.5">
                  {sidebarCollapsed ? (
                    <PanelLeftOpen className="h-4 w-4" />
                  ) : (
                    <>
                      <PanelLeftClose className="h-4 w-4" />
                      <span>Collapse</span>
                    </>
                  )}
                </span>
                <span className="inline-flex items-center gap-1 lg:hidden">
                  {sidebarCollapsed ? (
                    <>
                      <span>Show Playlists ({playlists.length})</span>
                      <ChevronDown className="h-4 w-4" />
                    </>
                  ) : (
                    <>
                      <span>Hide</span>
                      <ChevronUp className="h-4 w-4" />
                    </>
                  )}
                </span>
              </button>
            </div>

            {sidebarCollapsed ? (
              /* Compact Desktop Icon Rail (hidden on mobile when collapsed) */
              <div className="hidden flex-1 flex-col items-center justify-between py-3 lg:flex">
                <div className="flex w-full flex-col items-center gap-1.5 px-2">
                  <button
                    type="button"
                    onClick={() => setSyncDaysOpen(true)}
                    title="Create for Selected Days"
                    className="flex h-10 w-10 items-center justify-center rounded-lg border border-slate-200 bg-slate-50 text-red-600 transition-colors hover:bg-slate-100"
                  >
                    <Calendar className="h-4 w-4" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setBellBackfillOpen(true)}
                    title="Input Missing Bell Videos"
                    className="flex h-10 w-10 items-center justify-center rounded-lg border border-slate-200 bg-slate-50 text-red-600 transition-colors hover:bg-slate-100"
                  >
                    <Bell className="h-4 w-4" />
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleLoadFromFirebase()}
                    disabled={isLoadingFirebase || isMutating || isApplyingSync}
                    title="Load from Firebase (0 YouTube API units)"
                    className="flex h-10 w-10 items-center justify-center rounded-lg border border-slate-200 bg-slate-50 text-emerald-600 transition-colors hover:bg-slate-100 disabled:opacity-50"
                  >
                    {isLoadingFirebase ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <Database className="h-4 w-4" />
                    )}
                  </button>

                  <div className="my-1 h-px w-8 bg-slate-200" />

                  <div className="flex max-h-[calc(100vh-18rem)] w-full flex-col items-center gap-1 overflow-y-auto">
                    {sortedPlaylists.map((pl) => {
                      const isSelected =
                        pl.id === selectedPlaylistId && activeTab === 'playlists';
                      const isLocal =
                        pl.storageSource === 'local' ||
                        pl.id.startsWith('loc_') ||
                        pl.id.startsWith('local_');
                      const isPinned = config?.pinnedPlaylistIds?.includes(pl.id);
                      return (
                        <button
                          key={pl.id}
                          type="button"
                          onClick={() => {
                            setSelectedPlaylistId(pl.id);
                            setActiveTab('playlists');
                            if (!isLocalPlaylist(pl) && pl.itemsLoaded === false) {
                              void loadPlaylistVideos(pl.id, false, false);
                            }
                          }}
                          title={`${pl.title} (${isLocal ? 'Local Queue' : 'YouTube'}, ${pl.itemCount} items)${isPinned ? ' · Pinned' : ''}`}
                          className={`relative flex h-10 w-10 shrink-0 items-center justify-center rounded-lg transition-colors ${
                            isSelected
                              ? 'bg-slate-900 text-white'
                              : isPinned
                              ? 'border border-amber-200 bg-amber-50/60 text-slate-700 hover:bg-amber-100/70'
                              : 'text-slate-600 hover:bg-slate-100'
                          }`}
                        >
                          {pl.isDailyGenerated ? (
                            <Sparkles
                              className={`h-4 w-4 ${
                                isSelected ? 'text-red-400' : 'text-red-600'
                              }`}
                            />
                          ) : (
                            <ListVideo className="h-4 w-4" />
                          )}
                          {isPinned && (
                            <span className="absolute right-1 top-1 h-1.5 w-1.5 rounded-full bg-amber-500" />
                          )}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <button
                  type="button"
                  onClick={handleLogout}
                  title="Sign out"
                  aria-label="Sign out"
                  className="flex h-10 w-10 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-600 transition-colors hover:bg-slate-100"
                >
                  <LogOut className="h-4 w-4" />
                </button>
              </div>
            ) : (
              /* Expanded Sidebar */
              <>
                <div className="border-b border-slate-200 p-4">
                  <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
                    <p className="text-xs font-medium text-slate-500">
                      Next Daily Playlist Name
                    </p>
                    <p className="mt-1 truncate font-mono text-xs font-semibold text-slate-900">
                      {previewPlaylistName}
                    </p>
                    <p className="mt-1 text-xs text-slate-500">
                      {config?.storageMode === 'youtube' ? 'YouTube Mode' : 'Local Mode (0 Quota)'}
                      <span className="mx-1.5" aria-hidden="true">
                        ·
                      </span>
                      {config?.scheduleEnabled
                        ? config.autoCheckMidnightPtOnly
                          ? '00:05 PT reset'
                          : `Daily ${config.scheduleTime}`
                        : 'Manual sync'}
                    </p>
                    {config?.channelFilterMode === 'bell_only' && (
                      <p className="mt-0.5 text-xs text-slate-500">
                        {config.bellChannelIds.length === 0 ? (
                          <button
                            type="button"
                            onClick={() => setActiveTab('automation')}
                            className="font-medium text-red-600 underline hover:text-red-700"
                          >
                            Select bell channels to sync
                          </button>
                        ) : (
                          `${config.bellChannelIds.length} bell channel(s) active`
                        )}
                      </p>
                    )}
                    <button
                      type="button"
                      onClick={() => setSyncDaysOpen(true)}
                      className="mt-2.5 inline-flex h-8 w-full items-center justify-center gap-1.5 rounded-md border border-slate-300 bg-white px-2.5 text-xs font-semibold text-slate-700 transition-colors hover:bg-slate-100"
                    >
                      <Calendar className="h-3.5 w-3.5 text-red-600" />
                      Create for Selected Days
                    </button>
                    <button
                      type="button"
                      onClick={() => setBellBackfillOpen(true)}
                      disabled={playlists.length === 0}
                      className="mt-1.5 inline-flex h-8 w-full items-center justify-center gap-1.5 rounded-md border border-slate-300 bg-white px-2.5 text-xs font-semibold text-slate-700 transition-colors hover:bg-slate-100 disabled:opacity-50"
                      title="Check a playlist against your Notification Bell list for custom-days missing videos"
                    >
                      <Bell className="h-3.5 w-3.5 text-red-600" />
                      Fill Playlist from Bell
                    </button>
                    <button
                      type="button"
                      onClick={() => void handlePreviewSync()}
                      disabled={isMutating || hasRunningJobs || isApplyingSync}
                      className="mt-1.5 inline-flex h-8 w-full items-center justify-center gap-1.5 rounded-md border border-slate-300 bg-white px-2.5 text-xs font-semibold text-slate-700 transition-colors hover:bg-slate-100 disabled:opacity-50"
                      title="Sync YouTube playlists & cache into Firebase (confirms changes & API cost first)"
                    >
                      <RefreshCw className={`h-3.5 w-3.5 text-red-600 ${isMutating || isApplyingSync ? 'animate-spin' : ''}`} />
                      Sync YouTube Data
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleLoadFromFirebase()}
                      disabled={isLoadingFirebase || isMutating || isApplyingSync}
                      className="mt-1.5 inline-flex h-8 w-full items-center justify-center gap-1.5 rounded-md border border-slate-300 bg-white px-2.5 text-xs font-semibold text-slate-700 transition-colors hover:bg-slate-100 disabled:opacity-50"
                      title="Pull saved playlists, cached videos, and settings from Firebase Firestore (uses 0 YouTube API units)"
                    >
                      {isLoadingFirebase ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin text-emerald-600" />
                      ) : (
                        <Database className="h-3.5 w-3.5 text-emerald-600" />
                      )}
                      <span>{isLoadingFirebase ? 'Loading Firebase...' : 'Load from Firebase'}</span>
                    </button>
                    {lastYouTubeSyncAt && (
                      <p className="mt-1.5 text-[11px] text-slate-500">
                        Last YT sync:{' '}
                        <span className="font-mono tabular-nums">
                          {new Date(lastYouTubeSyncAt).toLocaleString()}
                        </span>
                      </p>
                    )}
                  </div>

                  <div className="relative mt-3">
                    <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                    <input
                      type="text"
                      value={playlistSearch}
                      onChange={(e) => setPlaylistSearch(e.target.value)}
                      placeholder="Filter playlists..."
                      className="h-9 w-full rounded-lg border border-slate-300 bg-white pl-8 pr-3 text-sm text-slate-900 focus:border-red-600 focus:outline-none"
                    />
                  </div>

                  <div className="mt-2 flex items-center gap-2">
                    <label
                      htmlFor="playlist-sort-select"
                      className="inline-flex shrink-0 items-center gap-1 text-xs font-medium text-slate-500"
                    >
                      <ArrowUpDown className="h-3.5 w-3.5 text-slate-400" />
                      Sort
                    </label>
                    <select
                      id="playlist-sort-select"
                      value={playlistSort}
                      onChange={(e) =>
                        handleChangePlaylistSort(e.target.value as PlaylistSortOption)
                      }
                      aria-label="Sort Your Playlists"
                      className="h-8 min-w-0 flex-1 rounded-lg border border-slate-300 bg-white px-2 text-xs font-medium text-slate-800 focus:border-red-600 focus:outline-none"
                    >
                      {PLAYLIST_SORT_OPTIONS.map((opt) => (
                        <option key={opt.value} value={opt.value}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                <div className="flex-1 overflow-y-auto p-3">
                  <div className="mb-2 flex items-center justify-between px-2">
                    <span className="text-xs font-semibold text-slate-500">
                      Your Playlists ({playlists.length})
                    </span>
                    {isLoadingDashboard && (
                      <Loader2 className="h-3.5 w-3.5 animate-spin text-slate-400" />
                    )}
                  </div>

                  <ul className="space-y-1">
                    {filteredPlaylists.map((pl) => {
                      const isSelected =
                        pl.id === selectedPlaylistId && activeTab === 'playlists';
                      const isLocal =
                        pl.storageSource === 'local' ||
                        pl.id.startsWith('loc_') ||
                        pl.id.startsWith('local_');
                      const isPinned = config?.pinnedPlaylistIds?.includes(pl.id);
                      return (
                        <li key={pl.id}>
                          <div
                            className={`flex w-full items-center justify-between gap-1 rounded-lg px-2 py-1.5 text-sm transition-colors ${
                              isSelected
                                ? 'bg-slate-900 font-semibold text-white'
                                : 'text-slate-700 hover:bg-slate-100'
                            }`}
                          >
                            <button
                              type="button"
                              onClick={() => {
                                setSelectedPlaylistId(pl.id);
                                setActiveTab('playlists');
                                if (!isLocalPlaylist(pl) && pl.itemsLoaded === false) {
                                  void loadPlaylistVideos(pl.id, false, false);
                                }
                              }}
                              className="flex min-w-0 flex-1 items-center justify-between gap-2 text-left"
                            >
                              <span className="flex min-w-0 items-center gap-2">
                                {pl.isDailyGenerated ? (
                                  <Sparkles
                                    className={`h-3.5 w-3.5 shrink-0 ${
                                      isSelected ? 'text-red-400' : 'text-red-600'
                                    }`}
                                  />
                                ) : (
                                  <ListVideo
                                    className={`h-3.5 w-3.5 shrink-0 ${
                                      isSelected ? 'text-slate-300' : 'text-slate-400'
                                    }`}
                                  />
                                )}
                                <span className="truncate">{pl.title}</span>
                                <span
                                  className={`rounded px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wider shrink-0 ${
                                    isSelected
                                      ? isLocal
                                        ? 'bg-emerald-800 text-emerald-200'
                                        : 'bg-red-900 text-red-200'
                                      : isLocal
                                      ? 'bg-emerald-100 text-emerald-800'
                                      : 'bg-red-100 text-red-800'
                                  }`}
                                >
                                  {isLocal ? 'Local' : 'YouTube'}
                                </span>
                              </span>

                              <span
                                className={`shrink-0 font-mono text-xs tabular-nums ${
                                  isSelected
                                    ? 'text-slate-300'
                                    : pl.itemCount === 0
                                    ? 'text-amber-700 font-medium'
                                    : 'text-slate-500'
                                }`}
                              >
                                {pl.itemCount === 0 ? 'Empty' : pl.itemCount.toLocaleString()}
                              </span>
                            </button>

                            <button
                              type="button"
                              onClick={() => void handleTogglePin(pl.id)}
                              title={isPinned ? 'Unpin playlist' : 'Pin playlist to top'}
                              aria-label={isPinned ? `Unpin ${pl.title}` : `Pin ${pl.title}`}
                              className={`p-1 rounded transition-colors shrink-0 ${
                                isSelected
                                  ? isPinned
                                    ? 'text-amber-400'
                                    : 'text-slate-400 hover:text-white'
                                  : isPinned
                                  ? 'text-amber-600'
                                  : 'text-slate-300 hover:text-slate-700'
                              }`}
                            >
                              <Pin className={`h-3.5 w-3.5 ${isPinned ? 'fill-current' : ''}`} />
                            </button>
                          </div>
                        </li>
                      );
                    })}
                  </ul>

                  {emptyCount > 0 && (
                    <button
                      type="button"
                      onClick={() => setActiveTab('cleanup')}
                      className="mt-4 flex w-full items-center justify-between rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-left text-xs font-medium text-amber-900 transition-colors hover:bg-amber-100"
                    >
                      <span className="flex items-center gap-2">
                        <Trash2 className="h-3.5 w-3.5 text-amber-700" />
                        Clean {emptyCount} empty playlist{emptyCount === 1 ? '' : 's'}
                      </span>
                      <span>Review</span>
                    </button>
                  )}
                </div>

                {/* Sidebar Account Footer */}
                <div className="border-t border-slate-200 p-4">
                  <div className="flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <p className="truncate text-xs font-semibold text-slate-900">
                        {user?.displayName || 'YouTube Account'}
                      </p>
                      <p className="truncate text-xs text-slate-500">{user?.email}</p>
                    </div>
                    <button
                      type="button"
                      onClick={handleLogout}
                      className="inline-flex h-9 items-center gap-1.5 whitespace-nowrap shrink-0 rounded-lg border border-slate-200 bg-white px-2.5 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50"
                      title="Sign out"
                    >
                      <LogOut className="h-3.5 w-3.5" />
                      Sign out
                    </button>
                  </div>
                </div>
              </>
            )}
          </aside>

          {/* Main Content Area */}
          <main className="min-w-0 flex-1 p-6 lg:p-8">
            <div className="mx-auto max-w-[1100px]">
              {activeTab === 'playlists' && (
                <PlaylistsView
                  playlists={sortedPlaylists}
                  selectedPlaylist={selectedPlaylist}
                  items={sortedItems}
                  isLoadingItems={isLoadingItems}
                  targetPlaylistId={targetPlaylistId}
                  autoCleanupEmptySource={Boolean(config?.autoCleanupEmptySource)}
                  storageMode={config?.storageMode || 'local'}
                  pinnedPlaylistIds={config?.pinnedPlaylistIds || []}
                  sortBy={videoSort}
                  quotaUsage={quotaUsage}
                  isBusy={isMutating}
                  onChangeSortBy={handleChangeVideoSort}
                  onChangeTargetPlaylistId={setTargetPlaylistId}
                  onSelectPlaylist={(id) => {
                    setSelectedPlaylistId(id);
                    setActiveTab('playlists');
                    const target = playlists.find((p) => p.id === id);
                    if (target && !isLocalPlaylist(target) && target.itemsLoaded === false) {
                      void loadPlaylistVideos(id, false, false);
                    }
                  }}
                  onCreatePlaylist={handleCreatePlaylist}
                  onOpenSyncDays={() => setSyncDaysOpen(true)}
                  onRefreshItems={() => void loadPlaylistVideos(selectedPlaylistId, true, false)}
                  onLoadUncachedItems={(pl) => void loadPlaylistVideos(pl.id, false, false)}
                  onOpenPlayer={(video, queueOverride) => {
                    setActivePlayerVideo(video);
                    setPlayerQueueOverride(queueOverride || null);
                  }}
                  onExportToYouTube={handleExportToYouTube}
                  onMoveVideos={handleMoveVideos}
                  onRemoveVideos={handleRemoveVideos}
                  onDeleteEmptyPlaylist={async (id) => {
                    await handleDeleteEmptyPlaylists([id]);
                  }}
                  onTogglePin={handleTogglePin}
                  onDeleteEntirePlaylist={handleDeleteEntirePlaylist}
                  onOpenBellBackfill={() => setBellBackfillOpen(true)}
                  onLoadFromFirebase={() => void handleLoadFromFirebase()}
                  isLoadingFirebase={isLoadingFirebase}
                />
              )}

              {activeTab === 'notifications' && (
                <NotificationsView
                  playlists={playlists}
                  defaultTargetPlaylistId={selectedPlaylistId || targetPlaylistId}
                  onConfirmApiCost={confirmApiUsage}
                  onWatchVideo={(video) => setActivePlayerVideo(video)}
                  onAddedToPlaylist={() => void refreshDashboard().then(() => persistToFirestore())}
                  onError={(err) => {
                    if (!handleAuthError(err)) {
                      notify(err, 'error');
                    }
                  }}
                  onSuccess={(msg) => notify(msg, 'success')}
                />
              )}

              {activeTab === 'automation' && config && (
                <AutomationView
                  config={config}
                  quotaUsage={quotaUsage}
                  previewPlaylistName={previewPlaylistName}
                  playlists={playlists}
                  bellFolders={bellFolders}
                  isSyncingBellFirebase={isSyncingBellFirebase}
                  onConfirmApiCost={confirmApiUsage}
                  onConfigSaved={(updated, preview, updatedQuota) => {
                    const storageChanged = updated.storageMode !== config.storageMode;
                    setConfig(updated);
                    setPreviewPlaylistName(preview);
                    if (updatedQuota) {
                      setQuotaUsage(updatedQuota);
                    }
                    if (updated.targetWatchedPlaylistId) {
                      setTargetPlaylistId(updated.targetWatchedPlaylistId);
                    }
                    if (storageChanged) {
                      setSelectedPlaylistId('');
                      void refreshDashboard().then(() => persistToFirestore());
                    } else {
                      void persistToFirestore();
                    }
                  }}
                  onSaveBellFolder={handleSaveBellFolder}
                  onDeleteBellFolder={handleDeleteBellFolder}
                  onActivateBellChannels={handleActivateBellChannels}
                  onReloadBellFromFirebase={handleReloadBellFromFirebase}
                  onNotify={notify}
                />
              )}

              {activeTab === 'cleanup' && (
                <EmptyCleanupView
                  playlists={playlists}
                  storageMode={config?.storageMode || 'local'}
                  quotaUsage={quotaUsage}
                  isLoading={isLoadingDashboard}
                  isDeleting={isMutating}
                  onRefresh={() => void refreshDashboard()}
                  onDeleteEmptyPlaylists={handleDeleteEmptyPlaylists}
                />
              )}

              {activeTab === 'runs' && (
                <BackgroundRunsView
                  jobs={jobs}
                  onRunSync={handleTriggerDailySync}
                  isSyncing={isMutating || hasRunningJobs}
                />
              )}
            </div>
          </main>
        </div>
      )}

      <SyncDaysModal
        isOpen={syncDaysOpen}
        config={config}
        isBusy={isMutating}
        onClose={() => setSyncDaysOpen(false)}
        onSubmit={handleTriggerSyncDays}
      />

      <BellBackfillModal
        isOpen={bellBackfillOpen}
        playlists={playlists}
        initialPlaylistId={selectedPlaylistId}
        config={config}
        bellFolders={bellFolders}
        quotaUsage={quotaUsage}
        onClose={() => setBellBackfillOpen(false)}
        onGoToAutomation={() => setActiveTab('automation')}
        onQuotaUpdated={(quota) => setQuotaUsage(quota)}
        onUpdateConfig={async (patch) => {
          const res = await updateConfig(patch);
          setConfig(res.config);
          setQuotaUsage(res.quotaUsage);
          await persistToFirestore();
        }}
        onLoadBellFolder={async (folder, merge) => {
          await handleActivateBellChannels(folder.channels, {
            merge,
            folderName: folder.name,
          });
        }}
        onLoadBellFolders={async (folders, merge) => {
          const combined = folders.flatMap((f) => f.channels);
          await handleActivateBellChannels(combined, {
            merge,
            folderNames: folders.map((f) => f.name),
          });
        }}
        onConfirmApiCost={confirmApiUsage}
        onCompleted={async (result: BellBackfillApplyResult) => {
          await refreshDashboard();
          const reloadId = result.targetPlaylistId || selectedPlaylistId;
          if (reloadId) {
            await loadPlaylistVideos(reloadId, false, true);
          }
          await persistToFirestore();
          notify(
            result.mode === 'local'
              ? `Added ${result.videosAdded} missing bell video(s) to local playlist "${result.targetPlaylistTitle}" (0 API units). Saved to Firebase.`
              : `Pushed ${result.videosAdded} missing bell video(s) to YouTube playlist "${result.targetPlaylistTitle}" (${result.apiUnitsUsed} API unit${result.apiUnitsUsed === 1 ? '' : 's'} used). Saved to Firebase.`,
            'success'
          );
        }}
        onError={(err) => {
          if (!handleAuthError(err)) {
            notify(err, 'error');
          }
        }}
      />

      <VideoPlayerModal
        video={activePlayerVideo}
        queue={playerQueueOverride || sortedItems}
        sourcePlaylistTitle={selectedPlaylist?.title || 'Daily Playlist'}
        destinationOptions={playerDestinationOptions}
        targetPlaylistId={targetPlaylistId}
        isMoving={isMutating}
        onChangeTargetPlaylistId={setTargetPlaylistId}
        onClose={() => {
          setActivePlayerVideo(null);
          setPlayerQueueOverride(null);
        }}
        onMoveAndAdvance={(video, next, destId) =>
          void handleMoveFromPlayer(video, next, destId)
        }
        onSelectVideo={(video) => setActivePlayerVideo(video)}
      />

      {/* YouTube Data Sync Confirmation Modal */}
      {syncPreviewModal && (() => {
        const { summary, hasChanges, apiUnitsUsedSoFar, estimatedApiUnitsToApply } = syncPreviewModal;
        const selectedPushCost = summary.localQueuesAvailableToPush
          .filter((q) => selectedPushLocalIds.includes(q.id))
          .reduce((acc, q) => acc + q.estimatedPushUnits, 0);
        const totalEstimatedApplyUnits =
          (hasChanges ? estimatedApiUnitsToApply : 0) + selectedPushCost;
        const canApply = hasChanges || selectedPushLocalIds.length > 0;

        return (
          <div
            className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4"
            role="dialog"
            aria-modal="true"
            aria-labelledby="sync-confirm-title"
          >
            <div className="w-full max-w-lg rounded-xl border border-slate-200 bg-white shadow-xl">
              <div className="flex items-start justify-between gap-4 border-b border-slate-200 px-6 py-4">
                <div>
                  <h3 id="sync-confirm-title" className="font-display text-lg font-semibold text-slate-900">
                    Sync YouTube Data
                  </h3>
                  <p className="mt-0.5 text-xs text-slate-500">
                    Checked live YouTube playlists using{' '}
                    <span className="font-mono font-semibold text-slate-800">
                      {apiUnitsUsedSoFar}
                    </span>{' '}
                    API unit{apiUnitsUsedSoFar === 1 ? '' : 's'}. Review before applying changes.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => !isApplyingSync && setSyncPreviewModal(null)}
                  className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-600"
                  aria-label="Close"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              <div className="max-h-[65vh] space-y-4 overflow-y-auto px-6 py-5 text-sm">
                {hasChanges ? (
                  <div className="space-y-3 rounded-lg border border-slate-200 bg-slate-50 p-3.5">
                    <p className="text-xs font-semibold uppercase tracking-wide text-slate-600">
                      YouTube Changes Detected
                    </p>
                    {summary.newPlaylists.length > 0 && (
                      <div>
                        <p className="text-xs font-semibold text-emerald-700">
                          + {summary.newPlaylists.length} New Playlist(s)
                        </p>
                        <ul className="mt-1 space-y-0.5 pl-3 text-xs text-slate-700">
                          {summary.newPlaylists.slice(0, 8).map((p) => (
                            <li key={p.id} className="truncate">
                              {p.title}{' '}
                              <span className="font-mono text-slate-500">({p.itemCount})</span>
                            </li>
                          ))}
                          {summary.newPlaylists.length > 8 && (
                            <li className="text-slate-500">
                              +{summary.newPlaylists.length - 8} more
                            </li>
                          )}
                        </ul>
                      </div>
                    )}

                    {summary.updatedPlaylists.length > 0 && (
                      <div>
                        <p className="text-xs font-semibold text-amber-700">
                          ~ {summary.updatedPlaylists.length} Updated Playlist(s)
                        </p>
                        <ul className="mt-1 space-y-0.5 pl-3 text-xs text-slate-700">
                          {summary.updatedPlaylists.slice(0, 8).map((p) => (
                            <li key={p.id} className="truncate">
                              {p.title}{' '}
                              <span className="font-mono text-slate-500">
                                ({p.oldCount} → {p.newCount})
                              </span>
                            </li>
                          ))}
                          {summary.updatedPlaylists.length > 8 && (
                            <li className="text-slate-500">
                              +{summary.updatedPlaylists.length - 8} more
                            </li>
                          )}
                        </ul>
                      </div>
                    )}

                    {summary.removedPlaylists.length > 0 && (
                      <div>
                        <p className="text-xs font-semibold text-red-700">
                          - {summary.removedPlaylists.length} Removed from YouTube
                        </p>
                        <ul className="mt-1 space-y-0.5 pl-3 text-xs text-slate-700">
                          {summary.removedPlaylists.slice(0, 8).map((p) => (
                            <li key={p.id} className="truncate">
                              {p.title}
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}
                  </div>
                ) : (
                  <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs text-emerald-900">
                    Your YouTube playlists match the cached data in QueueDay. No YouTube pull is
                    needed.
                  </div>
                )}

                {summary.localQueuesAvailableToPush.length > 0 && (
                  <div className="space-y-2 rounded-lg border border-slate-200 p-3.5">
                    <p className="text-xs font-semibold text-slate-700">
                      Optional: Push Local Queues to YouTube
                    </p>
                    <div className="max-h-40 space-y-1.5 overflow-y-auto">
                      {summary.localQueuesAvailableToPush.map((lq) => {
                        const checked = selectedPushLocalIds.includes(lq.id);
                        return (
                          <label
                            key={lq.id}
                            className="flex cursor-pointer items-center justify-between gap-2 rounded-md border border-slate-100 bg-slate-50 px-2.5 py-1.5 text-xs hover:bg-slate-100"
                          >
                            <span className="flex min-w-0 items-center gap-2">
                              <input
                                type="checkbox"
                                checked={checked}
                                onChange={(e) => {
                                  if (e.target.checked) {
                                    setSelectedPushLocalIds((prev) => [...prev, lq.id]);
                                  } else {
                                    setSelectedPushLocalIds((prev) =>
                                      prev.filter((id) => id !== lq.id)
                                    );
                                  }
                                }}
                                className="h-3.5 w-3.5 rounded border-slate-300 text-red-600"
                              />
                              <span className="truncate font-medium text-slate-800">
                                {lq.title}
                              </span>
                              <span className="font-mono text-slate-500">({lq.itemCount})</span>
                            </span>
                            <span className="shrink-0 font-mono text-[11px] text-slate-600">
                              ~{lq.estimatedPushUnits} units
                            </span>
                          </label>
                        );
                      })}
                    </div>
                  </div>
                )}

                <div className="flex items-center justify-between rounded-lg border border-slate-200 bg-slate-900 px-4 py-3 text-xs text-white">
                  <span>Estimated API units to apply changes</span>
                  <span className="font-mono text-sm font-bold tabular-nums">
                    {totalEstimatedApplyUnits} unit{totalEstimatedApplyUnits === 1 ? '' : 's'}
                  </span>
                </div>
              </div>

              <div className="flex items-center justify-end gap-2.5 border-t border-slate-200 px-6 py-4">
                <button
                  type="button"
                  disabled={isApplyingSync}
                  onClick={() => setSyncPreviewModal(null)}
                  className="h-9 rounded-lg border border-slate-300 bg-white px-4 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                >
                  {canApply ? 'Cancel' : 'Close'}
                </button>
                {canApply && (
                  <button
                    type="button"
                    disabled={isApplyingSync}
                    onClick={() => void handleConfirmYouTubeSync()}
                    className="inline-flex h-9 items-center gap-2 rounded-lg bg-red-600 px-4 text-xs font-semibold text-white hover:bg-red-700 disabled:opacity-50"
                  >
                    {isApplyingSync && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                    {isApplyingSync
                      ? 'Syncing & Saving...'
                      : `Confirm & Apply (~${totalEstimatedApplyUnits} units)`}
                  </button>
                )}
              </div>
            </div>
          </div>
        );
      })()}

      <ApiCostConfirmModal
        estimate={apiConfirmState?.estimate || null}
        quotaUsage={quotaUsage}
        isBusy={isMutating || isApplyingSync}
        onConfirm={() => {
          const resolver = apiConfirmState?.resolve;
          setApiConfirmState(null);
          resolver?.(true);
        }}
        onCancel={() => {
          const resolver = apiConfirmState?.resolve;
          setApiConfirmState(null);
          resolver?.(false);
        }}
      />
    </div>
  );
}
