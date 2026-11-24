/**
 * Best-effort detection of likely patient identifiers BEFORE sending text to an LLM.
 * Does NOT claim complete coverage — documents limits; rejects clearly matching patterns.
 */

import { DomainError } from "@/lib/errors";

export interface PiiFinding {
  kind: string;
  sample: string;
}

const PATTERNS: { kind: string; re: RegExp }[] = [
  { kind: "email", re: /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/i },
  { kind: "phone_mx", re: /\b(?:\+?52[\s-]?)?(?:\d{2,3}[\s-]?){3,4}\d{2,4}\b/ },
  { kind: "curp", re: /\b[A-Z]{4}\d{6}[HM][A-Z]{5}[A-Z0-9]\d\b/i },
  { kind: "rfc", re: /\b[A-ZÑ&]{3,4}\d{6}[A-Z0-9]{3}\b/i },
  { kind: "ssn_like", re: /\b\d{3}-\d{2}-\d{4}\b/ },
  { kind: "medical_record", re: /\b(?:expediente|historia\s*cl[ií]nica|MRN|NHC)[\s:#-]*[A-Z0-9-]{4,}\b/i },
  { kind: "named_patient", re: /\b(?:paciente|patient)\s+[A-ZÁÉÍÓÚÑ][a-záéíóúñ]+(?:\s+[A-ZÁÉÍÓÚÑ][a-záéíóúñ]+){1,3}\b/ },
];

export function detectPatientIdentifiers(text: string): PiiFinding[] {
  const findings: PiiFinding[] = [];
  for (const { kind, re } of PATTERNS) {
    const m = text.match(re);
    if (m) findings.push({ kind, sample: m[0]!.slice(0, 24) });
  }
  return findings;
}

export function assertSafeForLlm(text: string): void {
  const hits = detectPatientIdentifiers(text);
  if (hits.length) {
    throw new DomainError(
      "VALIDATION",
      "El mensaje parece incluir datos personales identificables u otra información sensible. Usá casos ficticios sin datos personales.",
      { findings: hits.map((h) => h.kind) },
    );
  }
}
