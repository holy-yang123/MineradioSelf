'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const read = relative => fs.readFileSync(path.join(root, relative), 'utf8');

test('visual performance controls are visible and persisted without reordering old MR2 fields', () => {
  const html = read('public/index.html');
  const defaults = read('public/js/modules/00-state/04-fx-defaults.js');
  const archive = read('public/js/modules/07-fx/00-preset-archive-data.js');
  const consoleLayout = read('public/js/modules/07-fx/09-console-workspace.js');
  const bindings = read('public/js/modules/07-fx/07-bindings-shelf-immersive.js');
  const keys = [
    'lyricLiveViewportFit',
    'lyricContextHighQuality',
    'lyricBackdropAdapt',
    'coverBackdropAdapt',
  ];

  for (const key of keys) {
    assert.match(html, new RegExp(`id="t-${key}"`));
    assert.match(defaults, new RegExp(`${key}: true`));
    assert.match(archive, new RegExp(`'${key}'`));
    assert.match(archive, new RegExp(`${key}: raw\\.${key} !== false`));
    assert.match(consoleLayout, new RegExp(`t-${key}`));
    assert.match(bindings, new RegExp(`reason: key`));
  }

  const oldTail = archive.indexOf("'lyricTextureClarity'");
  for (const key of keys) assert.ok(archive.indexOf(`'${key}'`) > oldTail, `${key} must stay append-only in MR2`);
});

test('disabled controls bypass the expensive lyric and particle paths', () => {
  const lyric = read('public/js/modules/02-visual/12-lyrics-row-layers.js');
  const uniforms = read('public/js/modules/07-fx/04-preset-grid-uniforms.js');
  const particles = read('public/js/modules/02-visual/00-pointer-cover-particles.js');

  assert.match(lyric, /renderWindowActive\)\s*\{\s*if\s*\(!fx \|\| fx\.lyricLiveViewportFit !== false\)\s*\{\s*baseScale \*= lyricRowLiveViewportScale/);
  assert.match(lyric, /contextHighQualityEnabled \|\| isActive \|\| currentTranslation/);
  assert.match(lyric, /fx\.lyricBackdropAdapt !== false/);
  assert.match(uniforms, /fx\.coverBackdropAdapt !== false[\s\S]*?: 0;/);
  assert.ok((particles.match(/if \(backdropAdapt > 0\.001\)/g) || []).length >= 2);
});

test('adaptiveQualityGuard and idlePowerSave defaults, console bindings, and MR2 append-only fallback', () => {
  const html = read('public/index.html');
  const defaults = read('public/js/modules/00-state/04-fx-defaults.js');
  const archive = read('public/js/modules/07-fx/00-preset-archive-data.js');
  const persistence = read('public/js/modules/02-visual/04-visual-settings-persistence.js');
  const consoleLayout = read('public/js/modules/07-fx/09-console-workspace.js');
  const bindings = read('public/js/modules/07-fx/07-bindings-shelf-immersive.js');
  const keys = ['adaptiveQualityGuard', 'idlePowerSave'];

  for (const key of keys) {
    assert.match(html, new RegExp(`id="t-${key}"`));
    assert.match(html, new RegExp(`toggleFx\\('${key}'\\)`));
    assert.match(defaults, new RegExp(`${key}: true`));
    assert.match(archive, new RegExp(`'${key}'`));
    assert.match(archive, new RegExp(`${key}: raw\\.${key} !== false`));
    assert.match(persistence, new RegExp(`${key}: raw\\.${key} !== false`));
    assert.match(persistence, new RegExp(`${key}: fx\\.${key} !== false`));
    assert.match(consoleLayout, new RegExp(`t-${key}`));
    assert.match(bindings, new RegExp(`key === '${key}'`));
  }

  assert.match(
    bindings,
    /if \(typeof resetAdaptiveQualityGuard === 'function' && !fx\.adaptiveQualityGuard\) resetAdaptiveQualityGuard\(\);/
  );
  assert.match(
    bindings,
    /if \(typeof wakeMainLoopFromIdle === 'function'\) wakeMainLoopFromIdle\('fx-toggle'\);/
  );

  const lyricClarityIdx = archive.indexOf("'lyricTextureClarity'");
  const gestureSensIdx = archive.indexOf("'gestureSensitivity'");
  const adaptiveIdx = archive.indexOf("'adaptiveQualityGuard'");
  const idleIdx = archive.indexOf("'idlePowerSave'");
  assert.ok(lyricClarityIdx >= 0 && gestureSensIdx > lyricClarityIdx);
  assert.ok(adaptiveIdx > lyricClarityIdx, 'adaptiveQualityGuard must stay after lyricTextureClarity in MR2');
  assert.ok(adaptiveIdx > gestureSensIdx, 'adaptiveQualityGuard must stay append-only after gestureSensitivity in MR2');
  assert.ok(idleIdx > adaptiveIdx, 'idlePowerSave must stay append-only after adaptiveQualityGuard in MR2');

  const ctx = vm.createContext({
    VISUAL_PRESET_SCHEMA: 1,
    BASE_FOV: 45,
    clampRange: (v, min, max) => Math.max(min, Math.min(max, v)),
    normalizeCoverResolution: v => Number(v) || 1.55,
    normalizeHexColor: (v, fb) => v || fb || '#000000',
    normalizeLyricDisplayMode: v => v || 'cinema',
    normalizeLyricTranslationMode: v => v || 'multi',
    normalizeLyricMotionStyle: v => v || 'float',
    normalizeLyricFontKey: v => v || 'sans',
    normalizeLyricTextureClarity: v => Number(v) || 1,
    normalizeCustomBackgroundMedia: () => null,
    normalizeCustomBackgroundImage: () => '',
    normalizeDesktopLyricsFps: v => Number(v) || 0,
    normalizePerformanceBackgroundMode: v => v || 'release',
    normalizePerformanceQuality: v => v || 'eco',
    normalizeWallpaperFps: v => Number(v) || 60
  });
  vm.runInContext(defaults, ctx);
  vm.runInContext(archive, ctx);

  assert.equal(ctx.fxDefaults.adaptiveQualityGuard, true);
  assert.equal(ctx.fxDefaults.idlePowerSave, true);

  const shareKeys = Array.from(ctx.USER_FX_SHARE_KEYS);
  const tailIdx = shareKeys.indexOf('gestureSensitivity');
  assert.equal(shareKeys[tailIdx + 1], 'adaptiveQualityGuard');
  assert.equal(shareKeys[tailIdx + 2], 'idlePowerSave');

  const legacyFullValues = shareKeys.slice(0, tailIdx + 1).map(k => (k === 'visualPresetSchema' ? 1 : 0));
  const expandedLegacyFull = ctx.expandUserFxArchiveSnapshot(['f', legacyFullValues]);
  assert.equal(expandedLegacyFull.adaptiveQualityGuard, true);
  assert.equal(expandedLegacyFull.idlePowerSave, true);

  const expandedLegacyDelta = ctx.expandUserFxArchiveSnapshot(['d', []]);
  assert.equal(expandedLegacyDelta.adaptiveQualityGuard, true);
  assert.equal(expandedLegacyDelta.idlePowerSave, true);

  const normalizedEmpty = ctx.normalizeFxArchiveSnapshot({});
  assert.equal(normalizedEmpty.adaptiveQualityGuard, true);
  assert.equal(normalizedEmpty.idlePowerSave, true);

  const normalizedFalse = ctx.normalizeFxArchiveSnapshot({
    adaptiveQualityGuard: false,
    idlePowerSave: false
  });
  assert.equal(normalizedFalse.adaptiveQualityGuard, false);
  assert.equal(normalizedFalse.idlePowerSave, false);
});


