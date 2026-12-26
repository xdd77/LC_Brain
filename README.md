# LC-Brain

> `#嘉立创EDA AI生态热身赛` ｜ 面向嘉立创 EDA 专业版的 **一核双端（`.eext` 可视化扩展插件 + CLI / MCP Server）规则推导与事务式安全修板工具**

**痛点**：在真实 PCB 工程（包括 AI 生成的板子）里，网络规则常常全留在 `"default"`。结果就是自带 DRC 全绿，但 `+5V` 电源线局部过细发烫、过孔孔径/焊环偏小、USB 差分对缺少规则或等长超差、丝印压焊盘照样流向打样；而脚本粗暴改线又很容易撞上邻近焊盘引发新短路。

**解法**：**LC-Brain** 用一颗**零 Node 依赖的纯 TypeScript 算法内核**同时驱动两套端侧：
1. **嘉立创 EDA `.eext` 可视化扩展插件**：顶部菜单弹出非模态悬浮工作台，支持一键体检、点击隐患画布高亮飞屏、**双对象冲突高亮（同时框选瓶颈走线与限制障碍物）**、勾选修复（DRC 自动回滚）及**一键批量撤销**；
2. **跨平台 CLI + 标准 MCP Server + Skill**：方便 CI 自动化、离线复现测试及多家主流大模型无差别“开卷查规则”调用。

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

1. 构建完成后，产物位于 **`build/dist/lc-brain_v0.4.2.eext`**；
2. 打开嘉立创 EDA 专业版 → 顶部菜单 **`设置` → `扩展` → `扩展管理器` → `导入扩展`**，选中该 `.eext` 文件并启用；
3. 打开任意 PCB，顶部菜单点击 **`LC-Brain` → `打开智能体检与修板工作台`**（即使在首页也可直接载入内置演示快照体验全流程）。

### 方式二：命令行 CLI

```bash
# 1. 初始化项目级配置 .lc-brain.json（可持久化工艺档位、电流覆盖、忽略网络）
node dist/cli.js init

# 2. 对当前打开的嘉立创 EDA PCB 一键全量深度体检（支持 .md / .html / .json）
node dist/cli.js check --profile jlc-4layer-std-1oz --power +5V=2.0,VBAT=3.0 --out audit_report.html

# 3. 预演（Dry-Run）或实机执行三档安全修复（带 2D 几何避障 + DRC 事务自动回滚）
node dist/cli.js fix --snapshot examples/case1-power-silkscreen/board.snapshot.json --power +5V=2.0
# node dist/cli.js fix --level safe --apply   # 实机写入当前 PCB（绝不自动保存）

# 4. 离线体验内置 3 组测试样例 / 查询规则 / 计算载流与差分阻抗 / 探测客户端
node dist/cli.js check --snapshot examples/case2-usb-hub-diffpair/board.snapshot.json --profile jlc-4layer-std-1oz
node dist/cli.js rules list
node dist/cli.js rules calc --current 2 --copper 1 --temp-rise 10 --layer external
node dist/cli.js rules impedance --width 10 --spacing 6 --profile jlc-4layer-std-1oz --target 90
node dist/cli.js doctor
```

### 方式三：接入任意支持 MCP 的 AI Agent（多模型无差别验证）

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

暴露 6 个确定性工具：`lc_brain_list_rules`、`lc_brain_calc_trace_width`、`lc_brain_calc_diff_impedance`、`lc_brain_audit_pcb`、`lc_brain_plan_safe_fix`、`lc_brain_apply_safe_fix`（强制要求 `confirmApply: true`）。配套操作 SOP 见 [skill/SKILL.md](./skill/SKILL.md)，多模型验证脚本与归档表见 [docs/MULTI_MODEL_REPORT.md](./docs/MULTI_MODEL_REPORT.md)。

---

### 电源电流如何确定？（通用默认基线 + 按需覆盖）

> **留空即可直接体检**：制造工艺极限线宽（双层 `< 5 mil`、四层 `< 3.5 mil`）、过孔孔径/焊环、板框铜距、Stub/锐角、差分等长/线宽跳变/阻抗估算、丝印碰撞与 `"default"` 规则盲区均属于客观物理/几何规则，**零配置自动检测**。

对于 IPC-2221 载流线宽校验，PCB 文件本身不记录外接负载功率。为了保持工具的普适性、避免对普通低功耗 Type-C 开发板产生误报，LC-Brain **不会根据接口引脚强行猜测大电流**，而是采用克制的通用默认基线，并把决定权交给工程师：

1. **内置常规默认值（免配置）**：`+5V` / `VBUS` 默认 `1.5A`，`VBAT` / `VIN` / `GND` 默认 `2.0A`，`+3V3` / `VCC` 默认 `1.0A`，`1V8` / `1V2` 默认 `0.5A`；
2. **按需覆盖（高优先级）**：对于快充、电机驱动、大功率电源或拓展坞总口等场景，可通过工作台「电流覆盖」输入框、CLI `--power +5V=3.0` 或项目级 `.lc-brain.json` 按需覆盖。

---

## 核心原创性与差异化设计

| 维度 | 嘉立创自带 DRC / 常见下单检查 | 通用 AI 体检插件 | **LC-Brain（本项目）** |
| :--- | :--- | :--- | :--- |
| **规则来源** | 只检已填规则（全 `default` 则假绿灯） | 依赖大模型记忆/Prompt 易算错 | **Rule-as-Code 知识库 + IPC-2221 确定性反推** |
| **拓扑深度** | 物理间距与连通性 | 文本汇总报错 | **外/内层载流与过孔并联瓶颈、Stub/锐角、差分长差 Skew / 线宽跳变 / 解析阻抗估算、板边铜距** |
| **自动修复安全性** | 无 | 仅给文本建议 | **圆弧折线 + 板边 2D 几何净空预检 + 8 向丝印避障 + 双对象冲突高亮 + DRC 签名自动回滚 + 一键批量撤销** |
| **工程闭环** | 编辑器内建 | 多为单端界面 | **健康评分(A-D)、`.lc-brain.json` 项目配置、忽略项、可打印 HTML5 报告、CI 自动打包与多模型基准脚本** |

---

## 项目结构

```text
LC-Brain/
├── knowledge/                  # 嘉立创 2/4/6 层工艺边界与接口规范 (JSON)
├── src/core/                   # 零 Node 依赖纯 TS 算法内核（同时服务 .eext 与 CLI/MCP）
│   ├── knowledge/              #   内置 Rule-as-Code 工艺与接口知识库
│   ├── geometry/               #   2D 计算几何基元与净空避障求解
│   ├── analyzers/              #   4 大深度分析器
│   ├── fixers/                 #   三档修复规划与 DRC 事务自动回滚引擎
│   ├── audit-engine.ts         #   统一体检编排器
│   ├── report-formatter.ts     #   Markdown + 可打印 HTML5 报告生成器
├── src/config/                 # .lc-brain.json 项目级配置加载与合并
├── src/bridge/                 # 嘉立创 EDA CLI 驱动层（单次 invoke 抓板 + 板框 + 事务写入）
├── src/mcp/server.ts           # 标准 MCP Server（6 个零幻觉确定性工具）
├── extension/                  # 嘉立创 .eext 可视化扩展插件源码（菜单 + 6 栏 KPI 工作台 + 阻抗估算器）
├── scripts/                    # build-extension.mjs 打包脚本 + benchmark-models.mjs 多模型基准
├── .github/workflows/ci.yml    # GitHub Actions 自动测试与 .eext 构建归档
├── examples/                   # 3 组可复现梯度测试样例
└── skill/SKILL.md              # AI Agent 操作 SOP
```

## 测试与验收样例（3 组可运行梯度样例）

完整命令与预期结果见 [examples/README.md](./examples/README.md)，进度对照见 [ACCEPTANCE.md](./ACCEPTANCE.md) 与 [docs/PROPOSAL.md](./docs/PROPOSAL.md)。

- **`v0.4.2` 工程化与深度物理升级已完成**（包含实机 V4.1.128 扩展沙盒词法 `eda` 修复、通用电源默认基线与界面/文档提示优化、过孔并联载流、解析差分阻抗估算、圆弧折线与板边净空、健康评分与 HTML5 报告、`.lc-brain.json`、工作台全面打磨、GitHub Actions CI、多模型 MCP 基准脚本），后续进入实机演示视频录制与云端多模型验证归档。

## 开源协议

本项目基于 [MIT License](./LICENSE) 开源；参与贡献请阅读 [CONTRIBUTING.md](./CONTRIBUTING.md)。
