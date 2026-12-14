import assert from "node:assert/strict";
import test from "node:test";
import { formatSpreadsheetDate } from "../src/utils/import-date.utils.ts";

test("preserves an Excel calendar date without a timezone shift", () => {
  const excelDate = new Date(2026, 5, 1, 0, 0, 0);
  assert.equal(formatSpreadsheetDate(excelDate), "2026-06-01");
});

test("does not alter non-date spreadsheet values", () => {
  assert.equal(formatSpreadsheetDate("  Vendor A  "), "Vendor A");
  assert.equal(formatSpreadsheetDate(42), "42");
});
