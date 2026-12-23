import { useRef, useState } from "react";
import { ArrowDown, ArrowUp, Eye, EyeOff, ImagePlus, Layers, Plus, X } from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";

import { tableApi } from "../../api/table";
import type { BattleMap } from "../../api/types";
import { floorLabel, floorsOf } from "../../lib/floors";
import { useToast } from "../Toast";

/**
 * The two map-editor panels Plan 148 adds: a map's floors, and the DM's own
 * picture of it.
 *
 * Both act at once (no Save): hiding a floor, reordering, adding or removing
 * the DM's picture each write straight to the map and refresh the library.
 * The floor's own name is the exception; it is a field of the map being
 * edited, so the editor keeps it and saves it with everything else.
 */

const LABEL: React.CSSProperties = { fontSize: "0.8125rem", color: "var(--text2)", margin: 0 };
const HEAD: React.CSSProperties = { ...LABEL, fontWeight: 600, color: "var(--text)", display: "flex", alignItems: "center", gap: 6 };
const HELP: React.CSSProperties = { fontSize: "0.8125rem", color: "var(--muted)", margin: "0.3rem 0 0.5rem", lineHeight: 1.45 };
const ICON_BTN: React.CSSProperties = { padding: "0.3rem", minHeight: 0, border: "none", color: "var(--muted)" };

/** An image file's size in pixels. */
function imageSize(file: File): Promise<{ w: number; h: number }> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve({ w: img.naturalWidth, h: img.naturalHeight });
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("Couldn't read that picture."));
    };
    img.src = url;
  });
}

interface FloorsProps {
  campaignId: string;
  /** The map open in the editor. */
  map: BattleMap;
  /** Every map of the campaign. */
  maps: BattleMap[];
  /** The name this floor goes by on the switcher; saved with the map. */
  floorName: string;
  onFloorName: (value: string) => void;
  /** Open another floor in the editor. */
  onOpen: (mapId: string) => void;
  /** Upload a picture as a new floor of this map's board. */
  onAddFloor: (file: File) => void;
  busy: boolean;
}

/** A map's floors: open one, name it, hide it from the players, reorder, add another. */
export function MapFloorsPanel({ campaignId, map, maps, floorName, onFloorName, onOpen, onAddFloor, busy }: FloorsProps) {
  const qc = useQueryClient();
  const toast = useToast();
  const fileRef = useRef<HTMLInputElement>(null);
  const [working, setWorking] = useState(false);
  const floors = floorsOf(maps, map);
  const many = floors.length > 1;

  /** Run a change, then re-read the library. The API client reports a refusal itself. */
  async function change(work: () => Promise<unknown>) {
    setWorking(true);
    try {
      await work();
    } catch {
      /* already shown */
    } finally {
      setWorking(false);
      void qc.invalidateQueries({ queryKey: ["battle-maps", campaignId] });
    }
  }
  function move(index: number, by: -1 | 1) {
    const next = [...floors];
    const [moved] = next.splice(index, 1);
    next.splice(index + by, 0, moved);
    void change(() =>
      Promise.all(
        next.map((f, i) => ((f.floor_order ?? 0) === i ? null : tableApi.updateMap(f.id, { floor_order: i }))),
      ),
    );
  }
  function setHidden(floor: BattleMap, hidden: boolean) {
    void change(async () => {
      await tableApi.updateMap(floor.id, { floor_hidden: hidden });
      toast.push(
        hidden
          ? `${floorLabel(floor)} is hidden. Only you can open it until you reveal it.`
          : `${floorLabel(floor)} is a floor the table can go to now.`,
        "success",
      );
    });
  }

  return (
    <div data-testid="map-floors">
      <div style={HEAD}>
        <Layers size={15} aria-hidden /> Floors
      </div>
      <p style={HELP}>
        {many
          ? "Each floor is its own picture, with its own grid, fog areas and tokens. At the table you pick the floor and the players' screens follow."
          : "An upstairs, a cellar, the deck below: add a picture for each. At the table you pick the floor and the players' screens follow."}
      </p>

      {floors.length > 0 && (
        <ol style={{ listStyle: "none", margin: "0 0 0.5rem", padding: 0, display: "flex", flexDirection: "column", gap: 4 }}>
          {floors.map((f, i) => {
            const here = f.id === map.id;
            return (
              <li key={f.id} style={{ display: "flex", alignItems: "center", gap: 2 }}>
                <button
                  type="button"
                  className="btn btn-secondary"
                  aria-current={here ? "true" : undefined}
                  onClick={() => !here && onOpen(f.id)}
                  title={here ? "You're editing this floor" : "Edit this floor"}
                  style={{
                    flex: 1,
                    minWidth: 0,
                    minHeight: 0,
                    padding: "0.3rem 0.55rem",
                    justifyContent: "flex-start",
                    fontSize: "0.875rem",
                    borderStyle: f.floor_hidden ? "dashed" : "solid",
                    ...(here
                      ? { background: "var(--accent-active)", color: "var(--accent-active-text)", borderColor: "var(--accent-line)" }
                      : {}),
                  }}
                >
                  <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{floorLabel(f)}</span>
                </button>
                <button
                  type="button"
                  className="btn btn-ghost ql-s6-sq"
                  style={{ ...ICON_BTN, color: f.floor_hidden ? "var(--accent-text)" : "var(--muted)" }}
                  aria-pressed={!!f.floor_hidden}
                  disabled={working}
                  onClick={() => setHidden(f, !f.floor_hidden)}
                  aria-label={f.floor_hidden ? `Reveal ${floorLabel(f)} to the players` : `Hide ${floorLabel(f)} from the players`}
                  title={
                    f.floor_hidden
                      ? "Hidden: the table can't go here and the players' screens are told nothing about it. Tap to reveal"
                      : "Hide this floor: only you can open it until you reveal it"
                  }
                >
                  {f.floor_hidden ? <EyeOff size={16} /> : <Eye size={16} />}
                </button>
                {many && (
                  <>
                    <button
                      type="button"
                      className="btn btn-ghost ql-s6-sq"
                      style={ICON_BTN}
                      disabled={working || i === 0}
                      onClick={() => move(i, -1)}
                      aria-label={`Move ${floorLabel(f)} up the list`}
                      title="Move up the list"
                    >
                      <ArrowUp size={16} />
                    </button>
                    <button
                      type="button"
                      className="btn btn-ghost ql-s6-sq"
                      style={ICON_BTN}
                      disabled={working || i === floors.length - 1}
                      onClick={() => move(i, 1)}
                      aria-label={`Move ${floorLabel(f)} down the list`}
                      title="Move down the list"
                    >
                      <ArrowDown size={16} />
                    </button>
                  </>
                )}
              </li>
            );
          })}
        </ol>
      )}

      <label style={{ ...LABEL, display: "block", marginBottom: "0.5rem" }}>
        {floors.length > 0 ? "This floor is called" : "Name this floor (optional)"}
        <input
          value={floorName}
          onChange={(e) => onFloorName(e.target.value)}
          maxLength={80}
          placeholder={map.name}
          style={{ width: "100%", marginTop: 4, fontSize: "0.875rem", padding: "0.35rem 0.55rem" }}
        />
      </label>

      <button
        type="button"
        className="btn btn-secondary"
        style={{ minHeight: 0, padding: "0.35rem 0.7rem", fontSize: "0.875rem" }}
        disabled={busy || working}
        onClick={() => fileRef.current?.click()}
      >
        <Plus size={15} aria-hidden /> Add a floor
      </button>
      <input
        ref={fileRef}
        type="file"
        accept="image/*"
        style={{ display: "none" }}
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (file) onAddFloor(file);
        }}
      />
    </div>
  );
}

interface PictureProps {
  campaignId: string;
  map: BattleMap;
  /** Whether the editor is drawing the DM's picture right now. */
  viewing: boolean;
  onViewing: (on: boolean) => void;
}

/** The DM's own picture of a map: same size as the players', never sent to them. */
export function MapDmPicturePanel({ campaignId, map, viewing, onViewing }: PictureProps) {
  const qc = useQueryClient();
  const toast = useToast();
  const fileRef = useRef<HTMLInputElement>(null);
  const [working, setWorking] = useState(false);
  const [problem, setProblem] = useState("");
  const has = !!map.dm_image_url;

  async function write(url: string | null) {
    await tableApi.updateMap(map.id, { dm_image_url: url });
    await qc.invalidateQueries({ queryKey: ["battle-maps", campaignId] });
  }
  async function choose(file: File) {
    setProblem("");
    setWorking(true);
    try {
      const { w, h } = await imageSize(file);
      if (w !== map.width || h !== map.height) {
        setProblem(
          `That picture is ${w} × ${h}. This map is ${map.width} × ${map.height}. They need to be the same size so the tokens line up.`,
        );
        return;
      }
      await write(await tableApi.uploadMap(file));
      onViewing(true);
      toast.push("Your picture is on. Only your screen can draw it.", "success");
    } catch (e) {
      setProblem((e as Error).message);
    } finally {
      setWorking(false);
    }
  }

  return (
    <div data-testid="map-dm-picture">
      <div style={HEAD}>
        <EyeOff size={15} aria-hidden /> Your own picture
      </div>
      <p style={HELP}>
        A second copy of this map for your eyes: the one with the room numbers, the traps and the
        secret doors on it. You switch to it on your screen at the table. The players&rsquo; screens
        are never sent it.
      </p>
      {problem && (
        <p role="alert" style={{ color: "var(--danger-text)", fontSize: "0.8125rem", margin: "0 0 0.5rem" }}>
          {problem}
        </p>
      )}
      <div style={{ display: "flex", flexWrap: "wrap", gap: 6, alignItems: "center" }}>
        {has && (
          <div role="group" aria-label="Which picture the editor shows" style={{ display: "inline-flex", borderRadius: 8, overflow: "hidden", border: "1px solid var(--border2)" }}>
            {(
              [
                [false, "Players'"],
                [true, "Mine"],
              ] as const
            ).map(([mine, label]) => (
              <button
                key={label}
                type="button"
                aria-pressed={viewing === mine}
                onClick={() => onViewing(mine)}
                style={{
                  borderWidth: 0,
                  padding: "0.3rem 0.7rem",
                  fontFamily: "inherit",
                  fontSize: "0.875rem",
                  cursor: "pointer",
                  background: viewing === mine ? "var(--accent-active)" : "transparent",
                  color: viewing === mine ? "var(--accent-active-text)" : "var(--text2)",
                }}
              >
                {label}
              </button>
            ))}
          </div>
        )}
        <button
          type="button"
          className="btn btn-secondary"
          style={{ minHeight: 0, padding: "0.35rem 0.7rem", fontSize: "0.875rem" }}
          disabled={working}
          onClick={() => fileRef.current?.click()}
        >
          <ImagePlus size={15} aria-hidden /> {working ? "Uploading…" : has ? "Replace" : "Add your picture"}
        </button>
        {has && (
          <button
            type="button"
            className="btn btn-ghost ql-s6-sq"
            style={ICON_BTN}
            disabled={working}
            onClick={() => {
              if (!window.confirm("Take your own picture off this map? The players' picture stays.")) return;
              setWorking(true);
              onViewing(false);
              void write(null)
                .catch(() => undefined)
                .finally(() => setWorking(false));
            }}
            aria-label="Remove your own picture"
            title="Remove your own picture"
          >
            <X size={16} />
          </button>
        )}
      </div>
      <input
        ref={fileRef}
        type="file"
        accept="image/*"
        style={{ display: "none" }}
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (file) void choose(file);
        }}
      />
    </div>
  );
}
