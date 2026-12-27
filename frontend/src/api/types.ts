// ── Domain types mirroring FastAPI response models ──────────────────────────

import type { Ruleset } from "../lib/ruleset";

export interface Campaign {
  id: string;
  name: string;
  setting: string | null;
  tone: string | null;
  description: string | null;
  world_notes: string | null;
  dm_email: string;
  // Plan 74 — players may build their own characters from the join link.
  allow_player_signup?: boolean;
  // Plan 83 — optional code the join page asks for.
  join_code?: string | null;
  // Plan 131 — "2024" or "2014"; locked once the campaign has characters.
  ruleset?: Ruleset;
  // Plan 133 — Tasha's custom origin: racial ability bonuses may go on any abilities.
  // 2014 campaigns only (the server refuses it on 2024); it can change any time.
  custom_origin?: boolean;
  created_at: string | null;
  updated_at: string | null;
}

export interface CampaignCreate {
  name: string;
  setting?: string;
  tone?: string;
  description?: string;
  world_notes?: string;
  ruleset?: Ruleset;
  // Plan 133 — 2014 only.
  custom_origin?: boolean;
}

export interface Adventure {
  id: string;
  campaign_id: string;
  title: string;
  synopsis: string | null;
  tier: string;
  act_count: number;
  npc_roster: Record<string, unknown>[] | null;
  location_notes: string | null;
  created_at: string | null;
}

export interface AdventureCreate {
  title: string;
  synopsis?: string;
  tier?: string;
  act_count?: number;
  npc_roster?: Record<string, unknown>[];
  location_notes?: string;
}

export interface PlayerCharacter {
  id: string;
  campaign_id: string;
  character_name: string;
  player_name: string;
  race: string;
  character_class: string;
  subclass: string | null;
  level: number;
  hp_current: number;
  hp_max: number;
  ac: number;
  speed: number;
  /** Plan 135 — speeds besides walking ({ fly: 30 }), or null. */
  speeds?: Partial<Record<"fly" | "swim" | "climb" | "burrow", number>> | null;
  score_str: number;
  score_dex: number;
  score_con: number;
  score_int: number;
  score_wis: number;
  score_cha: number;
  background: string | null;
  backstory: string | null;
  notes: string | null;
  /** Plan 122 — the player's own notes (the DM's `notes` never reach the phone). */
  player_notes?: string | null;
  portrait_url: string | null;
  figure_url: string | null;
  /** Plan 111 — a rigged .glb the immersive table walks. */
  model_url: string | null;
  // Plan 00048 — Character Forge
  appearance?: string | null;
  hero_url?: string | null;
  /** Plan 97 — full-bleed background behind the player's phone sheet. */
  background_url?: string | null;
  loadout_url?: string | null;
  hero_locked?: boolean;
  // Plan 00023 — combat state
  temp_hp: number;
  heroic_inspiration: boolean;
  concentration_on: string | null;
  death_save_successes: number;
  death_save_failures: number;
  // Plan 00024 — hit dice, exhaustion, currency
  hit_dice_spent: number;
  exhaustion: number;
  cp: number;
  sp: number;
  ep: number;
  gp: number;
  pp: number;
  /** Plan 115 — the DM granted a level-up up to this level. */
  pending_level?: number | null;
  /** UX-001 — conditions the DM set that last between fights ("Poisoned"). */
  conditions?: string[] | null;
  /** Plan 131 — the campaign's rules, copied onto the PC ("2024" when missing). */
  ruleset?: Ruleset;
  /** SEC-002 — the player link's secret (DM reads only): the link is /play/{play_token}. */
  play_token?: string | null;
  /** Plan 139 — set once a player has this character; the party's list stops opening it (DM reads only). */
  claimed_at?: string | null;
  // Proficiencies — JSON columns on the backend (Plan 00022)
  saving_throw_proficiencies: string[] | null;
  skill_proficiencies: Record<string, number> | null;
  created_at: string;
  updated_at: string;
}

export interface SpellcastingStats {
  ability: "INT" | "WIS" | "CHA" | null;
  save_dc: number | null;
  attack_bonus: number | null;
}

// PATCH /characters/{id} body — mirrors backend PlayerCharacterUpdate.
// All fields optional. Includes combat-state + resource fields from Plans 23/24.
export type PlayerCharacterUpdate = Partial<
  Omit<PlayerCharacter, "id" | "campaign_id" | "created_at" | "updated_at">
>;

export interface PlayerCharacterCreate {
  character_name: string;
  player_name: string;
  race: string;
  character_class: string;
  subclass?: string;
  level?: number;
  hp_current?: number;
  hp_max?: number;
  ac?: number;
  speed?: number;
  speeds?: Partial<Record<"fly" | "swim" | "climb" | "burrow", number>> | null;
  score_str?: number;
  score_dex?: number;
  score_con?: number;
  score_int?: number;
  score_wis?: number;
  score_cha?: number;
  background?: string;
  backstory?: string;
  notes?: string;
  portrait_url?: string;
}

export interface Encounter {
  id: string;
  adventure_id: string;
  name: string;
  description: string | null;
  difficulty: string;
  xp_budget: number;
  terrain_notes: string | null;
  read_aloud_text: string | null;
  dm_notes: string | null;
  reward_xp: number;
  monster_roster: Record<string, unknown>[];
}

export interface EncounterCreate {
  adventure_id: string;
  name: string;
  description?: string;
  difficulty?: string;
  xp_budget?: number;
  monster_roster?: Record<string, unknown>[];
  terrain_notes?: string;
  read_aloud_text?: string;
  dm_notes?: string;
  reward_xp?: number;
}

export interface GameSession {
  id: string;
  adventure_id: string;
  session_number: number;
  title: string;
  status: string;
  date_planned: string | null;
  attending_pc_ids: string[];
  actual_notes: string | null;
  created_at: string | null;
  /** Plan 162 — players' phones may send turn calls in this session's fights. */
  player_calls?: boolean;
}

export interface SessionCreate {
  session_number: number;
  title: string;
  date_planned?: string;
  attending_pc_ids?: string[];
  actual_notes?: string;
}

export interface RunbookScene {
  title: string;
  read_aloud: string;
  dm_notes: string;
  estimated_minutes: number;
}

export interface RunbookNpcDialog {
  npc_name: string;
  lines: string[];
  improv_hooks: string[];
}

export interface RunbookEncounterFlow {
  encounter_name: string;
  round_by_round: string[];
  tactics: string;
  terrain_notes: string;
}

export interface SessionRunbook {
  id: string;
  session_id: string;
  model_used: string;
  opening_scene: string;
  scenes: RunbookScene[];
  npc_dialog: RunbookNpcDialog[];
  encounter_flows: RunbookEncounterFlow[];
  closing_hooks: string | null;
  xp_awards: Record<string, number> | null;
  loot_awards: Record<string, unknown>[] | null;
  generated_at: string;
}

export interface MapNode {
  id: string;
  map_id: string;
  label: string;
  x: number;
  y: number;
  width: number;
  height: number;
  node_type: string;
  description: string | null;
  encounter_id: string | null;
  notes: string | null;
  loot_notes: string | null;
  trap_notes: string | null;
}

export interface MapEdge {
  id: string;
  map_id: string;
  from_node_id: string;
  to_node_id: string;
  label: string | null;
  is_secret: boolean;
  door_type: string;
}

export type MapScale = "World" | "Dungeon";

export interface AdventureMap {
  id: string;
  adventure_id: string;
  name: string;
  scale: MapScale;
  grid_width: number;
  grid_height: number;
  background_color: string;
}

export interface MonsterAbility {
  name: string;
  desc: string;
}

export interface Monster {
  id: string;
  name: string;
  source: string;
  size: string;
  creature_type: string;
  alignment: string | null;
  ac: number;
  ac_notes: string | null;
  hp_average: number;
  hp_formula: string;
  speed: Record<string, number> | null;
  score_str: number;
  score_dex: number;
  score_con: number;
  score_int: number;
  score_wis: number;
  score_cha: number;
  saving_throws: Record<string, number> | null;
  skills: Record<string, number> | null;
  damage_resistances: string[];
  damage_immunities: string[];
  condition_immunities: string[] | null;
  senses: Record<string, number | string> | null;
  languages: string | null;
  challenge_rating: string;
  xp: number;
  proficiency_bonus: number;
  traits: MonsterAbility[] | null;
  actions: MonsterAbility[] | null;
  bonus_actions: MonsterAbility[] | null;
  reactions: MonsterAbility[] | null;
  legendary_actions: MonsterAbility[] | null;
  lair_actions: MonsterAbility[] | null;
  is_custom: boolean;
  created_by_email: string | null;
  image_url: string | null;
  figure_url: string | null;
  /** Plan 111 — a rigged .glb the immersive table walks. */
  model_url: string | null;
  /** Plan 93 — Obsidian vault path. DM-only; never rendered on a shared surface. */
  dm_note?: string | null;
  /** Plan 153 — how the DM means to run it. Sent only to someone who may edit the monster. */
  run_note?: string | null;
}

export interface RosterEntry {
  monster_id: string;
  count: number;
  name: string;
  xp: number;
  cr: string;
  hp: number;
  ac: number;
}

export interface Combatant {
  name: string;
  dex_score: number;
  hp: number;
  max_hp: number;
  type: "pc" | "monster" | "npc";
  // optional linkbacks for stat-block lookups + PC HP sync
  monster_id?: string | null;
  character_id?: string | null;
  // added by server
  roll?: number;
  initiative?: number;
  active?: boolean;
  defeated?: boolean;
  ac?: number | null;
  conditions?: string[];
}

// ── Persistent combat state (Plan 00015) ─────────────────────────────────────

export interface SessionCombatant {
  id: string;
  session_id: string;
  sort_index: number;
  name: string;
  dex_score: number;
  initiative_roll: number;
  hp_current: number;
  hp_max: number;
  type: "pc" | "monster" | "npc" | string;
  defeated: boolean;
  ac: number | null;
  monster_id: string | null;
  character_id: string | null;
  conditions: string[];
}

export interface SessionCombatantCreate {
  sort_index: number;
  name: string;
  dex_score: number;
  initiative_roll: number;
  hp_current: number;
  hp_max: number;
  type: "pc" | "monster" | "npc" | string;
  defeated?: boolean;
  ac?: number | null;
  monster_id?: string | null;
  character_id?: string | null;
  conditions?: string[];
}

export interface SessionCombatantUpdate {
  sort_index?: number;
  name?: string;
  hp_current?: number;
  hp_max?: number;
  defeated?: boolean;
  ac?: number;
  initiative_roll?: number;
  conditions?: string[];
  /** Plan 113 — what kind of hit this HP change is ("weapon", "fire" …); for the table's strike effect, never stored. */
  hit_flavor?: string;
}

export interface SessionCombatStateRead {
  session_id: string;
  round: number;
  combat_state: string;
  active_combatant_id: string | null;
  combatants: SessionCombatant[];
}

export interface SessionCombatStateWrite {
  round?: number;
  combat_state?: string;
  active_combatant_id?: string | null;
  combatants: SessionCombatantCreate[];
}

// ── Table View / battle maps (Plan 42) ───────────────────────────────────────

export interface FogRegion {
  id: string;
  name: string;
  points: number[][];
}

export interface BattleMap {
  id: string;
  campaign_id: string;
  name: string;
  image_url: string;
  width: number;
  height: number;
  grid_size: number | null;
  regions: FogRegion[];
  backdrop_url: string | null;
  heightmap_url: string | null;
  ground_url: string | null;
  props: MapProp[] | null;
  // Plan 71 — animated map surface (looping MP4/WebM); image_url is the poster.
  video_url?: string | null;
  /** Plan 93 — Obsidian vault path. DM-only; never rendered on a shared surface. */
  dm_note?: string | null;
  /** Plan 99 — small JPEG for pickers; the full image is the fallback. */
  thumb_url?: string | null;
  /** Plan 148 — the same map with the DM's marks on it. Only the DM's own screens draw it. */
  dm_image_url?: string | null;
  /** Plan 148 — the grid is drawn into the art, so no lines are drawn over it. */
  grid_drawn?: boolean;
  /** Plan 148 — floors: the first floor's id when this map is another floor of a board. */
  board_id?: string | null;
  floor_order?: number;
  /** What the floor switcher calls this floor; on a first floor it also marks a board. */
  floor_name?: string | null;
  /** A hidden floor can't go on the table until the DM reveals it. */
  floor_hidden?: boolean;
  /** Plan 149 — what the immersive table builds on the picture. Read by engine/sceneData.ts. */
  scene?: unknown;
}

export interface MapProp {
  x: number;
  y: number;
  kind: string;
  url: string;
  h: number;
}

export interface BattleMapCreate {
  name: string;
  image_url: string;
  width: number;
  height: number;
  grid_size?: number | null;
  regions?: FogRegion[];
  video_url?: string | null;
  /** Plan 148 — make the new map a floor of this board. */
  board_id?: string | null;
  floor_hidden?: boolean;
}

export interface BattleMapUpdate {
  name?: string;
  dm_note?: string | null;
  grid_size?: number | null;
  regions?: FogRegion[];
  backdrop_url?: string | null;
  heightmap_url?: string | null;
  /** Plan 99 — small JPEG for pickers; the full image is the fallback. */
  thumb_url?: string | null;
  /** Plan 148 — see BattleMap. */
  dm_image_url?: string | null;
  grid_drawn?: boolean;
  floor_order?: number;
  floor_name?: string | null;
  floor_hidden?: boolean;
}

export interface BrushReveal {
  x: number;
  y: number;
  r: number;
}

export interface TableToken {
  id: string;
  kind: "pc" | "monster" | "custom" | "light";
  ref_id?: string | null;
  label: string;
  image_url?: string | null;
  x: number;
  y: number;
  size: number;
  color?: string | null;
  style?: "card" | "figure" | null;
  // Plan 72 — faction tag for one-click stand-down.
  group?: string | null;
  // Plan 65 — live state, enriched at projection-build time.
  conditions?: string[] | null;
  concentrating?: boolean | null;
  // Plan 111 — the figure, resolved at projection-build time.
  model_url?: string | null;
  model_height_ft?: number | null;
  // Short states the DM typed: "Large", "WIS 24". Shown to players.
  effects?: string[] | null;
  /** Plan 148 — the floor (a battle-map id) this token stands on. DM-side only. */
  floor?: string | null;
  /** Plan 153 — on the DM's screens only: standing on the map ("held") or not placed yet ("tray"). */
  stage?: "held" | "tray" | null;
  /** Plan 154 — the stat block this token stands for, for its figure before a fight. DM-side only. */
  monster_id?: string | null;
  /** Plan 162 — the DM's own short tag on this token. DM-side only: players are never sent it. */
  dm_tag?: string | null;
  /** Plan 162 — set aside: off the board, listed in the tray every screen shows. */
  aside?: boolean | null;
}

/** Plan 162 — what the DM has switched on for one map. */
export interface MapDress {
  /** "lines" = bright line art on black, from the same picture. */
  look?: "lines" | null;
  /** A scene lamp's second carved mark is filled in. */
  mark?: boolean;
  /** The DM's own notes by round, for a fight on this map. Never sent to players. */
  rounds?: Record<string, string>;
}

export interface TableStateRead {
  session_id: string;
  active_map_id: string | null;
  fog_on: boolean;
  join_qr_on?: boolean;
  /** Plan 113 — the battle maps tonight keeps to hand; the HUD's MAPS tab shows these. */
  map_shelf?: string[];
  revealed_region_ids: string[];
  brush_reveals: BrushReveal[];
  tokens: TableToken[];
  darkness: number;
  title: string;
  weather: string | null;
  /** Plan 160 — lamps lit so far, by battle map id. */
  lamp_glow?: Record<string, LampGlow>;
  /** Plan 162 — what is switched on for each map, by battle map id. */
  map_dress?: Record<string, MapDress>;
  /** Plan 162 — the name over the tray of tokens set aside. */
  aside_label?: string | null;
}

/** Plan 160 — the light the DM has put in a map's unlit lamps. */
export interface LampGlow {
  colour: string;
  second?: string | null;
  bright?: number;
}

export interface TableStateUpdate {
  active_map_id?: string | null;
  fog_on?: boolean;
  revealed_region_ids?: string[];
  brush_reveals?: BrushReveal[];
  tokens?: TableToken[];
  darkness?: number;
  title?: string;
  weather?: string | null;
  /** Plan 160 — light the unlit lamps of the map on the table; null puts them out. */
  lamp_glow?: LampGlow | null;
  /** Plan 162 — these three change the map the table is showing, and only that one. */
  look?: "lines" | null;
  mark?: boolean;
  round_notes?: Record<string, string>;
  /** Plan 162 — the name over the tray of tokens set aside. */
  aside_label?: string | null;
  join_qr_on?: boolean;
  /** Plan 113 — the battle maps tonight keeps to hand; the HUD's MAPS tab shows these. */
  map_shelf?: string[];
}

export interface TableMapSummary {
  id: string;
  name: string;
  image_url: string;
  width: number;
  height: number;
  grid_size: number | null;
  backdrop_url: string | null;
  heightmap_url: string | null;
  ground_url: string | null;
  props: MapProp[] | null;
  video_url?: string | null;
  /** Plan 148 — the grid is drawn into the art; draw no lines over it. */
  grid_drawn?: boolean;
  /** Plan 149 — what the immersive table builds on the picture. Read by engine/sceneData.ts. */
  scene?: unknown;
  /** Plan 149 — the floors of this board the party can walk to, this one included. Hidden floors are never listed. */
  floors?: { id: string; name: string }[];
}

// Plan 83 — one row of the remote-player window's initiative panel.
export interface InitiativeEntry {
  ref: string;
  name: string;
  kind: string;
  active: boolean;
  defeated: boolean;
  hp_current: number | null;
  hp_max: number | null;
  conditions: string[];
}

export interface TableProjection {
  session_id: string;
  map: TableMapSummary | null;
  fog_on: boolean;
  revealed_regions: number[][][];
  brush_reveals: BrushReveal[];
  // Plan 112 — exits the DM has revealed, by key ("abode").
  revealed_exits?: string[];
  tokens: TableToken[];
  darkness: number;
  title: string;
  weather: string | null;
  /** Plan 160 — the light in this map's unlit lamps; null until the DM lights them. */
  lamp_glow?: LampGlow | null;
  /** Plan 162 — how the showing map is drawn, and whether its lamp's mark is filled. */
  look?: "lines" | null;
  mark?: boolean;
  /** Plan 162 — the name over the tray of tokens set aside. */
  aside_label?: string;
  active_token_ref: string | null;
  defeated_refs: string[];
  campaign_id: string | null;
  join_qr_on: boolean;
  // Plan 83 — the remote-player window: order, whose turn, the party's HP.
  combat_running: boolean;
  round: number;
  initiative: InitiativeEntry[];
  recent_rolls: Record<string, unknown>[];
}

// ── Spells (Plan 00017 — SRD 5.5e catalog) ───────────────────────────────────

export interface Spell {
  id: string;
  name: string;
  level: number;
  school: string;
  casting_time: string;
  range: string;
  components_v: boolean;
  components_s: boolean;
  components_m: string | null;
  duration: string;
  is_ritual: boolean;
  is_concentration: boolean;
  description: string;
  higher_levels: string | null;
  damage_dice: string | null;
  damage_type: string | null;
  save_ability: string | null;
  attack_type: string | null;
  classes: string[];
  source: string;
  /** Plan 131 — the SRD edition ("2024"/"2014"); null for homebrew (valid in both). */
  ruleset?: Ruleset | null;
  /** SEC-003 / Plan 132 — the DM who made this homebrew spell; null for the shared SRD rows. */
  created_by_email?: string | null;
}

/**
 * Plan 132 — a DM's homebrew spell, as the form sends it (POST /spells; the same fields
 * PATCH). The server stamps the author and leaves `ruleset` null, so it shows in both editions.
 */
export interface SpellInput {
  name: string;
  level: number;
  school: string;
  casting_time: string;
  range: string;
  components_v: boolean;
  components_s: boolean;
  components_m: string | null;
  duration: string;
  is_ritual: boolean;
  is_concentration: boolean;
  description: string;
  higher_levels: string | null;
  damage_dice: string | null;
  damage_type: string | null;
  save_ability: string | null;
  attack_type: string | null;
  classes: string[];
  /** Create only ("Homebrew"); PATCH ignores it. */
  source?: string;
}

export interface SpellListParams {
  q?: string;
  level?: number;
  school?: string;
  class_name?: string;
  is_ritual?: boolean;
  is_concentration?: boolean;
  /** Plan 131 — one edition's SRD spells (homebrew shows in both). */
  ruleset?: Ruleset;
}

// ── Weapons (Plan 00018)─────────────────────────────────────────────────────
// Weapons are Items with weapon_* fields populated.

export interface WeaponListParams {
  q?: string;
  category?: string;
  mastery?: string;
  property_name?: string;
  is_magic?: boolean;
}

export interface WeaponAttackPreview {
  weapon_id: string;
  character_id: string;
  ability: "STR" | "DEX";
  hit_bonus: number;
  damage_roll: string;
  damage_type: string;
  mastery: string | null;
  proficient: boolean;
  two_handed: boolean;
  /** Plan 132: a magic weapon's +1/+2/+3, already in hit_bonus and damage_roll (0 if none). */
  magic_bonus?: number;
  /** Plan 135: a homebrew feat's −5/+10 trade that fits this weapon (a toggle), or null. */
  power_attack?: PowerAttackOffer | null;
}

/**
 * Plan 135 — a homebrew feat's "−5 to hit, +10 damage" trade on one attack, offered as a
 * toggle (off by default). The attack's own numbers never include it.
 */
export interface PowerAttackOffer {
  /** Added to the attack roll when on (negative). */
  to_hit: number;
  /** Added to the damage when on. */
  damage: number;
  /** The homebrew feat that gives it. */
  feat: string;
}

/** Plan 135 — a homebrew race's natural weapon (claws, a bite) worked out for one PC. */
export interface NaturalAttack {
  /** "n-0": unique within the PC's attacks. */
  key: string;
  name: string;
  ability: "STR" | "DEX";
  hit_bonus: number;
  /** "1d6+3", or a flat total ("4") for a flat weapon. */
  damage_roll: string;
  damage_type: string;
  note: string;
  power_attack: PowerAttackOffer | null;
}

// ── PC inventory (Plan 00019) ────────────────────────────────────────────────

export interface CharacterItem {
  id: string;
  character_id: string;
  item_id: string;
  quantity: number;
  equipped: boolean;
  attuned: boolean;
  attuned_at: string | null;
  acquired_at: string;
  notes: string | null;
}

export interface CharacterItemCreate {
  item_id: string;
  quantity?: number;
  equipped?: boolean;
  attuned?: boolean;
  notes?: string;
}

export interface CharacterItemUpdate {
  quantity?: number;
  equipped?: boolean;
  attuned?: boolean;
  notes?: string;
}

// ── PC spell knowledge + slot tracking (Plan 00020) ──────────────────────────

export interface CharacterSpell {
  id: string;
  character_id: string;
  spell_id: string;
  known: boolean;
  prepared: boolean;
  added_at: string;
}

export interface CharacterSpellCreate {
  spell_id: string;
  known?: boolean;
  prepared?: boolean;
}

export interface CharacterSpellUpdate {
  known?: boolean;
  prepared?: boolean;
}

export interface SpellSlotLevelState {
  max: number;
  used: number;
  remaining: number;
}

export interface SpellSlotStateRead {
  character_id: string;
  levels: Record<string, SpellSlotLevelState>;
}

// ── Class features + rest (Plan 00021) ──────────────────────────────────────

export type RecoveryType = "short" | "long" | "short_one" | "none" | "per_turn";

export interface ClassFeature {
  id: string;
  name: string;
  character_class: string;
  subclass: string | null;
  level_acquired: number;
  recovery: RecoveryType;
  uses_formula: string;
  description: string;
  source: string;
  /** Plan 131 — the edition the row belongs to ("2024" when missing). */
  ruleset?: Ruleset;
}

export interface CharacterFeature {
  id: string;
  character_id: string;
  feature_id: string;
  feature_name: string;
  uses_spent: number;
  max_uses: number;
  recovery: RecoveryType;
  notes: string | null;
}

export interface CharacterFeatureCreate {
  feature_id: string;
  uses_spent?: number;
  notes?: string;
}

export interface RestSummary {
  character_id: string;
  character_name: string;
  rest_type: "short" | "long";
  features_restored: string[];
  slot_levels_restored: string[];
  hp_restored: number;
}
