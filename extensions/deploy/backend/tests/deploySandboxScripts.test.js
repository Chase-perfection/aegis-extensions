'use strict';

/**
 * What the sandbox scripts may do as the backend's account in the folders a
 * sandbox account writes: nothing. pwsh runs as SYSTEM in production, and a
 * folder made or a file written there by path goes through whatever link the
 * account left in its place. The profile folders a command needs are made by
 * the account itself, in its own command line; the logs go to a folder the
 * account cannot open.
 *
 * Read from the scripts' source, plus the command line the shared helper
 * builds, run for real by cmd.exe.
 */

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync, spawnSync } = require('child_process');

const BUILD = path.join(__dirname, '..', 'build');
const SCRIPTS = {
    common: path.join(BUILD, 'sandbox-common.ps1'),
    build: path.join(BUILD, 'run-sandboxed-build.ps1'),
    server: path.join(__dirname, '..', 'runtime', 'run-sandboxed-server.ps1')
};
const SETUP = path.join(BUILD, 'setup', 'Create-BuildAccounts.ps1');

/** The script's code, comments and block comments removed. */
function code(file) {
    return fs.readFileSync(file, 'utf8')
        .replace(/<#[\s\S]*?#>/g, '')
        .split(/\r?\n/)
        .map((l) => l.replace(/(^|\s)#.*$/, ''))
        .join('\n');
}

/** Variables whose value is built from the home or the workspace folder. */
function derivedFrom(text, roots) {
    const tainted = new Set(roots.map((r) => r.toLowerCase()));
    for (let grew = true; grew;) {
        grew = false;
        for (const m of text.matchAll(/(\$[A-Za-z_][\w]*)\s*=\s*([^\n]+)/g)) {
            const name = m[1].toLowerCase();
            if (tainted.has(name)) continue;
            if ([...tainted].some((v) => m[2].toLowerCase().includes(v))) { tainted.add(name); grew = true; }
        }
        // foreach ($dir in $a, $b) binds $dir to them.
        for (const m of text.matchAll(/foreach\s*\(\s*(\$\w+)\s+in\s+([^)]+)\)/gi)) {
            const name = m[1].toLowerCase();
            if (!tainted.has(name) && [...tainted].some((v) => m[2].toLowerCase().includes(v))) { tainted.add(name); grew = true; }
        }
    }
    return tainted;
}

const WRITES = /New-Item|Set-Content|Add-Content|Out-File|\[(?:System\.)?IO\.(?:File|Directory)\]::|\bmkdir\b|\bmd\b/i;

test('no script writes by path in the home or the workspace of a sandbox account', () => {
    for (const [name, file] of Object.entries(SCRIPTS)) {
        const text = code(file);
        const tainted = derivedFrom(text, ['$HomeDir', '$WorkspaceDir']);
        const bad = text.split('\n').filter((l) => WRITES.test(l) && [...tainted].some((v) => l.toLowerCase().includes(v)));
        assert.deepStrictEqual(bad, [], `${name}: writes as the backend in a folder the account writes`);
    }
});

test('both launchers build their command line with Format-SandboxCommandLine', () => {
    for (const name of ['build', 'server']) {
        assert.match(code(SCRIPTS[name]), /Format-SandboxCommandLine\s+-Command/, name);
    }
});

test('the profile prefix is parenthesised, and md runs only where the folder is missing', () => {
    const text = code(SCRIPTS.common);
    const m = /function Format-SandboxCommandLine\s*\{([\s\S]*?)\n\}/.exec(text);
    assert.ok(m, 'Format-SandboxCommandLine is defined in sandbox-common.ps1');
    const body = m[1];
    const ifs = body.match(/if not exist/gi) || [];
    const guarded = body.match(/\(if not exist "%(\w+)%\\" md "%\1%"\)/g) || [];
    assert.strictEqual(ifs.length, 3, 'TEMP, APPDATA, LOCALAPPDATA');
    assert.strictEqual(guarded.length, ifs.length, 'every if not exist is in its own parentheses, with the trailing backslash');
    assert.strictEqual((body.match(/\bmd\b/g) || []).length, guarded.length, 'no md outside a guard');
});

/** What Format-SandboxCommandLine returns, from Windows PowerShell 5.1. */
function formatted(command, withProfile) {
    const ps = path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const env = Object.assign({}, process.env, { AEGIS_TEST_COMMAND: command });
    for (const k of Object.keys(env)) if (k.toLowerCase() === 'psmodulepath') delete env[k];
    return execFileSync(ps, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command',
        `. '${SCRIPTS.common.replace(/'/g, "''")}'; [Console]::Out.Write((Format-SandboxCommandLine -Command $env:AEGIS_TEST_COMMAND${withProfile ? ' -WithProfile' : ''}))`],
    { encoding: 'utf8', env, windowsHide: true });
}

/** Runs a full command line `"<cmd.exe>" /d /s /c "..."` as Windows would. */
function runLine(line, env) {
    const m = /^"([^"]+)" (.*)$/s.exec(line);
    assert.ok(m, `not a command line: ${line}`);
    return spawnSync(m[1], [m[2]], { encoding: 'utf8', env, windowsHide: true, windowsVerbatimArguments: true });
}

test('the command line the helper builds makes the missing profile folders and keeps the command\'s exit code and output', { skip: process.platform !== 'win32' }, (t) => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'aegis-prefix-'));
    t.after(() => fs.rmSync(home, { recursive: true, force: true }));
    const dirs = { TEMP: path.join(home, 'Temp'), APPDATA: path.join(home, 'AppData', 'Roaming'), LOCALAPPDATA: path.join(home, 'AppData', 'Local') };
    const env = { SystemRoot: process.env.SystemRoot, PATH: path.join(process.env.SystemRoot, 'System32'), ...dirs };
    for (const [command, status, stdout] of [['echo x', 0, 'x\r\n'], ['cmd /c exit 7', 7, ''], ['cmd /c exit 0 && echo y', 0, 'y\r\n']]) {
        for (const d of Object.values(dirs)) fs.rmSync(d, { recursive: true, force: true });
        const line = formatted(command, true);
        assert.match(line, /^"[^"]+\\cmd\.exe" \/d \/s \/c "/i, line);
        const r = runLine(line, env);
        assert.strictEqual(r.status, status, `${command}: ${r.stderr}`);
        assert.strictEqual(r.stdout, stdout, command);
        assert.strictEqual(r.stderr, '', command);
        for (const d of Object.values(dirs)) assert.ok(fs.existsSync(d), `${d} was not made`);
    }
    // Without -WithProfile (the probe, a purge): the command alone.
    assert.match(formatted('exit 0', false), /\/c "exit 0"$/);
});

test('setup gives a build account Modify on its workspace, and OWNER RIGHTS so what it creates gives it no more', () => {
    const text = code(SETUP);
    const rules = [...text.matchAll(/FileSystemAccessRule\(([^)]*)\)/g)].map((m) => m[1].replace(/\s+/g, ' '));
    assert.ok(rules.length > 0, 'the workspace rules were found');
    for (const r of rules) {
        if (/\$sid\b/.test(r)) assert.doesNotMatch(r, /FullControl/, `the build account keeps full control: ${r}`);
    }
    assert.doesNotMatch(text, /foreach\s*\(\s*\$\w+\s+in\s+@?\(?[^)]*\$sid\b[^)]*\)\)?\s*\{[^}]*FullControl/,
        'the build account is one of the grantees given full control');
    assert.ok(rules.some((r) => /\$sid\b/.test(r) && /'Modify'/.test(r)), 'the build account gets Modify');
    assert.ok(/S-1-3-4/.test(text) && rules.some((r) => /OwnerRights|S-1-3-4/i.test(r) && /'Modify'/.test(r)), 'OWNER RIGHTS gets Modify');
});

// The logs are opened by pwsh, as SYSTEM: a default path would be in a folder
// the account writes (the workspace, the home). The caller always names them.
test('the log paths are mandatory and have no default in the account folders', () => {
    const build = fs.readFileSync(SCRIPTS.build, 'utf8');
    const server = fs.readFileSync(SCRIPTS.server, 'utf8');
    assert.match(build, /\[Parameter\(Mandatory\)\]\[string\]\$InstallLog\b/);
    assert.match(build, /\[Parameter\(Mandatory\)\]\[string\]\$BuildLog\b/);
    assert.match(server, /\[Parameter\(Mandatory\)\]\[string\]\$LogFile\b/);
    assert.doesNotMatch(build, /Join-Path \$WorkspaceDir '[^']*\.log'/);
    assert.doesNotMatch(server, /Join-Path \$HomeDir '[^']*\.log'/);
});

// A process started with CreateProcessWithTokenW is already in a job of the
// Secondary Logon service when it is put in ours, so ours is nested under
// that job. A second command has a job of its own from the service, and
// Windows refuses to put it in a job nested under another (error 5): every
// build with an install command failed to start its build command. One job
// per command, then.
test('each build command gets a Job Object of its own', () => {
    const build = fs.readFileSync(SCRIPTS.build, 'utf8');
    const body = /function Invoke-Capped \{([\s\S]*?)\r?\n\}/.exec(build);
    assert.ok(body, 'Invoke-Capped not found');
    assert.match(body[1], /CreateCappedJob\(/, 'the job is not made per command');
    const outside = build.replace(body[0], '');
    assert.doesNotMatch(outside, /^\s*\$job\s*=\s*\[AegisBuild\.JobObject\]::CreateCappedJob/m, 'one job is still shared by the commands');
});
