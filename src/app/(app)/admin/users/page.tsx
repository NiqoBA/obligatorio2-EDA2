import Link from "next/link";
import { notFound } from "next/navigation";
import { ActionForm } from "@/components/action-form";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { requireActorOrRedirect } from "@/lib/auth/current";
import { PERMISSION_LABEL, ROLE_LABEL, formatDate } from "@/lib/labels";
import { can } from "@/modules/auth/permissions";
import { ROLES, assignableMarkets, grantablePermissionsFor, listUsers } from "@/modules/users/service";
import { AccessFields } from "../access-fields";
import { createUserAction } from "../actions";

export default async function UsersPage() {
  const actor = await requireActorOrRedirect();
  if (!can(actor, "users:manage")) notFound();
  const [rows, markets] = await Promise.all([listUsers(actor), assignableMarkets(actor)]);

  return (
    <div className="grid gap-6 lg:grid-cols-[1fr_340px]">
      <section className="min-w-0 space-y-3">
        <div>
          <h1 className="text-xl font-semibold">Usuarios</h1>
          <p className="text-muted-foreground text-sm">
            Las cuentas solo existen si un administrador las crea; no hay registro público.{" "}
            <Link href="/admin/policies" className="underline">
              Políticas de vigencia
            </Link>
          </p>
        </div>
        <div className="overflow-x-auto rounded-lg border">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Usuario</TableHead>
                <TableHead>Rol</TableHead>
                <TableHead>Mercados</TableHead>
                <TableHead>Estado</TableHead>
                <TableHead>Último ingreso</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((u) => (
                <TableRow key={u.id}>
                  <TableCell>
                    <Link href={`/admin/users/${u.id}`} className="font-medium hover:underline">
                      {u.name}
                    </Link>
                    <span className="text-muted-foreground block text-xs">{u.email}</span>
                  </TableCell>
                  <TableCell className="text-sm">
                    {ROLE_LABEL[u.role]}
                    {u.grants.map((g) => (
                      <span key={g} className="text-muted-foreground block text-xs">
                        + {PERMISSION_LABEL[g] ?? g}
                      </span>
                    ))}
                  </TableCell>
                  <TableCell className="text-sm">{u.markets.map((m) => m.code).join(", ") || "—"}</TableCell>
                  <TableCell>
                    {u.isActive ? <Badge variant="secondary">Activo</Badge> : <Badge variant="destructive">Inactivo</Badge>}
                    {u.mustChangePassword && <span className="text-muted-foreground block text-xs">Contraseña temporal</span>}
                  </TableCell>
                  <TableCell className="text-muted-foreground text-xs">{formatDate(u.lastLoginAt)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      </section>
      <aside>
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Crear usuario</CardTitle>
            <CardDescription>
              Se crea la cuenta en Supabase Auth con una contraseña temporal que debe cambiarse en el primer ingreso.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <ActionForm action={createUserAction} submitLabel="Crear usuario">
              <div className="space-y-1.5">
                <Label htmlFor="name">Nombre</Label>
                <Input id="name" name="name" required minLength={2} maxLength={200} />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="email">Email</Label>
                <Input id="email" name="email" type="email" required />
              </div>
              <AccessFields roles={ROLES} markets={markets} grantable={grantablePermissionsFor(actor)} />
            </ActionForm>
          </CardContent>
        </Card>
      </aside>
    </div>
  );
}
