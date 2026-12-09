'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { WallpaperEngineLibrary } = require('../desktop/wallpaper-engine-library');

const appRoot = path.resolve(__dirname, '..');

test('3D stage wallpaper backdrop is wired into manifest, main loop, and resize', () => {
  const manifest = require('../public/js/module-manifest');
  assert.ok(
    manifest.coreModules.includes('js/modules/02-visual/06b-wallpaper-stage-backdrop.js'),
    '06b-wallpaper-stage-backdrop.js must be registered in coreModules'
  );

  const backdropSrc = fs.readFileSync(
    path.join(appRoot, 'public', 'js', 'modules', '02-visual', '06b-wallpaper-stage-backdrop.js'),
    'utf8'
  );
  assert.match(backdropSrc, /mode:\s*'gpu-zero-copy-compositor'/);
  assert.match(backdropSrc, /smart-contain/);
  assert.match(backdropSrc, /translate3d\(/);
  assert.doesNotMatch(backdropSrc, /new THREE\.Texture/, 'zero-copy compositor must not copy video frames into WebGL via gl.texImage2D');
  assert.doesNotMatch(backdropSrc, /SRGBColorSpace|sRGBEncoding/, 'must not alter sRGB black levels');

  const mainLoopSrc = fs.readFileSync(path.join(appRoot, 'public', 'js', 'modules', '11-main-loop.js'), 'utf8');
  assert.match(mainLoopSrc, /MineradioWallpaperBackdrop\.isActive\(\)/);
  assert.match(mainLoopSrc, /MineradioWallpaperBackdrop\.update\(dt,/);

  const resizeSrc = fs.readFileSync(
    path.join(appRoot, 'public', 'js', 'modules', '10-shell', '01-viewport-resize-shortcuts.js'),
    'utf8'
  );
  assert.match(resizeSrc, /MineradioWallpaperBackdrop\.handleResize/);

  const mainSrc = fs.readFileSync(path.join(appRoot, 'desktop', 'main.js'), 'utf8');
  const recordStartIdx = mainSrc.indexOf("ipcMain.handle('mineradio-wallpaper-engine-record-loop-start'");
  const recordSaveIdx = mainSrc.indexOf("ipcMain.handle('mineradio-wallpaper-engine-record-loop-save'");
  assert.ok(recordStartIdx > 0 && recordSaveIdx > recordStartIdx, 'record-loop-start handler must exist');
  const recordStartBlock = mainSrc.slice(recordStartIdx, recordSaveIdx);
  assert.match(
    recordStartBlock,
    /wallpaperEngineRuntime\.parkActiveWindow\(startedSessionId\)/,
    'on-demand loop recording must park the temporary WE window off-screen to prevent fullscreen flash and cursor burn-in'
  );
  assert.match(
    recordStartBlock,
    /getContentBounds\(\)/,
    'temporary WE launch rect must derive from mainWindow contentBounds'
  );
  assert.match(
    recordStartBlock,
    /display\.workArea/,
    'temporary WE launch rect must clamp inside display.workArea to avoid taskbar protrusion'
  );
});

test('resident DWM backdrop and 60fps WGC glass sampler are retired from renderer UI', () => {
  const html = fs.readFileSync(path.join(appRoot, 'public', 'index.html'), 'utf8');
  const css = fs.readFileSync(path.join(appRoot, 'public', 'css', 'index.css'), 'utf8');
  const libraryJs = fs.readFileSync(
    path.join(appRoot, 'public', 'js', 'modules', '07-fx', '03-wallpaper-engine-library.js'),
    'utf8'
  );
  const glassJs = fs.readFileSync(
    path.join(appRoot, 'public', 'js', 'modules', '05-playback', '15-control-glass-animations.js'),
    'utf8'
  );

  assert.doesNotMatch(html, /wallpaper-engine-glass-sampler/);
  assert.match(html, /data-we-stage-preset="immersive"/);
  assert.match(html, /id="wallpaper-engine-stage-blend"/);
  assert.match(html, /id="wallpaper-engine-lyric-guard"/);
  assert.match(html, /id="wallpaper-engine-depth3d"/);
  assert.match(html, /id="wallpaper-engine-record-loop-btn"/);

  assert.doesNotMatch(css, /#wallpaper-engine-glass-sampler/);
  assert.doesNotMatch(css, /wallpaper-engine-dwm-active/);
  assert.match(css, /#wallpaper-engine-layer\.smart-contain/);
  assert.match(css, /#wallpaper-engine-layer::after/);

  assert.doesNotMatch(libraryJs, /ensureWallpaperEngineGlassSamplerCapture/);
  assert.doesNotMatch(libraryJs, /wallpaper-engine-dwm-active/);
  assert.match(libraryJs, /MineradioWallpaperBackdrop\.setMediaSource/);
  assert.match(libraryJs, /startWallpaperEngineLoopRecord/);
  assert.match(libraryJs, /video\.preload\s*=\s*'auto'/);
  assert.match(libraryJs, /staleImage\.removeAttribute\('src'\)/);
  assert.match(libraryJs, /video\.onended\s*=/);

  assert.doesNotMatch(glassJs, /updateWallpaperEngineGlassSurface/);
});

test('WallpaperEngineLibrary persists, serves (including Range), and deletes recorded Scene loops safely', async () => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mineradio-we-loop-'));
  const loopDir = path.join(tempRoot, 'loops');
  const library = new WallpaperEngineLibrary({
    userDataPath: tempRoot,
    recordedLoopPath: loopDir,
    autoDiscover: false,
  });
  const validId = '0123456789abcdef01234567';
  try {
    // Reject invalid ID and non-WebM payload
    await assert.rejects(
      () => library.saveRecordedLoop('bad-id', Buffer.alloc(4096)),
      /WALLPAPER_LOOP_ID_INVALID/
    );
    await assert.rejects(
      () => library.saveRecordedLoop(validId, Buffer.alloc(4096, 0x00)),
      /WALLPAPER_LOOP_FORMAT_INVALID/
    );

    // Valid WebM / EBML header payload
    const fakeWebm = Buffer.alloc(4096, 0x42);
    fakeWebm[0] = 0x1a;
    fakeWebm[1] = 0x45;
    fakeWebm[2] = 0xdf;
    fakeWebm[3] = 0xa3;

    const saved = await library.saveRecordedLoop(validId, fakeWebm);
    assert.equal(saved.ok, true);
    assert.equal(saved.id, validId);
    assert.equal(saved.bytes, 4096);

    const stat = await library.statRecordedLoop(validId);
    assert.ok(stat && stat.size === 4096);

    // Full GET via mineradio-wallpaper://loop/<id>
    const fullUrl = `mineradio-wallpaper://loop/${validId}?token=${library.mediaToken}`;
    const fullRes = await library.mediaResponse({ method: 'GET', url: fullUrl, headers: new Headers() });
    assert.equal(fullRes.status, 200);
    assert.equal(fullRes.headers.get('content-type'), 'video/webm');
    assert.equal(fullRes.headers.get('content-length'), '4096');
    const fullBuf = Buffer.from(await fullRes.arrayBuffer());
    assert.equal(fullBuf.length, 4096);

    // Range GET
    const rangeHeaders = new Headers({ range: 'bytes=0-127' });
    const rangeRes = await library.mediaResponse({ method: 'GET', url: fullUrl, headers: rangeHeaders });
    assert.equal(rangeRes.status, 206);
    assert.equal(rangeRes.headers.get('content-range'), 'bytes 0-127/4096');
    const rangeBuf = Buffer.from(await rangeRes.arrayBuffer());
    assert.equal(rangeBuf.length, 128);

    // Reject wrong token
    const badRes = await library.mediaResponse({
      method: 'GET',
      url: `mineradio-wallpaper://loop/${validId}?token=wrong`,
      headers: new Headers(),
    });
    assert.equal(badRes.status, 404);

    // Delete loop
    const deleted = await library.deleteRecordedLoop(validId);
    assert.equal(deleted.ok, true);
    assert.equal(await library.statRecordedLoop(validId), null);
  } finally {
    library.dispose();
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});
