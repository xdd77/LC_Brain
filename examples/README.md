# LC-Brain 可复现测试样例集（3 组梯度样例）

本目录提供参赛验收规定的 **3 组标准工程测试样例**（涵盖正常基础、差分与规则缺失进阶、异常与安全回滚边界），支持离线直接复现，也可配合实机嘉立创 EDA 专业版验证。

---

## 样例 1：基础闭环（电源载流瓶颈 + 丝印压焊盘 + 过孔/Stub）

- **数据文件**：[case1-power-silkscreen/board.snapshot.json](./case1-power-silkscreen/board.snapshot.json)
- **预设问题**：`+5V` 局部走线仅 `8 mil`（按 `2A/1oz/10°C` 需 `30.76 mil`）、过孔 `c1_via_small` 孔径/焊环不达标、`U1` 丝印压在焊盘上、`CC1` 存在悬空线头。
- **运行命令**：
  ```bash
  node dist/cli.js check --snapshot examples/case1-power-silkscreen/board.snapshot.json --profile jlc-2layer-free-1oz --power +5V=2.0
  node dist/cli.js fix --snapshot examples/case1-power-silkscreen/board.snapshot.json --profile jlc-2layer-free-1oz --power +5V=2.0
  ```
- **预期输出**：
  - `check` 检出电源瓶颈、`VIA-DRILL`/`VIA-RING`、`SILK-PAD`、`TOPO-STUB` 与 `"default"` 规则盲区；
  - `fix` 计划创建 `LC_BRAIN_POWER` 网络类、将 `c1_pwr_neck` 安全加粗 `8 → 31 mil`、将丝印 `U1` 经 8 方向避障移至安全位置。

---

## 样例 2：进阶场景（多组 USB 差分对 + 默认规则盲区）

- **数据文件**：[case2-usb-hub-diffpair/board.snapshot.json](./case2-usb-hub-diffpair/board.snapshot.json)
- **预设问题**：`DP1/DM1` 未在 EDA 注册差分对、`DP2/DM2` 存在 `90 mil` 等长 Skew（超 `50 mil` 阈值）及 `8/10 mil` 线宽跳变、所有规则均停留在 `"default"`。
- **运行命令**：
  ```bash
  node dist/cli.js check --snapshot examples/case2-usb-hub-diffpair/board.snapshot.json --profile jlc-4layer-std-1oz
  node dist/cli.js fix --snapshot examples/case2-usb-hub-diffpair/board.snapshot.json --level rules
  ```
- **预期输出**：
  - `check` 输出完整差分对长度、Skew、实测耦合间距与解析差分阻抗估算表，精准识别未注册 `DP1`、`DP2` Skew 与线宽跳变；
  - `fix --level rules` 仅做一档规则写回（注册 `DP1` 差分对 + 建立 `LC_BRAIN_POWER`），零图形扰动。

---

## 样例 3：异常与安全边界（几何预检拦截 + 锁定保护 + 事务回滚）

- **数据文件**：[case3-dense-conflict-rollback/board.snapshot.json](./case3-dense-conflict-rollback/board.snapshot.json)
- **预设场景**：
  - **场景 3A（客户端异常）**：关闭嘉立创 EDA 或切到原理图标签页时执行 `node dist/cli.js check` 或 `fix --apply`，明确返回中文错误提示而非崩溃；
  - **场景 3B（几何避障拦截 & 锁定保护）**：`c3_congested_line`（`+5V`, `8 mil`）紧邻异网络焊盘 `c3_neighbor_pad`（边到中心距仅 `9 mil`，扣除 `5 mil` 安全间距最大允许宽仅 `8 mil`），`c3_locked_line` 已锁定。
- **运行命令**：
  ```bash
  node dist/cli.js fix --snapshot examples/case3-dense-conflict-rollback/board.snapshot.json --profile jlc-2layer-free-1oz --power +5V=2.0
  ```
- **预期输出**：
  - 2D 几何预检精准拦截 `c3_congested_line` 并指出限制障碍物 `c3_neighbor_pad (pad)`，同时跳过锁定线 `c3_locked_line`，仅对开放通道的 `c3_open_line` 规划安全加粗（并由单元测试验证若实机触发新增 DRC 将自动回滚至 `8 mil`）。
