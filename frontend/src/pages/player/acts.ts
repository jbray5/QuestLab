/**
 * Turn calls on the phone (Plan 161): what to send for each thing on the turn screen, and the
 * sentence that says how the DM answered.
 */
import type { PlaySpell, TurnCallView, TurnOption } from "../../api/play";
import type { CharacterFeature, PlayerCharacter, SpellcastingStats, SpellSlotStateRead } from "../../api/types";
import type { ActCost, ActSpec } from "./actContext";
import { healSpec, weaponAttackSpec } from "./rolls";
import { fmt } from "./rules";

const HEALS = new Set(["heal"]);

/** The numbers of a turn option in one line, as the turn screen shows them. */
function optionDetail(o: TurnOption, toHit: number | null, dice: string): string {
  return [
    toHit != null ? `${fmt(toHit)} to hit` : null,
    o.save,
    dice ? (HEALS.has(o.kind) ? `heals ${dice}` : `${dice}${o.damage_type ? ` ${o.damage_type}` : ""}`) : null,
  ]
    .filter(Boolean)
    .join(" · ");
}

/**
 * A weapon, cantrip, natural weapon or dice-rolling feature from the turn kit.
 *
 * @param powered - The attack's power-attack trade is switched on (Plan 135).
 */
export function optionAct(pc: PlayerCharacter, o: TurnOption, cost: ActCost, powered = false): ActSpec {
  const rolled = o.to_hit != null ? weaponAttackSpec(pc, o, powered) : null;
  const dice = rolled?.damage?.dice ?? o.damage;
  return {
    title: o.name,
    cost,
    kind: o.kind,
    detail: optionDetail(o, rolled ? rolled.modifier : null, dice) || undefined,
    attack: rolled ? { modifier: rolled.modifier, why: rolled.why } : undefined,
    amount: dice ? { dice, effect: HEALS.has(o.kind) ? "heal" : "damage", type: o.damage_type || undefined, sneakDice: rolled?.damage?.sneakDice } : undefined,
    aim: HEALS.has(o.kind) || o.kind === "buff" ? "friend" : "foe",
  };
}

/** A tracked feature (Second Wind, Rage): `spend` is the row and how much of it this uses. */
export function featureAct(o: TurnOption, cost: ActCost, spend: { id: string; amount: number } | null): ActSpec {
  return {
    title: o.name,
    cost,
    kind: "feature",
    detail: [o.save, o.damage ? `${o.damage}${o.damage_type ? ` ${o.damage_type}` : ""}` : null].filter(Boolean).join(" · ") || undefined,
    amount: o.damage ? { dice: o.damage, effect: /heal|regain/i.test(o.note) ? "heal" : "damage", type: o.damage_type || undefined } : undefined,
    feature: spend ?? undefined,
    aim: "foe",
  };
}

/** One of the plain actions everyone has: Dash, Dodge, Help… */
export function basicAct(name: string, cost: ActCost = "action"): ActSpec {
  return { title: name, cost, kind: "basic" };
}

/** What a spell costs on a turn, from its casting time. */
export function spellCost(spell: PlaySpell): ActCost {
  return /bonus/i.test(spell.casting_time) ? "bonus" : /reaction/i.test(spell.casting_time) ? "reaction" : "action";
}

/** A spell from the sheet: its slot choices, its attack roll, and its damage or healing dice. */
export function spellAct(
  pc: PlayerCharacter,
  spell: PlaySpell,
  kitOpt: TurnOption | undefined,
  stats: SpellcastingStats | undefined,
  slots: SpellSlotStateRead | undefined,
): ActSpec {
  const heal = healSpec(pc, spell, stats?.ability, null);
  const healDice = (slot: number | null) => {
    const h = healSpec(pc, spell, stats?.ability, slot);
    return h ? `${h.count ?? 1}${h.die}${h.modifier ? fmt(h.modifier) : ""}` : undefined;
  };
  const toHit = kitOpt?.to_hit ?? (spell.attack_type ? (stats?.attack_bonus ?? 0) : null);
  const dice = heal ? (healDice(null) ?? "") : kitOpt?.damage || spell.damage_dice || "";
  const save = spell.save_ability ? `${spell.save_ability} save${stats?.save_dc ? ` DC ${stats.save_dc}` : ""}` : null;
  return {
    title: spell.name,
    cost: spellCost(spell),
    kind: heal ? "heal" : "spell",
    detail: [toHit != null ? `${fmt(toHit)} to hit` : null, save, dice ? (heal ? `heals ${dice}` : `${dice}${spell.damage_type ? ` ${spell.damage_type}` : ""}`) : null].filter(Boolean).join(" · ") || undefined,
    attack: toHit != null ? { modifier: toHit, why: `${fmt(toHit)} is your spell attack bonus.` } : undefined,
    amount: dice
      ? { dice, effect: heal ? "heal" : "damage", type: spell.damage_type ?? undefined, at: heal ? (slot) => healDice(slot) : undefined }
      : toHit != null || save
        ? // The catalog doesn't list this spell's dice: roll them yourself and type the total.
          { dice: "", effect: "damage", type: spell.damage_type ?? undefined, optional: true }
        : undefined,
    spell:
      spell.level > 0
        ? {
            id: spell.id,
            level: spell.level,
            ritual: spell.is_ritual,
            slots: Object.entries(slots?.levels ?? {})
              .map(([k, l]) => ({ level: Number(k), left: l.remaining }))
              .filter((x) => x.level >= spell.level && x.left > 0)
              .sort((a, b) => a.level - b.level),
          }
        : { id: spell.id, level: 0, ritual: false, slots: [] },
    aim: heal ? "friend" : "foe",
  };
}

/** 2014: these are paid from a pool. Turn-kit key → [tracked row, points]. */
const POOL_COST_2014: Record<string, [string, number]> = {
  flurry: ["ki", 1],
  patient_defense: ["ki", 1],
  step_of_the_wind: ["ki", 1],
  stunning_strike: ["ki", 1],
  quicken: ["sorcery points", 2],
};

/**
 * What using a feature spends: the tracked row and how much. Null when it has no tracked uses.
 * "pool" when it is a pool the player sizes themselves (Lay on Hands): that stays on the
 * Character tab.
 */
export function featureSpend(o: TurnOption, features: CharacterFeature[], old: boolean): { id: string; amount: number } | "pool" | null {
  const cost = old ? POOL_COST_2014[o.key] : undefined;
  const pool = cost ? features.find((x) => x.feature_name.toLowerCase() === cost[0]) : undefined;
  if (cost && pool) return { id: pool.id, amount: cost[1] };
  const f = features.find((x) => x.feature_name.toLowerCase() === o.name.toLowerCase());
  if (!f || f.max_uses <= 0) return null;
  return f.max_uses > 10 ? "pool" : { id: f.id, amount: 1 };
}

/** How the DM answered a call, in a sentence. */
export function callAnswer(c: TurnCallView): string {
  if (c.status === "waiting") return "Waiting for the DM";
  const said = c.dm_note ? ` “${c.dm_note}”` : "";
  if (c.status === "refused") return `The DM said no.${said}`;
  const got = c.result.filter((r) => r.amount > 0);
  if (got.length === 0) {
    return `${c.attack_total != null && c.effect === "damage" ? "It misses." : c.effect !== "none" ? "Allowed, but nothing lands." : "The DM allowed it."}${said}`;
  }
  const parts = got.map((r) => (c.result_effect === "heal" ? `${r.name} gets ${r.amount} back` : `${r.amount} damage to ${r.name}`));
  const lead = c.changed ? "The DM changed it: " : c.attack_total != null ? "It hits: " : "";
  return `${lead}${parts.join(", ")}.${said}`;
}
