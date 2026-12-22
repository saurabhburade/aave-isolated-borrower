import { readFileSync } from 'node:fs';
import { defineConfig, globalIgnores } from 'eslint/config';
import nextVitals from 'eslint-config-next/core-web-vitals';

// Share generated and verbatim upstream exclusions with Biome.
const biome = JSON.parse(readFileSync(new URL('./biome.json', import.meta.url), 'utf8'));
const ignored = biome.files.includes
  .filter((pattern) => pattern.startsWith('!!'))
  .flatMap((pattern) => [pattern.slice(2), `${pattern.slice(2)}/**`]);

export default defineConfig([
  globalIgnores(ignored),
  {
    files: ['apps/web/**/*.{js,jsx,ts,tsx,mjs,cjs}'],
    extends: [nextVitals],
    settings: { next: { rootDir: 'apps/web/' } },
  },
]);
