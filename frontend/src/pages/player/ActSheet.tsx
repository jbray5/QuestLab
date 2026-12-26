/**
 * The "send it to the DM" sheet (Plan 161). In a fight, what a player does is a call: pick who
 * it is aimed at, roll to hit and for damage (on the phone, or with real dice typed in), add a
 * word if it needs one, and send. Nothing changes on anyone's sheet until the DM allows it;
 * the DM can change the numbers or the target, or say no.
 */
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Dices, Send, X } from "lucide-react";

import { playApi, type TurnTarget } from "../../api/play";
import { friendlyApiError } from "../../api/errors";
import { ActCtx, type ActSpec } from "./actContext";
import { usePlayer } from "./playerContext";
import { fmt, ordinal, parseDice } from "./rules";

const COST: Record<ActSpec["cost"], string> = { action: "Action", bonus: "Bonus action", reaction: "Reaction", free: "No action" };

export function ActProvider({ children }: { children: ReactNode }) {
  const [spec, setSpec] = useState<ActSpec | null>(null);
  // Re-keyed per spec so the sheet starts fresh each time.
  const [n, setN] = useState(0);
  const open = (s: ActSpec) => {
    setSpec(s);
    setN((x) => x + 1);
  };
  return (
    <ActCtx.Provider value={{ open }}>
      {children}
      {spec && <Sheet key={n} spec={spec} onClose={() => setSpec(null)} />}
    </ActCtx.Provider>
  );
}

type Mode = "normal" | "advantage" | "disadvantage";

function Sheet({ spec, onClose }: { spec: ActSpec; onClose: () => void }) {
  const { pcId, help, notify } = usePlayer();
  const qc = useQueryClient();
  const { data: targets = [], isLoading: finding } = useQuery({
    queryKey: ["play-call-targets", pcId],
    queryFn: () => playApi.callTargets(pcId),
    staleTime: 0,
  });
  const [picked, setPicked] = useState<string[]>([]);
  // The slot that pays for a leveled spell: a level, or "ritual".
  const [slot, setSlot] = useState<number | "ritual" | null>(spec.spell && spec.spell.level > 0 ? (spec.spell.slots[0]?.level ?? (spec.spell.ritual ? "ritual" : null)) : null);
  const [mode, setMode] = useState<Mode>("normal");
  const [real, setReal] = useState("");
  const [attack, setAttack] = useState<{ total: number; die: number; rolls: number[] } | null>(null);
  const [amount, setAmount] = useState<{ total: number; how: string } | null>(null);
  // Damage that is a plain number (an unarmed strike's 1) needs no roll: it starts filled in.
  const [own, setOwn] = useState(() => (/^\s*\d{1,3}\s*$/.test(spec.amount?.dice ?? "") ? spec.amount!.dice.trim() : ""));
  const [sneak, setSneak] = useState(true);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const titleRef = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    titleRef.current?.focus();
  }, []);

  // Foes first for an attack, friends first for a heal; the fallen last.
  const order = (t: TurnTarget) => (t.out ? 4 : 0) + (spec.aim === "friend" ? (t.side === "party" ? 0 : 1) : t.side === "foe" ? 0 : t.side === "other" ? 1 : 2);
  const list = [...targets].sort((a, b) => order(a) - order(b));
  const toggle = (id: string) => setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]));

  const leveled = !!spec.spell && spec.spell.level > 0;
  const slotLevel = typeof slot === "number" ? slot : null;
  const dice = (slotLevel != null ? spec.amount?.at?.(slotLevel) : undefined) ?? spec.amount?.dice ?? "";
  const parsed = parseDice(dice);
  const crit = attack?.die === 20;
  const fumble = attack?.die === 1;
  const sneakDice = sneak ? (spec.amount?.sneakDice ?? 0) : 0;
  const ownValid = own !== "" && Number.isInteger(Number(own)) && Number(own) >= 0 && Number(own) <= 999;
  const finalAmount = own !== "" ? (ownValid ? Number(own) : null) : (amount?.total ?? null);
  const realNums = real.split(/[^\d]+/).filter(Boolean).map(Number);
  const realWant = mode === "normal" ? 1 : 2;
  const realValid = realNums.length === realWant && realNums.every((v) => v >= 1 && v <= 20);

  async function rollAttack(useReal: boolean) {
    if (!spec.attack) return;
    setBusy(true);
    setErr(null);
    try {
      const r = await playApi.roll(pcId, {
        die: "d20",
        count: 1,
        modifier: Math.max(-20, Math.min(20, spec.attack.modifier)),
        label: `${spec.title} attack`.slice(0, 60),
        mode,
        real: useReal ? realNums : undefined,
      });
      setAttack({ total: r.total, die: r.kept[0] ?? r.rolls[0], rolls: r.rolls });
      // A new attack roll is a new swing: the old damage no longer belongs to it.
      setAmount(null);
    } catch (e) {
      setErr(friendlyApiError((e as Error).message, "That roll didn't go through."));
    } finally {
      setBusy(false);
    }
  }

  async function rollAmount() {
    if (!parsed) return;
    setBusy(true);
    setErr(null);
    try {
      const same = sneakDice > 0 && parsed.sides === 6;
      const count = Math.min(10, (parsed.count + (same ? sneakDice : 0)) * (crit ? 2 : 1));
      const label = `${spec.title} ${spec.amount?.effect === "heal" ? "healing" : "damage"}`.slice(0, 60);
      const first = await playApi.roll(pcId, { die: `d${parsed.sides}`, count, modifier: Math.max(-20, Math.min(20, parsed.plus)), label });
      let total = first.total;
      let how = `${first.rolls.join(" + ")}${parsed.plus ? ` ${fmt(parsed.plus)}` : ""}`;
      if (sneakDice > 0 && !same) {
        const extra = await playApi.roll(pcId, { die: "d6", count: Math.min(10, sneakDice * (crit ? 2 : 1)), label: "Sneak Attack" });
        total += extra.total;
        how += ` + ${extra.total} sneak`;
      }
      setAmount({ total, how });
      setOwn("");
    } catch (e) {
      setErr(friendlyApiError((e as Error).message, "That roll didn't go through."));
    } finally {
      setBusy(false);
    }
  }

  const needsAttack = !!spec.attack && !attack;
  // A natural 1 misses: there is no damage to roll.
  const needsAmount = !!spec.amount && !spec.amount.optional && !fumble && finalAmount == null;
  const needsSlot = leveled && slot == null;
  const needsNote = !!spec.needsNote && note.trim() === "";
  const ready = !needsAttack && !needsAmount && !needsSlot && !needsNote && !busy && (own === "" || ownValid);

  async function send() {
    setBusy(true);
    setErr(null);
    try {
      const effect = spec.amount && finalAmount != null && !fumble ? spec.amount.effect : "none";
      await playApi.sendCall(pcId, {
        cost: spec.cost,
        name: spec.title.slice(0, 80),
        kind: spec.kind,
        detail: spec.detail ? `${spec.detail}${slotLevel && spec.spell && slotLevel > spec.spell.level ? ` · ${ordinal(slotLevel)}-level slot` : ""}`.slice(0, 160) : null,
        target_ids: picked,
        attack_total: attack?.total ?? null,
        attack_die: attack?.die ?? null,
        amount: effect === "none" ? null : finalAmount,
        effect,
        damage_type: spec.amount?.type ?? null,
        note: note.trim() || null,
        character_spell_id: spec.spell?.id ?? null,
        slot_level: slotLevel,
        ritual: slot === "ritual",
        feature_id: spec.feature?.id ?? null,
        feature_amount: spec.feature?.amount ?? 1,
      });
      void qc.invalidateQueries({ queryKey: ["play-calls", pcId] });
      notify(`${spec.title}: sent to the DM.`);
      onClose();
    } catch (e) {
      setErr(friendlyApiError((e as Error).message, "That didn't reach the DM. Try again, or just say it out loud."));
      setBusy(false);
    }
  }

  const box = { borderRadius: 14, background: "var(--surface2)", border: "1px solid var(--border)", padding: 12, display: "flex", flexDirection: "column", gap: 8 } as const;
  const heading = { margin: 0, fontSize: 13, fontWeight: 500, color: "var(--muted)" } as const;
  return (
    <div role="dialog" aria-modal="true" aria-label={spec.title} onKeyDown={(e) => e.key === "Escape" && onClose()} style={{ position: "fixed", inset: 0, zIndex: 300, display: "flex", flexDirection: "column", justifyContent: "flex-end" }}>
      <button type="button" aria-label="Close" onClick={onClose} style={{ position: "absolute", inset: 0, background: "rgba(5, 8, 7, 0.6)", border: "none", cursor: "default" }} />
      <section className="ql-modal-in" data-testid="act-sheet" style={{ position: "relative", maxWidth: 560, width: "100%", margin: "0 auto", borderRadius: "22px 22px 0 0", background: "var(--surface)", borderTop: "1px solid var(--border2)", padding: "10px 18px calc(20px + env(safe-area-inset-bottom, 0px))", display: "flex", flexDirection: "column", gap: 12, maxHeight: "92dvh", overflowY: "auto" }}>
        <div aria-hidden style={{ alignSelf: "center", width: 38, height: 4, borderRadius: 2, background: "var(--border2)" }} />
        <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 8 }}>
          <div style={{ display: "flex", flexDirection: "column", minWidth: 0 }}>
            <span ref={titleRef} tabIndex={-1} style={{ fontWeight: 600, fontSize: 19, outline: "none", overflowWrap: "anywhere" }}>{spec.title}</span>
            <span style={{ fontSize: 13, color: "var(--muted)" }}>
              {COST[spec.cost]}
              {spec.detail ? <span className="num"> · {spec.detail}</span> : null}
            </span>
          </div>
          <button type="button" aria-label="Close" onClick={onClose} style={{ width: 44, height: 44, margin: "-6px -10px 0 0", border: "none", background: "transparent", color: "var(--text2)", display: "flex", alignItems: "center", justifyContent: "center", cursor: "pointer", flexShrink: 0 }}>
            <X size={20} />
          </button>
        </div>
        {help !== "numbers" && <span style={{ fontSize: 14, color: "var(--text2)" }}>This goes to the DM first. Nothing changes until they say so.</span>}

        <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
          <h3 style={heading}>Who is it for? {help === "teach" ? "Tap one or more, or leave it empty." : ""}</h3>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
            {list.map((t) => {
              const on = picked.includes(t.id);
              return (
                <button key={t.id} type="button" aria-pressed={on} onClick={() => toggle(t.id)} style={{ minHeight: 44, padding: "0 14px", borderRadius: 22, border: `1px solid ${on ? "var(--accent-line)" : "var(--border2)"}`, background: on ? "var(--accent-soft)" : "transparent", color: on ? "var(--accent-text)" : t.side === "foe" ? "var(--danger-text)" : "var(--text)", font: `${on ? 600 : 500} 15px var(--font-ui)`, cursor: "pointer", opacity: t.out ? 0.55 : 1, textDecoration: t.out ? "line-through" : "none" }}>
                  {t.you ? "Yourself" : t.name}
                </button>
              );
            })}
            {!finding && list.length === 0 && <span style={{ fontSize: 14, color: "var(--muted)" }}>No one to pick right now. Say who in the note below.</span>}
          </div>
        </div>

        {leveled && spec.spell && (
          <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
            <h3 style={heading}>{help === "teach" ? "Which slot pays for it? It is only spent if the DM allows the spell." : "Cast it with"}</h3>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
              {spec.spell.slots.map((s) => (
                <button key={s.level} type="button" aria-pressed={slot === s.level} onClick={() => { setSlot(s.level); setAmount(null); }} className={`btn ${slot === s.level ? "btn-primary" : "btn-secondary"}`} style={{ minHeight: 42, fontSize: 14 }}>
                  {ordinal(s.level)} slot · {s.left} left
                </button>
              ))}
              {spec.spell.ritual && (
                <button type="button" aria-pressed={slot === "ritual"} onClick={() => setSlot("ritual")} className={`btn ${slot === "ritual" ? "btn-primary" : "btn-secondary"}`} style={{ minHeight: 42, fontSize: 14 }}>
                  As a ritual · no slot
                </button>
              )}
              {spec.spell.slots.length === 0 && !spec.spell.ritual && <span style={{ fontSize: 14, color: "var(--danger-text)" }}>No slots left at this level or higher.</span>}
            </div>
          </div>
        )}

        {spec.attack && (
          <div style={box}>
            <h3 style={heading}>To hit <span className="num">d20 {fmt(spec.attack.modifier)}</span></h3>
            {attack ? (
              <div style={{ display: "flex", alignItems: "center", gap: 14 }}>
                <span className="num" style={{ fontWeight: 600, fontSize: 40, lineHeight: 1, color: crit ? "var(--accent-text)" : fumble ? "var(--danger-text)" : "var(--text)" }}>{attack.total}</span>
                <span style={{ flex: 1, fontSize: 14, color: "var(--text2)" }}>
                  {crit ? "A natural 20: a critical hit. Damage dice are doubled." : fumble ? "A natural 1: it misses. Send it anyway so the DM knows your action is used." : `Rolled ${attack.rolls.join(", ")}. The DM says whether it hits.`}
                </span>
                <button type="button" className="btn btn-ghost" disabled={busy} onClick={() => setAttack(null)} style={{ minHeight: 40 }}>Redo</button>
              </div>
            ) : (
              <>
                <div role="group" aria-label="Advantage" style={{ display: "grid", gridTemplateColumns: "repeat(3, minmax(0, 1fr))", gap: 4, padding: 4, borderRadius: 10, background: "var(--bg)", border: "1px solid var(--border)" }}>
                  {(["disadvantage", "normal", "advantage"] as const).map((m) => (
                    <button key={m} type="button" aria-pressed={mode === m} onClick={() => setMode(m)} style={{ minHeight: 40, borderRadius: 8, border: "none", background: mode === m ? "var(--surface3)" : "transparent", color: mode === m ? "var(--text)" : "var(--text2)", font: "500 14px var(--font-ui)", cursor: "pointer", textTransform: "capitalize" }}>
                      {m}
                    </button>
                  ))}
                </div>
                <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void rollAttack(false)} style={{ minHeight: 50, fontSize: 16, borderRadius: 12 }}>
                  <Dices size={18} /> {busy ? "Rolling…" : "Roll to hit"}
                </button>
                <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                  <label htmlFor="ql-act-real" style={{ flex: "1 1 150px", fontSize: 14, color: "var(--text2)", margin: 0 }}>
                    Rolled a real d20{realWant === 2 ? " twice? Both, with a space" : "?"}
                  </label>
                  <input id="ql-act-real" inputMode="numeric" value={real} onChange={(e) => setReal(e.target.value.replace(/[^\d ,]/g, ""))} placeholder={realWant === 2 ? "14 9" : "d20"} className="num" style={{ width: 84, minHeight: 44, textAlign: "center", fontWeight: 600 }} />
                  <button type="button" className="btn btn-secondary" disabled={!realValid || busy} onClick={() => void rollAttack(true)} style={{ minHeight: 44 }}>Use mine</button>
                </div>
              </>
            )}
          </div>
        )}

        {spec.amount && !fumble && (
          <div style={box}>
            <h3 style={heading}>
              {spec.amount.effect === "heal" ? "Healing" : "Damage"} <span className="num">{dice}{sneakDice ? ` + ${sneakDice}d6` : ""}{crit ? " · dice doubled" : ""}</span>
            </h3>
            {spec.amount.sneakDice ? (
              <label style={{ display: "flex", alignItems: "center", gap: 10, minHeight: 40, fontSize: 15, margin: 0, color: "var(--text)" }}>
                <input type="checkbox" checked={sneak} onChange={(e) => { setSneak(e.target.checked); setAmount(null); }} style={{ width: 20, height: 20, flexShrink: 0 }} />
                Add Sneak Attack <span className="num" style={{ color: "var(--text2)" }}>+{spec.amount.sneakDice}d6</span>
              </label>
            ) : null}
            {amount && own === "" ? (
              <div style={{ display: "flex", alignItems: "center", gap: 14 }}>
                <span className="num" style={{ fontWeight: 600, fontSize: 40, lineHeight: 1 }}>{amount.total}</span>
                <span className="num" style={{ flex: 1, fontSize: 14, color: "var(--text2)" }}>{amount.how}</span>
                <button type="button" className="btn btn-ghost" disabled={busy} onClick={() => setAmount(null)} style={{ minHeight: 40 }}>Redo</button>
              </div>
            ) : (
              <>
                {parsed && (
                  <button type="button" className="btn btn-primary" disabled={busy || (!!spec.attack && !attack)} onClick={() => void rollAmount()} style={{ minHeight: 50, fontSize: 16, borderRadius: 12 }}>
                    <Dices size={18} /> {spec.attack && !attack ? "Roll to hit first" : `Roll ${spec.amount.effect === "heal" ? "healing" : "damage"}`}
                  </button>
                )}
                <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                  <label htmlFor="ql-act-own" style={{ flex: 1, fontSize: 14, color: "var(--text2)", margin: 0 }}>
                    {parsed ? "Or type your own total" : spec.amount.optional ? "If it does damage, roll it and type the total" : "Type the total"}
                  </label>
                  <input id="ql-act-own" inputMode="numeric" value={own} onChange={(e) => setOwn(e.target.value.replace(/\D/g, "").slice(0, 3))} placeholder="0" className="num" style={{ width: 84, minHeight: 44, textAlign: "center", fontWeight: 600 }} />
                </div>
              </>
            )}
            {help === "teach" && spec.attack && <span style={{ fontSize: 13, color: "var(--muted)" }}>Roll it now so the DM has everything. It only counts if the attack hits.</span>}
          </div>
        )}

        <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
          <label htmlFor="ql-act-note" style={{ ...heading, margin: 0 }}>{spec.needsNote ? "What do you do?" : "Anything the DM should know? (optional)"}</label>
          <textarea id="ql-act-note" value={note} onChange={(e) => setNote(e.target.value.slice(0, 240))} rows={2} placeholder={spec.needsNote ? "I try to cut the rope bridge." : "From behind the pillar, with cover."} style={{ minHeight: 56, resize: "vertical", fontSize: 15 }} />
        </div>

        {err && <span role="alert" style={{ color: "var(--danger-text)", fontSize: 14 }}>{err}</span>}

        <button type="button" className="btn btn-primary" disabled={!ready} onClick={() => void send()} style={{ minHeight: 54, fontSize: 17, borderRadius: 12 }}>
          <Send size={18} /> {busy ? "Sending…" : "Send to the DM"}
        </button>
        {!ready && !busy && (
          <span style={{ fontSize: 13, color: "var(--muted)", textAlign: "center" }}>
            {needsSlot ? "No slot to cast it with." : needsAttack ? "Roll to hit first." : needsAmount ? `Roll the ${spec.amount?.effect === "heal" ? "healing" : "damage"} first.` : needsNote ? "Say what you do first." : "That total isn't a number."}
          </span>
        )}
      </section>
    </div>
  );
}
