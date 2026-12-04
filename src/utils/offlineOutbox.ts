import type { ActivityType } from '@/src/components/Timeline/types';

// The service worker queues offline mutations in this IndexedDB (see
// public/sw.js -> enqueueMutation). The page reads it read-only to show
// entries that were created while offline but not synced yet.
export const OUTBOX_DB = 'sprout-track-outbox';
export const OUTBOX_DB_VERSION = 2;
export const OUTBOX_STORE = 'requests';

// POST endpoints whose body mirrors the created log record, so a queued
// request can be displayed as a (pending) timeline activity.
const ACTIVITY_POST_ENDPOINTS = new Set([
  'feed-log',
  'sleep-log',
  'diaper-log',
  'bath-log',
  'pump-log',
  'note',
  'play-log',
  'medicine-log',
  'milestone-log',
  'measurement-log',
  'vaccine-log',
  'food-log',
]);

export interface OutboxEntry {
  id?: number;
  url: string;
  method: string;
  body: unknown;
  bodyIsBinary?: boolean;
  idempotencyKey?: string;
  queuedAt?: number;
  status?: string;
}

const DATE_FIELDS = ['time', 'startTime', 'endTime', 'date'] as const;

// Convert one queued POST into a timeline activity. Returns null for anything
// that is not an activity creation (settings, auth, binary uploads, edits).
export function pendingActivityFromEntry(entry: OutboxEntry): ActivityType | null {
  if (!entry || entry.method !== 'POST' || entry.bodyIsBinary) return null;
  if (entry.status && entry.status !== 'pending') return null;
  let endpoint: string | undefined;
  try {
    endpoint = new URL(entry.url).pathname.split('/')[2];
  } catch {
    return null;
  }
  if (!endpoint || !ACTIVITY_POST_ENDPOINTS.has(endpoint)) return null;
  if (typeof entry.body !== 'string') return null;
  let body: Record<string, unknown>;
  try {
    body = JSON.parse(entry.body);
  } catch {
    return null;
  }
  if (!body || typeof body.babyId !== 'string') return null;

  const activity: Record<string, unknown> = {
    ...body,
    id: `pending-${entry.idempotencyKey || entry.id || body.time || Date.now()}`,
    createdAt: new Date(entry.queuedAt || Date.now()).toISOString(),
    updatedAt: new Date(entry.queuedAt || Date.now()).toISOString(),
    deletedAt: null,
  };
  // The API stores times as UTC ISO strings (toUTC in the route handlers);
  // normalize the local input the same way so display/bucketing match.
  for (const field of DATE_FIELDS) {
    const value = activity[field];
    if (typeof value === 'string' && value) {
      const parsed = new Date(value);
      if (!isNaN(parsed.getTime())) activity[field] = parsed.toISOString();
    }
  }
  return activity as unknown as ActivityType;
}

function openOutboxReadonly(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(OUTBOX_DB, OUTBOX_DB_VERSION);
    // Never create/migrate the worker's DB from the page.
    request.onupgradeneeded = () => {
      request.transaction?.abort();
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error('outbox db blocked'));
  });
}

// All queued (not yet synced, not failed) activity creates for this baby.
// Failed entries were rejected by the server (e.g. 409 conflict) and must
// not be shown as saved.
export async function getPendingOfflineActivities(babyId: string): Promise<ActivityType[]> {
  if (typeof indexedDB === 'undefined' || !babyId) return [];
  let db: IDBDatabase;
  try {
    db = await openOutboxReadonly();
  } catch {
    return [];
  }
  try {
    const entries = await new Promise<OutboxEntry[]>((resolve, reject) => {
      const tx = db.transaction(OUTBOX_STORE, 'readonly');
      const request = tx.objectStore(OUTBOX_STORE).getAll();
      request.onsuccess = () => resolve((request.result as OutboxEntry[]) || []);
      request.onerror = () => reject(request.error);
    });
    return entries
      .map(pendingActivityFromEntry)
      .filter((activity): activity is ActivityType => !!activity && (activity as { babyId?: string }).babyId === babyId);
  } catch {
    return [];
  } finally {
    db.close();
  }
}
