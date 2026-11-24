import { AudienceOptionsProvider } from "@/components/audience-picker";
import { audienceOptions } from "@/modules/catalog/audience";
import { notFound } from "next/navigation";
import { AssistantClient } from "@/components/assistant/assistant-client";
import { Page, PageHeader } from "@/components/kit";
import { requireActorOrRedirect } from "@/lib/auth/current";
import { getEnv } from "@/lib/env";
import { DomainError } from "@/lib/errors";
import { alignRecordScope, getPageScope } from "@/lib/scope";
import { can } from "@/modules/auth/permissions";
import { canUseAssistant, getConversation, listConversations, resolveAssistantTask } from "@/modules/assistant/service";

/**
 * Shared server view for a new (id = null) or existing conversation. A new one may open a task
 * (`?tarea=` from Escenarios / Conocimiento, via /gerente/asistente/tarea): its context is
 * resolved and validated here; opening it creates nothing.
 */
export async function AssistantView({
  conversationId,
  taskParams = {},
}: {
  conversationId: string | null;
  taskParams?: { tarea?: string; lote?: string; mercado?: string };
}) {
  const actor = await requireActorOrRedirect();
  if (!canUseAssistant(actor)) {
    return (
      <Page>
        <PageHeader title="Asistente" desc="No tenés permiso para crear escenarios ni importar documentos." />
      </Page>
    );
  }
  const scope = await getPageScope(actor);
  const env = getEnv();
  const limits = {
    maxFileMb: env.IMPORT_BATCH_MAX_FILE_MB,
    maxZipMb: env.IMPORT_BATCH_MAX_ZIP_MB,
    proxyMb: env.IMPORT_BATCH_PROXY_MB,
    chunkMb: env.IMPORT_BATCH_CHUNK_MB,
  };
  if (!scope) {
    // No product yet: the only task available is adding the first one (it creates its own scope).
    const task = !conversationId && can(actor, "catalog:manage") ? await resolveAssistantTask(actor, null, { ...taskParams, tarea: "producto" }) : null;
    if (!task) {
      return (
        <Page>
          <PageHeader title="Asistente" desc="No tenés productos ni mercados asignados." />
        </Page>
      );
    }
    return (
      <div className="mx-auto w-full max-w-6xl px-3 pt-3 sm:px-5">
        <AssistantClient
          key="new:producto"
          conversationId={null}
          title={null}
          messages={[]}
          artifacts={[]}
          conversations={[]}
          scope={{ productName: "Sin producto", marketName: "", marketCode: "" }}
          permissions={{ scenario: false, import: false, product: true }}
          task={task}
          limits={limits}
        />
      </div>
    );
  }
  // An existing conversation belongs to its product × market: open it in that context.
  const [conversations, detail, task] = await Promise.all([
    listConversations(actor),
    conversationId
      ? getConversation(actor, conversationId).catch((e) => {
          if (e instanceof DomainError && (e.code === "NOT_FOUND" || e.code === "FORBIDDEN")) return null;
          throw e;
        })
      : Promise.resolve(null),
    conversationId ? Promise.resolve(null) : resolveAssistantTask(actor, scope.current, taskParams),
  ]);
  if (conversationId && !detail) notFound();
  if (detail) await alignRecordScope(actor, { productId: detail.conversation.productId, marketId: detail.conversation.marketId });
  const shown = detail?.scope ?? scope.current;
  const audience = await audienceOptions(actor, shown.productId);

  return (
    <div className="mx-auto w-full max-w-6xl px-3 pt-3 sm:px-5">
      <AudienceOptionsProvider value={{ ...audience, currentMarketId: shown.marketId }}>
      <AssistantClient
        key={conversationId ?? `new:${task?.kind ?? ""}:${taskParams.lote ?? ""}`}
        conversationId={detail?.conversation.id ?? null}
        title={detail?.conversation.title ?? null}
        messages={detail?.messages ?? []}
        artifacts={detail?.artifacts ?? []}
        conversations={conversations.map((c) => ({ id: c.id, title: c.title, updatedAt: c.updatedAt.toISOString() }))}
        scope={{ productName: shown.productName, marketName: shown.marketName, marketCode: shown.marketCode }}
        permissions={{ scenario: can(actor, "roleplay:manage"), import: can(actor, "documents:upload"), product: can(actor, "catalog:manage") }}
        task={task}
        limits={limits}
      />
      </AudienceOptionsProvider>
    </div>
  );
}
