/**
 * Time zone selection helpers for the viewer UI.
 *
 * Log timestamps are absolute instants (the parsers build them from the
 * UTC times in NMEA/GPX/KML/UBX data). By default they are displayed in
 * the browser's local time zone; the viewer can also pin the display to
 * a chosen IANA time zone. The formatting itself lives in mapUtils
 * (formatDateTimeTz / formatTimeTz).
 */

/** The browser's own IANA time zone name, e.g. "Asia/Tokyo". */
export function browserTimeZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone ?? "UTC";
}

const FALLBACK_TIME_ZONES = [
  "UTC",
  "Asia/Tokyo",
  "Asia/Shanghai",
  "Asia/Singapore",
  "Asia/Dubai",
  "Europe/London",
  "Europe/Paris",
  "Europe/Moscow",
  "America/New_York",
  "America/Chicago",
  "America/Denver",
  "America/Los_Angeles",
  "America/Sao_Paulo",
  "Australia/Sydney",
  "Pacific/Auckland",
];

/** All IANA time zone names the browser knows, with a curated fallback. */
export function listTimeZones(): string[] {
  const supportedValuesOf = (
    Intl as unknown as { supportedValuesOf?: (key: string) => string[] }
  ).supportedValuesOf;
  if (typeof supportedValuesOf === "function") {
    try {
      const zones = supportedValuesOf.call(Intl, "timeZone");
      if (zones.length > 0) {
        // Some environments omit UTC from the list; it is always offered.
        return zones.includes("UTC") ? zones : ["UTC", ...zones];
      }
    } catch {
      // Fall through to the curated list.
    }
  }
  return FALLBACK_TIME_ZONES;
}
