# LC-Brain

> `#嘉立创EDA AI生态热身赛` ｜ 面向嘉立创 EDA 专业版的 **一核双端（`.eext` 可视化扩展插件 + CLI / MCP）规则推导与事务式安全修复工具**

**痛点**：在真实 PCB 工程（包括 AI 生成的板子）里，网络规则常常全留在 `"default"`。结果就是自带 DRC 全绿，但 `+5V` 电源线局部过细发烫、过孔孔径/环宽偏小、USB 差分对缺少规则或等长超差、丝印压焊盘照样流向打样；而脚本粗暴改线又很容易撞上邻近焊盘引发新短路。

**解法**：**LC-Brain** 采用**零 Node 依赖纯 TypeScript 算法内核**，既可直接打包为嘉立创 EDA **`.eext` 可视化扩展插件**（在编辑器内悬浮面板体检、点击问题画布自动高亮飞屏），又可通过 **CLI + 标准 MCP** 供工程师 CI 与任意 AI 大模型调用。从网络用途、IPC-2221 载流公式和嘉立创工艺边界反推出“应有规则”，再用 2D 几何避障与 **DRC 增量签名比对（自动回滚）** 在安全范围内原地修复。

---

## 快速开始（Quick Start）

> 适用客户端：嘉立创 EDA 专业版（`lceda-pro`）或国际版（`easyeda-pro`）`v4.1.70+`（已在 `v4.1.128` 实测），Node.js `>= 22`。

```bash
git clone https://github.com/xdd77/LC_Brain.git
cd LC_Brain
npm install
npm run build
npm test
```

立即可用的命令行能力（Milestone 2 深度体检已就绪）：

```bash
# 1. 对当前打开的嘉立创 EDA PCB 一键执行全量深度体检（只读无损，输出 Markdown 报告）
node dist/cli.js check --profile jlc-4layer-std-1oz --power +5V=2.0,VBAT=3.0 --out audit_report.md

# 2. 离线体检已导出的 BoardSnapshot JSON（无需开启 EDA）
node dist/cli.js check --snapshot board.json --profile jlc-2layer-free-1oz

# 3. 查看内置嘉立创工艺档位与高速接口规则库
node dist/cli.js rules list

# 4. 按 IPC-2221 计算安全线宽（例：2A 电流、1oz 铜厚、10°C 温升、外层走线）
node dist/cli.js rules calc --current 2 --copper 1 --temp-rise 10 --layer external

# 5. 探测本机嘉立创 EDA CLI 安装路径与实时桥接状态
node dist/cli.js doctor
```

---

## 核心设计（一核双端架构）

```text
LC-Brain/
├── knowledge/                  # 嘉立创 2/4/6 层工艺边界与接口规范 (JSON)
├── src/core/                   # 零 Node 依赖纯 TS 算法内核（同时服务 .eext 扩展与 CLI/MCP）
│   ├── knowledge/              #   内置 Rule-as-Code 工艺与接口知识库
│   ├── geometry/               #   2D 计算几何基元（圆弧精确弧长、夹角、包围盒边距）
│   ├── analyzers/              #   4 大深度分析器：电源/过孔瓶颈、Stub/锐角拓扑、差分等长、丝印/DRC
│   ├── audit-engine.ts         #   统一体检编排器
│   └── report-formatter.ts     #   Markdown 对比体检报告生成器
├── src/rules/                  # IPC-2221 载流公式、网络与差分对语义识别
├── src/analyzers/              # DRC 签名差量引擎（抗 globalIndex 漂移）
├── src/bridge/                 # 嘉立创 EDA CLI 驱动层（单次 invoke 全量抓板 + 警告头清洗）
├── src/fixers/                 # [Milestone 3] 三档事务修复：规则写回 / 2D 避障 / DRC 自动回滚
├── extension/                  # [Milestone 4] 嘉立创 .eext 扩展插件（SYS_IFrame 面板 + 画布飞屏高亮）
├── src/interfaces/             # [Milestone 5] 标准 MCP Server（供多厂商大模型无差别接入）
└── skill/SKILL.md              # AI Agent 操作 SOP：开卷查规则 + 严格修改红线
```

### 四大深度检测 + 三档分级修复策略

- **四大深度检测**：① 电源网络（含内外层不同铜厚）载流瓶颈与过孔工艺分析；② 悬空线头（Stub）与 `<75°` 锐角酸蚀陷阱拓扑检测；③ 差分对自动识别、正负线长/Skew 差量、线宽跳变与规则缺失检查；④ 丝印文字碰撞焊盘几何测距与官方 DRC 聚合金。
- **三档分级修复（安全第一，零破坏）**：
  1. **只写规则（最安全）**：自动建立电源网络类、差分对并写入推荐线宽与间距规则，不触碰已有图形。
  2. **原地安全微调（2D 几何避障 + 事务回滚）**：对可安全加粗的电源走线和压焊盘丝印做邻域净空检查；写入前保存快照，修改后立刻调用 `pcb_Drc.checkDetailed()` 做签名差量比对，**只要新增任何违例立刻自动回滚**。
  3. **精准人工清单（高风险不乱动）**：对密集区、差分等长、跨分割或阻抗建议，仅输出对象 `primitiveId`、坐标（`mil`）及解析公式参考值。

---

## 测试与验收样例规划（3 组梯度样例）

详见 [目标验收表](./ACCEPTANCE.md) 与 [参赛立项书](./docs/PROPOSAL.md)：

1. **样例 1（基础闭环）**：电源走线瓶颈 + 悬空线头 + 丝印压焊盘工程 → 自动检出、写规则并安全修复，二次 DRC 无新增错误。
2. **样例 2（差分与规则缺失）**：含多组 USB 差分对且规则全为 `"default"` 的真实扩展坞工程 → 自动识别差分对、核算正负线长 Skew、补齐网络类与工艺提示。
3. **样例 3（异常与回滚边界）**：客户端未打开/焦点非 PCB 的明确报错退出，以及密集区改线冲突触发自动回滚保护。

---

## 路线图

- **Milestone 1（已完成）**：项目脚手架、嘉立创工艺知识库、IPC-2221 计算器、网络/差分分类器、DRC 签名差量引擎与 CLI 探测。
- **Milestone 2（已完成）**：零 Node 依赖纯 TS 内核（`src/core/**`）、2D 计算几何、4 大深度分析引擎、单次 `invoke` 全量抓板与 `lc-brain check` 报告输出。
- **Milestone 3（2026-12 下旬 ~ 01 上旬）**：`fix` 2D 避障修复 + 事务自动回滚闭环，落地 3 组可复现测试样例。
- **Milestone 4（2027-01 中旬）**：打包嘉立创 `.eext` 可视化扩展插件（顶部菜单 + 悬浮面板 + 点击画布高亮飞屏）。
- **Milestone 5（2027-01 下旬 ~ 02-12）**：封装标准 MCP Server、完成多厂商大模型实测记录、社区试用反馈迭代与演示视频提交。

## 开源协议

本项目基于 [MIT License](./LICENSE) 开源；参与贡献请阅读 [CONTRIBUTING.md](./CONTRIBUTING.md)。
