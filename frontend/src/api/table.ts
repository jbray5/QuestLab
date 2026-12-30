import { api, apiBase, authHeaders } from "./client";
import { friendlyStatusError } from "./errors";
import type {
  BattleMap,
  BattleMapCreate,
  BattleMapUpdate,
  TableProjection,
  TableStateRead,
  TableStateUpdate,
} from "./types";

/** Multipart upload to one of the upload routes; returns the stored public URL. */
async function uploadTo(route: string, file: File): Promise<string> {
  const base = apiBase();
  const form = new FormData();
  form.append("file", file);
  const res = await fetch(`${base}${route}`, {
    method: "POST",
    headers: authHeaders(),
    body: form,
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({ detail: res.statusText }));
    // Plan 130 — a 402 (past the plan's storage) reads as the plan's own sentence.
    throw new Error(friendlyStatusError(res.status, body, res.statusText || "Upload failed."));
  }
  const { url } = (await res.json()) as { url: string };
  return url;
}

/** Upload a large battle-map image (multipart). Returns the stored public URL. */
const uploadMap = (file: File) => uploadTo("/uploads/map", file);
/** Upload a rigged .glb figure for the immersive table (Plan 111). */
const uploadModel = (file: File) => uploadTo("/uploads/model", file);

export const tableApi = {
  // Battle-map library
  listMaps: (campaignId: string) =>
    api.get<BattleMap[]>(`/campaigns/${campaignId}/battle-maps`),
  createMap: (campaignId: string, data: BattleMapCreate) =>
    api.post<BattleMap>(`/campaigns/${campaignId}/battle-maps`, data),
  updateMap: (mapId: string, data: BattleMapUpdate) =>
    api.patch<BattleMap>(`/battle-maps/${mapId}`, data),
  deleteMap: (mapId: string) => api.delete(`/battle-maps/${mapId}`),
  uploadMap,
  uploadModel,

  // Live table surface (DM console)
  getState: (sessionId: string) =>
    api.get<TableStateRead>(`/sessions/${sessionId}/table`),
  standDown: (sessionId: string, group: string) =>
    api.post<TableStateRead>(`/sessions/${sessionId}/table/stand-down`, { group }),
  /** Plan 153 — show the players tokens that were waiting on the map: all of them, or just `ids`. */
  showWaiting: (sessionId: string, ids?: string[]) =>
    api.post<TableStateRead>(`/sessions/${sessionId}/table/show`, ids ? { ids } : {}),
  /** Plan 153 — drop a token from the DM's tray onto the map (image pixels). */
  placeFromTray: (sessionId: string, id: string, x: number, y: number) =>
    api.post<TableStateRead>(`/sessions/${sessionId}/table/place`, { id, x, y }),
  /** The DM takes the party to another floor of the board on the table: they stand at its landing. */
  partyToFloor: (sessionId: string, floorId: string) =>
    api.post<TableStateRead>(`/sessions/${sessionId}/table/floor`, { floor_id: floorId }),
  updateState: (sessionId: string, data: TableStateUpdate) =>
    api.patch<TableStateRead>(`/sessions/${sessionId}/table`, data),
  /** Plan 149 — the shared screen moves whoever's turn it is (image pixels). */
  moveOnTurn: (sessionId: string, x: number, y: number) =>
    api.post<{ id: string; x: number; y: number }>(`/table/${sessionId}/move`, { x, y }),
  /** Plan 83 — a player moves their own token, by their link's key. */
  moveMine: (playKey: string, sessionId: string, x: number, y: number) =>
    api.post<{ id: string; x: number; y: number }>(`/play/${playKey}/table/move`, { session_id: sessionId, x, y }),
  /** Plan 149 — the party walks to another floor, asked for at the shared screen. Never during a fight. */
  goToFloor: (sessionId: string, floorId: string) =>
    api.post<{ floor_id: string; moved: number }>(`/table/${sessionId}/floor`, { floor_id: floorId }),
  /** Plan 149 — a player leads the party to another floor, by their link's key. */
  leadToFloor: (playKey: string, sessionId: string, floorId: string) =>
    api.post<{ floor_id: string; moved: number }>(`/play/${playKey}/table/floor`, { session_id: sessionId, floor_id: floorId }),
  ping: (sessionId: string, x: number, y: number, kind?: string, amount?: number) =>
    api.post<void>(`/sessions/${sessionId}/table/ping`, {
      x,
      y,
      kind: kind ?? null,
      amount: amount ?? null,
    }),

  // Player-safe projection (projector)
  getProjection: (sessionId: string) =>
    api.get<TableProjection>(`/table/${sessionId}`),
};
