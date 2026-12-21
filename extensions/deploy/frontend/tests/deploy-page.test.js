/**
 * Tier 3 -- the Deploy extension's project detail view: the tab strip driven
 * by PROJECT_TABS, the preview exclusion rule, each tab's own panel, the
 * unknown-tab fallback, and the shared metaRow() row builder.
 *
 * extensions/deploy/frontend/src/js/deploy.js had zero test coverage before
 * this file, and four refactors landed in it verified only by agents reading
 * diffs. The one this suite is built to catch is a PROJECT_TABS entry whose
 * `render` field points at the wrong function: a reviewer reading the array
 * cannot rule that out, a panel that is actually opened can.
 *
 * The network is stubbed by helpers/browser.js, so this needs no backend and
 * no database. The project fixtures below carry every field
 * extensions/deploy/backend/routes.js's projectView() puts on a project
 * (routes.js:650-696), not an invented shape.
 */
const { test, before, after } = require('node:test');
const assert = require('node:assert');

// The harness is core's and stays there: these tests render the page inside
// core's shell, so they need core's frontend on disk. `harness.js` resolves it
// through AEGIS_TREE and says why when it cannot. Skipped rather than failed,
// and never silently: this file cannot run in CI, which has no Aegis checkout.
const harness = require('./harness');
if (!harness.available) {
  test('the Deploy project detail view, inside the Aegis shell', { skip: harness.why }, () => {});
  return;
}
const { serveFrontend, launchBrowser, openPage } = harness;

let server;
let browser;

before(async () => {
  server = await serveFrontend();
  browser = await launchBrowser();
});

after(async () => {
  if (browser) await browser.close();
  if (server) await server.close();
});

// What load() in deploy.js needs from /api/deploy/status before it will call
// loadProjects() at all: the host opted in, and a GitHub App is connected.
// See extensions/deploy/backend/routes.js:469 for the real response shape.
const STATUS_STUB = {
  success: true,
  enabled: true,
  detection: 'manual',
  github: { connected: true, slug: 'aegis-deploy' },
  capabilities: { projects: true, builds: true, runtimes: false }
};

// Every field projectView() puts on a project (routes.js:650-696), for an
// ordinary, non-preview project with enough history, releases and branches
// to exercise every tab. rootDir is left null on purpose, it is what the
// metaRow test uses to prove a falsy value renders no row at all.
const PROJECT = {
  id: 'site-a',
  name: 'Site A',
  repoFullName: 'acme/site-a',
  branch: 'main',
  rootDir: null,
  installCmd: 'npm ci',
  buildCmd: 'npm run build',
  outputDir: 'dist',
  lastSha: 'abcdef1234567890',
  previousSha: null,
  deployedAt: Date.now() - 60000,
  lastError: null,
  failureCount: 0,
  history: [
    { sha: 'abcdef1234567890', trigger: 'push', actor: 'jdoe', error: null, at: Date.now() - 60000, status: 'ready' }
  ],
  port: 4001,
  url: 'http://127.0.0.1:4001/',
  serving: true,
  protected: false,
  allowedGroups: [],
  tls: {},
  envCount: 0,
  spaFallback: false,
  hostname: null,
  hostUrl: null,
  routerPort: 8080,
  releases: [{ sha: 'abc1234598765', at: Date.now() - 120000 }],
  runtime: 'static',
  startCmd: null,
  running: null,
  parentId: null,
  previews: []
};

// A preview deployment: same shape, parentId set. The real backend never
// puts a preview at the top level of the /api/deploy/projects response (it
// nests it under its parent's `previews`), but projectById() only ever
// searches the flat list deploy.js keeps in memory (deploy.js:1033), and that
// flat list is all this test exercises: whether the tab strip hides Previews
// and Domains for a record whose parentId is set, wherever that record came
// from.
const PREVIEW = Object.assign({}, PROJECT, {
  id: 'site-a-preview',
  name: 'Site A (feat/x)',
  branch: 'feat/x',
  port: 4002,
  url: 'http://127.0.0.1:4002/',
  history: [],
  releases: [],
  parentId: 'site-a'
});

function stubs(projects) {
  return {
    '/api/deploy/status': STATUS_STUB,
    '/api/deploy/projects': { success: true, projects: projects }
  };
}

function detailUrl(hash) {
  return server.url + '/pages/deploy.html#' + hash;
}

function readTabs(page) {
  return page.evaluate(function () {
    return Array.prototype.slice.call(document.querySelectorAll('#deploy-detail-body .dep-tab')).map(function (a) {
      return { text: a.textContent.trim(), href: a.getAttribute('href'), current: a.getAttribute('aria-current') };
    });
  });
}

/** The panel's own first heading, or null if the panel has none yet. */
function firstHeading(page) {
  return page.evaluate(function () {
    var h = document.querySelector('#deploy-detail-body h2.dep-subtitle');
    return h ? h.textContent.trim() : null;
  });
}

test('the tab strip lists all nine tabs, in order, each linking to its own hash, with one aria-current', async () => {
  const { page, close } = await openPage(browser, detailUrl('project/site-a/deployments'), stubs([PROJECT]));
  try {
    const expected = [
      ['overview', 'Vue d\'ensemble'],
      ['deployments', 'Déploiements'],
      ['performance', 'Performance'],
      ['previews', 'Prévisualisations'],
      ['env', 'Variables'],
      ['data', 'Données'],
      ['domains', 'Domaines'],
      ['authentification', 'Authentification'],
      ['settings', 'Réglages']
    ];
    const tabs = await readTabs(page);
    assert.strictEqual(tabs.length, 9, 'expected exactly nine tabs, got ' + tabs.length);
    tabs.forEach((tab, i) => {
      assert.strictEqual(tab.text, expected[i][1], 'tab ' + i + ' label');
      assert.strictEqual(tab.href, '#project/site-a/' + expected[i][0], 'tab ' + i + ' href');
    });

    const current = tabs.filter((t) => t.current === 'page');
    assert.strictEqual(current.length, 1, 'expected exactly one aria-current tab, got ' + current.length);
    assert.strictEqual(current[0].href, '#project/site-a/deployments');
  } finally {
    await close();
  }
});

test('a preview (parentId set) does not render the Previews or Domains tabs', async () => {
  const { page, close } = await openPage(browser, detailUrl('project/site-a-preview/overview'), stubs([PROJECT, PREVIEW]));
  try {
    const tabs = await readTabs(page);
    // Authentication is there: a preview is its own record with its own auth,
    // and a branch under review is exactly what gets put behind a login.
    assert.deepStrictEqual(tabs.map((t) => t.text),
      ['Vue d\'ensemble', 'Déploiements', 'Variables', 'Données', 'Authentification', 'Réglages']);
    tabs.forEach((t) => assert.ok(t.href.startsWith('#project/site-a-preview/'), t.href));
  } finally {
    await close();
  }
});

// One id per PROJECT_TABS entry, mapped to the text of that panel's own
// first heading (verified by reading each render function). If a registry
// entry's `render` field got swapped for another tab's, this is what would
// show it: the hash for one tab would render another tab's first heading.
const PANEL_HEADING = {
  overview: 'Déploiement de production',
  deployments: 'Déploiements',
  previews: 'Déploiements de prévisualisation',
  env: 'Variables d\'environnement',
  data: 'Données',
  domains: 'Nom d\'hôte',
  authentification: 'Authentification',
  settings: 'Chemins inconnus'
};

test('each tab id renders its own panel', async () => {
  const { page, close } = await openPage(browser, detailUrl('project/site-a/overview'), stubs([PROJECT]));
  try {
    for (const id of Object.keys(PANEL_HEADING)) {
      await page.evaluate((tabId) => { window.location.hash = '#project/site-a/' + tabId; }, id);
      await page.waitForFunction((needle) => {
        var h = document.querySelector('#deploy-detail-body h2.dep-subtitle');
        return !!h && h.textContent.trim() === needle;
      }, { timeout: 5000 }, PANEL_HEADING[id]);

      const heading = await firstHeading(page);
      assert.strictEqual(heading, PANEL_HEADING[id], id + ' did not render its own panel');
    }
  } finally {
    await close();
  }
});

test('an unknown sub-tab falls back to Overview, with no console or page error', async () => {
  const { page, close, consoleErrors, pageErrors } = await openPage(browser, detailUrl('project/site-a/nonsense'), stubs([PROJECT]));
  try {
    const tabs = await readTabs(page);
    const current = tabs.filter((t) => t.current === 'page');
    assert.strictEqual(current.length, 1, 'expected exactly one active tab');
    assert.strictEqual(current[0].text, 'Vue d\'ensemble');

    const heading = await firstHeading(page);
    assert.strictEqual(heading, PANEL_HEADING.overview);

    assert.deepStrictEqual(consoleErrors, []);
    assert.deepStrictEqual(pageErrors, []);
  } finally {
    await close();
  }
});

test('metaRow builds a key/value row, skips a falsy value entirely, and passes through a non-string node as-is', async () => {
  const { page, close } = await openPage(browser, detailUrl('project/site-a/settings'), stubs([PROJECT]));
  try {
    // The settings panel's Build and deployment block runs seven metaRow()
    // calls, one of them (Subfolder, from project.rootDir) on a fixture value
    // that is null.
    const settingsRows = await page.evaluate(function () {
      return Array.prototype.slice.call(document.querySelectorAll('#deploy-detail-body .dep-meta-row')).map(function (row) {
        var key = row.querySelector('.dep-meta-key');
        var value = row.querySelector('.dep-meta-value');
        return { className: row.className, key: key && key.textContent.trim(), value: value && value.textContent.trim() };
      });
    });

    const repoRow = settingsRows.find((r) => r.key === 'Dépôt');
    assert.ok(repoRow, 'no Repository row rendered in settings');
    assert.strictEqual(repoRow.className, 'dep-meta-row');
    assert.strictEqual(repoRow.value, PROJECT.repoFullName);

    assert.ok(!settingsRows.some((r) => r.key === 'Sous-dossier'),
      'project.rootDir is null on the fixture, metaRow should not have rendered a Subfolder row at all');

    // The overview tab's Status row passes a pill span (a real node) as the
    // value, not a string, so metaRow must append it as-is rather than
    // wrapping it in a .dep-meta-value span.
    await page.evaluate(function () { window.location.hash = '#project/site-a/overview'; });
    await page.waitForFunction(function () {
      return !!document.querySelector('#deploy-detail-body .dep-prod-fact .ag-status');
    }, { timeout: 5000 });

    const statusRow = await page.evaluate(function () {
      var rows = Array.prototype.slice.call(document.querySelectorAll('#deploy-detail-body .dep-prod-fact'));
      var row = rows.filter(function (r) {
        var key = r.querySelector('.dep-meta-key');
        return key && key.textContent.trim() === 'État';
      })[0];
      if (!row) return null;
      return {
        className: row.className,
        hasValueSpan: !!row.querySelector('.dep-meta-value'),
        hasPill: !!row.querySelector('.ag-status')
      };
    });
    assert.ok(statusRow, 'no Status row rendered in overview');
    assert.strictEqual(statusRow.className, 'dep-prod-fact');
    assert.strictEqual(statusRow.hasValueSpan, false, 'the pill node got wrapped in .dep-meta-value instead of appended as-is');
    assert.ok(statusRow.hasPill, 'the pill node was not appended to the row');
  } finally {
    await close();
  }
});

// The branch a project tracks used to be a read-only metaRow in the Build and
// deployment block: the backend accepted a branch at creation and nothing on
// the page could change it afterwards. It is a form now, and a preview still
// refuses because its branch is its identity.

test('settings offers the tracked branch as a field, prefilled, with its suggestion list', async () => {
  const { page, close } = await openPage(browser, detailUrl('project/site-a/settings'), stubs([PROJECT]));
  try {
    const form = await page.evaluate(function () {
      var box = document.querySelector('#deploy-detail-body .dep-branch-form');
      if (!box) return null;
      var input = box.querySelector('.dep-input');
      // Looked up by the attribute rather than inside the form: the datalist
      // sits beside the row with the branch buttons, and a datalist only has
      // to be in the document for the field to autocomplete from it.
      var attr = input && input.getAttribute('list');
      var list = attr && document.getElementById(attr);
      var btn = box.querySelector('button');
      return {
        value: input && input.value,
        listAttr: attr,
        listId: list && list.id,
        listIsDatalist: !!list && list.tagName.toLowerCase() === 'datalist',
        button: btn && btn.textContent.trim()
      };
    });

    assert.ok(form, 'the settings panel rendered no branch form at all');
    assert.strictEqual(form.value, PROJECT.branch, 'the field does not start on the branch being served');
    assert.ok(form.listAttr, 'the field is not wired to a datalist');
    assert.strictEqual(form.listAttr, form.listId, 'the list attribute names a datalist that is not in the document');
    assert.ok(form.listIsDatalist, 'the list attribute names an element that is not a datalist');
    assert.strictEqual(form.button, 'Changer et déployer');

    // It moved out of the read-only block rather than being duplicated into
    // both: a value shown twice, once editable and once not, is the shape that
    // goes stale.
    const keys = await page.evaluate(function () {
      return Array.prototype.slice.call(document.querySelectorAll('#deploy-detail-body .dep-meta-row .dep-meta-key'))
        .map(function (k) { return k.textContent.trim(); });
    });
    assert.ok(!keys.includes('Branche'), 'the branch is still a read-only row as well as a field');
  } finally {
    await close();
  }
});

// The field used to be backed by a datalist and nothing else, which is
// invisible until someone types: an operator reported it as a box you have to
// guess the answer to. The branches are offered as buttons now, and a list the
// App cannot read says so instead of rendering as a repository with no
// branches.

const BRANCH_FIELD = '#deploy-detail-body .dep-branch-form .dep-input';
const BRANCH_HINT = '#deploy-detail-body .dep-branch-suggest .dep-hint';

// The field is disabled for anyone who cannot deploy, and a disabled input
// takes neither focus nor hover, which is what loads the branches. So these
// two run as the operator the feature is for.
const ME_ADMIN = {
  success: true,
  loggedIn: true,
  role: 'admin',
  user: { email: 'tester@example.com', role: 'admin' }
};

test('the branch field offers the branches it can read, default first, and clicking one fills it', async () => {
  const { page, close } = await openPage(browser, detailUrl('project/site-a/settings'),
    Object.assign(stubs([PROJECT]), {
      '/auth/me': ME_ADMIN,
      '/api/deploy/github/branches': {
        success: true,
        repoFullName: PROJECT.repoFullName,
        defaultBranch: 'main',
        // Deliberately not in the order the picker should show them.
        branches: [{ name: 'wip' }, { name: 'aegis' }, { name: 'main' }]
      }
    }));
  try {
    await page.focus(BRANCH_FIELD);
    await page.waitForSelector('#deploy-detail-body .dep-chip-pick', { timeout: 5000 });

    const picks = await page.$$eval('#deploy-detail-body .dep-chip-pick',
      (els) => els.map((e) => e.textContent.trim()));
    assert.deepStrictEqual(picks, ['main', 'wip', 'aegis'],
      'the default branch is not offered first, or the rest lost their order');

    const handles = await page.$$('#deploy-detail-body .dep-chip-pick');
    await handles[2].click();
    assert.strictEqual(await page.$eval(BRANCH_FIELD, (i) => i.value), 'aegis',
      'clicking a branch did not put it in the field');
  } finally {
    await close();
  }
});

test('a branch list Aegis cannot read says why and points at the GitHub connection', async () => {
  const { page, close } = await openPage(browser, detailUrl('project/site-a/settings'),
    Object.assign(stubs([PROJECT]), {
      '/auth/me': ME_ADMIN,
      '/api/deploy/github/branches': { success: false, error: 'needs_install' }
    }));
  try {
    await page.focus(BRANCH_FIELD);
    await page.waitForFunction((sel) => {
      const n = document.querySelector(sel);
      return !!(n && !n.hidden && n.querySelector('a'));
    }, { timeout: 5000 }, BRANCH_HINT);

    const out = await page.evaluate((sel) => {
      const n = document.querySelector(sel);
      return { text: n.textContent, href: n.querySelector('a').getAttribute('href') };
    }, BRANCH_HINT);

    assert.match(out.text, /ne voit pas ce dépôt/,
      'the refusal is not said in the words the rest of the page uses for it');
    assert.strictEqual(out.href, '#github',
      'the message leads nowhere, so the operator has nothing to act on');
    assert.strictEqual(await page.$('#deploy-detail-body .dep-chip-pick'), null,
      'a list that failed must not leave branch buttons behind');
    assert.strictEqual(await page.$eval(BRANCH_FIELD, (i) => i.disabled), false,
      'the field must still take a branch name typed by hand');
  } finally {
    await close();
  }
});

test('a preview gets the sentence and no branch field: its branch is what it is', async () => {
  const { page, close } = await openPage(browser, detailUrl('project/site-a-preview/settings'), stubs([PREVIEW]));
  try {
    const seen = await page.evaluate(function () {
      var body = document.getElementById('deploy-detail-body');
      return {
        form: !!body.querySelector('.dep-branch-form'),
        text: body.textContent
      };
    });
    assert.strictEqual(seen.form, false, 'a preview was offered a branch field');
    assert.ok(seen.text.indexOf('Une prévisualisation, c\'est sa branche') !== -1,
      'a preview was given no reason why it has no branch field');
  } finally {
    await close();
  }
});

// The repository picker deployed r.defaultBranch and offered nothing else, so
// the only branch reachable from the list was the default one. Each row carries
// a field now: still one option and one click for the operator who wants the
// default, and the rest of the branches fetched the first time the field is
// reached rather than once per row on render.

const GITHUB_STUBS = {
  '/api/deploy/status': STATUS_STUB,
  '/api/deploy/projects': { success: true, projects: [] },
  '/api/deploy/github/installations': {
    success: true,
    installations: [{ installationId: 11, accountLogin: 'acme', accountType: 'Organization' }]
  },
  '/api/deploy/github/repos': {
    success: true,
    repos: [{ id: 1, fullName: 'acme/site', private: false, defaultBranch: 'main' }]
  },
  '/api/deploy/github/branches': {
    success: true,
    repoFullName: 'acme/site',
    defaultBranch: 'main',
    branches: [
      { name: 'main', sha: 'a', protected: true },
      { name: 'release/2', sha: 'b', protected: false },
      { name: 'feat/x', sha: 'c', protected: false }
    ]
  }
};

test('a repository row starts on its default branch and fills the rest when the field is reached', async () => {
  const { page, close } = await openPage(browser, server.url + '/pages/deploy.html#github', GITHUB_STUBS);
  try {
    await page.waitForFunction(function () {
      return !!document.querySelector('#deploy-repo-list .dep-listrow .dep-branch');
    }, { timeout: 5000 });

    const before = await page.evaluate(function () {
      var drop = document.querySelector('#deploy-repo-list .dep-branch');
      return { count: drop.querySelectorAll('.dep-drop-opt').length, value: drop.value };
    });
    assert.strictEqual(before.count, 1, 'the row asked GitHub for branches before anyone opened the field');
    assert.strictEqual(before.value, 'main', 'the row does not start on the default branch');

    await page.evaluate(function () {
      document.querySelector('#deploy-repo-list .dep-branch')
        .dispatchEvent(new MouseEvent('mouseenter'));
    });
    await page.waitForFunction(function () {
      return document.querySelectorAll('#deploy-repo-list .dep-branch .dep-drop-opt').length === 3;
    }, { timeout: 5000 });

    const after = await page.evaluate(function () {
      var drop = document.querySelector('#deploy-repo-list .dep-branch');
      return {
        names: Array.prototype.map.call(drop.querySelectorAll('.dep-drop-opt'),
          function (o) { return o.textContent; }),
        value: drop.value
      };
    });
    assert.deepStrictEqual(after.names, ['main', 'release/2', 'feat/x']);
    assert.strictEqual(after.value, 'main', 'filling the list moved the selection off what was showing');
  } finally {
    await close();
  }
});

// The panel is drawn by this page and not by the browser, and that is the whole
// point of it: a native <select> popup is a snapshot, so branches arriving after
// the click never showed and the reader concluded the repository had one branch.
// This pins the two halves -- the panel opens, and it repaints underneath.
test('the branch panel opens and takes the branches that arrive while it is open', async () => {
  // `/auth/me` has to say admin here where the tests above did not need it: the
  // picker is disabled for a reader who cannot deploy, and a disabled button
  // does not run its click handler. `loggedIn` and `user` come with it because
  // overriding this route replaces the harness default whole, and auth.js sends
  // a page with no session back to the login screen.
  const { page, close } = await openPage(browser, server.url + '/pages/deploy.html#github',
    Object.assign({}, GITHUB_STUBS, {
      '/auth/me': {
        success: true,
        loggedIn: true,
        role: 'admin',
        user: { email: 'tester@example.com', role: 'admin' }
      }
    }));
  try {
    await page.waitForFunction(function () {
      return !!document.querySelector('#deploy-repo-list .dep-branch .dep-drop-btn');
    }, { timeout: 5000 });

    // .click() on the node rather than page.click(): the repository list sits
    // below the fold of the test viewport, and this test is about what the
    // handler does, not about whether puppeteer can reach the pixel.
    await page.evaluate(function () {
      document.querySelector('#deploy-repo-list .dep-branch .dep-drop-btn').click();
    });
    const opened = await page.evaluate(function () {
      var drop = document.querySelector('#deploy-repo-list .dep-branch');
      return {
        open: drop.classList.contains('is-open'),
        panelShown: !drop.querySelector('.dep-drop-panel').hidden,
        expanded: drop.querySelector('.dep-drop-btn').getAttribute('aria-expanded')
      };
    });
    assert.strictEqual(opened.open, true, 'clicking the field did not open the panel');
    assert.strictEqual(opened.panelShown, true, 'the panel stayed hidden');
    assert.strictEqual(opened.expanded, 'true', 'aria-expanded did not follow the panel');

    // Opening is itself the trigger for the fetch, so the list grows under an
    // open panel. A <select> could not do this and that is why it is gone.
    await page.waitForFunction(function () {
      return document.querySelectorAll('#deploy-repo-list .dep-branch .dep-drop-opt').length === 3 &&
        !document.querySelector('#deploy-repo-list .dep-branch .dep-drop-panel').hidden;
    }, { timeout: 5000 });

    await page.evaluate(function () {
      document.querySelectorAll('#deploy-repo-list .dep-branch .dep-drop-opt')[1].click();
    });
    const picked = await page.evaluate(function () {
      var drop = document.querySelector('#deploy-repo-list .dep-branch');
      return { value: drop.value, open: drop.classList.contains('is-open') };
    });
    assert.strictEqual(picked.value, 'release/2', 'picking an option did not move the field');
    assert.strictEqual(picked.open, false, 'the panel stayed open after a choice');
  } finally {
    await close();
  }
});

// A refused history is not an empty one. The pane read `data.runs` off whatever
// came back, so a 403 from the opt-in gate rendered as "nothing has been
// deployed on this install yet" -- a claim about the install, made from a
// request that never answered.
test('the plan follows a start command filled with no keystroke (paste, autofill)', async () => {
  const { page, close } = await openPage(browser, server.url + '/pages/deploy.html#new', GITHUB_STUBS);
  try {
    await page.waitForSelector('#deploy-plan-steps li', { timeout: 5000 });
    // Autofill sets the value and fires `change`, with no key pressed.
    await page.evaluate(function () {
      var f = document.getElementById('deploy-new-startcmd');
      f.value = 'node API/api.js';
      f.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await page.waitForFunction(function () {
      return document.getElementById('deploy-plan-steps').textContent.indexOf('node API/api.js') !== -1;
    }, { timeout: 3000 });
    // Paste fires `input`, on any field of the form.
    await page.evaluate(function () {
      var f = document.getElementById('deploy-new-buildcmd');
      f.value = 'npm run build';
      f.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await page.waitForFunction(function () {
      return document.getElementById('deploy-plan-steps').textContent.indexOf('npm run build') !== -1;
    }, { timeout: 3000 });
  } finally {
    await close();
  }
});

test('a refused runs call says so instead of claiming nothing was ever deployed', async () => {
  const { page, close } = await openPage(browser, server.url + '/pages/deploy.html#runs',
    Object.assign({}, GITHUB_STUBS, {
      '/api/deploy/runs': { success: false, error: 'not_enabled' }
    }));
  try {
    await page.waitForFunction(function () {
      var p = document.getElementById('deploy-runs-empty');
      return p && !p.hidden;
    }, { timeout: 5000 });

    const said = await page.evaluate(function () {
      var p = document.getElementById('deploy-runs-empty');
      return { key: p.getAttribute('data-i18n'), text: p.textContent };
    });
    assert.strictEqual(said.key, 'deploy_runs_unreadable',
      'a refusal still rendered as the empty state');
    assert.ok(said.text.indexOf('could not read') !== -1 || said.text.indexOf('pas pu lire') !== -1,
      'the pane did not say the history was unreadable: ' + said.text);
  } finally {
    await close();
  }
});

// The Data tab. Three levels that replace each other, and the two cells that
// cannot be sent whole. The backend tags a blob and a cut string rather than
// turning them into a sentence, because a column of real text could otherwise
// hold something indistinguishable from the sentence; this is the half of that
// decision that has to render it.

// Full paths, not '/data'. stubFor() matches on `pathname.includes(key)` and
// lets the longest key win, and '/api/deploy/projects' is a substring of every
// one of these: a short key here silently loses to the project list and the
// panel renders its empty state from a payload that was never meant for it.
function dataStubs(folder, tables, rows) {
  return Object.assign(stubs([PROJECT]), {
    '/api/deploy/projects/site-a/data': folder,
    '/api/deploy/projects/site-a/data/app.db': tables,
    '/api/deploy/projects/site-a/data/app.db/rows': rows
  });
}

const TABLES_STUB = {
  success: true,
  file: 'app.db',
  tables: [{
    name: 'commandes',
    type: 'table',
    rows: 2,
    columns: [{ name: 'id', type: 'INTEGER', pk: true }, { name: 'client', type: 'TEXT' }]
  }]
};

const ROWS_STUB = {
  success: true,
  file: 'app.db',
  table: 'commandes',
  type: 'table',
  columns: ['id', 'client', 'note', 'photo'],
  rows: [
    [1, 'Alice', { aegis: 'text', shown: 'aaa', length: 700 }, { aegis: 'blob', bytes: 1234 }],
    [2, 'Bob', null, null]
  ],
  total: 2,
  limit: 50,
  offset: 0
};

test('a project that runs no process is told why its data folder is empty', async () => {
  const { page, close } = await openPage(browser, detailUrl('project/site-a/data'),
    dataStubs({ success: true, files: [], writable: false, variable: 'AEGIS_DATA_DIR' }, {}, {}));
  try {
    await page.waitForFunction(function () {
      var e = document.querySelector('#deploy-detail-body .dep-empty');
      return e && e.textContent.indexOf('AEGIS_DATA_DIR') !== -1;
    }, { timeout: 5000 });

    const text = await page.evaluate(function () {
      return document.querySelector('#deploy-detail-body .dep-empty').textContent;
    });
    assert.ok(text.indexOf('ne fait tourner aucun processus') !== -1,
      'a static project was not told why nothing can write there: ' + text);
  } finally {
    await close();
  }
});

test('the data tab walks files to tables to rows, and renders each kind of cell', async () => {
  const { page, close } = await openPage(browser, detailUrl('project/site-a/data'),
    dataStubs({
      success: true,
      writable: true,
      variable: 'AEGIS_DATA_DIR',
      files: [
        { name: 'app.db', bytes: 8192, modified: Date.now() - 1000, isDatabase: true },
        { name: 'app.db.tmp', bytes: 12, modified: Date.now() - 1000, isDatabase: false }
      ]
    }, TABLES_STUB, ROWS_STUB));
  try {
    // Level 1: both files listed, and only the database is openable.
    await page.waitForFunction(function () {
      return document.querySelectorAll('#deploy-detail-body .dep-listrow').length === 2;
    }, { timeout: 5000 });

    const files = await page.evaluate(function () {
      return Array.prototype.slice.call(document.querySelectorAll('#deploy-detail-body .dep-listrow'))
        .map(function (row) {
          return {
            name: row.querySelector('.dep-listrow-name').textContent,
            openable: !!row.querySelector('button')
          };
        });
    });
    assert.deepStrictEqual(files, [
      { name: 'app.db', openable: true },
      { name: 'app.db.tmp', openable: false }
    ]);

    // Level 2: the tables of that file, reached by the row's own button.
    await page.evaluate(function () {
      document.querySelector('#deploy-detail-body .dep-listrow button').click();
    });
    await page.waitForFunction(function () {
      var n = document.querySelector('#deploy-detail-body .dep-listrow .dep-listrow-name');
      return n && n.textContent === 'commandes';
    }, { timeout: 5000 });

    const crumbs = await page.evaluate(function () {
      return Array.prototype.slice.call(document.querySelectorAll('#deploy-detail-body .dep-data-crumb'))
        .map(function (c) { return c.textContent; });
    });
    assert.deepStrictEqual(crumbs, ['Fichiers'], 'no way back up from the tables of one file');

    // Level 3: the grid.
    await page.evaluate(function () {
      document.querySelector('#deploy-detail-body .dep-listrow button').click();
    });
    await page.waitForFunction(function () {
      return !!document.querySelector('#deploy-detail-body .dep-data-table tbody tr');
    }, { timeout: 5000 });

    const grid = await page.evaluate(function () {
      var body = document.getElementById('deploy-detail-body');
      var heads = Array.prototype.slice.call(body.querySelectorAll('.dep-data-table thead th'))
        .map(function (th) { return th.textContent.replace(/[▴▾]/g, '').trim(); });
      var cells = Array.prototype.slice.call(body.querySelectorAll('.dep-data-table tbody tr'))
        .map(function (tr) {
          return Array.prototype.slice.call(tr.children).map(function (td) {
            return {
              text: td.textContent,
              kind: td.firstChild && td.firstChild.className ? td.firstChild.className : ''
            };
          });
        });
      return {
        heads: heads,
        cells: cells,
        crumbs: Array.prototype.slice.call(body.querySelectorAll('.dep-data-crumb'))
          .map(function (c) { return c.textContent; }),
        pager: body.querySelector('.dep-data-count').textContent
      };
    });

    assert.deepStrictEqual(grid.heads, ['id', 'client', 'note', 'photo']);
    assert.deepStrictEqual(grid.crumbs, ['Fichiers', 'app.db'],
      'the trail back through the two levels above is not there');

    // A blob shows its size, never its bytes.
    assert.strictEqual(grid.cells[0][3].kind, 'dep-data-blob');
    assert.ok(grid.cells[0][3].text.indexOf('1.2 kB') !== -1, grid.cells[0][3].text);

    // Cut text keeps what it has and says what it is missing.
    assert.strictEqual(grid.cells[0][2].text.indexOf('aaa'), 0);
    assert.ok(grid.cells[0][2].text.indexOf('700') !== -1,
      'the cut cell does not say how much it is not showing');

    // null is not an empty cell: in a table of data the difference is usually
    // the thing being looked for.
    assert.strictEqual(grid.cells[1][2].kind, 'dep-data-null');
    assert.strictEqual(grid.cells[1][2].text, 'null');

    assert.ok(grid.pager.indexOf('2 lignes') !== -1, grid.pager);
  } finally {
    await close();
  }
});

// The build settings used to be seven read-only rows under a sentence saying
// that changing any of them was a new project. A typo in a start command was
// therefore repaired by deleting the project, which is the instruction the
// PATCH route and this form exist to withdraw.

const SETTINGS_FIELDS = {
  '#deploy-settings-root': '',
  '#deploy-settings-install': 'npm ci',
  '#deploy-settings-build': 'npm run build',
  '#deploy-settings-output': 'dist',
  '#deploy-settings-startcmd': ''
};

test('the settings tab offers the build fields, prefilled from the project', async () => {
  const { page, close } = await openPage(browser, detailUrl('project/site-a/settings'),
    Object.assign(stubs([PROJECT]), { '/auth/me': ME_ADMIN }));
  try {
    const seen = await page.evaluate(function (selectors) {
      var out = {};
      selectors.forEach(function (sel) {
        var input = document.querySelector(sel);
        out[sel] = input ? input.value : null;
      });
      out.save = !!document.querySelector('#deploy-settings-save');
      return out;
    }, Object.keys(SETTINGS_FIELDS));

    Object.keys(SETTINGS_FIELDS).forEach(function (sel) {
      assert.notStrictEqual(seen[sel], null,
        sel + ' is missing, so correcting it still means deleting the project');
      assert.strictEqual(seen[sel], SETTINGS_FIELDS[sel],
        sel + ' does not show what the project actually runs');
    });
    assert.strictEqual(seen.save, true, 'the fields cannot be saved');
  } finally {
    await close();
  }
});

test('saving sends only the fields that changed, and says so', async () => {
  const { page, close } = await openPage(browser, detailUrl('project/site-a/settings'),
    Object.assign(stubs([PROJECT]), {
      '/auth/me': ME_ADMIN,
      '/settings': { success: true, changed: ['buildCmd'] }
    }));
  try {
    const sent = [];
    page.on('request', function (r) {
      if (r.method() === 'PATCH') {
        try { sent.push(JSON.parse(r.postData() || '{}')); } catch (e) { sent.push(null); }
      }
    });

    await page.focus('#deploy-settings-build');
    await page.keyboard.down('Control');
    await page.keyboard.press('KeyA');
    await page.keyboard.up('Control');
    await page.type('#deploy-settings-build', 'npm run compile');
    await page.click('#deploy-settings-save');

    // Past the 'Enregistrement en cours.' the click puts there, to whatever the answer left.
    await page.waitForFunction(function () {
      var n = document.querySelector('#deploy-settings-note');
      // Both languages of the in-progress sentence: the French one is what
      // the dashboard shows, and missing it read the note before the answer.
      return !!n && !n.hidden && n.textContent.trim().length > 0 &&
        n.textContent.indexOf('Saving') === -1 &&
        n.textContent.indexOf('Enregistrement en cours') === -1;
    }, { timeout: 5000 });

    assert.strictEqual(sent.length, 1, 'the form did not send exactly one request');
    assert.deepStrictEqual(sent[0], { buildCmd: 'npm run compile' },
      'a field nobody touched was sent, so a form left open overwrites what a branch declared');

    const note = await page.$eval('#deploy-settings-note', (n) => n.textContent);
    assert.match(note, /déploiement/i, 'the note does not say when the change takes effect');
  } finally {
    await close();
  }
});

// Internal network access. An address this server never opened is refused once
// by the backend; the panel asks the administrator and sends it again with the
// approval. Nobody is shown a command to run on the server.
async function openEgress(page, answers) {
  await page.waitForSelector('#deploy-detail-body .dep-egress-host', { timeout: 5000 });
  await page.evaluate(function (queue) {
    window.__egress = [];
    var real = window.api;
    window.api = function (url, init) {
      if (String(url).indexOf('/egress') === -1) return real.apply(this, arguments);
      window.__egress.push(JSON.parse((init && init.body) || 'null'));
      var next = queue.shift();
      return Promise.resolve(new Response(JSON.stringify(next.body),
        { status: next.status, headers: { 'content-type': 'application/json' } }));
    };
  }, answers);
  await page.type('#deploy-detail-body .dep-egress-host', '192.0.2.98');
  await page.type('#deploy-detail-body .dep-egress-port', '1433');
  await page.$eval('#deploy-detail-body .dep-egress .dep-btn', function (b) { b.click(); });
}

test('opening an address for the first time asks to confirm, then approves and opens it', async () => {
  const { page, close } = await openPage(browser, detailUrl('project/site-a/settings'),
    Object.assign(stubs([PROJECT]), { '/auth/me': ME_ADMIN }));
  try {
    const asked = [];
    page.on('dialog', (d) => { asked.push(d.message()); d.accept(); });
    await openEgress(page, [
      { status: 409, body: { success: false, error: 'egress_not_approved' } },
      { status: 200, body: { success: true, applied: 'next_start',
        egress: { host: '192.0.2.98', port: 1433, approved: true, setAt: Date.now(), setBy: 'tester@example.com' } } }
    ]);
    await page.waitForFunction(function () { return window.__egress.length === 2; }, { timeout: 5000 });

    assert.deepStrictEqual(await page.evaluate(function () { return window.__egress; }), [
      { host: '192.0.2.98', port: 1433 },
      { host: '192.0.2.98', port: 1433, approve: true }
    ]);
    assert.strictEqual(asked.length, 1, 'the administrator was not asked exactly once');
    assert.match(asked[0], /192\.0\.2\.98:1433/);

    await page.waitForFunction(function () {
      return /192\.0\.2\.98:1433/.test(document.querySelector('#deploy-detail-body .dep-egress .dep-listrow-sub').textContent);
    }, { timeout: 5000 });
    assert.strictEqual(await page.$eval('#deploy-detail-body .dep-egress .dep-code', (c) => c.hidden), true,
      'a command to run on the server is shown');
  } finally {
    await close();
  }
});

test('declining the confirmation opens nothing and sends nothing more', async () => {
  const { page, close } = await openPage(browser, detailUrl('project/site-a/settings'),
    Object.assign(stubs([PROJECT]), { '/auth/me': ME_ADMIN }));
  try {
    page.on('dialog', (d) => d.dismiss());
    await openEgress(page, [{ status: 409, body: { success: false, error: 'egress_not_approved' } }]);
    await page.waitForFunction(function () {
      var n = document.querySelector('#deploy-detail-body .dep-egress .dep-note');
      return n && !n.hidden && /Rien n'a été ouvert/.test(n.textContent);
    }, { timeout: 5000 });
    assert.strictEqual(await page.evaluate(function () { return window.__egress.length; }), 1);
  } finally {
    await close();
  }
});

// Removing a project whose folder still holds a file in use: the backend
// answers 409 project_busy and keeps the project. The administrator is told to
// try again, not that Aegis failed. Only the DELETE is answered here: a stub
// key on the project path would also swallow every GET under it.
test('a removal refused because a file is in use says so and asks to try again', async () => {
  const { page, close } = await openPage(browser, server.url + '/pages/deploy.html',
    Object.assign(stubs([PROJECT]), { '/auth/me': ME_ADMIN }));
  try {
    page.on('dialog', (d) => d.accept());
    await page.waitForSelector('#deploy-projects .dep-card .dep-btn-danger:not([disabled])', { timeout: 5000 });
    await page.evaluate(function () {
      var real = window.api;
      window.api = function (url, init) {
        if (!init || init.method !== 'DELETE') return real.apply(this, arguments);
        return Promise.resolve(new Response(JSON.stringify({ success: false, error: 'project_busy' }),
          { status: 409, headers: { 'content-type': 'application/json' } }));
      };
    });
    await page.$eval('#deploy-projects .dep-card .dep-btn-danger', (b) => b.click());
    await page.waitForFunction(function () {
      var n = document.getElementById('deploy-projects-note');
      return !!n && !n.hidden && n.textContent.trim().length > 0;
    }, { timeout: 5000 });

    const note = await page.$eval('#deploy-projects-note', (n) => n.textContent.trim());
    assert.strictEqual(note, 'Un fichier de ce projet est en cours d\'utilisation. Réessayez dans un instant.',
      'a file in use reads as a failure of Aegis rather than a wait');
  } finally {
    await close();
  }
});

// The status is for administrators: a member is refused it, and still gets the
// projects they may read, with no error over the page.
test('a member refused the status still sees the projects and no error', async () => {
  const { page, close } = await openPage(browser, server.url + '/pages/deploy.html',
    Object.assign(stubs([PROJECT]), {
      '/auth/me': { success: true, loggedIn: true, role: 'member', user: { email: 'tester@example.com', role: 'member' } },
      '/api/deploy/status': { $status: 403, success: false, error: 'forbidden' }
    }));
  try {
    await page.waitForSelector('#deploy-projects .dep-card', { timeout: 5000 });
    assert.strictEqual(await page.$eval('#deploy-error', (n) => n.hidden), true,
      'a refusal the member cannot act on is shown as a failure');
    assert.strictEqual(await page.$eval('#deploy-connect', (n) => n.hidden), true,
      'a member is offered a GitHub connection only an administrator can make');
  } finally {
    await close();
  }
});

// The reachability block is drawn from the status. Without it, a member must
// not read that sites answer on this machine only: nobody checked.
test('a member refused the status is told nothing about the server network', async () => {
  const { page, close } = await openPage(browser, server.url + '/pages/deploy.html#domains',
    Object.assign(stubs([PROJECT]), {
      '/auth/me': { success: true, loggedIn: true, role: 'member', user: { email: 'tester@example.com', role: 'member' } },
      '/api/deploy/status': { $status: 403, success: false, error: 'forbidden' }
    }));
  try {
    await page.waitForFunction(function () {
      return /site-a|Site A/.test(document.getElementById('deploy-domains-pane').textContent);
    }, { timeout: 5000 });
    assert.strictEqual(await page.$('#deploy-domains-pane .dep-net'), null,
      'a member reads a firewall state nobody read for them');
    assert.strictEqual(await page.$eval('#deploy-error', (n) => n.hidden), true);
  } finally {
    await close();
  }
});
