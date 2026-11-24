"use client";

import { Loader2 } from "lucide-react";
import { useFormStatus } from "react-dom";

/**
 * Submit button for plain server-action forms (sidebar view / scope switchers): shows a spinner
 * on the clicked button and disables its siblings while the action and the redirect render.
 */
export function PendingSubmit({
  name,
  value,
  className,
  children,
}: {
  name?: string;
  value?: string;
  className?: string;
  children: React.ReactNode;
}) {
  const { pending, data } = useFormStatus();
  const mine = pending && (!name || data?.get(name) === value);
  return (
    <button
      type="submit"
      name={name}
      value={value}
      disabled={pending}
      aria-busy={mine || undefined}
      className={`${className ?? ""} inline-flex items-center justify-center gap-1 disabled:cursor-wait ${pending && !mine ? "opacity-60" : ""}`}
    >
      {mine && <Loader2 className="size-3 animate-spin" aria-hidden />}
      {children}
    </button>
  );
}
