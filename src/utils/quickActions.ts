/**
 * Deep-link "quick actions" — URLs that start/stop feeding or jump to a page
 * when opened, e.g. from an iOS Shortcut ("Open URL"), a home-screen widget,
 * a Shortcuts automation (NFC tag, Focus mode, time), the lock-screen via the
 * native shell, or a plain browser.
 *
 * Two URL shapes are supported:
 *   https://<host>/<familySlug>/log-entry?quick=feed-stop&side=LEFT
 *   sprouttrack://quick/feed-stop?side=LEFT        (custom scheme, native shell)
 *
 * The action runs client-side (the app is already authenticated there) via
 * the regular /api endpoints — no new server-side auth surface, no CSRF risk
 * from a bare GET.
 */

export type QuickActionId = 'feed-start' | 'feed-stop' | 'feed-switch' | 'bottle';
export type BreastSide = 'LEFT' | 'RIGHT';

export interface QuickActionRequest {
  id: QuickActionId;
  side: BreastSide | null;
}

export const QUICK_ACTION_PARAM = 'quick';
export const QUICK_SIDE_PARAM = 'side';
export const QUICK_ACTION_SCHEME = 'sprouttrack';
export const QUICK_ACTION_HOST = 'quick';

const QUICK_ACTION_IDS: readonly QuickActionId[] = ['feed-start', 'feed-stop', 'feed-switch', 'bottle'];

export function isQuickActionId(value: string): value is QuickActionId {
  return (QUICK_ACTION_IDS as readonly string[]).includes(value);
}

export function normalizeSide(value: string | null | undefined): BreastSide | null {
  if (!value) return null;
  const upper = value.trim().toUpperCase();
  if (upper === 'LEFT' || upper === 'L') return 'LEFT';
  if (upper === 'RIGHT' || upper === 'R') return 'RIGHT';
  return null;
}

/** Parse a ?quick=...&side=... query string (URLSearchParams or raw string). */
export function parseQuickAction(search: URLSearchParams | string): QuickActionRequest | null {
  const params = typeof search === 'string' ? new URLSearchParams(search) : search;
  const raw = params.get(QUICK_ACTION_PARAM);
  if (!raw || !isQuickActionId(raw)) return null;
  return { id: raw, side: normalizeSide(params.get(QUICK_SIDE_PARAM)) };
}

/**
 * Parse a full URL that carries a quick action — either a normal https URL
 * with a ?quick= param or a custom-scheme URL like sprouttrack://quick/feed-stop?side=L.
 */
export function parseQuickActionUrl(rawUrl: string): QuickActionRequest | null {
  if (!rawUrl) return null;
  try {
    const url = new URL(rawUrl);
    if (url.protocol === `${QUICK_ACTION_SCHEME}:`) {
      // sprouttrack://quick/<action>?side=...  (host = 'quick', pathname = '/<action>')
      const actionSegment = url.host === QUICK_ACTION_HOST ? url.pathname.replace(/^\/+/, '') : `${url.host}${url.pathname}`.replace(/^\/+/, '');
      const candidate = actionSegment.split('?')[0];
      if (!isQuickActionId(candidate)) return null;
      return { id: candidate, side: normalizeSide(url.searchParams.get(QUICK_SIDE_PARAM)) };
    }
    return parseQuickAction(url.searchParams);
  } catch {
    return null;
  }
}

/** Return a copy of the params without the quick-action keys (for cleaning the URL after handling). */
export function stripQuickParams(search: URLSearchParams): URLSearchParams {
  const cleaned = new URLSearchParams(search.toString());
  cleaned.delete(QUICK_ACTION_PARAM);
  cleaned.delete(QUICK_SIDE_PARAM);
  return cleaned;
}

/** Relative app path that triggers the action once the app is open: /<slug>/log-entry?quick=... */
export function buildQuickActionPath(slug: string, id: QuickActionId, side?: BreastSide | null): string {
  const params = new URLSearchParams({ [QUICK_ACTION_PARAM]: id });
  if (side) params.set(QUICK_SIDE_PARAM, side);
  return `/${slug}/log-entry?${params.toString()}`;
}

export function buildQuickActionUrl(origin: string, slug: string, id: QuickActionId, side?: BreastSide | null): string {
  return `${origin.replace(/\/$/, '')}${buildQuickActionPath(slug, id, side)}`;
}

/** Custom-scheme equivalent for the native shell: sprouttrack://quick/<action>?side=... */
export function buildQuickActionSchemeUrl(id: QuickActionId, side?: BreastSide | null): string {
  const params = new URLSearchParams();
  if (side) params.set(QUICK_SIDE_PARAM, side);
  const query = params.toString();
  return `${QUICK_ACTION_SCHEME}://${QUICK_ACTION_HOST}/${id}${query ? `?${query}` : ''}`;
}

export interface QuickActionDefinition {
  id: QuickActionId;
  side: BreastSide | null;
  /** Translation key for the in-app label. */
  labelKey: string;
  /** English name used in the web-app manifest shortcuts. */
  manifestName: string;
  manifestShortName: string;
  /** Icon in /public used for manifest shortcuts and the in-app list. */
  icon: string;
}

export const QUICK_ACTION_DEFINITIONS: readonly QuickActionDefinition[] = [
  {
    id: 'feed-start',
    side: 'LEFT',
    labelKey: 'Start breastfeeding (left)',
    manifestName: 'Start breastfeeding (left)',
    manifestShortName: 'Start left',
    icon: '/breastfeed-128-L.png',
  },
  {
    id: 'feed-start',
    side: 'RIGHT',
    labelKey: 'Start breastfeeding (right)',
    manifestName: 'Start breastfeeding (right)',
    manifestShortName: 'Start right',
    icon: '/breastfeed-128-R.png',
  },
  {
    id: 'feed-switch',
    side: null,
    labelKey: 'Switch breastfeeding side',
    manifestName: 'Switch breastfeeding side',
    manifestShortName: 'Switch side',
    icon: '/breastfeed-128.png',
  },
  {
    id: 'feed-stop',
    side: null,
    labelKey: 'Stop breastfeeding',
    manifestName: 'Stop breastfeeding',
    manifestShortName: 'Stop feeding',
    icon: '/bottlefeed-128.png',
  },
  {
    id: 'bottle',
    side: null,
    labelKey: 'Log bottle (average amount)',
    manifestName: 'Log bottle (average amount)',
    manifestShortName: 'Bottle',
    icon: '/bottle-128.png',
  },
];

export interface QuickPageDefinition {
  path: string;
  labelKey: string;
  manifestName: string;
  manifestShortName: string;
  icon: string;
}

/** Pages that can be deep-linked straight from a widget/shortcut. */
export const QUICK_PAGES: readonly QuickPageDefinition[] = [
  { path: '/log-entry', labelKey: 'Log Entry', manifestName: 'Log Entry', manifestShortName: 'Log', icon: '/note-128.png' },
  { path: '/full-log', labelKey: 'Full Log', manifestName: 'Full Log', manifestShortName: 'Full Log', icon: '/activity-128.png' },
  { path: '/calendar', labelKey: 'Calendar', manifestName: 'Calendar', manifestShortName: 'Calendar', icon: '/config-128.png' },
  { path: '/photos', labelKey: 'Photos', manifestName: 'Photos', manifestShortName: 'Photos', icon: '/photo-128.png' },
  { path: '/reports', labelKey: 'Reports', manifestName: 'Reports', manifestShortName: 'Reports', icon: '/milestone-128.png' },
];

export function buildPagePath(slug: string, pagePath: string): string {
  return `/${slug}${pagePath}`;
}
