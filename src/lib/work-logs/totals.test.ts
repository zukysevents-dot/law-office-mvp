import assert from "node:assert/strict";
import { test } from "node:test";

import { summarizeWorkLogGroups } from "./totals";

const groups = [
  {
    billingStatus: "BILLABLE",
    approvalStatus: "APPROVED",
    _count: { _all: 2 },
    _sum: { hours: "3.5", amountCzk: "7000" },
  },
  {
    billingStatus: "BILLABLE",
    approvalStatus: "REJECTED",
    _count: { _all: 1 },
    _sum: { hours: 1, amountCzk: 2000 },
  },
  {
    billingStatus: "INTERNAL_NON_BILLABLE",
    approvalStatus: "DRAFT",
    _count: { _all: 3 },
    _sum: { hours: 2.25, amountCzk: null },
  },
];

test("summarizeWorkLogGroups sums the whole selection and splits billable hours", () => {
  assert.deepEqual(summarizeWorkLogGroups(groups, true), {
    count: 6,
    hours: 6.75,
    billableHours: 3.5,
    amountCzk: 9000,
  });
});

test("summarizeWorkLogGroups never returns the amount without rate access", () => {
  assert.equal(summarizeWorkLogGroups(groups, false).amountCzk, null);
});

test("summarizeWorkLogGroups handles an empty selection", () => {
  assert.deepEqual(summarizeWorkLogGroups([], true), {
    count: 0,
    hours: 0,
    billableHours: 0,
    amountCzk: 0,
  });
});
