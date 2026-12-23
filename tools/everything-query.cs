using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Windows.Forms;

public sealed class BmsRadarEverythingIpc : NativeWindow {
    private const int WM_COPYDATA = 0x004A;
    private const int WM_USER = 0x0400;
    private const uint EVERYTHING_IPC_COPYDATAQUERYW = 2;
    private const int EVERYTHING_IPC_IS_DB_LOADED = 401;

    [StructLayout(LayoutKind.Sequential)]
    private struct COPYDATASTRUCT {
        public IntPtr dwData;
        public int cbData;
        public IntPtr lpData;
    }

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern IntPtr FindWindow(string lpClassName, string lpWindowName);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern IntPtr SendMessage(IntPtr hWnd, int Msg, IntPtr wParam, ref COPYDATASTRUCT lParam);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern IntPtr SendMessage(IntPtr hWnd, int Msg, IntPtr wParam, IntPtr lParam);

    private List<string> _results;
    private bool _gotReply;
    private readonly IntPtr _replyId = (IntPtr)1;

    public BmsRadarEverythingIpc() {
        var cp = new CreateParams();
        cp.Caption = "BmsRadarEverythingIpc";
        this.CreateHandle(cp);
    }

    protected override void WndProc(ref Message m) {
        if (m.Msg == WM_COPYDATA) {
            var cds = (COPYDATASTRUCT)Marshal.PtrToStructure(m.LParam, typeof(COPYDATASTRUCT));
            if (cds.dwData == _replyId) {
                ParseListW(cds.lpData);
                _gotReply = true;
                m.Result = (IntPtr)1;
                return;
            }
        }
        base.WndProc(ref m);
    }

    private void ParseListW(IntPtr ptr) {
        int numItems = Marshal.ReadInt32(ptr, 20);
        var list = new List<string>(numItems);
        int itemBase = 28;
        for (int i = 0; i < numItems; i++) {
            int off = itemBase + i * 12;
            int fnameOff = Marshal.ReadInt32(ptr, off + 4);
            int pathOff = Marshal.ReadInt32(ptr, off + 8);
            string dir = Marshal.PtrToStringUni(IntPtr.Add(ptr, pathOff));
            string name = Marshal.PtrToStringUni(IntPtr.Add(ptr, fnameOff));
            if (!string.IsNullOrEmpty(dir)) {
                list.Add(dir.EndsWith("\\") ? (dir + name) : (dir + "\\" + name));
            } else if (!string.IsNullOrEmpty(name)) {
                list.Add(name);
            }
        }
        _results = list;
    }

    private static IntPtr FindTarget(out string instanceName) {
        IntPtr h = FindWindow("EVERYTHING_TASKBAR_NOTIFICATION", null);
        if (h != IntPtr.Zero) {
            instanceName = "1.4";
            return h;
        }
        h = FindWindow("EVERYTHING_TASKBAR_NOTIFICATION_(1.5a)", null);
        if (h != IntPtr.Zero) {
            instanceName = "1.5a";
            return h;
        }
        instanceName = "";
        return IntPtr.Zero;
    }

    private List<string> Query(IntPtr hwnd, string search, int timeoutMs) {
        _results = null;
        _gotReply = false;
        byte[] strBytes = Encoding.Unicode.GetBytes(search + "\0");
        int size = 20 + strBytes.Length;
        IntPtr buf = Marshal.AllocHGlobal(size);
        try {
            Marshal.WriteInt32(buf, 0, this.Handle.ToInt32());
            Marshal.WriteInt32(buf, 4, _replyId.ToInt32());
            Marshal.WriteInt32(buf, 8, 0);
            Marshal.WriteInt32(buf, 12, 0);
            Marshal.WriteInt32(buf, 16, unchecked((int)0xFFFFFFFF));
            Marshal.Copy(strBytes, 0, IntPtr.Add(buf, 20), strBytes.Length);

            var cds = new COPYDATASTRUCT {
                dwData = (IntPtr)EVERYTHING_IPC_COPYDATAQUERYW,
                cbData = size,
                lpData = buf
            };
            IntPtr sent = SendMessage(hwnd, WM_COPYDATA, this.Handle, ref cds);
            if (sent == IntPtr.Zero) return null;

            var sw = Stopwatch.StartNew();
            while (!_gotReply && sw.ElapsedMilliseconds < timeoutMs) {
                Application.DoEvents();
                if (!_gotReply) System.Threading.Thread.Sleep(2);
            }
            return _results;
        } finally {
            Marshal.FreeHGlobal(buf);
        }
    }

    private static string JsonEscape(string s) {
        if (string.IsNullOrEmpty(s)) return "";
        var sb = new StringBuilder(s.Length + 8);
        for (int i = 0; i < s.Length; i++) {
            char c = s[i];
            switch (c) {
                case '"': sb.Append("\\\""); break;
                case '\\': sb.Append("\\\\"); break;
                case '\b': sb.Append("\\b"); break;
                case '\f': sb.Append("\\f"); break;
                case '\n': sb.Append("\\n"); break;
                case '\r': sb.Append("\\r"); break;
                case '\t': sb.Append("\\t"); break;
                default:
                    if (c < 0x20) {
                        sb.Append("\\u");
                        sb.Append(((int)c).ToString("x4"));
                    } else {
                        sb.Append(c);
                    }
                    break;
            }
        }
        return sb.ToString();
    }

    private static bool IsDriveRoot(string p) {
        if (string.IsNullOrEmpty(p)) return false;
        string t = p.TrimEnd('\\');
        return t.Length == 2 && char.IsLetter(t[0]) && t[1] == ':';
    }

    private static void WriteUnavailable(string outFile, string reason) {
        var utf8 = new UTF8Encoding(false);
        File.WriteAllText(outFile, "{\"available\":false,\"reason\":\"" + JsonEscape(reason) + "\"}", utf8);
    }

    public static void Execute(string[] roots, string[] exts, string outFile, int timeoutMs) {
        var utf8 = new UTF8Encoding(false);
        string instanceName;
        IntPtr hwnd = FindTarget(out instanceName);
        if (hwnd == IntPtr.Zero) {
            WriteUnavailable(outFile, "not-running");
            return;
        }
        IntPtr dbLoaded = SendMessage(hwnd, WM_USER, (IntPtr)EVERYTHING_IPC_IS_DB_LOADED, IntPtr.Zero);
        if (dbLoaded == IntPtr.Zero) {
            WriteUnavailable(outFile, "db-not-loaded");
            return;
        }

        var cleanRoots = new List<string>();
        var rootSeen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        for (int i = 0; i < roots.Length; i++) {
            if (string.IsNullOrWhiteSpace(roots[i])) continue;
            string r = roots[i].Trim().Replace('/', '\\');
            while (r.Length > 3 && r.EndsWith("\\")) r = r.TrimEnd('\\');
            if (rootSeen.Add(r)) cleanRoots.Add(r);
        }

        if (cleanRoots.Count == 0) {
            File.WriteAllText(outFile, "{\"available\":true,\"instance\":\"" + JsonEscape(instanceName) + "\",\"queryMs\":0,\"indexedRoots\":[],\"files\":[]}", utf8);
            return;
        }

        var sw = Stopwatch.StartNew();
        var client = new BmsRadarEverythingIpc();
        try {
            var indexedRoots = new List<string>();
            var indexedSeen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            var nonDriveRoots = new List<string>();
            for (int i = 0; i < cleanRoots.Count; i++) {
                if (!IsDriveRoot(cleanRoots[i])) nonDriveRoots.Add(cleanRoots[i]);
            }

            if (nonDriveRoots.Count > 0) {
                var orFld = new StringBuilder();
                for (int i = 0; i < nonDriveRoots.Count; i++) {
                    if (i > 0) orFld.Append('|');
                    orFld.Append("wfn:\"").Append(nonDriveRoots[i]).Append('"');
                }
                var fldRes = client.Query(hwnd, "folder: <" + orFld.ToString() + ">", timeoutMs);
                if (fldRes == null) {
                    WriteUnavailable(outFile, "folder-query-timeout");
                    return;
                }
                for (int i = 0; i < fldRes.Count; i++) {
                    string p = fldRes[i].TrimEnd('\\');
                    if (rootSeen.Contains(p) && indexedSeen.Add(p)) {
                        indexedRoots.Add(p);
                    }
                }
            }

            var extJoin = string.Join(";", exts);
            var orPaths = new StringBuilder();
            for (int i = 0; i < cleanRoots.Count; i++) {
                if (i > 0) orPaths.Append('|');
                string r = cleanRoots[i];
                if (!r.EndsWith("\\")) r += "\\";
                orPaths.Append('"').Append(r).Append('"');
            }
            string fileQuery = "file: ext:" + extJoin + " <" + orPaths.ToString() + ">";
            var fileRes = client.Query(hwnd, fileQuery, timeoutMs);
            if (fileRes == null) {
                WriteUnavailable(outFile, "file-query-timeout");
                return;
            }
            sw.Stop();

            var fileSeen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            var uniqueFiles = new List<string>(fileRes.Count);
            for (int i = 0; i < fileRes.Count; i++) {
                string fp = fileRes[i];
                if (!string.IsNullOrEmpty(fp) && fileSeen.Add(fp)) {
                    uniqueFiles.Add(fp);
                }
            }

            using (var writer = new StreamWriter(outFile, false, utf8, 65536)) {
                writer.Write("{\"available\":true,\"instance\":\"");
                writer.Write(JsonEscape(instanceName));
                writer.Write("\",\"queryMs\":");
                writer.Write(sw.ElapsedMilliseconds);
                writer.Write(",\"indexedRoots\":[");
                for (int i = 0; i < indexedRoots.Count; i++) {
                    if (i > 0) writer.Write(',');
                    writer.Write('"');
                    writer.Write(JsonEscape(indexedRoots[i]));
                    writer.Write('"');
                }
                writer.Write("],\"files\":[");
                for (int i = 0; i < uniqueFiles.Count; i++) {
                    if (i > 0) writer.Write(',');
                    writer.Write('"');
                    writer.Write(JsonEscape(uniqueFiles[i]));
                    writer.Write('"');
                }
                writer.Write("]}");
            }
        } finally {
            client.DestroyHandle();
        }
    }

    [STAThread]
    public static int Main(string[] args) {
        if (args.Length < 2) return 2;
        string inFile = args[0];
        string outFile = args[1];
        int timeoutMs = 8000;
        if (args.Length >= 3) {
            int parsed;
            if (int.TryParse(args[2], out parsed) && parsed > 0) timeoutMs = parsed;
        }
        try {
            if (!File.Exists(inFile)) {
                WriteUnavailable(outFile, "missing-input");
                return 0;
            }
            string[] lines = File.ReadAllLines(inFile, new UTF8Encoding(false));
            var exts = new List<string>();
            if (lines.Length > 0 && !string.IsNullOrWhiteSpace(lines[0])) {
                foreach (string rawExt in lines[0].Split(';')) {
                    string e = rawExt.Trim().TrimStart('.').ToLowerInvariant();
                    if (!string.IsNullOrEmpty(e)) exts.Add(e);
                }
            }
            var roots = new List<string>();
            for (int i = 1; i < lines.Length; i++) {
                string r = lines[i].Trim();
                if (!string.IsNullOrEmpty(r)) roots.Add(r);
            }
            Execute(roots.ToArray(), exts.ToArray(), outFile, timeoutMs);
            return 0;
        } catch (Exception ex) {
            try {
                WriteUnavailable(outFile, "ipc-failed: " + ex.Message);
            } catch {
                return 1;
            }
            return 0;
        }
    }
}
