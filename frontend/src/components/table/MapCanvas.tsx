import { useCallback, useEffect, useRef, useState } from "react";
import { Minus, Plus } from "lucide-react";

import type { BrushReveal, TableToken } from "../../api/types";
import { CLASS_GLYPHS } from "../../lib/classGlyphs";
import { CONCENTRATION_COLOR, conditionLook } from "../../lib/conditions";
import { LINE, LINE_BACK, useLineArt } from "../../lib/lineArt";

/**
 * MapCanvas — the shared cinematic battle-map renderer (Plan 42).
 *
 * One SVG whose viewBox is the map's native pixel size, so every coordinate
 * (regions, tokens, brush, pings) is plain image-pixel space and no caller does
 * scaling math. Used both by the full-screen TableView (read-only) and by the
 * DM's TableConsole preview (editable). Layers, bottom → top:
 *   map image → grid → darkness dim + vignette → feathered fog → tokens
 *   (with turn-glow halo + labels) → ping ripple.
 *
 * Plan 128 — a PC token with no picture wears its class crest (the
 * game-icons.net glyphs ClassCrest uses), not a letter, so Bram and Brother
 * Aldous no longer read as two identical gold Bs. With `tvLabels` the name
 * plates are sized for the room (about 22 px at 720p, whatever the map's
 * size) and step down a row when they would overlap a neighbour's.
 *
 * Plan 148 — `zoomable` canvases (the DM's live pane, a remote player's own
 * window) zoom with the wheel or a pinch and pan by dragging the map. The
 * view is this window's alone: nothing is sent, so one player zooming in moves
 * nobody else's map. A tap that doesn't drag is still a tap (ping, marker,
 * reveal), fired on release. A map whose `grid_drawn` is set gets no grid
 * lines of ours. `deskLabels` sizes name plates for someone sitting at the
 * screen, between the DM's small plates and the room TV's big ones.
 */

/** A zoomable canvas's view: a zoom factor over "whole map" and the map point at the centre. */
type View = { z: number; cx: number; cy: number } | null;

/**
 * The view after zooming by `factor`. With a screen point, the map point under
 * it stays under it. Back at "whole map" the view is null again.
 */
function zoomedView(
  cur: View,
  factor: number,
  mapW: number,
  mapH: number,
  svg: SVGSVGElement | null,
  clientX?: number,
  clientY?: number,
): View {
  const z0 = cur?.z ?? 1;
  const z1 = Math.min(ZOOM_MAX, Math.max(1, z0 * factor));
  if (z1 === z0) return cur;
  if (z1 === 1) return null;
  let cx = cur?.cx ?? mapW / 2;
  let cy = cur?.cy ?? mapH / 2;
  if (svg && clientX !== undefined && clientY !== undefined) {
    const p = toImageCoords(svg, clientX, clientY);
    // The centre the pane is really showing (clamped), not the one asked for.
    const rect = svg.getBoundingClientRect();
    const mid = toImageCoords(svg, rect.left + rect.width / 2, rect.top + rect.height / 2);
    cx = p.x + (mid.x - p.x) * (z0 / z1);
    cy = p.y + (mid.y - p.y) * (z0 / z1);
  }
  return { z: z1, cx, cy };
}

/** How far in a zoomable canvas goes: one square about a third of the pane. */
const ZOOM_MAX = 8;
/** A press that moves less than this many screen pixels is a tap, not a pan. */
const TAP_SLOP = 5;

/** A token as the canvas draws it; the projection adds the PC's class (Plan 128). */
export type CanvasToken = TableToken & { class_name?: string | null };

export interface MapCanvasMap {
  image_url: string;
  width: number;
  height: number;
  grid_size: number | null;
  /** Plan 71 — animated surface; the image is the poster beneath it. */
  video_url?: string | null;
  /** Plan 148 — the grid is drawn into the art; no lines go over it. */
  grid_drawn?: boolean;
}

/** Point-in-polygon (even-odd) plus the brush circles: is this spot lit? */
function isRevealed(x: number, y: number, regions: number[][][], brushes: BrushReveal[]): boolean {
  for (const b of brushes) {
    if ((x - b.x) ** 2 + (y - b.y) ** 2 <= b.r * b.r) return true;
  }
  for (const poly of regions) {
    let inside = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const [xi, yi] = poly[i];
      const [xj, yj] = poly[j];
      if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
    }
    if (inside) return true;
  }
  return false;
}

interface Props {
  map: MapCanvasMap | null;
  fogOn: boolean;
  revealedRegions: number[][][];
  brushReveals: BrushReveal[];
  tokens: CanvasToken[];
  darkness: number;
  activeTokenRef?: string | null;
  defeatedRefs?: string[];
  showGrid?: boolean;
  editable?: boolean;
  selectedTokenId?: string | null;
  ping?: { x: number; y: number; key: number } | null;
  onCanvasPointerDown?: (x: number, y: number, e: React.PointerEvent) => void;
  onTokenMove?: (id: string, x: number, y: number) => void;
  onTokenDragEnd?: (id: string, x: number, y: number) => void;
  /** Right-click on a token (editable canvases): take it off the board. */
  onTokenRemove?: (id: string) => void;
  /** Combat cinema (Plan 61): transient floating numbers by token ref. */
  fx?: { id: string; refId: string; kind: "damage" | "heal" | "ko"; amount: number | null }[];
  /** Plan 128 — name plates sized to read across a room (the TV and projector). */
  tvLabels?: boolean;
  /** Plan 148 — with `tvLabels`: plates for someone at the screen, not across a room. */
  deskLabels?: boolean;
  /** Plan 148 — wheel and pinch zoom, drag to pan, and the zoom buttons. */
  zoomable?: boolean;
  /** Plan 148 — which bottom corner the zoom buttons take (default right). */
  zoomCorner?: "left" | "right";
  /**
   * Plan 148 — a dragged token was let go at this screen point. Return true to
   * say it was dropped on something outside the map (a floor), and the map
   * leaves it be.
   */
  onTokenDrop?: (id: string, clientX: number, clientY: number) => boolean;
  /**
   * Plan 162 — "lines": the map as bright line art on black, from its own picture. Foes
   * become outlines in the same colour; the party keeps its own.
   */
  look?: "lines" | null;
}

/** A name plate's box in map pixels, after it has stepped clear of its neighbours. */
interface PlateBox {
  x: number;
  y: number;
  w: number;
  h: number;
  fs: number;
}

const RING_COLORS: Record<string, string> = {
  pc: "#d6af36",
  monster: "#b0472f",
  custom: "#8a8fa3",
};

function toImageCoords(svg: SVGSVGElement, clientX: number, clientY: number) {
  const pt = svg.createSVGPoint();
  pt.x = clientX;
  pt.y = clientY;
  const ctm = svg.getScreenCTM();
  if (!ctm) return { x: 0, y: 0 };
  const p = pt.matrixTransform(ctm.inverse());
  return { x: p.x, y: p.y };
}

export default function MapCanvas({
  map,
  fogOn,
  revealedRegions,
  brushReveals,
  tokens,
  darkness,
  activeTokenRef,
  defeatedRefs = [],
  showGrid = true,
  editable = false,
  selectedTokenId,
  ping,
  onCanvasPointerDown,
  onTokenMove,
  onTokenDragEnd,
  onTokenRemove,
  fx = [],
  tvLabels = false,
  deskLabels = false,
  zoomable = false,
  zoomCorner = "right",
  onTokenDrop,
  look = null,
}: Props) {
  const svgRef = useRef<SVGSVGElement | null>(null);
  const dragId = useRef<string | null>(null);
  // Plan 162 — the picture as line art. Until it is ready, and if it cannot be made, the
  // map is its own picture under a plain dark tint.
  const lines = look === "lines";
  const lineArt = useLineArt(map?.image_url, lines);
  // Plan 148 — this window's own view of the map: a zoom factor over "whole
  // map" and the map point at the centre of the pane.
  const [box, setBox] = useState({ w: 0, h: 0 });
  const [view, setView] = useState<View>(null);
  const press = useRef<{ x: number; y: number; cx: number; cy: number; moved: boolean } | null>(null);
  const fingers = useRef(new Map<number, { x: number; y: number }>());
  const pinch = useRef(0);
  const attachBox = useCallback((el: HTMLDivElement | null) => {
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      const r = entries[0].contentRect;
      setBox({ w: r.width, h: r.height });
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const mapW = map?.width ?? 1;
  const mapH = map?.height ?? 1;
  // Screen pixels per map pixel with the whole map in view.
  const fit = box.w > 0 && box.h > 0 ? Math.min(box.w / mapW, box.h / mapH) : 0;
  const zoom = zoomable && view ? view.z : 1;
  // The stretch of map the pane shows, as wide and tall as the pane itself, so
  // a zoomed-in portrait map fills a wide pane instead of staying a column.
  const span = fit > 0 ? { w: box.w / (fit * zoom), h: box.h / (fit * zoom) } : { w: mapW, h: mapH };
  const clampCentre = (c: number, size: number, full: number) =>
    size >= full ? full / 2 : Math.min(Math.max(c, size / 2), full - size / 2);
  const centre = {
    x: clampCentre(view?.cx ?? mapW / 2, span.w, mapW),
    y: clampCentre(view?.cy ?? mapH / 2, span.h, mapH),
  };
  const fitWidthZoom = fit > 0 ? Math.min(ZOOM_MAX, box.w / mapW / fit) : 1;

  /** Zoom by `factor`, keeping the map point under a screen point where it is. */
  function zoomAt(factor: number, clientX?: number, clientY?: number) {
    const svg = svgRef.current;
    setView((cur) => zoomedView(cur, factor, mapW, mapH, svg, clientX, clientY));
  }

  // The wheel zooms the map, not the page: that needs a listener React can't add.
  useEffect(() => {
    const svg = svgRef.current;
    if (!zoomable || !svg) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const factor = e.deltaY < 0 ? 1.18 : 1 / 1.18;
      setView((cur) => zoomedView(cur, factor, mapW, mapH, svg, e.clientX, e.clientY));
    };
    svg.addEventListener("wheel", onWheel, { passive: false });
    return () => svg.removeEventListener("wheel", onWheel);
  }, [zoomable, mapW, mapH, map?.image_url]);

  if (!map) {
    return (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          color: "#5a5a66",
          fontStyle: "italic",
          fontFamily: "Alegreya, Georgia, serif",
          letterSpacing: "0.08em",
        }}
      >
        No map on the table
      </div>
    );
  }

  const W = map.width;
  const H = map.height;
  const grid = map.grid_size ?? 0;
  const tokenUnit = grid > 0 ? grid : Math.round(Math.min(W, H) / 20);
  const pingMax = tokenUnit * 2.6;
  const defeatedSet = new Set(defeatedRefs);
  // Plan 162 — a token set aside is off the board on every screen (its tray is drawn by the page).
  const hiddenByFog = (t: CanvasToken) =>
    !!t.aside || (fogOn && !editable && t.kind !== "pc" && !isRevealed(t.x, t.y, revealedRegions, brushReveals));

  // Plan 128 — name plates. On the TV the font follows the map's on-screen
  // scale: 3.2% of the map's limiting side reads as ~22 px on a 720p screen.
  // Plates that would collide step down a row instead of overprinting.
  // On a zoomable canvas the plates are sized to what is in view, so zooming in
  // enlarges the map and not the names.
  const tvFont =
    (deskLabels ? 0.019 : 0.032) * (zoomable ? Math.max(span.h, span.w * 0.5625) : Math.max(H, W * 0.5625));
  const plates = new Map<string, PlateBox>();
  {
    const placed: PlateBox[] = [];
    const order = tokens
      .filter((t) => t.label && !hiddenByFog(t))
      .sort((a, b) => a.y - b.y || a.x - b.x);
    for (const t of order) {
      const r = (tokenUnit * (t.size || 1)) / 2;
      const fs = tvLabels ? Math.max(r * 0.42, tvFont) : r * 0.38;
      const h = tvLabels ? fs * 1.38 : r * 0.5;
      const w = tvLabels ? t.label.length * fs * 0.5 + fs * 0.9 : t.label.length * r * 0.32 + r * 0.6;
      const top = t.y + r + (tvLabels ? Math.max(3, r * 0.1) : r * 0.12);
      let box: PlateBox = { x: t.x - w / 2, y: top, w, h, fs };
      if (tvLabels) {
        for (let row = 0; row < 4; row++) {
          const cand = { x: t.x - w / 2, y: top + row * (h + fs * 0.18), w, h, fs };
          const pad = fs * 0.2;
          const hits = placed.some(
            (q) =>
              cand.x < q.x + q.w + pad &&
              q.x < cand.x + cand.w + pad &&
              cand.y < q.y + q.h &&
              q.y < cand.y + cand.h,
          );
          box = cand;
          if (!hits) break;
        }
      }
      placed.push(box);
      plates.set(t.id, box);
    }
  }

  function handleCanvasDown(e: React.PointerEvent) {
    if (zoomable && svgRef.current) {
      // Press on the map: a pan if it moves, a tap if it doesn't (see pointer up).
      fingers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
      svgRef.current.setPointerCapture(e.pointerId);
      if (fingers.current.size === 2) {
        const [a, b] = [...fingers.current.values()];
        pinch.current = Math.hypot(a.x - b.x, a.y - b.y);
        press.current = null;
        return;
      }
      press.current = { x: e.clientX, y: e.clientY, cx: centre.x, cy: centre.y, moved: false };
      return;
    }
    if (!editable || !onCanvasPointerDown || !svgRef.current) return;
    const { x, y } = toImageCoords(svgRef.current, e.clientX, e.clientY);
    onCanvasPointerDown(x, y, e);
  }
  function handleTokenDown(id: string, e: React.PointerEvent) {
    if (!editable) return;
    e.stopPropagation();
    dragId.current = id;
    svgRef.current?.setPointerCapture(e.pointerId);
  }
  function handlePointerMove(e: React.PointerEvent) {
    if (!svgRef.current) return;
    if (dragId.current) {
      if (!editable || !onTokenMove) return;
      const { x, y } = toImageCoords(svgRef.current, e.clientX, e.clientY);
      onTokenMove(dragId.current, x, y);
      return;
    }
    if (!zoomable || !fingers.current.has(e.pointerId)) return;
    fingers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (fingers.current.size === 2) {
      const [a, b] = [...fingers.current.values()];
      const apart = Math.hypot(a.x - b.x, a.y - b.y);
      if (pinch.current > 0 && apart > 0) zoomAt(apart / pinch.current, (a.x + b.x) / 2, (a.y + b.y) / 2);
      pinch.current = apart;
      return;
    }
    const from = press.current;
    if (!from || fit <= 0) return;
    const dx = e.clientX - from.x;
    const dy = e.clientY - from.y;
    if (!from.moved && Math.hypot(dx, dy) < TAP_SLOP) return;
    from.moved = true;
    if (zoom <= 1) return; // the whole map is in view: nothing to pan to
    setView({ z: zoom, cx: from.cx - dx / (fit * zoom), cy: from.cy - dy / (fit * zoom) });
  }
  function handlePointerUp(e: React.PointerEvent) {
    if (!svgRef.current) return;
    if (dragId.current) {
      const id = dragId.current;
      dragId.current = null;
      if (onTokenDrop?.(id, e.clientX, e.clientY)) return;
      const { x, y } = toImageCoords(svgRef.current, e.clientX, e.clientY);
      onTokenDragEnd?.(id, x, y);
      return;
    }
    if (!zoomable) return;
    const wasPinch = fingers.current.size > 1;
    fingers.current.delete(e.pointerId);
    pinch.current = 0;
    const from = press.current;
    press.current = null;
    if (wasPinch || !from || from.moved) return;
    if (editable && onCanvasPointerDown) {
      const { x, y } = toImageCoords(svgRef.current, e.clientX, e.clientY);
      onCanvasPointerDown(x, y, e);
    }
  }
  function handlePointerCancel(e: React.PointerEvent) {
    fingers.current.delete(e.pointerId);
    pinch.current = 0;
    press.current = null;
  }

  const live = editable || zoomable;
  const viewBox = zoomable
    ? `${centre.x - span.w / 2} ${centre.y - span.h / 2} ${span.w} ${span.h}`
    : `0 0 ${W} ${H}`;
  const zoomBtn: React.CSSProperties = {
    minWidth: 30,
    minHeight: 30,
    padding: "0 8px",
    border: 0,
    background: "transparent",
    color: "var(--text, #ece7da)",
    fontFamily: "inherit",
    fontSize: "0.8rem",
    cursor: "pointer",
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
  };

  return (
    <div ref={attachBox} style={{ position: "relative", width: "100%", height: "100%", minWidth: 0, minHeight: 0 }}>
    <svg
      ref={svgRef}
      viewBox={viewBox}
      preserveAspectRatio="xMidYMid meet"
      onPointerMove={live ? handlePointerMove : undefined}
      onPointerUp={live ? handlePointerUp : undefined}
      onPointerCancel={zoomable ? handlePointerCancel : undefined}
      style={{
        position: "absolute",
        inset: 0,
        width: "100%",
        height: "100%",
        display: "block",
        touchAction: "none",
        // A drag moves a token or the map; it never selects the name plates.
        userSelect: "none",
        WebkitUserSelect: "none",
        cursor: editable ? "crosshair" : zoomable && zoom > 1 ? "grab" : "default",
      }}
    >
      <defs>
        <radialGradient id="ql-vignette" cx="50%" cy="50%" r="72%">
          <stop offset="0%" stopColor="#05060a" stopOpacity="0" />
          <stop offset="62%" stopColor="#05060a" stopOpacity="0" />
          <stop offset="100%" stopColor="#03040a" stopOpacity="0.92" />
        </radialGradient>
        <filter id="ql-fog-feather" x="-10%" y="-10%" width="120%" height="120%">
          <feGaussianBlur stdDeviation={Math.max(6, tokenUnit * 0.25)} />
        </filter>
        <mask id="ql-fog-mask">
          <rect x="0" y="0" width={W} height={H} fill="white" />
          <g filter="url(#ql-fog-feather)">
            {revealedRegions.map((poly, i) => (
              <polygon
                key={`reg-${i}`}
                points={poly.map((p) => `${p[0]},${p[1]}`).join(" ")}
                fill="black"
              />
            ))}
            {brushReveals.map((b, i) => (
              <circle key={`brush-${i}`} cx={b.x} cy={b.y} r={b.r} fill="black" />
            ))}
          </g>
        </mask>
        <style>{`
          @keyframes ql-token-breathe { 0%,100% { opacity: 0.85 } 50% { opacity: 0.28 } }
        `}</style>
      </defs>

      {/* Map image — dims + desaturates as darkness rises; tokens stay bright. */}
      {lines && <rect x="0" y="0" width={W} height={H} fill={LINE_BACK} />}
      <image
        href={lines && lineArt.url ? lineArt.url : map.image_url}
        x="0"
        y="0"
        width={W}
        height={H}
        preserveAspectRatio="xMidYMid slice"
        data-look={lines ? (lineArt.url ? "lines" : "tint") : undefined}
        style={{
          filter: lines
            ? lineArt.url
              ? undefined
              : "grayscale(1) brightness(0.22)"
            : `brightness(${1 - darkness * 0.45}) saturate(${1 - darkness * 0.35})`,
        }}
      />
      {/* Animated surface (Plan 71) — a looping video in the same pixel space,
          drawn over the poster so the still shows until frames arrive. */}
      {map.video_url && !lines && (
        <foreignObject x="0" y="0" width={W} height={H}>
          <video
            key={map.video_url}
            src={map.video_url}
            autoPlay
            muted
            loop
            playsInline
            crossOrigin="anonymous"
            style={{
              width: "100%",
              height: "100%",
              objectFit: "fill",
              display: "block",
              filter: `brightness(${1 - darkness * 0.45}) saturate(${1 - darkness * 0.35})`,
            }}
          />
        </foreignObject>
      )}

      {/* Faint grid */}
      {showGrid && grid > 0 && !map.grid_drawn && (
        <g stroke={lines ? LINE : "rgba(255,255,255,0.06)"} strokeOpacity={lines ? 0.22 : undefined} strokeWidth={Math.max(1, grid * 0.012)}>
          {Array.from({ length: Math.floor(W / grid) }, (_, i) => (
            <line key={`vx-${i}`} x1={(i + 1) * grid} y1={0} x2={(i + 1) * grid} y2={H} />
          ))}
          {Array.from({ length: Math.floor(H / grid) }, (_, i) => (
            <line key={`hz-${i}`} x1={0} y1={(i + 1) * grid} x2={W} y2={(i + 1) * grid} />
          ))}
        </g>
      )}

      {/* Darkness dim + always-on cinematic vignette */}
      {darkness > 0 && !lines && (
        <rect x="0" y="0" width={W} height={H} fill="#05060a" opacity={darkness * 0.55} pointerEvents="none" />
      )}
      <rect
        x="0"
        y="0"
        width={W}
        height={H}
        fill="url(#ql-vignette)"
        opacity={lines ? 0.5 : Math.min(1, 0.4 + darkness * 0.6)}
        pointerEvents="none"
      />

      {/* Fog of war */}
      {fogOn && (
        <rect
          x="0"
          y="0"
          width={W}
          height={H}
          fill="#06060c"
          fillOpacity="0.94"
          mask="url(#ql-fog-mask)"
          pointerEvents="none"
        />
      )}

      {/* Click catcher for the editable console (below tokens); on a zoomable
          canvas it is also what a drag pans, so it reaches past the map's edge. */}
      {(editable || zoomable) && (
        <rect
          x={zoomable ? -W : 0}
          y={zoomable ? -H : 0}
          width={zoomable ? W * 3 : W}
          height={zoomable ? H * 3 : H}
          fill="transparent"
          onPointerDown={handleCanvasDown}
        />
      )}

      {/* Tokens — Plan 85: on player-facing canvases, foes and markers under
          unrevealed fog stay hidden; the party is always shown. */}
      {tokens.map((t) => {
        if (hiddenByFog(t)) {
          return null;
        }
        const r = (tokenUnit * (t.size || 1)) / 2;
        const ref = t.ref_id ?? t.id;
        const isActive = activeTokenRef != null && ref === activeTokenRef;
        const isDefeated = defeatedSet.has(ref);
        // Plan 162 — in the lines look a foe is an outline in the line colour; the party and whoever
        // stands with it keep their own.
        const outline = lines && t.kind === "monster";
        const ring = outline ? LINE : t.color || RING_COLORS[t.kind] || RING_COLORS.custom;
        const selected = editable && selectedTokenId === t.id;
        // Plan 153 — on the DM's canvas, a token the players have not been shown.
        const waiting = !!t.stage;
        // Token state FX (Plan 65) — always-visible condition marks.
        const conds = (t.conditions ?? []).map((c) => c.toLowerCase());
        const isProne = conds.includes("prone");
        const isPoisoned = conds.includes("poisoned");
        const isRestrained = conds.includes("restrained") || conds.includes("grappled");
        const pips = conds.filter((c) => c !== "prone").slice(0, 4);
        const crestKey = (t.class_name ?? "").trim().toLowerCase();
        const crest = !t.image_url && t.kind === "pc" ? CLASS_GLYPHS[crestKey] : undefined;
        const plate = plates.get(t.id);
        return (
          <g
            key={t.id}
            style={{ cursor: editable ? "grab" : "default" }}
            opacity={isDefeated ? 0.55 : waiting ? 0.6 : 1}
            transform={
              isProne && !isDefeated
                ? `translate(${t.x} ${t.y}) scale(1 0.68) translate(${-t.x} ${-t.y})`
                : undefined
            }
            onPointerDown={editable ? (e) => handleTokenDown(t.id, e) : undefined}
            onContextMenu={
              editable && onTokenRemove
                ? (e) => {
                    e.preventDefault();
                    onTokenRemove(t.id);
                  }
                : undefined
            }
          >
            {waiting && (
              <circle
                cx={t.x}
                cy={t.y}
                r={r + Math.max(3, r * 0.16)}
                fill="none"
                stroke="#efe9d8"
                strokeWidth={Math.max(1.5, r * 0.08)}
                strokeDasharray={`${r * 0.2} ${r * 0.2}`}
              />
            )}
            {t.concentrating && !isDefeated && (
              <circle
                cx={t.x}
                cy={t.y}
                r={r + Math.max(4, r * 0.22)}
                fill="none"
                stroke={CONCENTRATION_COLOR}
                strokeWidth={Math.max(1.5, r * 0.07)}
                strokeDasharray={`${r * 0.35} ${r * 0.22}`}
                className="ql-cond-spin"
              />
            )}
            {isPoisoned && !isDefeated && (
              <circle
                cx={t.x}
                cy={t.y}
                r={r + Math.max(2, r * 0.1)}
                fill="none"
                stroke="#5fae4c"
                strokeWidth={Math.max(2, r * 0.12)}
                className="ql-cond-pulse"
              />
            )}
            {isRestrained && !isDefeated && (
              <circle
                cx={t.x}
                cy={t.y}
                r={r + Math.max(3, r * 0.16)}
                fill="none"
                stroke="#b0b0bc"
                strokeWidth={Math.max(1.5, r * 0.08)}
                strokeDasharray={`${r * 0.12} ${r * 0.12}`}
              />
            )}
            {isActive && (
              <circle cx={t.x} cy={t.y} r={r + 3} fill="none" stroke="#f4d876" strokeWidth={Math.max(2, r * 0.14)}>
                <animate attributeName="r" values={`${r + 1};${r + r * 0.4 + 6};${r + 1}`} dur="1.9s" repeatCount="indefinite" />
                <animate attributeName="opacity" values="0.9;0.2;0.9" dur="1.9s" repeatCount="indefinite" />
              </circle>
            )}
            <circle
              cx={t.x}
              cy={t.y}
              r={r}
              fill={outline ? LINE_BACK : "#14141a"}
              stroke={selected ? "#ffffff" : ring}
              strokeWidth={Math.max(2, r * (isActive ? 0.16 : 0.1))}
              style={{
                filter: "drop-shadow(0 2px 6px rgba(0,0,0,0.6))",
                ...(crest ? { fill: `color-mix(in srgb, var(--class-${crestKey}) 40%, #161B19)` } : null),
              }}
            />
            {crest ? (
              <path
                d={crest.d}
                transform={`translate(${t.x - r * 0.62} ${t.y - r * 0.62}) scale(${(r * 1.24) / 512})`}
                fill="#ECE7DA"
                fillOpacity={isDefeated ? 0.5 : 0.95}
              >
                <title>{t.class_name}</title>
              </path>
            ) : t.image_url && !outline ? (
              <>
                <clipPath id={`ql-clip-${t.id}`}>
                  <circle cx={t.x} cy={t.y} r={r - Math.max(2, r * 0.1)} />
                </clipPath>
                <image
                  href={t.image_url}
                  x={t.x - r}
                  y={t.y - r}
                  width={r * 2}
                  height={r * 2}
                  clipPath={`url(#ql-clip-${t.id})`}
                  preserveAspectRatio="xMidYMid slice"
                  style={isDefeated ? { filter: "grayscale(1)" } : undefined}
                />
              </>
            ) : (
              <text
                x={t.x}
                y={t.y + r * 0.34}
                textAnchor="middle"
                fontSize={r * 0.95}
                fontWeight={700}
                fill={ring}
                fontFamily="Alegreya, Georgia, serif"
              >
                {/* An outline carries its number when its name ends in one ("… 3"), so a set can be told apart. */}
                {(outline && /(\d{1,2})$/.exec(t.label ?? "")?.[1]) || (t.label || "?").slice(0, 1).toUpperCase()}
              </text>
            )}
            {t.dm_tag && (
              // Plan 162 — the DM's own tag: only the DM's data ever carries one.
              <text
                x={t.x}
                y={t.y - r - Math.max(4, r * 0.18)}
                textAnchor="middle"
                fontSize={Math.max(r * 0.34, tvFont * 0.6)}
                fontWeight={600}
                fill="#f4d876"
                stroke="rgba(6,6,12,0.85)"
                strokeWidth={Math.max(2, r * 0.09)}
                paintOrder="stroke"
                fontFamily="'IBM Plex Mono', monospace"
                data-testid="dm-tag"
              >
                {t.dm_tag}
              </text>
            )}
            {isDefeated && (
              <g stroke="#e0483a" strokeWidth={Math.max(2, r * 0.16)} strokeLinecap="round">
                <line x1={t.x - r * 0.55} y1={t.y - r * 0.55} x2={t.x + r * 0.55} y2={t.y + r * 0.55} />
                <line x1={t.x + r * 0.55} y1={t.y - r * 0.55} x2={t.x - r * 0.55} y2={t.y + r * 0.55} />
              </g>
            )}
            {t.label && plate && (
              <>
                <rect
                  x={plate.x}
                  y={plate.y}
                  width={plate.w}
                  height={plate.h}
                  rx={plate.h / 2}
                  fill={tvLabels ? "rgba(17,21,19,0.86)" : "rgba(6,6,12,0.72)"}
                  stroke={tvLabels && isActive ? "#E3863A" : undefined}
                  strokeWidth={tvLabels && isActive ? Math.max(1.5, plate.fs * 0.08) : undefined}
                />
                <text
                  x={t.x}
                  y={plate.y + plate.h * 0.5 + plate.fs * 0.34}
                  textAnchor="middle"
                  fontSize={plate.fs}
                  fontWeight={tvLabels ? 700 : undefined}
                  fill="#ece7da"
                  fontFamily="Alegreya, Georgia, serif"
                  letterSpacing="0.02em"
                >
                  {t.label}
                </text>
              </>
            )}
            {pips.length > 0 && !isDefeated && (
              <g>
                {pips.map((c, i) => {
                  const look = conditionLook(c);
                  // Plan 128 — on the TV the condition marks are sized for the room too.
                  const ph = tvLabels ? Math.max(r * 0.32, tvFont * 0.95) : r * 0.32;
                  const pw = ph * 2.06;
                  const total = pips.length * pw + (pips.length - 1) * r * 0.08;
                  const px = t.x - total / 2 + i * (pw + r * 0.08);
                  // Plan 128 — on the TV the plate sits under the feet, so marks go overhead.
                  const py = tvLabels ? t.y - r - ph - Math.max(3, r * 0.12) : t.y + r + r * 0.7;
                  return (
                    <g key={c}>
                      <rect
                        x={px}
                        y={py}
                        width={pw}
                        height={ph}
                        rx={ph / 2}
                        fill="rgba(6,6,12,0.8)"
                        stroke={look.color}
                        strokeWidth={Math.max(1, r * 0.035)}
                      />
                      <text
                        x={px + pw / 2}
                        y={py + ph * 0.74}
                        textAnchor="middle"
                        fontSize={ph * 0.62}
                        fontWeight={700}
                        fill={look.color}
                        fontFamily="'IBM Plex Mono', monospace"
                        letterSpacing="0.05em"
                      >
                        {look.abbr}
                      </text>
                    </g>
                  );
                })}
              </g>
            )}
          </g>
        );
      })}

      {/* Condition FX keyframes (Plan 65) — CSS, not SMIL (headless-safe). */}
      <style>{`
        @keyframes qlCondSpin { to { transform: rotate(360deg); } }
        .ql-cond-spin { animation: qlCondSpin 7s linear infinite; transform-box: fill-box; transform-origin: center; opacity: 0.8; }
        @keyframes qlCondPulse { 0%,100% { opacity: 0.85; } 50% { opacity: 0.3; } }
        .ql-cond-pulse { animation: qlCondPulse 1.6s ease-in-out infinite; }
        @media (prefers-reduced-motion: reduce) { .ql-cond-spin, .ql-cond-pulse { animation: none; opacity: 0.7; } }
      `}</style>

      {/* Ping ripple — remounts on a new ping.key so the SVG animations restart. */}
      {/* Combat cinema (Plan 61) — floating damage / heal numbers. */}
      {fx.length > 0 && (
        <style>{`
          @keyframes qlFxRise {
            0%   { opacity: 0; transform: translateY(10px) scale(0.8); }
            12%  { opacity: 1; transform: translateY(0) scale(1.1); }
            30%  { transform: translateY(-4px) scale(1); }
            55%  { opacity: 1; }
            100% { opacity: 0; transform: translateY(-42px) scale(0.95); }
          }
          .ql-fx-rise { animation: qlFxRise 1.4s ease-out forwards; transform-box: fill-box; transform-origin: center; }
          @media (prefers-reduced-motion: reduce) { .ql-fx-rise { animation-duration: 0.01s; } }
        `}</style>
      )}
      {/* Plan 114 — the states the DM gave a creature, under its feet, so
          the table can see that Mira is Large without being told twice. */}
      {tokens.map((t) => {
        const fx = t.effects ?? [];
        if (fx.length === 0) return null;
        if (hiddenByFog(t)) {
          return null;
        }
        const r = (tokenUnit * (t.size || 1)) / 2;
        const plate = plates.get(t.id);
        const fs = tvLabels ? Math.max(9, tvFont * 0.85) : Math.max(9, tokenUnit * 0.2);
        // On the TV the states stack under the (bigger) name plate.
        const fxTop = tvLabels && plate ? plate.y + plate.h : t.y + r;
        return (
          <g key={`fx-${t.id}`} style={{ pointerEvents: "none" }}>
            {fx.map((label, i) => (
              <text
                key={label}
                x={t.x}
                y={fxTop + fs * (1.15 + i * 1.15)}
                textAnchor="middle"
                fontFamily="system-ui, sans-serif"
                fontWeight={700}
                fontSize={fs}
                fill="#9fd3ff"
                stroke="#000"
                strokeWidth={fs * 0.28}
                paintOrder="stroke"
              >
                {label}
              </text>
            ))}
          </g>
        );
      })}
      {fx.map((f) => {
        if (f.kind === "ko") return null;
        const tok = tokens.find((t) => (t.ref_id ?? t.id) === f.refId);
        if (!tok) return null;
        const size = Math.max(22, tokenUnit * 0.62);
        return (
          <g key={f.id} className="ql-fx-rise" style={{ pointerEvents: "none" }}>
            <text
              x={tok.x}
              y={tok.y - tokenUnit * 0.7}
              textAnchor="middle"
              fontFamily="Alegreya, Georgia, serif"
              fontWeight={800}
              fontSize={size}
              fill={f.kind === "heal" ? "#7fd98a" : "#ff6b57"}
              stroke="#000"
              strokeWidth={size * 0.06}
              paintOrder="stroke"
            >
              {f.kind === "heal" ? `+${f.amount ?? ""}` : `−${f.amount ?? ""}`}
            </text>
          </g>
        );
      })}
      {ping && (
        <g key={ping.key} pointerEvents="none">
          {[0, 1, 2].map((i) => (
            <circle key={i} cx={ping.x} cy={ping.y} r={tokenUnit * 0.35} fill="none" stroke="#f4d876" strokeWidth={Math.max(2, tokenUnit * 0.05)}>
              <animate attributeName="r" from={tokenUnit * 0.35} to={pingMax} dur="1.15s" begin={`${i * 0.18}s`} repeatCount="1" fill="freeze" />
              <animate attributeName="opacity" from="0.95" to="0" dur="1.15s" begin={`${i * 0.18}s`} repeatCount="1" fill="freeze" />
            </circle>
          ))}
        </g>
      )}
    </svg>
    {zoomable && (
      <div
        role="group"
        aria-label="Zoom"
        style={{
          position: "absolute",
          ...(zoomCorner === "left" ? { left: 8 } : { right: 8 }),
          bottom: 8,
          display: "inline-flex",
          alignItems: "center",
          borderRadius: 999,
          border: "1px solid var(--border2, #3a3f3c)",
          background: "rgba(17,21,19,0.86)",
          overflow: "hidden",
        }}
      >
        {zoom > 1.001 && (
          <button type="button" style={zoomBtn} onClick={() => setView(null)} title="Fit the whole map in view">
            Whole map
          </button>
        )}
        {zoom <= 1.001 && fitWidthZoom > 1.25 && (
          <button
            type="button"
            style={zoomBtn}
            onClick={() => setView({ z: fitWidthZoom, cx: W / 2, cy: 0 })}
            title="Fill the width; drag the map to move down it"
          >
            Fit width
          </button>
        )}
        <button type="button" style={zoomBtn} onClick={() => zoomAt(1 / 1.4)} disabled={zoom <= 1.001} aria-label="Zoom out" title="Zoom out">
          <Minus size={15} aria-hidden />
        </button>
        <button type="button" style={zoomBtn} onClick={() => zoomAt(1.4)} disabled={zoom >= ZOOM_MAX} aria-label="Zoom in" title="Zoom in (or use the mouse wheel)">
          <Plus size={15} aria-hidden />
        </button>
      </div>
    )}
    </div>
  );
}
