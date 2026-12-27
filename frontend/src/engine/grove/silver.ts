import * as THREE from "three";

import { mergeGeometries } from "./geom";

/**
 * A large open lantern of worked silver (Plan 162), built from nothing but
 * turned and drawn metal: a stepped foot, a drum, a cradle with an empty hollow
 * in it, a cage of bowed rods with no glass, a cap, and clockwork on top.
 *
 * The drum carries up to two small carved panels, on opposite sides, each with
 * a different abstract figure cut into it. They are returned apart from the
 * body so a table can fill one of them in.
 *
 * Everything is written in units of the lantern's own height (it stands 1.2
 * tall, its foot on y = 0), and is scaled by whoever stands it.
 */
const BRIGHT = "#d3d8df";
const WORN = "#8f959d";
const DEEP = "#4a4e55";

function tint(g: THREE.BufferGeometry, colour: string): THREE.BufferGeometry {
  const c = new THREE.Color(colour);
  const n = (g.attributes.position as THREE.BufferAttribute).count;
  const col = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) col.set([c.r, c.g, c.b], i * 3);
  g.setAttribute("color", new THREE.BufferAttribute(col, 3));
  return g;
}

const turned = (pts: [number, number][], seg = 28) => new THREE.LatheGeometry(pts.map(([r, y]) => new THREE.Vector2(r, y)), seg);
const ring = (r: number, y: number, tube: number, seg = 28) => new THREE.TorusGeometry(r, tube, 6, seg).rotateX(Math.PI / 2).translate(0, y, 0);
const rod = (pts: THREE.Vector3[], r: number) => new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 14, r, 5, false);

/** A toothed wheel lying flat, its middle at the origin. */
function wheel(r: number, thick: number, teeth: number): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [new THREE.CylinderGeometry(r, r, thick, 20), new THREE.CylinderGeometry(r * 0.28, r * 0.28, thick * 1.8, 10)];
  for (let i = 0; i < teeth; i++) {
    const a = (i / teeth) * Math.PI * 2;
    parts.push(new THREE.BoxGeometry(r * 0.22, thick, r * 0.2).translate(r * 1.06, 0, 0).rotateY(a));
  }
  // Spokes show as dark cut-outs would: four shallow slots pressed into the face.
  return mergeGeometries(parts);
}

/** The line of a carved figure on a flat panel, in the panel's own plane (x across, y up), as tubes. */
function cut(lines: [number, number][][], r: number): THREE.BufferGeometry {
  return mergeGeometries(lines.map((l) => new THREE.TubeGeometry(new THREE.CatmullRomCurve3(l.map(([x, y]) => new THREE.Vector3(x, y, 0))), 24, r, 5, false)));
}

/** Two figures that are nothing but shape: a coil that ends in a fork, and three bars crossed by a bent stroke. */
const FIGURES: [number, number][][][] = [
  [
    Array.from({ length: 15 }, (_, i): [number, number] => {
      const a = i * 0.62;
      const d = 0.006 + i * 0.0036;
      return [Math.cos(a) * d - 0.004, Math.sin(a) * d];
    }),
    [[0.045, -0.022], [0.06, -0.046]],
    [[0.045, -0.022], [0.03, -0.05]],
  ],
  [
    [[-0.05, 0.034], [0.012, 0.04], [0.05, 0.028]],
    [[-0.052, 0.002], [0.0, 0.006], [0.05, -0.004]],
    [[-0.046, -0.032], [0.008, -0.03], [0.048, -0.04]],
    [[-0.02, 0.056], [-0.03, 0.01], [0.004, -0.014], [0.018, -0.058]],
  ],
];

export interface Silver {
  /** Everything but the carved figures, coloured by vertex. */
  body: THREE.BufferGeometry;
  /** Each carved figure, standing where it is cut. */
  figures: THREE.BufferGeometry[];
  /** The first figure again, as it is when filled in: the same lines, brimming. */
  full: THREE.BufferGeometry | null;
  /** How high the middle of the open cage is, where its light burns. */
  heart: number;
}

export function silverLantern(marks: number): Silver {
  const parts: THREE.BufferGeometry[] = [];
  const add = (g: THREE.BufferGeometry, colour = BRIGHT) => parts.push(tint(g, colour));
  // Foot and drum.
  add(turned([[0, 0], [0.34, 0], [0.34, 0.025], [0.3, 0.04], [0.285, 0.07], [0.25, 0.085], [0.25, 0.1], [0, 0.1]]), WORN);
  add(turned([[0.245, 0.1], [0.245, 0.3], [0.265, 0.31], [0.265, 0.33], [0, 0.33]]));
  add(ring(0.247, 0.125, 0.012), WORN);
  add(ring(0.247, 0.285, 0.012), WORN);
  // The cradle: a boss with a hollow pressed into its top, empty.
  add(turned([[0.13, 0.33], [0.115, 0.4], [0.085, 0.41], [0.07, 0.4], [0.062, 0.375], [0.04, 0.36], [0, 0.356]], 20));
  add(turned([[0.07, 0.401], [0.062, 0.376], [0.04, 0.361], [0, 0.357]], 20).translate(0, 0.001, 0), DEEP);
  // The cage: eight rods bowed outward, no glass between them, with two hoops.
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2 + 0.39;
    const at = (r: number, y: number) => new THREE.Vector3(Math.sin(a) * r, y, Math.cos(a) * r);
    add(rod([at(0.25, 0.33), at(0.275, 0.45), at(0.285, 0.6), at(0.265, 0.75), at(0.21, 0.84)], 0.011));
  }
  add(ring(0.284, 0.55, 0.008), WORN);
  add(ring(0.272, 0.72, 0.008), WORN);
  // The cap, open underneath.
  add(turned([[0.225, 0.83], [0.23, 0.85], [0.19, 0.89], [0.12, 0.925], [0.075, 0.94], [0.075, 0.955], [0, 0.955]]));
  // Clockwork on the cap: two wheels meshed, a third stood on edge, a cradle of three hoops round a bead, a spindle.
  add(wheel(0.105, 0.016, 14).translate(-0.03, 0.966, 0.01), WORN);
  add(wheel(0.058, 0.016, 9).translate(0.128, 0.972, -0.02));
  add(wheel(0.07, 0.014, 10).rotateX(Math.PI / 2).translate(-0.075, 1.04, -0.045), WORN);
  add(new THREE.CylinderGeometry(0.012, 0.016, 0.2, 8).translate(0, 1.06, 0));
  for (const [tx, tz] of [[0, 0], [Math.PI / 2, 0], [Math.PI / 2, Math.PI / 2.6]] as const) add(new THREE.TorusGeometry(0.058, 0.0045, 5, 24).rotateX(tx).rotateY(tz).translate(0, 1.115, 0));
  add(new THREE.SphereGeometry(0.02, 10, 8).translate(0, 1.115, 0), WORN);
  add(new THREE.ConeGeometry(0.012, 0.05, 8).translate(0, 1.195, 0));
  // An arm and its weight, and a small catch: the kind of thing a hand is meant to set.
  add(rod([new THREE.Vector3(0.02, 0.99, 0.06), new THREE.Vector3(0.09, 1.03, 0.1), new THREE.Vector3(0.15, 1.01, 0.09)], 0.006));
  add(new THREE.SphereGeometry(0.017, 8, 6).translate(0.15, 1.01, 0.09), WORN);
  add(new THREE.BoxGeometry(0.03, 0.03, 0.014).translate(-0.12, 0.975, 0.07));
  // The carved panels: a sunk field on the drum, on opposite sides, and the figure cut in each.
  const figures: THREE.BufferGeometry[] = [];
  let full: THREE.BufferGeometry | null = null;
  for (let i = 0; i < Math.min(2, Math.max(0, Math.round(marks))); i++) {
    const turn = new THREE.Matrix4().makeRotationY(i * Math.PI).multiply(new THREE.Matrix4().makeTranslation(0, 0.205, 0.2462));
    add(new THREE.CylinderGeometry(0.078, 0.078, 0.004, 24).rotateX(Math.PI / 2).applyMatrix4(turn), BRIGHT);
    add(new THREE.TorusGeometry(0.078, 0.005, 5, 24).applyMatrix4(turn), WORN);
    figures.push(cut(FIGURES[i], 0.0048).translate(0, 0, 0.004).applyMatrix4(turn));
    if (i === 0) full = cut(FIGURES[i], 0.0085).scale(1, 1, 0.5).translate(0, 0, 0.0045).applyMatrix4(turn);
  }
  return { body: mergeGeometries(parts), figures, full, heart: 0.6 };
}
