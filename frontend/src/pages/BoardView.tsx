import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useParams } from "react-router-dom";
import {
  ArrowLeft,
  Clapperboard,
  CloudLightning,
  Dog,
  Dices,
  DoorOpen,
  ExternalLink,
  Flame,
  Hand,
  Hexagon,
  Grid3x3,
  Heart,
  Moon,
  Music,
  Crosshair,
  Ruler,
  Save,
  Snowflake,
  Sparkles,
  Sun,
  Swords,
  Target,
  Upload,
  Volume2,
  VolumeX,
  Waves,
  Landmark,
  Lamp,
} from "lucide-react";

import { adventuresApi } from "../api/adventures";
import { charactersApi } from "../api/characters";
import {
  EXPLORABLE_HEART,
  EXPLORABLE_NAVE,
  HELD_DOOR as EXPLORABLE_HELD_DOOR,
} from "../components/board/explorables";
import { monstersApi } from "../api/monsters";
import { sessionsApi } from "../api/sessions";
import { tableApi } from "../api/table";
import type { BattleMap, SessionCombatant, TableStateRead, TableToken } from "../api/types";
import { useAmbience } from "../components/board/ambience";
import Board3D, { type GridKind, type StrikeFx } from "../components/board/Board3D";
import { WEATHER_KINDS, type WeatherKind } from "../components/board/boardTheme";
import BoardTracker from "../components/board/BoardTracker";
import {
  importScenePresets,
  loadScenePresets,
  saveScenePresets,
  type ScenePreset,
  type ScenePresetImport,
} from "../components/board/scenePresets";
import { useEventStream } from "../hooks/useEventStream";
import { boardIdOf, floorLabel, floorsOf, isOtherFloor, tokensOnFloor } from "../lib/floors";
import { isHeld, rowsWithTokens, tokensDrawn } from "../lib/staging";

/**
 * BoardView — the DM 3D tabletop page (Plan 44), /sessions/:sessionId/board.
 *
 * DM-auth, screen-shared. 3D board left, live combat tracker right. Token
 * positions live in TableState.tokens (the same store the 2D console PATCHes),
 * HP flows through the combat tracker — the board visualizes state, it never
 * owns it.
 */


export default function BoardView() {
  const { sessionId } = useParams<{ sessionId: string }>();
  const qc = useQueryClient();

  const { data: session } = useQuery({
    queryKey: ["session", sessionId],
    queryFn: () => sessionsApi.get(sessionId!),
    enabled: !!sessionId,
  });
  const { data: adventure } = useQuery({
    queryKey: ["adventure", session?.adventure_id],
    queryFn: () => adventuresApi.get(session!.adventure_id),
    enabled: !!session?.adventure_id,
  });
  const campaignId = adventure?.campaign_id;

  const stateKey = ["table-state", sessionId];
  const { data: state } = useQuery({
    queryKey: stateKey,
    queryFn: () => tableApi.getState(sessionId!),
    enabled: !!sessionId,
  });
  const { data: maps = [] } = useQuery({
    queryKey: ["battle-maps", campaignId],
    queryFn: () => tableApi.listMaps(campaignId!),
    enabled: !!campaignId,
  });
  const { data: combat } = useQuery({
    queryKey: ["board-combat", sessionId],
    queryFn: () => sessionsApi.getCombatState(sessionId!),
    enabled: !!sessionId,
  });
  const { data: allChars = [] } = useQuery({
    queryKey: ["characters", campaignId],
    queryFn: () => charactersApi.list(campaignId!),
    enabled: !!campaignId,
  });

  const [boardPings, setBoardPings] = useState<
    { id: string; x: number; y: number; kind?: string | null; amount?: number | null }[]
  >([]);
  const pingSeq = useRef(0);
  const stingerRef = useRef<(kind: string) => void>(() => undefined);
  const [stormSeq, setStormSeq] = useState(0);

  useEventStream("table", sessionId, (event) => {
    if (event.type === "table.ping") {
      const p = event as typeof event & { x?: number; y?: number; kind?: string; amount?: number };
      if (typeof p.x !== "number" || typeof p.y !== "number") return;
      if (p.kind === "howl" || p.kind === "thunder" || p.kind === "sting") {
        stingerRef.current(p.kind);
        if (p.kind === "thunder") setStormSeq((s) => s + 1);
        return;
      }
      // The DM's own hit broadcasts skip the board — the native strike
      // animation already shows there; players get the burst + number.
      if (p.kind === "hit") return;
      pingSeq.current += 1;
      const id = `ping-${pingSeq.current}`;
      const ping = { id, x: p.x, y: p.y, kind: p.kind ?? null, amount: p.amount ?? null };
      setBoardPings((cur) => [...cur, ping]);
      window.setTimeout(() => setBoardPings((cur) => cur.filter((q) => q.id !== id)), 1600);
      return;
    }
    void qc.invalidateQueries({ queryKey: stateKey });
    void qc.invalidateQueries({ queryKey: ["board-combat", sessionId] });
  });

  const activeMap: BattleMap | null = maps.find((m) => m.id === state?.active_map_id) ?? null;

  const revealedRegionPoints = useMemo(() => {
    if (!activeMap) return [];
    const ids = new Set(state?.revealed_region_ids ?? []);
    return activeMap.regions.filter((r) => ids.has(r.id)).map((r) => r.points);
  }, [activeMap, state?.revealed_region_ids]);

  const party = useMemo(() => {
    const attending = new Set(session?.attending_pc_ids ?? []);
    return attending.size > 0 ? allChars.filter((c) => attending.has(c.id)) : allChars;
  }, [session, allChars]);

  const combatantByRef = useMemo(() => {
    const m = new Map<string, SessionCombatant>();
    for (const c of combat?.combatants ?? []) {
      m.set(c.id, c);
      if (c.character_id) m.set(c.character_id, c);
    }
    return m;
  }, [combat]);

  const activeRef = useMemo(() => {
    if (!combat || combat.combat_state !== "running" || !combat.active_combatant_id) return null;
    const c = combat.combatants.find((x) => x.id === combat.active_combatant_id);
    return c ? (c.character_id ?? c.id) : null;
  }, [combat]);

  const [gridKind, setGridKind] = useState<GridKind | null>(null);
  // Plan 85 — square by default on gridded maps; hex is a choice, not a surprise.
  // Plan 148 — and none of ours over a map that has its grid drawn into the art.
  const effectiveGrid: GridKind = gridKind ?? (activeMap?.grid_size && !activeMap.grid_drawn ? "square" : "off");
  // Plan 148 — on a board with floors, only the tokens on the floor the table is on.
  const tokensHere = useMemo(
    // Plan 153 — less the tray, and less anything set up for a different map.
    () =>
      tokensDrawn(
        tokensOnFloor(state?.tokens ?? [], floorsOf(maps, activeMap), activeMap?.id ?? null),
        activeMap?.id ?? null,
      ),
    [state?.tokens, maps, activeMap],
  );
  /** Plan 153 — standing on this map, on the DM's screens only. */
  const waitingCount = tokensHere.filter(isHeld).length;

  // Weather is SYNCED table state (Plan 46) — the players' views render it.
  const weather = ((state?.weather ?? "none") as WeatherKind) || "none";
  function setWeather(v: WeatherKind) {
    applyLocal({ weather: v === "none" ? null : v });
    void tableApi.updateState(sessionId!, { weather: v === "none" ? null : v });
  }
  const [cinema, setCinema] = useState(false);
  const [followTurn, setFollowTurn] = useState(true);
  // Plan 59 / P3 — the open ocean beyond the DECK map's edges. DISABLED
  // 8/5 (DM call): the plane overlaps the hex grid and the toggle didn't
  // behave; too late to touch the 3D engine before the freeze. Revisit
  // after 8/8 — flip this constant to re-enable for The Crossing.
  const seaHere = false as boolean;
  const [seaMode, setSeaModeState] = useState<"animated" | "static">(() =>
    localStorage.getItem("ql-sea-mode") === "static" ? "static" : "animated",
  );
  function toggleSea() {
    setSeaModeState((m) => {
      const next = m === "animated" ? "static" : "animated";
      localStorage.setItem("ql-sea-mode", next);
      return next;
    });
  }
  const [soundOn, setSoundOn] = useState(false);
  const [soundVol, setSoundVol] = useState(0.7);
  const [presets, setPresets] = useState<ScenePreset[]>(() => loadScenePresets(sessionId ?? ""));
  const torchSeq = useRef(0);

  const darkTimer = useRef<number | undefined>(undefined);
  function setDarknessLive(v: number) {
    applyLocal({ darkness: v });
    window.clearTimeout(darkTimer.current);
    darkTimer.current = window.setTimeout(
      () => void tableApi.updateState(sessionId!, { darkness: v }),
      180,
    );
  }

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [attackArmed, setAttackArmed] = useState(false);
  const [fxMode, setFxMode] = useState<string | null>(null);
  const [measuring, setMeasuring] = useState(false);
  const [measurePts, setMeasurePts] = useState<{ x: number; y: number }[]>([]);
  const [pendingAttack, setPendingAttack] = useState<{ attackerId: string; targetId: string } | null>(null);
  const [dmgDraft, setDmgDraft] = useState("");
  const [strike, setStrike] = useState<StrikeFx | null>(null);
  const seq = useRef(0);
  const strikeTimer = useRef<number | undefined>(undefined);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      if (e.key === "Escape") {
        setSelectedId(null);
        setAttackArmed(false);
        setPendingAttack(null);
        setFxMode(null);
        setMeasuring(false);
        setMeasurePts([]);
      }
      if (e.key === "m" || e.key === "M") {
        setMeasuring((v) => !v);
        setMeasurePts([]);
        setFxMode(null);
      }
      if ((e.key === "a" || e.key === "A") && selectedId) setAttackArmed((v) => !v);
      if ((e.key === "[" || e.key === "]") && selectedId) {
        const delta = e.key === "]" ? 0.25 : -0.25;
        const tokens = (qc.getQueryData<TableStateRead>(stateKey)?.tokens ?? []).map((t) =>
          t.id === selectedId
            ? { ...t, size: Math.min(3, Math.max(0.5, (t.size || 1) + delta)) }
            : t,
        );
        applyLocal({ tokens });
        void tableApi.updateState(sessionId!, { tokens });
      }
      if ((e.key === "Delete" || e.key === "Backspace") && selectedId) {
        const tokens = (qc.getQueryData<TableStateRead>(stateKey)?.tokens ?? []).filter(
          (t) => t.id !== selectedId,
        );
        applyLocal({ tokens });
        void tableApi.updateState(sessionId!, { tokens });
        setSelectedId(null);
        setAttackArmed(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- stateKey/applyLocal are stable per session
  }, [selectedId, sessionId, qc]);

  function applyLocal(partial: Partial<TableStateRead>) {
    qc.setQueryData<TableStateRead>(stateKey, (prev) => (prev ? { ...prev, ...partial } : prev));
  }
  function patchTokens(tokens: TableToken[]) {
    applyLocal({ tokens });
    void tableApi.updateState(sessionId!, { tokens });
  }

  function commitMove(id: string, x: number, y: number) {
    patchTokens((state?.tokens ?? []).map((t) => (t.id === id ? { ...t, x, y } : t)));
  }

  function addPartyTokens() {
    if (!activeMap || !state) return;
    if (party.length === 0) {
      window.alert(
        "This campaign has no player characters yet, so there's no party to add. " +
          "Tokens already on the board still work.",
      );
      return;
    }
    const existing = new Set(state.tokens.map((t) => t.ref_id).filter(Boolean));
    const fresh: TableToken[] = party
      .filter((pc) => !existing.has(pc.id))
      .map((pc, i) => ({
        id: `pc-${pc.id}`,
        kind: "pc" as const,
        ref_id: pc.id,
        label: pc.character_name,
        image_url: pc.figure_url ?? pc.portrait_url ?? null,
        style: pc.figure_url ? ("figure" as const) : null,
        x: activeMap.width * (0.3 + 0.1 * i),
        y: activeMap.height * 0.75,
        size: 1,
      }));
    if (fresh.length) {
      patchTokens([...state.tokens, ...fresh]);
    } else if (
      window.confirm(
        `All ${party.length} party member(s) are on the board.

` +
          "Re-form them in a rank at the near edge of this map?",
      )
    ) {
      let seat = 0;
      patchTokens(
        state.tokens.map((t) =>
          t.kind === "pc"
            ? {
                ...t,
                x: activeMap.width * (0.5 + (seat++ - 1.5) * 0.11),
                y: activeMap.height * 0.82,
              }
            : t,
        ),
      );
    }
  }

  function addLooseFoe() {
    if (!activeMap || !state) return;
    const name = window.prompt("Foe name:", "Wolf");
    if (!name) return;
    torchSeq.current += 1;
    const t: TableToken = {
      id: `loose-${torchSeq.current}-${state.tokens.length}`,
      kind: "monster",
      ref_id: null,
      label: name.slice(0, 60),
      image_url: null,
      x: activeMap.width * 0.5,
      y: activeMap.height * 0.3,
      size: 1,
    };
    patchTokens([...state.tokens, t]);
  }

  async function addFoesFromCombat() {
    if (!activeMap || !state) return;
    if (!combat?.combatants?.length) {
      window.alert(
        "This session has no combat roster yet. Build it and start combat from the " +
          "Session HUD — or use '+ Foe' here for a quick unlinked enemy.",
      );
      return;
    }
    // Plan 153 — a token set up ahead of the fight stands for its row by name.
    const existing = rowsWithTokens(state.tokens, combat.combatants);
    const foes = combat.combatants.filter((c) => !c.character_id && !existing.has(c.id));
    if (foes.length === 0) {
      window.alert("All combat foes are already on the board.");
      return;
    }
    // Resolve each distinct monster once for figure/portrait art.
    const monsterIds = [...new Set(foes.map((c) => c.monster_id).filter((m): m is string => !!m))];
    const art = new Map<string, { figure_url: string | null; image_url: string | null }>();
    await Promise.all(
      monsterIds.map(async (mid) => {
        try {
          const m = await monstersApi.get(mid);
          art.set(mid, { figure_url: m.figure_url, image_url: m.image_url });
        } catch {
          // Art is optional — token falls back to the initial disc.
        }
      }),
    );
    const fresh: TableToken[] = foes.map((c, i) => {
      const a = c.monster_id ? art.get(c.monster_id) : undefined;
      return {
        id: `foe-${c.id}`,
        kind: "monster" as const,
        ref_id: c.id,
        label: c.name,
        image_url: a?.figure_url ?? a?.image_url ?? null,
        style: a?.figure_url ? ("figure" as const) : null,
        x: activeMap.width * (0.3 + 0.1 * (i % 5)),
        y: activeMap.height * (0.22 + 0.12 * Math.floor(i / 5)),
        size: 1,
      };
    });
    if (fresh.length) patchTokens([...state.tokens, ...fresh]);
  }

  function addTorch() {
    if (!activeMap || !state) return;
    torchSeq.current += 1;
    const t = {
      id: `light-${torchSeq.current}-${state.tokens.length}`,
      kind: "light" as const,
      ref_id: null,
      label: "Torch",
      image_url: null,
      x: activeMap.width * 0.5,
      y: activeMap.height * 0.5,
      size: 1,
    };
    patchTokens([...state.tokens, t]);
  }

  function fireStrike(fx: Omit<StrikeFx, "seq">) {
    seq.current += 1;
    setStrike({ ...fx, seq: seq.current });
    window.clearTimeout(strikeTimer.current);
    strikeTimer.current = window.setTimeout(() => setStrike(null), 1600);
  }

  async function applyDamage(miss: boolean) {
    if (!pendingAttack) return;
    const { attackerId, targetId } = pendingAttack;
    setPendingAttack(null);
    setAttackArmed(false);
    if (miss) {
      fireStrike({ attackerId, targetId, amount: "miss" });
      return;
    }
    const amount = Math.max(0, Math.floor(Number(dmgDraft) || 0));
    if (amount <= 0) return;
    fireStrike({ attackerId, targetId, amount });
    const target = state?.tokens.find((t) => t.id === targetId);
    if (target) {
      // Broadcast the hit — burst + damage number on every player device.
      void tableApi.ping(sessionId!, target.x, target.y, "hit", amount);
    }
    const comb = target?.ref_id ? combatantByRef.get(target.ref_id) : null;
    if (comb) {
      const hp = Math.max(0, comb.hp_current - amount);
      await sessionsApi.patchCombatant(sessionId!, comb.id, {
        hp_current: hp,
        ...(hp === 0 && comb.type !== "pc" ? { defeated: true } : {}),
      });
      void qc.invalidateQueries({ queryKey: ["board-combat", sessionId] });
    }
  }

  const targetToken = pendingAttack ? state?.tokens.find((t) => t.id === pendingAttack.targetId) : null;
  const selectedToken = selectedId ? state?.tokens.find((t) => t.id === selectedId) : null;

  const torchCount = useMemo(
    () => (state?.tokens ?? []).filter((t) => t.kind === "light").length,
    [state?.tokens],
  );
  const stinger = useAmbience(soundOn, soundVol, {
    darkness: state?.darkness ?? 0,
    weather,
    torches: torchCount,
  });
  useEffect(() => {
    stingerRef.current = stinger;
  }, [stinger]);

  function castFx(x: number, y: number) {
    if (!fxMode) return;
    void tableApi.ping(sessionId!, x, y, fxMode === "ping" ? undefined : fxMode);
  }

  function measurePoint(x: number, y: number) {
    setMeasurePts((prev) => (prev.length >= 2 ? [{ x, y }] : [...prev, { x, y }]));
  }

  function fireStinger(kind: string) {
    void tableApi.ping(
      sessionId!,
      (activeMap?.width ?? 0) / 2,
      (activeMap?.height ?? 0) / 2,
      kind,
    );
  }

  function applyPreset(p: ScenePreset) {
    const patch = {
      active_map_id: p.mapId,
      darkness: p.darkness,
      weather: p.weather,
      title: p.title ?? "",
    };
    applyLocal(patch);
    void tableApi.updateState(sessionId!, patch);

    // Carry the board across with the scene. Without this the party keeps
    // the previous map's pixel coordinates and lands off the new one.
    const from = activeMap;
    const to = p.mapId ? maps.find((m) => m.id === p.mapId) : null;
    if (!to || !state || state.tokens.length === 0) return;
    if (from && from.id === to.id) return;
    const sx = from ? to.width / from.width : 1;
    const sy = from ? to.height / from.height : 1;
    let pcSeat = 0;
    const moved = state.tokens.map((t) => {
      if (t.kind === "pc") {
        // Re-form at the near edge, in a tidy rank, in party order.
        const seat = pcSeat++;
        return {
          ...t,
          x: to.width * (0.5 + (seat - 1.5) * 0.11),
          y: to.height * 0.82,
        };
      }
      return {
        ...t,
        x: Math.min(to.width * 0.97, Math.max(to.width * 0.03, t.x * sx)),
        y: Math.min(to.height * 0.97, Math.max(to.height * 0.03, t.y * sy)),
      };
    });
    patchTokens(moved);
  }

  function saveCurrentScene() {
    const name = window.prompt("Scene name:", activeMap?.name ?? "Scene");
    if (!name) return;
    const preset: ScenePreset = {
      name: name.slice(0, 24),
      mapId: state?.active_map_id ?? null,
      darkness: state?.darkness ?? 0,
      weather: state?.weather ?? null,
      title: state?.title || undefined,
    };
    const next = [...presets.filter((x) => x.name !== preset.name), preset];
    setPresets(next);
    saveScenePresets(sessionId!, next);
  }

  function removePreset(name: string) {
    const next = presets.filter((x) => x.name !== name);
    setPresets(next);
    saveScenePresets(sessionId!, next);
  }

  function importScenesFile(file: File) {
    // Presets live in this browser only — a checked-in scenes JSON
    // (e.g. campaigns/session-05-scenes.json) is the durable copy. Map
    // names resolve against the library so the file works on any DB.
    void file.text().then((text) => {
      let incoming: ScenePresetImport[];
      try {
        incoming = JSON.parse(text) as ScenePresetImport[];
        if (!Array.isArray(incoming)) throw new Error("not a list");
      } catch {
        window.alert("Not a scenes file — expected a JSON list of presets.");
        return;
      }
      const byName = (name: string) =>
        maps.find((m) => m.name.toLowerCase() === name.toLowerCase())?.id ?? null;
      const { presets: next, unresolved } = importScenePresets(sessionId!, incoming, byName);
      setPresets(next);
      if (unresolved.length) {
        window.alert(
          `Imported, but these couldn't find their map (applied as mood-only):\n${unresolved.join("\n")}`,
        );
      }
    });
  }

  return (
    <div style={{ position: "fixed", inset: 0, background: "#06060b", display: "flex", flexDirection: "column" }}>

      {/* header */}
      <header
        style={{
          display: "flex",
          alignItems: "center",
          gap: "0.8rem",
          padding: "0.4rem 0.9rem",
          borderBottom: "1px solid var(--border)",
          background: "var(--surface, #101016)",
          flexWrap: "wrap",
        }}
      >
        <Link to={`/sessions/${sessionId}/hud`} style={{ color: "var(--muted)", fontSize: "0.8rem" }}>
          <ArrowLeft size={14} aria-hidden="true" style={{ verticalAlign: "-2px" }} /> HUD
        </Link>
        <strong style={{ fontFamily: "var(--font-story)", color: "var(--gold)", fontSize: "0.95rem" }}>
          <Dices size={14} aria-hidden="true" style={{ verticalAlign: "-2px" }} /> 3D Board{session ? ` · ${session.title}` : ""}
        </strong>
        <select
          value={state?.active_map_id ?? ""}
          onChange={(e) => {
            applyLocal({ active_map_id: e.target.value || null });
            void tableApi.updateState(sessionId!, { active_map_id: e.target.value || null });
          }}
          style={{ fontSize: "0.78rem" }}
        >
          <option value="">Pick a map</option>
          {/* Plan 148 — a hidden floor can't go on the table; a floor says whose it is. */}
          {maps
            .filter((m) => !m.floor_hidden || m.id === state?.active_map_id)
            .map((m) => {
              const board = isOtherFloor(m) ? maps.find((b) => b.id === boardIdOf(m)) : null;
              return (
                <option key={m.id} value={m.id}>
                  {board ? `${board.name} · ${floorLabel(m)}` : m.name}
                </option>
              );
            })}
        </select>
        <div style={{ display: "flex", gap: 4 }}>
          {(["hex", "square", "off"] as const).map((k) => (
            <button
              key={k}
              className={effectiveGrid === k ? "btn" : "btn btn-ghost"}
              style={{ fontSize: "0.72rem", padding: "0.15rem 0.5rem" }}
              onClick={() => setGridKind(k)}
            >
              {k === "hex" ? (
                <>
                  <Hexagon size={14} aria-hidden="true" style={{ verticalAlign: "-2px" }} /> Hex
                </>
              ) : k === "square" ? (
                <>
                  <Grid3x3 size={14} aria-hidden="true" style={{ verticalAlign: "-2px" }} /> Square
                </>
              ) : (
                "Grid off"
              )}
            </button>
          ))}
        </div>
        <label
          style={{ display: "flex", alignItems: "center", gap: 6, fontSize: "0.72rem", color: "var(--muted)" }}
          title="Day–night dial: 0% = fey midday, 100% = deep night (torch time)"
        >
          {(state?.darkness ?? 0) > 0.5 ? <Moon size={14} aria-hidden="true" style={{ verticalAlign: "-2px" }} /> : <Sun size={14} aria-hidden="true" style={{ verticalAlign: "-2px" }} />}
          <input
            type="range"
            min={0}
            max={1}
            step={0.02}
            value={state?.darkness ?? 0}
            onChange={(e) => setDarknessLive(Number(e.target.value))}
            style={{ width: 90 }}
          />
          {Math.round((state?.darkness ?? 0) * 100)}%
        </label>
        <select value={weather} onChange={(e) => setWeather(e.target.value as WeatherKind)} style={{ fontSize: "0.75rem" }} title="Weather">
          {WEATHER_KINDS.map((w) => (
            <option key={w.value} value={w.value}>
              {w.label}
            </option>
          ))}
        </select>
        <button
          className={cinema ? "btn" : "btn btn-ghost"}
          style={{ fontSize: "0.72rem", padding: "0.15rem 0.5rem" }}
          onClick={() => setCinema((v) => !v)}
          title="Depth-of-field + vignette + slow drift (leave off if the projector struggles)"
        >
          <Clapperboard size={14} aria-hidden="true" style={{ verticalAlign: "-2px" }} /> Cinema
        </button>
        {seaHere && (
          <button
            className={seaMode === "animated" ? "btn" : "btn btn-ghost"}
            style={{ fontSize: "0.72rem", padding: "0.15rem 0.5rem" }}
            onClick={toggleSea}
            title="The open ocean beyond the deck. Kill switch: click to swap animated ↔ static band if the projector chugs."
          >
            <Waves size={14} aria-hidden="true" style={{ verticalAlign: "-2px" }} /> Sea{seaMode === "static" ? " (static)" : ""}
          </button>
        )}
        <button
          className={followTurn ? "btn" : "btn btn-ghost"}
          style={{ fontSize: "0.72rem", padding: "0.15rem 0.5rem" }}
          onClick={() => setFollowTurn((v) => !v)}
          title="Camera glides to the active combatant on turn change"
        >
          <Target size={14} aria-hidden="true" style={{ verticalAlign: "-2px" }} /> Follow
        </button>
        <a
          href={`${window.location.origin}/table/${sessionId}/3d`}
          target="_blank"
          rel="noreferrer"
          className="btn btn-ghost"
          style={{ fontSize: "0.72rem", padding: "0.15rem 0.5rem" }}
          title="The players' live 3D view — share THIS link instead of screen-sharing"
        >
          3D Table <ExternalLink size={14} aria-hidden="true" style={{ verticalAlign: "-2px" }} />
        </a>
        <button
          className={soundOn ? "btn" : "btn btn-ghost"}
          style={{ fontSize: "0.72rem", padding: "0.15rem 0.5rem" }}
          onClick={() => setSoundOn((v) => !v)}
          title="Procedural ambience: wind, birdsong by day, crickets by night, rain, fire crackle near torches"
          aria-label={soundOn ? "Turn the ambience off" : "Turn the ambience on"}
        >
          {soundOn ? <Volume2 size={14} aria-hidden="true" style={{ verticalAlign: "-2px" }} /> : <VolumeX size={14} aria-hidden="true" style={{ verticalAlign: "-2px" }} />}
        </button>
        {soundOn && (
          <input
            type="range"
            min={0}
            max={1}
            step={0.05}
            value={soundVol}
            onChange={(e) => setSoundVol(Number(e.target.value))}
            style={{ width: 60 }}
            title="Ambience volume"
          />
        )}
        <span style={{ marginLeft: "auto", fontSize: "0.7rem", color: "var(--muted)" }}>
          T top · Y tilt · A attack · [ ] size · Del remove · Esc deselect
        </span>
      </header>

      {/* scene presets — the session as one-click cinema */}
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: 6,
          padding: "0.25rem 0.9rem",
          borderBottom: "1px solid var(--border)",
          background: "var(--surface, #0d0d13)",
          flexWrap: "wrap",
        }}
      >
        <span style={{ fontSize: "0.75rem", color: "var(--muted)" }}>Scenes</span>
        {presets.map((p) => (
          <button
            key={p.name}
            className="btn btn-ghost"
            style={{ fontSize: "0.72rem", padding: "0.12rem 0.55rem" }}
            onClick={() => applyPreset(p)}
            onContextMenu={(e) => {
              e.preventDefault();
              removePreset(p.name);
            }}
            title={`map + ${Math.round(p.darkness * 100)}% dark + ${p.weather ?? "clear"}${p.title ? ` + "${p.title}"` : ""} — right-click to delete`}
          >
            {p.darkness > 0.5 ? <Moon size={14} aria-hidden="true" style={{ verticalAlign: "-2px" }} /> : <Sun size={14} aria-hidden="true" style={{ verticalAlign: "-2px" }} />} {p.name}
          </button>
        ))}
        <button
          className="btn btn-ghost"
          style={{ fontSize: "0.72rem", padding: "0.12rem 0.55rem", color: "var(--gold)" }}
          onClick={saveCurrentScene}
          title="Save the current map + darkness + weather + title as a one-click scene"
        >
          <Save size={14} aria-hidden="true" style={{ verticalAlign: "-2px" }} /> Save scene
        </button>
        <label
          className="btn btn-ghost"
          style={{ fontSize: "0.72rem", padding: "0.12rem 0.55rem", cursor: "pointer" }}
          title="Import scenes from a JSON file (e.g. campaigns/session-05-scenes.json) — same-name presets are replaced"
        >
          <Upload size={14} aria-hidden="true" style={{ verticalAlign: "-2px" }} /> Import
          <input
            type="file"
            accept="application/json,.json"
            style={{ display: "none" }}
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) importScenesFile(f);
              e.target.value = "";
            }}
          />
        </label>

        {/* Explorable panels — the DM's remote for the second screen. This is
            the DM board only; the players' /table view never renders it, and
            the two hidden hotspots are deliberately absent (they are found by
            clicking the art, never by a link). */}
        <span style={{ width: 1, height: 18, background: "var(--border)", margin: "0 4px" }} />
        <span style={{ fontSize: "0.75rem", color: "var(--muted)" }}>Panels</span>
        {(
          [
            [Landmark, "Nave: Covenant", `${EXPLORABLE_NAVE}#covenant`, "The Nave, the tablet"],
            [Lamp, "Heart: Lantern", `${EXPLORABLE_HEART}#lantern`, "The Heart, the sealed lantern"],
            [DoorOpen, "The Door", `${EXPLORABLE_HELD_DOOR}#door`, "Held Door, the standing water"],
            [DoorOpen, "Four Stations", `${EXPLORABLE_HELD_DOOR}#stations`, "Held Door, the crowned posts"],
          ] as const
        ).map(([Icon, label, href, tip]) => (
          <a
            key={href}
            className="btn btn-ghost"
            style={{ fontSize: "0.72rem", padding: "0.12rem 0.55rem", textDecoration: "none" }}
            href={href}
            target="_blank"
            rel="noreferrer"
            title={`${tip}: opens in a new tab`}
          >
            <Icon size={14} aria-hidden="true" style={{ verticalAlign: "-2px" }} /> {label}
          </a>
        ))}

        <span style={{ width: 1, height: 18, background: "var(--border)", margin: "0 4px" }} />
        <span style={{ fontSize: "0.75rem", color: "var(--muted)" }}>Cast</span>
        {(
          [
            ["ping", Crosshair, "Look-here ping"],
            ["fire", Flame, "Fire burst"],
            ["frost", Snowflake, "Frost burst"],
            ["heal", Heart, "Healing sparkle"],
            ["arcane", Sparkles, "Arcane burst"],
          ] as const
        ).map(([mode, Icon, tip]) => (
          <button
            key={mode}
            className={fxMode === mode ? "btn" : "btn btn-ghost"}
            style={{ fontSize: "0.72rem", padding: "0.12rem 0.45rem" }}
            onClick={() => {
              setFxMode((cur) => (cur === mode ? null : mode));
              setMeasuring(false);
            }}
            title={`${tip}: click the board to cast on every screen (Esc to stop)`}
            aria-label={tip}
          >
            <Icon size={14} aria-hidden="true" style={{ verticalAlign: "-2px" }} />
          </button>
        ))}
        <span style={{ width: 1, height: 18, background: "var(--border)", margin: "0 4px" }} />
        <span style={{ fontSize: "0.75rem", color: "var(--muted)" }}>Sting</span>
        {(
          [
            ["howl", Dog, "Wolf howl on every device with sound on"],
            ["thunder", CloudLightning, "Thunder roll"],
            ["sting", Music, "Dramatic sting"],
          ] as const
        ).map(([kind, Icon, tip]) => (
          <button
            key={kind}
            className="btn btn-ghost"
            style={{ fontSize: "0.72rem", padding: "0.12rem 0.45rem" }}
            onClick={() => fireStinger(kind)}
            title={tip}
            aria-label={tip}
          >
            <Icon size={14} aria-hidden="true" style={{ verticalAlign: "-2px" }} />
          </button>
        ))}
        <button
          className={measuring ? "btn" : "btn btn-ghost"}
          style={{ fontSize: "0.72rem", padding: "0.12rem 0.55rem", marginLeft: 4 }}
          onClick={() => {
            setMeasuring((v) => !v);
            setMeasurePts([]);
            setFxMode(null);
          }}
          title="Measure (M): click two points for the distance in cells and feet"
          aria-label="Measure"
        >
          <Ruler size={14} aria-hidden="true" style={{ verticalAlign: "-2px" }} />
        </button>
      </div>

      {/* body */}
      <div style={{ flex: 1, display: "flex", minHeight: 0 }}>
        <div style={{ flex: 1, position: "relative", minWidth: 0 }}>
          {activeMap ? (
            <Board3D
              map={activeMap}
              tokens={tokensHere}
              combatantByRef={combatantByRef}
              activeRef={activeRef}
              gridKind={effectiveGrid}
              selectedId={selectedId}
              attackArmed={attackArmed}
              strike={strike}
              darkness={state?.darkness ?? 0}
              weather={weather}
              cinema={cinema}
              followTurn={followTurn}
              sea={seaHere ? seaMode : "off"}
              fogOn={state?.fog_on ?? false}
              revealedRegions={revealedRegionPoints}
              brushReveals={state?.brush_reveals ?? []}
              fogOpacity={0.32}
              pings={boardPings}
              stormFlash={stormSeq}
              castMode={!!fxMode}
              onCast={castFx}
              measureMode={measuring}
              onMeasure={measurePoint}
              measurePts={measurePts}
              onSelect={(id) => {
                setSelectedId(id);
                if (!id) setAttackArmed(false);
              }}
              onMoveCommit={commitMove}
              onPickTarget={(attackerId, targetId) => {
                setPendingAttack({ attackerId, targetId });
                setDmgDraft("");
              }}
            />
          ) : (
            <div style={{ height: "100%", display: "flex", alignItems: "center", justifyContent: "center", color: "var(--muted)", fontSize: "0.9rem", textAlign: "center", padding: "2rem" }}>
              <div>
                No active map. Pick one in the header — or upload maps under
                <br />
                Campaign → Battle Maps first.
              </div>
            </div>
          )}

          {selectedToken && (
            <div style={{ position: "absolute", left: 12, bottom: 12, background: "rgba(6,6,12,0.8)", border: "1px solid var(--border)", borderRadius: 8, padding: "0.3rem 0.7rem", fontSize: "0.75rem", color: "var(--text)" }}>
              Selected: <strong>{selectedToken.label}</strong>
              {attackArmed ? " · Attack ready: click a target" : " · click the ground to move, A to attack, Del to remove"}
            </div>
          )}

          {/* damage prompt */}
          {pendingAttack && targetToken && (
            <div style={{ position: "absolute", inset: 0, display: "flex", alignItems: "center", justifyContent: "center", background: "rgba(3,3,7,0.45)" }}>
              <div style={{ background: "var(--surface, #16161c)", border: "1px solid var(--border)", borderRadius: 12, padding: "1rem 1.2rem", display: "flex", flexDirection: "column", gap: "0.7rem", minWidth: 260 }}>
                <strong style={{ fontFamily: "var(--font-story)", color: "var(--gold)", fontSize: "0.9rem" }}>
                  <Swords size={14} aria-hidden="true" style={{ verticalAlign: "-2px" }} /> Damage to {targetToken.label}
                </strong>
                <input
                  autoFocus
                  type="number"
                  min={0}
                  value={dmgDraft}
                  onChange={(e) => setDmgDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") void applyDamage(false);
                    if (e.key === "Escape") setPendingAttack(null);
                  }}
                  placeholder="damage"
                  style={{ fontSize: "1.1rem", textAlign: "center" }}
                />
                <div style={{ display: "flex", gap: 6, justifyContent: "center" }}>
                  <button className="btn" onClick={() => void applyDamage(false)}>
                    Hit
                  </button>
                  <button className="btn btn-ghost" onClick={() => void applyDamage(true)}>
                    Miss
                  </button>
                  <button className="btn btn-ghost" onClick={() => setPendingAttack(null)}>
                    Cancel
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>

        {/* sidebar */}
        <aside
          style={{
            width: 320,
            borderLeft: "1px solid var(--border)",
            background: "var(--surface, #101016)",
            padding: "0.8rem",
            display: "flex",
            flexDirection: "column",
            gap: "0.8rem",
            minHeight: 0,
            overflowY: "auto",
          }}
        >
          <div style={{ display: "flex", gap: 5, flexWrap: "wrap" }}>
            <button className="btn btn-ghost" style={{ fontSize: "0.72rem" }} onClick={addPartyTokens} disabled={!activeMap}>
              + Party
            </button>
            <button
              className="btn btn-ghost"
              style={{ fontSize: "0.72rem" }}
              onClick={addLooseFoe}
              disabled={!activeMap}
              title="A quick enemy token with no combat roster needed"
            >
              + Foe
            </button>
            <button
              className="btn btn-ghost"
              style={{ fontSize: "0.72rem" }}
              onClick={() => void addFoesFromCombat()}
              disabled={!activeMap}
              title={
                combat?.combatants?.length
                  ? "One token per non-PC combatant, linked for HP + turn glow"
                  : "Build the roster and start combat from the Session HUD first"
              }
            >
              + Foes (from combat)
            </button>
            <button className="btn btn-ghost" style={{ fontSize: "0.72rem" }} onClick={addTorch} disabled={!activeMap} title="A movable point light — select + Del to remove">
              + Torch
            </button>
            {waitingCount > 0 && (
              <button
                className="btn"
                style={{ fontSize: "0.72rem" }}
                title="Some tokens here are on your screens only. This puts them all on the players' screens at once"
                onClick={() => {
                  if (!sessionId) return;
                  void tableApi.showWaiting(sessionId).then((fresh) => {
                    qc.setQueryData<TableStateRead>(stateKey, fresh);
                    void qc.invalidateQueries({ queryKey: ["board-table", sessionId] });
                  });
                }}
              >
                Show the players ({waitingCount})
              </button>
            )}
            {/* Plan 72 — one click flips a whole hostile group to neutral. */}
            {[...new Set((state?.tokens ?? []).filter((t) => t.kind === "monster" && t.group).map((t) => t.group as string))].map((g) => (
              <button
                key={g}
                className="btn btn-ghost"
                style={{ fontSize: "0.72rem", color: "var(--gold)" }}
                title={`Every hostile token tagged "${g}" stops fighting — rings go grey`}
                onClick={() => {
                  if (!sessionId) return;
                  void tableApi.standDown(sessionId, g).then(() => qc.invalidateQueries({ queryKey: ["board-table", sessionId] }));
                }}
              >
                <Hand size={14} aria-hidden="true" style={{ verticalAlign: "-2px" }} /> Stand down: {g}
              </button>
            ))}
          </div>
          <BoardTracker sessionId={sessionId!} combat={combat} />
        </aside>
      </div>
    </div>
  );
}
