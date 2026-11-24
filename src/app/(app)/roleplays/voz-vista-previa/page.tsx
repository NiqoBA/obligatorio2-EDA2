import { notFound } from "next/navigation";
import { Page, PageHeader } from "@/components/kit";
import { VoiceCallPreview } from "@/components/roleplay/voice-call-preview";
import { requireActorOrRedirect } from "@/lib/auth/current";
import { getEnv } from "@/lib/env";
import { can } from "@/modules/auth/permissions";

/**
 * QA-only preview of the voice screen with SIMULATED call events (doubles): used for design review
 * and screenshots without opening a real call. Never available in production.
 */
export default async function VoicePreviewPage({ searchParams }: { searchParams: Promise<{ estado?: string; ancho?: string }> }) {
  if (getEnv().APP_ENV === "production") notFound();
  const actor = await requireActorOrRedirect();
  if (!can(actor, "roleplay:manage")) notFound();
  const { estado, ancho } = await searchParams;
  return (
    <Page>
      <PageHeader eyebrow="Vista previa · datos simulados" title="Dra. Ana Ríos (sintético)" desc="Pantalla de Roleplay por voz con eventos simulados (sin llamada real)." />
      <VoiceCallPreview estado={estado ?? "habla"} ancho={ancho ? Math.min(800, Math.max(320, Number(ancho) || 390)) : undefined} />
    </Page>
  );
}
