import { notFound } from "next/navigation";
import { MessageCircleQuestion } from "lucide-react";
import { CoachScreen } from "@/components/coach/coach-screen";
import { Empty, Page } from "@/components/kit";
import { requireActorOrRedirect } from "@/lib/auth/current";
import { isDomainError } from "@/lib/errors";
import { getPageScope, alignRecordScope } from "@/lib/scope";
import { getConsultChat, listConsultChats } from "@/modules/learning/coach-consult";

type SP = Promise<{ chat?: string }>;

/**
 * «Coach»: opens straight into a chat (no presentation, phase or objective to choose). `?chat=`
 * reopens one of the user's own conversations; anyone else's — or one of a product × market the
 * user can no longer access — does not exist (404).
 */
export default async function CoachPage({ searchParams }: { searchParams: SP }) {
  const actor = await requireActorOrRedirect();
  const scope = await getPageScope(actor);
  if (!scope) {
    return (
      <Page>
        <Empty icon={<MessageCircleQuestion className="size-5" />} title="Sin producto asignado" desc="Para consultar al Coach necesitás un producto y mercado asignados. Pedíselo a tu gerente." />
      </Page>
    );
  }
  const sp = await searchParams;
  const [chats, chat] = await Promise.all([
    listConsultChats(actor, scope.current),
    sp.chat
      ? getConsultChat(actor, sp.chat).catch((e) => {
          if (isDomainError(e) && (e.code === "NOT_FOUND" || e.code === "FORBIDDEN")) return null;
          throw e;
        })
      : null,
  ]);
  if (sp.chat && !chat) notFound();
  // A chat keeps the product × market it was started in: open it in that context.
  if (chat) await alignRecordScope(actor, chat.scope);

  const current = { productName: scope.current.productName, marketName: scope.current.marketName };
  return (
    <CoachScreen
      key={chat?.id ?? "nuevo"}
      chats={chats}
      chat={chat}
      scopeLabel={chat ? `${chat.scope.productName} · ${chat.scope.marketName}` : `${current.productName} · ${current.marketName}`}
    />
  );
}
