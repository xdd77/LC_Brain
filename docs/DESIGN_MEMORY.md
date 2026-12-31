# LC-Brain 设计与风格记忆锚点（DESIGN_MEMORY）

> 本文件是 **LC-Brain** 的持久化记忆锚点，用于在多轮迭代、会话重启或上下文压缩后，确保产品的**定位、UI 视觉风格、动效规范、明确否决项与嘉立创实机 API 契约**不被跑偏或篡改。

---

## 1. 维护协议（上下文压缩前 / 重大迭代前必做）

- **修改前先读**：每次大改 UI、分析引擎、扩展入口或新会话/上下文压缩恢复后，在编辑代码前必须先阅读本文件对齐规范。
- **变更即更新**：每完成一个重要版本迭代、新增明确否决项，或在预感上下文即将压缩前，同步更新本文件底部的「当前版本基线快照」。
- **零幻觉与诚实记录**：只记录已验证的契约、命令与视觉规范，不写未验证的假设。

---

## 2. 产品定位与明确否决项（红线）

- **参赛赛道**：工具生态赛道（插件 / CLI / SDK / 脚本），活动标签 `#嘉立创EDA AI生态热身赛`。
- **核心架构**：**一核双端**——同一套零 Node 依赖纯 TypeScript 内核，同时驱动：
  1. 嘉立创 EDA `.eext` 可视化扩展插件（覆盖 **PCB 与原理图双菜单** `headerMenus.pcb` / `headerMenus.sch`）；
  2. 跨平台 CLI + 标准 MCP Server（7 个确定性工具）+ `skill/SKILL.md`。
- **核心价值（不只是 DRC）**：覆盖**原理图前级防呆 + PCB 布局/电路语义大脑 + DFM 深化 + 主动布局整理 + 2D 避障与 DRC 事务自动回滚**。

### 明确否决（禁止反复加入）

1. **禁止在 `.eext` 插件内塞入“内置 AI 聊天窗口 / API Key 配置表单 / 外部联网请求”**：保持插件 100% 本地纯净、零 Key、无需开启“允许外部交互”；外部大模型一律通过标准 **MCP Server + CLI**，或在报告页使用零联网的「📋 复制 AI 诊断提示词」按钮衔接。
2. **禁止针对单个练习板做过拟合启发式猜测**（例如看到 Type-C `CC1/CC2` 就强制把 `+5V` 默认猜成 `3A`）：必须坚持克制的通用默认基线（`+5V`/`VBUS`=`1.5A`，`VBAT`/`VIN`/`GND`=`2.0A`，`+3V3`/`VCC`=`1.0A`，`1V8`/`1V2`=`0.5A`），并由工程师按需覆盖。
3. **禁止自动 `save()` 用户工程**。
4. **禁止自动拖拽已布线或已锁定（`primitiveLock=true`）的器件**，避免撕裂已有铜皮。
5. **解析阻抗必须标注工程参考估算声明**，不得冒充全波电磁场仿真。

---

## 3. UI 视觉风格与动效规范（严格保持一致，不可倒退）

### 色彩体系（深色工业风毛玻璃）

| 语义角色 | 变量 / 色值 | 用途 |
| :--- | :--- | :--- |
| 背景基底 | `--bg-0: #060a13` / `--bg-1: #0b1120` | 叠加顶部青/绿径向柔光 |
| 卡片表层 | `--surface: rgba(19, 28, 49, 0.78)` | 搭配 `backdrop-filter: blur(14px)` 与低对比描边 `rgba(148, 163, 184, 0.16)` |
| 强调主色（青） | `--accent: #38bdf8` | 主按钮、高亮锁定框、滑动 Tab 指示条 |
| 安全 / 已修（翡翠绿） | `--green: #10b981` | 评分 A 级、修板后 `+X 分` 徽章、2D 雷达已修复图元 |
| 警告（琥珀） | `--amber: #f59e0b` | 警告卡片、板框虚线、焊盘/过孔 |
| 严重（绯红） | `--red: #f43f5e` | 严重隐患、原理图短接/冲突连线 |

### 字体与圆角

- 正文：`--font: "Segoe UI Variable", "Segoe UI", "PingFang SC", "Microsoft YaHei", system-ui, sans-serif`
- 数据/ID/坐标/公式：`--mono: "JetBrains Mono", "Cascadia Code", Consolas, monospace`
- 圆角：`--radius-lg: 12px` / `--radius: 9px` / `--radius-sm: 6px`

### 布局骨架（固定 4 页签，不堆砌杂项）

1. **顶栏**：品牌 Logo 呼吸灯 + 版本胶囊 + 连接状态胶囊 + 工艺档位下拉 / 电流覆盖输入 / 「⚡ 开始体检」主按钮 + 样例 `1~5` 与快照 JSON 导入。
2. **英雄指标条**：动画 SVG 圆形健康评分环（带修板后绿色 `+X 分` 跳变徽章）+ 5 栏 KPI（总隐患 / 严重 / 警告 / 可安全修复 / 几何拦截）+ 底部严重度占比条（`#sevBar`）。
3. **可折叠 2D 矢量 SVG 拓扑雷达**：
   - PCB 模式：直角坐标系 Y 向上映射为 SVG `-Y`，支持图层开关（顶层 / 底层 / 焊盘/孔 / 丝印 / 模块区）、滚轮缩放（`0.6x–4.5x`）、拖拽平移、悬浮查看参数、点击高亮定位；
   - 原理图模式：自动隐藏图层开关并切换为 **2D 原理图拓扑故障图**（器件块 + 冲突网络虚线 + 脉冲环）。
4. **滑动分段 4 页签**（快捷键 `1-4` 切页、`/` 聚焦搜索、`Esc` 退出输入）：
   - `隐患清单` / `安全修板` / `电路与信号指标` / `计算器 & 报告`（含零联网「📋 复制 AI 诊断提示词」）。

### 微动效规范

- 统一缓动：`--ease-out: cubic-bezier(0.22, 1, 0.36, 1)`
- 关键动效：卡片错峰淡入 `cardRise`、评分环 `requestAnimationFrame` 数字计数与 `stroke-dashoffset` 过渡、雷达脉冲 `radarPing`、扫描扫光 `shimmerSweep`、Toast 弹入 `toastIn`、滑动 `#tabIndicator`。
- 必须保留 `@media (prefers-reduced-motion: reduce)` 无障碍降级规则。

---

## 4. 架构与嘉立创 V4.1.128 实机契约不变量

- **零 Node 依赖红线**：`src/core/**`、`src/rules/**`、`src/analyzers/**`、`src/types/**`、`extension/src/**` 严禁任何 `node:*` 导入（由 `tests/core-audit.test.ts` 强制守护）。
- **扩展导入扩展名约定**：`extension/src/*.ts` 直接导入无依赖纯 TS 工具模块时使用 `.ts` 扩展名（如 `primitives.ts`、`netlist-parser.ts`），同时兼容 `tsc`、`esbuild` 与 `node --test`。
- **V4.1.128 扩展沙盒作用域**：`eda` 是词法变量（`typeof eda === "object"`），而 `globalThis.eda` 与 `window` 均为 `undefined`；`resolveEdaGlobal()` 必须优先检测 `typeof eda !== "undefined"`。
- **原理图网表参数**：`eda.sch_Netlist.getNetlist("JLCEDA")` 绝不可传 `"JLCEDA_PRO"`（会抛 `INVALID_PARAM`）。
- **Manifest 与打包**：`extension/extension.json` 保留 `engines.eda: "^3.2.0"`（API 引擎基线，非客户端 4.1 版本号），esbuild 配置保持 `format: "iife"`、`globalName: "edaEsbuildExportName"`、`minify: false`；内联 iframe 脚本必须转义 `</(script|style|head|body|html)`。
- **文档类型码**：`documentType === 1` 为原理图，`documentType === 3` 为 PCB。
- **Shell 与 Git 约定**：Windows PowerShell 5.1 下使用 `;` 与 `$LASTEXITCODE`（不用 `&&`/`||`）；严禁提交 `node_modules/`、`dist/`、`build/`、`extension/dist/`、`extension/iframe/`、`extension/images/` 或任何 API Key。

---

## 5. 当前版本基线快照

- **版本**：`v0.9.0`（commit `2deda2a` 已同步推送至 `origin/main`）
- **产物**：`build/dist/lc-brain_v0.9.0.eext`（`117.6 KB`）
- **测试状态**：`npm run typecheck` 通过、`npm run build:all` 通过、`npm test` **51/51** 通过、`npm run benchmark:mock` **4/4（7 tools）** 通过
- **样例集（5 组）**：
  - 样例 1：电源载流瓶颈 + 丝印压焊盘 + 过孔/Stub
  - 样例 2：USB 多差分对 + 默认规则盲区 + 解析阻抗
  - 样例 3：密集避障拦截 + 锁定保护 + 事务回滚
  - 样例 4：芯片布局与电路语义大脑 + 主动布局整理（初始评分 `40`，`DFM-BRIDGE` 为 `0`，应用 `layout` 级修板后 `+15 分`）
  - 样例 5：原理图 7 项电路语义防呆
- **待留意 UI 细节**（来自 `v0.9.0` 浏览器 E2E 验收记录，0 控制台错误）：
  1. `#btnZoomIn` 点击后的即时 DOM 样式读取未见 `transform` 变更（含 `0.14s` transition）；
  2. 样例 5 下鼠标点击 `button[data-tab="tools"]` 未切页，而快捷键 `4` 正常切换。
