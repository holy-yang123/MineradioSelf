'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const read = (relativePath) => fs.readFileSync(path.join(root, relativePath), 'utf8');

function createMockRootElement() {
  const props = new Map();
  const attrs = new Map();
  return {
    style: {
      setProperty(name, value) {
        props.set(name, String(value));
      },
      removeProperty(name) {
        props.delete(name);
      },
      getPropertyValue(name) {
        return props.get(name) || '';
      },
    },
    setAttribute(name, value) {
      attrs.set(name, String(value));
    },
    getAttribute(name) {
      return attrs.has(name) ? attrs.get(name) : null;
    },
    props,
    attrs,
  };
}

function loadRenderPowerContext({ hasDocumentRoot = true, quality = 'high', lowSpec = false } = {}) {
  const source = read('public/js/modules/00-state/08-desktop-render-power.js');
  const rootEl = hasDocumentRoot ? createMockRootElement() : null;
  const noop = () => {};
  const classToggleMap = new Map();
  const doc = {
    hidden: false,
    documentElement: rootEl,
    body: {
      classList: {
        toggle(name, value) {
          classToggleMap.set(name, !!value);
        },
      },
    },
    addEventListener: noop,
  };

  const context = vm.createContext({
    Math,
    Number,
    String,
    Object,
    Array,
    Promise,
    setTimeout,
    clearTimeout,
    performance: { now: () => 0 },
    innerWidth: 1920,
    innerHeight: 1080,
    fx: {
      performanceQuality: quality,
      performanceBackground: 'auto',
      liveBackgroundKeep: false,
    },
    normalizePerformanceQuality: (v) => String(v || 'balanced'),
    normalizePerformanceBackgroundMode: (v) => String(v || 'auto'),
    getRenderPixelRatio: () => 1,
    document: doc,
    window: null,
  });
  context.window = context;
  context.navigator = {
    hardwareConcurrency: lowSpec ? 4 : 12,
    deviceMemory: lowSpec ? 4 : 16,
  };
  context.devicePixelRatio = 1;
  context.addEventListener = noop;

  vm.runInContext(source, context);
  return { context, rootEl, doc, classToggleMap };
}

test('applyCssCompositorBudget enforces blur cap and data-glass-svg across budget and guard levels', () => {
  const { context, rootEl } = loadRenderPowerContext();
  assert.equal(typeof context.applyCssCompositorBudget, 'function');

  context.applyCssCompositorBudget(0, 0);
  assert.equal(rootEl.style.getPropertyValue('--mr-glass-blur-cap'), '12px');
  assert.equal(rootEl.getAttribute('data-glass-svg'), 'off');

  context.applyCssCompositorBudget(1, 0);
  assert.equal(rootEl.style.getPropertyValue('--mr-glass-blur-cap'), '18px');
  assert.equal(rootEl.getAttribute('data-glass-svg'), 'on');

  context.applyCssCompositorBudget(2, 0);
  const highCap = rootEl.style.getPropertyValue('--mr-glass-blur-cap');
  assert.ok(highCap === '' || parseInt(highCap, 10) >= 40);
  assert.equal(rootEl.getAttribute('data-glass-svg'), 'on');

  context.applyCssCompositorBudget(2, 1);
  assert.equal(rootEl.style.getPropertyValue('--mr-glass-blur-cap'), '14px');
  assert.equal(rootEl.getAttribute('data-glass-svg'), 'on');

  context.applyCssCompositorBudget(1, 1);
  assert.equal(rootEl.style.getPropertyValue('--mr-glass-blur-cap'), '14px');
  assert.equal(rootEl.getAttribute('data-glass-svg'), 'off');

  context.applyCssCompositorBudget(0, 1);
  assert.equal(rootEl.style.getPropertyValue('--mr-glass-blur-cap'), '12px');
  assert.equal(rootEl.getAttribute('data-glass-svg'), 'off');

  context.applyCssCompositorBudget(2, 2);
  assert.equal(rootEl.style.getPropertyValue('--mr-glass-blur-cap'), '10px');
  assert.equal(rootEl.getAttribute('data-glass-svg'), 'off');
});

test('applyCssCompositorBudget safely no-ops without documentElement and syncs from power hooks', () => {
  const headless = loadRenderPowerContext({ hasDocumentRoot: false, quality: 'eco' });
  assert.equal(typeof headless.context.applyCssCompositorBudget, 'function');
  assert.doesNotThrow(() => headless.context.applyCssCompositorBudget(0, 0));
  assert.doesNotThrow(() => headless.context.installRenderPowerHooks());
  assert.doesNotThrow(() => headless.context.applyRendererPowerMode());

  const { context, rootEl } = loadRenderPowerContext({ hasDocumentRoot: true, quality: 'eco' });
  context.installRenderPowerHooks();
  assert.equal(rootEl.style.getPropertyValue('--mr-glass-blur-cap'), '12px');
  assert.equal(rootEl.getAttribute('data-glass-svg'), 'off');

  context.fx.performanceQuality = 'balanced';
  context.applyRendererPowerMode();
  assert.equal(rootEl.style.getPropertyValue('--mr-glass-blur-cap'), '18px');
  assert.equal(rootEl.getAttribute('data-glass-svg'), 'on');

  context.fx.performanceQuality = 'ultra';
  context.applyRendererPowerMode();
  const ultraCap = rootEl.style.getPropertyValue('--mr-glass-blur-cap');
  assert.ok(ultraCap === '' || parseInt(ultraCap, 10) >= 40);
  assert.equal(rootEl.getAttribute('data-glass-svg'), 'on');
});

test('public/css/index.css disables backdrop-filter and will-change on hidden panels and caps high-blur rules', () => {
  const css = read('public/css/index.css');

  // Hidden panel rules must match actual show/peek classes used in CSS/JS
  assert.match(css, /#fx-panel:not\(\.show\):not\(\.peek\)[^}]*backdrop-filter:\s*none\s*!important/);
  assert.match(css, /#fx-panel:not\(\.show\):not\(\.peek\)[^}]*will-change:\s*auto\s*!important/);
  assert.match(css, /#playlist-panel:not\(\.show\):not\(\.peek\)[^}]*backdrop-filter:\s*none\s*!important/);
  assert.match(css, /#playlist-panel:not\(\.show\):not\(\.peek\)[^}]*will-change:\s*auto\s*!important/);
  assert.match(css, /\.modal-mask:not\(\.show\)[^}]*backdrop-filter:\s*none\s*!important/);
  assert.match(css, /\.modal-mask:not\(\.show\)[^}]*will-change:\s*auto\s*!important/);
  assert.match(css, /#mini-queue-popover:not\(\.show\)[^}]*backdrop-filter:\s*none\s*!important/);

  // SVG filter disable rule under html[data-glass-svg="off"]
  assert.match(
    css,
    /html\[data-glass-svg="off"\][^}]*--saved-panel-glass-svg-filter:\s*var\(--saved-panel-glass-filter\)/,
  );
  assert.match(
    css,
    /html\[data-glass-svg="off"\][^}]*--saved-button-glass-svg-filter:\s*var\(--saved-button-glass-filter\)/,
  );

  // Every backdrop-filter blur >= 20px must be bounded via min(..., var(--mr-glass-blur-cap, ...))
  const uncappedHighBlurMatches = css.match(/(?:-webkit-)?backdrop-filter:[^;{}]*\bblur\((?:2\d|3\d|4\d)px\)/g) || [];
  assert.deepEqual(
    uncappedHighBlurMatches,
    [],
    `Found uncapped high-blur backdrop-filter rules: ${uncappedHighBlurMatches.slice(0, 5).join(', ')}`,
  );

  const cappedBlurMatches = css.match(/blur\(min\(\d+px,\s*var\(--mr-glass-blur-cap,\s*\d+px\)\)\)/g) || [];
  assert.ok(cappedBlurMatches.length >= 20, `Expected capped blur rules, found ${cappedBlurMatches.length}`);
});
