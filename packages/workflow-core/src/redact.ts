import type { JsonValue } from './schema';
import { sensitiveName } from './prepare';

const marker = '[REDACTED]';

/** Diagnostic copies only: the interpreter always retains the original values. */
export class Redactor {
  private readonly secrets = new Set<string>();

  remember = (value: string) => {
    if (value !== '') {
      this.secrets.add(value);
      this.secrets.add(encodeURIComponent(value));
    }
  };

  discover(value: JsonValue) {
    if (value === null || typeof value !== 'object') return;
    if (Array.isArray(value)) {
      value.forEach((child) => this.discover(child));
      return;
    }
    if (
      typeof value.name === 'string' &&
      sensitiveName.test(value.name) &&
      typeof value.value === 'string'
    ) {
      this.remember(value.value);
    }
    for (const [key, child] of Object.entries(value)) {
      if (sensitiveName.test(key) && typeof child === 'string')
        this.remember(child);
      else this.discover(child);
    }
  }

  private text(value: string) {
    let result = value;
    for (const secret of [...this.secrets].sort(
      (a, b) => b.length - a.length,
    )) {
      result = result.replaceAll(secret, marker);
    }
    return result;
  }

  /**
   * A body parsed as JSON is also stored as a value, redacted field by field,
   * so its preview shows the same. Other text could hold a credential in a
   * form that is not recognised, so none of it is shown.
   */
  private preview(body: { [key: string]: JsonValue }, text: string) {
    if (body.jsonParse !== 'parsed') return marker;
    let parsed: JsonValue;
    try {
      parsed = JSON.parse(text) as JsonValue;
    } catch {
      // An API can return data that only looks like a recorded body.
      return marker;
    }
    const shown = JSON.stringify(this.copy(parsed));
    // Cut after redacting, so a cut cannot leave part of a secret behind.
    return body.previewTruncated === true && typeof body.preview === 'string'
      ? shown.slice(0, body.preview.length)
      : shown;
  }

  copy(value: JsonValue): JsonValue {
    if (typeof value === 'string') return this.text(value);
    if (value === null || typeof value !== 'object') return value;
    if (Array.isArray(value)) return value.map((child) => this.copy(child));
    if (value.encoding === 'base64' && typeof value.data === 'string') {
      const text = Buffer.from(value.data, 'base64').toString('utf8');
      const sensitive =
        this.secrets.size > 0 ||
        /(?:password|token|secret|authorization|cookie|api[-_]?key)["']?\s*[:=]/i.test(
          text,
        );
      if (sensitive) {
        return {
          ...value,
          data: marker,
          preview: this.preview(value, text),
          redacted: true,
        };
      }
    }
    const result: Record<string, JsonValue> = Object.create(null) as Record<
      string,
      JsonValue
    >;
    const sensitiveEntry =
      typeof value.name === 'string' && sensitiveName.test(value.name);
    for (const [key, child] of Object.entries(value)) {
      // Secret references describe a name, not a resolved credential.
      if (
        (sensitiveName.test(key) || (sensitiveEntry && key === 'value')) &&
        !(
          child !== null &&
          typeof child === 'object' &&
          !Array.isArray(child) &&
          child.kind === 'secret'
        )
      ) {
        result[key] = marker;
      } else result[key] = this.copy(child);
    }
    return result;
  }
}
