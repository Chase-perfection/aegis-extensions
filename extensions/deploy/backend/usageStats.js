/**
 * The in-memory tally behind a site's usage figures.
 *
 * Pure: no clock, no disk, no request object. `usageService.js` feeds it what
 * `siteServer.handle()` saw and writes the day record out on its own tick, so
 * nothing here runs slower than a Map lookup on the request path.
 *
 * A visit is a run of page views from one visitor with no gap longer than
 * thirty minutes. A visit that opened yesterday keeps its record: the bounce it
 * was counted as is taken back from the day it started, not from today.
 */
'use strict';

const VISIT_GAP_MS = 30 * 60 * 1000;
// Distinct visitors tracked per project and day; see recordRequest.
const MAX_TRACKED = 50000;
const LATENCY_EDGES = [50, 100, 200, 500, 1000, 2000, 5000];

const BOT_RE = /bot|crawl|spider|slurp|curl|wget|python-requests|headless|monitor/i;

function emptyDay(date) {
    return {
        date,
        pageViews: 0, visitors: 0, newVisitors: 0, returningVisitors: 0,
        visits: 0, bounces: 0, goalVisits: 0, errors5xx: 0,
        probes: { ok: 0, fail: 0 },
        latencyMs: { p50: 0, p95: 0, buckets: new Array(LATENCY_EDGES.length + 1).fill(0) },
        diskMb: 0
    };
}

function newState(date, seen) {
    return { day: emptyDay(date), today: new Set(), open: new Map(), seen: seen || new Set() };
}

function isBot(ua) {
    return !ua || BOT_RE.test(ua);
}

/**
 * `navigation` is whether the browser asked for a page (siteServer's
 * `wantsPage`): a single-page fallback answers /favicon.ico or a missing script
 * with index.html, 200 and HTML, and that is not somebody reading a page.
 */
function isPageView(method, status, contentType, navigation) {
    return navigation === true && method === 'GET' && status === 200 && /^text\/html\b/i.test(contentType || '');
}

function matchesGoal(goal, method, url, status) {
    if (!goal || goal.method !== method) return false;
    if (status >= (method === 'POST' ? 400 : 300)) return false;
    const pathOnly = String(url || '').split('?')[0];
    return goal.path.endsWith('*')
        ? pathOnly.startsWith(goal.path.slice(0, -1))
        : pathOnly === goal.path;
}

function recordRequest(state, { visitorId, oldVisitorId, page, goalHit, status, now }) {
    const day = state.day;
    if (status >= 500) day.errors5xx++;
    if (!page && !goalHit) return;
    // A flood of invented user agents must not grow memory and the minute's
    // visitors file without bound: past the cap the page still counts, the
    // visitor is not tracked.
    if (!state.today.has(visitorId) && state.today.size >= MAX_TRACKED) {
        if (page) day.pageViews++;
        return;
    }
    if (page) {
        day.pageViews++;
        if (!state.today.has(visitorId)) {
            state.today.add(visitorId);
            day.visitors++;
            const back = state.seen.has(visitorId) || (!!oldVisitorId && state.seen.has(oldVisitorId));
            if (back) day.returningVisitors++; else day.newVisitors++;
        }
    }
    let v = state.open.get(visitorId);
    if (!v || now - v.last > VISIT_GAP_MS) {
        v = { last: now, pages: 0, goal: false, day };
        state.open.set(visitorId, v);
        day.visits++;
    }
    if (page) {
        v.pages++;
        if (v.pages === 1) v.day.bounces++;
        else if (v.pages === 2) v.day.bounces--;
    }
    if (goalHit && !v.goal) {
        v.goal = true;
        v.day.goalVisits++;
    }
    v.last = now;
}

function percentileEdge(buckets, fraction) {
    const total = buckets.reduce((a, b) => a + b, 0);
    if (!total) return 0;
    const rank = Math.ceil(total * fraction);
    let seen = 0;
    for (let i = 0; i < buckets.length; i++) {
        seen += buckets[i];
        if (seen >= rank) return LATENCY_EDGES[Math.min(i, LATENCY_EDGES.length - 1)];
    }
    return LATENCY_EDGES[LATENCY_EDGES.length - 1];
}

function recordProbe(state, { ok, ms }) {
    const lat = state.day.latencyMs;
    if (!ok) { state.day.probes.fail++; return; }
    state.day.probes.ok++;
    let i = LATENCY_EDGES.findIndex((edge) => ms <= edge);
    if (i === -1) i = LATENCY_EDGES.length;
    lat.buckets[i]++;
    lat.p50 = percentileEdge(lat.buckets, 0.5);
    lat.p95 = percentileEdge(lat.buckets, 0.95);
}

function closeIdle(state, now) {
    for (const [id, v] of state.open) if (now - v.last > VISIT_GAP_MS) state.open.delete(id);
}

module.exports = {
    VISIT_GAP_MS, LATENCY_EDGES, MAX_TRACKED,
    emptyDay, newState, isBot, isPageView, matchesGoal, recordRequest, recordProbe, closeIdle
};
