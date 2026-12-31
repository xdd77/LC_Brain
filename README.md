# LC-Brain

> `#嘉立创EDA AI生态热身赛` ｜ 面向嘉立创 EDA 专业版的 **一核双端（`.eext` 可视化扩展插件 + CLI / MCP Server）原理图 & PCB 双阶段规则大脑与事务式安全修板工具**

**痛点**：在真实硬件工程（包括 AI 生成的板子）里，问题远不止“线距有没有碰一起”：
- **原理图阶段**：Type-C `CC1/CC2` 短接共电阻、UART `TX↔TX` 忘记交叉、LDO 漏输出电容、晶振漏负载电容、网络标签拼写笔误悬空，照样一路导进 PCB；
- **PCB 阶段**：网络规则常留在 `"default"`，自带 DRC 全绿灯，但 `+5V` 局部过细、过孔孔径/焊环偏小、盘中孔漏锡、焊盘绿油桥脱落连锡、去耦电容离 IC 过远、晶振下方走异网络线、ESD 防护顺序反置、丝印压焊盘照样流向打样；而粗暴脚本改线又极易撞上邻近焊盘引发新短路。

**解法**：**LC-Brain** 用一颗**零 Node 依赖的纯 TypeScript 算法内核**同时驱动两套端侧，**100% 本地纯净运行（无需填 API Key、无需联网权限）**：
1. **嘉立创 EDA `.eext` 可视化扩展插件**：同时支持 **PCB 与原理图双菜单（`headerMenus.pcb` / `headerMenus.sch`）**，弹出工业级深色毛玻璃非模态工作台，内置 **2D 矢量交互雷达（滚轮缩放 / 拖拽平移 / 图层开关）**、**2D 原理图拓扑故障图**、动画健康评分环与加分徽章、双对象冲突高亮飞屏、主动布局整理（未布线去耦电容贴靠吸附 + 倒置丝印扶正）、实时沙盒修板演练与一键批量撤销；
2. **跨平台 CLI + 标准 MCP Server（7 工具）+ Skill**：方便 CI 自动化、离线复现测试及外部大模型无差别“开卷查规则”调用；工作台「报告」页另附零联网「📋 复制 AI 诊断提示词」按钮，需要外部大模型追问时一键复制确定性结果即可。

---

## 快速开始（Quick Start）

> 适用客户端：嘉立创 EDA 专业版（`lceda-pro`）或国际版（`easyeda-pro`）`v4.1.70+`（已在 `v4.1.128` 实测），Node.js `>= 22`。

```bash
git clone https://github.com/xdd77/LC_Brain.git
cd LC_Brain
npm install
npm run build:all
npm test
```

### 方式一：导入嘉立创 `.eext` 可视化插件（推荐给硬件工程师）

1. 构建完成后，产物位于 **`build/dist/lc-brain_v0.9.0.eext`**；
2. 打开嘉立创 EDA 专业版 → 顶部菜单 **`设置` → `扩展` → `扩展管理器` → `导入扩展`**，选中该 `.eext` 文件并启用；
3. 打开任意 **PCB** 或 **原理图**，顶部菜单点击 **`LC-Brain` → `打开智能体检与修板工作台`**（会自动识别当前是原理图还是 PCB，即使在首页也可直接载入内置 5 组演示样例体验完整闭环）。

### 方式二：命令行 CLI

```bash
# 1. 初始化项目级配置 .lc-brain.json（持久化工艺档位、电流覆盖、忽略网络）
node dist/cli.js init

# 2. 对当前打开的 PCB 一键全量深度体检（支持 .md / .html / .json）
node dist/cli.js check --profile jlc-4layer-std-1oz --power +5V=2.0,VBAT=3.0 --out audit_report.html

# 3. 对当前打开的原理图（或离线快照）执行 7 项电路语义防呆审查
node dist/cli.js check-sch --snapshot examples/case5-schematic-circuit-audit/schematic.snapshot.json

# 4. 预演（Dry-Run）或实机执行三档安全修复（rules / safe / layout）
node dist/cli.js fix --level layout --snapshot examples/case4-mcu-layout-brain/board.snapshot.json
# node dist/cli.js fix --level safe --apply   # 实机写入当前 PCB（绝不自动保存）

# 5. 查询规则 / 计算 IPC-2221 线宽与微带差分阻抗 / 探测客户端
node dist/cli.js rules list
node dist/cli.js rules calc --current 2 --copper 1 --temp-rise 10 --layer external
node dist/cli.js rules impedance --width 10 --spacing 6 --profile jlc-4layer-std-1oz --target 90
node dist/cli.js doctor
```

### 方式三：接入任意支持 MCP 的外部 AI Agent（7 个确定性工具）

```json
{
  "mcpServers": {
    "lc-brain": {
      "command": "node",
      "args": ["<仓库绝对路径>/dist/cli.js", "mcp"]
    }
  }
}
```

暴露 **7 个确定性工具**：`lc_brain_list_rules`、`lc_brain_calc_trace_width`、`lc_brain_calc_diff_impedance`、`lc_brain_audit_pcb`、`lc_brain_audit_schematic`、`lc_brain_plan_safe_fix`（支持 `rules` / `safe` / `layout`）、`lc_brain_apply_safe_fix`（强制要求 `confirmApply: true`）。配套操作 SOP 见 [skill/SKILL.md](./skill/SKILL.md)，多模型验证脚本与归档表见 [docs/MULTI_MODEL_REPORT.md](./docs/MULTI_MODEL_REPORT.md)。

---

### 电源电流如何确定？（通用默认基线 + 按需覆盖）

> **留空即可直接体检**：制造工艺极限线宽（双层 `< 5 mil`、四层 `< 3.5 mil`）、阻焊桥连锡、盘中孔吸锡、过孔高厚径比、板框铜距、Stub/锐角、差分等长/线宽跳变/阻抗估算、去耦距离、ESD 顺序、丝印碰撞与原理图防呆均属于客观物理/电路规则，**零配置自动检测**。

对于 IPC-2221 载流线宽校验，为了保持工具普适性、避免对普通低功耗板产生误报，LC-Brain **不会根据接口引脚强行猜测大电流**，而是采用克制的通用默认基线：
1. **内置常规默认值（免配置）**：`+5V` / `VBUS` 默认 `1.5A`，`VBAT` / `VIN` / `GND` 默认 `2.0A`，`+3V3` / `VCC` 默认 `1.0A`，`1V8` / `1V2` 默认 `0.5A`；
2. **按需覆盖（高优先级）**：可通过工作台「电流覆盖」输入框、CLI `--power +5V=3.0` 或项目级 `.lc-brain.json` 按需覆盖。

---

## 核心原创性与差异化设计（为什么不只是 DRC？）

| 维度 | 嘉立创自带 DRC / 常见下单检查 | 通用 AI 体检插件 | **LC-Brain（本项目）** |
| :--- | :--- | :--- | :--- |
| **检查阶段** | 仅 PCB 物理间距 | 单一文本审查 | **原理图 + PCB 双阶段电路语义大脑**（CC1/CC2 短接、UART 未交叉、LDO 电容、去耦距离、晶振跨线、ESD 逆序、阻焊桥连锡、盘中孔豁免热焊盘） |
| **规则来源** | 只检已填规则（全 `default` 则假绿灯） | 依赖大模型记忆易算错 | **Rule-as-Code 知识库 + IPC-2221 + Hammerstad-Jensen 解析公式** |
| **主动修板与布局** | 无 | 仅给文本建议 | **三档安全修板（写规则 / 避障微调 / 未布线去耦电容贴靠吸附 + 180°/270° 丝印扶正）+ DRC 签名自动回滚 + 一键批量撤销** |
| **交互与纯净度** | 编辑器内建 | 多需填 API Key 套壳聊天 | **100% 本地零 Key、工业级深色毛玻璃 UI、可缩放/拖拽/图层开关 2D SVG 雷达、2D 原理图拓扑故障图、实时沙盒修板演练、一键复制 AI 诊断提示词** |

---

## 项目结构

```text
LC-Brain/
├── knowledge/                  # 嘉立创 2/4/6 层工艺边界与接口规范 (JSON)
├── src/core/                   # 零 Node 依赖纯 TS 算法内核（同时服务 .eext 与 CLI/MCP）
│   ├── knowledge/              #   内置 Rule-as-Code 工艺与接口知识库
│   ├── geometry/               #   2D 计算几何基元与净空避障求解
│   ├── analyzers/              #   6 大分析器（载流/拓扑/差分/DFM深化/布局电路大脑/原理图防呆+零依赖网表解析）
│   ├── fixers/                 #   三档修复规划、主动布局整理与 DRC 事务自动回滚引擎
│   ├── audit-engine.ts         #   统一 PCB 体检与模块聚类编排器
│   └── report-formatter.ts     #   Markdown + 可打印 HTML5 + 原理图报告生成器
├── src/config/                 # .lc-brain.json 项目级配置加载与合并
├── src/bridge/                 # 嘉立创 EDA CLI 驱动层（PCB / 原理图单次 invoke 抓取 + 事务写入）
├── src/mcp/server.ts           # 标准 MCP Server（7 个零幻觉确定性工具）
├── extension/                  # 嘉立创 .eext 可视化扩展插件（PCB/原理图双菜单 + 可缩放交互 2D 雷达 + 沙盒修板）
├── scripts/                    # build-extension.mjs 打包脚本 + benchmark-models.mjs 多模型基准
├── .github/workflows/ci.yml    # GitHub Actions 自动测试与 .eext 构建归档
├── examples/                   # 5 组可复现梯度测试样例（基础/多差分/避障/布局大脑/原理图防呆）
└── skill/SKILL.md              # 外部 AI Agent 操作 SOP
```

## 测试与验收样例（5 组可运行梯度样例）

完整命令与预期结果见 [examples/README.md](./examples/README.md)，进度对照见 [ACCEPTANCE.md](./ACCEPTANCE.md) 与 [docs/PROPOSAL.md](./docs/PROPOSAL.md)。

- **`v0.9.0` 已全部完成并通过 51/51 单元测试 + 浏览器端到端验证**：覆盖 `v0.4.x` V4.1.128 实机沙盒修复、`v0.5.0` 工业级毛玻璃 UI 与 2D 雷达、`v0.6.0` 布局与电路语义大脑、`v0.7.0` 主动布局整理、`v0.8.0` 原理图双阶段防呆、`v0.9.0` DFM 阻焊桥/盘中孔/微孔检测与可缩放图层雷达。

## 开源协议

本项目基于 [MIT License](./LICENSE) 开源；参与贡献请阅读 [CONTRIBUTING.md](./CONTRIBUTING.md)。
