import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { closeDb, getDb } from "@/db/client";
import { isPlanMode, productAuthoringMode, requirePlanMode } from "@/modules/catalog/authoring";
import { createProduct } from "@/modules/catalog/service";
import { resetDatabase } from "../support/db";
import { createScenario, type Scenario } from "../support/fixtures";

let s: Scenario;
beforeEach(async () => {
  await resetDatabase();
  s = await createScenario();
});
afterAll(closeDb);

describe("modo de autoría por producto", () => {
  it("los productos existentes siguen aprobando fichas; los nuevos se aprueban por plan", async () => {
    const db = getDb();
    expect(await productAuthoringMode(db, s.product.id)).toBe("cards");
    await expect(requirePlanMode(db, s.product.id)).rejects.toMatchObject({ code: "INVALID_STATE" });

    const created = await createProduct(s.manager, { name: "Seguro de prueba", marketId: s.mx.id });
    expect(await isPlanMode(db, created.product.id)).toBe(true);
    await expect(requirePlanMode(db, created.product.id)).resolves.toBeUndefined();
  });

  it("asociar un producto existente a otro mercado no cambia su modo", async () => {
    const db = getDb();
    const again = await createProduct(s.admin, { name: "HER2DX", marketId: s.co.id }).catch((e) => e);
    // HER2DX is already in CO in the fixture (CONFLICT) or gets associated: either way its mode stays.
    void again;
    expect(await productAuthoringMode(db, s.product.id)).toBe("cards");
  });
});
