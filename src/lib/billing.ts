import type { Prisma } from "@/generated/prisma/client";
import { ApprovalStatus, BillingStatus } from "@/generated/prisma/enums";
import { safeInternalRedirectPath } from "@/lib/form";
import { retainerPeriodBounds } from "@/lib/retainer-billing";
import { parseDateBoundary } from "@/lib/search-params";

/** "" = k fakturaci (default). */
export const BILLING_STATUS_FILTERS = ["", "DEFERRED", "INVOICED", "ALL"] as const;
export type BillingStatusFilter = (typeof BILLING_STATUS_FILTERS)[number];

/** Form / URL value of the "Fakturuje" selects that means the office's own profile. */
export const OFFICE_ISSUER_VALUE = "office";

export type BillingFilters = {
  subjectId: string;
  projectId: string;
  caseId: string;
  userId: string;
  dateFrom: string;
  dateTo: string;
  /** Fakturační měsíc "YYYY-MM" (billingPeriod ?? měsíc data práce); "" = všechny. */
  period: string;
  status: BillingStatusFilter;
  /** "" = kdokoli, OFFICE_ISSUER_VALUE = profil kanceláře, jinak id BillingIssuer. */
  issuerId: string;
};

// A work log is part of the billing basis ("k fakturaci") when it is billable,
// approved, and not yet invoiced. invoicedAt is set inside issueInvoice and
// cleared on cancel (F1), so already-invoiced logs drop out of the basis and
// can't be billed twice.
export const invoiceableWorkLogWhere: Prisma.WorkLogWhereInput = {
  archivedAt: null,
  billingStatus: BillingStatus.BILLABLE,
  approvalStatus: ApprovalStatus.APPROVED,
  invoicedAt: null,
};

// Approved billable work that already sits on an invoice (in-app or external).
export const invoicedWorkLogWhere: Prisma.WorkLogWhereInput = {
  archivedAt: null,
  billingStatus: BillingStatus.BILLABLE,
  approvalStatus: ApprovalStatus.APPROVED,
  invoicedAt: { not: null },
};

/** Base where of /billing and its export for the "Stav" filter. */
export function billingStatusWhere(
  status: BillingStatusFilter,
): Prisma.WorkLogWhereInput {
  switch (status) {
    case "DEFERRED":
      return { ...invoiceableWorkLogWhere, billingPeriod: { not: null } };
    case "INVOICED":
      return invoicedWorkLogWhere;
    case "ALL":
      return {
        archivedAt: null,
        billingStatus: BillingStatus.BILLABLE,
        approvalStatus: ApprovalStatus.APPROVED,
      };
    default:
      return invoiceableWorkLogWhere;
  }
}

export type BillingPeriod = { year: number; month: number };

/** "YYYY-MM" → year + month (1–12); anything else → null. */
export function parseBillingPeriod(
  value: string | null | undefined,
): BillingPeriod | null {
  if (!value || !/^\d{4}-\d{2}$/.test(value)) {
    return null;
  }
  const year = Number(value.slice(0, 4));
  const month = Number(value.slice(5, 7));
  return year >= 2000 && month >= 1 && month <= 12 ? { year, month } : null;
}

/** "YYYY-MM" of a UTC date (work dates and billing periods are UTC days). */
export function billingPeriodValue(date: Date): string {
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}`;
}

/** The period `delta` months away, as "YYYY-MM" (prev / next links, defer default). */
export function shiftBillingPeriod(period: BillingPeriod, delta: number): string {
  return billingPeriodValue(
    new Date(Date.UTC(period.year, period.month - 1 + delta, 1)),
  );
}

/** Month a work log is billed in: the override, else the month of the work. */
export function effectiveBillingPeriod(row: {
  billingPeriod: Date | null;
  workDate: Date;
}): string {
  return billingPeriodValue(row.billingPeriod ?? row.workDate);
}

/**
 * Work logs billed in the given month: deferred there explicitly, or worked
 * there and not deferred elsewhere.
 */
export function billingPeriodWhere(
  year: number,
  month: number,
): Prisma.WorkLogWhereInput {
  const range = retainerPeriodBounds(year, month);
  return {
    OR: [
      { billingPeriod: range },
      { billingPeriod: null, workDate: range },
    ],
  };
}

/**
 * Work logs billed in a month BEFORE the given one — what the exact-month
 * view of /billing would otherwise hide ("z dřívějších měsíců zbývá…").
 */
export function billingBeforePeriodWhere(
  year: number,
  month: number,
): Prisma.WorkLogWhereInput {
  const lt = retainerPeriodBounds(year, month).gte;
  return {
    OR: [
      { billingPeriod: { lt } },
      { billingPeriod: null, workDate: { lt } },
    ],
  };
}

/**
 * Value stored in WorkLog.billingPeriod when deferring to `target`: null
 * (no override) when the deferral is cleared or the target is the month the
 * work was done in anyway — so "Odloženo" never points at the log's own month.
 */
export function deferredBillingPeriod(
  target: BillingPeriod | null,
  workDate: Date,
): Date | null {
  if (!target) {
    return null;
  }
  const start = retainerPeriodBounds(target.year, target.month).gte;
  return billingPeriodValue(start) === billingPeriodValue(workDate) ? null : start;
}

// Work logs that still await an approval decision ("ke schválení").
export const pendingApprovalWorkLogWhere: Prisma.WorkLogWhereInput = {
  archivedAt: null,
  billingStatus: { not: BillingStatus.INTERNAL_NON_BILLABLE },
  approvalStatus: {
    in: [
      ApprovalStatus.DRAFT,
      ApprovalStatus.SUBMITTED,
      ApprovalStatus.ADJUSTED,
    ],
  },
};

export const billingWorkLogInclude = {
  subject: { select: { name: true } },
  project: { select: { name: true } },
  case: { select: { name: true, fileNumber: true } },
  user: { select: { name: true } },
  billingIssuer: { select: { id: true, legalName: true } },
} satisfies Prisma.WorkLogInclude;

// Shared row shape for every billing surface (list, approvals, export) so the
// displayed/exported columns can't drift apart.
export type BillingWorkLog = Prisma.WorkLogGetPayload<{
  include: typeof billingWorkLogInclude;
}>;

// Upper bound on rows loaded into a single page / export to keep memory and
// DOM size bounded. When a query hits this cap, surface a notice rather than
// silently truncating.
export const BILLING_ROW_LIMIT = 2000;

export function readBillingFilters(
  get: (key: string) => string,
): BillingFilters {
  return {
    subjectId: get("subjectId"),
    projectId: get("projectId"),
    caseId: get("caseId"),
    userId: get("userId"),
    dateFrom: get("dateFrom"),
    dateTo: get("dateTo"),
    period: parseBillingPeriod(get("period")) ? get("period") : "",
    status: BILLING_STATUS_FILTERS.find((value) => value === get("status")) ?? "",
    issuerId: get("issuerId").trim(),
  };
}

export function billingFilterWhere(
  filters: BillingFilters,
): Prisma.WorkLogWhereInput {
  const gte = parseDateBoundary(filters.dateFrom, false);
  const lte = parseDateBoundary(filters.dateTo, true);
  const period = parseBillingPeriod(filters.period);
  return {
    ...(period ? billingPeriodWhere(period.year, period.month) : {}),
    ...(filters.issuerId
      ? {
          billingIssuerId:
            filters.issuerId === OFFICE_ISSUER_VALUE ? null : filters.issuerId,
        }
      : {}),
    ...(filters.subjectId ? { subjectId: filters.subjectId } : {}),
    ...(filters.projectId ? { projectId: filters.projectId } : {}),
    ...(filters.caseId ? { caseId: filters.caseId } : {}),
    ...(filters.userId ? { userId: filters.userId } : {}),
    ...(gte || lte
      ? {
          workDate: {
            ...(gte ? { gte } : {}),
            ...(lte ? { lte } : {}),
          },
        }
      : {}),
  };
}

// Expected refusals of the /billing group actions (and "Vrátit ke schválení"
// on the work-log detail). The action redirects back with ?billingError=<code>
// and the page prints the text — a thrown error would only show the generic
// error page, and the user has to know why nothing happened.
export const billingActionMessages = {
  selection: "Vyberte alespoň jednu položku (najednou nejvýše 500).",
  stale:
    "Některé vybrané položky už nelze změnit – byly mezitím vyfakturovány, vráceny ke schválení nebo k nim nemáte oprávnění. Zkontrolujte výběr a zkuste to znovu.",
  draftInvoice:
    "Některý z výkazů je na rozpracované faktuře. Nejprve ji vystavte nebo smažte (Faktury).",
  period: "Neplatný fakturační měsíc.",
  issuer: "Vybraný fakturující subjekt nenalezen nebo je archivovaný.",
  mixedIssuers:
    "Vybrané výkazy mají různé fakturující. Označte je jako vyfakturované po skupinách.",
  client:
    "Některý z vybraných výkazů nepatří tomuto klientovi nebo jej nelze fakturovat.",
  unpriced:
    "Výkaz bez hodinové sazby a s nulovými hodinami nelze automaticky nacenit.",
  date: "Neplatné datum vystavení.",
} as const;

export type BillingActionCode = keyof typeof billingActionMessages;

export class BillingActionError extends Error {
  constructor(public readonly code: BillingActionCode) {
    super(billingActionMessages[code]);
  }
}

export function billingActionMessage(code: string): string | null {
  return Object.hasOwn(billingActionMessages, code)
    ? billingActionMessages[code as BillingActionCode]
    : null;
}

/**
 * Where a billing form action returns to: the validated `returnTo` (same
 * origin only, default /billing) with the result of THIS action — a previous
 * billingError is always dropped, a new one is appended.
 */
export function billingReturnPath(returnTo: unknown, error?: BillingActionCode): string {
  const url = new URL(
    safeInternalRedirectPath(returnTo, "/billing"),
    "https://law-office.invalid",
  );
  url.searchParams.delete("billingError");
  if (error) {
    url.searchParams.set("billingError", error);
  }
  return `${url.pathname}${url.search}`;
}
