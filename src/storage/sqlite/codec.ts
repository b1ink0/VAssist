// Keep each record opaque to Android's JSONObject. In particular, absent
// optional fields must stay distinct from explicit nulls across a restart.
const absent = "$vassist.undefined";
export function encode(value: unknown): string {
  return JSON.stringify(value, function (key, item) {
    const original = this[key];
    if (original === undefined) return { [absent]: true };
    if (typeof original === "number" && !Number.isFinite(original))
      throw Error("Unsupported numeric setting");
    if (original !== null && typeof original === "object") {
      if (
        Object.hasOwn(original, absent) ||
        (!Array.isArray(original) &&
          Object.getPrototypeOf(original) !== Object.prototype &&
          Object.getPrototypeOf(original) !== null)
      )
        throw Error("Unsupported storage value");
    }
    if (typeof item === "symbol" || typeof item === "function")
      throw Error("Unsupported storage value");
    return item;
  });
}
export function decode(value: unknown): unknown {
  if (!value || typeof value !== "object") return value;
  if (Object.hasOwn(value, absent)) return undefined;
  if (Array.isArray(value)) return value.map(decode);
  return Object.fromEntries(
    Object.entries(value).map(([k, v]) => [k, decode(v)]),
  );
}
