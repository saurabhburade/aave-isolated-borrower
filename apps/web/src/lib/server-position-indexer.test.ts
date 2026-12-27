import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import type { PublicClient } from 'viem';
import { GET } from '../app/api/positions/route.ts';
import type { Hex } from './domain.ts';
import { loadPortfolio } from './portfolio.ts';
import { loadIndexedPositions } from './server-position-indexer.ts';

const url = 'http://localhost:18080/v1/graphql';
const owner = '0x00000000000000000000000000000000000000AA';
const account = '0x0000000000000000000000000000000000000011';
const venue = '0x0000000000000000000000000000000000000022';
const hash = `0x${'44'.repeat(32)}` as Hex;
const deployments = [
  [1, 26714075],
  [8453, 75459087],
  [43114, 104133708],
] as const;

function setEndpoint(t: TestContext, value?: string) {
  const previous = process.env.ENVIO_GRAPHQL_URL;
  t.after(() => {
    if (previous === undefined) delete process.env.ENVIO_GRAPHQL_URL;
    else process.env.ENVIO_GRAPHQL_URL = previous;
  });
  if (value === undefined) delete process.env.ENVIO_GRAPHQL_URL;
  else process.env.ENVIO_GRAPHQL_URL = value;
}

test('Envio filters by chain and owner and reads paginated activity at full precision', async (t) => {
  setEndpoint(t, url);
  const amount = '12345678901234567890123456789';
  t.mock.method(globalThis, 'fetch', async (input: string, request: RequestInit) => {
    assert.equal(input, url);
    assert.equal(request.cache, 'no-store');
    const { query, variables } = JSON.parse(String(request.body));
    const { chainId, offset } = variables;
    const startBlock = deployments.find(([id]) => chainId === id)![1];
    assert.equal(variables.owner, owner.toLowerCase());
    assert.match(query, /chainId: \{_eq: \$chainId\}, owner: \{_eq: \$owner\}/);
    assert([0, 1].includes(offset), 'advance by the number of rows returned by Envio');
    if (query.includes('query IndexedPositions')) {
      return Response.json({
        data: {
          _meta: [{ chainId, startBlock, progressBlock: startBlock + 2, isReady: true }],
          Position:
            offset === 0
              ? [
                  {
                    id: `${chainId}/${account}`,
                    chainId,
                    account,
                    owner: owner.toLowerCase(),
                    venue,
                    version: 3,
                    salt: hash,
                    createdBlock: startBlock,
                    createdTransaction: hash,
                    executions: [{ id: 'execution' }],
                  },
                ]
              : [],
        },
      });
    }
    const actions =
      offset === 0
        ? [
            {
              position_id: `${chainId}/${account}`,
              chainId,
              owner: owner.toLowerCase(),
              kind: 0,
              token: venue,
              reserveId: '0',
              amount,
              enabled: true,
              blockNumber: startBlock + 1,
              transactionHash: hash,
              logIndex: 3,
            },
          ]
        : [];
    return new Response(
      JSON.stringify({ data: { PositionAction: actions } }).replace(`"${amount}"`, amount),
    );
  });
  for (const [chainId, startBlock] of deployments) {
    const result = await loadIndexedPositions(owner, chainId, startBlock);
    assert.equal(result.positions[0]?.account, account);
    assert.equal(result.executedAccounts.has(account), true);
    assert.equal(result.indexedBlock, BigInt(startBlock + 2));
    assert.equal(result.actionsByAccount.get(account)?.[0]?.amount, BigInt(amount));
  }
});

test('public portfolios never call RPC discovery when Envio is unavailable or syncing', async (t) => {
  setEndpoint(t, url);
  const rpc = new Proxy(
    {},
    {
      get: (_, method) => assert.fail(`Unexpected RPC access: ${String(method)}`),
    },
  ) as PublicClient;
  t.mock.method(globalThis, 'fetch', async (input: string, request: RequestInit) => {
    assert.equal(input, url);
    const {
      variables: { chainId },
    } = JSON.parse(String(request.body));
    if (chainId === 1) return new Response(null, { status: 503 });
    if (chainId === 8453) return Response.json({ errors: [{ message: 'Query failed' }] });
    return Response.json({
      data: {
        Position: [],
        _meta: [{ chainId, startBlock: 104133708, progressBlock: 104133708, isReady: false }],
      },
    });
  });
  for (const [chainId] of deployments) {
    await assert.rejects(
      loadPortfolio(owner, chainId, rpc),
      /indexer is (unavailable|still syncing)/,
    );
    const response = await GET(
      new Request(`http://localhost/api/positions?owner=${owner}&chainId=${chainId}`),
    );
    assert.equal(response.status, 503);
    assert.match((await response.json()).error, /indexer is (unavailable|still syncing)/);
  }
});

test('an unconfigured Envio endpoint is reported as unavailable for public positions', async (t) => {
  setEndpoint(t);
  const response = await GET(
    new Request(`http://localhost/api/positions?owner=${owner}&chainId=1`),
  );
  assert.equal(response.status, 503);
  assert.match((await response.json()).error, /indexer is not configured/);
});
