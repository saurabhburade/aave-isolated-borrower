'use client';

import { motion, useReducedMotion } from 'motion/react';
import Link from 'next/link';
import { type ReactNode, useLayoutEffect, useRef, useState } from 'react';
import { useAccount, useSwitchChain } from 'wagmi';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { MotionButton as Button } from '@/components/ui/motion-button';
import { getNetwork } from '@/lib/networks';
import { InlineNotice } from './inline-notice';
import { MorphingText } from './morphing-text';

function ConfirmationStatus({ children }: { children: ReactNode }) {
  const reducedMotion = useReducedMotion();
  const contentRef = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState(0);

  useLayoutEffect(() => {
    const content = contentRef.current;
    if (!content) return;
    const measure = () => setHeight(Math.ceil(content.getBoundingClientRect().height));
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(content);
    return () => observer.disconnect();
  }, []);

  return (
    <motion.div
      className="review-status"
      initial={false}
      animate={{ height: reducedMotion ? 'auto' : height }}
      transition={reducedMotion ? { duration: 0 } : { duration: 0.3, ease: [0.22, 1, 0.36, 1] }}
    >
      <div ref={contentRef}>{children}</div>
    </motion.div>
  );
}

export function ConfirmationDialog({
  open,
  title,
  description,
  busy,
  done,
  chainId,
  networkMismatch,
  actionDisabled,
  onConfirm,
  onClose,
  onNetworkSwitched,
  successAction,
  secondaryAction,
  children,
  status,
}: {
  open: boolean;
  title: string;
  description: string;
  busy: boolean;
  done: boolean;
  chainId?: number;
  networkMismatch?: boolean;
  actionDisabled: boolean;
  onConfirm: () => void;
  onClose: () => void;
  onNetworkSwitched: () => void;
  successAction?: { label: string; href: string };
  secondaryAction?: { label: string; onClick: () => void; disabled?: boolean };
  children: ReactNode;
  status?: ReactNode;
}) {
  const { chainId: walletChainId, connector, isConnected } = useAccount();
  const network = chainId === undefined ? undefined : getNetwork(chainId);
  const switchTarget =
    isConnected && !busy && !done && (networkMismatch || walletChainId !== chainId)
      ? network
      : undefined;
  const { switchChain, isPending, isError, reset } = useSwitchChain({
    mutation: {
      onSuccess: async (_, { connector, chainId }) => {
        if (!connector || (await connector.getChainId()) !== chainId)
          throw new Error('The wallet has not switched networks.');
        onNetworkSwitched();
      },
    },
  });
  const switchFailed = Boolean(switchTarget && isError);
  const close = () => {
    if (!isPending) reset();
    onClose();
  };
  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) close();
      }}
    >
      <DialogContent className="review-dialog">
        <DialogHeader className="review-header">
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription className="sr-only">{description}</DialogDescription>
        </DialogHeader>
        <div
          className="review-scroll"
          onSubmitCapture={(event) => {
            if (switchTarget || isPending) {
              event.preventDefault();
              event.stopPropagation();
            }
          }}
        >
          {children}
        </div>
        {status || switchFailed ? (
          <ConfirmationStatus>
            {switchFailed ? (
              <InlineNotice tone="error">
                Couldn’t switch to {switchTarget?.name}. Select it in your wallet and try again.
              </InlineNotice>
            ) : null}
            {status}
          </ConfirmationStatus>
        ) : null}
        <div className="review-footer">
          <div>
            <Button
              size="base"
              variant="outline"
              disabled={!busy && secondaryAction?.disabled}
              onClick={done || busy ? close : (secondaryAction?.onClick ?? close)}
            >
              <MorphingText
                text={done ? 'Close' : busy ? 'Cancel' : (secondaryAction?.label ?? 'Cancel')}
              />
            </Button>
            {done ? (
              successAction ? (
                <Button
                  size="base"
                  nativeButton={false}
                  role="link"
                  render={<Link href={successAction.href} />}
                >
                  <MorphingText text={successAction.label} />
                </Button>
              ) : null
            ) : (
              <Button
                size="base"
                aria-busy={busy || isPending}
                className={
                  switchTarget || isPending ? 'h-auto min-h-10 whitespace-normal py-2' : undefined
                }
                disabled={busy || isPending || (switchTarget ? !connector : actionDisabled)}
                onClick={() => {
                  if (switchTarget && connector)
                    switchChain({ chainId: switchTarget.id, connector });
                  else onConfirm();
                }}
              >
                {isPending
                  ? 'Switching network…'
                  : switchTarget
                    ? `Switch to ${switchTarget.name}`
                    : 'Confirm'}
              </Button>
            )}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
