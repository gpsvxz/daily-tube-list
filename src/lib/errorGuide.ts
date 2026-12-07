export interface FriendlyError {
  title: string;
  summary: string;
  steps: string[];
  detail: string;
  action?: 'signin' | 'automation' | 'refresh' | 'switch_local';
}

function extractMessage(err: unknown): string {
  if (typeof err === 'string') return err;
  if (err && typeof err === 'object') {
    const anyErr = err as { code?: unknown; message?: unknown };
    const code = typeof anyErr.code === 'string' ? anyErr.code : '';
    const msg = typeof anyErr.message === 'string' ? anyErr.message : '';
    if (code && msg && !msg.includes(code)) {
      return `${code}: ${msg}`;
    }
    return msg || code || 'An unexpected error occurred.';
  }
  return 'An unexpected error occurred.';
}

export function explainError(err: unknown): FriendlyError {
  const raw = extractMessage(err).trim();
  const lower = raw.toLowerCase();

  if (lower.includes('popup-blocked')) {
    return {
      title: 'Sign-in window was blocked by your browser',
      summary: 'Your browser prevented the Google OAuth2 sign-in popup from opening.',
      steps: [
        'Look for a blocked-popup icon in your browser address bar.',
        'Allow popups for this site and save the setting.',
        'Click Sign in with Google again to connect your YouTube account.',
      ],
      detail: raw,
      action: 'signin',
    };
  }

  if (
    lower.includes('popup-closed-by-user') ||
    lower.includes('cancelled-popup-request')
  ) {
    return {
      title: 'Google sign-in was closed before finishing',
      summary: 'The sign-in popup closed before YouTube permissions were confirmed.',
      steps: [
        'Click Sign in with Google again.',
        'Select your YouTube Google account and click Continue / Allow.',
        'Wait until the popup closes on its own and returns to QueueDay.',
      ],
      detail: raw,
      action: 'signin',
    };
  }

  if (
    lower.includes('unauthorized-domain') ||
    lower.includes('redirect_uri_mismatch')
  ) {
    const host =
      typeof window !== 'undefined' ? window.location.hostname : 'this app domain';
    return {
      title: 'This app URL is not authorized for Google Sign-In yet',
      summary: `Google Sign-In rejected the current domain (${host}).`,
      steps: [
        'Open your Firebase Console and go to Authentication -> Settings -> Authorized domains.',
        `Add "${host}" to the authorized domains list.`,
        'Refresh this page and click Sign in with Google again.',
      ],
      detail: raw,
    };
  }

  if (
    lower.includes('missing required youtube') ||
    lower.includes('insufficientpermissions') ||
    lower.includes('insufficient authentication scopes')
  ) {
    return {
      title: 'YouTube playlist permission was not granted',
      summary:
        'Your Google account signed in, but YouTube playlist management access was unchecked or missing.',
      steps: [
        'Click Sign in again below to re-open the Google permission prompt.',
        'Make sure the checkbox to manage your YouTube account and playlists is checked.',
        'Complete sign-in so QueueDay can sync subscriptions and update playlists.',
      ],
      detail: raw,
      action: 'signin',
    };
  }

  if (
    lower.includes('401') ||
    lower.includes('expired') ||
    lower.includes('invalid or expired google oauth2') ||
    lower.includes('please sign in')
  ) {
    return {
      title: 'Your Google OAuth2 session expired',
      summary:
        'For security, Google access tokens expire after about 1 hour and are kept only in memory.',
      steps: [
        'Click Sign in again below to get a fresh access token.',
        'Once signed in, retry your daily sync, move, or cleanup task.',
      ],
      detail: raw,
      action: 'signin',
    };
  }

  if (
    lower.includes('quotaexceeded') ||
    lower.includes('dailylimitexceeded') ||
    lower.includes('quota')
  ) {
    return {
      title: 'YouTube daily API quota limit reached',
      summary:
        'YouTube gives each Google Cloud project 10,000 free quota units per day (adding or removing a single video in a playlist costs 50 units), and today’s limit has been used up.',
      steps: [
        'Click "Switch to Local Queues" below to run daily syncs, swipe moves, and playlist management with zero YouTube API limits.',
        'Or wait until YouTube automatically resets your daily quota at midnight Pacific Time (PT).',
        'Add your notification-bell channels via @handle, channel URL, or Google Takeout CSV in Automation -> Notification Bell Channels (uses 0 API quota).',
        'For heavy direct-YouTube playlist editing, request a higher quota in Google Cloud Console -> APIs & Services -> YouTube Data API v3 -> Quotas.',
      ],
      detail: raw,
      action: 'switch_local',
    };
  }

  if (
    lower.includes('youtubesignuprequired') ||
    lower.includes('channelnotfound') ||
    lower.includes('no youtube account')
  ) {
    return {
      title: 'This Google account does not have a YouTube channel',
      summary:
        'YouTube requires an active channel on your Google account before playlists can be created or edited.',
      steps: [
        'Open youtube.com in a new tab and sign in with the same Google account.',
        'Click your profile icon and create a YouTube channel (or switch to the account that has your playlists).',
        'Return to QueueDay, sign out, and sign back in with that account.',
      ],
      detail: raw,
      action: 'signin',
    };
  }

  if (lower.includes('playlistnotfound') || lower.includes('could not be found')) {
    return {
      title: 'That YouTube playlist could not be found',
      summary: 'The playlist may have been deleted or renamed outside of QueueDay.',
      steps: [
        'Click Refresh below to reload your current YouTube playlists.',
        'Select an existing playlist from the sidebar or click New Playlist to create one.',
        'Retry your move or cleanup action.',
      ],
      detail: raw,
      action: 'refresh',
    };
  }

  if (
    lower.includes('source and destination playlists must be different') ||
    lower.includes('choose or create a valid destination')
  ) {
    return {
      title: 'Choose a different destination playlist',
      summary:
        'Videos cannot be moved into the exact same playlist they are already in.',
      steps: [
        'Open the Move target playlist dropdown in the playlist toolbar (or inside the move dialog).',
        'Select a different playlist, or click New Playlist to create an archive playlist.',
        'Confirm the move again.',
      ],
      detail: raw,
    };
  }

  if (
    lower.includes('playlistitemsnotaccessible') ||
    lower.includes('playlistforbidden') ||
    lower.includes('forbidden') ||
    lower.includes('(403)')
  ) {
    return {
      title: 'YouTube denied permission to modify this playlist',
      summary:
        'This usually happens if the playlist is owned by another channel or is a system-managed YouTube list.',
      steps: [
        'Verify that the playlist was created by your own signed-in YouTube channel.',
        'If it is a subscribed or read-only playlist, switch to a playlist you own.',
        'If your permissions recently changed, sign out and sign in again.',
      ],
      detail: raw,
      action: 'refresh',
    };
  }

  if (lower.includes('no notification-bell channels selected')) {
    return {
      title: 'Select your notification-bell channels first',
      summary:
        'QueueDay is set to check only channels you turned the notification bell ON for, and none are checked yet.',
      steps: [
        'Open the Automation tab below.',
        'Click Load Subscribed Channels under Notification Bell Channels.',
        'Check the channels you turned the bell ON for, click Save Settings, and retry your sync.',
      ],
      detail: raw,
      action: 'automation',
    };
  }

  if (
    lower.includes('failed to fetch') ||
    lower.includes('networkerror') ||
    lower.includes('econnreset') ||
    lower.includes('etimedout') ||
    lower.includes('timed out') ||
    lower.includes('(http 502)') ||
    lower.includes('(http 503)') ||
    lower.includes('(http 504)') ||
    lower.includes('(502)') ||
    lower.includes('(503)') ||
    lower.includes('(504)')
  ) {
    return {
      title: 'Connection to the server or YouTube was interrupted',
      summary:
        'A temporary network or server restart hiccup interrupted the request.',
      steps: [
        'Wait 5 seconds and click Refresh or retry your action.',
        'Check that your internet connection is active.',
        'If the problem continues, sign out and sign back in to reset your session.',
      ],
      detail: raw,
      action: 'refresh',
    };
  }

  if (
    lower.includes('non-json') ||
    lower.includes('json.parse') ||
    lower.includes('unexpected character at line 1') ||
    lower.includes('unexpected token')
  ) {
    return {
      title: 'Received an incomplete response from the server',
      summary:
        'The app received an HTML or empty response instead of JSON data (this can happen briefly while the server is restarting or if a request timed out).',
      steps: [
        'Wait 3–5 seconds for the server to finish loading.',
        'Click Refresh Playlists below (or reload the browser tab).',
        'If it asks you to sign in again, click Sign in with Google.',
      ],
      detail: raw,
      action: 'refresh',
    };
  }

  return {
    title: 'Action could not be completed',
    summary:
      'QueueDay encountered an unexpected response while processing your YouTube request.',
    steps: [
      'Click Refresh to ensure your playlists and videos are up to date.',
      'Check Background Runs to view the full task log if a sync or move failed midway.',
      'If the error mentions authentication or permissions, sign out and sign in again.',
    ],
    detail: raw,
    action: 'refresh',
  };
}
