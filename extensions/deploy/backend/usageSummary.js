/**
 * Turns the last 30 day records of a project into what the card and the
 * Performance table show, and judges whether the site still earns its place.
 *
 * Computed, never stored: the thresholds can change without a migration.
 */
'use strict';

const { addDays } = require('./usageStore');

const TREND_FLAT_PCT = 5;
const DECLINE_RATIO = 0.5;
const DECLINE_MIN_PREV = 10;
const UNUSED_DAYS = 30;
const MIN_DAYS = 7;

const sum = (rows, key) => rows.reduce((a, r) => a + (r[key] || 0), 0);
const pct = (n, d) => (d ? Math.round(n / d * 100) : null);

function availability(rows) {
    const ok = rows.reduce((a, r) => a + ((r.probes && r.probes.ok) || 0), 0);
    const fail = rows.reduce((a, r) => a + ((r.probes && r.probes.fail) || 0), 0);
    return ok + fail ? Math.round(ok / (ok + fail) * 1000) / 10 : null;
}

function summarize(days, today, deployedAt, hasGoal) {
    const from = (n) => addDays(today, -(n - 1));
    const last7 = days.filter((d) => d.date >= from(7) && d.date <= today);
    const prev7 = days.filter((d) => d.date >= addDays(today, -13) && d.date <= addDays(today, -7));
    const last30 = days.filter((d) => d.date >= from(30) && d.date <= today);

    // shortcut: sum of daily uniques, not weekly uniques; keep 7 days of fingerprints in memory if the figure must be exact.
    const visitors7 = sum(last7, 'visitors');
    const visitorsPrev7 = sum(prev7, 'visitors');
    const visitors30 = sum(last30, 'visitors');

    const trendPct = visitorsPrev7 ? Math.round((visitors7 - visitorsPrev7) / visitorsPrev7 * 100) : null;
    let trend = null;
    if (trendPct !== null) trend = trendPct >= TREND_FLAT_PCT ? 'up' : trendPct <= -TREND_FLAT_PCT ? 'down' : 'flat';

    const withDisk = days.filter((d) => d.diskMb);
    // Stored as milliseconds by deployService; an ISO string is read too.
    const publishedMs = typeof deployedAt === 'number' ? deployedAt : deployedAt ? Date.parse(deployedAt) : NaN;
    const publishedLongAgo = Number.isFinite(publishedMs) &&
        Date.parse(today + 'T23:59:59Z') - publishedMs > UNUSED_DAYS * 86400e3;

    let verdict;
    if (new Set(days.map((d) => d.date)).size < MIN_DAYS) verdict = 'new';
    else if (visitors30 === 0 && publishedLongAgo) verdict = 'unused';
    else if (visitorsPrev7 >= DECLINE_MIN_PREV && visitors7 < visitorsPrev7 * DECLINE_RATIO) verdict = 'declining';
    else verdict = 'active';

    return {
        visitors7,
        visitorsPrev7,
        trendPct,
        trend,
        returningPct: pct(sum(last7, 'returningVisitors'), visitors7),
        goalVisits7: hasGoal ? sum(last7, 'goalVisits') : null,
        availability7: availability(last7),
        visitors30,
        bouncePct30: pct(sum(last30, 'bounces'), sum(last30, 'visits')),
        goalVisits30: hasGoal ? sum(last30, 'goalVisits') : null,
        availability30: availability(last30),
        diskMb: withDisk.length ? withDisk[withDisk.length - 1].diskMb : null,
        verdict
    };
}

module.exports = { summarize };
