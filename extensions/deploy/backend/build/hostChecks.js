'use strict';

/**
 * What the host itself must not have for a site or a build to run on it.
 *
 * Windows Developer Mode lets an account with no privilege create a symbolic
 * link to a file. A site account could then turn an entry of its `data`
 * folder, which SYSTEM opens to copy, migrate or serve it, into a link to a
 * file of another organisation. Everything else in Deploy assumes that link
 * cannot be made, so a host where it can runs no site and no build. It is a
 * fault of the host, not of a build account: none is taken out of service,
 * and every row of the sandbox health says why.
 */

const path = require('path');
const { execFileSync } = require('child_process');

const DEV_MODE_KEY = 'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\AppModelUnlock';
const DEV_MODE_VALUE = 'AllowDevelopmentWithoutDevLicense';
const DEV_MODE_REASON = 'Windows Developer Mode is on on this server: it lets any account link to another organisation\'s files. '
    + 'Turn it off (Settings, For developers) and check the build accounts again.';

/** How long one reading of the registry is reused. */
const CACHE_MS = 60000;

function regQuery() {
    const reg = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'reg.exe');
    try {
        return execFileSync(reg, ['query', DEV_MODE_KEY, '/v', DEV_MODE_VALUE], { encoding: 'utf8', windowsHide: true, timeout: 10000 });
    } catch (e) {
        // Exit 1: the value is not there, which is Developer Mode off.
        if (e.status === 1) return '';
        throw e;
    }
}

let reader = regQuery;
let cached = null;

/** Whether Developer Mode is on. A registry that cannot be read counts as on. */
function developerModeOn({ now = Date.now(), platform = process.platform } = {}) {
    if (platform !== 'win32') return false;
    if (cached && now - cached.at < CACHE_MS) return cached.on;
    let on;
    try {
        const line = String(reader()).split(/\r?\n/).find((l) => l.includes(DEV_MODE_VALUE));
        on = !!line && /REG_DWORD\s+0x0*1\s*$/i.test(line.trim());
    } catch (_) {
        on = true;
    }
    cached = { on, at: now };
    return on;
}

/** The reason the host may run nothing, or null. */
function hostFault(opts) {
    return developerModeOn(opts) ? DEV_MODE_REASON : null;
}

/** Throws `code` with `hostFault: true` when the host may run nothing. */
function assertSafeHost(code, opts) {
    const reason = hostFault(opts);
    if (reason) throw Object.assign(new Error(reason), { code, hostFault: true });
}

/** The sandbox health rows, each out of service with the host's reason when there is one. */
function withHostFault(rows, opts) {
    const reason = hostFault(opts);
    return reason ? rows.map((r) => Object.assign({}, r, { ok: false, error: reason })) : rows;
}

/** For the tests: the registry reading, and a fresh cache. */
function setReader(fn) {
    reader = fn || regQuery;
    cached = null;
}

module.exports = { developerModeOn, hostFault, assertSafeHost, withHostFault, setReader, DEV_MODE_REASON };
