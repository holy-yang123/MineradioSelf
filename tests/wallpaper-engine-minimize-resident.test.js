'use strict';

const fs = require('fs');
const path = require('path');
const assert = require('node:assert/strict');

const appRoot = path.resolve(__dirname, '..');
const mainText = fs.readFileSync(path.join(appRoot, 'desktop', 'main.js'), 'utf8');
const libraryText = fs.readFileSync(
  path.join(appRoot, 'public', 'js', 'modules', '07-fx', '03-wallpaper-engine-library.js'),
  'utf8'
);

// 全内嵌 3D 舞台幕布架构：日常播放不依赖外部 DWM 窗口，最小化/恢复不重启原生进程
assert.match(mainText, /function wallpaperEngineProvidesDesktopBackdrop\(\)\s*\{[\s\S]{0,160}return false;/);
assert.match(mainText, /function scheduleWallpaperEngineHostBoundsRestart[\s\S]{0,160}return;/);
assert.match(mainText, /embedded:\s*true/);
assert.match(libraryText, /MineradioWallpaperBackdrop\.setPaused\(document\.hidden\)/);
assert.match(libraryText, /document\.addEventListener\('visibilitychange'/);
assert.doesNotMatch(
  libraryText,
  /scheduleWallpaperEngineGlassSamplerCapture/,
  'embedded stage backdrop must not schedule 60fps WGC glass sampler capture'
);

console.log('OK wallpaper-engine-embedded-minimize-pause');
