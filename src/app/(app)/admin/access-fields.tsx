import { Label } from "@/components/ui/label";
import { PERMISSION_LABEL, ROLE_LABEL } from "@/lib/labels";

const selectClass = "border-input h-8 w-full rounded-lg border bg-transparent px-2.5 text-sm";

/** Role, market and grant inputs, limited to what the acting admin may assign. */
export function AccessFields({
  roles,
  markets,
  grantable,
  defaults,
}: {
  roles: readonly string[];
  markets: { id: string; name: string; code: string }[];
  grantable: string[];
  defaults?: { role: string; marketIds: string[]; grants: string[] };
}) {
  return (
    <>
      <div className="space-y-1.5">
        <Label htmlFor="role">Rol</Label>
        <select id="role" name="role" required defaultValue={defaults?.role ?? ""} className={selectClass}>
          <option value="" disabled>
            Selecciona…
          </option>
          {roles.map((r) => (
            <option key={r} value={r}>
              {ROLE_LABEL[r as keyof typeof ROLE_LABEL] ?? r}
            </option>
          ))}
        </select>
      </div>
      <fieldset className="space-y-1">
        <legend className="text-sm font-medium">Mercados</legend>
        {markets.map((m) => (
          <label key={m.id} className="flex items-center gap-2 text-sm">
            <input type="checkbox" name="marketIds" value={m.id} defaultChecked={defaults?.marketIds.includes(m.id)} />
            {m.name} ({m.code})
          </label>
        ))}
        <p className="text-muted-foreground text-xs">Solo puedes asignar mercados dentro de tu propio alcance.</p>
      </fieldset>
      {grantable.length > 0 && (
        <fieldset className="space-y-1">
          <legend className="text-sm font-medium">Permisos adicionales</legend>
          {grantable.map((g) => (
            <label key={g} className="flex items-center gap-2 text-sm">
              <input type="checkbox" name="grants" value={g} defaultChecked={defaults?.grants.includes(g)} />
              {PERMISSION_LABEL[g] ?? g}
            </label>
          ))}
          <p className="text-muted-foreground text-xs">Los administradores ya tienen la autorización comercial por su rol.</p>
        </fieldset>
      )}
    </>
  );
}
