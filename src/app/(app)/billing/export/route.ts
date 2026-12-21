import type { NextRequest } from "next/server";

import { ModuleKey } from "@/generated/prisma/enums";
import { getCurrentUser } from "@/lib/auth";
import { assertModuleEnabled } from "@/lib/entitlements";
import {
  billingFilterWhere,
  billingStatusWhere,
  billingWorkLogInclude,
  effectiveBillingPeriod,
  parseBillingPeriod,
  readBillingFilters,
  type BillingWorkLog,
} from "@/lib/billing";
import { csvCell, csvNumber } from "@/lib/export/csv";
import {
  buildXlsx,
  productFormula,
  xlsxResponse,
  type XlsxColumn,
} from "@/lib/export/xlsx";
import { formatCaseLabel, formatDateUtc } from "@/lib/format";
import { getPrisma } from "@/lib/prisma";
import { formatRetainerPeriod } from "@/lib/retainer-billing";
import {
  andWhere,
  assertCanManageInvoices,
  workLogVisibilityWhere,
} from "@/lib/permissions";
import { canAccessModule } from "@/lib/module-access.server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const HEADERS = [
  "Datum",
  "Klient",
  "Projekt",
  "Případ",
  "Pracovník",
  "Hodiny",
  "Sazba",
  "Částka (CZK)",
  "Právní oblast",
  "Popis",
  "Fakturuje",
  "Stav",
  "Fakturační období",
];

// Same three columns in CSV and XLSX: who invoices the log, where it stands
// and the month it is billed in (deferred month, else the month of the work).
function billingColumns(row: BillingWorkLog, officeIssuerName: string) {
  const period = parseBillingPeriod(effectiveBillingPeriod(row));
  return {
    issuer: row.billingIssuer?.legalName ?? officeIssuerName,
    status: row.invoicedAt
      ? "Vyfakturováno"
      : row.billingPeriod
        ? "Odloženo"
        : "K fakturaci",
    period: period ? formatRetainerPeriod(period.year, period.month) : "",
  };
}

function toNumber(value: unknown) {
  if (value === null || value === undefined) {
    return null;
  }
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function buildCsv(rows: BillingWorkLog[], officeIssuerName: string) {
  const lines = [HEADERS.map(csvCell).join(";")];
  for (const row of rows) {
    const billing = billingColumns(row, officeIssuerName);
    lines.push(
      [
        formatDateUtc(row.workDate),
        row.subject?.name ?? "",
        row.project?.name ?? "",
        formatCaseLabel(row.case, ""),
        row.user?.name ?? "",
        csvNumber(toNumber(row.hours)),
        csvNumber(toNumber(row.hourlyRate)),
        csvNumber(toNumber(row.amountCzk)),
        row.legalArea ?? "",
        row.description ?? "",
        billing.issuer,
        billing.status,
        billing.period,
      ]
        .map((cell) => csvCell(String(cell)))
        .join(";"),
    );
  }
  // UTF-8 BOM so Excel (cs-CZ) detects encoding correctly.
  return `﻿${lines.join("\r\n")}`;
}

const XLSX_COLUMNS: XlsxColumn[] = [
  { header: "Datum", key: "date", width: 12 },
  { header: "Klient", key: "subject", width: 28 },
  { header: "Projekt", key: "project", width: 24 },
  { header: "Případ", key: "case", width: 24 },
  { header: "Pracovník", key: "user", width: 20 },
  { header: "Hodiny", key: "hours", width: 10, numFmt: "0.00", sum: true },
  { header: "Sazba", key: "rate", width: 12, numFmt: "#,##0.00" },
  {
    header: "Částka (CZK)",
    key: "amount",
    width: 14,
    numFmt: "#,##0.00",
    sum: true,
  },
  { header: "Právní oblast", key: "legalArea", width: 18 },
  { header: "Popis", key: "description", width: 40 },
  { header: "Fakturuje", key: "issuer", width: 26 },
  { header: "Stav", key: "status", width: 16 },
  { header: "Fakturační období", key: "period", width: 18 },
];

function buildBillingXlsx(rows: BillingWorkLog[], officeIssuerName: string) {
  return buildXlsx(
    XLSX_COLUMNS,
    rows.map((row) => ({
      date: formatDateUtc(row.workDate),
      subject: row.subject?.name ?? "",
      project: row.project?.name ?? "",
      case: formatCaseLabel(row.case, ""),
      user: row.user?.name ?? "",
      hours: toNumber(row.hours),
      rate: toNumber(row.hourlyRate),
      amount: toNumber(row.amountCzk),
      legalArea: row.legalArea ?? "",
      description: row.description ?? "",
      ...billingColumns(row, officeIssuerName),
    })),
    {
      sheetName: "Fakturační podklady",
      totalLabel: { key: "user", text: "Celkem" },
      rowFormula: { amount: productFormula("hours", "rate", "amount") },
    },
  );
}

export async function GET(request: NextRequest) {
  const prisma = getPrisma();
  const currentUser = await getCurrentUser();
  await assertModuleEnabled(currentUser, ModuleKey.BILLING);
  if (!(await canAccessModule(currentUser, "module.billing"))) {
    return new Response("Přístup odepřen.", { status: 403 });
  }
  assertCanManageInvoices(currentUser);
  const searchParams = request.nextUrl.searchParams;
  const format = searchParams.get("format") === "csv" ? "csv" : "xlsx";
  const filters = readBillingFilters((key) => searchParams.get(key) ?? "");

  // Same rows as the /billing page for the same filters (status, month, issuer).
  const [rows, billingProfile] = await Promise.all([
    prisma.workLog.findMany({
      where: andWhere(
        billingStatusWhere(filters.status),
        workLogVisibilityWhere(currentUser),
        billingFilterWhere(filters),
      ),
      orderBy: [{ workDate: "desc" }, { createdAt: "desc" }],
      include: billingWorkLogInclude,
    }),
    prisma.organizationBillingProfile.findUnique({
      where: { organizationId: currentUser.organizationId },
      select: { legalName: true },
    }),
  ]);
  const officeIssuerName = `${billingProfile?.legalName ?? "Kancelář"} (kancelář)`;

  if (format === "csv") {
    return new Response(buildCsv(rows, officeIssuerName), {
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition":
          'attachment; filename="fakturacni-podklady.csv"',
      },
    });
  }

  return xlsxResponse(
    "fakturacni-podklady.xlsx",
    await buildBillingXlsx(rows, officeIssuerName),
  );
}
