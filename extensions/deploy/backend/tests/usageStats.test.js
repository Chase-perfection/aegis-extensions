/**
 * The in-memory tally behind a site's usage figures: what counts as a page
 * view, a visit, a bounce, a finished journey and a returning visitor.
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const {
    isPageView, isBot, matchesGoal, newState, recordRequest, recordProbe, closeIdle, VISIT_GAP_MS, MAX_TRACKED
} = require('../usageStats');

const page = (visitorId, now, extra) =>
    Object.assign({ visitorId, page: true, goalHit: false, status: 200, now }, extra);

test('assets are not page views', () => {
    assert.equal(isPageView('GET', 200, 'text/html; charset=utf-8', true), true);
    assert.equal(isPageView('GET', 200, 'text/css', true), false);
    assert.equal(isPageView('GET', 304, 'text/html', true), false);
    assert.equal(isPageView('POST', 200, 'text/html', true), false);
    assert.equal(isPageView('GET', 200, undefined, true), false);
});

test('HTML the browser did not ask for as a page is not a page view', () => {
    // A single-page fallback answers /favicon.ico or a missing script with
    // index.html: 200 and text/html, but the browser asked for an image.
    assert.equal(isPageView('GET', 200, 'text/html', false), false);
});

test('past MAX_TRACKED visitors a day, page views still count but no fingerprint is kept', () => {
    const state = newState('2026-12-15');
    for (let i = 0; i < MAX_TRACKED; i++) state.today.add('v' + i);
    recordRequest(state, page('flood', 1000));
    assert.equal(state.today.has('flood'), false);
    assert.equal(state.open.has('flood'), false);
    assert.equal(state.day.pageViews, 1);
});

test('bots', () => {
    for (const ua of ['', undefined, 'Googlebot/2.1', 'curl/8.4', 'python-requests/2.31',
        'HeadlessChrome/120', 'UptimeMonitor', 'Wget/1.21', 'Yahoo! Slurp', 'Baiduspider', 'AhrefsCrawler'])
        assert.equal(isBot(ua), true, String(ua));
    assert.equal(isBot('Mozilla/5.0 (Windows NT 10.0) Firefox/133.0'), false);
});

test('goal matches path exactly, by prefix with *, ignores query', () => {
    const g = { method: 'GET', path: '/merci' };
    assert.equal(matchesGoal(g, 'GET', '/merci?ref=mail', 200), true);
    assert.equal(matchesGoal(g, 'GET', '/merci/x', 200), false);
    assert.equal(matchesGoal(g, 'POST', '/merci', 200), false);
    assert.equal(matchesGoal(g, 'GET', '/merci', 404), false);
    assert.equal(matchesGoal({ method: 'POST', path: '/api/commande*' }, 'POST', '/api/commande/42', 201), true);
    assert.equal(matchesGoal({ method: 'POST', path: '/api/commande*' }, 'POST', '/api/commande', 500), false);
    assert.equal(matchesGoal(null, 'GET', '/merci', 200), false);
});

test('one visit, two pages: no bounce', () => {
    const s = newState('2026-12-15', new Set());
    recordRequest(s, page('a', 0));
    recordRequest(s, page('a', 60e3));
    assert.deepEqual([s.day.visits, s.day.bounces, s.day.pageViews, s.day.visitors], [1, 0, 2, 1]);
});

test('a page plus its assets is one page view', () => {
    const s = newState('2026-12-15', new Set());
    recordRequest(s, page('a', 0));
    for (let i = 0; i < 40; i++) recordRequest(s, { visitorId: 'a', page: false, goalHit: false, status: 200, now: i });
    assert.deepEqual([s.day.pageViews, s.day.visits, s.day.bounces], [1, 1, 1]);
});

test('a 31 min gap opens a second visit', () => {
    const s = newState('2026-12-15', new Set());
    recordRequest(s, page('a', 0));
    recordRequest(s, page('a', 31 * 60e3));
    assert.deepEqual([s.day.visits, s.day.bounces, s.day.visitors], [2, 2, 1]);
});

test('goal counted once per visit', () => {
    const s = newState('2026-12-15', new Set());
    for (const t of [0, 1e3]) recordRequest(s, page('a', t, { goalHit: true }));
    assert.equal(s.day.goalVisits, 1);
});

test('a POST goal with no page view still counts, without a bounce', () => {
    const s = newState('2026-12-15', new Set());
    recordRequest(s, { visitorId: 'a', page: false, goalHit: true, status: 201, now: 0 });
    assert.deepEqual([s.day.goalVisits, s.day.visits, s.day.bounces, s.day.visitors], [1, 1, 0, 0]);
});

test('returning: seen under current salt or old salt', () => {
    const s = newState('2026-12-15', new Set(['a', 'old-b']));
    recordRequest(s, page('a', 0));
    recordRequest(s, page('b', 0, { oldVisitorId: 'old-b' }));
    recordRequest(s, page('c', 0));
    assert.deepEqual([s.day.returningVisitors, s.day.newVisitors], [2, 1]);
});

test('5xx counted, asset not counted as visitor', () => {
    const s = newState('2026-12-15', new Set());
    recordRequest(s, { visitorId: 'a', page: false, goalHit: false, status: 502, now: 0 });
    assert.deepEqual([s.day.errors5xx, s.day.visitors], [1, 0]);
});

test('a visit crossing midnight continues on the new day without a second visit', () => {
    const s = newState('2026-12-15', new Set());
    recordRequest(s, page('a', 0));
    const next = newState('2026-12-16', new Set(['a']));
    next.open = s.open;
    recordRequest(next, page('a', 20 * 60e3));
    assert.deepEqual([next.day.visits, next.day.bounces, next.day.pageViews], [0, 0, 1]);
    assert.equal(s.day.bounces, 0);
});

test('closeIdle drops visits older than the gap', () => {
    const s = newState('2026-12-15', new Set());
    recordRequest(s, page('a', 0));
    recordRequest(s, page('b', VISIT_GAP_MS));
    closeIdle(s, VISIT_GAP_MS + 1);
    assert.deepEqual([...s.open.keys()], ['b']);
});

test('probe latency buckets and p50/p95', () => {
    const s = newState('2026-12-15', new Set());
    for (let i = 0; i < 19; i++) recordProbe(s, { ok: true, ms: 40 });
    recordProbe(s, { ok: true, ms: 1500 });
    recordProbe(s, { ok: false, ms: 5000 });
    assert.deepEqual(s.day.probes, { ok: 20, fail: 1 });
    assert.equal(s.day.latencyMs.p50, 50);
    assert.equal(s.day.latencyMs.p95, 50);
    recordProbe(s, { ok: true, ms: 9000 });
    recordProbe(s, { ok: true, ms: 9000 });
    assert.equal(s.day.latencyMs.p95, 5000);
});
