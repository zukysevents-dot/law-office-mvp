import assert from "node:assert/strict";
import { test } from "node:test";

import { Prisma } from "@/generated/prisma/client";

import {
  commonIssuerId,
  computeTimesheetTotals,
  parseBoolean,
  parseExcludedIds,
  parseTimesheetScope,
  readTimesheetFilters,
  resolveShowAmounts,
  timesheetWhere,
} from "./timesheet";

function filtersFrom(query: Record<string, string>) {
  return readTimesheetFilters((key) => query[key] ?? "");
}

// --- readTimesheetFilters + timesheetWhere -----------------------------------

test("timesheetWhere: výchozí = fakturovatelné + viditelné odpisy, bez zamítnutých", () => {
  assert.deepEqual(timesheetWhere(filtersFrom({})), {
    archivedAt: null,
    billingStatus: { in: ["BILLABLE", "VISIBLE_WRITE_OFF"] },
    approvalStatus: { not: "REJECTED" },
  });
});

test("timesheetWhere: všechny filtry se propíšou do dotazu", () => {
  const where = timesheetWhere(
    filtersFrom({
      subjectId: "s1",
      projectId: "p1",
      caseId: "c1",
      userId: "u1",
      legalArea: "Trestní právo",
      dateFrom: "2026-11-01",
      dateTo: "2026-11-30",
      scope: "all",
      approval: "approved",
      invoiced: "no",
      exclude: "w1,w2",
    }),
  );
  assert.deepEqual(where, {
    archivedAt: null,
    subjectId: "s1",
    projectId: "p1",
    caseId: "c1",
    userId: "u1",
    legalArea: "Trestní právo",
    approvalStatus: "APPROVED",
    invoicedAt: null,
    workDate: {
      gte: new Date("2026-11-01T00:00:00.000Z"),
      lte: new Date("2026-11-30T23:59:59.999Z"),
    },
    id: { notIn: ["w1", "w2"] },
  });
});

test("timesheetWhere: fakturováno = ano, vadné datum se přeskočí", () => {
  const where = timesheetWhere(
    filtersFrom({ invoiced: "yes", dateFrom: "nesmysl", approval: "x" }),
  );
  assert.deepEqual(where.invoicedAt, { not: null });
  assert.equal(where.workDate, undefined);
  assert.deepEqual(where.approvalStatus, { not: "REJECTED" });
});

test("parseExcludedIds: jen platná id, bez duplicit", () => {
  assert.deepEqual(parseExcludedIds("a1,b2,a1,,../x, c3"), ["a1", "b2"]);
  assert.deepEqual(parseExcludedIds(null), []);
});

// --- commonIssuerId ----------------------------------------------------------

test("commonIssuerId: společný fakturující jen když ho mají všechny řádky", () => {
  assert.equal(
    commonIssuerId([{ billingIssuerId: "i1" }, { billingIssuerId: "i1" }]),
    "i1",
  );
  assert.equal(
    commonIssuerId([{ billingIssuerId: "i1" }, { billingIssuerId: null }]),
    null,
  );
  assert.equal(
    commonIssuerId([{ billingIssuerId: "i1" }, { billingIssuerId: "i2" }]),
    null,
  );
  assert.equal(commonIssuerId([{ billingIssuerId: null }]), null);
  assert.equal(commonIssuerId([]), null);
});

// --- resolveShowAmounts (fail-closed gating sazeb) ---------------------------

test("resolveShowAmounts: junior (canViewRates=false) nikdy nevidí ceny, ani s amounts=1", () => {
  assert.equal(resolveShowAmounts(false, true), false);
  assert.equal(resolveShowAmounts(false, false), false);
});

test("resolveShowAmounts: oprávněný uživatel může ceny skrýt i zobrazit", () => {
  assert.equal(resolveShowAmounts(true, true), true);
  assert.equal(resolveShowAmounts(true, false), false);
});

// --- parseTimesheetScope -----------------------------------------------------

test("parseTimesheetScope: 'all' → all, cokoli jiného → billable (default)", () => {
  assert.equal(parseTimesheetScope("all"), "all");
  assert.equal(parseTimesheetScope("billable"), "billable");
  assert.equal(parseTimesheetScope(null), "billable");
  assert.equal(parseTimesheetScope(undefined), "billable");
  assert.equal(parseTimesheetScope("nonsense"), "billable");
});

// --- parseBoolean ------------------------------------------------------------

test("parseBoolean: 1/true/on → true", () => {
  assert.equal(parseBoolean("1"), true);
  assert.equal(parseBoolean("true"), true);
  assert.equal(parseBoolean("on"), true);
});

test("parseBoolean: prázdné/null → fallback", () => {
  assert.equal(parseBoolean(null), false);
  assert.equal(parseBoolean("", true), true);
  assert.equal(parseBoolean(undefined, true), true);
});

test("parseBoolean: 0/cokoli jiného → false", () => {
  assert.equal(parseBoolean("0"), false);
  assert.equal(parseBoolean("ne"), false);
});

// --- computeTimesheetTotals --------------------------------------------------

test("computeTimesheetTotals: prázdný seznam → nuly", () => {
  assert.deepEqual(computeTimesheetTotals([]), {
    count: 0,
    totalHours: 0,
    totalAmountCzk: 0,
  });
});

test("computeTimesheetTotals: sečte hodiny i částky", () => {
  const totals = computeTimesheetTotals([
    { hours: 1.5, amountCzk: 3000 },
    { hours: 2, amountCzk: 4000 },
  ]);
  assert.equal(totals.count, 2);
  assert.equal(totals.totalHours, 3.5);
  assert.equal(totals.totalAmountCzk, 7000);
});

test("computeTimesheetTotals: null hodnoty se počítají jako 0", () => {
  const totals = computeTimesheetTotals([
    { hours: null, amountCzk: null },
    { hours: 1, amountCzk: 1000 },
  ]);
  assert.equal(totals.totalHours, 1);
  assert.equal(totals.totalAmountCzk, 1000);
});

test("computeTimesheetTotals: string/Prisma Decimal vstup projde", () => {
  const totals = computeTimesheetTotals([
    { hours: "0.25", amountCzk: "500" },
    {
      hours: new Prisma.Decimal("0.75"),
      amountCzk: new Prisma.Decimal("1500"),
    },
  ]);
  assert.equal(totals.totalHours, 1);
  assert.equal(totals.totalAmountCzk, 2000);
});

test("computeTimesheetTotals: zaokrouhlí akumulovanou částku na 2 desetinná místa", () => {
  const totals = computeTimesheetTotals([
    { hours: 0.1, amountCzk: 0.1 },
    { hours: 0.2, amountCzk: 0.2 },
  ]);
  assert.equal(totals.totalAmountCzk, 0.3);
});
