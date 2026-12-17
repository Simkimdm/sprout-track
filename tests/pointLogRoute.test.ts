import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const mocks = vi.hoisted(() => ({
  notes: new Map<string, any>(),
  prisma: {
    baby: {
      findFirst: vi.fn(async ({ where }: any) =>
        where.id === 'baby-1' && where.familyId === 'fam-1' ? { id: 'baby-1', familyId: 'fam-1' } : null),
    },
    note: {
      findFirst: vi.fn(async ({ where }: any) => mocks.notes.get(where.id) ?? null),
      findMany: vi.fn(async ({ where }: any) =>
        [...mocks.notes.values()].filter((n) => n.familyId === where.familyId)),
      create: vi.fn(async ({ data }: any) => {
        const row = { id: `note-${mocks.notes.size + 1}`, createdAt: new Date(), updatedAt: new Date(), deletedAt: null, ...data };
        mocks.notes.set(row.id, row);
        return row;
      }),
      update: vi.fn(async ({ where, data }: any) => {
        const row = { ...mocks.notes.get(where.id), ...data };
        mocks.notes.set(where.id, row);
        return row;
      }),
      delete: vi.fn(async ({ where }: any) => {
        const row = mocks.notes.get(where.id);
        mocks.notes.delete(where.id);
        return row ?? null;
      }),
    },
  },
}));

vi.mock('../app/api/db', () => ({ default: mocks.prisma }));
vi.mock('../app/api/utils/auth', () => ({
  withAuthContext: (fn: any) => (req: any) =>
    fn(req, { familyId: 'fam-1', caretakerId: 'care-1', accountId: 'acc-1' }),
}));
vi.mock('../app/api/utils/writeProtection', () => ({
  checkWritePermission: () => ({ allowed: true }),
}));
vi.mock('@/src/lib/notifications/activityHook', () => ({
  notifyActivityCreated: vi.fn(async () => {}),
  resetTimerNotificationState: vi.fn(async () => {}),
}));

import { GET, POST, PUT, DELETE } from '../app/api/note/route';

const req = (method: string, body?: unknown, url = 'http://localhost/api/note') =>
  new NextRequest(url, { method, body: body !== undefined ? JSON.stringify(body) : undefined });

beforeEach(() => {
  mocks.notes.clear();
  vi.clearAllMocks();
});

describe('point-log factory (note route)', () => {
  it('POST creates a note with family/caretaker taken from the auth context, not the body', async () => {
    const res = await POST(req('POST', { babyId: 'baby-1', time: '2026-06-04T10:00', content: 'hello', familyId: 'other-family' }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.success).toBe(true);
    expect(body.data.familyId).toBe('fam-1');
    expect(body.data.caretakerId).toBe('care-1');
    expect(body.data.content).toBe('hello');
    expect(typeof body.data.time).toBe('string');
  });

  it('POST returns 404 when the baby does not belong to the family', async () => {
    const res = await POST(req('POST', { babyId: 'baby-9', time: '2026-06-04T10:00', content: 'x' }));
    expect(res.status).toBe(404);
  });

  it('GET ?id= returns 404 for unknown ids and the list otherwise', async () => {
    await POST(req('POST', { babyId: 'baby-1', time: '2026-06-04T10:00', content: 'a' }));

    const missing = await GET(req('GET', undefined, 'http://localhost/api/note?id=nope'));
    expect(missing.status).toBe(404);

    const list = await GET(req('GET'));
    const body = await list.json();
    expect(body.success).toBe(true);
    expect(body.data).toHaveLength(1);
  });

  it('PUT validates babyId reassignment against the family (cross-family move rejected)', async () => {
    await POST(req('POST', { babyId: 'baby-1', time: '2026-06-04T10:00', content: 'a' }));

    const rejected = await PUT(req('PUT', { babyId: 'baby-9' }, 'http://localhost/api/note?id=note-1'));
    expect(rejected.status).toBe(404);
    expect(mocks.notes.get('note-1').babyId).toBe('baby-1');

    const ok = await PUT(req('PUT', { content: 'b', babyId: 'baby-1' }, 'http://localhost/api/note?id=note-1'));
    expect(ok.status).toBe(200);
    expect(mocks.notes.get('note-1').content).toBe('b');
  });

  it('PUT requires an id', async () => {
    const res = await PUT(req('PUT', { content: 'b' }));
    expect(res.status).toBe(400);
  });

  it('DELETE removes the row and requires an id', async () => {
    await POST(req('POST', { babyId: 'baby-1', time: '2026-06-04T10:00', content: 'a' }));

    const noId = await DELETE(req('DELETE'));
    expect(noId.status).toBe(400);

    const res = await DELETE(req('DELETE', undefined, 'http://localhost/api/note?id=note-1'));
    expect(res.status).toBe(200);
    expect(mocks.notes.size).toBe(0);
  });
});
