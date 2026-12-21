import assert from "node:assert/strict";
import { test } from "node:test";

import {
  clampRecurrenceInterval,
  describeRecurrence,
  nextOccurrenceIso,
  planNextOccurrence,
} from "./recurrence";

const d = (iso: string) => new Date(`${iso}T00:00:00.000Z`);
const iso = (date: Date) => date.toISOString().slice(0, 10);

test("nextOccurrenceIso: den, týden, měsíc, rok a interval", () => {
  assert.equal(nextOccurrenceIso("2026-12-21", "DAY", 1, "2026-12-21"), "2026-12-22");
  assert.equal(nextOccurrenceIso("2026-12-21", "WEEK", 1, "2026-12-21"), "2026-12-28");
  assert.equal(nextOccurrenceIso("2026-12-21", "WEEK", 2, "2026-12-21"), "2027-01-04");
  assert.equal(nextOccurrenceIso("2026-12-21", "MONTH", 3, "2026-12-21"), "2027-03-21");
  assert.equal(nextOccurrenceIso("2026-12-21", "YEAR", 1, "2026-12-21"), "2027-12-21");
});

test("nextOccurrenceIso: zarovnání na konec měsíce", () => {
  assert.equal(nextOccurrenceIso("2027-01-31", "MONTH", 1, "2027-01-31"), "2027-02-28");
  assert.equal(nextOccurrenceIso("2028-01-31", "MONTH", 1, "2028-01-31"), "2028-02-29");
  assert.equal(nextOccurrenceIso("2028-02-29", "YEAR", 1, "2028-02-29"), "2029-02-28");
  // Přeskočený únor nezkrátí březen: počítá se od původního termínu.
  assert.equal(nextOccurrenceIso("2027-01-31", "MONTH", 1, "2027-03-05"), "2027-03-31");
});

test("nextOccurrenceIso: zmeškaná období se přeskočí, dnešek platí", () => {
  // Týdenní úkol s termínem před třemi týdny a dvěma dny.
  assert.equal(nextOccurrenceIso("2026-11-28", "WEEK", 1, "2026-12-21"), "2026-12-26");
  // Další termín připadá přesně na dnešek.
  assert.equal(nextOccurrenceIso("2026-12-14", "WEEK", 1, "2026-12-21"), "2026-12-21");
  // Úkol dokončený s předstihem: vždy aspoň jeden krok po původním termínu.
  assert.equal(nextOccurrenceIso("2027-01-10", "DAY", 1, "2026-12-21"), "2027-01-11");
});

test("nextOccurrenceIso: neplatný vstup", () => {
  assert.equal(nextOccurrenceIso("", "DAY", 1, "2026-12-21"), "");
  assert.equal(nextOccurrenceIso("2026-02-30", "DAY", 1, "2026-12-21"), "");
  // Další termín by přetekl rok 9999: série končí (dřív RangeError).
  assert.equal(nextOccurrenceIso("9999-06-01", "YEAR", 1, "2026-12-21"), "");
});

test("clampRecurrenceInterval: 1–365, výchozí 1", () => {
  assert.equal(clampRecurrenceInterval(null), 1);
  assert.equal(clampRecurrenceInterval(0), 1);
  assert.equal(clampRecurrenceInterval(-3), 1);
  assert.equal(clampRecurrenceInterval(2.9), 2);
  assert.equal(clampRecurrenceInterval(9999), 365);
  assert.equal(clampRecurrenceInterval(Number.NaN), 1);
});

test("planNextOccurrence: termín i začátek se posunou stejně", () => {
  const plan = planNextOccurrence({
    deadline: d("2026-12-18"),
    startDate: d("2026-12-14"),
    unit: "WEEK",
    interval: 1,
    endDate: null,
    todayIso: "2026-12-21",
  });
  assert.ok(plan);
  assert.equal(iso(plan.deadline), "2026-12-25");
  assert.equal(iso(plan.startDate), "2026-12-21");
});

test("planNextOccurrence: bez termínu se počítá ode dneška", () => {
  const plan = planNextOccurrence({
    deadline: null,
    startDate: d("2026-01-05"),
    unit: "MONTH",
    interval: 1,
    endDate: null,
    todayIso: "2026-12-21",
  });
  assert.ok(plan);
  assert.equal(iso(plan.deadline), "2027-01-21");
  assert.equal(iso(plan.startDate), "2026-12-21");
});

test("planNextOccurrence: datum konce série (včetně)", () => {
  const input = {
    deadline: d("2026-12-21"),
    startDate: null,
    unit: "WEEK" as const,
    interval: 1,
    todayIso: "2026-12-21",
  };
  assert.equal(
    iso(planNextOccurrence({ ...input, endDate: d("2026-12-28") })!.deadline),
    "2026-12-28",
  );
  assert.equal(planNextOccurrence({ ...input, endDate: d("2026-12-27") }), null);
});

test("describeRecurrence: české tvary a datum konce", () => {
  assert.equal(describeRecurrence(null, 1, null), null);
  assert.equal(describeRecurrence("DAY", 1, null), "Každý den");
  assert.equal(describeRecurrence("WEEK", 2, null), "Každé 2 týdny");
  assert.equal(describeRecurrence("YEAR", 5, null), "Každých 5 let");
  assert.equal(
    describeRecurrence("MONTH", 2, d("2027-12-31")),
    "Každé 2 měsíce do 31. 12. 2027",
  );
});
