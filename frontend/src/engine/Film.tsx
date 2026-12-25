import { Effect } from "postprocessing";
import { useEffect, useMemo } from "react";

/**
 * The film curve (Plan 157).
 *
 * The frame is worked in light, not in screen values, so a lamp is many times
 * brighter than the wall it lights. Left as it was, everything over full white
 * was cut off flat: a flame was a patch of one colour and a bright sky a sheet
 * of white. This folds the brights over instead. Below `START` nothing changes
 * at all, so a dark room is exactly as dark as it was; above it the brightest
 * channel is eased toward full white, and the colour pales as it goes, the way
 * a flame has a white heart and a coloured edge.
 *
 * It is the shoulder of the Khronos neutral curve without its toe: the stock
 * curve also takes a little off every dark value, which dimmed the night maps.
 */
const FRAG = /* glsl */ `
const float FILM_START = 0.76;
const float FILM_PALE = 0.15;

void mainImage(const in vec4 inputColor, const in vec2 uv, out vec4 outputColor) {
  vec3 c = inputColor.rgb;
  float peak = max(c.r, max(c.g, c.b));
  if (peak > FILM_START) {
    float d = 1.0 - FILM_START;
    float folded = 1.0 - d * d / (peak + d - FILM_START);
    c *= folded / peak;
    float pale = 1.0 - 1.0 / (FILM_PALE * (peak - folded) + 1.0);
    c = mix(c, vec3(folded), pale);
  }
  outputColor = vec4(c, inputColor.a);
}
`;

class FilmEffect extends Effect {
  constructor() {
    super("FilmEffect", FRAG);
  }
}

export function Film() {
  const effect = useMemo(() => new FilmEffect(), []);
  useEffect(() => () => effect.dispose(), [effect]);
  return <primitive object={effect} dispose={null} />;
}
