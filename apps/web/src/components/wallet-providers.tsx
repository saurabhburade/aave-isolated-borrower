'use client';

import { connectorsForWallets, RainbowKitProvider, type Wallet } from '@rainbow-me/rainbowkit';
import { injectedWallet, walletConnectWallet } from '@rainbow-me/rainbowkit/wallets';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { type ReactNode, useState } from 'react';
import { defineChain, http } from 'viem';
import { avalanche, base, mainnet } from 'viem/chains';
import { createConfig, createConnector, WagmiProvider } from 'wagmi';
import { MotionProvider } from '@/components/ui/motion-provider';
import { WalletBalancesProvider } from '@/hooks/use-wallet-balances';
import { anvilConnector } from '@/lib/anvil-connector';
import { MULTICALL3_ADDRESS } from '@/lib/wallet-balances';
import publicConfig from '../../../../contracts/config/public.json';

const localFork = defineChain({
  id: 31337,
  name: 'Aave local fork',
  nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
  rpcUrls: { default: { http: ['http://127.0.0.1:8556'] } },
  contracts: { multicall3: { address: MULTICALL3_ADDRESS } },
});
const anvilWallet = (): Wallet => ({
  id: 'anvilLocal',
  name: 'Anvil Local',
  iconUrl: '/wallets/anvil.svg',
  iconBackground: '#27272a',
  installed: true,
  hidden: () =>
    typeof window !== 'undefined' &&
    !['localhost', '127.0.0.1', '[::1]'].includes(window.location.hostname),
  createConnector: (walletDetails) =>
    createConnector((config) => ({ ...anvilConnector()(config), ...walletDetails })),
});
const projectId = process.env.NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID?.trim() ?? '';
const connectors = connectorsForWallets(
  [
    ...(process.env.NODE_ENV === 'development'
      ? [{ groupName: 'Local development', wallets: [anvilWallet] }]
      : []),
    { groupName: 'Browser wallets', wallets: [injectedWallet] },
    ...(projectId ? [{ groupName: 'Mobile wallets', wallets: [walletConnectWallet] }] : []),
  ],
  { appName: 'Aave positions', projectId },
);
const publicTransport = (chainId: number) =>
  http(publicConfig.deployments.find((candidate) => candidate.chainId === chainId)?.rpcUrl);
const config = createConfig({
  chains: [mainnet, base, avalanche, localFork],
  connectors,
  transports: {
    [localFork.id]: http('http://127.0.0.1:8557'),
    [mainnet.id]: publicTransport(mainnet.id),
    [base.id]: publicTransport(base.id),
    [avalanche.id]: publicTransport(avalanche.id),
  },
  ssr: true,
});

export function WalletProviders({ children }: { children: ReactNode }) {
  const [queryClient] = useState(() => new QueryClient());
  return (
    <WagmiProvider config={config}>
      <QueryClientProvider client={queryClient}>
        <WalletBalancesProvider>
          <MotionProvider>
            <RainbowKitProvider>{children}</RainbowKitProvider>
          </MotionProvider>
        </WalletBalancesProvider>
      </QueryClientProvider>
    </WagmiProvider>
  );
}
