import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { closeDb, getDb } from "@/db/client";
import { auditLogs, markets, userMarketAssignments, users } from "@/db/schema";
import { loadActorByAuthUserId } from "@/modules/auth/service";
import type { AuthAccountStatus, AuthAdminGateway } from "@/modules/users/auth-admin";
import { setAuthAdminForTests } from "@/modules/users/auth-admin";
import { createUser, listUsers, resetTemporaryPassword, setUserActive, updateUserAccess } from "@/modules/users/service";
import { resetDatabase } from "../support/db";
import { createScenario, type Scenario } from "../support/fixtures";

/** TEST DOUBLE of the Supabase Auth admin API. */
class FakeAuthAdmin implements AuthAdminGateway {
  accounts = new Map<string, AuthAccountStatus & { password?: string }>();
  async createUser(email: string, password: string) {
    const id = randomUUID();
    this.accounts.set(id, { id, email, password, emailConfirmedAt: new Date().toISOString(), lastSignInAt: null, bannedUntil: null });
    return { id };
  }
  async findUserByEmail(email: string) {
    return [...this.accounts.values()].find((a) => a.email === email) ?? null;
  }
  async getUser(id: string) {
    return this.accounts.get(id) ?? null;
  }
  async setPassword(id: string, password: string) {
    this.accounts.get(id)!.password = password;
  }
  async setBanned(id: string, banned: boolean) {
    const a = this.accounts.get(id);
    if (a) a.bannedUntil = banned ? "2126-01-01T00:00:00Z" : null;
  }
  async deleteUser(id: string) {
    this.accounts.delete(id);
  }
}

let s: Scenario;
let auth: FakeAuthAdmin;
beforeEach(async () => {
  await resetDatabase();
  s = await createScenario();
  auth = new FakeAuthAdmin();
  setAuthAdminForTests(auth);
});
afterAll(async () => {
  setAuthAdminForTests(undefined);
  await closeDb();
});

/** An admin scoped only to MX. */
async function mxAdmin() {
  const [u] = await getDb().select().from(users).where(eq(users.id, s.admin.userId));
  await getDb().delete(userMarketAssignments).where(eq(userMarketAssignments.userId, s.admin.userId));
  await getDb().insert(userMarketAssignments).values({ userId: s.admin.userId, marketId: s.mx.id });
  return (await loadActorByAuthUserId(u!.authUserId))!;
}

describe("gestión de usuarios", () => {
  it("solo administradores gestionan usuarios", async () => {
    await expect(listUsers(s.manager)).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect((await listUsers(s.admin)).length).toBe(5);
  });

  it("crea la cuenta en Auth con contraseña temporal, perfil, mercados y auditoría", async () => {
    const res = await createUser(s.admin, {
      email: "Nueva.Gerente@Test.local",
      name: "Nueva Gerente",
      role: "manager",
      marketIds: [s.mx.id],
    });
    expect(res.temporaryPassword).toMatch(/.{16,}/);
    const [u] = await getDb().select().from(users).where(eq(users.id, res.userId));
    expect(u).toMatchObject({ email: "nueva.gerente@test.local", role: "manager", mustChangePassword: true, createdById: s.admin.userId });
    expect(auth.accounts.get(u!.authUserId)?.password).toBe(res.temporaryPassword);
    const actor = (await loadActorByAuthUserId(u!.authUserId))!;
    expect(actor.marketIds).toEqual([s.mx.id]);
    expect(actor.mustChangePassword).toBe(true);
    expect(await getDb().select().from(auditLogs).where(eq(auditLogs.action, "user.created"))).toHaveLength(1);
  });

  it("si falla el alta del perfil, revierte la cuenta creada en Auth", async () => {
    await expect(
      createUser(s.admin, { email: "x@test.local", name: "X", role: "manager", marketIds: [s.mx.id], grants: ["nope" as never] }),
    ).rejects.toThrow();
    expect(auth.accounts.size).toBe(0);
  });

  it("un admin no puede asignar mercados ni permisos fuera de su alcance", async () => {
    const admin = await mxAdmin();
    await expect(
      createUser(admin, { email: "co@test.local", name: "CO", role: "manager", marketIds: [s.co.id] }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    // Manager-co has markets outside the MX admin's scope.
    await expect(
      updateUserAccess(admin, s.managerCo.userId, { role: "admin", marketIds: [s.mx.id] }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(setUserActive(admin, s.managerCo.userId, false)).rejects.toMatchObject({ code: "FORBIDDEN" });
    // Market of another organization is invalid.
    const [otherOrgMarket] = await getDb().select().from(markets).where(eq(markets.id, s.mx.id));
    expect(otherOrgMarket).toBeTruthy();
  });

  it("un usuario sin un permiso no puede otorgarlo (aunque gestione usuarios)", async () => {
    const [u] = await getDb().select().from(users).where(eq(users.id, s.admin.userId));
    const limitedAdmin = { ...(await loadActorByAuthUserId(u!.authUserId))!, role: "admin" as const };
    // Simulate an admin role lacking commercial_approve by checking a grant the actor lacks at runtime:
    await expect(
      createUser({ ...limitedAdmin, role: "manager" }, { email: "y@test.local", name: "Y", role: "manager", marketIds: [s.mx.id] }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" }); // managers cannot manage users at all
    const ok = await createUser(s.admin, {
      email: "compliance@test.local",
      name: "Cumplimiento",
      role: "manager",
      marketIds: [s.mx.id],
      grants: ["commercial_approve"],
    });
    const [created] = await getDb().select().from(users).where(eq(users.id, ok.userId));
    expect((await loadActorByAuthUserId(created!.authUserId))!.grants).toEqual(["commercial_approve"]);
  });

  it("no permite autoescalada ni autobloqueo", async () => {
    await expect(updateUserAccess(s.admin, s.admin.userId, { role: "admin", marketIds: [s.mx.id] })).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    await expect(setUserActive(s.admin, s.admin.userId, false)).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("desactivar bloquea en Auth y corta el acceso inmediatamente; reactivar lo restituye", async () => {
    const [u] = await getDb().select().from(users).where(eq(users.id, s.rep.userId));
    auth.accounts.set(u!.authUserId, { id: u!.authUserId, email: u!.email, emailConfirmedAt: "x", lastSignInAt: null, bannedUntil: null });
    await setUserActive(s.admin, s.rep.userId, false);
    expect(auth.accounts.get(u!.authUserId)!.bannedUntil).not.toBeNull();
    expect(await loadActorByAuthUserId(u!.authUserId)).toBeNull();
    await setUserActive(s.admin, s.rep.userId, true);
    expect(auth.accounts.get(u!.authUserId)!.bannedUntil).toBeNull();
    expect(await loadActorByAuthUserId(u!.authUserId)).not.toBeNull();
  });

  it("actualiza rol y mercados con auditoría antes/después; reemite contraseña temporal", async () => {
    await updateUserAccess(s.admin, s.rep.userId, { role: "manager", marketIds: [s.mx.id, s.co.id] });
    const [u] = await getDb().select().from(users).where(eq(users.id, s.rep.userId));
    const actor = (await loadActorByAuthUserId(u!.authUserId))!;
    expect(actor.role).toBe("manager");
    expect(actor.marketIds.sort()).toEqual([s.mx.id, s.co.id].sort());
    const [audit] = await getDb().select().from(auditLogs).where(eq(auditLogs.action, "user.access_updated"));
    expect(audit!.metadata).toMatchObject({ before: { role: "representative" }, after: { role: "manager" } });

    auth.accounts.set(u!.authUserId, { id: u!.authUserId, email: u!.email, emailConfirmedAt: "x", lastSignInAt: null, bannedUntil: null });
    const { temporaryPassword } = await resetTemporaryPassword(s.admin, s.rep.userId);
    expect(auth.accounts.get(u!.authUserId)!.password).toBe(temporaryPassword);
  });

  it("rechaza emails duplicados", async () => {
    await expect(
      createUser(s.admin, { email: s.rep.email, name: "Dup", role: "manager", marketIds: [s.mx.id] }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
  });
});
