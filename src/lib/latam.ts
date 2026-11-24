/**
 * Latin American countries a product can be made available in (ISO 3166-1 alpha-2 + field locale).
 * Brazil in Portuguese; the rest in Spanish. Shared by server and client code.
 */
export const LATAM_COUNTRIES = [
  { code: "AR", name: "Argentina", locale: "es-AR" },
  { code: "BO", name: "Bolivia", locale: "es-BO" },
  { code: "BR", name: "Brasil", locale: "pt-BR" },
  { code: "CL", name: "Chile", locale: "es-CL" },
  { code: "CO", name: "Colombia", locale: "es-CO" },
  { code: "CR", name: "Costa Rica", locale: "es-CR" },
  { code: "CU", name: "Cuba", locale: "es-CU" },
  { code: "EC", name: "Ecuador", locale: "es-EC" },
  { code: "SV", name: "El Salvador", locale: "es-SV" },
  { code: "GT", name: "Guatemala", locale: "es-GT" },
  { code: "HN", name: "Honduras", locale: "es-HN" },
  { code: "MX", name: "México", locale: "es-MX" },
  { code: "NI", name: "Nicaragua", locale: "es-NI" },
  { code: "PA", name: "Panamá", locale: "es-PA" },
  { code: "PY", name: "Paraguay", locale: "es-PY" },
  { code: "PE", name: "Perú", locale: "es-PE" },
  { code: "PR", name: "Puerto Rico", locale: "es-PR" },
  { code: "DO", name: "República Dominicana", locale: "es-DO" },
  { code: "UY", name: "Uruguay", locale: "es-UY" },
  { code: "VE", name: "Venezuela", locale: "es-VE" },
] as const;
export type LatamCode = (typeof LATAM_COUNTRIES)[number]["code"];
export const LATAM_CODES = LATAM_COUNTRIES.map((c) => c.code) as LatamCode[];
export const latamCountry = (code: string) => LATAM_COUNTRIES.find((c) => c.code === code);
/** Language part of a locale («es-UY» → «es»). */
export const languageOf = (locale: string) => locale.split("-")[0]!.toLowerCase();

const LANGUAGE_NAME: Record<string, string> = { es: "español", pt: "portugués", en: "inglés" };

/**
 * Language variant AI prompts speak in, from a market locale: «es-MX» → «español de México»,
 * «pt-BR» → «portugués de Brasil». Unknown region → just the language; unknown locale → «español».
 */
export function spokenLanguage(locale: string | null | undefined): string {
  const [lang, region] = (locale ?? "").split("-");
  const name = LANGUAGE_NAME[(lang ?? "").toLowerCase()] ?? "español";
  if (!region) return name;
  const code = region.toUpperCase();
  let country: string | undefined = latamCountry(code)?.name;
  if (!country) {
    try {
      country = new Intl.DisplayNames(["es"], { type: "region" }).of(code);
    } catch {
      country = undefined;
    }
  }
  return country && country !== code ? `${name} de ${country}` : name;
}

/** Replaces the {{IDIOMA}} placeholder of a prompt with the market's language variant. */
export function withLanguage(prompt: string, locale: string | null | undefined): string {
  return prompt.replaceAll("{{IDIOMA}}", spokenLanguage(locale));
}
