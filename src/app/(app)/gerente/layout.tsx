import { notFound } from "next/navigation";
import { requireActorOrRedirect } from "@/lib/auth/current";
import { isSupervisor } from "@/lib/navigation";

/** Supervision area: managers and admins only (server-side check). */
export default async function ManagerLayout({ children }: { children: React.ReactNode }) {
  const actor = await requireActorOrRedirect();
  if (!isSupervisor(actor)) notFound();
  return children;
}
