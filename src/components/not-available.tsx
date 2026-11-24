import Link from "next/link";
import type { ReactNode } from "react";
import { Empty } from "@/components/kit";
import type { ContentAvailability } from "@/modules/catalog/availability";
import { missingContent } from "@/modules/catalog/availability";

/**
 * Representative view of a product × market whose content is not published yet: says what is
 * missing (catalog names, real availability) and links to what already exists.
 */
export function NotAvailableYet({
  icon,
  title,
  productName,
  marketName,
  availability,
}: {
  icon: ReactNode;
  title: string;
  productName: string;
  marketName: string;
  availability: ContentAvailability;
}) {
  const missing = missingContent(availability);
  const ready = [
    availability.program && { href: "/capacitacion", label: "Capacitación" },
    availability.diagnostic && { href: "/diagnostico", label: "Diagnóstico" },
    availability.cards > 0 && { href: "/coach", label: "Coach" },
    availability.scenarios > 0 && { href: "/roleplays", label: "Roleplays" },
  ].filter((x): x is { href: string; label: string } => !!x);
  return (
    <div data-not-available>
      <Empty
        icon={icon}
        title={title}
        desc={
          <>
            {missing.length > 0 ? (
              <>
                {productName} en {marketName} todavía no tiene {joinEs(missing)}. Tu gerente lo está preparando: cuando se publique, lo vas a ver acá.
              </>
            ) : (
              <>El contenido de {productName} en {marketName} ya está publicado.</>
            )}
          </>
        }
        action={
          ready.length > 0 ? (
            <span className="text-sm">
              Ya disponible:{" "}
              {ready.map((r, i) => (
                <span key={r.href}>
                  {i > 0 && " · "}
                  <Link href={r.href} className="text-teal font-semibold">
                    {r.label}
                  </Link>
                </span>
              ))}
            </span>
          ) : undefined
        }
      />
    </div>
  );
}

function joinEs(items: string[]) {
  return items.length <= 1 ? (items[0] ?? "") : `${items.slice(0, -1).join(", ")} ni ${items.at(-1)}`;
}
