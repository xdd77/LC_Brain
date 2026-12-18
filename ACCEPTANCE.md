# LC-Brain 目标验收表

> 对应《[LC-Brain 参赛立项书](./docs/PROPOSAL.md)》，用于逐项对照研发进度与最终 AI/专家核验（核心目标总权重 100%，验收门槛 ≥ 80%）。

| 编号 | 核心目标 | 权重 | 验证命令 / 方法 | 预期可核验结果 | 当前状态 |
| :--- | :--- | :---: | :--- | :--- | :--- |
| **T1** | **嘉立创 EDA CLI 稳定桥接与板卡要素提取** | 20% | `node dist/cli.js doctor` & 后续 `check` 提取快照 | 正确识别 `lceda-pro`/`easyeda-pro`，清洗 `[WARNING]` 前导日志并提取导线、焊盘、丝印、规则与差分对 JSON | 🟡 `doctor` 与 JSON 清洗已完成；全量提取器待合并 |
| **T2** | **Rule-as-Code 知识库与网络语义/差分推导** | 20% | `npm test` + `rules list` + `rules calc` | 覆盖嘉立创 2/4/6 层工艺档位、IPC-2221 精确载流线宽计算、电源与差分对命名自动识别 | 🟢 已完成并有单元测试覆盖 |
| **T3** | **安全原地修复与 DRC 事务自动回滚闭环** | 25% | 对样例 1 与样例 3 运行 `fix` | 可安全修复项改后 `get()` 回读匹配且 `diffDrcViolations` 零新增错误；冲突项自动回滚至原值 | 🟡 DRC 签名差量引擎与 API 验证已完成；修复执行器待接入 |
| **T4** | **差异化检出报告与 3 组可复现测试样例** | 20% | 按 README 跑通 3 组样例工程 | 输出修复前后 Markdown/JSON 对比报告（含对象 ID 与 `mil` 坐标）；正常/异常边界全覆盖 | ⚪ 待 Milestone 2–3 落地 |
| **T5** | **标准 MCP Server、配套 Skill 与多模型实测** | 15% | 同一版本 + 同一测试样例跨厂商模型实测 | 暴露标准 MCP 工具与 `SKILL.md`；至少完成多厂商实测记录并附运行证据 | 🟡 `SKILL.md` 初版已就绪；MCP Server 与多模型跑测待完成 |

---

## 已验证的基础检查（当前版本 `v0.1.0`）

```bash
npm run typecheck
npm run build
npm test
node dist/cli.js rules list
node dist/cli.js rules calc --current 2 --copper 1 --temp-rise 10 --layer external
node dist/cli.js doctor
```
