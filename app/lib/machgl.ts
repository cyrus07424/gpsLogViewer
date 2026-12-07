/**
 * MachGL (Geolonia) integration constants and helpers.
 *
 * MachGL is Geolonia's successor to Geolonia Maps, distributed only as a CDN
 * script. Per the release announcement it is a drop-in replacement for the
 * Geolonia Maps embed script: the embed HTML stays the same, Geolonia style
 * names such as `geolonia/basic-v2` keep working, and the 3D PLATEAU style
 * `geolonia/toranomon` is selected the same way. Geolonia-hosted styles and
 * tiles require a Geolonia API key (https://app.geolonia.com/).
 *
 * https://www.geolonia.com/news/2026-11-16-machgl-release/
 */

export const MACHGL_SCRIPT_BASE = "https://cdn.geolonia.com/machgl/main/";

/**
 * Subresource Integrity hash of the reviewed MachGL bundle.
 *
 * MachGL is only distributed through the mutable `main` channel above, so
 * the script is pinned to the exact bytes reviewed on 2026-12-08
 * (embedVersion 0.1.1, Last-Modified 2026-12-02, 749,763 bytes). The CDN
 * answers CORS requests with `Access-Control-Allow-Origin: *`, so the
 * browser can enforce the hash on the cross-origin script. When Geolonia
 * ships an update, MachGL stops loading (the view shows its error panel)
 * until the new bundle has been reviewed and this hash is updated.
 */
export const MACHGL_SCRIPT_INTEGRITY =
  "sha384-m3hdsS20CYeaToN9Mli6FjYOqJuLA7XY3JSfClZYlV/OC5mHoqClHe1evL/zm7AU";

/** Normalize an API key from configuration: surrounding whitespace is not part of the key. */
export function normalizeApiKey(value: string): string {
  return value.trim();
}

/** Build the MachGL CDN script URL, with the API key when one is configured. */
export function buildMachglScriptUrl(apiKey: string): string {
  const key = apiKey.trim();
  return key
    ? `${MACHGL_SCRIPT_BASE}?geolonia-api-key=${encodeURIComponent(key)}`
    : MACHGL_SCRIPT_BASE;
}

export type MachglBasemapId = "geolonia-basic" | "geolonia-gsi" | "geolonia-toranomon";

export interface MachglBasemap {
  id: MachglBasemapId;
  /** Geolonia style name understood by MachGL / Geolonia Maps. */
  style: string;
  /** Camera pitch (degrees) applied while this basemap is active. */
  pitch: number;
}

export const MACHGL_BASEMAPS: readonly MachglBasemap[] = [
  { id: "geolonia-basic", style: "geolonia/basic-v2", pitch: 0 },
  { id: "geolonia-gsi", style: "geolonia/gsi", pitch: 0 },
  // PLATEAU 3D buildings; the release announcement demos it pitched at 67°.
  { id: "geolonia-toranomon", style: "geolonia/toranomon", pitch: 67 },
];

export function resolveMachglBasemap(id: MachglBasemapId): MachglBasemap {
  return MACHGL_BASEMAPS.find((basemap) => basemap.id === id) ?? MACHGL_BASEMAPS[0];
}
