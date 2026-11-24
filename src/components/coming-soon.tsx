import type { LucideIcon } from "lucide-react";
import { Construction } from "lucide-react";
import { Page, PageHeader, Panel } from "@/components/kit";

/** Placeholder for modules without a working backend yet. No dummy data. */
export function ComingSoon({
  eyebrow,
  title,
  desc,
  module,
  icon: Icon = Construction,
}: {
  eyebrow: string;
  title: string;
  desc: string;
  module: string;
  icon?: LucideIcon;
}) {
  return (
    <Page className="max-w-2xl">
      <PageHeader eyebrow={eyebrow} title={title} desc={desc} />
      <Panel className="flex flex-col items-center py-12 text-center">
        <div className="bg-teal-soft text-teal mb-4 grid size-14 place-items-center rounded-full">
          <Icon className="size-7" />
        </div>
        <div className="font-display text-lg font-semibold">Módulo en desarrollo</div>
        <p className="text-muted-foreground mt-2 max-w-md text-sm">
          <strong>{module}</strong> aún no está disponible. Esta pantalla no muestra datos de prueba ni simula resultados.
          Se habilitará cuando el motor correspondiente esté implementado y validado.
        </p>
      </Panel>
    </Page>
  );
}
