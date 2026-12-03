import { describe, expect, it, vi, beforeEach } from 'vitest';
import { NextRequest, NextResponse } from 'next/server';
import jwt from 'jsonwebtoken';

const mocks = vi.hoisted(() => ({
  prisma: {
    account: { findUnique: vi.fn() },
    securityEvent: { findUnique: vi.fn(), delete: vi.fn() },
  },
  logPrisma: {
    apiLog: { create: vi.fn(() => Promise.resolve()) },
    idempotencyKey: {
      findUnique: vi.fn(),
      create: vi.fn(() => Promise.resolve()),
      delete: vi.fn(() => Promise.resolve()),
      deleteMany: vi.fn(() => Promise.resolve()),
      count: vi.fn(() => Promise.resolve(0)),
      findMany: vi.fn(() => Promise.resolve([])),
    },
  },
}));

vi.mock('../app/api/db', () => ({ default: mocks.prisma }));
vi.mock('../prisma/log-db', () => ({ default: mocks.logPrisma }));

import { withAuthContext } from '../app/api/utils/auth';

const JWT_SECRET = 'idempotency-test-secret';

function makeToken(): string {
  return jwt.sign(
    { isAccountAuth: true, accountId: 'acc1', accountEmail: 'a@example.com' },
    JWT_SECRET
  );
}

function makeReq(
  method: string,
  idempotencyKey?: string,
  url = 'http://localhost/api/feed-log',
  withAuth = true
): NextRequest {
  const headers: Record<string, string> = {};
  if (withAuth) headers.Authorization = `Bearer ${makeToken()}`;
  if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey;
  return new NextRequest(url, {
    method,
    headers,
    body: method === 'GET' ? undefined : '{}',
  });
}

function makeHandler() {
  return vi.fn(async () =>
    NextResponse.json({ success: true, data: { id: 'created-1' } }, { status: 201 })
  );
}

function storedRow(overrides: Record<string, unknown> = {}) {
  return {
    key: 'key-1',
    method: 'POST',
    path: '/api/feed-log',
    caretakerId: 'ct1',
    familyId: 'fam1',
    status: 201,
    body: JSON.stringify({ success: true, data: { id: 'created-1' } }),
    createdAt: new Date(),
    ...overrides,
  };
}

describe('withAuthContext idempotency (offline outbox replay)', () => {
  beforeEach(() => {
    process.env.JWT_SECRET = JWT_SECRET;
    vi.clearAllMocks();
    mocks.prisma.securityEvent.findUnique.mockResolvedValue(null);
    mocks.prisma.account.findUnique.mockResolvedValue({
      closed: false,
      verified: true,
      betaparticipant: false,
      trialEnds: null,
      planExpires: null,
      planType: 'pro',
      family: { id: 'fam1', slug: 'my-family' },
      caretaker: { id: 'ct1', role: 'ADMIN', type: 'ACCOUNT', loginId: 'owner' },
    });
  });

  it('returns the stored response for a repeated Idempotency-Key from the same caller on the same endpoint', async () => {
    mocks.logPrisma.idempotencyKey.findUnique.mockResolvedValue(storedRow());
    const handler = makeHandler();
    const route = withAuthContext(handler);

    const res = await route(makeReq('POST', 'key-1'));

    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ success: true, data: { id: 'created-1' } });
    expect(handler).not.toHaveBeenCalled();
    // authentication ran before the lookup (security: never serve stored
    // family data pre-auth)
    expect(mocks.prisma.account.findUnique).toHaveBeenCalled();
  });

  it('rejects with 401 before any idempotency lookup when unauthenticated, even with a known key', async () => {
    mocks.logPrisma.idempotencyKey.findUnique.mockResolvedValue(storedRow());
    const handler = makeHandler();
    const route = withAuthContext(handler);

    const res = await route(makeReq('POST', 'key-1', undefined, false));

    expect(res.status).toBe(401);
    expect(handler).not.toHaveBeenCalled();
    expect(mocks.logPrisma.idempotencyKey.findUnique).not.toHaveBeenCalled();
  });

  it('does not return a stored response to a different family/caller with the same key', async () => {
    mocks.prisma.account.findUnique.mockResolvedValue({
      closed: false,
      verified: true,
      betaparticipant: false,
      trialEnds: null,
      planExpires: null,
      planType: 'pro',
      family: { id: 'fam2', slug: 'other-family' },
      caretaker: { id: 'ct2', role: 'ADMIN', type: 'ACCOUNT', loginId: 'other' },
    });
    mocks.logPrisma.idempotencyKey.findUnique.mockResolvedValue(storedRow());
    const handler = makeHandler();
    const route = withAuthContext(handler);

    const res = await route(makeReq('POST', 'key-1'));

    // stored row belongs to fam1/ct1; this caller is fam2/ct2 → no match
    expect(handler).toHaveBeenCalledTimes(1);
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ success: true, data: { id: 'created-1' } });
    // and the new response is stored under the caller's own context
    const stored = (mocks.logPrisma.idempotencyKey.create.mock.calls[0] as any[])[0].data;
    expect(stored.familyId).toBe('fam2');
    expect(stored.caretakerId).toBe('ct2');
  });

  it('does not match a stored response on a different path or method', async () => {
    mocks.logPrisma.idempotencyKey.findUnique.mockResolvedValue(storedRow({ path: '/api/other' }));
    const handler = makeHandler();
    const route = withAuthContext(handler);

    await route(makeReq('POST', 'key-1'));
    expect(handler).toHaveBeenCalledTimes(1);

    mocks.logPrisma.idempotencyKey.findUnique.mockResolvedValue(storedRow({ method: 'PUT' }));
    await route(makeReq('POST', 'key-1'));
    expect(handler).toHaveBeenCalledTimes(2);
  });

  it('ignores and deletes expired rows (TTL enforced at lookup time)', async () => {
    mocks.logPrisma.idempotencyKey.findUnique.mockResolvedValue(
      storedRow({ createdAt: new Date(Date.now() - 49 * 60 * 60 * 1000) })
    );
    const handler = makeHandler();
    const route = withAuthContext(handler);

    const res = await route(makeReq('POST', 'key-1'));

    expect(handler).toHaveBeenCalledTimes(1);
    expect(res.status).toBe(201);
    expect(mocks.logPrisma.idempotencyKey.delete).toHaveBeenCalledWith({ where: { key: 'key-1' } });
  });

  it('runs the handler once for a new key and stores the response with caller context', async () => {
    mocks.logPrisma.idempotencyKey.findUnique.mockResolvedValue(null);
    const handler = makeHandler();
    const route = withAuthContext(handler);

    const res = await route(makeReq('POST', 'key-2'));

    expect(res.status).toBe(201);
    expect(handler).toHaveBeenCalledTimes(1);
    expect(mocks.logPrisma.idempotencyKey.create).toHaveBeenCalledTimes(1);
    const stored = (mocks.logPrisma.idempotencyKey.create.mock.calls[0] as any[])[0].data;
    expect(stored).toMatchObject({
      key: 'key-2',
      method: 'POST',
      path: '/api/feed-log',
      caretakerId: 'ct1',
      familyId: 'fam1',
      status: 201,
    });
    // only a minimal marker body is persisted — never the full response body
    expect(JSON.parse(stored.body)).toEqual({ success: true, idempotentReplay: true });
  });

  it('does not store error responses', async () => {
    mocks.logPrisma.idempotencyKey.findUnique.mockResolvedValue(null);
    const handler = vi.fn(async () =>
      NextResponse.json({ success: false, error: 'An active activity session already exists for this baby.' }, { status: 409 })
    );
    const route = withAuthContext(handler);

    const res = await route(makeReq('POST', 'key-3'));

    expect(res.status).toBe(409);
    expect(mocks.logPrisma.idempotencyKey.create).not.toHaveBeenCalled();
  });

  it('does not match a stored response when the query string differs', async () => {
    mocks.logPrisma.idempotencyKey.findUnique.mockResolvedValue(storedRow());
    const handler = makeHandler();
    const route = withAuthContext(handler);

    await route(makeReq('POST', 'key-1', 'http://localhost/api/feed-log?babyId=2'));

    // stored path is '/api/feed-log' (no query) — request has ?babyId=2 → miss
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it('runs the handler only once for concurrent requests with the same key', async () => {
    mocks.logPrisma.idempotencyKey.findUnique.mockResolvedValue(null);
    let resolveHandler: ((r: NextResponse<any>) => void) | undefined;
    const handler = vi.fn(
      (): Promise<NextResponse<any>> => new Promise<NextResponse<any>>((res) => { resolveHandler = res; })
    );
    const route = withAuthContext(handler);

    const p1 = route(makeReq('POST', 'key-race'));
    const p2 = route(makeReq('POST', 'key-race'));
    await vi.waitFor(() => expect(handler).toHaveBeenCalledTimes(1));
    resolveHandler!(NextResponse.json({ success: true, data: { id: 'race-winner' } }, { status: 201 }));
    const [r1, r2] = await Promise.all([p1, p2]);

    expect(handler).toHaveBeenCalledTimes(1);
    expect(r1.status).toBe(201);
    expect(await r1.json()).toEqual({ success: true, data: { id: 'race-winner' } });
    expect(await r2.json()).toEqual({ success: true, data: { id: 'race-winner' } });
  });

  it('does not share an in-flight execution between different callers sending the same key concurrently', async () => {
    mocks.logPrisma.idempotencyKey.findUnique.mockResolvedValue(null);
    const resolvers: Array<(r: NextResponse<any>) => void> = [];
    const handler = vi.fn(
      (): Promise<NextResponse<any>> => new Promise<NextResponse<any>>((res) => { resolvers.push(res); })
    );
    const route = withAuthContext(handler);

    const account1 = {
      closed: false, verified: true, betaparticipant: false, trialEnds: null,
      planExpires: null, planType: 'pro',
      family: { id: 'fam1', slug: 'my-family' },
      caretaker: { id: 'ct1', role: 'ADMIN', type: 'ACCOUNT', loginId: 'owner' },
    };
    const account2 = {
      closed: false, verified: true, betaparticipant: false, trialEnds: null,
      planExpires: null, planType: 'pro',
      family: { id: 'fam2', slug: 'other-family' },
      caretaker: { id: 'ct2', role: 'ADMIN', type: 'ACCOUNT', loginId: 'other' },
    };
    mocks.prisma.account.findUnique
      .mockImplementationOnce(async () => account1)
      .mockImplementation(async () => account2);

    const p1 = route(makeReq('POST', 'key-shared'));
    const otherToken = jwt.sign(
      { isAccountAuth: true, accountId: 'acc2', accountEmail: 'b@example.com' },
      JWT_SECRET
    );
    const req2 = new NextRequest('http://localhost/api/feed-log', {
      method: 'POST',
      headers: { Authorization: `Bearer ${otherToken}`, 'Idempotency-Key': 'key-shared' },
      body: '{}',
    });
    const p2 = route(req2);

    // same key, different caller scope -> two separate handler executions
    await vi.waitFor(() => expect(handler).toHaveBeenCalledTimes(2));
    resolvers.forEach((r) =>
      r(NextResponse.json({ success: true, data: { id: 'x' } }, { status: 201 }))
    );
    const [r1, r2] = await Promise.all([p1, p2]);

    expect(r1.status).toBe(201);
    expect(r2.status).toBe(201);
    // each response was stored under its own caller context
    const storedContexts = mocks.logPrisma.idempotencyKey.create.mock.calls.map(
      (c) => ((c as any[])[0] as any).data.familyId
    );
    expect(storedContexts).toEqual(['fam1', 'fam2']);
  });

  it('enforces the per-caller key cap only on the 1% maintenance roll', async () => {
    mocks.logPrisma.idempotencyKey.findUnique.mockResolvedValue(null);
    const handler = makeHandler();
    const route = withAuthContext(handler);

    // 99% of writes: no count/findMany overhead
    const randomSpy = vi.spyOn(Math, 'random').mockReturnValue(0.5);
    await route(makeReq('POST', 'key-cap-1'));
    expect(mocks.logPrisma.idempotencyKey.count).not.toHaveBeenCalled();

    // 1% roll: cap check runs, over the cap the caller's oldest rows are dropped
    mocks.logPrisma.idempotencyKey.count.mockResolvedValue(600);
    mocks.logPrisma.idempotencyKey.findMany.mockResolvedValue(
      Array.from({ length: 50 }, (_, i) => ({ key: `old-${i}` })) as any
    );
    randomSpy.mockReturnValue(0.001);
    await route(makeReq('POST', 'key-cap-2'));
    expect(mocks.logPrisma.idempotencyKey.count).toHaveBeenCalled();
    expect(mocks.logPrisma.idempotencyKey.deleteMany).toHaveBeenCalledWith({
      where: { key: { in: expect.arrayContaining(['old-0', 'old-49']) } },
    });
    randomSpy.mockRestore();
  });

  it('ignores the Idempotency-Key header on GET requests', async () => {
    const handler = makeHandler();
    const route = withAuthContext(handler);

    const res = await route(makeReq('GET', 'key-4'));

    expect(res.status).toBe(201);
    expect(handler).toHaveBeenCalledTimes(1);
    expect(mocks.logPrisma.idempotencyKey.findUnique).not.toHaveBeenCalled();
    expect(mocks.logPrisma.idempotencyKey.create).not.toHaveBeenCalled();
  });

  it('passes requests without an Idempotency-Key straight through', async () => {
    const handler = makeHandler();
    const route = withAuthContext(handler);

    const res = await route(makeReq('POST'));

    expect(res.status).toBe(201);
    expect(handler).toHaveBeenCalledTimes(1);
    expect(mocks.logPrisma.idempotencyKey.findUnique).not.toHaveBeenCalled();
    expect(mocks.logPrisma.idempotencyKey.create).not.toHaveBeenCalled();
  });
});
