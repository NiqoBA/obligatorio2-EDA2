import Link from "next/link";
import { notFound } from "next/navigation";
import { AutoRefresh } from "@/components/auto-refresh";
import { StatusBadge } from "@/components/status-badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { requireActorOrRedirect } from "@/lib/auth/current";
import { getEnv } from "@/lib/env";
import { CONFIDENTIALITY_LABEL, DOCUMENT_TYPE_LABEL, formatDate } from "@/lib/labels";
import { getPageScope } from "@/lib/scope";
import { can } from "@/modules/auth/permissions";
import { CONFIDENTIALITY_LEVELS, DOCUMENT_TYPES, listDocuments } from "@/modules/documents/service";
import { UploadForm } from "./upload-form";

export default async function DocumentsPage() {
  const actor = await requireActorOrRedirect();
  if (!can(actor, "documents:read")) notFound();
  const scope = (await getPageScope(actor))!;
  const { productId, marketId } = scope.current;
  const docs = await listDocuments(actor, { productId, marketId });
  const inProgress = docs.some(
    (d) => d.currentVersion && ["uploaded", "processing"].includes(d.currentVersion.status),
  );

  return (
    <div className="grid gap-6 lg:grid-cols-[1fr_340px]">
      <section className="min-w-0 space-y-3">
        <div>
          <h1 className="text-xl font-semibold">Documentos</h1>
          <p className="text-muted-foreground text-sm">
            Fuentes de {scope.current.productName} para {scope.current.marketName}. Las propuestas de fichas generadas quedan
            pendientes de revisión humana.
          </p>
        </div>
        <AutoRefresh active={inProgress} />
        {docs.length === 0 ? (
          <p className="text-muted-foreground rounded-lg border border-dashed p-8 text-center text-sm">
            Aún no hay documentos cargados.
          </p>
        ) : (
          <div className="overflow-x-auto rounded-lg border">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Título</TableHead>
                  <TableHead>Tipo</TableHead>
                  <TableHead>Estado</TableHead>
                  <TableHead className="text-right">Fichas</TableHead>
                  <TableHead>Cargado</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {docs.map((d) => (
                  <TableRow key={d.id}>
                    <TableCell className="max-w-72 truncate">
                      <Link href={`/documents/${d.id}`} className="font-medium hover:underline">
                        {d.title}
                      </Link>
                      {d.currentVersion && (
                        <span className="text-muted-foreground block truncate text-xs">
                          v{d.currentVersion.versionNumber} · {d.currentVersion.originalFilename}
                        </span>
                      )}
                    </TableCell>
                    <TableCell className="text-sm">
                      {DOCUMENT_TYPE_LABEL[d.documentType]}
                      <span className="text-muted-foreground block text-xs">{CONFIDENTIALITY_LABEL[d.confidentiality]}</span>
                    </TableCell>
                    <TableCell>{d.currentVersion && <StatusBadge kind="version" value={d.currentVersion.status} />}</TableCell>
                    <TableCell className="text-right">{d.proposedCards}</TableCell>
                    <TableCell className="text-muted-foreground text-xs">{formatDate(d.createdAt)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )}
      </section>

      {can(actor, "documents:upload") && (
        <aside>
          <Card>
            <CardHeader>
              <CardTitle className="text-base">Cargar documento</CardTitle>
              <CardDescription>
                {scope.current.productName} · {scope.current.marketName}
              </CardDescription>
            </CardHeader>
            <CardContent>
              <UploadForm
                productId={productId}
                marketId={marketId}
                maxMb={getEnv().MAX_UPLOAD_MB}
                documentTypes={DOCUMENT_TYPES.map((t) => ({ value: t, label: DOCUMENT_TYPE_LABEL[t] ?? t }))}
                confidentialityLevels={CONFIDENTIALITY_LEVELS.map((t) => ({ value: t, label: CONFIDENTIALITY_LABEL[t] ?? t }))}
              />
            </CardContent>
          </Card>
        </aside>
      )}
    </div>
  );
}
