"use client";

import { useActionState } from "react";
import { CheckCircle2, XCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { ActionState } from "@/lib/action-result";
import { cn } from "@/lib/utils";

/** Form bound to a REAL server action, with pending state and error/success feedback. */
export function ActionForm({
  action,
  submitLabel,
  pendingLabel = "Procesando…",
  variant = "default",
  className,
  children,
}: {
  action: (prev: ActionState, formData: FormData) => Promise<ActionState>;
  submitLabel: string;
  pendingLabel?: string;
  variant?: "default" | "outline" | "destructive" | "secondary" | "success";
  className?: string;
  children?: React.ReactNode;
}) {
  const [state, formAction, pending] = useActionState<ActionState, FormData>(action, {});
  return (
    <form action={formAction} className={className ?? "space-y-3"}>
      {children}
      {state.error && (
        <div role="alert" className="bg-destructive-soft text-destructive flex gap-2 rounded-xl p-3 text-xs">
          <XCircle className="size-4 shrink-0" />
          <div>{state.error}</div>
        </div>
      )}
      {state.ok && state.message && (
        <div role="status" className="bg-success-soft flex gap-2 rounded-xl p-3 text-xs">
          <CheckCircle2 className="text-success size-4 shrink-0" />
          <div>{state.message}</div>
        </div>
      )}
      <Button
        type="submit"
        variant={variant === "success" ? "default" : variant}
        disabled={pending}
        className={cn(variant === "success" && "bg-success text-primary-foreground hover:bg-success/90")}
      >
        {pending ? pendingLabel : submitLabel}
      </Button>
    </form>
  );
}
