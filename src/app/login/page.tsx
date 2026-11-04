import { redirect } from "next/navigation";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { getCurrentActor } from "@/lib/auth/current";
import { LoginForm } from "./login-form";

export default async function LoginPage() {
  if (await getCurrentActor()) redirect("/");
  return (
    <main className="bg-muted/40 flex flex-1 items-center justify-center p-4">
      <Card className="w-full max-w-sm">
        <CardHeader>
          <CardTitle>SouthGenetics Training AI</CardTitle>
          <CardDescription>Plataforma interna de capacitación. Acceso solo para usuarios autorizados.</CardDescription>
        </CardHeader>
        <CardContent>
          <LoginForm />
        </CardContent>
      </Card>
    </main>
  );
}
