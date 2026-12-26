# Position indexer

An Envio HyperIndex service that indexes position creation, actions, and execution history. Position and event identifiers include the chain ID.

The public Positions page uses Envio GraphQL for position discovery and activity. Balances, debt, health factors, and risk premiums come from protocol reads.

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

Set `ENVIO_GRAPHQL_URL` in the web server environment to the public indexer's GraphQL URL, such as `http://127.0.0.1:8080/v1/graphql` for a local Hasura instance running the public config. Set `ENVIO_GRAPHQL_BEARER_TOKEN` if the endpoint requires bearer authentication. The Positions page reports an unavailable or syncing indexer as an error. Anvil discovery uses the local factory logs.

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
