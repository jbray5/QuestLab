import { create } from "zustand";
import { persist } from "zustand/middleware";

/**
 * The DM's turn ticker (Plan 162): a checklist, kept on this device.
 *
 * For each combatant: whether its action, bonus action, move and reaction are spent, and
 * one line of what it did. Nothing here is sent anywhere. It never leaves the DM's
 * browser, so no player screen can hold any of it, and it changes no rule or number.
 *
 * A combatant's four ticks clear when its next turn starts. Its line goes to the log when
 * its turn ends.
 */
export type Tick = "action" | "bonus" | "move" | "reaction";
export const TICKS: Tick[] = ["action", "bonus", "move", "reaction"];

export interface Ticked {
  action: boolean;
  bonus: boolean;
  move: boolean;
  reaction: boolean;
  note: string;
  /** The turn these ticks belong to: "round:combatant id". */
  turn: string;
}

export interface TickLine {
  round: number;
  name: string;
  text: string;
}

interface Sheet {
  marks: Record<string, Ticked>;
  log: TickLine[];
  /** Whose turn the sheet last saw, so the line is logged once when it ends. */
  last: { id: string; name: string; round: number } | null;
}

interface TickerState {
  sheets: Record<string, Sheet>;
  toggle: (sessionId: string, id: string, tick: Tick) => void;
  setNote: (sessionId: string, id: string, note: string) => void;
  /** The turn moved (forward or back): log the line of whoever was up, start the new turn clean. */
  turnIs: (sessionId: string, id: string, name: string, round: number) => void;
  /** The fight is over: the sheet is thrown away. */
  clear: (sessionId: string) => void;
}

/** "3:+2, 4:+4" to {"3": "+2", "4": "+4"}; anything unreadable is dropped. */
export function parseRoundNotes(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of text.split(/[,;\n]/)) {
    const m = /^\s*(?:r(?:ound)?\s*)?(\d{1,2})\s*[:=]?\s*(.*?)\s*$/i.exec(part);
    if (m && m[2]) out[String(Number(m[1]))] = m[2].slice(0, 24);
  }
  return out;
}

const BLANK: Ticked = { action: false, bonus: false, move: false, reaction: false, note: "", turn: "" };
const EMPTY: Sheet = { marks: {}, log: [], last: null };
const LOG_KEPT = 40;

export const useTurnTicker = create<TickerState>()(
  persist(
    (set) => ({
      sheets: {},
      toggle: (sessionId, id, tick) =>
        set((s) => {
          const sheet = s.sheets[sessionId] ?? EMPTY;
          const mine = sheet.marks[id] ?? BLANK;
          return { sheets: { ...s.sheets, [sessionId]: { ...sheet, marks: { ...sheet.marks, [id]: { ...mine, [tick]: !mine[tick] } } } } };
        }),
      setNote: (sessionId, id, note) =>
        set((s) => {
          const sheet = s.sheets[sessionId] ?? EMPTY;
          const mine = sheet.marks[id] ?? BLANK;
          return { sheets: { ...s.sheets, [sessionId]: { ...sheet, marks: { ...sheet.marks, [id]: { ...mine, note: note.slice(0, 160) } } } } };
        }),
      turnIs: (sessionId, id, name, round) =>
        set((s) => {
          const sheet = s.sheets[sessionId] ?? EMPTY;
          const key = `${round}:${id}`;
          if (sheet.last?.id === id && sheet.last.round === round) return s;
          const marks = { ...sheet.marks };
          let log = sheet.log;
          // Whoever was up: their line goes to the log; their ticks stay until their own next turn.
          const was = sheet.last;
          const left = was ? marks[was.id] : undefined;
          if (was && left?.note.trim()) {
            log = [{ round: was.round, name: was.name, text: left.note.trim() }, ...log].slice(0, LOG_KEPT);
            marks[was.id] = { ...left, note: "" };
          }
          // Whoever is up now: a turn it has not had yet starts clean. Stepping back to a
          // turn already begun leaves its ticks as they were.
          if ((marks[id]?.turn ?? "") !== key) marks[id] = { ...BLANK, turn: key };
          return { sheets: { ...s.sheets, [sessionId]: { marks, log, last: { id, name, round } } } };
        }),
      clear: (sessionId) =>
        set((s) => {
          if (!s.sheets[sessionId]) return s;
          const sheets = { ...s.sheets };
          delete sheets[sessionId];
          return { sheets };
        }),
    }),
    { name: "ql-turn-ticker" },
  ),
);
