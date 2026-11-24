/**
 * V.Academy commercial demo — one isolated organization, ONE demo account, sample content.
 *
 *   pnpm demo:vacademy --email=<correo>            organization + account + sample content (no AI)
 *   pnpm demo:vacademy --email=<correo> --index    also indexes the sample cards (OpenAI embeddings,
 *                                                  a few cents at most; only with explicit authorization)
 *
 * The Auth user is created with the app's admin gateway (Supabase Admin API), never by writing
 * auth.users. Its temporary password is NOT printed: it is written to a private local file
 * (mode 600) and must be changed at the first login.
 */
import { config } from "dotenv";
config({ path: ".env.local" });
config();

import { chmodSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { closeDb } from "@/db/client";
import { loadActorByAuthUserId } from "@/modules/auth/service";
import { requeueMissingIndexes } from "@/modules/cards/service";
import { ensureDemoAccount, ensureDemoContent, ensureDemoTeam } from "@/modules/demo/vacademy";
import { drainJobs } from "@/modules/processing/runner";

const arg = (name: string) => process.argv.find((a) => a.startsWith(`--${name}=`))?.split("=").slice(1).join("=");

async function main() {
  const email = arg("email");
  if (!email) throw new Error("Falta --email=<correo de la cuenta de demo>");
  const account = await ensureDemoAccount(email);
  if (account.temporaryPassword) {
    const file = join(homedir(), "vacademy-demo-acceso.txt");
    writeFileSync(
      file,
      [
        "V.Academy · acceso de demo (borrá este archivo después de cambiar la contraseña)",
        `Correo: ${email.trim().toLowerCase()}`,
        `Contraseña temporal: ${account.temporaryPassword}`,
        "Al ingresar, la app pide cambiarla (mínimo 12 caracteres).",
        "",
      ].join("\n"),
      { mode: 0o600 },
    );
    chmodSync(file, 0o600);
    console.log(`· Cuenta creada. Contraseña temporal guardada en ${file} (solo lectura para tu usuario).`);
  } else {
    console.log("· La cuenta ya existía: no se cambió su contraseña.");
  }
  const content = await ensureDemoContent(account.userId);
  await ensureDemoTeam();
  console.log(`· Organización de demo ${content.orgId}: ${content.cardIds.length} fichas, programa, diagnóstico, 2 escenarios, 1 mensaje aprobado.`);

  if (process.argv.includes("--index")) {
    const actor = (await loadActorByAuthUserId(account.authUserId))!;
    const { queued } = await requeueMissingIndexes(actor, content.marketId);
    let processed = 0;
    for (let i = 0; i < 20 && processed < queued; i++) processed += await drainJobs({ maxJobs: 10 });
    console.log(`· Indexación: ${queued} ficha(s) en cola, ${processed} trabajo(s) procesado(s).`);
  }
}

main()
  .catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exitCode = 1;
  })
  .finally(() => closeDb());
