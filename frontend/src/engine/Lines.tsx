import { Effect, EffectAttribute } from "postprocessing";
import { useEffect, useMemo } from "react";
import * as THREE from "three";

import { LINE, LINE_BACK } from "../lib/lineArt";

/**
 * The lines look (Plan 162): the finished frame redrawn as bright outlines on
 * near-black, the same look the flat board's picture is given.
 *
 * One pass. A rim is found where the depth steps (measured as a bend, so a
 * floor sloping away from the eye draws nothing), and what is painted on a
 * surface where its brightness changes. Under the lines a little of the frame
 * is kept, so a figure can still be told from its neighbour.
 *
 * `plain` is the way out when a machine cannot spare the pass: no lines at
 * all, only the frame turned down and drained of colour.
 */
const FRAG = /* glsl */ `
uniform vec3 uLine;
uniform vec3 uBack;
uniform float uPlain;

float linesFar(vec2 at) {
  return -getViewZ(readDepth(at));
}

float linesLum(vec2 at) {
  return dot(texture2D(inputBuffer, at).rgb, vec3(0.299, 0.587, 0.114));
}

void mainImage(const in vec4 inputColor, const in vec2 uv, const in float depth, out vec4 outputColor) {
  float grey = dot(inputColor.rgb, vec3(0.299, 0.587, 0.114));
  if (uPlain > 0.5) {
    outputColor = vec4(mix(vec3(grey), inputColor.rgb, 0.35) * 0.24, inputColor.a);
    return;
  }
  vec2 px = texelSize * 1.3;
  float c = -getViewZ(depth);
  float n = linesFar(uv + vec2(0.0, px.y));
  float s = linesFar(uv - vec2(0.0, px.y));
  float e = linesFar(uv + vec2(px.x, 0.0));
  float w = linesFar(uv - vec2(px.x, 0.0));
  float rim = (abs(n + s - 2.0 * c) + abs(e + w - 2.0 * c)) / max(c, 0.001);
  // Far off and edge-on everything bends: the lines thin out with distance instead of filling in.
  // And what hangs against the lens is cut away in dots, each of them a rim: it draws nothing.
  float near = (1.0 - smoothstep(16.0, 30.0, c)) * smoothstep(3.0, 6.5, min(c, min(min(n, s), min(e, w))));
  float edge = smoothstep(0.02, 0.055, rim) * near;
  float drawn = length(vec2(linesLum(uv + vec2(px.x, 0.0)) - linesLum(uv - vec2(px.x, 0.0)), linesLum(uv + vec2(0.0, px.y)) - linesLum(uv - vec2(0.0, px.y))));
  edge = max(edge, smoothstep(0.16, 0.45, drawn) * 0.45 * near);
  vec3 under = mix(vec3(grey), inputColor.rgb, 0.5) * 0.1;
  outputColor = vec4(uBack + under + uLine * edge, inputColor.a);
}
`;

class LinesEffect extends Effect {
  constructor(plain: boolean) {
    super("LinesEffect", FRAG, {
      attributes: EffectAttribute.DEPTH | EffectAttribute.CONVOLUTION,
      uniforms: new Map<string, THREE.Uniform>([
        ["uLine", new THREE.Uniform(new THREE.Color(LINE))],
        ["uBack", new THREE.Uniform(new THREE.Color(LINE_BACK))],
        ["uPlain", new THREE.Uniform(plain ? 1 : 0)],
      ]),
    });
  }
}

export function Lines({ plain = false }: { plain?: boolean }) {
  const effect = useMemo(() => new LinesEffect(plain), [plain]);
  useEffect(() => () => effect.dispose(), [effect]);
  return <primitive object={effect} dispose={null} />;
}
