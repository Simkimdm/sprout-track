import { NextResponse } from 'next/server';
import logPrisma from '../../../prisma/log-db';

// Replayed offline mutations are deduplicated by their Idempotency-Key header.
// Processed responses are kept for 48h (a replay can only happen within that
// window — the service worker deletes its outbox entry right after a
// successful response, so this only covers a crash in between).
const IDEMPOTENCY_TTL_MS = 48 * 60 * 60 * 1000;

export interface IdempotentResponse {
  status: number;
  body: unknown;
}

export async function getIdempotentResponse(key: string): Promise<IdempotentResponse | null> {
  try {
    const row = await logPrisma.idempotencyKey.findUnique({ where: { key } });
    if (!row) return null;
    return { status: row.status, body: JSON.parse(row.body) };
  } catch (error) {
    // Best-effort: if the log DB is unavailable, proceed without deduplication.
    console.error('Idempotency lookup failed:', error);
    return null;
  }
}

export async function storeIdempotentResponse(key: string, response: NextResponse): Promise<void> {
  try {
    const body = await response.clone().text();
    await logPrisma.idempotencyKey.create({
      data: { key, status: response.status, body },
    });
    // Opportunistic cleanup of expired keys.
    if (Math.random() < 0.01) {
      await logPrisma.idempotencyKey.deleteMany({
        where: { createdAt: { lt: new Date(Date.now() - IDEMPOTENCY_TTL_MS) } },
      });
    }
  } catch (error) {
    // A unique-constraint failure means the same key is being processed
    // concurrently — the other request stores the response. Anything else is
    // non-fatal: deduplication is an optimization, not a correctness requirement.
    console.error('Idempotency store failed:', error);
  }
}
