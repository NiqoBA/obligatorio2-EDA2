import { notFound } from "next/navigation";
import { Page } from "@/components/kit";
import { requireActorOrRedirect } from "@/lib/auth/current";
import { can } from "@/modules/auth/permissions";

/** Administration area (server-side permission check; pages re-check per action). */
export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  const actor = await requireActorOrRedirect();
  if (!can(actor, "users:manage") && !can(actor, "policies:manage")) notFound();
  return <Page>{children}</Page>;
}
