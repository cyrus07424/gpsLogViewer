import assert from "node:assert/strict";
import test from "node:test";
import {
  formatDateTimeTz,
  formatTimeTz,
} from "../app/lib/mapUtils.ts";
import {
  browserTimeZone,
  listTimeZones,
} from "../app/lib/timeFormat.ts";

// 2026-01-01T00:00:00Z is 09:00 in Asia/Tokyo and 00:00 in UTC.
const instant = new Date(Date.UTC(2026, 0, 1, 0, 0, 0));

test("without a time zone, formatting matches the browser-local default", () => {
  assert.equal(formatDateTimeTz(instant), instant.toLocaleString());
  assert.equal(formatTimeTz(instant), instant.toLocaleTimeString());
});

test("an explicit time zone changes the displayed wall time", () => {
  const tokyo = formatDateTimeTz(instant, "Asia/Tokyo");
  const utc = formatDateTimeTz(instant, "UTC");
  assert.notEqual(tokyo, utc);
  // Locale-independent: compare against the same instant formatted by the
  // platform itself for each zone (no digit-shape assumptions).
  assert.equal(tokyo, instant.toLocaleString(undefined, { timeZone: "Asia/Tokyo" }));
  assert.equal(utc, instant.toLocaleString(undefined, { timeZone: "UTC" }));
  assert.equal(
    formatTimeTz(instant, "Asia/Tokyo"),
    instant.toLocaleTimeString(undefined, { timeZone: "Asia/Tokyo" }),
  );
});

test("the time zone list includes UTC and Asia/Tokyo", () => {
  const zones = listTimeZones();
  assert.ok(zones.includes("UTC"));
  assert.ok(zones.includes("Asia/Tokyo"));
});

test("the browser time zone matches the platform's resolved zone", () => {
  assert.equal(
    browserTimeZone(),
    Intl.DateTimeFormat().resolvedOptions().timeZone ?? "UTC",
  );
});

test("an Invalid Date formats without throwing, even with a zone pinned", () => {
  const invalid = new Date(NaN);
  assert.equal(formatDateTimeTz(invalid, "Asia/Tokyo"), "Invalid Date");
  assert.equal(formatTimeTz(invalid, "Asia/Tokyo"), "Invalid Date");
});
