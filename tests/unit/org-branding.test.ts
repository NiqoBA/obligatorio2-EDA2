import { type ComponentProps, createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ usePathname: () => "/" }));

import { AppShell } from "@/components/shell";
import { BRANDS, brandFor } from "@/lib/brand";

const LOGO = "https://example.supabase.co/storage/v1/object/public/org-logos/org-1/logo-abc.png";

function renderShell(actor: Parameters<typeof brandFor>[0]) {
  const b = brandFor(actor);
  return renderToStaticMarkup(
    createElement(
      AppShell,
      {
        brand: {
          key: b.key,
          name: b.name,
          tagline: b.tagline,
          logo: b.logo,
          logoUrl: b.logoUrl ?? null,
        },
        sections: [{ items: [{ href: "/", label: "Inicio", icon: "home" }] }],
        user: { name: "Persona", roleLabel: "Administrador", scopeLabel: null },
        logoutAction: async () => {},
      } as ComponentProps<typeof AppShell>,
      createElement("p", null, "contenido"),
    ),
  );
}

describe("brandFor", () => {
  it("sin logo de organización: la marca de la cuenta, igual que antes", () => {
    expect(brandFor(null)).toEqual(BRANDS.southgenetics);
    expect(
      brandFor({
        brand: null,
        organization: { name: "SouthGenetics", logoUrl: null },
      }),
    ).toEqual(BRANDS.southgenetics);
    expect(
      brandFor({
        brand: "vacademy",
        organization: { name: "V.Academy", logoUrl: null },
      }),
    ).toEqual(BRANDS.vacademy);
  });

  it("con logo de organización: nombre de la organización en la pestaña y logo", () => {
    const b = brandFor({
      brand: null,
      organization: { name: "Urban Global Travel", logoUrl: LOGO },
    });
    expect(b).toMatchObject({
      key: "organization",
      name: "Urban Global Travel",
      title: "Urban Global Travel",
      logo: false,
      logoUrl: LOGO,
    });
  });
});

describe("Sidebar y encabezado móvil", () => {
  it("con logo: lo muestra completo sobre un recuadro claro, con el nombre solo como texto alternativo", () => {
    const html = renderShell({
      brand: null,
      organization: { name: "Urban Global Travel", logoUrl: LOGO },
    });
    // Sidebar (desktop) + mobile header: two logo images, both on a light box, alt = organization name.
    const imgs = html.match(/<img [^>]*>/g) ?? [];
    expect(imgs).toHaveLength(2);
    for (const img of imgs) {
      expect(img).toContain(`src="${LOGO}"`);
      expect(img).toContain('alt="Urban Global Travel"');
    }
    expect(html.match(/<div class="[^"]*bg-white[^"]*"><img /g)).toHaveLength(2);
    expect(html).toContain('data-brand="organization"');
    expect(html).toContain('data-brand-mobile="organization"');
    // The name is not repeated as text next to the logo, and nothing of SouthGenetics remains.
    expect(html).not.toContain(">Urban Global Travel<");
    expect(html).not.toContain("data-brand-name");
    expect(html).not.toContain("SouthGenetics");
    expect(html).not.toContain("Training AI");
    expect(html).not.toContain("lucide-dna");
  });

  it("sin logo (SouthGenetics): igual que hoy, ADN + nombre + tagline, sin imágenes", () => {
    const html = renderShell({
      brand: null,
      organization: { name: "SouthGenetics", logoUrl: null },
    });
    expect(html).not.toContain("<img");
    expect(html).not.toContain("data-brand-logo");
    expect(html).toContain('data-brand="southgenetics"');
    expect(html).toContain("SouthGenetics");
    expect(html).toContain("Training AI");
    expect(html.match(/lucide-dna/g)).toHaveLength(2); // sidebar + mobile header
    // Same markup as without any organization data (the pre-logo actor shape).
    expect(html).toBe(renderShell({ brand: null }));
  });

  it("sin logo (V.Academy): sigue siendo solo texto", () => {
    const html = renderShell({
      brand: "vacademy",
      organization: { name: "V.Academy", logoUrl: null },
    });
    expect(html).not.toContain("<img");
    expect(html).not.toContain("lucide-dna");
    expect(html).toContain('data-brand="vacademy"');
    expect(html).toBe(renderShell({ brand: "vacademy" }));
  });
});
