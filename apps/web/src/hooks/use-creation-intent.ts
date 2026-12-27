'use client';

import { useCallback, useEffect, useState } from 'react';
import type { Hex } from '@/lib/domain';
import { createIntentSalt } from '@/lib/utils';

interface CreationIntent {
  salt: Hex;
  deploymentHash?: Hex;
  openingHash?: Hex;
}

function readIntent(key: string): CreationIntent | null {
  try {
    const value = JSON.parse(window.sessionStorage.getItem(key) ?? 'null') as CreationIntent | null;
    if (!value || !/^0x[0-9a-f]{64}$/i.test(value.salt)) return null;
    if (value.deploymentHash && !/^0x[0-9a-f]{64}$/i.test(value.deploymentHash)) return null;
    if (value.openingHash && !/^0x[0-9a-f]{64}$/i.test(value.openingHash)) return null;
    return value;
  } catch {
    return null;
  }
}

export function useCreationIntent(chainId: number, owner?: string, marketId?: string) {
  const [state, setState] = useState<{ key: string; intent: CreationIntent } | null>(null);
  const key =
    owner && marketId ? `aave-position:intent:${chainId}:${owner.toLowerCase()}:${marketId}` : null;
  useEffect(() => {
    if (!key) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- Clear the intent when the session-storage owner key is unavailable.
      setState(null);
      return;
    }
    const saved = readIntent(key);
    const intent = saved ?? { salt: createIntentSalt() };
    if (!saved) window.sessionStorage.setItem(key, JSON.stringify(intent));
    setState({ key, intent });
  }, [key]);
  const update = useCallback(
    (salt: Hex, patch: Partial<CreationIntent>) => {
      if (!key) return;
      const saved = readIntent(key);
      if (saved?.salt !== salt) return;
      const intent = { ...saved, ...patch };
      window.sessionStorage.setItem(key, JSON.stringify(intent));
      setState((current) =>
        current?.key === key && current.intent.salt === salt ? { key, intent } : current,
      );
    },
    [key],
  );
  const reset = useCallback(
    (salt: Hex) =>
      update(salt, { salt: createIntentSalt(), deploymentHash: undefined, openingHash: undefined }),
    [update],
  );
  return { intent: state?.key === key ? (state?.intent ?? null) : null, reset, update };
}
