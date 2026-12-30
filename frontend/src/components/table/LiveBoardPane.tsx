import { useRef, useState } from "react";
import {
  ArrowDown,
  ChevronDown,
  ChevronRight,
  Clapperboard,
  CloudFog,
  Crosshair,
  DoorOpen,
  Eye,
  EyeOff,
  Hand,
  Layers,
  LogOut,
  Moon,
  Plus,
  Sparkles,
  Undo2,
  Users,
  X,
} from "lucide-react";

import type { PlayerCharacter, TableToken } from "../../api/types";
import { useInitiativeStore } from "../../stores/useInitiativeStore";
import { EXITS } from "../../engine/passages";
import {
  importScenePresets,
  loadScenePresets,
  saveScenePresets,
  type ScenePreset,
  type ScenePresetImport,
} from "../board/scenePresets";
import { floorElsewhere, floorLabel } from "../../lib/floors";
import FogAreaChips from "./FogAreaChips";
import MapCanvas from "./MapCanvas";
import TokenStates from "./TokenStates";
import { useTableController } from "./useTableController";
import { LampLighter } from "./LampLighter";

/**
 * LiveBoardPane — the projected table, driven inline from the HUD (Plan 75).
 *
 * Until now moving a token meant leaving the HUD for the 3D Board page or
 * opening the Table console modal over the party panel — either way the DM
 * lost their notes and their party's HP. This pane sits in the HUD's center
 * column: drag tokens, ping, drop markers, dim the world, stand a faction
 * down, all while the party tracker and the combat column stay on screen.
 * Players' views follow live over SSE.
 *
 * Plan 148 — the map is the pane. One row of tools above it, the roll call
 * under it, and everything about *this* map sits on the map: the floors (tap
 * one and every player screen goes there; drop a token on one to send it
 * there; a hidden floor opens for the DM alone until it is revealed), the
 * switch to the DM-only picture (it swaps this pane's background and nothing
 * else; nothing is sent, so the players' picture never changes), and the zoom.
 */

interface Props {
  sessionId: string;
  campaignId: string;
  party: PlayerCharacter[];
}

/** Inline icon props: small, decorative, sitting on the text baseline. */
const ICO = { size: 14, "aria-hidden": true, style: { verticalAlign: "-2px" } } as const;

const DOT: Record<string, string> = {
  pc: "#d6af36",
  monster: "#b0472f",
  custom: "#8a8fa3",
  light: "#f2c14e",
};

export default function LiveBoardPane({ sessionId, campaignId, party }: Props) {
  const t = useTableController(sessionId, campaignId, party);
  // Open by default: the roll call is how a token leaves the board (or right-click it).
  const [showTokens, setShowTokens] = useState(true);
  const [titleDraft, setTitleDraft] = useState("");
  // Plan 148 — which maps this pane is drawing with their DM-only picture.
  // Kept here and nowhere else: a reload starts on the players' picture.
  const [dmPictureOn, setDmPictureOn] = useState<Record<string, boolean>>({});
  // Plan 148 — the session's saved scenes (the same ones the 3D board keeps), one pick away.
  const [scenes, setScenes] = useState<ScenePreset[]>(() => loadScenePresets(sessionId));
  const scenesFile = useRef<HTMLInputElement>(null);
  // Plan 162 — a renamed token renames the row it stands for in the turn order.
  const fight = useInitiativeStore((s) => s.combatants);
  const patchCombatant = useInitiativeStore((s) => s.patchCombatant);
  const [trayName, setTrayName] = useState<string | null>(null);
  const btn: React.CSSProperties = { fontSize: "0.7rem", padding: "0.18rem 0.42rem" };

  if (!t.activeMap) {
    return (
      <div style={{ color: "var(--muted)", padding: "1.5rem", textAlign: "center" }}>
        <p style={{ margin: 0 }}>No map on the table yet.</p>
        <p style={{ fontSize: "0.8rem", marginTop: 6 }}>
          Stage one from the Maps tab and it shows up here, live.
        </p>
      </div>
    );
  }

  const viewed = t.activeMap;
  const allTokens = t.state?.tokens ?? [];
  // Plan 148 — the canvas and the roll call show the floor being looked at.
  const tokens = t.tokensHere;
  const onOtherFloors = allTokens.filter((tok) => floorElsewhere(tok, t.floors, viewed.id));
  const manyFloors = t.floors.length > 1;
  const dmPicture = viewed.dm_image_url ?? null;
  const showDmPicture = !!dmPicture && !!dmPictureOn[viewed.id];
  const setPicture = (mine: boolean) => setDmPictureOn((cur) => ({ ...cur, [viewed.id]: mine }));
  // Plan 128 — the preview wears the same class crests the TV does.
  const classOf = new Map(party.map((pc) => [pc.id, pc.character_class as string]));
  const canvasTokens = tokens.map((tok) =>
    tok.kind === "pc" && tok.ref_id && classOf.has(tok.ref_id) ? { ...tok, class_name: classOf.get(tok.ref_id) } : tok,
  );
  // Plan 112 — a hidden way out on this map: reveal it when they find it, then take them through.
  const exits = EXITS.filter((e) => e.from === viewed.id);
  const found = (key: string) => (t.state?.revealed_region_ids ?? []).includes("exit:" + key);
  const revealedCount = (t.state?.brush_reveals?.length ?? 0) + (t.state?.revealed_region_ids?.length ?? 0);
  const fogOn = t.state?.fog_on ?? false;
  const fogEmpty = fogOn && revealedCount === 0;

  /** The scenes menu: pick one to set it, or save / import. */
  function onScenePick(value: string) {
    if (value === "+save") {
      const name = window.prompt("Name this scene (the map, the light and the title as they are now):")?.trim();
      if (!name || !t.liveMap) return;
      const scene: ScenePreset = {
        name: name.slice(0, 24),
        mapId: t.liveMap.id,
        darkness: t.state?.darkness ?? 0,
        weather: t.state?.weather ?? null,
        title: t.state?.title || undefined,
      };
      const next = [...scenes.filter((s) => s.name !== scene.name), scene];
      saveScenePresets(sessionId, next);
      setScenes(next);
    } else if (value === "+import") {
      scenesFile.current?.click();
    } else {
      const scene = scenes.find((s) => s.name === value);
      if (scene) t.applyScene(scene);
    }
  }
  function importScenes(file: File) {
    void file.text().then((text) => {
      let incoming: ScenePresetImport[];
      try {
        incoming = JSON.parse(text) as ScenePresetImport[];
        if (!Array.isArray(incoming)) throw new Error("not a list");
      } catch {
        window.alert("Not a scenes file. It should be a JSON list of scenes.");
        return;
      }
      const byName = (name: string) => t.maps.find((m) => m.name.toLowerCase() === name.toLowerCase())?.id ?? null;
      const { presets, unresolved } = importScenePresets(sessionId, incoming, byName);
      setScenes(presets);
      if (unresolved.length) {
        window.alert(`Imported, but these couldn't find their map (they set the light only):\n${unresolved.join("\n")}`);
      }
    });
  }

  /** Plan 162 — the row a token stands for takes its new name too, so both screens agree. */
  function renamed(tok: TableToken, name: string) {
    const rows = fight.filter((c) => !c.character_id);
    const row = rows.find((c) => c.id === tok.ref_id) ?? rows.find((c) => c.name === tok.label);
    if (row) void patchCombatant(row.id, { name });
  }

  /** A token let go over another floor's chip goes to that floor. */
  function dropOnFloor(id: string, clientX: number, clientY: number): boolean {
    if (!manyFloors) return false;
    const chip = document
      .elementsFromPoint(clientX, clientY)
      .find((el): el is HTMLElement => el instanceof HTMLElement && !!el.dataset.floorId);
    const target = chip?.dataset.floorId;
    if (!target || target === viewed.id) return false;
    t.sendToFloor(id, target);
    return true;
  }

  /** Chips and switches that sit on the map: readable over any picture. */
  const plaque: React.CSSProperties = {
    background: "rgba(17,21,19,0.86)",
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: "var(--border2)",
    borderRadius: 999,
    color: "var(--text)",
    fontFamily: "inherit",
    fontSize: "0.72rem",
    lineHeight: 1.2,
    padding: "0.3rem 0.65rem",
    display: "inline-flex",
    alignItems: "center",
    gap: 5,
    cursor: "pointer",
    maxWidth: 220,
  };
  const plaqueOn: React.CSSProperties = {
    borderColor: "var(--accent-line)",
    color: "var(--accent-text)",
    fontWeight: 700,
  };
  const modes = [
    ["ping", "Ping", <Crosshair key="i" {...ICO} />, "Tap the map to ping the players' screens"],
    ["place", "Marker", <Plus key="i" {...ICO} />, "Tap the map to drop a marker"],
    ["reveal", "Reveal", <Eye key="i" {...ICO} />, "Tap the map to reveal a circle of it. Turns fog on"],
    ["hide", "Hide", <EyeOff key="i" {...ICO} />, "Tap a revealed spot on the map to cover it with fog again"],
  ] as const;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 6, flex: 1, minHeight: 0, height: "100%" }}>
      {/* One row of tools: what a tap does, who to add, fog and the light. */}
      <div style={{ display: "flex", flexWrap: "wrap", gap: 5, alignItems: "center" }}>
        <div role="group" aria-label="What a tap on the map does" style={{ display: "inline-flex", gap: 3 }}>
          {modes.map(([k, label, icon, hint]) => (
            <button
              key={k}
              className={t.mode === k ? "btn" : "btn btn-ghost"}
              style={btn}
              aria-pressed={t.mode === k}
              onClick={() => t.setMode(k)}
              title={hint}
            >
              {icon} {label}
            </button>
          ))}
        </div>
        <button
          className="btn btn-ghost"
          style={{ ...btn, marginLeft: 6 }}
          onClick={t.addPartyTokens}
          title={manyFloors ? "One token per attending PC. Anyone on another floor comes to this one" : "One token per attending PC"}
        >
          + Party
        </button>
        <button className="btn btn-ghost" style={btn} onClick={() => t.addToken("monster")}>
          + Foe
        </button>
        <button
          className="btn btn-ghost"
          style={btn}
          onClick={() => void t.addFoesFromCombat()}
          title="One token per non-PC combatant, linked for HP + turn glow"
        >
          + Foes (combat)
        </button>
        {t.groups.map((g) => (
          <button
            key={g}
            className="btn btn-ghost"
            style={{ ...btn, color: "var(--gold)" }}
            title={`Every hostile token tagged "${g}" stops fighting — rings go grey`}
            onClick={() => t.standDown(g)}
          >
            <Hand {...ICO} /> Stand down: {g}
          </button>
        ))}
        {t.waitingHere.length > 0 && (
          <button
            className="btn"
            style={btn}
            data-testid="show-waiting"
            title="Every token with a dashed ring is on your screen only. This puts them all on the players' screens at once"
            onClick={() => t.showWaiting()}
          >
            <Eye {...ICO} /> Show the players ({t.waitingHere.length})
          </button>
        )}
        <span style={{ marginLeft: "auto", display: "inline-flex", flexWrap: "wrap", gap: 6, alignItems: "center" }}>
          <label
            style={{ fontSize: "0.68rem", color: "var(--muted)", display: "flex", gap: 4, alignItems: "center" }}
            title="Everything the party can't see goes dark on the players' screens"
          >
            <input type="checkbox" checked={fogOn} onChange={(e) => t.patchNow({ fog_on: e.target.checked })} />
            Fog
          </label>
          {revealedCount > 0 && (
            <button className="btn btn-ghost" style={btn} onClick={t.clearReveals} title="Cover the whole map with fog again">
              <CloudFog {...ICO} /> Hide all ({revealedCount})
            </button>
          )}
          {t.lampWaits && <LampLighter glow={t.lampGlow} onSet={t.setLampGlow} />}
          {t.lampMarked && (
            <label
              style={{ fontSize: "0.68rem", color: "var(--muted)", display: "flex", gap: 4, alignItems: "center" }}
              title="Fills one of the lamp's two carvings with flat black, on every screen. Nothing else changes"
            >
              <input type="checkbox" data-testid="mark-toggle" checked={!!t.dress.mark} onChange={(e) => t.setDress({ mark: e.target.checked })} />
              Dark carving
            </label>
          )}
          <button
            className={t.dress.look === "lines" ? "btn" : "btn btn-ghost"}
            style={btn}
            data-testid="look-toggle"
            aria-pressed={t.dress.look === "lines"}
            disabled={t.peeking}
            title={
              t.dress.look === "lines"
                ? "Back to the map as it is, on every screen"
                : "Draws this map as glowing lines on black, on every screen. Only this map; the others stay as they are"
            }
            onClick={() => t.setDress({ look: t.dress.look === "lines" ? null : "lines" })}
          >
            <Sparkles {...ICO} /> Dream
          </button>
          <label
            style={{ display: "flex", alignItems: "center", gap: 4, fontSize: "0.66rem", color: "var(--muted)" }}
            title="Darkness — the lantern clock"
          >
            <Moon {...ICO} />
            <input
              type="range"
              min={0}
              max={1}
              step={0.02}
              value={t.state?.darkness ?? 0}
              onChange={(e) => t.setDarknessLive(Number(e.target.value))}
              aria-label="Darkness"
              style={{ width: 56 }}
            />
            <span className="num" style={{ minWidth: "2.2em" }}>{Math.round((t.state?.darkness ?? 0) * 100)}%</span>
          </label>
        </span>
      </div>

      {/* The board itself — same canvas the projector renders, and it gets the room. */}
      <div
        data-testid="live-board"
        style={{
          background: "#06060b",
          flex: 1,
          minHeight: 260,
          position: "relative",
          borderRadius: 8,
          overflow: "hidden",
          border: `1px solid ${showDmPicture || t.peeking ? "var(--accent-line)" : "var(--border)"}`,
        }}
      >
        <div style={{ position: "absolute", inset: 0 }}>
          <MapCanvas
            map={showDmPicture && dmPicture ? { ...viewed, image_url: dmPicture, video_url: null } : viewed}
            fogOn={fogOn}
            revealedRegions={t.revealedPolygons}
            brushReveals={t.state?.brush_reveals ?? []}
            tokens={canvasTokens}
            darkness={t.state?.darkness ?? 0}
            activeTokenRef={t.activeTokenRef}
            editable
            zoomable
            onCanvasPointerDown={(x, y) => {
              // Plan 83 — a board click drops focus from the notes so N / hotkeys work.
              (document.activeElement as HTMLElement | null)?.blur?.();
              t.onCanvasDown(x, y);
            }}
            onTokenMove={t.moveTokenLocal}
            onTokenDragEnd={(id, x, y) => {
              // Land exactly where it was let go, then save.
              t.moveTokenLocal(id, x, y);
              t.commitTokens();
            }}
            onTokenDrop={dropOnFloor}
            onTokenRemove={t.removeToken}
            look={t.peeking ? null : (t.dress.look ?? null)}
          />
        </div>

        {/* Plan 148 — floors: the table follows the one you tap. */}
        {t.floors.length > 0 && (
          <div
            data-testid="floor-switcher"
            role="group"
            aria-label="Floors"
            style={{
              position: "absolute",
              top: 8,
              left: 8,
              display: "flex",
              flexDirection: "column",
              alignItems: "flex-start",
              gap: 4,
              maxHeight: "calc(100% - 16px)",
              overflowY: "auto",
            }}
          >
            {t.floors.map((f) => {
              const live = f.id === t.liveMap?.id;
              const here = f.id === viewed.id;
              return (
                <button
                  key={f.id}
                  type="button"
                  data-floor-id={f.id}
                  style={{ ...plaque, ...(here ? plaqueOn : {}), ...(f.floor_hidden ? { borderStyle: "dashed" } : {}) }}
                  aria-pressed={here}
                  onClick={() => {
                    if (live) t.peek(null);
                    else if (f.floor_hidden) t.peek(f.id);
                    else if (t.together) t.takePartyTo(f.id);
                    else t.goToFloor(f.id);
                  }}
                  title={
                    !manyFloors
                      ? "This map's floor. Add more from the map's page and they stack here"
                      : live
                        ? "The players are on this floor"
                        : f.floor_hidden
                          ? "Hidden from the players. Open it for yourself; the table stays where it is. Drop a token here to send it"
                          : t.together
                            ? "Take the party to this floor: they stand where it is entered, and the players' screens follow. Drop a token here to send only that token"
                            : "The party is split: this takes the table to this floor and moves nobody. Drop a token here to send that token"
                  }
                >
                  {f.floor_hidden ? <EyeOff {...ICO} /> : <Layers {...ICO} />}
                  <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{floorLabel(f)}</span>
                  {live && manyFloors && (
                    <span title="The players are here" style={{ display: "inline-flex", alignItems: "center", gap: 3, fontWeight: 400, color: "var(--text2)" }}>
                      <Users size={12} aria-hidden /> players
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        )}

        {/* Plan 148 — whose picture this pane draws. Local to this screen. */}
        {dmPicture && (
          <div
            role="group"
            aria-label="Which picture this screen shows"
            style={{ position: "absolute", top: 8, right: 8, display: "flex", flexDirection: "column", alignItems: "flex-end", gap: 4 }}
          >
            <div style={{ display: "inline-flex", borderRadius: 999, overflow: "hidden", border: "1px solid var(--border2)", background: "rgba(17,21,19,0.86)" }}>
              {(
                [
                  [false, "Players' picture", "The picture the players see"],
                  [true, "My picture", "Your own copy of this map, here only. The players' screens don't change"],
                ] as const
              ).map(([mine, label, hint]) => (
                <button
                  key={label}
                  type="button"
                  aria-pressed={showDmPicture === mine}
                  onClick={() => setPicture(mine)}
                  title={hint}
                  style={{
                    ...plaque,
                    borderWidth: 0,
                    borderRadius: 0,
                    background: showDmPicture === mine ? "var(--accent-soft, rgba(227,134,58,0.18))" : "transparent",
                    ...(showDmPicture === mine ? { color: "var(--accent-text)", fontWeight: 700 } : { color: "var(--text2)" }),
                  }}
                >
                  {label}
                </button>
              ))}
            </div>
            {showDmPicture && (
              <span
                data-testid="dm-picture-badge"
                style={{ ...plaque, cursor: "default", borderColor: "var(--accent-line)", color: "var(--accent-text)", pointerEvents: "none" }}
              >
                <EyeOff {...ICO} /> Only on this screen
              </span>
            )}
          </div>
        )}

        {/* Looking at a floor the table isn't on. */}
        {t.peeking && t.liveMap && (
          <div
            role="status"
            style={{
              position: "absolute",
              left: 8,
              bottom: 8,
              maxWidth: "calc(100% - 190px)",
              display: "flex",
              flexWrap: "wrap",
              gap: 6,
              alignItems: "center",
              fontSize: "0.72rem",
              padding: "0.35rem 0.55rem",
              borderRadius: 10,
              border: "1px dashed var(--accent-line)",
              background: "rgba(17,21,19,0.9)",
              color: "var(--text)",
            }}
          >
            <EyeOff {...ICO} />
            <span>
              Only you see this floor. The players are on <strong>{floorLabel(t.liveMap)}</strong>.
            </span>
            {viewed.floor_hidden ? (
              <button
                className="btn btn-ghost"
                style={btn}
                onClick={() => void t.revealFloor(viewed.id)}
                title="It becomes a floor like any other. The table doesn't move until you take it there"
              >
                <Eye {...ICO} /> Reveal this floor
              </button>
            ) : (
              <>
                <button
                  className="btn"
                  style={btn}
                  onClick={() => t.takePartyTo(viewed.id)}
                  title="The party stands where this floor is entered, and the players' screens follow"
                >
                  <ArrowDown {...ICO} /> Take the party here
                </button>
                <button className="btn btn-ghost" style={btn} onClick={() => t.goToFloor(viewed.id)} title="The players' screens follow; nobody is moved">
                  Show this floor only
                </button>
              </>
            )}
            <button className="btn btn-ghost" style={btn} onClick={() => t.peek(null)}>
              Back to {floorLabel(t.liveMap)}
            </button>
          </div>
        )}
      </div>

      {/* Ways out and fog areas: only when this map has them. */}
      {(exits.length > 0 || fogEmpty) && (
        <div style={{ display: "flex", flexWrap: "wrap", gap: 5, alignItems: "center" }}>
          {exits.map((e) => (
            <span key={e.key} style={{ display: "inline-flex", gap: 4 }}>
              <button className={found(e.key) ? "btn" : "btn btn-ghost"} style={btn} onClick={() => t.revealExit(e.key, !found(e.key))} title={found(e.key) ? "Hide it again" : "They found it — show it on the table"}>
                <DoorOpen {...ICO} /> {found(e.key) ? "Found: " : "Reveal "}
                {e.label}
              </button>
              {found(e.key) && (
                <button className="btn btn-ghost" style={{ ...btn, color: "var(--gold)" }} onClick={() => t.descend(e.to, e.landing[0], e.landing[1])} title="Switch the table to the far map and stand the party at the landing">
                  <ArrowDown {...ICO} /> Take the party to {e.arrive}
                </button>
              )}
            </span>
          ))}
          {fogEmpty && (
            <span style={{ fontSize: "0.66rem", color: "var(--muted)" }}>Nothing revealed yet. Pick Reveal and tap the map.</span>
          )}
        </div>
      )}
      <FogAreaChips
        regions={viewed.regions}
        revealedIds={t.state?.revealed_region_ids ?? []}
        fogOn={fogOn}
        onToggle={t.toggleRegion}
        btnStyle={btn}
      />

      {/* Token roll call. */}
      <div style={{ display: "flex", flexWrap: "wrap", gap: 4, alignItems: "center", fontSize: "0.68rem", color: "var(--muted)" }}>
        <button
          className="btn btn-ghost"
          style={btn}
          onClick={() => setShowTokens((v) => !v)}
          title="Drag a token on the map to move it. Right-click it, or use the × here, to take it off"
        >
          {showTokens ? <ChevronDown {...ICO} /> : <ChevronRight {...ICO} />} {tokens.length} token
          {tokens.length === 1 ? "" : "s"}
        </button>
        {showTokens &&
          tokens.map((tok) => (
            <span
              key={tok.id}
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 4,
                padding: "1px 7px",
                borderRadius: 999,
                border: "1px solid var(--border)",
                background: "var(--surface2)",
                color: "var(--text)",
              }}
            >
              <span style={{ width: 7, height: 7, borderRadius: "50%", background: DOT[tok.kind] ?? DOT.custom }} />
              <span style={tok.aside ? { opacity: 0.55, textDecoration: "line-through" } : undefined}>{tok.label}</span>
              {tok.dm_tag && <span style={{ color: "var(--gold)" }}>{tok.dm_tag}</span>}
              {tok.kind === "pc" && !tok.stage && (
                <button
                  onClick={() => t.setAside(tok.id, !tok.aside)}
                  aria-label={tok.aside ? `Bring ${tok.label} back to the board` : `Set ${tok.label} aside`}
                  title={tok.aside ? "Off the board. Tap to bring back" : "Take off the board, into the tray every screen shows"}
                  style={{ background: "none", border: 0, color: tok.aside ? "var(--accent-text)" : "var(--muted)", cursor: "pointer", padding: 0, lineHeight: 1 }}
                >
                  {tok.aside ? <Undo2 {...ICO} /> : <LogOut {...ICO} />}
                </button>
              )}
              {tok.kind !== "pc" && !t.peeking && (
                <button
                  onClick={() => (tok.stage ? t.showWaiting([tok.id]) : t.keepBack(tok.id))}
                  aria-label={tok.stage ? `Show ${tok.label} to the players` : `Take ${tok.label} off the players' screens`}
                  title={
                    tok.stage
                      ? "Only you see this one. Tap to show the players"
                      : "The players see this one. Tap to take it off their screens (it stays here for you)"
                  }
                  style={{ background: "none", border: 0, color: tok.stage ? "var(--accent-text)" : "var(--muted)", cursor: "pointer", padding: 0, lineHeight: 1 }}
                >
                  {tok.stage ? <EyeOff {...ICO} /> : <Eye {...ICO} />}
                </button>
              )}
              {manyFloors && (
                <select
                  value=""
                  aria-label={`Send ${tok.label} to another floor`}
                  title="Send to another floor (or drag the token onto the floor's name on the map)"
                  onChange={(e) => e.target.value && t.sendToFloor(tok.id, e.target.value)}
                  style={{ fontSize: "0.62rem", padding: 0, width: 18, background: "transparent", color: "var(--muted)", border: 0, cursor: "pointer" }}
                >
                  <option value="">⇅</option>
                  {t.floors
                    .filter((f) => f.id !== viewed.id)
                    .map((f) => (
                      <option key={f.id} value={f.id}>
                        To {floorLabel(f)}
                      </option>
                    ))}
                </select>
              )}
              <button
                onClick={() => t.removeToken(tok.id)}
                aria-label={`Remove ${tok.label}`}
                style={{ background: "none", border: 0, color: "var(--danger, #ef5350)", cursor: "pointer", padding: 0, lineHeight: 1 }}
              >
                <X {...ICO} />
              </button>
            </span>
          ))}
        {showTokens &&
          onOtherFloors.map((tok) => {
            const where = floorLabel(floorElsewhere(tok, t.floors, viewed.id)!);
            return (
              <button
                key={tok.id}
                className="btn btn-ghost"
                style={{ ...btn, borderStyle: "dashed", opacity: 0.8 }}
                onClick={() => t.sendToFloor(tok.id, viewed.id)}
                title={`On ${where}. Tap to bring to this floor`}
              >
                {tok.label} · {where}
              </button>
            );
          })}
      </div>

      {/* Plan 153 — the tray: tokens with no place yet. Pick one, then tap the map. */}
      {t.tray.length > 0 && (
        <div
          data-testid="token-tray"
          style={{ display: "flex", flexWrap: "wrap", gap: 4, alignItems: "center", fontSize: "0.68rem", color: "var(--muted)" }}
        >
          <span title="Not on the map and not on the players' screens. Pick one, then tap the map where it should appear">
            Tray ({t.tray.length}):
          </span>
          {t.tray.map((tok) => (
            <button
              key={tok.id}
              className={t.trayPick === tok.id ? "btn" : "btn btn-ghost"}
              style={{ ...btn, borderStyle: "dashed" }}
              aria-pressed={t.trayPick === tok.id}
              disabled={t.peeking}
              onClick={() => t.pickFromTray(t.trayPick === tok.id ? null : tok.id)}
              title="Pick, then tap the map. The players see it from the moment it lands"
            >
              <Plus {...ICO} /> {tok.label}
            </button>
          ))}
          {t.trayPick && <span style={{ color: "var(--accent-text)" }}>Now tap the map where it appears.</span>}
        </div>
      )}

      {/* Plan 162 — set aside: off the board, in a tray every screen shows under this name. */}
      {t.asideTokens.length > 0 && (
        <div
          data-testid="aside-tray"
          style={{ display: "flex", flexWrap: "wrap", gap: 4, alignItems: "center", fontSize: "0.68rem", color: "var(--muted)" }}
        >
          <input
            value={trayName ?? t.state?.aside_label ?? ""}
            placeholder="Set aside"
            aria-label="The tray's name"
            title="The name over this tray on every screen. Type one and press Enter"
            maxLength={24}
            onChange={(e) => setTrayName(e.target.value)}
            onBlur={() => {
              if (trayName !== null && trayName.trim() !== (t.state?.aside_label ?? "")) t.patchNow({ aside_label: trayName.trim() || null });
              setTrayName(null);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") (e.target as HTMLInputElement).blur();
            }}
            style={{ fontSize: "0.68rem", padding: "0.1rem 0.35rem", width: 96 }}
          />
          <span>({t.asideTokens.length}):</span>
          {t.asideTokens.map((tok) => (
            <button
              key={tok.id}
              className="btn btn-ghost"
              style={btn}
              onClick={() => t.setAside(tok.id, false)}
              title="Off the board; the players see it in this tray. Tap to put it back where it stood"
            >
              <Undo2 {...ICO} /> {tok.label}
            </button>
          ))}
        </div>
      )}

      {/* Size and free-text states (what the rules have no column for), then scenes and the title card. */}
      <div style={{ display: "flex", gap: 6, alignItems: "flex-start" }}>
        <div style={{ flex: 1, minWidth: 0 }}>
          <TokenStates
            tokens={allTokens}
            onWrite={(next) => t.patchNow({ tokens: next })}
            party={party.map((pc) => ({ id: pc.id, name: pc.character_name }))}
            onRenamed={renamed}
          />
        </div>
        <div style={{ display: "flex", gap: 6, alignItems: "center", fontSize: "0.68rem", color: "var(--muted)", minHeight: 30 }}>
            <select
              value=""
              onChange={(e) => onScenePick(e.target.value)}
              aria-label="Scenes"
              title="A scene is a map with its light and title, set in one go. The players' screens follow"
              style={{ fontSize: "0.7rem", padding: "0.15rem 0.3rem", maxWidth: 130 }}
            >
              <option value="">Scenes…</option>
              {scenes.map((s) => (
                <option key={s.name} value={s.name}>
                  {s.name}
                </option>
              ))}
              <option value="+save">Save this as a scene…</option>
              <option value="+import">Import a scenes file…</option>
            </select>
            <input
              ref={scenesFile}
              type="file"
              accept="application/json,.json"
              style={{ display: "none" }}
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = "";
                if (file) importScenes(file);
              }}
            />
            <label style={{ display: "flex", gap: 4, alignItems: "center" }} title="A title card lands over the players' screens">
              <Clapperboard {...ICO} />
              <input
                value={titleDraft}
                onChange={(e) => setTitleDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && titleDraft.trim()) {
                    t.patchNow({ title: titleDraft.trim() });
                    setTitleDraft("");
                  }
                }}
                placeholder={t.state?.title ? `"${t.state.title}" — type a new title…` : "Scene title, Enter to show…"}
                aria-label="Scene title"
                style={{ fontSize: "0.7rem", padding: "0.15rem 0.4rem", width: 190 }}
              />
              {t.state?.title && (
                <button className="btn btn-ghost" style={btn} onClick={() => t.patchNow({ title: "" })} title="Take the title down" aria-label="Take the title down">
                  <X {...ICO} />
                </button>
              )}
            </label>
        </div>
      </div>
    </div>
  );
}
