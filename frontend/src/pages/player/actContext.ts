/**
 * What a player is about to send the DM in a fight (Plan 161), and the hook that opens the
 * sheet for it from anywhere on the phone.
 */
import { createContext, useContext } from "react";

export type ActCost = "action" | "bonus" | "reaction" | "free";

export interface ActSpec {
  /** What it is: "Longsword", "Fire Bolt", "Dash". */
  title: string;
  cost: ActCost;
  /** The turn kit's kind: "weapon", "spell", "heal", "feature", "basic"… */
  kind: string;
  /** Its numbers in a line ("+5 to hit · 1d8+3 slashing"); the DM sees them too. */
  detail?: string;
  /** A d20 to roll to hit, with this bonus. Absent when nothing is rolled to hit. */
  attack?: { modifier: number; why?: string };
  /** Damage or healing dice ("1d8+3"). `at` gives the dice for a higher slot, when they change. */
  amount?: {
    /** Empty when the sheet doesn't know them: the player types a total. */
    dice: string;
    effect: "damage" | "heal";
    type?: string;
    sneakDice?: number;
    at?: (slot: number) => string | undefined;
    /** The call can go without it (a spell whose dice the sheet doesn't know). */
    optional?: boolean;
  };
  /** A leveled spell: its row on the sheet and the slots that can pay for it. */
  spell?: { id: string; level: number; slots: Array<{ level: number; left: number }>; ritual: boolean };
  /** A tracked feature this spends when the DM allows it. */
  feature?: { id: string; amount: number };
  /** Who it is usually aimed at; only orders the list. */
  aim?: "foe" | "friend";
  /** Nothing to roll and nothing named: the player has to say what they do. */
  needsNote?: boolean;
}

interface Ctx {
  open: (spec: ActSpec) => void;
}

export const ActCtx = createContext<Ctx>({ open: () => undefined });

/** Open the "send it to the DM" sheet. */
export function useAct() {
  return useContext(ActCtx).open;
}
