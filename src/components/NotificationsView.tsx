import { useEffect, useMemo, useState } from 'react';
import {
  Bell,
  CalendarClock,
  Heart,
  Loader2,
  MessageSquare,
  Play,
  Plus,
  Radio,
  RefreshCw,
  ThumbsUp,
} from 'lucide-react';
import { addVideoToPlaylistApi, fetchNotifications } from '../lib/api';
import {
  estimateAddNotificationVideoCost,
  estimateFetchNotificationsCost,
  type ApiCostEstimate,
} from '../lib/apiCost';
import type {
  NotificationsPayload,
  YouTubeNotificationItem,
  YouTubePlaylistSummary,
  YouTubeVideoItem,
} from '../types';

type NotificationFilter =
  | 'all'
  | 'comment_likes'
  | 'comments'
  | 'live'
  | 'premier'
  | 'likes'
  | 'loved';

interface NotificationsViewProps {
  playlists: YouTubePlaylistSummary[];
  defaultTargetPlaylistId: string;
  onConfirmApiCost: (estimate: ApiCostEstimate) => Promise<boolean>;
  onWatchVideo: (video: YouTubeVideoItem) => void;
  onAddedToPlaylist: () => void;
  onError: (err: unknown) => void;
  onSuccess: (message: string) => void;
}

const FILTER_TABS: Array<{ id: NotificationFilter; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'comment_likes', label: 'Comment Likes' },
  { id: 'comments', label: 'Comments' },
  { id: 'live', label: 'Live' },
  { id: 'premier', label: 'Premieres' },
  { id: 'likes', label: 'Liked Videos' },
  { id: 'loved', label: 'Loved' },
];

export function NotificationsView({
  playlists,
  defaultTargetPlaylistId,
  onConfirmApiCost,
  onWatchVideo,
  onAddedToPlaylist,
  onError,
  onSuccess,
}: NotificationsViewProps) {
  const [filter, setFilter] = useState<NotificationFilter>('all');
  const [payload, setPayload] = useState<NotificationsPayload | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [targetPlaylistId, setTargetPlaylistId] = useState(defaultTargetPlaylistId);
  const [addingId, setAddingId] = useState<string | null>(null);

  const effectivePlaylistId = useMemo(() => {
    if (playlists.some((p) => p.id === targetPlaylistId)) return targetPlaylistId;
    return playlists[0]?.id || '';
  }, [playlists, targetPlaylistId]);

  const loadNotifications = async (refresh = false) => {
    const confirmed = await onConfirmApiCost(estimateFetchNotificationsCost(refresh));
    if (!confirmed) return;

    setIsLoading(true);
    try {
      const data = await fetchNotifications(refresh);
      setPayload(data);
    } catch (err) {
      onError(err);
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    if (!payload) {
      void loadNotifications(false);
    }
  }, []);

  const items = payload?.items || [];

  const counts = useMemo(() => {
    const map = {
      all: items.length,
      comment_likes: 0,
      live: 0,
      premier: 0,
      comments: 0,
      likes: 0,
      loved: 0,
    };
    for (const item of items) {
      map[item.category] += 1;
    }
    return map;
  }, [items]);

  const filteredItems = useMemo(() => {
    if (filter === 'all') return items;
    if (filter === 'loved') return [];
    const list = items.filter((item) => item.category === filter);
    if (filter === 'comment_likes') {
      return [...list].sort((a, b) => (b.likeCount ?? 0) - (a.likeCount ?? 0));
    }
    return list;
  }, [items, filter]);

  const handleAddToPlaylist = async (item: YouTubeNotificationItem) => {
    if (!item.videoId || !effectivePlaylistId) return;
    const targetPl = playlists.find((p) => p.id === effectivePlaylistId);
    const confirmed = await onConfirmApiCost(
      estimateAddNotificationVideoCost(targetPl, item.videoTitle || item.title)
    );
    if (!confirmed) return;

    setAddingId(item.id);
    try {
      await addVideoToPlaylistApi(effectivePlaylistId, item.videoId, {
        title: item.videoTitle || item.title,
        channelTitle: item.channelTitle,
        thumbnailUrl: item.thumbnailUrl,
      });
      const plTitle = targetPl?.title || 'playlist';
      onSuccess(`Added "${item.title}" to "${plTitle}".`);
      onAddedToPlaylist();
    } catch (err) {
      onError(err);
    } finally {
      setAddingId(null);
    }
  };

  const toPlayerItem = (item: YouTubeNotificationItem): YouTubeVideoItem => ({
    playlistItemId: item.id,
    videoId: item.videoId || '',
    title: item.videoTitle || item.title,
    channelTitle: item.channelTitle || 'YouTube',
    channelId: '',
    publishedAt: item.timestamp,
    addedAt: item.timestamp,
    thumbnailUrl: item.thumbnailUrl || '',
    position: 0,
  });

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4 border-b border-slate-200 pb-6">
        <div>
          <h1 className="font-display text-2xl font-bold tracking-tight text-slate-900">
            Activity &amp; Notifications
          </h1>
          <p className="mt-1 text-sm text-slate-600">
            Likes on comments you posted, channel comments, live streams, upcoming premieres, and
            liked videos from your YouTube account.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <div className="flex items-center gap-2">
            <label
              htmlFor="notif-target-playlist"
              className="text-xs font-medium text-slate-600 whitespace-nowrap"
            >
              Add videos to:
            </label>
            <select
              id="notif-target-playlist"
              value={effectivePlaylistId}
              onChange={(e) => setTargetPlaylistId(e.target.value)}
              className="h-10 max-w-[220px] rounded-lg border border-slate-300 bg-white px-3 text-xs font-medium text-slate-900 focus:border-red-600 focus:outline-none"
            >
              {playlists.length === 0 ? (
                <option value="">No playlists</option>
              ) : (
                playlists.map((pl) => {
                  const isPlLocal = pl.storageSource === 'local' || pl.id.startsWith('local_');
                  return (
                    <option key={pl.id} value={pl.id}>
                      {isPlLocal ? '[Local] ' : '[YouTube] '} {pl.title} ({pl.itemCount})
                    </option>
                  );
                })
              )}
            </select>
          </div>

          <button
            type="button"
            onClick={() => void loadNotifications(true)}
            disabled={isLoading}
            className="inline-flex h-10 items-center gap-2 whitespace-nowrap shrink-0 rounded-lg border border-slate-300 bg-white px-4 text-sm font-medium text-slate-700 transition-colors hover:bg-slate-50 disabled:opacity-50"
          >
            <RefreshCw className={`h-4 w-4 ${isLoading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        </div>
      </div>

      {/* Category Filter Tabs */}
      <div className="flex flex-wrap items-center gap-1 rounded-lg bg-slate-100 p-1 w-fit">
        {FILTER_TABS.map((tab) => {
          const active = filter === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setFilter(tab.id)}
              className={`inline-flex h-9 items-center gap-1.5 whitespace-nowrap shrink-0 rounded-md px-3.5 text-xs font-medium transition-colors ${
                active
                  ? 'bg-white text-slate-900 shadow-sm font-semibold'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <span>{tab.label}</span>
              {tab.id !== 'loved' && (
                <span className="font-mono text-[11px] text-slate-500 tabular-nums">
                  {counts[tab.id]}
                </span>
              )}
            </button>
          );
        })}
      </div>

      {payload?.notes.quotaNote && (
        <div className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-900">
          {payload.notes.quotaNote}
        </div>
      )}

      {payload?.notes.commentsNote && (filter === 'all' || filter === 'comments') && (
        <div className="rounded-lg border border-slate-200 bg-white px-4 py-3 text-xs text-slate-600">
          {payload.notes.commentsNote}
        </div>
      )}

      {payload?.notes.myCommentsNote && (filter === 'all' || filter === 'comment_likes') && (
        <div className="rounded-lg border border-slate-200 bg-white px-4 py-3 text-xs text-slate-600">
          {payload.notes.myCommentsNote}
        </div>
      )}

      {isLoading && !payload ? (
        <div className="overflow-hidden rounded-xl border border-slate-200 bg-white">
          <div className="divide-y divide-slate-100">
            {[1, 2, 3, 4].map((n) => (
              <div key={n} className="flex items-center gap-4 px-5 py-4">
                <div className="h-12 w-20 rounded-md bg-slate-200" />
                <div className="flex-1 space-y-2">
                  <div className="h-4 w-1/2 rounded bg-slate-200" />
                  <div className="h-3 w-1/3 rounded bg-slate-100" />
                </div>
              </div>
            ))}
          </div>
        </div>
      ) : filter === 'loved' ? (
        <div className="rounded-xl border border-slate-200 bg-white px-6 py-12 text-center">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-xl bg-slate-100 text-slate-500">
            <Heart className="h-6 w-6" />
          </div>
          <h2 className="mt-4 font-display text-lg font-semibold text-slate-900">
            Creator Comment Hearts (&ldquo;Loved&rdquo;) Are Not Exposed by YouTube&apos;s API
          </h2>
          <p className="mx-auto mt-2 max-w-xl text-sm leading-relaxed text-slate-600">
            {payload?.notes.lovedUnsupportedReason ||
              'YouTube Data API v3 does not expose creator comment hearts ("Loved" notifications) or the private YouTube bell inbox to third-party apps.'}
          </p>
        </div>
      ) : !payload ? (
        <div className="rounded-xl border border-slate-200 bg-white px-6 py-16 text-center">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-xl bg-slate-100 text-slate-500">
            <Bell className="h-6 w-6" />
          </div>
          <h2 className="mt-4 font-display text-lg font-semibold text-slate-900">
            Load YouTube Activity &amp; Notifications
          </h2>
          <p className="mx-auto mt-1.5 max-w-md text-sm text-slate-600">
            Fetching likes, comments, live streams, and premieres uses ~5–18 YouTube API units.
          </p>
          <button
            type="button"
            onClick={() => void loadNotifications(false)}
            disabled={isLoading}
            className="mt-4 inline-flex h-10 items-center gap-2 rounded-lg bg-red-600 px-4 text-sm font-semibold text-white hover:bg-red-700 disabled:opacity-50"
          >
            <RefreshCw className="h-4 w-4" />
            Load Notifications (~5–18 API units)
          </button>
        </div>
      ) : filteredItems.length === 0 ? (
        <div className="rounded-xl border border-slate-200 bg-white px-6 py-16 text-center">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-xl bg-slate-100 text-slate-500">
            <Bell className="h-6 w-6" />
          </div>
          <h2 className="mt-4 font-display text-lg font-semibold text-slate-900">
            No Matching Activity Found
          </h2>
          <p className="mx-auto mt-1.5 max-w-md text-sm text-slate-600">
            {filter === 'comment_likes'
              ? 'No comments authored by your YouTube channel were found across your channel or your 10 most recently liked/playlist videos yet.'
              : `No ${
                  filter === 'all' ? 'notifications' : filter
                } items were returned by YouTube for your account right now.`}
          </p>
        </div>
      ) : (
        <div className="overflow-hidden rounded-xl border border-slate-200 bg-white">
          <ul className="divide-y divide-slate-200">
            {filteredItems.map((item) => {
              const CategoryIcon =
                item.category === 'live'
                  ? Radio
                  : item.category === 'premier'
                  ? CalendarClock
                  : item.category === 'comments'
                  ? MessageSquare
                  : ThumbsUp;

              const categoryLabel =
                item.category === 'comment_likes'
                  ? 'Your Comment'
                  : item.category === 'live'
                  ? 'Live Now'
                  : item.category === 'premier'
                  ? 'Premiere'
                  : item.category === 'comments'
                  ? 'Channel Comment'
                  : 'Liked Video';

              return (
                <li
                  key={item.id}
                  className="flex flex-wrap items-center justify-between gap-4 px-5 py-4 transition-colors hover:bg-slate-50 sm:flex-nowrap"
                >
                  <div className="flex min-w-0 flex-1 items-center gap-4">
                    {item.thumbnailUrl ? (
                      <div className="h-14 w-24 shrink-0 overflow-hidden rounded-md border border-slate-200 bg-slate-100">
                        <img
                          src={item.thumbnailUrl}
                          alt={item.title}
                          referrerPolicy="no-referrer"
                          className="h-full w-full object-cover"
                        />
                      </div>
                    ) : (
                      <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-lg border border-slate-200 bg-slate-50 text-slate-600">
                        <CategoryIcon className="h-5 w-5" />
                      </div>
                    )}

                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-semibold text-slate-900">{item.title}</p>
                      <p className="mt-0.5 line-clamp-2 text-xs text-slate-600">{item.subtitle}</p>
                      {item.videoTitle && item.category === 'comment_likes' && (
                        <p className="mt-0.5 truncate text-xs text-slate-500">
                          On video: <span className="font-medium text-slate-700">{item.videoTitle}</span>
                        </p>
                      )}
                      <p className="mt-1 text-xs text-slate-500">
                        <span
                          className={
                            item.category === 'live' || item.category === 'comment_likes'
                              ? 'font-semibold text-red-600'
                              : 'font-medium text-slate-700'
                          }
                        >
                          {categoryLabel}
                        </span>
                        <span className="mx-1.5" aria-hidden="true">
                          ·
                        </span>
                        <span className="font-mono tabular-nums">
                          {new Date(item.timestamp).toLocaleString()}
                        </span>
                        {item.concurrentViewers && (
                          <>
                            <span className="mx-1.5" aria-hidden="true">
                              ·
                            </span>
                            <span className="font-mono tabular-nums">
                              {Number(item.concurrentViewers).toLocaleString()} watching
                            </span>
                          </>
                        )}
                        {item.likeCount !== undefined &&
                          (item.category === 'comments' || item.category === 'comment_likes') && (
                            <>
                              <span className="mx-1.5" aria-hidden="true">
                                ·
                              </span>
                              <span className="font-mono font-medium text-slate-700 tabular-nums">
                                {item.likeCount} likes · {item.replyCount ?? 0} replies
                              </span>
                            </>
                          )}
                      </p>
                    </div>
                  </div>

                  {item.videoId && (
                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() => onWatchVideo(toPlayerItem(item))}
                        className="inline-flex h-9 items-center gap-1.5 whitespace-nowrap shrink-0 rounded-lg border border-slate-200 bg-white px-3 text-xs font-medium text-slate-700 hover:bg-slate-100"
                      >
                        <Play className="h-3.5 w-3.5" />
                        Watch
                      </button>

                      <button
                        type="button"
                        disabled={!effectivePlaylistId || addingId === item.id}
                        onClick={() => void handleAddToPlaylist(item)}
                        className="inline-flex h-9 items-center gap-1.5 whitespace-nowrap shrink-0 rounded-lg border border-slate-200 bg-white px-3 text-xs font-medium text-slate-800 hover:border-red-200 hover:bg-red-50 hover:text-red-700 disabled:opacity-40"
                      >
                        {addingId === item.id ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Plus className="h-3.5 w-3.5" />
                        )}
                        Add to Playlist
                      </button>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      )}

      {items.length > 0 && filter === 'all' && (
        <p className="text-xs text-slate-500">
          Note: {payload?.notes.lovedUnsupportedReason}
        </p>
      )}
    </div>
  );
}
