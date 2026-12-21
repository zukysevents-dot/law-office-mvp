import assert from "node:assert/strict";
import { test } from "node:test";

import {
  billingFilterWhere,
  billingActionMessage,
  billingBeforePeriodWhere,
  billingPeriodWhere,
  billingReturnPath,
  billingStatusWhere,
  deferredBillingPeriod,
  effectiveBillingPeriod,
  invoiceableWorkLogWhere,
  OFFICE_ISSUER_VALUE,
  parseBillingPeriod,
  readBillingFilters,
  shiftBillingPeriod,
  type BillingFilters,
} from "./billing";

function filters(o: Partial<BillingFilters> = {}): BillingFilters {
  return {
    subjectId: "",
    projectId: "",
    caseId: "",
    userId: "",
    dateFrom: "",
    dateTo: "",
    period: "",
    status: "",
    issuerId: "",
    ...o,
  };
}

test("billingFilterWhere: no filters → empty where", () => {
  assert.deepEqual(billingFilterWhere(filters()), {});
});

test("billingFilterWhere: scalar filters map to equality clauses", () => {
  assert.deepEqual(billingFilterWhere(filters({ subjectId: "s1", userId: "u1" })), {
    subjectId: "s1",
    userId: "u1",
  });
});

type DateRange = { gte?: Date; lte?: Date } | undefined;

test("billingFilterWhere: valid dates produce UTC day-boundary range", () => {
  const wd = billingFilterWhere(filters({ dateFrom: "2026-01-01", dateTo: "2026-01-31" }))
    .workDate as DateRange;
  assert.equal(wd?.gte?.toISOString(), "2026-01-01T00:00:00.000Z");
  assert.equal(wd?.lte?.toISOString(), "2026-01-31T23:59:59.999Z");
});

test("billingFilterWhere: dateFrom only → gte only, no lte", () => {
  const wd = billingFilterWhere(filters({ dateFrom: "2026-01-01" })).workDate as DateRange;
  assert.equal(wd?.gte?.toISOString(), "2026-01-01T00:00:00.000Z");
  assert.equal(wd?.lte, undefined);
});

test("billingFilterWhere: malformed date is dropped, not passed to Prisma", () => {
  assert.deepEqual(billingFilterWhere(filters({ dateFrom: "garbage" })), {});
});

test("readBillingFilters: reads each key, defaults to empty string", () => {
  const source: Record<string, string> = { subjectId: "s1", dateTo: "2026-02-01" };
  const f = readBillingFilters((k) => source[k] ?? "");
  assert.equal(f.subjectId, "s1");
  assert.equal(f.dateTo, "2026-02-01");
  assert.equal(f.projectId, "");
});

test("readBillingFilters: neplatný měsíc a stav se zahodí", () => {
  const read = (source: Record<string, string>) =>
    readBillingFilters((k) => source[k] ?? "");
  assert.equal(read({ period: "2026-12" }).period, "2026-12");
  assert.equal(read({ period: "2026-13" }).period, "");
  assert.equal(read({ period: "prosinec" }).period, "");
  assert.equal(read({ status: "INVOICED" }).status, "INVOICED");
  assert.equal(read({ status: "nope" }).status, "");
});

test("billingPeriodWhere: odložené do měsíce NEBO odpracované v něm bez odkladu", () => {
  const range = {
    gte: new Date("2026-12-01T00:00:00.000Z"),
    lt: new Date("2027-01-01T00:00:00.000Z"),
  };
  assert.deepEqual(billingPeriodWhere(2026, 12), {
    OR: [{ billingPeriod: range }, { billingPeriod: null, workDate: range }],
  });
  assert.deepEqual(
    billingFilterWhere(filters({ period: "2026-12" })),
    billingPeriodWhere(2026, 12),
  );
});

test("billingBeforePeriodWhere: vše, co patří do dřívějšího fakturačního měsíce", () => {
  const lt = new Date("2026-12-01T00:00:00.000Z");
  assert.deepEqual(billingBeforePeriodWhere(2026, 12), {
    OR: [{ billingPeriod: { lt } }, { billingPeriod: null, workDate: { lt } }],
  });
});

test("billingFilterWhere: fakturující – kancelář je null, jinak id", () => {
  assert.deepEqual(billingFilterWhere(filters({ issuerId: OFFICE_ISSUER_VALUE })), {
    billingIssuerId: null,
  });
  assert.deepEqual(billingFilterWhere(filters({ issuerId: "i1" })), {
    billingIssuerId: "i1",
  });
});

test("billingStatusWhere: výchozí k fakturaci, odložené, vyfakturované, vše", () => {
  assert.equal(billingStatusWhere(""), invoiceableWorkLogWhere);
  assert.deepEqual(billingStatusWhere("DEFERRED"), {
    ...invoiceableWorkLogWhere,
    billingPeriod: { not: null },
  });
  assert.deepEqual(billingStatusWhere("INVOICED").invoicedAt, { not: null });
  assert.equal("invoicedAt" in billingStatusWhere("ALL"), false);
});

test("fakturační měsíc: parsování, posun přes rok, efektivní měsíc", () => {
  assert.deepEqual(parseBillingPeriod("2026-12"), { year: 2026, month: 12 });
  assert.equal(parseBillingPeriod("2026-00"), null);
  assert.equal(parseBillingPeriod(""), null);
  assert.equal(shiftBillingPeriod({ year: 2026, month: 12 }, 1), "2027-01");
  assert.equal(shiftBillingPeriod({ year: 2027, month: 1 }, -1), "2026-12");
  const workDate = new Date("2026-12-31T00:00:00.000Z");
  assert.equal(effectiveBillingPeriod({ billingPeriod: null, workDate }), "2026-12");
  assert.equal(
    effectiveBillingPeriod({
      billingPeriod: new Date("2027-01-01T00:00:00.000Z"),
      workDate,
    }),
    "2027-01",
  );
});

test("deferredBillingPeriod: první den cílového měsíce, vlastní měsíc = bez odkladu", () => {
  const workDate = new Date("2026-12-15T00:00:00.000Z");
  assert.equal(
    deferredBillingPeriod({ year: 2027, month: 1 }, workDate)?.toISOString(),
    "2027-01-01T00:00:00.000Z",
  );
  assert.equal(deferredBillingPeriod({ year: 2026, month: 12 }, workDate), null);
  assert.equal(deferredBillingPeriod(null, workDate), null);
});

test("billingReturnPath: jen interní cesta, stará chyba pryč, nová přidaná", () => {
  assert.equal(billingReturnPath(null), "/billing");
  assert.equal(billingReturnPath("https://evil.example/x"), "/billing");
  assert.equal(billingReturnPath("//evil.example/x"), "/billing");
  assert.equal(
    billingReturnPath("/billing?period=2026-12&billingError=stale"),
    "/billing?period=2026-12",
  );
  assert.equal(
    billingReturnPath("/billing?period=2026-12", "draftInvoice"),
    "/billing?period=2026-12&billingError=draftInvoice",
  );
  assert.equal(billingReturnPath("/work-logs/abc", "stale"), "/work-logs/abc?billingError=stale");
  assert.equal(typeof billingActionMessage("stale"), "string");
  assert.equal(billingActionMessage("toString"), null);
  assert.equal(billingActionMessage("<script>"), null);
});
