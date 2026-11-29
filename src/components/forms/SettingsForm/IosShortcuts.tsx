'use client';

import React, { useEffect, useState } from 'react';
import { Baby } from '@prisma/client';
import { Download, Smartphone } from 'lucide-react';
import { Button } from '@/src/components/ui/button';
import { Input } from '@/src/components/ui/input';
import { Label } from '@/src/components/ui/label';
import { useLocalization } from '@/src/context/localization';
import { useFamily } from '@/src/context/family';
import {
  API_KEY_PLACEHOLDER,
  FEED_SHORTCUTS,
  PAGE_SHORTCUTS,
  FeedShortcutDef,
  PageShortcutDef,
  buildFeedShortcutPlist,
  buildPageShortcutPlist,
  downloadShortcutFile,
  familyPageUrl,
  shortcutFileName,
} from '@/src/utils/iosShortcut';

interface IosShortcutsProps {
  babies: Baby[];
}

export default function IosShortcuts({ babies }: IosShortcutsProps) {
  const { t } = useLocalization();
  const { family } = useFamily();
  const [apiKey, setApiKey] = useState('');
  const [baseUrl, setBaseUrl] = useState('');

  useEffect(() => {
    setBaseUrl(window.location.origin);
  }, []);

  const activeBabies = babies.filter((b) => !b.inactive);
  const slug = family?.slug ?? '';

  const handleDownloadFeed = (baby: Baby, def: FeedShortcutDef) => {
    const plist = buildFeedShortcutPlist({ baseUrl, apiKey, babyId: baby.id, body: def.body });
    downloadShortcutFile(shortcutFileName(`Sprout Track - ${t(def.labelKey)}`), plist);
  };

  const handleDownloadPage = (def: PageShortcutDef) => {
    const plist = buildPageShortcutPlist(familyPageUrl(baseUrl, slug, def.path));
    downloadShortcutFile(shortcutFileName(`Sprout Track - ${t(def.labelKey)}`), plist);
  };

  return (
    <div>
      <h3 className="form-label mb-2 flex items-center gap-2">
        <Smartphone className="h-4 w-4" aria-hidden="true" />
        {t('iOS Shortcuts')}
      </h3>
      <p className="text-sm text-gray-500 mb-4">
        {t(
          'Download ready-made shortcuts for the iOS Shortcuts app: start or stop breastfeeding and jump straight to app pages — usable from the Lock Screen and Home Screen widgets.'
        )}
      </p>

      <div className="mb-4">
        <Label className="form-label" htmlFor="iosShortcutApiKey">
          {t('API key for the shortcuts')}
        </Label>
        <Input
          id="iosShortcutApiKey"
          type="password"
          autoComplete="off"
          placeholder={API_KEY_PLACEHOLDER}
          value={apiKey}
          onChange={(e) => setApiKey(e.target.value)}
          className="font-mono"
        />
        <p className="text-xs text-gray-500 mt-1">
          {t(
            'Paste an API key with write access here. It is only embedded into the downloaded .shortcut file on this device.'
          )}
        </p>
        {!apiKey.trim() && (
          <p className="text-xs text-amber-600 mt-1">
            {t(
              'No API key entered — the downloaded shortcut contains a placeholder. After importing, replace it with your API key inside the Shortcuts app.'
            )}
          </p>
        )}
      </div>

      {activeBabies.length > 0 && (
        <div className="mb-4">
          <Label className="form-label">{t('Feeding shortcuts')}</Label>
          {activeBabies.map((baby) => (
            <div key={baby.id} className="mb-3">
              <p className="text-sm mb-2">
                {t('Breastfeeding shortcuts for {babyName}').replace(
                  '{babyName}',
                  `${baby.firstName} ${baby.lastName}`
                )}
              </p>
              <div className="flex flex-wrap gap-2">
                {FEED_SHORTCUTS.map((def) => (
                  <Button
                    key={def.id}
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => handleDownloadFeed(baby, def)}
                  >
                    <Download className="h-3.5 w-3.5 mr-1.5" aria-hidden="true" />
                    {t(def.labelKey)}
                  </Button>
                ))}
              </div>
            </div>
          ))}
        </div>
      )}

      <div className="mb-4">
        <Label className="form-label">{t('Page shortcuts')}</Label>
        <div className="flex flex-wrap gap-2">
          {PAGE_SHORTCUTS.map((def) => (
            <Button
              key={def.id}
              type="button"
              variant="outline"
              size="sm"
              onClick={() => handleDownloadPage(def)}
              disabled={!slug}
            >
              <Download className="h-3.5 w-3.5 mr-1.5" aria-hidden="true" />
              {t(def.labelKey)}
            </Button>
          ))}
        </div>
      </div>

      <div>
        <Label className="form-label">{t('How to set up on your iPhone')}</Label>
        <p className="text-xs text-gray-500">
          {t(
            'Download a .shortcut file below (directly on your iPhone or via AirDrop), tap the file and choose “Add Shortcut”. Then add the Shortcuts widget to your Lock Screen or Home Screen and select the shortcut, or add the shortcut to your Home Screen via its share sheet.'
          )}
        </p>
      </div>
    </div>
  );
}
