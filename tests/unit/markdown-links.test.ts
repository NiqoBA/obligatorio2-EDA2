import { isValidElement, type ReactElement } from "react";
import { describe, expect, it } from "vitest";
import { inline } from "@/components/learning/markdown";

const links = (text: string) =>
  inline(text)
    .filter((n): n is ReactElement<{ href: string; children: string }> => isValidElement(n) && n.type === "a")
    .map((a) => [a.props.children, a.props.href]);

describe("Markdown del chat: enlaces", () => {
  it("solo enlaza pantallas del gerente; cualquier otro destino queda como texto", () => {
    expect(links("[Cargar material](/gerente/asistente/tarea?tipo=material&producto=a-1&mercado=b-2) · [Abrir](/gerente/conocimiento)")).toEqual([
      ["Cargar material", "/gerente/asistente/tarea?tipo=material&producto=a-1&mercado=b-2"],
      ["Abrir", "/gerente/conocimiento"],
    ]);
    expect(links("[x](https://evil.example) [y](javascript:alert(1)) [z](//evil.example)")).toEqual([]);
    expect(inline("[x](https://evil.example)").join("")).toBe("[x](https://evil.example)");
  });
});
