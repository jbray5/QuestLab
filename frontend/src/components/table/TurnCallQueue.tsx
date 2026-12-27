/**
 * The DM's queue of turn calls (Plan 161): what the players have sent from their phones in a
 * fight, each with what is needed to rule on it. Allow it as sent, change who it lands on or
 * by how much, call it a miss, or refuse it with a word. Nothing a player sends touches hit
 * points or spell slots until one of those buttons is pressed.
 *
 * Shows nothing while no call is waiting.
 */
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, ChevronDown, ChevronUp, X } from "lucide-react";

import { friendlyApiError } from "../../api/errors";
import { turnCallsApi, type TurnCallRead } from "../../api/turnCalls";

/** Someone in the fight the DM can move a call onto. */
export interface FightRow {
  id: string;
  name: string;
  ac?: number | null;
  hp_current?: number | null;
  hp_max?: number | null;
}

interface Props {
  sessionId: string;
  /** The fight as it stands, for "add a target". */
  fight: FightRow[];
  /** Called after a ruling is applied, so the tracker can re-read hit points. */
  onRuled?: () => void;
}

const COST: Record<string, string> = { action: "Action", bonus: "Bonus action", reaction: "Reaction", free: "No action" };

export default function TurnCallQueue({ sessionId, fight, onRuled }: Props) {
  const { data: calls = [] } = useQuery({
    queryKey: ["turn-calls", sessionId],
    queryFn: () => turnCallsApi.waiting(sessionId),
    // The campaign stream says when one arrives; this is the net under it.
    refetchInterval: 10000,
  });
  const [tucked, setTucked] = useState(false);
  if (calls.length === 0) return null;
  return (
    <aside
      data-testid="turn-calls"
      aria-label="Players waiting on your ruling"
      style={{ position: "fixed", right: 14, bottom: 14, zIndex: 250, width: "min(380px, calc(100vw - 28px))", maxHeight: "min(78vh, 720px)", display: "flex", flexDirection: "column", borderRadius: 12, background: "var(--surface)", border: "1px solid var(--accent-edge, var(--border2))", boxShadow: "0 18px 48px rgba(0, 0, 0, 0.55)" }}
    >
      <button
        type="button"
        onClick={() => setTucked((t) => !t)}
        aria-expanded={!tucked}
        style={{ display: "flex", alignItems: "center", gap: 8, padding: "10px 12px", background: "var(--accent-soft, transparent)", border: "none", borderRadius: tucked ? 12 : "12px 12px 0 0", color: "var(--accent-text, var(--text))", font: "600 14px var(--font-ui)", cursor: "pointer", textAlign: "left" }}
      >
        <span style={{ flex: 1 }}>
          {calls.length === 1 ? "A player is waiting on you" : `${calls.length} players' calls are waiting on you`}
        </span>
        {tucked ? <ChevronUp size={16} aria-hidden /> : <ChevronDown size={16} aria-hidden />}
      </button>
      {!tucked && (
        <div style={{ overflowY: "auto", display: "flex", flexDirection: "column" }}>
          {calls.map((c) => (
            <CallCard key={c.id} call={c} sessionId={sessionId} fight={fight} onRuled={onRuled} />
          ))}
        </div>
      )}
    </aside>
  );
}

interface Row {
  id: string;
  name: string;
  ac: number | null;
  hp: number | null;
  hpMax: number | null;
  amount: string;
  present: boolean;
}

function CallCard({ call, sessionId, fight, onRuled }: { call: TurnCallRead; sessionId: string; fight: FightRow[]; onRuled?: () => void }) {
  const qc = useQueryClient();
  const sent = String(call.amount ?? 0);
  const [rows, setRows] = useState<Row[]>(() =>
    call.targets.map((t) => ({ id: t.id, name: t.name, ac: t.ac, hp: t.hp_current, hpMax: t.hp_max, amount: sent, present: t.present })),
  );
  const [effect, setEffect] = useState<"damage" | "heal" | "none">(call.effect);
  const [spend, setSpend] = useState(true);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const live = rows.filter((r) => r.present);
  const rolled = call.attack_total != null;
  const crit = call.attack_die === 20;
  const fumble = call.attack_die === 1;
  // What the roll says against each target's armour class, when both are known.
  const verdict = (r: Row): "hits" | "misses" | null => {
    if (!rolled || effect !== "damage") return null;
    if (fumble) return "misses";
    if (crit) return "hits";
    return r.ac == null ? null : call.attack_total! >= r.ac ? "hits" : "misses";
  };
  const verdicts = live.map(verdict);
  const looksLikeMiss = rolled && verdicts.length > 0 && verdicts.every((v) => v === "misses");
  const others = fight.filter((f) => !rows.some((r) => r.id === f.id));
  const amountsOk = live.every((r) => /^\d{1,3}$/.test(r.amount));

  async function rule(kind: "allow" | "miss" | "refuse") {
    setBusy(true);
    setErr(null);
    try {
      await turnCallsApi.rule(
        sessionId,
        call.id,
        kind === "refuse"
          ? { allow: false, dm_note: note.trim() || null }
          : {
              allow: true,
              effect: kind === "miss" ? "none" : effect,
              targets: live.map((r) => ({ id: r.id, amount: kind === "miss" ? 0 : Number(r.amount) })),
              spend,
              dm_note: note.trim() || null,
            },
      );
      void qc.invalidateQueries({ queryKey: ["turn-calls", sessionId] });
      onRuled?.();
    } catch (e) {
      setErr(friendlyApiError((e as Error).message, "That ruling didn't go through."));
      setBusy(false);
    }
  }

  const small = { fontSize: 13, color: "var(--text2)" } as const;
  return (
    <section data-testid="turn-call" style={{ display: "flex", flexDirection: "column", gap: 8, padding: "12px", borderTop: "1px solid var(--border)" }}>
      <div style={{ display: "flex", alignItems: "baseline", gap: 8, flexWrap: "wrap" }}>
        <b style={{ fontSize: 15 }}>{call.character_name}</b>
        <span className="pill">{COST[call.cost] ?? call.cost}</span>
        {call.off_turn && <span className="pill pill-teal">Not their turn</span>}
      </div>
      <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
        <span style={{ fontWeight: 600, fontSize: 16, overflowWrap: "anywhere" }}>{call.name}</span>
        {call.detail && <span className="num" style={small}>{call.detail}</span>}
        {rolled && (
          <span className="num" style={{ fontSize: 14, color: crit ? "var(--accent-text)" : fumble ? "var(--danger-text)" : "var(--text)" }}>
            Rolled {call.attack_total} to hit{crit ? " · natural 20, critical hit" : fumble ? " · natural 1" : call.attack_die != null ? ` · the die showed ${call.attack_die}` : ""}
          </span>
        )}
        {call.amount != null && (
          <span className="num" style={{ fontSize: 14 }}>
            Rolled {call.amount} {call.effect === "heal" ? "healing" : `${call.damage_type ? `${call.damage_type} ` : ""}damage`}
          </span>
        )}
        {call.note && <span style={{ fontSize: 14, fontStyle: "italic", overflowWrap: "anywhere" }}>“{call.note}”</span>}
      </div>

      {rows.length > 0 && (
        <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
          {rows.map((r) => {
            const v = verdict(r);
            return (
              <div key={r.id} style={{ display: "flex", alignItems: "center", gap: 8, opacity: r.present ? 1 : 0.5 }}>
                <div style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column" }}>
                  <span style={{ fontWeight: 600, fontSize: 14, overflowWrap: "anywhere" }}>{r.name}</span>
                  <span className="num" style={small}>
                    {!r.present
                      ? "No longer in the fight"
                      : [r.ac != null ? `AC ${r.ac}` : null, r.hp != null ? `${r.hp}${r.hpMax != null ? ` / ${r.hpMax}` : ""} HP` : null].filter(Boolean).join(" · ")}
                    {v && <b style={{ color: v === "hits" ? "var(--teal)" : "var(--danger-text)", fontWeight: 600 }}> · {v}</b>}
                  </span>
                </div>
                {r.present && effect !== "none" && (
                  <input
                    inputMode="numeric"
                    aria-label={`${effect === "heal" ? "Healing" : "Damage"} to ${r.name}`}
                    value={r.amount}
                    onChange={(e) => setRows((all) => all.map((x) => (x.id === r.id ? { ...x, amount: e.target.value.replace(/\D/g, "").slice(0, 3) } : x)))}
                    className="num"
                    style={{ width: 62, minHeight: 36, textAlign: "center", fontWeight: 600 }}
                  />
                )}
                <button type="button" aria-label={`Take ${r.name} off this call`} onClick={() => setRows((all) => all.filter((x) => x.id !== r.id))} className="btn btn-ghost" style={{ width: 32, minHeight: 32, padding: 0, color: "var(--muted)" }}>
                  <X size={14} aria-hidden />
                </button>
              </div>
            );
          })}
        </div>
      )}

      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        {others.length > 0 && (
          <select
            aria-label="Add a target"
            value=""
            onChange={(e) => {
              const f = fight.find((x) => x.id === e.target.value);
              if (f) setRows((all) => [...all, { id: f.id, name: f.name, ac: f.ac ?? null, hp: f.hp_current ?? null, hpMax: f.hp_max ?? null, amount: sent, present: true }]);
            }}
            style={{ flex: "1 1 140px", minHeight: 36, fontSize: 13 }}
          >
            <option value="">{rows.length ? "Add or change a target…" : "Pick a target…"}</option>
            {others.map((f) => (
              <option key={f.id} value={f.id}>{f.name}</option>
            ))}
          </select>
        )}
        {rows.length > 0 && (
          <select aria-label="What it does" value={effect} onChange={(e) => setEffect(e.target.value as typeof effect)} style={{ flex: "1 1 110px", minHeight: 36, fontSize: 13 }}>
            <option value="damage">Deals damage</option>
            <option value="heal">Heals</option>
            <option value="none">No hit points change</option>
          </select>
        )}
      </div>

      {call.spends && (
        <label style={{ display: "flex", alignItems: "center", gap: 8, margin: 0, ...small }}>
          <input type="checkbox" checked={spend} onChange={(e) => setSpend(e.target.checked)} style={{ width: 16, height: 16, flexShrink: 0 }} />
          <span>{call.spends}</span>
        </label>
      )}

      <input value={note} onChange={(e) => setNote(e.target.value.slice(0, 240))} placeholder="A word back to the player (optional)" aria-label="A word back to the player" style={{ minHeight: 36, fontSize: 13 }} />

      {err && <span role="alert" style={{ color: "var(--danger-text)", fontSize: 13 }}>{err}</span>}

      <div style={{ display: "flex", gap: 8 }}>
        <button type="button" className={`btn ${looksLikeMiss ? "btn-secondary" : "btn-primary"}`} disabled={busy || !amountsOk} onClick={() => void rule("allow")} style={{ flex: 1, minHeight: 40 }}>
          <Check size={16} aria-hidden /> {rolled && effect === "damage" ? "Hit" : "Allow"}
        </button>
        {rolled && (
          <button type="button" className={`btn ${looksLikeMiss ? "btn-primary" : "btn-secondary"}`} disabled={busy} onClick={() => void rule("miss")} style={{ flex: 1, minHeight: 40 }}>
            Miss
          </button>
        )}
        <button type="button" className="btn btn-ghost" disabled={busy} onClick={() => void rule("refuse")} style={{ minHeight: 40, color: "var(--danger-text)" }}>
          Refuse
        </button>
      </div>
    </section>
  );
}
