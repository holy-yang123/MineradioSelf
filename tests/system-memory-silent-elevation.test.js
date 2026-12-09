const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');

const appRoot = path.resolve(__dirname, '..');
const systemMemory = require(path.join(appRoot, 'desktop', 'system-memory.js'));

function loadDefaultsContext() {
  const defaultsCode = fs.readFileSync(path.join(appRoot, 'public', 'js', 'modules', '00-state', '04-fx-defaults.js'), 'utf8');
  const controlsCode = fs.readFileSync(path.join(appRoot, 'public', 'js', 'modules', '00-state', '11-system-memory-controls.js'), 'utf8');
  const context = {
    console,
    Math,
    Number,
    String,
    Object,
    Array,
    Promise,
    setTimeout,
    clearTimeout,
    document: {
      readyState: 'complete',
      getElementById: () => null,
      querySelectorAll: () => [],
      addEventListener: () => {},
    },
    window: {},
    clampRange: (value, min, max) => Math.max(min, Math.min(max, value)),
    setRange: () => {},
    showToast: () => {},
    saveLyricLayout: () => {},
    fx: {},
  };
  vm.createContext(context);
  vm.runInContext(defaultsCode, context);
  vm.runInContext(controlsCode, context);
  return context;
}

test('elevated memory purge launcher hides administrator PowerShell window', async () => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mineradio-mem-test-'));
  systemMemory.setNativeTempPath(tempRoot);
  try {
    const lines = systemMemory.buildElevatedLauncherScript('C:\\temp\\purge.ps1', 'C:\\temp\\res.json');
    const launcherLine = lines.find((line) => /Start-Process/.test(line)) || '';
    assert.match(launcherLine, /-Verb RunAs\b/);
    assert.match(launcherLine, /-WindowStyle Hidden\b/);
    assert.match(launcherLine, /"-NonInteractive"/);

    let capturedScript = '';
    const result = await systemMemory.purgeSystemMemoryElevated(systemMemory.MEMORY_MASK_DEFAULT, {
      manual: true,
      runPowerShellFileImpl: async (launcherPath) => {
        capturedScript = fs.readFileSync(launcherPath, 'utf8');
        return { ok: false, needAdmin: true, message: 'cancelled' };
      },
    });
    assert.match(capturedScript, /Start-Process -FilePath powershell\.exe -Verb RunAs -WindowStyle Hidden -Wait/);
    assert.equal(result.ok, false);
    assert.equal(result.needAdmin, true);
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('first-launch defaults disable automatic UAC elevation and migrate legacy revision 3 configs', () => {
  const context = loadDefaultsContext();
  const archive = JSON.parse(fs.readFileSync(path.join(appRoot, 'public', 'default-user-fx-archive.json'), 'utf8'));

  assert.equal(context.fxDefaults.memorySystemAutoElevate, false);
  assert.equal(context.fxDefaults.memorySafetyRevision, 4);
  assert.equal(archive.snapshot.memorySystemAutoElevate, false);
  assert.equal(archive.snapshot.memorySafetyRevision, 4);

  context.fx = {
    memoryAutoSystemTrim: true,
    memorySystemAutoElevate: true,
    memorySafetyRevision: 3,
  };
  context.ensureMemoryFxDefaults();
  assert.equal(context.fx.memorySafetyRevision, 4);
  assert.equal(context.fx.memorySystemAutoElevate, false);

  context.fx = {
    memoryAutoSystemTrim: true,
    memorySystemAutoElevate: true,
    memorySafetyRevision: 4,
  };
  context.ensureMemoryFxDefaults();
  assert.equal(context.fx.memorySafetyRevision, 4);
  assert.equal(context.fx.memorySystemAutoElevate, true);
});

test('persistence and preset archive import migrate legacy memorySafetyRevision safely', () => {
  const persistenceText = fs.readFileSync(path.join(appRoot, 'public', 'js', 'modules', '02-visual', '04-visual-settings-persistence.js'), 'utf8');
  const archiveText = fs.readFileSync(path.join(appRoot, 'public', 'js', 'modules', '07-fx', '00-preset-archive-data.js'), 'utf8');
  const pattern = /memorySystemAutoElevate:\s*Number\(raw\.memorySafetyRevision\)\s*===\s*fxDefaults\.memorySafetyRevision\s*\?\s*raw\.memorySystemAutoElevate\s*===\s*true\s*:\s*fxDefaults\.memorySystemAutoElevate\s*===\s*true/;

  assert.match(persistenceText, pattern);
  assert.match(archiveText, pattern);
});
