import test from "node:test";
import assert from "node:assert/strict";
import { formatAppDate } from "./helpers/date-time.mjs";

test("Shared dates omit padding except minutes/seconds and respect timezone year boundaries", () => {
  const options = { timeZone: "Asia/Tokyo", now: new Date("2026-12-31T15:00:00Z") };
  assert.equal(formatAppDate("2027-01-02T03:04:05+09:00", options), "1/2 3:04");
  assert.equal(formatAppDate("2026-12-31T15:00:00Z", options), "1/1 0:00");
  assert.equal(formatAppDate("2026-12-31T14:59:00Z", options), "2026/12/31 23:59");
  assert.equal(formatAppDate("2027-01-02T03:04:05+09:00", { ...options, year: "always", seconds: true }), "2027/1/2 3:04:05");
  for (const value of [null, undefined, "", "bad-date"]) assert.equal(formatAppDate(value), "不明");
});
