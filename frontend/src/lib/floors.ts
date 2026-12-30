/**
 * floors — a board's floors, for the DM's screens (Plan 148).
 *
 * A board is a battle map plus the maps whose `board_id` names it. Each floor
 * is a whole map of its own: picture, grid, fog areas, DM-only picture. The
 * table's active map is the active floor, so player screens need none of this;
 * the server sends them one map and only the tokens standing on it.
 *
 * Pure functions over the campaign's map list.
 */
import type { BattleMap, TableToken } from "../api/types";

/** The id of the board a map belongs to: its first floor's id. */
export function boardIdOf(map: BattleMap): string {
  return map.board_id ?? map.id;
}

/** True for a map that is another floor of a board, not a map in its own right. */
export function isOtherFloor(map: BattleMap): boolean {
  return !!map.board_id;
}

/**
 * The floors of the board `map` belongs to, in order, `map` included. Empty for
 * a map with no floors: it is alone and has no floor name.
 */
export function floorsOf(maps: BattleMap[], map: BattleMap | null | undefined): BattleMap[] {
  if (!map) return [];
  const root = boardIdOf(map);
  const floors = maps
    .filter((m) => m.id === root || m.board_id === root)
    .sort((a, b) => (a.floor_order ?? 0) - (b.floor_order ?? 0));
  if (floors.length > 1) return floors;
  return floors.length === 1 && floors[0].floor_name ? floors : [];
}

/** What the switcher calls a floor. */
export function floorLabel(map: BattleMap): string {
  return (map.floor_name ?? "").trim() || map.name;
}

/** The maps a library or shelf lists: boards and single maps, never a board's other floors. */
export function libraryMaps(maps: BattleMap[]): BattleMap[] {
  return maps.filter((m) => !isOtherFloor(m));
}

/**
 * The tokens standing on the floor being looked at. A token with no floor, or
 * with a floor that isn't part of this board, goes wherever the table goes.
 */
export function tokensOnFloor<T extends TableToken>(tokens: T[], floors: BattleMap[], viewedId: string | null): T[] {
  if (floors.length === 0 || !viewedId) return tokens;
  const others = new Set(floors.filter((f) => f.id !== viewedId).map((f) => f.id));
  return tokens.filter((t) => !t.floor || !others.has(t.floor));
}

/** The floor of this board a token stands on, if it stands on another one than `viewedId`. */
export function floorElsewhere(token: TableToken, floors: BattleMap[], viewedId: string | null): BattleMap | null {
  if (!token.floor || token.floor === viewedId) return null;
  return floors.find((f) => f.id === token.floor) ?? null;
}

/**
 * Whether the party stands together on the floor the table is on: every character's token on this
 * board is there, and there is at least one. A party that stands together goes to a floor together;
 * a split one is left where each stands.
 */
export function partyTogether(tokens: TableToken[], floors: BattleMap[], liveId: string | null): boolean {
  if (!liveId) return false;
  const others = new Set(floors.filter((f) => f.id !== liveId).map((f) => f.id));
  const pcs = tokens.filter((t) => t.kind === "pc" && !t.stage);
  return pcs.length > 0 && pcs.every((t) => !t.floor || !others.has(t.floor));
}
