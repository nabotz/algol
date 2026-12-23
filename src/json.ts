export function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function field(value: unknown, key: string): unknown {
  return isObject(value) ? value[key] : undefined;
}

// A missing parent used to fail at the property read. Keep that diagnostic distinct
// from an object with an absent field, which callers may skip or retry.
export function member(value: unknown, key: string): unknown {
  if (value === null || value === undefined)
    throw new TypeError(`Cannot read properties of ${String(value)} (reading '${key}')`);
  return field(value, key);
}
