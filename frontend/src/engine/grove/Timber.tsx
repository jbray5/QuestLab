import { useTexture } from "@react-three/drei";
import { useEffect, useMemo } from "react";
import * as THREE from "three";

import type { Deck, MapDef, Span, WallPlan } from "../maps";
import { toWorld } from "../maps";
import { usePbr } from "../materials";
import { boughHeading, limbGeometry, mergeGeometries, outlineCentre, outlineShape, spanPoint, wallPlan, wallToward } from "./geom";
import { moss, noise2, rnd, seeThrough } from "./shader";

/**
 * What is built of wood (Plan 149): the raised floors, the posts under them,
 * the rope along their edges, and the ladders, stairs and bridges between
 * heights. The floors' outlines and heights come from the map's scene data;
 * everything else here is how such a floor would be put up.
 */
const PLANK = 2.2; // world units one turn of the plank texture covers
const THICK = 0.16;

/** Scale every texture coordinate of a geometry. */
function scaleUv(g: THREE.BufferGeometry, k: number, turn = 0): THREE.BufferGeometry {
  const uv = g.attributes.uv as THREE.BufferAttribute;
  const c = Math.cos(turn);
  const s = Math.sin(turn);
  for (let i = 0; i < uv.count; i++) {
    const x = uv.getX(i) * k;
    const y = uv.getY(i) * k;
    uv.setXY(i, x * c - y * s, x * s + y * c);
  }
  uv.needsUpdate = true;
  return g;
}

/** A round pole between two points. */
function pole(a: THREE.Vector3, b: THREE.Vector3, r: number, radial = 7): THREE.BufferGeometry {
  const len = a.distanceTo(b);
  const g = new THREE.CylinderGeometry(r, r, len, radial, 1);
  const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), b.clone().sub(a).normalize());
  g.applyQuaternion(q);
  g.translate((a.x + b.x) / 2, (a.y + b.y) / 2, (a.z + b.z) / 2);
  return g;
}

/** A board between two points: `w` across, `t` thick, lying flat. */
function board(a: THREE.Vector3, b: THREE.Vector3, w: number, t: number): THREE.BufferGeometry {
  const len = a.distanceTo(b);
  const g = new THREE.BoxGeometry(w, t, len);
  const dir = b.clone().sub(a).normalize();
  const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), dir);
  g.applyQuaternion(q);
  g.translate((a.x + b.x) / 2, (a.y + b.y) / 2, (a.z + b.z) / 2);
  return g;
}

/** Where posts go: every corner of a plain outline, six round a curved one, each stepped in from the edge. */
function postFeet(map: MapDef, deck: Deck): [number, number][] {
  const [cx, cz] = outlineCentre(map, deck.pts);
  const step = deck.pts.length > 8 ? Math.ceil(deck.pts.length / 6) : 1;
  const feet: [number, number][] = [];
  for (let i = 0; i < deck.pts.length; i += step) {
    const [x, z] = toWorld(map, deck.pts[i][0], deck.pts[i][1]);
    const d = Math.hypot(x - cx, z - cz) || 1;
    const inset = Math.min(0.32, d * 0.25);
    feet.push([x - ((x - cx) / d) * inset, z - ((z - cz) / d) * inset]);
  }
  return feet;
}

/**
 * What holds up a floor that is part of the tree: one mass of living wood from
 * under its boards, drawing in as it goes, back into the great wall if the
 * wall is near and down into the floor if it is not. And a lip of the same
 * wood grown round its edge.
 */
function grownUnder(map: MapDef, deck: Deck, index: number): THREE.BufferGeometry {
  const [cx, cz] = outlineCentre(map, deck.pts);
  const corners = deck.pts.map(([u, v]) => toWorld(map, u, v));
  // Even points round the outline, however many corners it has.
  const ring: [number, number][] = [];
  const per = Math.max(1, Math.round(28 / corners.length));
  corners.forEach(([x, z], i) => {
    const [nx, nz] = corners[(i + 1) % corners.length];
    for (let k = 0; k < per; k++) ring.push([x + ((nx - x) * k) / per, z + ((nz - z) * k) / per]);
  });
  const wall = wallPlan(map);
  const to = wall ? wallToward(wall, cx, cz) : null;
  const reach = to ? Math.hypot(to[0] - cx, to[1] - cz) : Infinity;
  const far = Math.max(...corners.map(([x, z]) => Math.hypot(x - cx, z - cz)));
  const lip = limbGeometry(
    [...ring, ring[0], ring[1]].map(([x, z]) => new THREE.Vector3(cx + (x - cx) * 1.02, deck.h - 0.1, cz + (z - cz) * 1.02)),
    0.2,
    0.2,
    { radial: 8, squash: 0.8, grain: 1.2, seed: 70 + index, knots: 0.3 },
  );
  // A floor up in a tree is carried on a bough of it.
  if (wall && map.hollow?.thick && reach < far + 7 && deck.h > 1) {
    const bowl = massUnder(ring, cx, cz, deck.h, new THREE.Vector3(cx, deck.h - 0.95, cz), index);
    return mergeGeometries([bowl, lip, ...boughUnder(map, deck, index, wall, ring, far)]);
  }
  // Into the wall when it is within reach; otherwise straight down.
  const home = to && reach < far + 4.5 ? new THREE.Vector3(to[0], Math.max(0.3, deck.h * 0.2), to[1]) : new THREE.Vector3(cx, -0.3, cz);
  return mergeGeometries([massUnder(ring, cx, cz, deck.h, home, index), lip]);
}

/**
 * The bough a floor rides on: out of the trunk under the doorway, along under
 * the bridge (the bridge is its back), under the floor, and up past the far
 * edge to its end. Fingers of it come up round the floor's edge and hold it.
 */
function boughUnder(map: MapDef, deck: Deck, index: number, wall: WallPlan, ring: [number, number][], far: number): THREE.BufferGeometry[] {
  const [cx, cz] = outlineCentre(map, deck.pts);
  const { span, from, ux, uz } = boughHeading(map, deck, wall, far);
  const R0 = 1.12;
  const R1 = 0.2;
  const squash = 0.82;
  // Where its back has to come to, point by point; its middle is set under that once its girth there is known.
  const tops: THREE.Vector3[] = [];
  if (span) {
    const a = spanPoint(map, span, 0);
    const l = Math.hypot(wall.ox - a.x, wall.oz - a.z) || 1;
    tops.push(new THREE.Vector3(a.x + ((wall.ox - a.x) / l) * 1.8, a.y - 0.5, a.z + ((wall.oz - a.z) / l) * 1.8));
    for (const t of [0, 0.3, 0.65, 1]) tops.push(spanPoint(map, span, t).add(new THREE.Vector3(0, -0.06, 0)));
  } else {
    const l = Math.hypot(wall.ox - from.x, wall.oz - from.z) || 1;
    tops.push(new THREE.Vector3(from.x + ((wall.ox - from.x) / l) * 1.8, deck.h - 0.9, from.z + ((wall.oz - from.z) / l) * 1.8));
    tops.push(new THREE.Vector3(from.x, deck.h - 0.6, from.z));
  }
  const under = deck.h - THICK - 0.04;
  tops.push(new THREE.Vector3(cx, under, cz));
  tops.push(new THREE.Vector3(cx + ux * far * 0.85, under + 0.05, cz + uz * far * 0.85));
  tops.push(new THREE.Vector3(cx + ux * (far + 0.75), deck.h + 0.55, cz + uz * (far + 0.75)));
  tops.push(new THREE.Vector3(cx + ux * (far + 1.1), deck.h + 1.7, cz + uz * (far + 1.1)));
  const along: number[] = [0];
  for (let i = 1; i < tops.length; i++) along.push(along[i - 1] + tops[i].distanceTo(tops[i - 1]));
  const centre = tops.map((p, i) => {
    const r = R0 + (R1 - R0) * (along[i] / along[along.length - 1]);
    return new THREE.Vector3(p.x, p.y - r * squash * 0.94, p.z);
  });
  const parts = [limbGeometry(centre, R0, R1, { radial: 14, squash, grain: 1.7, seed: 60 + index, knots: 0.22, closed: true })];
  const count = 6;
  for (let f = 0; f < count; f++) {
    const [ex, ez] = ring[Math.floor(((f + 0.5) / count) * ring.length) % ring.length];
    // Not across the way in.
    if (Math.hypot(ex - from.x, ez - from.z) < 1.4) continue;
    const ox = ex - cx;
    const oz = ez - cz;
    const tall = 0.5 + 0.55 * rnd(index * 19 + f, 7);
    parts.push(
      limbGeometry(
        [
          new THREE.Vector3(cx + ox * 0.2, under - 0.55, cz + oz * 0.2),
          new THREE.Vector3(cx + ox * 0.72, under - 0.34, cz + oz * 0.72),
          new THREE.Vector3(cx + ox * 1.06, deck.h - 0.14, cz + oz * 1.06),
          new THREE.Vector3(cx + ox * 1.09, deck.h + tall * 0.6, cz + oz * 1.09),
          new THREE.Vector3(cx + ox * 1.0, deck.h + tall, cz + oz * 1.0),
        ],
        0.36,
        0.07,
        { radial: 8, grain: 1.2, seed: 80 + index * 7 + f, knots: 0.25, closed: true },
      ),
    );
  }
  return parts;
}

/** A mass of living wood from under a floor's boards, drawing in as it goes down to `home`. */
function massUnder(ring: [number, number][], cx: number, cz: number, top: number, home: THREE.Vector3, index: number): THREE.BufferGeometry {
  const deck = { h: top };
  const levels = 7;
  const pos: number[] = [];
  const uv: number[] = [];
  const idx: number[] = [];
  for (let j = 0; j <= levels; j++) {
    const k = j / levels;
    // It holds the floor's shape a little way, then draws in fast.
    const draw = Math.pow(k, 1.7);
    const y = deck.h - THICK * 0.5 - (deck.h - THICK * 0.5 - home.y) * Math.pow(k, 1.15);
    for (let i = 0; i <= ring.length; i++) {
      const [x, z] = ring[i % ring.length];
      const swell = 1.03 + 0.1 * (noise2(i * 0.9 + index * 7, j * 1.3, 9) - 0.5) + 0.06 * Math.sin(i * 1.7 + j);
      const px = cx + (x - cx) * swell;
      const pz = cz + (z - cz) * swell;
      const keep = j === levels ? 0.12 : 1 - draw * 0.86;
      pos.push(home.x + (px - home.x) * keep, y, home.z + (pz - home.z) * keep);
      uv.push((i / ring.length) * 6, k * 2.2);
    }
  }
  const row = ring.length + 1;
  for (let j = 0; j < levels; j++) {
    for (let i = 0; i < ring.length; i++) {
      const a = j * row + i;
      const b = a + row;
      idx.push(a, a + 1, b, a + 1, b + 1, b);
    }
  }
  const under = new THREE.BufferGeometry();
  under.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  under.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
  under.setIndex(idx);
  under.computeVertexNormals();
  return under;
}

/**
 * A way through a great branch: the branch hollow, its top opened so the table
 * can be seen walking through it, and hoops of its wood left standing over.
 */
function tunnel(line: THREE.Vector3[], sideOf: (i: number) => THREE.Vector3, half: number, index: number): THREE.BufferGeometry[] {
  const n = line.length - 1;
  const first = Math.round(n * 0.1);
  const last = Math.round(n * 0.9);
  const R = Math.max(1.0, half * 1.65);
  const LOW = -0.5; // tucked into the bough underneath
  const HIGH = 0.82; // where the top is opened
  const K = 6;
  const up = new THREE.Vector3(0, 1, 0);
  const at = (i: number, sign: number, th: number, grow = 1) => {
    const swell = grow * (1 + 0.16 * (noise2(i * 0.3 + index * 5, th * 1.6 + sign * 3, 12) - 0.5));
    return new THREE.Vector3(line[i].x, line[i].y + 0.26, line[i].z).addScaledVector(sideOf(i), sign * R * Math.cos(th) * swell).addScaledVector(up, R * Math.sin(th) * swell);
  };
  const parts: THREE.BufferGeometry[] = [];
  for (const sign of [-1, 1]) {
    const pos: number[] = [];
    const uv: number[] = [];
    const idx: number[] = [];
    for (let i = first; i <= last; i++) {
      for (let k = 0; k <= K; k++) {
        const p = at(i, sign, LOW + ((HIGH - LOW) * k) / K);
        pos.push(p.x, p.y, p.z);
        uv.push((k / K) * 1.2, i * 0.16);
      }
    }
    const row = K + 1;
    for (let i = 0; i < last - first; i++) {
      for (let k = 0; k < K; k++) {
        const a = i * row + k;
        const b = a + row;
        if (sign > 0) idx.push(a, b, a + 1, a + 1, b, b + 1);
        else idx.push(a, a + 1, b, a + 1, b + 1, b);
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
    g.setIndex(idx);
    g.computeVertexNormals();
    parts.push(g);
    // The opened edge, rounded over.
    const edge: THREE.Vector3[] = [];
    for (let i = first; i <= last; i += 2) edge.push(at(i, sign, HIGH));
    parts.push(limbGeometry(edge, 0.1, 0.1, { radial: 6, grain: 1.1, seed: index * 23 + sign, knots: 0.3, closed: true }));
  }
  // Hoops left standing: one at each mouth and one every so often between.
  const hoops = Math.max(2, Math.round((last - first) / 7) + 1);
  for (let h = 0; h < hoops; h++) {
    const i = Math.round(first + ((last - first) * h) / (hoops - 1));
    const hoop: THREE.Vector3[] = [];
    for (let k = 0; k <= 10; k++) hoop.push(at(i, 1, LOW + ((Math.PI - 2 * LOW) * k) / 10, 1.04));
    const r = h === 0 || h === hoops - 1 ? 0.17 : 0.12;
    parts.push(limbGeometry(hoop, r, r, { radial: 7, grain: 1.1, seed: index * 29 + h, knots: 0.3, closed: true }));
  }
  return parts;
}

function DeckFloor({ map, deck, index, picture, onClick }: { map: MapDef; deck: Deck; index: number; picture: THREE.Texture | null; onClick: (p: THREE.Vector3) => void }) {
  const wood = usePbr("deck", [1, 1]);
  const bark = usePbr("bark", [1, 1]);
  const { slab, top, posts, grown, rope, rails } = useMemo(() => {
    const shape = outlineShape(map, deck.pts);
    const slab = scaleUv(new THREE.ExtrudeGeometry(shape, { depth: THICK, bevelEnabled: true, bevelSize: 0.025, bevelThickness: 0.025, bevelSegments: 1, curveSegments: 4 }), 1 / PLANK, rnd(index, 4) * 0.5 - 0.25);
    // The picture again, at height, for the painted look: the shape's own
    // coordinates are world x and −z, which is the picture turned upside down.
    const top = new THREE.ShapeGeometry(shape);
    const uv = top.attributes.uv as THREE.BufferAttribute;
    for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) / map.w + 0.5, uv.getY(i) / map.h + 0.5);
    uv.needsUpdate = true;

    const feet = deck.posts === false || deck.hang || deck.grown ? [] : postFeet(map, deck);
    const grown = deck.grown ? grownUnder(map, deck, index) : null;
    const posts = feet.length
      ? mergeGeometries(
          feet.flatMap(([x, z], i) => {
            const lean = 0.06;
            const foot = new THREE.Vector3(x + (rnd(index * 31 + i, 1) - 0.5) * lean, -0.1, z + (rnd(index * 31 + i, 2) - 0.5) * lean);
            const head = new THREE.Vector3(x, deck.h - THICK, z);
            const mid = foot.clone().lerp(head, 0.5);
            const parts = [limbGeometry([foot, mid, head], 0.13, 0.1, { radial: 8, grain: 0.9, seed: index * 7 + i, knots: 0.1 })];
            // A brace from each post up to the floor's middle, the way a platform is kept from racking.
            if (deck.h > 1.2) {
              const [cx, cz] = outlineCentre(map, deck.pts);
              const low = foot.clone().lerp(head, 0.45);
              const high = new THREE.Vector3(x + (cx - x) * 0.45, deck.h - THICK, z + (cz - z) * 0.45);
              parts.push(limbGeometry([low, low.clone().lerp(high, 0.5), high], 0.06, 0.05, { radial: 6, grain: 0.9, seed: index * 11 + i, knots: 0.08 }));
            }
            return parts;
          }),
        )
      : null;

    // Rope along the edges, on short stanchions — left open wherever a ladder, a stair or a bridge lands.
    const landings = (map.spans ?? []).flatMap((s) => [s.pts[0], s.pts[s.pts.length - 1]]).map(([u, v]) => toWorld(map, u, v));
    const corners = deck.pts.map(([u, v]) => toWorld(map, u, v));
    const railParts: THREE.BufferGeometry[] = [];
    const ropeParts: THREE.BufferGeometry[] = [];
    const stand = 0.62;
    const stride = deck.pts.length > 8 ? Math.ceil(deck.pts.length / 8) : 1;
    const stops: [number, number][] = [];
    for (let i = 0; i < corners.length; i += stride) stops.push(corners[i]);
    stops.forEach(([x, z], i) => {
      const [nx, nz] = stops[(i + 1) % stops.length];
      const open = landings.some(([lx, lz]) => {
        // Distance from the landing to this edge.
        const dx = nx - x;
        const dz = nz - z;
        const k = Math.min(1, Math.max(0, ((lx - x) * dx + (lz - z) * dz) / (dx * dx + dz * dz || 1)));
        return Math.hypot(lx - (x + dx * k), lz - (z + dz * k)) < 0.9;
      });
      railParts.push(pole(new THREE.Vector3(x, deck.h, z), new THREE.Vector3(x, deck.h + stand, z), 0.035, 6));
      if (open) return;
      const a = new THREE.Vector3(x, deck.h + stand - 0.04, z);
      const b = new THREE.Vector3(nx, deck.h + stand - 0.04, nz);
      const sag = a.clone().lerp(b, 0.5);
      sag.y -= Math.min(0.16, a.distanceTo(b) * 0.06);
      ropeParts.push(new THREE.TubeGeometry(new THREE.QuadraticBezierCurve3(a, sag, b), 10, 0.014, 5));
    });
    if (deck.hang) {
      // Hung from the bough overhead: a rope from each corner, leaning in as it climbs, and
      // two beams under the boards for the ropes to carry.
      const [cx, cz] = outlineCentre(map, deck.pts);
      const up = deck.hang;
      stops.forEach(([x, z]) => {
        const low = new THREE.Vector3(x, deck.h - THICK, z);
        const high = new THREE.Vector3(x + (cx - x) * 0.62, up, z + (cz - z) * 0.62);
        ropeParts.push(pole(low, high, 0.022, 5));
      });
      let far = 0;
      let along = new THREE.Vector3(1, 0, 0);
      corners.forEach(([x, z]) => {
        const d = Math.hypot(x - cx, z - cz);
        if (d > far) {
          far = d;
          along = new THREE.Vector3(x - cx, 0, z - cz).normalize();
        }
      });
      const across = new THREE.Vector3(-along.z, 0, along.x);
      for (const s of [-0.45, 0.45]) {
        const mid = new THREE.Vector3(cx, deck.h - THICK - 0.09, cz).addScaledVector(across, far * s);
        railParts.push(pole(mid.clone().addScaledVector(along, -far * 0.98), mid.clone().addScaledVector(along, far * 0.98), 0.075, 7));
      }
    }
    return { slab, top, posts, grown, rope: ropeParts.length ? mergeGeometries(ropeParts) : null, rails: railParts.length ? mergeGeometries(railParts) : null };
  }, [map, deck, index]);
  const living = useMemo(
    () =>
      // A mass of wood this size hides whoever stands behind it: it opens where the camera is looking.
      // Only what stands above the boards: the bough underneath hides nobody.
      seeThrough(moss(new THREE.MeshStandardMaterial({ map: bark.map, normalMap: bark.normalMap, roughnessMap: bark.roughnessMap, normalScale: new THREE.Vector2(1.6, 1.6), roughness: 1, side: THREE.DoubleSide, color: "#a1978a" }), 0.6, "#34421a"), { above: deck.h + 0.1 }),
    [bark, deck.h],
  );
  useEffect(() => () => living.dispose(), [living]);
  useEffect(
    () => () => {
      slab.dispose();
      top.dispose();
      posts?.dispose();
      grown?.dispose();
      rope?.dispose();
      rails?.dispose();
    },
    [slab, top, posts, grown, rope, rails],
  );

  const click = (e: { stopPropagation: () => void; point: THREE.Vector3 }) => {
    e.stopPropagation();
    onClick(e.point);
  };
  return (
    <group>
      <mesh geometry={slab} rotation={[-Math.PI / 2, 0, 0]} position={[0, deck.h - THICK - 0.025, 0]} castShadow receiveShadow onClick={click}>
        <meshStandardMaterial map={wood.map} normalMap={wood.normalMap} roughnessMap={wood.roughnessMap} roughness={1} color="#b9ab98" />
      </mesh>
      {picture && (
        <mesh geometry={top} rotation={[-Math.PI / 2, 0, 0]} position={[0, deck.h + 0.004, 0]} receiveShadow onClick={click}>
          <meshStandardMaterial map={picture} roughness={0.92} metalness={0} />
        </mesh>
      )}
      {posts && (
        <mesh geometry={posts} castShadow receiveShadow>
          <meshStandardMaterial map={bark.map} normalMap={bark.normalMap} roughnessMap={bark.roughnessMap} roughness={1} color="#8d8377" />
        </mesh>
      )}
      {grown && <mesh geometry={grown} material={living} castShadow receiveShadow />}
      {rails && (
        <mesh geometry={rails} castShadow>
          <meshStandardMaterial map={wood.map} roughness={1} color="#7d6f5e" />
        </mesh>
      )}
      {rope && (
        <mesh geometry={rope} castShadow>
          <meshStandardMaterial color="#9c8a63" roughness={1} />
        </mesh>
      )}
    </group>
  );
}

function SpanBuilt({ map, span, index }: { map: MapDef; span: Span; index: number }) {
  const wood = usePbr("deck", [1, 1]);
  const bark = usePbr("bark", [1, 1]);
  const { timber, body, shell } = useMemo(() => {
    const n = Math.max(2, Math.round(alongLength(map, span) * 4));
    const line = Array.from({ length: n + 1 }, (_, i) => spanPoint(map, span, i / n));
    const sideOf = (i: number) => {
      const a = line[Math.max(0, i - 1)];
      const b = line[Math.min(n, i + 1)];
      const d = new THREE.Vector3(b.x - a.x, 0, b.z - a.z).normalize();
      return new THREE.Vector3(-d.z, 0, d.x);
    };
    const parts: THREE.BufferGeometry[] = [];
    let body: THREE.BufferGeometry | null = null;
    const half = span.w / 2;
    if (span.kind === "ladder") {
      // Two rails and a rung every foot and a half, leaning from one height to the other.
      const a = line[0];
      const b = line[n];
      const side = sideOf(Math.floor(n / 2));
      for (const s of [-1, 1]) parts.push(pole(a.clone().addScaledVector(side, s * half * 0.8), b.clone().addScaledVector(side, s * half * 0.8), 0.04, 6));
      const rungs = Math.max(2, Math.round(a.distanceTo(b) / 0.3));
      for (let i = 1; i < rungs; i++) {
        const p = a.clone().lerp(b, i / rungs);
        parts.push(pole(p.clone().addScaledVector(side, -half * 0.86), p.clone().addScaledVector(side, half * 0.86), 0.024, 5));
      }
    } else if (span.kind === "stairs") {
      const steps = Math.max(2, Math.round(line[0].distanceTo(line[n]) / 0.34));
      for (const s of [-1, 1]) parts.push(board(line[0].clone().addScaledVector(sideOf(0), s * half * 0.9), line[n].clone().addScaledVector(sideOf(n), s * half * 0.9), 0.06, 0.2));
      for (let i = 0; i <= steps; i++) {
        const p = spanPoint(map, span, i / steps);
        const side = sideOf(Math.round((i / steps) * n));
        parts.push(board(p.clone().addScaledVector(side, -half), p.clone().addScaledVector(side, half), 0.3, 0.05));
      }
    } else {
      // A bridge: one great length of living wood, wider than it is deep, with boards let into its back to walk on.
      const centre = line.map((p) => new THREE.Vector3(p.x, p.y - half * 0.42, p.z));
      body = limbGeometry(centre, half * 1.02, half * 1.02, { radial: 12, squash: 0.5, grain: 1.5, seed: 40 + index, knots: 0.16 });
      const treads = Math.max(3, Math.round(alongLength(map, span) / 0.42));
      for (let i = 1; i < treads; i++) {
        const t = i / treads;
        const p = spanPoint(map, span, t);
        const side = sideOf(Math.round(t * n));
        const wide = half * (0.72 + 0.1 * rnd(index * 13 + i, 5));
        const g = board(p.clone().addScaledVector(side, -wide), p.clone().addScaledVector(side, wide), 0.3, 0.045);
        g.translate(0, 0.02, 0);
        parts.push(g);
      }
    }
    const shell = span.kind === "bridge" && span.cover ? mergeGeometries(tunnel(line, sideOf, half, index)) : null;
    return { timber: parts.length ? scaleUv(mergeGeometries(parts), 1.4) : null, body, shell };
  }, [map, span, index]);
  useEffect(
    () => () => {
      timber?.dispose();
      body?.dispose();
      shell?.dispose();
    },
    [timber, body, shell],
  );
  // A hollow branch is opened the way the great wall is: the side toward the camera is cut down to a low rim.
  const living = useMemo(() => {
    const low = Math.min(span.h0 ?? 0, span.h1 ?? 0);
    const barked = () => moss(new THREE.MeshStandardMaterial({ map: bark.map, normalMap: bark.normalMap, roughnessMap: bark.roughnessMap, normalScale: new THREE.Vector2(1.6, 1.6), roughness: 1, side: THREE.DoubleSide, color: "#9a9084" }), 0.5, "#34421a");
    return { body: barked(), shell: seeThrough(barked(), { above: low + 0.55, size: 4, crisp: true }) };
  }, [bark, span]);
  useEffect(
    () => () => {
      living.body.dispose();
      living.shell.dispose();
    },
    [living],
  );
  return (
    <group>
      {body && <mesh geometry={body} material={living.body} castShadow receiveShadow />}
      {shell && <mesh geometry={shell} material={living.shell} castShadow receiveShadow />}
      {timber && (
        <mesh geometry={timber} castShadow receiveShadow>
          <meshStandardMaterial map={wood.map} normalMap={wood.normalMap} roughnessMap={wood.roughnessMap} roughness={1} color="#a89a86" />
        </mesh>
      )}
    </group>
  );
}

/** A span's length over the ground, in world units. */
function alongLength(map: MapDef, s: Span): number {
  const pts = s.pts.map(([u, v]) => toWorld(map, u, v));
  let total = 0;
  for (let i = 1; i < pts.length; i++) total += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
  return total;
}

function PictureDecks({ map, url, onClick }: { map: MapDef; url: string; onClick: (p: THREE.Vector3) => void }) {
  const loaded = useTexture(url);
  const picture = useMemo(() => {
    const c = loaded.clone();
    c.colorSpace = THREE.SRGBColorSpace;
    c.anisotropy = 8;
    c.needsUpdate = true;
    return c;
  }, [loaded]);
  return (
    <>
      {(map.decks ?? []).map((d, i) => (
        <DeckFloor key={i} map={map} deck={d} index={i} picture={picture} onClick={onClick} />
      ))}
    </>
  );
}

/** Every raised floor and every way between heights. With `painted`, each floor carries its piece of the picture. */
export function Timber({ map, painted, onClick }: { map: MapDef; painted: boolean; onClick: (p: THREE.Vector3) => void }) {
  return (
    <>
      {painted && map.url ? (
        <PictureDecks map={map} url={map.url} onClick={onClick} />
      ) : (
        (map.decks ?? []).map((d, i) => <DeckFloor key={i} map={map} deck={d} index={i} picture={null} onClick={onClick} />)
      )}
      {(map.spans ?? []).map((s, i) => (
        <SpanBuilt key={i} map={map} span={s} index={i} />
      ))}
    </>
  );
}
