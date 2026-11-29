# OfflineIndicator

Fixed bottom pill that reflects connectivity and the offline write outbox:

- **Offline** (`navigator.onLine === false`): cached data is shown; new entries are queued by the service worker and sync automatically.
- **Pending** (outbox has queued entries, e.g. right after going back online): sync is in progress.
- **Failed** (entries the server rejected on replay, e.g. a 409 because another user started an active session for the same baby first): shown in red so the user reviews them.

Mounted next to `PwaServiceWorker` in the app and nursery layouts. Listens to
`OUTBOX_UPDATE` messages from `public/sw.js` and asks the worker for the
current outbox status (`GET_OUTBOX_STATUS`) on mount.

## Usage

```tsx
import { OfflineIndicator } from '@/src/components/OfflineIndicator';

<OfflineIndicator />
```

Renders nothing while online with an empty outbox.
