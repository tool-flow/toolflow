const EMAIL_PATTERN = /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi;
const PHONE_PATTERN = /\b(?:\+?\d{1,2}[\s.-]?)?(?:\(?\d{3}\)?[\s.-]?)\d{3}[\s.-]?\d{4}\b/g;
const CREDIT_CARD_PATTERN = /\b(?:\d[ -]*?){13,19}\b/g;

function redactString(value: string): string {
  return value
    .replace(EMAIL_PATTERN, "[REDACTED:EMAIL]")
    .replace(PHONE_PATTERN, "[REDACTED:PHONE]")
    .replace(CREDIT_CARD_PATTERN, "[REDACTED:CREDIT_CARD]");
}

function deepRedact(value: unknown): unknown {
  if (typeof value === "string") {
    return redactString(value);
  }

  if (Array.isArray(value)) {
    return value.map((item) => deepRedact(item));
  }

  if (value && typeof value === "object") {
    const output: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      output[key] = deepRedact(entry);
    }
    return output;
  }

  return value;
}

export class PiiRedactor {
  redact(params: Record<string, unknown>): Record<string, unknown> {
    return deepRedact(params) as Record<string, unknown>;
  }
}
