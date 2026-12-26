import { type Address, BaseError, formatUnits, type Hex, parseAbiItem } from 'viem';
import { accountAbi } from './abis.ts';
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
import { mapRpc } from './rpc-batch.ts';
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
type PositionActionLog = {
  args: { kind: number; token: Address; reserveId: bigint; amount: bigint; enabled: boolean };
  blockNumber: bigint;
  transactionHash: Hex;
  logIndex: number;
};

function unknownPosition(
  manifest: Pick<ManifestMarket, 'version' | 'venue' | 'name'> &
    Partial<Pick<ManifestMarket, 'network' | 'verifiedBlock' | 'revision'>>,
  account: Address,
  owner: Address,
  salt: Hex,
  reason: string,
  chainId: number,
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
    activity: [],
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
  const startBlock =
    manifest.startBlock === undefined
      ? BigInt(manifest.forkBlock) + 1n
      : BigInt(manifest.startBlock);
  const created = await readLogs(startBlock, block.number, (fromBlock, toBlock) =>
    client.getLogs({
      address: manifest.factory,
      event: positionCreatedEvent,
      strict: true,
      args: { owner },
      fromBlock,
      toBlock,
    }),
  );
  const observed = { observedAt: new Date().toISOString(), blockNumber: block.number.toString() };
  if (!created.length) return { positions: [], freshness: { status: 'fresh', ...observed } };
  const marketIds = [
    ...new Set(
      created.map((log) =>
        marketId(chainId, Number(log.args.version) as 3 | 4, log.args.venue as Address),
      ),
    ),
  ];
  const discovery = await discoverMarkets(client, { chainId, summary: true });
  const recognized = marketIds.filter((id) => discovery.details.has(id));
  const actionsByAccount = new Map<Address, PositionActionLog[]>();
  const tokensByMarket = new Map<string, Set<Address>>();
  const completeInventory = new Set<string>();
  await mapRpc(created, async (log) => {
    const id = marketId(chainId, Number(log.args.version) as 3 | 4, log.args.venue);
    const candidate = discovery.details.get(id);
    if (!candidate) return;
    try {
      const actions = await readLogs(log.blockNumber, block.number, (fromBlock, toBlock) =>
        client.getLogs({
          address: log.args.account,
          event: actionEvent,
          strict: true,
          fromBlock,
          toBlock,
        }),
      );
      actionsByAccount.set(log.args.account, actions);
      const tokens = await positionReserveTokens(
        client,
        candidate.market,
        log.args.account,
        actions.map((action) => action.args.token),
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
  const positions: Position[] = [];
  for (const log of created) {
    const account = log.args.account as Address;
    const venue = log.args.venue as Address;
    const version = Number(log.args.version) as 3 | 4;
    const salt = log.args.salt as Hex;
    const detail = details.get(marketId(chainId, version, venue));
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
        stateData,
        actions,
        executions,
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
        readNativePosition(client, detail, account, owner, salt, block.number),
        actionsByAccount.get(account) ??
          readLogs(log.blockNumber, block.number, (fromBlock, toBlock) =>
            client.getLogs({
              address: account,
              event: actionEvent,
              strict: true,
              fromBlock,
              toBlock,
            }),
          ),
        readLogs(log.blockNumber, block.number, (fromBlock, toBlock) =>
          client.getLogs({
            address: account,
            event: executedEvent,
            strict: true,
            fromBlock,
            toBlock,
          }),
        ),
      ]);
      if (
        actualOwner.toLowerCase() !== owner.toLowerCase() ||
        Number(actualVersion) !== version ||
        actualVenue.toLowerCase() !== venue.toLowerCase() ||
        Number(accountChainId) !== chainId ||
        actualSalt.toLowerCase() !== salt.toLowerCase()
      )
        throw new Error('Position account immutable binding does not match its creation event.');
      const actionBlocks = new Map<bigint, number>();
      for (const event of actions) actionBlocks.set(event.blockNumber, 0);
      await Promise.all(
        [...actionBlocks.keys()].map(async (blockNumber) => {
          const eventBlock = await client.getBlock({ blockNumber });
          actionBlocks.set(blockNumber, Number(eventBlock.timestamp));
        }),
      );
      const activity: Activity[] = actions.map((event) => ({
        id: `${chainId}:${event.transactionHash}:${event.logIndex}`,
        kind:
          [
            'Supply',
            'Withdraw',
            'Borrow',
            'Repay',
            event.args.enabled ? 'Collateral enabled' : 'Collateral disabled',
            'Risk refreshed',
          ][Number(event.args.kind)] ?? 'Protocol action',
        assetSymbol: detail.market.assets.find(
          (asset) => asset.address.toLowerCase() === String(event.args.token).toLowerCase(),
        )?.symbol,
        amount: formatUnits(
          event.args.amount,
          detail.market.assets.find(
            (asset) => asset.address.toLowerCase() === event.args.token.toLowerCase(),
          )?.decimals ?? 0,
        ),
        transactionHash: event.transactionHash,
        timestamp: new Date((actionBlocks.get(event.blockNumber) ?? 0) * 1000).toISOString(),
        blockNumber: event.blockNumber.toString(),
      }));
      const allAssets = discovery.details.get(detail.market.id)?.market.assets;
      const assets =
        allAssets?.length && allAssets.every((asset) => asset.id.startsWith(`${detail.market.id}/`))
          ? allAssets
          : detail.market.assets;
      positions.push({
        id: `${chainId}/${account.toLowerCase()}`,
        chainId,
        account,
        owner,
        market: { ...detail.market, assets },
        salt,
        ...stateData,
        activity,
        status: executions.length > 0 && stateData.status === 'empty' ? 'closed' : stateData.status,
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
