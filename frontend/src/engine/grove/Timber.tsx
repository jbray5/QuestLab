import { useTexture } from "@react-three/drei";
import { useEffect, useMemo } from "react";
import * as THREE from "three";

import type { Deck, MapDef, Span } from "../maps";
import { spanHeight, toWorld } from "../maps";
import { usePbr } from "../materials";
import { limbGeometry, mergeGeometries, outlineCentre, outlineShape } from "./geom";
import { rnd } from "./shader";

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

function DeckFloor({ map, deck, index, picture, onClick }: { map: MapDef; deck: Deck; index: number; picture: THREE.Texture | null; onClick: (p: THREE.Vector3) => void }) {
  const wood = usePbr("deck", [1, 1]);
  const bark = usePbr("bark", [1, 1]);
  const { slab, top, posts, rope, rails } = useMemo(() => {
    const shape = outlineShape(map, deck.pts);
    const slab = scaleUv(new THREE.ExtrudeGeometry(shape, { depth: THICK, bevelEnabled: true, bevelSize: 0.025, bevelThickness: 0.025, bevelSegments: 1, curveSegments: 4 }), 1 / PLANK, rnd(index, 4) * 0.5 - 0.25);
    // The picture again, at height, for the painted look: the shape's own
    // coordinates are world x and −z, which is the picture turned upside down.
    const top = new THREE.ShapeGeometry(shape);
    const uv = top.attributes.uv as THREE.BufferAttribute;
    for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) / map.w + 0.5, uv.getY(i) / map.h + 0.5);
    uv.needsUpdate = true;

    const feet = deck.posts === false ? [] : postFeet(map, deck);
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
    return { slab, top, posts, rope: ropeParts.length ? mergeGeometries(ropeParts) : null, rails: railParts.length ? mergeGeometries(railParts) : null };
  }, [map, deck, index]);
  useEffect(
    () => () => {
      slab.dispose();
      top.dispose();
      posts?.dispose();
      rope?.dispose();
      rails?.dispose();
    },
    [slab, top, posts, rope, rails],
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

/** A point along a span, at its height. */
function spanPoint(map: MapDef, s: Span, t: number): THREE.Vector3 {
  const pts = s.pts.map(([u, v]) => toWorld(map, u, v));
  let total = 0;
  for (let i = 1; i < pts.length; i++) total += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
  let want = t * total;
  for (let i = 1; i < pts.length; i++) {
    const len = Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
    if (want <= len || i === pts.length - 1) {
      const k = len > 1e-6 ? Math.min(1, want / len) : 0;
      return new THREE.Vector3(pts[i - 1][0] + (pts[i][0] - pts[i - 1][0]) * k, spanHeight(s, t), pts[i - 1][1] + (pts[i][1] - pts[i - 1][1]) * k);
    }
    want -= len;
  }
  return new THREE.Vector3(pts[0][0], s.h0, pts[0][1]);
}

function SpanBuilt({ map, span, index }: { map: MapDef; span: Span; index: number }) {
  const wood = usePbr("deck", [1, 1]);
  const bark = usePbr("bark", [1, 1]);
  const { timber, body } = useMemo(() => {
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
    return { timber: parts.length ? scaleUv(mergeGeometries(parts), 1.4) : null, body };
  }, [map, span, index]);
  useEffect(
    () => () => {
      timber?.dispose();
      body?.dispose();
    },
    [timber, body],
  );
  return (
    <group>
      {body && (
        <mesh geometry={body} castShadow receiveShadow>
          <meshStandardMaterial map={bark.map} normalMap={bark.normalMap} roughnessMap={bark.roughnessMap} roughness={1} color="#9a9084" />
        </mesh>
      )}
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
