import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Guard of the industry-agnostic product: the app's code (prompts, rules, heuristics, UI) has no
 * vocabulary of a specific product or field (oncology / HER2DX). Product knowledge comes from each
 * organization's data (its cards, names, acronyms). Comments are ignored.
 */
const DOMAIN = /her2|onc[oó]log|neoadyuv|adyuvan|\bpcr\b|\bihc\b|\bish\b|tumor|erbb2|quimioter|metast[aá]s/i;

/** Sample/demo DATA, not product logic (agreed to stay as is). */
const ALLOWED: Record<string, string> = {
  "src/modules/demo/vacademy.ts": "datos de la demo V.Academy",
  "src/components/roleplay/voice-call-preview.tsx": "vista de QA con una transcripción de ejemplo",
};

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? files(p) : /\.(ts|tsx)$/.test(n) ? [p] : [];
  });
}

const stripComments = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/.*$/gm, "$1");

describe("Código de producto sin vocabulario de un rubro", () => {
  it("prompts, reglas e interfaz no nombran productos ni términos clínicos", () => {
    const roots = ["src/modules", "src/lib", "src/app", "src/components"];
    const offenders = roots
      .flatMap(files)
      .filter((f) => !ALLOWED[f])
      .flatMap((f) =>
        stripComments(readFileSync(f, "utf8"))
          .split("\n")
          .map((line, i) => ({ f, i: i + 1, line }))
          .filter((x) => DOMAIN.test(x.line)),
      )
      .map((x) => `${x.f}:${x.i}: ${x.line.trim().slice(0, 120)}`);
    expect(offenders).toEqual([]);
  });
});
