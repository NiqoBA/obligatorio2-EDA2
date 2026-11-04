import Link from "next/link";
import { notFound } from "next/navigation";
import { ActionForm } from "@/components/action-form";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { requireActorOrRedirect } from "@/lib/auth/current";
import { CONTENT_TYPE_LABEL } from "@/lib/labels";
import { can } from "@/modules/auth/permissions";
import { listValidityPolicies } from "@/modules/cards/service";
import { updatePolicyAction } from "../../actions";

export default async function PoliciesPage() {
  const actor = await requireActorOrRedirect();
  if (!can(actor, "policies:manage")) notFound();
  const policies = await listValidityPolicies(actor);
  return (
    <div className="max-w-3xl space-y-4">
      <Link href="/admin/users" className="text-muted-foreground text-sm hover:underline">
        ← Administración
      </Link>
      <h1 className="text-xl font-semibold">Políticas de vigencia</h1>
      <p className="text-muted-foreground text-sm">
        Al aprobar o revalidar una ficha, su vencimiento se calcula según su tipo de contenido. Una ficha vencida o invalidada deja
        de aparecer en consultas oficiales; su historial se conserva. Los cambios aplican a aprobaciones futuras.
      </p>
      <div className="grid gap-4 sm:grid-cols-2">
        {policies.map((p) => (
          <Card key={p.contentType}>
            <CardHeader>
              <CardTitle className="text-base">{CONTENT_TYPE_LABEL[p.contentType]}</CardTitle>
            </CardHeader>
            <CardContent>
              <ActionForm action={updatePolicyAction} submitLabel="Guardar" variant="outline">
                <input type="hidden" name="contentType" value={p.contentType} />
                <label className="flex items-center gap-2 text-sm">
                  Meses de vigencia
                  <Input
                    name="validityMonths"
                    type="number"
                    min={1}
                    max={60}
                    defaultValue={p.validityMonths ?? ""}
                    className="w-24"
                    aria-label="Meses de vigencia"
                  />
                </label>
                <label className="flex items-center gap-2 text-sm">
                  <input type="checkbox" name="requiresExplicitExpiry" defaultChecked={p.requiresExplicitExpiry} />
                  Exigir fecha de vencimiento explícita
                </label>
              </ActionForm>
            </CardContent>
          </Card>
        ))}
      </div>
    </div>
  );
}
