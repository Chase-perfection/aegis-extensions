/**
 * Explicit Windows ACL for the machine key.
 *
 * `machine.key` decrypts every secret the extension stores (directory bind
 * password, GitHub App key, project environment), and the TLS keys are the
 * identity of each site. Whatever ACL the folder holding a key carries, Aegis
 * cuts inheritance on the key and grants only SYSTEM and the account the
 * service runs as. A folder restricted with `protectDir` passes that ACL on to
 * what is created in it, so a key written there never exists under a wider
 * one. Principals go by SID, never by name: the hosts are localised.
 *
 * Administrators (S-1-5-32-544) are left out on purpose. An administrator can
 * take ownership anyway, and listing the group would widen who a backup agent
 * running as that group can read it for.
 *
 * Synchronous, like `machineKey()` which calls it: the key is needed on the
 * first read and the public API of machineStore is synchronous. Native
 * `icacls.exe` through `execFileSync` with an argv array, no shell, no
 * PowerShell.
 */

'use strict';

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const SYSTEM_SID = 'S-1-5-18';
const ADMINISTRATORS_SID = 'S-1-5-32-544';

/**
 * The native tool from System32, not whatever `PATH` finds first: a PATH can
 * carry a GNU `whoami` that rejects `/user`, or a planted `icacls.exe`.
 */
function defaultRun(cmd, args) {
    const root = process.env.SystemRoot || process.env.windir;
    if (!root) throw fail(`cannot locate ${cmd}.exe: SystemRoot is not set`);
    const exe = path.join(root, 'System32', `${cmd}.exe`);
    return execFileSync(exe, args, { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
}

function fail(message, stderr) {
    const e = new Error(stderr ? `${message}: ${String(stderr).trim()}` : message);
    e.code = 'key_acl_failed';
    e.stderr = stderr ? String(stderr) : '';
    return e;
}

function stderrOf(e) {
    if (e && e.stderr) return String(e.stderr);
    if (e && e.stdout) return String(e.stdout);
    return (e && e.message) || '';
}

/** SID of the account this process runs as: second field of `whoami /user /fo csv /nh`. */
function currentSid(run) {
    let out;
    try {
        out = run('whoami', ['/user', '/fo', 'csv', '/nh']);
    } catch (e) {
        throw fail('cannot read the service account SID', stderrOf(e));
    }
    const m = /"[^"]*"\s*,\s*"(S-1-[0-9-]+)"/.exec(String(out));
    if (!m) throw fail('cannot parse the service account SID', String(out));
    return m[1];
}

/**
 * Restricts `file` to SYSTEM and the current process user. Throws an Error with
 * `code = 'key_acl_failed'` when it cannot. Off Windows: chmod 0600 only.
 */
function protect(file, opts = {}) {
    restrict(file, '', 0o600, opts);
}

/**
 * Same for a directory, with the grants inherited by what is created inside it
 * (`(OI)(CI)`), so a file made there never exists under a wider ACL. Off
 * Windows: chmod 0700.
 *
 * `admins: true` grants Administrators too. Only for the store folder itself:
 * it holds files an elevated setup script writes (build account secrets), and
 * the key inside it carries its own ACL without inheritance, so the grant
 * never reaches the key.
 */
function protectDir(dir, opts = {}) {
    restrict(dir, '(OI)(CI)', 0o700, opts);
}

/**
 * Makes the account this process runs as the owner of `dir` and of everything
 * under it (`/T`). Throws `key_acl_failed` when any entry cannot be taken.
 *
 * An owner keeps READ_CONTROL and WRITE_DAC whatever the DACL says, so a local
 * user who created the folder (or a file in it) before the service first
 * restricted it could open its ACL again at any later time. Owning everything
 * first closes that.
 *
 * The owner set is the service account itself, not Administrators or SYSTEM:
 * setting another principal as owner needs SeRestorePrivilege, which only a
 * SYSTEM service holds (icacls answers 1307 otherwise), while taking ownership
 * for oneself needs only WRITE_OWNER or SeTakeOwnershipPrivilege. So the call
 * behaves the same under SYSTEM and under a dedicated service account. An entry
 * the account can neither write the owner of nor take is a sign someone else
 * controls the store, and the store then refuses to start.
 *
 * Windows only: off Windows nothing (the chmod in `protect` is the whole
 * guarantee there).
 */
function takeOwnership(dir, { run = defaultRun, platform = process.platform } = {}) {
    if (platform !== 'win32') return;
    const sid = currentSid(run);
    try {
        run('icacls', [dir, '/setowner', `*${sid}`, '/T', '/C', '/L', '/Q']);
    } catch (e) {
        throw fail(`cannot take ownership of ${dir}`, stderrOf(e));
    }
}

/** Makes `sid` the owner of `target` alone, never through a link (needs SeRestorePrivilege, which SYSTEM holds). */
function setOwner(target, sid, { run = defaultRun } = {}) {
    try {
        run('icacls', [target, '/setowner', `*${sid}`, '/L', '/Q']);
    } catch (e) {
        throw fail(`cannot give ${target} to ${sid}`, stderrOf(e));
    }
}

function restrict(target, inherit, mode, { run = defaultRun, platform = process.platform, admins = false } = {}) {
    if (platform !== 'win32') {
        fs.chmodSync(target, mode);
        return;
    }
    const sid = currentSid(run);
    const grants = [`*${SYSTEM_SID}:${inherit}F`];
    if (sid !== SYSTEM_SID) grants.push(`*${sid}:${inherit}F`);
    if (admins) grants.push(`*${ADMINISTRATORS_SID}:${inherit}F`);
    try {
        run('icacls', [target, '/inheritance:r', '/grant:r', ...grants]);
    } catch (e) {
        throw fail(`icacls failed on ${target}`, stderrOf(e));
    }
    const trusted = new Set([SYSTEM_SID, sid]);
    if (admins) trusted.add(ADMINISTRATORS_SID);
    scrub(target, trusted, sid, run);
}

/**
 * Removes every entry `/grant:r` leaves behind. `/inheritance:r` drops only
 * inherited entries and `/grant:r` replaces only the principals it names, so
 * an entry someone else added explicitly (a local user who owned the folder
 * first, say) would survive both. Reads the DACL back as SDDL with `/save`,
 * removes each allow entry for a principal outside `trusted` and every deny
 * entry, then reads it again and throws `key_acl_failed` if anything is left.
 * `/restore` would set the exact DACL in one call but needs SeRestorePrivilege,
 * which only a SYSTEM service holds.
 */
function scrub(target, trusted, sid, run) {
    const read = () => {
        const sddl = saveSddl(target, run);
        let found = untrustedEntries(sddl, trusted);
        // Only an entry the table cannot name sends us to ask the host how it
        // writes the service account: most hosts write it as a full SID.
        if (found.other) {
            const own = ownAlias(sid, target, run);
            if (own) found = untrustedEntries(sddl, trusted, { [own]: sid });
        }
        return found;
    };
    const { allow, deny, other } = read();
    if (allow.length === 0 && deny.length === 0 && other === 0) return;
    try {
        if (allow.length) run('icacls', [target, '/remove:g', ...allow.map((s) => `*${s}`)]);
        if (deny.length) run('icacls', [target, '/remove:d', ...deny.map((s) => `*${s}`)]);
    } catch (e) {
        throw fail(`icacls could not remove foreign entries on ${target}`, stderrOf(e));
    }
    const left = read();
    if (left.allow.length || left.deny.length || left.other) {
        // The DACL that was left goes in the message, for the log: SIDs and
        // rights, no secret, and the one thing that tells which entry stayed.
        let dacl = '';
        try { dacl = ` (left: ${daclLine(saveSddl(target, run))})`; } catch (_) { /* the message is enough */ }
        throw fail(`${target} still grants or denies principals other than SYSTEM, the service account and Administrators${dacl}`);
    }
}

/** SDDL aliases icacls writes for well-known principals. Anything else is a full SID. */
const SDDL_ALIASES = {
    SY: 'S-1-5-18', BA: 'S-1-5-32-544', BU: 'S-1-5-32-545', BG: 'S-1-5-32-546', PU: 'S-1-5-32-547',
    WD: 'S-1-1-0', AU: 'S-1-5-11', IU: 'S-1-5-4', NU: 'S-1-5-2', SU: 'S-1-5-6', AN: 'S-1-5-7',
    LS: 'S-1-5-19', NS: 'S-1-5-20', CO: 'S-1-3-0', CG: 'S-1-3-1', OW: 'S-1-3-4', AC: 'S-1-15-2-1',
    RD: 'S-1-5-32-555', RU: 'S-1-5-32-554', BO: 'S-1-5-32-551', PO: 'S-1-5-32-550', SO: 'S-1-5-32-549',
    AO: 'S-1-5-32-548', NO: 'S-1-5-32-556', RC: 'S-1-5-12', PS: 'S-1-5-10', ED: 'S-1-5-9',
};

/**
 * The alias icacls writes for `sid` on this host, or null when it writes the
 * SID itself or an alias of the table above.
 *
 * Some aliases are relative to the host and stand for no fixed SID: `LA` is
 * RID 500 of the local account database (the built-in Administrator), `LG`
 * RID 501 (its Guest). A service running as that Administrator reads its own
 * grant back as `LA`. Which SID such an alias names is never guessed from a
 * RID, since a domain account can have RID 500 too. The host is asked instead:
 * a fresh file beside `target` gets an allow entry for `sid` with a mask no
 * default DACL carries (read attributes and synchronize, `0x100080`), and the
 * entry `/save` reads back with that mask is how this host writes `sid`. The
 * file keeps whatever else it was created with: where nothing is inherited, an
 * elevated administrator's new file holds explicit SYSTEM and Administrators
 * entries that `/inheritance:r` does not drop. `/grant:r` replaces any entry
 * `sid` already had, so the mark is on `sid` alone. Anything but exactly one
 * allow entry with the mark, an alias the table gives to another SID, or any
 * host-relative alias but `LA` for a SID ending in -500, throws
 * `key_acl_failed`.
 *
 * Remembered per runner and SID: the spelling of a SID does not change while
 * the process lives. A probe someone forged from the folder beside `target`
 * would therefore count for every later target, which is why the list is
 * closed: at worst it makes the built-in Administrator trusted, an
 * administrator anyway.
 */
const ownAliases = new WeakMap();
const PROBE_MASK = 0x100080;
// An antivirus or the indexer can hold a file just written for a moment.
const RM_PROBE = { recursive: true, force: true, maxRetries: 3, retryDelay: 50 };

function ownAlias(sid, target, run) {
    let known = ownAliases.get(run);
    if (!known) ownAliases.set(run, known = new Map());
    if (known.has(sid)) return known.get(sid);
    const parent = fs.existsSync(path.dirname(target)) ? path.dirname(target) : require('os').tmpdir();
    const dir = fs.mkdtempSync(path.join(parent, '.aegis-acl-'));
    let token;
    try {
        const probe = path.join(dir, 'probe');
        fs.writeFileSync(probe, '', { flag: 'wx' });
        try {
            run('icacls', [probe, '/inheritance:r', '/grant:r', `*${sid}:(RA,S)`, '/L']);
        } catch (e) {
            throw fail('icacls could not grant the service account on a probe file', stderrOf(e));
        }
        try {
            const line = daclLine(saveSddl(probe, run));
            const marked = [...line.matchAll(/\(([^;)]*);([^;)]*);([^;)]*);[^;)]*;[^;)]*;([^;)]*)\)/g)]
                .filter((m) => /^0x[0-9a-f]+$/i.test(m[3]) && parseInt(m[3], 16) === PROBE_MASK);
            if (marked.length !== 1 || marked[0][1] !== 'A' || marked[0][2] !== '') {
                throw fail(`cannot tell how this host writes the service account: ${line}`);
            }
            token = marked[0][4];
        } finally {
            // Read attributes and synchronize do not let the account delete the
            // file: full control back first, which the owner can always set.
            try { run('icacls', [probe, '/grant:r', `*${sid}:F`, '/L']); } catch (_) { /* best effort */ }
        }
    } finally {
        try { fs.rmSync(dir, RM_PROBE); } catch (_) { /* best effort */ }
    }
    let alias;
    if (token === sid || (Object.hasOwn(SDDL_ALIASES, token) && SDDL_ALIASES[token] === sid)) alias = null;
    // A closed list, not a guess from the RID: the probe still has to read
    // `LA` back. Only the built-in Administrator is a service account with a
    // host-relative alias; a group alias (`DU`, `DA`...) never is.
    else if (token === 'LA' && /-500$/.test(sid)) alias = token;
    else throw fail(`this host writes the service account ${sid} as ${token}`);
    known.set(sid, alias);
    return alias;
}

/** The SDDL line of a `/save` file. */
function daclLine(sddl) {
    // `D:` then only DACL flags (P, AI, AR, NO_ACCESS_CONTROL) then an entry or
    // the end: an absolute path on drive D has a backslash there.
    const line = String(sddl).split(/\r?\n/).map((l) => l.trim())
        .find((l) => /^D:(?:P|AI|AR|NO_ACCESS_CONTROL)*(?:\(|$)/.test(l));
    if (line === undefined) throw fail('icacls /save returned no DACL');
    return line;
}

/**
 * Allow and deny entries of the DACL in `sddl` that are not an allow for a
 * trusted SID. `own` maps the alias this host writes for the service account
 * (see `ownAlias`) to its SID. `other` counts entries icacls cannot remove by
 * SID (object or callback types, unknown aliases, or any entry the pattern did
 * not read, such as a conditional one with nested parentheses): the caller
 * treats them as a failure.
 *
 * The file `/save` writes is the path on one line, then the SDDL on the next.
 * Only the SDDL line is read, so a path (on drive D, or holding a
 * parenthesis) is never taken for the DACL; no such line throws.
 */
function untrustedEntries(sddl, trusted, own = {}) {
    const line = daclLine(sddl);
    const allow = new Set();
    const deny = new Set();
    const entries = [...line.matchAll(/\(([^;)]*);[^;)]*;[^;)]*;[^;)]*;[^;)]*;([^;)]*)[^)]*\)/g)];
    let other = (line.match(/\(/g) || []).length - entries.length;
    for (const m of entries) {
        const sid = /^S-1-[0-9-]+$/.test(m[2]) ? m[2]
            : Object.hasOwn(SDDL_ALIASES, m[2]) ? SDDL_ALIASES[m[2]]
                : Object.hasOwn(own, m[2]) ? own[m[2]] : undefined;
        if (!sid || (m[1] !== 'A' && m[1] !== 'D')) { other += 1; continue; }
        if (m[1] === 'D') deny.add(sid);
        else if (!trusted.has(sid)) allow.add(sid);
    }
    return { allow: [...allow], deny: [...deny], other };
}

/**
 * The DACL of `target` as SDDL, through `icacls /save` (UTF-16 file) in a
 * fresh folder beside it: the store's parent is the data root, which local
 * users cannot write, where `os.tmpdir()` for SYSTEM is `C:\Windows\Temp`.
 */
function saveSddl(target, run) {
    // The parent of a real target exists; the fallback only serves the unit
    // tests, which name paths that do not.
    const parent = fs.existsSync(path.dirname(target)) ? path.dirname(target) : require('os').tmpdir();
    const dir = fs.mkdtempSync(path.join(parent, '.aegis-acl-'));
    try {
        const file = path.join(dir, 'acl');
        try {
            run('icacls', [target, '/save', file, '/L']);
        } catch (e) {
            throw fail(`icacls could not read the ACL of ${target}`, stderrOf(e));
        }
        return fs.readFileSync(file).toString('utf16le').replace(/^\uFEFF/, '');
    } finally {
        try { fs.rmSync(dir, RM_PROBE); } catch (_) { /* best effort */ }
    }
}

/**
 * Throws `key_acl_failed` when `dir`, or anything under it, is a symbolic link
 * or a junction. Taking ownership and rewriting the ACL as SYSTEM through a
 * link a local user planted would hand that ACL change to whatever it points
 * at. Nothing Deploy writes in its store is a link.
 */
function assertNoLinks(dir) {
    const real = fs.realpathSync.native(dir);
    const expected = path.join(fs.realpathSync.native(path.dirname(dir)), path.basename(dir));
    if (fs.lstatSync(dir).isSymbolicLink() || real.toLowerCase() !== expected.toLowerCase()) {
        throw fail(`${dir} is a link, refusing to take it`);
    }
    const walk = (d) => {
        for (const e of fs.readdirSync(d, { withFileTypes: true })) {
            const p = path.join(d, e.name);
            if (e.isSymbolicLink() || fs.lstatSync(p).isSymbolicLink()) throw fail(`${p} is a link, refusing to take ${dir}`);
            if (e.isDirectory()) walk(p);
        }
    };
    walk(dir);
}

/**
 * Makes every entry under `dir` (not `dir` itself) inherit its ACL again,
 * dropping explicit entries a previous owner set on them. Run after `dir` is
 * restricted, so what they inherit is already the restricted ACL. A key file
 * loses its own ACL here and gets it back from `protect` on the next read.
 */
function resetChildren(dir, { run = defaultRun, platform = process.platform } = {}) {
    if (platform !== 'win32' || fs.readdirSync(dir).length === 0) return;
    try {
        run('icacls', [path.join(dir, '*'), '/reset', '/T', '/C', '/L', '/Q']);
    } catch (e) {
        throw fail(`icacls could not reset the entries under ${dir}`, stderrOf(e));
    }
}

/*
 * Reading and replacing the access list of a folder a sandbox account works
 * in. Same reader as the key above (`/save` as SDDL, by SID, System32), with
 * `/L` on every call: the folder named is the one read or changed, never what
 * a link in its place points at. A list that cannot be read is an error and
 * never "no entry", so a caller that grants only when an entry is missing
 * refuses instead.
 */

/** The rights a folder entry is granted with, as icacls writes them and as their mask. */
const RIGHTS = {
    F: { token: 'F', mask: 0x1f01ff },
    M: { token: 'M', mask: 0x1301bf },
    RX: { token: 'RX', mask: 0x1200a9 }
};

/** SDDL access right tokens for files and folders. */
const SDDL_RIGHTS = {
    GA: 0x10000000, GX: 0x20000000, GW: 0x40000000, GR: 0x80000000,
    FA: 0x1f01ff, FR: 0x120089, FW: 0x120116, FX: 0x1200a0,
    SD: 0x10000, RC: 0x20000, WD: 0x40000, WO: 0x80000,
    CC: 0x1, DC: 0x2, LC: 0x4, SW: 0x8, RP: 0x10, WP: 0x20, DT: 0x40, LO: 0x80, CR: 0x100
};

function sddlMask(text) {
    if (/^0x[0-9a-f]+$/i.test(text)) return parseInt(text, 16);
    const tokens = text.match(/../g) || [];
    if (!tokens.length || tokens.join('') !== text) return NaN;
    let mask = 0;
    for (const t of tokens) {
        if (!Object.hasOwn(SDDL_RIGHTS, t)) return NaN;
        mask = (mask | SDDL_RIGHTS[t]) >>> 0;
    }
    return mask;
}

/** `{ protected, entries }` of the DACL of `target`. Throws `key_acl_failed`. */
function readDacl(target, run) {
    // A SACL part, when icacls could read one, is not ours to judge.
    const line = daclLine(saveSddl(target, run)).replace(/S:.*$/, '');
    // Flags, then whole entries, then nothing: anything else is a list this
    // reader does not understand, and refusing is the only safe reading.
    if (!/^D:(?:P|AI|AR|NO_ACCESS_CONTROL)*(?:\([^()]*\))*$/.test(line)) {
        throw fail(`${target} holds an access list this reader cannot read: ${line}`);
    }
    const flags = (/^D:((?:P|AI|AR|NO_ACCESS_CONTROL)*)/.exec(line)[1].match(/P|AI|AR|NO_ACCESS_CONTROL/g)) || [];
    const found = [...line.matchAll(/\(([^;()]*);([^;()]*);([^;()]*);([^;()]*);([^;()]*);([^;()]*)\)/g)];
    if (found.length !== (line.match(/\(/g) || []).length) throw fail(`${target} holds an entry this reader cannot name: ${line}`);
    let own = null;
    const entries = found.map((m) => {
        const [, type, flagText, maskText, , , who] = m;
        let sid = /^S-1-[0-9-]+$/.test(who) ? who : (Object.hasOwn(SDDL_ALIASES, who) ? SDDL_ALIASES[who] : undefined);
        if (!sid) {
            // A host-relative alias can only be the service account itself
            // (the built-in Administrator, read back as LA): see ownAlias.
            if (own === null) {
                const me = currentSid(run);
                own = { alias: ownAlias(me, target, run), sid: me };
            }
            if (own.alias && own.alias === who) sid = own.sid;
        }
        const mask = sddlMask(maskText);
        if (!sid || (type !== 'A' && type !== 'D') || Number.isNaN(mask)) {
            throw fail(`${target} holds an entry this reader cannot name: ${m[0]}`);
        }
        return { type, flags: flagText.match(/../g) || [], mask, sid };
    });
    return { protected: flags.includes('P'), entries };
}

/**
 * Every entry of the DACL of `target`: `{ type: 'A' | 'D', flags, mask, sid }`,
 * aliases resolved to SIDs. An entry it cannot name (conditional, object, an
 * alias it does not know) throws `key_acl_failed`.
 */
function daclEntries(target, { run = defaultRun } = {}) {
    return readDacl(target, run).entries;
}

/**
 * Whether `target` holds an explicit, inheritable (`(OI)(CI)`) allow for `sid`
 * with at least `right` ('F', 'M' or 'RX'). Throws when the list cannot be
 * read: the caller refuses rather than grants.
 */
function hasExplicitGrant(target, sid, right, { run = defaultRun } = {}) {
    const need = RIGHTS[right].mask;
    return readDacl(target, run).entries.some((e) => e.type === 'A' && e.sid === sid
        && e.flags.includes('OI') && e.flags.includes('CI') && !e.flags.includes('ID') && !e.flags.includes('IO')
        && ((e.mask & need) >>> 0) === need);
}

function grantFor(e) {
    return `*${e.sid}:${e.inherit === false ? '' : '(OI)(CI)'}${RIGHTS[e.rights].token}`;
}

/** Whether `dacl` is protected and holds exactly `entries`, explicit, at their masks. */
function isExact(dacl, entries) {
    if (!dacl.protected || dacl.entries.length !== entries.length) return false;
    return entries.every((want) => dacl.entries.some((e) => e.type === 'A' && e.sid === want.sid
        && e.mask === RIGHTS[want.rights].mask
        && e.flags.slice().sort().join() === (want.inherit === false ? '' : 'CI,OI')));
}

/**
 * Gives `target` exactly `entries` (`[{ sid, rights: 'F' | 'M' | 'RX',
 * inherit = true }]`) and nothing else: inheritance cut, the grants replaced,
 * every other allow and every deny removed by SID, then read back. Anything
 * left throws `key_acl_failed`. Inheritance carries the result to what the
 * folder holds, and never through a link in it.
 */
function exactDacl(target, entries, { run = defaultRun } = {}) {
    const wanted = new Set(entries.map((e) => e.sid));
    // The foreign entries go first, then the grant: a grant that succeeded
    // beside a removal that failed would leave a list that reads as just set.
    // Checked again after the grant, before the list is read for the last time.
    const removeForeign = () => {
        const dacl = readDacl(target, run);
        const allow = [...new Set(dacl.entries.filter((e) => e.type === 'A' && !wanted.has(e.sid)).map((e) => e.sid))];
        const deny = [...new Set(dacl.entries.filter((e) => e.type === 'D').map((e) => e.sid))];
        try {
            if (allow.length) run('icacls', [target, '/remove:g', ...allow.map((s) => `*${s}`), '/L']);
            if (deny.length) run('icacls', [target, '/remove:d', ...deny.map((s) => `*${s}`), '/L']);
        } catch (e) {
            throw fail(`icacls could not remove foreign entries on ${target}`, stderrOf(e));
        }
    };
    removeForeign();
    try {
        run('icacls', [target, '/inheritance:r', '/grant:r', ...entries.map(grantFor), '/L']);
    } catch (e) {
        throw fail(`icacls could not set the access list of ${target}`, stderrOf(e));
    }
    removeForeign();
    if (!isExact(readDacl(target, run), entries)) {
        let left = '';
        try { left = ` (left: ${daclLine(saveSddl(target, run))})`; } catch (_) { /* the message is enough */ }
        throw fail(`${target} does not hold exactly the entries it was given${left}`);
    }
}

/** Whether `target` already holds exactly `entries`. A list that cannot be read does not. */
function daclMatches(target, entries, { run = defaultRun } = {}) {
    try {
        return isExact(readDacl(target, run), entries);
    } catch (_) {
        return false;
    }
}

/** SID of the account this process runs as. */
function serviceSid({ run = defaultRun } = {}) {
    return currentSid(run);
}

module.exports = {
    protect, protectDir, takeOwnership, resetChildren, assertNoLinks, SYSTEM_SID, ADMINISTRATORS_SID, untrustedEntries,
    daclEntries, hasExplicitGrant, exactDacl, daclMatches, serviceSid, setOwner
};
