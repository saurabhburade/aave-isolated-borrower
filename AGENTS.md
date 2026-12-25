# Aave Isolated Positions

This pnpm workspace lets users compare Aave V3 and V4 borrowing markets and manage owner-controlled position accounts on a local Ethereum fork.

## Repository layout

- `apps/web` contains the Next.js App Router UI and API. Routes live in `src/app`, and protocol discovery, quotes, and transaction planning live in `src/lib`.
- `contracts` contains the Foundry project, including `PositionFactory`, `PositionAccount`, the Aave adapters, and contract tests.
- `apps/indexer` contains the optional Envio indexer. It supplies position discovery and activity history. The web app can fall back to factory logs for discovery.

## Conventions

- Keep position identity scoped to chain and account, and market identity scoped to chain, protocol version, and venue. Use Pool and underlying address for V3 reserve identity and Spoke and `reserveId` for V4. Token symbols are display labels.
- Read current balances, debt, and health factors from the protocol. Preserve unknown values when reads are missing. Keep market comparison eligibility separate from wallet execution readiness.
- Preserve chain, factory, and venue verification before preparing executable transactions. Use Anvil chain `31337` and disposable test accounts for local broadcasts and funding.
- `pnpm local:deploy` deploys the local factory and regenerates its manifest. Run `pnpm indexer:sync` after a new local deployment to update the indexer configuration. See the [deployment manifest guide](contracts/config/README.md).
- Reuse the shared UI primitives and confirmation dialog. Follow the [UI conventions](apps/web/src/components/ui/README.md) and consult [component provenance](docs/ui-component-copy.md) before editing copied upstream components.

## Development and verification

Use Node.js 24+, the pnpm version pinned in `package.json`, Foundry, and `jq`. Run workspace commands from the repository root.

```sh
pnpm install --frozen-lockfile
pnpm --filter @aave-isolated/indexer codegen
pnpm check
pnpm build
```

Regenerate the Envio types after indexer schema or config changes. `pnpm check` runs lint, type checks, local tests, and Solidity formatting checks. For focused tests, use `pnpm --filter @aave-isolated/web test`, `pnpm --filter @aave-isolated/contracts test`, or `pnpm --filter @aave-isolated/indexer test`.

See [local development](docs/local-development.md) for the fork, web server, browser checks, and funded integration setup. `pnpm test:fork` explicitly opts into the native Aave lifecycle suite and needs an Ethereum RPC endpoint.

See the [domain model](docs/domain-model.md) for position and reserve semantics and the [architecture guide](docs/architecture.md) for data and execution boundaries.
