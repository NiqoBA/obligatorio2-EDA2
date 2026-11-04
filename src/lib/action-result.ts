import "server-only";
import { ZodError } from "zod";
import { errorMessage, isDomainError } from "@/lib/errors";

export type ActionState = { ok?: boolean; error?: string; message?: string };

/**
 * Run a server-action body and translate failures into a user-facing state.
 * Domain errors carry safe messages; anything else is logged and hidden.
 */
export async function runAction(fn: () => Promise<string | void>): Promise<ActionState> {
  try {
    const message = await fn();
    return { ok: true, message: message ?? undefined };
  } catch (e) {
    if (isDomainError(e)) return { error: e.message };
    if (e instanceof ZodError) return { error: e.issues.map((i) => i.message).join(" · ") };
    // Let Next.js navigation signals (redirect/notFound) propagate.
    if (e && typeof e === "object" && "digest" in e && String((e as { digest: unknown }).digest).startsWith("NEXT_")) throw e;
    console.error("[action] error inesperado:", errorMessage(e));
    return { error: "Ocurrió un error inesperado. Intenta nuevamente." };
  }
}
