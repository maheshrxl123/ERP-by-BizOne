import { Suspense, lazy, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { extractBillShareTokenFromUrl } from './core/billShare.ts';
import StorefrontApp from './StorefrontApp.tsx';
import './index.css';

const PublicBillShareView = lazy(() =>
  import('./modules/bills/PublicBillShareView.tsx').then((m) => ({
    default: m.PublicBillShareView,
  }))
);

function RootEntry() {
  const [shareToken, setShareToken] = useState<string>(() =>
    typeof window !== 'undefined'
      ? extractBillShareTokenFromUrl(window.location.pathname, window.location.search)
      : ''
  );

  useEffect(() => {
    const onPopState = () => {
      setShareToken(
        extractBillShareTokenFromUrl(window.location.pathname, window.location.search)
      );
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  if (shareToken) {
    return (
      <Suspense
        fallback={
          <div className="min-h-screen bg-[var(--bg)] text-[var(--text)] flex items-center justify-center p-6 text-sm text-[var(--text-muted)]">
            Loading invoice document...
          </div>
        }
      >
        <PublicBillShareView shareToken={shareToken} />
      </Suspense>
    );
  }

  return <StorefrontApp />;
}

createRoot(document.getElementById('root')!).render(<RootEntry />);
