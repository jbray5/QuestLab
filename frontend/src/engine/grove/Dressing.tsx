import { useFrame } from "@react-three/fiber";
import { useEffect, useMemo, useRef } from "react";
import * as THREE from "three";

import type { Deck, Dress, MapDef } from "../maps";
import { toWorld } from "../maps";
import { usePbr } from "../materials";
import { mergeGeometries, outlineCentre, wallPlan, wallPoint } from "./geom";
import { grove, rnd } from "./shader";

/**
 * What a floor is furnished as (Plan 149): a tavern, an armoury, a larder, a
 * kitchen, a hall, a common room, a garden, a great commons, somewhere quiet,
 * a ring kept for high days.
 *
 * Everything here is turned and joined from plain shapes in the browser and
 * merged into five meshes a floor, so a furnished room costs five draw calls
 * and no download. Pieces are written in metres and stood round the floor's
 * edge, facing in, with the middle and every landing left clear to stand on.
 */
const M = 1 / 1.524; // world units to a metre

type Bin = "wood" | "plain" | "metal" | "glaze" | "glow";
interface Part {
  bin: Bin;
  g: THREE.BufferGeometry;
  c: string;
}

const PALE = "#e6d3b3";
const OAK = "#b8946a";
const DARK = "#7b5c40";
const IRON = "#45413d";
const STEEL = "#8b9197";
const BRASS = "#b48f42";
const SACK = "#b9a67e";
const CLAY = "#a9653c";
const BOTTLE = "#35633a";
const AMBER = "#7d4f1c";
const WAX = "#ece2c8";
const FLAME = "#ffc35a";
const EMBER = "#ff6d24";
const LEAF = "#4f7a34";

// ── shapes, in metres, standing on y = 0 ───────────────────────────────────

const cyl = (r0: number, r1: number, h: number, y = 0, seg = 12) => new THREE.CylinderGeometry(r1, r0, h, seg).translate(0, y + h / 2, 0);
const box = (w: number, h: number, d: number, x = 0, y = 0, z = 0) => new THREE.BoxGeometry(w, h, d).translate(x, y + h / 2, z);
const ball = (r: number, sx: number, sy: number, sz: number, x = 0, y = 0, z = 0) => new THREE.SphereGeometry(r, 10, 8).scale(sx, sy, sz).translate(x, y, z);
const lathe = (pts: [number, number][], seg = 14) => new THREE.LatheGeometry(pts.map(([r, y]) => new THREE.Vector2(r, y)), seg);
const hoop = (r: number, y: number, tube = 0.013) => new THREE.TorusGeometry(r, tube, 5, 16).rotateX(Math.PI / 2).translate(0, y, 0);
const move = (parts: Part[], m: THREE.Matrix4): Part[] => {
  parts.forEach((p) => p.g.applyMatrix4(m));
  return parts;
};
const shift = (parts: Part[], x: number, y: number, z: number, yaw = 0): Part[] => move(parts, new THREE.Matrix4().makeRotationY(yaw).setPosition(x, y, z));
const P = (bin: Bin, g: THREE.BufferGeometry, c: string): Part => ({ bin, g, c });

// ── pieces ─────────────────────────────────────────────────────────────────

function barrel(): Part[] {
  return [
    P("wood", lathe([[0.0, 0], [0.26, 0], [0.315, 0.22], [0.335, 0.47], [0.315, 0.72], [0.26, 0.94], [0.24, 0.94], [0.24, 0.9], [0, 0.9]]), OAK),
    P("metal", hoop(0.292, 0.14), IRON),
    P("metal", hoop(0.337, 0.47), IRON),
    P("metal", hoop(0.292, 0.8), IRON),
  ];
}

/** A cask on its side in a cradle, tap to the front (+z). */
function keg(): Part[] {
  const cask = move(barrel(), new THREE.Matrix4().makeRotationX(Math.PI / 2).setPosition(0, 0.5, -0.47));
  return [...cask, P("wood", box(0.5, 0.16, 0.1, 0, 0, -0.25), DARK), P("wood", box(0.5, 0.16, 0.1, 0, 0, 0.25), DARK), P("metal", cyl(0.014, 0.014, 0.1, 0.36).rotateX(Math.PI / 2).translate(0, 0.02, 0.5), BRASS)];
}

function crate(s = 0.5): Part[] {
  return [P("wood", box(s, s * 0.8, s), OAK), P("wood", box(s * 1.04, 0.05, s * 1.04, 0, s * 0.8 - 0.05), DARK), P("wood", box(s * 1.04, 0.05, s * 1.04), DARK)];
}

function sack(): Part[] {
  return [P("plain", ball(0.3, 1, 1.15, 0.85, 0, 0.3, 0), SACK), P("plain", cyl(0.05, 0.09, 0.1, 0.6, 7), SACK)];
}

function roundTable(r = 0.5): Part[] {
  return [P("wood", cyl(r, r, 0.05, 0.7, 18), PALE), P("wood", cyl(0.07, 0.06, 0.7, 0, 8), DARK), P("wood", cyl(r * 0.6, r * 0.5, 0.05, 0, 10), DARK)];
}

function longTable(l = 2.2, w = 0.8): Part[] {
  const leg = (z: number) => [P("wood", box(w * 0.8, 0.68, 0.07, 0, 0, z), DARK)];
  return [P("wood", box(w, 0.06, l, 0, 0.7), PALE), ...leg(-l * 0.36), ...leg(l * 0.36), P("wood", box(0.07, 0.07, l * 0.72, 0, 0.3), DARK)];
}

function stool(): Part[] {
  const legs = [0, 1, 2].map((i) => P("wood", cyl(0.02, 0.02, 0.43).translate(Math.cos(i * 2.094) * 0.11, 0, Math.sin(i * 2.094) * 0.11), DARK));
  return [P("wood", cyl(0.17, 0.17, 0.04, 0.43, 10), OAK), ...legs];
}

function bench(l = 1.6): Part[] {
  return [P("wood", box(0.3, 0.05, l, 0, 0.42), OAK), P("wood", box(0.26, 0.42, 0.06, 0, 0, -l * 0.38), DARK), P("wood", box(0.26, 0.42, 0.06, 0, 0, l * 0.38), DARK)];
}

const mug = (c = DARK): Part[] => [P(c === DARK ? "wood" : "metal", cyl(0.045, 0.05, 0.12, 0, 8), c), P("metal", hoop(0.05, 0.1, 0.006), IRON)];
const bottle = (c = BOTTLE): Part[] => [P("glaze", lathe([[0, 0], [0.04, 0], [0.042, 0.15], [0.016, 0.21], [0.014, 0.29], [0, 0.29]], 8), c)];
const plate = (): Part[] => [P("metal", cyl(0.08, 0.12, 0.018, 0, 12), STEEL)];
const bowl = (): Part[] => [P("wood", lathe([[0, 0], [0.07, 0], [0.13, 0.07], [0.12, 0.07], [0.06, 0.015], [0, 0.015]], 10), OAK)];
const loaf = (): Part[] => [P("plain", ball(0.1, 1.5, 0.7, 0.9, 0, 0.06, 0), "#b5803c")];
const cheese = (): Part[] => [P("plain", cyl(0.17, 0.17, 0.09, 0, 12), "#dcb44a")];
const jar = (c = CLAY): Part[] => [P("glaze", lathe([[0, 0], [0.09, 0], [0.13, 0.1], [0.12, 0.24], [0.07, 0.29], [0.08, 0.32], [0, 0.32]], 10), c)];

function candle(): Part[] {
  return [P("metal", cyl(0.05, 0.03, 0.02, 0, 8), BRASS), P("plain", cyl(0.016, 0.016, 0.11, 0.02, 6), WAX), P("glow", ball(0.016, 1, 2.1, 1, 0, 0.165, 0), FLAME)];
}

function candleStand(): Part[] {
  return [P("metal", cyl(0.12, 0.03, 0.04, 0, 8), IRON), P("metal", cyl(0.015, 0.015, 1.3, 0.04, 6), IRON), P("metal", cyl(0.03, 0.08, 0.03, 1.34, 8), IRON), ...shift(candle(), 0, 1.36, 0)];
}

function basket(fruit: string): Part[] {
  const apples = [0, 1, 2, 3, 4, 5].map((i) => P("glaze", ball(0.045, 1, 1, 1, Math.cos(i * 1.05) * 0.1 * (i % 2 ? 1 : 0.4), 0.2 + (i % 2) * 0.03, Math.sin(i * 1.05) * 0.1 * (i % 2 ? 1 : 0.4)), fruit));
  return [P("plain", lathe([[0, 0], [0.14, 0], [0.2, 0.2], [0.185, 0.2], [0.13, 0.02], [0, 0.02]], 12), "#a98b54"), ...apples];
}

/** Open shelves with things on them, backed against −z. */
function shelves(w = 1.3, rows = 3, stock: (i: number) => Part[]): Part[] {
  const h = 0.42 * rows + 0.1;
  const out: Part[] = [P("wood", box(0.05, h, 0.32, -w / 2), DARK), P("wood", box(0.05, h, 0.32, w / 2), DARK)];
  for (let r = 0; r < rows; r++) {
    const y = 0.1 + r * 0.42;
    out.push(P("wood", box(w, 0.035, 0.32, 0, y), OAK));
    const n = Math.max(2, Math.round(w / 0.3));
    for (let i = 0; i < n; i++) out.push(...shift(stock(r * 7 + i), -w / 2 + (w / n) * (i + 0.5), y + 0.035, (rnd(r * 7 + i, 91) - 0.5) * 0.1));
  }
  return out;
}

/** A serving counter along x, front to +z. */
function counter(l = 1.7): Part[] {
  const top: Part[] = [...shift(mug(), -l * 0.3, 1.04, 0.05), ...shift(mug(STEEL), -l * 0.12, 1.04, -0.08), ...shift(bottle(), l * 0.15, 1.04, 0), ...shift(bottle(AMBER), l * 0.27, 1.04, 0.08), ...shift(candle(), l * 0.4, 1.04, -0.05)];
  return [P("wood", box(l, 0.98, 0.5), DARK), P("wood", box(l + 0.14, 0.06, 0.64, 0, 0.98), PALE), ...top];
}

/** A rack of spears and swords, backed against −z. */
function weaponRack(): Part[] {
  const out: Part[] = [P("wood", box(0.07, 1.25, 0.07, -0.8), DARK), P("wood", box(0.07, 1.25, 0.07, 0.8), DARK), P("wood", box(1.7, 0.06, 0.09, 0, 1.1), OAK), P("wood", box(1.7, 0.06, 0.16, 0, 0.12, 0.1), OAK)];
  for (let i = 0; i < 4; i++) {
    const x = -0.66 + i * 0.2;
    const spear = [P("wood", cyl(0.016, 0.016, 2.05, 0.1, 6), PALE), P("metal", cyl(0.03, 0.002, 0.24, 2.15, 6), STEEL)];
    out.push(...move(spear, new THREE.Matrix4().makeRotationX(-0.07).setPosition(x, 0.04, 0.14)));
  }
  for (let i = 0; i < 3; i++) {
    const x = 0.2 + i * 0.24;
    const sword = [P("metal", box(0.045, 0.82, 0.012, 0, 0.16), STEEL), P("metal", box(0.2, 0.025, 0.03, 0, 0.98), BRASS), P("wood", cyl(0.016, 0.016, 0.16, 1.0, 6), DARK), P("metal", ball(0.024, 1, 1, 1, 0, 1.18, 0), BRASS)];
    out.push(...move(sword, new THREE.Matrix4().makeRotationX(-0.08).setPosition(x, 0, 0.14)));
  }
  return out;
}

function shield(c: string): Part[] {
  const parts = [P("plain", cyl(0.34, 0.34, 0.035, 0, 16), c), P("metal", hoop(0.34, 0.018, 0.016), IRON), P("metal", ball(0.07, 1, 0.6, 1, 0, 0.04, 0), STEEL)];
  return move(parts, new THREE.Matrix4().makeRotationX(Math.PI / 2 - 0.28).setPosition(0, 0.36, 0));
}

function armourStand(): Part[] {
  return [
    P("wood", box(0.5, 0.05, 0.5), DARK),
    P("wood", cyl(0.03, 0.03, 1.5, 0.05, 6), DARK),
    P("wood", box(0.56, 0.05, 0.05, 0, 1.3), DARK),
    P("metal", ball(0.24, 1, 1.25, 0.72, 0, 1.08, 0), IRON),
    P("metal", ball(0.11, 1, 0.5, 1, -0.3, 1.34, 0), IRON),
    P("metal", ball(0.11, 1, 0.5, 1, 0.3, 1.34, 0), IRON),
    P("metal", ball(0.13, 1, 1.05, 1.1, 0, 1.66, 0), IRON),
  ];
}

function anvil(): Part[] {
  return [P("wood", cyl(0.26, 0.24, 0.42, 0, 10), DARK), P("metal", box(0.2, 0.1, 0.3, 0, 0.42), IRON), P("metal", box(0.14, 0.1, 0.2, 0, 0.52), IRON), P("metal", box(0.2, 0.1, 0.5, 0, 0.62), IRON), P("metal", cyl(0.07, 0.01, 0.26, 0, 8).rotateX(Math.PI / 2).translate(0, 0.67, 0.36), IRON)];
}

function grindstone(): Part[] {
  return [P("wood", box(0.08, 0.62, 0.5, -0.14), DARK), P("wood", box(0.08, 0.62, 0.5, 0.14), DARK), P("plain", cyl(0.3, 0.3, 0.11, 0, 18).rotateZ(Math.PI / 2).translate(0.3, 0.62, 0), "#8d8a84"), P("metal", cyl(0.015, 0.015, 0.5).rotateZ(Math.PI / 2).translate(0.25, 0.62, 0), IRON)];
}

function workbench(): Part[] {
  const hammer = [P("wood", cyl(0.014, 0.014, 0.3).rotateZ(Math.PI / 2).translate(0.15, 0.015, 0), PALE), P("metal", box(0.06, 0.06, 0.13, 0.28, -0.015, 0), IRON)];
  return [...longTable(1.5, 0.62), ...shift(hammer, -0.05, 0.78, 0.3), ...shift([P("metal", box(0.03, 0.012, 0.5), STEEL)], 0.1, 0.76, -0.3), ...shift(crate(0.3), -0.02, 0.76, -0.55), ...shift([P("metal", ball(0.13, 1, 1.05, 1.1, 0, 0.13, 0), STEEL)], 0, 0.76, 0.02)];
}

/** Bows hung on pegs and a quiver, backed against −z. */
function bowRack(): Part[] {
  const out: Part[] = [P("wood", box(0.06, 1.5, 0.06, -0.45), DARK), P("wood", box(0.06, 1.5, 0.06, 0.45), DARK), P("wood", box(1.0, 0.05, 0.06, 0, 1.4), OAK)];
  for (let i = 0; i < 3; i++) {
    const bow = new THREE.TorusGeometry(0.55, 0.014, 5, 14, Math.PI * 0.72).rotateZ(Math.PI * 0.64).translate(0.34, 0.72, 0);
    out.push(...shift([P("wood", bow, PALE)], -0.42 + i * 0.26, 0, 0.06 + i * 0.01));
  }
  const arrows = [0, 1, 2, 3, 4].map((i) => P("wood", cyl(0.006, 0.006, 0.75, 0.1, 4).translate((i - 2) * 0.022, 0, (i % 2) * 0.02), PALE));
  out.push(...shift([P("plain", cyl(0.07, 0.085, 0.6, 0, 8), "#6d4a2e"), ...arrows], 0.62, 0, 0.1));
  return out;
}

/** Two posts and a beam with things hung from it, along x. */
function hangingFrame(hung: (i: number) => Part[], n = 5, w = 1.8): Part[] {
  const out: Part[] = [P("wood", cyl(0.045, 0.04, 1.95).translate(-w / 2, 0, 0), DARK), P("wood", cyl(0.045, 0.04, 1.95).translate(w / 2, 0, 0), DARK), P("wood", cyl(0.035, 0.035, w + 0.2).rotateZ(Math.PI / 2).translate(0, 1.9, 0), OAK)];
  for (let i = 0; i < n; i++) {
    const x = -w / 2 + (w / n) * (i + 0.5);
    const drop = 0.2 + rnd(i, 93) * 0.16;
    out.push(P("plain", cyl(0.005, 0.005, drop, 1.9 - drop, 4).translate(x, 0, 0), SACK), ...shift(hung(i), x, 1.9 - drop, 0));
  }
  return out;
}

const ham = (): Part[] => [P("plain", ball(0.11, 0.85, 1.6, 0.7, 0, -0.17, 0), "#8a4a3a")];
const herbs = (): Part[] => [P("plain", cyl(0.02, 0.09, 0.3, -0.3, 6), "#7c8a52")];
const pot = (): Part[] => [P("metal", lathe([[0, -0.2], [0.1, -0.2], [0.13, -0.1], [0.12, 0], [0.125, 0.005]], 10), IRON)];

/** A clay oven with a dark mouth to the front, and its fire. */
function oven(): Part[] {
  return [
    P("plain", box(1.1, 0.45, 1.0), "#8f867a"),
    P("plain", new THREE.SphereGeometry(0.5, 14, 8, 0, Math.PI * 2, 0, Math.PI / 2).scale(1, 0.9, 0.95).translate(0, 0.45, -0.02), "#b08a6a"),
    P("plain", cyl(0.1, 0.08, 0.5, 0.82, 8).translate(0, 0, -0.25), "#9a7a60"),
    P("plain", new THREE.SphereGeometry(0.22, 10, 6, 0, Math.PI * 2, 0, Math.PI / 2).scale(1, 0.95, 0.4).translate(0, 0.45, 0.42), "#1c1512"),
    P("glow", ball(0.1, 1.4, 0.5, 0.5, 0, 0.5, 0.44), EMBER),
  ];
}

/** A pot on three legs over embers. */
function cauldron(): Part[] {
  const legs = [0, 1, 2].map((i) => {
    const a = i * 2.094 + 0.5;
    const g = cyl(0.02, 0.02, 1.25, 0, 5);
    g.applyMatrix4(new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(Math.cos(a) * 0.3, 0, -Math.sin(a) * 0.3)).setPosition(Math.sin(a) * 0.36, 0, Math.cos(a) * 0.36));
    return P("metal", g, IRON);
  });
  return [
    ...legs,
    P("metal", lathe([[0, 0.34], [0.14, 0.34], [0.27, 0.46], [0.29, 0.62], [0.24, 0.72], [0.26, 0.74], [0.22, 0.74], [0.2, 0.66], [0, 0.66]], 14), IRON),
    P("plain", cyl(0.2, 0.2, 0.01, 0.67, 12), "#6f5a2e"),
    P("plain", cyl(0.36, 0.3, 0.07, 0, 9), "#3a3431"),
    P("glow", cyl(0.24, 0.16, 0.04, 0.06, 9), EMBER),
    ...[0, 1, 2].map((i) => P("wood", cyl(0.045, 0.04, 0.5).rotateZ(Math.PI / 2).rotateY(i * 1.05).translate(0, 0.09, 0), DARK)),
  ];
}

function firewood(): Part[] {
  const out: Part[] = [];
  for (let row = 0; row < 3; row++) for (let i = 0; i < 4 - row; i++) out.push(P("wood", cyl(0.07, 0.065, 0.55, 0, 7).rotateX(Math.PI / 2).translate((i - (3 - row) / 2) * 0.15, 0.07 + row * 0.125, -0.27), row % 2 ? OAK : DARK));
  return out;
}

function chest(): Part[] {
  return [
    P("wood", box(0.85, 0.42, 0.5), OAK),
    P("wood", cyl(0.25, 0.25, 0.85, 0, 12).rotateZ(Math.PI / 2).scale(1, 0.62, 1).translate(0.425, 0.42, 0), DARK),
    P("metal", box(0.06, 0.45, 0.52, -0.28), IRON),
    P("metal", box(0.06, 0.45, 0.52, 0.28), IRON),
    P("metal", box(0.09, 0.11, 0.03, 0, 0.36, 0.26), BRASS),
  ];
}

/** A trough of earth with things growing in it, along x. */
function planter(seed: number, l = 1.3): Part[] {
  const out: Part[] = [P("wood", box(l, 0.34, 0.42), DARK), P("plain", box(l - 0.08, 0.03, 0.34, 0, 0.32), "#3b2f24")];
  const n = Math.round(l / 0.16);
  for (let i = 0; i < n; i++) {
    const tall = 0.16 + rnd(seed * 17 + i, 94) * 0.34;
    const x = -l / 2 + (l / n) * (i + 0.5);
    const z = (rnd(seed * 17 + i, 95) - 0.5) * 0.2;
    out.push(P("plain", cyl(0.012, 0.004, tall, 0.34, 4).translate(x, 0, z), LEAF));
    out.push(P("plain", ball(0.09 + rnd(seed * 17 + i, 96) * 0.07, 1, 0.75, 1, x, 0.34 + tall, z), i % 3 ? LEAF : "#6f9440"));
    if (i % 4 === 1) out.push(P("glaze", ball(0.035, 1, 1, 1, x + 0.05, 0.36 + tall * 0.9, z + 0.05), i % 8 === 1 ? "#d9c95a" : "#c96a8a"));
  }
  return out;
}

function highSeat(): Part[] {
  return [P("wood", box(0.62, 0.46, 0.56), DARK), P("wood", box(0.62, 1.25, 0.08, 0, 0.46, -0.24), DARK), P("wood", box(0.08, 0.26, 0.5, -0.31, 0.46), OAK), P("wood", box(0.08, 0.26, 0.5, 0.31, 0.46), OAK), P("plain", box(0.5, 0.05, 0.44, 0, 0.46, 0.03), "#7a2f2a"), P("metal", ball(0.05, 1, 1, 1, -0.27, 1.75, -0.24), BRASS), P("metal", ball(0.05, 1, 1, 1, 0.27, 1.75, -0.24), BRASS)];
}

function banner(c: string): Part[] {
  return [P("wood", cyl(0.03, 0.025, 2.5, 0, 6), DARK), P("wood", cyl(0.018, 0.018, 0.62).rotateZ(Math.PI / 2).translate(0.28, 2.35, 0), DARK), P("plain", box(0.5, 1.25, 0.012, 0.3, 1.08), c), P("plain", box(0.5, 0.06, 0.016, 0.3, 1.05), BRASS)];
}

function rug(l: number, w: number, c: string): Part[] {
  return [P("plain", box(w, 0.012, l), BRASS), P("plain", box(w - 0.16, 0.016, l - 0.16), c), P("plain", box(w - 0.5, 0.019, l - 0.5), "#40211e")];
}

/** A long table laid for company, benches down both sides, along z. */
function feast(l: number): Part[] {
  const out: Part[] = [...longTable(l, 0.85), ...shift(bench(l * 0.86), -0.66, 0, 0), ...shift(bench(l * 0.86), 0.66, 0, 0)];
  const places = Math.max(2, Math.floor(l / 0.6));
  for (let i = 0; i < places; i++) {
    const z = -l / 2 + (l / places) * (i + 0.5);
    out.push(...shift(plate(), -0.25, 0.76, z), ...shift(plate(), 0.25, 0.76, z), ...shift(mug(i % 2 ? DARK : STEEL), -0.08 + (i % 2) * 0.16, 0.76, z + 0.16));
    if (i % 2 === 0) out.push(...shift(candle(), 0, 0.76, z - 0.12));
    else out.push(...shift(i % 4 === 1 ? loaf() : bowl(), 0, 0.76, z - 0.12));
  }
  return out;
}

// ── laying a room out ──────────────────────────────────────────────────────

/** A bed for the night: a blanket on the floor along z, and a roll for the head. */
function bedroll(c: string): Part[] {
  return [P("plain", box(0.7, 0.06, 1.8), c), P("plain", cyl(0.11, 0.11, 0.62, 0, 8).rotateZ(Math.PI / 2).translate(0.31, 0.11, -0.72), SACK), P("plain", ball(0.2, 1, 0.9, 0.8, 0.1, 0.2, 0.75), "#6b5a3e")];
}

/** A slate on an easel, to teach from. */
function slate(): Part[] {
  return [
    P("wood", box(0.05, 1.7, 0.05, -0.45, 0, 0.12), DARK),
    P("wood", box(0.05, 1.7, 0.05, 0.45, 0, 0.12), DARK),
    P("wood", box(0.05, 1.6, 0.05, 0, 0, -0.25), DARK),
    P("wood", box(1.2, 0.9, 0.05, 0, 0.75, 0.14), OAK),
    P("plain", box(1.08, 0.78, 0.02, 0, 0.81, 0.175), "#2b332f"),
  ];
}

const book = (c: string): Part[] => [P("plain", box(0.2, 0.05, 0.27), c), P("plain", box(0.18, 0.035, 0.25, 0.005, 0.008), WAX)];

/** A desk where the place's business is done: ledgers, a candle, a seat behind. */
function desk(): Part[] {
  return [...longTable(1.5, 0.75), ...shift(book("#5d2a22"), -0.4, 0.76, 0.05, 0.2), ...shift(book("#2f4a3a"), -0.36, 0.81, 0.07, -0.3), ...shift(book("#2f3f5e"), 0.1, 0.76, -0.1, 1.2), ...shift(candle(), 0.55, 0.76, 0.1), ...shift(jar("#3a3a44"), 0.4, 0.76, -0.2), ...shift(stool(), 0, 0, -0.7)];
}

/** A stone worn smooth, to sit by. */
function stone(s = 1): Part[] {
  return [P("plain", ball(0.34 * s, 1.2, 0.62, 0.95, 0, 0.17 * s, 0), "#7f8378")];
}

const mat = (c: string): Part[] => [P("plain", cyl(0.36, 0.36, 0.03, 0, 14), c), P("plain", cyl(0.27, 0.27, 0.036, 0, 14), "#c9b98f")];

/** A bowl of coals on three legs. */
function fireBowl(): Part[] {
  return [
    P("metal", lathe([[0, 0.5], [0.28, 0.5], [0.42, 0.72], [0.4, 0.74], [0.26, 0.54], [0, 0.54]], 12), IRON),
    ...[0, 2.1, 4.2].map((a) => P("metal", cyl(0.025, 0.025, 0.56, 0, 5).translate(Math.cos(a) * 0.2, 0, Math.sin(a) * 0.2), IRON)),
    P("glow", ball(0.2, 1, 0.45, 1, 0, 0.66, 0), EMBER),
    P("glow", ball(0.1, 1, 1.5, 1, 0, 0.76, 0), FLAME),
  ];
}

/** A tall post with a garland looped from it: the mark of a place kept for high days. */
function garlandPost(): Part[] {
  const out: Part[] = [P("wood", cyl(0.07, 0.05, 2.3, 0, 7), DARK), P("plain", ball(0.11, 1, 1, 1, 0, 2.36, 0), BRASS)];
  for (let i = 0; i < 7; i++) out.push(P("plain", ball(0.09, 1.3, 0.8, 1.3, Math.sin(i * 2.4) * 0.12, 2.15 - i * 0.2, Math.cos(i * 2.4) * 0.12), i % 3 === 0 ? "#c7633d" : i % 3 === 1 ? LEAF : "#d7b24a"));
  return out;
}

/** A tall stone set on end, each one its own shape. */
function standingStone(seed: number): Part[] {
  const h = 1.5 + rnd(seed, 61) * 0.9;
  const g = new THREE.CylinderGeometry(0.16 + rnd(seed, 62) * 0.06, 0.3 + rnd(seed, 63) * 0.08, h, 6, 3).translate(0, h / 2, 0);
  const at = g.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < at.count; i++) {
    const y = at.getY(i) / h;
    at.setX(i, at.getX(i) * (0.85 + 0.3 * rnd(seed * 31 + Math.round(y * 3), 64)) + y * y * (rnd(seed, 65) - 0.5) * 0.3);
    at.setZ(i, at.getZ(i) * (0.6 + 0.25 * rnd(seed * 37 + Math.round(y * 3), 66)));
  }
  g.computeVertexNormals();
  return [P("plain", g, seed % 2 ? "#3a3d38" : "#454942")];
}

/** A low round plinth of fitted stone, stepped once. */
function plinth(): Part[] {
  return [P("plain", cyl(1.0, 0.95, 0.22, 0, 16), "#3a3d38"), P("plain", cyl(0.62, 0.58, 0.24, 0.22, 14), "#454942")];
}

interface Room {
  cx: number;
  cz: number;
  /** The direction (radians) of the room's back: away from where people come in. */
  back: number;
  /** How far the floor reaches from its middle, that way. */
  reach: (a: number) => number;
  free: (x: number, z: number, clear: number) => boolean;
  out: Record<Bin, THREE.BufferGeometry[]>;
  h: number;
  lit: [number, number, number][];
}

function paint(g: THREE.BufferGeometry, colour: string, vary: number): THREE.BufferGeometry {
  const c = new THREE.Color(colour);
  const k = 0.9 + vary * 0.2;
  const n = (g.attributes.position as THREE.BufferAttribute).count;
  const col = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) col.set([c.r * k, c.g * k, c.b * k], i * 3);
  g.setAttribute("color", new THREE.BufferAttribute(col, 3));
  return g;
}

let stamp = 0;

/** Stand a piece on the floor at a world point, turned to `yaw`. */
function stand(room: Room, parts: Part[], x: number, z: number, yaw: number, s = 1): void {
  const m = new THREE.Matrix4().compose(new THREE.Vector3(x, room.h, z), new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw), new THREE.Vector3(M * s, M * s, M * s));
  const vary = rnd(stamp++, 97);
  for (const p of parts) room.out[p.bin].push(paint(p.g, p.c, vary).applyMatrix4(m));
}

/**
 * Stand a piece against the edge, `turn` of a full turn round from the room's
 * back, its own back to the edge. Tries a little to either side when the spot
 * is a landing or a lamp; gives up rather than block one.
 */
function against(room: Room, turn: number, inset: number, parts: () => Part[], clear = 0.5, spin = 0): boolean {
  for (const nudge of [0, 0.035, -0.035, 0.07, -0.07]) {
    const a = room.back + (turn + nudge) * Math.PI * 2;
    const d = room.reach(a) - inset * M;
    if (d < 0.1) continue;
    const x = room.cx + Math.sin(a) * d;
    const z = room.cz + Math.cos(a) * d;
    if (!room.free(x, z, clear)) continue;
    // Its front (+z) faces the middle.
    stand(room, parts(), x, z, a + Math.PI + spin);
    return true;
  }
  return false;
}

/** Stand a piece `far` of the way out from the middle (0 to 1), `turn` round from the back. */
function inside(room: Room, turn: number, far: number, parts: Part[], spin = 0): [number, number] {
  const a = room.back + turn * Math.PI * 2;
  const d = room.reach(a) * far;
  const x = room.cx + Math.sin(a) * d;
  const z = room.cz + Math.cos(a) * d;
  stand(room, parts, x, z, a + Math.PI + spin);
  return [x, z];
}

const onTable = (things: Part[][], r: number, y = 0.75): Part[] => things.flatMap((t, i) => shift(t, Math.cos(i * 2.4) * r * (0.35 + 0.5 * rnd(i, 98)), y, Math.sin(i * 2.4) * r * (0.35 + 0.5 * rnd(i, 99))));

const LAYOUT: Record<Dress, (room: Room) => void> = {
  tavern(room) {
    const small = room.reach(room.back) < 1.9;
    against(room, 0, 0.75, () => [...shift(keg(), -0.42, 0, 0), ...shift(keg(), 0.42, 0, 0), ...shift(keg(), 0, 0.68, 0)], 0.7);
    against(room, 0.2, 0.5, () => counter(small ? 1.3 : 1.8), 0.6, Math.PI * 0.08);
    against(room, -0.2, 0.42, () => [...barrel(), ...shift(mug(STEEL), 0.05, 0.94, 0.03), ...shift(bottle(AMBER), -0.1, 0.94, -0.05)], 0.4);
    against(room, -0.33, 0.4, () => shelves(1.0, 3, (i) => (i % 3 === 0 ? mug() : bottle(i % 2 ? BOTTLE : AMBER))), 0.5);
    const t = inside(room, 0.5, small ? 0.22 : 0.3, [...roundTable(0.5), ...onTable([mug(), mug(STEEL), bottle(), plate(), candle(), mug()], 0.5)]);
    for (let i = 0; i < 3; i++) stand(room, stool(), t[0] + Math.cos(i * 2.1 + 0.4) * 0.7 * M, t[1] + Math.sin(i * 2.1 + 0.4) * 0.7 * M, i);
    room.lit.push([t[0], room.h + 0.95 * M, t[1]]);
  },
  armoury(room) {
    against(room, 0, 0.3, weaponRack, 0.7);
    against(room, 0.21, 0.4, armourStand, 0.4);
    against(room, -0.2, 0.5, bowRack, 0.5);
    against(room, 0.36, 0.55, workbench, 0.6, Math.PI / 2);
    against(room, -0.36, 0.5, grindstone, 0.4);
    against(room, 0.11, 0.32, () => [...shield("#7a2f2a"), ...shift(shield("#2f4a6b"), 0.3, 0, 0.12, 0.3)], 0.4);
    against(room, -0.1, 0.4, () => [...crate(0.5), ...shift(crate(0.34), 0.05, 0.4, 0, 0.5)], 0.4);
    inside(room, 0.5, 0.18, anvil(), 0.6);
  },
  larder(room) {
    for (const turn of [-0.07, 0, 0.07, 0.14, -0.14]) against(room, turn, 0.42, barrel, 0.38);
    against(room, 0.25, 0.4, () => shelves(1.4, 3, (i) => (i % 4 === 0 ? cheese() : i % 4 === 1 ? jar() : i % 4 === 2 ? jar("#7d8a6a") : loaf())), 0.6);
    against(room, -0.25, 0.5, () => [...sack(), ...shift(sack(), 0.5, 0, 0.1, 0.6), ...shift(sack(), 0.22, 0.42, 0.02, 1.2)], 0.5);
    against(room, 0.36, 0.45, () => [...crate(0.55), ...shift(crate(0.4), 0.02, 0.44, 0, 0.4), ...shift(basket("#b03a2e"), 0.62, 0, 0.1)], 0.5);
    against(room, -0.37, 0.45, () => [...basket("#8fae3c"), ...shift(basket("#b03a2e"), 0.5, 0, 0.05), ...shift(jar(), -0.35, 0, 0.2)], 0.4);
    inside(room, 0.02, 0.05, hangingFrame((i) => (i % 2 ? herbs() : ham())), Math.PI / 2);
  },
  kitchen(room) {
    against(room, 0, 0.7, oven, 0.7);
    against(room, 0.24, 0.5, () => [...longTable(1.5, 0.65), ...onTable([bowl(), loaf(), bowl(), jar(), loaf(), plate()], 0.5, 0.76)], 0.6, Math.PI / 2);
    against(room, -0.22, 0.42, () => [...barrel(), ...shift(firewood(), 0.75, 0, 0.1)], 0.5);
    against(room, -0.36, 0.4, () => shelves(1.2, 3, (i) => (i % 3 === 0 ? bowl() : jar(i % 2 ? CLAY : "#8a8f7a"))), 0.5);
    against(room, 0.38, 0.45, () => [...basket("#c98a2e"), ...shift(sack(), 0.5, 0, 0)], 0.4);
    const c = inside(room, 0.5, 0.12, cauldron());
    inside(room, 0.03, 0.3, hangingFrame((i) => (i % 2 ? pot() : herbs()), 4, 1.4), Math.PI / 2);
    room.lit.push([c[0], room.h + 0.5 * M, c[1]]);
  },
  hall(room) {
    const deep = room.reach(room.back) + room.reach(room.back + Math.PI);
    const l = Math.max(1.6, Math.min(3.4, (deep / M) * 0.5));
    const mid = inside(room, 0.5, 0.06, [...rug(l + 1.1, 2.5, "#7a2f2a"), ...feast(l)]);
    against(room, 0, 0.45, highSeat, 0.5);
    against(room, 0.09, 0.3, () => banner("#2f4a6b"), 0.3);
    against(room, -0.09, 0.3, () => banner("#7a2f2a"), 0.3);
    for (const turn of [0.2, -0.2, 0.38, -0.38]) against(room, turn, 0.3, candleStand, 0.3);
    room.lit.push([mid[0], room.h + 1.1 * M, mid[1]]);
  },
  common(room) {
    const t = inside(room, 0, 0.18, [...roundTable(0.6), ...onTable([mug(), bowl(), candle(), mug(STEEL), plate()], 0.6)]);
    for (let i = 0; i < 4; i++) stand(room, stool(), t[0] + Math.cos(i * 1.57 + 0.3) * 0.85 * M, t[1] + Math.sin(i * 1.57 + 0.3) * 0.85 * M, i);
    against(room, 0.25, 0.3, () => bench(1.6), 0.5, Math.PI / 2);
    against(room, -0.25, 0.45, () => [...crate(0.5), ...shift(barrel(), 0.6, 0, 0.05)], 0.5);
    against(room, 0.1, 0.4, () => jar(), 0.3);
    room.lit.push([t[0], room.h + 0.95 * M, t[1]]);
  },
  // The great room where a whole place does its living: cooking in one quarter, a class in
  // another, its business at the back, travellers' beds by the door, a table in the middle.
  commons(room) {
    const fire = against(room, 0.3, 0.75, oven, 0.7) ? 0.3 : 0.26;
    against(room, 0.22, 0.7, oven, 0.7);
    against(room, 0.38, 0.55, () => [...longTable(1.6, 0.7), ...onTable([bowl(), loaf(), jar(), bowl(), plate(), loaf(), jar("#8a8f7a")], 0.55, 0.76)], 0.6, Math.PI / 2);
    inside(room, 0.3, 0.62, [...cauldron(), ...shift(firewood(), 0.9, 0, 0.2)]);
    // The class: a slate with its back to the wall and three benches before it.
    against(room, -0.3, 0.4, slate, 0.5);
    for (const far of [0.72, 0.6, 0.48]) inside(room, -0.3, far, bench(1.5), Math.PI / 2);
    // The place's business: a desk between two banners.
    against(room, 0, 0.85, desk, 0.6);
    against(room, 0.07, 0.3, () => banner("#2f5a3a"), 0.3);
    against(room, -0.07, 0.3, () => banner("#7a5a2a"), 0.3);
    against(room, -0.13, 0.4, () => shelves(1.2, 3, (i) => (i % 3 === 0 ? jar("#3a3a44") : book(i % 2 ? "#5d2a22" : "#2f3f5e"))), 0.5);
    // Travellers: beds along the wall by the door, their packs beside them.
    for (const turn of [0.4, -0.41, -0.35]) against(room, turn, 0.6, () => [...bedroll(turn > 0 ? "#6f4a3a" : "#4a5a6f"), ...shift(sack(), 0.6, 0, 0.3)], 0.6);
    // And where people meet: a table in the middle, on a rug.
    const t = inside(room, 0.5, 0.05, [...rug(3.4, 3.4, "#2f5a3a"), ...roundTable(0.75), ...onTable([mug(), bowl(), candle(), mug(STEEL), plate(), bottle(), mug()], 0.7)]);
    for (let i = 0; i < 6; i++) stand(room, stool(), t[0] + Math.cos(i * 1.05 + 0.3) * 1.15 * M, t[1] + Math.sin(i * 1.05 + 0.3) * 1.15 * M, i);
    const a = room.back + fire * Math.PI * 2;
    const d = room.reach(a) - 0.75 * M;
    room.lit.push([room.cx + Math.sin(a) * d, room.h + 0.6 * M, room.cz + Math.cos(a) * d]);
  },
  // Somewhere to be still: mats round a stone, a little green, one flame.
  quiet(room) {
    const c = inside(room, 0, 0.3, [...stone(1.2), ...shift(candle(), 0.3, 0, 0.35), ...shift(bowl(), -0.35, 0, 0.3)]);
    for (let i = 0; i < 4; i++) stand(room, mat(i % 2 ? "#6a7f8a" : "#8a6a5a"), c[0] + Math.cos(i * 1.2 + 2.2) * 1.25 * M, c[1] + Math.sin(i * 1.2 + 2.2) * 1.25 * M, i);
    against(room, 0.12, 0.34, () => planter(1, 1.0), 0.5);
    against(room, -0.12, 0.34, () => planter(2, 1.0), 0.5);
    against(room, 0.32, 0.3, () => stone(0.8), 0.3);
    against(room, -0.32, 0.3, () => [...jar("#7d8a6a"), ...shift(candle(), 0.3, 0, 0)], 0.3);
    room.lit.push([c[0], room.h + 0.5 * M, c[1]]);
  },
  // A floor kept for high days and otherwise left alone: a fire bowl, a ring of garlanded posts.
  circle(room) {
    const c = inside(room, 0, 0, fireBowl());
    const far = Math.min(room.reach(room.back), room.reach(room.back + Math.PI / 2)) / M;
    for (let i = 0; i < 6; i++) stand(room, garlandPost(), c[0] + Math.cos(i * 1.047 + 0.5) * far * 0.8 * M, c[1] + Math.sin(i * 1.047 + 0.5) * far * 0.8 * M, i);
    against(room, 0.12, 0.3, () => bench(1.5), 0.5, Math.PI / 2);
    against(room, -0.12, 0.3, () => bench(1.5), 0.5, Math.PI / 2);
    against(room, 0.5, 0.5, () => [...keg(), ...shift(crate(0.45), 0.8, 0, 0)], 0.6);
    room.lit.push([c[0], room.h + 0.8 * M, c[1]]);
  },
  // A ring of standing stones round a plinth, with what people leave there.
  stones(room) {
    const c = inside(room, 0, 0, plinth());
    const far = Math.min(room.reach(room.back), room.reach(room.back + Math.PI / 2), 3.4) * 0.82;
    for (let i = 0; i < 7; i++) {
      const a = room.back + ((i + 0.5) / 7) * Math.PI * 2;
      stand(room, standingStone(i + 3), c[0] + Math.sin(a) * far, c[1] + Math.cos(a) * far, a + rnd(i, 67));
      const near = far * 0.52;
      stand(room, i % 2 ? [...candle(), ...shift(candle(), 0.14, 0, 0.06)] : [...bowl(), ...shift(candle(), 0.2, 0, -0.05)], c[0] + Math.sin(a + 0.3) * near, c[1] + Math.cos(a + 0.3) * near, a);
    }
    for (const turn of [0.42, 0.5, 0.58]) inside(room, turn, Math.min(0.5, (far * 1.3) / Math.max(0.1, room.reach(room.back + turn * Math.PI * 2))), mat(turn === 0.5 ? "#5a4a6a" : "#6a6a5a"));
    against(room, 0.3, 0.5, () => [...barrel(), ...shift(crate(0.45), 0.7, 0, 0.05), ...shift(jar("#3a3a44"), 0.5, 0.45, 0.05)], 0.5);
    against(room, -0.28, 0.5, () => [...sack(), ...shift(sack(), 0.5, 0, 0.1, 0.6), ...shift(barrel(), -0.7, 0, 0)], 0.5);
  },
  garden(room) {
    against(room, 0.1, 0.34, () => planter(1), 0.5);
    against(room, -0.1, 0.34, () => planter(2), 0.5);
    against(room, 0.3, 0.34, () => planter(3, 1.0), 0.5);
    against(room, -0.3, 0.4, chest, 0.5);
    against(room, 0.42, 0.3, () => bench(1.3), 0.5, Math.PI / 2);
    inside(room, 0.5, 0.2, [...basket("#8fae3c"), ...shift(jar("#7d8a6a"), 0.4, 0, 0.1)]);
  },
};

function build(map: MapDef, deck: Deck, dress: Dress, index: number, entry?: [number, number]) {
  const corners = deck.pts.map(([u, v]) => toWorld(map, u, v));
  const [cx, cz] = outlineCentre(map, deck.pts);
  const landings = [...(map.spans ?? []).flatMap((s) => [s.pts[0], s.pts[s.pts.length - 1]]), ...(map.hollow?.doors ?? []).map((d): [number, number] => [d.u, d.v])].map(([u, v]) => toWorld(map, u, v));
  const near = entry ?? landings.filter(([x, z]) => Math.hypot(x - cx, z - cz) < 6).sort((a, b) => Math.hypot(a[0] - cx, a[1] - cz) - Math.hypot(b[0] - cx, b[1] - cz))[0];
  // People come in by the nearest landing, or from the middle of the map: the room's back is the other way.
  const door = near ?? [0, 0];
  const back = Math.atan2(cx - door[0], cz - door[1]);
  const lamps = (map.lamps ?? []).map((l) => toWorld(map, l.u, l.v));
  const reach = (a: number): number => {
    const dx = Math.sin(a);
    const dz = Math.cos(a);
    let best = Infinity;
    for (let i = 0; i < corners.length; i++) {
      const [ax, az] = corners[i];
      const [bx, bz] = corners[(i + 1) % corners.length];
      const ex = bx - ax;
      const ez = bz - az;
      const det = dx * ez - dz * ex;
      if (Math.abs(det) < 1e-9) continue;
      const t = ((ax - cx) * ez - (az - cz) * ex) / det;
      const k = ((ax - cx) * dz - (az - cz) * dx) / det;
      if (t > 0 && k >= 0 && k <= 1) best = Math.min(best, t);
    }
    return Number.isFinite(best) ? best : 0;
  };
  const free = (x: number, z: number, clear: number) => !landings.some(([lx, lz]) => Math.hypot(lx - x, lz - z) < 0.75 + clear * M) && !lamps.some(([lx, lz]) => Math.hypot(lx - x, lz - z) < 0.25 + clear * M);
  const room: Room = { cx, cz, back, reach, free, out: { wood: [], plain: [], metal: [], glaze: [], glow: [] }, h: deck.h, lit: [] };
  stamp = index * 1000;
  LAYOUT[dress](room);
  const merged = (bin: Bin) => (room.out[bin].length ? mergeGeometries(room.out[bin]) : null);
  return { wood: merged("wood"), plain: merged("plain"), metal: merged("metal"), glaze: merged("glaze"), glow: merged("glow"), lit: room.lit };
}

/** A fire's or a candle's light: small by day, the room's light by night. Never a shadow. */
function Glow({ at }: { at: [number, number, number] }) {
  const light = useRef<THREE.PointLight>(null);
  useFrame(({ clock }) => {
    if (!light.current) return;
    const night = 1 - grove.day.value;
    light.current.intensity = (0.5 + 7 * night) * (0.92 + 0.08 * Math.sin(clock.elapsedTime * 9 + at[0] * 7) * Math.sin(clock.elapsedTime * 5.3 + at[2]));
  });
  return <pointLight ref={light} position={at} color="#ffb36a" distance={5} decay={1.6} intensity={0.5} />;
}

function Dressed({ map, deck, dress, index, entry }: { map: MapDef; deck: Deck; dress: Dress; index: number; entry?: [number, number] }) {
  const wood = usePbr("deck", [1, 1]);
  const made = useMemo(() => build(map, deck, dress, index, entry), [map, deck, dress, index, entry]);
  useEffect(
    () => () => {
      for (const g of [made.wood, made.plain, made.metal, made.glaze, made.glow]) g?.dispose();
    },
    [made],
  );
  return (
    <group>
      {made.wood && (
        <mesh geometry={made.wood} castShadow receiveShadow>
          <meshStandardMaterial map={wood.map} normalMap={wood.normalMap} roughness={0.9} vertexColors />
        </mesh>
      )}
      {made.plain && (
        <mesh geometry={made.plain} castShadow receiveShadow>
          <meshStandardMaterial roughness={0.92} vertexColors />
        </mesh>
      )}
      {made.metal && (
        <mesh geometry={made.metal} castShadow receiveShadow>
          <meshStandardMaterial roughness={0.5} metalness={0.7} vertexColors />
        </mesh>
      )}
      {made.glaze && (
        <mesh geometry={made.glaze} castShadow>
          <meshStandardMaterial roughness={0.2} metalness={0.05} vertexColors />
        </mesh>
      )}
      {made.glow && (
        <mesh geometry={made.glow}>
          <meshBasicMaterial vertexColors toneMapped={false} />
        </mesh>
      )}
      {/* One fire's light to a room: every light on the table is paid for by every surface in it. */}
      {made.lit.slice(0, 1).map((at, i) => (
        <Glow key={i} at={at} />
      ))}
    </group>
  );
}

/** The room inside the great wall, as a floor to furnish: its plan drawn in clear of the buttresses. */
function hallFloor(map: MapDef): Deck | null {
  const wall = map.hollow?.dress ? wallPlan(map) : null;
  if (!wall) return null;
  const pts: [number, number][] = [];
  for (let i = 0; i < 40; i++) {
    const [x, z] = wallPoint({ ...wall, a: wall.a - 1.5, b: wall.b - 1.5 }, (i / 40) * Math.PI * 2);
    pts.push([x / map.w + 0.5, z / map.h + 0.5]);
  }
  // Furniture stands on the boards where there are boards, and on the ground itself where there are none.
  return { pts, h: (map.hollow?.up ?? 0) + (map.hollow?.boards ? 0.04 : 0) };
}

/** Every furnished floor on the map. */
export function Dressing({ map }: { map: MapDef }) {
  const hall = useMemo(() => hallFloor(map), [map]);
  // The great room is furnished from where a party arrives in it, when the map says where that is.
  const entry = useMemo(() => (map.landing ? toWorld(map, map.landing[0], map.landing[1]) : undefined), [map]);
  return (
    <>
      {(map.decks ?? []).map((d, i) => (d.dress ? <Dressed key={i} map={map} deck={d} dress={d.dress} index={i} /> : null))}
      {hall && map.hollow?.dress && <Dressed map={map} deck={hall} dress={map.hollow.dress} index={90} entry={entry} />}
    </>
  );
}
