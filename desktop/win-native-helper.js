'use strict';

const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');

const HELPER_CS_SOURCE = [
  'using System;',
  'using System.Collections.Generic;',
  'using System.Globalization;',
  'using System.Runtime.InteropServices;',
  'using System.Text;',
  'using System.Threading;',
  '',
  'internal static class MineradioWinHelper {',
  '  const int SystemMemoryListInformation = 0x50;',
  '  const int SystemFileCacheInformationEx = 0x51;',
  '  const uint SE_PRIVILEGE_ENABLED = 2;',
  '  const int TOKEN_ADJUST_PRIVILEGES = 0x0020;',
  '  const int TOKEN_QUERY = 0x0008;',
  '  const int PROCESS_QUERY_INFORMATION = 0x0400;',
  '  const int PROCESS_SET_QUOTA = 0x0100;',
  '  const int VK_MBUTTON = 4;',
  '  const int HOT_MARGIN_PX = 24;',
  '  const int POLL_ACTIVE_MS = 24;',
  '  const int POLL_IDLE_MS = 120;',
  '',
  '  [StructLayout(LayoutKind.Sequential)]',
  '  struct MEMORYSTATUSEX {',
  '    public uint dwLength;',
  '    public uint dwMemoryLoad;',
  '    public ulong ullTotalPhys;',
  '    public ulong ullAvailPhys;',
  '    public ulong ullTotalPageFile;',
  '    public ulong ullAvailPageFile;',
  '    public ulong ullTotalVirtual;',
  '    public ulong ullAvailVirtual;',
  '    public ulong ullAvailExtendedVirtual;',
  '  }',
  '',
  '  [StructLayout(LayoutKind.Sequential)]',
  '  struct SYSTEM_FILECACHE_INFORMATION {',
  '    public IntPtr CurrentSize;',
  '    public IntPtr PeakSize;',
  '    public uint PageFaultCount;',
  '    public IntPtr MinimumWorkingSet;',
  '    public IntPtr MaximumWorkingSet;',
  '    public IntPtr CurrentSizeIncludingTransitionInPages;',
  '    public IntPtr PeakSizeIncludingTransitionInPages;',
  '    public uint TransitionRePurposeCount;',
  '    public uint Flags;',
  '  }',
  '',
  '  [StructLayout(LayoutKind.Sequential)]',
  '  struct LUID { public uint LowPart; public int HighPart; }',
  '',
  '  [StructLayout(LayoutKind.Sequential)]',
  '  struct TOKEN_PRIVILEGES { public uint PrivilegeCount; public LUID Luid; public uint Attributes; }',
  '',
  '  [StructLayout(LayoutKind.Sequential)]',
  '  struct POINT { public int X; public int Y; }',
  '',
  '  sealed class HotBounds {',
  '    public readonly int X, Y, W, H;',
  '    public HotBounds(int x, int y, int w, int h) { X = x; Y = y; W = w; H = h; }',
  '  }',
  '',
  '  static volatile HotBounds s_currentBounds;',
  '  static volatile bool s_running;',
  '',
  '  [DllImport("user32.dll")] static extern short GetAsyncKeyState(int vKey);',
  '  [DllImport("user32.dll")] static extern bool GetCursorPos(out POINT lpPoint);',
  '  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern uint RegisterWindowMessage(string lpString);',
  '  [DllImport("psapi.dll")] static extern bool EmptyWorkingSet(IntPtr hProcess);',
  '  [DllImport("advapi32.dll", SetLastError = true)] static extern bool OpenProcessToken(IntPtr h, int access, out IntPtr token);',
  '  [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)] static extern bool LookupPrivilegeValue(string sys, string name, out LUID luid);',
  '  [DllImport("advapi32.dll", SetLastError = true)] static extern bool AdjustTokenPrivileges(IntPtr token, bool disableAll, ref TOKEN_PRIVILEGES tp, int len, IntPtr prev, IntPtr retLen);',
  '  [DllImport("advapi32.dll")] static extern bool GetTokenInformation(IntPtr token, int cls, ref int info, int len, out int ret);',
  '  [DllImport("ntdll.dll")] static extern int NtSetSystemInformation(int cls, IntPtr info, int len);',
  '  [DllImport("kernel32.dll")] static extern bool GlobalMemoryStatusEx(ref MEMORYSTATUSEX lpBuffer);',
  '  [DllImport("kernel32.dll")] static extern IntPtr GetCurrentProcess();',
  '  [DllImport("kernel32.dll")] static extern IntPtr OpenProcess(int access, bool inherit, int pid);',
  '  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);',
  '',
  '  static MEMORYSTATUSEX QueryMemStatus() {',
  '    MEMORYSTATUSEX s = new MEMORYSTATUSEX();',
  '    s.dwLength = (uint)Marshal.SizeOf(typeof(MEMORYSTATUSEX));',
  '    GlobalMemoryStatusEx(ref s);',
  '    return s;',
  '  }',
  '',
  '  static bool EnablePrivilege(string name) {',
  '    IntPtr token;',
  '    if (!OpenProcessToken(GetCurrentProcess(), TOKEN_ADJUST_PRIVILEGES | TOKEN_QUERY, out token)) return false;',
  '    try {',
  '      LUID luid;',
  '      if (!LookupPrivilegeValue(null, name, out luid)) return false;',
  '      TOKEN_PRIVILEGES tp = new TOKEN_PRIVILEGES();',
  '      tp.PrivilegeCount = 1; tp.Luid = luid; tp.Attributes = SE_PRIVILEGE_ENABLED;',
  '      AdjustTokenPrivileges(token, false, ref tp, 0, IntPtr.Zero, IntPtr.Zero);',
  '      return Marshal.GetLastWin32Error() == 0;',
  '    } finally { CloseHandle(token); }',
  '  }',
  '',
  '  static int PurgeList(int cmd) {',
  '    IntPtr p = Marshal.AllocHGlobal(4);',
  '    try { Marshal.WriteInt32(p, cmd); return NtSetSystemInformation(SystemMemoryListInformation, p, 4); }',
  '    finally { Marshal.FreeHGlobal(p); }',
  '  }',
  '',
  '  static int FlushSystemFileCache() {',
  '    SYSTEM_FILECACHE_INFORMATION f = new SYSTEM_FILECACHE_INFORMATION();',
  '    f.MinimumWorkingSet = (IntPtr)(-1);',
  '    f.MaximumWorkingSet = (IntPtr)(-1);',
  '    int size = Marshal.SizeOf(typeof(SYSTEM_FILECACHE_INFORMATION));',
  '    IntPtr p = Marshal.AllocHGlobal(size);',
  '    try { Marshal.StructureToPtr(f, p, false); return NtSetSystemInformation(SystemFileCacheInformationEx, p, size); }',
  '    finally { Marshal.FreeHGlobal(p); }',
  '  }',
  '',
  '  static bool IsTokenElevated() {',
  '    IntPtr token;',
  '    if (!OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, out token)) return false;',
  '    try {',
  '      int elev = 0, ret = 0;',
  '      if (!GetTokenInformation(token, 20, ref elev, 4, out ret)) return false;',
  '      return elev != 0;',
  '    } finally { CloseHandle(token); }',
  '  }',
  '',
  '  static HotBounds ParseBounds(string spec) {',
  '    if (string.IsNullOrWhiteSpace(spec)) return null;',
  '    string[] parts = spec.Trim().Split(\',\');',
  '    if (parts.Length != 4) return null;',
  '    int x, y, w, h;',
  '    if (!int.TryParse(parts[0].Trim(), NumberStyles.Integer, CultureInfo.InvariantCulture, out x)) return null;',
  '    if (!int.TryParse(parts[1].Trim(), NumberStyles.Integer, CultureInfo.InvariantCulture, out y)) return null;',
  '    if (!int.TryParse(parts[2].Trim(), NumberStyles.Integer, CultureInfo.InvariantCulture, out w)) return null;',
  '    if (!int.TryParse(parts[3].Trim(), NumberStyles.Integer, CultureInfo.InvariantCulture, out h)) return null;',
  '    if (w <= 0 || h <= 0) return null;',
  '    return new HotBounds(x, y, w, h);',
  '  }',
  '',
  '  static int RunMousePoller(string initialSpec) {',
  '    s_currentBounds = ParseBounds(initialSpec);',
  '    s_running = true;',
  '',
  '    Thread reader = new Thread(() => {',
  '      try {',
  '        string line;',
  '        while ((line = Console.In.ReadLine()) != null) {',
  '          string trimmed = line.Trim();',
  '          if (trimmed.Equals("QUIT", StringComparison.OrdinalIgnoreCase)) {',
  '            s_running = false;',
  '            break;',
  '          }',
  '          if (trimmed.StartsWith("BOUNDS ", StringComparison.OrdinalIgnoreCase)) {',
  '            string arg = trimmed.Substring(7).Trim();',
  '            s_currentBounds = arg.Equals("NONE", StringComparison.OrdinalIgnoreCase) ? null : ParseBounds(arg);',
  '          }',
  '        }',
  '      } catch { }',
  '      s_running = false;',
  '    });',
  '    reader.IsBackground = true;',
  '    reader.Start();',
  '',
  '    bool prevDown = false;',
  '    while (s_running) {',
  '      HotBounds b = s_currentBounds;',
  '      bool outside = (b == null);',
  '      if (b != null) {',
  '        POINT pt;',
  '        if (GetCursorPos(out pt)) {',
  '          if (pt.X < b.X - HOT_MARGIN_PX || pt.X > b.X + b.W + HOT_MARGIN_PX || pt.Y < b.Y - HOT_MARGIN_PX || pt.Y > b.Y + b.H + HOT_MARGIN_PX) {',
  '            outside = true;',
  '          }',
  '        }',
  '      }',
  '      bool down = (GetAsyncKeyState(VK_MBUTTON) & 0x8000) != 0;',
  '      if (down && !prevDown) {',
  '        Console.Out.WriteLine("MMB");',
  '        Console.Out.Flush();',
  '      }',
  '      prevDown = down;',
  '      Thread.Sleep(outside ? POLL_IDLE_MS : POLL_ACTIVE_MS);',
  '    }',
  '    return 0;',
  '  }',
  '',
  '  static int RunMemorySnapshot() {',
  '    MEMORYSTATUSEX s = QueryMemStatus();',
  '    ulong total = s.ullTotalPhys;',
  '    ulong avail = s.ullAvailPhys;',
  '    ulong used = total > avail ? total - avail : 0;',
  '    Console.Out.WriteLine(string.Format(',
  '      CultureInfo.InvariantCulture,',
  '      "{{\\"totalBytes\\":{0},\\"freeBytes\\":{1},\\"usedBytes\\":{2},\\"loadPercent\\":{3}}}",',
  '      total, avail, used, s.dwMemoryLoad',
  '    ));',
  '    return 0;',
  '  }',
  '',
  '  static int RunTrimPids(string rawPids) {',
  '    List<int> pids = new List<int>();',
  '    HashSet<int> seen = new HashSet<int>();',
  '    if (!string.IsNullOrWhiteSpace(rawPids)) {',
  '      foreach (string part in rawPids.Split(\',\')) {',
  '        int pid;',
  '        if (int.TryParse(part.Trim(), NumberStyles.Integer, CultureInfo.InvariantCulture, out pid) && pid > 0 && seen.Add(pid)) {',
  '          pids.Add(pid);',
  '        }',
  '      }',
  '    }',
  '    int trimmed = 0;',
  '    foreach (int pid in pids) {',
  '      IntPtr h = OpenProcess(PROCESS_QUERY_INFORMATION | PROCESS_SET_QUOTA, false, pid);',
  '      if (h == IntPtr.Zero) continue;',
  '      try { if (EmptyWorkingSet(h)) trimmed++; }',
  '      finally { CloseHandle(h); }',
  '    }',
  '    StringBuilder sb = new StringBuilder();',
  '    sb.Append("{\\"ok\\":true,\\"trimmed\\":").Append(trimmed).Append(",\\"scope\\":\\"app\\",\\"pids\\":[");',
  '    for (int i = 0; i < pids.Count; i++) {',
  '      if (i > 0) sb.Append(\',\');',
  '      sb.Append(pids[i]);',
  '    }',
  '    sb.Append("]}");',
  '    Console.Out.WriteLine(sb.ToString());',
  '    return 0;',
  '  }',
  '',
  '  static int RunPurgeList(string rawMask) {',
  '    int mask = 29;',
  '    int parsed;',
  '    if (!string.IsNullOrWhiteSpace(rawMask) && int.TryParse(rawMask.Trim(), NumberStyles.Integer, CultureInfo.InvariantCulture, out parsed) && parsed > 0) {',
  '      mask = parsed & 29;',
  '      if (mask == 0) mask = 29;',
  '    }',
  '    EnablePrivilege("SeProfileSingleProcessPrivilege");',
  '    EnablePrivilege("SeIncreaseQuotaPrivilege");',
  '    MEMORYSTATUSEX sBefore = QueryMemStatus();',
  '    ulong before = sBefore.ullTotalPhys > sBefore.ullAvailPhys ? sBefore.ullTotalPhys - sBefore.ullAvailPhys : 0;',
  '    uint loadBefore = sBefore.dwMemoryLoad;',
  '',
  '    List<string> stepJson = new List<string>();',
  '    if ((mask & 1) != 0) {',
  '      stepJson.Add("{\\"id\\":\\"workingSet\\",\\"status\\":" + PurgeList(2).ToString(CultureInfo.InvariantCulture) + "}");',
  '      stepJson.Add("{\\"id\\":\\"systemFileCache\\",\\"status\\":" + FlushSystemFileCache().ToString(CultureInfo.InvariantCulture) + "}");',
  '    }',
  '    if ((mask & 4) != 0) {',
  '      stepJson.Add("{\\"id\\":\\"modifiedList\\",\\"status\\":" + PurgeList(3).ToString(CultureInfo.InvariantCulture) + "}");',
  '    }',
  '    if ((mask & 8) != 0) {',
  '      stepJson.Add("{\\"id\\":\\"standbyList\\",\\"status\\":" + PurgeList(4).ToString(CultureInfo.InvariantCulture) + "}");',
  '    }',
  '    if ((mask & 16) != 0) {',
  '      stepJson.Add("{\\"id\\":\\"standbyLow\\",\\"status\\":" + PurgeList(5).ToString(CultureInfo.InvariantCulture) + "}");',
  '    }',
  '',
  '    MEMORYSTATUSEX sAfter = QueryMemStatus();',
  '    ulong after = sAfter.ullTotalPhys > sAfter.ullAvailPhys ? sAfter.ullTotalPhys - sAfter.ullAvailPhys : 0;',
  '    uint loadAfter = sAfter.dwMemoryLoad;',
  '    long freed = unchecked((long)before - (long)after);',
  '',
  '    Console.Out.WriteLine(string.Format(',
  '      CultureInfo.InvariantCulture,',
  '      "{{\\"ok\\":true,\\"beforeBytes\\":{0},\\"afterBytes\\":{1},\\"freedBytes\\":{2},\\"loadBefore\\":{3},\\"loadAfter\\":{4},\\"steps\\":[{5}]}}",',
  '      before, after, freed, loadBefore, loadAfter, string.Join(",", stepJson.ToArray())',
  '    ));',
  '    return 0;',
  '  }',
  '',
  '  static int Main(string[] args) {',
  '    if (args == null || args.Length == 0) return 1;',
  '    string cmd = args[0];',
  '    if (cmd == "--mouse-poller") return RunMousePoller(args.Length > 1 ? args[1] : null);',
  '    if (cmd == "--memory-snapshot") return RunMemorySnapshot();',
  '    if (cmd == "--trim-pids") return RunTrimPids(args.Length > 1 ? args[1] : "");',
  '    if (cmd == "--purge-list") return RunPurgeList(args.Length > 1 ? args[1] : "29");',
  '    if (cmd == "--probe-elevation") { Console.Out.WriteLine(IsTokenElevated() ? "true" : "false"); return 0; }',
  '    if (cmd == "--register-window-message") {',
  '      uint msgId = (args.Length > 1 && !string.IsNullOrWhiteSpace(args[1])) ? RegisterWindowMessage(args[1]) : 0;',
  '      Console.Out.WriteLine(msgId.ToString(CultureInfo.InvariantCulture));',
  '      return msgId > 0 ? 0 : 1;',
  '    }',
  '    return 2;',
  '  }',
  '}',
].join('\r\n');

const HELPER_SOURCE_HASH = crypto.createHash('sha256').update(HELPER_CS_SOURCE, 'utf8').digest('hex');
const HELPER_HASH8 = HELPER_SOURCE_HASH.slice(0, 8);
const inFlightCompilations = new Map();

function defaultNativeTempDir() {
  const configured = String(process.env.MINERADIO_NATIVE_TEMP_DIR || '').trim();
  if (configured) return path.resolve(configured);
  const localRoot = String(process.env.LOCALAPPDATA || process.env.APPDATA || os.tmpdir()).trim();
  return path.join(localRoot, 'Mineradio', 'native-helper-temp');
}

function getHelperSourceHash() {
  return HELPER_SOURCE_HASH;
}

function findCscPath(explicitPath) {
  if (explicitPath) {
    const resolved = path.resolve(String(explicitPath));
    try {
      if (fs.statSync(resolved).isFile()) return resolved;
    } catch (e) {
      return null;
    }
  }
  const winDir = String(process.env.WINDIR || process.env.SystemRoot || 'C:\\Windows');
  const candidates = [
    path.join(winDir, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe'),
    path.join(winDir, 'Microsoft.NET', 'Framework', 'v4.0.30319', 'csc.exe'),
  ];
  for (const candidate of candidates) {
    try {
      if (fs.statSync(candidate).isFile()) return candidate;
    } catch (e) {}
  }
  return null;
}

function isFileReady(filePath) {
  try {
    const stat = fs.statSync(filePath);
    return stat.isFile() && stat.size > 0;
  } catch (e) {
    return false;
  }
}

function safeUnlink(filePath) {
  try {
    if (filePath) fs.unlinkSync(filePath);
  } catch (e) {}
}

function execFileAsync(execFileImpl, file, args, options) {
  return new Promise((resolve, reject) => {
    execFileImpl(file, args, options, (error, stdout, stderr) => {
      if (error) {
        error.stdout = stdout;
        error.stderr = stderr;
        reject(error);
        return;
      }
      resolve({ stdout, stderr });
    });
  });
}

async function ensureWinNativeHelper(options = {}) {
  const platform = options.platform || process.platform;
  if (platform !== 'win32') return null;

  const targetDir = options.tempDir ? path.resolve(String(options.tempDir)) : defaultNativeTempDir();
  const exePath = path.join(targetDir, `mineradio-win-helper-${HELPER_HASH8}.exe`);
  if (isFileReady(exePath)) return exePath;

  const cacheKey = exePath.toLowerCase();
  if (inFlightCompilations.has(cacheKey)) {
    return inFlightCompilations.get(cacheKey);
  }

  const compilePromise = (async () => {
    let tempCsPath = '';
    let tempExePath = '';
    try {
      const csc = findCscPath(options.cscPath);
      if (!csc) return null;

      fs.mkdirSync(targetDir, { recursive: true });
      if (isFileReady(exePath)) return exePath;

      const nonce = `${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      tempCsPath = path.join(targetDir, `mineradio-win-helper-${HELPER_HASH8}-${nonce}.cs`);
      tempExePath = path.join(targetDir, `mineradio-win-helper-${HELPER_HASH8}-${nonce}.exe`);

      fs.writeFileSync(tempCsPath, HELPER_CS_SOURCE, 'utf8');

      const execImpl = options.execFileImpl || execFile;
      await execFileAsync(
        execImpl,
        csc,
        ['/nologo', '/optimize+', '/target:exe', `/out:${tempExePath}`, tempCsPath],
        {
          windowsHide: true,
          timeout: options.compileTimeoutMs || 30000,
          maxBuffer: 2 * 1024 * 1024,
        },
      );

      if (!isFileReady(tempExePath)) return null;
      if (isFileReady(exePath)) {
        safeUnlink(tempExePath);
        return exePath;
      }
      try {
        fs.renameSync(tempExePath, exePath);
      } catch (renameErr) {
        if (!isFileReady(exePath)) return null;
        safeUnlink(tempExePath);
      }
      return isFileReady(exePath) ? exePath : null;
    } catch (e) {
      return null;
    } finally {
      safeUnlink(tempCsPath);
      if (tempExePath && !isFileReady(exePath)) safeUnlink(tempExePath);
      inFlightCompilations.delete(cacheKey);
    }
  })();

  inFlightCompilations.set(cacheKey, compilePromise);
  return compilePromise;
}

async function runWinNativeHelperJson(args, options = {}) {
  try {
    const exePath = await ensureWinNativeHelper(options);
    if (!exePath) return null;

    const execImpl = options.execFileImpl || execFile;
    const { stdout } = await execFileAsync(execImpl, exePath, args, {
      windowsHide: true,
      timeout: options.timeoutMs || 30000,
      maxBuffer: 4 * 1024 * 1024,
    });
    const text = String(stdout || '').replace(/^\uFEFF/, '').trim();
    if (!text) return null;
    return JSON.parse(text);
  } catch (e) {
    return null;
  }
}

function formatMousePollerBoundsCommand(bounds) {
  if (!bounds || !Number.isFinite(Number(bounds.x)) || !Number.isFinite(Number(bounds.y))) {
    return 'BOUNDS NONE\n';
  }
  const w = Math.round(Number(bounds.width));
  const h = Math.round(Number(bounds.height));
  if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) {
    return 'BOUNDS NONE\n';
  }
  const x = Math.round(Number(bounds.x));
  const y = Math.round(Number(bounds.y));
  return `BOUNDS ${x},${y},${w},${h}\n`;
}

module.exports = {
  HELPER_CS_SOURCE,
  ensureWinNativeHelper,
  findCscPath,
  formatMousePollerBoundsCommand,
  getHelperSourceHash,
  runWinNativeHelperJson,
};
