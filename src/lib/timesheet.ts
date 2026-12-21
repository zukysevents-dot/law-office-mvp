// Pure helpers for the client-facing work timesheet (print → PDF). No DB /
// Prisma client import — structurally typed and unit-testable. The page builds
// the visibility-gated query; these only shape config + totals.

import type { Prisma } from "@/generated/prisma/client";
import { ApprovalStatus, BillingStatus } from "@/generated/prisma/enums";
import { parseDateBoundary } from "@/lib/search-params";

// Which work-logs a client timesheet lists.
//   billable — what the client sees on the report: billable work plus visible
//              write-offs (listed with 0 Kč) — default
//   all      — every logged item in scope (incl. internal / non-billable)
export type TimesheetScope = "billable" | "all";

export function parseTimesheetScope(
  value: string | null | undefined,
): TimesheetScope {
  return value === "all" ? "all" : "billable";
}

//   any      — everything except rejected work — default
//   approved — only approved work
export type TimesheetApproval = "any" | "approved";
export type TimesheetInvoiced = "any" | "no" | "yes";

// Most rows one report prints / exports; the page warns when it is reached.
export const TIMESHEET_ROW_LIMIT = 1000;

export type TimesheetFilters = {
  subjectId: string;
  projectId: string;
  caseId: string;
  userId: string;
  legalArea: string;
  dateFrom: string;
  dateTo: string;
  scope: TimesheetScope;
  approval: TimesheetApproval;
  invoiced: TimesheetInvoiced;
  /** Rows left out by hand ("Vynechat"). */
  exclude: string[];
};

// shortcut: vynechané řádky žijí v URL (čárkami oddělená id), strop 100 kvůli
// délce adresy; víc nebo trvalé vynechání = uložený výkaz (model ClientReport).
const MAX_EXCLUDED = 100;

export function parseExcludedIds(value: string | null | undefined): string[] {
  const ids = (value ?? "")
    .split(",")
    .filter((id) => /^[A-Za-z0-9_-]{1,40}$/.test(id));
  return [...new Set(ids)].slice(0, MAX_EXCLUDED);
}

export function readTimesheetFilters(
  get: (key: string) => string,
): TimesheetFilters {
  const invoiced = get("invoiced");
  return {
    subjectId: get("subjectId"),
    projectId: get("projectId"),
    caseId: get("caseId"),
    userId: get("userId"),
    legalArea: get("legalArea"),
    dateFrom: get("dateFrom"),
    dateTo: get("dateTo"),
    scope: parseTimesheetScope(get("scope")),
    approval: get("approval") === "approved" ? "approved" : "any",
    invoiced: invoiced === "no" || invoiced === "yes" ? invoiced : "any",
    exclude: parseExcludedIds(get("exclude")),
  };
}

// Filter part of the report query; the caller ANDs it with
// workLogVisibilityWhere(user). Shared by the page and the Excel export so both
// always list the same rows.
export function timesheetWhere(
  filters: TimesheetFilters,
): Prisma.WorkLogWhereInput {
  // Malformed dates yield undefined (filter skipped), never a Prisma error.
  const gte = parseDateBoundary(filters.dateFrom, false);
  const lte = parseDateBoundary(filters.dateTo, true);
  return {
    archivedAt: null,
    ...(filters.subjectId ? { subjectId: filters.subjectId } : {}),
    ...(filters.projectId ? { projectId: filters.projectId } : {}),
    ...(filters.caseId ? { caseId: filters.caseId } : {}),
    ...(filters.userId ? { userId: filters.userId } : {}),
    ...(filters.legalArea ? { legalArea: filters.legalArea } : {}),
    ...(filters.scope === "billable"
      ? {
          billingStatus: {
            in: [BillingStatus.BILLABLE, BillingStatus.VISIBLE_WRITE_OFF],
          },
        }
      : {}),
    // Zamítnutý výkaz si drží billingStatus BILLABLE, proto ho vyřazuje až
    // stav schválení.
    approvalStatus:
      filters.approval === "approved"
        ? ApprovalStatus.APPROVED
        : { not: ApprovalStatus.REJECTED },
    ...(filters.invoiced === "yes" ? { invoicedAt: { not: null } } : {}),
    ...(filters.invoiced === "no" ? { invoicedAt: null } : {}),
    ...(gte || lte
      ? {
          workDate: {
            ...(gte ? { gte } : {}),
            ...(lte ? { lte } : {}),
          },
        }
      : {}),
    ...(filters.exclude.length > 0 ? { id: { notIn: filters.exclude } } : {}),
  };
}

// The issuer all listed rows are billed by ("Fakturuje" on the work log), or
// null when they differ or none is set — the default of the "Vystavuje" select.
export function commonIssuerId(
  rows: Array<{ billingIssuerId: string | null }>,
): string | null {
  const first = rows[0]?.billingIssuerId ?? null;
  return first && rows.every((row) => row.billingIssuerId === first)
    ? first
    : null;
}

// Klientský výkaz zásadně neuvádí konkrétní jméno pracovníka, jen pozici.
export function timesheetPositionLabel(role: string | null | undefined): string {
  switch (role) {
    case "ADMIN":
    case "PARTNER":
      return "Partner";
    case "LAWYER":
      return "Advokát";
    case "TRAINEE":
      return "Koncipient";
    case "INTERN":
      return "Student";
    default:
      return "—";
  }
}

// "1"/"true"/"on" → true. Used for the show-amounts toggle (server still gates
// it behind canViewRates, so a hand-edited URL can never reveal pricing).
export function parseBoolean(
  value: string | null | undefined,
  fallback = false,
): boolean {
  if (value == null || value === "") {
    return fallback;
  }
  return value === "1" || value === "true" || value === "on";
}

/**
 * Whether the timesheet may show rates/amounts. Fail-closed invariant: the
 * `amounts` URL toggle can only HIDE pricing, never reveal it — a role without
 * canViewRates always gets false regardless of the request.
 */
export function resolveShowAmounts(
  canViewRates: boolean,
  amountsRequested: boolean,
): boolean {
  return canViewRates && amountsRequested;
}

type TimesheetRow = {
  hours: Prisma.Decimal | number | string | null;
  amountCzk: Prisma.Decimal | number | string | null;
};

export type TimesheetTotals = {
  count: number;
  totalHours: number;
  totalAmountCzk: number;
};

function toNumber(value: TimesheetRow["hours"]): number {
  if (value == null) {
    return 0;
  }
  const n = Number(value.toString());
  return Number.isFinite(n) ? n : 0;
}

/** Sum hours and amounts across the listed work-logs. Pure. */
export function computeTimesheetTotals(rows: TimesheetRow[]): TimesheetTotals {
  let totalHours = 0;
  let totalAmountCzk = 0;
  for (const row of rows) {
    totalHours += toNumber(row.hours);
    totalAmountCzk += toNumber(row.amountCzk);
  }
  // Guard accumulated float drift on the money total (2 decimals is canonical).
  totalAmountCzk = Math.round(totalAmountCzk * 100) / 100;
  return { count: rows.length, totalHours, totalAmountCzk };
}
