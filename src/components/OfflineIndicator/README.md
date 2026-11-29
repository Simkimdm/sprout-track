# OfflineIndicator

Fixed bottom pill shown while the browser is offline (`navigator.onLine === false`).
Mounted next to `PwaServiceWorker` in the app and nursery layouts so users see why
new entries cannot be saved while cached data is still displayed.

## Usage

```tsx
import { OfflineIndicator } from '@/src/components/OfflineIndicator';

<OfflineIndicator />
```

Renders nothing while online. Listens to the `online`/`offline` window events and
uses the current theme for light/dark styling.
