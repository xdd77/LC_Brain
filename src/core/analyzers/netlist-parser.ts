/**
 * Zero-dependency JLCEDA Pro JSON / Protel2 netlist parser returning
 * `designator -> (pinNumber -> netName)`.
 * Kept import-free so `extension/src/eda-runtime.ts` can import it directly under `node --test`
 * as well as through `tsc` and `esbuild`.
 */
export function parseJlcedaNetlistToPinMap(
  rawNetlist: string,
): Map<string, Map<string, string>> {
  const result = new Map<string, Map<string, string>>();
  const trimmed = (rawNetlist ?? "").trim();
  if (!trimmed) return result;

  const setPin = (des: string, pinNum: string, net: string): void => {
    const d = des.trim();
    const p = pinNum.trim();
    const n = net.trim();
    if (!d || !p || !n) return;
    let map = result.get(d);
    if (!map) {
      map = new Map<string, string>();
      result.set(d, map);
    }
    map.set(p, n);
  };

  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    try {
      const parsed = JSON.parse(trimmed) as Record<string, unknown>;
      const comps = parsed.components;
      if (Array.isArray(comps)) {
        for (const item of comps) {
          if (!item || typeof item !== "object") continue;
          const rec = item as Record<string, unknown>;
          const des = String(
            rec.designator ??
              (rec.props as Record<string, unknown> | undefined)?.Designator ??
              rec.name ??
              "",
          );
          const pins = rec.pins;
          if (Array.isArray(pins)) {
            for (const pin of pins) {
              if (!pin || typeof pin !== "object") continue;
              const p = pin as Record<string, unknown>;
              setPin(
                des,
                String(p.number ?? p.pinNumber ?? p.id ?? ""),
                String(p.net ?? p.netName ?? ""),
              );
            }
          } else if (pins && typeof pins === "object") {
            for (const [pinNum, netVal] of Object.entries(pins as Record<string, unknown>)) {
              if (typeof netVal === "string") {
                setPin(des, pinNum, netVal);
              } else if (netVal && typeof netVal === "object") {
                const nv = netVal as Record<string, unknown>;
                setPin(des, pinNum, String(nv.net ?? nv.netName ?? ""));
              }
            }
          }
        }
      } else if (comps && typeof comps === "object") {
        for (const [key, item] of Object.entries(comps as Record<string, unknown>)) {
          if (!item || typeof item !== "object") continue;
          const rec = item as Record<string, unknown>;
          const props = rec.props as Record<string, unknown> | undefined;
          const des = String(props?.Designator ?? rec.designator ?? key);
          const pins = rec.pins;
          if (pins && typeof pins === "object") {
            for (const [pinNum, netVal] of Object.entries(pins as Record<string, unknown>)) {
              if (typeof netVal === "string") {
                setPin(des, pinNum, netVal);
              } else if (netVal && typeof netVal === "object") {
                const nv = netVal as Record<string, unknown>;
                setPin(des, pinNum, String(nv.net ?? nv.netName ?? ""));
              }
            }
          }
        }
      }
      return result;
    } catch {
      // Fall through to Protel2 text parser
    }
  }

  // Protel2 fallback: blocks enclosed in `( NET_NAME \n U1-1 \n R1-2 \n )`
  const blockRegex = /\(\s*\r?\n\s*([^\s()]+)\s*\r?\n([\s\S]*?)\)/g;
  let match: RegExpExecArray | null;
  while ((match = blockRegex.exec(trimmed)) !== null) {
    const netName = match[1].trim();
    const lines = match[2].split(/\r?\n/);
    for (const line of lines) {
      const tok = line.trim();
      const dash = tok.lastIndexOf("-");
      if (dash > 0 && dash < tok.length - 1) {
        setPin(tok.slice(0, dash), tok.slice(dash + 1), netName);
      }
    }
  }
  return result;
}
