import type { Prisma } from "@/generated/prisma/client";
import { isBillableKpiHours } from "@/lib/hours-plan";
import type { getPrisma } from "@/lib/prisma";

type TotalsGroup = {
  billingStatus: string;
  approvalStatus: string;
  _count: { _all: number };
  _sum: { hours: unknown; amountCzk: unknown };
};

export type WorkLogTotals = {
  count: number;
  hours: number;
  billableHours: number;
  /** null = the viewer may not see rates; the sum never leaves the server. */
  amountCzk: number | null;
};

export const emptyWorkLogTotals: WorkLogTotals = {
  count: 0,
  hours: 0,
  billableHours: 0,
  amountCzk: null,
};

// Součet za celý výběr (ne jen za zobrazené řádky). Fakturovatelné hodiny se
// počítají stejně jako KPI na téže stránce (isBillableKpiHours).
export function summarizeWorkLogGroups(
  groups: readonly TotalsGroup[],
  showAmounts: boolean,
): WorkLogTotals {
  let count = 0;
  let hours = 0;
  let billableHours = 0;
  let amountCzk = 0;
  for (const group of groups) {
    const groupHours = Number(group._sum.hours ?? 0);
    count += group._count._all;
    hours += groupHours;
    amountCzk += Number(group._sum.amountCzk ?? 0);
    if (isBillableKpiHours(group.billingStatus, group.approvalStatus)) {
      billableHours += groupHours;
    }
  }
  return {
    count,
    hours,
    billableHours,
    amountCzk: showAmounts ? amountCzk : null,
  };
}

// Jeden dotaz na souhrn; `where` musí už obsahovat kancelář a viditelnost
// (workLogVisibilityWhere), `showAmounts` = canViewRates(user).
export async function loadWorkLogTotals(
  prisma: ReturnType<typeof getPrisma>,
  where: Prisma.WorkLogWhereInput,
  showAmounts: boolean,
): Promise<WorkLogTotals> {
  const groups = await prisma.workLog.groupBy({
    by: ["billingStatus", "approvalStatus"],
    where,
    _count: { _all: true },
    _sum: { hours: true, amountCzk: true },
  });
  return summarizeWorkLogGroups(groups, showAmounts);
}
