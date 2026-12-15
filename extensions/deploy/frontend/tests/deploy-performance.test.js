/**
 * The Performance pane: every site ranked with the dead weight first, and one
 * site's history over 30, 90 or 365 days as charts, from the day records.
 */
const { test, before, after } = require('node:test');
const assert = require('node:assert');

const harness = require('./harness');
if (!harness.available) {
  test('the Deploy Performance pane', { skip: harness.why }, () => {});
  return;
}
const { serveFrontend, launchBrowser, openPage } = harness;

let server;
let browser;
before(async () => { server = await serveFrontend(); browser = await launchBrowser(); });
after(async () => { if (browser) await browser.close(); if (server) await server.close(); });

const SHA = 'aaaaaaa1111111111111111111111111111111111';
function project(id, usage) {
  return {
    id, name: id, repoFullName: 'acme/' + id, branch: 'main', lastSha: SHA, deployedAt: Date.now() - 60000,
    lastError: null, failureCount: 0, history: [], port: 3081, url: 'http://srv.corp.local:3081/',
    serving: true, releases: [], runtime: 'static', previews: [], goal: null,
    health: { ok: true, at: Date.now(), ms: 40 }, usage
  };
}
function usage(over) {
  return Object.assign({
    visitors7: 10, visitorsPrev7: 10, trendPct: 0, trend: 'flat', returningPct: 50, goalVisits7: null,
    availability7: 100, visitors30: 40, bouncePct30: 30, goalVisits30: null, availability30: 100,
    diskMb: 3.2, verdict: 'active'
  }, over);
}
function day(date, over) {
  return Object.assign({
    date, pageViews: 5, visitors: 3, newVisitors: 1, returningVisitors: 2, visits: 4, bounces: 1,
    goalVisits: 0, errors5xx: 0, probes: { ok: 1440, fail: 0 }, latencyMs: { p50: 50, p95: 100, buckets: [] }, diskMb: 3
  }, over);
}
const iso = (n) => { const d = new Date(Date.now() - n * 86400e3); return d.toISOString().slice(0, 10); };

function open(daysAnswer) {
  const asked = [];
  const stubs = {
    '/api/deploy/status': {
      success: true, enabled: true, detection: 'manual',
      github: { connected: true, slug: 'aegis-deploy' }, capabilities: { projects: true, builds: true, runtimes: false }
    },
    '/api/deploy/projects': { success: true, projects: [
      project('busy', usage({ visitors30: 900 })),
      project('dead', usage({ visitors30: 0, verdict: 'unused' })),
      project('fresh', null)
    ] },
    '/api/deploy/projects/dead/stats': (req) => { asked.push(new URL(req.url).searchParams.get('days')); return { success: true, days: daysAnswer }; },
    '/auth/me': { success: true, loggedIn: true, role: 'admin', user: { email: 'tester@example.com', role: 'admin' } }
  };
  return openPage(browser, server.url + '/pages/deploy.html#performance', stubs).then((o) => Object.assign(o, { asked }));
}

test('the overview ranks unused first and lists sites with no figures last', async () => {
  const { page, close } = await open([]);
  try {
    await page.waitForSelector('#deploy-performance-pane tbody tr', { timeout: 15000 });
    const rows = await page.$$eval('#deploy-performance-pane tbody tr', (trs) => trs.map((t) => t.getAttribute('data-project-id')));
    assert.deepEqual(rows, ['dead', 'busy', 'fresh']);
    const nav = await page.$('.dep-side-link[data-pane="performance"]');
    assert.ok(nav, 'a Performance entry in the side menu');
  } finally { await close(); }
});

test('a row opens the project charts; the period buttons refetch', async () => {
  const { page, close, asked } = await open([day(iso(3)), day(iso(1), { errors5xx: 2 })]);
  try {
    await page.waitForSelector('#deploy-performance-pane tbody tr[data-project-id="dead"]', { timeout: 15000 });
    await page.click('#deploy-performance-pane tbody tr[data-project-id="dead"]');
    await page.waitForSelector('#deploy-performance-pane .dep-perf-chart svg', { timeout: 5000 });
    const charts = await page.$$eval('#deploy-performance-pane .dep-perf-chart svg', (s) => s.length);
    assert.equal(charts, 6);
    await page.click('#deploy-performance-pane [data-days="90"]');
    await page.waitForFunction(() => document.querySelector('#deploy-performance-pane [data-days="90"]').getAttribute('aria-pressed') === 'true', { timeout: 5000 });
    assert.deepEqual(asked, ['30', '90']);
    assert.ok(await page.$('#deploy-performance-pane table.dep-perf-table'), 'a table view of the days');
  } finally { await close(); }
});

test('no day records says so instead of drawing empty charts', async () => {
  const { page, close } = await open([]);
  try {
    await page.waitForSelector('#deploy-performance-pane tbody tr[data-project-id="dead"]', { timeout: 15000 });
    await page.click('#deploy-performance-pane tbody tr[data-project-id="dead"]');
    await page.waitForSelector('#deploy-performance-pane .dep-perf-empty', { timeout: 5000 });
    assert.equal(await page.$('#deploy-performance-pane .dep-perf-chart svg'), null);
  } finally { await close(); }
});
