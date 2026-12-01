// Writes each design's icon tile (favicon SVG, 180px touch PNG, and the web app
// manifest's 192/512 PNGs, plain and maskable) into public/icons from
// @lasagna/design iconTileSvg. Run after a mascot or brand color change:
//   npx tsx packages/web/scripts/gen-design-icons.mts
import { writeFileSync } from "node:fs";
import { chromium } from "playwright";
import { themes } from "../../design/src/registry.ts";
import { iconTileSvg, designIcons } from "../../design/src/build/webCss.ts";
const pub = new URL("../public", import.meta.url).pathname;
const b = await chromium.launch();
for (const t of themes) {
  const svg = iconTileSvg(t, 180); const paths = designIcons(t);
  if (!svg || !paths) continue;
  writeFileSync(pub + paths.svg, svg + "\n");
  // The home-screen icon is square and opaque: iOS rounds it itself and fills
  // any transparent corner with black.
  const square = svg.replace(/(<rect width="180" height="180") rx="[^"]+"/, '$1 rx="0"');
  const p = await b.newPage({ viewport: { width: 180, height: 180 } });
  await p.setContent(`<html><body style="margin:0">${square}</body></html>`);
  await p.screenshot({ path: pub + paths.touch, omitBackground: false, clip: { x: 0, y: 0, width: 180, height: 180 } });
  // The manifest's icons, drawn from the same tile at each size. Plain keeps the
  // tile's rounded corners. Maskable is the art at 72% on the tile's color, so it
  // sits inside the 80% circle a platform may crop it to.
  const base = paths.svg.replace(/-favicon\.svg$/, "");
  const tile = /<rect width="180" height="180"[^>]*fill="([^"]+)"/.exec(svg)?.[1] ?? "#ffffff";
  const masked = `<div style="width:180px;height:180px;background:${tile};display:grid;place-items:center"><div style="transform:scale(0.72);width:180px;height:180px">${square}</div></div>`;
  for (const size of [192, 512]) {
    for (const [suffix, art, transparent] of [["icon", svg, true], ["icon-maskable", masked, false]] as const) {
      const q = await b.newPage({ viewport: { width: 180, height: 180 }, deviceScaleFactor: size / 180 });
      await q.setContent(`<html><body style="margin:0;background:transparent">${art}</body></html>`);
      await q.screenshot({ path: `${pub}${base}-${suffix}-${size}.png`, omitBackground: transparent, clip: { x: 0, y: 0, width: 180, height: 180 } });
      await q.close();
    }
  }
  console.log("wrote", paths.svg, paths.touch, `${base}-icon-*.png`);
}
await b.close();
