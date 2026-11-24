/**
 * Loads an organization's logo (no admin screen yet).
 *
 *   pnpm org:logo --org=<slug> --file=<ruta a PNG/JPEG/WebP, máx. 1 MB>
 *
 * Uploads it to the public `org-logos` bucket (created if missing; the documents bucket is not
 * touched) and stores its public URL in organizations.logo_url, with an audit record.
 */
import { config } from "dotenv";
config({ path: ".env.local" });
config();

import { readFileSync } from "node:fs";
import { closeDb } from "@/db/client";
import { setOrganizationLogo } from "@/modules/organizations/logo";

const arg = (name: string) =>
  process.argv
    .find((a) => a.startsWith(`--${name}=`))
    ?.split("=")
    .slice(1)
    .join("=");

async function main() {
  const slug = arg("org");
  const file = arg("file");
  if (!slug || !file) throw new Error("Uso: pnpm org:logo --org=<slug> --file=<ruta>");
  const result = await setOrganizationLogo(slug, new Uint8Array(readFileSync(file)), { source: "script:set-org-logo" });
  console.log(`· Logo cargado para ${slug} (${result.organizationId}): ${result.key}`);
  console.log(`· URL pública: ${result.url}`);
}

main()
  .catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exitCode = 1;
  })
  .finally(() => closeDb());
