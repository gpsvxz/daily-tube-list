export type DateFormatOption = 'YYYY-MM-DD' | 'MMM D, YYYY' | 'YYYY/MM/DD' | 'DD-MM-YYYY';
export type PlaylistPrivacy = 'private' | 'unlisted' | 'public';

export type ChannelFilterMode = 'bell_only' | 'all_except_excluded';
export type StorageMode = 'local' | 'youtube';

export interface AutomationConfig {
  storageMode: StorageMode;
  playlistTemplate: string;
  dateFormat: DateFormatOption;
  timezone: string;
  lookbackHours: number;
  playlistPrivacy: PlaylistPrivacy;
  targetWatchedPlaylistId: string;
  targetWatchedPlaylistTitle: string;
  scheduleEnabled: boolean;
  scheduleTime: string;
  autoCheckMidnightPtOnly: boolean;
  autoCleanupEmptySource: boolean;
  channelFilterMode: ChannelFilterMode;
  bellChannelIds: string[];
  bellChannels: YouTubeSubscriptionChannel[];
  excludedChannelIds: string[];
  lastScheduledRunDate: string | null;
  pinnedPlaylistIds: string[];
  hiddenVideoIds: string[];
  watchedVideoIds: string[];
}

export interface QuotaUsageSummary {
  datePt: string;
  estimatedUnitsUsed: number;
  dailyLimit: number;
  writesToday: number;
}

export interface YouTubePlaylistSummary {
  id: string;
  title: string;
  description: string;
  itemCount: number;
  privacyStatus: string;
  publishedAt: string;
  updatedAt?: string;
  thumbnailUrl: string;
  isDailyGenerated: boolean;
  storageSource?: StorageMode;
  itemsLoaded?: boolean;
}

export interface YouTubeVideoItem {
  playlistItemId: string;
  videoId: string;
  title: string;
  channelTitle: string;
  channelId: string;
  publishedAt: string;
  addedAt: string;
  thumbnailUrl: string;
  position: number;
  inPlaylists?: Array<{ id: string; title: string; storageSource: StorageMode }>;
}

export type NotificationCategory = 'comment_likes' | 'live' | 'premier' | 'comments' | 'likes';

export interface YouTubeNotificationItem {
  id: string;
  category: NotificationCategory;
  title: string;
  subtitle: string;
  timestamp: string;
  scheduledStartTime?: string;
  videoId?: string;
  videoTitle?: string;
  channelTitle?: string;
  thumbnailUrl?: string;
  likeCount?: number;
  replyCount?: number;
  concurrentViewers?: string;
}

export interface NotificationsPayload {
  items: YouTubeNotificationItem[];
  channelId: string | null;
  notes: {
    lovedUnsupportedReason: string;
    commentsNote?: string;
    myCommentsNote?: string;
    quotaNote?: string;
  };
}

export interface YouTubeSubscriptionChannel {
  channelId: string;
  title: string;
  description: string;
  thumbnailUrl: string;
}

export interface BellChannelFolder {
  id: string;
  name: string;
  channels: YouTubeSubscriptionChannel[];
  updatedAt: string;
}

export type JobType =
  | 'daily_sync'
  | 'sync_days'
  | 'move_videos'
  | 'remove_videos'
  | 'delete_empty'
  | 'export_youtube';
export type JobStatus = 'queued' | 'running' | 'completed' | 'failed';

export interface BackgroundJobLog {
  timestamp: string;
  message: string;
  level: 'info' | 'success' | 'warn' | 'error';
}

export interface BackgroundJob {
  id: string;
  userId: string;
  type: JobType;
  trigger: 'manual' | 'scheduled';
  status: JobStatus;
  createdAt: string;
  startedAt: string | null;
  completedAt: string | null;
  durationMs: number | null;
  progress: {
    current: number;
    total: number;
    label: string;
  };
  summary: {
    channelsScanned?: number;
    videosFound?: number;
    videosAdded?: number;
    duplicatesSkipped?: number;
    videosMoved?: number;
    videosRemoved?: number;
    playlistsCreated?: number;
    playlistsDeleted?: number;
    selectedDates?: string[];
    targetPlaylistId?: string;
    targetPlaylistTitle?: string;
  };
  error: string | null;
  logs: BackgroundJobLog[];
}

export interface PersistedPlaylistSnapshot {
  id: string;
  title: string;
  description: string;
  privacyStatus: PlaylistPrivacy;
  publishedAt: string;
  thumbnailUrl: string;
  isDailyGenerated: boolean;
  storageSource: StorageMode;
  itemCount: number;
  items: YouTubeVideoItem[];
}

export interface YouTubeSyncApplyResult {
  apiUnitsUsed: number;
  playlistsImported: number;
  playlistsUpdated: number;
  playlistsRemoved: number;
  videosImported: number;
  localPlaylistsPushed: number;
  lastYouTubeSyncAt: string;
  quotaUsage: QuotaUsageSummary;
}

export interface YouTubeSyncPreviewPayload {
  appliedImmediately: boolean;
  isAppEmpty: boolean;
  hasChanges: boolean;
  apiUnitsUsedSoFar: number;
  estimatedApiUnitsToApply: number;
  summary: {
    newPlaylists: Array<{ id: string; title: string; itemCount: number }>;
    updatedPlaylists: Array<{ id: string; title: string; oldCount: number; newCount: number }>;
    removedPlaylists: Array<{ id: string; title: string }>;
    localQueuesAvailableToPush: Array<{
      id: string;
      title: string;
      itemCount: number;
      estimatedPushUnits: number;
    }>;
  };
  appliedResult?: YouTubeSyncApplyResult;
  quotaUsage: QuotaUsageSummary;
}

export interface DashboardPayload {
  playlists: YouTubePlaylistSummary[];
  emptyPlaylistCount: number;
  config: AutomationConfig;
  jobs: BackgroundJob[];
  previewPlaylistName: string;
  quotaUsage: QuotaUsageSummary;
  lastYouTubeSyncAt: string | null;
}

export interface BellBackfillFilters {
  excludeWatched?: boolean;
  excludePlaylistIds?: string[];
  excludeHidden?: boolean;
  excludeShorts?: boolean;
  excludeLivestreams?: boolean;
  minDurationMin?: number | null;
  maxDurationMin?: number | null;
  includeKeywords?: string;
  excludeKeywords?: string;
  channelIds?: string[];
  includeVideoDetails?: boolean;
}

export interface BellBackfillCandidateVideo {
  videoId: string;
  title: string;
  channelId: string;
  channelTitle: string;
  publishedAt: string;
  thumbnailUrl: string;
  durationSeconds?: number;
  liveBroadcastContent?: string;
}

export interface BellBackfillExcludedVideo extends BellBackfillCandidateVideo {
  matchedPlaylistTitles?: string[];
}

export interface BellBackfillCheckPayload {
  playlistId: string;
  playlistTitle: string;
  playlistStorageSource: StorageMode;
  days: number;
  cutoffIso: string;
  bellChannelCount: number;
  channelsScanned: number;
  existingVideoCount: number;
  totalFoundInWindow: number;
  alreadyInPlaylistCount: number;
  excludedByWatchedCount: number;
  excludedByOtherPlaylistsCount: number;
  excludedByOtherPlaylistsVideos?: BellBackfillExcludedVideo[];
  excludedByHiddenCount: number;
  excludedByFiltersCount: number;
  watchedPlaylistTitle: string | null;
  videosToInput: BellBackfillCandidateVideo[];
  checkApiUnitsUsed: number;
  willCreateYouTubePlaylist: boolean;
  youtubeTargetPlaylistId: string | null;
  estimatedPushApiUnits: number;
  quotaUsage: QuotaUsageSummary;
}

export interface BellBackfillApplyResult {
  mode: StorageMode;
  targetPlaylistId: string;
  targetPlaylistTitle: string;
  videosAdded: number;
  duplicatesSkipped: number;
  createdYouTubePlaylist: boolean;
  apiUnitsUsed: number;
  quotaUsage: QuotaUsageSummary;
}

