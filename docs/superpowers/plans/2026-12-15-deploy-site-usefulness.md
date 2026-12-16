# Deploy: santé et utilité des sites, plan d'implémentation

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Sonder la santé de chaque site publié, compter visiteurs, retours, rebonds et parcours, et les montrer sur la carte projet et dans un onglet Performance.

**Architecture:** Quatre modules backend neufs dans `extensions/deploy/backend/`: un comptage pur en mémoire (`usageStats.js`), des fichiers jour (`usageStore.js`), un sel tournant (`usageSalt.js`), une sonde (`healthProbe.js`), reliés par un service à horloge d'une minute (`usageService.js`) que `siteServer.handle()` alimente et que `routes.js` démarre et expose. Le frontend lit un résumé déjà calculé dans la liste des projets, et les fichiers jour par une route dédiée.

**Tech Stack:** Node >= 20.19 CommonJS, `node:http`/`node:https`/`node:crypto`/`node:fs`, `node:test` + `node:assert`. Frontend ES5 (`var`) sans build, SVG à la main.

**Spec:** `docs/superpowers/specs/2026-12-15-deploy-site-usefulness-design.md`

## Global Constraints

- Code dans `4.6-Aegis.extensions/extensions/deploy`. Core ne connaît pas l'extension. Pas de `sqlite3`, pas d'express, aucune dépendance npm nouvelle.
- Aucun chemin de tenant en dur: tout part de `tenantPaths` et de `projectStore.projectDir(tenantPaths, id)`.
- Aucune IP ni user-agent en clair sur disque. Aucun script injecté, aucun `Set-Cookie` ajouté par le code de mesure.
- Rien sur le chemin d'une requête sauf du calcul O(1) en mémoire. Écritures disque seulement dans le tick.
- Constantes: tick 60 000 ms (`AEGIS_DEPLOY_STATS_MS`, `'0'` désactive), sonde délai 5 000 ms, visite 30 min, retour 28 jours, sel 35 jours + ancien sel 28 jours, empreintes 35 jours, jours 13 mois (396 jours).
- Verdict: Nouveau < 7 jours de données; Inutilisé = 0 visiteur sur 30 jours et publié depuis > 30 jours; En baisse = visiteurs 7 j < 50 % des 7 précédents et précédents >= 10; Actif sinon.
- Flèche: haut si >= +5 %, bas si <= -5 %, plat entre les deux.
- UI: chaînes via `tr(key, fallback)` avec repli anglais dans `OWN_STRINGS.en`; clés core `deploy_perf_*`, `deploy_state_ok`, `deploy_state_error`. Pas de couleur/espacement/police en dur (variables `--risk-low`, `--risk-critical`, `--zinc-*`, `--space-*`), `font-variant-numeric: tabular-nums` sur les chiffres, pas d'emoji, pas d'animation en boucle, pas de tiret cadratin affiché.
- Mesuré seulement: `!p.parentId && p.lastSha`.
- Tests: `node --test <fichier>` depuis la racine du dépôt. Tests navigateur: `AEGIS_TREE=<checkout core>`.

## Review Focus

1. Une page qui charge 40 fichiers (CSS, JS, images) doit compter 1 page vue, pas 41. Test en tâche 1.
2. Une visite ouverte à 23 h 50 et poursuivie à 0 h 10 ne crée pas une deuxième visite ni un deuxième rebond. Test en tâche 1.
3. Un fichier jour tronqué (coupure pendant l'écriture) est ignoré sans faire tomber le tick ni la liste des projets. Test en tâche 2.
4. Un projet supprimé puis recréé sous le même id repart de zéro, en mémoire comme sur disque. Test en tâche 6.
5. Un objectif `/merci` est atteint par `/merci?ref=mail`, et un site protégé qui répond 302 à la sonde est « Répond ». Tests en tâches 1 et 4.

---

### Task 1: Comptage en mémoire (`usageStats.js`)

**Files:**
- Create: `extensions/deploy/backend/usageStats.js`
- Test: `extensions/deploy/backend/tests/usageStats.test.js`

**Interfaces:**
- Produces:
  - `emptyDay(date: string) -> DayRecord` où `DayRecord = { date, pageViews, visitors, newVisitors, returningVisitors, visits, bounces, goalVisits, errors5xx, probes: { ok, fail }, latencyMs: { p50, p95, buckets: number[] }, diskMb }` (tout à 0, `buckets` de longueur `LATENCY_EDGES.length + 1`).
  - `LATENCY_EDGES = [50, 100, 200, 500, 1000, 2000, 5000]`
  - `newState(date, seen: Set<string>) -> State` où `State = { day: DayRecord, today: Set<string>, open: Map<string, { last: number, pages: number, goal: boolean }>, seen }`. `seen` = empreintes des 28 jours précédents, faites avec le sel courant de chaque jour: un visiteur revient si `seen` contient son empreinte sous le sel courant ou sous l'ancien.
  - `isBot(ua: string|undefined) -> boolean`
  - `isPageView(method: string, status: number, contentType: string|undefined) -> boolean`
  - `matchesGoal(goal: {method, path}|null, method: string, url: string, status: number) -> boolean`
  - `recordRequest(state, { visitorId, oldVisitorId, page: boolean, goalHit: boolean, status: number, now: number }) -> void`
  - `recordProbe(state, { ok: boolean, ms: number }) -> void`
  - `closeIdle(state, now: number) -> void` (retire de `open` les visites inactives depuis > 30 min)
  - `VISIT_GAP_MS = 30 * 60 * 1000`

- [ ] **Step 1: Write the failing tests**

```js
test('assets are not page views', () => {
  assert.equal(isPageView('GET', 200, 'text/html; charset=utf-8'), true);
  assert.equal(isPageView('GET', 200, 'text/css'), false);
  assert.equal(isPageView('GET', 304, 'text/html'), false);
  assert.equal(isPageView('POST', 200, 'text/html'), false);
});
test('bots', () => {
  for (const ua of ['', undefined, 'Googlebot/2.1', 'curl/8.4', 'python-requests/2.31', 'HeadlessChrome/120', 'UptimeMonitor'])
    assert.equal(isBot(ua), true, String(ua));
  assert.equal(isBot('Mozilla/5.0 (Windows NT 10.0) Firefox/133.0'), false);
});
test('goal matches path exactly, by prefix with *, ignores query', () => {
  const g = { method: 'GET', path: '/merci' };
  assert.equal(matchesGoal(g, 'GET', '/merci?ref=mail', 200), true);
  assert.equal(matchesGoal(g, 'GET', '/merci/x', 200), false);
  assert.equal(matchesGoal({ method: 'POST', path: '/api/commande*' }, 'POST', '/api/commande/42', 201), true);
  assert.equal(matchesGoal({ method: 'POST', path: '/api/commande*' }, 'POST', '/api/commande', 500), false);
  assert.equal(matchesGoal(null, 'GET', '/merci', 200), false);
});
test('one visit, two pages: no bounce', () => {
  const s = newState('2026-12-15', new Set());
  recordRequest(s, { visitorId: 'a', page: true, goalHit: false, status: 200, now: 0 });
  recordRequest(s, { visitorId: 'a', page: true, goalHit: false, status: 200, now: 60e3 });
  assert.deepEqual([s.day.visits, s.day.bounces, s.day.pageViews, s.day.visitors], [1, 0, 2, 1]);
});
test('a 31 min gap opens a second visit', () => {
  const s = newState('2026-12-15', new Set());
  recordRequest(s, { visitorId: 'a', page: true, goalHit: false, status: 200, now: 0 });
  recordRequest(s, { visitorId: 'a', page: true, goalHit: false, status: 200, now: 31 * 60e3 });
  assert.deepEqual([s.day.visits, s.day.bounces, s.day.visitors], [2, 2, 1]);
});
test('goal counted once per visit', () => {
  const s = newState('2026-12-15', new Set());
  for (const t of [0, 1e3]) recordRequest(s, { visitorId: 'a', page: true, goalHit: true, status: 200, now: t });
  assert.equal(s.day.goalVisits, 1);
});
test('returning: seen under current salt or old salt', () => {
  const s = newState('2026-12-15', new Set(['a', 'old-b']));
  recordRequest(s, { visitorId: 'a', page: true, goalHit: false, status: 200, now: 0 });
  recordRequest(s, { visitorId: 'b', oldVisitorId: 'old-b', page: true, goalHit: false, status: 200, now: 0 });
  recordRequest(s, { visitorId: 'c', page: true, goalHit: false, status: 200, now: 0 });
  assert.deepEqual([s.day.returningVisitors, s.day.newVisitors], [2, 1]);
});
test('5xx counted, asset not counted as visitor', () => {
  const s = newState('2026-12-15', new Set());
  recordRequest(s, { visitorId: 'a', page: false, goalHit: false, status: 502, now: 0 });
  assert.deepEqual([s.day.errors5xx, s.day.visitors], [1, 0]);
});
test('probe latency buckets and p50/p95', () => {
  const s = newState('2026-12-15', new Set());
  for (let i = 0; i < 19; i++) recordProbe(s, { ok: true, ms: 40 });
  recordProbe(s, { ok: true, ms: 1500 });
  recordProbe(s, { ok: false, ms: 5000 });
  assert.deepEqual(s.day.probes, { ok: 20, fail: 1 });
  assert.equal(s.day.latencyMs.p50, 50);
  assert.equal(s.day.latencyMs.p95, 50);
});
```

- [ ] **Step 2: Run** `node --test extensions/deploy/backend/tests/usageStats.test.js` — Expected: FAIL, `Cannot find module '../usageStats'`.

- [ ] **Step 3: Implement `usageStats.js`**

Visit algorithm (the tests do not fully pin it):

```
recordRequest:
  if status >= 500: day.errors5xx++
  if !page && !goalHit: return
  if page:
    day.pageViews++
    if !today.has(visitorId): today.add; day.visitors++;
       (seen.has(visitorId) || (oldVisitorId && seen.has(oldVisitorId))) ? returningVisitors++ : newVisitors++
  v = open.get(visitorId)
  if !v || now - v.last > VISIT_GAP_MS:
    v = { last: now, pages: 0, goal: false }; open.set; day.visits++
  if page: v.pages++; if v.pages === 1: day.bounces++; else if v.pages === 2: day.bounces--
  if goalHit && !v.goal: v.goal = true; day.goalVisits++
  v.last = now
```

p50/p95: upper edge of the bucket holding the 50th/95th percentile of successful probes; last bucket reports 5000. Failed probes do not enter buckets.

- [ ] **Step 4: Run the test** — Expected: PASS.
- [ ] **Step 5: Commit** `feat(deploy): count page views, visits and goals in memory`

---

### Task 2: Fichiers jour et purge (`usageStore.js`)

**Files:**
- Create: `extensions/deploy/backend/usageStore.js`
- Test: `extensions/deploy/backend/tests/usageStore.test.js`

**Interfaces:**
- Consumes: `projectStore.projectDir(tenantPaths, id)`, `DayRecord` (Task 1).
- Produces:
  - `statsDir(tenantPaths, projectId) -> string` = `path.join(projectDir(...), 'stats')`
  - `writeDay(tenantPaths, projectId, day: DayRecord, visitorIds: string[]) -> void` (écrit `days/<date>.json` et `visitors/<date>.json`, chacun via `.tmp` + `renameSync`)
  - `readDay(tenantPaths, projectId, date) -> DayRecord|null` (null si absent ou JSON invalide)
  - `readDays(tenantPaths, projectId, endDate, count) -> DayRecord[]` (du plus ancien au plus récent, jours absents omis)
  - `readVisitors(tenantPaths, projectId, endDate, count) -> Set<string>` (union des `count` jours avant `endDate`, `endDate` exclu)
  - `purge(tenantPaths, projectId, today) -> void` (supprime `days` > 396 jours, `visitors` > 35 jours)
  - `diskMb(tenantPaths, projectId) -> number` (taille de `projectDir` hors `stats/`, arrondie à 0,1)
  - `addDays(date: string, n: number) -> string` (`YYYY-MM-DD`, UTC)

- [ ] **Step 1: Write the failing tests** (temp dir as `tenantPaths.root`, as in `deployProjectPatch.test.js:15-30`):
  - `writeDay` then `readDay` round-trips; `readDay` on a file holding `'{"date":'` returns `null`.
  - `readDays(tp, id, '2026-12-15', 7)` with files for 12-09, 12-11, 12-15 returns 3 records in date order.
  - `readVisitors(tp, id, '2026-12-15', 28)` unions 12-14 and 11-17, ignores 12-15 and 11-16.
  - `purge(tp, id, '2026-12-15')` removes `visitors/2026-11-09.json` (36 days) and keeps `visitors/2026-11-10.json` (35 days); removes `days/2025-11-13.json`, keeps `days/2025-11-14.json`.
  - `diskMb` ignores a large file under `stats/`.
- [ ] **Step 2: Run** `node --test extensions/deploy/backend/tests/usageStore.test.js` — Expected: FAIL.
- [ ] **Step 3: Implement** with `fs` sync calls; no throw escapes `readDay`/`readDays`/`readVisitors`/`purge`.
- [ ] **Step 4: Run** — Expected: PASS.
- [ ] **Step 5: Commit** `feat(deploy): store daily usage records per project`

---

### Task 3: Sel tournant (`usageSalt.js`)

**Files:**
- Create: `extensions/deploy/backend/usageSalt.js`
- Test: `extensions/deploy/backend/tests/usageSalt.test.js`

**Interfaces:**
- Consumes: `projectStore.deployRoot(tenantPaths)`.
- Produces:
  - `saltsFor(tenantPaths, now: number) -> { current: Buffer, old: Buffer|null }`. Fichier `<deploy>/stats-salt.json` = `{ current: hex, since: ms, old: hex|null, oldSince: ms|null }`. Crée 32 octets `crypto.randomBytes` au premier appel. Si `now - since >= 35 j`: `old = current`, `oldSince = now`, nouveau `current`. Si `old` et `now - oldSince >= 28 j`: `old = null`. Écriture `.tmp` + rename. Cache mémoire par `tenantPaths.root`, relu au plus une fois par appel du tick.
  - `visitorId(salt: Buffer, ip: string, ua: string) -> string` = 32 caractères hex de `sha256(salt ‖ ip ‖ '\n' ‖ ua)`.

- [ ] **Step 1: Write the failing tests:** même sel sur deux appels; rotation à 35 j (`current` change, `old` = ancien `current`); `old` disparaît 28 j après; `visitorId` stable pour même entrée, différent si le sel change, longueur 32; le fichier ne contient ni IP ni user-agent.
- [ ] **Step 2: Run** — FAIL. **Step 3: Implement.** **Step 4: Run** — PASS.
- [ ] **Step 5: Commit** `feat(deploy): rotate the visitor hashing salt`

---

### Task 4: Sonde (`healthProbe.js`)

**Files:**
- Create: `extensions/deploy/backend/healthProbe.js`
- Test: `extensions/deploy/backend/tests/healthProbe.test.js`

**Interfaces:**
- Produces:
  - `PROBE_HEADER = 'x-aegis-deploy-probe'`
  - `probe({ port: number, secure: boolean, secret: string, timeoutMs = 5000 }) -> Promise<{ ok: boolean, status: number|null, ms: number }>`: `GET /` sur `127.0.0.1:port`, `https` avec `rejectUnauthorized: false` si `secure`, en-tête `PROBE_HEADER: secret`, corps consommé et jeté. `ok = status < 500`. Erreur ou délai: `{ ok: false, status: null }`. Ne rejette jamais.

- [ ] **Step 1: Write the failing tests** with local `http.createServer` on port 0: 200 → ok; 302 → ok; 503 → not ok; server that never answers with `timeoutMs: 200` → not ok, `ms >= 200`; closed port → not ok; server asserts it received the header with the secret.
- [ ] **Step 2: Run** — FAIL. **Step 3: Implement.** **Step 4: Run** — PASS.
- [ ] **Step 5: Commit** `feat(deploy): probe a site's own listener`

---

### Task 5: Résumé et verdict (`usageSummary.js`)

**Files:**
- Create: `extensions/deploy/backend/usageSummary.js`
- Test: `extensions/deploy/backend/tests/usageSummary.test.js`

**Interfaces:**
- Consumes: `DayRecord[]` (Task 2 `readDays(..., today, 30)`), `addDays`.
- Produces: `summarize(days: DayRecord[], today: string, deployedAt: string|null, hasGoal: boolean) -> Usage` où
  `Usage = { visitors7, visitorsPrev7, trendPct: number|null, trend: 'up'|'down'|'flat'|null, returningPct: number|null, goalVisits7: number|null, availability7: number|null, visitors30, bouncePct30: number|null, goalVisits30: number|null, availability30: number|null, diskMb: number|null, verdict: 'new'|'unused'|'declining'|'active' }`.
  - Les champs `*30` suivent les mêmes règles sur `today-29 .. today` (`bouncePct30` = `bounces / visits`, `null` si 0 visite). `diskMb` = celui du jour le plus récent qui en a un.
  - `visitors7` = somme des `visitors` des jours `today-6 .. today`; `visitorsPrev7` = `today-13 .. today-7`. `shortcut: somme des uniques par jour, pas des uniques de la semaine; garder les empreintes de 7 jours si le chiffre doit être exact.`
  - `trendPct` = `null` si `visitorsPrev7 === 0`, sinon arrondi entier de `(v7 - prev) / prev * 100`. `trend` selon les seuils de Global Constraints, `null` si `trendPct` null.
  - `returningPct` = `returningVisitors / visitors` sur 7 j, arrondi entier, `null` si 0 visiteur.
  - `goalVisits7` = `null` si `!hasGoal`.
  - `availability7` = `ok / (ok + fail) * 100` sur 7 j à une décimale, `null` si aucune sonde.
  - `verdict`: `new` si moins de 7 fichiers jour distincts; sinon règles de Global Constraints (`deployedAt` absent compte comme « publié depuis > 30 jours » = faux).

- [ ] **Step 1: Write the failing tests**, one per rule: 3 days → `new`; 30 empty days and `deployedAt` 40 days ago → `unused`; same with `deployedAt` 10 days ago → `active`; prev 20, now 9 → `declining`, `trend 'down'`, `trendPct -55`; prev 8, now 0 → not `declining` (< 10); prev 100, now 104 → `flat`; prev 0 → `trendPct null`; `hasGoal false` → `goalVisits7 null`; 999 ok / 1 fail → `availability7 99.9`; 10 visits / 4 bounces over 30 days → `bouncePct30 40`; `diskMb` taken from the latest day that has one.
- [ ] **Step 2: Run** — FAIL. **Step 3: Implement.** **Step 4: Run** — PASS.
- [ ] **Step 5: Commit** `feat(deploy): summarize usage and judge a site's usefulness`

---

### Task 6: Service, accroche et horloge (`usageService.js`, `siteServer.js`, `previews.js`)

**Files:**
- Create: `extensions/deploy/backend/usageService.js`
- Modify: `extensions/deploy/backend/siteServer.js:654-660` (`handle`)
- Modify: `extensions/deploy/backend/previews.js:91` (`remove`)
- Test: `extensions/deploy/backend/tests/usageService.test.js`

**Interfaces:**
- Consumes: Tasks 1-5; `projectStore.tenantsWithProjects`, `listProjects`; `runs.listForProject(slug, id)` (statut `pending`/`running`); `runtime.isDraining(slug, id)`.
- Produces:
  - `probeSecret() -> string` (32 octets hex tirés au chargement du module)
  - `observe(ctx, req, res) -> void`: ignore si `ctx.project` est une prévisualisation ou non publié (le service tient l'ensemble des projets mesurés, rafraîchi au tick); sinon branche `res.on('finish')` qui appelle `recordRequest` avec `isPageView(req.method, res.statusCode, res.getHeader('content-type'))`, `matchesGoal(goal, req.method, req.url, res.statusCode)`, `isBot(req.headers['user-agent'])` (bot: seul `errors5xx` compte), IP `req.socket.remoteAddress`.
  - `tick({ pathsFor, tenantsRoot, portOf: (project) => number, securePort: (project) => boolean, now = Date.now() }) -> Promise<void>`: pour chaque projet mesuré: rollover de jour (écrit le jour fini, ajoute `today` à `seen`, purge, `diskMb` du nouveau jour), sonde sauf build/drain, `closeIdle`, `writeDay`, recalcul `summarize` dans le cache. Une erreur sur un projet est journalisée `[Deploy]` et n'arrête pas les autres.
  - `startUsage(deps) -> void`: `setInterval(() => tick(deps), ms).unref()`, `ms` = `AEGIS_DEPLOY_STATS_MS` ou 60000, `'0'` désactive et journalise `[Deploy] usage stats disabled`; garde `if (timer) return`. Premier `tick` immédiat.
  - `usageFor(slug, id) -> Usage|null`, `healthFor(slug, id) -> { ok: boolean, at: number, ms: number }|null`
  - `drop(slug, id) -> void` (oublie état, cache, santé)
  - L'état d'un projet est chargé au premier besoin: `day = readDay(today) || emptyDay(today)`, `seen = readVisitors(today, 28)`, `state.today` = empreintes de `visitors/<today>.json` si présent. `oldVisitorId` n'est calculé que si `saltsFor().old` existe.

`handle()` devient:

```js
function handle(req, res, ctx) {
    if (req.headers[PROBE_HEADER] === usageService.probeSecret()) return gateThenServe(req, res, ctx);
    touchSite(ctx.slug, ctx.project.id);
    usageService.observe(ctx, req, res);
    return gateThenServe(req, res, ctx);
}
```

(`gateThenServe` = le corps actuel après `touchSite`, extrait tel quel.)

- [ ] **Step 1: Write the failing tests** (`AEGIS_DEPLOY_STATS_MS='0'`, temp `AEGIS_DATA_ROOT`, a static project with `lastSha` written through `projectStore.saveProject`, its listener started with `siteServer.startSiteFor`):
  - two `GET /` with a browser UA, then `tick` → `days/<today>.json` has `pageViews 2, visitors 1, probes.ok 1`.
  - a request carrying the probe header is not counted and does not change `lastTouch`.
  - a preview project (`parentId` set) gets no `stats/` directory.
  - `drop` then `previews.remove`, recreate same name → `usageFor` is `null` and `stats/` absent before the next tick.
  - a truncated `days/<today>.json` at load → `tick` resolves, the day restarts from `emptyDay`.
  - `tick` with `now` on the next day writes the previous day's file and starts a fresh day; the visitor of the previous day counts as returning.
- [ ] **Step 2: Run** `node --test extensions/deploy/backend/tests/usageService.test.js` — FAIL.
- [ ] **Step 3: Implement** `usageService.js`, the `handle()` change, and `usageService.drop(slug, projectId)` in `previews.remove` next to `siteAuth.invalidate`.
- [ ] **Step 4: Run** this file, then the whole suite `npm test` from the repo root — Expected: PASS, no regression.
- [ ] **Step 5: Commit** `feat(deploy): measure published sites and probe their health`

---

### Task 7: Routes (`routes.js`, `projectSettings.js`)

**Files:**
- Modify: `extensions/deploy/backend/routes.js` (boot ~717-728, `projectView` 1144, new GET after 1238, PATCH settings 2147)
- Modify: `extensions/deploy/backend/projectSettings.js` (add `resolveGoal`)
- Test: `extensions/deploy/backend/tests/deployUsageRoutes.test.js` (fake router as in `deployProjectPatch.test.js`)

**Interfaces:**
- Consumes: `usageService.startUsage/usageFor/healthFor`, `usageStore.readDays`, `siteServer.servesSecurely`.
- Produces:
  - Boot: `usageService.startUsage({ pathsFor, tenantsRoot, portOf: (p) => p.port, securePort: siteServer.servesSecurely })` after `certMaintenance.startCertMaintenance`.
  - `projectView` adds `health: usageService.healthFor(slug, p.id)`, `usage: usageService.usageFor(slug, p.id)`, `goal: p.goal || null`.
  - `GET /api/deploy/projects/:id/stats?days=30|90|365` (`requireOptIn`, `projectOr404`): `{ success: true, days: DayRecord[] }`; any other `days` → 400 `bad_days`. Never returns visitor ids.
  - `projectSettings.resolveGoal(value) -> {method, path}|null`: `null`/`''` → `null`; throws on method not in `['GET','POST']`, path not starting with `/`, length > 200, control char (`/[\u0000-\u001f\u007f]/`), `*` anywhere but last. PATCH: `if ('goal' in body)` → `patch.goal`, error 400 `bad_goal`.

- [ ] **Step 1: Write the failing tests:** PATCH `goal: {method:'GET', path:'/merci'}` stored; PATCH without `goal` keeps it; `path: 'merci'`, `'/a*b'`, `'/a\u0007'`, `method: 'PUT'` → 400 `bad_goal`; `goal: null` clears; GET stats `days=30` returns written records without a `visitors` field; `days=7` → 400; list includes `health`, `usage`, `goal`.
- [ ] **Step 2: Run** — FAIL. **Step 3: Implement.** **Step 4: Run** file then `npm test` — PASS.
- [ ] **Step 5: Commit** `feat(deploy): expose site health, usage and the journey goal`

---

### Task 8: Carte projet (`deploy.js`, `deploy.css`)

**Files:**
- Modify: `extensions/deploy/frontend/src/js/deploy.js` (`projectState` 612, `stateLabel`, `AG_KIND` 546, `projectCard` 2042, `OWN_STRINGS.en` 35)
- Modify: `extensions/deploy/frontend/src/css/deploy.css`
- Test: `extensions/deploy/frontend/tests/deploy-card-layout.test.js` (extend), `extensions/deploy/frontend/tests/deploy-card-usage.test.js` (new)

**Interfaces:**
- Consumes: `p.health`, `p.usage`, `p.goal` from Task 7.
- Produces: `projectState(p)` returns `'running'` (inchangé), `'down'` (inchangé), puis `'error'` si `p.health && !p.health.ok`, `'ok'` si `p.health && p.health.ok`, puis `'live'`, `'failed'`, `'idle'` comme aujourd'hui. `AG_KIND.ok = 'live'`, `AG_KIND.error = 'error'`. Libellés `tr('deploy_state_ok','Responding')`, `tr('deploy_state_error','Erroring')`.
- Card line `.dep-card-usage` under « Published », before the actions row: person icon + `visitors7`, zigzag arrow (`icon([...])`, class `is-up` green `--risk-low`, `is-down` red `--risk-critical`, `is-flat` `--zinc-500`) + signed `trendPct %`, `returningPct % returning`, `goalVisits7 journeys` (hidden when `null`), `availability7 % up`. A `null` value prints `-`. Verdict badge `.dep-card-verdict` on the « Published » line: `tr('deploy_perf_verdict_<v>', …)`, hidden for `new`. Arrow `title`: `tr('deploy_perf_trend_tip', '$1 visitors from $2 to $3, $4 the week before')`. Whole line hidden when `p.usage` is `null`.

- [ ] **Step 1: Write the failing browser test** `deploy-card-usage.test.js`: stub `/api/deploy/projects` with one project `{ health:{ok:false}, usage:{visitors7:142, trendPct:18, trend:'up', returningPct:41, goalVisits7:null, availability7:99.9, verdict:'declining'} }` → card shows the error state, `142`, `+18 %`, arrow has class `is-up`, no journeys segment, verdict badge visible; a project with `usage: null` has no `.dep-card-usage`.
- [ ] **Step 2: Extend `deploy-card-layout.test.js`:** at 1280, 768, 390 px the usage line does not overflow the card and the action buttons stay on one line.
- [ ] **Step 3: Run** `AEGIS_TREE=<core> node --test extensions/deploy/frontend/tests/deploy-card-usage.test.js extensions/deploy/frontend/tests/deploy-card-layout.test.js` — FAIL.
- [ ] **Step 4: Implement**, loading `dataviz` and `frontend-design` skills for the arrow and the line.
- [ ] **Step 5: Run** — PASS. **Step 6: Commit** `feat(deploy): health light and usage line on the project card`

---

### Task 9: Réglage du parcours (UI)

**Files:**
- Modify: `extensions/deploy/frontend/src/js/deploy.js` (the project settings form that already sends `PATCH /api/deploy/projects/:id/settings`; locate it by that URL)
- Test: `extensions/deploy/frontend/tests/deploy-goal-setting.test.js`

**Interfaces:**
- Consumes: PATCH `goal` (Task 7).
- Produces: a « Journey end step » field group: `<select>` GET/POST + text input for the path, help text `tr('deploy_perf_goal_help', 'The page or call that means a visitor finished. End with * to match a prefix.')`. Save sends only `{ goal }`; empty path sends `goal: null`. A 400 `bad_goal` shows `tr('deploy_perf_goal_bad', …)` next to the field.

- [ ] **Step 1: Write the failing browser test:** fill `POST` + `/api/commande*`, save → request body is `{"goal":{"method":"POST","path":"/api/commande*"}}`; stubbed 400 `bad_goal` shows the message; empty path sends `{"goal":null}`.
- [ ] **Step 2: Run** — FAIL. **Step 3: Implement.** **Step 4: Run** — PASS.
- [ ] **Step 5: Commit** `feat(deploy): let a project declare its journey end step`

---

### Task 10: Onglet Performance

**Files:**
- Modify: `extensions/deploy/frontend/pages/deploy.html` (nav after Usage, 102-109; section after 761-766)
- Modify: `extensions/deploy/frontend/src/js/deploy.js` (`PANES` 425, `route()` ~492, re-render after `loadProjects` 7511 and 7705)
- Create: `extensions/deploy/frontend/src/js/deploy-performance.js` (keeps `deploy.js` from growing; same IIFE + `window.DeployPerformance = { render }` pattern as `deploy-storage-text.js`)
- Modify: `extensions/deploy/frontend/src/css/deploy.css`
- Test: `extensions/deploy/frontend/tests/deploy-performance.test.js`

**Interfaces:**
- Consumes: `projects` list (with `usage`), `GET .../stats?days=`, `tr`, `icon`, `el`.
- Produces:
  - Pane `performance`, nav `<a class="dep-side-link" href="#performance" data-pane="performance">` with `data-i18n="deploy_nav_performance"` (fallback `Performance`), section `data-pane="performance"` with `#deploy-performance-pane`.
  - `DeployPerformance.render(box, projects, deps: { tr, icon, el, api, readJson })`.
  - Overview table, built from `p.usage` alone (no extra request): rows sorted `unused`, `declining`, `active`, `new`, then by `visitors30` ascending. Columns: project, verdict, `visitors30`, `returningPct`, `bouncePct30`, `goalVisits30`, `availability30`, `diskMb`. Projects with `usage: null` are listed last with `-`.
  - Project view on row click: period buttons 30 / 90 / 365, fetch stats, SVG charts: stacked bars new/returning visitors per day, line bounce %, bars journeys, line availability % with p50/p95 latency, bars 5xx. Days with no record are gaps, not zeros. Empty state when `days` is empty: `tr('deploy_perf_empty', 'No data yet. Figures appear after the first visits.')`.

- [ ] **Step 1: Write the failing browser test:** stubbed list with an `unused` and an `active` project → `unused` row first; click the row → `GET .../stats?days=30` requested, 5 charts rendered as `svg`; switch to 90 → `days=90` requested; empty `days` → empty-state text.
- [ ] **Step 2: Run** — FAIL. **Step 3: Implement** with `dataviz` skill. **Step 4: Run** — PASS.
- [ ] **Step 5: Commit** `feat(deploy): Performance pane with long-term site usage`

---

### Task 11: Traductions core, contrat et journal

**Files:**
- Modify (core, `4.0-Aegis`, branch `feature/deploy-site-usefulness` cut from `main`): `frontend/src/js/translations.js` — FR + EN for every key Task 8-10 added (`grep -o "tr('deploy_\(perf\|state_ok\|state_error\|nav_performance\)[a-z_]*" deploy.js deploy-performance.js`); copy by key, never by index.
- Modify: `extensions/deploy/DEPLOY-CONTRACT.md` (what is measured, retention, the reverse-proxy limit, no memory figure yet), `extensions/deploy/CHANGELOG.md`.

- [ ] **Step 1:** Every key used in the extension has an EN fallback in `OWN_STRINGS.en` and FR + EN in core. Check: the grep list minus the keys present in `translations.js` is empty.
- [ ] **Step 2:** Run core `cd backend && npm test` and the extension `npm test`. Expected: PASS.
- [ ] **Step 3: Commit** both repos: `feat(i18n): Deploy health and performance strings` (core), `docs(deploy): document usage measurement` (extension).

---

## Handover checks no test covers

- Real browser visits on a published site, then the card after one minute.
- A protected site (302) shows « Répond »; a Node site killed by hand shows « En erreur » within a minute.
- Restart of the backend keeps the day's counters (elevated dashboard: an administrator restarts).
- Midnight rollover on a running backend.
