# 贡献指南（Contributing to LC-Brain）

感谢关注并参与 **LC-Brain** 开源建设！为了让项目保持可靠、可测试、可复现，请遵循以下工程约定。

## 1. 开发环境要求

- Node.js >= 22（本项目在 Node v26 + ESM 下开发验证）
- 嘉立创 EDA 专业版（`lceda-pro`）或国际版（`easyeda-pro`）v4.1.70+（已实测 v4.1.128）

## 2. 本地验证流程

提交 PR 前请确保以下命令全部通过：

```bash
npm install
npm run typecheck
npm run build
npm test
```

## 3. 代码与提交规范

- **风格与设计记忆锚点**：修改 UI、动效、核心架构或从上下文压缩恢复前，请先阅读 [docs/DESIGN_MEMORY.md](./docs/DESIGN_MEMORY.md) 对齐既定风格、明确否决项与嘉立创实机契约，并在重大变更后同步更新该文档。
- **TypeScript 严格模式**：`tsconfig.json` 开启 `strict: true`，禁止新增未校验的 `any` 逃生舱。
- **确定性核心与规则隔离**：硬件工艺标准统一放在 `knowledge/jlc-process.json`，避免在业务逻辑中散落魔法数字。
- **Conventional Commits**：提交信息请使用标准前缀：
  - `feat:` 新增功能（如 `feat(rules): add 6-layer stackup profile`）
  - `fix:` 修复缺陷（如 `fix(bridge): strip warning preamble before JSON parse`）
  - `docs:` 文档与立项/验收表更新
  - `test:` 测试用例与样例工程
  - `chore:` 构建、依赖与脚手架维护

## 4. 安全与合规红线

- **禁止硬编码敏感信息**：严禁在代码、测试或文档中提交 API Key、Token 或私人工程路径。
- **无损修改原则**：任何面向 PCB 画布的写操作必须支持修改前快照与二次 DRC 签名对比回滚；对高速阻抗估算结果必须明确标注为解析公式参考，不得冒充全波电磁仿真。
- **免责声明**：本工具生成的规则配置、自动修改及建议仅供工程辅助参考，投板生产前请务必由硬件工程师结合嘉立创最终下单审核页面进行人工复核。
