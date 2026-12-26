import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

test('RainbowKit’s installed QR renderer accepts a WalletConnect pairing URI', async () => {
  const requireFromWeb = createRequire(import.meta.url);
  const requireFromRainbowKit = createRequire(requireFromWeb.resolve('@rainbow-me/rainbowkit'));
  const { Cuer } = await import(requireFromRainbowKit.resolve('cuer'));
  const uri = `wc:${'9'.repeat(64)}@2?relay-protocol=irn&symKey=${'8'.repeat(64)}`;
  const markup = renderToStaticMarkup(
    createElement(
      Cuer.Root,
      { errorCorrection: 'medium', size: 228, value: uri },
      createElement(Cuer.Cells, { fill: 'currentColor', radius: 1 }),
      createElement(Cuer.Finder, { fill: 'currentColor', radius: 0.25 }),
    ),
  );
  assert.match(markup, /<svg[\s>]/);
  assert.match(markup, /<path[\s>]/);
});
