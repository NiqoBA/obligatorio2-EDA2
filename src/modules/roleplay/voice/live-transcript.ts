/**
 * Live transcript of a voice visit (pure): stored turns + what is still being said or transcribed,
 * merged BY PROVIDER ITEM ID so a late final updates the same entry (never a second one, never
 * another speaker), in speaking order.
 */
import type { VoiceSlot } from "./turns";

export type StoredTurn = {
  turnIndex: number;
  speaker: string;
  content: string;
  modality?: string;
  voiceMeta?: { itemId?: string; interrupted?: boolean; incomplete?: boolean } | null;
};

export type LiveEntry = {
  key: string;
  speaker: "representative" | "physician";
  text: string;
  /** partial = still transcribing / speaking; final = confirmed (stored or about to be). */
  status: "partial" | "final";
  interrupted: boolean;
  incomplete: boolean;
  turnIndex: number | null;
  modality: "voice" | "text";
};

export function buildLiveTranscript(stored: StoredTurn[], slots: VoiceSlot[]): LiveEntry[] {
  const out: LiveEntry[] = [];
  const storedItems = new Set<string>();
  for (const m of [...stored].sort((a, b) => a.turnIndex - b.turnIndex)) {
    if (m.speaker !== "representative" && m.speaker !== "physician") continue;
    const itemId = m.voiceMeta?.itemId;
    if (itemId) storedItems.add(itemId);
    out.push({
      key: itemId ? `item:${itemId}` : `turn:${m.turnIndex}`,
      speaker: m.speaker,
      text: m.content,
      status: "final",
      interrupted: !!m.voiceMeta?.interrupted,
      incomplete: !!m.voiceMeta?.incomplete,
      turnIndex: m.turnIndex,
      modality: m.modality === "voice" ? "voice" : "text",
    });
  }
  for (const s of slots) {
    if (storedItems.has(s.itemId) || s.dropped || s.replay) continue;
    const text = s.text.trim();
    if (!text) continue;
    out.push({
      key: `item:${s.itemId}`,
      speaker: s.speaker,
      text,
      status: s.final ? "final" : "partial",
      interrupted: s.interrupted,
      incomplete: s.incomplete,
      turnIndex: null,
      modality: "voice",
    });
  }
  return out;
}
