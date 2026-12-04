'use client';

import React, { useState } from 'react';
import Image from 'next/image';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from '@/src/components/ui/dialog';
import { Button } from '@/src/components/ui/button';
import { Check, Copy } from 'lucide-react';
import { useLocalization } from '@/src/context/localization';
import { useToast } from '@/src/components/ui/toast';
import {
  QUICK_ACTION_DEFINITIONS,
  QUICK_PAGES,
  buildPagePath,
  buildQuickActionUrl,
} from '@/src/utils/quickActions';

interface ShortcutsModalProps {
  open: boolean;
  onClose: () => void;
  familySlug?: string;
}

/**
 * Lists the deep-link URLs behind the quick actions (start/stop/switch feeding,
 * log a bottle) and the main pages, so they can be pasted into an iOS Shortcut
 * ("Open URL" action), a home-screen widget, or a Shortcuts automation.
 */
export default function ShortcutsModal({ open, onClose, familySlug }: ShortcutsModalProps) {
  const { t } = useLocalization();
  const { showToast } = useToast();
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const origin = typeof window !== 'undefined' ? window.location.origin : '';
  const slug = familySlug ?? '';

  const copy = async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      showToast({ variant: 'error', message: t('Quick action failed') });
      return;
    }
    setCopiedKey(key);
    showToast({ variant: 'success', message: t('Link copied') });
    window.setTimeout(() => setCopiedKey((current) => (current === key ? null : current)), 2000);
  };

  const renderRow = (key: string, icon: string, label: string, url: string) => (
    <div key={key} className="flex items-center gap-3 py-2 border-b border-slate-100 last:border-0">
      <Image src={icon} alt="" width={24} height={24} aria-hidden="true" className="shrink-0" />
      <div className="flex-1 min-w-0">
        <div className="text-sm font-medium text-slate-800 dark:text-slate-100">{label}</div>
        <div className="text-xs text-slate-500 dark:text-slate-400 truncate">{url}</div>
      </div>
      <Button
        variant="outline"
        size="sm"
        onClick={() => copy(key, url)}
        aria-label={`${t('Copy link')}: ${label}`}
      >
        {copiedKey === key ? (
          <Check className="h-4 w-4 text-teal-600" aria-hidden="true" />
        ) : (
          <Copy className="h-4 w-4" aria-hidden="true" />
        )}
        <span className="ml-1 hidden sm:inline">{t('Copy link')}</span>
      </Button>
    </div>
  );

  return (
    <Dialog open={open} onOpenChange={onClose}>
      <DialogContent className="max-w-lg max-h-[85dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{t('Shortcuts & Widgets')}</DialogTitle>
          <DialogDescription>
            {t('Start or stop feeding and open pages via links, shortcuts and widgets')}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-6 min-w-0">
          <div>
            <h3 className="form-label mb-2">{t('Quick actions')}</h3>
            <div>
              {QUICK_ACTION_DEFINITIONS.map((action) =>
                renderRow(
                  `action-${action.id}-${action.side ?? 'auto'}`,
                  action.icon,
                  t(action.labelKey),
                  buildQuickActionUrl(origin, slug, action.id, action.side)
                )
              )}
            </div>
          </div>

          <div>
            <h3 className="form-label mb-2">{t('Open pages')}</h3>
            <div>
              {QUICK_PAGES.map((page) =>
                renderRow(
                  `page-${page.path}`,
                  page.icon,
                  t(page.labelKey),
                  `${origin}${buildPagePath(slug, page.path)}`
                )
              )}
            </div>
          </div>

          <div className="rounded-md bg-slate-50 dark:bg-slate-800 p-3 text-xs text-slate-600 dark:text-slate-300 space-y-2">
            <p>{t('On iOS, create a shortcut in the Shortcuts app with the "Open URL" action and paste one of the links above. Add it to the Home Screen or a Shortcuts widget, or run it from an automation (e.g. an NFC tag or a Focus mode).')}</p>
            <p>{t('In the native app the same actions are available via the URL scheme, e.g. sprouttrack://quick/feed-stop. Lock Screen widgets are only possible with the native app.')}</p>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
