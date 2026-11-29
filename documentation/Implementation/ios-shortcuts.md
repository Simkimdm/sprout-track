# iOS Shortcuts (Kurzbefehle) — downloadable `.shortcut` files

**Status:** Implemented
**UI:** Settings → Admin tab → "iOS Shortcuts" section (`src/components/forms/SettingsForm/IosShortcuts.tsx`)

## What it does

Lets iPhone users download ready-made `.shortcut` files that they import into the iOS
Shortcuts app. From there the shortcuts can be pinned to the **Lock Screen** or
**Home Screen** via the Shortcuts widget (or added to the Home Screen directly), giving
one-tap actions:

- **Feeding** (per baby): start breastfeeding left / right, end breastfeeding
- **Page switch**: open the dashboard, log-entry, calendar, or full-log page directly

Real iOS widgets (WidgetKit) would require native code in the companion Capacitor shell;
the Shortcuts widget is the web-app-compatible equivalent and is what this feature uses.

## How it works

- **Action shortcuts** call the existing hooks API, authenticated with a family API key
  (`st_live_…`, write scope):

  ```
  POST {origin}/api/hooks/v1/babies/{babyId}/activities
  Authorization: Bearer <api key>
  Content-Type: application/json

  { "type": "feed", "feedType": "BREAST", "action": "start", "side": "LEFT" }
  { "type": "feed", "feedType": "BREAST", "action": "end" }
  ```

  These map to the same `ActiveBreastFeed` session as the in-app timer, so both surfaces
  stay in sync. The shortcut adds a "Vibrate Device" action as haptic feedback.

- **Page shortcuts** are a single "Open URL" action pointing at
  `{origin}/{familySlug}` / `…/log-entry` / `…/calendar` / `…/full-log`.

- The `.shortcut` file is an XML property list generated **client-side** by
  `src/utils/iosShortcut.ts` (no server roundtrip, the API key never leaves the user's
  device except into the file they download). The generator emits the modern
  `is.workflow.actions.downloadurl` / `is.workflow.actions.openurl` action format
  (`WFURL`, `WFHTTPMethod`, `WFHTTPBodyType: JSON`, `WFHTTPHeaders`, `WFJSONValues` as
  `WFDictionaryFieldValue` items with `WFTextTokenString` values).
- The API key is pasted into an input in the settings section and embedded into the
  downloaded file. If left empty, the file contains the `st_live_YOUR_API_KEY`
  placeholder, which the user replaces inside the Shortcuts app after importing.
- Note: the hooks API requires HTTPS unless the host is a private/LAN address
  (`app/api/hooks/v1/auth.ts`), so self-hosters need to reach the instance via HTTPS
  (or LAN) from the iPhone for the shortcut to work.

## Files

- `src/utils/iosShortcut.ts` — pure plist/action builders + download helper
- `src/components/forms/SettingsForm/IosShortcuts.tsx` — settings UI (wired into `AdminTab.tsx`)
- `tests/iosShortcut.test.ts` — plist structure, escaping, URL building, catalog tests

## Setup for users (also shown in the UI)

1. Create an API key with write scope (Admin tab → API Keys), copy it once.
2. Paste it into "API key for the shortcuts" and download the `.shortcut` files
   (on the iPhone, or via AirDrop).
3. Tap the file → "Add Shortcut" in the Shortcuts app.
4. Long-press Lock/Home Screen → add the **Shortcuts** widget and pick the shortcut,
   or add the shortcut to the Home Screen via its share sheet.
