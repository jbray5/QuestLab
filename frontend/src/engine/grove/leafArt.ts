import * as THREE from "three";

import { rnd } from "./shader";

/**
 * Leaf pictures, composed in the browser from one sheet of photographed leaves
 * (Plan 149). The sheet (`/engine/tex/leaves.png`, Poly Haven, CC0) holds eight
 * single leaves. A canopy is not drawn leaf by leaf: it is drawn as sprays (a
 * twig with a dozen leaves) and strands (a long hanging stem), each one card.
 * Composing them here keeps one small download and lets every card be made of
 * real leaves.
 */

/** Where each leaf sits on the sheet, as fractions: [x0, y0, x1, y1]. Stems point down. */
const LEAVES: [number, number, number, number][] = [
  [0.165, 0.021, 0.336, 0.391],
  [0.362, 0.033, 0.48, 0.359],
  [0.518, 0.049, 0.647, 0.361],
  [0.694, 0.021, 0.814, 0.413],
  [0.018, 0.63, 0.18, 0.999],
  [0.217, 0.578, 0.353, 0.999],
  [0.423, 0.603, 0.56, 0.999],
];

type Sheet = HTMLImageElement | HTMLCanvasElement | ImageBitmap;

function canvas(w: number, h: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  const ctx = c.getContext("2d", { willReadFrequently: true });
  if (!ctx) throw new Error("no 2d context");
  return [c, ctx];
}

/**
 * The sheet at a few brightnesses, made once each. A canvas filter per leaf is
 * the obvious way to shade one and costs seconds over a thousand leaves; four
 * filtered copies of the sheet cost nothing after the first.
 */
const SHADES = [0.6, 0.85, 1, 1.14];
const shaded = new WeakMap<object, HTMLCanvasElement[]>();

function sheetAt(sheet: Sheet, shade: number): HTMLCanvasElement {
  let set = shaded.get(sheet);
  if (!set) {
    set = SHADES.map((k) => {
      const [c, ctx] = canvas(sheet.width, sheet.height);
      ctx.filter = `brightness(${k})`;
      ctx.drawImage(sheet, 0, 0);
      return c;
    });
    shaded.set(sheet, set);
  }
  let best = 0;
  for (let i = 1; i < SHADES.length; i++) if (Math.abs(SHADES[i] - shade) < Math.abs(SHADES[best] - shade)) best = i;
  return set[best];
}

/** Draw one leaf with its stem end at (x, y), pointing along `angle` (0 is up the canvas), `len` pixels long. */
function leaf(ctx: CanvasRenderingContext2D, sheet: Sheet, which: number, x: number, y: number, angle: number, len: number, shade = 1): void {
  const [x0, y0, x1, y1] = LEAVES[which % LEAVES.length];
  const sw = (x1 - x0) * sheet.width;
  const sh = (y1 - y0) * sheet.height;
  const w = (len * sw) / sh;
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(angle);
  ctx.drawImage(sheetAt(sheet, shade), x0 * sheet.width, y0 * sheet.height, sw, sh, -w / 2, -len, w, len);
  ctx.restore();
}

/**
 * A canvas as a texture that mips cleanly: wherever the canvas is empty the
 * colour is set to leaf green (with no alpha), so a card's edge fades to green
 * and not to a dark fringe.
 */
function finish(c: HTMLCanvasElement, ctx: CanvasRenderingContext2D): THREE.DataTexture {
  const { width: w, height: h } = c;
  const src = ctx.getImageData(0, 0, w, h).data;
  const out = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      // Texture rows run bottom-up.
      const o = ((h - 1 - y) * w + x) * 4;
      const a = src[i + 3];
      if (a < 10) {
        out[o] = 62;
        out[o + 1] = 84;
        out[o + 2] = 38;
        out[o + 3] = 0;
      } else {
        // The canvas stores colour multiplied by alpha; undo it.
        out[o] = Math.min(255, (src[i] * 255) / a);
        out[o + 1] = Math.min(255, (src[i + 1] * 255) / a);
        out[o + 2] = Math.min(255, (src[i + 2] * 255) / a);
        out[o + 3] = a;
      }
    }
  }
  const tex = new THREE.DataTexture(out, w, h, THREE.RGBAFormat);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  return tex;
}

/** A spray: a twig rising from the bottom of the card with leaves either side and a few at its tip. */
export function sprayTexture(sheet: Sheet, seed = 1): THREE.DataTexture {
  const S = 512;
  const [c, ctx] = canvas(S, S);
  const twig: [number, number][] = [];
  for (let i = 0; i <= 12; i++) {
    const k = i / 12;
    twig.push([S * (0.5 + 0.1 * Math.sin(k * 2.4 + seed) * k), S * (0.98 - 0.72 * k)]);
  }
  ctx.strokeStyle = "#4a3b26";
  ctx.lineCap = "round";
  for (let i = 1; i < twig.length; i++) {
    ctx.lineWidth = 7 * (1 - i / twig.length) + 2;
    ctx.beginPath();
    ctx.moveTo(twig[i - 1][0], twig[i - 1][1]);
    ctx.lineTo(twig[i][0], twig[i][1]);
    ctx.stroke();
  }
  // Back leaves first and darker, so the spray has depth of its own.
  for (let layer = 0; layer < 2; layer++) {
    for (let i = 1; i < twig.length; i++) {
      for (const side of [-1, 1]) {
        const r = rnd(i * 7 + layer * 31 + (side > 0 ? 3 : 0), seed);
        if (r < 0.18) continue;
        const angle = side * (0.75 + 0.5 * rnd(i + layer * 9, seed + 2)) + (rnd(i, seed + 5) - 0.5) * 0.3;
        const len = S * (0.2 + 0.13 * rnd(i * 3 + layer, seed + 3)) * (1 - 0.25 * (i / twig.length));
        leaf(ctx, sheet, Math.floor(r * 97), twig[i][0], twig[i][1], angle, len, layer === 0 ? 0.62 : 0.92 + 0.2 * rnd(i, seed + 8));
      }
    }
  }
  const tip = twig[twig.length - 1];
  for (let i = 0; i < 3; i++) leaf(ctx, sheet, i + seed, tip[0], tip[1], (i - 1) * 0.5, S * 0.24, 1.05);
  return finish(c, ctx);
}

/** A strand: a long stem hanging from the top of the card, small leaves drooping off it along its whole length. */
export function strandTexture(sheet: Sheet, seed = 1): THREE.DataTexture {
  const W = 192;
  const H = 1024;
  const [c, ctx] = canvas(W, H);
  // Three stems to a card, each wandering its own way, so one card is a hank and not a ribbon.
  for (let stem = 0; stem < 3; stem++) {
    const x0 = W * (0.28 + 0.22 * stem);
    const reach = H * (0.7 + 0.28 * rnd(stem, seed + 9));
    const xAt = (y: number) => x0 + W * 0.07 * Math.sin(y * 0.009 + seed + stem * 2.1);
    ctx.strokeStyle = "#5b5a2c";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(xAt(0), 0);
    for (let y = 0; y <= reach; y += 16) ctx.lineTo(xAt(y), y);
    ctx.stroke();
    const n = Math.round(reach / 13);
    for (let layer = 0; layer < 2; layer++) {
      for (let i = 0; i < n; i++) {
        const y = reach * (0.01 + 0.98 * (i / n));
        const side = i % 2 === 0 ? -1 : 1;
        // Hanging: each leaf points down and a little out.
        const angle = Math.PI + side * (0.25 + 0.4 * rnd(i + layer * 50 + stem * 300, seed + 1));
        const len = W * (0.2 + 0.13 * rnd(i * 5 + layer + stem * 70, seed + 2));
        leaf(ctx, sheet, Math.floor(rnd(i + stem * 40, seed + layer) * 97), xAt(y), y, angle, len, layer === 0 ? 0.6 : 0.9 + 0.22 * rnd(i, seed + 4));
      }
    }
  }
  return finish(c, ctx);
}

/** One leaf alone, for the ones that fall. */
export function singleLeafTexture(sheet: Sheet): THREE.DataTexture {
  const [c, ctx] = canvas(64, 128);
  leaf(ctx, sheet, 2, 32, 126, 0, 124, 1.05);
  return finish(c, ctx);
}

/** A soft shaft of light: bright down its middle, gone at its edges, fading out toward the ground. */
export function shaftTexture(): THREE.CanvasTexture {
  const [c, ctx] = canvas(64, 256);
  const img = ctx.createImageData(64, 256);
  for (let y = 0; y < 256; y++) {
    for (let x = 0; x < 64; x++) {
      const across = Math.exp(-Math.pow((x - 31.5) / 13, 2));
      const k = y / 255; // 0 at the top
      const down = Math.min(1, k * 6) * Math.pow(1 - k, 0.8);
      const streak = 0.75 + 0.25 * rnd(x, 3);
      const v = Math.round(255 * across * down * streak);
      const o = (y * 64 + x) * 4;
      img.data[o] = img.data[o + 1] = img.data[o + 2] = v;
      img.data[o + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.NoColorSpace;
  return tex;
}

/** A round soft glow, for a lamp's halo. */
export function glowTexture(): THREE.CanvasTexture {
  const [c, ctx] = canvas(128, 128);
  const g = ctx.createRadialGradient(64, 64, 0, 64, 64, 64);
  g.addColorStop(0, "rgba(255,255,255,1)");
  g.addColorStop(0.18, "rgba(255,255,255,0.55)");
  g.addColorStop(0.5, "rgba(255,255,255,0.12)");
  g.addColorStop(1, "rgba(255,255,255,0)");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 128, 128);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/** A tuft of grass, drawn: a fan of blades from the middle of the card's foot, dark at the root and pale at the tip. */
export function grassTexture(seed = 1): THREE.DataTexture {
  const S = 256;
  const [c, ctx] = canvas(S, S);
  const blades = 30;
  for (let i = 0; i < blades; i++) {
    const k = rnd(i, seed);
    const x0 = S * (0.5 + (rnd(i, seed + 1) - 0.5) * 0.42);
    const lean = (rnd(i, seed + 2) - 0.5) * 2;
    const tall = S * (0.42 + 0.56 * rnd(i, seed + 3)) * (1 - 0.3 * Math.abs(lean));
    const x1 = x0 + lean * S * 0.3;
    const y1 = S - tall;
    const half = 3 + 3.5 * rnd(i, seed + 4);
    // The blade bows the way it leans.
    const cx = x0 + lean * S * 0.06;
    const cy = S - tall * 0.6;
    const dry = k > 0.86;
    const g = ctx.createLinearGradient(0, S, 0, y1);
    const shade = 0.75 + 0.5 * rnd(i, seed + 5);
    const mix = (a: number, b: number, c2: number) => `rgb(${Math.round(a * shade)},${Math.round(b * shade)},${Math.round(c2 * shade)})`;
    g.addColorStop(0, mix(30, 46, 18));
    g.addColorStop(0.45, dry ? mix(112, 112, 52) : mix(62, 92, 32));
    g.addColorStop(1, dry ? mix(168, 158, 84) : mix(118, 148, 58));
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.moveTo(x0 - half, S);
    ctx.quadraticCurveTo(cx - half * 0.7, cy, x1, y1);
    ctx.quadraticCurveTo(cx + half * 0.7, cy, x0 + half, S);
    ctx.closePath();
    ctx.fill();
  }
  return finish(c, ctx);
}
