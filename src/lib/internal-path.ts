/**
 * Internal app path only (never another origin, protocol-relative URL, API or asset path).
 * Used for every «return to» parameter of scope switches.
 */
export function safeInternalPath(to: string | null | undefined): string | null {
  if (!to || to.length > 600) return null;
  if (!/^\/(?![/\\])[A-Za-z0-9_\-/.%]*(\?[A-Za-z0-9_=&%\-.:+]*)?$/.test(to)) return null;
  if (to.includes("..") || /^\/(api|_next|login)(\/|$|\?)/.test(to)) return null;
  return to;
}

