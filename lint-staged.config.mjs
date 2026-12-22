export default {
  '*.{js,jsx,ts,tsx,mjs,cjs}': [
    'biome check --write --no-errors-on-unmatched --error-on-warnings',
    'eslint --fix --max-warnings 0 --no-warn-ignored',
  ],
  '*.{json,jsonc,css,graphql,md,mdx,yml,yaml}':
    'biome check --write --no-errors-on-unmatched --error-on-warnings',
  'contracts/**/*.sol': 'pnpm --filter @aave-isolated/contracts exec forge fmt',
};
