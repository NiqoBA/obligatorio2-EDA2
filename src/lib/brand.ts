/**
 * Branding of the authenticated UI. Resolved on the server from the account row
 * (`users.ui_brand`) and the organization row (`organizations.logo_url`); never from
 * the email, a URL parameter or browser storage.
 */
export type BrandKey = "southgenetics" | "vacademy" | "organization";

export interface Brand {
  key: BrandKey;
  /** Name shown in the sidebar, mobile header and tab title (alt text of the logo when there is one). */
  name: string;
  /** Second line under the name. */
  tagline: string;
  /** Browser tab title. */
  title: string;
  /** Whether to show the SouthGenetics logo mark (DNA). White-label brands are text only. */
  logo: boolean;
  /** Organization logo: shown whole on a light rounded box, without repeating the name next to it. */
  logoUrl?: string | null;
}

export const BRANDS: Record<"southgenetics" | "vacademy", Brand> = {
  southgenetics: { key: "southgenetics", name: "SouthGenetics", tagline: "Training AI", title: "SouthGenetics Training AI", logo: true },
  vacademy: { key: "vacademy", name: "V.Academy", tagline: "Capacitación comercial", title: "V.Academy", logo: false },
};

type BrandSource = {
  brand?: string | null;
  organization?: { name: string; logoUrl: string | null } | null;
};

/**
 * General rule: an organization with a logo is branded with that logo and its own name.
 * Without a logo, the account's brand applies exactly as before (SouthGenetics by default).
 */
export function brandFor(actor: BrandSource | null | undefined): Brand {
  const org = actor?.organization;
  if (org?.logoUrl) {
    return { key: "organization", name: org.name, tagline: "", title: org.name, logo: false, logoUrl: org.logoUrl };
  }
  return actor?.brand === "vacademy" ? BRANDS.vacademy : BRANDS.southgenetics;
}
