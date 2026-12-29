import { OrbitControls, useProgress } from "@react-three/drei";
import { Canvas } from "@react-three/fiber";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Component, lazy, type ReactNode, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { CameraHome, CameraKeys } from "./Controls";
import { KEY_HELP } from "./keys";
import { useParams } from "react-router-dom";
import * as THREE from "three";

import { tableApi } from "../api/table";
import type { TableProjection } from "../api/types";
import { useEventStream } from "../hooks/useEventStream";
import AsideTray from "../components/table/AsideTray";
import { usePlayIdentity } from "../hooks/usePlayIdentity";
import { preloadProps } from "./assets";
import { Director } from "./Director";
import { RimLight } from "./RimLight";
import { preloadFigure } from "./figureModel";
import { Warmer } from "./Warmer";
import { useWarming } from "./warming";
import { buildFog } from "./fogOfWar";
import { Ping, TitleCard } from "./Fx";
import { groundAt, toWorld, underground } from "./maps";
import { type HitFx, Party } from "./Party";
import { FpsProbe } from "./FpsProbe";
import { grove } from "./grove/shader";
import { Post } from "./Post";
import { QualityContext } from "./quality";
import { play as sfx, setSoundEnabled, soundEnabled, unlock as unlockSound } from "./sound";
import { strikeKind, TIMING } from "./strikes";
import { MapScene } from "./Scene";
import { figures, pixelToCell, resolveMap, worldToPixel } from "./session";

/**
 * The immersive table (Plan 109, Milestone 1; Plan 110, Milestone 2).
 *
 *   /table/:sessionId/engine
 *
 * The same capability URL as the Table View: the session UUID is the secret,
 * and the projection it reads is player-safe by construction. Whatever map
 * the DM has active is rendered — built, if the engine has scene data for
 * it; the picture, lit, if not — with every token standing on its cell.
 * When a token is moved in the HUD, the figure walks there. When the turn
 * advances, the camera glides to whoever is up. What the DM has not revealed
 * is dark; the weather the DM picked is in the air; pings and hits land.
 * Nothing here writes anything.
 */
class SceneBoundary extends Component<{ onError: (e: Error) => void; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch(error: Error) {
    this.props.onError(error);
  }
  render() {
    return this.state.failed ? null : this.props.children;
  }
}

function Loading() {
  const { active, progress } = useProgress();
  if (!active) return null;
  // Review 10/30 — words, not asset filenames.
  return <small className="et-loading">Setting the scene… {Math.round(progress)}%</small>;
}

/** Says so once everything beside it in its Suspense boundary has arrived. Renders nothing. */
function Arrived({ onArrive }: { onArrive: () => void }) {
  const say = useRef(onArrive);
  useEffect(() => {
    say.current = onArrive;
  }, [onArrive]);
  useEffect(() => {
    say.current();
  }, []);
  return null;
}

/**
 * A map's first load covers the screen with a progress bar instead of a black
 * canvas (review 10/30). Once per map (it is keyed on the map, so a new floor
 * brings it back): a figure that streams in mid-fight must never blank the TV,
 * so later loads on the same map show only the small HUD note.
 */
function LoadingCurtain({ waiting }: { /** The party has not been set down yet. */ waiting: boolean }) {
  const { active, progress } = useProgress();
  // Arrived is not yet drawable: the shaders are built after the files land (see Warmer).
  const warming = useWarming();
  const [done, setDone] = useState(false);
  // Lift once nothing has been arriving or building for a moment. A moment, because the last
  // file landing and its shaders being asked for are a frame or two apart, and because a map
  // with nothing to stream never reaches 100% at all.
  const quiet = !active && !warming.busy && !waiting;
  useEffect(() => {
    if (!quiet || done) return;
    const t = window.setTimeout(() => setDone(true), progress >= 100 ? 350 : 1500);
    return () => window.clearTimeout(t);
  }, [quiet, done, progress]);
  if (done) return null;
  // The bar: the files are the first two thirds, the shaders the rest.
  const built = warming.total ? warming.ready / warming.total : 0;
  const bar = warming.busy ? 66 + 34 * built : Math.min(66, progress * 0.66);
  return (
    <div className="et-curtain" role="status">
      <div>Setting the scene…</div>
      <div className="et-curtain-bar">
        <i style={{ width: `${Math.max(4, Math.round(bar))}%` }} />
      </div>
    </div>
  );
}

const CSS = `
.et-root { position: fixed; inset: 0; background: #05060a; }
.et-hud { position: absolute; top: 12px; left: 12px; right: 12px; z-index: 2; display: flex; gap: 8px; align-items: center; flex-wrap: wrap;
  font: 13px system-ui, sans-serif; color: #cfcfd8; }
.et-hud h1 { font: 600 15px var(--font-story); color: #f0e6c8; margin: 0 6px 0 0; letter-spacing: 0.04em; }
.et-hud button { font: inherit; padding: 6px 11px; border-radius: 9px; cursor: pointer;
  border: 1px solid #3a3a46; background: rgba(20,16,30,0.8); color: #cfcfd8; }
.et-hud .et-flat { margin-left: auto; font: inherit; padding: 6px 11px; border-radius: 9px; text-decoration: none;
  border: 1px solid rgba(255,255,255,0.16); background: rgba(10,8,16,0.6); color: #cfc7b4; }
.et-hud .et-flat:hover { color: #f0e6c8; border-color: #d6af36; }
.et-hud button:disabled { opacity: 0.45; cursor: default; }
.et-hud button.on { border-color: #d6af36; background: rgba(214,175,54,0.16); color: #f0e6c8; }
.et-turn-card { position: absolute; top: 64px; right: 14px; z-index: 3; display: flex; gap: 12px; align-items: center;
  padding: 8px 16px 8px 8px; border-radius: 14px; border: 1px solid #d6af36; background: rgba(12,10,18,0.78);
  backdrop-filter: blur(6px); pointer-events: none; transition: opacity 200ms; }
.et-turn-card.hidden { opacity: 0; }
.et-floors { position: absolute; left: 14px; top: 50%; transform: translateY(-50%); z-index: 3; display: flex; flex-direction: column; gap: 6px;
  padding: 10px; border-radius: 14px; border: 1px solid rgba(255,255,255,0.14); background: rgba(12,10,18,0.72); backdrop-filter: blur(6px);
  font: 13px system-ui, sans-serif; color: #cfcfd8; max-width: 230px; transition: opacity 200ms; }
.et-floors.hidden { opacity: 0; pointer-events: none; }
.et-floors small { font: 600 11px system-ui, sans-serif; letter-spacing: 0.12em; text-transform: uppercase; color: #b9b0a0; }
.et-floors button { font: inherit; text-align: left; padding: 7px 11px; border-radius: 9px; cursor: pointer;
  border: 1px solid #3a3a46; background: rgba(20,16,30,0.8); color: #cfcfd8; }
.et-floors button:disabled { cursor: default; opacity: 0.5; }
.et-floors button.here { border-color: #d6af36; background: rgba(214,175,54,0.16); color: #f0e6c8; opacity: 1; }
.et-floors button.armed { border-color: #f0e6c8; color: #f0e6c8; }
.et-floors em { font-style: normal; font-size: 11px; color: #b9b0a0; }
.et-turn-card img, .et-turn-card .et-turn-initial { width: 64px; height: 64px; border-radius: 50%; object-fit: cover; object-position: top;
  border: 2px solid #d6af36; background: #1b1722; display: grid; place-items: center; font: 700 30px var(--font-story); }
.et-turn-card div { display: flex; flex-direction: column; line-height: 1.15; }
.et-turn-card small { font: 600 11px system-ui, sans-serif; letter-spacing: 0.12em; text-transform: uppercase; }
.et-turn-card b { font: 700 20px var(--font-story); color: #f0e6c8; white-space: nowrap; }
.et-order { position: absolute; top: 152px; right: 14px; z-index: 3; display: flex; gap: 10px; align-items: flex-start; pointer-events: none; transition: opacity 200ms; }
.et-order.hidden { opacity: 0; }
.et-order div { display: flex; flex-direction: column; align-items: center; gap: 3px; width: 46px; }
.et-order img, .et-order i { width: 36px; height: 36px; border-radius: 50%; object-fit: cover; object-position: top; border: 2px solid #6a6a78;
  background: #1b1722; display: grid; place-items: center; font: 700 16px var(--font-story); font-style: normal; color: #cfcfd8; }
.et-order div.now img, .et-order div.now i { width: 44px; height: 44px; }
.et-order span { font: 600 10px system-ui, sans-serif; color: #b9b0a0; max-width: 46px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.et-order div.down { opacity: 0.35; }
.et-order div.down img, .et-order div.down i { filter: grayscale(1); }
.et-hud .turn { margin-left: auto; padding: 6px 12px; border-radius: 9px; border: 1px solid #d6af36;
  background: rgba(214,175,54,0.14); color: #f0e6c8; }
.et-hud small { opacity: 0.7; }
.et-hud.hidden { display: none; }
.et-help { position: absolute; right: 12px; top: 52px; z-index: 3; font: 13px system-ui, sans-serif; color: #cfcfd8;
  background: rgba(12,10,18,0.9); border: 1px solid #3a3a46; border-radius: 10px; padding: 10px 14px; }
.et-help table { border-collapse: collapse; }
.et-help td { padding: 2px 10px 2px 0; }
.et-help td:first-child { color: #f0e6c8; font-weight: 600; white-space: nowrap; }
.et-hud .et-err { color: #ff8a8a; opacity: 1; }
.et-hud .et-loading { color: #d6af36; opacity: 1; }
.et-empty { position: absolute; inset: 0; display: grid; place-items: center; color: #9a93a5;
  font: 15px system-ui, sans-serif; text-align: center; padding: 24px; }
.et-empty a { color: #d6af36; }
.et-curtain { position: absolute; inset: 0; z-index: 1; display: grid; place-content: center; gap: 12px;
  background: #05060a; color: #cfc4a9; font: 17px var(--font-ui); text-align: center; pointer-events: none; }
.et-curtain-bar { width: min(320px, 70vw); height: 4px; border-radius: 3px; background: rgba(240,230,200,0.12); overflow: hidden; }
.et-curtain-bar i { display: block; height: 100%; background: #d6af36; transition: width 0.3s ease; }
.et-fail { position: absolute; inset: 0; z-index: 2; display: grid; place-content: center; gap: 10px; text-align: center;
  background: rgba(5,6,10,0.94); color: #cfc4a9; font: 16px var(--font-ui); padding: 24px; }
.et-fail a { color: #d6af36; }
.et-title { position: absolute; inset: 0; display: grid; place-items: center; z-index: 3; pointer-events: none;
  animation: et-title 4.2s ease-in-out both; }
.et-title div { font: 600 clamp(28px, 4vw, 54px) var(--font-story); color: #f0e6c8;
  letter-spacing: 0.12em; text-align: center; padding: 18px 36px; text-shadow: 0 0 24px rgba(0,0,0,0.9), 0 2px 4px #000;
  border-top: 1px solid rgba(214,175,54,0.5); border-bottom: 1px solid rgba(214,175,54,0.5); }
@keyframes et-title { 0% { opacity: 0; transform: translateY(8px); } 12% { opacity: 1; transform: none; }
  82% { opacity: 1; } 100% { opacity: 0; } }
`;

type PingFx = { id: string; at: THREE.Vector3 };
type StreamPayload = { type: string; x?: number; y?: number; kind?: string; ref_id?: string; amount?: number; from_ref?: string; flavor?: string };
/** Where the Fast choice is kept between visits. */
const FAST_KEY = "ql.engine.fast";

// Plan 151 — the WebGPU renderer, behind ?gpu=1 while it is brought level with the WebGL one.
// Both it and its passes are fetched only when asked for: the ordinary table pays nothing for them.
const GpuPost = lazy(() => import("./gpu/GpuPost"));
const GPU_ASKED = typeof window !== "undefined" && new URLSearchParams(window.location.search).get("gpu") === "1";

/** A WebGPU renderer for the canvas r3f hands over, ready to draw. */
async function gpuRenderer(given: { canvas: unknown }): Promise<THREE.WebGLRenderer> {
  const { WebGPURenderer } = await import("three/webgpu");
  const renderer = new WebGPURenderer({ canvas: given.canvas as HTMLCanvasElement, antialias: false, powerPreference: "high-performance" });
  await renderer.init();
  // r3f types its renderer as the WebGL one; the two share the surface the table uses.
  return renderer as unknown as THREE.WebGLRenderer;
}

export default function EngineTable() {
  const { sessionId } = useParams<{ sessionId: string }>();
  const { data, refetch, isError } = useQuery({
    queryKey: ["table-projection", sessionId],
    queryFn: () => tableApi.getProjection(sessionId as string),
    enabled: !!sessionId,
    refetchOnWindowFocus: true,
    // A safety net under the event stream: a dropped connection must not freeze the TV mid-fight.
    refetchInterval: 8000,
    refetchIntervalInBackground: true,
  });
  const refetchRef = useRef(refetch);
  useEffect(() => {
    refetchRef.current = refetch;
  }, [refetch]);

  // Keyed on the map summary, not the whole projection: react-query keeps an unchanged
  // subtree's reference, so a hit or a heal does not rebuild the map — or the camera's home.
  const mapSummary = data?.map;
  const map = useMemo(() => (mapSummary ? resolveMap(mapSummary) : null), [mapSummary]);
  useEffect(() => {
    if (map) preloadProps(map);
  }, [map]);
  useEffect(() => {
    for (const t of data?.tokens ?? []) if (t.model_url) preloadFigure(t.model_url);
  }, [data]);
  const fog = useMemo(() => (data ? buildFog(data) : null), [data]);

  // Pings and hits arrive on the stream, not the projection: transient, played once.
  const [pings, setPings] = useState<PingFx[]>([]);
  const [fx, setFx] = useState<HitFx[]>([]);
  // A blow landing: the camera takes a small kick (Plan 113).
  const [kick, setKick] = useState<{ at: number; strength: number } | null>(null);
  const counter = useRef(0);
  const mapRef = useRef(map);
  const dataRef = useRef(data);
  useEffect(() => {
    mapRef.current = map;
    dataRef.current = data;
  }, [map, data]);
  // Plan 160 — what the DM has lit this map's lamps with, where each lamp reads it every frame.
  const lampGlow = data?.lamp_glow ?? null;
  useEffect(() => {
    grove.lit.value = lampGlow;
    return () => {
      grove.lit.value = null;
    };
  }, [lampGlow]);
  // Plan 162 — one carved panel filled in, read the same way.
  const marked = !!data?.mark;
  useEffect(() => {
    grove.mark.value = marked;
    return () => {
      grove.mark.value = false;
    };
  }, [marked]);
  useEventStream("table", sessionId, (raw) => {
    const e = raw as unknown as StreamPayload;
    if (e.type === "table.ping" && typeof e.x === "number" && typeof e.y === "number") {
      const m = mapRef.current;
      const d = dataRef.current;
      if (!m || !d?.map) return;
      counter.current += 1;
      setPings((cur) => [...cur, { id: `p${counter.current}`, at: pixelToCell(m, d.map!, e.x!, e.y!) }]);
      return;
    }
    if (e.type === "table.fx") {
      if (e.kind === "ko") {
        sfx("ko");
        return;
      }
      if (!e.ref_id || (e.kind !== "damage" && e.kind !== "heal")) return;
      // The sound of it: the swing or cast now, the landing when the bolt arrives.
      {
        const m = mapRef.current;
        const d = dataRef.current;
        const figs = m && d ? figures(m, d) : [];
        const from = e.from_ref ? figs.find((f) => f.ref === e.from_ref) : undefined;
        const to = figs.find((f) => f.ref === e.ref_id);
        if (from && to && from !== to) {
          const kind = strikeKind(e.flavor, from.cell.distanceTo(to.cell));
          const timing = TIMING[kind];
          sfx(kind === "melee" ? "whoosh" : kind === "shoot" ? "twang" : "cast");
          sfx(e.kind === "heal" ? "heal" : kind === "cast" ? "burst" : "hit", timing.impact);
          if (kind === "melee" && e.kind === "damage") setKick({ at: performance.now() + timing.impact, strength: 0.03 + Math.min(0.05, (e.amount ?? 0) * 0.003) });
        } else {
          sfx(e.kind === "heal" ? "heal" : "hit");
        }
      }
      counter.current += 1;
      setFx((cur) => [
        ...cur,
        {
          id: `f${counter.current}`,
          ref: e.ref_id!,
          kind: e.kind as "damage" | "heal",
          amount: typeof e.amount === "number" ? Math.abs(e.amount) : null,
          from: e.from_ref ?? null,
          flavor: e.flavor ?? null,
          at: performance.now(),
        },
      ]);
      return;
    }
    if (e.type === "table.roll") return;
    void refetchRef.current();
  });
  const dropPing = useCallback((id: string) => setPings((cur) => cur.filter((p) => p.id !== id)), []);
  const dropFx = useCallback((id: string) => setFx((cur) => cur.filter((f) => f.id !== id)), []);

  const [grid, setGrid] = useState(true);
  // Plan 151 — the scene's materials look for their WebGPU twins as they are made, so on that
  // renderer nothing is built until the twins are in.
  const [twinsIn, setTwinsIn] = useState(!GPU_ASKED);
  useEffect(() => {
    if (GPU_ASKED) void import("./gpu/nodes").then(() => setTwinsIn(true));
  }, []);
  // Plan 113 — Fast mode: chosen here, or turned on by the probe when the machine can't keep up.
  const [fast, setFast] = useState(() => {
    try {
      return localStorage.getItem(FAST_KEY) === "1";
    } catch {
      return false;
    }
  });
  const fastChosen = useRef(false);
  useEffect(() => {
    try {
      fastChosen.current = localStorage.getItem(FAST_KEY) !== null;
    } catch {
      fastChosen.current = false;
    }
  }, []);
  const toggleFast = () => {
    const next = !fast;
    setFast(next);
    fastChosen.current = true;
    try {
      localStorage.setItem(FAST_KEY, next ? "1" : "0");
    } catch {
      /* a private window forgets; fine */
    }
  };
  const [follow, setFollow] = useState(true);
  const [err, setErr] = useState<string | null>(null);
  const [frameNonce, setFrameNonce] = useState(0);
  // TaleSpire's keys (Plan 111 follow-up): Space hides the interface (hold to peek),
  // Tab turns names off and on, F1 shows the card, F2 returns to the board's view,
  // a double-click on the floor looks there. The camera keys live in <CameraKeys>.
  const [hud, setHud] = useState(true);
  const [peek, setPeek] = useState(false);
  const [labels, setLabels] = useState(true);
  const [cinema, setCinema] = useState(true);
  // What the scene may spend: Fast drops the expensive passes; Cinema allows the extras that cost a render.
  const quality = useMemo(() => ({ fast, cinema }), [fast, cinema]);
  // Sound: off/on for this machine; browsers need a touch before they will play anything.
  const [sound, setSound] = useState(soundEnabled);
  useEffect(() => {
    const arm = () => unlockSound();
    window.addEventListener("pointerdown", arm);
    window.addEventListener("keydown", arm);
    return () => {
      window.removeEventListener("pointerdown", arm);
      window.removeEventListener("keydown", arm);
    };
  }, []);
  const toggleSound = () => {
    const next = !sound;
    setSound(next);
    setSoundEnabled(next);
  };
  // A tick when the turn moves on.
  const lastTurn = useRef<string | null>(null);
  useEffect(() => {
    const ref = data?.active_token_ref ?? null;
    if (ref && lastTurn.current && ref !== lastTurn.current) sfx("turn");
    lastTurn.current = ref;
  }, [data?.active_token_ref]);
  const [help, setHelp] = useState(false);
  // The map whose party has been set down: the curtain waits for it, since the figures are the last to land.
  const [partyOn, setPartyOn] = useState<string | null>(null);
  const [homeNonce, setHomeNonce] = useState(0);
  const [focus, setFocus] = useState<{ at: THREE.Vector3; nonce: number } | null>(null);
  const lastClick = useRef<{ t: number; p: THREE.Vector3 } | null>(null);
  const spaceDown = useRef<number | null>(null);
  useEffect(() => {
    const typing = () => {
      const el = document.activeElement as HTMLElement | null;
      return el?.tagName === "INPUT" || el?.tagName === "TEXTAREA" || !!el?.isContentEditable;
    };
    const down = (e: KeyboardEvent) => {
      if (typing() || e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key === "F1") {
        e.preventDefault();
        setHelp((v) => !v);
      } else if (e.key === "F2") {
        e.preventDefault();
        setHomeNonce((n) => n + 1);
      } else if (e.key === "Tab") {
        e.preventDefault();
        if (!e.repeat) setLabels((v) => !v);
      } else if (e.key === " ") {
        e.preventDefault();
        if (e.repeat) return;
        spaceDown.current = performance.now();
        setHud((v) => {
          if (v) return false;
          setPeek(true);
          return v;
        });
      }
    };
    const up = (e: KeyboardEvent) => {
      if (e.key !== " " || spaceDown.current === null) return;
      const held = performance.now() - spaceDown.current;
      spaceDown.current = null;
      setPeek((wasPeek) => {
        if (wasPeek && held < 300) setHud(true);
        return false;
      });
    };
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    return () => {
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
    };
  }, []);
  // Plan 149 — who this screen may move. Opened with ?pc=<a player's key> it is that player's
  // own window: their figure, freely between fights and on their turn in one. Without, it is
  // the shared screen: whoever's turn it is, and nobody between fights. The server holds the rule.
  const qc = useQueryClient();
  const playKey = useMemo(() => new URLSearchParams(window.location.search).get("pc"), []);
  const myPcId = usePlayIdentity(playKey)?.pc_id ?? null;
  // A built scene can show the map's own picture instead: every detail the artist drew, lit and stood up.
  const [painted, setPainted] = useState(false);
  const [moving, setMoving] = useState(false);
  const [moveNote, setMoveNote] = useState<string | null>(null);
  const [dest, setDest] = useState<THREE.Vector3 | null>(null);
  const mover = useMemo(() => {
    if (!data) return null;
    const turnRef = data.combat_running ? (data.active_token_ref ?? null) : null;
    if (playKey) {
      const mine = myPcId ? data.tokens.find((t) => t.ref_id === myPcId) : undefined;
      if (!mine) return null;
      return { id: mine.id, name: mine.label, ready: !data.combat_running || turnRef === myPcId };
    }
    const up = turnRef ? data.tokens.find((t) => t.ref_id === turnRef && t.kind === "pc") : undefined;
    return up ? { id: up.id, name: up.label, ready: true } : null;
  }, [data, playKey, myPcId]);
  const canMove = !!mover?.ready;
  const movingNow = moving && canMove;
  const moveRef = useRef({ movingNow, mover });
  useEffect(() => {
    moveRef.current = { movingNow, mover };
  }, [movingNow, mover]);
  useEffect(() => {
    if (!dest) return;
    const t = window.setTimeout(() => setDest(null), 1400);
    return () => window.clearTimeout(t);
  }, [dest]);
  useEffect(() => {
    if (!moveNote) return;
    const t = window.setTimeout(() => setMoveNote(null), 4000);
    return () => window.clearTimeout(t);
  }, [moveNote]);
  const moveTo = useCallback(
    (p: THREE.Vector3) => {
      const m = mapRef.current;
      const d = dataRef.current;
      const who = moveRef.current.mover;
      if (!m || !d?.map || !who || !sessionId) return;
      const [x, y] = worldToPixel(m, d.map, p);
      setDest(p.clone());
      // The figure sets off at once; the table confirms (or puts it back).
      qc.setQueryData<TableProjection>(["table-projection", sessionId], (prev) =>
        prev ? { ...prev, tokens: prev.tokens.map((t) => (t.id === who.id ? { ...t, x, y } : t)) } : prev,
      );
      const sent = playKey ? tableApi.moveMine(playKey, sessionId, x, y) : tableApi.moveOnTurn(sessionId, x, y);
      sent.catch((e: unknown) => {
        setMoveNote(e instanceof Error && e.message ? e.message : "That move didn't go through.");
        void refetchRef.current();
      });
    },
    [qc, sessionId, playKey],
  );
  const onFloorClick = useCallback((p: THREE.Vector3) => {
    if (moveRef.current.movingNow) {
      moveTo(p);
      return;
    }
    const now = performance.now();
    const prev = lastClick.current;
    lastClick.current = { t: now, p: p.clone() };
    if (prev && now - prev.t < 400 && prev.p.distanceTo(p) < 0.6) {
      lastClick.current = null;
      setFocus((f) => ({ at: p.clone(), nonce: (f?.nonce ?? 0) + 1 }));
    }
  }, [moveTo]);
  // Plan 149 — the floors the party can walk to. One click arms a floor, a second goes: the
  // whole table follows, so it is never one stray click away.
  const [armedFloor, setArmedFloor] = useState<string | null>(null);
  useEffect(() => {
    if (!armedFloor) return;
    const t = window.setTimeout(() => setArmedFloor(null), 5000);
    return () => window.clearTimeout(t);
  }, [armedFloor]);
  const goToFloor = useCallback(
    (floorId: string) => {
      if (!sessionId) return;
      setArmedFloor(null);
      setMoving(false);
      const sent = playKey ? tableApi.leadToFloor(playKey, sessionId, floorId) : tableApi.goToFloor(sessionId, floorId);
      sent
        .then(() => refetchRef.current())
        .catch((e: unknown) => setMoveNote(e instanceof Error && e.message ? e.message : "That floor can't be reached right now."));
    },
    [sessionId, playKey],
  );
  // M: take hold of the figure, or let go.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = document.activeElement as HTMLElement | null;
      if (el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.isContentEditable)) return;
      if ((e.key === "m" || e.key === "M") && !e.ctrlKey && !e.metaKey && !e.altKey) setMoving((v) => !v);
      if (e.key === "Escape") setMoving(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const active = useMemo(() => {
    if (!map || !data) return null;
    return figures(map, data).find((f) => f.active) ?? null;
  }, [map, data]);
  const activeName = data?.initiative.find((i) => i.active)?.name ?? active?.label ?? null;
  // Whose turn it is, for the card in the corner: the token's portrait, and its side for the ring.
  const activeToken = data?.active_token_ref ? (data.tokens.find((t) => t.ref_id === data.active_token_ref) ?? null) : null;
  const turnTint = activeToken ? (activeToken.kind === "pc" ? "#d6af36" : activeToken.kind === "monster" ? "#c04a4a" : "#8a8a9a") : "#d6af36";
  // The order strip: from whoever is up, the next seven, with their portraits.
  const order = useMemo(() => {
    if (!data) return [];
    const list = data.initiative;
    const start = Math.max(0, list.findIndex((i) => i.active));
    const tintOf = (k: string) => (k === "pc" ? "#d6af36" : k === "monster" ? "#c04a4a" : "#8a8a9a");
    return list.slice(start).concat(list.slice(0, start)).slice(0, 8).map((i) => ({
      ref: i.ref,
      name: i.name,
      defeated: i.defeated,
      tint: tintOf(i.kind),
      image: data.tokens.find((t) => t.ref_id === i.ref)?.image_url ?? null,
    }));
  }, [data]);

  const home = useMemo(() => {
    if (!map) return { look: new THREE.Vector3(), eye: [0, 5, 5] as [number, number, number] };
    // ?look=<name> opens on one of the map's named views instead of its home view.
    const named = map.looks?.[new URLSearchParams(window.location.search).get("look") ?? ""];
    const at = named?.at ?? map.look;
    const [lx, lz] = toWorld(map, ...at);
    // What it looks at is the floor there, however high that floor stands.
    const look = new THREE.Vector3(lx, groundAt(map, at[0], at[1]) + 0.6, lz);
    const off = named?.eye ?? map.eye;
    const eye: [number, number, number] = [look.x + off[0], look.y + off[1], look.z + off[2]];
    return { look, eye };
  }, [map]);

  if (!sessionId) return null;
  if (isError) {
    return (
      <div className="et-root">
        <style>{CSS}</style>
        <div className="et-empty">This table isn't open. Check the link.</div>
      </div>
    );
  }
  if (!data || !map || !twinsIn) {
    return (
      <div className="et-root">
        <style>{CSS}</style>
        <div className="et-empty">{data && !data.map ? "Waiting for the DM to put a map on the table." : "Joining the table…"}</div>
      </div>
    );
  }

  // The home view, built once per map. OrbitControls copies its `target` prop whenever the
  // object changes, so a fresh Vector3 every render snapped the view back to home on every hit.
  const { look, eye } = home;


  return (
    <div className="et-root">
      <style>{CSS}</style>
      <div className={hud || peek ? "et-hud" : "et-hud hidden"}>
        <h1>{data.title || map.name}</h1>
        <button className={grid ? "on" : ""} onClick={() => setGrid((v) => !v)}>
          Grid
        </button>
        <button className={follow ? "on" : ""} onClick={() => setFollow((v) => !v)} title="Glide to whoever's turn it is">
          Follow the turn
        </button>
        <button disabled={!active} onClick={() => setFrameNonce((n) => n + 1)} title={active ? `Look at ${active.label}` : "Nobody's turn yet"}>
          Frame the turn
        </button>
        {map.surface === "built" && (
          <button className={painted ? "on" : ""} onClick={() => setPainted((v) => !v)} title="Stand the scene on the map's own picture">
            Painted
          </button>
        )}
        {mover && (
          <button
            className={movingNow ? "on" : ""}
            disabled={!canMove}
            onClick={() => setMoving((v) => !v)}
            title={canMove ? `Then click where ${mover.name} goes (M)` : `${mover.name} moves on their turn`}
          >
            {movingNow ? `Moving ${mover.name}: click the ground` : `Move ${mover.name}`}
          </button>
        )}
        <button className={cinema ? "on" : ""} onClick={() => setCinema((v) => !v)} title="Depth of field on whoever is framed">
          Cinema
        </button>
        <button className={fast ? "on" : ""} onClick={toggleFast} title="Less picture, more frames: no torch shadows, no depth of field, a plain pixel ratio">
          Fast
        </button>
        <button className={sound ? "on" : ""} onClick={toggleSound} title="Swings, bolts, heals, knockouts and the turn tick">
          Sound
        </button>
        <button className={help ? "on" : ""} onClick={() => setHelp((v) => !v)} title="The keys (F1)">
          ?
        </button>
        <Loading />
        {err && <small className="et-err">⚠ {err}</small>}
        {moveNote && <small className="et-err">{moveNote}</small>}
        <a className="et-flat" href={`/table/${sessionId}${playKey ? `?pc=${encodeURIComponent(playKey)}` : ""}`} title="The same table as a flat map">
          Flat map
        </a>
      </div>
      {(data.map?.floors?.length ?? 0) > 1 && (
        <nav className={hud || peek ? "et-floors" : "et-floors hidden"} aria-label="Floors">
          <small>Floors</small>
          {[...(data.map?.floors ?? [])].reverse().map((f) => {
            const here = f.id === data.map?.id;
            const armed = armedFloor === f.id;
            return (
              <button
                key={f.id}
                className={here ? "here" : armed ? "armed" : ""}
                disabled={here || data.combat_running}
                onClick={() => (armed ? goToFloor(f.id) : setArmedFloor(f.id))}
                title={here ? "The table is here" : data.combat_running ? "The DM changes floors during a fight" : "The whole table goes together"}
              >
                {armed ? `Go to ${f.name || "this floor"}? Everyone follows.` : f.name || "Floor"}
              </button>
            );
          })}
          {data.combat_running && <em>Floors wait for the fight to end.</em>}
        </nav>
      )}
      {/* Plan 162 — whoever the DM has set aside from the board. */}
      <AsideTray tokens={data.tokens} label={data.aside_label} style={{ top: 58 }} />
      {data.combat_running && activeName && (
        <div className={hud || peek ? "et-turn-card" : "et-turn-card hidden"} style={{ borderColor: turnTint }} aria-label={`${activeName}'s turn`}>
          {activeToken?.image_url ? (
            <img src={activeToken.image_url} alt="" style={{ borderColor: turnTint }} />
          ) : (
            <span className="et-turn-initial" style={{ borderColor: turnTint, color: turnTint }}>
              {activeName.trim().charAt(0).toUpperCase()}
            </span>
          )}
          <div>
            <small style={{ color: turnTint }}>{data.round ? `Round ${data.round} · ` : ""}now</small>
            <b>{activeName}</b>
          </div>
        </div>
      )}
      {data.combat_running && order.length > 1 && (
        <div className={hud || peek ? "et-order" : "et-order hidden"} aria-label="Turn order">
          {order.map((o, i) => (
            <div key={o.ref} className={(i === 0 ? "now" : "") + (o.defeated ? " down" : "")} title={o.name}>
              {o.image ? <img src={o.image} alt="" style={{ borderColor: o.tint }} /> : <i style={{ borderColor: o.tint, color: o.tint }}>{o.name.trim().charAt(0).toUpperCase()}</i>}
              <span>{o.name.split(" ")[0]}</span>
            </div>
          ))}
        </div>
      )}
      {help && (
        <div className="et-help">
          <table>
            <tbody>
              {KEY_HELP.map(([k, v]) => (
                <tr key={k}>
                  <td>{k}</td>
                  <td>{v}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <TitleCard title={data.title} />
      <LoadingCurtain key={map.id} waiting={partyOn !== map.id && !err} />
      {err && (
        <div className="et-fail" role="alert">
          <div>This screen couldn&rsquo;t build the 3D scene.</div>
          <div>
            <a href={`/table/${sessionId}`}>Open the Projector / TV view instead →</a>
          </div>
          <small style={{ opacity: 0.6 }}>{err}</small>
        </div>
      )}
      <Canvas
        // One canvas for the whole sitting: a floor change swaps the scene inside it, so the figures and
        // shaders the graphics card already holds stay put. Only a change of quality starts it over.
        key={fast ? "fast" : "full"}
        // A layer of its own, so the name labels the scene floats over itself stay under the curtain and the HUD.
        style={{ zIndex: 0 }}
        shadows={fast ? false : { type: THREE.VSMShadowMap }}
        dpr={fast ? 1 : [1, 1.5]}
        gl={GPU_ASKED ? gpuRenderer : { antialias: false, powerPreference: "high-performance" }}
        camera={{ fov: 42, near: 0.1, far: 260, position: eye }}
        onCreated={({ gl, scene }) => {
          // The WebGPU picture is graded in its own last pass (gpu/GpuPost), as the WebGL one is in Post.
          gl.toneMapping = GPU_ASKED ? THREE.NoToneMapping : THREE.AgXToneMapping;
          gl.toneMappingExposure = 1.15;
          // ?stats=1 — the renderer and scene on window.__ql, for measuring draw calls and frame cost.
          if (new URLSearchParams(window.location.search).get("stats") === "1") {
            (window as unknown as { __ql?: unknown }).__ql = { gl, scene };
          }
        }}
      >
        <SceneBoundary onError={(e) => setErr(e.message)}>
          <QualityContext.Provider value={quality}>
          {/* The warm-up reads the WebGL renderer's own bookkeeping; WebGPU builds its pipelines off the page's thread already. */}
          {!GPU_ASKED && <Warmer />}
          {!fast && <FpsProbe key={`fps:${map.id}`} onSlow={() => { if (!fastChosen.current) setFast(true); }} />}
          <Suspense key={map.id} fallback={null}>
            <MapScene map={map} painted={painted} grid={grid && !map.free} target={dest} darkness={data.darkness} fog={fog} weather={data.weather} onFloorClick={onFloorClick} revealedExits={data.revealed_exits ?? []}>
              {/* The figures are the biggest files. In a boundary of their own the room does not wait on them,
                  and is not built over again each time one lands. */}
              <Suspense fallback={null}>
                <Party map={map} projection={data} fog={fog} fx={fx} onFxDone={dropFx} labels={labels} />
                <Arrived onArrive={() => setPartyOn(map.id)} />
              </Suspense>
              {pings.map((p) => (
                <Ping key={p.id} at={p.at} onDone={() => dropPing(p.id)} />
              ))}
            </MapScene>
          </Suspense>
          </QualityContext.Provider>
        </SceneBoundary>
        <OrbitControls
          target={look}
          enablePan
          minDistance={3}
          maxDistance={80}
          maxPolarAngle={Math.PI / 2 - 0.06}
          mouseButtons={{ LEFT: THREE.MOUSE.ROTATE, MIDDLE: THREE.MOUSE.ROTATE, RIGHT: THREE.MOUSE.PAN }}
          makeDefault
        />
        <CameraHome id={map.id} home={{ eye, look }} />
        <CameraKeys home={{ eye, look }} homeNonce={homeNonce} />
        <Director
          at={active?.cell ?? null}
          nonce={frameNonce}
          follow={follow}
          focus={focus}
          kick={kick}
        />
        <RimLight />
        {GPU_ASKED ? (
          <Suspense fallback={null}>
            <GpuPost fast={fast} diorama={!!map.free && map.surface === "built" && !painted} />
          </Suspense>
        ) : (
          <Post fast={fast} cinema={cinema} lines={data?.look === "lines"} vivid={!map.dusk ? 0 : underground(map) ? 0.5 : 1} diorama={!!map.free && map.surface === "built" && !painted} shafts={map.dusk && (map.canopy || map.woods || map.trees?.length) ? 0.005 : 0} focus={focus ? [focus.at.x, 0.9, focus.at.z] : active ? [active.cell.x, 1.0, active.cell.z] : null} />
        )}
      </Canvas>
    </div>
  );
}
