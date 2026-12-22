'use client';

import { CircleAlert } from 'lucide-react';
import type { ReactNode } from 'react';

export function InlineNotice({
  children,
  tone = 'warning',
}: {
  children: ReactNode;
  tone?: 'warning' | 'error';
}) {
  return (
    <div
      className="execution-notice review-notice"
      data-tone={tone}
      role={tone === 'error' ? 'alert' : 'status'}
    >
      <CircleAlert aria-hidden="true" />
      <span>{children}</span>
    </div>
  );
}
