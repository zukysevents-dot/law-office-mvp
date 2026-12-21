import type { NextRequest } from "next/server";

import { writeAuditLog } from "@/lib/audit";
import { getCurrentUser } from "@/lib/auth";
import {
  buildXlsx,
  productFormula,
  xlsxResponse,
  type XlsxColumn,
} from "@/lib/export/xlsx";
import { formatCaseLabel, formatDateUtc } from "@/lib/format";
import { canAccessModule } from "@/lib/module-access.server";
import {
  andWhere,
  canViewRates,
  workLogVisibilityWhere,
} from "@/lib/permissions";
import { getPrisma } from "@/lib/prisma";
import {
  parseBoolean,
  readTimesheetFilters,
  resolveShowAmounts,
  timesheetPositionLabel,
  timesheetWhere,
  TIMESHEET_ROW_LIMIT,
} from "@/lib/timesheet";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function toNumber(value: unknown) {
  if (value === null || value === undefined) {
    return null;
  }
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

// Excel podoba výkazu pro klienta: stejné filtry, vynechané řádky i sloupce
// jako na stránce /work-logs/timesheet (jméno pracovníka nikdy, jen pozice).
export async function GET(request: NextRequest) {
  const currentUser = await getCurrentUser();
  if (!(await canAccessModule(currentUser, "module.workLogs"))) {
    return new Response("Přístup odepřen.", { status: 403 });
  }
  const searchParams = request.nextUrl.searchParams;
  const get = (key: string) => searchParams.get(key) ?? "";
  const filters = readTimesheetFilters(get);
  // Fail-closed: URL může ceny jen skrýt, nikdy odhalit.
  const showAmounts = resolveShowAmounts(
    canViewRates(currentUser),
    parseBoolean(get("amounts"), true),
  );
  const showPosition = parseBoolean(get("worker"), false);
  const showCase = parseBoolean(get("showCase"), true);

  let rows;
  try {
    rows = await getPrisma().workLog.findMany({
      where: andWhere(
        workLogVisibilityWhere(currentUser),
        timesheetWhere(filters),
      ),
      orderBy: [{ workDate: "asc" }, { createdAt: "asc" }],
      take: TIMESHEET_ROW_LIMIT,
      select: {
        workDate: true,
        hours: true,
        hourlyRate: showAmounts,
        amountCzk: showAmounts,
        description: true,
        project: { select: { name: true } },
        case: { select: { name: true, fileNumber: true } },
        user: { select: { role: true } },
      },
    });
    // Record the export before delivering data; an audit-write failure aborts
    // the export (graceful 503) so firm data is never exported unlogged.
    await writeAuditLog({
      organizationId: currentUser.organizationId,
      entityType: "WorkLog",
      entityId: "export",
      action: "EXPORT",
      changedById: currentUser.id,
      newValue: { format: "xlsx", report: "timesheet", count: rows.length },
    });
  } catch {
    return new Response("Databáze není připravena.", { status: 503 });
  }

  const columns: XlsxColumn[] = [
    { header: "Datum", key: "date", width: 12 },
    ...(showCase ? [{ header: "Případ", key: "case", width: 30 }] : []),
    { header: "Popis", key: "description", width: 60 },
    ...(showPosition ? [{ header: "Pozice", key: "position", width: 14 }] : []),
    { header: "Hodiny", key: "hours", width: 10, numFmt: "0.00", sum: true },
    ...(showAmounts
      ? [
          { header: "Sazba", key: "rate", width: 12, numFmt: "#,##0.00" },
          {
            header: "Částka (CZK)",
            key: "amount",
            width: 14,
            numFmt: "#,##0.00",
            sum: true,
          },
        ]
      : []),
  ];

  const buffer = await buildXlsx(
    columns,
    rows.map((row) => ({
      date: formatDateUtc(row.workDate),
      case: formatCaseLabel(row.case, row.project?.name ?? ""),
      description: row.description ?? "",
      position: timesheetPositionLabel(row.user?.role),
      hours: toNumber(row.hours),
      ...(showAmounts
        ? { rate: toNumber(row.hourlyRate), amount: toNumber(row.amountCzk) }
        : {}),
    })),
    {
      sheetName: "Výkaz práce",
      totalLabel: { key: "date", text: "Celkem" },
      rowFormula: { amount: productFormula("hours", "rate", "amount") },
    },
  );
  return xlsxResponse("vykaz-prace.xlsx", buffer);
}
