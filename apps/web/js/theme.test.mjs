import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const stylesheet = readFileSync(new URL("../web/styles.css", import.meta.url), "utf8");
const pairs = [
  ["text", "paper", 4.5],
  ["text", "panel", 4.5],
  ["text", "hover", 4.5],
  ["muted", "paper", 4.5],
  ["muted", "panel", 4.5],
  ["muted", "hover", 4.5],
  ["accent", "paper", 4.5],
  ["accent", "panel", 4.5],
  ["accent", "hover", 4.5],
  ["accent", "tint", 4.5],
  ["on-accent", "accent", 4.5],
  ["on-accent", "accent-hover", 4.5],
  ["live", "paper", 4.5],
  ["text", "tint", 4.5],
  ["muted", "tint", 4.5],
  ["control", "paper", 3],
  ["control", "panel", 3],
  ["control", "hover", 3],
  ["control", "tint", 3],
  ["accent", "track", 3],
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
