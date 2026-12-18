/**
 * Tier 3 — the shared action every deploy button repeats.
 *
 * `deployAction()` in extensions/deploy/frontend/src/js/deploy.js mints a run
 * id, jumps to the build console for it, POSTs, and on a refusal turns
 * `data.error` into a message through the caller's own error table. Three
 * call sites use it: `deployFrom()` (the new-project form), `redeploy()`
 * (the project card and the overview tab), and `previewsPanel()`'s `create()`.
 *
 * This file exists because a planned change merges seven overlapping error
 * tables into one, and nothing today catches that change silently moving a
 * message an operator reads when a deployment is refused. So the weight of
 * this file is on requirement 3: pinning every code each call site can
 * receive to the exact text it shows now, not on the request mechanics,
 * which get one test each.
 *
 * The two literal tables below (DEPLOY_ERROR_TEXT, REFUSAL_REFERENCE) are
 * copied from deploy.js's DEPLOY_ERRORS — its sentences and its short labels,
 * which used to be a second table — rather than required from it: the file is
 * an IIFE with no exports, and hand-copying makes a change to either column a
 * visible diff in this file too. Both were
 * cross-checked against frontend/src/js/translations.js's English strings for
 * the same keys, and every one matches now. `no_free_port` under previewError
 * did not, which is the defect that check was written to find; it has its own
 * key today and its row is pinned where the preview loop uses it.
 */
const { test, before, after } = require('node:test');
const assert = require('node:assert');

// The harness is core's and stays there: these tests render the page inside
// core's shell, so they need core's frontend on disk. `harness.js` resolves it
// through AEGIS_TREE and says why when it cannot. Skipped rather than failed,
// and never silently: this file cannot run in CI, which has no Aegis checkout.
const harness = require('./harness');
if (!harness.available) {
  test('the Deploy page actions, inside the Aegis shell', { skip: harness.why }, () => {});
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

// --- Fixtures ------------------------------------------------------------

const PROJECT_ID = 'proj1';

/** One project the way GET /api/deploy/projects sends it (routes.js projectView). */
function project(overrides) {
    return Object.assign({
        id: PROJECT_ID,
        name: 'Acme site',
        repoFullName: 'acme/site',
        branch: 'main',
        rootDir: null,
        installCmd: null,
        buildCmd: null,
        outputDir: null,
        lastSha: 'abcdef0123456789',
        previousSha: null,
        deployedAt: Date.now() - 60000,
        lastError: null,
        failureCount: 0,
        history: [],
        port: 4100,
        url: 'http://127.0.0.1:4100/',
        serving: true,
        protected: false,
        allowedGroups: [],
        tls: { enabled: false },
        envCount: 0,
        spaFallback: false,
        hostname: null,
        hostUrl: null,
        routerPort: null,
        releases: [],
        runtime: 'static',
        startCmd: null,
        running: null,
        parentId: null,
        previews: []
    }, overrides || {});
}

const STATUS_OK = {
    success: true,
    enabled: true,
    github: { connected: true, appId: 1, slug: 'acme' },
    detection: 'webhook',
    webhookUrl: null,
    capabilities: { projects: true, builds: true, runtimes: true }
};

// The shape /auth/me really answers (server.js), not helpers/browser.js's
// default body: role sits at the top level, not under a nested `user`.
const ME_ADMIN = { loggedIn: true, tenant: 'test', userId: 1, email: 'admin@example.com', role: 'admin' };

/**
 * A run stuck at "running" with no error, for every /api/deploy/runs/<id>
 * poll the console fires the moment it opens. Without this the poll falls
 * through to helpers/browser.js's default body (success:true, no `run`),
 * pollRun's own `.catch` fires, and it overwrites the refusal message this
 * file is trying to read with "Aegis stopped answering...". Keeping the run
 * "running" means pollRun never touches the note at all.
 */
function runningRun(projectId) {
    return {
        success: true,
        run: {
            cursor: 1,
            projectId,
            projectName: 'Acme site',
            branch: 'main',
            sha: 'abcdef01',
            trigger: 'manual',
            actor: 'tester',
            status: 'running',
            error: null,
            startedAt: Date.now(),
            endedAt: null,
            stages: [{ key: 'clone', status: 'running', startedAt: Date.now(), endedAt: null, detail: null }],
            lines: [],
            resync: false
        }
    };
}

/**
 * Stub keys are matched by "pathname includes this key, longest wins"
 * (helpers/browser.js's stubFor). The create/redeploy/preview POSTs share a
 * URL prefix with the project list GET, so their keys have to be the full
 * project-scoped suffix or the shorter 'deploy/projects' key would win the
 * match instead.
 */
function baseStubs(list) {
    return {
        'deploy/status': STATUS_OK,
        'auth/me': ME_ADMIN,
        'deploy/projects': { success: true, projects: list },
        'deploy/runs/': runningRun(PROJECT_ID)
    };
}

/** Clicks the DOM node directly rather than through Puppeteer's hit-testing,
 * because every one of these buttons hides its own pane the moment it is
 * clicked (deployAction navigates to #console/<runId>), which would fail a
 * real mouse click on every iteration after the first. */
function clickByText(page, selector, text) {
    return page.evaluate((sel, wanted) => {
        const btn = [...document.querySelectorAll(sel)].find((b) => b.textContent.trim() === wanted);
        if (!btn) throw new Error('button not found: ' + wanted);
        btn.click();
    }, selector, text);
}

/** Resets a note node to a sentinel, then waits until it is anything else. */
async function nextNote(page, selector) {
    await page.evaluate((sel) => { document.querySelector(sel).textContent = '￿'; }, selector);
}

async function waitForNoteChange(page, selector) {
    await page.waitForFunction(
        // Not "anything but the sentinel". Each of these panes blanks its note
        // when the request goes out and fills it when the answer lands, so a
        // poll that accepts any change catches the blank in between and asserts
        // against ''. It passes whenever the machine is quick enough to miss
        // that window, which is the worst way for a test to be right. Waiting
        // for text rules it out: no refusal in this file is the empty string.
        (sel) => {
            const text = document.querySelector(sel).textContent.trim();
            return text !== '￿' && text !== '';
        },
        { timeout: 5000 },
        selector
    );
    return page.$eval(selector, (n) => n.textContent.trim());
}

// --- The refusal text, copied verbatim from DEPLOY_ERRORS in deploy.js -----

const DEPLOY_ERROR_TEXT = {
    bad_repo_url: 'Ceci n\'est pas une URL de dépôt GitHub. Collez par exemple https://github.com/owner/repo.',
    repo_not_found: 'GitHub ne connaît pas ce dépôt, ou l\'App ne peut pas le voir.',
    no_free_port: 'Tous les ports de site sont pris. Supprimez un projet ou élargissez la plage avec AEGIS_SITES_PORT_BASE.',
    github_unreachable: 'Aegis n\'a pas pu joindre github.com. Vérifiez le HTTPS sortant depuis ce serveur.',
    needs_build: 'Cette branche contient des sources, pas un site construit. Renseignez une commande d\'installation et de build ci-dessus, ou publiez le résultat du build dans une branche ou un sous-dossier dont la racine contient index.html, puis pointez Aegis dessus.',
    no_index: 'Pas d\'index.html à la racine de cette branche, mais un sous-dossier en contient un. Le journal de build ci-dessus le nomme. Renseignez ce dossier dans le champ sous-dossier et redéployez.',
    not_a_site: 'Cette branche ne contient aucune page web, il n\'y a donc rien à servir en fichiers. Si c\'est une application, donnez-lui une commande de démarrage et Aegis l\'exécutera. Si ses pages sont construites depuis des sources, renseignez la commande de build et le dossier de sortie.',
    no_root_dir: 'Ce sous-dossier n\'existe pas dans cette branche.',
    bad_root_dir: 'Ce sous-dossier sort du dépôt.',
    unsafe_symlink: 'Le contenu du site contient un lien symbolique ou une jonction, qu\'Aegis refuse de servir. Supprimez-le du résultat du build.',
    bad_site_config: 'Le vercel.json de cette branche n\'a pas pu être lu. Aegis refuse le déploiement plutôt que de servir un site dont il aurait ignoré la configuration.',
    bad_deploy_manifest: 'Le aegis.deploy.json de cette branche n\'a pas pu être lu. Aegis refuse plutôt que de créer un projet dont il aurait ignoré les réglages déclarés.',
    runtime_disabled: 'L\'installation de Deploy n\'est pas terminée sur ce serveur : il ne peut pas encore lancer d\'application. Un administrateur ouvre Extensions, clique sur « Terminer l\'installation sur cet hôte » dans la carte Deploy, puis redémarre le service Aegis. Pour servir des fichiers seulement, laissez la commande de démarrage vide.',
    no_start_cmd: 'Nommez la commande qui démarre l\'application.',
    start_failed: 'La commande de démarrage s\'est arrêtée avant de répondre. Ce qu\'elle a affiché est dans la console ci-dessus.',
    unhealthy: 'L\'application n\'a jamais répondu sur son port. La version qui tournait continue de servir.',
    no_runtime_account: 'Tous les comptes de runtime de ce serveur sont pris : chaque projet qui fait tourner une application en garde un. Supprimez un projet qui fait tourner un processus pour en libérer un.',
    bad_repo: 'Choisissez un dépôt dans la liste.',
    bad_branch: 'Aegis ne passera pas ce nom de branche à git.',
    bad_installation: 'Choisissez d\'abord un compte ci-dessus.',
    github_not_connected: 'Connectez d\'abord votre GitHub.',
    deploy_failed: 'Le clonage a échoué. Vérifiez que la branche existe et que ce serveur joint github.com.',
    build_failed: 'La commande de build a échoué. Ce qu’elle a affiché figure dans la console ci-dessus.',
    build_account_unconfigured: 'Les comptes de build manquent sur ce serveur. Un administrateur ouvre Extensions, clique sur « Terminer l’installation sur cet hôte » dans la carte Deploy pour les créer, puis redémarre le service Aegis.',
    sandbox_unavailable: 'Le bac à sable de build de ce serveur n’a pas pu démarrer de processus : rien du projet n’a tourné. La console ci-dessus nomme le compte de build et la raison. Un administrateur le répare sur l’hôte, en général en relançant l’installation Deploy sur cet hôte.',
    tool_missing: 'Ce serveur n’a pas pu démarrer git ou pwsh. Vérifiez que les deux sont dans le PATH du compte sous lequel tourne Aegis.',
    runtime_missing: 'Python ou Node n’est pas installé pour tous les utilisateurs sur ce serveur : ouvrez l’extension Deploy dans Extensions et cliquez Installer ce qui manque.',
    needs_dependencies: 'Ce site a besoin de paquets que rien n\'installe : rien n\'a été publié et la version qui servait sert toujours. Répondez à la question sur le projet pour les installer.',
    migration_failed: 'Une migration a été refusée. Le message de SQLite est dans la console ci-dessus ; la version qui était en ligne a été remise.',
    migrations_unsupported: 'Cette branche contient des migrations et cette version d\'Aegis est trop ancienne pour les jouer. Mettez Aegis à jour sur ce serveur, ou retirez le dossier de migrations de la branche.',
    github_auth_failed: 'GitHub a refusé les identifiants de l’App. Reconnectez l’App, ou vérifiez qu’elle est toujours installée sur ce dépôt.',
    busy: 'Ce projet est déjà en cours de déploiement. Attendez la fin du déploiement en cours.',
    needs_install: 'Aegis ne voit pas ce dépôt. S\'il est privé, installez-y l\'App GitHub ; si l\'URL est fausse, corrigez-la.',
    cancelled: 'Vous avez arrêté ce déploiement. Rien n\'a changé sur le port.',
    branch_gone: 'Cette branche ou ce dépôt a disparu de GitHub. Vérifiez que l\'App y a toujours accès.',
    poll_failed: 'Aegis n\'a pas pu interroger GitHub sur cette branche. Vérifiez le HTTPS sortant depuis ce serveur.',
    unknown_project: 'Ce site n\'existe plus. Rechargez la page.',
    id_unavailable: 'Quatre-vingt-dix-neuf projets portent déjà un nom de ce genre ici. Choisissez-en un autre.'
};

test('the pinned error table covers the whole of DEPLOY_ERRORS', () => {
    assert.ok(Object.keys(DEPLOY_ERROR_TEXT).length >= 31,
        'expected 31+ codes, got ' + Object.keys(DEPLOY_ERROR_TEXT).length);
});

// --- 1 & 2: request shape and navigation ----------------------------------

test('redeploy sends a POST carrying a fresh runId, and the console is already open on it', async () => {
    const stubs = baseStubs([project()]);
    stubs['projects/proj1/redeploy'] = { success: false, error: 'busy' };
    const { page, close } = await openPage(browser, `${server.url}/pages/deploy.html#projects`, stubs);
    try {
        const seen = [];
        page.on('request', (req) => {
            if (req.method() === 'POST' && req.url().includes('/redeploy')) {
                seen.push({ url: req.url(), postData: req.postData() });
            }
        });

        await clickByText(page, '#deploy-project-list button', 'Déployer le dernier commit');
        const hashRightAfterClick = await page.evaluate(() => location.hash);
        await waitForNoteChange(page, '#deploy-run-note');

        assert.strictEqual(seen.length, 1, 'expected exactly one redeploy POST');
        assert.ok(seen[0].url.endsWith('/api/deploy/projects/proj1/redeploy'), seen[0].url);
        const body = JSON.parse(seen[0].postData);
        assert.ok(/^[0-9a-f]{24}$/.test(body.runId), 'runId should be 24 hex chars: ' + body.runId);
        assert.deepStrictEqual(Object.keys(body), ['runId']);

        // goTo() runs before deployAction ever calls window.api, so the hash
        // read straight after the synchronous click handler already carries
        // this run's id — well before the stubbed POST could have answered.
        assert.strictEqual(hashRightAfterClick, '#console/' + body.runId);
    } finally {
        await close();
    }
});

test('creating a preview sends the branch with a fresh runId, and opens its console immediately', async () => {
    const stubs = baseStubs([project()]);
    stubs['projects/proj1/previews'] = { success: false, error: 'preview_exists' };
    const { page, close } = await openPage(
        browser, `${server.url}/pages/deploy.html#project/${PROJECT_ID}/previews`, stubs
    );
    try {
        const seen = [];
        page.on('request', (req) => {
            if (req.method() === 'POST' && req.url().includes('/previews')) {
                seen.push({ url: req.url(), postData: req.postData() });
            }
        });

        await page.waitForSelector('input[aria-label="Branche"]');
        await page.type('input[aria-label="Branche"]', 'feature-x');
        await clickByText(page, 'button', 'Déployer cette branche');
        const hashRightAfterClick = await page.evaluate(() => location.hash);
        await waitForNoteChange(page, '#deploy-run-note');

        assert.strictEqual(seen.length, 1, 'expected exactly one preview POST');
        assert.ok(seen[0].url.endsWith(`/api/deploy/projects/${PROJECT_ID}/previews`), seen[0].url);
        const body = JSON.parse(seen[0].postData);
        assert.deepStrictEqual(Object.keys(body), ['runId', 'branch']);
        assert.ok(/^[0-9a-f]{24}$/.test(body.runId), 'runId should be 24 hex chars: ' + body.runId);
        assert.strictEqual(body.branch, 'feature-x');

        assert.strictEqual(hashRightAfterClick, '#console/' + body.runId);
    } finally {
        await close();
    }
});

// --- 3: every refusal code, per call site ---------------------------------

test('redeploy maps every refusal code to the message it shows today', async () => {
    const stubs = baseStubs([project()]);
    stubs['projects/proj1/redeploy'] = { success: false, error: 'busy' };
    const { page, close } = await openPage(browser, `${server.url}/pages/deploy.html#projects`, stubs);
    try {
        const rows = Object.keys(DEPLOY_ERROR_TEXT).map((code) => ({ code, expected: DEPLOY_ERROR_TEXT[code] }));
        // redeploy's own errorFor is `DEPLOY_ERRORS[code] || ['deploy_redeploy_busy', 'That
        // project is already deploying.']`, so any code the shared table does not carry
        // reads as "already deploying". unknown_project is a code this route really answers
        // (routes.js:976, the project vanished between page load and click) and used to hit
        // that fallback; it is in the shared table now, so the loop above covers it and the
        // fallback is left for a code nobody has named yet.

        for (const { code, expected } of rows) {
            stubs['projects/proj1/redeploy'] = { success: false, error: code };
            await nextNote(page, '#deploy-run-note');
            await clickByText(page, '#deploy-project-list button', 'Déployer le dernier commit');
            const text = await waitForNoteChange(page, '#deploy-run-note');
            assert.strictEqual(text, expected, 'code ' + code);
        }
    } finally {
        await close();
    }
});

test('creating a project maps every refusal code to the message it shows today', async () => {
    const stubs = baseStubs([]);
    const { page, close } = await openPage(browser, `${server.url}/pages/deploy.html#new`, stubs);
    try {
        await page.type('#deploy-new-url', 'https://github.com/acme/site');
        await page.type('#deploy-new-branch', 'main');

        // needs_install is deployFrom's own special case (a grant link, not a
        // table lookup) and is tested on its own below.
        const rows = Object.keys(DEPLOY_ERROR_TEXT)
            .filter((code) => code !== 'needs_install')
            .map((code) => ({ code, expected: DEPLOY_ERROR_TEXT[code] }));

        for (const { code, expected } of rows) {
            stubs['deploy/projects'] = { success: false, error: code };
            await nextNote(page, '#deploy-new-note');
            await page.evaluate(() => document.getElementById('deploy-new-btn').click());
            const text = await waitForNoteChange(page, '#deploy-new-note');
            assert.strictEqual(text, expected, 'code ' + code);
        }

        // A code neither DEPLOY_ERRORS nor the 403 branch knows: the generic
        // fallback, naming the code so the operator has something to search
        // the backend log for.
        stubs['deploy/projects'] = { success: false, error: 'totally_unknown_code' };
        await nextNote(page, '#deploy-new-note');
        await page.evaluate(() => document.getElementById('deploy-new-btn').click());
        let text = await waitForNoteChange(page, '#deploy-new-note');
        assert.strictEqual(text,
            'Aegis a refusé ce déploiement pour une raison que cette page ne connaît pas : ' +
            'totally_unknown_code. Le détail est dans le journal du backend.');

        // needs_install is special-cased so it can offer a working grant
        // link. It must still show the same wording as the table entry, plus
        // the link the plain table lookup never adds.
        stubs['deploy/projects'] = {
            success: false, error: 'needs_install',
            installUrl: 'https://github.com/apps/aegis-deploy/installations/new'
        };
        await nextNote(page, '#deploy-new-note');
        await page.evaluate(() => document.getElementById('deploy-new-btn').click());
        text = await waitForNoteChange(page, '#deploy-new-note');
        assert.strictEqual(text, DEPLOY_ERROR_TEXT.needs_install);
        const link = await page.$eval('#deploy-new a.dep-btn-link', (a) => ({
            text: a.textContent.trim(), href: a.getAttribute('href')
        }));
        assert.strictEqual(link.text, 'Installer l\'App sur GitHub');
        assert.strictEqual(link.href, 'https://github.com/apps/aegis-deploy/installations/new');
    } finally {
        await close();
    }
});

test('creating a preview maps every refusal code to the message it shows today', async () => {
    const stubs = baseStubs([project()]);
    const { page, close } = await openPage(
        browser, `${server.url}/pages/deploy.html#project/${PROJECT_ID}/previews`, stubs
    );
    try {
        await page.waitForSelector('input[aria-label="Branche"]');
        await page.type('input[aria-label="Branche"]', 'feature-x');

        const ownText = {
            branch_is_production: 'C\'est la branche que ce projet sert déjà.',
            preview_exists: 'Cette branche est déjà déployée ici.',
            already_preview: 'Une prévisualisation ne peut pas avoir ses propres prévisualisations.'
        };

        const rows = Object.keys(ownText).map((code) => ({ code, expected: ownText[code] }));
        // previewError overrides no_free_port with a sentence naming previews as
        // something to delete. It used to reuse deploy_new_no_port, the project key, so
        // tr() returned the project wording and the preview sentence never rendered in
        // either language. It has its own key now, which is what this row pins.
        const PREVIEW_NO_PORT = 'Tous les ports de site sont pris. Supprimez un projet ou une prévisualisation, ' +
            'ou élargissez la plage avec AEGIS_SITES_PORT_BASE.';
        for (const code of Object.keys(DEPLOY_ERROR_TEXT)) {
            rows.push({
                code,
                expected: code === 'no_free_port' ? PREVIEW_NO_PORT : DEPLOY_ERROR_TEXT[code]
            });
        }
        rows.push({ code: 'something_new', expected: 'Aegis n\'a pas pu déployer cette branche.' });

        for (const { code, expected } of rows) {
            stubs['projects/proj1/previews'] = { success: false, error: code };
            await nextNote(page, '#deploy-run-note');
            await clickByText(page, 'button', 'Déployer cette branche');
            const text = await waitForNoteChange(page, '#deploy-run-note');
            assert.strictEqual(text, expected, 'code ' + code);
        }
    } finally {
        await close();
    }
});

test('deployFrom: a 403 with a code neither table knows names only the admin-only refusal', async () => {
    // The one scenario helpers/browser.js's openPage cannot express: an HTTP
    // status other than 200. Reduced to exactly what this page needs — no
    // third-party script on deploy.html, so no CDN shim required.
    const stubs = baseStubs([]);
    stubs['deploy/projects'] = { status: 403, body: { success: false, error: 'forbidden' } };

    const context = await browser.createBrowserContext();
    const page = await context.newPage();
    const pageErrors = [];
    page.on('pageerror', (e) => pageErrors.push(e.message));
    await page.setRequestInterception(true);
    page.on('request', (req) => {
        const { pathname } = new URL(req.url());
        const isApi = pathname.split('/').some((seg) => seg === 'api' || seg === 'auth' || seg === 'admin');
        if (isApi) {
            const match = Object.keys(stubs).filter((k) => pathname.includes(k)).sort((a, b) => b.length - a.length)[0];
            const stub = match ? stubs[match] : { success: true };
            return req.respond({
                status: stub.status || 200,
                contentType: 'application/json; charset=utf-8',
                body: JSON.stringify(stub.body !== undefined ? stub.body : stub)
            });
        }
        if (!req.url().startsWith('http://127.0.0.1')) {
            return req.respond({
                status: 200, contentType: 'text/css',
                headers: { 'access-control-allow-origin': '*' }, body: ''
            });
        }
        return req.continue();
    });

    try {
        await page.goto(`${server.url}/pages/deploy.html#new`, { waitUntil: 'networkidle2', timeout: 20000 });
        await page.type('#deploy-new-url', 'https://github.com/acme/site');
        await page.evaluate(() => document.getElementById('deploy-new-btn').click());
        const text = await waitForNoteChange(page, '#deploy-new-note');
        assert.strictEqual(text, 'Seul un administrateur peut connecter GitHub.');
        assert.deepStrictEqual(pageErrors, []);
    } finally {
        await context.close();
    }
});

// --- 4: the refusals reference pane ---------------------------------------

// The rows the pane draws, in order: `REFUSAL_ORDER` in deploy.js names the
// codes, and each short label is element 2 and 3 of that code's DEPLOY_ERRORS
// entry. Both columns therefore come from one table now, which is why the
// "fix" column below is always DEPLOY_ERROR_TEXT[code] and never the "no fix
// on record" empty case. The order is asserted, not just the set.
const REFUSAL_REFERENCE = [
    { code: 'bad_repo_url', name: 'Pas une URL de dépôt github.com' },
    { code: 'needs_install', name: 'Aegis ne voit pas le dépôt' },
    { code: 'repo_not_found', name: 'GitHub n\'a pas ce dépôt' },
    { code: 'bad_branch', name: 'Un nom de branche qu\'Aegis ne passera pas à git' },
    { code: 'needs_build', name: 'La branche contient du code source, pas un site' },
    { code: 'no_index', name: 'Le site est dans un sous-dossier, pas à la racine' },
    { code: 'not_a_site', name: 'La branche ne contient ni site ni sources à construire' },
    { code: 'no_root_dir', name: 'Ce sous-dossier n\'existe pas dans cette branche' },
    { code: 'bad_root_dir', name: 'Le chemin du sous-dossier sort du dépôt' },
    { code: 'unsafe_symlink', name: 'Un lien symbolique ou une jonction dans ce qui serait servi' },
    { code: 'bad_site_config', name: 'Le vercel.json de cette branche ne se lit pas' },
    { code: 'bad_deploy_manifest', name: 'Le aegis.deploy.json de cette branche ne se lit pas' },
    { code: 'no_free_port', name: 'Les 100 ports de site sont pris' },
    { code: 'deploy_failed', name: 'Le clonage lui-même a échoué' },
    { code: 'build_failed', name: 'La commande d’installation ou de build a renvoyé un code non nul' },
    { code: 'build_account_unconfigured', name: 'Les comptes du bac à sable de build manquent sur l’hôte' },
    { code: 'sandbox_unavailable', name: 'Le bac à sable de build n’a pas pu démarrer sur l’hôte' },
    { code: 'tool_missing', name: 'git ou pwsh n’a pas pu être démarré' },
    { code: 'runtime_missing', name: 'Un outil dont le build a besoin n’est pas installé pour tous les utilisateurs' },
    { code: 'needs_dependencies', name: 'Le site a besoin de paquets que rien n’installe' },
    { code: 'migration_failed', name: 'Une migration de cette branche a été refusée' },
    { code: 'migrations_unsupported', name: 'Cette version d\'Aegis ne peut pas jouer les migrations de cette branche' },
    { code: 'github_auth_failed', name: 'GitHub a refusé les identifiants de l’App' },
    { code: 'github_unreachable', name: 'Aegis n\'a pas pu joindre github.com' },
    { code: 'busy', name: 'Un déploiement de ce projet est déjà en cours' },
    { code: 'branch_gone', name: 'La branche ou le dépôt a disparu' }
];

test('the refusals reference pane renders the pinned table of codes and meanings', async () => {
    const stubs = baseStubs([project()]);
    const { page, close } = await openPage(browser, `${server.url}/pages/deploy.html#refusals`, stubs);
    try {
        const rows = await page.$$eval('#deploy-refusal-list .dep-listrow', (nodes) => nodes.map((n) => ({
            code: n.querySelector('code').textContent.trim(),
            name: n.querySelector('.dep-listrow-name').textContent.trim(),
            fix: n.querySelector('.dep-listrow-sub') ? n.querySelector('.dep-listrow-sub').textContent.trim() : null
        })));

        const expected = REFUSAL_REFERENCE.map(({ code, name }) => ({
            code, name, fix: DEPLOY_ERROR_TEXT[code]
        }));

        assert.deepStrictEqual(rows, expected);
    } finally {
        await close();
    }
});

// The repository picker lives on this pane, above the form, and hides itself
// when the App is installed on no account. What explained that hid on the
// GitHub pane, so the operator landed on a bare URL field with no reason given
// and read it as the only way Deploy works.

test('with no installation, the deploy form says why it offers no repositories', async () => {
    const stubs = baseStubs([]);
    const { page, close } = await openPage(browser, `${server.url}/pages/deploy.html#new`, stubs);
    try {
        await page.waitForFunction(() => {
            const b = document.getElementById('deploy-new-noinstall');
            return !!b && !b.hidden;
        }, { timeout: 5000 });

        const seen = await page.evaluate(() => ({
            noticeHidden: document.getElementById('deploy-new-noinstall').hidden,
            reposHidden: document.getElementById('deploy-repos').hidden,
            href: document.getElementById('deploy-noinstall-link').getAttribute('href'),
            linkHidden: document.getElementById('deploy-noinstall-link').hidden,
            urlField: !!document.getElementById('deploy-new-url')
        }));

        assert.strictEqual(seen.noticeHidden, false, 'nothing explains the missing repository list');
        assert.strictEqual(seen.reposHidden, true, 'the repository list cannot be shown without an installation');
        assert.strictEqual(seen.href, 'https://github.com/apps/acme/installations/new',
            'the notice does not lead to the page that installs the App');
        assert.strictEqual(seen.linkHidden, false);
        assert.strictEqual(seen.urlField, true,
            'pasting a public repository URL must stay possible');
    } finally {
        await close();
    }
});

test('with an installation, the repositories are offered and the notice stays away', async () => {
    const stubs = Object.assign(baseStubs([]), {
        'deploy/github/installations': {
            success: true,
            installations: [{ installationId: 42, accountLogin: 'acme', accountType: 'Organization', repositorySelection: 'all' }]
        },
        'deploy/github/repos': {
            success: true,
            repos: [{ fullName: 'acme/site', private: false, defaultBranch: 'main' }]
        }
    });
    const { page, close } = await openPage(browser, `${server.url}/pages/deploy.html#new`, stubs);
    try {
        await page.waitForFunction(() => {
            const b = document.getElementById('deploy-repos');
            return !!b && !b.hidden;
        }, { timeout: 5000 });

        const seen = await page.evaluate(() => ({
            noticeHidden: document.getElementById('deploy-new-noinstall').hidden,
            accounts: [...document.querySelectorAll('#deploy-installation option')].map((o) => o.textContent.trim())
        }));

        assert.strictEqual(seen.noticeHidden, true, 'the notice outstayed the problem it describes');
        assert.deepStrictEqual(seen.accounts, ['acme (Organization)']);
    } finally {
        await close();
    }
});

// Registering refuses once an App exists, and nothing undid that, so an App
// created under the wrong account was permanent. The pane has to name the App
// it is stuck with and offer the way out.

test('the GitHub pane names the registered App and offers to forget it', async () => {
    const stubs = baseStubs([]);
    const { page, close } = await openPage(browser, `${server.url}/pages/deploy.html#github`, stubs);
    try {
        await page.waitForFunction(() => {
            const b = document.getElementById('deploy-registered');
            return !!b && !b.hidden;
        }, { timeout: 5000 });

        const seen = await page.evaluate(() => ({
            which: document.getElementById('deploy-registered-which').textContent.trim(),
            forgetDisabled: document.getElementById('deploy-registered-forget').disabled,
            connectHidden: document.getElementById('deploy-connect').hidden
        }));

        assert.match(seen.which, /acme/, 'the pane does not say which App it is registered with');
        assert.strictEqual(seen.forgetDisabled, false, 'an admin cannot reach the way out');
        assert.strictEqual(seen.connectHidden, true,
            'registering is still offered, which is the refusal this block explains');
    } finally {
        await close();
    }
});

test('with no App registered the block stays away and connecting is offered instead', async () => {
    const stubs = Object.assign(baseStubs([]), {
        'deploy/status': Object.assign({}, STATUS_OK, { github: { connected: false } })
    });
    const { page, close } = await openPage(browser, `${server.url}/pages/deploy.html#github`, stubs);
    try {
        await page.waitForFunction(() => {
            const c = document.getElementById('deploy-connect');
            return !!c && !c.hidden;
        }, { timeout: 5000 });

        assert.strictEqual(
            await page.$eval('#deploy-registered', (b) => b.hidden), true,
            'a tenant with no App is told about one it does not have');
    } finally {
        await close();
    }
});

// The tenant-level App from before per-user connections is never offered for a
// new project. A user with none of their own is told it still serves the
// existing projects, and how its owner takes it back.
test('a user without an App is told about the legacy one, with the way to adopt it', async () => {
    const stubs = Object.assign(baseStubs([]), {
        'deploy/status': Object.assign({}, STATUS_OK, {
            github: { connected: false },
            legacyGitHub: { appId: '900', slug: 'earlier-app' }
        })
    });
    const { page, close } = await openPage(browser, `${server.url}/pages/deploy.html#github`, stubs);
    try {
        await page.waitForFunction(() => {
            const n = document.getElementById('deploy-legacy-note');
            return !!n && !n.hidden;
        }, { timeout: 5000 });
        const href = await page.$eval('#deploy-legacy-note a', (a) => a.getAttribute('href'));
        assert.strictEqual(href, '#deploy-manual');
    } finally {
        await close();
    }
});

test('the legacy note stays away once the user has an App of their own', async () => {
    const stubs = Object.assign(baseStubs([]), {
        'deploy/status': Object.assign({}, STATUS_OK, {
            legacyGitHub: { appId: '900', slug: 'earlier-app' }
        })
    });
    const { page, close } = await openPage(browser, `${server.url}/pages/deploy.html#github`, stubs);
    try {
        await page.waitForFunction(() => {
            const b = document.getElementById('deploy-registered');
            return !!b && !b.hidden;
        }, { timeout: 5000 });
        assert.strictEqual(await page.$eval('#deploy-legacy-note', (n) => n.hidden), true);
    } finally {
        await close();
    }
});

/**
 * A registered App is not a working connection until something installed it.
 *
 * `machineStore.publicStatus` cannot answer this: it is synchronous and reads
 * the local store, while the count of installations is a call to GitHub. So the
 * row was drawn green from the registration alone, on a page whose repository
 * list was empty for the one reason the row said was fine.
 */
test('an App installed nowhere is not reported as a connection that works', async () => {
    // `baseStubs` leaves /api/deploy/github/installations on the harness
    // default, which carries no `installations` array: the page sees none.
    const { page, close } = await openPage(browser, `${server.url}/pages/deploy.html#github`, baseStubs([]));
    try {
        await page.waitForFunction(() => {
            const row = document.querySelector('#deploy-readiness .dep-row.dep-todo');
            return !!row && /install/i.test(row.textContent);
        }, { timeout: 5000 });
    } finally {
        await close();
    }
});

test('an App with an installation keeps the green row it earned', async () => {
    const stubs = Object.assign(baseStubs([]), {
        'deploy/github/installations': {
            success: true,
            installations: [{ installationId: 42, accountLogin: 'acme', accountType: 'Organization', repositorySelection: 'all' }]
        }
    });
    const { page, close } = await openPage(browser, `${server.url}/pages/deploy.html#github`, stubs);
    try {
        await page.waitForSelector('#deploy-readiness-github', { timeout: 5000 });
        // The installations call is answered on the same load, so waiting for
        // the repository list is waiting for the correction to have had its
        // chance to run.
        await page.waitForFunction(() => {
            const el = document.getElementById('deploy-repos');
            return !!el && !el.hidden;
        }, { timeout: 5000 });

        const className = await page.$eval('#deploy-readiness-github', (r) => r.className);
        assert.strictEqual(className, 'dep-row dep-ok',
            'a connection that works was marked as something left to do');
    } finally {
        await close();
    }
});
