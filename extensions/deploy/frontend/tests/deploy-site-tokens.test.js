/**
 * The Program access section of a project's Settings: create shows the secret
 * once, the list never carries it, revoke asks first, and a user who is not a
 * tenant administrator sees no section at all.
 */
const { test, before, after } = require('node:test');
const assert = require('node:assert');

const harness = require('./harness');
if (!harness.available) {
  test('the Deploy program access section', { skip: harness.why }, () => {});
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
  lastError: null, failureCount: 0, history: [], port: 3081, url: 'https://srv.corp.local:3081/',
  serving: true, releases: [], runtime: 'node', previews: [], goal: null, health: null, usage: null
};
const SECRET = 'aeg_' + 'x'.repeat(43);

function me(role) { return { success: true, loggedIn: true, role, user: { email: 'tester@example.com', role } }; }

function open(role) {
  const calls = [];
  let tokens = [];
  const stubs = {
    '/api/deploy/status': {
      success: true, enabled: true, detection: 'manual',
      github: { connected: true, slug: 'aegis-deploy' }, capabilities: { projects: true, builds: true, runtimes: true }
    },
    '/api/deploy/projects': { success: true, projects: [PROJECT] },
    '/api/deploy/projects/site-a/access-tokens': (req) => {
      calls.push(req.method);
      if (req.method === 'POST') {
        const body = JSON.parse(req.body || '{}');
        if (!body.prefixes.length) return { success: false, error: 'bad_token_prefixes' };
        const row = { id: '11111111-2222-4333-8444-555555555555', name: body.name, prefixes: body.prefixes,
          createdAt: new Date().toISOString(), expiresAt: null, revokedAt: null, lastUsedAt: null, lastUsedAddress: null };
        tokens = [row];
        return { success: true, token: Object.assign({ secret: SECRET }, row) };
      }
      return { success: true, tokens };
    },
    '/api/deploy/projects/site-a/access-tokens/11111111-2222-4333-8444-555555555555': (req) => {
      calls.push(req.method);
      tokens = tokens.map((t) => Object.assign({}, t, { revokedAt: new Date().toISOString() }));
      return { success: true };
    },
    '/auth/me': me(role)
  };
  return openPage(browser, server.url + '/pages/deploy.html#project/site-a/settings', stubs)
    .then((o) => Object.assign(o, { calls }));
}

test('create shows the secret once; dismissing it removes it from the page', async () => {
  const { page, close } = await open('admin');
  try {
    await page.waitForSelector('.dep-site-tokens .dep-btn', { timeout: 15000 });
    const inputs = await page.$$('.dep-site-tokens input');
    await inputs[0].type('label-agent-1');
    await inputs[1].type('/api/agent/');
    await page.click('.dep-site-tokens .dep-inline-form .dep-btn');
    await page.waitForFunction((s) => document.querySelector('.dep-site-tokens').textContent.includes(s), { timeout: 5000 }, SECRET);
    await page.waitForFunction(() => /label-agent-1/.test(document.querySelector('.dep-site-tokens .dep-rows').textContent), { timeout: 5000 });
    const done = await page.evaluateHandle(() => [...document.querySelectorAll('.dep-site-tokens button')].find((b) => /Done|Terminé/.test(b.textContent)));
    await done.click();
    const html = await page.$eval('.dep-site-tokens', (n) => n.innerHTML);
    assert.ok(!html.includes(SECRET), 'the secret stayed on the page');
  } finally { await close(); }
});

test('a refused create says why', async () => {
  const { page, close } = await open('admin');
  try {
    await page.waitForSelector('.dep-site-tokens .dep-btn', { timeout: 15000 });
    await (await page.$$('.dep-site-tokens input'))[0].type('n');
    await page.click('.dep-site-tokens .dep-inline-form .dep-btn');
    await page.waitForFunction(() => {
      const n = document.querySelector('.dep-site-tokens .dep-note');
      return n && !n.hidden && /prefix|préfixe/i.test(n.textContent);
    }, { timeout: 5000 });
  } finally { await close(); }
});

test('revoke asks first, then calls DELETE', async () => {
  const { page, close, calls } = await open('admin');
  try {
    await page.waitForSelector('.dep-site-tokens .dep-btn', { timeout: 15000 });
    const inputs = await page.$$('.dep-site-tokens input');
    await inputs[0].type('agent');
    await inputs[1].type('/api/');
    await page.click('.dep-site-tokens .dep-inline-form .dep-btn');
    await page.waitForSelector('.dep-site-tokens .dep-rows .dep-btn-danger', { timeout: 5000 });
    page.once('dialog', (d) => d.accept());
    await page.click('.dep-site-tokens .dep-rows .dep-btn-danger');
    await page.waitForFunction(() => /revoked|révoqué/.test(document.querySelector('.dep-site-tokens .dep-rows').textContent), { timeout: 5000 });
    assert.ok(calls.includes('DELETE'));
  } finally { await close(); }
});

test('a user who is not a tenant administrator sees no section and calls nothing', async () => {
  const { page, close, calls } = await open('viewer');
  try {
    await page.waitForFunction(() => /Unknown paths|Chemins inconnus/.test(document.body.textContent), { timeout: 15000 });
    assert.strictEqual(await page.$('.dep-site-tokens h2'), null);
    assert.deepStrictEqual(calls, []);
  } finally { await close(); }
});
