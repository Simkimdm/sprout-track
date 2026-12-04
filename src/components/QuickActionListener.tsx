'use client';

import { Suspense } from 'react';
import { useQuickActions } from '@/src/hooks/useQuickActions';

/**
 * Runs deep-link quick actions (?quick=feed-start / feed-stop / feed-switch /
 * bottle, or sprouttrack:// URLs forwarded by the native shell). Mounted once in
 * the app layout; wrapped in Suspense because the hook reads useSearchParams.
 */
export default function QuickActionListener({
  ready,
  babyId,
}: {
  ready: boolean;
  babyId: string | null;
}) {
  return (
    <Suspense fallback={null}>
      <QuickActionListenerInner ready={ready} babyId={babyId} />
    </Suspense>
  );
}

function QuickActionListenerInner({
  ready,
  babyId,
}: {
  ready: boolean;
  babyId: string | null;
}) {
  useQuickActions({ ready, babyId });
  return null;
}
