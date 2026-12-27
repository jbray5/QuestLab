import type { LampGlow } from "../../api/types";

/**
 * Plan 160 — the lights a DM can put in a lamp that starts dark.
 *
 * Nothing here is tied to a map: these are the colours on offer for any such
 * lamp. Which one a table uses, if any, is only sent once the DM picks it.
 */
const LAMP_LIGHTS: { name: string; glow: LampGlow }[] = [
  { name: "Amber", glow: { colour: "#ffb463", bright: 1 } },
  { name: "Green and gold", glow: { colour: "#ffcf4d", second: "#58e070", bright: 1.5 } },
  { name: "Violet and ash", glow: { colour: "#8f5cf6", second: "#4a4458", bright: 0.9 } },
  { name: "Frost", glow: { colour: "#cfe8ff", second: "#5aa0ff", bright: 1 } },
  { name: "Ember", glow: { colour: "#ff7a3c", second: "#a3261e", bright: 1 } },
];

function same(a: LampGlow | null, b: LampGlow): boolean {
  return !!a && a.colour.toLowerCase() === b.colour.toLowerCase() && (a.second ?? "").toLowerCase() === (b.second ?? "").toLowerCase();
}

/** Light the map's waiting lamp in one of a few colours, or put it out. */
export function LampLighter({ glow, onSet }: { glow: LampGlow | null; onSet: (glow: LampGlow | null) => void }) {
  const dot = (on: boolean): React.CSSProperties => ({
    width: 18,
    height: 18,
    borderRadius: "50%",
    padding: 0,
    cursor: "pointer",
    border: on ? "2px solid var(--text)" : "1px solid var(--border)",
    boxShadow: on ? "0 0 6px rgba(255,255,255,0.35)" : "none",
  });
  return (
    <span
      data-testid="lamp-lighter"
      style={{ display: "inline-flex", alignItems: "center", gap: 5, fontSize: "0.66rem", color: "var(--muted)" }}
      title="This map has a lamp that stays dark until you light it. Players see it the moment you pick."
    >
      Lamp
      <button type="button" aria-label="Lamp dark" aria-pressed={!glow} title="Dark" onClick={() => onSet(null)} style={{ ...dot(!glow), background: "#15131a" }} />
      {LAMP_LIGHTS.map((l) => (
        <button
          key={l.name}
          type="button"
          aria-label={`Light the lamp: ${l.name}`}
          aria-pressed={same(glow, l.glow)}
          title={l.name}
          onClick={() => onSet(l.glow)}
          style={{ ...dot(same(glow, l.glow)), background: l.glow.second ? `linear-gradient(135deg, ${l.glow.colour} 50%, ${l.glow.second} 50%)` : l.glow.colour }}
        />
      ))}
    </span>
  );
}
