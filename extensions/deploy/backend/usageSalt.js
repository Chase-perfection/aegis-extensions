/**
 * The per-tenant secret that turns an address and a user agent into a visitor
 * fingerprint, so no address or user agent is ever written down.
 *
 * It changes every 35 days. The previous one is kept 28 more days: a visitor
 * first seen under the new salt is hashed with the old one too, and found in
 * last month's fingerprints, so the returning rate does not drop to zero on the
 * day of the rotation. After that the old salt is deleted and nothing on disk
 * links a fingerprint to anyone.
 *
 * Stored in `<deploy>/stats-salt.json`, never shown or exported.
 */
'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const projectStore = require('./projectStore');

const DAY = 24 * 3600 * 1000;
const ROTATE_MS = 35 * DAY;
const OLD_KEEP_MS = 28 * DAY;

const cache = new Map();

function fileFor(tenantPaths) {
    return path.join(projectStore.deployRoot(tenantPaths), 'stats-salt.json');
}

function load(file) {
    try {
        const r = JSON.parse(fs.readFileSync(file, 'utf8'));
        if (typeof r.current === 'string' && r.current.length === 64 && Number.isFinite(r.since)) return r;
    } catch { /* missing or unreadable: a fresh salt is made */ }
    return null;
}

function save(file, record) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(record), 'utf8');
    fs.renameSync(tmp, file);
}

function saltsFor(tenantPaths, now) {
    const file = fileFor(tenantPaths);
    let r = cache.get(file) || load(file);
    let changed = false;
    if (!r) {
        r = { current: crypto.randomBytes(32).toString('hex'), since: now, old: null, oldSince: null };
        changed = true;
    }
    if (now - r.since >= ROTATE_MS) {
        r = { current: crypto.randomBytes(32).toString('hex'), since: now, old: r.current, oldSince: now };
        changed = true;
    }
    if (r.old && now - r.oldSince >= OLD_KEEP_MS) {
        r = Object.assign({}, r, { old: null, oldSince: null });
        changed = true;
    }
    if (changed) save(file, r);
    cache.set(file, r);
    return {
        current: Buffer.from(r.current, 'hex'),
        old: r.old ? Buffer.from(r.old, 'hex') : null
    };
}

function visitorId(salt, ip, ua) {
    return crypto.createHash('sha256')
        .update(salt).update(String(ip || '')).update('\n').update(String(ua || ''))
        .digest('hex').slice(0, 32);
}

module.exports = { saltsFor, visitorId, _reset: () => cache.clear() };
