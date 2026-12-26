import { getPowerDefaults } from "./process-db.js";

export type NetCategory = "ground" | "power" | "diff_pair" | "signal";

export interface ClassifiedNet {
  net: string;
  category: NetCategory;
  expectedCurrentA?: number;
  diffPairPartner?: string;
}

export interface DiffPairCandidate {
  name: string;
  positiveNet: string;
  negativeNet: string;
}

export interface NetClassificationOptions {
  powerOverrides?: Record<string, number>;
}

const GROUND_PATTERNS = [
  /^gnd$/i,
  /^[adp]?gnd\d*$/i,
  /^vss[a-z0-9_]*$/i,
  /^gnd_[a-z0-9_]+$/i,
];

const POWER_PATTERNS = [
  /^[+-]?\d+(\.\d+)?v(\d+)?$/i,
  /^\+?\d+v\d+$/i,
  /^vcc[a-z0-9_]*$/i,
  /^vdd[a-z0-9_]*$/i,
  /^vbat[a-z0-9_]*$/i,
  /^vbus[a-z0-9_]*$/i,
  /^vin[a-z0-9_]*$/i,
  /^vout[a-z0-9_]*$/i,
  /^pwr[a-z0-9_]*$/i,
  /^sys_\d+v\d*$/i,
  /^[adp]vdd[a-z0-9_]*$/i,
  /^p\d+v\d+$/i,
  /^vsys[a-z0-9_]*$/i,
  /^vcore[a-z0-9_]*$/i,
  /^vreg[a-z0-9_]*$/i,
];

interface DiffRule {
  positiveRegex: RegExp;
  toNegative: (match: RegExpMatchArray) => string;
  pairName: (match: RegExpMatchArray) => string;
}

const DIFF_PAIR_RULES: DiffRule[] = [
  {
    positiveRegex: /^(.*)DP(\d*)$/i,
    toNegative: (m) => `${m[1]}DM${m[2]}`,
    pairName: (m) => `${m[1]}DP${m[2]}`.replace(/^_+|_+$/g, ""),
  },
  {
    positiveRegex: /^(.+?)_P(\d*)$/i,
    toNegative: (m) => `${m[1]}_N${m[2]}`,
    pairName: (m) => `${m[1]}${m[2]}`,
  },
  {
    positiveRegex: /^(.+?)_D\+$/i,
    toNegative: (m) => `${m[1]}_D-`,
    pairName: (m) => `${m[1]}_D`,
  },
  {
    positiveRegex: /^(.+?)\+$/,
    toNegative: (m) => `${m[1]}-`,
    pairName: (m) => m[1],
  },
  {
    positiveRegex: /^(.*)TXP(\d*)$/i,
    toNegative: (m) => `${m[1]}TXN${m[2]}`,
    pairName: (m) => `${m[1]}TX${m[2]}`,
  },
  {
    positiveRegex: /^(.*)RXP(\d*)$/i,
    toNegative: (m) => `${m[1]}RXN${m[2]}`,
    pairName: (m) => `${m[1]}RX${m[2]}`,
  },
  {
    positiveRegex: /^(.*)CANH(\d*)$/i,
    toNegative: (m) => `${m[1]}CANL${m[2]}`,
    pairName: (m) => `${m[1]}CAN${m[2]}`,
  },
  {
    positiveRegex: /^(.*485[_]?)A(\d*)$/i,
    toNegative: (m) => `${m[1]}B${m[2]}`,
    pairName: (m) => `${m[1].replace(/_+$/, "")}${m[2]}`,
  },
  {
    positiveRegex: /^(.*(?:LVDS|MIPI|HDMI|CSI|DSI|PCIE|SATA|ETH)[A-Z0-9_]*)P(\d*)$/i,
    toNegative: (m) => `${m[1]}N${m[2]}`,
    pairName: (m) => `${m[1].replace(/_+$/, "")}${m[2]}`,
  },
];

function inferDefaultCurrentA(net: string, powerDefaults: Record<string, number>): number {
  const upper = net.toUpperCase();
  if (powerDefaults[net] !== undefined) {
    return powerDefaults[net];
  }
  for (const [key, val] of Object.entries(powerDefaults)) {
    if (upper === key.toUpperCase() || upper.includes(key.toUpperCase())) {
      return val;
    }
  }
  return 1.0;
}

/**
 * Detect differential net pairs from a list of net names using deterministic naming rules.
 */
export function detectDifferentialPairCandidates(nets: string[]): DiffPairCandidate[] {
  const netSet = new Set(nets.filter((n) => n.trim().length > 0));
  const used = new Set<string>();
  const pairs: DiffPairCandidate[] = [];

  for (const net of netSet) {
    if (used.has(net)) continue;

    for (const rule of DIFF_PAIR_RULES) {
      const match = net.match(rule.positiveRegex);
      if (!match) continue;

      const candidateNeg = rule.toNegative(match);
      const exactNeg = Array.from(netSet).find(
        (n) => n !== net && n.toLowerCase() === candidateNeg.toLowerCase(),
      );
      if (exactNeg && !used.has(exactNeg)) {
        used.add(net);
        used.add(exactNeg);
        pairs.push({
          name: rule.pairName(match) || net,
          positiveNet: net,
          negativeNet: exactNeg,
        });
        break;
      }
    }
  }

  return pairs;
}

/**
 * Classify PCB nets into ground, power, diff_pair, or signal.
 */
export function classifyNets(
  nets: string[],
  options: NetClassificationOptions = {},
): ClassifiedNet[] {
  const uniqueNets = Array.from(new Set(nets.filter((n) => n.trim().length > 0)));
  const powerDefaults = getPowerDefaults();
  const overrides = options.powerOverrides ?? {};
  const diffCandidates = detectDifferentialPairCandidates(uniqueNets);

  const diffPartnerMap = new Map<string, string>();
  for (const pair of diffCandidates) {
    diffPartnerMap.set(pair.positiveNet, pair.negativeNet);
    diffPartnerMap.set(pair.negativeNet, pair.positiveNet);
  }

  return uniqueNets.map((net): ClassifiedNet => {
    if (overrides[net] !== undefined) {
      return { net, category: "power", expectedCurrentA: overrides[net] };
    }

    if (GROUND_PATTERNS.some((re) => re.test(net))) {
      return {
        net,
        category: "ground",
        expectedCurrentA: inferDefaultCurrentA(net, powerDefaults),
      };
    }

    if (POWER_PATTERNS.some((re) => re.test(net))) {
      return {
        net,
        category: "power",
        expectedCurrentA: inferDefaultCurrentA(net, powerDefaults),
      };
    }

    const partner = diffPartnerMap.get(net);
    if (partner) {
      return {
        net,
        category: "diff_pair",
        diffPairPartner: partner,
      };
    }

    return { net, category: "signal" };
  });
}

export interface InferredPowerHint {
  currentA: number;
  reason: string;
}

/**
 * Infer higher default power-rail current requirements from board-level interface topology
 * (e.g. Type-C CC1/CC2 pins, multi-port USB Hub differential pairs, USB-PD rail names).
 * Purely deterministic and zero-Node so both `.eext` and CLI/MCP share identical inference.
 */
export function inferBoardPowerCurrents(nets: string[]): Record<string, InferredPowerHint> {
  const uniqueNets = Array.from(new Set(nets.filter((n) => n.trim().length > 0)));
  const hasCc1 = uniqueNets.some((n) => /^(?:usb[_-]?)?cc1$/i.test(n));
  const hasCc2 = uniqueNets.some((n) => /^(?:usb[_-]?)?cc2$/i.test(n));
  const usbPairCount = detectDifferentialPairCandidates(uniqueNets).filter(
    (p) =>
      /(^|_)(dp|dm|d\+|d-)\d*$|usb/i.test(p.name) ||
      /(^|_)(dp|dm|d\+|d-)\d*$|usb/i.test(p.positiveNet) ||
      /(^|_)(dp|dm|d\+|d-)\d*$|usb/i.test(p.negativeNet),
  ).length;

  const hints: Record<string, InferredPowerHint> = {};
  for (const net of uniqueNets) {
    if (/^(?:usb[_-]?)?pd[_-]?vbus$|^vbus[_-]?pd$|^vbus[_-]?\d+v$/i.test(net)) {
      hints[net] = {
        currentA: 3.0,
        reason: "检测到 USB-PD 供电网络名，按 3.0A 推算",
      };
    } else if (/^(\+?5v|5v0|vbus|vcc_5v|p5v0|sys_5v)$/i.test(net)) {
      if (hasCc1 && hasCc2) {
        hints[net] = {
          currentA: 3.0,
          reason:
            usbPairCount >= 2
              ? `检测到 Type-C (CC1/CC2) 与 ${usbPairCount} 组 USB 差分对，按 USB-C 5V/3.0A 标准自动推算`
              : "检测到 Type-C (CC1/CC2) 配置引脚，按 USB-C 5V/3.0A 标准自动推算",
        };
      } else if (usbPairCount >= 3) {
        hints[net] = {
          currentA: 2.0,
          reason: `检测到 ${usbPairCount} 组 USB 差分对（多口 Hub 供电），按 2.0A 自动推算`,
        };
      }
    }
  }

  return hints;
}
