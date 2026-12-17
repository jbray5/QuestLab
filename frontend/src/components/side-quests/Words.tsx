/**
 * How a quest's words are set, for the phone and the DM's preview (Plan 146). The words are the
 * DM's and stay plain text: React escapes them, and only whole paragraphs can be in italics.
 */

/** A step's words, with the paragraphs its DM set in italics. */
export function Words({ text, italics }: { text: string; italics?: string[] }) {
  if (!italics?.length) return <>{text}</>;
  return (
    <>
      {text
        .split(/(\n\s*\n)/)
        .map((piece, i) => (i % 2 === 0 && italics.includes(piece.trim()) ? <em key={i}>{piece}</em> : piece))}
    </>
  );
}

/** A reward that's shown but not granted: its name, then any lines under it, smaller. */
export function ShownReward({ text, lead = "" }: { text: string; lead?: string }) {
  const [name, ...rest] = text.split("\n");
  const note = rest.join("\n").trim();
  if (!note) return <span>{`${lead}${name}`}</span>;
  return (
    <span style={{ display: "flex", flexDirection: "column", gap: 2, minWidth: 0 }}>
      <span>{`${lead}${name.trim()}`}</span>
      <span style={{ fontSize: 15, fontWeight: 400, lineHeight: 1.45, color: "var(--text2)", whiteSpace: "pre-wrap" }}>{note}</span>
    </span>
  );
}
