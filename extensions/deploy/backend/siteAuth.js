/**
 * The access guard in front of a deployed site.
 *
 * `siteServer.js` serves a project's files on its own port, to anyone on the
 * network, which is the point of deploying it. Some sites should not be. This
 * file is the optional gate: a project whose record carries `auth.enabled`
 * gets a login page backed by the tenant's directory, everything else is served
 * exactly as before.
 *
 * This is not the Aegis login. `authDb` and `tenantSession` belong to the
 * dashboard on another port and are not consulted here; a person who can read a
 * deployed site is not thereby an Aegis user, and the reverse is also true.
 *
 * Four properties this file exists to hold, all of them easy to lose:
 *
 * Fail closed. A project marked protected whose tenant has no directory
 * configured is refused with 503, never served. The tempting fallback, "no
 * directory means no check", turns a misconfiguration into a silent publication
 * of the very site someone asked to protect.
 *
 * The whole `/__aegis/` prefix is reserved before any file is resolved, on
 * protected and unprotected sites alike. If a repository happened to contain
 * `__aegis/login.html`, serving it would let the site paint its own login form
 * on the path the browser trusts.
 *
 * The password reaches `ldap.verify` and nothing else. Not a log line, not an
 * error message, not a re-rendered form field. The login page is re-rendered
 * with the username and never the password.
 *
 * Sessions live in memory only. A backend restart logs everyone out, which is
 * accepted: the alternative is a session table on disk, and a stolen session
 * file would outlive every other control here. Purge is lazy, on access.
 *
 * Known limits an operator has to be told about, stated plainly rather than
 * papered over:
 *
 * - A protected site is served over TLS only. `gate` answers 503 `site_not_tls`
 *   on a clear socket before any form or cookie, so a password and a session
 *   token never cross the network in clear. The cookie is `Secure`, and the
 *   flag is read from the socket rather than from configuration. A project that
 *   was protected before this rule and has no TLS is not migrated: it fails
 *   closed until the operator turns TLS on. `project.tls` in `siteServer.js` is
 *   how a site gets there.
 * - `Strict-Transport-Security` goes out only on a secure request routed by the
 *   project's own host name (`ctx.viaRouterHostName`), never on `host:port`:
 *   HSTS ignores the port, so on a shared host name it would reach every other
 *   site on the machine.
 * - Cookies are scoped by host, not by port, and every site on a machine shares
 *   one host name. Each protected project therefore has its own cookie names
 *   (`cookieNames`: slug and project id), so logging into one site leaves the
 *   others signed in. The session record still stores the slug and project id
 *   and is rejected when they do not match. The shared names of earlier
 *   versions (`aegis_site`, `aegis_site_csrf`) are never read and are cleared.
 * - The client address comes from the socket. No `X-Forwarded-For` is trusted,
 *   because nothing forwards to this port; behind a reverse proxy every lockout
 *   counter would collapse onto the proxy's address.
 * - A session ends eight hours after login whatever happens, and sooner after
 *   thirty minutes with no request (`IDLE_MS`). A tenant administrator can
 *   close them by hand from the dashboard (`dropSessionsFor`).
 * - Group membership is re-checked on a timer for reads, so a user removed from
 *   the allowed group keeps READ access for up to `revalidateMinutes`. A write
 *   (any method but GET, HEAD, OPTIONS) waits for the directory's answer first
 *   and is refused when there is none. See `maybeRevalidate` and `recheckWrite`
 *   for both, and for the one configuration shape neither can run under.
 * - A program reaches a protected site with a per-project access token
 *   (`Authorization: Bearer`, siteTokens.js), never with a session. A token
 *   only opens the path prefixes it was given, over TLS, and never `/__aegis/`.
 *   See `tokenGate`.
 */

'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const projectStore = require('./projectStore');
const authStore = require('./authStore');
const authMethods = require('./authMethods');
const accessPolicy = require('./accessPolicy');
const siteIcon = require('./siteIcon');
const siteNotices = require('./siteNotices');
const siteTokens = require('./siteTokens');

/** Everything under here belongs to the guard and never to the site. */
const PREFIX = '/__aegis/';
const LOGIN_PATH = '/__aegis/login';
const LOGOUT_PATH = '/__aegis/logout';
const CSS_PATH = '/__aegis/login.css';
const MARK_PATH = '/__aegis/aegis-mark.svg';
const ICON_PATH = '/__aegis/site-icon';
const WHOAMI_PATH = '/__aegis/whoami';

/**
 * The page's own files, by fixed path. A table and not a folder lookup: the URL
 * never chooses a file name, so there is nothing to traverse.
 */
const ASSETS = {
    [CSS_PATH]: { file: 'login.css', type: 'text/css; charset=utf-8' },
    [MARK_PATH]: { file: 'aegis-mark.svg', type: 'image/svg+xml' },
    '/__aegis/nevera.otf': { file: 'Nevera-Regular.otf', type: 'font/otf' },
    // The script the proxy adds to a site's pages. Public on purpose: it holds
    // no text of its own and asks `/__aegis/notices` what to say.
    [siteNotices.SCRIPT_PATH]: { file: 'notices.js', type: 'text/javascript; charset=utf-8' }
};

/*
 * Which version of a site served by a process this visitor is on, and the door
 * to the newest one. Answered by siteServer.js, which knows the processes; the
 * guard only lets them through, and only to a visitor it would let into the
 * site itself. See `isReleasePath`.
 */
const RELEASE_PATH = '/__aegis/release';
const RELEASE_SWITCH_PATH = '/__aegis/release/switch';

function isReleasePath(pathOnly) {
    return pathOnly === RELEASE_PATH || pathOnly === RELEASE_SWITCH_PATH;
}

/**
 * The routes siteServer.js answers under the reserved prefix: the release
 * routes, and what the notices script asks for. Same rule for all of them.
 */
function isSitePath(pathOnly) {
    return isReleasePath(pathOnly) || pathOnly === siteNotices.DATA_PATH;
}

/**
 * The names the two cookies had when every site shared them. Never read for
 * authentication any more; only cleared, so a browser does not keep sending a
 * dead session to every protected site on the machine.
 */
const LEGACY_COOKIES = ['aegis_site', 'aegis_site_csrf'];

/**
 * The session and CSRF cookie names of one protected project.
 *
 * Cookies are scoped by host and not by port, and every site on a machine
 * shares one host name, so the name has to tell the sites apart. Tenants number
 * their projects on their own, which is why the slug is part of it: two tenants
 * can both have a project `web` on the same host. A value outside
 * `[A-Za-z0-9_-]` is replaced by the first 16 hex characters of its SHA-256, so
 * the name stays a valid cookie token whatever a project is called.
 */
function cookieNames(slug, projectId) {
    const joined = `${slug}_${projectId}`;
    const safe = /^[A-Za-z0-9_-]+$/.test(joined)
        ? joined
        : crypto.createHash('sha256').update(joined).digest('hex').slice(0, 16);
    return { session: `aegis_site_${safe}`, csrf: `aegis_csrf_${safe}` };
}
const SESSION_MS = 8 * 60 * 60 * 1000;
/** Thirty minutes without a request closes a session, inside the 8 h cap. An
 *  unattended browser on a shared desk should not stay signed in all day. */
const IDLE_MS = 30 * 60 * 1000;
/** The methods that read. Every other one is a write and re-checks the
 *  directory before it reaches the application. */
const READ_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/** A login form is a few hundred bytes. Anything larger is not a login form. */
const BODY_LIMIT = 8 * 1024;

/** Five tries, then a minute of silence. Slow enough to make guessing useless,
 *  short enough that a colleague who fat-fingered their password waits once. */
const LOCK_THRESHOLD = 5;
const LOCK_MS = 60 * 1000;

/**
 * Per account, the guard has to stay under the directory's own lockout. An
 * attacker spreading guesses over many addresses never trips the address lock,
 * and each of their binds raises the account's `badPwdCount` on the DC; past
 * AD's `lockoutThreshold` the real person is locked out of everything, not
 * only of this site.
 *
 * AD forgets a bad password once its observation window has passed since the
 * previous one. The guard keeps the same books: at most `cap` binds per window,
 * the cap two below AD's threshold (floor 1), and once at the cap no bind
 * until a whole window has passed since the last counted failure. So this
 * guard alone never brings `badPwdCount` to the threshold. AD never locking
 * gives five per quarter hour; an unreadable policy gives two per half hour.
 *
 * Under the cap the first failure is free and each further one waits, 60 s
 * doubled per failure, at most 30 min. `WINDOW_MARGIN_MS` is added to every
 * window wait so that "exactly one window later" is safely past AD's.
 */
const USER_CAP_NO_LOCKOUT = 5;
const USER_WINDOW_NO_LOCKOUT_MS = 15 * 60 * 1000;
const USER_CAP_FALLBACK = 2;
const USER_WINDOW_FALLBACK_MS = 30 * 60 * 1000;
/** The longest observation window AD's policy editor accepts, 99,999 minutes.
 *  Anything longer, AD's "never" among them, is read as no usable window: a
 *  spray of names would otherwise keep each one shut for millennia. */
const USER_WINDOW_MAX_MS = 99999 * 60 * 1000;
const USER_LOCK_MAX_MS = 30 * 60 * 1000;
const WINDOW_MARGIN_MS = 5 * 1000;
/** An address record with no lock is forgotten after this long quiet. */
const IP_FORGET_MS = 30 * 60 * 1000;

/** The failures map never holds more than this many records. */
const MAX_FAILURE_ENTRIES = 10000;

/** After a revalidation that could not reach a verdict, wait this long rather
 *  than the full interval: a DC that is down comes back, and the session should
 *  be re-checked soon after it does, not an interval later. */
const REVALIDATE_RETRY_MS = 60 * 1000;

/** How long a project record or a directory config is trusted from cache.
 *  Short, because `invalidate()` covers the writes we know about and this
 *  covers the ones we do not (a hand-edited projects.json, another worker). */
const CACHE_MS = 5000;

const PAGE_DIR = path.resolve(__dirname, '../frontend/site-auth');

/* ------------------------------------------------------------------ */
/* the directory client, injectable                                    */
/* ------------------------------------------------------------------ */

/**
 * `ldap.js` is required lazily and can be replaced.
 *
 * Lazily so that loading this module does not drag a socket-opening client into
 * every process that merely serves an unprotected site. Replaceably so that the
 * tests can drive the gate without a domain controller, which is the only way
 * the lockout and refusal paths get covered at all.
 */
let verifier = null;
let looker = null;

function _setVerifier(fn) { verifier = fn; }
function _setLookup(fn) { looker = fn; }

function verify(config, username, password) {
    if (verifier) return Promise.resolve(verifier(config, username, password));
    return require('./ldap').verify(config, username, password);
}

/** The same directory, asked about a user without a password. Never a login. */
function lookup(config, username) {
    if (looker) return Promise.resolve(looker(config, username));
    return require('./ldap').lookup(config, username);
}

let thresholdReader = null;
function _setThresholdReader(fn) { thresholdReader = fn; }

/** The domain's `{ threshold, windowMs }`. Rejects when it cannot be read. */
function readPolicy(config) {
    if (thresholdReader) return Promise.resolve().then(() => thresholdReader(config));
    return require('./ldap').readLockoutPolicy(config);
}

/* ------------------------------------------------------------------ */
/* caches                                                              */
/* ------------------------------------------------------------------ */

/** `slug/projectId` -> { at, auth }. `auth` is the project's auth record. */
const projectCache = new Map();
/** `slug/projectId` -> { at, policy }. `policy` is the deployed access manifest. */
const policyCache = new Map();
/** `slug` -> { at, config }. `config` is null when the tenant has none. */
const configCache = new Map();

/**
 * The access manifest of the commit a project is currently serving.
 *
 * Read out of `current/`, so a rollback restores the rules of the commit it
 * restores and there is no second store to keep in step. Cached like the auth
 * record and for the same span: a file read per request on a busy site buys
 * nothing, and `CACHE_MS` is short enough that a deployment takes effect
 * without anybody clearing anything.
 *
 * A manifest that will not parse never reaches here. `cloner` reads it at
 * deployment and refuses the deployment, so what is on disk under `current/`
 * has already been accepted once.
 */
function policyFor(slug, tenantPaths, projectId) {
    const k = `${slug}/${projectId}`;
    const hit = policyCache.get(k);
    if (hit && (Date.now() - hit.at) < CACHE_MS) return hit.policy;

    let policy = { ok: true, rules: [], resources: [], error: null };
    try {
        policy = accessPolicy.read(projectStore.currentDir(tenantPaths, projectId));
    } catch (_) {
        // A folder that cannot be read is a site with no rules rather than a
        // crash. The gate above it has already decided who may be here at all.
        policy = { ok: true, rules: [], resources: [], error: null };
    }
    policyCache.set(k, { at: Date.now(), policy });
    return policy;
}

function authRecordFor(slug, tenantPaths, projectId) {
    const k = `${slug}/${projectId}`;
    const hit = projectCache.get(k);
    if (hit && (Date.now() - hit.at) < CACHE_MS) return hit.auth;

    let auth = null;
    try {
        const project = projectStore.getProject(tenantPaths, projectId);
        auth = (project && project.auth && typeof project.auth === 'object') ? project.auth : null;
    } catch (_) {
        auth = null;
    }
    projectCache.set(k, { at: Date.now(), auth });
    return auth;
}

function configFor(slug, tenantPaths) {
    const hit = configCache.get(slug);
    if (hit && (Date.now() - hit.at) < CACHE_MS) return hit.config;

    let config = null;
    try {
        config = authStore.readConfig(tenantPaths);
    } catch (_) {
        config = null;   // unreadable is unconfigured is refused
    }
    configCache.set(slug, { at: Date.now(), config });
    return config;
}

/** Forgets one project, or a whole tenant when `projectId` is null. */
function invalidate(slug, projectId) {
    configCache.delete(slug);
    if (projectId) {
        projectCache.delete(`${slug}/${projectId}`);
        // The manifest travels with the commit, so a deployment or a rollback
        // changes it under a cache that has no other reason to notice.
        policyCache.delete(`${slug}/${projectId}`);
        return;
    }
    for (const k of Array.from(projectCache.keys())) {
        if (k.startsWith(`${slug}/`)) projectCache.delete(k);
    }
    for (const k of Array.from(policyCache.keys())) {
        if (k.startsWith(`${slug}/`)) policyCache.delete(k);
    }
}

/** Does this project need a login? Absent record means no, as before. */
function isProtected(slug, tenantPaths, projectId) {
    return authMethods.isGated(authRecordFor(slug, tenantPaths, projectId));
}

/**
 * Which method this project asks for, as the record spells it.
 *
 * Not normalised to something this build can serve: `gate` has to be able to
 * tell "no gate" from "a gate I cannot run", because the first serves the site
 * and the second must refuse it.
 */
function methodFor(slug, tenantPaths, projectId) {
    return authMethods.methodOf(authRecordFor(slug, tenantPaths, projectId));
}

function allowedGroupsFor(slug, tenantPaths, projectId) {
    const auth = authRecordFor(slug, tenantPaths, projectId);
    const list = auth && Array.isArray(auth.allowedGroups) ? auth.allowedGroups : [];
    return list.map((g) => String(g)).filter((g) => g.trim() !== '');
}

function allowedUsersFor(slug, tenantPaths, projectId) {
    return authMethods.usersOf(authRecordFor(slug, tenantPaths, projectId));
}

function audienceFor(slug, tenantPaths, projectId) {
    return authMethods.audienceOf(authRecordFor(slug, tenantPaths, projectId));
}

/* ------------------------------------------------------------------ */
/* group matching                                                      */
/* ------------------------------------------------------------------ */

function normalizeGroup(value) {
    return String(value === undefined || value === null ? '' : value)
        .replace(/\s+/g, ' ')
        .trim()
        .toLowerCase();
}

/**
 * The `CN=` of a DN, unescaped enough to compare.
 *
 * `memberOf` gives full DNs, and no operator wants to paste
 * `CN=Domain Admins,CN=Users,DC=corp,DC=local` into a text field. Accepting the
 * common name alone is the difference between a feature that gets used and one
 * that gets turned off.
 */
function firstCn(dn) {
    const m = /^\s*CN\s*=\s*((?:[^,\\]|\\.)*)/i.exec(String(dn || ''));
    if (!m) return '';
    return m[1].replace(/\\(.)/g, '$1');
}

/**
 * Does any of the user's groups appear on the allow list?
 *
 * An empty allow list matches nothing here, which is the opposite of what this
 * function used to return. The "empty means everyone" rule did not disappear,
 * it moved up one level to `audience`, where it is a stored choice rather than
 * a property of a list being empty. Leaving it here as well would mean a site
 * whose audience is `listed` and whose lists are both empty silently opens to
 * the whole directory -- the exact trap the audience field exists to remove.
 */
/**
 * The named person a SID belongs to, or null.
 *
 * Compared case-insensitively. A SID is canonically upper-case hexadecimal-free
 * decimal text, so this changes nothing on a value `sidToString` produced; it
 * matters for one hand-edited into projects.json, which is a real way an
 * operator adds the first administrator on a machine with no picker.
 */
function findUser(allowedUsers, sid) {
    const want = String(sid || '').trim().toUpperCase();
    if (!want) return null;
    for (const u of (allowedUsers || [])) {
        if (String(u.sid || '').trim().toUpperCase() === want) return u;
    }
    return null;
}

/**
 * Who gets in, and who runs the place once in.
 *
 * Two independent answers, which is the whole point of separating `audience`
 * from the `admin` flag. A site can open to the entire directory and still have
 * exactly one administrator: the application behind it manages its own roles
 * and only needs Aegis to say which visitor is allowed to open that panel.
 *
 * `admin` is only ever carried by a named person. A group cannot confer it,
 * because "whoever is in this group administers the site" is a promotion that
 * happens without anybody reviewing it.
 *
 * Directory audience and an empty list is not a bug: it is how a site is kept
 * off the open network without maintaining a group for it. What changed is that
 * it is now written down in the record rather than inferred from an absence.
 */
function accessFor(allowedGroups, allowedUsers, audience, groups, sid) {
    const named = findUser(allowedUsers, sid);
    const admin = !!(named && named.admin === true);
    if (audience === authMethods.DIRECTORY) return { allowed: true, admin };
    // Listed: either list may open the door, neither being satisfied closes it.
    return { allowed: !!named || groupAllowed(allowedGroups, groups), admin };
}

function groupAllowed(allowedGroups, groups) {
    const wanted = (allowedGroups || []).map(normalizeGroup).filter(Boolean);
    if (!wanted.length) return false;

    const have = new Set();
    for (const raw of (groups || [])) {
        const full = normalizeGroup(raw);
        if (full) have.add(full);
        const cn = normalizeGroup(firstCn(raw));
        if (cn) have.add(cn);
    }
    return wanted.some((w) => have.has(w));
}

/* ------------------------------------------------------------------ */
/* sessions and lockout                                                */
/* ------------------------------------------------------------------ */

/** token -> { slug, projectId, username, login, user, groups, sid, admin, ip,
 *  loginAt, lastSeen, expiresAt, nextCheckAt }
 *  `username` is the submitted identifier used for later lookups; `login` is
 *  the directory's canonical account name; `user` is the display name.
 *  `lastSeen` is the last request on the session, for the idle timeout. */
const sessions = new Map();
/** `slug/projectId|ip|<ip>` and `slug|u|<user>` -> { fails, until, last } */
const failures = new Map();
/** `slug|u|<user>` keys with a bind to the directory in progress. */
const inFlight = new Set();

function newToken() {
    return crypto.randomBytes(32).toString('base64url');
}

function isOver(s, now) {
    if (s.expiresAt <= now) return true;
    return now - (s.lastSeen || now) > IDLE_MS;
}

/**
 * Closes every session past its idle timeout or its eight hour cap, and
 * journals each one: an access that ends is part of the trail as much as one
 * that starts. `expired` when the cap was reached, `idle` otherwise.
 */
function purgeSessions(now) {
    for (const [token, s] of sessions) {
        if (!isOver(s, now)) continue;
        sessions.delete(token);
        audit(s.slug, s.projectId, 'session_closed', s.login || s.username, s.ip,
            s.expiresAt <= now ? 'expired' : 'idle');
    }
}

/**
 * Without a sweep, a session nobody uses again would only be closed, and
 * journalled, on the next request to any protected site, which on a quiet host
 * may be hours later. Once a minute bounds the delay. `unref` so the timer
 * never holds the process open.
 */
const SWEEP_MS = 60 * 1000;
const sweeper = setInterval(() => {
    try { purgeSessions(Date.now()); } catch (_) { /* the next sweep retries */ }
}, SWEEP_MS);
if (typeof sweeper.unref === 'function') sweeper.unref();

/**
 * The live session a cookie names on this site, or null.
 *
 * Reading it is not activity: `served` slides the idle window, and only for a
 * request the guard lets through. A 403, a 503 or a 404 on the reserved prefix
 * must not keep an unattended session alive. The eight-hour cap in `expiresAt`
 * never moves: a visitor active all day still signs in again.
 */
function sessionFor(token, slug, projectId) {
    if (!token) return null;
    const now = Date.now();
    purgeSessions(now);
    const s = sessions.get(token);
    if (!s) return null;
    // Same host, different port: the browser sends a cookie minted for another
    // site. It is a valid token and still not a session here.
    if (s.slug !== slug || s.projectId !== projectId) return null;
    return s;
}

/** Marks an accepted request on a session, and passes the verdict through. */
function served(session, verdict) {
    if (verdict === false) session.lastSeen = Date.now();
    return verdict;
}

/**
 * One spelling per account, for comparing names an operator types with names a
 * visitor typed. Lower case, without a leading `DOMAIN\` and without a trailing
 * `@suffix`: `CORP\Alice`, `alice@corp.local` and `ALICE` are one person.
 */
function normalizeUser(name) {
    let s = String(name === undefined || name === null ? '' : name).trim().toLowerCase();
    const slash = s.indexOf('\\');
    if (slash >= 0) s = s.slice(slash + 1);
    const at = s.indexOf('@');
    if (at >= 0) s = s.slice(0, at);
    return s.trim();
}

/**
 * Who is signed in to one site, for the dashboard. Never the session token,
 * never the CSRF token: a row is something an administrator reads, and a token
 * in it would be a way to become that person.
 */
function listSessions(slug, projectId) {
    const now = Date.now();
    purgeSessions(now);
    const rows = [];
    for (const s of sessions.values()) {
        if (s.slug !== slug || s.projectId !== projectId) continue;
        rows.push({
            username: s.login || s.username || '',
            loginAt: s.loginAt || 0,
            ip: s.ip || '',
            lastSeen: s.lastSeen || 0,
            expiresAt: s.expiresAt
        });
    }
    return rows.sort((a, b) => b.lastSeen - a.lastSeen);
}

/**
 * Closes the sessions of one site, or only those of one person on it. Returns
 * how many were closed. A name that normalises to nothing closes nothing: an
 * empty match must never read as "everyone".
 */
function dropSessionsFor(slug, projectId, username) {
    const named = username !== undefined && username !== null;
    const wanted = named ? normalizeUser(username) : '';
    if (named && !wanted) return 0;
    let closed = 0;
    for (const [token, s] of sessions) {
        if (s.slug !== slug || s.projectId !== projectId) continue;
        if (named && normalizeUser(s.username) !== wanted && normalizeUser(s.login) !== wanted) continue;
        sessions.delete(token);
        closed += 1;
        audit(s.slug, s.projectId, 'session_closed', s.login || s.username, s.ip, 'admin');
    }
    return closed;
}

function clientIp(req) {
    return (req.socket && (req.socket.remoteAddress || '')) || 'unknown';
}

/*
 * The journal. Core owns the ledger and the Windows Application log; this file
 * only says what happened. The sink is the host's `recordSiteEvent(slug,
 * event)`, set once by `routes.register`. Without one (an Aegis that predates
 * it, or a test) the console line is all there is.
 *
 * The slug is always the one the site was served under: it comes from
 * `gate`'s own context, which `siteServer` builds from Deploy's record of the
 * project, or from the dashboard session's tenant on the administrator route.
 * Never from the Host header, the URL, a form field or a cookie, so a request
 * cannot write into another tenant's journal.
 */
let auditSink = null;

function setAuditSink(fn) { auditSink = typeof fn === 'function' ? fn : null; }

/** The address as the journal spells it: no IPv4-mapped prefix, never empty. */
function journalIp(ip) {
    const s = String(ip || '').trim();
    const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(s);
    return mapped ? mapped[1] : (s || 'unknown');
}

/**
 * One event to the sink. `reason` is a short machine code from this file,
 * never free text, a password or a directory message. Fire and forget: a sink
 * that throws costs the entry and never the visitor.
 */
function audit(slug, projectId, type, username, ip, reason) {
    if (!auditSink) return;
    const event = { type, project: String(projectId || ''), username: String(username || ''), ip: journalIp(ip) };
    if (reason) event.reason = reason;
    try { auditSink(slug, event); } catch (_) { /* the journal is not the guard */ }
}

/**
 * A visitor-supplied value, made safe for a console line: control characters,
 * DEL, NEL and the Unicode line and paragraph separators become a space, so a
 * name cannot start a line of its own, and the length is capped.
 */
function safeLog(value) {
    let out = '';
    for (const ch of String(value === undefined || value === null ? '' : value).slice(0, 256)) {
        const n = ch.charCodeAt(0);
        out += (n < 0x20 || n === 0x7f || n === 0x85 || n === 0x2028 || n === 0x2029) ? ' ' : ch;
    }
    return out;
}

/** One `site_not_tls` console line per site per hour: it is a fault, not a visit. */
const NOT_TLS_WARN_MS = 60 * 60 * 1000;
const notTlsWarned = new Map();
function warnNotTls(slug, projectId) {
    const key = `${slug}/${projectId}`;
    const now = Date.now();
    const last = notTlsWarned.get(key);
    if (last !== undefined && now - last < NOT_TLS_WARN_MS) return;
    notTlsWarned.set(key, now);
    console.warn(`[Deploy] ${key}: refused, site_not_tls: a protected site is served over TLS only`);
}

/** The journal's code for a directory refusal. */
function refusalReason(error) {
    if (error === 'ldap_bad_config' || error === 'ldap_not_tls' || error === 'ldap_requires_tls'
        || error === 'ldap_requires_validation' || String(error).startsWith('ldap_tls_')) return 'directory_config';
    if (error === 'ldap_invalid_credentials' || error === 'ldap_user_not_found') return 'bad_credentials';
    if (error === 'ldap_account_locked') return 'account_locked';
    if (error === 'ldap_account_disabled') return 'account_disabled';
    if (error === 'ldap_account_expired') return 'account_expired';
    if (error === 'ldap_password_expired' || error === 'ldap_password_must_change') return 'password_expired';
    if (error === 'ldap_logon_denied') return 'logon_denied';
    return 'directory_unreachable';
}

/*
 * Every record is keyed on the tenant slug: two tenants with a project or a
 * user of the same name must not lock or clear each other's visitors.
 *
 * An address record is per project too: it is a convenience against one
 * client hammering one site. An account record is NOT per project: AD counts
 * bad passwords per account, whichever site sent them, so two protected
 * projects (or a project and its preview) of one tenant share one count, or
 * together they would put twice the allowed binds to the directory and lock
 * the account. Two tenants pointed at the same directory still count apart:
 * that is a known limit (DEPLOY-CONTRACT, lockout).
 */
function scopeOf(slug, projectId) {
    return `${slug}/${projectId}|`;
}

function ipKey(slug, projectId, ip) {
    return `${scopeOf(slug, projectId)}ip|${ip}`;
}

/** Prefix of every account record of one tenant. Never a prefix of `scopeOf`. */
function accountScope(slug) {
    return `${slug}|u|`;
}

/** The per-account key. `user` is already `normalizeUser`d and never empty. */
function userKey(slug, user) {
    return `${accountScope(slug)}${user}`;
}

/** How long after its last counted failure an account record still matters:
 *  AD's window plus the margin. */
function userSpan(rec) {
    return (rec.windowMs || 0) + WINDOW_MARGIN_MS;
}

/**
 * True when a record can go without losing anything. An account record goes
 * only once AD has forgotten its failures too; one with no failure yet is the
 * reservation of a bind and goes as soon as that bind is over.
 */
function isStale(key, rec, now) {
    if (rec.until > now) return false;
    if (rec.kind === 'u') {
        if (!rec.fails) return !inFlight.has(key);
        return now - rec.last >= userSpan(rec);
    }
    return now - Math.max(rec.until || 0, rec.last || 0) > IP_FORGET_MS;
}

/**
 * Frees a slot when the map is full, and says whether there is one.
 *
 * Stale records go first, then address records (unlocked, then locked: the
 * address lock is a convenience, the account lock is the guarantee). An
 * account record still inside its window is never evicted, because dropping
 * it would hand an attacker a fresh count on an account AD is still counting.
 */
function makeRoom(now) {
    if (failures.size < MAX_FAILURE_ENTRIES) return true;
    for (const [k, r] of failures) if (isStale(k, r, now)) failures.delete(k);
    for (const lockedToo of [false, true]) {
        for (const [k, r] of failures) {
            if (failures.size < MAX_FAILURE_ENTRIES) return true;
            if (r.kind === 'ip' && (lockedToo || !(r.until > now))) failures.delete(k);
        }
    }
    return failures.size < MAX_FAILURE_ENTRIES;
}

/**
 * Makes sure an account can be counted before its password is put to the
 * directory. False when the map is full of accounts inside their window: the
 * caller then refuses without a bind, because a bind nobody counts is the one
 * that could reach AD's threshold.
 */
function trackUser(key, now) {
    if (failures.has(key)) return true;
    if (!makeRoom(now)) return false;
    failures.set(key, { kind: 'u', fails: 0, until: 0, last: now, windowMs: 0 });
    return true;
}

function ipLockLeft(slug, projectId, ip, now) {
    const k = ipKey(slug, projectId, ip);
    const rec = failures.get(k);
    if (!rec || !rec.until) return 0;
    const left = rec.until - now;
    if (left <= 0) {
        failures.delete(k);
        return 0;
    }
    return left;
}

function userLockLeft(slug, projectId, user, now) {
    if (!user) return 0;
    const k = userKey(slug, user);
    const rec = failures.get(k);
    if (!rec) return 0;
    // An ended delay is kept: the count it carries is still AD's count. Only
    // a record AD has forgotten too goes.
    if (isStale(k, rec, now)) {
        failures.delete(k);
        return 0;
    }
    return Math.max(0, rec.until - now);
}

/**
 * Seconds left on the lock, or 0 when the caller may try: the longer of the
 * address lock and, when `user` is given, the account lock. Reading it never
 * changes a counter, so a request refused here cannot lengthen anything.
 */
function lockRemaining(slug, projectId, ip, user) {
    const now = Date.now();
    const left = Math.max(ipLockLeft(slug, projectId, ip, now), userLockLeft(slug, projectId, user, now));
    return left > 0 ? Math.ceil(left / 1000) : 0;
}

function noteFailure(slug, projectId, ip) {
    const k = ipKey(slug, projectId, ip);
    const now = Date.now();
    let rec = failures.get(k);
    if (!rec) {
        // Best effort when the map is full of accounts in their window: the
        // account counter is the one that has to hold.
        if (!makeRoom(now)) return null;
        rec = { kind: 'ip', fails: 0, until: 0, last: 0 };
    }
    rec.fails += 1;
    rec.last = now;
    if (rec.fails >= LOCK_THRESHOLD) {
        rec.until = now + LOCK_MS;
        rec.fails = 0;   // the lock replaces the count; the next burst starts over
    }
    failures.delete(k);
    failures.set(k, rec);
    return rec;
}

/** `{ cap, windowMs }` for a domain lockout policy; null means unreadable. */
function userPolicy(lockout) {
    if (!lockout || !Number.isInteger(lockout.threshold) || lockout.threshold < 0) {
        return { cap: USER_CAP_FALLBACK, windowMs: USER_WINDOW_FALLBACK_MS };
    }
    if (lockout.threshold === 0) return { cap: USER_CAP_NO_LOCKOUT, windowMs: USER_WINDOW_NO_LOCKOUT_MS };
    if (!Number.isSafeInteger(lockout.windowMs) || lockout.windowMs <= 0 || lockout.windowMs > USER_WINDOW_MAX_MS) {
        return { cap: USER_CAP_FALLBACK, windowMs: USER_WINDOW_FALLBACK_MS };
    }
    return { cap: Math.max(1, lockout.threshold - 2), windowMs: lockout.windowMs };
}

/**
 * One more bind the directory refused for `user`. Called only after a bind,
 * and a locked account never gets one, so `fails` grows by at most one per
 * wait, and once it reaches the cap the next bind is a whole window away.
 *
 * The count starts over only when a window plus the margin has passed since
 * the last counted failure, which is after AD's own count has started over.
 */
function noteUserFailure(slug, projectId, user, policy) {
    if (!user) return null;
    const k = userKey(slug, user);
    const now = Date.now();
    if (!trackUser(k, now)) return null;
    const rec = failures.get(k);
    if (rec.fails && now - rec.last >= userSpan(rec)) {
        rec.fails = 0;
        rec.until = 0;
    }
    rec.fails += 1;
    rec.last = now;
    rec.windowMs = Math.max(rec.windowMs || 0, policy.windowMs);
    if (rec.fails >= policy.cap) {
        rec.until = now + userSpan(rec);
    } else if (rec.fails >= 2) {
        const doublings = Math.min(rec.fails - 2, 30);
        rec.until = now + Math.min(LOCK_MS * 2 ** doublings, USER_LOCK_MAX_MS);
    }
    return rec;
}

/** The account cap and window for this tenant's directory, read once and
 *  cached by authStore; a read that fails leaves the conservative pair. */
async function userPolicyFor(ctx, config) {
    return userPolicy(await authStore.lockoutPolicy(ctx.tenantPaths, config, readPolicy));
}

/** A success: this address on this project, and the account tenant-wide. */
function clearFailures(slug, projectId, ip, user) {
    failures.delete(ipKey(slug, projectId, ip));
    if (user) failures.delete(userKey(slug, user));
}

/**
 * Forgets the address lockouts recorded against one project of one tenant, or,
 * without a project, every lockout of the tenant, account records included.
 *
 * Deleting a project frees its id, and `projectStore.idFor` hands a freed id
 * straight back to the next project of the same name. Without this, a visitor
 * who mistyped a password five times on the site that was deleted arrives at
 * the new one already locked out, for a reason nothing on screen can explain.
 * The account records stay: they are tenant-wide, and AD keeps counting those
 * bad passwords whatever happens to the site that sent them.
 */
function dropFailures(slug, projectId) {
    const prefixes = projectId === undefined || projectId === null
        ? [`${slug}/`, accountScope(slug)]
        : [scopeOf(slug, projectId)];
    for (const k of failures.keys()) {
        if (prefixes.some((p) => k.startsWith(p))) failures.delete(k);
    }
}

/* ------------------------------------------------------------------ */
/* strings                                                             */
/* ------------------------------------------------------------------ */

/**
 * Two blocks, held here rather than in `translations.js`.
 *
 * That file lives on the dashboard's origin and this page is served from a
 * different port with no network path to it. Nine strings duplicated is the
 * price of the page being able to stand alone.
 */
const STRINGS = {
    en: {
        htmlLang: 'en',
        title: 'Sign in',
        subtitle: 'This site is restricted. Sign in with your directory account.',
        user: 'Username',
        password: 'Password',
        submit: 'Sign in',
        footer: 'Protected by Aegis',
        signedOut: 'You have been signed out.',
        errUnavailable: 'Sign-in is unavailable for this site. Contact the administrator.',
        errUnavailableTitle: 'Sign-in unavailable',
        errNotTls: 'This site requires an encrypted connection. Open it over HTTPS, or contact the administrator.',
        errCredentials: 'Incorrect username or password.',
        errPasswordExpired: 'Your password has expired. Change it, then sign in again.',
        errPasswordMustChange: 'Your password must be changed before you can sign in.',
        errAccountDisabled: 'This account is disabled. Ask your administrator.',
        errAccountLocked: 'This account is locked. Try again later, or ask your administrator.',
        errAccountExpired: 'This account has expired. Ask your administrator.',
        errLogonDenied: 'This account cannot sign in at the moment.',
        errForbidden: 'Your account is not allowed to open this site.',
        errNoGrantTitle: 'Access denied',
        errNoGrant: 'You are signed in, and this page needs an access that has not been granted to you. Ask whoever administers this site for it.',
        errDirectory: 'The directory could not be reached. Try again later.',
        errDirectoryTitle: 'Directory unavailable',
        errEmpty: 'Enter a username and a password.',
        errSession: 'Your session expired. Sign in again.',
        errLocked: 'Too many attempts. Try again in $1 seconds.',
        signOutTitle: 'Sign out',
        signOutPrompt: 'Sign out of $1?',
        signOutSubmit: 'Sign out',
        errSignOutForm: 'This sign-out form has expired. Sign out again.'
    },
    fr: {
        htmlLang: 'fr',
        title: 'Connexion',
        subtitle: 'Ce site est protégé. Connectez-vous avec votre compte de l\'annuaire.',
        user: 'Identifiant',
        password: 'Mot de passe',
        submit: 'Se connecter',
        footer: 'Protégé par Aegis',
        signedOut: 'Vous avez été déconnecté.',
        errUnavailable: 'La connexion est indisponible pour ce site. Contactez l\'administrateur.',
        errUnavailableTitle: 'Connexion indisponible',
        errNotTls: 'Ce site exige une connexion chiffrée. Ouvrez-le en HTTPS, ou contactez l\'administrateur.',
        errCredentials: 'Identifiant ou mot de passe incorrect.',
        errPasswordExpired: 'Votre mot de passe a expiré. Changez-le, puis reconnectez-vous.',
        errPasswordMustChange: 'Votre mot de passe doit être changé avant la connexion.',
        errAccountDisabled: 'Ce compte est désactivé. Voyez avec votre administrateur.',
        errAccountLocked: 'Ce compte est verrouillé. Réessayez plus tard, ou voyez avec votre administrateur.',
        errAccountExpired: 'Ce compte a expiré. Voyez avec votre administrateur.',
        errLogonDenied: 'Ce compte ne peut pas se connecter en ce moment.',
        errForbidden: 'Votre compte n\'est pas autorisé à ouvrir ce site.',
        errNoGrantTitle: 'Accès refusé',
        errNoGrant: 'Vous êtes connecté, et cette page exige un accès qui ne vous a pas été accordé. Demandez-le à qui administre ce site.',
        errDirectory: 'L\'annuaire est injoignable. Réessayez plus tard.',
        errDirectoryTitle: 'Annuaire injoignable',
        errEmpty: 'Saisissez un identifiant et un mot de passe.',
        errSession: 'Votre session a expiré. Reconnectez-vous.',
        errLocked: 'Trop de tentatives. Réessayez dans $1 secondes.',
        signOutTitle: 'Déconnexion',
        signOutPrompt: 'Se déconnecter de $1 ?',
        signOutSubmit: 'Se déconnecter',
        errSignOutForm: 'Ce formulaire de déconnexion a expiré. Recommencez.'
    }
};

/**
 * What a refused login tells the visitor.
 *
 * Three answers, and the status code says which. A wrong password and an
 * unknown account are the visitor's own affair: 401, and the same sentence for
 * both, because a form that answers differently to a name that exists is an
 * account enumerator.
 *
 * The account states are equally the visitor's affair and equally 401, but each
 * carries its own sentence. Telling someone whose password expired that their
 * password is wrong sends them to retype a password that was right, and their
 * administrator to look for a fault in Aegis. The directory already said which
 * it was; this passes the answer on.
 *
 * Anything not in the table is the directory or its configuration: 502. That is
 * not something the visitor did or can fix, and it must never read as their
 * mistake. The default is the 502 rather than the 401 on purpose -- a refusal
 * this build does not recognise is a fault on our side of the form, and saying
 * `errCredentials` to it would blame the visitor for it.
 */
const VISITOR_REFUSAL = {
    ldap_invalid_credentials: { status: 401, key: 'errCredentials' },
    ldap_user_not_found: { status: 401, key: 'errCredentials' },
    ldap_password_expired: { status: 401, key: 'errPasswordExpired' },
    ldap_password_must_change: { status: 401, key: 'errPasswordMustChange' },
    ldap_account_disabled: { status: 401, key: 'errAccountDisabled' },
    ldap_account_locked: { status: 401, key: 'errAccountLocked' },
    ldap_account_expired: { status: 401, key: 'errAccountExpired' },
    ldap_logon_denied: { status: 401, key: 'errLogonDenied' }
};

const DIRECTORY_REFUSAL = { status: 502, key: 'errDirectory' };

/**
 * A stored directory configuration this release refuses to use (plain ldap://,
 * or validation turned off): it will not answer until an administrator saves
 * it again over TLS, so "try again later" would be false. Never counted.
 */
const CONFIG_REFUSAL = Object.freeze({
    ldap_requires_tls: { status: 503, key: 'errUnavailable' },
    ldap_requires_validation: { status: 503, key: 'errUnavailable' }
});

/**
 * The refusals that are a bad password on the DC, and count against the
 * account. An expired password, or one that must be changed, was the right
 * password: AD does not raise `badPwdCount` for it, and neither does the guard.
 */
const COUNTED_REFUSALS = new Set(Object.keys(VISITOR_REFUSAL)
    .filter((k) => k !== 'ldap_password_expired' && k !== 'ldap_password_must_change'));

/** French when the browser asks for it first, English otherwise. */
function pickLang(req) {
    const header = String((req.headers && req.headers['accept-language']) || '');
    for (const part of header.split(',')) {
        const tag = part.split(';')[0].trim().toLowerCase();
        if (!tag) continue;
        if (tag === 'fr' || tag.startsWith('fr-')) return 'fr';
        if (tag === 'en' || tag.startsWith('en-')) return 'en';
    }
    return 'en';
}

function tr(lang, key, arg) {
    const table = STRINGS[lang] || STRINGS.en;
    const raw = table[key] === undefined ? (STRINGS.en[key] || '') : table[key];
    return arg === undefined ? raw : raw.replace('$1', String(arg));
}

/* ------------------------------------------------------------------ */
/* rendering                                                           */
/* ------------------------------------------------------------------ */

/**
 * Every one of `& < > " '`.
 *
 * The site name comes from a project record an operator typed, the username
 * comes from the request body, and the `next` path comes from the URL bar. All
 * three land inside attributes, so the quotes matter as much as the angles.
 */
function escapeHtml(value) {
    return String(value === undefined || value === null ? '' : value)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

/**
 * A `next` that can only ever point back at this site.
 *
 * `//evil.com` and `/\evil.com` are both read as scheme-relative by browsers,
 * so "starts with a slash" alone is an open redirect. Anything that is not
 * plainly a path on this origin becomes `/`.
 */
function safeNext(raw) {
    const value = String(raw === undefined || raw === null ? '' : raw);
    if (!value || value[0] !== '/') return '/';
    if (value[1] === '/' || value[1] === '\\') return '/';
    // Control characters and whitespace in a Location header are a response
    // splitting primitive, and no legitimate path carries them.
    if (/[\x00-\x20\x7f]/.test(value)) return '/';
    if (value.startsWith(PREFIX) || value === '/__aegis') return '/';
    return value;
}

/** The template and the page's assets, re-read when they change on disk. */
const fileCache = new Map();

/** Bytes, because the font is not text. */
function readPageBytes(name) {
    const file = path.join(PAGE_DIR, name);
    let mtime = 0;
    try { mtime = fs.statSync(file).mtimeMs; } catch (_) { return null; }
    const hit = fileCache.get(name);
    if (hit && hit.mtime === mtime) return hit.body;
    let body;
    try { body = fs.readFileSync(file); } catch (_) { return null; }
    fileCache.set(name, { mtime, body });
    return body;
}

function readPageFile(name) {
    const body = readPageBytes(name);
    return body === null ? null : body.toString('utf8');
}

function renderLogin({ lang, siteName, next, error, csrf, username }) {
    const template = readPageFile('login.html');
    if (template === null) return null;
    const values = {
        LANG: STRINGS[lang] ? STRINGS[lang].htmlLang : 'en',
        SITE_NAME: siteName,
        NEXT: next,
        ERROR: error || '',
        CSRF: csrf,
        USERNAME: username || '',
        T_TITLE: tr(lang, 'title'),
        T_SUBTITLE: tr(lang, 'subtitle'),
        T_USER: tr(lang, 'user'),
        T_PASSWORD: tr(lang, 'password'),
        T_SUBMIT: tr(lang, 'submit'),
        T_FOOTER: tr(lang, 'footer')
    };
    // Every value is escaped on the way in, so the template needs no filters and
    // a placeholder that lands in an attribute is as safe as one in a text node.
    return template.replace(/\{\{([A-Z_]+)\}\}/g, (whole, key) =>
        (Object.prototype.hasOwnProperty.call(values, key) ? escapeHtml(values[key]) : whole));
}

/**
 * The refusal page.
 *
 * The one piece of markup in this file. It stays here rather than becoming a
 * second template because it is a shell with no form and no state, and it
 * borrows every colour from `login.css` through the same class names, so
 * nothing is hardcoded here either.
 */
function renderError(lang, heading, message) {
    return '<!DOCTYPE html>\n'
        + `<html lang="${escapeHtml(STRINGS[lang] ? STRINGS[lang].htmlLang : 'en')}">\n`
        + '<head>\n<meta charset="utf-8">\n'
        + '<meta name="viewport" content="width=device-width, initial-scale=1">\n'
        + `<title>${escapeHtml(heading)}</title>\n`
        + `<link rel="stylesheet" href="${CSS_PATH}">\n`
        + '</head>\n<body class="auth-body">\n<main class="auth-shell">\n'
        + '<section class="auth-card">\n'
        + `<h1 class="auth-title">${escapeHtml(heading)}</h1>\n`
        + `<p class="auth-error">${escapeHtml(message)}</p>\n`
        + '</section>\n</main>\n'
        + `<footer class="auth-brand" aria-label="${escapeHtml(tr(lang, 'footer'))}">\n`
        + `<img class="auth-brand-mark" src="${MARK_PATH}" alt="" width="20" height="20">\n`
        + '<span class="auth-brand-word" aria-hidden="true">Aegis</span>\n'
        + '</footer>\n</body>\n</html>\n';
}

function sendHtml(res, status, body, extraHeaders) {
    const headers = Object.assign({
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Length': Buffer.byteLength(body),
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        'X-Frame-Options': 'DENY',
        // The `next` path rides in the URL; no other origin needs to read it.
        // `same-origin` and not `no-referrer`: under `no-referrer` a browser
        // posts this page's own form with `Origin: null`, and fromOwnOrigin
        // can then only fall back on the fetch metadata.
        'Referrer-Policy': 'same-origin',
        'Cross-Origin-Opener-Policy': 'same-origin',
        // The login page loads its own stylesheet, font and images, and posts
        // to its own origin. Nothing else, so nothing else is allowed. Still no
        // script-src: the page runs none.
        'Content-Security-Policy': "default-src 'none'; style-src 'self'; img-src 'self'; font-src 'self'; "
            + "form-action 'self'; base-uri 'none'; frame-ancestors 'none'"
    }, extraHeaders || {});
    res.writeHead(status, headers);
    res.end(body);
}

function redirect(res, location, extraHeaders) {
    res.writeHead(302, Object.assign({
        Location: location,
        'Content-Length': 0,
        'Cache-Control': 'no-store'
    }, extraHeaders || {}));
    res.end();
}

/**
 * Whether this request arrived over TLS, taken from the socket.
 *
 * From the socket and not from the project record on purpose. The two can
 * disagree — a record that says TLS while the listener came up plain would put
 * `Secure` on a cookie the browser then refuses to send back, and login would
 * fail with nothing to point at. The socket cannot be wrong about itself.
 *
 * No `X-Forwarded-Proto`, for the same reason the lockout counter ignores
 * `X-Forwarded-For`: nothing forwards to this port, so the header could only
 * arrive from the client, and trusting it would let anyone claim TLS.
 */
function isSecure(req) {
    return Boolean(req && req.socket && req.socket.encrypted);
}

/**
 * `Secure` only when the connection is one, which is what makes it safe to set
 * at all: on a plain-HTTP site the browser would never send the cookie back and
 * login would break outright. See the file header.
 */
function sessionCookie(name, token, maxAgeSeconds, secure) {
    return `${name}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSeconds}`
        + (secure ? '; Secure' : '');
}

function csrfCookie(name, token, secure) {
    // Readable by script is irrelevant here: the page runs no script, and the
    // value only has to be something a cross-site form cannot know.
    return `${name}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=1800`
        + (secure ? '; Secure' : '');
}

/**
 * Clears the shared cookie names a browser may still hold, on the first
 * response it gets from a protected site. They carry no authority any more, so
 * this is housekeeping: it stops a dead session riding along on every request.
 * Wraps `writeHead` so it reaches every answer, the proxied ones included.
 */
function clearLegacyCookies(req, res) {
    const stale = LEGACY_COOKIES.filter((n) => readCookie(req, n) !== null);
    if (stale.length === 0 || typeof res.writeHead !== 'function') return;
    const clears = stale.map((n) => sessionCookie(n, '', 0, true));
    const writeHead = res.writeHead;
    res.writeHead = function (status, ...rest) {
        const at = rest.findIndex((x) => x && typeof x === 'object' && !Array.isArray(x));
        if (at >= 0) {
            // Upstream headers arrive lowercase, ours capitalised. Node applies
            // them one key at a time once a header was set with `setHeader`
            // (HSTS), so two spellings of Set-Cookie replace each other and the
            // application's cookies would be lost. Fold every spelling, and any
            // already set on the response, into one key.
            const headers = {};
            const cookies = [];
            for (const key of Object.keys(rest[at])) {
                if (/^set-cookie$/i.test(key)) cookies.push(...[].concat(rest[at][key]));
                else headers[key] = rest[at][key];
            }
            const had = typeof res.getHeader === 'function' ? res.getHeader('set-cookie') : undefined;
            headers['Set-Cookie'] = [].concat(had || [], cookies, clears);
            rest[at] = headers;
        } else if (typeof res.setHeader === 'function') {
            const had = typeof res.getHeader === 'function' ? res.getHeader('Set-Cookie') : undefined;
            res.setHeader('Set-Cookie', [].concat(had || [], clears));
        }
        return writeHead.call(res, status, ...rest);
    };
}

/** Equal and non-empty, compared in constant time. */
function sameToken(a, b) {
    const x = Buffer.from(String(a || ''), 'utf8');
    const y = Buffer.from(String(b || ''), 'utf8');
    return x.length > 0 && x.length === y.length && crypto.timingSafeEqual(x, y);
}

function readCookie(req, name) {
    const header = (req.headers && req.headers.cookie) || '';
    for (const part of String(header).split(';')) {
        const eq = part.indexOf('=');
        if (eq < 0) continue;
        if (part.slice(0, eq).trim() === name) return part.slice(eq + 1).trim();
    }
    return null;
}

/**
 * Whether the token a form sent matches any value the request carries for the
 * CSRF cookie `name`, not only the first one.
 *
 * A browser sends every cookie of that name it holds, the one with the longest
 * path first. A sibling site on the same host cannot overwrite the HttpOnly
 * cookie, but it can add one under `Path=/__aegis`, which then comes first.
 * Matching the first value only let that planted cookie refuse every genuine
 * sign-in and sign-out until the browser closed. Accepting any value gives the
 * sibling nothing: its forged form is already refused by fromOwnOrigin.
 */
function csrfMatches(req, name, sent) {
    if (!sent) return false;
    const header = (req.headers && req.headers.cookie) || '';
    let hit = false;
    for (const part of String(header).split(';')) {
        const eq = part.indexOf('=');
        if (eq < 0 || part.slice(0, eq).trim() !== name) continue;
        // Every value compared, so the time taken does not say which matched.
        if (sameToken(sent, part.slice(eq + 1).trim())) hit = true;
    }
    return hit;
}

/** The body, or null when it is absent, oversized or unreadable. */
function readBody(req, limit) {
    return new Promise((resolve) => {
        let size = 0;
        let settled = false;
        const chunks = [];
        const finish = (value) => { if (!settled) { settled = true; resolve(value); } };
        req.on('data', (chunk) => {
            size += chunk.length;
            if (size > limit) {
                // A form this big is not a form. Stop reading rather than buffer it.
                finish(null);
                req.destroy();
                return;
            }
            chunks.push(chunk);
        });
        req.on('end', () => finish(Buffer.concat(chunks).toString('utf8')));
        req.on('error', () => finish(null));
        req.on('aborted', () => finish(null));
    });
}

/* ------------------------------------------------------------------ */
/* the gate                                                            */
/* ------------------------------------------------------------------ */

function serveAsset(req, res, asset) {
    const buf = readPageBytes(asset.file);
    if (buf === null) return sendHtml(res, 500, 'asset missing');
    res.writeHead(200, {
        'Content-Type': asset.type,
        'Content-Length': buf.length,
        'Cache-Control': 'no-cache',
        'X-Content-Type-Options': 'nosniff',
        'Cross-Origin-Resource-Policy': 'same-origin'
    });
    res.end(req.method === 'HEAD' ? undefined : buf);
}

/**
 * A method name, safe to put in a log line.
 *
 * The value comes off disk and the admin route whitelists what it writes, but a
 * hand-edited `projects.json` is exactly the case this log line exists for, so
 * it is quoted and clipped rather than trusted to be a word.
 */
function describeMethod(method) {
    const raw = String(method === undefined || method === null ? '' : method);
    const clipped = raw.slice(0, 40).replace(/[^ -~]/g, '?');
    return JSON.stringify(clipped) + (raw.length > 40 ? ' (clipped)' : '');
}

function notFound(res) {
    const body = 'Not found';
    res.writeHead(404, {
        'Content-Type': 'text/plain; charset=utf-8',
        'Content-Length': Buffer.byteLength(body),
        'X-Content-Type-Options': 'nosniff'
    });
    res.end(body);
}

function loginPage(res, status, ctx, opts) {
    const csrf = opts.csrf || newToken();
    const body = renderLogin({
        lang: ctx.lang,
        siteName: ctx.siteName,
        next: opts.next,
        error: opts.error,
        csrf,
        username: opts.username
    });
    if (body === null) {
        // The template is part of the install. Missing it is not a reason to
        // start serving the site.
        return sendHtml(res, 500,
            renderError(ctx.lang, tr(ctx.lang, 'errUnavailableTitle'), tr(ctx.lang, 'errUnavailable')));
    }
    return sendHtml(res, status, body,
        Object.assign({ 'Set-Cookie': csrfCookie(ctx.cookies.csrf, csrf, ctx.secure === true) }, opts.headers));
}

/**
 * The sign-out confirmation: one button that posts back with a CSRF token.
 *
 * Signing out changes state and writes a journal event, so it takes the same
 * double submit as the login. A link or an image from another site reaches
 * this page with a GET and only sees the question. Same shell and classes as
 * `renderError`, no script.
 */
function renderLogout(lang, siteName, csrf, error) {
    return '<!DOCTYPE html>\n'
        + `<html lang="${escapeHtml(STRINGS[lang] ? STRINGS[lang].htmlLang : 'en')}">\n`
        + '<head>\n<meta charset="utf-8">\n'
        + '<meta name="viewport" content="width=device-width, initial-scale=1">\n'
        + '<meta name="robots" content="noindex, nofollow">\n'
        + `<title>${escapeHtml(tr(lang, 'signOutTitle'))} | ${escapeHtml(siteName)}</title>\n`
        + `<link rel="stylesheet" href="${CSS_PATH}">\n`
        + '</head>\n<body class="auth-body">\n<main class="auth-shell">\n'
        + '<section class="auth-card" aria-labelledby="auth-title">\n'
        + `<h1 class="auth-title" id="auth-title">${escapeHtml(tr(lang, 'signOutTitle'))}</h1>\n`
        + `<p class="auth-subtitle">${escapeHtml(tr(lang, 'signOutPrompt', siteName))}</p>\n`
        + `<form class="auth-form" method="post" action="${LOGOUT_PATH}">\n`
        + `<input type="hidden" name="csrf" value="${escapeHtml(csrf)}">\n`
        + `<p class="auth-error" role="alert">${escapeHtml(error || '')}</p>\n`
        + `<button class="auth-submit" type="submit">${escapeHtml(tr(lang, 'signOutSubmit'))}</button>\n`
        + '</form>\n</section>\n</main>\n'
        + `<footer class="auth-brand" aria-label="${escapeHtml(tr(lang, 'footer'))}">\n`
        + `<img class="auth-brand-mark" src="${MARK_PATH}" alt="" width="20" height="20">\n`
        + '<span class="auth-brand-word" aria-hidden="true">Aegis</span>\n'
        + '</footer>\n</body>\n</html>\n';
}

function logoutPage(res, status, ctx, error) {
    const csrf = newToken();
    return sendHtml(res, status, renderLogout(ctx.lang, ctx.siteName, csrf, error),
        { 'Set-Cookie': csrfCookie(ctx.cookies.csrf, csrf, ctx.secure === true) });
}

/** The scheme, host and port of an origin, normalised, or null. */
function originKey(value) {
    try {
        const u = new URL(value);
        if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
        return `${u.protocol}//${u.hostname}:${u.port || (u.protocol === 'https:' ? '443' : '80')}`;
    } catch (e) {
        return null;
    }
}

/**
 * Whether a form was posted by a page of this very site.
 *
 * The double-submit token alone does not hold on a shared host. Cookies ignore
 * the port, so every other site on this host is "same site" for the browser: a
 * page there can plant this site's CSRF cookie and post the matching field, and
 * its server can fetch this site's form for a genuine pair. What it cannot do is
 * make the visitor's browser send this site's origin. So the `Origin` header,
 * which every current browser sends on a form POST, has to be this site's
 * scheme, host and port exactly.
 *
 * `Origin: null` says nothing either way: a sandboxed page sends it, and so
 * does a page of this very site under `Referrer-Policy: no-referrer` (Chromium,
 * checked in a browser). It is treated as absent, so `Sec-Fetch-Site` decides,
 * and a null origin with no fetch metadata is refused.
 *
 * Without `Origin`, `Sec-Fetch-Site` decides when present: only `same-origin`
 * or `none` (typed by the user) pass. With neither header the client is not a
 * browser, and a non-browser client is not a CSRF vector: it holds no
 * visitor's cookies. The host compared against is the one the browser asked
 * for; a forged `Host` only changes which origin the forger must also forge.
 */
function fromOwnOrigin(req) {
    const headers = req.headers || {};
    const origin = headers.origin;
    const site = headers['sec-fetch-site'];
    if (origin !== undefined && String(origin).trim() !== 'null') {
        const host = headers.host;
        if (!host) return false;
        const own = originKey(`${isSecure(req) ? 'https' : 'http'}://${host}`);
        return own !== null && originKey(String(origin)) === own;
    }
    if (site !== undefined) return site === 'same-origin' || site === 'none';
    // An opaque origin with no fetch metadata to vouch for it.
    return origin === undefined;
}

/**
 * The sign-out itself, on a POST whose token matches its cookie. Anything else
 * closes nothing and shows the confirmation again with a fresh token.
 */
async function handleLogout(req, res, ctx, token, session) {
    const raw = await readBody(req, BODY_LIMIT);
    const sent = new URLSearchParams(raw === null ? '' : raw).get('csrf') || '';
    if (!fromOwnOrigin(req) || !csrfMatches(req, ctx.cookies.csrf, sent)) {
        logoutPage(res, 400, ctx, tr(ctx.lang, 'errSignOutForm'));
        return true;
    }
    if (token) sessions.delete(token);
    if (session) audit(ctx.slug, ctx.projectId, 'logout', session.login || session.username, clientIp(req));
    redirect(res, LOGIN_PATH, { 'Set-Cookie': sessionCookie(ctx.cookies.session, '', 0, ctx.secure) });
    return true;
}

/**
 * Intercepts a request to a deployed site.
 *
 * Returns true when the request is finished and the caller must not serve
 * anything, false when it is authenticated and the file server should proceed.
 * Returns a promise on the login POST and on a signed-in write (any method but
 * GET, HEAD, OPTIONS), which waits for the directory; the caller handles both.
 */
function gate(req, res, { slug, tenantPaths, project, root, viaRouterHostName }) {
    const projectId = project && project.id;
    const siteName = (project && (project.name || project.id)) || 'site';
    const pathOnly = String(req.url || '/').split('?')[0];
    const reserved = pathOnly === '/__aegis' || pathOnly.startsWith(PREFIX);

    if (!projectId) {
        // Without an id there is no record to consult, so there is no way to
        // know whether this site is protected. Refuse instead of guessing.
        sendHtml(res, 503, renderError('en', 'Unavailable', 'This site is not configured.'));
        return true;
    }

    const method = methodFor(slug, tenantPaths, projectId);

    // One year, no `includeSubDomains`, no `preload`: it binds this host name
    // and nothing under it. Only for a protected site, on a secure request that
    // was routed by the project's own name; see the file header for why never
    // `host:port`. An open site is the operator's to pin or not.
    if (method !== authMethods.NONE && isSecure(req) && viaRouterHostName && typeof res.setHeader === 'function') {
        res.setHeader('Strict-Transport-Security', 'max-age=31536000');
    }

    if (method === authMethods.NONE) {
        // The release and notices routes are the site server's, and an open
        // site hides nothing behind them that the site itself does not show.
        if (isSitePath(pathOnly)) return false;
        if (pathOnly === siteNotices.SCRIPT_PATH && (req.method === 'GET' || req.method === 'HEAD')) {
            serveAsset(req, res, ASSETS[pathOnly]);
            return true;
        }
        // The prefix is reserved even here, so that turning protection on later
        // cannot be shadowed by a file the repository already contains.
        if (reserved) { notFound(res); return true; }
        return false;
    }

    const lang = pickLang(req);
    const ctx = {
        slug, tenantPaths, projectId, siteName, lang, secure: isSecure(req),
        cookies: cookieNames(slug, projectId)
    };
    if (ctx.secure) clearLegacyCookies(req, res);

    // Served before the directory is consulted: they carry nothing secret, and
    // the refusal page below needs them to be legible. The site icon is the one
    // file read out of the site itself; siteIcon.js says what keeps that to an
    // image inside the site.
    if (req.method === 'GET' || req.method === 'HEAD') {
        if (Object.prototype.hasOwnProperty.call(ASSETS, pathOnly)) {
            serveAsset(req, res, ASSETS[pathOnly]);
            return true;
        }
        if (pathOnly === ICON_PATH) {
            siteIcon.serve(req, res, { root, siteName });
            return true;
        }
    }

    // A protected site is never served over a clear socket. Refused before the
    // directory is consulted and before any form or cookie exists: a password
    // typed into a page loaded in clear is already lost.
    if (!isSecure(req)) {
        const plainLang = pickLang(req);
        // A configuration fault and no visitor's doing, and it fires on every
        // plain request, assets included: no journal entry, one line an hour.
        warnNotTls(slug, projectId);
        sendHtml(res, 503,
            renderError(plainLang, tr(plainLang, 'errUnavailableTitle'), tr(plainLang, 'errNotTls')));
        return true;
    }

    // Which door this site opens. `none` returned above; every method this
    // build cannot run stops here, before the code that assumes the directory
    // is the one in use. A record naming a method from a newer Aegis, or one
    // typed by hand into projects.json, is a misconfiguration and refusing is
    // the only reading of it that cannot publish the site by accident.
    if (method !== authMethods.LDAP) {
        console.warn(`[Deploy] ${slug}/${projectId}: refused, authentication method ${describeMethod(method)} is not one this build can serve`);
        sendHtml(res, 503,
            renderError(lang, tr(lang, 'errUnavailableTitle'), tr(lang, 'errUnavailable')));
        return true;
    }

    const config = configFor(slug, tenantPaths);
    if (!config) {
        // Fail closed. Marked protected and no directory to check against means
        // nobody gets in, including whoever forgot to configure it.
        console.warn(`[Deploy] ${slug}/${projectId}: refused, site is protected but no directory is configured`);
        sendHtml(res, 503,
            renderError(lang, tr(lang, 'errUnavailableTitle'), tr(lang, 'errUnavailable')));
        return true;
    }

    // A program's access token (siteTokens.js). Checked after the TLS refusal
    // above, so a token never crosses the network in clear, and before any
    // session is used: a token request is answered here or proxied as the token,
    // never as whoever's session cookie happens to ride along. No CSRF check: no
    // cookie is involved, so a browser cannot send one on someone's behalf.
    const bearer = typeof req.headers.authorization === 'string'
        ? /^Bearer\s+(\S+)\s*$/i.exec(req.headers.authorization) : null;
    const token = readCookie(req, ctx.cookies.session);
    const session = sessionFor(token, slug, projectId);
    // A signed-in browser whose own application uses bearer values sends one
    // too: it is that application's, unless it has the shape of a program token.
    if (bearer && (siteTokens.TOKEN_RE.test(bearer[1]) || !session)) return tokenGate(req, res, ctx, bearer[1], pathOnly);

    if (pathOnly === LOGOUT_PATH) {
        if (req.method === 'POST') return handleLogout(req, res, ctx, token, session);
        // Any other method only asks. Nobody signed in has nothing to confirm.
        if (!session) { redirect(res, LOGIN_PATH); return true; }
        logoutPage(res, 200, ctx);
        return true;
    }

    if (pathOnly === LOGIN_PATH) {
        if (req.method === 'GET' || req.method === 'HEAD') {
            const next = safeNext(new URLSearchParams(String(req.url || '').split('?')[1] || '').get('next'));
            if (session) { redirect(res, next); return true; }
            loginPage(res, 200, ctx, { next, error: '', username: '' });
            return true;
        }
        if (req.method === 'POST') return handleLogin(req, res, ctx, config);
        notFound(res);
        return true;
    }

    // The one thing core owes an application that manages its own roles: who is
    // reading it, and whether Aegis considers them this site's administrator.
    //
    // This exists so that Aegis does not grow a permissions console per
    // deployed application. The operator names the administrator here; the
    // application asks this endpoint and builds whatever panel it wants. The
    // traffic is one way, as everywhere else in the extension seam: the site
    // reads a fact, and can write nothing back.
    //
    // Only ever served on a protected site. An unprotected one answers 404 on
    // the whole reserved prefix, above, which is the honest answer -- there is
    // no directory identity behind an unprotected site to report. An
    // application should read any non-200 as "no Aegis identity here".
    //
    // `no-store`, because a cached answer is a stale role, and shared caches
    // must never hand one visitor's identity to the next.
    if (pathOnly === WHOAMI_PATH) {
        if (req.method !== 'GET' && req.method !== 'HEAD') { notFound(res); return true; }
        const body = session
            ? {
                authenticated: true,
                login: session.login || session.username || '',
                name: session.user || session.login || session.username || '',
                sid: session.sid || '',
                admin: session.admin === true
            }
            : { authenticated: false };
        const json = JSON.stringify(body);
        res.writeHead(session ? 200 : 401, {
            'Content-Type': 'application/json; charset=utf-8',
            'Content-Length': Buffer.byteLength(json),
            'Cache-Control': 'no-store',
            'X-Content-Type-Options': 'nosniff'
        });
        res.end(req.method === 'HEAD' ? undefined : json);
        if (session) served(session, false);
        return true;
    }

    const write = !READ_METHODS.has(req.method);

    // A write waits for the directory before it goes anywhere, the site's own
    // reserved routes included: see recheckWrite. A read keeps the timer.
    if (session && write && (isSitePath(pathOnly) || !reserved)) {
        return recheckWrite(session, token, ctx, config).then((outcome) => {
            if (outcome === 'refused') {
                sendHtml(res, 403, renderError(lang, tr(lang, 'errNoGrantTitle'), tr(lang, 'errForbidden')));
                return true;
            }
            if (outcome === 'unanswered') {
                sendHtml(res, 503, renderError(lang, tr(lang, 'errDirectoryTitle'), tr(lang, 'errDirectory')));
                return true;
            }
            if (isSitePath(pathOnly)) return served(session, false);
            return served(session, admit(req, res, session, ctx, pathOnly));
        });
    }

    // Past the door only: which commits a protected site runs, and what it
    // says to its visitors, is not for somebody who has not signed in. Without
    // a session it is a reserved path like any other, and answers 404.
    //
    // A read here does not slide the idle window: the notices script polls
    // every two minutes and the release check on its own timer, so a tab left
    // open would otherwise keep its session alive for the whole 8 h cap.
    if (session && isSitePath(pathOnly)) return false;

    if (reserved) { notFound(res); return true; }

    if (session) {
        // Fires at most once per interval and never blocks: see maybeRevalidate.
        maybeRevalidate(session, token, ctx, config);
        return served(session, admit(req, res, session, ctx, pathOnly));
    }

    // Everything else on a protected site: send them to the form, remembering
    // where they were headed.
    redirect(res, `${LOGIN_PATH}?next=${encodeURIComponent(safeNext(req.url || '/'))}`);
    return true;
}

/**
 * The last question for a visitor past the door: the site's own rules. True
 * when the request was refused here, false when the file server takes over.
 */
function admit(req, res, session, ctx, pathOnly) {
    const { slug, tenantPaths, projectId, lang } = ctx;
    // The site's own rules, after the door and before the files. The visitor
    // is past the gate here, so this answers the second question: not "may you
    // be in this building" but "may you have this room".
    //
    // Answered here rather than handed to the application, because an
    // application that forgets the check serves the data and the omission is
    // invisible. This one cannot be forgotten: the request never reaches the
    // application at all.
    const policy = policyFor(slug, tenantPaths, projectId);
    // The site administrator holds every resource the site declares. The tick
    // is carried by a named person and never by a group (`a group can never
    // confer admin`), so this is a decision taken about one person, not a door
    // a group membership opens. Without it, the person Aegis names to run the
    // site would have to be named again under each resource, and would find a
    // room locked the day the site added one. A demotion lands with the
    // revalidation that clears `session.admin`.
    if (policy.rules.length && session.admin !== true) {
        const auth = authRecordFor(slug, tenantPaths, projectId) || {};
        const seen = accessPolicy.verdict({
            rules: policy.rules,
            grants: auth.grants || {},
            groups: session.groups,
            sid: session.sid,
            rawUrl: req.url,
            // The same matcher the site door uses, handed in rather than
            // reimplemented: a directory answers full distinguished names and
            // an operator types a plain one, and the two questions must never
            // disagree about what counts as being in a group.
            groupMatches: groupAllowed
        });
        if (!seen.allowed) {
            // Named in the log and not on the page. The visitor is told which
            // access they lack, because asking an administrator for it is
            // their next move; the log carries who they are, which is the half
            // the page has no business repeating back.
            console.warn(`[Deploy] ${slug}/${projectId}: ${safeLog(session.username)} refused `
                + `${safeLog(pathOnly)} (needs ${safeLog(seen.resource || 'an unreadable path')})`);
            sendHtml(res, 403, renderError(lang,
                tr(lang, 'errNoGrantTitle'), tr(lang, 'errNoGrant')));
            return true;
        }
    }
    return false;            // authenticated and entitled: the file server takes over
}

/**
 * Who the guard let through, for the one caller that has to tell somebody else.
 *
 * `gate` answers a boolean -- handled, or not -- because that is all the server
 * needs in order to decide whether to keep going. The reverse proxy needs more:
 * an application behind a protected site is served to a person this file has
 * already identified, and until now it had no way to learn who that was. A
 * deployed project with roles of its own had to put a second login in front of
 * one that had already run.
 *
 * A function, and not a field written onto the request context. `siteServer`
 * builds one context per LISTENER and hands the same object to every request
 * (`startSiteFor`), so an identity stored there would be the previous visitor's
 * on the next request -- the worst failure this whole file exists to prevent.
 * Reading the cookie a second time costs a map lookup and cannot be wrong in
 * that direction.
 *
 * Null has exactly one meaning: nobody was authenticated for this request. The
 * site is open, or its record names a method this build refuses, or the session
 * expired between the guard and this call. The caller must then send no
 * identity at all rather than an empty one, because an application reading an
 * empty header as a user is the failure that null is here to avoid.
 */
function sendJson(res, status, body, extraHeaders) {
    res.writeHead(status, Object.assign({
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff'
    }, extraHeaders || {}));
    res.end(JSON.stringify(body));
}

const tokenRefusals = new Map();

/** One line a minute for the same refusal: an agent with an old token polls all day. */
function logTokenRefusal(line) {
    const now = Date.now();
    if (now - tokenRefusals.get(line) < 60 * 1000) return;
    if (tokenRefusals.size >= 1000) tokenRefusals.clear();
    tokenRefusals.set(line, now);
    console.warn(`[Deploy] ${line}`);
}

/**
 * A request carrying `Authorization: Bearer`. Returns true when answered here,
 * false when it may go on to the site as the token's name.
 *
 * Refusals are JSON and never a redirect: a program cannot follow a login form.
 * A value no token of this project carries counts against the address like a
 * bad password, on a count of its own: a program and the people behind the
 * same address do not lock each other out. A known token that is revoked,
 * expired or on a path it was not given is refused without counting: that is
 * an agent nobody updated, not someone guessing. A value without the shape of a
 * token cannot be a guess at one either: it is what a site's own page sends
 * once its session ended, and counting it would lock out a whole office.
 *
 * The token's name reaches the site on `req.aegisClient`, a property no client
 * can set; `siteServer.proxyTo` turns it into `X-Aegis-Client` after stripping
 * whatever the client sent under that name. Nothing here logs the value.
 */
function tokenGate(req, res, ctx, value, pathOnly) {
    const ip = clientIp(req);
    const counter = `token ${ip}`;
    const wait = lockRemaining(ctx.slug, ctx.projectId, counter);
    if (wait > 0) {
        sendJson(res, 429, { error: 'too_many_attempts' }, { 'Retry-After': String(wait) });
        return true;
    }
    const result = siteTokens.authenticate(ctx.tenantPaths, ctx.projectId, value, pathOnly, journalIp(ip));
    if (!result.ok) {
        if (siteTokens.TOKEN_RE.test(value)) {
            if (!result.matched) noteFailure(ctx.slug, ctx.projectId, counter);
            logTokenRefusal(`${ctx.slug}/${ctx.projectId}: access token refused from ${journalIp(ip)} (${result.matched ? result.reason : 'unknown_token'})`);
        }
        sendJson(res, 401, { error: 'unauthorized' }, { 'WWW-Authenticate': 'Bearer' });
        return true;
    }
    req.aegisClient = result.name;
    return false;
}

function identityFor(req, { slug, tenantPaths, project }) {
    const projectId = project && project.id;
    if (!projectId) return null;
    // A token request is the program, not a person, even with a cookie along.
    if (req && req.aegisClient) return null;
    if (methodFor(slug, tenantPaths, projectId) === authMethods.NONE) return null;

    const session = sessionFor(readCookie(req, cookieNames(slug, projectId).session), slug, projectId);
    if (!session) return null;

    // The resources of the site's manifest this visitor holds, by the same
    // rule the guard applies, so the application can show what is open without
    // asking anything back. The session cookie never reaches the application
    // (proxyTo strips it), so these headers are the only way it can know.
    const admin = session.admin === true;
    const declared = policyFor(slug, tenantPaths, projectId).resources || [];
    let resources = declared.slice();
    if (!admin) {
        const grants = (authRecordFor(slug, tenantPaths, projectId) || {}).grants || {};
        resources = declared.filter((r) => {
            const grant = grants[r];
            if (!grant) return false;
            const bySid = Boolean(session.sid) && (grant.users || []).some(
                (u) => u && u.sid && String(u.sid).toUpperCase() === String(session.sid).toUpperCase());
            return bySid || groupAllowed(grant.groups || [], session.groups || []);
        });
    }

    return {
        admin,
        resources,
        username: session.login || session.username || '',
        // The directory does not always answer with a display name. Falling back
        // to the account name keeps the header meaning "a person", never empty.
        user: session.user || session.login || session.username || '',
        groups: Array.isArray(session.groups) ? session.groups : []
    };
}

/**
 * The form submission. Always resolves true: whatever happens, this request is
 * answered here and no file is served.
 */
async function handleLogin(req, res, ctx, config) {
    const ip = clientIp(req);
    const raw = await readBody(req, BODY_LIMIT);
    const form = new URLSearchParams(raw === null ? '' : raw);

    const next = safeNext(form.get('next'));
    const username = String(form.get('username') || '').trim();
    const password = String(form.get('password') || '');
    const sentCsrf = String(form.get('csrf') || '');

    // From here on `password` is only ever passed to verify(). It is not logged,
    // not echoed into the form, and not part of any error.

    // One counter per account, whatever spelling was typed. Checked here,
    // before the CSRF check and before any bind: a locked account is never
    // put to the directory, and this refusal changes no counter.
    const who = normalizeUser(username);
    const locked = lockRemaining(ctx.slug, ctx.projectId, ip, who);
    if (locked > 0) {
        audit(ctx.slug, ctx.projectId, 'login_refused', who || username, ip, 'locked');
        // Through loginPage, so the form's new token and its cookie travel
        // together. Rendered with a token and no cookie, the first try after
        // the wait failed the CSRF check and counted as one more failure.
        loginPage(res, 429, ctx, {
            next, error: tr(ctx.lang, 'errLocked', locked), username,
            headers: { 'Retry-After': String(locked) }
        });
        return true;
    }

    // A form from any other origin, a sibling site on this host included, is
    // refused before its token is even compared: see fromOwnOrigin for why the
    // token alone does not hold here. Same answer and same count as a bad
    // token, so the refusal tells a forger nothing more.
    if (!fromOwnOrigin(req)) {
        noteFailure(ctx.slug, ctx.projectId, ip);
        audit(ctx.slug, ctx.projectId, 'login_refused', who || username, ip, 'cross_origin');
        loginPage(res, 400, ctx, { next, error: tr(ctx.lang, 'errSession'), username });
        return true;
    }

    // Double submit: a form posted from another origin cannot read the cookie,
    // so it cannot produce a matching field. Counted as a failure like any
    // other, because a real user never trips it twice.
    if (!csrfMatches(req, ctx.cookies.csrf, sentCsrf)) {
        noteFailure(ctx.slug, ctx.projectId, ip);
        audit(ctx.slug, ctx.projectId, 'login_refused', who || username, ip, 'bad_session');
        loginPage(res, 400, ctx, { next, error: tr(ctx.lang, 'errSession'), username });
        return true;
    }

    if (!username || !who || !password) {
        // Not counted against the lockout: an empty form is a slip, not a guess.
        // A name that normalises to nothing (`CORP\`) is an empty one too, and
        // would otherwise be one bucket shared by every such form.
        loginPage(res, 400, ctx, { next, error: tr(ctx.lang, 'errEmpty'), username });
        return true;
    }

    // One bind per account in flight. Without this, a burst of parallel posts
    // all pass the lock check above before the first failure is noted, and
    // every one of them is a bad password on the DC. The second post waits a
    // second, like any lock, and changes no counter.
    const flightKey = userKey(ctx.slug, who);
    if (inFlight.has(flightKey)) {
        audit(ctx.slug, ctx.projectId, 'login_refused', who, ip, 'locked');
        loginPage(res, 429, ctx, {
            next, error: tr(ctx.lang, 'errLocked', 1), username,
            headers: { 'Retry-After': '1' }
        });
        return true;
    }
    // Fail closed: an account the guard cannot count (the map is full of
    // accounts still inside their window) is not put to the directory.
    if (!trackUser(flightKey, Date.now())) {
        const wait = Math.ceil(LOCK_MS / 1000);
        audit(ctx.slug, ctx.projectId, 'login_refused', who, ip, 'locked');
        loginPage(res, 429, ctx, {
            next, error: tr(ctx.lang, 'errLocked', wait), username,
            headers: { 'Retry-After': String(wait) }
        });
        return true;
    }
    inFlight.add(flightKey);

    let result;
    try {
        try {
            result = await verify(config, username, password);
        } catch (e) {
            // verify() is documented never to throw. If it does anyway, that is an
            // upstream fault and not a reason to serve the site.
            result = { ok: false, error: 'ldap_protocol_error' };
        }
        result = result && typeof result === 'object' ? result : { ok: false, error: 'ldap_protocol_error' };

        // Against the account only when the directory answered about it. A DC
        // that is down or a TLS fault is no guess, and must not lock people
        // out. An unknown name counts like a known one, so the lock says
        // nothing about which accounts exist. Noted before the slot is freed,
        // so the next post for this account already sees the lock.
        if (!result.ok && COUNTED_REFUSALS.has(result.error)) {
            noteUserFailure(ctx.slug, ctx.projectId, who, await userPolicyFor(ctx, config));
        }
    } finally {
        inFlight.delete(flightKey);
        // The reservation made for this bind, if nothing was counted on it.
        const rec = failures.get(flightKey);
        if (rec && !rec.fails) failures.delete(flightKey);
    }

    if (!result.ok) {
        noteFailure(ctx.slug, ctx.projectId, ip);
        const refusal = VISITOR_REFUSAL[result.error] || CONFIG_REFUSAL[result.error] || DIRECTORY_REFUSAL;
        console.warn(`[Deploy] ${ctx.slug}/${ctx.projectId}: login refused for ${safeLog(username)} from ${journalIp(ip)} (${safeLog(result.error || 'unknown')})`);
        audit(ctx.slug, ctx.projectId, 'login_refused', who, ip, refusalReason(result.error));
        loginPage(res, refusal.status, ctx, {
            next,
            error: tr(ctx.lang, refusal.key),
            username
        });
        return true;
    }

    const groups = Array.isArray(result.groups) ? result.groups : [];
    const sid = String(result.sid || '');
    const allowedUsers = allowedUsersFor(ctx.slug, ctx.tenantPaths, ctx.projectId);
    const audience = audienceFor(ctx.slug, ctx.tenantPaths, ctx.projectId);

    // No SID, and people are named on this site. The direct-bind path reads the
    // entry best effort, so a directory that refuses that read leaves the one
    // field a named person is matched on empty -- and an empty field must not
    // quietly fall through to the group check and let somebody in on a rule
    // that was not the one the operator wrote. Refused, and logged as its own
    // cause: "not in the list" and "could not read your identity" send an
    // administrator to two very different places.
    if (!sid && allowedUsers.length) {
        noteFailure(ctx.slug, ctx.projectId, ip);
        audit(ctx.slug, ctx.projectId, 'login_refused', who, ip, 'identity_unreadable');
        console.warn(`[Deploy] ${ctx.slug}/${ctx.projectId}: login refused for ${safeLog(username)} from ${journalIp(ip)} (no objectSid returned; the service account may not be able to read it)`);
        loginPage(res, 403, ctx, { next, error: tr(ctx.lang, 'errForbidden'), username });
        return true;
    }

    const verdict = accessFor(
        allowedGroupsFor(ctx.slug, ctx.tenantPaths, ctx.projectId),
        allowedUsers, audience, groups, sid);
    if (!verdict.allowed) {
        // Authenticated but not entitled. Counted, because probing a list is a
        // way of enumerating accounts.
        noteFailure(ctx.slug, ctx.projectId, ip);
        console.warn(`[Deploy] ${ctx.slug}/${ctx.projectId}: login refused for ${safeLog(username)} from ${journalIp(ip)} (not_allowed)`);
        audit(ctx.slug, ctx.projectId, 'login_refused', who, ip, 'not_in_group');
        loginPage(res, 403, ctx, { next, error: tr(ctx.lang, 'errForbidden'), username });
        return true;
    }

    clearFailures(ctx.slug, ctx.projectId, ip, who);
    const token = newToken();
    const everyMs = Number(config && config.revalidateMinutes) * 60 * 1000;
    const login = String(result.login || username);
    const now = Date.now();
    sessions.set(token, {
        slug: ctx.slug,
        projectId: ctx.projectId,
        username,
        login,
        user: result.displayName || login,
        groups,
        sid,
        admin: verdict.admin,
        // For the dashboard's session list only; never a key for anything.
        ip,
        loginAt: now,
        lastSeen: now,
        expiresAt: now + SESSION_MS,
        // Just checked, by the login itself. The first re-check is a full
        // interval away rather than on the next request.
        nextCheckAt: everyMs > 0 ? now + everyMs : Infinity
    });
    console.log(`[Deploy] ${ctx.slug}/${ctx.projectId}: site login by ${safeLog(username)}${verdict.admin ? ' (site administrator)' : ''} from ${journalIp(ip)}`);
    audit(ctx.slug, ctx.projectId, 'login', login, ip);
    redirect(res, next, { 'Set-Cookie': sessionCookie(ctx.cookies.session, token, Math.floor(SESSION_MS / 1000), ctx.secure) });
    return true;
}

/**
 * Asks the directory whether a logged-in user is still entitled, in the
 * background.
 *
 * A session carries the group list from the moment of login and nothing after
 * that notices the user being taken out of the group. Re-checking closes that,
 * but not by making the check part of the request: `gate` is synchronous on
 * every path except the form POST, and that is what keeps the static path
 * unchanged for the sites that are not protected at all. Blocking a page load
 * on a domain controller would be paid by every request to every protected
 * site, to catch a change that happens rarely.
 *
 * So the request that trips the timer goes through with the list it has, and
 * the next ones see the new verdict. The exposure is a few requests, against
 * the whole eight-hour session before this existed.
 *
 * The three outcomes, and why:
 *
 * - The directory answers and the user is no longer in an allowed group: the
 *   session is dropped and the next request lands on the login form.
 * - The directory answers and the user is still entitled: the group list is
 *   refreshed, so a later narrowing of `allowedGroups` is judged on current
 *   membership.
 * - The directory does not answer: the session is KEPT. A domain controller
 *   that is unreachable for a minute must not empty every protected site at
 *   once, and an operator who wants someone out now has the Protect switch and
 *   `dropSessions`, both of which are immediate.
 *
 * `revalidateMinutes: 0` turns this off. A directory with no service account
 * is searched anonymously, as `ldap.lookup` does; where the controller refuses
 * that search, every attempt takes the third branch and the session is kept.
 *
 * Reads only. A write does not wait for the timer: see `recheckWrite`.
 */
function maybeRevalidate(session, token, ctx, config) {
    if (!recheckable(session, config)) return;
    if (session.revalidating) return;
    if (Date.now() < (session.nextCheckAt || 0)) return;
    revalidate(session, token, ctx, config);
}

function revalidateEveryMs(config) {
    const everyMs = Number(config && config.revalidateMinutes) * 60 * 1000;
    return Number.isFinite(everyMs) && everyMs > 0 ? everyMs : 0;
}

/**
 * Whether the directory can be asked about this session at all. Off when the
 * operator set `revalidateMinutes: 0`; off for a session minted before
 * usernames were stored, which has nobody to ask about.
 */
function recheckable(session, config) {
    return revalidateEveryMs(config) > 0 && !!session.username;
}

/**
 * Whether a write waits for the directory before it is let through.
 *
 * A read trusts the group list for up to one interval, because blocking every
 * page load on a domain controller is too high a price for a rare change. A
 * write is the other way round: it is what a removed user could still do harm
 * with, and it is rare enough that one directory round trip on it costs little.
 * So a write asks first, whatever `nextCheckAt` says, and three answers follow:
 *
 * - `kept`: still entitled, the write goes on with the refreshed list.
 * - `refused`: no longer entitled, or closed meanwhile by an administrator.
 *   The session is dropped and the write answers 403.
 * - `unanswered`: the directory could not say. The write answers 503 and is
 *   not proxied; the session is KEPT, so reads go on as `maybeRevalidate`
 *   describes and the write can be tried again.
 * - The directory answers that the account no longer exists
 *   (`ldap_user_not_found`): that is a verdict, not a silence, so it is
 *   `refused` too. Only here: on the read timer it stays "no answer", so a
 *   filter mistake cannot empty a site in the background.
 *
 * `revalidateMinutes: 0` turns off the read timer and nothing else: writes are
 * still checked. The one exemption is a directory `ldap.lookup` refuses before
 * opening a socket (`writesRecheckable`): failing closed there would forbid
 * every write on the site for good, which is a configuration fault and not a
 * verdict. The Authentication panel warns about it (`writeRecheck: false`).
 */
function recheckWrite(session, token, ctx, config) {
    if (!session.username || !writesRecheckable(config)) return Promise.resolve('kept');
    return revalidate(session, token, ctx, config).then((outcome) => {
        if (outcome === 'missing') {
            sessions.delete(token);
            console.warn(`[Deploy] ${ctx.slug}/${ctx.projectId}: session dropped for ${safeLog(session.username)} from ${journalIp(session.ip)} (account not found or not readable by the directory bind)`);
            audit(ctx.slug, ctx.projectId, 'revalidation_refused', session.login || session.username, session.ip, 'account_not_found');
            return 'refused';
        }
        return sessions.get(token) === session ? outcome : 'refused';
    });
}

/**
 * Whether `ldap.lookup` can run on this configuration at all. The same
 * preconditions it checks before opening a socket: a DN-shaped
 * `userDnTemplate` naming `{username}` (read by a base search, no base DN or
 * filter needed), or else a base DN and a user filter; and either a bind DN
 * with its password or no bind DN, which is an anonymous search. Anything else
 * is refused before a socket opens, so nothing can ever answer.
 */
function writesRecheckable(config) {
    if (!config) return false;
    const template = String(config.userDnTemplate || '').trim();
    if (require('./ldap').isDnTemplate(template)) {
        if (!template.includes('{username}')) return false;
    } else if (!String(config.baseDn || '').trim() || !String(config.userFilter || '').trim()) {
        return false;
    }
    const bindDn = String(config.bindDn || '').trim();
    const bindPassword = config.bindPassword === undefined || config.bindPassword === null ? '' : String(config.bindPassword);
    return !(bindDn && !bindPassword);
}

/**
 * One question to the directory about one session. Resolves `kept`, `refused`,
 * `missing` (the directory says the account does not exist; the session is not
 * touched here) or `unanswered`, and never rejects. At most one is in flight
 * per session: a second caller gets the promise already running.
 */
function revalidate(session, token, ctx, config) {
    if (session.revalidating) return session.revalidating;
    const everyMs = revalidateEveryMs(config);
    const retryMs = everyMs > 0 ? Math.min(everyMs, REVALIDATE_RETRY_MS) : REVALIDATE_RETRY_MS;

    const running = Promise.resolve()
        .then(() => lookup(config, session.username))
        .then((result) => {
            if (!result || result.ok !== true) {
                session.nextCheckAt = Date.now() + retryMs;
                return result && result.error === 'ldap_user_not_found' ? 'missing' : 'unanswered';
            }
            const groups = Array.isArray(result.groups) ? result.groups : [];
            // `lookup` searches rather than binding, so it reads the entry and
            // its SID directly. Falling back to the session's own SID keeps a
            // session minted before this field existed from being dropped for
            // having no identity to re-check.
            const sid = String(result.sid || session.sid || '');
            const verdict = accessFor(
                allowedGroupsFor(ctx.slug, ctx.tenantPaths, ctx.projectId),
                allowedUsersFor(ctx.slug, ctx.tenantPaths, ctx.projectId),
                audienceFor(ctx.slug, ctx.tenantPaths, ctx.projectId),
                groups, sid);
            if (!verdict.allowed) {
                sessions.delete(token);
                console.warn(`[Deploy] ${ctx.slug}/${ctx.projectId}: session dropped for ${safeLog(session.username)} from ${journalIp(session.ip)} (no longer allowed)`);
                audit(ctx.slug, ctx.projectId, 'revalidation_refused', session.login || session.username, session.ip, 'not_in_group');
                return 'refused';
            }
            session.groups = groups;
            session.sid = sid;
            session.login = String(result.login || session.login || session.username || '');
            // Demotion takes effect on the same timer as removal. An operator
            // who unticks Administrator has said something about now, not about
            // the next eight hours.
            session.admin = verdict.admin;
            session.nextCheckAt = Date.now() + everyMs;
            return 'kept';
        })
        .catch(() => {
            session.nextCheckAt = Date.now() + retryMs;
            return 'unanswered';
        })
        .then((outcome) => { session.revalidating = null; return outcome; });
    session.revalidating = running;
    return running;
}

/** Drops every session of a project, or of a whole tenant. Used on delete. */
function dropSessions(slug, projectId) {
    for (const [token, s] of sessions) {
        if (s.slug === slug && (!projectId || s.projectId === projectId)) sessions.delete(token);
    }
}

module.exports = {
    gate, identityFor, isProtected, invalidate, dropSessions, dropFailures,
    listSessions, dropSessionsFor, normalizeUser, setAuditSink, writesRecheckable, safeLog, IDLE_MS,
    PREFIX, LOGIN_PATH, WHOAMI_PATH, cookieNames, LOCK_THRESHOLD, LOCK_MS,
    USER_LOCK_MAX_MS, MAX_FAILURE_ENTRIES,
    RELEASE_PATH, RELEASE_SWITCH_PATH, isReleasePath, isSitePath, safeNext, readCookie, pickLang,
    // Test seams. Not part of the contract's public surface; nothing outside
    // tests/siteAuth.test.js should reach for them.
    _setVerifier, _setLookup, _setThresholdReader,
    _sweepSessions: () => purgeSessions(Date.now()),
    _userPolicy: userPolicy,
    _noteUserFailure: noteUserFailure,
    _failureCount: () => failures.size,
    _escapeHtml: escapeHtml,
    _safeNext: safeNext,
    _groupAllowed: groupAllowed,
    _accessFor: accessFor,
    _findUser: findUser,
    _firstCn: firstCn,
    _lockRemaining: lockRemaining,
    _noteFailure: noteFailure,
    _clearFailures: clearFailures,
    _pickLang: pickLang,
    _renderLogin: renderLogin
};
