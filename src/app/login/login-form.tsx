"use client";

import { useActionState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { loginAction, type LoginState } from "./actions";

export function LoginForm() {
  const [state, action, pending] = useActionState<LoginState, FormData>(loginAction, {});
  return (
    <form action={action} className="space-y-4">
      <div className="space-y-1.5">
        <Label htmlFor="email">Email</Label>
        <Input className="h-10" id="email" name="email" type="email" autoComplete="email" required />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="password">Contraseña</Label>
        <Input className="h-10" id="password" name="password" type="password" autoComplete="current-password" required />
      </div>
      {state.error && (
        <div role="alert" className="bg-destructive-soft text-destructive rounded-xl p-3 text-xs">
          {state.error}
        </div>
      )}
      <Button
        type="submit"
        className="h-11 w-full rounded-full bg-[#004AFD] font-semibold text-white shadow-[0_10px_24px_rgba(0,74,253,.22)] hover:bg-[#003bd0]"
        disabled={pending}
      >
        {pending ? "Ingresando…" : "Iniciar sesión"}
      </Button>
    </form>
  );
}
