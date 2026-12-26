import { getNetwork } from '../../../lib/networks.ts';
import { type HistoryWindow, historyWindows } from '../../../lib/rate-history.ts';
import { getMarketCatalog } from '../../../lib/server-market-catalog.ts';
import { getRateHistory } from '../../../lib/server-rate-history.ts';
import { LOCAL_CHAIN_ID, localAddress } from '../../../lib/validation.ts';

export const runtime = 'nodejs';
export const maxDuration = 60;

export async function GET(request: Request) {
  const url = new URL(request.url);
  const chainId = Number(url.searchParams.get('chainId') ?? LOCAL_CHAIN_ID);
  const window = url.searchParams.get('window') ?? '7d';
  const headers = { 'Cache-Control': 'no-store' };
  if (!getNetwork(chainId) || !historyWindows.includes(window as HistoryWindow))
    return Response.json({ error: 'Invalid history request.' }, { status: 400, headers });
  let debtAddress: string;
  let ids: string[];
  try {
    debtAddress = localAddress(url.searchParams.get('debtAddress'), 'debtAddress');
    const input: unknown = JSON.parse(url.searchParams.get('marketIds') ?? '[]');
    if (!Array.isArray(input) || input.length > 100 || !input.every((id) => typeof id === 'string'))
      throw new Error('A list of up to 100 market IDs is required.');
    ids = input;
  } catch (error) {
    return Response.json(
      { error: error instanceof Error ? error.message : 'Invalid history request.' },
      { status: 400, headers },
    );
  }
  try {
    const sourceChainId = chainId === LOCAL_CHAIN_ID ? 1 : chainId;
    const catalog = ids.length
      ? await getMarketCatalog(sourceChainId)
      : { markets: [], errors: [] };
    if (catalog.errors.length && !catalog.markets.length)
      throw new Error('Market catalog unavailable.');
    const markets = catalog.markets.filter((market) => ids.includes(market.id));
    return Response.json(
      {
        chainId,
        debtAddress,
        ...(await getRateHistory(window as HistoryWindow, markets, debtAddress, sourceChainId)),
      },
      { headers },
    );
  } catch {
    return Response.json(
      { error: 'Rate history is currently unavailable.' },
      { status: 503, headers },
    );
  }
}
