/**
 * The traverse right a site or build account gets on each folder above its own.
 *
 * The data root grants nothing to local accounts, so an account that runs a
 * site or a build reaches its folders only through an entry Deploy puts on each
 * parent: cross it and read its attributes, on that folder only, never list it.
 *
 * The first test runs on real NTFS, as the account running the suite, because
 * the question it answers is what Windows and the tools actually do with that
 * entry. The others drive the module with a fake runner.
 */

'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const ancestorAcl = require('../ancestorAcl');

const WIN = process.platform === 'win32';
const ROOT = 'C:\\ProgramData\\Aegis';
const SID_A = 'S-1-5-21-100-200-300-1001';
const SID_B = 'S-1-5-21-100-200-300-1002';

if (!process.env.SystemRoot) process.env.SystemRoot = 'C:\\Windows';

function system32(exe) {
    return path.join(process.env.SystemRoot, 'System32', exe);
}

// ---------------------------------------------------------------------------
// On NTFS
// ---------------------------------------------------------------------------

function currentSid() {
    const out = execFileSync(system32('whoami.exe'), ['/user', '/fo', 'csv', '/nh'], { encoding: 'utf8' });
    return /"(S-1-[0-9-]+)"\s*$/m.exec(out)[1];
}

function icacls(args) {
    return execFileSync(system32('icacls.exe'), args, { encoding: 'utf8', stdio: 'pipe', windowsHide: true });
}

function attempt(fn) {
    try {
        fn();
        return 'ok';
    } catch (e) {
        return e.code || String(e.stderr || e.message).split(/\r?\n/)[0];
    }
}

/** True when `cmd` runs at all from a folder nothing restricts. */
function available(file, args) {
    try {
        execFileSync(file, args, { cwd: os.tmpdir(), stdio: 'pipe', windowsHide: true });
        return true;
    } catch {
        return false;
    }
}

/**
 * The environment for Windows PowerShell 5.1: without PSModulePath, which PowerShell 7
 * (a CI runner's default shell) fills with its own modules, so 5.1 rebuilds its own path
 * and can load Get-Acl.
 */
function windowsPowerShellEnv(extra) {
    const env = Object.assign({}, process.env, extra);
    for (const key of Object.keys(env)) if (key.toLowerCase() === 'psmodulepath') delete env[key];
    return env;
}

/** Windows PowerShell 5.1 on `script`, the folders in `PROBE_DIRS`, one a line. */
function powershell(script, dirs) {
    return execFileSync(system32('WindowsPowerShell\\v1.0\\powershell.exe'),
        ['-NoProfile', '-NonInteractive', '-Command', script],
        { encoding: 'utf8', env: windowsPowerShellEnv({ PROBE_DIRS: dirs.join('\n') }), windowsHide: true });
}

const SYSTEM_ONLY = 'D:P(A;;FA;;;SY)';

/**
 * `sddl` as the whole DACL of each folder, owner untouched. Cutting
 * inheritance is not enough: a folder made under a parent that hands nothing
 * down is born with the creator's default DACL as entries of its own, which
 * `/inheritance:r` keeps, and then the account is named on every parent.
 */
function setDacl(dirs, sddl) {
    powershell([
        "foreach ($d in ($env:PROBE_DIRS -split '\\n')) {",
        '  $s = New-Object System.Security.AccessControl.DirectorySecurity',
        `  $s.SetSecurityDescriptorSddlForm('${sddl}', 'Access')`,
        '  [IO.Directory]::SetAccessControl($d, $s)',
        '}'
    ].join('\n'), dirs);
}

/** Each folder's owner and DACL, as SDDL, by folder. */
function sddlOf(dirs) {
    const out = powershell("foreach ($d in ($env:PROBE_DIRS -split '\\n')) { (Get-Acl -LiteralPath $d).Sddl }", dirs)
        .split(/\r?\n/).filter(Boolean);
    return new Map(dirs.map((dir, i) => [dir, out[i]]));
}

/** The DACL of an SDDL string: protected or not, and its entries in a stable order. */
function daclOf(sddl) {
    const d = /D:([A-Z]*)((?:\([^)]*\))*)/.exec(String(sddl)) || [];
    return { protected: (d[1] || '').includes('P'), aces: (String(d[2] || '').match(/\([^)]*\)/g) || []).sort() };
}

/**
 * `a\b\c`: `c` is the account's own folder, `a` and `b` are its parents under
 * the data root. Their DACL is SYSTEM only, protected, the way the data root
 * leaves them for an account that is not named; `traverse` adds the entry the
 * module produces. Each parent goes into `made` before it is shut, so the
 * cleanup finds it even when the setup stops halfway.
 */
function tree(base, name, sid, traverse, made) {
    const a = path.join(base, name);
    const b = path.join(a, 'b');
    const c = path.join(b, 'c');
    fs.mkdirSync(c, { recursive: true });
    fs.writeFileSync(path.join(c, 'm.js'), 'module.exports = 42;\n');
    fs.writeFileSync(path.join(c, 'm.py'), 'x = 42\n');
    fs.writeFileSync(path.join(c, 'package.json'), '{"name":"probe","version":"1.0.0"}\n');
    // The account keeps full control of its own folder.
    icacls([c, '/inheritance:d', '/Q']);
    // `b` before `a`, and each read back before its parent is shut: icacls
    // and Get-Acl reach a folder through its parent.
    const sddl = new Map();
    made.push(a, b);
    for (const dir of [b, a]) {
        setDacl([dir], SYSTEM_ONLY);
        if (traverse) icacls(ancestorAcl.traverseArgs(dir, sid));
        sddl.set(dir, sddlOf([dir]).get(dir));
    }
    return { a, b, c, sddl };
}

/**
 * An open of the folder for its attributes: CreateFileW, which adds
 * SYNCHRONIZE to what it asks for. `fs.lstat` does not always open the folder,
 * so a test on it alone passes with an entry this open refuses.
 */
function openForAttributes(dir) {
    const script = [
        'Add-Type -Namespace Probe -Name K -MemberDefinition \'[DllImport("kernel32.dll", SetLastError=true, CharSet=CharSet.Unicode)] public static extern Microsoft.Win32.SafeHandles.SafeFileHandle CreateFileW(string n, uint a, uint s, IntPtr sa, uint d, uint f, IntPtr t);\'',
        '$h = [Probe.K]::CreateFileW($env:PROBE_DIR, 0x80, 7, [IntPtr]::Zero, 3, 0x02200000, [IntPtr]::Zero)',
        'if ($h.IsInvalid) { "denied " + [Runtime.InteropServices.Marshal]::GetLastWin32Error() } else { "ok"; $h.Dispose() }'
    ].join('; ');
    return execFileSync(system32('WindowsPowerShell\\v1.0\\powershell.exe'),
        ['-NoProfile', '-NonInteractive', '-Command', script],
        { encoding: 'utf8', env: Object.assign({}, process.env, { PROBE_DIR: dir }), windowsHide: true }).trim();
}

test('on NTFS, the traverse entry lets an account reach its folder through parents it cannot list, and without it Node cannot',
    { skip: !WIN && 'NTFS only' }, async (t) => {
        const sid = currentSid();
        const base = fs.mkdtempSync(path.join(os.tmpdir(), 'aegis-traverse-'));
        const made = [];
        t.after(() => {
            // As the owner, which keeps the right to rewrite the DACL whatever
            // it says.
            for (const dir of made) {
                try { icacls([dir, '/grant', `*${sid}:F`, '/Q']); } catch { /* removed below or already gone */ }
            }
            fs.rmSync(base, { recursive: true, force: true });
        });

        const crossed = tree(base, 'crossed', sid, true, made);
        const bare = tree(base, 'bare', sid, false, made);

        // What the folders say, checked before anything is concluded from them,
        // and named in every refusal that fails.
        const acl = new Map([...crossed.sddl, ...bare.sddl]);
        const shown = (dir) => `${path.basename(path.dirname(dir))}\\${path.basename(dir)}: ${acl.get(dir)}`;
        // Get-Acl writes the built-in Administrator (RID 500) as the alias LA,
        // as the key folder's own check already knows: either spelling is the same account.
        const written = (dir) => /\(A;;0x1000a0;;;LA\)/.test(String(acl.get(dir))) && /-500$/.test(sid) ? 'LA' : sid;
        const entryFor = (dir) => `(A;;0x1000a0;;;${written(dir)})`;
        for (const dir of [bare.a, bare.b]) assert.deepStrictEqual(daclOf(acl.get(dir)), daclOf(SYSTEM_ONLY), shown(dir));
        for (const dir of [crossed.a, crossed.b]) {
            assert.deepStrictEqual(daclOf(acl.get(dir)), { protected: true, aces: [...daclOf(SYSTEM_ONLY).aces, entryFor(dir)].sort() }, shown(dir));
        }

        // With the entry: every way a runtime walks up to its folder works.
        assert.strictEqual(attempt(() => fs.lstatSync(crossed.b)), 'ok', 'lstat of a parent');
        assert.strictEqual(attempt(() => fs.realpathSync(crossed.c)), 'ok', 'realpath, the one Node resolves modules with');
        assert.strictEqual(attempt(() => fs.realpathSync.native(crossed.c)), 'ok', 'native realpath');
        assert.strictEqual(openForAttributes(crossed.b), 'ok', 'an open for read attributes, SYNCHRONIZE included');
        assert.strictEqual(attempt(() => execFileSync(process.execPath, ['-e', 'process.chdir(process.argv[1])', crossed.b], { stdio: 'pipe' })), 'ok',
            'a current directory set on a parent');
        assert.strictEqual(
            execFileSync(process.execPath, ['-e', "process.stdout.write(String(require('./m')))"], { cwd: crossed.c, encoding: 'utf8', stdio: 'pipe' }),
            '42', 'node loads a module from its folder');

        const comspec = process.env.ComSpec || system32('cmd.exe');
        if (available(comspec, ['/d', '/s', '/c', 'npm --version'])) {
            const prefix = execFileSync(comspec, ['/d', '/s', '/c', 'npm prefix'], { cwd: crossed.c, encoding: 'utf8', stdio: 'pipe' }).trim();
            assert.strictEqual(prefix.toLowerCase(), crossed.c.toLowerCase(), 'npm walks up from the folder and stops at its package.json');
        } else {
            t.diagnostic('npm not found: npm prefix not checked');
        }
        if (available('py', ['-3', '-c', 'pass'])) {
            const out = execFileSync('py', ['-3', '-c', 'import m; print(m.x)'],
                { cwd: crossed.c, encoding: 'utf8', stdio: 'pipe', env: Object.assign({}, process.env, { PYTHONPATH: crossed.c }) }).trim();
            assert.strictEqual(out, '42', 'python imports a module from its folder');
        } else {
            t.diagnostic('no Python launcher: the import was not checked');
        }

        // The refusals need an account the DACL binds. One that lists a folder
        // naming only SYSTEM, with nothing granted to it, gets past the DACL
        // (a privilege or a group the folder does not name): with it nothing
        // can be shown refused, and it says so rather than passing.
        const listed = attempt(() => fs.readdirSync(bare.a));
        const bypass = listed === 'ok' && `this account lists ${shown(bare.a)}, which grants it nothing: it gets past the DACL, so no refusal can be shown with it`;
        if (bypass) t.diagnostic(bypass);
        await t.test('and what it does not grant is refused', { skip: bypass }, () => {
            for (const dir of [crossed.a, crossed.b]) {
                assert.match(attempt(() => fs.readdirSync(dir)), /^(EPERM|EACCES)$/, `listing must be refused, ${shown(dir)}`);
            }
            // Without it, which is what a Deploy that predates the entry meets
            // on a data root that no longer lets local accounts read: Node
            // cannot start.
            assert.match(attempt(() => fs.lstatSync(bare.b)), /^(EPERM|EACCES)$/, `lstat of a parent with no entry, ${shown(bare.b)}`);
            assert.match(attempt(() => fs.realpathSync(bare.c)), /^(EPERM|EACCES)$/, `realpath with no entry, ${shown(bare.b)}`);
            assert.notStrictEqual(
                attempt(() => execFileSync(process.execPath, ['-e', "require('./m')"], { cwd: bare.c, stdio: 'pipe' })),
                'ok', `node cannot load a module with no entry on the parents, ${shown(bare.a)}`);
        });
    });

// ---------------------------------------------------------------------------
// ancestorsWithin
// ---------------------------------------------------------------------------

const w = path.win32;

test('the parents of a site folder, from its own parent up to the data root and never above', () => {
    const target = `${ROOT}\\tenants\\alpha\\deploy\\sites\\shop\\releases\\abc`;
    assert.deepStrictEqual(ancestorAcl.ancestorsWithin(target, ROOT, w), [
        `${ROOT}\\tenants\\alpha\\deploy\\sites\\shop\\releases`,
        `${ROOT}\\tenants\\alpha\\deploy\\sites\\shop`,
        `${ROOT}\\tenants\\alpha\\deploy\\sites`,
        `${ROOT}\\tenants\\alpha\\deploy`,
        `${ROOT}\\tenants\\alpha`,
        `${ROOT}\\tenants`,
        ROOT
    ]);
});

test('a run home brings its run-home folder, a build home brings deploy-build', () => {
    const home = ancestorAcl.ancestorsWithin(`${ROOT}\\tenants\\alpha\\deploy\\sites\\shop\\run-home\\3200`, ROOT, w);
    assert.strictEqual(home[0], `${ROOT}\\tenants\\alpha\\deploy\\sites\\shop\\run-home`);
    assert.deepStrictEqual(ancestorAcl.ancestorsWithin(`${ROOT}\\deploy-build\\build-01.home`, ROOT, w),
        [`${ROOT}\\deploy-build`, ROOT]);
});

test('nothing outside the data root, at the root itself, under a look-alike prefix or through ..', () => {
    for (const target of [
        'C:\\Temp\\site\\current',
        ROOT,
        `${ROOT}\\`,
        'C:\\ProgramData\\AegisX\\tenants\\alpha',
        `${ROOT}\\tenants\\..\\..\\Other\\site`,
        'D:\\ProgramData\\Aegis\\tenants\\alpha'
    ]) {
        assert.deepStrictEqual(ancestorAcl.ancestorsWithin(target, ROOT, w), [], target);
    }
});

test('the root matches whatever its case under Windows', () => {
    const list = ancestorAcl.ancestorsWithin('c:\\programdata\\aegis\\tenants\\alpha\\x', ROOT, w);
    assert.strictEqual(list.length, 3);
});

// ---------------------------------------------------------------------------
// traverseArgs
// ---------------------------------------------------------------------------

test('the icacls arguments: one folder, by SID, cross and read attributes, nothing inherited and no listing', () => {
    const args = ancestorAcl.traverseArgs(`${ROOT}\\tenants`, SID_A);
    assert.deepStrictEqual(args, [`${ROOT}\\tenants`, '/grant', `*${SID_A}:(X,RA,S)`, '/L', '/Q']);
    const joined = args.slice(1).join(' ');
    // `/C` would make a refused write exit 0: the failure would be remembered
    // as a success, and the site would die later on an EPERM nobody explains.
    for (const banned of ['(OI)', '(CI)', 'RD', '/T', '/C', '/reset', '/inheritance', ':r', '(R)', '(RX)']) {
        assert.ok(!joined.includes(banned), `${banned} in ${joined}`);
    }
    assert.match(args[2], /^\*S-1-5-21-/);
});

test('icacls with these arguments reports a folder it could not write with a non-zero exit', { skip: !WIN && 'icacls runs on Windows only' }, () => {
    const missing = path.join(os.tmpdir(), `aegis-traverse-missing-${process.pid}`, 'gone');
    assert.throws(() => icacls(ancestorAcl.traverseArgs(missing, currentSid())), (e) => typeof e.status === 'number' && e.status !== 0);
});

test('traverseArgs refuses anything but an account SID', () => {
    for (const sid of ['S-1-5-32-545', 'S-1-1-0', 'Users', '', `${SID_A}:(F)`]) {
        assert.throws(() => ancestorAcl.traverseArgs(ROOT, sid), sid);
    }
});

// ---------------------------------------------------------------------------
// accountSid
// ---------------------------------------------------------------------------

function sidRunner(answer = `${SID_A}\r\n`) {
    const calls = [];
    const run = (file, args, options) => {
        calls.push({ file, args, options });
        return typeof answer === 'function' ? answer(calls.length) : Promise.resolve(answer);
    };
    return { run, calls };
}

test('a name outside the local account form is refused without starting anything', async () => {
    ancestorAcl._reset();
    const { run, calls } = sidRunner();
    for (const name of ['a b', '..\\x', 'x;y', 'HOST\\run-a', '.\\run-a', 'run*', 'a'.repeat(21), '', '$env:x']) {
        await assert.rejects(ancestorAcl.accountSid(name, { run }), (e) => e.code === 'traverse_acl_failed', name);
    }
    assert.strictEqual(calls.length, 0);
});

test('the name reaches Get-LocalUser through the environment, never the command line', async () => {
    ancestorAcl._reset();
    const { run, calls } = sidRunner();
    assert.strictEqual(await ancestorAcl.accountSid('run-a', { run }), SID_A);
    assert.strictEqual(calls.length, 1);
    const [{ file, args, options }] = calls;
    assert.strictEqual(file.toLowerCase(), system32('WindowsPowerShell\\v1.0\\powershell.exe').toLowerCase());
    assert.strictEqual(options.env.AEGIS_SID_NAME, 'run-a');
    assert.ok(!args.some((a) => a.includes('run-a')), args.join(' '));
    assert.ok(args.join(' ').includes('Get-LocalUser'), 'local accounts only: a domain namesake is never picked');
    assert.ok(!args.join(' ').includes('NTAccount'));
});

test('a group, a well-known SID or noise is not an account SID', async () => {
    for (const out of ['S-1-5-32-545\r\n', 'S-1-5-18', '', 'Get-LocalUser : not found', `${SID_A}\r\n${SID_B}\r\n`]) {
        ancestorAcl._reset();
        const { run } = sidRunner(out);
        await assert.rejects(ancestorAcl.accountSid('run-a', { run }), (e) => e.code === 'traverse_acl_failed', JSON.stringify(out));
    }
});

test('one lookup per name, shared by callers that ask together, and a failure is asked again', async () => {
    ancestorAcl._reset();
    let fail = true;
    const { run, calls } = sidRunner(() => new Promise((resolve, reject) => setTimeout(() => {
        if (fail) reject(Object.assign(new Error('Command failed'), { stderr: 'busy' }));
        else resolve(`${SID_A}\r\n`);
    }, 5)));
    const first = await Promise.allSettled([ancestorAcl.accountSid('run-a', { run }), ancestorAcl.accountSid('run-a', { run })]);
    assert.deepStrictEqual(first.map((r) => r.status), ['rejected', 'rejected']);
    assert.strictEqual(calls.length, 1, 'callers at the same time share one PowerShell');
    fail = false;
    assert.strictEqual(await ancestorAcl.accountSid('run-a', { run }), SID_A);
    assert.strictEqual(await ancestorAcl.accountSid('run-a', { run }), SID_A);
    assert.strictEqual(calls.length, 2, 'the failure was not kept, the success is');
});

// ---------------------------------------------------------------------------
// grantTraverse
// ---------------------------------------------------------------------------

/**
 * A runner that answers the SID lookup and records each icacls with how many
 * were running at that moment.
 */
function aclRunner({ sids = { 'run-a': SID_A, 'run-b': SID_B }, delayMs = 0, failOn = null } = {}) {
    const icaclsCalls = [];
    const lookups = [];
    let inFlight = 0;
    let maxInFlight = 0;
    const run = (file, args, options) => {
        if (/powershell\.exe$/i.test(file)) {
            lookups.push(options.env.AEGIS_SID_NAME);
            return Promise.resolve(`${sids[options.env.AEGIS_SID_NAME]}\r\n`);
        }
        assert.match(file, /icacls\.exe$/i);
        icaclsCalls.push(args);
        inFlight++;
        maxInFlight = Math.max(maxInFlight, inFlight);
        return new Promise((resolve, reject) => setTimeout(() => {
            inFlight--;
            if (failOn && failOn(args)) reject(Object.assign(new Error('Command failed'), { stderr: 'Access is denied.' }));
            else resolve('');
        }, delayMs));
    };
    return { run, icaclsCalls, lookups, maxInFlight: () => maxInFlight };
}

/** A real tree, so the memo can read each folder's identity. */
function realRoot(t) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aegis-traverse-root-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const mk = (...parts) => {
        const dir = path.join(root, ...parts);
        fs.mkdirSync(dir, { recursive: true });
        return dir;
    };
    return { root, mk };
}

test('the three folders of a site: one icacls per distinct parent, from the root down, each by traverseArgs', async (t) => {
    ancestorAcl._reset();
    const { root, mk } = realRoot(t);
    const site = mk('tenants', 'alpha', 'deploy', 'sites', 'shop');
    const current = mk('tenants', 'alpha', 'deploy', 'sites', 'shop', 'current');
    const home = mk('tenants', 'alpha', 'deploy', 'sites', 'shop', 'run-home', '3200');
    const data = mk('tenants', 'alpha', 'deploy', 'sites', 'shop', 'data');
    const r = aclRunner();

    await ancestorAcl.grantTraverse([current, home, data], 'run-a', { run: r.run, root, platform: 'win32', log: () => {} });

    const expected = [
        root,
        path.join(root, 'tenants'),
        path.join(root, 'tenants', 'alpha'),
        path.join(root, 'tenants', 'alpha', 'deploy'),
        path.join(root, 'tenants', 'alpha', 'deploy', 'sites'),
        site,
        path.join(site, 'run-home')
    ];
    assert.deepStrictEqual(r.icaclsCalls, expected.map((dir) => ancestorAcl.traverseArgs(dir, SID_A)));
    assert.deepStrictEqual(r.lookups, ['run-a']);
});

test('a folder already crossed by that account is not written again, one made again is', async (t) => {
    ancestorAcl._reset();
    const { root, mk } = realRoot(t);
    const target = mk('deploy-build', 'build-01');
    const r = aclRunner();
    const opts = { run: r.run, root, platform: 'win32', log: () => {} };

    await ancestorAcl.grantTraverse([target], 'run-a', opts);
    await ancestorAcl.grantTraverse([target], 'run-a', opts);
    assert.strictEqual(r.icaclsCalls.length, 2, 'deploy-build and the root, once');

    // Another account on the same parents is its own entry.
    await ancestorAcl.grantTraverse([target], 'run-b', opts);
    assert.strictEqual(r.icaclsCalls.length, 4);

    // A parent removed and made again has lost its entry.
    fs.rmSync(path.join(root, 'deploy-build'), { recursive: true, force: true });
    mk('deploy-build', 'build-01');
    await ancestorAcl.grantTraverse([target], 'run-a', opts);
    assert.deepStrictEqual(r.icaclsCalls.slice(4), [ancestorAcl.traverseArgs(path.join(root, 'deploy-build'), SID_A)]);
});

test('icacls calls never overlap, whichever accounts ask at the same time, and a failure does not stop the next', async (t) => {
    ancestorAcl._reset();
    const { root, mk } = realRoot(t);
    const a = mk('tenants', 'alpha', 'deploy', 'sites', 'one', 'current');
    const b = mk('tenants', 'alpha', 'deploy', 'sites', 'two', 'current');
    const failTenants = { on: true };
    const r = aclRunner({
        delayMs: 3,
        failOn: (args) => failTenants.on && args[0] === path.join(root, 'tenants')
    });
    const opts = { run: r.run, root, platform: 'win32', log: () => {} };

    const settled = await Promise.allSettled([
        ancestorAcl.grantTraverse([a], 'run-a', opts),
        ancestorAcl.grantTraverse([b], 'run-b', opts)
    ]);
    assert.strictEqual(r.maxInFlight(), 1, 'two writes on one DACL at a time can lose an entry');
    for (const s of settled) {
        assert.strictEqual(s.status, 'rejected');
        assert.strictEqual(s.reason.code, 'traverse_acl_failed');
        assert.ok(s.reason.message.includes(path.join(root, 'tenants')), s.reason.message);
    }

    failTenants.on = false;
    const before = r.icaclsCalls.length;
    await ancestorAcl.grantTraverse([a], 'run-a', opts);
    assert.ok(r.icaclsCalls.slice(before).some((args) => args[0] === path.join(root, 'tenants')),
        'the failed folder is tried again: a rejected write is not remembered');
    assert.strictEqual(r.maxInFlight(), 1);
});

test('no parent under the root: no lookup, no icacls, and a log line naming the folder', async () => {
    ancestorAcl._reset();
    const r = aclRunner();
    const lines = [];
    const outside = path.join(os.tmpdir(), 'elsewhere', 'site', 'current');
    await ancestorAcl.grantTraverse([outside], 'run-a', {
        run: r.run, root: path.join(os.tmpdir(), 'no-such-data-root'), platform: 'win32', log: (l) => lines.push(l)
    });
    assert.strictEqual(r.icaclsCalls.length, 0);
    assert.deepStrictEqual(r.lookups, []);
    assert.strictEqual(lines.length, 1);
    assert.ok(lines[0].includes(outside), lines[0]);
});

test('off Windows, nothing at all', async () => {
    ancestorAcl._reset();
    const r = aclRunner();
    await ancestorAcl.grantTraverse([`${ROOT}\\tenants\\alpha\\x`], 'run-a', { run: r.run, root: ROOT, platform: 'linux', log: () => {} });
    assert.strictEqual(r.icaclsCalls.length + r.lookups.length, 0);
});

test('an account that does not resolve fails with the traverse code and writes nothing', async (t) => {
    ancestorAcl._reset();
    const { root, mk } = realRoot(t);
    const target = mk('deploy-build', 'gone');
    const r = aclRunner({ sids: {} });
    await assert.rejects(
        ancestorAcl.grantTraverse([target], 'gone', { run: r.run, root, platform: 'win32', log: () => {} }),
        (e) => e.code === 'traverse_acl_failed');
    assert.strictEqual(r.icaclsCalls.length, 0);
});

test('the data root is the parent of the machine store', () => {
    const before = process.env.AEGIS_DATA_ROOT;
    process.env.AEGIS_DATA_ROOT = path.join(os.tmpdir(), 'some-root');
    try {
        assert.strictEqual(ancestorAcl.dataRoot(), path.resolve(process.env.AEGIS_DATA_ROOT));
    } finally {
        if (before === undefined) delete process.env.AEGIS_DATA_ROOT;
        else process.env.AEGIS_DATA_ROOT = before;
    }
});

test('a parent below the root that is a link: nothing is written anywhere, and a log line names it', { skip: !WIN && 'junctions are Windows only' }, async (t) => {
    ancestorAcl._reset();
    const { root, mk } = realRoot(t);
    // `tenants\alpha` is a junction onto another folder: an entry written
    // through it would land on that folder's parents' children, not alpha's.
    const elsewhere = mk('elsewhere', 'alpha');
    fs.mkdirSync(path.join(root, 'tenants'));
    fs.symlinkSync(elsewhere, path.join(root, 'tenants', 'alpha'), 'junction');
    const target = mk('tenants', 'alpha', 'deploy', 'sites', 'shop', 'current');
    const r = aclRunner();
    const lines = [];

    await assert.rejects(
        ancestorAcl.grantTraverse([target], 'run-a', { run: r.run, root, platform: 'win32', log: (l) => lines.push(l) }),
        (e) => e.code === 'traverse_acl_failed' && e.message.includes(path.join(root, 'tenants', 'alpha')));
    assert.strictEqual(r.icaclsCalls.length, 0);
    assert.ok(lines.some((l) => l.includes(path.join(root, 'tenants', 'alpha'))), lines.join('\n'));
});

// A mount point in its volume form is not always read as a link by `lstat`:
// the parent is judged by its real path, like every other folder Deploy walks.
test('a parent below the root that is a mount point in its volume form: nothing written, and the error says linked', { skip: !WIN && 'mount points are Windows only' }, async (t) => {
    ancestorAcl._reset();
    const { root, mk } = realRoot(t);
    const elsewhere = mk('elsewhere');
    const tenants = path.join(root, 'tenants');
    fs.mkdirSync(tenants);
    const set = require('./helpers/reparse').mountPoints([{ kind: 'volume', link: tenants, target: elsewhere }]);
    assert.strictEqual(set[0].ok, true, JSON.stringify(set));
    try {
        const target = mk('tenants', 'alpha', 'deploy', 'sites', 'shop', 'current');
        const r = aclRunner();
        await assert.rejects(
            ancestorAcl.grantTraverse([target], 'run-a', { run: r.run, root, platform: 'win32', log: () => { } }),
            (e) => e.code === 'traverse_acl_failed' && e.linked === true);
        assert.strictEqual(r.icaclsCalls.length, 0);
    } finally {
        // The mount point itself, before the tree is removed under it.
        fs.rmdirSync(tenants);
    }
});

// The data root may itself be a junction, the operator's choice: a folder
// named by its real path (a release behind `current`) still gets its parents.
test('a data root that is a junction: a target named by its real path gets its parents, the root under neither form', { skip: !WIN && 'junctions are Windows only' }, async (t) => {
    ancestorAcl._reset();
    const { root, mk } = realRoot(t);
    const real = mk('real-root');
    const rootLink = path.join(root, 'root-link');
    fs.symlinkSync(real, rootLink, 'junction');
    const target = mk('real-root', 'tenants', 'alpha', 'deploy', 'sites', 'shop', 'releases', 'abc');
    const r = aclRunner();
    await ancestorAcl.grantTraverse([fs.realpathSync.native(target)], 'run-a', { run: r.run, root: rootLink, platform: 'win32', log: () => { } });
    const dirs = r.icaclsCalls.map((c) => c[0].toLowerCase());
    assert.ok(dirs.includes(path.join(fs.realpathSync.native(real), 'tenants', 'alpha').toLowerCase()), dirs.join('\n'));
});
