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
      deleteMany: vi.fn(() => Promise.resolve()),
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

function makeReq(method: string, idempotencyKey?: string): NextRequest {
  const headers: Record<string, string> = { Authorization: `Bearer ${makeToken()}` };
  if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey;
  return new NextRequest('http://localhost/api/feed-log', { method, headers, body: method === 'GET' ? undefined : '{}' });
}

function makeHandler() {
  return vi.fn(async () =>
    NextResponse.json({ success: true, data: { id: 'created-1' } }, { status: 201 })
  );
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

  it('returns the stored response for a repeated Idempotency-Key without calling the handler', async () => {
    mocks.logPrisma.idempotencyKey.findUnique.mockResolvedValue({
      key: 'key-1',
      status: 201,
      body: JSON.stringify({ success: true, data: { id: 'created-1' } }),
      createdAt: new Date(),
    });
    const handler = makeHandler();
    const route = withAuthContext(handler);

    const res = await route(makeReq('POST', 'key-1'));

    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ success: true, data: { id: 'created-1' } });
    expect(handler).not.toHaveBeenCalled();
    // Short-circuits before auth, so no DB lookups happen at all
    expect(mocks.prisma.account.findUnique).not.toHaveBeenCalled();
  });

  it('runs the handler once for a new key and stores the successful response', async () => {
    mocks.logPrisma.idempotencyKey.findUnique.mockResolvedValue(null);
    const handler = makeHandler();
    const route = withAuthContext(handler);

    const res = await route(makeReq('POST', 'key-2'));

    expect(res.status).toBe(201);
    expect(handler).toHaveBeenCalledTimes(1);
    expect(mocks.logPrisma.idempotencyKey.create).toHaveBeenCalledTimes(1);
    const stored = (mocks.logPrisma.idempotencyKey.create.mock.calls[0] as any[])[0].data;
    expect(stored.key).toBe('key-2');
    expect(stored.status).toBe(201);
    expect(JSON.parse(stored.body)).toEqual({ success: true, data: { id: 'created-1' } });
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
