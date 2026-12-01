# Mineradio 系统全链路优化实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在保持 `electron .` 零外部构建工具链与前台 VSync 视觉体验完整性的前提下，分三阶段系统性降低启动、WebGL、音频分析、CSS 合成与 Electron 原生进程开销，并落地 VSync 无感画质护航、空闲/电池省电及实时性能体检功能。

**Architecture:** 基于现有 `server.js` + `desktop/main.js` + `public/js/modules/**` 模块化体系演进：Stage 1 清理主循环、音频双引擎、CSS 模糊层与封面代理热点；Stage 2 重构粒子辉光稀疏网格/Shader 分组、用 `csc.exe` 缓存 Win32 Helper 取代 PowerShell 轮询并事件化桌面歌词 IPC；Stage 3 升级模块指纹聚合与分层懒加载，并打通 VSync 护航闭环、空闲省电与性能体检面板。

**Tech Stack:** Electron 42, Node.js (`node:test`), Three.js r128, Web Audio API (`OfflineAudioContext` + Web Worker), Windows `.NET csc.exe` (带 PowerShell 回退), 原生 CSS 变量与状态类。

**Spec:** [2026-12-01-system-optimization-design.md](../specs/2026-12-01-system-optimization-design.md)

## Global Constraints

- 不引入 Webpack、Vite、esbuild 或 C++ `node-gyp`；保持 `electron .` 开箱即跑。
- 严格遵守 `docs/LOW_SPEC_OPTIMIZATION_DOCTRINE.md`：前台可见连续运动层保持 `RENDER_VISIBLE_VSYNC = true` 帧率不变，不允许用降低刷新率代替画质/算力治理。
- MR2 预设存档字段在 `public/js/modules/07-fx/00-preset-archive-data.js` 中必须严格 append-only 追加在 `'lyricTextureClarity'` 之后，禁止重排历史短码字段。
- 保留 `public/js/modules/02-visual/00-pointer-cover-particles.js` 中两处 `if (backdropAdapt > 0.001)` 避光分支，确保 `tests/visual-performance-controls.test.js` 持续通过。
- 保留 `desktop/main.js` 中 `createTrustedMainDocumentReadySignal` 与主文档就绪检查契约，确保 `tests/startup-navigation-readiness.test.js` 持续通过。
- 所有新增自动化降载或缓存机制均须具备开关控制与安全回退路径。

## Review Focus

- 并发或首次触发未预热完的懒加载功能（壁纸库、登录流、手势、Cuefield）时，`window.ensureMineradioFeatureLoaded(groupName)` 必须合并在途 Promise 且失败后清理状态允许重试。
- 切换进入 Preset 7（Sonic Topography）或打开 Sonic 音频监控面板时，`stepSonicAudioMonitor` 必须立即恢复逐帧计算并重置瞬态状态，不可读取到旁路期间的陈旧帧。
- 触发二级 VSync 画质护航降载后，当用户主动切换至 `ultra` 或关闭 `fx.adaptiveQualityGuard` 时，必须立即将 DPR 乘数与 `--mr-glass-blur-cap` 复位为正常档位，不可残留降载状态。
- Windows 环境缺失 `csc.exe` 或系统策略阻止从缓存目录执行编译后的 `.exe` 时，`desktop/win-native-helper.js` 必须透明回退到原有 PowerShell 逻辑且不阻塞桌面歌词或内存整理。
- 导入仅含旧字段的 MR2 存档短码时，`adaptiveQualityGuard` 与 `idlePowerSave` 必须安全回落至默认值 `true`，且既有预设短码解析值与顺序零偏移。

---

## Stage 1：低风险热路径直降与缓存基建

### Task 1: 新增性能开关默认配置与 MR2 Append-Only 持久化契约

**Files:**
- Modify: `public/js/modules/00-state/04-fx-defaults.js`
- Modify: `public/js/modules/07-fx/00-preset-archive-data.js:250-400`
- Modify: `public/js/modules/02-visual/04-visual-settings-persistence.js`
- Modify: `public/js/modules/07-fx/07-bindings-shelf-immersive.js:405-465`
- Modify: `public/js/modules/07-fx/09-console-workspace.js`
- Modify: `public/index.html`
- Test: `tests/visual-performance-controls.test.js`

**Interfaces:**
- Produces: `fxDefaults.adaptiveQualityGuard = true`, `fxDefaults.idlePowerSave = true`；以及控制台开关 `t-adaptiveQualityGuard`、`t-idlePowerSave`。

- [ ] **Step 1: 在测试中增加新性能开关的 MR2 append-only 与默认值断言**
  在 `tests/visual-performance-controls.test.js` 新增测试用例：断言 `adaptiveQualityGuard`、`idlePowerSave` 在 `04-fx-defaults.js` 默认为 `true`，在 `00-preset-archive-data.js` 位于 `'lyricTextureClarity'` 之后，且已接入 `index.html`、`09-console-workspace.js` 与 `07-bindings-shelf-immersive.js`；同时验证仅含旧字段的存档反序列化后新开关回落为 `true`。

- [ ] **Step 2: 运行测试确认失败**
  Run: `node --test tests/visual-performance-controls.test.js`
  Expected: FAIL（提示找不到 `t-adaptiveQualityGuard` 与 `adaptiveQualityGuard: true`）。

- [ ] **Step 3: 声明默认字段、MR2 末尾追加及控制台绑定**
  在 `04-fx-defaults.js` 添加 `adaptiveQualityGuard: true` 与 `idlePowerSave: true`；在 `00-preset-archive-data.js` 紧随 `'gestureSensitivity'` 之后 append-only 追加 `'adaptiveQualityGuard'`, `'idlePowerSave'` 并在归一化函数中用 `raw.adaptiveQualityGuard !== false`、`raw.idlePowerSave !== false` 处理；在 `04-visual-settings-persistence.js`、`07-bindings-shelf-immersive.js`、`09-console-workspace.js` 和 `public/index.html` 性能设置区添加对应开关与持久化触发。

- [ ] **Step 4: 运行测试确认通过**
  Run: `node --test tests/visual-performance-controls.test.js`
  Expected: PASS（所有断言通过）。

---

### Task 2: Sonic 音频监控按需旁路、零 GC 复用与节拍解码降载

**Files:**
- Modify: `public/js/modules/03-beat/06-sonic-audio-monitor.js:548-625`
- Modify: `public/js/modules/11-main-loop.js:355-535`
- Modify: `public/js/modules/03-beat/01-audio-beat-analysis.js:15-45`
- Test: `tests/audio-analysis-optimization.test.js` (Create)

**Interfaces:**
- Produces: `isSonicMonitorRequired(fxState)`（返回 boolean，仅在 `fxState.preset === SONIC_PRESET_INDEX` 或 `sonicAudioMonitorState.panelOpen === true` 时为 `true`）；`stepSonicAudioMonitor` 原地复用 `sonicAudioMonitorState.frame`。
- Consumes: `SONIC_PRESET_INDEX`（`public/sonic-topography-preset.js`）。

- [ ] **Step 1: 编写音频分析优化单元测试**
  创建 `tests/audio-analysis-optimization.test.js`：
  1. 验证在常规预设（`preset: 0`）且 `panelOpen: false` 时 `isSonicMonitorRequired` 返回 `false`，切换回 `preset: 7` 或 `panelOpen: true` 时返回 `true` 且重新激活会重置 `sonicAudioMonitorState.lastAudioTime` 等瞬态状态；
  2. 验证连续两次调用 `stepSonicAudioMonitor` 返回同一对象引用（无每帧 `Object.assign` 分配）；
  3. 验证 `01-audio-beat-analysis.js` 源码中支持 `22050` Hz 节拍解码降采样与回退逻辑，并在传给 Worker 后释放 `ab` 与 `buffer` 局部引用。

- [ ] **Step 2: 运行测试确认失败**
  Run: `node --test tests/audio-analysis-optimization.test.js`
  Expected: FAIL（`isSonicMonitorRequired is not defined`）。

- [ ] **Step 3: 实现监控按需旁路、零 GC 写入与节拍解码清理**
  1. 在 `06-sonic-audio-monitor.js` 导出 `isSonicMonitorRequired(fxState)` 与 `resetSonicMonitorTransientIfNeeded()`；改造 `stepSonicAudioMonitor` 就地更新预分配 `sonicAudioMonitorState.frame`，仅在 `getSonicAudioMonitorSnapshot()` 等读取接口返回浅拷贝；
  2. 在 `11-main-loop.js` 中，仅当 `isSonicMonitorRequired(fx)` 为真时调用 `stepSonicAudioMonitor`，常规预设直接复用主频段计算 `cinemaProfileSample`；
  3. 在 `01-audio-beat-analysis.js` 解码前优先尝试 `new DecodeCtx({ sampleRate: 22050 })`（捕获不支持异常回退 `new DecodeCtx()`），`analyzeMusicTempoInWorker(buffer, token)` 与频段渲染完成后将 `ab = null; buffer = null;`。

- [ ] **Step 4: 运行测试及原有音频回归验证**
  Run: `node --test tests/audio-analysis-optimization.test.js tests/playback-audio-graph-recovery.test.js`
  Expected: PASS。

---

### Task 3: 主循环热路径短路与高频 DOM 引用缓存

**Files:**
- Modify: `public/js/modules/11-main-loop.js:585-695`
- Modify: `public/js/modules/02-visual/00-pointer-cover-particles.js:1173-1185`
- Test: `tests/main-loop-hotpath.test.js` (Create)

**Interfaces:**
- Produces: `updateThumbCoverScaleCached(scale)`（缓存 `#thumb-cover` 节点与 `lastThumbScale`，差值 `<= 0.002` 跳过写入）。

- [ ] **Step 1: 编写主循环热路径单元测试**
  创建 `tests/main-loop-hotpath.test.js`：验证 `updateThumbCoverScaleCached` 在连续微小变化时只查询一次 DOM 且不重复写入 `style.transform`，切歌重置或变化大于 `0.002` 时立即更新；验证 `11-main-loop.js` 在未激活 `SonicTopography`/`SonicWorkshop` 且非过渡期间跳过其 `update` 调用。

- [ ] **Step 2: 运行测试确认失败**
  Run: `node --test tests/main-loop-hotpath.test.js`
  Expected: FAIL。

- [ ] **Step 3: 实现 DOM 缓存与非激活预设短路**
  在 `11-main-loop.js` 提取并缓存 `#thumb-cover` 引用至 `updateThumbCoverScaleCached`；对 `MineradioSonicTopography.update` 与 `MineradioSonicWorkshop.update` 在非目标预设且对应模块 `isTransitionIdle()`（或实例尚未初始化）时直接短路；在 `00-pointer-cover-particles.js` 的 `updateBackgroundStarRiverState` 中当 `target === 0 && !backgroundStarRiverParticles.visible` 时立即返回。

- [ ] **Step 4: 运行测试验证通过**
  Run: `node --test tests/main-loop-hotpath.test.js`
  Expected: PASS。

---

### Task 4: CSS 隐藏面板零滤镜与模糊半径上限预算

**Files:**
- Modify: `public/css/index.css`
- Modify: `public/js/modules/00-state/08-desktop-render-power.js:140-165`
- Test: `tests/css-compositor-budget.test.js` (Create)

**Interfaces:**
- Produces: `applyCssCompositorBudget(budgetLevel, guardLevel)`（设置 `document.documentElement.style` 的 `--mr-glass-blur-cap` 与 `data-glass-svg` 属性）。
- Consumes: `runtimePerfBudgetLevel()`（`00-state/08-desktop-render-power.js`）。

- [ ] **Step 1: 编写 CSS 合成预算测试**
  创建 `tests/css-compositor-budget.test.js`：验证 `applyCssCompositorBudget(0, 0)` 下发 `12px` 上限并禁用 SVG 玻璃滤镜，`applyCssCompositorBudget(1, 0)` 下发 `18px`，`applyCssCompositorBudget(2, 2)` 护航二级压制为 `10px`；并断言 `public/css/index.css` 中主要大面板收起态（`.hidden` / 未 `.open`）包含 `backdrop-filter: none; will-change: auto;` 规则及 `min(..., var(--mr-glass-blur-cap, ...))` 上限约束。

- [ ] **Step 2: 运行测试确认失败**
  Run: `node --test tests/css-compositor-budget.test.js`
  Expected: FAIL。

- [ ] **Step 3: 治理 CSS 隐藏态合成层并接入动态模糊预算**
  在 `public/css/index.css` 为高模糊半径面板（`blur(20px~40px)`）统一套用 `min(<orig>, var(--mr-glass-blur-cap, <orig>))`，并在 `html[data-glass-svg="off"]` 下禁用 `--saved-panel-glass-svg-filter` / `--saved-button-glass-svg-filter`；为 `#fx-panel:not(.open)`、`#playlist-panel:not(.open)`、`.modal-mask:not(.open)` 等隐藏态统一添加 `backdrop-filter: none; will-change: auto;`。在 `08-desktop-render-power.js` 实现并绑定 `applyCssCompositorBudget`。

- [ ] **Step 4: 运行测试验证通过**
  Run: `node --test tests/css-compositor-budget.test.js`
  Expected: PASS。

---

### Task 5: 服务端 `/api/cover` 二级 LRU 缓存与在途请求合并

**Files:**
- Modify: `server.js:6783-6810`
- Test: `tests/server-cover-cache.test.js` (Create)

**Interfaces:**
- Produces: `createCoverProxyCache({ cacheDir, memoryLimitBytes, diskLimitBytes })` 辅助模块或内聚函数（提供 `getOrFetch(url, fetcher)`，支持内存 LRU + 磁盘持久化 + in-flight coalescing）。

- [ ] **Step 1: 编写封面缓存与并发合并测试**
  创建 `tests/server-cover-cache.test.js`：
  1. 对同一 URL 并发发起 5 次 `getOrFetch` 只触发 1 次上游 `fetcher`；
  2. 命中内存或磁盘 LRU 后再次请求不触发上游 `fetcher`；
  3. 超过 `memoryLimitBytes` / `diskLimitBytes` 时按 LRU 自动淘汰旧条目；
  4. 非 200 或非 `image/*` 响应不被缓存。

- [ ] **Step 2: 运行测试确认失败**
  Run: `node --test tests/server-cover-cache.test.js`
  Expected: FAIL。

- [ ] **Step 3: 实现 `/api/cover` 二级 LRU 缓存与并发去重**
  在 `server.js` 实现 `createCoverProxyCache`（内存 `24MB` LRU Map，单图上限 `2MB`；磁盘缓存至 `MINERADIO_COVER_CACHE_DIR` 或默认缓存目录，总上限 `128MB`），接入 `/api/cover` 路由。

- [ ] **Step 4: 运行测试验证通过**
  Run: `node --test tests/server-cover-cache.test.js`
  Expected: PASS。

---

## Stage 2：WebGL 深化优化与 Electron 原生轻量化

### Task 6: 粒子辉光层 1/4 稀疏网格与预设家族 Shader 分组

**Files:**
- Modify: `public/js/modules/02-visual/00-pointer-cover-particles.js:220-1055`
- Test: `tests/visual-performance-controls.test.js`
- Test: `tests/particle-shader-groups.test.js` (Create)

**Interfaces:**
- Produces: `buildCoverBloomGeometry(mainGrid)`（返回 `bloomGrid = Math.max(45, Math.ceil(mainGrid * 0.5))` 网格 `BufferGeometry`）；`resolveParticlePresetGroup(presetIndex)`（返回 `'classic' | 'ambient' | 'authored'`）；`prewarmParticleShaderGroup(group)`。

- [ ] **Step 1: 编写粒子稀疏辉光与 Shader 分组测试**
  创建 `tests/particle-shader-groups.test.js`：验证 `buildCoverBloomGeometry(183)` 的顶点数约为 `183*183` 的 25%（`<= 92*92`）；验证 `resolveParticlePresetGroup` 覆盖 `0..12` 全部预设并产出不同简版 Vertex Shader（不包含无关预设分支），且所有分组均保留 `uBackdropAdapt` 与 `if (backdropAdapt > 0.001)`。

- [ ] **Step 2: 运行测试确认失败**
  Run: `node --test tests/particle-shader-groups.test.js`
  Expected: FAIL。

- [ ] **Step 3: 实现辉光稀疏几何与 Shader 按组构建/预热**
  1. 在 `00-pointer-cover-particles.js` 新增 `buildCoverBloomGeometry(GRID_X)` 并赋给 `bloomParticles.geometry`，在 `applyCoverParticleResolution` 同步更新并销毁旧几何体，同时在 `bloomVs` 添加点径密度补偿乘数与柔光平衡；
  2. 将 `vs` 中的 12 套预设位移块按 `'classic'` (`0..4`)、`'ambient'` (`5..8`)、`'authored'` (`9..12`) 抽离为模板拼接函数 `buildParticleVertexShader(group)`，切换预设时按需创建/复用缓存的 `ShaderMaterial` 并支持异步预热，确保 `tickPresetTransition` 切换零黑闪。

- [ ] **Step 4: 运行测试与既有视觉测试**
  Run: `node --test tests/particle-shader-groups.test.js tests/visual-performance-controls.test.js`
  Expected: PASS。

---

### Task 7: 预编译缓存 Win32 Helper 替代 PowerShell 鼠标轮询与系统内存操作

**Files:**
- Create: `desktop/win-native-helper.js`
- Modify: `desktop/main.js:3638-3695`
- Modify: `desktop/system-memory.js:1-140`
- Test: `tests/win-native-helper.test.js` (Create)

**Interfaces:**
- Produces: `ensureWinNativeHelper({ tempDir, cscPath, execFileImpl })` -> `Promise<string | null>`（返回编译缓存的 `.exe` 路径，失败返回 `null`）；支持命令行模式 `--mouse-poller <x,y,w,h>` 与 `--memory <cmd>`。

- [ ] **Step 1: 编写 Win32 Helper 编译缓存与回退测试**
  创建 `tests/win-native-helper.test.js`：
  1. 模拟 `csc.exe` 存在时仅首次编译生成哈希命名 `.exe`，二次调用直接命中缓存不再执行编译；
  2. 模拟 `csc.exe` 缺失或编译/启动失败（Review Focus #4）时安全返回 `null`，`main.js` 与 `system-memory.js` 透明回退到原有 PowerShell 路径且不抛未捕获异常；
  3. 验证热区自适配轮询逻辑（热点边界更新通过 stdin 传入，热区外低频、热区内 `24ms` 响应）。

- [ ] **Step 2: 运行测试确认失败**
  Run: `node --test tests/win-native-helper.test.js`
  Expected: FAIL。

- [ ] **Step 3: 实现 `desktop/win-native-helper.js` 并替换调用点**
  编写 `desktop/win-native-helper.js`（内含 `GetAsyncKeyState(4)` + `GetCursorPos` 自适配热区监测与 `NtSetSystemInformation`/`EmptyWorkingSet` 子命令），由系统 `csc.exe` 一次性编译至 `NATIVE_HELPER_TEMP_PATH`；更新 `desktop/main.js` 的 `startDesktopLyricsMousePoller`（向其同步热区矩形并在缺失时回退 PowerShell）及 `desktop/system-memory.js` 内存操作入口。

- [ ] **Step 4: 运行测试验证通过**
  Run: `node --test tests/win-native-helper.test.js`
  Expected: PASS。

---

### Task 8: 桌面歌词事件驱动与增量 IPC 推送

**Files:**
- Modify: `public/js/modules/10-shell/04-desktop-overlay-fullscreen.js:1360-1455`
- Modify: `desktop/main.js`
- Test: `tests/desktop-lyrics-ipc-throttle.test.js` (Create)

**Interfaces:**
- Produces: `syncDesktopOverlayScheduler()`（按 `fx.desktopLyrics || fx.wallpaperMode` 启停保活定时器）；`shouldPushDesktopLyricsDynamicTick(fx)`（仅在开启逐字高亮或律动跟随时返回 `true`）。

- [ ] **Step 1: 编写桌面歌词 IPC 节流测试**
  创建 `tests/desktop-lyrics-ipc-throttle.test.js`：验证功能关闭时不创建常驻定时器；开启桌面歌词但关闭高亮与律动时，连续播放同一行歌词期间只触发切行一次 IPC、零冗余进度推送；开启 `desktopLyricsHighlight` 时按帧率推送轻量化进度字段。

- [ ] **Step 2: 运行测试确认失败**
  Run: `node --test tests/desktop-lyrics-ipc-throttle.test.js`
  Expected: FAIL。

- [ ] **Step 3: 实现事件驱动同步与按需定时器管理**
  移除 `04-desktop-overlay-fullscreen.js` 顶层无条件 `setInterval(..., 320)`，改为由 `syncDesktopOverlayScheduler()` 在开启时挂载、关闭时清除；切歌、切行、暂停与样式修改直接调用 `pushDesktopLyricsState(true)`；普通播放帧仅当 `shouldPushDesktopLyricsDynamicTick(fx)` 为真时允许节流推送进度。

- [ ] **Step 4: 运行测试验证通过**
  Run: `node --test tests/desktop-lyrics-ipc-throttle.test.js`
  Expected: PASS。

---

## Stage 3：加载加速与体验优化功能闭环

### Task 9: 核心模块指纹聚合端点 + 非首屏重型模块分层懒加载

**Files:**
- Modify: `server.js`
- Modify: `public/js/index-loader.js`
- Modify: `public/js/modules/07-fx/09-console-workspace.js`
- Modify: `public/js/modules/08-account/01-login-modal-utils.js`
- Modify: `public/js/modules/10-shell/03-splash.js`
- Test: `tests/module-bundle-lazy-loader.test.js` (Create)
- Test: `tests/startup-navigation-readiness.test.js`

**Interfaces:**
- Produces: 服务端 `/js/mineradio-core.bundle.js`（返回合并模块内容 + 基于文件 `(mtimeMs, size)` 的 ETag 304/200）；前端 `window.ensureMineradioFeatureLoaded(groupName)`（支持 `'wallpaperLibrary' | 'accountFlows' | 'gestureControl' | 'cuefield'`，带并发 Promise 去重与失败重置）。

- [ ] **Step 1: 编写聚合端点与懒加载去重测试**
  创建 `tests/module-bundle-lazy-loader.test.js`：
  1. 验证核心聚合清单 + 懒加载清单无遗漏或重复覆盖原有 104 个模块；
  2. 验证服务端模块指纹在任意子模块 `mtimeMs` 变化时立即变更，未变化时返回 `304 Not Modified`；
  3. 验证并发调用 `ensureMineradioFeatureLoaded('wallpaperLibrary')` 只发一次请求，且请求失败后下次调用可以重试（Review Focus #1）。

- [ ] **Step 2: 运行测试确认失败**
  Run: `node --test tests/module-bundle-lazy-loader.test.js`
  Expected: FAIL。

- [ ] **Step 3: 实现模块分层注册、聚合端点与异步预热/按需调用**
  1. 抽取统一模块清单（核心首屏模块 vs 第一/二梯队懒加载模块），在 `server.js` 提供 `/js/mineradio-core.bundle.js`（带 ETag 与 `Cache-Control: public, max-age=3600, must-revalidate`）；
  2. 升级 `public/js/index-loader.js`：默认单请求同步/快速装载核心聚合包（保留 `?rawModules=1` 回退原始调试模式），并提供 `window.ensureMineradioFeatureLoaded(groupName)`；
  3. 在 `splash` 淡出后空闲调度预热第一梯队，并在壁纸库、登录弹窗、手势开关、Cuefield 入口处 await `ensureMineradioFeatureLoaded`。

- [ ] **Step 4: 运行加载测试与启动就绪回归测试**
  Run: `node --test tests/module-bundle-lazy-loader.test.js tests/startup-navigation-readiness.test.js`
  Expected: PASS。

---

### Task 10: VSync 无感画质护航闭环（两级降载与滞回恢复）

**Files:**
- Modify: `public/js/modules/01-scene/00-renderer-quality.js:60-145`
- Modify: `public/js/modules/00-state/08-desktop-render-power.js:405-425`
- Modify: `public/js/modules/11-main-loop.js:690-704`
- Test: `tests/adaptive-quality-guard.test.js` (Create)

**Interfaces:**
- Produces: `evaluateAdaptiveQualityGuard(pressure, now, fxState)`（返回 `{ level: 0 | 1 | 2, dprScale: number, bloomScale: number, cssBlurLevel: number }`）；`resetAdaptiveQualityGuard()`。
- Consumes: `sampleAdaptiveFrameCost`, `applyCssCompositorBudget` (Task 4)。

- [ ] **Step 1: 编写护航状态机与滞回复位测试**
  创建 `tests/adaptive-quality-guard.test.js`：
  1. 验证压力低于阈值或持续时间不足时保持 `level: 0`，不发生抖动；
  2. 连续高压分别按时间窗口进入 `level: 1`（DPR 乘数 `0.88`、`bloomScale: 0.72`）与 `level: 2`（DPR 乘数 `0.78`、触发 CSS 模糊压制）；
  3. 压力回落低于 `0.8` 并维持 5 秒以上才恢复，防止反复横跳；
  4. 关闭 `fx.adaptiveQualityGuard` 或切换 `performanceQuality === 'ultra'` 时立即复位至 `level: 0`（Review Focus #3）。

- [ ] **Step 2: 运行测试确认失败**
  Run: `node --test tests/adaptive-quality-guard.test.js`
  Expected: FAIL。

- [ ] **Step 3: 接通护航状态机、DPR 平滑刷新与模糊联动**
  在 `00-renderer-quality.js` 实现带滞回计时器的 `evaluateAdaptiveQualityGuard`，并在 `getRenderPixelRatio()` 乘入 `dprScale`（不低于 `quality.min`）；在 `11-main-loop.js` 每帧采样后更新护航状态，仅在护航等级发生变化时调用节流后的 `applyRendererPowerMode()` 与 `applyCssCompositorBudget()`；确保 VSync 帧率全程保持不变。

- [ ] **Step 4: 运行测试验证通过**
  Run: `node --test tests/adaptive-quality-guard.test.js`
  Expected: PASS。

---

### Task 11: 电源与空闲静止省电模式（`fx.idlePowerSave`）

**Files:**
- Modify: `desktop/main.js`
- Modify: `desktop/preload.js`
- Modify: `public/js/modules/00-state/08-desktop-render-power.js`
- Modify: `public/js/modules/11-main-loop.js:175-315`
- Test: `tests/idle-power-save.test.js` (Create)

**Interfaces:**
- Produces: `window.desktopWindow.getPowerState` / `onPowerStateChange`（`{ onBattery: boolean }`）；`isIdleStaticPowerSaveActive(now)`、`wakeMainLoopFromIdle(reason)`。
- Consumes: `fx.idlePowerSave`。

- [ ] **Step 1: 编写电源感知与静止唤醒测试**
  创建 `tests/idle-power-save.test.js`：验证电池供电下阈值缩短为 `6000ms`、插电为 `12000ms`；正在播放或交互活跃时绝不进入静止模式；进入静止态后主循环切换低频调度，调用 `wakeMainLoopFromIdle` 立即恢复 VSync。

- [ ] **Step 2: 运行测试确认失败**
  Run: `node --test tests/idle-power-save.test.js`
  Expected: FAIL。

- [ ] **Step 3: 接入 `powerMonitor` 状态同步与静止唤醒挂钩**
  在 `desktop/main.js` 监听 `powerMonitor` 的 `on-battery` / `on-ac` 并通过 `preload.js` 同步给渲染进程；在 `11-main-loop.js` 实现 `isIdleStaticPowerSaveActive(now)`（暂停/空闲 + 无交互 + 无相机/面板动画过渡超时即降为 `500ms` 静止节拍），并在指针、键盘、滚轮、切歌、播放事件中调用 `wakeMainLoopFromIdle`。

- [ ] **Step 4: 运行测试验证通过**
  Run: `node --test tests/idle-power-save.test.js`
  Expected: PASS。

---

### Task 12: 按需「实时性能体检」卡片与全量回归验收

**Files:**
- Modify: `public/index.html`
- Modify: `public/js/modules/07-fx/05-fx-panel-performance.js`
- Modify: `public/js/modules/07-fx/09-console-workspace.js`
- Test: `tests/performance-diagnostics-panel.test.js` (Create)

**Interfaces:**
- Produces: `togglePerfDiagnosticsCard(open)`、`refreshPerfDiagnosticsCard()`、`applyRecommendedPerformanceProfile()`。
- Consumes: `window.__mineradioPerf.summary()`, `collectRuntimePerfSnapshot()`, `runtimeHardwareProfile`。

- [ ] **Step 1: 编写性能体检卡片与推荐配置测试**
  创建 `tests/performance-diagnostics-panel.test.js`：验证卡片默认折叠且不启动定时刷新；展开时启动 `1000ms` 刷新定时器、折叠立即销毁；低核/低内存设备下 `applyRecommendedPerformanceProfile` 推荐 `balanced` + 开启护航与静止省电。

- [ ] **Step 2: 运行测试确认失败**
  Run: `node --test tests/performance-diagnostics-panel.test.js`
  Expected: FAIL。

- [ ] **Step 3: 实现体检卡片 UI、按需 1Hz 刷新与一键推荐应用**
  在 `public/index.html` 性能区块加入默认折叠的体检详情面板（展示 FPS/Hz、单帧阶段耗时、DPR 与护航等级、JS 堆与缓存数，及「一键应用推荐平衡配置」按钮）；在 `05-fx-panel-performance.js` 与 `09-console-workspace.js` 实现按需启停刷新与一键推荐逻辑。

- [ ] **Step 4: 全量脚本与测试回归验收**
  Run: `node scripts/quick-check.js && node --test tests/*.test.js`
  Expected: 全量 JS 语法检查、既有回归测试及本次新增全部单元测试均 PASS；并在桌面端实测记录前后台 CPU、内存与 `__mineradioPerfSnapshot` 前后对比数据。
