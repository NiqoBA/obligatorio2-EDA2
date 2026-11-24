import { FlaskConical } from "lucide-react";
import { setDemoSessionAction } from "@/app/(app)/learning-actions";
import { Button } from "@/components/ui/button";

/** Explicit demo toggle — view switch alone never enables this. */
export function DemoBanner({ enabled, nextPath }: { enabled: boolean; nextPath: string }) {
  if (enabled) {
    return (
      <div className="border-warning/30 bg-warning-soft text-warning mb-5 flex flex-wrap items-center justify-between gap-3 rounded-2xl border px-4 py-3 text-sm">
        <div className="flex items-start gap-2">
          <FlaskConical className="mt-0.5 size-4 shrink-0" />
          <div>
            <div className="font-semibold">Sesión demostrativa activa</div>
            <p className="text-warning/80 text-xs">
              Resultados aislados: no afectan métricas oficiales, dominio de representantes ni informes.
            </p>
          </div>
        </div>
        <form action={setDemoSessionAction}>
          <input type="hidden" name="enable" value="false" />
          <input type="hidden" name="next" value={nextPath} />
          <Button type="submit" variant="outline" size="sm">
            Salir de demo
          </Button>
        </form>
      </div>
    );
  }
  return (
    <form action={setDemoSessionAction} className="text-muted-foreground mb-5 flex justify-end text-xs">
      <input type="hidden" name="enable" value="true" />
      <input type="hidden" name="next" value={nextPath} />
      <button type="submit" className="hover:text-foreground underline-offset-2 hover:underline">
        Iniciar sesión demostrativa
      </button>
    </form>
  );
}
