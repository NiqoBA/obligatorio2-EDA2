import { AssistantView } from "./view";

export const metadata = { title: "Asistente" };

type SP = Promise<{ tarea?: string | string[]; lote?: string | string[]; mercado?: string | string[] }>;
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

export default async function AsistentePage({ searchParams }: { searchParams: SP }) {
  const sp = await searchParams;
  return <AssistantView conversationId={null} taskParams={{ tarea: one(sp.tarea), lote: one(sp.lote), mercado: one(sp.mercado) }} />;
}
