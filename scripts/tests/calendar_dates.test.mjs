// Unit tests for the calendar generator's Hindu dates (assets/data/calendar/religious-dates.json and .es.json).
//
// Run: node --test "scripts/tests/*.test.mjs"   (CI: the "smoke" job of check-smoke, before the browser tests)
//
// The dates are the ones celebrated in India, each found in at least two published sources: see
// .claude/docs/calendar-data.md before changing one. The smoke case "Calendar generator (Hindu dates)" checks that the
// page shows them.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (file) => JSON.parse(readFileSync(new URL(`../../assets/data/calendar/${file}`, import.meta.url), "utf8"));
const FILES = {
  "religious-dates.json": ["Holi", "Navratri begins", "Diwali"],
  "religious-dates.es.json": ["Holi", "Comienzo de Navratri", "Diwali"],
};
// Month and day of Holi (the day of colours), the first day of Sharad Navratri and Diwali (Lakshmi Puja).
const INDIA = {
  2020: ["03-10", "10-17", "11-14"],
  2021: ["03-29", "10-07", "11-04"],
  2022: ["03-18", "09-26", "10-24"],
  2023: ["03-08", "10-15", "11-12"],
  2024: ["03-25", "10-03", "10-31"],
  2025: ["03-14", "09-22", "10-20"],
  2026: ["03-04", "10-11", "11-08"],
  2027: ["03-22", "09-30", "10-29"],
  2028: ["03-11", "09-19", "10-17"],
  2029: ["03-01", "10-08", "11-05"],
  2030: ["03-20", "09-28", "10-26"],
  2031: ["03-09", "10-17", "11-14"],
  2032: ["03-27", "10-05", "11-02"],
  2033: ["03-16", "09-24", "10-22"],
  2034: ["03-05", "10-13", "11-10"],
  2035: ["03-24", "10-02", "10-30"],
  2036: ["03-12", "09-20", "10-18"],
};

for (const [file, names] of Object.entries(FILES)) {
  const { hindu } = read(file);
  test(`${file}: Holi, Navratri and Diwali, every year from 2020 to 2036`, () => {
    assert.deepEqual(Object.keys(hindu), Object.keys(INDIA));
    for (const [year, days] of Object.entries(INDIA))
      assert.deepEqual(hindu[year], days.map((day, i) => ({ date: `${year}-${day}`, name: names[i] })), year);
  });
  test(`${file}: real days, inside their year and in order`, () => {
    for (const [year, list] of Object.entries(hindu)) {
      const dates = list.map((e) => e.date);
      for (const d of dates) assert.equal(new Date(`${d}T00:00:00Z`).toISOString().slice(0, 10), d);
      assert.ok(dates.every((d) => d.startsWith(`${year}-`)), year);
      assert.deepEqual(dates, [...dates].sort(), year);
    }
  });
}
