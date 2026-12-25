import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { deflateSync } from "node:zlib";
import * as esbuild from "esbuild";
import JSZip from "jszip";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = resolve(__dirname, "..");
const EXT_DIR = join(ROOT_DIR, "extension");

// Precomputed CRC32 table for pure-Node PNG generation
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const typeBuf = Buffer.from(type, "ascii");
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function generateLogoPng(size = 128) {
  const raw = Buffer.alloc((size * 4 + 1) * size);
  const setPx = (x, y, r, g, b, a = 255) => {
    if (x < 0 || y < 0 || x >= size || y >= size) return;
    const rowStart = y * (size * 4 + 1) + 1;
    const off = rowStart + x * 4;
    raw[off] = r;
    raw[off + 1] = g;
    raw[off + 2] = b;
    raw[off + 3] = a;
  };
  const drawCircle = (cx, cy, radius, r, g, b) => {
    const r2 = radius * radius;
    for (let y = Math.floor(cy - radius); y <= Math.ceil(cy + radius); y += 1) {
      for (let x = Math.floor(cx - radius); x <= Math.ceil(cx + radius); x += 1) {
        if ((x - cx) ** 2 + (y - cy) ** 2 <= r2) setPx(x, y, r, g, b);
      }
    }
  };
  const drawThickLine = (x1, y1, x2, y2, thickness, r, g, b) => {
    const dx = x2 - x1;
    const dy = y2 - y1;
    const lenSq = dx * dx + dy * dy;
    const half = thickness / 2;
    const minX = Math.floor(Math.min(x1, x2) - half - 1);
    const maxX = Math.ceil(Math.max(x1, x2) + half + 1);
    const minY = Math.floor(Math.min(y1, y2) - half - 1);
    const maxY = Math.ceil(Math.max(y1, y2) + half + 1);
    for (let y = minY; y <= maxY; y += 1) {
      for (let x = minX; x <= maxX; x += 1) {
        const t = lenSq === 0 ? 0 : Math.max(0, Math.min(1, ((x - x1) * dx + (y - y1) * dy) / lenSq));
        const px = x1 + t * dx;
        const py = y1 + t * dy;
        if ((x - px) ** 2 + (y - py) ** 2 <= half * half) setPx(x, y, r, g, b);
      }
    }
  };

  // Background rounded tile (#0b1120 -> #162544 gradient)
  for (let y = 0; y < size; y += 1) {
    raw[y * (size * 4 + 1)] = 0; // filter byte
    for (let x = 0; x < size; x += 1) {
      const grad = y / size;
      const r = Math.round(11 + grad * 11);
      const g = Math.round(18 + grad * 20);
      const b = Math.round(36 + grad * 34);
      setPx(x, y, r, g, b, 255);
    }
  }

  // Stylized PCB traces + brain nodes
  drawThickLine(28, 92, 54, 66, 7, 56, 189, 248);
  drawThickLine(54, 66, 100, 66, 7, 56, 189, 248);
  drawThickLine(44, 34, 64, 54, 6, 16, 185, 129);
  drawThickLine(64, 54, 92, 34, 6, 16, 185, 129);
  drawThickLine(64, 66, 64, 98, 6, 245, 158, 11);

  drawCircle(28, 92, 9, 56, 189, 248);
  drawCircle(28, 92, 4, 11, 18, 36);
  drawCircle(100, 66, 9, 56, 189, 248);
  drawCircle(100, 66, 4, 11, 18, 36);
  drawCircle(44, 34, 8, 16, 185, 129);
  drawCircle(44, 34, 3.5, 11, 18, 36);
  drawCircle(92, 34, 8, 16, 185, 129);
  drawCircle(92, 34, 3.5, 11, 18, 36);
  drawCircle(64, 98, 8, 245, 158, 11);
  drawCircle(64, 98, 3.5, 11, 18, 36);
  drawCircle(64, 64, 12, 56, 189, 248);
  drawCircle(64, 64, 6, 248, 250, 252);

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", deflateSync(raw, { level: 9 })),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

function collectRegisterFns(headerMenus) {
  const fns = new Set();
  for (const groups of Object.values(headerMenus || {})) {
    for (const group of groups || []) {
      for (const item of group.menuItems || []) {
        if (item.registerFn) fns.add(item.registerFn);
      }
    }
  }
  return Array.from(fns);
}

async function main() {
  const manifestPath = join(EXT_DIR, "extension.json");
  const manifestText = await readFile(manifestPath, "utf-8");
  const manifest = JSON.parse(manifestText);

  if (!/^[a-z0-9]{32}$/.test(manifest.uuid || "") || manifest.uuid === "0".repeat(32)) {
    throw new Error(`Invalid extension uuid in extension.json: "${manifest.uuid}"`);
  }
  if (manifest.entry !== "./dist/index") {
    throw new Error(`Unexpected entry in extension.json: "${manifest.entry}"`);
  }

  await mkdir(join(EXT_DIR, "dist"), { recursive: true });
  await mkdir(join(EXT_DIR, "iframe"), { recursive: true });
  await mkdir(join(EXT_DIR, "images"), { recursive: true });
  await mkdir(join(ROOT_DIR, "build", "dist"), { recursive: true });

  // 1. Compile extension entry per official easyeda-api-sdk contract
  const entryOutFile = join(EXT_DIR, "dist", "index.js");
  await esbuild.build({
    entryPoints: [join(EXT_DIR, "src", "index.ts")],
    outfile: entryOutFile,
    bundle: true,
    minify: false,
    platform: "browser",
    format: "iife",
    globalName: "edaEsbuildExportName",
    treeShaking: true,
    ignoreAnnotations: true,
  });

  const entryBundle = await readFile(entryOutFile, "utf-8");
  const requiredFns = collectRegisterFns(manifest.headerMenus);
  for (const fn of requiredFns) {
    if (!entryBundle.includes(`${fn}`)) {
      throw new Error(`Missing exported headerMenus registerFn "${fn}" in dist/index.js`);
    }
  }

  // 2. Compile panel UI & inline JS into self-contained iframe/index.html
  const panelBuild = await esbuild.build({
    entryPoints: [join(EXT_DIR, "src", "panel.ts")],
    bundle: true,
    write: false,
    minify: false,
    platform: "browser",
    format: "iife",
    treeShaking: true,
    ignoreAnnotations: true,
  });
  const panelJs = panelBuild.outputFiles[0].text.replace(
    /<\/(script|style|head|body|html)/gi,
    "<\\/$1",
  );
  const panelHtmlTemplate = await readFile(join(EXT_DIR, "src", "panel.html"), "utf-8");
  if (!panelHtmlTemplate.includes("<!--__LC_BRAIN_PANEL_JS__-->")) {
    throw new Error("panel.html missing <!--__LC_BRAIN_PANEL_JS__--> placeholder");
  }
  const panelHtmlOut = panelHtmlTemplate.replace(
    "<!--__LC_BRAIN_PANEL_JS__-->",
    () => `<script>\n${panelJs}\n</script>`,
  );
  const iframeOutFile = join(EXT_DIR, "iframe", "index.html");
  await writeFile(iframeOutFile, panelHtmlOut, "utf-8");

  // 3. Generate deterministic PNG icon
  const logoBuffer = generateLogoPng(128);
  const logoOutFile = join(EXT_DIR, "images", "logo.png");
  await writeFile(logoOutFile, logoBuffer);

  // 4. Pack standard .eext (DEFLATE level-9 ZIP)
  const zip = new JSZip();
  zip.file("extension.json", manifestText);
  zip.file("dist/index.js", entryBundle);
  zip.file("iframe/index.html", panelHtmlOut);
  zip.file("images/logo.png", logoBuffer);
  zip.file("LICENSE", await readFile(join(ROOT_DIR, "LICENSE"), "utf-8"));
  zip.file("README.md", await readFile(join(ROOT_DIR, "README.md"), "utf-8"));

  const outEextPath = join(
    ROOT_DIR,
    "build",
    "dist",
    `${manifest.name}_v${manifest.version}.eext`,
  );
  const archive = await zip.generateAsync({
    type: "nodebuffer",
    compression: "DEFLATE",
    compressionOptions: { level: 9 },
  });
  await writeFile(outEextPath, archive);

  console.log(
    `[lc-brain build:ext] Packaged ${outEextPath} (${(archive.length / 1024).toFixed(1)} KB) | entry ${(entryBundle.length / 1024).toFixed(1)} KB | iframe ${(panelHtmlOut.length / 1024).toFixed(1)} KB | logo ${(logoBuffer.length / 1024).toFixed(1)} KB`,
  );
}

main().catch((err) => {
  console.error("[lc-brain build:ext error]", err);
  process.exit(1);
});
