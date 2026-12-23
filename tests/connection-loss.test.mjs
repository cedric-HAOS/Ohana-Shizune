import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {runInNewContext} from 'node:vm';

// Exercise the actual rendering and refresh cycle, without the browser.
process.env.TZ = 'America/New_York';
const source = readFileSync(new URL('../Shizune/PWA/app.js', import.meta.url), 'utf8')
  .replaceAll('\r\n', '\n');
const block = name => {
  const start = source.indexOf(`const ${name} =`);
  assert.ok(start >= 0, `${name} exists in the PWA`);
  return source.slice(start, source.indexOf('\n\n', start));
};
const blocks = ['escapeHtml', 'formatDate', 'render', 'loadDashboard', 'refresh'].map(block).join('\n');

const shizune = state => {
  const app = {
    innerHTML: '',
    insertAdjacentHTML(_place, html) { this.innerHTML = html + this.innerHTML; },
  };
  const context = {
    app, failure: null,
    state: {view: 'home', token: 'token', summary: null, error: null, syncError: null, notice: null, lastSyncAt: null, ...state},
    document: {querySelector: () => app, querySelectorAll: () => []},
    home: () => '<p>Synthèse</p>', profile: () => '', connectionRequired: () => '<p>Associer</p>',
  };
  context.apiRequest = async () => {
    if (context.failure) { context.failure.onFail?.(context.state); throw new Error(context.failure.message); }
    return {requests: [], activity: []};
  };
  runInNewContext(`${blocks}\nglobalThis.refresh = refresh; globalThis.formatDate = formatDate;`, context);
  return context;
};

test('a failed refresh keeps the known data under a dated banner, then clears it', async () => {
  const page = shizune();
  await page.refresh();
  assert.equal(page.app.innerHTML, '<p>Synthèse</p>');
  page.failure = {message: 'Vision ne répond pas.'};
  for (const quiet of [true, false]) {
    await page.refresh({quiet});
    assert.match(page.app.innerHTML, /sync-warning.*données du \d\d\/\d\d.*Vision ne répond pas\..*Synthèse/s);
  }
  page.failure = null;
  await page.refresh({quiet: true});
  assert.equal(page.app.innerHTML, '<p>Synthèse</p>');
});

test('without any data, the failure still takes the whole screen', async () => {
  const page = shizune();
  page.failure = {message: 'Vision ne répond pas.'};
  await page.refresh();
  assert.match(page.app.innerHTML, /section error.*Aucune synchronisation réussie/s);
  assert.doesNotMatch(page.app.innerHTML, /Synthèse/);
});

test('a revoked iPhone no longer shows the data it had', async () => {
  const page = shizune();
  await page.refresh();
  page.failure = {message: 'Compagnon révoqué', onFail: state => { state.token = null; }};
  await page.refresh({quiet: true});
  assert.match(page.app.innerHTML, /section error.*Compagnon révoqué/s);
  assert.doesNotMatch(page.app.innerHTML, /Synthèse/);
});

test('dates are shown in Paris time wherever the iPhone is', () => {
  const {formatDate} = shizune();
  assert.match(formatDate('2026-12-23T10:18:00Z'), /23\/12.*11:18/);
  assert.match(formatDate('2026-07-01T22:30:00Z'), /02\/07.*00:30/);
});
