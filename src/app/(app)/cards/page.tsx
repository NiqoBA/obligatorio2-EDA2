import Link from "next/link";
import { StatusBadge, UsageBadge, ValidityBadge } from "@/components/status-badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { requireActorOrRedirect } from "@/lib/auth/current";
import { CARD_STATUS_LABEL, DIFFICULTY_LABEL, ORIGIN_LABEL, VALIDITY_LABEL, formatDate, formatDay } from "@/lib/labels";
import { getPageScope } from "@/lib/scope";
import { can } from "@/modules/auth/permissions";
import { CARD_STATUSES, VALIDITY_FILTERS, listCards, listCategories } from "@/modules/cards/service";

const selectClass = "border-input h-8 rounded-lg border bg-transparent px-2.5 text-sm";

export default async function CardsPage({
  searchParams,
}: {
  searchParams: Promise<{ status?: string; category?: string; q?: string; validity?: string }>;
}) {
  const actor = await requireActorOrRedirect();
  const scope = (await getPageScope(actor))!;
  const sp = await searchParams;
  const fullAccess = can(actor, "cards:read_all");
  const status = fullAccess && (CARD_STATUSES as readonly string[]).includes(sp.status ?? "") ? (sp.status as never) : undefined;
  const categories = await listCategories(actor);
  const categoryId = categories.some((c) => c.id === sp.category) ? sp.category : undefined;
  const validity = fullAccess && (VALIDITY_FILTERS as readonly string[]).includes(sp.validity ?? "") ? (sp.validity as never) : undefined;

  const cards = await listCards(actor, {
    productId: scope.current.productId,
    marketId: scope.current.marketId,
    status,
    categoryId,
    q: sp.q?.slice(0, 200) || undefined,
    validity,
  });

  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-xl font-semibold">Fichas de conocimiento</h1>
        <p className="text-muted-foreground text-sm">
          {fullAccess
            ? "Se muestra la versión de trabajo de cada ficha. Solo las versiones aprobadas y vigentes son conocimiento oficial."
            : "Solo se muestran fichas aprobadas y vigentes."}
        </p>
      </div>

      <form className="flex flex-wrap items-end gap-2" method="get">
        <Input name="q" placeholder="Buscar por título o concepto" defaultValue={sp.q ?? ""} className="w-64" />
        {fullAccess && (
          <select name="status" defaultValue={status ?? ""} className={selectClass} aria-label="Estado">
            <option value="">Todos los estados</option>
            {CARD_STATUSES.map((s) => (
              <option key={s} value={s}>
                {CARD_STATUS_LABEL[s]}
              </option>
            ))}
          </select>
        )}
        {fullAccess && (
          <select name="validity" defaultValue={validity ?? ""} className={selectClass} aria-label="Vigencia">
            <option value="">Cualquier vigencia</option>
            {VALIDITY_FILTERS.map((v) => (
              <option key={v} value={v}>
                {VALIDITY_LABEL[v]}
              </option>
            ))}
          </select>
        )}
        <select name="category" defaultValue={categoryId ?? ""} className={selectClass} aria-label="Categoría">
          <option value="">Todas las categorías</option>
          {categories.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>
        <Button type="submit" variant="outline">
          Filtrar
        </Button>
        {(sp.q || status || categoryId || validity) && (
          <Link href="/cards" className="text-muted-foreground text-sm hover:underline">
            Limpiar
          </Link>
        )}
      </form>

      {cards.length === 0 ? (
        <p className="text-muted-foreground rounded-lg border border-dashed p-8 text-center text-sm">
          No hay fichas con estos filtros.
          {fullAccess && " Las propuestas aparecen aquí cuando se procesa un documento."}
        </p>
      ) : (
        <div className="overflow-x-auto rounded-lg border">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Título</TableHead>
                <TableHead>Categoría</TableHead>
                <TableHead>Estado</TableHead>
                <TableHead>Vigencia</TableHead>
                <TableHead>Uso</TableHead>
                <TableHead>Nivel</TableHead>
                <TableHead>Actualizada</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {cards.map((c) => (
                <TableRow key={c.cardId}>
                  <TableCell className="max-w-80">
                    <Link href={`/cards/${c.cardId}`} className="font-medium hover:underline">
                      {c.title}
                    </Link>
                    <span className="text-muted-foreground block text-xs">
                      v{c.versionNumber} · {ORIGIN_LABEL[c.origin]}
                      {fullAccess && c.publishedVersionId && c.publishedVersionId !== c.versionId && " · hay una versión publicada anterior"}
                      {c.archivedAt && " · archivada"}
                    </span>
                  </TableCell>
                  <TableCell className="text-sm">{c.category ?? "—"}</TableCell>
                  <TableCell>
                    <StatusBadge kind="card" value={c.status} />
                  </TableCell>
                  <TableCell className="text-xs">
                    <ValidityBadge value={c.validity} />
                    {c.expiresAt && c.status === "approved" && <span className="text-muted-foreground block">{formatDay(c.expiresAt)}</span>}
                  </TableCell>
                  <TableCell>
                    <UsageBadge value={c.usageClassification} />
                  </TableCell>
                  <TableCell className="text-sm">{DIFFICULTY_LABEL[c.difficulty]}</TableCell>
                  <TableCell className="text-muted-foreground text-xs">{formatDate(c.updatedAt)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
    </div>
  );
}
