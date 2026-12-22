import type {
  InterfaceSpec,
  JlcKnowledgeBase,
  ProcessProfile,
  StackupSpec,
} from "../../types/pcb.js";

export type { InterfaceSpec, JlcKnowledgeBase, ProcessProfile, StackupSpec };

/**
 * Pure TypeScript Rule-as-Code knowledge base (zero Node dependencies)
 * so both the JLCEDA `.eext` extension and CLI/MCP share identical process rules.
 * Kept in lockstep with `knowledge/jlc-process.json`.
 */
export const DEFAULT_JLC_KNOWLEDGE_BASE: JlcKnowledgeBase = {
  version: "1.0.0",
  unit: "mil",
  profiles: [
    {
      id: "jlc-2layer-free-1oz",
      name: "嘉立创双层板免费/标准工艺（1oz 铜厚）",
      layers: 2,
      copperOz: 1.0,
      innerCopperOz: 0,
      minTraceWidthMil: 5.0,
      freeMinTraceWidthMil: 5.0,
      minClearanceMil: 5.0,
      minViaDrillMil: 12.0,
      minViaDiameterMil: 20.0,
      minSilkWidthMil: 6.0,
      minSilkHeightMil: 32.0,
      silkToPadClearanceMil: 6.0,
      minBoardEdgeClearanceMil: 12.0,
      defaultTempRiseC: 10.0,
      notes: "双层板建议线宽/线距 >= 5mil、过孔 >= 0.3mm/0.5mm 以避开加价区间；常规打样推荐 >= 6mil 提升良率。",
    },
    {
      id: "jlc-4layer-std-1oz",
      name: "嘉立创四层板标准工艺（JLC04161H-7628，外层1oz/内层0.5oz）",
      layers: 4,
      copperOz: 1.0,
      innerCopperOz: 0.5,
      minTraceWidthMil: 3.5,
      freeMinTraceWidthMil: 5.0,
      minClearanceMil: 3.5,
      minViaDrillMil: 12.0,
      minViaDiameterMil: 20.0,
      minSilkWidthMil: 6.0,
      minSilkHeightMil: 32.0,
      silkToPadClearanceMil: 6.0,
      minBoardEdgeClearanceMil: 12.0,
      defaultTempRiseC: 10.0,
      stackup: {
        name: "JLC04161H-7628",
        dielectricEr: 4.4,
        topToInner1Mil: 8.28,
      },
      notes: "四层板极限工艺可达 3.5mil，但 <= 4mil 易触发加价或良率风险；免费/经济打样推荐常规线宽 >= 5mil。",
    },
    {
      id: "jlc-6layer-std-1oz",
      name: "嘉立创六层板标准工艺（外层1oz/内层0.5oz）",
      layers: 6,
      copperOz: 1.0,
      innerCopperOz: 0.5,
      minTraceWidthMil: 3.5,
      freeMinTraceWidthMil: 4.0,
      minClearanceMil: 3.5,
      minViaDrillMil: 8.0,
      minViaDiameterMil: 16.0,
      minSilkWidthMil: 6.0,
      minSilkHeightMil: 32.0,
      silkToPadClearanceMil: 6.0,
      minBoardEdgeClearanceMil: 12.0,
      defaultTempRiseC: 10.0,
      notes: "六层高速板常配合盘中孔与 4mil 级精密布线，注意与内层 0.5oz 载流能力匹配。",
    },
  ],
  interfaces: [
    {
      id: "usb2",
      name: "USB 2.0 High-Speed (D+/D-)",
      targetDiffImpedanceOhm: 90,
      impedanceTolerancePct: 10,
      maxSkewMil: 50,
      recommendedMinSpacingMil: 6.0,
      notes: "典型 90Ω±10% 差分阻抗参考值，实际阻抗需结合最终下单层叠结构由板厂或电磁场计算确认。",
    },
    {
      id: "usb3",
      name: "USB 3.x SuperSpeed (TX/RX)",
      targetDiffImpedanceOhm: 90,
      impedanceTolerancePct: 10,
      maxSkewMil: 15,
      recommendedMinSpacingMil: 5.0,
      notes: "90Ω±10% 差分约束，严格控制参考平面完整与耦合电容对称摆放。",
    },
    {
      id: "ethernet_100m",
      name: "10/100M Ethernet (TX/RX)",
      targetDiffImpedanceOhm: 100,
      impedanceTolerancePct: 10,
      maxSkewMil: 50,
      recommendedMinSpacingMil: 6.0,
      notes: "100Ω±10% 差分线，注意 PHY 至网口变压器段跨分割与共模滤波区域。",
    },
    {
      id: "can",
      name: "CAN Bus (CANH/CANL)",
      targetDiffImpedanceOhm: 120,
      impedanceTolerancePct: 15,
      maxSkewMil: 200,
      recommendedMinSpacingMil: 8.0,
      notes: "120Ω 差分总线，注重收发器终端电阻与 ESD 保护路径。",
    },
    {
      id: "rs485",
      name: "RS-485 (A/B)",
      targetDiffImpedanceOhm: 120,
      impedanceTolerancePct: 15,
      maxSkewMil: 200,
      recommendedMinSpacingMil: 8.0,
      notes: "120Ω 差分总线，长距离接口注意隔离与爬电间距。",
    },
    {
      id: "lvds_100",
      name: "LVDS / HDMI / MIPI (100Ω Diff)",
      targetDiffImpedanceOhm: 100,
      impedanceTolerancePct: 10,
      maxSkewMil: 25,
      recommendedMinSpacingMil: 6.0,
      notes: "100Ω±10% 高速差分参考值，实际阻抗需结合最终层叠与板厂阻抗管控确认。",
    },
    {
      id: "i2c",
      name: "I2C (SCL/SDA)",
      targetDiffImpedanceOhm: null,
      impedanceTolerancePct: null,
      maxSkewMil: null,
      recommendedMinSpacingMil: 6.0,
      notes: "单端开漏信号，关注上拉电阻与总线电容，避免与高频开关节点平行长距离耦合。",
    },
    {
      id: "spi",
      name: "SPI (SCK/MOSI/MISO/CS)",
      targetDiffImpedanceOhm: null,
      impedanceTolerancePct: null,
      maxSkewMil: 100,
      recommendedMinSpacingMil: 6.0,
      notes: "高速 SPI 时关注时钟线回流路径与等长余量。",
    },
  ],
  powerDefaults: {
    VBAT: 2.0,
    VIN: 2.0,
    VBUS: 1.5,
    "+5V": 1.5,
    "5V": 1.5,
    VCC_5V: 1.5,
    "+3V3": 1.0,
    "3V3": 1.0,
    "3.3V": 1.0,
    VCC_3V3: 1.0,
    VCC: 1.0,
    "1V8": 0.5,
    "1V2": 0.5,
    GND: 2.0,
  },
};

export function loadKnowledgeBase(): JlcKnowledgeBase {
  return DEFAULT_JLC_KNOWLEDGE_BASE;
}

export function listProcessProfiles(): ProcessProfile[] {
  return DEFAULT_JLC_KNOWLEDGE_BASE.profiles;
}

export function getProcessProfile(id: string): ProcessProfile | undefined {
  return DEFAULT_JLC_KNOWLEDGE_BASE.profiles.find((p) => p.id === id);
}

export function listInterfaceSpecs(): InterfaceSpec[] {
  return DEFAULT_JLC_KNOWLEDGE_BASE.interfaces;
}

export function getInterfaceSpec(id: string): InterfaceSpec | undefined {
  return DEFAULT_JLC_KNOWLEDGE_BASE.interfaces.find((spec) => spec.id === id);
}

export function getPowerDefaults(): Record<string, number> {
  return DEFAULT_JLC_KNOWLEDGE_BASE.powerDefaults;
}
