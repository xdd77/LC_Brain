# LC-Brain

> `#嘉立创EDA AI生态热身赛` ｜ 面向嘉立创 EDA 专业版的 **规则推导 + 事务式安全修复** 工具（CLI + MCP + Skill）

**痛点**：在真实 PCB 工程（包括 AI 生成的板子）里，网络规则常常全留在 `"default"`。结果就是自带 DRC 全绿，但 `+5V` 电源线过细发烫、USB 差分对缺少规则、丝印压焊盘照样流向打样；而脚本直接改线又很容易撞上邻近焊盘引发新短路。

**解法**：**LC-Brain** 先从网络用途、IPC-2221 载流公式和嘉立创工艺边界反推出“每条网络应该用什么规则”，再用几何避障与 **DRC 增量签名比对（自动回滚）** 在安全范围内原地修复并复核，同时通过 CLI 和标准 MCP 接口开放给任意大模型调用。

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

立即可用的命令行能力（v0.1.0 基础底座已实现）：

```bash
# 1. 查看内置嘉立创工艺档位与高速接口规则库
node dist/cli.js rules list

# 2. 按 IPC-2221 计算安全线宽（例：2A 电流、1oz 铜厚、10°C 温升、外层走线）
node dist/cli.js rules calc --current 2 --copper 1 --temp-rise 10 --layer external

# 3. 探测本机嘉立创 EDA CLI 安装路径与实时桥接状态（需先打开桌面端）
node dist/cli.js doctor
```

---

## 核心设计（5 层架构）

```text
LC-Brain/
├── knowledge/              # 1. Rule-as-Code：嘉立创 2/4/6 层工艺边界与接口规范 (JSON)
├── src/rules/              # 2. 规则引擎：IPC-2221 载流计算、网络语义分类、差分对识别
├── src/analyzers/          # 3. 深度检测与 DRC 签名差量引擎（抗 globalIndex 漂移）
├── src/bridge/             # 4. 嘉立创 EDA CLI 驱动层（清洗警告头、合并 invoke、会话管理）
├── src/fixers/             # 5. [规划中] 三档事务修复：规则写回 / 原地微创 / DRC 回滚护栏
├── src/interfaces/         #    [规划中] 标准 MCP Server（供多模型无差别接入）
└── skill/SKILL.md          #    AI Agent 操作 SOP：开卷查规则 + 严格修改红线
```

### 三档分级修复策略（安全第一，零破坏）

1. **只写规则（最安全）**：自动建立电源网络类、差分对并写入推荐线宽与间距规则，不触碰已有图形。
2. **原地安全微调（带几何避障 + 事务回滚）**：对可安全加粗的电源走线和压焊盘丝印做邻域净空检查；写入前保存快照，修改后立刻调用 `pcb_Drc.checkDetailed()` 做签名差量比对，**只要新增任何违例立刻自动回滚**。
3. **精准人工清单（高风险不乱动）**：对密集区、差分等长、跨分割或阻抗建议，仅输出对象 `primitiveId`、坐标（`mil`）及解析公式参考值。

---

## 测试与验收样例规划（3 组梯度样例）

详见 [目标验收表](./ACCEPTANCE.md) 与 [参赛立项书](./docs/PROPOSAL.md)：

1. **样例 1（基础闭环）**：电源走线过细 + 丝印压焊盘工程 → 自动检出、写规则并安全修复，二次 DRC 无新增错误。
2. **样例 2（差分与规则缺失）**：含多组 USB 差分对且规则全为 `"default"` 的真实扩展坞工程 → 自动识别差分对、补齐网络类与工艺提示。
3. **样例 3（异常与回滚边界）**：客户端未打开/焦点非 PCB 的明确报错退出，以及密集区改线冲突触发自动回滚保护。

---

## 路线图

- **Milestone 1（已完成底座）**：项目脚手架、嘉立创工艺知识库、IPC-2221 计算器、网络/差分分类器、DRC 签名差量引擎、`lceda-pro` CLI 探测与单元测试。
- **Milestone 2（2026-12 下旬）**：全量抓板提取器、`check` 检测命令与 3 组 `.eprj3` 样例工程落地。
- **Milestone 3（2027-01 上旬）**：`fix` 三档修复 + 事务自动回滚闭环、标准 MCP Server 与对比报告生成。
- **Milestone 4（2027-01 下旬 ~ 02-12）**：多厂商大模型 MCP 实测记录、社区试用反馈迭代、演示视频与最终提交。

## 开源协议

本项目基于 [MIT License](./LICENSE) 开源；参与贡献请阅读 [CONTRIBUTING.md](./CONTRIBUTING.md)。
