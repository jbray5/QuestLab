import { useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";

import { type Npc, npcsApi } from "../../api/npcs";
import { sessionsApi } from "../../api/sessions";
import { tableApi } from "../../api/table";
import type { BattleMap, LampGlow, MapDress, PlayerCharacter, TableStateRead, TableToken } from "../../api/types";
import { floorsOf, partyTogether, tokensOnFloor } from "../../lib/floors";
import { isHeld, rowsWithTokens, tokensDrawn, trayFor } from "../../lib/staging";
import type { ScenePreset } from "../board/scenePresets";

export type CanvasMode = "ping" | "place" | "reveal" | "hide";

const ID_SALT = Date.now().toString(36);

/** Even-odd point-in-polygon, in image pixels. */
function insidePolygon(x: number, y: number, poly: number[][]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i];
    const [xj, yj] = poly[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/**
 * useTableController — one brain for every DM surface that drives the projected
 * table (Plan 75). The Table console modal and the HUD's inline 🎮 Live pane both
 * read the same table state and share the same optimistic-PATCH helpers, so a
 * token dragged in one is exactly where you left it in the other. Every write
 * also nudges the HUD / 3D Board copies of the state so their "● live" markers
 * stay honest.
 *
 * Plan 148 — floors. `liveMap` is what the players' screens show. `activeMap`
 * is the map on the DM's canvas: the same one, unless the DM is looking at a
 * hidden floor (`peek`), which never moves the table. New tokens belong to the
 * floor on the canvas, and `tokensHere` are the ones standing on it. Every
 * write still sends the whole token list, other floors included.
 */
export function useTableController(sessionId: string, campaignId: string, party: PlayerCharacter[]) {
  const qc = useQueryClient();
  const key = ["table-state", sessionId];
  const [mode, setMode] = useState<CanvasMode>("ping");
  const darkTimer = useRef<number | undefined>(undefined);
  const idc = useRef(0);
  // Salted per page load so a reload never re-mints an id already on the board.
  const genId = (prefix: string) => `${prefix}-${ID_SALT}-${(idc.current += 1)}`;

  const { data: state } = useQuery({
    queryKey: key,
    queryFn: () => tableApi.getState(sessionId),
  });
  const { data: maps = [] } = useQuery({
    queryKey: ["battle-maps", campaignId],
    queryFn: () => tableApi.listMaps(campaignId),
  });
  const { data: combat } = useQuery({
    queryKey: ["board-combat", sessionId],
    queryFn: () => sessionsApi.getCombatState(sessionId),
  });

  const liveMap: BattleMap | null = maps.find((m) => m.id === state?.active_map_id) ?? null;
  const floors = floorsOf(maps, liveMap);
  const [peekId, setPeekId] = useState<string | null>(null);
  const peekMap = peekId ? (floors.find((f) => f.id === peekId && f.id !== liveMap?.id) ?? null) : null;
  const peeking = !!peekMap;
  const activeMap: BattleMap | null = peekMap ?? liveMap;
  /** New tokens stand on the floor the DM is looking at. */
  const floorStamp: { floor?: string } = floors.length > 0 && activeMap ? { floor: activeMap.id } : {};
  // Plan 153 — less the tray, and less anything set up for a different map.
  const tokensHere = tokensDrawn(tokensOnFloor(state?.tokens ?? [], floors, activeMap?.id ?? null), activeMap?.id ?? null);
  /** Plan 153 — standing on this map, on the DM's screens only. */
  const waitingHere = peeking ? [] : tokensHere.filter(isHeld);
  /** Plan 153 — not placed yet. */
  const tray = trayFor(state?.tokens ?? [], activeMap?.id ?? null);
  const [trayPick, setTrayPick] = useState<string | null>(null);

  function syncSiblings() {
    void qc.invalidateQueries({ queryKey: ["hud-table", sessionId] });
    void qc.invalidateQueries({ queryKey: ["board-table", sessionId] });
  }
  function applyLocal(partial: Partial<TableStateRead>) {
    qc.setQueryData<TableStateRead>(key, (prev) => (prev ? { ...prev, ...partial } : prev));
  }
  function patchNow(partial: Partial<Omit<TableStateRead, "lamp_glow" | "map_dress">>) {
    applyLocal(partial);
    void tableApi.updateState(sessionId, partial).then(syncSiblings);
  }
  function setDarknessLive(v: number) {
    applyLocal({ darkness: v });
    window.clearTimeout(darkTimer.current);
    darkTimer.current = window.setTimeout(
      () => void tableApi.updateState(sessionId, { darkness: v }).then(syncSiblings),
      180,
    );
  }

  /** Plan 160 — the map the players see has a lamp that waits for the DM to light it. */
  const lampWaits = !!(liveMap?.scene as { lamps?: { unlit?: boolean }[] } | undefined)?.lamps?.some((l) => l?.unlit === true);
  const lampGlow: LampGlow | null = liveMap ? (state?.lamp_glow?.[liveMap.id] ?? null) : null;
  function setLampGlow(glow: LampGlow | null) {
    if (!liveMap) return;
    const all = { ...(state?.lamp_glow ?? {}) };
    if (glow) all[liveMap.id] = glow;
    else delete all[liveMap.id];
    applyLocal({ lamp_glow: all });
    void tableApi.updateState(sessionId, { lamp_glow: glow }).then(syncSiblings);
  }

  /** Plan 162 — what is switched on for the map the players see: its look, its lamp's mark, round notes. */
  const dress: MapDress = (liveMap && state?.map_dress?.[liveMap.id]) || {};
  function setDress(change: { look?: "lines" | null; mark?: boolean; round_notes?: Record<string, string> }) {
    if (!liveMap) return;
    const next: MapDress = { ...dress };
    if ("look" in change) next.look = change.look ?? null;
    if ("mark" in change) next.mark = !!change.mark;
    if ("round_notes" in change) next.rounds = change.round_notes ?? {};
    applyLocal({ map_dress: { ...(state?.map_dress ?? {}), [liveMap.id]: next } });
    void tableApi.updateState(sessionId, change).then(syncSiblings);
  }
  /** Plan 162 — the map the players see has a lamp with carved marks. */
  const lampMarked = !!(liveMap?.scene as { lamps?: { marks?: number }[] } | undefined)?.lamps?.some((l) => (l?.marks ?? 0) > 0);
  /** Plan 162 — tokens set aside from the board, whichever floor they were on. */
  const asideTokens = (state?.tokens ?? []).filter((tok) => tok.aside && !tok.stage);
  function setAside(id: string, aside: boolean) {
    patchNow({ tokens: (state?.tokens ?? []).map((tok) => (tok.id === id ? { ...tok, aside: aside || null } : tok)) });
  }

  function toggleRegion(id: string) {
    const cur = state?.revealed_region_ids ?? [];
    patchNow({
      revealed_region_ids: cur.includes(id) ? cur.filter((r) => r !== id) : [...cur, id],
    });
  }

  /** Where a party should stand when it arrives on this map. */
  function partyAnchor(count: number) {
    const unit =
      activeMap!.grid_size && activeMap!.grid_size > 0
        ? activeMap!.grid_size
        : Math.min(activeMap!.width, activeMap!.height) / 20;
    return {
      cx: activeMap!.width * 0.5,
      cy: activeMap!.height * 0.72,
      step: Math.max(unit * 1.2, Math.min(activeMap!.width * 0.11, activeMap!.width / (count + 1))),
    };
  }

  /**
   * Plan 96 — lay the party out in a line again. "+ Party" only ever adds PCs
   * who are missing, so after a map swap the DM had no way to un-clump them
   * short of dragging four tokens.
   */
  function regroupParty() {
    if (!activeMap || !state) return;
    const pcTokens = tokensHere.filter((t) => t.kind === "pc");
    if (!pcTokens.length) {
      addPartyTokens();
      return;
    }
    const here = new Set(pcTokens.map((t) => t.id));
    const { cx, cy, step } = partyAnchor(pcTokens.length);
    let i = 0;
    const moved = state.tokens.map((t) => {
      if (!here.has(t.id)) return t;
      const x = Math.round(cx + (i - (pcTokens.length - 1) / 2) * step);
      i += 1;
      return { ...t, x, y: Math.round(cy) };
    });
    patchNow({ tokens: moved });
  }

  function addPartyTokens() {
    if (!activeMap || !state) return;
    const existingRefs = new Set(state.tokens.map((t) => t.ref_id).filter(Boolean));
    const newcomers = party.filter((pc) => !existingRefs.has(pc.id));
    // Plan 148 — PCs standing on another floor come to this one.
    const hereIds = new Set(tokensHere.map((t) => t.id));
    const climbing = state.tokens.filter((t) => t.kind === "pc" && !hereIds.has(t.id));
    const arriving = newcomers.length + climbing.length;
    if (!arriving) return;
    // Plan 83 — with fog on, the party lands inside the first revealed region
    // instead of somewhere in the dark.
    const unit = activeMap.grid_size && activeMap.grid_size > 0 ? activeMap.grid_size : Math.min(activeMap.width, activeMap.height) / 20;
    let cx = activeMap.width * 0.5;
    let cy = activeMap.height * 0.72;
    let step = activeMap.width * 0.11;
    const lit = state.fog_on
      ? (state.revealed_region_ids ?? [])
          .map((id) => activeMap.regions.find((r) => r.id === id)?.points)
          .find((p): p is number[][] => Array.isArray(p) && p.length >= 3)
      : undefined;
    if (lit) {
      const xs = lit.map((p) => p[0]);
      const ys = lit.map((p) => p[1]);
      cx = xs.reduce((a, b) => a + b, 0) / xs.length;
      cy = ys.reduce((a, b) => a + b, 0) / ys.length;
      const w = Math.max(...xs) - Math.min(...xs);
      step = Math.max(unit, Math.min(unit * 1.4, w / (arriving + 1)));
    }
    let slot = 0;
    const spot = () => {
      const x = Math.round(cx + (slot - (arriving - 1) / 2) * step);
      slot += 1;
      return { x, y: Math.round(cy) };
    };
    const climbingIds = new Set(climbing.map((t) => t.id));
    const moved = state.tokens.map((t) => (climbingIds.has(t.id) ? { ...t, ...spot(), ...floorStamp } : t));
    const fresh: TableToken[] = newcomers.map((pc) => ({
      id: `pc-${pc.id}`,
      kind: "pc" as const,
      ref_id: pc.id,
      label: pc.character_name,
      image_url: pc.portrait_url ?? null,
      ...spot(),
      size: 1,
      ...floorStamp,
    }));
    patchNow({ tokens: [...moved, ...fresh] });
  }

  function addToken(kind: "monster" | "custom") {
    if (!activeMap || !state) return;
    let label = "Marker";
    if (kind === "monster") {
      const name = window.prompt("Foe name:", "Wolf");
      if (!name) return;
      label = name.slice(0, 60);
    }
    const t: TableToken = {
      id: genId(kind),
      kind,
      ref_id: null,
      label,
      image_url: null,
      x: activeMap.width * 0.5,
      y: activeMap.height * 0.4,
      size: 1,
      ...floorStamp,
    };
    patchNow({ tokens: [...state.tokens, t] });
  }

  // Plan 94 — the campaign's NPCs, so the DM can stand one up on the board.
  const { data: npcs = [] } = useQuery({
    queryKey: ["npcs", campaignId],
    queryFn: () => npcsApi.list(campaignId),
    enabled: !!campaignId,
  });

  /** Drop an NPC on the map using its standee, falling back to its portrait. */
  function addNpcToken(npc: Npc) {
    if (!activeMap || !state) return;
    const art = npc.figure_url ?? npc.portrait_url ?? null;
    const t: TableToken = {
      id: genId("custom"),
      kind: "custom",
      ref_id: null,
      label: npc.name.slice(0, 60),
      image_url: art,
      style: npc.figure_url ? "figure" : null,
      x: activeMap.width * 0.5,
      y: activeMap.height * 0.4,
      size: 1,
      ...floorStamp,
    };
    patchNow({ tokens: [...state.tokens, t] });
  }

  async function addFoesFromCombat() {
    if (!activeMap || !state) return;
    // Plan 82 — the HUD edits combat through its own query; read the server's
    // current roster instead of a possibly stale cache so foes land first time.
    const live = await sessionsApi.getCombatState(sessionId).catch(() => combat);
    if (!live) return;
    qc.setQueryData(["board-combat", sessionId], live);
    // Plan 153 — a token set up ahead of the fight stands for its row by name, so it is not made twice.
    const existingRefs = rowsWithTokens(state.tokens, live.combatants);
    // ref_id = SessionCombatant.id so HP bars + turn glow track monsters too (Plan 44).
    const fresh: TableToken[] = live.combatants
      .filter((c) => !c.character_id && !existingRefs.has(c.id))
      .map((c, i) => ({
        id: `foe-${c.id}`,
        kind: "monster" as const,
        ref_id: c.id,
        label: c.name,
        image_url: null,
        x: activeMap.width * (0.3 + 0.1 * (i % 5)),
        y: activeMap.height * (0.22 + 0.12 * Math.floor(i / 5)),
        size: 1,
        ...floorStamp,
      }));
    if (fresh.length) patchNow({ tokens: [...state.tokens, ...fresh] });
  }

  function removeToken(id: string) {
    if (!state) return;
    patchNow({ tokens: state.tokens.filter((t) => t.id !== id) });
  }
  function moveTokenLocal(id: string, x: number, y: number) {
    applyLocal({ tokens: (state?.tokens ?? []).map((t) => (t.id === id ? { ...t, x, y } : t)) });
  }
  function commitTokens() {
    // The cache, not this render's copy: the drag's last move may not have rendered yet.
    const now = qc.getQueryData<TableStateRead>(key) ?? state;
    if (now) void tableApi.updateState(sessionId, { tokens: now.tokens }).then(syncSiblings);
  }

  /** Paint a reveal where the DM taps: a 3-cell circle. Turns fog on so it shows. */
  function revealAt(x: number, y: number) {
    if (!state || !activeMap) return;
    const r = 3 * (activeMap.grid_size || Math.round(activeMap.width / 24));
    patchNow({ fog_on: true, brush_reveals: [...(state.brush_reveals ?? []), { x, y, r }] });
  }
  /**
   * Plan 133 — the other half of Reveal: tap a revealed spot and the fog closes
   * over it again (every reveal circle and revealed fog area under the tap).
   */
  function hideAt(x: number, y: number) {
    if (!state || !activeMap) return;
    const brushes = state.brush_reveals ?? [];
    const ids = state.revealed_region_ids ?? [];
    const keptBrushes = brushes.filter((b) => (x - b.x) ** 2 + (y - b.y) ** 2 > b.r * b.r);
    const keptIds = ids.filter((id) => {
      const poly = activeMap.regions.find((r) => r.id === id)?.points;
      return !(poly && poly.length >= 3 && insidePolygon(x, y, poly));
    });
    if (keptBrushes.length === brushes.length && keptIds.length === ids.length) return;
    patchNow({ brush_reveals: keptBrushes, revealed_region_ids: keptIds });
  }
  function clearReveals() {
    patchNow({ brush_reveals: [], revealed_region_ids: [] });
  }
  /** Plan 112 — a hidden exit is found (or hidden again): an "exit:<key>" reveal. */
  function revealExit(key: string, on: boolean) {
    const tag = "exit:" + key;
    const ids = (state?.revealed_region_ids ?? []).filter((i) => i !== tag);
    patchNow({ revealed_region_ids: on ? [...ids, tag] : ids });
  }
  /** The party goes through: the far map becomes active and the PCs stand at its landing. */
  function descend(mapId: string, x: number, y: number) {
    if (!state) return;
    const pcs = state.tokens.filter((t) => t.kind === "pc");
    let i = 0;
    const here = new Set(floors.map((f) => f.id));
    const moved = state.tokens.map((t) => {
      // A monster the players were shown stays on the map it stood on, as the server keeps it on any other map change.
      if (t.kind === "monster" && !t.stage && liveMap && liveMap.id !== mapId && !here.has(mapId)) {
        return { ...t, stage: "held" as const, floor: t.floor && here.has(t.floor) ? t.floor : liveMap.id };
      }
      if (t.kind !== "pc") return t;
      const nx = Math.round(x + (i - (pcs.length - 1) / 2) * 72);
      i += 1;
      return { ...t, x: nx, y: Math.round(y) };
    });
    patchNow({ active_map_id: mapId, tokens: moved });
  }

  /** Plan 153 — take the server's copy after it rewrote the tokens itself. */
  function takeFresh(fresh: TableStateRead) {
    qc.setQueryData<TableStateRead>(key, fresh);
    syncSiblings();
  }
  /** Plan 153 — every token waiting on this map appears on the players' screens at once; or just `ids`. */
  function showWaiting(ids?: string[]) {
    void tableApi.showWaiting(sessionId, ids).then(takeFresh);
  }
  /** Plan 153 — take a token off the players' screens. It stays where it stands, for the DM alone. */
  function keepBack(tokenId: string) {
    if (!state || !activeMap) return;
    patchNow({
      tokens: state.tokens.map((t) => (t.id === tokenId ? { ...t, stage: "held" as const, floor: activeMap.id } : t)),
    });
  }

  function onCanvasDown(x: number, y: number) {
    // Plan 153 — a token picked from the tray lands where the next tap falls.
    if (trayPick) {
      const id = trayPick;
      setTrayPick(null);
      if (!peeking) void tableApi.placeFromTray(sessionId, id, x, y).then(takeFresh);
      return;
    }
    // Plan 148 — pings and fog are for the map the players see. On a floor only
    // the DM is looking at, a tap can still drop a marker.
    if (peeking && mode !== "place") return;
    if (mode === "ping") {
      void tableApi.ping(sessionId, x, y);
    } else if (mode === "reveal") {
      revealAt(x, y);
    } else if (mode === "hide") {
      hideAt(x, y);
    } else if (mode === "place") {
      if (!state) return;
      const t: TableToken = {
        id: genId("mk"),
        kind: "custom",
        ref_id: null,
        label: "Marker",
        image_url: null,
        x,
        y,
        size: 1,
        ...floorStamp,
      };
      patchNow({ tokens: [...state.tokens, t] });
    }
  }

  /** Plan 148 — take the table, and so every player screen, to another floor. */
  function goToFloor(mapId: string) {
    setPeekId(null);
    applyLocal({ active_map_id: mapId });
    void tableApi.updateState(sessionId, { active_map_id: mapId }).then((fresh) => {
      // The server may have changed which floor tokens stand on: take its copy.
      qc.setQueryData<TableStateRead>(key, fresh);
      syncSiblings();
    });
  }
  /** The party goes to another floor: the table follows and they stand at that floor's landing. */
  function takePartyTo(mapId: string) {
    setPeekId(null);
    applyLocal({ active_map_id: mapId });
    void tableApi.partyToFloor(sessionId, mapId).then(takeFresh);
  }
  /** Whether the characters all stand on the floor the table is on, so one tap can take them along. */
  const together = partyTogether(state?.tokens ?? [], floors, liveMap?.id ?? null);
  /**
   * Plan 148 — a saved scene in one write: its light, weather and title, and
   * its map when it names another one. A scene never opens a hidden floor.
   */
  function applyScene(scene: ScenePreset) {
    const patch: Partial<Omit<TableStateRead, "lamp_glow" | "map_dress">> = {
      darkness: scene.darkness,
      weather: scene.weather ?? null,
      title: scene.title ?? "",
    };
    const target = scene.mapId && scene.mapId !== liveMap?.id ? maps.find((m) => m.id === scene.mapId) : null;
    if (target && !target.floor_hidden) patch.active_map_id = target.id;
    setPeekId(null);
    applyLocal(patch);
    void tableApi.updateState(sessionId, patch).then((fresh) => {
      qc.setQueryData<TableStateRead>(key, fresh);
      syncSiblings();
    });
  }
  /** Plan 148 — a hidden floor becomes a floor like any other. The table doesn't move. */
  function revealFloor(mapId: string) {
    return tableApi.updateMap(mapId, { floor_hidden: false }).then(() => {
      void qc.invalidateQueries({ queryKey: ["battle-maps", campaignId] });
    });
  }
  /** Plan 148 — move one token to another floor; it lands in the middle of it. */
  function sendToFloor(tokenId: string, mapId: string) {
    const target = floors.find((f) => f.id === mapId);
    if (!state || !target) return;
    patchNow({
      tokens: state.tokens.map((t) =>
        t.id === tokenId
          ? { ...t, floor: target.id, x: Math.round(target.width * 0.5), y: Math.round(target.height * 0.5) }
          : t,
      ),
    });
  }

  // Plan 72 — one click flips a whole hostile faction to neutral.
  const groups = Array.from(
    new Set(
      (state?.tokens ?? [])
        .filter((t) => t.kind === "monster" && t.group)
        .map((t) => t.group as string),
    ),
  );
  function standDown(group: string) {
    void tableApi.standDown(sessionId, group).then(() => {
      void qc.invalidateQueries({ queryKey: key });
      syncSiblings();
    });
  }

  // Whose turn it is, expressed as the token ref the canvas glows.
  const activeCombatant =
    combat?.combatants.find((c) => c.id === combat.active_combatant_id) ?? null;
  const activeTokenRef = activeCombatant ? (activeCombatant.character_id ?? activeCombatant.id) : null;

  const revealedPolygons: number[][][] = activeMap
    ? (state?.revealed_region_ids ?? [])
        .map((id) => activeMap.regions.find((r) => r.id === id)?.points)
        .filter((p): p is number[][] => Array.isArray(p))
    : [];

  return {
    state,
    /** Plan 114 — re-read the table after the server moved numbers we do not own. */
    refresh: () => {
      void qc.invalidateQueries({ queryKey: key });
      syncSiblings();
    },
    maps,
    combat,
    activeMap,
    liveMap,
    floors,
    peeking,
    peek: setPeekId,
    goToFloor,
    takePartyTo,
    together,
    revealFloor,
    sendToFloor,
    applyScene,
    tokensHere,
    waitingHere,
    showWaiting,
    keepBack,
    tray,
    trayPick,
    pickFromTray: setTrayPick,
    mode,
    setMode,
    patchNow,
    setDarknessLive,
    lampWaits,
    lampGlow,
    setLampGlow,
    dress,
    setDress,
    lampMarked,
    asideTokens,
    setAside,
    toggleRegion,
    addPartyTokens,
    regroupParty,
    addToken,
    addNpcToken,
    npcs,
    addFoesFromCombat,
    removeToken,
    revealAt,
    hideAt,
    clearReveals,
    revealExit,
    descend,
    moveTokenLocal,
    commitTokens,
    onCanvasDown,
    groups,
    standDown,
    activeTokenRef,
    revealedPolygons,
  };
}
