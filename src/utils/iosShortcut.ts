export type PlistValue =
  | string
  | number
  | boolean
  | PlistValue[]
  | { [key: string]: PlistValue };

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function renderPlistValue(value: PlistValue, depth: number): string {
  const pad = '\t'.repeat(depth);
  const padInner = '\t'.repeat(depth + 1);
  if (typeof value === 'string') return `${pad}<string>${escapeXml(value)}</string>`;
  if (typeof value === 'boolean') return `${pad}${value ? '<true/>' : '<false/>'}`;
  if (typeof value === 'number') {
    return Number.isInteger(value)
      ? `${pad}<integer>${value}</integer>`
      : `${pad}<real>${value}</real>`;
  }
  if (Array.isArray(value)) {
    if (value.length === 0) return `${pad}<array/>`;
    const items = value.map((item) => renderPlistValue(item, depth + 1)).join('\n');
    return `${pad}<array>\n${items}\n${pad}</array>`;
  }
  const keys = Object.keys(value);
  if (keys.length === 0) return `${pad}<dict/>`;
  const entries = keys.map(
    (key) => `${padInner}<key>${escapeXml(key)}</key>\n${renderPlistValue(value[key], depth + 1)}`
  );
  return `${pad}<dict>\n${entries.join('\n')}\n${pad}</dict>`;
}

export function toShortcutXml(root: { [key: string]: PlistValue }): string {
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    renderPlistValue(root, 0),
    '</plist>',
    '',
  ].join('\n');
}

function newUuid(): string {
  const c = globalThis.crypto;
  if (c && typeof c.randomUUID === 'function') return c.randomUUID().toUpperCase();
  const b = c.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const hex = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`.toUpperCase();
}

function textToken(value: string): PlistValue {
  return {
    WFSerializationType: 'WFTextTokenString',
    Value: { string: value, attachmentsByRange: {} },
  };
}

function stringDictValue(entries: Record<string, string>): PlistValue {
  return {
    WFSerializationType: 'WFDictionaryFieldValue',
    Value: {
      WFDictionaryFieldValueItems: Object.entries(entries).map(([key, val]) => ({
        WFKey: textToken(key),
        WFItemType: 0,
        WFValue: textToken(val),
      })),
    },
  };
}

export type ShortcutAction = { [key: string]: PlistValue };

function makeAction(identifier: string, params: Record<string, PlistValue>): ShortcutAction {
  return {
    WFWorkflowActionIdentifier: identifier,
    WFWorkflowActionParameters: { UUID: newUuid(), ...params },
  };
}

export function openUrlAction(url: string): ShortcutAction {
  return makeAction('is.workflow.actions.openurl', { WFURL: textToken(url) });
}

export interface HttpPostJsonParams {
  url: string;
  headers: Record<string, string>;
  body: Record<string, string>;
}

export function httpPostJsonAction({ url, headers, body }: HttpPostJsonParams): ShortcutAction {
  return makeAction('is.workflow.actions.downloadurl', {
    WFURL: textToken(url),
    WFHTTPMethod: 'POST',
    WFHTTPBodyType: 'JSON',
    ShowHeaders: true,
    WFHTTPHeaders: stringDictValue(headers),
    WFJSONValues: stringDictValue(body),
  });
}

export function vibrateAction(): ShortcutAction {
  return makeAction('is.workflow.actions.vibrate', {});
}

export function buildShortcutPlist(actions: ShortcutAction[]): string {
  return toShortcutXml({
    WFWorkflowActions: actions,
    WFWorkflowClientRelease: '18.0',
    WFWorkflowClientVersion: '1302.1.3',
    WFWorkflowIcon: { WFWorkflowIconStartColor: 4282601983, WFWorkflowIconGlyphNumber: 59511 },
    WFWorkflowImportQuestions: [],
    WFWorkflowInputContentItemClasses: ['WFURLContentItem', 'WFTextContentItem'],
    WFWorkflowMinimumClientVersion: 1300,
    WFWorkflowMinimumClientVersionString: '1300',
    WFWorkflowOutputContentItemClasses: [],
    WFWorkflowHasOutputFallback: false,
    WFWorkflowTypes: [],
  });
}

export const API_KEY_PLACEHOLDER = 'st_live_YOUR_API_KEY';

export interface FeedShortcutDef {
  id: string;
  labelKey: string;
  body: Record<string, string>;
}

export const FEED_SHORTCUTS: FeedShortcutDef[] = [
  {
    id: 'feed-start-left',
    labelKey: 'Start Left',
    body: { type: 'feed', feedType: 'BREAST', action: 'start', side: 'LEFT' },
  },
  {
    id: 'feed-start-right',
    labelKey: 'Start Right',
    body: { type: 'feed', feedType: 'BREAST', action: 'start', side: 'RIGHT' },
  },
  {
    id: 'feed-end',
    labelKey: 'End Breastfeed',
    body: { type: 'feed', feedType: 'BREAST', action: 'end' },
  },
];

export interface PageShortcutDef {
  id: string;
  labelKey: string;
  path: string;
}

export const PAGE_SHORTCUTS: PageShortcutDef[] = [
  { id: 'dashboard', labelKey: 'Open dashboard', path: '' },
  { id: 'log-entry', labelKey: 'Log Entry', path: 'log-entry' },
  { id: 'calendar', labelKey: 'Calendar', path: 'calendar' },
  { id: 'full-log', labelKey: 'Full Log', path: 'full-log' },
];

export function hooksActivitiesUrl(baseUrl: string, babyId: string): string {
  const base = baseUrl.replace(/\/+$/, '');
  return `${base}/api/hooks/v1/babies/${encodeURIComponent(babyId)}/activities`;
}

export function familyPageUrl(baseUrl: string, slug: string, path: string): string {
  const base = baseUrl.replace(/\/+$/, '');
  const encodedSlug = encodeURIComponent(slug);
  return path ? `${base}/${encodedSlug}/${path}` : `${base}/${encodedSlug}`;
}

export function buildFeedShortcutPlist(opts: {
  baseUrl: string;
  apiKey: string;
  babyId: string;
  body: Record<string, string>;
}): string {
  const key = opts.apiKey.trim() || API_KEY_PLACEHOLDER;
  return buildShortcutPlist([
    httpPostJsonAction({
      url: hooksActivitiesUrl(opts.baseUrl, opts.babyId),
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: opts.body,
    }),
    vibrateAction(),
  ]);
}

export function buildPageShortcutPlist(url: string): string {
  return buildShortcutPlist([openUrlAction(url)]);
}

export function shortcutFileName(baseName: string): string {
  const cleaned = baseName.replace(/[\\/:*?"<>|\0]/g, '').replace(/\s+/g, ' ').trim();
  return `${cleaned}.shortcut`;
}

export function downloadShortcutFile(fileName: string, plistXml: string): void {
  const blob = new Blob([plistXml], { type: 'application/x-apple-shortcut' });
  const objectUrl = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = objectUrl;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
}
