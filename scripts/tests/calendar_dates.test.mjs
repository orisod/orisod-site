// Unit tests for the calendar generator's Christian, Islamic and Hindu dates (assets/data/calendar/religious-dates.json
// and .es.json).
//
// Run: node --test "scripts/tests/*.test.mjs"   (CI: the "smoke" job of check-smoke, before the browser tests)
//
// The Hindu dates are the ones celebrated in India, each found in at least two published sources; the Christian ones
// follow from Easter, and the Islamic ones from the Umm al-Qura calendar: see .claude/docs/calendar-data.md before
// changing one. The smoke cases "Calendar generator (Hindu dates)" and "(Islamic dates, twice in a year)" check that the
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

const YEARS = Object.keys(INDIA);
const CHRISTIAN = {
  "religious-dates.json": ["Epiphany", "Ash Wednesday", "Palm Sunday", "Good Friday", "Easter", "Pentecost", "All Saints' Day", "Christmas"],
  "religious-dates.es.json": ["Día de Reyes", "Miércoles de Ceniza", "Domingo de Ramos", "Viernes Santo", "Pascua", "Pentecostés", "Día de Todos los Santos", "Navidad"],
};
const iso = (date) => date.toISOString().slice(0, 10);
const plus = (date, days) => new Date(date.getTime() + days * 86400000);
// Easter Sunday of the western churches (the anonymous Gregorian algorithm, Meeus, "Astronomical Algorithms", chapter 8).
function easter(year) {
  const a = year % 19, b = Math.floor(year / 100), c = year % 100;
  const g = Math.floor((8 * b + 13) / 25), h = (19 * a + b - Math.floor(b / 4) - g + 15) % 30;
  const l = (32 + 2 * (b % 4) + 2 * Math.floor(c / 4) - h - (c % 4)) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451), n = h + l - 7 * m + 114;
  return new Date(Date.UTC(year, Math.floor(n / 31) - 1, (n % 31) + 1));
}
test("the computed Easter gives the known days of 2000, 2024, 2025 and 2038", () => {
  assert.deepEqual([2000, 2024, 2025, 2038].map((y) => iso(easter(y))), ["2000-04-23", "2024-03-31", "2025-04-20", "2038-04-25"]);
});
for (const [file, names] of Object.entries(CHRISTIAN)) {
  test(`${file}: Christmas on December 25, the movable days counted from Easter`, () => {
    const { christian } = read(file);
    assert.deepEqual(Object.keys(christian), YEARS);
    for (const year of YEARS) {
      const sunday = easter(Number(year));
      const days = [`${year}-01-06`, ...[-46, -7, -2, 0, 49].map((n) => iso(plus(sunday, n))), `${year}-11-01`, `${year}-12-25`];
      assert.deepEqual(christian[year], days.map((date, i) => ({ date, name: names[i] })), year);
    }
  });
}

// Month and day of the beginning of Ramadan, Eid al-Fitr, Eid al-Adha and the Islamic New Year in the Umm al-Qura
// calendar (the "hijridate" package, which gives every one of these). One comes twice in 2030 and in 2033: the Islamic
// year is 11 days shorter.
const UMM_AL_QURA = {
  2020: ["04-24", "05-24", "07-31", "08-20"],
  2021: ["04-13", "05-13", "07-20", "08-09"],
  2022: ["04-02", "05-02", "07-09", "07-30"],
  2023: ["03-23", "04-21", "06-28", "07-19"],
  2024: ["03-11", "04-10", "06-16", "07-07"],
  2025: ["03-01", "03-30", "06-06", "06-26"],
  2026: ["02-18", "03-20", "05-27", "06-16"],
  2027: ["02-08", "03-09", "05-16", "06-06"],
  2028: ["01-28", "02-26", "05-05", "05-25"],
  2029: ["01-16", "02-14", "04-24", "05-14"],
  2030: ["01-05 12-26", "02-04", "04-13", "05-03"],
  2031: ["12-15", "01-24", "04-02", "04-23"],
  2032: ["12-04", "01-14", "03-22", "04-11"],
  2033: ["11-23", "01-02 12-23", "03-11", "04-01"],
  2034: ["11-12", "12-12", "03-01", "03-21"],
  2035: ["11-01", "12-01", "02-18", "03-11"],
  2036: ["10-20", "11-19", "02-07", "02-28"],
};
const ISLAMIC = {
  "religious-dates.json": ["Ramadan begins", "Eid al-Fitr", "Eid al-Adha", "Islamic New Year"],
  "religious-dates.es.json": ["Comienzo del Ramadán", "Eid al-Fitr", "Eid al-Adha", "Año Nuevo Islámico"],
};
const byDate = (list) => [...list].sort((a, b) => a.date.localeCompare(b.date));
for (const [file, names] of Object.entries(ISLAMIC)) {
  const { islamic } = read(file);
  test(`${file}: the Islamic dates, also the one that comes twice in 2030 and in 2033`, () => {
    assert.deepEqual(Object.keys(islamic), YEARS);
    for (const year of YEARS) {
      const want = UMM_AL_QURA[year].flatMap((days, i) => days.split(" ").map((day) => ({ date: `${year}-${day}`, name: names[i] })));
      assert.deepEqual(byDate(islamic[year]), byDate(want), year);
    }
  });
  // Node's own table differs by a day in some of the later years, so this only looks for a date left out or put in twice.
  test(`${file}: no Islamic date is missing, going by Node's calendar`, () => {
    const hijri = new Intl.DateTimeFormat("en-US-u-ca-islamic-umalqura", { timeZone: "UTC", month: "numeric", day: "numeric" });
    const days = { "9/1": names[0], "10/1": names[1], "12/10": names[2], "1/1": names[3] }, want = [];
    for (let d = new Date(Date.UTC(2020, 0, 1)); d.getUTCFullYear() <= 2036; d = plus(d, 1)) {
      const p = Object.fromEntries(hijri.formatToParts(d).map((x) => [x.type, x.value]));
      if (days[`${p.month}/${p.day}`]) want.push({ date: iso(d), name: days[`${p.month}/${p.day}`] });
    }
    const got = byDate(Object.values(islamic).flat());
    assert.deepEqual(got.map((e) => e.name), want.map((e) => e.name));
    got.forEach((e, i) => assert.ok(Math.abs(new Date(e.date) - new Date(want[i].date)) <= 86400000, `${e.date} ${e.name}, Node says ${want[i].date}`));
  });
}
