import type { Metadata } from 'next';
import OfflinePage from './offline-page';

export const metadata: Metadata = {
  title: "You're offline",
  robots: { index: false, follow: false },
};

export default function Page() {
  return <OfflinePage />;
}
