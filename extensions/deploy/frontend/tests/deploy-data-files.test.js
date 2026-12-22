/**
 * The Files section of a project's Data tab: browse into a folder, upload with
 * a replace confirmation, delete with a confirmation, and nothing at all for a
 * user who is not a tenant administrator.
 */
const { test, before, after } = require('node:test');
const assert = require('node:assert');

const harness = require('./harness');
if (!harness.available) {
  test('the Deploy data files section', { skip: harness.why }, () => {});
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

function me(role) { return { success: true, loggedIn: true, role, user: { email: 'tester@example.com', role } }; }

function open(role) {
  const calls = [];
  let exists = false;
  const stubs = {
    '/api/deploy/status': {
      success: true, enabled: true, detection: 'manual',
      github: { connected: true, slug: 'aegis-deploy' }, capabilities: { projects: true, builds: true, runtimes: true }
    },
    '/api/deploy/projects': { success: true, projects: [PROJECT] },
    '/api/deploy/projects/site-a/data': { success: true, files: [], writable: false, processWrites: true, variable: 'AEGIS_DATA_DIR', dataDir: 'C:\\data' },
    '/api/deploy/files/settings': { success: true, uploadLimitMb: 200, maxUploadLimitMb: 4096 },
    '/api/deploy/projects/site-a/files': (req) => {
      const q = new URL(req.url).searchParams;
      calls.push(req.method + ' ' + (q.get('path') || '') + (q.get('replace') ? ' replace' : ''));
      if (req.method === 'PUT') {
        if (exists && !q.get('replace')) return { success: false, error: 'file_exists' };
        exists = true;
        return { success: true, file: { path: q.get('path'), bytes: 5, sha256: 'a'.repeat(64), replaced: !!q.get('replace') } };
      }
      if (req.method === 'DELETE') { exists = false; return { success: true, file: { path: q.get('path') } }; }
      if (q.get('path') === 'agent') {
        return { success: true, running: false, path: 'agent', entries: exists ? [{ name: 'tool.exe', type: 'file', bytes: 5, modified: Date.now() }] : [] };
      }
      return { success: true, running: true, path: '', entries: [{ name: 'agent', type: 'folder', bytes: null, modified: Date.now() }] };
    },
    '/auth/me': me(role)
  };
  return openPage(browser, server.url + '/pages/deploy.html#project/site-a/data', stubs)
    .then((o) => Object.assign(o, { calls }));
}

async function chooseFile(page) {
  const input = await page.$('.dep-data-files input[type=file]');
  await input.evaluate((node) => {
    const dt = new DataTransfer();
    dt.items.add(new File(['hello'], 'tool.exe', { type: 'application/octet-stream' }));
    node.files = dt.files;
  });
}

test('browse into a folder, upload, confirm a replacement, then delete', async () => {
  const { page, close, calls } = await open('admin');
  try {
    await page.waitForFunction(() => /agent\//.test((document.querySelector('.dep-data-files .dep-rows') || {}).textContent || ''), { timeout: 15000 });
    assert.ok(await page.$eval('.dep-data-files', (n) => /running|tourne/.test(n.textContent)));
    const folder = await page.evaluateHandle(() => [...document.querySelectorAll('.dep-data-files .dep-rows button')].find((b) => b.textContent === 'agent/'));
    await folder.click();
    await page.waitForFunction(() => /empty|vide/.test(document.querySelector('.dep-data-files .dep-rows').textContent), { timeout: 5000 });

    await chooseFile(page);
    await page.click('.dep-data-files .dep-inline-form .dep-btn');
    await page.waitForFunction(() => /tool\.exe/.test(document.querySelector('.dep-data-files .dep-rows').textContent), { timeout: 5000 });
    const href = await page.$eval('.dep-data-files .dep-rows a', (a) => a.getAttribute('href'));
    assert.match(href, /\/files\/download\?path=agent%2Ftool\.exe$/);

    await chooseFile(page);
    // The list is drawn again after the note: the row to delete is the new one.
    await page.$eval('.dep-data-files .dep-rows .dep-btn-danger', (b) => { b.dataset.before = '1'; });
    page.once('dialog', (d) => d.accept());
    await page.click('.dep-data-files .dep-inline-form .dep-btn');
    await page.waitForFunction(() => /SHA-256/.test(document.querySelector('.dep-data-files .dep-note').textContent), { timeout: 5000 });
    assert.ok(calls.includes('PUT agent/tool.exe replace'), calls.join(', '));

    await page.waitForSelector('.dep-data-files .dep-rows .dep-btn-danger:not([data-before])', { timeout: 5000 });
    page.once('dialog', (d) => d.accept());
    await page.click('.dep-data-files .dep-rows .dep-btn-danger');
    await page.waitForFunction(() => /empty|vide/.test(document.querySelector('.dep-data-files .dep-rows').textContent), { timeout: 5000 });
    assert.ok(calls.includes('DELETE agent/tool.exe'));
  } finally { await close(); }
});

test('a user who is not a tenant administrator sees no Files section and calls nothing', async () => {
  const { page, close, calls } = await open('viewer');
  try {
    await page.waitForSelector('.dep-data-files', { timeout: 15000 });
    assert.strictEqual(await page.$('.dep-data-files h2'), null);
    assert.deepStrictEqual(calls, []);
  } finally { await close(); }
});
