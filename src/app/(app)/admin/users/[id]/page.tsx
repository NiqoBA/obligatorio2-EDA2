import Link from "next/link";
import { notFound } from "next/navigation";
import { ActionForm } from "@/components/action-form";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { requireActorOrRedirect } from "@/lib/auth/current";
import { isDomainError } from "@/lib/errors";
import { ROLE_LABEL, formatDate } from "@/lib/labels";
import { can } from "@/modules/auth/permissions";
import { ROLES, assignableMarkets, getUserDetail, grantablePermissionsFor } from "@/modules/users/service";
import { AccessFields } from "../../access-fields";
import { resetPasswordAction, setActiveAction, updateAccessAction } from "../../actions";

export default async function UserDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const actor = await requireActorOrRedirect();
  if (!can(actor, "users:manage")) notFound();
  const detail = await getUserDetail(actor, id).catch((e) => {
    if (isDomainError(e) && e.code === "NOT_FOUND") notFound();
    throw e;
  });
  const markets = await assignableMarkets(actor);
  const { user, account } = detail;
  const banned = account?.bannedUntil && new Date(account.bannedUntil) > new Date();

  return (
    <div className="max-w-3xl space-y-6">
      <div>
        <Link href="/admin/users" className="text-muted-foreground text-sm hover:underline">
          ← Usuarios
        </Link>
        <h1 className="mt-1 text-xl font-semibold">{user.name}</h1>
        <p className="text-muted-foreground text-sm">
          {user.email} · {ROLE_LABEL[user.role]} · {user.isActive ? "Activo" : "Inactivo"}
        </p>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Estado de la cuenta</CardTitle>
          <CardDescription>Según Supabase Auth y el perfil de la aplicación.</CardDescription>
        </CardHeader>
        <CardContent className="grid gap-x-6 gap-y-1 text-sm sm:grid-cols-2">
          <p>Email confirmado: {account?.emailConfirmedAt ? formatDate(account.emailConfirmedAt) : "No"}</p>
          <p>Último inicio de sesión (Auth): {formatDate(account?.lastSignInAt)}</p>
          <p>Bloqueo en Auth: {banned ? `hasta ${formatDate(account!.bannedUntil)}` : "No"}</p>
          <p>Contraseña temporal pendiente: {user.mustChangePassword ? "Sí" : "No"}</p>
          <p>Creado: {formatDate(user.createdAt)}</p>
          {detail.accountError && <p className="text-destructive">No se pudo consultar Auth: {detail.accountError}</p>}
        </CardContent>
      </Card>

      {!detail.manageable ? (
        <Alert>
          <AlertDescription>
            {user.id === actor.userId
              ? "No puedes modificar tu propio rol, mercados, permisos ni estado."
              : "Este usuario tiene mercados fuera de tu alcance: no puedes modificarlo."}
          </AlertDescription>
        </Alert>
      ) : (
        <>
          <Card>
            <CardHeader>
              <CardTitle className="text-base">Accesos</CardTitle>
            </CardHeader>
            <CardContent>
              <ActionForm action={updateAccessAction} submitLabel="Guardar accesos">
                <input type="hidden" name="userId" value={user.id} />
                <AccessFields
                  roles={ROLES}
                  markets={markets}
                  grantable={grantablePermissionsFor(actor)}
                  defaults={{ role: user.role, marketIds: detail.marketIds, grants: detail.grants }}
                />
              </ActionForm>
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle className="text-base">Acceso y contraseña</CardTitle>
            </CardHeader>
            <CardContent className="flex flex-wrap gap-6">
              <ActionForm
                action={setActiveAction}
                submitLabel={user.isActive ? "Desactivar acceso" : "Activar acceso"}
                variant={user.isActive ? "destructive" : "default"}
              >
                <input type="hidden" name="userId" value={user.id} />
                <input type="hidden" name="active" value={user.isActive ? "false" : "true"} />
              </ActionForm>
              <ActionForm action={resetPasswordAction} submitLabel="Generar contraseña temporal" variant="outline">
                <input type="hidden" name="userId" value={user.id} />
              </ActionForm>
            </CardContent>
          </Card>
        </>
      )}
    </div>
  );
}
