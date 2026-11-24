import Link from "next/link";
import { Users } from "lucide-react";
import { Empty, Pill, scoreTone } from "@/components/kit";
import { formatDate } from "@/lib/labels";
import { routes } from "@/lib/routes";
import type { RepTraining, TeamMember } from "@/modules/supervision/service";

/**
 * Representatives of the market with their REAL training records in the active product × market
 * (plan, diagnostic, official roleplays). «—» means there is no record yet for this product.
 */
export function TeamTable({ team, training, scopeLabel }: { team: TeamMember[]; training: Map<string, RepTraining>; scopeLabel: string }) {
  if (team.length === 0) {
    return (
      <Empty
        icon={<Users className="size-5" />}
        title="Sin representantes en este mercado"
        desc="Un administrador puede crear usuarios y asignarles el mercado desde Administración."
      />
    );
  }
  return (
    <div className="-mx-5 overflow-x-auto">
      <table className="w-full min-w-[720px] text-sm">
        <thead>
          <tr className="text-muted-foreground border-b text-left text-xs">
            {["Nombre", "Mercado", `Capacitación · ${scopeLabel}`, "Diagnóstico", "Última eval.", "Último ingreso", "Estado"].map((h) => (
              <th key={h} className="px-5 pb-2 font-medium">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {team.map((r) => {
            const t = training.get(r.id);
            return (
              <tr key={r.id} className="hover:bg-muted/50 border-b last:border-0" data-rep={r.id}>
                <td className="px-5 py-3 font-semibold">
                  <Link href={routes.rep(r.id)} className="hover:underline">
                    {r.name}
                  </Link>
                </td>
                <td className="px-5">{r.markets.map((m) => m.code).join(", ")}</td>
                <td className="text-muted-foreground px-5 text-xs" data-rep-plan>
                  {t?.plan ? `${t.plan.completedObjectives}/${t.plan.objectives} objetivos · ${t.plan.studiedCards} fichas estudiadas` : "Sin plan"}
                </td>
                <td className="px-5">
                  {t?.diagnostic ? (
                    <Pill tone={scoreTone(t.diagnostic.score)}>{t.diagnostic.score == null ? "Completo" : `${Math.round(t.diagnostic.score)}`}</Pill>
                  ) : (
                    <Pill tone="muted">—</Pill>
                  )}
                </td>
                <td className="px-5">
                  {t?.roleplays.lastAt ? (
                    <Pill tone={scoreTone(t.roleplays.lastScore)}>{t.roleplays.lastScore == null ? formatDate(t.roleplays.lastAt) : `${Math.round(t.roleplays.lastScore)}`}</Pill>
                  ) : (
                    <Pill tone="muted">—</Pill>
                  )}
                </td>
                <td className="text-muted-foreground px-5 text-xs">{formatDate(r.lastLoginAt)}</td>
                <td className="px-5">
                  <Pill tone={!r.isActive ? "danger" : r.lastLoginAt ? "teal" : "muted"}>
                    {!r.isActive ? "Inactivo" : r.lastLoginAt ? "Activo" : "No inició sesión"}
                  </Pill>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <p className="text-muted-foreground px-5 pt-3 text-[11px]">
        Capacitación, diagnóstico y evaluaciones corresponden a {scopeLabel}; las prácticas demo no cuentan.
      </p>
    </div>
  );
}
