import { Page, PageHeader, Panel } from "@/components/kit";
import { requireActorOrRedirect } from "@/lib/auth/current";
import { getPageScope } from "@/lib/scope";
import { listTeam, teamTraining } from "@/modules/supervision/service";
import { TeamTable } from "../team-table";

export default async function RepsPage({ searchParams }: { searchParams: Promise<{ estado?: string }> }) {
  const actor = await requireActorOrRedirect();
  const scope = await getPageScope(actor);
  if (!scope) return null; // No product × market: the layout shows the empty state instead of this page.
  const sp = await searchParams;
  const team = await listTeam(actor, scope.current.marketId);
  const list =
    sp.estado === "activos" ? team.filter((r) => r.isActive) : sp.estado === "inactivos" ? team.filter((r) => !r.isActive) : team;
  const training = await teamTraining(actor, scope.current, list.map((r) => r.id));
  return (
    <Page>
      <PageHeader
        eyebrow="Supervisión"
        title="Representantes"
        desc={`Representantes asignados a ${scope.current.marketName}, con su capacitación en ${scope.current.productName}. Filtrá por estado y abrí la ficha individual.`}
      />
      <form method="get" className="mb-4">
        <select name="estado" defaultValue={sp.estado ?? ""} className="border-input bg-card h-9 rounded-md border px-3 text-sm" aria-label="Estado">
          <option value="">Estado: todos</option>
          <option value="activos">Activos</option>
          <option value="inactivos">Inactivos</option>
        </select>
        <button type="submit" className="bg-card hover:border-teal ml-2 h-9 cursor-pointer rounded-md border px-3 text-sm">
          Filtrar
        </button>
      </form>
      <Panel>
        <TeamTable team={list} training={training} scopeLabel={`${scope.current.productName} · ${scope.current.marketCode}`} />
      </Panel>
    </Page>
  );
}
