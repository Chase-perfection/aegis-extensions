/**
 * Program access tokens of a protected site.
 *
 * A protected site lets a request through with a browser session obtained from
 * the login form. A program has no clean way to get one, so a tenant
 * administrator can issue a token instead: a random secret, bound to one
 * project and to the path prefixes it may reach. `siteAuth.gate` checks it on
 * every request that carries `Authorization: Bearer <token>`.
 *
 * What this file holds, and why:
 *
 * - The secret is shown once, in the answer to `create`, and stored only as a
 *   SHA-256 verifier. 32 random bytes need no slow hash: there is nothing to
 *   guess that a dictionary would help with.
 * - Records live beside the project (`sites/<id>/site-access-tokens.json`),
 *   which is tenant-scoped by `projectStore.projectDir`. They are read on every
 *   request, so a revocation or an expiry applies to the next one. No cache.
 * - A prefix is matched on a path boundary: `/api/agent` covers `/api/agent`
 *   and `/api/agent/x`, never `/api/agents`. A request path that a server could
 *   read two ways (dot segments, `//`, a backslash, an encoded `.`, `/` or `\`)
 *   matches nothing, rather than being normalised into something that does.
 * - The guard's own prefix (`/__aegis`) can never be granted, so a token cannot
 *   reach the login form or open a browser session.
 */

'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const projectStore = require('./projectStore');

const TOKEN_RE = /^aeg_[A-Za-z0-9_-]{43}$/;
const ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const PREFIX_RE = /^\/(?:[A-Za-z0-9._~-]+\/)*[A-Za-z0-9._~-]+\/?$/;
const RESERVED_RE = /^\/__aegis(?:\/|$)/i;
const AMBIGUOUS_RE = /\/\/|\\|%2e|%2f|%5c|(?:^|\/)\.{1,2}(?:\/|$)/i;
const MAX_TOKENS = 100;
const MAX_PREFIXES = 20;
const NAME_MAX = 80;
/** The last-use stamp is written at most this often per token: an agent polls all day. */
const TOUCH_MS = 60 * 1000;

function fileFor(tenantPaths, projectId) {
    return path.join(projectStore.projectDir(tenantPaths, projectId), 'site-access-tokens.json');
}

/** Throws on a file that is there and cannot be read: writing over it would lose every token. */
function read(tenantPaths, projectId) {
    let text;
    try {
        text = fs.readFileSync(fileFor(tenantPaths, projectId), 'utf8');
    } catch (e) {
        if (e.code === 'ENOENT') return [];
        throw e;
    }
    const rows = JSON.parse(text);
    if (!Array.isArray(rows)) throw new Error('not a token list');
    return rows.filter((row) => row && typeof row === 'object');
}

function write(tenantPaths, projectId, rows) {
    const file = fileFor(tenantPaths, projectId);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(rows, null, 2), { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmp, file);
}

function validPrefix(value) {
    return typeof value === 'string' && value.length <= 160 && PREFIX_RE.test(value)
        && !AMBIGUOUS_RE.test(value) && !RESERVED_RE.test(value);
}

function normalizePrefixes(value) {
    if (!Array.isArray(value) || value.length < 1 || value.length > MAX_PREFIXES) return null;
    const result = [...new Set(value)];
    return result.length === value.length && result.every(validPrefix) ? result : null;
}

function matchesPrefix(pathname, prefix) {
    if (typeof pathname !== 'string' || !pathname.startsWith('/') || AMBIGUOUS_RE.test(pathname)) return false;
    if (RESERVED_RE.test(pathname)) return false;
    const base = prefix.endsWith('/') ? prefix.slice(0, -1) : prefix;
    return pathname === base || pathname.startsWith(`${base}/`);
}

function verifier(secret) { return crypto.createHash('sha256').update(secret, 'utf8').digest('hex'); }

function cleanName(name) {
    const value = typeof name === 'string' ? name.trim() : '';
    // Printable, no control character: it travels in a header and a log line.
    return value && value.length <= NAME_MAX && !/[\u0000-\u001f\u007f]/.test(value) ? value : null;
}

/** The record without its verifier: the only shape a route ever returns. */
function publicView({ id, name, prefixes, createdAt, createdBy, expiresAt, revokedAt, lastUsedAt, lastUsedAddress }) {
    return { id, name, prefixes, createdAt, createdBy: createdBy || null, expiresAt, revokedAt, lastUsedAt, lastUsedAddress };
}

/**
 * Creates a token. Returns `{ error }` on bad input, otherwise the public record
 * plus `secret`, the only time the value exists outside the caller's hands.
 */
function create(tenantPaths, projectId, { name, prefixes, expiresAt } = {}, createdBy) {
    const label = cleanName(name);
    if (!label) return { error: 'bad_token_name' };
    const allowed = normalizePrefixes(prefixes);
    if (!allowed) return { error: 'bad_token_prefixes' };
    let expiry = null;
    if (expiresAt !== undefined && expiresAt !== null && expiresAt !== '') {
        const date = Date.parse(expiresAt);
        if (typeof expiresAt !== 'string' || !Number.isFinite(date) || date <= Date.now()) return { error: 'bad_token_expiry' };
        expiry = new Date(date).toISOString();
    }
    const rows = read(tenantPaths, projectId);
    if (rows.filter((row) => !row.revokedAt).length >= MAX_TOKENS) return { error: 'too_many_tokens' };
    if (rows.some((row) => !row.revokedAt && row.name === label)) return { error: 'token_name_taken' };
    const secret = `aeg_${crypto.randomBytes(32).toString('base64url')}`;
    const row = {
        id: crypto.randomUUID(), name: label, verifier: verifier(secret), prefixes: allowed,
        createdAt: new Date().toISOString(), createdBy: typeof createdBy === 'string' ? createdBy.slice(0, 256) : null,
        expiresAt: expiry, revokedAt: null, lastUsedAt: null, lastUsedAddress: null
    };
    rows.push(row);
    write(tenantPaths, projectId, rows);
    return Object.assign(publicView(row), { secret });
}

function list(tenantPaths, projectId) {
    return read(tenantPaths, projectId).map(publicView);
}

/** The revoked record, or null when there is no active token by that id. */
function revoke(tenantPaths, projectId, id) {
    if (typeof id !== 'string' || !ID_RE.test(id)) return null;
    const rows = read(tenantPaths, projectId);
    const row = rows.find((item) => item.id === id);
    if (!row || row.revokedAt) return null;
    row.revokedAt = new Date().toISOString();
    write(tenantPaths, projectId, rows);
    return publicView(row);
}

/**
 * Checks one bearer value for one request path.
 *
 * `{ matched: false }`: no token of this project has that value (bad, or from
 * another project). `{ matched: true, ok: false, reason }`: a known token that
 * may not pass, `revoked`, `expired` or `path`; `unreadable` when the file
 * cannot be read, which says nothing about the value. `{ matched: true, ok: true,
 * name }`: let it through as `name`.
 */
function authenticate(tenantPaths, projectId, secret, pathname, address) {
    if (typeof secret !== 'string' || !TOKEN_RE.test(secret)) return { matched: false };
    const digest = Buffer.from(verifier(secret), 'hex');
    let rows;
    try { rows = read(tenantPaths, projectId); } catch (_) { return { matched: true, ok: false, reason: 'unreadable' }; }
    for (const row of rows) {
        if (typeof row.verifier !== 'string' || !/^[0-9a-f]{64}$/.test(row.verifier)) continue;
        if (!crypto.timingSafeEqual(digest, Buffer.from(row.verifier, 'hex'))) continue;
        if (row.revokedAt) return { matched: true, ok: false, reason: 'revoked' };
        if (row.expiresAt && !(Date.parse(row.expiresAt) > Date.now())) return { matched: true, ok: false, reason: 'expired' };
        if (!Array.isArray(row.prefixes) || !row.prefixes.some((prefix) => validPrefix(prefix) && matchesPrefix(pathname, prefix))) {
            return { matched: true, ok: false, reason: 'path' };
        }
        const where = String(address || '').slice(0, 100);
        const last = Date.parse(row.lastUsedAt || '');
        if (!(Date.now() - last < TOUCH_MS) || row.lastUsedAddress !== where) {
            row.lastUsedAt = new Date().toISOString();
            row.lastUsedAddress = where;
            try { write(tenantPaths, projectId, rows); } catch (_) { /* the stamp is best effort, the answer is not */ }
        }
        return { matched: true, ok: true, name: row.name };
    }
    return { matched: false };
}

/** Whether an `Authorization` header carries a value of this shape. */
function isToken(header) {
    const m = /^Bearer\s+(\S+)\s*$/i.exec(String(header || ''));
    return !!m && TOKEN_RE.test(m[1]);
}

module.exports = { isToken, create, list, revoke, authenticate, validPrefix, normalizePrefixes, matchesPrefix, TOKEN_RE };
