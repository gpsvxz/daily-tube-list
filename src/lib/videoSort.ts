import type { YouTubeVideoItem } from '../types';

export type VideoSortOption =
  | 'playlist'
  | 'newest_added'
  | 'oldest_added'
  | 'newest_released'
  | 'oldest_released'
  | 'title_asc'
  | 'title_desc'
  | 'channel_asc';

export const VIDEO_SORT_OPTIONS: Array<{ value: VideoSortOption; label: string }> = [
  { value: 'playlist', label: 'Playlist order' },
  { value: 'newest_added', label: 'Newest added' },
  { value: 'oldest_added', label: 'Oldest added' },
  { value: 'newest_released', label: 'Newest released' },
  { value: 'oldest_released', label: 'Oldest released' },
  { value: 'title_asc', label: 'Title A–Z' },
  { value: 'title_desc', label: 'Title Z–A' },
  { value: 'channel_asc', label: 'Channel A–Z' },
];

export function isValidVideoSortOption(value: string | null): value is VideoSortOption {
  return VIDEO_SORT_OPTIONS.some((opt) => opt.value === value);
}

function safeTimestamp(iso?: string): number {
  if (!iso) return 0;
  const parsed = Date.parse(iso);
  return Number.isFinite(parsed) ? parsed : 0;
}

function getAddedTimestamp(item: YouTubeVideoItem): number {
  return safeTimestamp(item.addedAt) || safeTimestamp(item.publishedAt);
}

function getReleasedTimestamp(item: YouTubeVideoItem): number {
  return safeTimestamp(item.publishedAt) || safeTimestamp(item.addedAt);
}

export function sortVideoItems(
  items: YouTubeVideoItem[],
  sortBy: VideoSortOption
): YouTubeVideoItem[] {
  const copy = [...items];
  if (sortBy === 'playlist') {
    copy.sort((a, b) => (a.position ?? 0) - (b.position ?? 0));
    return copy;
  }

  copy.sort((a, b) => {
    let diff = 0;
    switch (sortBy) {
      case 'newest_added':
        diff = getAddedTimestamp(b) - getAddedTimestamp(a);
        break;
      case 'oldest_added':
        diff = getAddedTimestamp(a) - getAddedTimestamp(b);
        break;
      case 'newest_released':
        diff = getReleasedTimestamp(b) - getReleasedTimestamp(a);
        break;
      case 'oldest_released':
        diff = getReleasedTimestamp(a) - getReleasedTimestamp(b);
        break;
      case 'title_asc':
        diff = a.title.localeCompare(b.title);
        break;
      case 'title_desc':
        diff = b.title.localeCompare(a.title);
        break;
      case 'channel_asc':
        diff = a.channelTitle.localeCompare(b.channelTitle);
        break;
    }
    if (diff !== 0) return diff;
    return (a.position ?? 0) - (b.position ?? 0);
  });

  return copy;
}
