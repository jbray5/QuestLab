import type { TableToken } from "../../api/types";

/**
 * The tray of tokens set aside from the board (Plan 162).
 *
 * A DM can take a character off the map without taking them out of the game: the token
 * leaves the board on every screen and is listed here instead, under the name the DM gave
 * the tray. Nothing here is a control; the DM brings a token back from their own screen.
 */
interface Props {
  tokens: TableToken[];
  /** The DM's name for the tray; empty reads "Off the board". */
  label?: string | null;
  /** Sized for a room TV rather than a desk. */
  big?: boolean;
  style?: React.CSSProperties;
}

export default function AsideTray({ tokens, label, big = false, style }: Props) {
  const aside = tokens.filter((t) => t.aside);
  if (aside.length === 0) return null;
  const fs = big ? "clamp(15px, 1.5vw, 24px)" : "13px";
  return (
    <div
      data-testid="aside-tray"
      role="status"
      style={{
        position: "absolute",
        left: 12,
        top: 12,
        zIndex: 4,
        display: "flex",
        flexDirection: "column",
        gap: 6,
        maxWidth: "min(42vw, 360px)",
        padding: big ? "10px 14px" : "8px 11px",
        borderRadius: 12,
        border: "1px solid rgba(255,255,255,0.16)",
        background: "rgba(12,12,18,0.82)",
        color: "#ece7da",
        font: `${fs} system-ui, sans-serif`,
        pointerEvents: "none",
        ...style,
      }}
    >
      <span style={{ fontSize: "0.72em", fontWeight: 600, letterSpacing: "0.12em", textTransform: "uppercase", color: "#b9b0a0" }}>
        {label?.trim() || "Off the board"}
      </span>
      <span style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
        {aside.map((t) => (
          <span
            key={t.id}
            style={{ padding: "2px 10px", borderRadius: 999, border: `1px solid ${t.color || "#d6af36"}`, fontWeight: 600 }}
          >
            {t.label}
          </span>
        ))}
      </span>
    </div>
  );
}
