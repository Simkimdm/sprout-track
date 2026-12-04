import { describe, it, expect } from 'vitest';
import { pendingActivityFromEntry, type OutboxEntry } from '@/src/utils/offlineOutbox';

const baseEntry = (overrides: Partial<OutboxEntry>): OutboxEntry => ({
  url: 'https://example.com/api/feed-log',
  method: 'POST',
  body: JSON.stringify({ babyId: 'baby-1', time: '2026-07-19T14:30:00', type: 'BOTTLE', amount: 120 }),
  idempotencyKey: 'key-1',
  queuedAt: Date.parse('2026-07-19T14:31:00Z'),
  status: 'pending',
  ...overrides,
});

describe('pendingActivityFromEntry', () => {
  it('maps a queued activity POST to a pending activity', () => {
    const activity = pendingActivityFromEntry(baseEntry({})) as Record<string, unknown>;
    expect(activity).not.toBeNull();
    expect(activity.id).toBe('pending-key-1');
    expect(activity.babyId).toBe('baby-1');
    expect(activity.type).toBe('BOTTLE');
    expect(activity.amount).toBe(120);
    // times are normalized to UTC ISO like the API responses
    expect(activity.time).toBe(new Date('2026-07-19T14:30:00').toISOString());
    expect(activity.createdAt).toBe('2026-07-19T14:31:00.000Z');
  });

  it('accepts sleep-log creates', () => {
    const activity = pendingActivityFromEntry(baseEntry({
      url: 'https://example.com/api/sleep-log',
      body: JSON.stringify({ babyId: 'baby-1', startTime: '2026-07-19T20:00:00', endTime: '2026-07-20T06:00:00', type: 'NIGHT' }),
    })) as Record<string, unknown>;
    expect(activity).not.toBeNull();
    expect(activity.startTime).toBe(new Date('2026-07-19T20:00:00').toISOString());
    expect(activity.endTime).toBe(new Date('2026-07-20T06:00:00').toISOString());
  });

  it('rejects edits (PUT), deletes and non-activity endpoints', () => {
    expect(pendingActivityFromEntry(baseEntry({ method: 'PUT', url: 'https://example.com/api/feed-log?id=abc' }))).toBeNull();
    expect(pendingActivityFromEntry(baseEntry({ method: 'DELETE', url: 'https://example.com/api/feed-log?id=abc' }))).toBeNull();
    expect(pendingActivityFromEntry(baseEntry({ url: 'https://example.com/api/settings' }))).toBeNull();
    expect(pendingActivityFromEntry(baseEntry({ url: 'https://example.com/api/auth/login' }))).toBeNull();
  });

  it('rejects binary bodies and failed entries', () => {
    expect(pendingActivityFromEntry(baseEntry({ bodyIsBinary: true, body: new ArrayBuffer(8) }))).toBeNull();
    expect(pendingActivityFromEntry(baseEntry({ status: 'failed' }))).toBeNull();
  });

  it('rejects invalid JSON and missing babyId', () => {
    expect(pendingActivityFromEntry(baseEntry({ body: 'not-json' }))).toBeNull();
    expect(pendingActivityFromEntry(baseEntry({ body: JSON.stringify({ time: '2026-07-19T14:30:00' }) }))).toBeNull();
  });
});
