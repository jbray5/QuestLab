import { useEffect } from "react";
import { Pencil } from "lucide-react";

import { parseRoundNotes, TICKS, type Tick, useTurnTicker } from "../../stores/useTurnTicker";

/**
 * The DM's turn ticker (Plan 162): for whoever is up, four ticks (action, bonus action,
 * move, reaction) and one line of what they did.
 *
 * A checklist and nothing more: no rule is applied, no number changes, and none of it is
 * sent anywhere (see `useTurnTicker`). A combatant's ticks clear when its next turn starts;
 * its line drops into the short log under the band when its turn ends.
 *
 * Beside the round it can show the DM's own note for that round on this map ("+2"), when
 * one was written. That note lives with the table state and is never sent to players.
 */
interface Row {
  id: string;
  name: string;
}

interface Props {
  sessionId: string;
  /** A fight is running. Without one the ticker is not drawn and its sheet is thrown away. */
  on: boolean;
  combatants: Row[];
  activeId: string | null;
  round: number;
  /** The DM's notes by round for the map on the table ({"3": "+2"}). */
  roundNotes?: Record<string, string>;
  /** Save new round notes for the map on the table; absent when there is no map. */
  onRoundNotes?: (notes: Record<string, string>) => void;
}

const LABEL: Record<Tick, string> = { action: "Action", bonus: "Bonus", move: "Move", reaction: "Reaction" };

export default function TurnTicker({ sessionId, on, combatants, activeId, round, roundNotes = {}, onRoundNotes }: Props) {
  const sheet = useTurnTicker((s) => s.sheets[sessionId]);
  const toggle = useTurnTicker((s) => s.toggle);
  const setNote = useTurnTicker((s) => s.setNote);
  const turnIs = useTurnTicker((s) => s.turnIs);
  const clear = useTurnTicker((s) => s.clear);
  const active = combatants.find((c) => c.id === activeId) ?? null;
  const activeName = active?.name ?? "";

  useEffect(() => {
    if (!on) clear(sessionId);
    else if (activeId && activeName) turnIs(sessionId, activeId, activeName, round);
  }, [on, sessionId, activeId, activeName, round, clear, turnIs]);

  if (!on || !active) return null;
  const mine = sheet?.marks[active.id];
  const others = combatants.filter((c) => c.id !== active.id);
  const reacted = others.filter((c) => sheet?.marks[c.id]?.reaction);
  const note = roundNotes[String(round)];
  const log = sheet?.log ?? [];

  const tick: React.CSSProperties = { fontSize: "0.75rem", padding: "0.15rem 0.5rem", minHeight: 26 };

  function editRoundNotes() {
    if (!onRoundNotes) return;
    const now = Object.entries(roundNotes)
      .sort((a, b) => Number(a[0]) - Number(b[0]))
      .map(([r, t]) => `${r}:${t}`)
      .join(", ");
    const typed = window.prompt("Your own notes by round for a fight on this map, like 3:+2, 4:+4. Only you see them. Leave empty to clear.", now);
    if (typed === null) return;
    onRoundNotes(parseRoundNotes(typed));
  }

  return (
    <div
      data-testid="turn-ticker"
      style={{ display: "flex", flexDirection: "column", gap: 4, padding: "0.35rem 0.6rem", borderBottom: "1px solid var(--border)", background: "var(--surface)", flexShrink: 0 }}
    >
      <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
        <span style={{ fontSize: "0.8125rem", fontWeight: 600, maxWidth: 150, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={`${active.name}'s turn`}>
          {active.name}
        </span>
        <span role="group" aria-label={`What ${active.name} has used this turn`} style={{ display: "inline-flex", gap: 4 }}>
          {TICKS.map((k) => (
            <button
              key={k}
              type="button"
              className={mine?.[k] ? "btn" : "btn btn-ghost"}
              style={{ ...tick, ...(mine?.[k] ? { textDecoration: "line-through" } : null) }}
              aria-pressed={!!mine?.[k]}
              data-tick={k}
              title={mine?.[k] ? `${LABEL[k]}: used. Tap to give it back` : `${LABEL[k]}: tap when it is used`}
              onClick={() => toggle(sessionId, active.id, k)}
            >
              {LABEL[k]}
            </button>
          ))}
        </span>
        <input
          value={mine?.note ?? ""}
          onChange={(e) => setNote(sessionId, active.id, e.target.value)}
          placeholder="What they did (only you see this)"
          aria-label={`What ${active.name} did this turn`}
          maxLength={160}
          style={{ flex: 1, minWidth: 150, fontSize: "0.8125rem", padding: "0.2rem 0.45rem" }}
        />
        {(note || onRoundNotes) && (
          <span style={{ display: "inline-flex", alignItems: "center", gap: 4, fontSize: "0.8125rem", color: "var(--muted)" }}>
            {note && (
              <span data-testid="round-note" title="Your own note for this round on this map. Only you see it" style={{ color: "var(--gold)", fontWeight: 700 }}>
                <span className="num">R{round}</span> {note}
              </span>
            )}
            {onRoundNotes && (
              <button type="button" className="btn btn-ghost" style={{ ...tick, padding: "0.15rem 0.3rem" }} onClick={editRoundNotes} aria-label="Notes by round" title="Your own notes by round for this map">
                <Pencil size={13} aria-hidden />
              </button>
            )}
          </span>
        )}
      </div>
      {others.length > 0 && (
        <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 4, fontSize: "0.72rem", color: "var(--muted)" }}>
          <select
            value=""
            aria-label="Someone else used their reaction"
            title="Tick a reaction used off-turn. It clears when their own turn starts"
            onChange={(e) => e.target.value && toggle(sessionId, e.target.value, "reaction")}
            style={{ fontSize: "0.72rem", padding: "0.05rem 0.25rem", maxWidth: 190 }}
          >
            <option value="">Reaction used by…</option>
            {others
              .filter((c) => !sheet?.marks[c.id]?.reaction)
              .map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
          </select>
          {reacted.map((c) => (
            <button key={c.id} type="button" className="btn" style={{ fontSize: "0.68rem", padding: "0.05rem 0.4rem" }} onClick={() => toggle(sessionId, c.id, "reaction")} title="Their reaction is used. Tap to give it back">
              {c.name}: no reaction
            </button>
          ))}
        </div>
      )}
      {log.length > 0 && (
        <div data-testid="tick-log" style={{ maxHeight: "2.9em", overflowY: "auto", fontSize: "0.72rem", lineHeight: 1.45, color: "var(--text2)" }}>
          {log.map((l, i) => (
            <div key={`${l.round}-${l.name}-${i}`}>
              <span className="num" style={{ color: "var(--muted)" }}>R{l.round}</span> <b style={{ fontWeight: 600 }}>{l.name}</b>: {l.text}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
