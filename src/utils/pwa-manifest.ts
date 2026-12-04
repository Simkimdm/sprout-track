import { buildManifestIcons, ManifestIcon } from './pwa-icons';
import {
  QUICK_ACTION_DEFINITIONS,
  QUICK_PAGES,
  buildPagePath,
  buildQuickActionPath,
} from './quickActions';

export type ManifestShortcut = {
  name: string;
  short_name: string;
  description: string;
  url: string;
  icons: { src: string; sizes: string; type: 'image/png' }[];
};

export type WebManifest = {
  id: string;
  name: string;
  short_name: string;
  description: string;
  start_url: string;
  scope: string;
  display: string;
  background_color: string;
  theme_color: string;
  icons: ManifestIcon[];
  shortcuts: ManifestShortcut[];
};

/**
 * Per-family web-app manifest. Served by /api/manifest/[slug] so every family
 * slug gets its own installable app. The `shortcuts` point at deep links that
 * start/stop feeding or open a page — they show up in the home-screen
 * long-press menu (Android) and can be reused by iOS Shortcuts via "Open URL".
 */
export function buildManifest(slug: string): WebManifest {
  const shortcutIcon = (src: string) => [{ src, sizes: '128x128', type: 'image/png' as const }];

  const shortcuts: ManifestShortcut[] = [
    ...QUICK_ACTION_DEFINITIONS.map((action) => ({
      name: action.manifestName,
      short_name: action.manifestShortName,
      description: action.manifestName,
      url: buildQuickActionPath(slug, action.id, action.side),
      icons: shortcutIcon(action.icon),
    })),
    ...QUICK_PAGES.map((page) => ({
      name: page.manifestName,
      short_name: page.manifestShortName,
      description: `Open ${page.manifestName}`,
      url: buildPagePath(slug, page.path),
      icons: shortcutIcon(page.icon),
    })),
  ];

  return {
    id: `/${slug}/`,
    name: 'Sprout Track',
    short_name: 'Sprout Track',
    description: "Track your baby's sleep, feeding, diapers, milestones, and more.",
    start_url: `/${slug}/`,
    scope: '/',
    display: 'standalone',
    background_color: '#0d9488',
    theme_color: '#0d9488',
    icons: buildManifestIcons(),
    shortcuts,
  };
}
