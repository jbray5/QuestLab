import { useState } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";

import type { TableToken } from "../../api/types";

/**
 * What is true of a creature right now, beyond its hit points (Plan 114).
 *
 * A session hands out states the rules have no column for: Mira is Large for
 * the evening, Edrik is Tiny and riding somebody, Nya's wisdom is 24 and her
 * intelligence is 4. The combatant row cannot hold them — it only exists while
 * a fight is running — so they live on the token, which survives the whole
 * session and every map change.
 *
 * Two levers per token: how big it stands, and a short list of labels. Both
 * are player-visible by design; a size and a condition are public at any
 * table, and the label is typed by the DM so they choose what the room reads.
 *
 * Plan 162 — three more. The name itself can be retyped (the players see the new one as
 * soon as they see the token). A token that is not a character can be bound to one of the
 * party: a tag on the DM's screens only, which does nothing by itself. And a character's
 * token can be set aside: off the board, into the tray every screen shows.
 */
interface Props {
  tokens: TableToken[];
  /** Write the whole token list back — the table PATCH replaces it wholesale. */
  onWrite: (tokens: TableToken[]) => void;
  /** Plan 162 — the party, for the "bound to" pick. */
  party?: { id: string; name: string }[];
  /** Plan 162 — a token was renamed: the caller renames the row it stands for in the turn order. */
  onRenamed?: (token: TableToken, name: string) => void;
}

/** What a bound token's tag reads on the DM's screens. */
const BOUND = "bound: ";
/** The name a table says: the nickname in quotes when there is one, else the first name. */
const called = (name: string) => (/["“]([^"”]+)["”]/.exec(name)?.[1] ?? name.trim().split(/\s+/)[0] ?? name).slice(0, 24);

/** The sizes a creature comes in, and how many squares each stands on. */
const SIZES: [string, number][] = [
  ["Tiny", 0.5],
  ["Small", 0.75],
  ["Med", 1],
  ["Large", 2],
  ["Huge", 3],
];

export default function TokenStates({ tokens, onWrite, party = [], onRenamed }: Props) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [names, setNames] = useState<Record<string, string>>({});
  const subjects = tokens.filter((t) => t.kind !== "light");
  if (subjects.length === 0) return null;

  function write(id: string, change: Partial<TableToken>) {
    onWrite(tokens.map((t) => (t.id === id ? { ...t, ...change } : t)));
  }

  /** Commit the typed labels: comma-separated, trimmed, empties dropped. */
  function commitEffects(tok: TableToken) {
    const text = draft[tok.id];
    if (text === undefined) return;
    const list = text
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean)
      .slice(0, 6);
    setDraft((d) => {
      const next = { ...d };
      delete next[tok.id];
      return next;
    });
    write(tok.id, { effects: list.length ? list : null });
  }

  /** Commit a retyped name; an empty one puts the old name back. */
  function commitName(tok: TableToken) {
    const typed = names[tok.id];
    if (typed === undefined) return;
    setNames((d) => {
      const next = { ...d };
      delete next[tok.id];
      return next;
    });
    const name = typed.trim().slice(0, 60);
    if (!name || name === tok.label) return;
    write(tok.id, { label: name });
    onRenamed?.(tok, name);
  }

  const btn: React.CSSProperties = { fontSize: "0.62rem", padding: "0.08rem 0.3rem" };
  const field: React.CSSProperties = {
    fontSize: "0.65rem",
    padding: "1px 5px",
    background: "var(--surface2)",
    border: "1px solid var(--border)",
    borderRadius: 5,
    color: "var(--text)",
  };

  return (
    <div style={open ? { border: "1px solid var(--border)", borderRadius: 8, padding: "5px 8px" } : undefined}>
      <button
        className="btn btn-ghost"
        style={{ ...btn, fontSize: "0.7rem" }}
        onClick={() => setOpen((o) => !o)}
        title="Names, size and free-text states (the players see those), who a token is bound to (only you see that), and setting a character aside"
      >
        {open ? (
          <ChevronDown size={14} aria-hidden="true" style={{ verticalAlign: "-2px" }} />
        ) : (
          <ChevronRight size={14} aria-hidden="true" style={{ verticalAlign: "-2px" }} />
        )}{" "}
        States
      </button>
      {open && (
        <div style={{ display: "flex", flexDirection: "column", gap: 3, marginTop: 5 }}>
          {subjects.map((tok) => (
            <div key={tok.id} data-testid="token-row" style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 5, fontSize: "0.65rem" }}>
              {tok.kind === "pc" ? (
                <span style={{ width: 104, color: "var(--muted)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                  {tok.label}
                </span>
              ) : (
                <input
                  value={names[tok.id] ?? tok.label}
                  aria-label={`Name of ${tok.label}`}
                  title="Its name on every screen that shows it. Type a new one and press Enter"
                  onChange={(e) => setNames((d) => ({ ...d, [tok.id]: e.target.value }))}
                  onBlur={() => commitName(tok)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") (e.target as HTMLInputElement).blur();
                  }}
                  maxLength={60}
                  style={{ ...field, width: 104 }}
                />
              )}
              <span style={{ display: "flex", gap: 2 }}>
                {SIZES.map(([name, n]) => (
                  <button
                    key={name}
                    className={Math.abs((tok.size || 1) - n) < 0.01 ? "btn" : "btn btn-ghost"}
                    style={btn}
                    title={`Stands ${name}`}
                    onClick={() => write(tok.id, { size: n })}
                  >
                    {name}
                  </button>
                ))}
              </span>
              <input
                value={draft[tok.id] ?? (tok.effects ?? []).join(", ")}
                placeholder="states, comma separated"
                onChange={(e) => setDraft((d) => ({ ...d, [tok.id]: e.target.value }))}
                onBlur={() => commitEffects(tok)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") (e.target as HTMLInputElement).blur();
                }}
                style={{ ...field, flex: 1, minWidth: 90 }}
              />
              {tok.kind !== "pc" && party.length > 0 && (
                <select
                  value={tok.dm_tag ?? ""}
                  aria-label={`Who ${tok.label} is bound to`}
                  title="Bound to: a tag on your screens only. The players never see it, and it changes nothing by itself"
                  onChange={(e) => write(tok.id, { dm_tag: e.target.value || null })}
                  style={{ ...field, maxWidth: 118, color: tok.dm_tag ? "var(--gold)" : "var(--muted)" }}
                >
                  <option value="">Bound to…</option>
                  {/* A tag typed some other way is kept as it is. */}
                  {tok.dm_tag && !party.some((pc) => BOUND + called(pc.name) === tok.dm_tag) && <option value={tok.dm_tag}>{tok.dm_tag}</option>}
                  {party.map((pc) => (
                    <option key={pc.id} value={BOUND + called(pc.name)}>
                      {BOUND}
                      {called(pc.name)}
                    </option>
                  ))}
                </select>
              )}
              {tok.kind === "pc" && !tok.stage && (
                <button
                  className={tok.aside ? "btn" : "btn btn-ghost"}
                  style={btn}
                  aria-pressed={!!tok.aside}
                  title={tok.aside ? "Put this character back on the board, where they stood" : "Take this character off the board, into the tray every screen shows"}
                  onClick={() => write(tok.id, { aside: tok.aside ? null : true })}
                >
                  {tok.aside ? "Bring back" : "Set aside"}
                </button>
              )}
            </div>
          ))}
          <small style={{ color: "var(--muted)", fontSize: "0.6rem" }}>
            Players see names, sizes and states. Keep labels short: “Large”, “WIS 24”, “hears music”. “Bound to” stays on your screens.
          </small>
        </div>
      )}
    </div>
  );
}
