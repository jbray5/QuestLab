/**
 * Turn calls, the DM's side (Plan 161): what the players have sent from their phones in a
 * fight, and the ruling on each. Nothing a player sends changes the game until it is allowed.
 */
import { api } from "./client";

export interface CallTarget {
  id: string;
  name: string;
  type: string;
  ac: number | null;
  hp_current: number | null;
  hp_max: number | null;
  /** False when the row has left the fight since the call was sent. */
  present: boolean;
}

export interface TurnCallRead {
  id: string;
  session_id: string;
  character_id: string;
  character_name: string;
  cost: "action" | "bonus" | "reaction" | "free";
  name: string;
  kind: string;
  detail: string | null;
  targets: CallTarget[];
  attack_total: number | null;
  /** The d20 that was kept, before the bonus. */
  attack_die: number | null;
  amount: number | null;
  effect: "damage" | "heal" | "none";
  damage_type: string | null;
  note: string | null;
  /** What allowing it will spend, in words; null when nothing. */
  spends: string | null;
  off_turn: boolean;
  status: string;
  dm_note: string | null;
  created_at: string;
}

export interface TurnCallRuling {
  allow: boolean;
  effect?: "damage" | "heal" | "none";
  targets?: Array<{ id: string; amount: number }>;
  spend?: boolean;
  dm_note?: string | null;
}

export const turnCallsApi = {
  waiting: (sessionId: string) => api.get<TurnCallRead[]>(`/sessions/${sessionId}/calls`),
  rule: (sessionId: string, callId: string, ruling: TurnCallRuling) =>
    api.post<TurnCallRead>(`/sessions/${sessionId}/calls/${callId}/rule`, ruling),
};
