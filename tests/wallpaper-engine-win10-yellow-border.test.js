'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const appRoot = path.resolve(__dirname, '..');
const libraryText = fs.readFileSync(
  path.join(appRoot, 'public', 'js', 'modules', '07-fx', '03-wallpaper-engine-library.js'),
  'utf8'
);

function sourceBlock(text, startNeedle, endNeedle) {
  const start = text.indexOf(startNeedle);
  assert(start >= 0, `missing source block: ${startNeedle}`);
  const end = text.indexOf(endNeedle, start + startNeedle.length);
  assert(end > start, `missing source block terminator: ${endNeedle}`);
  return text.slice(start, end);
}

const captureBlock = sourceBlock(
  libraryText,
  'async function openWallpaperEngineCaptureStream(sessionId, fps, sourceId, options)',
  'window.__mineradioPrepareWallpaperEngineCapture = async function'
);

assert.match(
  captureBlock,
  /sourceIdOnly: options\.sourceIdOnly === true/,
  'capture diagnostics must record source-id-only mode'
);
assert.match(
  captureBlock,
  /DISPLAY_MEDIA_FALLBACK_DISABLED/,
  'source-id-only mode must explicitly disable display-media fallback'
);
assert.doesNotMatch(
  captureBlock,
  /getDisplayMedia/,
  'on-demand loop recording must never fall back to getDisplayMedia on Windows 10'
);

const scenePrepareBlock = sourceBlock(
  libraryText,
  'window.__mineradioPrepareWallpaperEngineCapture = async function',
  'function clearWallpaperEngineLayerMedia'
);
assert.match(
  scenePrepareBlock,
  /sourceIdOnly:\s*true/,
  'WE on-demand loop recording must use exact source-id capture only'
);
assert.doesNotMatch(
  scenePrepareBlock,
  /getDisplayMedia/,
  'loop recording preparation must not directly request display-media capture'
);

console.log('[OK] Wallpaper Engine on-demand loop capture avoids Win10 display-capture yellow border fallback.');
