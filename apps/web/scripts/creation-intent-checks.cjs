const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { decodeFunctionData, encodeFunctionResult, parseAbi } = require('viem');
const { setupReceiptLogs } = require('./account-deployment-fixture.cjs');
const { accountAbi, erc20Abi, factoryAbi } = require('../src/lib/abis.ts');
const { predictPositionAddress } = require('../src/lib/creation-plan.ts');
const base = process.env.APP_URL || 'http://127.0.0.1:3210';
const owner = '0xf39fd6e51aad88f6f4ce6ab8827279cfffb92266';
const key = `aave-position:intent:31337:${owner}:local-v3`;
const weth = {
  id: '31337/0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2',
  address: '0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2',
  symbol: 'WETH',
  name: 'WETH',
  decimals: 18,
};
const usdc = {
  id: '31337/0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48',
  address: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48',
  symbol: 'USDC',
  name: 'USDC',
  decimals: 6,
};
const venue = '0x0000000000000000000000000000000000001234';
const deployment = {
  factory: '0x0000000000000000000000000000000000005678',
  accountCreationCode: '0x6001',
};
const nativeBorrowRate = 46020948791512481612045926n;
const fresh = { status: 'fresh', observedAt: new Date().toISOString(), blockNumber: '1' };
const market = {
  id: 'local-v3',
  chainId: 31337,
  version: 3,
  venue,
  name: 'Aave V3 Ethereum Pool',
  network: 'Anvil',
  assets: [weth, usdc],
  status: 'available',
};
const catalog = {
  ...market,
  id: 'catalog-v3',
  chainId: 1,
  reserves: [weth, usdc].map((asset) => ({
    ...asset,
    usdPrice: asset.symbol === 'WETH' ? '1700' : '1',
    canSupply: true,
    canCollateral: true,
    canBorrow: true,
    maxLtv: '0.81',
    liquidationThreshold: '0.84',
  })),
};
const multicallAbi = parseAbi([
  'function aggregate3((address target,bool allowFailure,bytes callData)[] calls) payable returns ((bool success,bytes returnData)[] returnData)',
]);
const accountFor = (salt) => predictPositionAddress(deployment, market, owner, salt);
const transactionHash = (n) => `0x${String(n).padStart(64, '0')}`;
let browser;
let page;
(async () => {
  browser = await chromium.launch({
    headless: true,
    chromiumSandbox: true,
    ...(process.env.HEADLESS_CHROMIUM ? { executablePath: process.env.HEADLESS_CHROMIUM } : {}),
  });
  page = await browser.newPage({ reducedMotion: 'reduce' });
  page.setDefaultTimeout(15000);
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.addInitScript(
    ({ owner }) => {
      window.intentTestSends = 0;
      window.intentTransactions = [];
      window.ethereum = {
        isMetaMask: true,
        on() {},
        removeListener() {},
        async request({ method, params = [] }) {
          if (method === 'eth_requestAccounts') {
            sessionStorage.setItem('intent-connected', '1');
            return [owner];
          }
          if (method === 'eth_accounts')
            return sessionStorage.getItem('intent-connected') ? [owner] : [];
          if (method === 'eth_chainId') return '0x7a69';
          if (method === 'wallet_requestPermissions' || method === 'wallet_getPermissions')
            return [{ parentCapability: 'eth_accounts' }];
          if (method === 'wallet_getCapabilities') return {};
          if (method === 'eth_sendTransaction') {
            const send = ++window.intentTestSends;
            window.intentTransactions.push(params[0]);
            return new Promise((resolve, reject) => {
              window.finishIntentWallet = () => resolve(`0x${String(send).padStart(64, '0')}`);
              window.rejectIntentWallet = () =>
                reject(Object.assign(new Error('User rejected request.'), { code: 4001 }));
            });
          }
          throw new Error(`Unsupported mocked wallet method: ${method}`);
        },
      };
    },
    { owner },
  );
  let prepareRequests = 0;
  let quoteRequests = 0;
  let marketRequests = 0;
  let setupSalt;
  let deployed = false;
  let approveReceipt = false;
  let positionReads = 0;
  let releaseDeployment;
  const deploymentGate = new Promise((resolve) => {
    releaseDeployment = resolve;
  });
  const rpc = async (route) => {
    const payload = route.request().postDataJSON();
    const calls = Array.isArray(payload) ? payload : [payload];
    const results = await Promise.all(
      calls.map(async (call) => {
        let result = '0x1';
        if (call.method === 'eth_chainId') result = '0x7a69';
        if (call.method === 'eth_getCode') {
          assert(deployed, 'the account is checked after confirmation');
          assert.equal(call.params[0].toLowerCase(), accountFor(setupSalt).toLowerCase());
          result = '0x6001';
        }
        if (call.method === 'eth_getTransactionReceipt') {
          const hash = call.params[0];
          let logs = [];
          if (hash === transactionHash(1)) {
            await deploymentGate;
            logs = setupReceiptLogs(hash, deployment, market, owner, setupSalt, weth.address);
            deployed = true;
          } else if (hash === transactionHash(3)) approveReceipt = true;
          else assert([transactionHash(4), transactionHash(5)].includes(hash));
          result = {
            transactionHash: hash,
            blockHash: `0x${'b'.repeat(64)}`,
            blockNumber: '0x1',
            transactionIndex: '0x0',
            from: owner,
            to: deployment.factory,
            cumulativeGasUsed: '0x5208',
            gasUsed: '0x5208',
            effectiveGasPrice: '0x1',
            contractAddress: null,
            logs,
            logsBloom: `0x${'0'.repeat(512)}`,
            status: hash === transactionHash(4) ? '0x0' : '0x1',
            type: '0x2',
          };
        }
        if (call.method === 'eth_call') {
          const { to, data } = call.params[0];
          const value = (callData) => {
            if (callData.startsWith('0xbf92857c')) return `0x${'0'.repeat(64 * 6)}`;
            if (callData.startsWith('0xdd62ed3e')) {
              assert(deployed, 'allowance is only queried after setup');
              return `0x${(approveReceipt ? 10n ** 18n : 0n).toString(16).padStart(64, '0')}`;
            }
            return `0x${(999n * 10n ** 18n).toString(16).padStart(64, '0')}`;
          };
          if (to.toLowerCase() === deployment.factory) {
            assert(!deployed, 'resuming must not simulate or submit another deployment');
            setupSalt = decodeFunctionData({ abi: factoryAbi, data }).args[2];
            result = encodeFunctionResult({
              abi: factoryAbi,
              functionName: 'createPosition',
              result: accountFor(setupSalt),
            });
          } else if (data.startsWith('0x82ad56cb')) {
            const { args } = decodeFunctionData({ abi: multicallAbi, data });
            result = encodeFunctionResult({
              abi: multicallAbi,
              functionName: 'aggregate3',
              result: args[0].map((item) => ({ success: true, returnData: value(item.callData) })),
            });
          } else result = value(data);
        }
        return { jsonrpc: '2.0', id: call.id, result };
      }),
    );
    await route.fulfill({ json: Array.isArray(payload) ? results : results[0] });
  };
  await page.route('http://127.0.0.1:8557/**', rpc);
  await page.route('http://127.0.0.1:8557', rpc);
  await page.route('**/api/markets?**', (route) => {
    marketRequests++;
    return route.fulfill({
      json: {
        markets: [market],
        assets: [weth, usdc],
        freshness: fresh,
        creationDeployment: deployment,
      },
    });
  });
  await page.route('**/api/market-catalog?**', (route) =>
    route.fulfill({ json: { markets: [catalog], errors: [] } }),
  );
  await page.route('**/api/market-rates?**', (route) =>
    route.fulfill({
      json: {
        rates: [
          {
            marketId: catalog.id,
            borrowApy: Math.expm1(Number(nativeBorrowRate) / 1e27).toString(),
            borrowRateRay: nativeBorrowRate.toString(),
            observedAt: fresh.observedAt,
          },
        ],
        errors: [],
      },
    }),
  );
  await page.route('**/api/rate-history?**', (route) =>
    route.fulfill({ json: { series: [], errors: [] } }),
  );
  await page.route('**/api/quotes', (route) => {
    quoteRequests++;
    return route.fulfill({ status: 503, json: { error: 'Quotes must not be requested.' } });
  });
  await page.route('**/api/prepare', (route) => {
    prepareRequests++;
    return route.fulfill({
      status: 503,
      json: { error: 'Preparation backend must not be requested.' },
    });
  });
  await page.route('**/api/positions/0x*', (route) => {
    positionReads++;
    return route.fulfill({ status: 503, json: { error: 'Position data is unavailable.' } });
  });
  await page.goto(`${base}/31337`, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page
    .getByRole('button', { name: 'Select debt asset', exact: true })
    .getByText('USDC', { exact: true })
    .waitFor();
  await page.locator('button.borrow-primary').click();
  await page
    .getByRole('dialog')
    .getByRole('button', { name: /MetaMask|Injected|Browser Wallet/i })
    .first()
    .click();
  await page.getByRole('textbox', { name: 'Collateral amount 1', exact: true }).fill('1');
  await page.getByRole('textbox', { name: 'Debt amount', exact: true }).fill('2');
  const open = page.getByRole('button', { name: 'Review position', exact: true });
  const review = page.getByRole('dialog', { name: 'Review position' });
  await open.click();
  const confirm = review.getByRole('button', { name: 'Confirm', exact: true });
  await confirm.waitFor();
  const getIntent = () => page.evaluate((key) => JSON.parse(sessionStorage.getItem(key)), key);
  const initial = await getIntent();
  const beforeMarkets = marketRequests;
  await confirm.click();
  await page.waitForFunction(() => window.intentTestSends === 1);
  assert.equal(marketRequests, beforeMarkets, 'Confirm reuses the loaded market');
  const transaction = (index) => page.evaluate((i) => window.intentTransactions[i], index);
  const setup = await transaction(0);
  assert.equal(setup.to.toLowerCase(), deployment.factory);
  const decoded = decodeFunctionData({ abi: factoryAbi, data: setup.data });
  assert.equal(decoded.args[2], initial.salt);
  assert.deepEqual(decoded.args[3], []);
  assert.deepEqual(
    decoded.args[4].map((action) => action.kind),
    [4],
  );
  const deploymentReceiptRequested = page.waitForRequest(
    (request) =>
      request.url().startsWith('http://127.0.0.1:8557') &&
      request.postData()?.includes('eth_getTransactionReceipt'),
  );
  await page.evaluate(() => window.finishIntentWallet());
  const progress = review.getByRole('region', { name: 'Position transaction progress' });
  await progress
    .locator('.morphing-text-content')
    .filter({ hasText: /^Deploy position account$/ })
    .waitFor();
  await progress
    .locator('.morphing-text-content')
    .filter({ hasText: /^Confirming$/ })
    .waitFor();
  await deploymentReceiptRequested;
  assert.equal(await page.evaluate(() => window.intentTestSends), 1);
  assert.equal((await getIntent()).deploymentHash, transactionHash(1));
  assert.equal(await review.getByText('WETH approval', { exact: true }).count(), 0);

  releaseDeployment();
  await page.waitForFunction(() => window.intentTestSends === 2);
  const verifyApproval = async (index) => {
    const approval = await transaction(index);
    assert.equal(approval.to.toLowerCase(), weth.address.toLowerCase());
    const { functionName, args } = decodeFunctionData({ abi: erc20Abi, data: approval.data });
    assert.equal(functionName, 'approve');
    assert.equal(args[0], accountFor(initial.salt));
    assert.equal(args[1], 10n ** 18n);
  };
  await verifyApproval(1);
  await page.evaluate(() => window.rejectIntentWallet());
  await review
    .getByRole('alert')
    .filter({ hasText: /reject/i })
    .waitFor();
  await review.locator('[data-slot=dialog-close]').click();
  await open.click();
  await confirm.click();
  await page.waitForFunction(() => window.intentTestSends === 3);
  assert.equal(
    (await getIntent()).salt,
    initial.salt,
    'approval retry reuses the installed account',
  );
  await verifyApproval(2);
  await page.evaluate(() => window.finishIntentWallet());
  await page.waitForFunction(() => window.intentTestSends === 4);
  const borrow = await transaction(3);
  assert.equal(borrow.to.toLowerCase(), accountFor(initial.salt).toLowerCase());
  const execute = decodeFunctionData({ abi: accountAbi, data: borrow.data });
  assert.equal(execute.functionName, 'execute');
  assert.deepEqual(
    execute.args[1].map((action) => action[0]),
    [0, 4, 2],
  );
  assert.equal(execute.args[2][2], nativeBorrowRate + nativeBorrowRate / 20n + 1n);
  await page.evaluate(() => window.finishIntentWallet());
  await review
    .getByRole('alert')
    .getByText(/borrow transaction did not complete/)
    .waitFor();
  assert.deepEqual(await getIntent(), { salt: initial.salt, deploymentHash: transactionHash(1) });
  await review.locator('[data-slot=dialog-close]').click();
  await open.click();
  await confirm.click();
  await page.waitForFunction(() => window.intentTestSends === 5);
  assert.equal((await transaction(4)).to.toLowerCase(), borrow.to.toLowerCase());
  await page.evaluate(() => window.finishIntentWallet());
  await review
    .locator('.morphing-text-content')
    .filter({ hasText: /^Position created\.$/ })
    .waitFor();
  await review.getByRole('link', { name: 'View positions', exact: true }).waitFor();
  await page.waitForFunction(
    ({ key, salt }) => JSON.parse(sessionStorage.getItem(key)).salt !== salt,
    {
      key,
      salt: initial.salt,
    },
  );
  assert.match(
    await review.locator('.execution-step-hash').last().getAttribute('href'),
    new RegExp(transactionHash(5)),
  );
  assert.equal(prepareRequests, 0);
  assert.equal(quoteRequests, 0);
  assert.equal(positionReads, 0);
  assert.deepEqual(errors, []);
  console.log(
    'PASS: deployment confirms before approval, approval rejection and borrow revert reuse the account, and borrowing completes from its receipt. No transactions broadcast.',
  );
})()
  .catch(async (error) => {
    console.error(error);
    console.error(
      await page
        ?.locator('body')
        .innerText()
        .catch(() => 'Page unavailable'),
    );
    process.exitCode = 1;
  })
  .finally(async () => {
    await browser?.close();
  });
