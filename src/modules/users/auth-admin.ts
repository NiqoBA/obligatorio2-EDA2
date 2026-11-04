import { getSupabaseAdmin } from "@/lib/supabase/admin";

/** Account state as reported by the identity provider (Supabase Auth). */
export interface AuthAccountStatus {
  id: string;
  email: string | null;
  emailConfirmedAt: string | null;
  lastSignInAt: string | null;
  bannedUntil: string | null;
}

/** Privileged identity operations. Server-only; implemented with the Supabase secret key. */
export interface AuthAdminGateway {
  createUser(email: string, password: string): Promise<{ id: string }>;
  findUserByEmail(email: string): Promise<AuthAccountStatus | null>;
  getUser(id: string): Promise<AuthAccountStatus | null>;
  setPassword(id: string, password: string): Promise<void>;
  /** Banned users cannot sign in or refresh sessions. */
  setBanned(id: string, banned: boolean): Promise<void>;
  deleteUser(id: string): Promise<void>;
}

type SupabaseUser = {
  id: string;
  email?: string;
  email_confirmed_at?: string | null;
  last_sign_in_at?: string | null;
  banned_until?: string | null;
};

const toStatus = (u: SupabaseUser): AuthAccountStatus => ({
  id: u.id,
  email: u.email ?? null,
  emailConfirmedAt: u.email_confirmed_at ?? null,
  lastSignInAt: u.last_sign_in_at ?? null,
  bannedUntil: u.banned_until ?? null,
});

class SupabaseAuthAdmin implements AuthAdminGateway {
  async createUser(email: string, password: string) {
    const { data, error } = await getSupabaseAdmin().auth.admin.createUser({ email, password, email_confirm: true });
    if (error || !data.user) throw new Error(`Supabase Auth: ${error?.message ?? "sin usuario"}`);
    return { id: data.user.id };
  }
  async findUserByEmail(email: string) {
    const target = email.toLowerCase();
    for (let page = 1; page < 100; page++) {
      const { data, error } = await getSupabaseAdmin().auth.admin.listUsers({ page, perPage: 200 });
      if (error) throw new Error(`Supabase Auth: ${error.message}`);
      const found = data.users.find((u) => u.email?.toLowerCase() === target);
      if (found) return toStatus(found as SupabaseUser);
      if (data.users.length < 200) return null;
    }
    return null;
  }
  async getUser(id: string) {
    const { data, error } = await getSupabaseAdmin().auth.admin.getUserById(id);
    if (error || !data.user) return null;
    return toStatus(data.user as SupabaseUser);
  }
  async setPassword(id: string, password: string) {
    const { error } = await getSupabaseAdmin().auth.admin.updateUserById(id, { password });
    if (error) throw new Error(`Supabase Auth: ${error.message}`);
  }
  async setBanned(id: string, banned: boolean) {
    const { error } = await getSupabaseAdmin().auth.admin.updateUserById(id, { ban_duration: banned ? "876000h" : "none" });
    if (error) throw new Error(`Supabase Auth: ${error.message}`);
  }
  async deleteUser(id: string) {
    const { error } = await getSupabaseAdmin().auth.admin.deleteUser(id);
    if (error) throw new Error(`Supabase Auth: ${error.message}`);
  }
}

let gateway: AuthAdminGateway | undefined;
export function getAuthAdmin(): AuthAdminGateway {
  return (gateway ??= new SupabaseAuthAdmin());
}
/** Test-only injection. */
export function setAuthAdminForTests(g: AuthAdminGateway | undefined): void {
  gateway = g;
}
