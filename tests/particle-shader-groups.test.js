'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const source = fs.readFileSync(
  path.join(root, 'public/js/modules/02-visual/00-pointer-cover-particles.js'),
  'utf8'
);

function createParticleHarness(options = {}) {
  const createdMaterials = [];
  const disposedGeometries = [];
  const compileCalls = [];
  const idleQueue = [];
  const timeoutQueue = [];

  class Vec2 {
    constructor(x = 0, y = 0) { this.x = x; this.y = y; }
    set(x, y) { this.x = x; this.y = y; return this; }
  }
  class Vec3 {
    constructor(x = 0, y = 0, z = 0) { this.x = x; this.y = y; this.z = z; }
    set(x, y, z) { this.x = x; this.y = y; this.z = z; return this; }
    copy(v) { this.x = v.x; this.y = v.y; this.z = v.z; return this; }
    applyQuaternion() { return this; }
    normalize() { return this; }
    dot() { return 1; }
  }
  class BufferAttribute {
    constructor(array, itemSize) {
      this.array = array;
      this.itemSize = itemSize;
      this.count = array ? array.length / itemSize : 0;
    }
  }
  class BufferGeometry {
    constructor() {
      this.attributes = {};
      this.userData = {};
      this.disposed = false;
    }
    setAttribute(name, attr) {
      this.attributes[name] = attr;
      return this;
    }
    dispose() {
      this.disposed = true;
      disposedGeometries.push(this);
    }
  }
  class ShaderMaterial {
    constructor(params = {}) {
      this.uniforms = params.uniforms || {};
      this.vertexShader = params.vertexShader || '';
      this.fragmentShader = params.fragmentShader || '';
      this.transparent = !!params.transparent;
      this.depthWrite = params.depthWrite !== false;
      this.depthTest = params.depthTest !== false;
      this.blending = params.blending;
      createdMaterials.push(this);
    }
    dispose() {
      this.disposed = true;
    }
  }
  class Points {
    constructor(geometry, material) {
      this.geometry = geometry;
      this.material = material;
      this.frustumCulled = true;
      this.renderOrder = 0;
      this.visible = true;
      this.rotation = { set() {}, copy() {} };
    }
  }

  const THREE = {
    Vector2: Vec2,
    Vector3: Vec3,
    Plane: class { setFromNormalAndCoplanarPoint() {} set() {} },
    Quaternion: class {},
    Raycaster: class { constructor() { this.ray = { direction: new Vec3(0, 0, -1), intersectPlane() { return false; } }; } setFromCamera() {} },
    CanvasTexture: class { constructor(img) { this.image = img; } },
    BufferGeometry,
    BufferAttribute,
    DataTexture: class { constructor(data) { this.data = data; } },
    Texture: class {},
    Color: class { constructor(v) { this.v = v; } set(v) { this.v = v; } },
    ShaderMaterial,
    Points,
    Scene: class {
      constructor() { this.children = []; }
      add(obj) { this.children.push(obj); }
    },
    LinearFilter: 1,
    NearestFilter: 2,
    ClampToEdgeWrapping: 3,
    RGBAFormat: 4,
    FloatType: 5,
    NormalBlending: 6,
    AdditiveBlending: 7
  };

  const makeCanvas = () => ({
    width: 0,
    height: 0,
    getContext() {
      return {
        fillStyle: '',
        createRadialGradient() { return { addColorStop() {} }; },
        fillRect() {}
      };
    }
  });

  const fx = {
    coverResolution: options.coverResolution != null ? options.coverResolution : 1.55,
    preset: options.preset != null ? options.preset : 0,
    backgroundStarRiver: true
  };

  const normalizeCoverResolution = v => {
    const n = Number(v);
    if (!Number.isFinite(n)) return 1.55;
    return Math.max(0.75, Math.min(1.55, n));
  };
  const coverParticleGridForResolution = v => {
    let grid = Math.round(118 * normalizeCoverResolution(v));
    grid = Math.max(88, Math.min(183, grid));
    return grid % 2 ? grid : grid + 1;
  };

  const contextObj = {
    THREE,
    fx,
    normalizeCoverResolution,
    coverParticleGridForResolution,
    clampRange: (v, min, max) => Math.max(min, Math.min(max, v)),
    renderer: {
      domElement: { addEventListener() {} },
      getPixelRatio: () => 1,
      compile: (sc, cam) => { compileCalls.push({ scene: sc, camera: cam }); }
    },
    scene: { children: [], add(obj) { this.children.push(obj); } },
    camera: {},
    innerWidth: 1280,
    innerHeight: 720,
    pointerTarget: { x: 0, y: 0 },
    orbit: { rotating: false, recentering: false, minRadius: 2, maxRadius: 20, userRadius: 6, last: { x: 0, y: 0 } },
    freeCamera: { active: false, locked: false },
    shelfManager: null,
    SKULL_PRESET_INDEX: 6,
    SONIC_PRESET_INDEX: 7,
    SONIC_WORKSHOP_PRESET_INDEX: 8,
    installRenderPowerHooks() {},
    applyRendererPowerMode() {},
    updateControlsAutoHideFromPointer() {},
    idleGuidePointerMove() {},
    idleGuidePointerDown() {},
    idleGuidePointerUp() {},
    idleGuidePointerLeave() {},
    idleGuideWheel() {},
    unlockCenteredView() {},
    markRenderInteraction() {},
    recenterCamera() {},
    document: {
      createElement: () => makeCanvas(),
      elementFromPoint: () => null
    },
    performance: { now: () => 0 },
    console: { log() {}, warn() {}, error() {} },
    requestIdleCallback: (fn, opts) => {
      const id = idleQueue.length + 1;
      idleQueue.push({ id, fn, opts });
      return id;
    },
    setTimeout: (fn, delay) => {
      const id = timeoutQueue.length + 1;
      timeoutQueue.push({ id, fn, delay });
      return id;
    },
    clearTimeout() {}
  };
  contextObj.window = {
    addEventListener() {},
    requestIdleCallback: contextObj.requestIdleCallback
  };

  const ctx = vm.createContext(contextObj);
  vm.runInContext(source, ctx);

  return {
    ctx,
    createdMaterials,
    disposedGeometries,
    compileCalls,
    idleQueue,
    timeoutQueue,
    flushAsync() {
      while (idleQueue.length) idleQueue.shift().fn({ timeRemaining: () => 50, didTimeout: false });
      while (timeoutQueue.length) timeoutQueue.shift().fn();
    }
  };
}

test('buildCoverBloomGeometry generates ~1/4 sparse mesh without mutating main particle arrays', () => {
  const h = createParticleHarness({ coverResolution: 1.55, preset: 0 });
  const { ctx, disposedGeometries } = h;

  assert.equal(typeof ctx.buildCoverBloomGeometry, 'function');
  assert.equal(ctx.GRID_X, 183);

  const origPositions = ctx.positions;
  const origUvs = ctx.uvs;
  const origRand = ctx.aRand;

  const bloom183 = ctx.buildCoverBloomGeometry(183);
  assert.equal(bloom183.userData.grid, 92);
  assert.equal(bloom183.userData.count, 92 * 92);
  assert.ok(bloom183.userData.count <= 92 * 92);
  assert.ok(bloom183.userData.count < 183 * 183 * 0.27);
  assert.equal(bloom183.attributes.position.array.length, 92 * 92 * 3);
  assert.equal(bloom183.attributes.aUv.array.length, 92 * 92 * 2);
  assert.equal(bloom183.attributes.aRand.array.length, 92 * 92);

  // Must not mutate global arrays used by main particles
  assert.strictEqual(ctx.positions, origPositions);
  assert.strictEqual(ctx.uvs, origUvs);
  assert.strictEqual(ctx.aRand, origRand);

  // Enforces minimum bloomGrid of 45
  const bloomMin = ctx.buildCoverBloomGeometry(60);
  assert.equal(bloomMin.userData.grid, 45);
  assert.equal(bloomMin.userData.count, 45 * 45);

  // Initial bloomParticles uses sparse geometry, not main geo
  assert.notStrictEqual(ctx.bloomParticles.geometry, ctx.particles.geometry);
  assert.equal(ctx.bloomParticles.geometry.userData.grid, 92);
  assert.equal(ctx.particles.geometry.userData.grid, 183);

  // Resolution change rebuilds and disposes both old geometries
  const prevMainGeo = ctx.particles.geometry;
  const prevBloomGeo = ctx.bloomParticles.geometry;
  ctx.applyCoverParticleResolution(1.0, { reload: false });
  assert.equal(ctx.particles.geometry.userData.grid, 119);
  assert.equal(ctx.bloomParticles.geometry.userData.grid, 60);
  assert.ok(disposedGeometries.includes(prevMainGeo));
  assert.ok(disposedGeometries.includes(prevBloomGeo));
});

test('resolveParticlePresetGroup covers presets 0..12 and produces isolated vertex shaders with uBackdropAdapt kept in fragments', () => {
  const h = createParticleHarness({ preset: 0 });
  const { ctx } = h;

  assert.equal(typeof ctx.resolveParticlePresetGroup, 'function');
  assert.equal(typeof ctx.buildParticleVertexShader, 'function');

  for (let i = 0; i <= 4; i++) assert.equal(ctx.resolveParticlePresetGroup(i), 'classic');
  for (let i = 5; i <= 8; i++) assert.equal(ctx.resolveParticlePresetGroup(i), 'ambient');
  for (let i = 9; i <= 12; i++) assert.equal(ctx.resolveParticlePresetGroup(i), 'authored');

  const vsClassic = ctx.buildParticleVertexShader('classic');
  const vsAmbient = ctx.buildParticleVertexShader('ambient');
  const vsAuthored = ctx.buildParticleVertexShader('authored');

  assert.notEqual(vsClassic, vsAmbient);
  assert.notEqual(vsClassic, vsAuthored);
  assert.notEqual(vsAmbient, vsAuthored);

  // Classic includes 0..4, excludes ambient & authored branches
  assert.match(vsClassic, /uPreset < 0\.5/);
  assert.match(vsClassic, /uPreset < 4\.5/);
  assert.doesNotMatch(vsClassic, /uPreset < 8\.5|uPreset < 9\.5|ECLIPSE HALO|WALLPAPER PULSE/);

  // Ambient includes 5..8, excludes classic & authored branches
  assert.match(vsAmbient, /uPreset < 8\.5/);
  assert.doesNotMatch(vsAmbient, /uPreset < 0\.5|uPreset < 1\.5|uPreset < 4\.5|uPreset < 9\.5|VINYL RECORD|ECLIPSE HALO|ABYSSAL BLOOM/);

  // Authored includes 9..12, excludes classic & ambient branches
  assert.match(vsAuthored, /Preset 9: ECLIPSE HALO/);
  assert.match(vsAuthored, /Preset 12: ABYSSAL BLOOM/);
  assert.doesNotMatch(vsAuthored, /uPreset < 0\.5|uPreset < 4\.5|uPreset < 8\.5|VINYL RECORD|WALLPAPER PULSE/);

  // Bloom shader applies density compensation multiplier and soft glow balance
  assert.match(ctx.bloomParticles.material.vertexShader, /uBloomSize/);
  assert.notEqual(
    ctx.bloomParticles.material.vertexShader.includes('gl_PointSize = sz * uPixel * uPointScale * uBloomSize;'),
    true,
    'bloomVs should apply a density compensation multiplier on gl_PointSize'
  );

  // All group fragment shaders keep uBackdropAdapt and both backdropAdapt > 0.001 guards
  for (const presetIdx of [0, 5, 9]) {
    ctx.uniforms.uPreset.value = presetIdx;
    assert.match(ctx.particles.material.fragmentShader, /uBackdropAdapt/);
    assert.match(ctx.particles.material.fragmentShader, /if \(backdropAdapt > 0\.001\)/);
    assert.match(ctx.bloomParticles.material.fragmentShader, /uBackdropAdapt/);
    assert.match(ctx.bloomParticles.material.fragmentShader, /if \(backdropAdapt > 0\.001\)/);
  }
});

test('preset switching caches materials per group, shares uniforms, and supports async prewarming', () => {
  const h = createParticleHarness({ preset: 0 });
  const { ctx, createdMaterials } = h;

  assert.equal(typeof ctx.prewarmParticleShaderGroup, 'function');

  const classicMain = ctx.particles.material;
  const classicBloom = ctx.bloomParticles.material;
  assert.strictEqual(classicMain.uniforms, ctx.uniforms);
  assert.strictEqual(classicBloom.uniforms, ctx.uniforms);

  // Switching within classic reuses cached materials
  ctx.uniforms.uPreset.value = 4;
  assert.strictEqual(ctx.particles.material, classicMain);
  assert.strictEqual(ctx.bloomParticles.material, classicBloom);

  // Switching to authored creates authored group materials sharing the exact uniforms
  ctx.uniforms.uPreset.value = 9;
  const authoredMain = ctx.particles.material;
  const authoredBloom = ctx.bloomParticles.material;
  assert.notStrictEqual(authoredMain, classicMain);
  assert.notStrictEqual(authoredBloom, classicBloom);
  assert.strictEqual(authoredMain.uniforms, ctx.uniforms);
  assert.strictEqual(authoredBloom.uniforms, ctx.uniforms);

  // Switching within authored reuses cached materials
  const countBeforeSameGroup = createdMaterials.length;
  ctx.uniforms.uPreset.value = 12;
  assert.strictEqual(ctx.particles.material, authoredMain);
  assert.strictEqual(ctx.bloomParticles.material, authoredBloom);
  assert.equal(createdMaterials.length, countBeforeSameGroup);

  // Prewarm ambient asynchronously
  ctx.prewarmParticleShaderGroup('ambient');
  h.flushAsync();
  const countAfterPrewarm = createdMaterials.length;
  ctx.uniforms.uPreset.value = 5;
  assert.equal(createdMaterials.length, countAfterPrewarm, 'switching to prewarmed group should reuse cached ShaderMaterials');
  assert.strictEqual(ctx.particles.material.uniforms, ctx.uniforms);
  assert.strictEqual(ctx.bloomParticles.material.uniforms, ctx.uniforms);
});
