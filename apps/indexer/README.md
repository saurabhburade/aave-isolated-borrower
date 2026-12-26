# Position indexer

An Envio HyperIndex service that indexes position creation, actions, and execution history. Position and event identifiers include the chain ID.

The indexer exposes position discovery and history through GraphQL. The web app reads factory and account logs directly and loads balances, debt, health factors, and risk premiums from the protocol.

## Run locally

Requires the repository dependencies, Docker, and a running local fork with a deployed factory. Run these commands from the repository root:

```sh
pnpm indexer:sync
pnpm --filter @aave-isolated/indexer codegen
pnpm dev:indexer
```

`indexer:sync` generates the local `config.yaml` and public `config.public.yaml`. Rerun it after changing a deployment manifest. The local configuration uses RPC indexing on chain 31337.

## Index public deployments

`config.public.yaml` uses the factory addresses and deployment blocks in [the public manifest](../../contracts/config/public.json). It indexes Ethereum, Base, and Avalanche C-Chain with HyperSync. Set `ENVIO_API_TOKEN` in the shell and run from the repository root:

```sh
pnpm --filter @aave-isolated/indexer dev --config config.public.yaml
```

## Source layout

| Path                            | Purpose                                        |
| ------------------------------- | ---------------------------------------------- |
| `schema.graphql`                | Position and activity entities                 |
| `src/handlers/Positions.ts`     | Factory and account event handlers             |
| `src/identity.ts`               | Chain-qualified position and event identifiers |
| `scripts/sync-local-config.mjs` | Local deployment configuration generator       |

## Checks

```sh
pnpm --filter @aave-isolated/indexer typecheck
pnpm --filter @aave-isolated/indexer test
```

The current unit tests cover identity helpers. Event handlers and the Docker runtime need separate integration verification. See [local development](../../docs/local-development.md) for integration setup.
