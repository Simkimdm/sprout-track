'use client';

import { useEffect } from 'react';
import { WifiOff, RefreshCw } from 'lucide-react';
import { useLocalization } from '@/src/context/localization';
import './offline.css';

export default function OfflinePage() {
  const { t } = useLocalization();

  useEffect(() => {
    const useSystemTheme = localStorage.getItem('useSystemTheme') === 'true';
    const savedTheme = localStorage.getItem('theme');
    const dark = useSystemTheme
      ? window.matchMedia('(prefers-color-scheme: dark)').matches
      : savedTheme === 'dark';
    document.documentElement.classList.toggle('dark', dark);
  }, []);

  return (
    <main className="offline-page">
      <div className="offline-card">
        <WifiOff aria-hidden="true" className="offline-icon" />
        <h1 className="offline-title">{t("You're offline")}</h1>
        <p className="offline-text">
          {t('This page could not be loaded. Previously visited pages and data are still available, but new entries need an internet connection.')}
        </p>
        <button
          type="button"
          className="offline-retry"
          onClick={() => window.location.reload()}
        >
          <RefreshCw aria-hidden="true" className="offline-retry-icon" />
          {t('Try again')}
        </button>
      </div>
    </main>
  );
}
