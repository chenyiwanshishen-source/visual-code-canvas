export function stripVccControlParams(value, base) {
  const source = value instanceof URL ? value.href : String(value || "");
  const url = new URL(source, base);
  for (const key of [...url.searchParams.keys()]) {
    if (key.startsWith("__vcc_")) url.searchParams.delete(key);
  }
  return url;
}
