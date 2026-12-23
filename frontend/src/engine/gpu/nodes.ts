import { BackSide, Color, DoubleSide, type Material, type MeshStandardMaterial, type Texture, type Vector3 } from "three";
import {
  bool,
  clamp,
  diffuseColor,
  dot,
  float,
  floor,
  Fn,
  fract,
  instanceIndex,
  materialAO,
  materialColor,
  materialEmissive,
  materialRoughness,
  max,
  mix,
  mod,
  modelPosition,
  normalMap,
  normalViewGeometry,
  normalWorldGeometry,
  positionGeometry,
  positionLocal,
  positionView,
  positionWorld,
  pow,
  screenCoordinate,
  screenUV,
  sin,
  cos,
  smoothstep,
  step,
  texture,
  time,
  uniform,
  uv,
  vec2,
  vec3,
  vec4,
} from "three/tsl";
import { AdditiveBlending, MeshBasicNodeMaterial, type Node as GpuNode } from "three/webgpu";

import { type Free, grove, type SeeOptions, twins } from "../grove/shader";

/**
 * The engine's own shaders, written again for the WebGPU renderer (Plan 151).
 *
 * The WebGL renderer takes a patch as edited shader text (`onBeforeCompile`); the WebGPU one
 * ignores that and builds a material from nodes. It turns each stock material into its node
 * twin by copying every property across, so a node set on the stock material rides along. Each
 * patch in `grove/shader.ts` therefore gets a twin here that sets the matching node, and one
 * material serves both renderers. The two materials that were shader text from end to end (the
 * sky and a flame) get a node material here instead.
 *
 * Importing this file registers the twins. It is fetched only when the WebGPU renderer is asked
 * for, so the WebGL table does not carry the node library.
 */
type Node = ReturnType<typeof float>;
type Pair = GpuNode<"vec2">;
type Mask = ReturnType<typeof bool>;
type Noded = Material & { colorNode?: Node | null; roughnessNode?: Node | null; normalNode?: Node | null; emissiveNode?: Node | null; aoNode?: Node | null; positionNode?: Node | null; maskNode?: Mask | null; maskShadowNode?: Mask | null; aoMap?: unknown };

/** A number the frame loop keeps in a plain `{ value }`, as a uniform that follows it. */
const follow = (from: { value: number }): Node => uniform(0).onRenderUpdate(() => from.value) as unknown as Node;

twins.on = true;

const see = uniform(grove.see.value);
const day = follow(grove.day);

twins.see = (mat: Material, opts: SeeOptions) => {
  const m = mat as Noded;
  const above = opts.above;
  const near = opts.near ?? 0;
  const size = opts.size ?? 1;
  const crisp = !!opts.crisp;
  // Whatever stands between the camera and what it is looking at steps aside: a soft-edged
  // window through it, dithered, so the table is never lost behind its own scenery.
  const p = screenUV.mul(2).sub(1);
  const away = positionView.z.negate();
  const nearer = smoothstep(see.z.sub(crisp ? 1.4 : 0.6), see.z.sub(crisp ? 1.8 : 2.6), away);
  let open: Node = float(1).sub(smoothstep(see.x.mul(size), see.y.mul(size), p.length())).mul(nearer).mul(see.w) as Node;
  if (above !== undefined) open = open.mul(smoothstep(above, above + (crisp ? 0.3 : 2.5), positionWorld.y)) as Node;
  if (near > 0) open = max(open, float(1).sub(smoothstep(near * 0.45, near, away))) as Node;
  const dither = crisp ? float(0.5) : fract(float(52.9829189).mul(fract(dot(screenCoordinate.xy, vec2(0.06711056, 0.00583715)))));
  const stays = open.lessThanEqual(dither);
  m.maskNode = (m.maskNode ? m.maskNode.and(stays) : stays) as unknown as Mask;
  // The window is the camera's. From the sun's side the thing is all there, and so is its shadow.
  m.maskShadowNode = bool(true) as unknown as Mask;
};

twins.thinShadow = (mat: Material, share: number) => {
  // In the sun's picture, keep a scatter of the card's points; the shadow's blur turns that into a lighter shade.
  const scatter = fract(float(52.9829189).mul(fract(dot(screenCoordinate.xy, vec2(0.06711056, 0.00583715)))));
  (mat as Noded).maskShadowNode = scatter.lessThan(share) as unknown as Mask;
};

twins.moss = (mat: Material, amount: number, tint: string) => {
  const m = mat as Noded;
  const green = new Color(tint);
  const before = vec4((m.colorNode ?? materialColor) as Node);
  const p = positionWorld.xz.mul(0.9);
  const patchy = float(0.5)
    .add(sin(p.x.mul(1.7).add(sin(p.y.mul(2.3)))).mul(0.25))
    .add(sin(p.y.mul(3.1).add(sin(p.x.mul(1.3)).mul(2))).mul(0.25));
  const lum = dot(before.rgb, vec3(0.3, 0.6, 0.1));
  // The WebGL patch reads the bark's bumped normal; this one reads the smooth face under it, since a
  // node material settles its colour before its normal map.
  const k = smoothstep(0.3, 0.8, normalWorldGeometry.y.add(patchy.sub(0.5).mul(0.7)).add(lum.sub(0.25).mul(0.8))).mul(amount);
  m.colorNode = vec4(mix(before.rgb, vec3(green.r, green.g, green.b).mul(lum.mul(2.4).add(0.45)), k), before.a) as unknown as Node;
  m.roughnessNode = mix((m.roughnessNode ?? materialRoughness) as Node, float(1), k) as unknown as Node;
};

twins.upLit = (mat: Material) => {
  (mat as Noded).normalNode = normalViewGeometry as unknown as Node;
};

/** How free of its fixing a vertex is, for each kind of card the wind moves. */
const FREE: Record<Free, () => Node> = {
  top: () => uv().y as Node,
  hang: () => pow(float(1).sub(uv().y), 1.6) as Node,
  blade: () => uv().y.mul(uv().y) as Node,
  stem: () => clamp(positionGeometry.y.mul(2.2), 0, 1) as Node,
};

twins.wind = (mat: Material, free: Free, reach: number, speed: number) => {
  // By the time a node material asks, an instance is already in its place, so the push is in the
  // mesh's own space and each instance takes its beat from its number.
  const beat = fract(sin(float(instanceIndex).mul(12.9898)).mul(43758.5453)).mul(40).add(modelPosition.x.mul(0.37)).add(modelPosition.z.mul(0.29));
  const t = time.mul(speed);
  const loose = FREE[free]();
  const gust = float(0.6).add(sin(t.mul(0.31).add(positionLocal.x.mul(0.08)).add(positionLocal.z.mul(0.05))).mul(0.4));
  const dx = sin(t.mul(0.9).add(beat)).add(sin(t.mul(2.3).add(beat.mul(1.7))).mul(0.35)).mul(reach).mul(loose).mul(gust);
  const dz = cos(t.mul(0.7).add(beat.mul(1.3))).add(sin(t.mul(2.9).add(beat)).mul(0.3)).mul(reach * 0.7).mul(loose).mul(gust);
  (mat as Noded).positionNode = positionLocal.add(vec3(dx, 0, dz)) as unknown as Node;
};

twins.translucent = (mat: Material, amount: number) => {
  const m = mat as Noded;
  m.emissiveNode = vec3((m.emissiveNode ?? materialEmissive) as Node).add(diffuseColor.rgb.mul(amount).mul(day)) as unknown as Node;
};

twins.shade = (mat: Material, keep: number) => {
  const m = mat as Noded;
  // The light that arrives from all round is what "occlusion" scales, so that is where indoors goes.
  const before = (m.aoNode ?? (m.aoMap ? materialAO : float(1))) as Node;
  m.aoNode = before.mul(keep) as Node;
};

twins.ground = (mat: MeshStandardMaterial, g) => {
  const m = mat as MeshStandardMaterial & Noded;
  // A texture's own repeat, which a stock material applies for itself and a node asked directly does not.
  const tiled = (t: Texture) => uv().mul(vec2(t.repeat.x, t.repeat.y)).add(vec2(t.offset.x, t.offset.y));
  const at = positionGeometry.xy.div(vec2(g.size.x, g.size.y)).add(0.5);
  const mask = texture(g.mask, clamp(at, 0, 1));
  const inside = step(0, at.x).mul(step(at.x, 1)).mul(step(0, at.y)).mul(step(at.y, 1));
  const here = tiled(m.map!);
  const grass = mix(texture(m.map!, here), texture(m.map!, here.mul(0.37).add(0.31)), 0.35);
  const earth = texture(g.soil.map, here.mul(1.37));
  // The earth wins first in the hollows of the grass: a ragged edge, not a gradient.
  const k = smoothstep(0.38, 0.62, mask.r.mul(inside).add(earth.g.sub(grass.g).mul(0.5)));
  const worn = mix(float(0.7), float(1.14), mix(float(0.5), mask.g, inside)).mul(float(1).sub(mask.b.mul(0.55).mul(inside)));
  const both = mix(grass, earth.mul(vec4(0.82, 0.78, 0.72, 1)), k);
  const tint = uniform(m.color) as unknown as ReturnType<typeof vec3>;
  m.colorNode = vec4(tint.mul(both.rgb).mul(worn), 1) as unknown as Node;
  const bumps = tiled(m.normalMap!);
  m.normalNode = normalMap(mix(texture(m.normalMap!, bumps), texture(g.soil.normalMap, bumps.mul(1.37)), k), vec2(m.normalScale.x, m.normalScale.y)) as unknown as Node;
  const rough = tiled(m.roughnessMap!);
  m.roughnessNode = mix(texture(m.roughnessMap!, rough).g, texture(g.soil.roughnessMap, rough.mul(1.37)).g, k).mul(m.roughness) as unknown as Node;
};

twins.fall = (mat: Material, top: number) => {
  // The leaves' places are plain moves, so where one hangs is where it is less its own shape.
  const hung = positionLocal.sub(positionGeometry);
  const seed = fract(sin(dot(hung.xz, vec2(12.9898, 78.233))).mul(43758.5453));
  const t = time.mul(seed.mul(0.5).add(0.55)).add(seed.mul(97));
  const a1 = t.mul(1.9).add(seed.mul(6.28));
  const a2 = t.mul(1.3);
  const p0 = positionGeometry;
  const p1 = vec3(p0.x, p0.y.mul(cos(a1)).sub(p0.z.mul(sin(a1))), p0.y.mul(sin(a1)).add(p0.z.mul(cos(a1))));
  const p2 = vec3(p1.x.mul(cos(a2)).add(p1.z.mul(sin(a2))), p1.y, p1.x.negate().mul(sin(a2)).add(p1.z.mul(cos(a2))));
  const drift = vec3(sin(t.mul(0.9).add(seed.mul(20))).mul(0.7), mod(t.mul(0.55), top).negate(), cos(t.mul(0.7).add(seed.mul(31))).mul(0.6));
  (mat as Noded).positionNode = hung.add(p2).add(drift) as unknown as Node;
};

twins.sky = (u: { horizon: Color; zenith: Color; glow: Color; sun: Vector3 }) => {
  const m = new MeshBasicNodeMaterial({ side: BackSide, depthWrite: false, fog: false, toneMapped: false });
  // Haze at the horizon (the fog's own colour, so the far wood melts into it), clearer overhead,
  // and a warm bloom round where the light comes from.
  const dir = positionLocal.normalize();
  const toward = max(0, dot(dir, uniform(u.sun)));
  m.colorNode = mix(uniform(u.horizon), uniform(u.zenith), pow(clamp(dir.y, 0, 1), 0.55)).add(uniform(u.glow).mul(pow(toward, 6).mul(0.35).add(pow(toward, 48).mul(0.5))));
  return m;
};

twins.flame = (colour: string, seed: number) => {
  const m = new MeshBasicNodeMaterial({ transparent: true, depthWrite: false, blending: AdditiveBlending, side: DoubleSide, toneMapped: false });
  const tint = new Color(colour);
  // Value noise, three octaves — enough for fire at table distance.
  const hash = (p: Pair): Node => fract(sin(dot(p, vec2(127.1, 311.7)).add(seed)).mul(43758.5453)) as Node;
  const noise = (p: Pair): Node => {
    const i = vec2(floor(p));
    const f0 = vec2(fract(p));
    const f = vec2(f0.mul(f0).mul(vec2(3).sub(f0.mul(2))));
    return mix(mix(hash(i), hash(vec2(i.add(vec2(1, 0)))), f.x), mix(hash(vec2(i.add(vec2(0, 1)))), hash(vec2(i.add(vec2(1, 1)))), f.x), f.y) as Node;
  };
  const fbm = (p: Pair): Node => noise(p).mul(0.5).add(noise(vec2(p.mul(2.1).add(7))).mul(0.25)).add(noise(vec2(p.mul(4.3).add(19))).mul(0.125)) as Node;
  m.colorNode = Fn(() => {
    const at = uv();
    const t = time.add(seed);
    // The flame's body: a teardrop, wide at the base, narrowing to the tip, that the noise gnaws at.
    const x = at.x.sub(0.5).mul(2).toVar();
    const y = at.y.toVar();
    const n = fbm(vec2(x.mul(2.2).add(seed), y.mul(3).sub(t.mul(2.4))));
    const n2 = fbm(vec2(x.mul(4).sub(seed), y.mul(5).sub(t.mul(3.6))));
    const width = float(0.85).mul(float(1).sub(y)).mul(y.sqrt().mul(0.45).add(0.55)).add(0.02).toVar();
    const edge = x.abs().add(n.sub(0.5).mul(0.55).mul(y.add(0.3))).add(n2.sub(0.5).mul(0.18)).toVar();
    // Fade at the tip and a little at the base, so it never cuts off square.
    const body = smoothstep(width, width.sub(0.28), edge).mul(smoothstep(1, 0.72, y)).mul(smoothstep(0, 0.08, y)).toVar();
    body.lessThanEqual(0.003).discard();
    // Core to edge: white-hot, then the torch's colour, then a deep red rim. Past white for the bloom.
    const core = smoothstep(width.mul(0.9), 0, edge).mul(float(1).sub(y.mul(0.6))).toVar();
    const hot = mix(vec3(tint.r, tint.g, tint.b).mul(0.8), vec3(1, 0.93, 0.75), core);
    const col = mix(vec3(0.6, 0.12, 0.02), hot, smoothstep(0, 0.35, body));
    return vec4(col.mul(core.mul(1.6).add(1.6)).mul(body), body);
  })();
  return m;
};
