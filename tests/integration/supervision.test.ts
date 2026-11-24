import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { closeDb } from "@/db/client";
import { getTeamMember, listTeam, recentActivity, recentDecisions } from "@/modules/supervision/service";
import { resetDatabase } from "../support/db";
import { createScenario, type Scenario } from "../support/fixtures";

let s: Scenario;
beforeEach(async () => {
  await resetDatabase();
  s = await createScenario();
});
afterAll(closeDb);

describe("supervisión (solo datos reales, aislados por mercado)", () => {
  it("lista solo representantes reales del mercado", async () => {
    const team = await listTeam(s.manager, s.mx.id);
    expect(team.map((r) => r.id)).toEqual([s.rep.userId]);
    expect(team[0]!.markets.map((m) => m.code)).toEqual(["MX"]);
    expect(await listTeam(s.managerCo, s.co.id)).toEqual([]);
  });

  it("un gerente no ve equipos ni representantes de otro mercado", async () => {
    await expect(listTeam(s.managerCo, s.mx.id)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(getTeamMember(s.managerCo, s.rep.userId)).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(getTeamMember(s.manager, s.manager2.userId)).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect((await getTeamMember(s.manager, s.rep.userId)).email).toBe(s.rep.email);
  });

  it("los representantes no acceden a la supervisión", async () => {
    await expect(listTeam(s.rep, s.mx.id)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(recentActivity(s.rep, { productId: s.product.id, marketId: s.mx.id })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(recentDecisions(s.rep, { productId: s.product.id, marketId: s.mx.id })).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("sin actividad real, las listas están vacías (no se sintetizan datos)", async () => {
    expect(await recentActivity(s.manager, { productId: s.product.id, marketId: s.mx.id })).toEqual([]);
    expect(await recentDecisions(s.manager, { productId: s.product.id, marketId: s.mx.id })).toEqual([]);
  });
});
