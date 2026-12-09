'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const ROOT = path.resolve(__dirname, '..');

// 改动前 14-stage-lyrics-rendering.js:2497-2505 的 CPU 公式副本（金样本）
function cpuSparks(si, seed, t, bass, mid, beatGlow, particlesOn) {
  const s = si * 12.989 + seed;
  const particleBeat = particlesOn ? beatGlow : 0;
  const dustBreath = particlesOn ? (0.62 + 0.38 * Math.sin(t * (0.32 + (si % 7) * 0.025) + s)) : 0.18;
  const drift = particlesOn ? 1 : 0.30;
  return [
    Math.sin(t * (0.18 + (si % 5) * 0.025) + s) * (0.045 + bass * 0.030 + particleBeat * 0.052) * drift + Math.cos(t * 0.11 + s) * 0.018 * dustBreath,
    Math.cos(t * (0.16 + (si % 6) * 0.024) + s) * (0.042 + mid * 0.026 + particleBeat * 0.046) * drift + Math.sin(t * 0.13 + s) * 0.016 * dustBreath,
    Math.sin(t * (0.24 + (si % 4) * 0.035) + s) * (0.036 + particleBeat * 0.028) * drift,
  ];
}

// shader 位移块的 JS 镜像（mod→%、mix→lerp）
function shaderSparks(si, uSeed, uTime, uBass, uMid, uBeatGlow, uParticlesOn) {
  const mod = (v, m) => v % m;
  const mix = (a, b, x) => a + (b - a) * x;
  // CPU 侧预门控：粒子关闭时 uBeatGlow 传 0（14-stage 中已如此实现）
  const beatGlow = uParticlesOn ? uBeatGlow : 0;
  const s = si * 12.989 + uSeed;
  const dustBreath = mix(0.18, 0.62 + 0.38 * Math.sin(uTime * (0.32 + mod(si, 7.0) * 0.025) + s), uParticlesOn);
  const drift = mix(0.30, 1.0, uParticlesOn);
  const p = [0, 0, 0];
  p[0] += Math.sin(uTime * (0.18 + mod(si, 5.0) * 0.025) + s) * (0.045 + uBass * 0.030 + beatGlow * 0.052) * drift + Math.cos(uTime * 0.11 + s) * 0.018 * dustBreath;
  p[1] += Math.cos(uTime * (0.16 + mod(si, 6.0) * 0.024) + s) * (0.042 + uMid * 0.026 + beatGlow * 0.046) * drift + Math.sin(uTime * 0.13 + s) * 0.016 * dustBreath;
  p[2] += Math.sin(uTime * (0.24 + mod(si, 4.0) * 0.035) + s) * (0.036 + beatGlow * 0.028) * drift;
  return p;
}

test('shader spark displacement matches former CPU animation exactly', () => {
  const cases = [
    [0.35, 7.5, 0, 0, 0, 1],
    [12.75, 42.125, 0.36, 0.21, 0.44, 1],
    [88.4, 3.75, 1.2, 0.05, 0.9, 0],
    [999.9, 99.5, 0.7, 0.15, 0.25, 1],
  ];
  for (const [seed, t, bass, mid, beatGlow, particlesOn] of cases) {
    for (let si = 0; si < 132; si++) {
      const expected = cpuSparks(si, seed, t, bass, mid, beatGlow, particlesOn);
      const actual = shaderSparks(si, seed, t, bass, mid, beatGlow, particlesOn);
      for (let axis = 0; axis < 3; axis++) {
        assert.ok(Math.abs(expected[axis] - actual[axis]) < 1e-9,
          `si=${si} seed=${seed} t=${t} axis=${axis}: ${expected[axis]} vs ${actual[axis]}`);
      }
    }
  }
});

test('sparks animation lives in shader uniforms, not per-frame CPU attribute writes', () => {
  const build = fs.readFileSync(path.join(ROOT, 'public/js/modules/02-visual/13-lyrics-mesh-build.js'), 'utf8');
  const stage = fs.readFileSync(path.join(ROOT, 'public/js/modules/02-visual/14-stage-lyrics-rendering.js'), 'utf8');

  assert.match(build, /var lyricSparkUniforms\s*=/);
  assert.match(build, /uTime:\s*uniforms\.uTime/);
  assert.match(build, /pgeo\.setAttribute\('aIndex'/);
  assert.match(build, /uSeed:\s*\{\s*value:\s*group\.userData\.floatSeed\s*\}/);
  for (const name of ['uTime', 'uBass', 'uMid', 'uBeatGlow', 'uParticlesOn']) {
    assert.match(build, new RegExp(name + ':\\s*lyricSparkUniforms\\.' + name));
  }
  for (const token of ['mod(si, 7.0)', 'mod(si, 5.0)', 'mod(si, 6.0)', 'mod(si, 4.0)',
    '12.989', '0.045', '0.030', '0.052', '0.042', '0.026', '0.046',
    '0.036', '0.028', '0.018', '0.016', '0.62', '0.38', '0.30',
    'vec3 p = position;', 'vec4 mv = modelViewMatrix * vec4(p, 1.0);']) {
    assert.ok(build.includes(token), 'shader should contain ' + token);
  }
  assert.doesNotMatch(build, /basePositions/);

  assert.match(stage, /lyricSparkUniforms\.uBass\.value = bass/);
  assert.match(stage, /lyricSparkUniforms\.uMid\.value = mid/);
  assert.match(stage, /lyricSparkUniforms\.uBeatGlow\.value/);
  assert.match(stage, /lyricSparkUniforms\.uParticlesOn\.value/);
  assert.doesNotMatch(stage, /basePositions/);
  assert.doesNotMatch(stage, /pos\.needsUpdate = true/);
});
