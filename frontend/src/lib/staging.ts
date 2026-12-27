/**
 * staging — tokens the players have not been shown yet (Plan 153), for the DM's screens.
 *
 * A token with a `stage` is on the DM's screens only: "held" stands on the map
 * where the DM put it, "tray" has no place yet. The server leaves both out of
 * everything a player's screen is sent, so none of this runs there.
 *
 * Pure functions over the session's token list.
 */
import type { TableToken } from "../api/types";

/** A name reduced to what two spellings of one creature share: "Cultist 1" and "Cultist". */
export function stem(name: string | null | undefined): string {
  const flat = (name ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "");
  return flat.replace(/\d+$/, "") || flat;
}

/** Standing on the map, on the DM's screens only. */
export function isHeld(token: TableToken): boolean {
  return token.stage === "held";
}

/**
 * The tokens to draw on the map being looked at: everything already there,
 * less the tray and less anything set up for a different map.
 */
export function tokensDrawn<T extends TableToken>(tokens: T[], viewedId: string | null): T[] {
  return tokens.filter((t) => !t.stage || (isHeld(t) && (!t.floor || t.floor === viewedId)));
}

/** The DM's tray for the map being looked at. */
export function trayFor<T extends TableToken>(tokens: T[], viewedId: string | null): T[] {
  return tokens.filter((t) => t.stage === "tray" && (!t.floor || t.floor === viewedId));
}

/**
 * The combat rows that already have a token, by id or failing that by name, one
 * token to one row in the order the tokens are stored. Rolling initiative gives
 * every row a new id, so a token set up beforehand is found by its name.
 */
export function rowsWithTokens(
  tokens: TableToken[],
  rows: { id: string; name: string; character_id?: string | null }[],
): Set<string> {
  const ids = new Set(rows.map((r) => r.id));
  const taken = new Set<string>();
  const loose: TableToken[] = [];
  for (const t of tokens) {
    if (t.kind === "pc") continue;
    if (t.ref_id && ids.has(t.ref_id)) taken.add(t.ref_id);
    else loose.push(t);
  }
  for (const t of loose) {
    if (!t.ref_id && !t.stage) continue;
    const free = rows.find((r) => !r.character_id && !taken.has(r.id) && stem(r.name) === stem(t.label));
    if (free) taken.add(free.id);
  }
  return taken;
}
