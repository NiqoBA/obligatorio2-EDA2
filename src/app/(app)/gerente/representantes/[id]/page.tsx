import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft, ClipboardCheck, GraduationCap, Mail, MapPin, Theater, UserRound } from "lucide-react";
import { Empty, Page, PageHeader, Panel, PanelTitle, Pill } from "@/components/kit";
import { requireActorOrRedirect } from "@/lib/auth/current";
import { isDomainError } from "@/lib/errors";
import { formatDate } from "@/lib/labels";
import { routes } from "@/lib/routes";
import { getPageScope } from "@/lib/scope";
import { getTeamMember, teamTraining } from "@/modules/supervision/service";

export default async function RepDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const actor = await requireActorOrRedirect();
  const [rep, scope] = await Promise.all([
    getTeamMember(actor, id).catch((e) => {
      if (isDomainError(e) && e.code === "NOT_FOUND") notFound();
      throw e;
    }),
    getPageScope(actor),
  ]);
  const here = scope!.current;
  // Training of the representative in the active product × market (market shared with the rep).
  const inMarket = rep.markets.some((m) => m.id === here.marketId);
  const t = inMarket ? (await teamTraining(actor, here, [rep.id])).get(rep.id)! : null;
  const label = `${here.productName} · ${here.marketName}`;
  return (
    <Page>
      <Link href={routes.reps} className="text-muted-foreground hover:text-foreground mb-4 inline-flex items-center gap-1.5 text-sm">
        <ArrowLeft className="size-4" />
        Representantes
      </Link>
      <PageHeader
        eyebrow="Ficha individual"
        title={rep.name}
        actions={<Pill tone={rep.isActive ? "teal" : "danger"}>{rep.isActive ? "Activo" : "Inactivo"}</Pill>}
      />
      <div className="grid gap-5 lg:grid-cols-3">
        <Panel>
          <PanelTitle icon={<UserRound className="text-teal size-4" />}>Perfil</PanelTitle>
          <ul className="space-y-2 text-sm">
            <li className="flex items-center gap-2">
              <Mail className="text-muted-foreground size-4" />
              {rep.email}
            </li>
            <li className="flex items-center gap-2">
              <MapPin className="text-muted-foreground size-4" />
              {rep.markets.map((m) => m.name).join(", ")}
            </li>
            <li className="text-muted-foreground text-xs">Último ingreso: {formatDate(rep.lastLoginAt)}</li>
            <li className="text-muted-foreground text-xs">Alta: {formatDate(rep.createdAt)}</li>
          </ul>
        </Panel>
        <Panel className="lg:col-span-2" data-rep-training>
          <PanelTitle icon={<GraduationCap className="text-teal size-4" />}>Capacitación · {label}</PanelTitle>
          {!inMarket ? (
            <p className="text-muted-foreground text-sm">No está asignado a {here.marketName}. Elegí en el menú un producto de uno de sus mercados.</p>
          ) : t?.plan ? (
            <ul className="space-y-1 text-sm">
              <li>
                Objetivos completados: <strong>{t.plan.completedObjectives}</strong> de {t.plan.objectives}
              </li>
              <li>Fichas estudiadas: {t.plan.studiedCards}</li>
              <li className="text-muted-foreground text-xs">Plan iniciado: {formatDate(t.plan.startedAt)}</li>
              <li className="text-muted-foreground text-xs">Última consulta al Coach: {formatDate(t.coachLastAt)}</li>
            </ul>
          ) : (
            <Empty
              icon={<GraduationCap className="size-5" />}
              title={`Sin plan de capacitación en ${here.productName}`}
              desc={t?.coachLastAt ? `Consultó al Coach por última vez el ${formatDate(t.coachLastAt)}.` : "El avance aparece cuando el representante inicia su plan de este producto."}
            />
          )}
        </Panel>
        <Panel>
          <PanelTitle icon={<ClipboardCheck className="text-teal size-4" />}>Diagnóstico</PanelTitle>
          <p className="text-muted-foreground text-sm">
            {t?.diagnostic
              ? `Completado el ${formatDate(t.diagnostic.completedAt)}${t.diagnostic.score != null ? ` · puntaje ${Math.round(t.diagnostic.score)}` : ""}.`
              : `Sin diagnóstico registrado en ${here.productName}.`}
          </p>
        </Panel>
        <Panel className="lg:col-span-2">
          <PanelTitle icon={<Theater className="text-teal size-4" />}>Roleplays y evaluaciones</PanelTitle>
          <p className="text-muted-foreground text-sm">
            {t && t.roleplays.completed > 0
              ? `${t.roleplays.completed} visita(s) oficial(es) completada(s) en ${here.productName}; la última el ${formatDate(t.roleplays.lastAt)}${t.roleplays.lastScore != null ? ` con ${Math.round(t.roleplays.lastScore)} puntos` : ""}.`
              : `Sin visitas oficiales en ${here.productName}.`}{" "}
            Las sesiones demo no aparecen como oficiales; el detalle está en Evaluaciones.
          </p>
        </Panel>
      </div>
    </Page>
  );
}
