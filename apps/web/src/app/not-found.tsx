'use client';

import { TriangleAlert } from 'lucide-react';
import { useRouter } from 'next/navigation';

export default function NotFound() {
  const router = useRouter();
  function goBack() {
    const navigation = (window as Window & { navigation?: { canGoBack: boolean } }).navigation;
    if (navigation?.canGoBack ?? window.history.length > 1) {
      window.history.back();
    } else {
      router.push('/');
    }
  }

  return (
    <main className="not-found-page" aria-labelledby="not-found-title">
      <div className="not-found-content">
        <TriangleAlert className="not-found-icon" aria-hidden="true" strokeWidth={2} />
        <h1 id="not-found-title" className="not-found-title">
          This page couldn’t load
        </h1>
        <p className="not-found-description">Reload to try again, or go back.</p>
        <div className="not-found-actions">
          <button
            type="button"
            className="not-found-reload"
            onClick={() => window.location.reload()}
          >
            Reload
          </button>
          <button type="button" className="not-found-back" onClick={goBack}>
            Back
          </button>
        </div>
      </div>
    </main>
  );
}
