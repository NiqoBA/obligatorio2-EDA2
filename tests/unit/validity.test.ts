import { describe, expect, it } from "vitest";
import { addMonths, computeExpiry, DEFAULT_VALIDITY_POLICIES, isInForce, validityLabel } from "@/modules/cards/validity";

const policy = (t: string) => DEFAULT_VALIDITY_POLICIES.find((p) => p.contentType === t)!;
const from = new Date("2026-01-31T12:00:00Z");

describe("políticas de vigencia", () => {
  it("valores iniciales aprobados por el PM", () => {
    expect(DEFAULT_VALIDITY_POLICIES.map((p) => [p.contentType, p.validityMonths, p.requiresExplicitExpiry])).toEqual([
      ["scientific_evidence", 12, false],
      ["product_information", 6, false],
      ["commercial_message", 6, false],
      ["sop", 12, false],
      ["pricing", null, true],
    ]);
  });

  it("calcula el vencimiento por meses (fin de mes seguro)", () => {
    expect(addMonths(from, 1).toISOString()).toBe("2026-02-28T12:00:00.000Z");
    expect(computeExpiry(policy("scientific_evidence"), from).toISOString()).toBe("2027-01-31T12:00:00.000Z");
    expect(computeExpiry(policy("commercial_message"), from).toISOString()).toBe("2026-07-31T12:00:00.000Z");
  });

  it("precios exigen fecha explícita futura", () => {
    expect(() => computeExpiry(policy("pricing"), from)).toThrow(/explícita/);
    expect(() => computeExpiry(policy("pricing"), from, new Date("2025-01-01"))).toThrow(/futura/);
    expect(computeExpiry(policy("pricing"), from, new Date("2026-03-01")).toISOString()).toBe("2026-03-01T00:00:00.000Z");
  });

  it("una fecha explícita puede acortar pero no extender la política", () => {
    expect(computeExpiry(policy("sop"), from, new Date("2026-06-01")).toISOString()).toBe("2026-06-01T00:00:00.000Z");
    expect(() => computeExpiry(policy("sop"), from, new Date("2028-01-01"))).toThrow(/superar/);
  });

  it("vigencia: aprobada, no vencida y no invalidada", () => {
    const now = new Date("2026-06-01T00:00:00Z");
    const base = { status: "approved", expiresAt: new Date("2026-12-01"), invalidatedAt: null };
    expect(isInForce(base, now)).toBe(true);
    expect(isInForce({ ...base, expiresAt: new Date("2026-05-31") }, now)).toBe(false);
    expect(isInForce({ ...base, invalidatedAt: new Date() }, now)).toBe(false);
    expect(isInForce({ ...base, status: "pending_review" }, now)).toBe(false);
    expect(validityLabel({ ...base, expiresAt: new Date("2026-06-10") }, now)).toBe("expiring_soon");
    expect(validityLabel({ ...base, expiresAt: new Date("2026-05-01") }, now)).toBe("expired");
  });
});
