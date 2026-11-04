import Link from "next/link";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { requireActorOrRedirect } from "@/lib/auth/current";
import { CARD_STATUS_LABEL } from "@/lib/labels";
import { getPageScope } from "@/lib/scope";
import { getAiStatus } from "@/modules/ai/registry";
import { can } from "@/modules/auth/permissions";
import { listCards } from "@/modules/cards/service";
import { listDocuments } from "@/modules/documents/service";

export default async function HomePage() {
  const actor = await requireActorOrRedirect();
  const scope = (await getPageScope(actor))!;
  const { productId, marketId } = scope.current;
  const ai = getAiStatus();

  const cards = await listCards(actor, { productId, marketId });
  const docs = can(actor, "documents:read") ? await listDocuments(actor, { productId, marketId }) : null;
  const byStatus = cards.reduce<Record<string, number>>((acc, c) => ({ ...acc, [c.status]: (acc[c.status] ?? 0) + 1 }), {});
  const published = cards.filter((c) => c.publishedVersionId && !c.archivedAt).length;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold">{scope.current.productName}</h1>
        <p className="text-muted-foreground text-sm">
          {scope.current.categoryName ?? "Producto"} · Mercado {scope.current.marketName} ({scope.current.marketCode}) · Prueba de
          concepto
        </p>
        {scope.current.productDescription && <p className="mt-2 max-w-3xl text-sm">{scope.current.productDescription}</p>}
      </div>

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {docs && (
          <Stat title="Documentos" value={docs.length} href="/documents" hint="Fuentes cargadas para este mercado" />
        )}
        <Stat title="Fichas publicadas" value={published} href="/cards?status=approved" hint="Conocimiento oficial vigente" />
        {can(actor, "cards:read_all") && (
          <Stat
            title="Pendientes de revisión"
            value={byStatus.pending_review ?? 0}
            href="/cards?status=pending_review"
            hint="Propuestas esperando revisión humana"
          />
        )}
        <Stat title="Búsqueda" value={ai.embeddings.available ? "Activa" : "No disponible"} href="/search" hint="Sobre contenido aprobado" />
      </div>

      {can(actor, "cards:read_all") && Object.keys(byStatus).length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Fichas por estado (versión de trabajo)</CardTitle>
          </CardHeader>
          <CardContent className="flex flex-wrap gap-4 text-sm">
            {Object.entries(byStatus).map(([status, n]) => (
              <Link key={status} href={`/cards?status=${status}`} className="hover:underline">
                {CARD_STATUS_LABEL[status] ?? status}: <strong>{n}</strong>
              </Link>
            ))}
          </CardContent>
        </Card>
      )}

      {can(actor, "documents:upload") && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Servicios de IA</CardTitle>
            <CardDescription>Configuración del servidor. Las claves nunca se envían al navegador.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-1 text-sm">
            <p>
              Extracción de fichas: {ai.chat.available ? "disponible" : "no configurada"} ({ai.chat.provider} · {ai.chat.model})
            </p>
            <p>
              Embeddings: {ai.embeddings.available ? "disponible" : "no configurado"} ({ai.embeddings.provider} ·{" "}
              {ai.embeddings.model})
            </p>
          </CardContent>
        </Card>
      )}
    </div>
  );
}

function Stat({ title, value, hint, href }: { title: string; value: number | string; hint: string; href: string }) {
  return (
    <Link href={href}>
      <Card className="hover:bg-muted/50 h-full transition-colors">
        <CardHeader>
          <CardDescription>{title}</CardDescription>
          <CardTitle className="text-2xl">{value}</CardTitle>
        </CardHeader>
        <CardContent className="text-muted-foreground text-xs">{hint}</CardContent>
      </Card>
    </Link>
  );
}
