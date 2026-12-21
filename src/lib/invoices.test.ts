import assert from "node:assert/strict";
import { test } from "node:test";

import { InvoiceStatus, VatMode } from "@/generated/prisma/enums";

import {
  areLockedWorkLogsInvoiceable,
  formatInvoiceNumber,
  invoiceDisplayNumber,
  invoiceIssuerName,
  invoiceLineWorkLogIds,
  invoicePaidSummary,
  isDraft,
  isPastDue,
  normalizeInvoiceMatter,
  resolvePaidStatus,
  statusAfterPaymentRemoval,
  vatModeForProfile,
} from "./invoices";

const ORG = "org-a";
const invoiceableWorkLog = (id: string) => ({
  id,
  organizationId: ORG,
  archivedAt: null,
  billingStatus: "BILLABLE" as const,
  approvalStatus: "APPROVED" as const,
  invoicedAt: null,
});

test("areLockedWorkLogsInvoiceable: accepts the exact locked invoiceable set", () => {
  assert.equal(
    areLockedWorkLogsInvoiceable(
      [invoiceableWorkLog("wl-1"), invoiceableWorkLog("wl-2")],
      ["wl-1", "wl-2"],
      ORG,
    ),
    true,
  );
});

test("areLockedWorkLogsInvoiceable: rejects changed state after acquiring locks", () => {
  const base = invoiceableWorkLog("wl-1");
  assert.equal(
    areLockedWorkLogsInvoiceable(
      [{ ...base, approvalStatus: "REJECTED" }],
      [base.id],
      ORG,
    ),
    false,
  );
  assert.equal(
    areLockedWorkLogsInvoiceable(
      [{ ...base, invoicedAt: new Date() }],
      [base.id],
      ORG,
    ),
    false,
  );
  assert.equal(
    areLockedWorkLogsInvoiceable(
      [{ ...base, archivedAt: new Date() }],
      [base.id],
      ORG,
    ),
    false,
  );
});

test("areLockedWorkLogsInvoiceable: rejects missing, duplicate and cross-org rows", () => {
  const row = invoiceableWorkLog("wl-1");
  assert.equal(areLockedWorkLogsInvoiceable([], [row.id], ORG), false);
  assert.equal(
    areLockedWorkLogsInvoiceable([row], [row.id, row.id], ORG),
    false,
  );
  assert.equal(
    areLockedWorkLogsInvoiceable(
      [{ ...row, organizationId: "org-b" }],
      [row.id],
      ORG,
    ),
    false,
  );
});

test("invoiceLineWorkLogIds: accepts one unique source work-log per line", () => {
  assert.deepEqual(
    invoiceLineWorkLogIds([{ workLogId: "wl-1" }, { workLogId: "wl-2" }]),
    ["wl-1", "wl-2"],
  );
});

test("invoiceLineWorkLogIds: rejects detached and duplicate invoice lines", () => {
  assert.equal(invoiceLineWorkLogIds([{ workLogId: null }]), null);
  assert.equal(
    invoiceLineWorkLogIds([{ workLogId: "wl-1" }, { workLogId: "wl-1" }]),
    null,
  );
});

// --- formatInvoiceNumber -----------------------------------------------------

test("formatInvoiceNumber: no prefix → ROK_MĚSÍC_pořadové (seq na 4 místa)", () => {
  assert.equal(formatInvoiceNumber("", 2026, 6, 1), "2026_06_0001");
  assert.equal(formatInvoiceNumber("", 2026, 12, 42), "2026_12_0042");
});

test("formatInvoiceNumber: prefix se předřadí (AK_ROK_MĚSÍC_pořadové)", () => {
  assert.equal(formatInvoiceNumber("AK", 2026, 6, 7), "AK_2026_06_0007");
  assert.equal(formatInvoiceNumber("  AK  ", 2026, 1, 7), "AK_2026_01_0007");
});

test("formatInvoiceNumber: seq > 9999 se neořezává", () => {
  // padStart jen doplňuje, nikdy nekrátí — velké řady musí přežít celé.
  assert.equal(formatInvoiceNumber("", 2026, 6, 12345), "2026_06_12345");
});

test("formatInvoiceNumber: měsíc se doplní na 2 místa", () => {
  assert.equal(formatInvoiceNumber("AK", 2026, 9, 9999), "AK_2026_09_9999");
  assert.equal(formatInvoiceNumber("AK", 2026, 10, 10000), "AK_2026_10_10000");
});

// --- vatModeForProfile -------------------------------------------------------

test("vatModeForProfile: VAT payer → PAYER", () => {
  assert.equal(vatModeForProfile(true), VatMode.PAYER);
});

test("vatModeForProfile: non payer → NON_PAYER", () => {
  assert.equal(vatModeForProfile(false), VatMode.NON_PAYER);
});

test("vatModeForProfile: null/undefined fail-safe to NON_PAYER", () => {
  // Fail-safe: never charge VAT we shouldn't when the profile flag is unknown.
  assert.equal(vatModeForProfile(null), VatMode.NON_PAYER);
  assert.equal(vatModeForProfile(undefined), VatMode.NON_PAYER);
});

// --- isDraft -----------------------------------------------------------------

test("isDraft: only DRAFT is editable", () => {
  assert.equal(isDraft("DRAFT"), true);
  assert.equal(isDraft("ISSUED"), false);
});

test("isDraft: later statuses and unknown values are not drafts", () => {
  assert.equal(isDraft("PAID"), false);
  assert.equal(isDraft("CANCELLED"), false);
  assert.equal(isDraft(""), false);
});

// --- resolvePaidStatus -------------------------------------------------------

test("resolvePaidStatus: partial payment stays PARTIALLY_PAID", () => {
  // 5000 paid out of 24200 owed — invoice is not yet covered.
  assert.equal(resolvePaidStatus(24200, 5000), InvoiceStatus.PARTIALLY_PAID);
});

test("resolvePaidStatus: exact full amount flips to PAID (boundary)", () => {
  // paidCzk === totalCzk must count as fully paid (>= boundary).
  assert.equal(resolvePaidStatus(24200, 24200), InvoiceStatus.PAID);
});

test("resolvePaidStatus: overpayment is still PAID", () => {
  // Overpayment (25000 > 24200) must not regress to PARTIALLY_PAID.
  assert.equal(resolvePaidStatus(24200, 25000), InvoiceStatus.PAID);
});

test("statusAfterPaymentRemoval: bez úhrad zpět na ISSUED, jinak podle součtu", () => {
  assert.equal(statusAfterPaymentRemoval(24200, 0), InvoiceStatus.ISSUED);
  assert.equal(statusAfterPaymentRemoval(24200, 5000), InvoiceStatus.PARTIALLY_PAID);
  // Smazána jedna ze dvou úhrad, zbylá fakturu stále kryje.
  assert.equal(statusAfterPaymentRemoval(24200, 24200), InvoiceStatus.PAID);
});

test("invoicePaidSummary: součet úhrad a zbytek, přeplatek není záporný zbytek", () => {
  assert.deepEqual(
    invoicePaidSummary({
      totalCzk: "1000.10",
      payments: [{ amountCzk: "300.05" }, { amountCzk: 200 }],
    }),
    { paid: 500.05, remaining: 500.05 },
  );
  assert.deepEqual(
    invoicePaidSummary({ totalCzk: 100, payments: [{ amountCzk: 150 }] }),
    { paid: 150, remaining: 0 },
  );
});

test("invoiceDisplayNumber: číslo z řady, jinak externí číslo, externí bez čísla, koncept null", () => {
  const base = { number: null, external: false, externalNumber: null };
  assert.equal(invoiceDisplayNumber({ ...base, number: "AK_2026_12_0001" }), "AK_2026_12_0001");
  assert.equal(
    invoiceDisplayNumber({ ...base, external: true, externalNumber: "FV-77" }),
    "FV-77",
  );
  assert.equal(invoiceDisplayNumber({ ...base, external: true }), "Externí faktura");
  assert.equal(invoiceDisplayNumber(base), null);
});

test("invoiceIssuerName: zvolený subjekt, jinak zmrazený dodavatel, jinak kancelář", () => {
  assert.equal(
    invoiceIssuerName({ issuer: { legalName: "JUDr. Nová" }, supplierSnapshot: null }),
    "JUDr. Nová",
  );
  assert.equal(
    invoiceIssuerName({ issuer: null, supplierSnapshot: { legalName: "AK s.r.o." } }),
    "AK s.r.o.",
  );
  assert.equal(invoiceIssuerName({ issuer: null, supplierSnapshot: null }), "Kancelář");
});

test("resolvePaidStatus: tiny partial payment is PARTIALLY_PAID", () => {
  // Smallest meaningful partial payment must not be rounded up to PAID.
  assert.equal(resolvePaidStatus(100, 0.01), InvoiceStatus.PARTIALLY_PAID);
});

// --- isPastDue ---------------------------------------------------------------

const NOW = new Date("2026-06-26T12:00:00.000Z");
const YESTERDAY = new Date("2026-06-25T12:00:00.000Z");
const TOMORROW = new Date("2026-06-27T12:00:00.000Z");

test("isPastDue: issued invoice past its due date is overdue", () => {
  assert.equal(
    isPastDue({ dueDate: YESTERDAY, status: InvoiceStatus.ISSUED }, NOW),
    true,
  );
});

test("isPastDue: SENT and PARTIALLY_PAID can also be overdue", () => {
  assert.equal(
    isPastDue({ dueDate: YESTERDAY, status: InvoiceStatus.SENT }, NOW),
    true,
  );
  assert.equal(
    isPastDue({ dueDate: YESTERDAY, status: InvoiceStatus.PARTIALLY_PAID }, NOW),
    true,
  );
});

test("isPastDue: future due date is not overdue", () => {
  assert.equal(
    isPastDue({ dueDate: TOMORROW, status: InvoiceStatus.ISSUED }, NOW),
    false,
  );
});

test("isPastDue: due exactly now is not yet past due (strict boundary)", () => {
  assert.equal(
    isPastDue({ dueDate: NOW, status: InvoiceStatus.ISSUED }, NOW),
    false,
  );
});

test("isPastDue: PAID and CANCELLED are never overdue", () => {
  assert.equal(
    isPastDue({ dueDate: YESTERDAY, status: InvoiceStatus.PAID }, NOW),
    false,
  );
  assert.equal(
    isPastDue({ dueDate: YESTERDAY, status: InvoiceStatus.CANCELLED }, NOW),
    false,
  );
});

test("isPastDue: a draft with no due date is never overdue", () => {
  assert.equal(
    isPastDue({ dueDate: null, status: InvoiceStatus.DRAFT }, NOW),
    false,
  );
});

test("normalizeInvoiceMatter: projekt a případ musí patřit klientovi", () => {
  const projects = [
    { id: "pA", mainSubjectId: "A" },
    { id: "pA2", mainSubjectId: "A" },
    { id: "pB", mainSubjectId: "B" },
  ];
  const cases = [
    { id: "cA", projectId: "pA", mainSubjectId: "A" },
    { id: "cA2", projectId: "pA2", mainSubjectId: "A" },
    { id: "cB", projectId: "pB", mainSubjectId: "B" },
  ];
  // Cizí projekt zahodí projekt i případ.
  assert.deepEqual(
    normalizeInvoiceMatter({ subjectId: "A", projectId: "pB", caseId: "cB" }, projects, cases),
    { projectId: "", caseId: "" },
  );
  // Případ z jiného projektu zahodí jen případ.
  assert.deepEqual(
    normalizeInvoiceMatter({ subjectId: "A", projectId: "pA", caseId: "cA2" }, projects, cases),
    { projectId: "pA", caseId: "" },
  );
  // Případ bez projektu doplní projekt.
  assert.deepEqual(
    normalizeInvoiceMatter({ subjectId: "A", projectId: "", caseId: "cA2" }, projects, cases),
    { projectId: "pA2", caseId: "cA2" },
  );
  // Případ cizího klienta bez projektu se zahodí.
  assert.deepEqual(
    normalizeInvoiceMatter({ subjectId: "A", projectId: "", caseId: "cB" }, projects, cases),
    { projectId: "", caseId: "" },
  );
  // Neznámá ID ani chybějící klient nic nepropustí.
  assert.deepEqual(
    normalizeInvoiceMatter({ subjectId: "A", projectId: "nope", caseId: "" }, projects, cases),
    { projectId: "", caseId: "" },
  );
  assert.deepEqual(
    normalizeInvoiceMatter({ subjectId: "", projectId: "pA", caseId: "cA" }, projects, cases),
    { projectId: "", caseId: "" },
  );
  assert.deepEqual(
    normalizeInvoiceMatter({ subjectId: "A", projectId: "pA", caseId: "cA" }, projects, cases),
    { projectId: "pA", caseId: "cA" },
  );
});

test("normalizeInvoiceMatter: další klient spisu (více klientů na případu)", () => {
  // Projekt pA hlavního klienta A; klient C má výkazy na případu cA2 a klient
  // D přímo na projektu pA.
  const projects = [
    { id: "pA", mainSubjectId: "A", clientSubjectIds: ["D"] },
    { id: "pB", mainSubjectId: "B" },
  ];
  const cases = [
    { id: "cA1", projectId: "pA", mainSubjectId: "A" },
    { id: "cA2", projectId: "pA", mainSubjectId: "A", clientSubjectIds: ["C"] },
  ];
  assert.deepEqual(
    normalizeInvoiceMatter({ subjectId: "C", projectId: "pA", caseId: "cA2" }, projects, cases),
    { projectId: "pA", caseId: "cA2" },
  );
  assert.deepEqual(
    normalizeInvoiceMatter({ subjectId: "C", projectId: "", caseId: "cA2" }, projects, cases),
    { projectId: "pA", caseId: "cA2" },
  );
  // Případ, na kterém klient C nic nemá, se zahodí; projekt zůstane.
  assert.deepEqual(
    normalizeInvoiceMatter({ subjectId: "C", projectId: "pA", caseId: "cA1" }, projects, cases),
    { projectId: "pA", caseId: "" },
  );
  assert.deepEqual(
    normalizeInvoiceMatter({ subjectId: "D", projectId: "pA", caseId: "" }, projects, cases),
    { projectId: "pA", caseId: "" },
  );
  // Klient, který spisu nepatří, neprojde.
  assert.deepEqual(
    normalizeInvoiceMatter({ subjectId: "C", projectId: "pB", caseId: "" }, projects, cases),
    { projectId: "", caseId: "" },
  );
});
