/**
 * Measures the published sites: what `siteServer.handle()` saw, the health
 * probe, and the summary the project list shows.
 *
 * The request path only touches memory (`observe`). Everything that reads or
 * writes a file runs on the tick, once a minute: rollover at midnight, probe,
 * day file, purge, summary. Only production projects that published something
 * are measured; previews recycle their ports and expire.
 *
 * Dependencies that would make a require cycle (`runtime`, `runs`, the listener
 * port and TLS of a project) come in through `deps`, the way
 * `certMaintenance` receives `restartSite`.
 */
'use strict';

const crypto = require('crypto');
const projectStore = require('./projectStore');
const store = require('./usageStore');
const { saltsFor, visitorId } = require('./usageSalt');
const { probe } = require('./healthProbe');
const { summarize } = require('./usageSummary');
const stats = require('./usageStats');

const DEFAULT_TICK_MS = 60 * 1000;
const RETURN_WINDOW_DAYS = 28;

const SECRET = crypto.randomBytes(32).toString('hex');
const entries = new Map();   // `slug/id` -> { tenantPaths, goal, state, prev }
const usage = new Map();
const health = new Map();
let timer = null;

const keyOf = (slug, id) => `${slug}/${id}`;

/** Local calendar date: a day file is a day as the operator lives it. */
function dateOf(now) {
    const d = new Date(now);
    const pad = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function probeSecret() {
    return SECRET;
}

function observe(ctx, req, res, navigation) {
    const e = entries.get(keyOf(ctx.slug, ctx.project.id));
    if (!e) return;
    // Read now: once the connection is gone the socket no longer knows it, and
    // the same person would hash as somebody else.
    const ip = req.socket && req.socket.remoteAddress;
    // Headers handed straight to `writeHead`, which is how siteServer answers,
    // never show in `getHeader`: the type is read on the way through.
    let contentType;
    const writeHead = res.writeHead;
    res.writeHead = function (status, ...rest) {
        const headers = rest.find((a) => a && typeof a === 'object' && !Array.isArray(a));
        if (headers) {
            const k = Object.keys(headers).find((name) => name.toLowerCase() === 'content-type');
            if (k) contentType = String(headers[k]);
        }
        return writeHead.call(this, status, ...rest);
    };
    // Counted once, when the answer ends. A static file is streamed: the
    // client has every byte it was announced before the stream reads the end
    // of the file, and one that does not keep the connection hangs up then, so
    // `close` comes and `finish` never does. An answer that never sent its
    // headers counts for nothing.
    let counted = false;
    const count = () => {
        if (counted) return;
        counted = true;
        if (!res.headersSent) return;
        try {
            const ua = req.headers['user-agent'];
            const bot = stats.isBot(ua);
            const type = contentType || res.getHeader('content-type');
            const page = !bot && stats.isPageView(req.method, res.statusCode, type, navigation);
            const goalHit = !bot && stats.matchesGoal(e.goal, req.method, req.url, res.statusCode);
            let id = null;
            let oldId = null;
            if (page || goalHit) {
                const salts = saltsFor(e.tenantPaths, Date.now());
                id = visitorId(salts.current, ip, ua);
                if (salts.old) oldId = visitorId(salts.old, ip, ua);
            }
            stats.recordRequest(e.state, {
                visitorId: id, oldVisitorId: oldId, page, goalHit, status: res.statusCode, now: Date.now()
            });
        } catch (err) {
            console.error(`[Deploy] ${ctx.slug}/${ctx.project.id}: usage count failed: ${err.message}`);
        }
    };
    res.once('finish', count);
    res.once('close', count);
}

function load(tenantPaths, id, today) {
    const state = stats.newState(today, store.readVisitors(tenantPaths, id, today, RETURN_WINDOW_DAYS));
    const day = store.readDay(tenantPaths, id, today);
    if (day) state.day = Object.assign(stats.emptyDay(today), day);
    else state.day.diskMb = store.diskMb(tenantPaths, id);
    for (const v of store.readVisitors(tenantPaths, id, store.addDays(today, 1), 1)) state.today.add(v);
    return state;
}

function rollover(e, id, today) {
    const old = e.state;
    store.writeDay(e.tenantPaths, id, old.day, [...old.today]);
    store.purge(e.tenantPaths, id, today);
    const next = stats.newState(today, store.readVisitors(e.tenantPaths, id, today, RETURN_WINDOW_DAYS));
    next.open = old.open;
    next.day.diskMb = store.diskMb(e.tenantPaths, id);
    e.prev = old;
    e.state = next;
}

async function tickProject(deps, slug, tenantPaths, p, now, today) {
    const key = keyOf(slug, p.id);
    let e = entries.get(key);
    if (!e) {
        e = { tenantPaths, goal: null, state: load(tenantPaths, p.id, today), prev: null };
        entries.set(key, e);
    }
    e.tenantPaths = tenantPaths;
    e.goal = p.goal || null;
    if (e.state.day.date < today) rollover(e, p.id, today);

    if (p.port && !deps.isBusy(slug, p.id)) {
        const r = await probe({ port: deps.portOf(p), secure: !!deps.securePort(p), secret: SECRET });
        // Removed while the probe was out: writing now would make its stats
        // folder again, and a project recreated under the id would inherit it.
        if (entries.get(key) !== e) return;
        stats.recordProbe(e.state, r);
        health.set(key, { ok: r.ok, at: now, ms: r.ms });
    }

    stats.closeIdle(e.state, now);
    store.writeDay(tenantPaths, p.id, e.state.day, [...e.state.today]);
    if (e.prev) {
        // A visit that began yesterday may still take back yesterday's bounce.
        store.writeDay(tenantPaths, p.id, e.prev.day, [...e.prev.today]);
        const prevDay = e.prev.day;
        if (![...e.state.open.values()].some((v) => v.day === prevDay)) e.prev = null;
    }
    usage.set(key, summarize(store.readDays(tenantPaths, p.id, today, 30), today, p.deployedAt || null, !!p.goal));
}

async function tick(deps, now = Date.now()) {
    const today = dateOf(now);
    const measured = new Set();
    const jobs = [];
    for (const { slug, tenantPaths } of projectStore.tenantsWithProjects(deps.tenantsRoot(), deps.pathsFor)) {
        try { saltsFor(tenantPaths, now); } catch (err) {
            console.error(`[Deploy] ${slug}: usage salt failed: ${err.message}`);
            continue;
        }
        for (const p of projectStore.listProjects(tenantPaths)) {
            if (p.parentId || !p.lastSha) continue;
            measured.add(keyOf(slug, p.id));
            jobs.push(tickProject(deps, slug, tenantPaths, p, now, today).catch((err) => {
                console.error(`[Deploy] ${slug}/${p.id}: usage tick failed: ${err.message}`);
            }));
        }
    }
    await Promise.all(jobs);
    for (const key of [...entries.keys()]) {
        if (!measured.has(key)) { entries.delete(key); usage.delete(key); health.delete(key); }
    }
}

function startUsage(deps) {
    if (timer) return;
    const raw = process.env.AEGIS_DEPLOY_STATS_MS;
    const ms = raw === undefined || raw === '' ? DEFAULT_TICK_MS : Number(raw);
    if (!ms) {
        console.log('[Deploy] usage stats disabled');
        return;
    }
    const run = () => tick(deps).catch((err) => console.error(`[Deploy] usage tick failed: ${err.message}`));
    timer = setInterval(run, ms);
    timer.unref();
    run();
}

function usageFor(slug, id) {
    return usage.get(keyOf(slug, id)) || null;
}

function healthFor(slug, id) {
    return health.get(keyOf(slug, id)) || null;
}

function drop(slug, id) {
    const key = keyOf(slug, id);
    entries.delete(key);
    usage.delete(key);
    health.delete(key);
}

module.exports = { dateOf, probeSecret, observe, tick, startUsage, usageFor, healthFor, drop };
