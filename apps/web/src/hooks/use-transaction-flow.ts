'use client';

import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useRef, useState } from 'react';
import { type Address, BaseError, decodeFunctionResult, type Hex } from 'viem';
import { useAccount, usePublicClient, useWalletClient } from 'wagmi';
import { factoryAbi } from '@/lib/abis';
import type { ReviewPlan } from '@/lib/domain';
import { waitForPositionConfirmation } from '@/lib/position-confirmation';
import { assertPositionHasNoDebt, confirmsAccountDeployment } from '@/lib/position-deployment';
import { walletBalancePrefix } from '@/lib/wallet-balances';

const erc20Abi = [
  {
    type: 'function',
    name: 'approve',
    stateMutability: 'nonpayable',
    inputs: [
      { name: 'spender', type: 'address' },
      { name: 'amount', type: 'uint256' },
    ],
    outputs: [{ type: 'bool' }],
  },
  {
    type: 'function',
    name: 'allowance',
    stateMutability: 'view',
    inputs: [
      { name: 'owner', type: 'address' },
      { name: 'spender', type: 'address' },
    ],
    outputs: [{ type: 'uint256' }],
  },
] as const;
type Phase =
  | 'idle'
  | 'deploying'
  | 'approving'
  | 'preparing'
  | 'signing'
  | 'confirming'
  | 'syncing'
  | 'pending-native'
  | 'success'
  | 'reverted'
  | 'error';

class TransactionRevertedError extends Error {}
class WalletNetworkChangedError extends Error {
  constructor() {
    super('The wallet network changed. Switch networks to continue.');
  }
}

export type ApprovalTransaction = {
  id: string;
  title: string;
  hash?: `0x${string}`;
  state: 'active' | 'done' | 'failed' | 'unknown';
  label: string;
};

interface CreationProgress {
  chainId: number;
  deploymentHash?: Hex;
  openingHash?: Hex;
  saveDeployment: (hash?: Hex) => void;
  saveOpening: (hash?: Hex) => void;
  onOpened: () => void;
}

export function useTransactionFlow() {
  const queryClient = useQueryClient();
  const publicClient = usePublicClient();
  const { data: walletClient } = useWalletClient();
  const { address, chainId } = useAccount();
  const [phase, setPhase] = useState<Phase>('idle');
  const [error, setError] = useState<string | null>(null);
  const [networkMismatch, setNetworkMismatch] = useState(false);
  const [hash, setHash] = useState<`0x${string}` | null>(null);
  const [approvalTransactions, setApprovalTransactions] = useState<ApprovalTransaction[]>([]);
  const generation = useRef(0);
  const running = useRef(false);
  const stateTracking = useRef<AbortController | null>(null);

  const execute = useCallback(
    async (
      source: ReviewPlan | ((signal: AbortSignal) => Promise<ReviewPlan>),
      creation?: CreationProgress,
    ) => {
      if (running.current) {
        setError(
          'A previous wallet request or transaction is still pending. Complete it before retrying.',
        );
        setPhase('error');
        return;
      }
      running.current = true;
      const current = ++generation.current;
      const cancelled = new Error('Review closed.');
      const assertCurrent = () => {
        if (current !== generation.current) throw cancelled;
      };
      setError(null);
      setNetworkMismatch(false);
      setHash(null);
      setApprovalTransactions([]);
      try {
        if (!walletClient || !publicClient || !address)
          throw new Error('Connect a wallet on the selected network before signing.');
        if (creation && chainId !== creation.chainId) throw new WalletNetworkChangedError();
        const refreshBalances = (marketChainId: number, owner: Address) => {
          const queryKey = walletBalancePrefix(marketChainId, owner);
          void queryClient
            .cancelQueries({ queryKey })
            .then(() => queryClient.invalidateQueries({ queryKey }))
            .catch(() => {});
        };
        const finishOpening = async (transactionHash: Hex) => {
          if (!creation) return;
          if (current === generation.current) {
            setHash(transactionHash);
            setPhase('confirming');
          }
          let replaced = false;
          const receipt = await publicClient.waitForTransactionReceipt({
            hash: transactionHash,
            confirmations: 1,
            onReplaced: ({ reason, transaction }) => {
              replaced = reason !== 'repriced';
              if (!replaced) {
                creation.saveOpening(transaction.hash);
                if (current === generation.current) setHash(transaction.hash);
              }
            },
          });
          if (receipt.status !== 'success' || replaced) {
            creation.saveOpening();
            throw new TransactionRevertedError(
              'The borrow transaction did not complete. The deployed account can be reused.',
            );
          }
          refreshBalances(creation.chainId, address);
          creation.onOpened();
          assertCurrent();
          setPhase('success');
          return receipt.transactionHash;
        };
        if (creation?.openingHash) return await finishOpening(creation.openingHash);
        setPhase('preparing');
        const preparation = new AbortController();
        stateTracking.current = preparation;
        const plan = typeof source === 'function' ? await source(preparation.signal) : source;
        if (stateTracking.current === preparation) stateTracking.current = null;
        assertCurrent();
        if (
          plan.freshness.status !== 'fresh' ||
          (!plan.request && !plan.managementActions?.length && !plan.riskAfter)
        )
          throw new Error(
            'Position data is unavailable or stale. Refresh the review before signing.',
          );
        if (address.toLowerCase() !== plan.owner.toLowerCase())
          throw new Error('The connected wallet changed. Re-open review before signing.');
        if (chainId !== plan.market.chainId) throw new WalletNetworkChangedError();
        if (Number(plan.deadline) * 1000 <= Date.now())
          throw new Error('These terms expired. Refresh the review before signing.');
        const assertLive = async () => {
          assertCurrent();
          const liveAddress = (await walletClient.getAddresses())[0];
          assertCurrent();
          const liveChain = await walletClient.getChainId();
          assertCurrent();
          if (!liveAddress || liveAddress.toLowerCase() !== plan.owner.toLowerCase())
            throw new Error('The connected wallet changed. Re-open review before signing.');
          if (liveChain !== plan.market.chainId) throw new WalletNetworkChangedError();
          return liveAddress;
        };
        if (plan.request) {
          const deployment = plan.accountDeployment;
          const accountKey = plan.account.toLowerCase();
          if (
            !creation ||
            !deployment ||
            plan.transaction.to.toLowerCase() !== accountKey ||
            plan.approvals.some(({ spender }) => spender.toLowerCase() !== accountKey)
          )
            throw new Error('The position has no verified account deployment plan.');
          const updateDeployment = (changes: Partial<ApprovalTransaction>) => {
            if (current === generation.current)
              setApprovalTransactions((rows) =>
                rows.map((row) => (row.id === 'account-deployment' ? { ...row, ...changes } : row)),
              );
          };
          setPhase('deploying');
          setApprovalTransactions([
            {
              id: 'account-deployment',
              title: 'Deploy position account',
              state: 'active',
              label: creation.deploymentHash ? 'Confirming' : 'Awaiting signature',
              hash: creation.deploymentHash,
            },
          ]);
          let deploymentHash = creation.deploymentHash;
          let deploymentReverted = false;
          try {
            if (!deploymentHash) {
              await assertLive();
              const call = await publicClient.call({
                account: plan.owner,
                to: deployment.to,
                data: deployment.data,
              });
              const predicted = decodeFunctionResult({
                abi: factoryAbi,
                functionName: 'createPosition',
                data: call.data ?? '0x',
              });
              if (predicted.toLowerCase() !== accountKey)
                throw new Error('Account deployment does not match the reviewed position.');
              await assertLive();
              deploymentHash = await walletClient.sendTransaction({
                to: deployment.to,
                data: deployment.data,
                value: 0n,
              });
              creation.saveDeployment(deploymentHash);
              updateDeployment({ hash: deploymentHash, label: 'Confirming' });
            }
            let replaced = false;
            const receipt = await publicClient.waitForTransactionReceipt({
              hash: deploymentHash,
              confirmations: 1,
              onReplaced: ({ reason, transaction }) => {
                replaced = reason !== 'repriced';
                if (!replaced) {
                  creation.saveDeployment(transaction.hash);
                  updateDeployment({ hash: transaction.hash });
                }
              },
            });
            if (receipt.status !== 'success' || replaced) {
              deploymentReverted = true;
              creation.saveDeployment();
              throw new Error('Position account deployment did not complete. Try again.');
            }
            assertCurrent();
            if (
              !confirmsAccountDeployment(
                receipt,
                deployment.to,
                plan.owner,
                plan.account,
                plan.market,
                plan.intentSalt,
              )
            )
              throw new Error('The deployment receipt does not match the reviewed position.');
            const code = await publicClient.getBytecode({
              address: plan.account,
              blockNumber: receipt.blockNumber,
            });
            if (!code || code === '0x')
              throw new Error('The deployed position account is not visible yet.');
            if (creation.deploymentHash)
              await assertPositionHasNoDebt(publicClient, plan.market, plan.account);
            updateDeployment({ state: 'done', label: 'Completed' });
          } catch (cause) {
            updateDeployment(
              deploymentHash && !deploymentReverted
                ? { state: 'unknown', label: 'Check status before retrying' }
                : { state: 'failed', label: 'Failed' },
            );
            throw cause;
          }
          await assertLive();
          if (Number(plan.deadline) * 1000 <= Date.now())
            throw new Error('These terms expired. Confirm again to refresh the review.');
        }
        let approvalIndex = 0;
        const submitApproval = async (
          approval: ReviewPlan['approvals'][number],
          amount: bigint,
          reset = false,
        ) => {
          await assertLive();
          const id = `approval-${approvalIndex++}`;
          const update = (changes: Partial<ApprovalTransaction>) => {
            if (current === generation.current)
              setApprovalTransactions((rows) =>
                rows.map((row) => (row.id === id ? { ...row, ...changes } : row)),
              );
          };
          setApprovalTransactions((rows) => [
            ...rows,
            {
              id,
              title: `${approval.token.symbol} ${reset ? 'allowance reset' : 'approval'}`,
              state: 'active',
              label: 'Awaiting signature',
            },
          ]);
          let submittedHash: `0x${string}` | undefined;
          let reverted = false;
          try {
            submittedHash = await walletClient.writeContract({
              address: approval.token.address,
              abi: erc20Abi,
              functionName: 'approve',
              args: [approval.spender, amount],
            });
            update({ hash: submittedHash, label: 'Confirming' });
            const receipt = await publicClient.waitForTransactionReceipt({ hash: submittedHash });
            assertCurrent();
            if (receipt.status !== 'success') {
              reverted = true;
              throw new Error(
                `${reset ? 'Allowance reset' : 'Approval'} for ${approval.token.symbol} reverted.`,
              );
            }
            update({ state: 'done', label: 'Completed' });
          } catch (cause) {
            update({
              state: submittedHash && !reverted ? 'unknown' : 'failed',
              label: submittedHash && !reverted ? 'Status unknown' : 'Failed',
            });
            throw cause;
          }
        };
        for (const approval of plan.approvals) {
          const liveAddress = await assertLive();
          setPhase('approving');
          const requested = BigInt(approval.amount || '0');
          const allowance = await publicClient.readContract({
            address: approval.token.address,
            abi: erc20Abi,
            functionName: 'allowance',
            args: [liveAddress, approval.spender],
          });
          assertCurrent();
          if (allowance >= requested) continue;
          if (allowance > 0n) {
            await submitApproval(approval, 0n, true);
            await assertLive();
          }
          await submitApproval(approval, requested);
          await assertLive();
        }
        await assertLive();
        setPhase('signing');
        await assertLive();
        if (Number(plan.deadline) * 1000 <= Date.now())
          throw new Error('These terms expired. Re-open review before signing.');
        const transactionHash = await walletClient.sendTransaction({
          to: plan.transaction.to,
          data: plan.transaction.data,
          value: BigInt(plan.transaction.value || '0'),
        });
        if (creation) {
          creation.saveOpening(transactionHash);
          return await finishOpening(transactionHash);
        }
        if (current === generation.current) {
          setHash(transactionHash);
          setPhase('confirming');
        }
        // A submitted transaction still needs a receipt, even after dismissal.
        const receipt = await publicClient.waitForTransactionReceipt({
          hash: transactionHash,
          confirmations: 1,
        });
        if (receipt.status === 'success') {
          refreshBalances(plan.market.chainId, plan.owner);
        }
        assertCurrent();
        if (receipt.status !== 'success')
          throw new TransactionRevertedError(
            'The transaction reverted. Your position was not changed.',
          );
        setPhase('syncing');
        const tracking = new AbortController();
        stateTracking.current = tracking;
        const positionReady = await waitForPositionConfirmation(plan, receipt.blockNumber, {
          signal: tracking.signal,
        });
        if (stateTracking.current === tracking) stateTracking.current = null;
        // Dismissal must not let a completed background read overwrite a new review.
        if (current !== generation.current) return transactionHash;
        if (!positionReady) {
          setPhase('pending-native');
          setError(
            'Transaction confirmed. Position data is still updating. Open Positions to check progress.',
          );
          return transactionHash;
        }
        setPhase('success');
        return transactionHash;
      } catch (cause) {
        if (cause === cancelled || current !== generation.current) return;
        const message =
          cause instanceof BaseError
            ? cause.shortMessage
            : cause instanceof Error
              ? cause.message
              : 'Wallet execution failed.';
        if (current === generation.current) {
          setError(message.slice(0, 300));
          setNetworkMismatch(cause instanceof WalletNetworkChangedError);
          setPhase(cause instanceof TransactionRevertedError ? 'reverted' : 'error');
        }
        throw cause;
      } finally {
        running.current = false;
      }
    },
    [address, chainId, publicClient, walletClient, queryClient],
  );

  const reset = useCallback(() => {
    generation.current += 1;
    stateTracking.current?.abort();
    stateTracking.current = null;
    setPhase('idle');
    setError(null);
    setNetworkMismatch(false);
    setHash(null);
    setApprovalTransactions([]);
  }, []);
  return { phase, error, networkMismatch, hash, approvalTransactions, execute, reset };
}
