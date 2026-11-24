import "server-only";

/** Sessions with a coach turn in progress (per process): one turn at a time, and no deletion mid-turn. */
export const activeTurns = new Set<string>();
