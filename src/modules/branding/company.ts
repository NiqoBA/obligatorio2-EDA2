import "server-only";
import { eq } from "drizzle-orm";
import { getDb } from "@/db/client";
import { markets, organizations } from "@/db/schema";
import { withLanguage } from "@/lib/latam";

/** Name the AI prompts were written with; replaced by the organization's own name elsewhere. */
export const DEFAULT_COMPANY = "SouthGenetics";

const TTL_MS = 5 * 60_000;
const cache = new Map<string, { at: number; name: string }>();

/** Company name of an organization (its catalog name), cached a few minutes. */
export async function companyName(organizationId: string): Promise<string> {
  const hit = cache.get(organizationId);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.name;
  const [row] = await getDb().select({ name: organizations.name }).from(organizations).where(eq(organizations.id, organizationId)).limit(1);
  const name = row?.name?.trim() || DEFAULT_COMPANY;
  cache.set(organizationId, { at: Date.now(), name });
  return name;
}

/** The same prompt for another organization: its name instead of SouthGenetics (identical for SouthGenetics). */
export function withCompany(prompt: string, company: string): string {
  return company === DEFAULT_COMPANY ? prompt : prompt.replaceAll(DEFAULT_COMPANY, company);
}

/** Prompt of an organization. */
export async function promptFor(prompt: string, organizationId: string): Promise<string> {
  return withCompany(prompt, await companyName(organizationId));
}

const localeCache = new Map<string, { at: number; locale: string | null }>();

/** Locale of a market (e.g. «es-MX»), cached a few minutes: prompts speak the market's language. */
export async function marketLocale(marketId: string): Promise<string | null> {
  const hit = localeCache.get(marketId);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.locale;
  const [row] = await getDb().select({ locale: markets.locale }).from(markets).where(eq(markets.id, marketId)).limit(1);
  const locale = row?.locale ?? null;
  localeCache.set(marketId, { at: Date.now(), locale });
  return locale;
}

/** Prompt of an organization in a market: company name and {{IDIOMA}} resolved (both cached). */
export async function promptForMarket(prompt: string, organizationId: string, marketId: string | null): Promise<string> {
  const [company, locale] = await Promise.all([companyName(organizationId), marketId ? marketLocale(marketId) : null]);
  return withLanguage(withCompany(prompt, company), locale);
}
