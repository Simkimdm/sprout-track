'use client';

import { useEffect, useState } from 'react';
import { WifiOff } from 'lucide-react';
import { cn } from '@/src/lib/utils';
import { useTheme } from '@/src/context/theme';
import { useLocalization } from '@/src/context/localization';
import './offline-indicator.css';

export function OfflineIndicator() {
  const { theme } = useTheme();
  const { t } = useLocalization();
  const [isOffline, setIsOffline] = useState(false);

  useEffect(() => {
    const update = () => setIsOffline(!navigator.onLine);
    update();
    window.addEventListener('online', update);
    window.addEventListener('offline', update);
    return () => {
      window.removeEventListener('online', update);
      window.removeEventListener('offline', update);
    };
  }, []);

  if (!isOffline) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      className={cn('offline-indicator', theme === 'dark' && 'offline-indicator-dark')}
    >
      <WifiOff aria-hidden="true" className="offline-indicator-icon" />
      <span>{t('Offline — cached data is shown. New entries need a connection.')}</span>
    </div>
  );
}
