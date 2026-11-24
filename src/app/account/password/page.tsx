import Link from "next/link";
import { ActionForm } from "@/components/action-form";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type { Metadata } from "next";
import { getCurrentActor, requireActorOrRedirect } from "@/lib/auth/current";
import { brandFor } from "@/lib/brand";
import { changePasswordAction } from "./actions";

export async function generateMetadata(): Promise<Metadata> {
  const brand = brandFor(await getCurrentActor());
  return { title: `Cambiar contraseña · ${brand.name}`, ...(brand.key === "vacademy" ? { icons: { icon: "/brand/vacademy.svg" } } : {}) };
}

export default async function ChangePasswordPage() {
  const actor = await requireActorOrRedirect({ allowPendingPassword: true });
  return (
    <main className="bg-sidebar flex flex-1 items-center justify-center p-4">
      <Card className="w-full max-w-sm">
        <CardHeader>
          <CardTitle>Cambiar contraseña</CardTitle>
          <CardDescription>{actor.email}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {actor.mustChangePassword && (
            <Alert>
              <AlertDescription>Tu cuenta usa una contraseña temporal. Debes cambiarla para continuar.</AlertDescription>
            </Alert>
          )}
          <ActionForm action={changePasswordAction} submitLabel="Cambiar contraseña">
            <div className="space-y-1.5">
              <Label htmlFor="current">Contraseña actual</Label>
              <Input id="current" name="current" type="password" autoComplete="current-password" required />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="next">Nueva contraseña (mínimo 12 caracteres)</Label>
              <Input id="next" name="next" type="password" autoComplete="new-password" required minLength={12} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="confirm">Repite la nueva contraseña</Label>
              <Input id="confirm" name="confirm" type="password" autoComplete="new-password" required minLength={12} />
            </div>
          </ActionForm>
          {!actor.mustChangePassword && (
            <Link href="/" className="text-muted-foreground text-sm hover:underline">
              Volver
            </Link>
          )}
        </CardContent>
      </Card>
    </main>
  );
}
