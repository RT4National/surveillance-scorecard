/** The parsed URL if it is an HTTPS House or Senate page that is safe to show as official, else null. */
export function officialContactUrl(value: unknown): string | null {
  if (typeof value !== "string") return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" &&
      !url.username &&
      !url.password &&
      !url.port &&
      /^(?:[a-z0-9-]+\.)*(?:house|senate)\.gov$/.test(url.hostname)
      ? url.href
      : null;
  } catch {
    return null;
  }
}
