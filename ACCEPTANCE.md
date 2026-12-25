# LC-Brain 目标验收表

> 对应《[LC-Brain 参赛立项书](./docs/PROPOSAL.md)》，用于逐项对照研发进度与最终 AI/专家核验（核心目标总权重 100%，验收门槛 ≥ 80%）。

| 编号 | 核心目标 | 权重 | 验证命令 / 方法 | 预期可核验结果 | 当前状态 |
| :--- | :--- | :---: | :--- | :--- | :--- |
| **T1** | **零 Node 纯 TS 内核与全量抓板提取** | 20% | `npm run typecheck` + `npm test` + `lc-brain check` | `src/core/**` 零 `node:*` 依赖，单次 `invoke` 与插件进程内均完整提取导线/圆弧/过孔/焊盘/丝印/层叠/规则/差分对/DRC | 🟢 已完成并有测试覆盖 |
| **T2** | **知识库与深度硬件分析引擎** | 20% | `npm test` + `lc-brain check --out report.html` | 覆盖 2/4/6 层工艺、IPC-2221 线宽与过孔并联载流瓶颈、Stub/锐角拓扑、差分长度/Skew/解析阻抗估算、板边铜距、丝印碰撞、健康评分与 HTML5 报告 | 🟢 已完成并有完整单元测试覆盖 |
| **T3** | **2D 几何避障修复与 DRC 事务自动回滚** | 25% | 对样例 1/2/3 运行 `fix` & `npm test` | 含圆弧折线与板边净空在内的 2D 预检与 8 方向丝印避障准确拦截/修改，触发新 DRC 违例时精确回滚并支持一键批量撤销 | 🟢 已完成（含强制 DRC 冲突回滚与批量撤销测试） |
| **T4** | **嘉立创 `.eext` 可视化插件与 3 组样例** | 20% | `npm run build:ext` → 导入 `build/dist/lc-brain_v0.4.1.eext` + 跑通 `examples/` | 顶部菜单弹出非模态工作台，含健康评分、样例 1/2/3 与快照导入、忽略/恢复、阻抗估算器、双对象冲突高亮飞屏、勾选修复与撤销 | 🟢 已完成打包、ZIP 契约、沙盒回归与浏览器 UI 验证（待实机录制演示视频） |
| **T5** | **标准 MCP Server、配套 Skill 与多模型实测** | 15% | `npm test` + `npm run benchmark:mock` + 跨厂商实测归档 | 暴露 6 个标准 MCP 工具与 `SKILL.md`；强制 `confirmApply: true`；提供多厂商自动化基准脚本与 CI | 🟡 MCP Server、CI 与 `--mock` 自检已完成；云端厂商实测待配置 API Key 补齐 |

---

## 一键验证命令（当前版本 `v0.4.1`）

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
```
