import { NextResponse } from 'next/server';
import logPrisma from '../../../prisma/log-db';

// Replayed offline mutations are deduplicated by their Idempotency-Key header.
// Processed responses are kept for 48h — checked at LOOKUP time (a replay can
// only happen within that window; the service worker deletes its outbox entry
// right after a successful response, so this covers a crash in between).
const IDEMPOTENCY_TTL_MS = 48 * 60 * 60 * 1000;

export interface IdempotentResponse {
  status: number;
  body: unknown;
}

/**
 * The context a stored idempotency response is scoped to. A stored response
 * may contain family data and must only be returned to the same
 * authenticated caller hitting the same method + path.
 */
export interface IdempotencyContext {
  method: string;
  path: string;
  caretakerId: string | null;
  familyId: string | null;
}

export async function getIdempotentResponse(
  key: string,
  context: IdempotencyContext
): Promise<IdempotentResponse | null> {
  try {
    const row = await logPrisma.idempotencyKey.findUnique({ where: { key } });
    if (!row) return null;
    if (Date.now() - row.createdAt.getTime() > IDEMPOTENCY_TTL_MS) {
      // Expired: treat as absent (and clean up opportunistically).
      await logPrisma.idempotencyKey.delete({ where: { key } }).catch(() => {});
      return null;
    }
    if (
      row.method !== context.method ||
      row.path !== context.path ||
      (row.caretakerId ?? null) !== context.caretakerId ||
      (row.familyId ?? null) !== context.familyId
    ) {
      // Same key but different caller or endpoint — not a replay of this
      // request. Never return the stored body in that case.
      return null;
    }
    return { status: row.status, body: JSON.parse(row.body) };
  } catch (error) {
    // Best-effort: if the log DB is unavailable, proceed without deduplication.
    console.error('Idempotency lookup failed:', error);
    return null;
  }
}

// Per-caller cap on stored keys: the key is client-controlled, so without a
// cap an authenticated caller could create unbounded rows (TTL bounds them
// to 48h, but storage pressure is real). Over the cap, the caller's oldest
// rows are dropped to make room.
const MAX_KEYS_PER_CALLER = 500;

export async function storeIdempotentResponse(
  key: string,
  context: IdempotencyContext,
  response: NextResponse
): Promise<void> {
  try {
    // Only the status is meaningful for a replay (the service worker checks
    // the status only), so do NOT persist the full response body — mutation
    // responses can contain family/child data and would widen the
    // sensitive-data-at-rest footprint of the log DB.
    await logPrisma.idempotencyKey.create({
      data: {
        key,
        method: context.method,
        path: context.path,
        caretakerId: context.caretakerId,
        familyId: context.familyId,
        status: response.status,
        body: JSON.stringify({ success: true, idempotentReplay: true }),
      },
    });
    // Opportunistic maintenance (1% of writes) — keeps per-request overhead at
    // just the single INSERT: TTL cleanup + per-caller cap enforcement.
    if (Math.random() < 0.01) {
      await logPrisma.idempotencyKey.deleteMany({
        where: { createdAt: { lt: new Date(Date.now() - IDEMPOTENCY_TTL_MS) } },
      });
      const count = await logPrisma.idempotencyKey.count({
        where: { caretakerId: context.caretakerId },
      });
      if (count > MAX_KEYS_PER_CALLER) {
        const oldest = await logPrisma.idempotencyKey.findMany({
          where: { caretakerId: context.caretakerId },
          orderBy: { createdAt: 'asc' },
          take: Math.max(1, Math.floor(MAX_KEYS_PER_CALLER * 0.1)),
          select: { key: true },
        });
        await logPrisma.idempotencyKey.deleteMany({
          where: { key: { in: oldest.map((r) => r.key) } },
        });
      }
    }
  } catch (error) {
    // A unique-constraint failure means the same key is being processed
    // concurrently — the other request stores the response. Anything else is
    // non-fatal: deduplication is an optimization, not a correctness requirement.
    console.error('Idempotency store failed:', error);
  }
}
