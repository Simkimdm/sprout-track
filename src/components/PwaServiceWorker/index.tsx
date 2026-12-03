'use client';

import { useEffect } from 'react';
import { registerPwaServiceWorker, postToServiceWorker } from '@/src/lib/notifications/client';

function requestOutboxReplay() {
  postToServiceWorker({ type: 'REPLAY_OUTBOX' });
}

export function PwaServiceWorker() {
  useEffect(() => {
    registerPwaServiceWorker();
    // Replay queued offline writes on load and whenever connectivity returns
    // (fallback for browsers without Background Sync).
    requestOutboxReplay();
    window.addEventListener('online', requestOutboxReplay);
    return () => window.removeEventListener('online', requestOutboxReplay);
  }, []);

  return null;
}
