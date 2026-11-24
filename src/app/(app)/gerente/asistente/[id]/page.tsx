import { AssistantView } from "../view";

export const metadata = { title: "Asistente" };

export default async function AsistenteConversationPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <AssistantView conversationId={id} />;
}
