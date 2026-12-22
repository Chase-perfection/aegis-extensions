using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.Principal;

// Gives a tree back to the service: every entry owned by it, with no access
// list of its own, so that it inherits the folder's again.
//
// Not icacls: an account may close what it wrote to everyone, its owner's
// default rights included, and icacls does not use the privileges that open it
// all the same. Here each entry is opened with them, by handle and as itself:
// a link is changed as a link and never entered.
public static class TakeBack
{
    const uint READ_CONTROL = 0x20000, WRITE_DAC = 0x40000, WRITE_OWNER = 0x80000;
    const uint FILE_SHARE_ALL = 7, OPEN_EXISTING = 3, BACKUP_SEMANTICS = 0x02000000, OPEN_REPARSE_POINT = 0x00200000;
    const uint OWNER = 1, DACL = 4, UNPROTECTED_DACL = 0x20000000;
    const int SE_FILE_OBJECT = 1;

    [StructLayout(LayoutKind.Sequential, Pack = 4)]
    struct TOKEN_PRIVILEGE { public int Count; public long Luid; public int Attributes; }

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern Microsoft.Win32.SafeHandles.SafeFileHandle CreateFileW(string name, uint access, uint share, IntPtr sa, uint disposition, uint flags, IntPtr template);
    [DllImport("advapi32.dll")]
    static extern int SetSecurityInfo(Microsoft.Win32.SafeHandles.SafeFileHandle handle, int type, uint info, byte[] owner, IntPtr group, byte[] dacl, IntPtr sacl);
    [DllImport("kernel32.dll")] static extern IntPtr GetCurrentProcess();
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
    [DllImport("advapi32.dll", SetLastError = true)] static extern bool OpenProcessToken(IntPtr process, uint access, out IntPtr token);
    [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern bool LookupPrivilegeValueW(string system, string name, out long luid);
    [DllImport("advapi32.dll", SetLastError = true)]
    static extern bool AdjustTokenPrivileges(IntPtr token, bool disableAll, ref TOKEN_PRIVILEGE state, int length, IntPtr previous, IntPtr needed);

    // Missing ones are left out: opening an entry then says so.
    static void EnablePrivileges()
    {
        IntPtr token;
        if (!OpenProcessToken(GetCurrentProcess(), 0x28, out token)) throw new Win32Exception();
        try
        {
            foreach (var name in new[] { "SeBackupPrivilege", "SeRestorePrivilege", "SeTakeOwnershipPrivilege" })
            {
                var state = new TOKEN_PRIVILEGE { Count = 1, Attributes = 2 };
                if (!LookupPrivilegeValueW(null, name, out state.Luid)) throw new Win32Exception();
                AdjustTokenPrivileges(token, false, ref state, 0, IntPtr.Zero, IntPtr.Zero);
            }
        }
        finally { CloseHandle(token); }
    }

    static void Reset(string path, byte[] owner)
    {
        using (var h = CreateFileW(path, READ_CONTROL | WRITE_DAC | WRITE_OWNER, FILE_SHARE_ALL, IntPtr.Zero, OPEN_EXISTING, BACKUP_SEMANTICS | OPEN_REPARSE_POINT, IntPtr.Zero))
        {
            if (h.IsInvalid) throw new Win32Exception(Marshal.GetLastWin32Error());
            // An empty list, not protected: only what the parent gives.
            var empty = new byte[] { 2, 0, 8, 0, 0, 0, 0, 0 };
            var code = SetSecurityInfo(h, SE_FILE_OBJECT, OWNER | DACL | UNPROTECTED_DACL, owner, IntPtr.Zero, empty, IntPtr.Zero);
            if (code != 0) throw new Win32Exception(code);
        }
    }

    // What `root` holds, `root` itself left as it is, and in it the entry named
    // `except`, if any. From the top down: a folder is given back before it is
    // listed. Returns how many entries.
    public static int Below(string root, string except)
    {
        EnablePrivileges();
        var sid = WindowsIdentity.GetCurrent().User;
        var owner = new byte[sid.BinaryLength];
        sid.GetBinaryForm(owner, 0);
        var count = 0;
        var folders = new Stack<string>();
        folders.Push(root.StartsWith(@"\\?\") ? root : @"\\?\" + root);
        for (var top = true; folders.Count > 0; top = false)
        {
            foreach (var entry in new DirectoryInfo(folders.Pop()).EnumerateFileSystemInfos("*", new EnumerationOptions { AttributesToSkip = 0, IgnoreInaccessible = false }))
            {
                if (top && entry.Name == except) continue;
                try { Reset(entry.FullName, owner); }
                catch (Win32Exception e) { throw new IOException(entry.FullName + ": " + e.Message); }
                count++;
                if (entry is DirectoryInfo && (entry.Attributes & FileAttributes.ReparsePoint) == 0) folders.Push(entry.FullName);
            }
        }
        return count;
    }
}
