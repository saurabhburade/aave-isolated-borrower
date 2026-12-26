import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '../../../');
const manifestPath =
  process.env.AAVE_DEPLOYMENT_MANIFEST ?? path.join(root, 'contracts/config/local.json');
const publicPath = path.join(root, 'contracts/config/public.json');
const [manifest, { deployments }] = await Promise.all(
  [manifestPath, publicPath].map(async (file) => JSON.parse(await readFile(file, 'utf8'))),
);
if (
  manifest.chainId !== 31337 ||
  !/^https?:\/\/(127\.0\.0\.1|localhost):8557$/.test(manifest.rpcUrl)
)
  throw new Error('Refusing to configure a non-local or non-31337 indexer.');
const factoryContracts = (address) => {
  if (!/^0x[0-9a-f]{40}$/i.test(address) || /^0x0{40}$/i.test(address))
    throw new Error('Verified factory address is required.');
  return `    contracts:
      - name: PositionFactory
        address: "${address}"
      - name: PositionAccount
`;
};
const config = (source, name, chains) => `# Generated from ${source}; do not edit by hand.
name: ${name}
description: Chain-qualified position history for owner-controlled Aave V3/V4 accounts.
contracts:
  - name: PositionFactory
    events:
      - event: "PositionCreated(address indexed owner,address indexed account,address indexed venue,uint8 version,bytes32 salt)"
  - name: PositionAccount
    events:
      - event: "PositionAction(address indexed owner,uint8 indexed kind,address indexed token,uint256 reserveId,uint256 amount,bool enabled)"
      - event: "AccountExecuted(address indexed owner,uint256 actionCount)"
chains:
${chains}`;

const localChains = `  - id: 31337
    start_block: ${manifest.forkBlock ?? 0}
    rpc:
      url: ${manifest.rpcUrl}
      for: sync
${factoryContracts(manifest.factory)}`;
const publicChains = deployments
  .map(
    ({ chainId, startBlock, factory }) => `  - id: ${chainId}
    start_block: ${startBlock}
${factoryContracts(factory)}`,
  )
  .join('');
const configs = [
  ['config.yaml', config('the local deployment manifest', 'aave-isolated-indexer', localChains)],
  [
    'config.public.yaml',
    config('contracts/config/public.json', 'aave-isolated-public-indexer', publicChains),
  ],
];
await Promise.all(
  configs.map(async ([name, contents]) => {
    await writeFile(path.join(import.meta.dirname, '..', name), contents, 'utf8');
    console.log(`Wrote ${name}`);
  }),
);
