"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";

/** Re-render the server page periodically while background work is in progress. */
export function AutoRefresh({ active, intervalMs = 4000 }: { active: boolean; intervalMs?: number }) {
  const router = useRouter();
  useEffect(() => {
    if (!active) return;
    const id = setInterval(() => router.refresh(), intervalMs);
    return () => clearInterval(id);
  }, [active, intervalMs, router]);
  return active ? <p className="text-muted-foreground text-xs">Actualizando estado automáticamente…</p> : null;
}
