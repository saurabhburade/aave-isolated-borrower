export type Network = {
  id: number;
  name: string;
  logo: string;
  quotingEnabled: boolean;
  explorerUrl?: string;
};
export const networks: Network[] = [
  { id: 31337, name: 'Anvil', logo: '/networks/ethereum.svg', quotingEnabled: true },
  {
    id: 1,
    name: 'Ethereum',
    logo: '/networks/ethereum.svg',
    quotingEnabled: true,
    explorerUrl: 'https://etherscan.io',
  },
  {
    id: 8453,
    name: 'Base',
    logo: '/networks/base.svg',
    quotingEnabled: true,
    explorerUrl: 'https://basescan.org',
  },
  {
    id: 43114,
    name: 'Avalanche C-Chain',
    logo: '/networks/avalanche.svg',
    quotingEnabled: true,
    explorerUrl: 'https://snowtrace.io',
  },
];
export const getNetwork = (chainId: number) => networks.find((network) => network.id === chainId);
