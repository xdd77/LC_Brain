# LC-Brain 目标验收表

> 对应《[LC-Brain 参赛立项书](./docs/PROPOSAL.md)》，用于逐项对照研发进度与最终 AI/专家核验（核心目标总权重 100%，验收门槛 ≥ 80%）。

| 编号 | 核心目标 | 权重 | 验证命令 / 方法 | 预期可核验结果 | 当前状态 |
| :--- | :--- | :---: | :--- | :--- | :--- |
| **T1** | **零 Node 纯 TS 内核与全量抓板提取** | 20% | `npm run build` + `npm test` + `lc-brain check` | `src/core/**` 零 `node:*` 依赖，单次 `invoke` 完整提取导线/圆弧/过孔/焊盘/丝印/层叠/规则/差分对/DRC | 🟢 已完成（核心抓取、降噪与异常捕获就绪） |
| **T2** | **知识库与 4 大深度硬件分析引擎** | 20% | `npm test` + `lc-brain check --out report.md` | 覆盖 2/4/6 层工艺、IPC-2221 载流瓶颈、Stub/锐角拓扑、差分长度/Skew、丝印碰撞与默认规则检测 | 🟢 已完成并有完整单元测试覆盖 |
| **T3** | **2D 几何避障修复与 DRC 事务自动回滚** | 25% | 对样例 1 与样例 3 运行 `fix` & `npm test` | 2D 净空预检与 8 方向丝印避障准确拦截/修改，触发新 DRC 违例时精确回滚至原值并回读校验 | 🟢 核心算法、实机脚本与回滚单测已完成（待后续实机全图演示） |
| **T4** | **嘉立创 `.eext` 可视化插件与 3 组样例** | 20% | 扩展管理器导入 `.eext` + 跑通 `examples/` 3 组样例 | 顶部菜单弹出非模态面板，点击列表高亮飞屏，3 组样例按 README 可复现 | 🟡 3 组可运行样例已落地；`.eext` 插件打包推进中 |
| **T5** | **标准 MCP Server、配套 Skill 与多模型实测** | 15% | 同一版本 + 同一测试样例跨厂商模型实测 | 暴露标准 MCP 工具与 `SKILL.md`；至少完成多厂商实测记录并附运行证据 | 🟡 `SKILL.md` 初版已就绪；MCP Server 与多模型跑测待完成 |

---

## 已验证的基础检查（当前 Milestone 3）

```bash
npm run typecheck
npm run build
npm test
node dist/cli.js rules list
node dist/cli.js rules calc --current 2 --copper 1 --temp-rise 10 --layer external
node dist/cli.js doctor
node dist/cli.js check --snapshot examples/case1-power-silkscreen/board.snapshot.json --power +5V=2.0
node dist/cli.js fix --snapshot examples/case1-power-silkscreen/board.snapshot.json --power +5V=2.0
node dist/cli.js fix --snapshot examples/case2-usb-hub-diffpair/board.snapshot.json --level rules
node dist/cli.js fix --snapshot examples/case3-dense-conflict-rollback/board.snapshot.json --power +5V=2.0
```
