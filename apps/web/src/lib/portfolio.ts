import { type Address, BaseError, formatUnits, type Hex, parseAbiItem } from 'viem';
import { accountAbi, factoryAbi } from './abis.ts';
import {
  createChainClient,
  loadDeploymentManifest,
  type ManifestMarket,
  marketId,
  unavailableFreshness,
  verifyDeploymentCode,
} from './deployment.ts';
import { discoverMarkets } from './discovery.ts';
import type { Activity, Position } from './domain.ts';
import { positionReserveTokens, readNativePosition } from './native.ts';
import { getNetwork } from './networks.ts';
import { isSetupAction } from './position-deployment.ts';
import { mapRpc } from './rpc-batch.ts';
import {
  loadIndexedPositions,
  type PositionAction,
  type PositionIdentity,
} from './server-position-indexer.ts';
import { LOCAL_CHAIN_ID, localAddress } from './validation.ts';

const positionCreatedEvent = parseAbiItem(
  'event PositionCreated(address indexed owner,address indexed account,address indexed venue,uint8 version,bytes32 salt)',
);
const actionEvent = parseAbiItem(
  'event PositionAction(address indexed owner,uint8 indexed kind,address indexed token,uint256 reserveId,uint256 amount,bool enabled)',
);
const executedEvent = parseAbiItem(
  'event AccountExecuted(address indexed owner,uint256 actionCount)',
);
function unknownPosition(
  manifest: Pick<ManifestMarket, 'version' | 'venue' | 'name'> &
    Partial<Pick<ManifestMarket, 'network' | 'verifiedBlock' | 'revision'>>,
  account: Address,
  owner: Address,
  salt: Hex,
  reason: string,
  chainId: number,
  activity: Activity[],
): Position {
  const market = {
    id: marketId(chainId, manifest.version, manifest.venue),
    chainId,
    version: manifest.version,
    venue: manifest.venue,
    name: manifest.name,
    network: manifest.network ?? getNetwork(chainId)?.name ?? String(chainId),
    assets: [],
    status: 'unavailable' as const,
    reason,
    verifiedBlock: manifest.verifiedBlock,
    revision: manifest.revision,
  };
  return {
    id: `${chainId}/${account.toLowerCase()}`,
    chainId,
    account,
    owner,
    market,
    salt,
    collaterals: [],
    debts: [],
    risk: {
      healthFactor: null,
      ltv: null,
      borrowCapacityUsd: null,
      collateralUsd: null,
      debtUsd: null,
      riskPremiumBps: null,
    },
    freshness: unavailableFreshness(reason),
    activity,
    status: 'unknown',
  };
}

async function readLogs<T>(
  fromBlock: bigint,
  toBlock: bigint,
  read: (from: bigint, to: bigint) => Promise<T[]>,
): Promise<T[]> {
  const logs: T[] = [];
  let span = toBlock - fromBlock + 1n;
  while (fromBlock <= toBlock) {
    const end = fromBlock + span - 1n;
    const lastBlock = end < toBlock ? end : toBlock;
    try {
      for (const log of await read(fromBlock, lastBlock)) logs.push(log);
      fromBlock = lastBlock + 1n;
    } catch (error) {
      if (
        !(error instanceof BaseError) ||
        !/block range|query returned more than|response size/i.test(error.details) ||
        lastBlock === fromBlock
      )
        throw error;
      span = (lastBlock - fromBlock + 1n) / 2n;
    }
  }
  return logs;
}

export async function loadPortfolio(
  ownerValue: unknown,
  chainId = LOCAL_CHAIN_ID,
  publicClient?: ReturnType<typeof createChainClient>,
): Promise<{ positions: Position[]; freshness: Position['freshness'] }> {
  const owner = localAddress(ownerValue, 'owner');
  const { manifest, reason } = await loadDeploymentManifest(chainId);
  if (!manifest)
    return {
      positions: [],
      freshness: unavailableFreshness(reason ?? 'Deployment manifest unavailable.'),
    };
  if (chainId !== LOCAL_CHAIN_ID && manifest.startBlock === undefined)
    throw new Error('The public factory deployment block is missing.');
  const indexed =
    chainId === LOCAL_CHAIN_ID
      ? undefined
      : await loadIndexedPositions(owner, chainId, manifest.startBlock!);
  const client = publicClient ?? createChainClient(chainId);
  const [actualChainId, block] = await Promise.all([client.getChainId(), client.getBlock()]);
  if (actualChainId !== chainId) throw new Error('RPC chain does not match the requested chain.');
  if (
    !(await verifyDeploymentCode(
      client,
      manifest.factory,
      manifest.factoryCodeHash,
      manifest.factoryImplementationAddress,
      manifest.factoryImplementationCodeHash,
    ))
  )
    throw new Error('Factory bytecode hash does not match the verified manifest.');
  const created: PositionIdentity[] = indexed
    ? indexed.positions
    : (
        await readLogs(BigInt(manifest.forkBlock!) + 1n, block.number, (fromBlock, toBlock) =>
          client.getLogs({
            address: manifest.factory,
            event: positionCreatedEvent,
            strict: true,
            args: { owner },
            fromBlock,
            toBlock,
          }),
        )
      ).map(({ args, blockNumber, transactionHash }) => ({
        account: args.account,
        version: args.version as 3 | 4,
        venue: args.venue,
        salt: args.salt,
        createdBlock: blockNumber,
        createdTransaction: transactionHash,
      }));
  const observed = {
    observedAt: new Date().toISOString(),
    blockNumber: block.number.toString(),
    ...(indexed ? { indexedBlockNumber: indexed.indexedBlock.toString() } : {}),
  };
  if (!created.length) return { positions: [], freshness: { status: 'fresh', ...observed } };
  const marketIds = [
    ...new Set(created.map(({ version, venue }) => marketId(chainId, version, venue))),
  ];
  const discovery = await discoverMarkets(client, { chainId, summary: true });
  const recognized = marketIds.filter((id) => discovery.details.has(id));
  const actionsByAccount = indexed?.actionsByAccount ?? new Map<Address, PositionAction[]>();
  const readActions = async ({ account, createdBlock }: PositionIdentity) =>
    (
      await readLogs(createdBlock, block.number, (fromBlock, toBlock) =>
        client.getLogs({ address: account, event: actionEvent, strict: true, fromBlock, toBlock }),
      )
    ).map(({ args, ...event }) => ({
      ...args,
      blockNumber: event.blockNumber,
      transactionHash: event.transactionHash,
      logIndex: event.logIndex,
    }));
  const tokensByMarket = new Map<string, Set<Address>>();
  const completeInventory = new Set<string>();
  await mapRpc(created, async (position) => {
    const id = marketId(chainId, position.version, position.venue);
    const candidate = discovery.details.get(id);
    if (!candidate) return;
    try {
      const actions = indexed
        ? (actionsByAccount.get(position.account) ?? [])
        : await readActions(position);
      actionsByAccount.set(position.account, actions);
      if (indexed && indexed.indexedBlock < block.number) {
        // The latest native state can contain disabled supplies beyond indexed activity.
        completeInventory.add(id);
        return;
      }
      const tokens = await positionReserveTokens(
        client,
        candidate.market,
        position.account,
        actions.map((action) => action.token),
        block.number,
      );
      if (!tokens) {
        completeInventory.add(id);
        return;
      }
      const selected = tokensByMarket.get(id) ?? new Set<Address>();
      tokens.forEach((token) => {
        selected.add(token);
      });
      tokensByMarket.set(id, selected);
    } catch {
      completeInventory.add(id);
    }
  });
  const inventories = await mapRpc(recognized, async (id) =>
    discoverMarkets(client, {
      chainId,
      marketIds: [id],
      assetIds: completeInventory.has(id) ? undefined : [...(tokensByMarket.get(id) ?? [])],
    }),
  );
  const details = new Map(inventories.flatMap((inventory) => [...inventory.details]));
  const timestamps = new Map<bigint, Promise<string | undefined>>();
  const isDeployment = (position: PositionIdentity, action: PositionAction) =>
    action.transactionHash.toLowerCase() === position.createdTransaction.toLowerCase() &&
    isSetupAction(position.version, action);
  const activityFor = async (
    actions: PositionAction[],
    assets: Position['market']['assets'],
    position: PositionIdentity,
  ): Promise<Activity[]> => {
    const initialActions = actions.filter(
      (action) =>
        action.transactionHash.toLowerCase() === position.createdTransaction.toLowerCase(),
    );
    const setupAction =
      initialActions.length === 1 && isDeployment(position, initialActions[0])
        ? initialActions[0]
        : undefined;
    return mapRpc(actions, async (event) => {
      let timestamp = timestamps.get(event.blockNumber);
      if (!timestamp) {
        timestamp = client
          .getBlock({ blockNumber: event.blockNumber })
          .then((eventBlock) => new Date(Number(eventBlock.timestamp) * 1000).toISOString())
          .catch(() => undefined);
        timestamps.set(event.blockNumber, timestamp);
      }
      const asset = assets.find(
        (asset) =>
          asset.address.toLowerCase() === event.token.toLowerCase() &&
          (position.version === 3 || asset.reserveId === event.reserveId.toString()),
      );
      return {
        id: `${chainId}:${event.transactionHash}:${event.logIndex}`,
        kind:
          event === setupAction
            ? 'Account deployed'
            : ([
                'Supply',
                'Withdraw',
                'Borrow',
                'Repay',
                event.enabled ? 'Collateral enabled' : 'Collateral disabled',
                'Risk refreshed',
              ][event.kind] ?? 'Protocol action'),
        assetSymbol: asset?.symbol,
        amount: asset && event.kind < 4 ? formatUnits(event.amount, asset.decimals) : undefined,
        transactionHash: event.transactionHash,
        timestamp: await timestamp,
        blockNumber: event.blockNumber.toString(),
      };
    });
  };
  const positions: Position[] = [];
  for (const position of created) {
    const { account, venue, version, salt, createdBlock } = position;
    const id = marketId(chainId, version, venue);
    const detail = details.get(id);
    const catalogAssets = discovery.details.get(id)?.market.assets ?? [];
    let actions = actionsByAccount.get(account) ?? [];
    let activity = indexed
      ? await activityFor(actions, [...(detail?.market.assets ?? []), ...catalogAssets], position)
      : [];
    if (!detail) {
      const market = manifest.markets.find(
        (candidate) =>
          candidate.version === version && candidate.venue.toLowerCase() === venue.toLowerCase(),
      );
      positions.push(
        unknownPosition(
          market ?? { version, venue, name: `Aave V${version} market` },
          account,
          owner,
          salt,
          'Position market was not discoverable at the current block.',
          chainId,
          activity,
        ),
      );
      continue;
    }
    try {
      const [
        actualOwner,
        actualVersion,
        actualVenue,
        accountChainId,
        actualSalt,
        predictedAccount,
        stateData,
        hasExecution,
      ] = await Promise.all([
        client.readContract({
          address: account,
          abi: accountAbi,
          functionName: 'owner',
          blockNumber: block.number,
        }),
        client.readContract({
          address: account,
          abi: accountAbi,
          functionName: 'version',
          blockNumber: block.number,
        }),
        client.readContract({
          address: account,
          abi: accountAbi,
          functionName: 'venue',
          blockNumber: block.number,
        }),
        client.readContract({
          address: account,
          abi: accountAbi,
          functionName: 'chainId',
          blockNumber: block.number,
        }),
        client.readContract({
          address: account,
          abi: accountAbi,
          functionName: 'salt',
          blockNumber: block.number,
        }),
        indexed
          ? client.readContract({
              address: manifest.factory,
              abi: factoryAbi,
              functionName: 'predictPosition',
              args: [owner, version, venue, salt],
              blockNumber: block.number,
            })
          : account,
        readNativePosition(client, detail, account, owner, salt, block.number),
        indexed
          ? indexed.executedAccounts.has(account)
          : readLogs(createdBlock, block.number, (fromBlock, toBlock) =>
              client.getLogs({
                address: account,
                event: executedEvent,
                strict: true,
                fromBlock,
                toBlock,
              }),
            ).then((events) => events.length > 0),
      ]);
      if (
        actualOwner.toLowerCase() !== owner.toLowerCase() ||
        Number(actualVersion) !== version ||
        actualVenue.toLowerCase() !== venue.toLowerCase() ||
        Number(accountChainId) !== chainId ||
        actualSalt.toLowerCase() !== salt.toLowerCase() ||
        predictedAccount.toLowerCase() !== account.toLowerCase()
      )
        throw new Error('Position account immutable binding does not match its creation event.');
      if (!indexed) {
        actions = actionsByAccount.get(account) ?? (await readActions(position));
        activity = await activityFor(actions, detail.market.assets, position);
      }
      const assets =
        catalogAssets.length &&
        catalogAssets.every((asset) => asset.id.startsWith(`${detail.market.id}/`))
          ? catalogAssets
          : detail.market.assets;
      positions.push({
        id: `${chainId}/${account.toLowerCase()}`,
        chainId,
        account,
        owner,
        market: { ...detail.market, assets },
        salt,
        ...stateData,
        freshness: { ...stateData.freshness, indexedBlockNumber: observed.indexedBlockNumber },
        activity,
        status:
          hasExecution &&
          stateData.status === 'empty' &&
          !(actions.length === 1 && isDeployment(position, actions[0]))
            ? 'closed'
            : stateData.status,
      });
    } catch (error) {
      positions.push(
        unknownPosition(
          detail.market,
          account,
          owner,
          salt,
          error instanceof BaseError
            ? error.shortMessage
            : error instanceof Error
              ? error.message
              : 'Native position read failed.',
          chainId,
          activity,
        ),
      );
    }
  }
  return {
    positions,
    freshness: {
      status: discovery.freshness.status,
      ...observed,
      ...(discovery.freshness.reason ? { reason: discovery.freshness.reason } : {}),
    },
  };
}

export async function loadPosition(
  accountValue: unknown,
  ownerValue: unknown,
  chainId = LOCAL_CHAIN_ID,
  client?: ReturnType<typeof createChainClient>,
): Promise<{ position: Position | null; freshness: Position['freshness'] }> {
  const account = localAddress(accountValue, 'account');
  const owner = localAddress(ownerValue, 'owner');
  const portfolio = await loadPortfolio(owner, chainId, client);
  const position =
    portfolio.positions.find(
      (candidate) => candidate.account.toLowerCase() === account.toLowerCase(),
    ) ?? null;
  return { position, freshness: portfolio.freshness };
}
