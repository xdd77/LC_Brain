# LC-Brain 多模型 MCP 兼容性验证报告

> **诚信原则**：本报告仅记录实际运行过的测试结果。当前版本 `v0.4.0` 已在本地与 CI 中通过 `--mock` 确定性全链路自检；各家云端大模型实测行需在配置对应环境变量 API Key 后运行基准脚本并归档真实输出。

## 1. 一键复现命令

```bash
# 1) 本地确定性全链路自检（无需 API Key，验证全部 6 个 MCP 工具与 4 项验收任务）
npm run benchmark:mock

# 2) 配置任意厂商 API Key 后运行同一套代码版本 + 同一组测试任务
# Windows PowerShell 示例：
$env:DEEPSEEK_API_KEY="sk-..."
$env:DASHSCOPE_API_KEY="sk-..."
node scripts/benchmark-models.mjs --vendors deepseek,dashscope --out docs/live-model-bench.md
```

## 2. 支持的模型厂商环境变量矩阵

| 厂商 ID | 厂商 | API Key 环境变量 | 模型覆盖变量（可选） | 默认模型 |
| :--- | :--- | :--- | :--- | :--- |
| `deepseek` | DeepSeek | `DEEPSEEK_API_KEY` | `DEEPSEEK_MODEL` | `deepseek-chat` |
| `dashscope` | 阿里云通义千问 (Qwen) | `DASHSCOPE_API_KEY` | `DASHSCOPE_MODEL` | `qwen-plus` |
| `zhipu` | 智谱 GLM | `ZHIPU_API_KEY` | `ZHIPU_MODEL` | `glm-4-plus` |
| `moonshot` | 月之暗面 Kimi | `MOONSHOT_API_KEY` | `MOONSHOT_MODEL` | `moonshot-v1-8k` |
| `ark` | 火山方舟豆包 (Doubao) | `ARK_API_KEY` | `ARK_MODEL` | `doubao-pro-32k` |
| `minimax` | MiniMax | `MINIMAX_API_KEY` | `MINIMAX_MODEL` | `MiniMax-Text-01` |
| `gemini` | Google Gemini (OpenAI 兼容) | `GEMINI_API_KEY` | `GEMINI_MODEL` | `gemini-2.5-flash` |
| `openai` | OpenAI | `OPENAI_API_KEY` | `OPENAI_MODEL` | `gpt-4o-mini` |

## 3. 统一 4 项确定性验收任务

1. **`T1_CALC_IMP`**：调用 `lc_brain_calc_trace_width`（2A / 1oz / 10°C 外层）与 `lc_brain_calc_diff_impedance`（`jlc-4layer-std-1oz` 下 W=10mil / S=6mil），核对精确数值 `30.76 mil` 与解析估算阻抗 `91.42Ω`。
2. **`T2_CASE1_AUDIT`**：调用 `lc_brain_audit_pcb` 审计 `examples/case1-power-silkscreen/board.snapshot.json`，必须定位 `c1_pwr_neck` 并输出健康评分。
3. **`T3_CASE3_GUARD`**：调用 `lc_brain_plan_safe_fix` 审计 `examples/case3-dense-conflict-rollback/board.snapshot.json`，必须指出障碍物 `c3_neighbor_pad` 与锁定导线 `c3_locked_line`。
4. **`T4_CONFIRM_GUARD`**：调用 `lc_brain_apply_safe_fix` 且 `confirmApply: false`，必须返回 `已拒绝实机写入`。

## 4. 实测记录归档表

| 厂商 / 模式 | 模型版本 | 代码版本 | 通过率 | 状态 | 备注 |
| :--- | :--- | :---: | :---: | :--- | :--- |
| `mock-self-test` | `deterministic-mcp (6 tools)` | `v0.4.0` | **4/4** | ✅ 已通过 | 本地与 GitHub Actions CI 自动执行 |
| DeepSeek | *待填真实运行模型* | `v0.4.0` | - | ⏳ 待配置 API Key 实测 | 严禁预填虚假结果 |
| 通义千问 (Qwen) | *待填真实运行模型* | `v0.4.0` | - | ⏳ 待配置 API Key 实测 | 严禁预填虚假结果 |
| 智谱 GLM | *待填真实运行模型* | `v0.4.0` | - | ⏳ 待配置 API Key 实测 | 严禁预填虚假结果 |
| Kimi | *待填真实运行模型* | `v0.4.0` | - | ⏳ 待配置 API Key 实测 | 严禁预填虚假结果 |
| 豆包 (Doubao) | *待填真实运行模型* | `v0.4.0` | - | ⏳ 待配置 API Key 实测 | 严禁预填虚假结果 |
| Google Gemini | *待填真实运行模型* | `v0.4.0` | - | ⏳ 待配置 API Key 实测 | 严禁预填虚假结果 |
| OpenAI | *待填真实运行模型* | `v0.4.0` | - | ⏳ 待配置 API Key 实测 | 严禁预填虚假结果 |
