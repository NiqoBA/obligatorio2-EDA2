"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Loader2 } from "lucide-react";
import { Button, buttonVariants } from "@/components/ui/button";

/**
 * Retry of a rejected / needs_attention item. A document that already has a version is re-queued
 * here; one that needs a NEW file goes to the Asistente with the batch as context (files are only
 * loaded there).
 */
export function RetryItemUploader({ itemId, canRequeue, assistantHref }: { itemId: string; canRequeue: boolean; assistantHref: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function requeue() {
    setError(null);
    setBusy(true);
    const fd = new FormData();
    fd.append("itemId", itemId);
    const res = await fetch("/api/import-batches/retry-item", { method: "POST", body: fd });
    const body = await res.json().catch(() => ({}));
    setBusy(false);
    if (!res.ok) {
      setError(body.error ?? "No se pudo reintentar");
      return;
    }
    router.refresh();
  }

  return (
    <div className="mt-2 flex flex-wrap items-center gap-2">
      {canRequeue && (
        <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => void requeue()}>
          {busy ? <Loader2 className="size-3 animate-spin" /> : null}
          Reintentar procesamiento
        </Button>
      )}
      <a href={assistantHref} className={buttonVariants({ size: "sm", variant: canRequeue ? "ghost" : "outline" })}>
        Cargar archivo nuevo en el Asistente
      </a>
      {error && <p className="text-destructive w-full text-xs">{error}</p>}
    </div>
  );
}
