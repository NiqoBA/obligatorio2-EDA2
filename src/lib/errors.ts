/**
 * Domain errors. Services throw these; the UI layer maps them to messages and
 * HTTP statuses. Messages are in Spanish because they are shown to users.
 */
export type DomainErrorCode =
  | "UNAUTHENTICATED"
  | "FORBIDDEN"
  | "NOT_FOUND"
  | "VALIDATION"
  | "CONFLICT"
  | "INVALID_STATE"
  | "UNSUPPORTED_FORMAT"
  | "AI_UNAVAILABLE"
  | "AI_FAILED"
  | "STORAGE";

export class DomainError extends Error {
  constructor(
    public readonly code: DomainErrorCode,
    message: string,
    public readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "DomainError";
  }
}

export const isDomainError = (e: unknown): e is DomainError => e instanceof DomainError;

export function httpStatusFor(code: DomainErrorCode): number {
  switch (code) {
    case "UNAUTHENTICATED":
      return 401;
    case "FORBIDDEN":
      return 403;
    case "NOT_FOUND":
      return 404;
    case "CONFLICT":
    case "INVALID_STATE":
      return 409;
    case "VALIDATION":
    case "UNSUPPORTED_FORMAT":
      return 422;
    case "AI_UNAVAILABLE":
      return 503;
    default:
      return 500;
  }
}

/** Short, safe message for logs/DB from any thrown value. */
export function errorMessage(e: unknown): string {
  if (e instanceof Error) return e.message.slice(0, 2000);
  return String(e).slice(0, 2000);
}
