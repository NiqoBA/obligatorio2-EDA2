import Link from "next/link";
import { Activity, AlertTriangle, BookMarked, CalendarClock, Eye, FileText, LineChart, Users } from "lucide-react";
import { Empty, Page, PageHeader, Panel, PanelTitle, Stat } from "@/components/kit";
import { buttonVariants } from "@/components/ui/button";
import { requireActorOrRedirect } from "@/lib/auth/current";
import { ACTIVITY_LABEL, formatDate, formatDay } from "@/lib/labels";
import { routes } from "@/lib/routes";
import { getPageScope } from "@/lib/scope";
import { assistantTaskHref } from "@/modules/assistant/contracts";
import { can } from "@/modules/auth/permissions";
import { listCards } from "@/modules/cards/service";
import { listDocuments } from "@/modules/documents/service";
import { listTeam, recentActivity, teamTraining } from "@/modules/supervision/service";
import { TeamTable } from "./team-table";

export default async function ManagerDashboard() {
  const actor = await requireActorOrRedirect();
  const scope = await getPageScope(actor);
  if (!scope) return null; // No product × market: the layout shows the empty state instead of this page.
  const s = { productId: scope.current.productId, marketId: scope.current.marketId };
  const [[team, training], cards, docs, activity] = await Promise.all([
    // The training read depends only on the team ids: chained, not after the other reads.
    listTeam(actor, s.marketId).then(async (t) => [t, await teamTraining(actor, s, t.slice(0, 8).map((r) => r.id))] as const),
    listCards(actor, s),
    listDocuments(actor, s),
    recentActivity(actor, s, 8),
  ]);
  const shownTeam = team.slice(0, 8);
  const ctx = { producto: s.productId, mercado: s.marketId };
  const pending = cards.filter((c) => c.status === "pending_review" && !c.supersededByCardId && !c.archivedAt);
  const inForce = cards.filter((c) => c.publishedVersionId && !c.archivedAt && ["in_force", "expiring_soon"].includes(c.validity));
  const expiring = cards.filter((c) => c.validity === "expiring_soon");
  const expired = cards.filter((c) => c.validity === "expired" || c.validity === "invalidated");
  const alerts = [
    ...expired.map((c) => ({ id: c.cardId, title: c.title, detail: c.validity === "invalidated" ? "Invalidada" : `Vencida el ${formatDay(c.expiresAt)}`, tone: "bg-destructive-soft" })),
    ...expiring.map((c) => ({ id: c.cardId, title: c.title, detail: `Vence el ${formatDay(c.expiresAt)}`, tone: "bg-warning-soft" })),
  ].slice(0, 6);

  return (
    <Page>
      <PageHeader
        eyebrow={`Gerencia · ${scope.current.productName} · ${scope.current.marketName}`}
        title="Dashboard del equipo"
        desc={`Vista general de ${scope.current.productName}: equipo, estado del conocimiento y actividad reciente.`}
        actions={
          <Link href={routes.cardsReview} className={buttonVariants()}>
            Revisar fichas ({pending.length})
          </Link>
        }
      />
      {cards.length === 0 && docs.length === 0 && (
        // New product × market: nothing loaded yet. Every step opens the Asistente with this context.
        <Panel className="mb-5" data-first-steps>
          <PanelTitle>Primeros pasos con {scope.current.productName} en {scope.current.marketName}</PanelTitle>
          <p className="text-muted-foreground -mt-2 mb-3 text-sm">
            Todavía no hay material, fichas ni escenarios. Los representantes ven este producto en el selector, sin contenido hasta que lo publiques.
          </p>
          <div className="flex flex-wrap gap-2">
            {can(actor, "documents:upload") && (
              <a href={assistantTaskHref("material", ctx)} className={buttonVariants({ size: "sm" })}>
                Cargar material
              </a>
            )}
            {can(actor, "roleplay:manage") && (
              <a href={assistantTaskHref("escenario", ctx)} className={buttonVariants({ size: "sm", variant: "outline" })}>
                Crear escenario
              </a>
            )}
          </div>
        </Panel>
      )}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
        <Stat label="Representantes" value={team.length} hint={`${team.filter((r) => r.lastLoginAt).length} ingresaron alguna vez`} icon={<Users className="text-teal size-4" />} />
        <Stat label="Documentos" value={docs.length} icon={<FileText className="text-teal size-4" />} />
        <Stat label="Fichas vigentes" value={inForce.length} hint="Conocimiento oficial" icon={<BookMarked className="text-teal size-4" />} />
        <Stat label="Pendientes de revisión" value={pending.length} icon={<Eye className="text-teal size-4" />} />
        <Stat label="Vencen en 30 días" value={expiring.length} hint={expired.length ? `${expired.length} vencidas o invalidadas` : undefined} icon={<CalendarClock className="text-teal size-4" />} />
      </div>

      <div className="mt-5 grid gap-5 lg:grid-cols-3">
        <Panel className="lg:col-span-2">
          <PanelTitle icon={<LineChart className="text-teal size-4" />}>Evolución de conocimientos del equipo</PanelTitle>
          <Empty
            icon={<LineChart className="size-5" />}
            title="Sin evaluaciones registradas"
            desc="La evolución del equipo aparecerá cuando los representantes completen diagnósticos y capacitaciones (motor de evaluación: próximo sprint)."
          />
        </Panel>
        <Panel>
          <PanelTitle icon={<AlertTriangle className="text-warning size-4" />}>Alertas de vigencia</PanelTitle>
          {alerts.length === 0 ? (
            <p className="text-muted-foreground text-sm">No hay fichas vencidas ni próximas a vencer.</p>
          ) : (
            <div className="space-y-2">
              {alerts.map((a) => (
                <Link key={a.id} href={routes.cardReview(a.id)} className={`${a.tone} block rounded-lg p-3 text-sm transition hover:opacity-80`}>
                  <div className="truncate font-semibold">{a.title}</div>
                  <div className="text-muted-foreground text-xs">{a.detail}</div>
                </Link>
              ))}
            </div>
          )}
        </Panel>
      </div>

      <div className="mt-5 grid gap-5 lg:grid-cols-3">
        <Panel className="lg:col-span-2">
          <PanelTitle
            action={
              <Link href={routes.reps} className="text-teal text-xs font-semibold">
                Ver todos
              </Link>
            }
          >
            Representantes
          </PanelTitle>
          <TeamTable team={shownTeam} training={training} scopeLabel={`${scope.current.productName} · ${scope.current.marketCode}`} />
        </Panel>
        <Panel>
          <PanelTitle icon={<Activity className="text-teal size-4" />}>Actividad reciente</PanelTitle>
          {activity.length === 0 ? (
            <p className="text-muted-foreground text-sm">Sin actividad registrada de {scope.current.productName} en {scope.current.marketName}.</p>
          ) : (
            <ul className="space-y-3 text-sm">
              {activity.map((a) => (
                <li key={a.id} className="border-teal border-l-2 pl-3">
                  <div className="font-semibold">{a.actorName ?? "Sistema"}</div>
                  <div className="text-muted-foreground text-xs">
                    {ACTIVITY_LABEL[a.action] ?? a.action} · {formatDate(a.createdAt)}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </Panel>
      </div>
    </Page>
  );
}
