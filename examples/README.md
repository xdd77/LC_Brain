# LC-Brain 可复现测试样例集（5 组梯度样例）

本目录提供 **5 组标准工程测试样例**（覆盖基础电源/丝印、多差分规则、密集避障拦截、主动布局整理与电路大脑、原理图前级防呆），全部支持离线一键复现，也可直接点击工作台右上角沙盒按钮体验。

---

## 样例 1：基础闭环（电源载流瓶颈 + 丝印压焊盘 + 过孔/Stub）

- **数据文件**：[case1-power-silkscreen/board.snapshot.json](./case1-power-silkscreen/board.snapshot.json)
- **运行命令**：
  ```bash
  node dist/cli.js check --snapshot examples/case1-power-silkscreen/board.snapshot.json --profile jlc-2layer-free-1oz --power +5V=2.0
  node dist/cli.js fix --snapshot examples/case1-power-silkscreen/board.snapshot.json --profile jlc-2layer-free-1oz --power +5V=2.0
  ```
- **预期输出**：检出电源瓶颈、`VIA-DRILL`/`VIA-RING`、`SILK-PAD`、`TOPO-STUB` 与 `"default"` 规则盲区；`fix` 计划创建 `LC_BRAIN_POWER`、将 `c1_pwr_neck` 安全加粗 `8 → 31 mil`、将丝印 `U1` 经 8 方向避障移至安全位置。

---

## 样例 2：进阶场景（多组 USB 差分对 + 默认规则盲区 + 解析阻抗）

- **数据文件**：[case2-usb-hub-diffpair/board.snapshot.json](./case2-usb-hub-diffpair/board.snapshot.json)
- **运行命令**：
  ```bash
  node dist/cli.js check --snapshot examples/case2-usb-hub-diffpair/board.snapshot.json --profile jlc-4layer-std-1oz
  node dist/cli.js fix --snapshot examples/case2-usb-hub-diffpair/board.snapshot.json --level rules
  ```
- **预期输出**：输出差分对长度、Skew、实测耦合间距与解析差分阻抗估算表；`fix --level rules` 仅做一档规则写回（注册 `DP1` + 建立 `LC_BRAIN_POWER`），零图形扰动。

---

## 样例 3：异常与安全边界（几何预检拦截 + 锁定保护 + 事务回滚）

- **数据文件**：[case3-dense-conflict-rollback/board.snapshot.json](./case3-dense-conflict-rollback/board.snapshot.json)
- **运行命令**：
  ```bash
  node dist/cli.js fix --snapshot examples/case3-dense-conflict-rollback/board.snapshot.json --profile jlc-2layer-free-1oz --power +5V=2.0
  ```
- **预期输出**：2D 几何预检精准拦截 `c3_congested_line` 并指出限制障碍物 `c3_neighbor_pad (pad)`，跳过锁定线 `c3_locked_line`，仅对开放通道 `c3_open_line` 规划安全加粗。

---

## 样例 4：芯片布局与电路语义大脑 + 主动布局整理（`--level layout`）

- **数据文件**：[case4-mcu-layout-brain/board.snapshot.json](./case4-mcu-layout-brain/board.snapshot.json)
- **运行命令**：
  ```bash
  node dist/cli.js check --snapshot examples/case4-mcu-layout-brain/board.snapshot.json
  node dist/cli.js fix --snapshot examples/case4-mcu-layout-brain/board.snapshot.json --level layout
  ```
- **预期输出**：
  - `check` 检出 `LAYOUT-DECAP`（`C1` 远离 `U1` 电源脚）、`LAYOUT-XTAL-CROSS`（`+5V` 穿越晶振 `Y1`）、`LAYOUT-ESD`（防护顺序反置）、`CKT-I2C-PULLUP`、`CKT-LED-RES`、`CKT-TYPEC-CC`（仅报悬空的 `CC2`）以及功能模块聚类；
  - `fix --level layout` 自动规划将**未布线**去耦电容 `C1` 贴靠吸附至 `U1` 电源脚旁（`FIX-DECAP-1`），并将倒置 `180°` 的丝印 `R1` 扶正为 `0°`（`FIX-SILK-NORM-1`）；工作台点击应用后立即提升健康评分 `+15` 分！

---

## 样例 5：原理图前级防呆深度审查（`check-sch`）

- **数据文件**：[case5-schematic-circuit-audit/schematic.snapshot.json](./case5-schematic-circuit-audit/schematic.snapshot.json)
- **运行命令**：
  ```bash
  node dist/cli.js check-sch --snapshot examples/case5-schematic-circuit-audit/schematic.snapshot.json
  ```
- **预期输出**：一次性检出 7 类经典原理图电路防呆错误：`SCH-TYPEC-CC-SHORT`（`CC1/CC2` 短接共电阻）、`SCH-LDO-CAP`（`AMS1117-3.3` 缺输出滤波电容）、`SCH-UART-CROSS`（`CH340C` 与 `STM32` `TX↔TX` 未交叉）、`SCH-DANGLING-NET`（`UART1_RX_TYPO` 单端拼写笔误）、`SCH-I2C-PULLUP`、`SCH-XTAL-CAP`、`SCH-LED-RES`。
