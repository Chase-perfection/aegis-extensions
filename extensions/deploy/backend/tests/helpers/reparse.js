'use strict';

/**
 * Links the way a sandboxed process can plant them, and the access lists
 * read before and after, for the tests that measure what Windows does with
 * them.
 *
 * - A classic junction, by `mklink /J`, as any account makes one in a folder
 *   it can write.
 * - Mount points set by FSCTL_SET_REPARSE_POINT on an existing empty folder or
 *   file, from Windows PowerShell 5.1 in System32 and `Add-Type`: no privilege
 *   is needed for that either, and these are the forms libuv and `lstat` do
 *   not all read as a link. `volume` names the target as
 *   `\??\Volume{guid}\path`, `globalroot` as `\??\GLOBALROOT\Device\...\path`,
 *   `volumeRoot` mounts the whole volume. `file: true` sets it on a file.
 *
 * Every tool comes from System32 by full path: a PATH on a workstation can
 * carry a GNU `rd` or `whoami`. Nothing here matches a tool's text, which is
 * localised; results are exit codes, file system state and SDDL.
 */

const fs = require('fs');
const path = require('path');
const { execFileSync, spawnSync } = require('child_process');

function system32(exe) {
    const root = process.env.SystemRoot || process.env.windir || 'C:\\Windows';
    return path.join(root, 'System32', exe);
}

/** `cmd /d /s /c "<line>"`, the line passed as typed (no quoting by Node). */
function cmd(line, opts = {}) {
    return spawnSync(system32('cmd.exe'), ['/d', '/s', '/c', `"${line}"`],
        { encoding: 'utf8', windowsHide: true, windowsVerbatimArguments: true, ...opts });
}

function junction(link, target) {
    const r = cmd(`mklink /J "${link}" "${target}"`);
    if (r.status !== 0) throw new Error(`mklink /J ${link} failed (${r.status}): ${r.stderr || r.stdout}`);
}

const MOUNT_POINT_SOURCE = String.raw`
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Text;

public static class AegisReparse {
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern IntPtr CreateFileW(string name, uint access, uint share, IntPtr sa, uint disposition, uint flags, IntPtr template);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool DeviceIoControl(IntPtr h, uint code, byte[] inBuf, int inSize, IntPtr outBuf, int outSize, out int returned, IntPtr overlapped);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool CloseHandle(IntPtr h);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern bool GetVolumeNameForVolumeMountPointW(string mountPoint, StringBuilder name, int length);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern int QueryDosDeviceW(string device, StringBuilder target, int max);

    public static string VolumeName(string root) {
        var sb = new StringBuilder(64);
        if (!GetVolumeNameForVolumeMountPointW(root, sb, sb.Capacity)) throw new Win32Exception(Marshal.GetLastWin32Error());
        return sb.ToString();
    }

    public static string DosDevice(string drive) {
        var sb = new StringBuilder(1024);
        if (QueryDosDeviceW(drive, sb, sb.Capacity) == 0) throw new Win32Exception(Marshal.GetLastWin32Error());
        return sb.ToString();
    }

    public static void SetMountPoint(string link, string substitute, string print) {
        // GENERIC_WRITE, share all, OPEN_EXISTING, BACKUP_SEMANTICS | OPEN_REPARSE_POINT.
        IntPtr h = CreateFileW(link, 0x40000000, 7, IntPtr.Zero, 3, 0x02000000 | 0x00200000, IntPtr.Zero);
        if (h == new IntPtr(-1)) throw new Win32Exception(Marshal.GetLastWin32Error());
        try {
            byte[] sub = Encoding.Unicode.GetBytes(substitute);
            byte[] pr = Encoding.Unicode.GetBytes(print);
            int dataLength = 8 + sub.Length + 2 + pr.Length + 2;
            byte[] buf = new byte[8 + dataLength];
            BitConverter.GetBytes(0xA0000003u).CopyTo(buf, 0);
            BitConverter.GetBytes((ushort)dataLength).CopyTo(buf, 4);
            BitConverter.GetBytes((ushort)0).CopyTo(buf, 8);
            BitConverter.GetBytes((ushort)sub.Length).CopyTo(buf, 10);
            BitConverter.GetBytes((ushort)(sub.Length + 2)).CopyTo(buf, 12);
            BitConverter.GetBytes((ushort)pr.Length).CopyTo(buf, 14);
            sub.CopyTo(buf, 16);
            pr.CopyTo(buf, 16 + sub.Length + 2);
            int returned;
            if (!DeviceIoControl(h, 0x000900A4, buf, buf.Length, IntPtr.Zero, 0, out returned, IntPtr.Zero)) {
                throw new Win32Exception(Marshal.GetLastWin32Error());
            }
        } finally {
            CloseHandle(h);
        }
    }
}
`;

const MOUNT_POINT_SCRIPT = `
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
${MOUNT_POINT_SOURCE}
'@
$out = @()
foreach ($i in ($env:AEGIS_REPARSE_JSON | ConvertFrom-Json)) {
    try {
        $target = [IO.Path]::GetFullPath($i.target)
        $drive = $target.Substring(0, 2)
        $rest = $target.Substring(3)
        switch ($i.kind) {
            'volume' { $sub = '\\??\\' + [AegisReparse]::VolumeName($drive + '\\').Substring(4) + $rest }
            'volumeRoot' { $sub = '\\??\\' + [AegisReparse]::VolumeName($drive + '\\').Substring(4) }
            'globalroot' { $sub = '\\??\\GLOBALROOT' + [AegisReparse]::DosDevice($drive) + '\\' + $rest }
            'plain' { $sub = '\\??\\' + $target }
            default { throw "unknown kind $($i.kind)" }
        }
        if (-not [IO.File]::Exists($i.link) -and -not [IO.Directory]::Exists($i.link)) {
            if ($i.file) { [IO.File]::WriteAllText($i.link, '') } else { [void][IO.Directory]::CreateDirectory($i.link) }
        }
        [AegisReparse]::SetMountPoint($i.link, $sub, $target)
        $out += [pscustomobject]@{ link = $i.link; ok = $true; substitute = $sub; code = 0; error = '' }
    } catch {
        $e = $_.Exception
        while ($e.InnerException -and -not ($e -is [ComponentModel.Win32Exception])) { $e = $e.InnerException }
        $code = 0
        if ($e -is [ComponentModel.Win32Exception]) { $code = $e.NativeErrorCode }
        $out += [pscustomobject]@{ link = $i.link; ok = $false; substitute = ''; code = $code; error = $_.Exception.Message }
    }
}
ConvertTo-Json -InputObject @($out) -Compress
`;

/**
 * Sets each `{ kind, link, target, file }` in one PowerShell call (Add-Type
 * costs a second or two). Returns one `{ link, ok, substitute, code, error }`
 * per item: a refusal by Windows is an answer, not a throw.
 */
function mountPoints(items) {
    if (!items.length) return [];
    const encoded = Buffer.from(MOUNT_POINT_SCRIPT, 'utf16le').toString('base64');
    const out = execFileSync(system32('WindowsPowerShell\\v1.0\\powershell.exe'),
        ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded],
        {
            encoding: 'utf8', windowsHide: true, timeout: 120000,
            env: windowsPowerShellEnv({ AEGIS_REPARSE_JSON: JSON.stringify(items) })
        });
    return JSON.parse(out.trim());
}

/** Throws with what icacls printed when it exits non-zero. */
function icacls(args) {
    return execFileSync(system32('icacls.exe'), args, { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
}

/**
 * The `/save` file for `target` (and everything under it with `tree`), as
 * text: each path on one line, its SDDL on the next. The save file goes in a
 * folder of its own under the temp folder (or `into`), never under `target`.
 */
function saveDacl(target, { tree = false, link = false, into } = {}) {
    const dir = into || fs.mkdtempSync(path.join(require('os').tmpdir(), 'aegis-acl-save-'));
    const file = path.join(dir, `${path.basename(target)}-${process.hrtime.bigint()}.acl`);
    try {
        icacls([target, '/save', file, ...(tree ? ['/T', '/C'] : []), ...(link ? ['/L'] : [])]);
        return fs.readFileSync(file).toString('utf16le').replace(/^\uFEFF/, '');
    } finally {
        fs.rmSync(into ? file : dir, { recursive: true, force: true });
    }
}

/** The SDDL lines of a `/save` file, path line excluded. */
function daclLines(saved) {
    return String(saved).split(/\r?\n/).map((l) => l.trim()).filter((l) => /^D:/.test(l));
}

const ALIASES = {
    SY: 'S-1-5-18', BA: 'S-1-5-32-544', BU: 'S-1-5-32-545', BG: 'S-1-5-32-546', PU: 'S-1-5-32-547',
    RD: 'S-1-5-32-555', MU: 'S-1-5-32-558', AN: 'S-1-5-7', WD: 'S-1-1-0', AU: 'S-1-5-11', CO: 'S-1-3-0', OW: 'S-1-3-4', IU: 'S-1-5-4'
};
const RIGHTS = { FA: 0x1f01ff, FR: 0x120089, FW: 0x120116, FX: 0x1200a0, GA: 0x10000000 };

/** `[{ type, flags: [...], mask, sid }]` of one SDDL DACL line. */
function aces(line) {
    return [...String(line).matchAll(/\(([^;)]*);([^;)]*);([^;)]*);[^;)]*;[^;)]*;([^;)]*)\)/g)].map((m) => ({
        type: m[1],
        flags: (m[2].match(/../g) || []),
        mask: /^0x/i.test(m[3]) ? parseInt(m[3], 16) : (RIGHTS[m[3]] || NaN),
        sid: Object.hasOwn(ALIASES, m[4]) ? ALIASES[m[4]] : m[4]
    }));
}

/** SID of the account this process runs as. */
function currentSid() {
    const out = execFileSync(system32('whoami.exe'), ['/user', '/fo', 'csv', '/nh'], { encoding: 'utf8', windowsHide: true });
    const m = /"(S-1-[0-9-]+)"/.exec(out);
    if (!m) throw new Error(`no SID in whoami output: ${out}`);
    return m[1];
}

/**
 * Removes a test folder without following anything in it. `fs.rmSync` with
 * `recursive` decides by `lstat`, which does not read a volume junction as a
 * link, and would descend into what it points at (a whole volume, for a
 * mount point). Entries are decided by `Dirent` instead; a link is unlinked,
 * or removed as an empty folder. Best effort: what cannot go stays.
 */
function removeNoFollow(p) {
    let entries = [];
    try { entries = fs.readdirSync(p, { withFileTypes: true }); } catch (_) { /* not listable: try the folder itself */ }
    for (const e of entries) {
        const child = path.join(p, e.name);
        if (e.isSymbolicLink()) {
            try { fs.unlinkSync(child); } catch (_) { try { fs.rmdirSync(child); } catch (_) { /* left */ } }
        } else if (e.isDirectory()) {
            removeNoFollow(child);
        } else {
            try { fs.unlinkSync(child); } catch (_) { /* left */ }
        }
    }
    try { fs.rmdirSync(p); } catch (_) { /* left */ }
}

/**
 * The environment for a Windows PowerShell 5.1 child. A runner that also has
 * PowerShell 7 exports its module path, and 5.1 then cannot load Get-Acl.
 */
function windowsPowerShellEnv(extra) {
    const env = Object.assign({}, process.env, extra);
    for (const key of Object.keys(env)) if (key.toLowerCase() === 'psmodulepath') delete env[key];
    return env;
}

module.exports = { windowsPowerShellEnv, system32, cmd, junction, mountPoints, icacls, saveDacl, daclLines, aces, currentSid, removeNoFollow };
