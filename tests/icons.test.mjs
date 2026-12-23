import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const pwa = new URL('../Shizune/PWA/', import.meta.url);

async function png(name) {
  const file = await readFile(new URL(name, pwa));
  assert.equal(file.subarray(1, 4).toString(), 'PNG', name);
  // Colour type 2 has no transparency: iOS paints transparent pixels black.
  return { size: `${file.readUInt32BE(16)}x${file.readUInt32BE(20)}`, colour: file[25] };
}

test('the iPhone home screen gets an opaque PNG icon', async () => {
  const page = await readFile(new URL('index.html', pwa), 'utf8');
  const [, name] = page.match(/rel="apple-touch-icon" href="\.\/([^"]+)"/);

  assert.deepEqual(await png(name), { size: '180x180', colour: 2 });
});

test('manifest icons exist, have their size and work offline', async () => {
  const { icons } = JSON.parse(await readFile(new URL('manifest.webmanifest', pwa), 'utf8'));
  const worker = await readFile(new URL('sw.js', pwa), 'utf8');

  for (const { src, sizes } of icons) {
    assert.equal((await png(src)).size, sizes);
    assert.ok(worker.includes(`'${src}'`), src);
  }
  assert.ok(worker.includes("'./apple-touch-icon.png'"));
});
