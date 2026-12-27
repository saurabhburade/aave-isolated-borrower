import type { Address, Hex, ProtocolVersion } from './domain.ts';
import { assertSalt, localAddress, normalizeAddress } from './validation.ts';

export interface PositionIdentity {
  account: Address;
  version: ProtocolVersion;
  venue: Address;
  salt: Hex;
  createdBlock: bigint;
  createdTransaction: Hex;
}

export interface PositionAction {
  kind: number;
  token: Address;
  reserveId: bigint;
  amount: bigint;
  enabled: boolean;
  blockNumber: bigint;
  transactionHash: Hex;
  logIndex: number;
}

interface IndexedPosition extends Omit<PositionIdentity, 'createdBlock'> {
  id: string;
  chainId: number;
  owner: string;
  createdBlock: string | number;
  executions: { id: string }[];
}

interface IndexedAction extends Omit<PositionAction, 'reserveId' | 'amount' | 'blockNumber'> {
  position_id: string;
  owner: string;
  chainId: number;
  reserveId: string | number;
  amount: string | number;
  blockNumber: string | number;
}

interface ChainProgress {
  chainId: number;
  startBlock: number;
  progressBlock: number;
  isReady: boolean;
}

const positionsQuery = `query IndexedPositions($chainId: Int!, $owner: String!, $limit: Int!, $offset: Int!) {
  _meta(where: {chainId: {_eq: $chainId}}) { chainId startBlock progressBlock isReady }
  Position(
    where: {chainId: {_eq: $chainId}, owner: {_eq: $owner}}
    order_by: [{createdBlock: asc}, {id: asc}]
    limit: $limit, offset: $offset
  ) { id chainId account owner version venue salt createdBlock createdTransaction executions(limit: 1) { id } }
}`;

const actionsQuery = `query IndexedActions($chainId: Int!, $owner: String!, $limit: Int!, $offset: Int!) {
  PositionAction(
    where: {chainId: {_eq: $chainId}, owner: {_eq: $owner}}
    order_by: [{blockNumber: asc}, {logIndex: asc}, {id: asc}]
    limit: $limit, offset: $offset
  ) { position_id chainId owner kind token reserveId amount enabled blockNumber transactionHash logIndex }
}`;

const pageSize = 100;

export class PositionIndexerError extends Error {}

export async function loadIndexedPositions(owner: Address, chainId: number, startBlock: number) {
  const url = process.env.ENVIO_GRAPHQL_URL;
  if (!url) throw new PositionIndexerError('The public position indexer is not configured.');
  const token = process.env.ENVIO_GRAPHQL_BEARER_TOKEN;
  const signal = AbortSignal.timeout(10_000);
  const ownerKey = owner.toLowerCase();
  const query = async <T>(operation: string, offset: number): Promise<T> => {
    try {
      const response = await fetch(url, {
        method: 'POST',
        cache: 'no-store',
        headers: {
          'content-type': 'application/json',
          ...(token ? { authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({
          query: operation,
          variables: { chainId, owner: ownerKey, limit: pageSize, offset },
        }),
        signal,
      });
      if (!response.ok) throw new Error();
      // Hasura can encode bigints as JSON numbers. Preserve the original digits.
      const { data, errors } = JSON.parse(
        await response.text(),
        (_, value: unknown, context?: { source: string }) => {
          if (typeof value !== 'number' || Number.isSafeInteger(value)) return value;
          if (!context?.source) throw new Error();
          return context.source;
        },
      ) as { data?: T; errors?: unknown[] };
      if (errors?.length || !data) throw new Error();
      return data;
    } catch {
      throw new PositionIndexerError(
        'The public position indexer is unavailable. Refresh to try again.',
      );
    }
  };

  const positions: PositionIdentity[] = [];
  const actionsByAccount = new Map<Address, PositionAction[]>();
  const executedAccounts = new Set<Address>();
  const accountsById = new Map<string, Address>();
  let indexedBlock: bigint | undefined;
  for (let offset = 0; ; ) {
    const data = await query<{ _meta: ChainProgress[]; Position: IndexedPosition[] }>(
      positionsQuery,
      offset,
    );
    const progress = data._meta?.find((row) => row.chainId === chainId);
    if (!progress || !Number.isSafeInteger(progress.startBlock) || progress.startBlock > startBlock)
      throw new PositionIndexerError('The position indexer does not cover this deployment.');
    if (
      !progress.isReady ||
      !Number.isSafeInteger(progress.progressBlock) ||
      progress.progressBlock < startBlock
    )
      throw new PositionIndexerError(
        'The position indexer is still syncing this network. Refresh to try again.',
      );
    indexedBlock ??= BigInt(progress.progressBlock);
    if (BigInt(progress.progressBlock) < indexedBlock)
      throw new PositionIndexerError(
        'The position indexer is catching up after a chain reorganization.',
      );
    if (!Array.isArray(data.Position))
      throw new PositionIndexerError('The position indexer returned invalid positions.');
    if (!data.Position.length) break;
    for (const row of data.Position) {
      const createdBlock = BigInt(row.createdBlock);
      if (createdBlock > indexedBlock) continue;
      const account = localAddress(row.account, 'indexed account');
      const id = `${chainId}/${account.toLowerCase()}`;
      if (
        row.chainId !== chainId ||
        row.owner.toLowerCase() !== ownerKey ||
        row.id !== id ||
        createdBlock < BigInt(startBlock) ||
        (row.version !== 3 && row.version !== 4)
      )
        throw new PositionIndexerError('The position indexer returned an invalid position.');
      if (accountsById.has(id)) continue;
      accountsById.set(id, account);
      positions.push({
        account,
        createdBlock,
        createdTransaction: assertSalt(row.createdTransaction),
        salt: assertSalt(row.salt),
        venue: localAddress(row.venue, 'indexed venue'),
        version: row.version,
      });
      if (row.executions.length) executedAccounts.add(account);
    }
    offset += data.Position.length;
  }

  if (positions.length) {
    for (let offset = 0; ; ) {
      const data = await query<{ PositionAction: IndexedAction[] }>(actionsQuery, offset);
      if (!Array.isArray(data.PositionAction))
        throw new PositionIndexerError('The position indexer returned invalid activity.');
      if (!data.PositionAction.length) break;
      for (const row of data.PositionAction) {
        if (row.chainId !== chainId || row.owner.toLowerCase() !== ownerKey)
          throw new PositionIndexerError('The position indexer returned an invalid action.');
        const account = accountsById.get(row.position_id);
        const blockNumber = BigInt(row.blockNumber);
        if (!account || blockNumber > indexedBlock) continue;
        const actions = actionsByAccount.get(account) ?? [];
        if (!actionsByAccount.has(account)) actionsByAccount.set(account, actions);
        actions.push({
          kind: row.kind,
          token: normalizeAddress(row.token, 'indexed token'),
          reserveId: BigInt(row.reserveId),
          amount: BigInt(row.amount),
          enabled: row.enabled,
          blockNumber,
          transactionHash: assertSalt(row.transactionHash),
          logIndex: row.logIndex,
        });
      }
      offset += data.PositionAction.length;
    }
  }
  return { positions, actionsByAccount, executedAccounts, indexedBlock };
}
