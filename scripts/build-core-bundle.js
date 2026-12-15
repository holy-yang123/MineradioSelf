'use strict';

// 按模块清单顺序合并 core 模块，生成 index-loader.js 优先加载的单文件 bundle，
// 避免运行时对每个模块做同步 XHR 拼接。
const fs = require('fs');
const path = require('path');

const rootDir = path.join(__dirname, '..');
const manifestPath = path.join(rootDir, 'public', 'js', 'module-manifest.js');
const manifest = require(manifestPath);
const outputPath = path.join(rootDir, 'public', 'js', 'mineradio-core.bundle.js');

if (!Array.isArray(manifest.coreModules) || manifest.coreModules.length === 0) {
  console.error('[build-core-bundle] manifest.coreModules 为空，未生成 bundle');
  process.exit(1);
}

const parts = [];
for (const modulePath of manifest.coreModules) {
  const filePath = path.join(rootDir, 'public', modulePath);
  let code = fs.readFileSync(filePath, 'utf8');
  // 去掉 BOM，避免拼接后出现在代码中间
  if (code.charCodeAt(0) === 0xfeff) {
    code = code.slice(1);
  }
  parts.push('// === ' + modulePath + ' ===\n' + code);
}

const bundle = '// mineradio-core.bundle.js 由 scripts/build-core-bundle.js 生成，请勿手改。\n'
  + parts.join('\n')
  + '\nif (typeof globalThis !== "undefined") globalThis.__MINERADIO_CORE_BUNDLE_EXECUTED = true;\n';

fs.writeFileSync(outputPath, bundle, 'utf8');
console.log('[build-core-bundle] 已合并 ' + parts.length + ' 个模块 -> public/js/mineradio-core.bundle.js (' + Math.round(bundle.length / 1024) + ' KB)');
