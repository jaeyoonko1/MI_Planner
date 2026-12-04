import assert from "node:assert/strict";
import { magnify } from "../js/launcher-dock-fx.js";

const centers = [100, 160, 220, 280, 340];          // 48 px tiles, 12 px gaps
const near = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${a} vs ${b}`);

// Pointer far away: nothing moves.
for (const fit of magnify(centers, 48, 12, 900)) { near(fit.scale, 1, 1e-3); near(fit.shift, 0, 0.5); }
// Pointer on the middle tile: it is the largest, falloff is symmetric and monotonic.
const fit = magnify(centers, 48, 12, 220);
assert.ok(fit[2].scale > fit[1].scale && fit[1].scale > fit[0].scale);
near(fit[1].scale, fit[3].scale); near(fit[0].scale, fit[4].scale);
near(fit[2].scale, 1.72, 1e-9);
// Neighbours keep their gap: no overlap after growing, and the row stays centred.
const edges = fit.map((f, i) => ({ left: centers[i] + f.shift - 24 * f.scale, right: centers[i] + f.shift + 24 * f.scale }));
for (let i = 1; i < edges.length; i++) near(edges[i].left - edges[i - 1].right, 12, 1e-6);
near((edges[0].left + edges[4].right) / 2, 220, 1e-6);
// The tile under the pointer is not pushed sideways when the pointer is at the row's centre.
near(fit[2].shift, 0, 1e-6);
// Between two tiles both grow equally; pointer past the end still magnifies the end tile only a little.
const between = magnify(centers, 48, 12, 190);
near(between[1].scale, between[2].scale);
const past = magnify(centers, 48, 12, 400);
assert.ok(past[4].scale > 1 && past[4].scale < 1.72 && past[0].scale < 1.01);
// Degenerate input.
assert.deepEqual(magnify([], 48, 12, 10), []);
assert.deepEqual(magnify([100], 48, 12, NaN), [{ scale: 1, shift: 0 }]);
const single = magnify([100], 48, 12, 100);
near(single[0].scale, 1.72); near(single[0].shift, 0);
console.log("launcher dock: Gaussian magnification keeps gaps, centre and symmetry");
