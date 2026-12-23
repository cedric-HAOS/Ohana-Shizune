import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const source = readFileSync(new URL('../Shizune/PWA/sw.js', import.meta.url), 'utf8');

function worker({ download = async () => {} } = {}) {
  const calls = [];
  const listeners = {};
  const self = {
    addEventListener: (name, listener) => { listeners[name] = listener; },
    skipWaiting: async () => { calls.push('skipWaiting'); },
    clients: { claim: async () => { calls.push('claim'); } },
  };
  const caches = {
    open: async () => ({ addAll: async () => { await download(); calls.push('downloaded'); } }),
    keys: async () => ['shizune-pwa-0.0.1'],
    delete: async key => { calls.push(`deleted ${key}`); },
  };
  vm.runInNewContext(source, { self, caches, URL, fetch: () => assert.fail('no network here') });
  const dispatch = async name => {
    let done;
    listeners[name]({ waitUntil: promise => { done = promise; } });
    await done;
  };
  return { calls, dispatch };
}

test('a downloaded update replaces the previous version without closing the tabs', async () => {
  const { calls, dispatch } = worker();

  await dispatch('install');
  await dispatch('activate');

  assert.deepEqual(calls, ['downloaded', 'skipWaiting', 'deleted shizune-pwa-0.0.1', 'claim']);
});

test('an incomplete download leaves the previous version in place', async () => {
  const { calls, dispatch } = worker({ download: async () => { throw new Error('connection lost'); } });

  await assert.rejects(dispatch('install'), /connection lost/);

  assert.deepEqual(calls, []);
});
