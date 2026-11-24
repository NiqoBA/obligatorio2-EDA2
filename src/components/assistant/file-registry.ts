/**
 * Files chosen in the assistant live only in this browser tab (they never go to the model).
 * Keyed by the attachment's localId; after a reload the card asks to re-select the same file and
 * the resumable transport continues from the last stored chunk.
 */
const files = new Map<string, File>();

export const registerFile = (localId: string, file: File) => files.set(localId, file);
export const fileFor = (localId: string) => files.get(localId) ?? null;

export function newLocalId(): string {
  return typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `f-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  return `${(n / (1024 * 1024)).toFixed(n < 10 * 1024 * 1024 ? 1 : 0)} MB`;
}
