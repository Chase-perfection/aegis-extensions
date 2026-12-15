/**
 * The journey end step a project declares in its settings: the method and
 * path that mean a visitor finished. Saved on its own, as `{ goal }`, so it
 * never resends the build fields.
 */
const { test, before, after } = require('node:test');
const assert = require('node:assert');

const harness = require('./harness');
if (!harness.available) {
  test('the Deploy journey goal setting', { skip: harness.why }, () => {});
  return;
}
const { serveFrontend, launchBrowser, openPage } = harness;

let server;
let browser;
before(async () => { server = await serveFrontend(); browser = await launchBrowser(); });
after(async () => { if (browser) await browser.close(); if (server) await server.close(); });

const PROJECT = {
  id: 'site-a', name: 'Site A', repoFullName: 'acme/site-a', branch: 'main',
  lastSha: 'abcdef1234567890', previousSha: null, deployedAt: Date.now() - 60000,
  lastError: null, failureCount: 0, history: [], port: 3081, url: 'http://srv.corp.local:3081/',
  serving: true, releases: [], runtime: 'static', previews: [], goal: null, health: null, usage: null
};
const ME_ADMIN = { success: true, loggedIn: true, role: 'admin', user: { email: 'tester@example.com', role: 'admin' } };

function open(answer) {
  const sent = [];
  const stubs = {
    '/api/deploy/status': {
      success: true, enabled: true, detection: 'manual',
      github: { connected: true, slug: 'aegis-deploy' }, capabilities: { projects: true, builds: true, runtimes: false }
    },
    '/api/deploy/projects': { success: true, projects: [PROJECT] },
    '/api/deploy/projects/site-a/settings': (req) => { sent.push(JSON.parse(req.body || '{}')); return answer; },
    '/auth/me': ME_ADMIN
  };
  return openPage(browser, server.url + '/pages/deploy.html#project/site-a/settings', stubs)
    .then((o) => Object.assign(o, { sent }));
}

async function fill(page, method, path) {
  await page.waitForSelector('#deploy-goal-path', { timeout: 15000 });
  await page.select('#deploy-goal-method', method);
  await page.$eval('#deploy-goal-path', (i) => { i.value = ''; });
  if (path) await page.type('#deploy-goal-path', path);
  await page.click('#deploy-goal-save');
}

test('saves the goal alone', async () => {
  const { page, close, sent } = await open({ success: true, changed: ['goal'] });
  try {
    await fill(page, 'POST', '/api/commande*');
    await page.waitForFunction(() => !document.querySelector('#deploy-goal-note').hidden, { timeout: 5000 });
    assert.deepEqual(sent, [{ goal: { method: 'POST', path: '/api/commande*' } }]);
  } finally { await close(); }
});

test('an empty path clears the goal', async () => {
  const { page, close, sent } = await open({ success: true, changed: ['goal'] });
  try {
    await fill(page, 'GET', '');
    await page.waitForFunction(() => !document.querySelector('#deploy-goal-note').hidden, { timeout: 5000 });
    assert.deepEqual(sent, [{ goal: null }]);
  } finally { await close(); }
});

test('a refused goal says why next to the field', async () => {
  const { page, close } = await open({ success: false, error: 'bad_goal' });
  try {
    await fill(page, 'GET', '/a*b');
    await page.waitForFunction(() => {
      const n = document.querySelector('#deploy-goal-note');
      return n && !n.hidden && /\*/.test(n.textContent);
    }, { timeout: 5000 });
  } finally { await close(); }
});
