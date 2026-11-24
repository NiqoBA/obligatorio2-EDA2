import "server-only";
import { cookies } from "next/headers";

/** Explicit demo-session flag. UI view switch alone does NOT set this. */
export const DEMO_SESSION_COOKIE = "sg_demo_session";

export async function isDemoSessionPreferred(): Promise<boolean> {
  return (await cookies()).get(DEMO_SESSION_COOKIE)?.value === "1";
}
