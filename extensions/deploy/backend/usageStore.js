/**
 * Usage day files, one pair per project and per day:
 *
 *   sites/<id>/stats/days/<YYYY-MM-DD>.json      counters, kept 396 days
 *   sites/<id>/stats/visitors/<YYYY-MM-DD>.json  fingerprints, kept 35 days
 *
 * Under the project folder on purpose: `deleteProject` removes that folder, and
 * a project id is reused by the next project of the same name, which must not
 * inherit anyone's history.
 *
 * Files, not SQL, for the reason `runStore.js` gives: an extension cannot load
 * `sqlite3`. Nothing here throws on a missing or half-written file; a reader
 * gets null or nothing, and the tick goes on.
 */
'use strict';

const fs = require('fs');
const path = require('path');
const projectStore = require('./projectStore');

const DAYS_KEPT = 396;
const VISITORS_KEPT = 35;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function addDays(date, n) {
    const d = new Date(date + 'T00:00:00Z');
    d.setUTCDate(d.getUTCDate() + n);
    return d.toISOString().slice(0, 10);
}

function statsDir(tenantPaths, projectId) {
    return path.join(projectStore.projectDir(tenantPaths, projectId), 'stats');
}

function fileOf(tenantPaths, projectId, kind, date) {
    return path.join(statsDir(tenantPaths, projectId), kind, date + '.json');
}

function writeAtomic(file, value) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(value), 'utf8');
    fs.renameSync(tmp, file);
}

function readJson(file) {
    try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
}

function writeDay(tenantPaths, projectId, day, visitorIds) {
    writeAtomic(fileOf(tenantPaths, projectId, 'days', day.date), day);
    writeAtomic(fileOf(tenantPaths, projectId, 'visitors', day.date), visitorIds);
}

function readDay(tenantPaths, projectId, date) {
    const day = readJson(fileOf(tenantPaths, projectId, 'days', date));
    return day && day.date === date ? day : null;
}

function readDays(tenantPaths, projectId, endDate, count) {
    const out = [];
    for (let i = count - 1; i >= 0; i--) {
        const day = readDay(tenantPaths, projectId, addDays(endDate, -i));
        if (day) out.push(day);
    }
    return out;
}

function readVisitors(tenantPaths, projectId, endDate, count) {
    const seen = new Set();
    for (let i = 1; i <= count; i++) {
        const ids = readJson(fileOf(tenantPaths, projectId, 'visitors', addDays(endDate, -i)));
        if (Array.isArray(ids)) for (const id of ids) seen.add(id);
    }
    return seen;
}

function purgeKind(dir, oldestKept) {
    let names;
    try { names = fs.readdirSync(dir); } catch { return; }
    for (const name of names) {
        const date = name.slice(0, 10);
        if (DATE_RE.test(date) && date < oldestKept) fs.rmSync(path.join(dir, name), { force: true });
    }
}

function purge(tenantPaths, projectId, today) {
    const dir = statsDir(tenantPaths, projectId);
    purgeKind(path.join(dir, 'days'), addDays(today, -DAYS_KEPT));
    purgeKind(path.join(dir, 'visitors'), addDays(today, -VISITORS_KEPT));
}

function sizeOf(target, skip) {
    let st;
    try { st = fs.lstatSync(target); } catch { return 0; }
    if (target === skip) return 0;
    if (!st.isDirectory()) return st.size;
    let total = 0;
    for (const name of fs.readdirSync(target)) total += sizeOf(path.join(target, name), skip);
    return total;
}

function diskMb(tenantPaths, projectId) {
    const bytes = sizeOf(projectStore.projectDir(tenantPaths, projectId), statsDir(tenantPaths, projectId));
    return Math.round(bytes / (1024 * 1024) * 10) / 10;
}

module.exports = { addDays, statsDir, writeDay, readDay, readDays, readVisitors, purge, diskMb };
