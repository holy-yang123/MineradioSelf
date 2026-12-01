'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const {
  ensureWinNativeHelper,
  findCscPath,
  getHelperSourceHash,
  formatMousePollerBoundsCommand,
  runWinNativeHelperJson,
} = require('../desktop/win-native-helper');

test('ensureWinNativeHelper compiles once on cache miss and reuses cached exe on subsequent calls', async () => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mineradio-win-helper-cache-'));
  try {
    const fakeCsc = path.join(tempRoot, 'csc.exe');
    fs.writeFileSync(fakeCsc, 'fake-csc');

    let compileCount = 0;
    const execFileImpl = (file, args, opts, cb) => {
      compileCount += 1;
      assert.equal(file, fakeCsc);
      const outArg = args.find((a) => a.startsWith('/out:'));
      assert.ok(outArg, 'expected /out: argument for csc.exe');
      const outPath = outArg.slice('/out:'.length);
      fs.writeFileSync(outPath, 'MZ-FAKE-EXE');
      process.nextTick(() => cb(null, '', ''));
    };

    const [p1, p2] = await Promise.all([
      ensureWinNativeHelper({ tempDir: tempRoot, cscPath: fakeCsc, execFileImpl, platform: 'win32' }),
      ensureWinNativeHelper({ tempDir: tempRoot, cscPath: fakeCsc, execFileImpl, platform: 'win32' }),
    ]);

    assert.ok(p1, 'first call should return compiled exe path');
    assert.equal(p1, p2, 'concurrent calls should coalesce to same path');
    assert.equal(compileCount, 1, 'concurrent calls should compile only once');
    assert.ok(p1.endsWith(`mineradio-win-helper-${getHelperSourceHash().slice(0, 8)}.exe`));
    assert.equal(fs.existsSync(p1), true);

    const p3 = await ensureWinNativeHelper({ tempDir: tempRoot, cscPath: fakeCsc, execFileImpl, platform: 'win32' });
    assert.equal(p3, p1);
    assert.equal(compileCount, 1, 'subsequent call should hit disk cache without compiling');
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('ensureWinNativeHelper returns null safely on non-win32, missing csc.exe, or compile failure', async () => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mineradio-win-helper-fallback-'));
  try {
    const nonWin = await ensureWinNativeHelper({ tempDir: tempRoot, platform: 'linux' });
    assert.equal(nonWin, null);

    const missingCsc = await ensureWinNativeHelper({
      tempDir: tempRoot,
      cscPath: path.join(tempRoot, 'missing-csc.exe'),
      platform: 'win32',
    });
    assert.equal(missingCsc, null);

    const fakeCsc = path.join(tempRoot, 'csc.exe');
    fs.writeFileSync(fakeCsc, 'fake-csc');
    const failedCompile = await ensureWinNativeHelper({
      tempDir: tempRoot,
      cscPath: fakeCsc,
      platform: 'win32',
      execFileImpl: (_file, _args, _opts, cb) => {
        process.nextTick(() => cb(new Error('CS0001: compile failed'), '', 'compile failed'));
      },
    });
    assert.equal(failedCompile, null);

    const leftoverCs = fs.readdirSync(tempRoot).filter((name) => name.endsWith('.cs'));
    assert.deepEqual(leftoverCs, [], 'temporary .cs source should be cleaned up on failure');
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('runWinNativeHelperJson returns null safely when helper execution is blocked', async () => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mineradio-win-helper-exec-fail-'));
  try {
    const hash8 = getHelperSourceHash().slice(0, 8);
    const cachedExe = path.join(tempRoot, `mineradio-win-helper-${hash8}.exe`);
    fs.writeFileSync(cachedExe, 'MZ-FAKE-EXE');

    const res = await runWinNativeHelperJson(['--memory-snapshot'], {
      tempDir: tempRoot,
      platform: 'win32',
      execFileImpl: (_file, _args, _opts, cb) => {
        const err = new Error('spawn EACCES (AppLocker)');
        err.code = 'EACCES';
        process.nextTick(() => cb(err, '', ''));
      },
    });
    assert.equal(res, null);
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('formatMousePollerBoundsCommand formats valid bounds and clears invalid bounds', () => {
  assert.equal(
    formatMousePollerBoundsCommand({ x: 100.4, y: 200.6, width: 320.2, height: 80.9 }),
    'BOUNDS 100,201,320,81\n',
  );
  assert.equal(formatMousePollerBoundsCommand(null), 'BOUNDS NONE\n');
  assert.equal(formatMousePollerBoundsCommand({ x: 0, y: 0, width: 0, height: 10 }), 'BOUNDS NONE\n');
});

test('real csc.exe compiles helper and executes memory & mouse-poller subcommands on Windows', async (t) => {
  if (process.platform !== 'win32') {
    t.skip('Windows-only test');
    return;
  }
  const csc = findCscPath();
  if (!csc) {
    t.skip('csc.exe not available on this Windows machine');
    return;
  }
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mineradio-win-helper-real-'));
  try {
    const exePath = await ensureWinNativeHelper({ tempDir: tempRoot });
    assert.ok(exePath && fs.existsSync(exePath), 'expected real compiled helper exe');

    const snap = await runWinNativeHelperJson(['--memory-snapshot'], { tempDir: tempRoot });
    assert.ok(snap && Number(snap.totalBytes) > 0, 'memory snapshot should report totalBytes > 0');
    assert.equal(typeof snap.loadPercent, 'number');

    const elev = await runWinNativeHelperJson(['--probe-elevation'], { tempDir: tempRoot });
    assert.equal(typeof elev, 'boolean');

    const trim = await runWinNativeHelperJson(['--trim-pids', String(process.pid)], { tempDir: tempRoot });
    assert.equal(trim.ok, true);
    assert.equal(trim.scope, 'app');
    assert.ok(Array.isArray(trim.pids) && trim.pids.includes(process.pid));

    await new Promise((resolve, reject) => {
      const child = spawn(exePath, ['--mouse-poller', '100,100,200,100'], {
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      const timer = setTimeout(() => {
        try { child.kill(); } catch (e) {}
        reject(new Error('mouse-poller did not exit after QUIT'));
      }, 5000);
      child.on('error', (err) => {
        clearTimeout(timer);
        reject(err);
      });
      child.on('exit', (code) => {
        clearTimeout(timer);
        assert.equal(code, 0);
        resolve();
      });
      child.stdin.write(formatMousePollerBoundsCommand({ x: 10, y: 20, width: 300, height: 120 }));
      child.stdin.write('QUIT\n');
      child.stdin.end();
    });
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('system-memory and main.js integrate win-native-helper with PowerShell fallback', async () => {
  const sysMem = require('../desktop/system-memory');
  const snap = await sysMem.getMemorySnapshotExtended();
  assert.ok(snap && snap.totalMB > 0, 'getMemorySnapshotExtended should return valid snapshot');

  const mainSource = fs.readFileSync(path.join(__dirname, '..', 'desktop', 'main.js'), 'utf8');
  assert.ok(mainSource.includes("require('./win-native-helper')"), 'main.js should require win-native-helper');
  assert.ok(mainSource.includes('startPowerShellDesktopLyricsMousePoller'), 'main.js should retain PowerShell fallback');
});
