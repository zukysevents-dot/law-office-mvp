import assert from "node:assert/strict";
import { test } from "node:test";

import {
  hoursInputStep,
  incrementHours,
  normalizeBillingTimeIncrement,
  resolveSubmittedHours,
  roundHoursToIncrement,
} from "./time-rounding";

test("roundHoursToIncrement rounds to tenths for a 6-minute policy", () => {
  assert.equal(roundHoursToIncrement(1.06, 6), 1.1);
  assert.equal(roundHoursToIncrement(0.02, 6), 0.1);
});

test("roundHoursToIncrement rounds to quarters for a 15-minute policy", () => {
  assert.equal(roundHoursToIncrement(1.13, 15), 1.25);
  assert.equal(roundHoursToIncrement(0.02, 15), 0.25);
});

test("roundHoursToIncrement rounds to twentieths for a 3-minute policy", () => {
  // s krokem 0,05 h jsou platné násobky 0,1 i 0,25
  assert.equal(roundHoursToIncrement(0.25, 3), 0.25);
  assert.equal(roundHoursToIncrement(0.3, 3), 0.3);
  assert.equal(roundHoursToIncrement(0.02, 3), 0.05);
  assert.equal(roundHoursToIncrement(0.13, 3), 0.15);
  assert.equal(roundHoursToIncrement(1.125, 3), 1.15);
  assert.equal(roundHoursToIncrement(7.35, 3), 7.35);
  assert.equal(roundHoursToIncrement(0.1, 3), 0.1);
  // dělení 0,05 vychází na plovoucí čárce těsně pod celé číslo (0.15 / 0.05)
  assert.equal(roundHoursToIncrement(0.15, 3), 0.15);
  assert.equal(roundHoursToIncrement(0.35, 3), 0.35);
  assert.equal(roundHoursToIncrement(1.05, 3), 1.05);
});

test("3-minute policy: every hundredth up to 24 h matches integer arithmetic", () => {
  for (let cents = 1; cents <= 2400; cents += 1) {
    const expected = Math.max(5, Math.floor((cents + 2.5) / 5) * 5) / 100;
    assert.equal(roundHoursToIncrement(cents / 100, 3), expected, `${cents / 100} h`);
    if (cents % 5 === 0) {
      assert.equal(hoursInputStep(3, cents / 100), "0.05", `${cents / 100} h`);
    }
  }
});

test("unknown policies safely fall back to 15 minutes", () => {
  assert.equal(normalizeBillingTimeIncrement(3), 3);
  assert.equal(normalizeBillingTimeIncrement(6), 6);
  assert.equal(normalizeBillingTimeIncrement(15), 15);
  assert.equal(normalizeBillingTimeIncrement(10), 15);
  assert.equal(normalizeBillingTimeIncrement(0), 15);
  assert.equal(normalizeBillingTimeIncrement(Number.NaN), 15);
  assert.equal(normalizeBillingTimeIncrement(null), 15);
  assert.equal(roundHoursToIncrement(1.13, 10), 1.25);
});

test("roundHoursToIncrement nevrací plovoucí šum", () => {
  assert.equal(roundHoursToIncrement(0.29, 6), 0.3);
  assert.equal(roundHoursToIncrement(0.7, 6), 0.7);
  assert.equal(roundHoursToIncrement(1.0 / 3, 6), 0.3);
  // poloviny kroku nahoru i tam, kde dělení na plovoucí čárce vyjde těsně pod
  assert.equal(roundHoursToIncrement(0.35, 6), 0.4);
  assert.equal(roundHoursToIncrement(1.15, 6), 1.2);
  assert.equal(roundHoursToIncrement(2.05, 6), 2.1);
  assert.equal(roundHoursToIncrement(1.125, 15), 1.25);
});

test("incrementHours podle nastavení kanceláře", () => {
  assert.equal(incrementHours(3), 0.05);
  assert.equal(incrementHours(6), 0.1);
  assert.equal(incrementHours(15), 0.25);
  assert.equal(incrementHours(null), 0.25);
});

test("hoursInputStep jde po kroku kanceláře a nezablokuje starší hodnoty", () => {
  assert.equal(hoursInputStep(3), "0.05");
  assert.equal(hoursInputStep(3, 1.25), "0.05");
  assert.equal(hoursInputStep(3, 0.33), "0.01");
  assert.equal(hoursInputStep(6), "0.1");
  assert.equal(hoursInputStep(15), "0.25");
  assert.equal(hoursInputStep(6, 0.3), "0.1");
  assert.equal(hoursInputStep(6, 1.7), "0.1");
  assert.equal(hoursInputStep(15, 1.75), "0.25");
  // 1,25 h z doby čtvrthodinového kroku po přepnutí na 0,1 h
  assert.equal(hoursInputStep(6, 1.25), "0.05");
  // 0,3 h z doby kroku 0,1 h po přepnutí na čtvrthodiny
  assert.equal(hoursInputStep(15, 0.3), "0.05");
  assert.equal(hoursInputStep(15, 0.33), "0.01");
});

test("resolveSubmittedHours zachová nezměněnou hodnotu a změněnou zaokrouhlí", () => {
  assert.equal(resolveSubmittedHours(1.25, "1.25", 6), 1.25);
  assert.equal(resolveSubmittedHours(1.3, "1.25", 6), 1.3);
  assert.equal(resolveSubmittedHours(1.33, "1.25", 6), 1.3);
  assert.equal(resolveSubmittedHours(0.3, 0.5, 15), 0.25);
  assert.equal(resolveSubmittedHours(0.3, null, 6), 0.3);
  assert.equal(resolveSubmittedHours(0.27, "1.25", 3), 0.25);
  assert.equal(resolveSubmittedHours(0.33, 0.33, 3), 0.33);
});
