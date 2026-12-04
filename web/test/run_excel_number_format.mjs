import assert from "node:assert/strict";
import test from "node:test";
import { formatExcelResult } from "../js/excel-number-format.js";

const num = value => Object.freeze({ type: "number", value });
const text = value => Object.freeze({ type: "text", value });
const sep = Object.freeze({ decimal: ",", thousands: "." });
function render(result, numberFormat, separators, dateSystem) {
  const cell = Object.freeze({ numberFormat, displayText: "원본", value: Object.freeze({ raw: "998" }) });
  return formatExcelResult(result, cell, separators, Object.freeze({ dateSystem }));
}
const yes = displayText => ({ supported: true, displayText });
function check(value, format, expected, separators, system) {
  assert.deepEqual(render(num(value), format, separators, system), yes(expected), format);
}
function rejected(output) {
  assert.equal(output.supported, false);
  assert.ok(output.error);
  assert.equal(Object.hasOwn(output, "displayText"), false);
}

test("typed results and V-048 fixed decimal, grouping and percent combinations", () => {
  assert.deepEqual(render({ type: "blank" }, "0.00"), yes(""));
  assert.deepEqual(render({ type: "error", code: "#DIV/0!" }, "0%"), yes("#DIV/0!"));
  assert.deepEqual(render(text("001.20"), "0.00"), yes("001.20"));
  assert.deepEqual(render(text(""), "@"), yes(""));
  for (const v of [0, 1e-22, 1e25, -1.25]) check(v, "General", String(v));
  check(2, "0.000", "2.000");
  check(0.125, "0.0%", "12,5%", sep);
  check(1234.25, "#,##0.00", "1.234,25", sep);
  for (const group of [false, true]) for (const percent of [false, true]) {
    for (let digits = 0; digits <= 10; digits++) {
      const format = (group ? "#,##0" : "0") + (digits ? "." + "0".repeat(digits) : "") + (percent ? "%" : "");
      for (const v of [-0, -1.005, 12345.625, Number.MIN_VALUE, Number.MAX_VALUE]) {
        const expected = new Intl.NumberFormat("en-US", { useGrouping: group,
          minimumFractionDigits: digits, maximumFractionDigits: digits, style: percent ? "percent" : "decimal" }).format(v);
        check(v, format, expected);
      }
    }
  }
});

test("currency, accounting sections, custom units and literals", () => {
  const accounting = '₩ #,##0.00;₩ (#,##0.00);₩ "-";@';
  check(1234.555, accounting, "₩ 1,234.56");
  check(-1234.555, accounting, "₩ (1,234.56)");
  check(0, accounting, "₩ -");
  assert.deepEqual(render(text("007"), accounting), yes("007"));
  check(-0.005, "$0.00", "-$0.01");
  check(1.2, '000.00##" kg"', "001.20 kg");
  check(2, '0\\;"단위"', "2;단위");
  check(2, '0";";(0)', "2;");
  check(0.5, '0.00\\%', "0.50%");
  check(-0, "0;0;0.00", "0.00");
  check(-7, "0;;", "");
  check(0, "0;;", "");
  assert.deepEqual(render(text("007"), '0;0;0;"번호 "@'), yes("번호 007"));
  check(42, "@", "42");
});

test("fraction approximation and decimal exponent rounding", () => {
  check(2.25, "# ?/?", "2 1/4");
  check(-0.125, "# ?/?", "-1/8");
  check(1 / 16, "# ??/??", "1/16");
  check(2.99, "# ?/?", "3");
  check(0, "0.00E+00", "0.00E+00");
  check(0.000012345, "0.00E+00", "1,23E-05", sep);
  check(-999.5, "0.00E+00", "-1.00E+03");
  check(123, "0.0E-00", "1.2E02");
  check(Number.MIN_VALUE, "0.0E+00", "5.0E-324");
});

test("explicit epochs, fictitious leap day, month boundaries and elapsed hours", () => {
  const date = (v, expected, system = 1900) => check(v, "yyyy-mm-dd", expected, null, system);
  date(0, "1900-01-00");
  date(1, "1900-01-01");
  date(59.99999, "1900-02-28");
  date(60, "1900-02-29");
  date(61, "1900-03-01");
  date(0, "1904-01-01", "1904");
  date(59, "1904-02-29", 1904);
  date(60, "1904-03-01", 1904);
  date(2957003, "9999-12-31", 1904);
  date(2958465, "9999-12-31");
  check(60 + 86399.75 / 86400, "yyyy-mm-dd hh:mm:ss", "1900-03-01 00:00:00", null, 1900);
  check(1.5, "yy/m/d h:mm", "04/1/2 12:00", null, 1904);
  check(1.5, "[h]:mm:ss", "36:00:00", null, 1900);
  check(1.5, "hh:mm:ss", "12:00:00", null, 1900);
  for (const system of [undefined, null, 0, "auto", true]) rejected(render(num(61), "yyyy-mm-dd", sep, system));
  for (const v of [-1, 2958466]) rejected(render(num(v), "yyyy-mm-dd", sep, 1900));
});

test("unsupported syntax anywhere preserves the original display through the caller", () => {
  for (const code of ['0;[Red](0)', '[>=1]0', '0;0;0;@;@', '0;0;0;0', '0"open', '0\\',
    "0.00000000000", "0.##00", '0.0.0', '0* ', '#,##0,', 'd-mmm-yy', 'mm:ss.000', '0'.repeat(513)]) {
    rejected(render(num(5), code));
  }
  for (const value of [NaN, Infinity, "5", null]) rejected(render(num(value), "0"));
  rejected(render({ type: "boolean", value: true }, "General"));
  rejected(render({ type: "text", value: 5 }, "@"));
  assert.deepEqual(render(text("2026-01-02"), "yyyy-mm-dd"), yes("2026-01-02"));
});
