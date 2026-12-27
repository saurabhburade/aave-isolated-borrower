const { encodeAbiParameters, encodeEventTopics, parseAbiParameters } = require('viem');
const { accountAbi, factoryAbi } = require('../src/lib/abis.ts');
const { predictPositionAddress } = require('../src/lib/creation-plan.ts');

function setupReceiptLogs(hash, deployment, market, owner, salt, token) {
  const account = predictPositionAddress(deployment, market, owner, salt);
  const log = { transactionHash: hash, blockNumber: '0x1', transactionIndex: '0x0' };
  return [
    {
      ...log,
      address: deployment.factory,
      logIndex: '0x0',
      topics: encodeEventTopics({
        abi: factoryAbi,
        eventName: 'PositionCreated',
        args: { owner, account, venue: market.venue },
      }),
      data: encodeAbiParameters(parseAbiParameters('uint8,bytes32'), [market.version, salt]),
    },
    {
      ...log,
      address: account,
      logIndex: '0x1',
      topics: encodeEventTopics({
        abi: accountAbi,
        eventName: 'PositionAction',
        args: { owner, kind: 4, token },
      }),
      data: encodeAbiParameters(parseAbiParameters('uint256,uint256,bool'), [0n, 0n, false]),
    },
  ];
}

module.exports = { setupReceiptLogs };
