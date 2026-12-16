/**
 * The health light and the usage line on a project card: what the probe said,
 * visitors over seven days with the week-on-week arrow, the returning share,
 * journeys when a goal is set, availability, and the usefulness verdict.
 */
const { test, before, after } = require('node:test');
const assert = require('node:assert');

const harness = require('./harness');
if (!harness.available) {
  test('the Deploy card usage line', { skip: harness.why }, () => {});
  return;
}
const { serveFrontend, launchBrowser, openPage } = harness;

let server;
let browser;
before(async () => { server = await serveFrontend(); browser = await launchBrowser(); });
after(async () => { if (browser) await browser.close(); if (server) await server.close(); });

const SHA = 'aaaaaaa1111111111111111111111111111111111';
function project(over) {
  return Object.assign({
    id: 'site', name: 'site', repoFullName: 'acme/site', branch: 'main',
    lastSha: SHA, previousSha: null, deployedAt: Date.now() - 60000,
    lastError: null, failureCount: 0, pollGaveUp: false, history: [],
    port: 3081, url: 'http://srv.corp.local:3081/', serving: true,
    releases: [], runtime: 'static', running: null, draining: null,
    pendingSha: null, parentId: null, hasPreview: false, previews: [],
    health: null, usage: null, goal: null
  }, over || {});
}
const USAGE = {
  visitors7: 142, visitorsPrev7: 120, trendPct: 18, trend: 'up', returningPct: 41,
  goalVisits7: null, availability7: 99.9, visitors30: 500, bouncePct30: 30,
  goalVisits30: null, availability30: 99.8, diskMb: 12, verdict: 'declining'
};
function stubs(projects) {
  return {
    '/api/deploy/status': {
      success: true, enabled: true, detection: 'poll',
      github: { connected: true, appId: 123, slug: 'aegis-deploy-test' },
      capabilities: { projects: true, builds: true, runtimes: true }
    },
    '/api/deploy/projects': { success: true, projects },
    '/api/deploy/github/installations': { success: true, installations: [] },
    '/api/deploy/runs': { success: true, runs: [] },
    'auth/me': { loggedIn: true, tenant: 'test', userId: 1, email: 'admin@example.com', role: 'admin' }
  };
}

function read(page) {
  return page.evaluate(function () {
    return Array.prototype.map.call(document.querySelectorAll('#deploy-project-list .dep-card'), function (c) {
      var usage = c.querySelector('.dep-card-usage');
      var arrow = c.querySelector('.dep-card-trend');
      var verdict = c.querySelector('.dep-card-verdict');
      var chip = c.querySelector('.dep-card-art .ag-status, .ag-status');
      return {
        id: c.getAttribute('data-project-id') || c.querySelector('.dep-card-name-text').textContent,
        usage: usage ? usage.textContent : null,
        visitors: usage && usage.querySelector('.dep-card-visitors') ? usage.querySelector('.dep-card-visitors').textContent : null,
        arrow: arrow ? arrow.className.baseVal || arrow.className : null,
        arrowTitle: arrow ? arrow.getAttribute('title') || (arrow.parentNode && arrow.parentNode.getAttribute('title')) : null,
        journeys: !!c.querySelector('.dep-card-journeys'),
        verdict: verdict ? verdict.textContent : null,
        chip: chip ? chip.className : null
      };
    });
  });
}

test('the card shows health, visitors, trend and verdict', async () => {
  const projects = [
    project({ id: 'a', name: 'alpha', health: { ok: false, at: Date.now(), ms: 5000 }, usage: USAGE }),
    project({ id: 'b', name: 'beta', health: { ok: true, at: Date.now(), ms: 40 },
      usage: Object.assign({}, USAGE, { trend: 'down', trendPct: -20, goalVisits7: 23, verdict: 'active' }),
      goal: { method: 'GET', path: '/merci' } }),
    project({ id: 'c', name: 'gamma' }),
    project({ id: 'd', name: 'delta', health: { ok: true, at: Date.now(), ms: 40 },
      usage: Object.assign({}, USAGE, { trend: null, trendPct: null, returningPct: null, availability7: null, verdict: 'new' }) })
  ];
  const { page, close } = await openPage(browser, server.url + '/pages/deploy.html#projects', stubs(projects));
  try {
    await page.waitForSelector('#deploy-project-list .dep-card .dep-card-actions', { timeout: 15000 });
    const cards = await read(page);
    const [a, b, c, d] = cards;

    assert.match(a.chip, /ag-status-error/, 'a failed probe shows the error chip');
    assert.match(b.chip, /ag-status-live/, 'a passed probe shows the live chip');
    assert.equal(a.visitors.trim(), '142');
    assert.match(a.usage, /\+18\s?%/);
    assert.match(a.arrow, /is-up/);
    assert.ok(a.arrowTitle && /142/.test(a.arrowTitle) && /120/.test(a.arrowTitle), 'the arrow tooltip names both weeks');
    assert.match(a.usage, /41\s?%/);
    assert.match(a.usage, /99[.,]9\s?%/);
    assert.equal(a.journeys, false, 'no goal, no journeys');
    assert.ok(a.verdict, 'declining shows its verdict');

    assert.match(b.arrow, /is-down/);
    assert.match(b.usage, /-20\s?%/);
    assert.equal(b.journeys, true);
    assert.match(b.usage, /23/);

    assert.equal(c.usage, null, 'no usage yet, no line');

    assert.match(d.arrow, /is-flat/, 'no previous week draws a flat arrow');
    assert.equal(d.verdict, null, 'a new site has no verdict');
    assert.ok((d.usage.match(/-/g) || []).length >= 2, 'missing figures print a dash');
  } finally {
    await close();
  }
});
