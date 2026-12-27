import {
  type Address,
  type Hex,
  type PublicClient,
  parseEventLogs,
  type TransactionReceipt,
} from 'viem';
import { accountAbi, factoryAbi, v3PoolAbi, v4SpokeAbi } from './abis.ts';
import type { Market } from './domain.ts';
import { ACTION } from './transaction-batch.ts';

export function isSetupAction(
  version: 3 | 4,
  action: { kind: number; amount: bigint; enabled: boolean },
): boolean {
  return (
    action.amount === 0n &&
    !action.enabled &&
    action.kind === (version === 3 ? ACTION.setCollateral : ACTION.refresh)
  );
}

// A receipt can authorize a retry only for this factory's unfunded setup transaction.
export function confirmsAccountDeployment(
  receipt: TransactionReceipt,
  factory: Address,
  owner: Address,
  account: Address,
  market: Pick<Market, 'version' | 'venue'>,
  salt: Hex,
): boolean {
  if (receipt.status !== 'success') return false;
  const created = parseEventLogs({
    abi: factoryAbi,
    eventName: 'PositionCreated',
    logs: receipt.logs,
  }).some(
    ({ address, args }) =>
      address.toLowerCase() === factory.toLowerCase() &&
      args.owner.toLowerCase() === owner.toLowerCase() &&
      args.account.toLowerCase() === account.toLowerCase() &&
      args.venue.toLowerCase() === market.venue.toLowerCase() &&
      args.version === market.version &&
      args.salt.toLowerCase() === salt.toLowerCase(),
  );
  const actions = parseEventLogs({
    abi: accountAbi,
    eventName: 'PositionAction',
    logs: receipt.logs.filter((log) => log.address.toLowerCase() === account.toLowerCase()),
  });
  return (
    created &&
    actions.length === 1 &&
    actions[0].args.owner.toLowerCase() === owner.toLowerCase() &&
    isSetupAction(market.version, actions[0].args)
  );
}

export async function assertPositionHasNoDebt(
  client: PublicClient,
  market: Pick<Market, 'version' | 'venue'>,
  account: Address,
) {
  const debt =
    market.version === 3
      ? (
          await client.readContract({
            address: market.venue,
            abi: v3PoolAbi,
            functionName: 'getUserAccountData',
            args: [account],
          })
        )[1]
      : (
          await client.readContract({
            address: market.venue,
            abi: v4SpokeAbi,
            functionName: 'getUserAccountData',
            args: [account],
          })
        )[6];
  if (debt !== 0n)
    throw Object.assign(new Error('This account already has debt. Open it in Positions.'), {
      code: 'position_exists',
    });
}
