import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const stylesheet = readFileSync(new URL("../web/styles.css", import.meta.url), "utf8");
const surfaces = ["canvas", "sidebar", "surface", "elevated", "selected"];
const pairs = [
  ...surfaces.flatMap((background) => [
    ["text", background, 4.5],
    ["muted", background, 4.5],
    ["accent", background, 4.5],
  ]),
  ...["canvas", "surface", "elevated"].map((background) => ["control", background, 3]),
  ["on-crimson", "crimson", 4.5],
  ["ready", "surface", 4.5],
  ["ready", "elevated", 4.5],
  ["warning", "surface", 4.5],
  ["warning", "elevated", 4.5],
  ["warning", "selected", 4.5],
  ["info", "surface", 4.5],
  ["info", "elevated", 4.5],
  ["logo-accent", "sidebar", 3],
  ["logo-accent", "surface", 3],
  ["logo-accent", "elevated", 3],
  ["logo-accent", "selected", 3],
  ["crimson", "quota-hatch", 3],
  ["warning", "quota-hatch", 3],
];

function luminance(hex) {
  return hex.match(/../g).reduce((sum, channel, index) => {
    const srgb = Number.parseInt(channel, 16) / 255;
    const linear = srgb <= 0.04045 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
    return sum + linear * [0.2126, 0.7152, 0.0722][index];
  }, 0);
}

for (const [index, theme] of ["light", "dark"].entries()) {
  test(`${theme} Dashboard colors meet WCAG AA contrast`, (t) => {
    let minimumText = Infinity;
    let minimumGraphic = Infinity;
    function color(token) {
      const pattern = new RegExp(`--${token}: light-dark\\(#([0-9a-f]{6}), #([0-9a-f]{6})\\)`);
      const match = stylesheet.match(pattern);
      assert.ok(match, `Missing paired theme token --${token}`);
      return match[index + 1];
    }

    for (const [foreground, background, threshold] of pairs) {
      const [dark, light] = [luminance(color(foreground)), luminance(color(background))].sort((a, b) => a - b);
      const ratio = (light + 0.05) / (dark + 0.05);
      assert.ok(ratio >= threshold, `${foreground} on ${background}: ${ratio.toFixed(2)} < ${threshold}`);
      if (threshold === 4.5) minimumText = Math.min(minimumText, ratio);
      else minimumGraphic = Math.min(minimumGraphic, ratio);
    }
    t.diagnostic(`${pairs.length} pairs, minimum text ${minimumText.toFixed(2)}:1, graphics ${minimumGraphic.toFixed(2)}:1`);
  });
}
