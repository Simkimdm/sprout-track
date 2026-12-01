'use client';

import { useEffect, useState } from 'react';
import { WifiOff, CloudUpload, AlertTriangle } from 'lucide-react';
import { cn } from '@/src/lib/utils';
import { useTheme } from '@/src/context/theme';
import { useLocalization } from '@/src/context/localization';
import './offline-indicator.css';

export function OfflineIndicator() {
  const { theme } = useTheme();
  const { t } = useLocalization();
  const [isOffline, setIsOffline] = useState(false);
  const [pending, setPending] = useState(0);
  const [failed, setFailed] = useState(0);

  useEffect(() => {
    const updateOnline = () => setIsOffline(!navigator.onLine);
    updateOnline();
    window.addEventListener('online', updateOnline);
    window.addEventListener('offline', updateOnline);

    const hasSW = 'serviceWorker' in navigator;
    const onSwMessage = (event: MessageEvent) => {
      const data = event.data;
      if (!data || data.type !== 'OUTBOX_UPDATE') return;
      setPending(typeof data.pending === 'number' ? data.pending : 0);
      setFailed(typeof data.failed === 'number' ? data.failed : 0);
    };
    if (hasSW) {
      navigator.serviceWorker.addEventListener('message', onSwMessage);
      const askStatus = { type: 'GET_OUTBOX_STATUS' };
      navigator.serviceWorker.controller?.postMessage(askStatus);
      navigator.serviceWorker.ready
        .then((reg) => reg.active?.postMessage(askStatus))
        .catch(() => {});
    }

    return () => {
      window.removeEventListener('online', updateOnline);
      window.removeEventListener('offline', updateOnline);
      if (hasSW) {
        navigator.serviceWorker.removeEventListener('message', onSwMessage);
      }
    };
  }, []);

  const retryFailed = () => {
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.controller?.postMessage({ type: 'RETRY_FAILED_OUTBOX' });
    }
  };

  if (!isOffline && pending === 0 && failed === 0) return null;

  let icon = <WifiOff aria-hidden="true" className="offline-indicator-icon" />;
  let text = t("Offline — new entries are queued and sync automatically when you're back online.");
  if (failed > 0) {
    icon = <AlertTriangle aria-hidden="true" className="offline-indicator-icon" />;
    text = t('Some changes could not be synced (e.g. another user started an activity for this baby). Please review them.');
  } else if (pending > 0) {
    icon = <CloudUpload aria-hidden="true" className="offline-indicator-icon" />;
    text = t("Changes pending — they sync automatically when you're back online.");
  }

  return (
    <div
      role="status"
      aria-live="polite"
      className={cn(
        'offline-indicator',
        failed > 0 && 'offline-indicator-error',
        theme === 'dark' && 'offline-indicator-dark',
        failed > 0 && theme === 'dark' && 'offline-indicator-error-dark'
      )}
    >
      {icon}
      <span>{text}</span>
      {failed > 0 && (
        <button type="button" className="offline-indicator-retry" onClick={retryFailed}>
          {t('Retry')}
        </button>
      )}
    </div>
  );
}
