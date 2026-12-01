# Mineradio 系统全链路性能优化与体验增强设计规格

- **日期**：2026-12-01
- **适用分支 / 基线**：Mineradio v2.2.0 (`feat/kugou-concept`)
- **工程约束**：零外部构建工具链（保持 `electron .` 开箱即跑），允许内置 Node 预生成脚本与 Windows 自带 `.NET csc.exe` 编译缓存产物，不引入 Webpack/Vite 或 C++ `node-gyp`。
- **顶层原则**：严格遵守 [LOW_SPEC_OPTIMIZATION_DOCTRINE.md](../../LOW_SPEC_OPTIMIZATION_DOCTRINE.md)——不牺牲前台可见连续运动的 VSync 流畅度、不引入黑屏或播放/切换状态异常、不改变已有 MR2 存档短码字段顺序、所有自动降载均保留开关与失败回退。

---

## 1. 目标与总体架构

在不影响用户交互体感和前台视觉完整性的前提下，消除五个层面的结构性开销，并补齐三项“无感提效”功能：

| 维度 | 当前核心瓶颈 | 设计目标 |
|---|---|---|
| **启动加载与代理缓存** | `index-loader.js` 同步串行 XHR 拉取 104 个模块且 `Date.now()` 禁缓存；`/api/cover` 无本地缓存 | 首屏请求收敛为 1 次带强缓存聚合脚本 + 非首屏重模块异步/按需懒加载；封面代理增加二级 LRU 缓存 |
| **WebGL 与音频热路径** | 粒子 `bloomParticles` 与主粒子共用最高 `183×183` 顶点双 Pass 绘制；12 套预设单 Shader 巨型分支；`stepSonicAudioMonitor` 在非 Sonic 预设下全量跑且每帧 `Object.assign`；主循环每帧查 DOM | 辉光层 1/4 顶点稀疏化；预设 Shader 分组编译预热；非激活模块主循环短路；Sonic 监控按需运行且零 GC 复用对象；节拍全曲解码及时释放与降采样 |
| **Electron 原生与 IPC** | 桌面歌词鼠标中键监听常驻 `powershell.exe` + 现场 `Add-Type` 编译；`system-memory.js` 同样走 PowerShell 编译；`320ms` 轮询同步状态 | 用 `csc.exe` 一次性哈希编译缓存极小 Win32 Helper 替代 PowerShell；桌面歌词 IPC 改为事件驱动 + 增量字段推送；引入空闲/电池静止省电态 |
| **CSS 合成层** | `index.css` 存在 673 处模糊/阴影/合成属性，含最高 `blur(40px)` 及 SVG 滤镜叠在全屏 WebGL 之上 | 隐藏/收起面板强制撤除 `backdrop-filter` 与 `will-change`；按 `runtimePerfBudgetLevel()` 控制模糊半径上限 |
| **体验增强闭环** | `adaptivePressure` 信号已采样但 `RENDER_VISIBLE_VSYNC = true` 时未闭环；性能探针仅停留在后台数据 | 上线 **VSync 无感画质护航**、**电池/空闲静止省电**、**按需实时性能体检卡片** |

---

## 2. 子系统详细设计

### 2.1 启动加载管线与服务端资源缓存

#### 2.1.1 模块聚合与版本指纹缓存
- **涉及文件**：`server.js`、`public/js/index-loader.js`、`package.json`（可选打包期预生成脚本）。
- **设计**：
  1. 在 `server.js` 新增聚合响应端点（如 `/js/mineradio-core.bundle.js`），基于 `index-loader.js` 维护的首屏核心模块列表按序拼接。
  2. 服务端在启动及请求时根据各模块文件的 `(mtimeMs, size)` 生成轻量 ETag / 内容指纹，并返回 `Cache-Control: public, max-age=3600, must-revalidate` 与 `ETag`；开发调试期间只要修改任意模块文件，指纹自动变更，彻底取代 `?v=${Date.now()}` 强制穿透。
  3. 保留开发/回退开关（例如 `?rawModules=1` 或环境变量 `MINERADIO_RAW_MODULE_LOADER=1`），需要逐文件断点调试时可无痛切回单文件模式；打包构建前可通过轻量 Node 脚本将首屏聚合产物与清单哈希写入静态缓存，加快冷启动首次命中。
  4. 保持 `createTrustedMainDocumentReadySignal` 与主文档就绪检查契约不变（参见 `tests/startup-navigation-readiness.test.js`）。

#### 2.1.2 非首屏重型模块分层懒加载
- **第一梯队（首屏 `splash` 淡出后空闲预热，`requestIdleCallback` / `setTimeout`）**：
  - `public/js/modules/07-fx/03-wallpaper-engine-library.js`（~114KB）
  - `public/js/modules/08-account/03-login-modal-flows.js`（~82KB）
  - `public/js/modules/08-account/00-update-preview.js`（~15KB）
- **第二梯队（首次打开开关或触发对应入口时按需加载，带单例 Promise 去重与失败提示）**：
  - `public/js/modules/10-shell/00-gesture-control.js`（~34KB）
  - `public/js/modules/05-playback/16-cuefield-automix-core.js`、`17-cuefield-timeline-executor.js`、`17a-cuefield-bridge-engine.js`、`17b-cuefield-source-loop.js`、`18-cuefield-automix-integration.js`（共 ~89KB，仅当开启 Cuefield Automix 或进入对应设置时加载）
- **接口约定**：在 `index-loader.js`（或独立轻量桩 `lazy-module-registry.js`）中暴露 `window.ensureMineradioFeatureLoaded(groupName)`；点击入口若尚未预热完成，先 await 该 Promise 再执行原交互逻辑，确保行为零差异。

#### 2.1.3 服务端 `/api/cover` 二级 LRU 缓存
- **涉及文件**：`server.js`。
- **设计**：
  1. 为 `/api/cover` 增加「内存热点 LRU（上限 24MB，单张限制 <= 2MB）+ 磁盘缓存目录（位于用户缓存目录下，总上限 128MB，按访问时间/LRU 清理）」两级缓存。
  2. 对并发请求同一 `coverUrl` 进行 in-flight Promise 合并，避免歌单架重建或切歌瞬间重复向外网发起多条相同图片请求。
  3. 仅缓存 HTTP 200 且 `Content-Type` 为 `image/*` 的响应；失败响应不落盘，确保容错与重试逻辑不变。

---

### 2.2 WebGL 渲染热路径与音频分析去重

#### 2.2.1 粒子辉光层稀疏化与 Shader 分组
- **涉及文件**：`public/js/modules/02-visual/00-pointer-cover-particles.js`、`public/js/modules/02-visual/04-visual-settings-persistence.js`。
- **设计**：
  1. **辉光层独立稀疏几何**：`bloomParticles` 不再直接复用主粒子 `geo`（最高 `183×183 = 33,489` 点）。新增 `buildCoverBloomGeometry(mainGrid)`，取 `bloomGrid = Math.max(45, Math.ceil(mainGrid * 0.5))`（顶点数约为原来的 **25%**），在 `bloomVs` 中引入点径缩放补偿系数并微调柔光透明度曲线，保持柔和泛光视觉一致但将第 2 个 Pass 的顶点与填充负载降低约 75%。
  2. **预设家族 Shader 分组**：将主粒子 Vertex Shader 内 12 套预设拆分按家族组（经典封面系 `0..4`、背景/特殊系 `5..8`、新视觉系 `9..12`）生成独立精简 Shader 字符串；切换预设前仅异步/延迟编译目标组材质（并保留现有 `tickPresetTransition` 过渡），减小单 Shader 寄存器压力与首次编译耗时。
  3. **保留测试边界**：两组着色器必须完整保留 `uBackdropAdapt` 与 `if (backdropAdapt > 0.001)` 分支逻辑，满足 `tests/visual-performance-controls.test.js` 约束。

#### 2.2.2 主循环热路径短路与 DOM 缓存
- **涉及文件**：`public/js/modules/11-main-loop.js`、`public/sonic-topography-preset.js`、`public/sonic-workshop-preset.js`。
- **设计**：
  1. 缓存 `#thumb-cover` DOM 元素引用（不再每帧执行 `document.getElementById('thumb-cover')`），记录上次写入的缩放值 `lastThumbScale`，仅当 `Math.abs(nextScale - lastThumbScale) > 0.002` 或切歌重置时更新 `style.transform`。
  2. 在主循环调用前增加快速短路：`MineradioSonicTopography.update` 与 `MineradioSonicWorkshop.update` 在非对应预设且实例不存在或过渡透明度已归零时直接跳过调用；`updateBackgroundStarRiverState` 在 `backgroundStarRiverParticles.visible === false && target === 0` 时直接返回。

#### 2.2.3 音频分析去重与全曲解码内存治理
- **涉及文件**：`public/js/modules/11-main-loop.js`、`public/js/modules/03-beat/06-sonic-audio-monitor.js`、`public/js/modules/03-beat/01-audio-beat-analysis.js`。
- **设计**：
  1. **Sonic 监控按需运行与零 GC**：新增激活判定 `isSonicMonitorRequired()`——仅当处于 Sonic Topography（Preset 7）或音频监控面板展开时运行完整 `stepSonicAudioMonitor`；其余预设中跳过冗余的 8 频段 Flux/Trigger 重复计算，常规电影动态参数直接复用主频段分析数据。同时将 `stepSonicAudioMonitor` 内部的 `Object.assign({...})` 改为就地写入预分配对象 `sonicAudioMonitorState.frame`，消除每帧临时对象分配。
  2. **节拍全曲解码内存及时释放与降采样**：在 `01-audio-beat-analysis.js` 中，优先尝试以 `22050Hz` 构造用于节拍提取的 `OfflineAudioContext`（若平台/浏览器解码不支持该采样率则安全回退到默认采样率），提取完成 `mono` 数据并发送给 Worker 后立即释放原始 `ArrayBuffer` 与解码后 `AudioBuffer` 引用，降低峰值内存与解码耗时。

---

### 2.3 Electron 原生 Helper 轻量化、IPC 节流与静止省电

#### 2.3.1 统一预编译极小 Win32 Helper（替代常驻 PowerShell + `Add-Type`）
- **涉及文件**：`desktop/main.js`、`desktop/system-memory.js`、新增 `desktop/win-native-helper.js`。
- **设计**：
  1. 封装 `desktop/win-native-helper.js`，在 Windows 环境下定位系统标配 `.NET Framework` `csc.exe`（优先 `v4.0.30319`），根据内嵌 C# 源码 SHA-256 哈希在 `NATIVE_HELPER_TEMP_PATH` 编译并缓存单个轻量命令行程序 `mineradio-win-helper-<hash8>.exe`；打包期也可由构建前脚本预检查。若目标机器缺失 `csc.exe` 或被安全策略拦截编译，自动无缝回退到原有的 PowerShell 脚本路径。
  2. **桌面歌词鼠标中键监测**：由该极小原生 EXE（常驻内存约数 MB，无 PowerShell 宿主与 `csc.exe` 运行时编译）替代 `startDesktopLyricsMousePoller` 的 `powershell.exe` 子进程；支持接收桌面歌词热区边界，光标不在热区周边时以 `120ms` 低频检查，进入热区才切换 `24ms` 响应中键点击。
  3. **系统内存操作复用**：`desktop/system-memory.js` 的内存快照与 WorkingSet/Standby 释放优先调用同一缓存 EXE 的子命令，仅在 EXE 不可用时降级回 PowerShell。

#### 2.3.2 桌面歌词 IPC 差量事件推送
- **涉及文件**：`public/js/modules/10-shell/04-desktop-overlay-fullscreen.js`、`desktop/main.js`。
- **设计**：
  1. 移除无条件永久运行的全局 `320ms` `setInterval`，改为仅在 `fx.desktopLyrics || fx.wallpaperMode` 开启时按需启动保活检查，关闭即销毁定时器。
  2. 切歌、歌词切行、播放/暂停、锁定/样式设置变更由事件直接触发推送；普通播放期间，仅当 `fx.desktopLyricsHighlight`（逐字进度）或 `fx.desktopLyricsCinema`（律动跟随）开启时才在门控帧推送轻量增量进度对象，静止行状态下零额外 IPC。

#### 2.3.3 空闲/电池感知静止省电（`fx.idlePowerSave`）
- **涉及文件**：`desktop/main.js`、`desktop/preload.js`、`public/js/modules/00-state/08-desktop-render-power.js`、`public/js/modules/11-main-loop.js`。
- **设计**：
  1. 主进程通过 `powerMonitor.isOnBatteryPower()` 与事件向渲染进程同步电源状态（插电 / 电池）。
  2. 当 `fx.idlePowerSave !== false`，且满足「音频未在播放（暂停或空闲）、无交互脉冲、无相机回正/面板/切歌过渡动画」连续超过阈值（插电默认 12 秒，电池模式默认 6 秒）时，主渲染循环进入「静止保活态」（挂起高频 rAF 空转，降为低频 `500ms` 校验或仅由用户操作/播放事件立即唤醒恢复 VSync）。
  3. 任意指针移动、按键、滚轮、切歌或点击播放均同步调用 `wakeMainLoopFromIdle()`，确保零延迟响应。

---

### 2.4 CSS 合成层治理、VSync 无感画质护航与性能体检面板

#### 2.4.1 CSS 合成层与模糊预算限制
- **涉及文件**：`public/css/index.css`、`public/js/modules/00-state/08-desktop-render-power.js`。
- **设计**：
  1. 全面审计并规范收起/隐藏态面板（设置面板、歌单面板、登录/更新/本地节拍弹窗、迷你队列等）的 CSS 规则：隐藏态下统一保证 `backdrop-filter: none; will-change: auto;`，避免 Chromium 在 WebGL 背景之上为不可见节点维持大面积离屏模糊纹理。
  2. 引入 CSS 变量 `--mr-glass-blur-cap` 与 `--mr-glass-svg-enabled`：根据 `runtimePerfBudgetLevel()` 自动下发预算（`eco` 封顶 `12px` 并禁用 SVG 位移玻璃滤镜；`balanced` 封顶 `18px`；`high/ultra` 保持原始上限），降低核显合成填充率压力。

#### 2.4.2 VSync 无感画质护航闭环（`fx.adaptiveQualityGuard`）
- **涉及文件**：`public/js/modules/01-scene/00-renderer-quality.js`、`public/js/modules/00-state/08-desktop-render-power.js`、`public/js/modules/11-main-loop.js`。
- **设计**：
  1. 在**保持 `RENDER_VISIBLE_VSYNC = true` 帧率不降**的前提下，让 `sampleAdaptiveFrameCost` 产出的 `adaptivePressure` 真正闭环驱动两级「无感画质护航」（默认开启，可通过控制台关闭）：
     - **Guard Level 0（正常）**：使用用户所选性能档位的原始像素预算、辉光密度与 CSS 模糊上限。
     - **Guard Level 1（持续高压，如 `adaptivePressure >= 2.5` 持续 2 秒）**：DPR 下调 12%（不低于档位底线 `quality.min`）、收敛 `bloomStrength` 乘数或辉光透明度、音频分析 stride 提升一级。
     - **Guard Level 2（严重高压，如 `adaptivePressure >= 5.0` 持续 3 秒）**：DPR 再下调至多 22%、将 CSS `--mr-glass-blur-cap` 临时收紧到 `10px` 并临时关闭 SVG 玻璃滤镜。
  2. **防抖恢复（Hysteresis）**：压力回落至 `<= 0.8` 并稳定维持 5 秒以上才逐级升档恢复，并在切换 DPR 时复用节流防抖，避免频繁重建帧缓冲产生闪烁。

#### 2.4.3 轻量「实时性能体检」卡片与一键优化推荐
- **涉及文件**：`public/index.html`、`public/js/modules/07-fx/05-fx-panel-performance.js`、`public/js/modules/07-fx/09-console-workspace.js`。
- **设计**：
  1. 在性能设置区新增默认折叠的「实时性能体检」诊断卡，**仅在用户展开时启动 1Hz 定时刷新**（闭合时零计算与零 DOM 写入）。
  2. 展示源自 `__mineradioPerfSnapshot` 与主进程状态的核心指标：实际渲染 FPS / 显示器 Hz、单帧平均耗时与各分段占比（`frame.total` / `renderer.render` / `audio.analysis` / `visual.stage-lyrics`）、当前 DPR 与护航降载等级（Level 0/1/2）、JS 堆内存（MB）及各对象池/缓存条目数。
  3. 提供「应用推荐平衡配置」快捷按钮，依据当前检测到的 `runtimeHardwareProfile` 与压力状态一键设置合适档位（如核显/低内存自动推荐 `balanced` + 护航开启）。

#### 2.4.4 MR2 持久化与兼容性约束
- **涉及文件**：`public/js/modules/00-state/04-fx-defaults.js`、`public/js/modules/07-fx/00-preset-archive-data.js`、`public/js/modules/02-visual/04-visual-settings-persistence.js`、`public/js/modules/07-fx/07-bindings-shelf-immersive.js`。
- **约束**：新增开关字段 `adaptiveQualityGuard`（默认 `true`）、`idlePowerSave`（默认 `true`）必须：
  1. 在 `fxDefaults` 声明默认值；
  2. 在 `00-preset-archive-data.js` 的 MR2 字段表中**仅以 append-only 方式追加在 `'lyricTextureClarity'` 之后**，严禁调整既有字段索引顺序；
  3. 同步纳入本地完整重启持久化快照与控制台绑定。

---

## 3. 分阶段交付与验证策略

1. **阶段 1（基建与热点低风险直降）**：音频双引擎短路与零 GC + 主循环 DOM/预设短路 + 隐藏态 CSS 滤镜关闭 + 服务端封面 LRU 缓存。
2. **阶段 2（渲染与原生层核心提效）**：辉光粒子稀疏化 + 预设 Shader 分组 + `csc.exe` 缓存 Win32 Helper 替换 PowerShell + 桌面歌词事件驱动 IPC。
3. **阶段 3（加载加速与体验功能闭环）**：聚合模块加载与 ETag 缓存 + 非首屏模块分层懒加载 + VSync 无感画质护航 + 电池/空闲静止省电 + 实时性能体检卡片。
4. **验收门禁**：
   - 每个阶段必须通过 `node scripts/quick-check.js`（全量 JS 语法检查与核心回归）以及 `node --test tests/*.test.js` 单元测试；
   - 新增自动化单元测试覆盖：聚合指纹与懒加载去重、MR2 append-only 顺序、Sonic 监控旁路、护航降载滞回逻辑、Win32 Helper 编译缓存与 PowerShell 回退；
   - 按 [LOW_SPEC_OPTIMIZATION_DOCTRINE.md](../../LOW_SPEC_OPTIMIZATION_DOCTRINE.md) 在 Electron 中对比记录：冷启动耗时、前台空闲 CPU、播放中 CPU、3D 歌单架打开 CPU、最小化/静止 CPU 与 `__mineradioPerfSnapshot` 帧时间分布。
