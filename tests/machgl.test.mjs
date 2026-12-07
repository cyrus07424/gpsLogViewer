import assert from "node:assert/strict";
import test from "node:test";
import {
  buildMachglScriptUrl, MACHGL_BASEMAPS, MACHGL_SCRIPT_BASE, MACHGL_SCRIPT_INTEGRITY,
  normalizeApiKey, resolveMachglBasemap,
} from "../app/lib/machgl.ts";

test("MachGL script URL follows the CDN pattern from the release announcement", () => {
  assert.equal(MACHGL_SCRIPT_BASE, "https://cdn.geolonia.com/machgl/main/");
  assert.equal(buildMachglScriptUrl(""), MACHGL_SCRIPT_BASE);
  assert.equal(buildMachglScriptUrl("  "), MACHGL_SCRIPT_BASE);
  assert.equal(
    buildMachglScriptUrl("abc123"),
    "https://cdn.geolonia.com/machgl/main/?geolonia-api-key=abc123",
  );
  assert.equal(
    buildMachglScriptUrl("a b&c"),
    "https://cdn.geolonia.com/machgl/main/?geolonia-api-key=a%20b%26c",
  );
});

test("MachGL script is pinned to the reviewed bundle by an SRI hash", () => {
  assert.match(MACHGL_SCRIPT_INTEGRITY, /^sha384-[A-Za-z0-9+/]{64}$/);
});

test("API keys are normalized so whitespace-only values count as missing", () => {
  assert.equal(normalizeApiKey(""), "");
  assert.equal(normalizeApiKey("  \n\t "), "");
  assert.equal(normalizeApiKey("  abc123 \n"), "abc123");
  assert.equal(
    buildMachglScriptUrl(normalizeApiKey("  abc123 ")),
    "https://cdn.geolonia.com/machgl/main/?geolonia-api-key=abc123",
  );
});

test("MachGL basemaps use Geolonia style names, with 3D pitch only for PLATEAU", () => {
  assert.deepEqual(
    MACHGL_BASEMAPS.map((basemap) => basemap.style),
    ["geolonia/basic-v2", "geolonia/gsi", "geolonia/toranomon"],
  );
  assert.equal(resolveMachglBasemap("geolonia-basic").pitch, 0);
  assert.equal(resolveMachglBasemap("geolonia-gsi").pitch, 0);
  assert.equal(resolveMachglBasemap("geolonia-toranomon").pitch, 67);
  assert.equal(resolveMachglBasemap("unknown"), MACHGL_BASEMAPS[0]);
});
