import { describe, expect, it } from "vitest";
import { cleanTopicName, findSameTopic, topicKey, topicSlug } from "@/lib/topics";

describe("temas libres: normalización", () => {
  it("ignora mayúsculas, acentos, puntuación y singular/plural", () => {
    expect(topicKey("Políticas de Cambio")).toBe(topicKey("politica de cambios"));
    expect(topicKey("Condiciones")).toBe(topicKey("condición"));
    expect(topicKey("Países")).toBe(topicKey("país"));
    expect(topicKey("Clases")).toBe(topicKey("clase"));
    expect(topicKey("Meses")).toBe(topicKey("mes"));
    expect(topicKey("Proceso de reserva")).toBe(topicKey("PROCESOS DE RESERVA."));
  });

  it("temas distintos siguen siendo distintos", () => {
    expect(topicKey("Coberturas")).not.toBe(topicKey("Cancelaciones"));
    expect(topicKey("Precio")).not.toBe(topicKey("Proceso"));
  });

  it("reutiliza un tema existente por nombre o por slug", () => {
    const existing = [
      { id: "1", slug: "fundamentos", name: "Fundamentos científicos" },
      { id: "2", slug: "politicas-de-cambio", name: "Políticas de cambio" },
    ];
    expect(findSameTopic("Fundamento", existing)?.id).toBe("1");
    expect(findSameTopic("política de cambios", existing)?.id).toBe("2");
    expect(findSameTopic("Coberturas", existing)).toBeUndefined();
    expect(findSameTopic("  ", existing)).toBeUndefined();
  });

  it("nombre y slug de un tema nuevo", () => {
    expect(cleanTopicName("  políticas   de cambio ")).toBe("Políticas de cambio");
    expect(cleanTopicName("")).toBeNull();
    expect(cleanTopicName("—")).toBeNull();
    expect(topicSlug("Políticas de cambio")).toBe("politicas-de-cambio");
    expect(topicSlug("¿?")).toBe("tema");
  });
});
