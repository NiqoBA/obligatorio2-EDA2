import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { getEnv } from "@/lib/env";

let admin: SupabaseClient | undefined;

/**
 * Privileged Supabase client (secret key). SERVER ONLY — used for Storage and
 * for provisioning Auth users. Never import from client components.
 */
export function getSupabaseAdmin(): SupabaseClient {
  if (admin) return admin;
  const env = getEnv();
  if (!env.NEXT_PUBLIC_SUPABASE_URL || !env.SUPABASE_SECRET_KEY) {
    throw new Error("Faltan NEXT_PUBLIC_SUPABASE_URL o SUPABASE_SECRET_KEY para el cliente administrativo de Supabase");
  }
  admin = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SECRET_KEY, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
  return admin;
}
