using System;
using System.ComponentModel;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using Microsoft.Win32.SafeHandles;

// Lists a folder, and puts, reads and deletes one file, inside a project's data folder, by handle.
//
// The site account writes that folder while the service works in it, so a
// path checked and then used can lead elsewhere the second time: the account
// renames a subfolder and leaves a junction in its place. Here each folder is
// opened as itself from the handle of its parent, one name at a time. A link
// is refused, and nothing the account does afterwards moves the handle.
public static class DataFile
{
    public class Refused : Exception { public Refused(string code) : base(code) { } }

    const uint DELETE = 0x10000, SYNCHRONIZE = 0x100000, GENERIC_READ = 0x80000000, GENERIC_WRITE = 0x40000000;
    const uint FOLDER_ACCESS = SYNCHRONIZE | 0x1 | 0x2 | 0x4 | 0x20 | 0x80; // list, add file, add folder, traverse, read attributes
    const uint SHARE_READ = 1, SHARE_ALL = 7;
    const uint OPEN = 1, CREATE = 2, OPEN_IF = 3;
    const uint DIRECTORY = 0x1, SYNC = 0x20, NOT_DIRECTORY = 0x40, AS_ITSELF = 0x200000;
    const uint CASE_INSENSITIVE = 0x40, DONT_REPARSE = 0x1000;
    const uint ATTR_DIRECTORY = 0x10, ATTR_REPARSE = 0x400;

    [StructLayout(LayoutKind.Sequential)]
    struct UNICODE_STRING { public ushort Length; public ushort MaximumLength; public IntPtr Buffer; }
    [StructLayout(LayoutKind.Sequential)]
    struct OBJECT_ATTRIBUTES { public int Length; public IntPtr RootDirectory; public IntPtr ObjectName; public uint Attributes; public IntPtr SecurityDescriptor; public IntPtr SecurityQualityOfService; }
    [StructLayout(LayoutKind.Sequential)]
    struct IO_STATUS_BLOCK { public IntPtr Status; public IntPtr Information; }
    [StructLayout(LayoutKind.Sequential, Pack = 4)]
    struct FILE_INFO { public uint Attributes; public long Created; public long Accessed; public long Written; public uint Volume; public uint SizeHigh; public uint SizeLow; public uint Links; public uint IndexHigh; public uint IndexLow; }

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern SafeFileHandle CreateFileW(string name, uint access, uint share, IntPtr sa, uint disposition, uint flags, IntPtr template);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool GetFileInformationByHandle(SafeFileHandle h, out FILE_INFO info);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool GetFileInformationByHandleEx(SafeFileHandle h, int infoClass, IntPtr buffer, uint size);
    [DllImport("ntdll.dll")]
    static extern int NtCreateFile(out SafeFileHandle h, uint access, ref OBJECT_ATTRIBUTES oa, out IO_STATUS_BLOCK io, IntPtr size, uint attributes, uint share, uint disposition, uint options, IntPtr ea, uint eaLength);
    [DllImport("ntdll.dll")]
    static extern int NtSetInformationFile(SafeFileHandle h, out IO_STATUS_BLOCK io, byte[] info, uint length, int infoClass);

    static Refused Status(int status)
    {
        switch ((uint)status)
        {
            case 0xC0000034: case 0xC000003A: return new Refused("unknown_path");  // no such name, or folder on the way
            case 0xC0000035: return new Refused("file_exists");
            case 0xC0000043: case 0xC0000022: case 0xC0000056: return new Refused("file_busy"); // shared, denied, being deleted
            case 0xC00000BA: return new Refused("not_a_file");
            case 0xC0000103: case 0xC000050B: return new Refused("bad_path");      // not a folder, or a link
            case 0xC000007F: return new Refused("disk_full");
            default: return new Refused("status_" + ((uint)status).ToString("X8"));
        }
    }

    static FILE_INFO Plain(SafeFileHandle h, bool folder)
    {
        FILE_INFO info;
        if (!GetFileInformationByHandle(h, out info)) throw new Win32Exception(Marshal.GetLastWin32Error());
        if ((info.Attributes & ATTR_REPARSE) != 0) throw new Refused("bad_path");
        if (((info.Attributes & ATTR_DIRECTORY) != 0) != folder) throw new Refused(folder ? "bad_path" : "not_a_file");
        return info;
    }

    // `name` in the folder `parent` is a handle on, as itself: a link is
    // opened as a link, then refused by its attributes.
    static SafeFileHandle Child(SafeFileHandle parent, string name, uint access, uint share, uint disposition, uint options)
    {
        if (name.Length == 0 || name == "." || name == ".." || name.IndexOfAny(new[] { '\\', '/', ':' }) >= 0) throw new Refused("bad_path");
        var chars = Marshal.StringToHGlobalUni(name);
        var pointer = Marshal.AllocHGlobal(Marshal.SizeOf(typeof(UNICODE_STRING)));
        var held = false;
        try
        {
            var length = (ushort)(name.Length * 2);
            Marshal.StructureToPtr(new UNICODE_STRING { Length = length, MaximumLength = length, Buffer = chars }, pointer, false);
            parent.DangerousAddRef(ref held);
            var oa = new OBJECT_ATTRIBUTES { RootDirectory = parent.DangerousGetHandle(), ObjectName = pointer, Attributes = CASE_INSENSITIVE | DONT_REPARSE };
            oa.Length = Marshal.SizeOf(typeof(OBJECT_ATTRIBUTES));
            SafeFileHandle h;
            IO_STATUS_BLOCK io;
            var status = NtCreateFile(out h, access | SYNCHRONIZE, ref oa, out io, IntPtr.Zero, 0x80, share, disposition, options | SYNC | AS_ITSELF, IntPtr.Zero, 0);
            if (status != 0) { h.Dispose(); throw Status(status); }
            return h;
        }
        finally
        {
            if (held) parent.DangerousRelease();
            Marshal.FreeHGlobal(pointer);
            Marshal.FreeHGlobal(chars);
        }
    }

    // The folder holding the last of `names`, each one on the way opened from
    // the one before. `make` creates the missing ones.
    static SafeFileHandle Folder(string root, string[] names, bool make)
    {
        var at = CreateFileW(root.StartsWith(@"\\") ? root : @"\\?\" + root, FOLDER_ACCESS, SHARE_ALL, IntPtr.Zero, 3, 0x02000000 | AS_ITSELF, IntPtr.Zero);
        if (at.IsInvalid) throw new Win32Exception(Marshal.GetLastWin32Error());
        try
        {
            Plain(at, true);
            for (var i = 0; i < names.Length - 1; i++)
            {
                var next = Child(at, names[i], FOLDER_ACCESS, SHARE_ALL, make ? OPEN_IF : OPEN, DIRECTORY);
                at.Dispose();
                at = next;
                Plain(at, true);
            }
            return at;
        }
        catch { at.Dispose(); throw; }
    }

    static void Set(SafeFileHandle h, byte[] info, int infoClass)
    {
        IO_STATUS_BLOCK io;
        var status = NtSetInformationFile(h, out io, info, (uint)info.Length, infoClass);
        if (status != 0) throw Status(status);
    }

    static void Delete(SafeFileHandle h)
    {
        // Read-only too: the site may set that on its own files. Windows
        // before 1809 does not know this form.
        try { Set(h, BitConverter.GetBytes(0x1 | 0x10), 64); }
        catch (Refused) { Set(h, new byte[] { 1 }, 13); }
    }

    // A name alone, no folder: renamed where it is, whatever its path became.
    static void Rename(SafeFileHandle h, string name, bool replace)
    {
        var text = Encoding.Unicode.GetBytes(name);
        var lengthAt = IntPtr.Size * 2;
        var info = new byte[Math.Max(lengthAt + 4 + text.Length, lengthAt + 8)];
        info[0] = (byte)(replace ? 1 : 0);
        BitConverter.GetBytes(text.Length).CopyTo(info, lengthAt);
        text.CopyTo(info, lengthAt + 4);
        Set(h, info, 10);
    }

    // Copies `source`, which only the service can write, to the last of
    // `names` under `root`. Written under `temporary` first, shared with
    // nobody, so a cut copy leaves the old file whole. The new file is made in
    // its folder rather than moved into it: it inherits that folder's rights.
    public static void Put(string source, string root, string[] names, string temporary, bool replace)
    {
        using (var folder = Folder(root, names, true))
        using (var h = Child(folder, temporary, GENERIC_WRITE | DELETE, 0, CREATE, NOT_DIRECTORY))
        {
            try
            {
                using (var input = new FileStream(source, FileMode.Open, FileAccess.Read, FileShare.Read))
                {
                    var output = new FileStream(h, FileAccess.Write, 1 << 16);
                    input.CopyTo(output, 1 << 20);
                    output.Flush(true);
                    Rename(h, names[names.Length - 1], replace);
                }
            }
            catch
            {
                try { Delete(h); } catch { }
                throw;
            }
        }
    }

    // Up to `max` entries of the folder `names` leads to, one line each:
    // type, bytes, date in ms since 1970, name in base64 (UTF-8). A name
    // starting with `temporary` is what a cut Put left: deleted, unless a Put
    // still holds it, and not listed.
    public static string List(string root, string[] names, string temporary, string hidden, int max)
    {
        const int size = 1 << 16;
        var lines = new StringBuilder();
        var full = new string[names.Length + 1];
        names.CopyTo(full, 0);
        var buffer = Marshal.AllocHGlobal(size);
        try
        {
            using (var folder = Folder(root, full, false))
            {
                var count = 0;
                while (count < max && GetFileInformationByHandleEx(folder, 14, buffer, size))
                {
                    for (var at = buffer; ; )
                    {
                        var name = Marshal.PtrToStringUni(IntPtr.Add(at, 68), Marshal.ReadInt32(at, 60) / 2);
                        var attributes = (uint)Marshal.ReadInt32(at, 56);
                        if (name.StartsWith(temporary, StringComparison.OrdinalIgnoreCase))
                        {
                            try { using (var h = Child(folder, name, DELETE | 0x80, 0, OPEN, NOT_DIRECTORY)) Delete(h); } catch (Refused) { }
                        }
                        else if (name != "." && name != ".." && name != hidden && count < max)
                        {
                            var type = (attributes & ATTR_REPARSE) != 0 ? "link" : (attributes & ATTR_DIRECTORY) != 0 ? "folder" : "file";
                            lines.Append(type).Append(' ').Append(Marshal.ReadInt64(at, 40)).Append(' ')
                                .Append(Marshal.ReadInt64(at, 24) / 10000 - 11644473600000).Append(' ')
                                .Append(Convert.ToBase64String(Encoding.UTF8.GetBytes(name))).Append('\n');
                            count++;
                        }
                        var next = Marshal.ReadInt32(at, 0);
                        if (next == 0) break;
                        at = IntPtr.Add(at, next);
                    }
                }
                var error = Marshal.GetLastWin32Error();
                if (count < max && error != 18) throw new Win32Exception(error); // 18: no more files
            }
            return lines.ToString();
        }
        finally { Marshal.FreeHGlobal(buffer); }
    }

    static SafeFileHandle Existing(string root, string[] names, uint access, uint share)
    {
        using (var folder = Folder(root, names, false))
        {
            var h = Child(folder, names[names.Length - 1], access, share, OPEN, NOT_DIRECTORY);
            try
            {
                // A second name may be another project's file.
                if (Plain(h, false).Links > 1) throw new Refused("bad_path");
                return h;
            }
            catch { h.Dispose(); throw; }
        }
    }

    // Copies the file to `target`, a new file in a folder of the service's.
    public static long Take(string root, string[] names, string target)
    {
        using (var h = Existing(root, names, GENERIC_READ, SHARE_ALL))
        using (var input = new FileStream(h, FileAccess.Read, 1 << 16))
        using (var output = new FileStream(target, FileMode.CreateNew, FileAccess.Write, FileShare.Read))
        {
            input.CopyTo(output, 1 << 20);
            return output.Length;
        }
    }

    // Deletes the file and returns "<bytes> <sha256>" of what it held.
    public static string Remove(string root, string[] names)
    {
        using (var h = Existing(root, names, GENERIC_READ | DELETE, SHARE_READ))
        using (var input = new FileStream(h, FileAccess.Read, 1 << 16))
        using (var sha = SHA256.Create())
        {
            var hash = BitConverter.ToString(sha.ComputeHash(input)).Replace("-", "").ToLowerInvariant();
            var bytes = input.Length;
            Delete(h);
            return bytes + " " + hash;
        }
    }
}
