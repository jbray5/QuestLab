/**
 * A map picture as bright line art on black (Plan 162).
 *
 * The "lines" look draws the same map as thin glowing lines: the outlines the picture
 * already holds, found once in the browser and kept as a still image. Nothing is redrawn
 * by hand and the map's own file is never changed. After the first pass the look costs a
 * screen exactly what any picture does, so it is safe on a shared screen.
 *
 * If the picture cannot be read (a host that does not allow it, a browser without a
 * canvas), the caller falls back to a plain dark tint of the original.
 */
import { useEffect, useState } from "react";

/** The line colour and the near-black behind it. */
export const LINE = "#39e6ff";
export const LINE_BACK = "#02070a";

/** The longest side the lines are worked out at: enough for a TV, quick on a laptop. */
const LONG_SIDE = 1800;

const made = new Map<string, Promise<string>>();

function load(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("picture would not load"));
    img.src = url;
  });
}

/** The same picture, asked for again in a way a browser's cache has not seen without leave to read it. */
function again(url: string): string {
  if (url.startsWith("data:") || url.startsWith("blob:")) return url;
  return `${url}${url.includes("?") ? "&" : "?"}lines=1`;
}

/** How strong the edge is at every pixel (Sobel over a lightly smoothed grey copy), 0 to 1. */
export function edges(grey: Float32Array, w: number, h: number): Float32Array {
  const soft = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    const y0 = Math.max(0, y - 1) * w;
    const y1 = y * w;
    const y2 = Math.min(h - 1, y + 1) * w;
    for (let x = 0; x < w; x++) {
      const a = Math.max(0, x - 1);
      const c = Math.min(w - 1, x + 1);
      soft[y1 + x] = (grey[y0 + a] + grey[y0 + x] + grey[y0 + c] + grey[y1 + a] + grey[y1 + x] + grey[y1 + c] + grey[y2 + a] + grey[y2 + x] + grey[y2 + c]) / 9;
    }
  }
  const out = new Float32Array(w * h);
  let top = 0;
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      const gx = soft[i - w + 1] + 2 * soft[i + 1] + soft[i + w + 1] - soft[i - w - 1] - 2 * soft[i - 1] - soft[i + w - 1];
      const gy = soft[i + w - 1] + 2 * soft[i + w] + soft[i + w + 1] - soft[i - w - 1] - 2 * soft[i - w] - soft[i - w + 1];
      const m = Math.hypot(gx, gy);
      out[i] = m;
      if (m > top) top = m;
    }
  }
  if (top <= 0) return out;
  // Measure against a strong edge, not the single strongest: one hard border must not dim the rest.
  const bins = new Uint32Array(256);
  for (let i = 0; i < out.length; i++) bins[Math.min(255, Math.floor((out[i] / top) * 255))]++;
  let seen = 0;
  let strong = 255;
  const want = out.length * 0.985;
  for (let b = 0; b < 256; b++) {
    seen += bins[b];
    if (seen >= want) {
      strong = b;
      break;
    }
  }
  const scale = 1 / Math.max(1e-6, (Math.max(strong, 8) / 255) * top);
  for (let i = 0; i < out.length; i++) out[i] = Math.min(1, out[i] * scale);
  return out;
}

async function draw(url: string): Promise<string> {
  let img: HTMLImageElement;
  try {
    img = await load(url);
  } catch {
    img = await load(again(url));
  }
  const k = Math.min(1, LONG_SIDE / Math.max(img.naturalWidth, img.naturalHeight));
  const w = Math.max(2, Math.round(img.naturalWidth * k));
  const h = Math.max(2, Math.round(img.naturalHeight * k));
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) throw new Error("no canvas");
  ctx.drawImage(img, 0, 0, w, h);
  // Throws when the picture's host does not let a page read it: the caller tints instead.
  const data = ctx.getImageData(0, 0, w, h);
  const px = data.data;
  const grey = new Float32Array(w * h);
  for (let i = 0, p = 0; i < grey.length; i++, p += 4) grey[i] = (px[p] * 0.299 + px[p + 1] * 0.587 + px[p + 2] * 0.114) / 255;
  const edge = edges(grey, w, h);
  const line = [parseInt(LINE.slice(1, 3), 16), parseInt(LINE.slice(3, 5), 16), parseInt(LINE.slice(5, 7), 16)];
  const back = [parseInt(LINE_BACK.slice(1, 3), 16), parseInt(LINE_BACK.slice(3, 5), 16), parseInt(LINE_BACK.slice(5, 7), 16)];
  for (let i = 0, p = 0; i < edge.length; i++, p += 4) {
    // Faint texture drops out; a real outline comes up to full.
    const t = Math.min(1, Math.max(0, (edge[i] - 0.26) / 0.5));
    const s = t * t * (3 - 2 * t);
    px[p] = back[0] + (line[0] - back[0]) * s;
    px[p + 1] = back[1] + (line[1] - back[1]) * s;
    px[p + 2] = back[2] + (line[2] - back[2]) * s;
    px[p + 3] = 255;
  }
  ctx.putImageData(data, 0, 0);
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
  if (!blob) throw new Error("no picture");
  return URL.createObjectURL(blob);
}

/** The line-art copy of a picture, made once a page and kept. */
export function lineArtOf(url: string): Promise<string> {
  let p = made.get(url);
  if (!p) {
    p = draw(url);
    made.set(url, p);
    // A failure is not kept: the next ask tries again.
    p.catch(() => made.delete(url));
  }
  return p;
}

/**
 * The picture to draw for a map in the "lines" look.
 *
 * @returns `url`: the line art once it is ready (null before then, or when it could not be
 * made); `failed`: it could not be made, so the caller keeps its plain dark tint.
 */
export function useLineArt(url: string | null | undefined, on: boolean): { url: string | null; failed: boolean } {
  const [got, setGot] = useState<{ from: string; url: string | null; failed: boolean } | null>(null);
  useEffect(() => {
    if (!on || !url) return;
    let live = true;
    lineArtOf(url).then(
      (made) => live && setGot({ from: url, url: made, failed: false }),
      () => live && setGot({ from: url, url: null, failed: true }),
    );
    return () => {
      live = false;
    };
  }, [url, on]);
  if (!on || !url || !got || got.from !== url) return { url: null, failed: false };
  return { url: got.url, failed: got.failed };
}
