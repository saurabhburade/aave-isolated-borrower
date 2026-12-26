import { errorResponse, getMarkets, json } from '../../../lib/api.ts';
import { getNetwork } from '../../../lib/networks.ts';
import { LOCAL_CHAIN_ID } from '../../../lib/validation.ts';

export async function GET(request: Request): Promise<Response> {
  const params = new URL(request.url).searchParams;
  const chainId = Number(params.get('chainId') ?? LOCAL_CHAIN_ID);
  if (!getNetwork(chainId)) return errorResponse(new Error('Unsupported network.'));
  try {
    return json(await getMarkets(params.get('summary') === 'true', chainId));
  } catch (error) {
    return errorResponse(error, 503);
  }
}
