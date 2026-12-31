# LC-Brain 目标验收表

> 对应《[LC-Brain 参赛立项书](./docs/PROPOSAL.md)》，用于逐项对照研发进度与最终 AI/专家核验（核心目标总权重 100%，验收门槛 ≥ 80%）。

| 编号 | 核心目标 | 权重 | 验证命令 / 方法 | 预期可核验结果 | 当前状态 |
| :--- | :--- | :---: | :--- | :--- | :--- |
| **T1** | **零 Node 纯 TS 内核与 PCB/原理图双阶段提取** | 20% | `npm run typecheck` + `npm test` + `lc-brain check / check-sch` | `src/core/**`、`extension/src/**` 零 `node:*` 依赖；单次 `invoke` 与插件进程内均完整提取导线/圆弧/过孔/焊盘/丝印/器件/引脚/板框/层叠/规则/DRC 及原理图网表 | 🟢 已完成并有测试覆盖 |
| **T2** | **知识库、DFM 深化与原理图/布局语义大脑** | 20% | `npm test` + `lc-brain check --out report.html` + `check-sch` | 覆盖 2/4/6 层工艺、IPC-2221 线宽与过孔并联载流、阻焊桥连锡、盘中孔（豁免大热焊盘）、微孔厚径比、Stub/锐角、差分阻抗、板边铜距、去耦距离、晶振跨线、ESD 顺序、原理图 7 项防呆与 HTML5 报告 | 🟢 已完成（51/51 单元测试全过） |
| **T3** | **三档安全修复、主动布局整理与 DRC 事务自动回滚** | 25% | 对样例 1/2/3/4 运行 `fix` & `npm test` | 覆盖规则写回（`rules`）、2D 几何避障微调（`safe`）、未布线去耦电容贴靠吸附与倒置丝印扶正（`layout`，自动保护已布线电容），触发新 DRC 违例时精确回滚并支持一键撤销 | 🟢 已完成（含 DRC 冲突回滚与已布线电容保护测试） |
| **T4** | **嘉立创 `.eext` 可视化插件与 5 组梯度样例** | 20% | `npm run build:ext` → 导入 `build/dist/lc-brain_v0.9.0.eext` + 跑通 `examples/` | 100% 本地零 Key；PCB/原理图双菜单弹出毛玻璃工作台，含动画评分环/加分徽章、严重度占比条、可缩放/拖拽/图层开关 2D SVG 雷达、2D 原理图拓扑故障图、沙盒修板演练、双击冲突高亮与零联网复制 AI 提示词 | 🟢 已完成打包、ZIP 契约、V4.1.128 沙盒回归与浏览器 E2E 验收 |
| **T5** | **标准 MCP Server（7 工具）、Skill 与多模型基准** | 15% | `npm test` + `npm run benchmark:mock` + 跨厂商实测归档 | 暴露 7 个标准 MCP 工具（含 `lc_brain_audit_schematic`）与 `SKILL.md`；强制 `confirmApply: true`；提供多厂商自动化基准脚本与 CI | 🟡 MCP Server、CI 与 `--mock` 自检已完成（4/4）；云端厂商实测待配置 API Key 补齐 |

---

## 一键验证命令（当前版本 `v0.9.0`）

```bash
npm run typecheck
npm run build:all
npm test
npm run benchmark:mock
node dist/cli.js rules impedance --width 10 --spacing 6 --profile jlc-4layer-std-1oz --target 90
node dist/cli.js check --snapshot examples/case1-power-silkscreen/board.snapshot.json --power +5V=2.0
node dist/cli.js fix --snapshot examples/case1-power-silkscreen/board.snapshot.json --power +5V=2.0
node dist/cli.js fix --snapshot examples/case2-usb-hub-diffpair/board.snapshot.json --level rules
node dist/cli.js fix --snapshot examples/case3-dense-conflict-rollback/board.snapshot.json --power +5V=2.0
node dist/cli.js fix --snapshot examples/case4-mcu-layout-brain/board.snapshot.json --level layout
node dist/cli.js check-sch --snapshot examples/case5-schematic-circuit-audit/schematic.snapshot.json
```
