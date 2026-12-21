"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import {
  ApprovalStatus,
  BillingStatus,
  InternalTaskCategory,
  InvoiceStatus,
} from "@/generated/prisma/enums";
import { setArchived } from "@/lib/archive";
import { auditJson } from "@/lib/audit";
import { getCurrentUser } from "@/lib/auth";
import { approverDecisionWhere } from "@/lib/billing-approvals";
import { getApprovalAccess } from "@/lib/billing-approvals.server";
import {
  enumValue,
  optionalNumber,
  optionalString,
  requiredDate,
  requiredNumber,
  requiredString,
  safeInternalRedirectPath,
} from "@/lib/form";
import { stripDialogParams } from "@/lib/search-params";
import { assertUserInOrg } from "@/lib/org-users";
import {
  andWhere,
  assertCanEditRecord,
  canEditAllWorkLogs,
  canSetBillableStatus,
  canViewRates,
  workLogVisibilityWhere,
} from "@/lib/permissions";
import { resolveVisibleMatterSelection } from "@/lib/matter-integrity.server";
import { getPrisma } from "@/lib/prisma";
import {
  resolveSubmittedHours,
  roundHoursToIncrement,
} from "@/lib/work-logs/time-rounding";
import { assertCanAccessModule } from "@/lib/module-access.server";

// Internal (non-billable) hours carry an internal category instead of a legal
// area; the form only renders one of the two, so the unused one isn't submitted
// and gets stored as null. Returns null for anything not a valid enum value.
function parseInternalCategory(formData: FormData): InternalTaskCategory | null {
  const raw = formData.get("internalCategory");
  if (
    typeof raw === "string" &&
    (Object.values(InternalTaskCategory) as string[]).includes(raw)
  ) {
    return raw as InternalTaskCategory;
  }
  return null;
}

// Approval is a separate lifecycle. The reporting form therefore only decides
// whether work is billable or internal; write-offs are decisions made later by
// an approver, and the legacy NEEDS_APPROVAL billing value is no longer created.
function resolveReportingBillingStatus(requested: BillingStatus): BillingStatus {
  return requested === BillingStatus.INTERNAL_NON_BILLABLE
    ? BillingStatus.INTERNAL_NON_BILLABLE
    : BillingStatus.BILLABLE;
}

type RateInput = {
  caseRate?: number | string | { toString(): string } | null;
  projectRate?: number | string | { toString(): string } | null;
  subjectRate?: number | string | { toString(): string } | null;
};

// Rate priority for billing basis: case > project > subject.
function resolveHourlyRate({ caseRate, projectRate, subjectRate }: RateInput) {
  return Number(caseRate ?? projectRate ?? subjectRate ?? 0);
}

export async function createWorkLog(formData: FormData) {
  const prisma = getPrisma();
  const currentUser = await getCurrentUser();
  await assertCanAccessModule(currentUser, "module.workLogs");
  const rawHours = requiredNumber(formData, "hours");
  const organization = await prisma.organization.findUniqueOrThrow({
    where: { id: currentUser.organizationId },
    select: { billingTimeIncrementMinutes: true },
  });
  const hours = roundHoursToIncrement(
    rawHours,
    organization.billingTimeIncrementMinutes,
  );
  // Guard against negative/zero or absurd hour counts (a crafted POST could
  // otherwise yield a negative amountCzk). Upper bound 24 = one day's work.
  if (!(rawHours > 0) || rawHours > 24) {
    throw new Error("Počet hodin musí být větší než 0 a nejvýše 24.");
  }
  // Only rate-viewers (admin/partner) may override the rate; for everyone else
  // the rate is derived from the case/project/subject and the field is hidden.
  const manualHourlyRate = canViewRates(currentUser)
    ? optionalNumber(formData, "hourlyRate")
    : null;

  // Subjekt výkazu může být kterýkoli klient spisu (hlavní klient projektu
  // nebo další subjekt s rolí Klient na projektu / případu).
  const matter = await resolveVisibleMatterSelection(
    prisma,
    currentUser,
    {
      subjectId: optionalString(formData, "subjectId"),
      projectId: optionalString(formData, "projectId"),
      caseId: optionalString(formData, "caseId"),
      taskId: optionalString(formData, "taskId"),
    },
    { allowAdditionalClients: true },
  );
  const { subjectId, projectId, caseId, taskId } = matter;

  // "Duplikovat": the copy is an ordinary new work log built from the form.
  // The source ID only goes into the audit trail, and only when the user can
  // actually see that work log (never a channel to probe foreign IDs).
  const sourceWorkLogId = optionalString(formData, "sourceWorkLogId");
  const duplicatedFrom = sourceWorkLogId
    ? await prisma.workLog.findFirst({
        where: andWhere(
          { id: sourceWorkLogId },
          workLogVisibilityWhere(currentUser),
        ),
        select: { id: true },
      })
    : null;

  const derivedHourlyRate =
    manualHourlyRate ??
    resolveHourlyRate({
      caseRate: matter.caseHourlyRate,
      projectRate: matter.projectHourlyRate,
      subjectRate: matter.subjectHourlyRate,
    });
  const hourlyRate = derivedHourlyRate > 0 ? derivedHourlyRate : null;
  const amountCzk = hourlyRate ? hours * hourlyRate : null;

  const billingStatus = resolveReportingBillingStatus(
    enumValue(
      BillingStatus,
      formData.get("billingStatus"),
      BillingStatus.BILLABLE,
    ),
  );
  const workLog = await prisma.workLog.create({
    data: {
      organizationId: currentUser.organizationId,
      subjectId,
      projectId,
      caseId,
      taskId,
      userId: currentUser.id,
      workDate: requiredDate(formData, "workDate"),
      hours,
      hourlyRate,
      amountCzk,
      description: optionalString(formData, "description"),
      billingStatus,
      approvalStatus:
        billingStatus === BillingStatus.BILLABLE
          ? ApprovalStatus.SUBMITTED
          : ApprovalStatus.DRAFT,
      legalArea: optionalString(formData, "legalArea"),
      internalCategory: parseInternalCategory(formData),
    },
  });

  await prisma.auditLog.create({
    data: {
      entityType: "WorkLog",
      entityId: workLog.id,
      action: "CREATE",
      changedById: currentUser.id,
      organizationId: currentUser.organizationId,
      newValue: {
        subjectId: workLog.subjectId,
        projectId: workLog.projectId,
        caseId: workLog.caseId,
        taskId: workLog.taskId,
        hours: workLog.hours.toString(),
        hourlyRate: workLog.hourlyRate?.toString() ?? null,
        amountCzk: workLog.amountCzk?.toString() ?? null,
        workDate: workLog.workDate.toISOString(),
        ...(duplicatedFrom ? { duplicatedFromId: duplicatedFrom.id } : {}),
      },
    },
  });

  revalidatePath("/work-logs");
  revalidatePath("/work-logs/my");
  if (workLog.taskId) {
    // „Vykázat práci“ u úkolu: detail úkolu ukáže nový výkaz hned.
    revalidatePath(`/tasks/${workLog.taskId}`);
    revalidatePath("/tasks");
    revalidatePath("/tasks/my");
  }
  // Návrat tam, odkud byl dialog otevřen (jen interní cesta → žádný open
  // redirect), bez parametrů, které by dialog otevřely znovu.
  redirect(
    stripDialogParams(
      safeInternalRedirectPath(optionalString(formData, "returnTo"), "/work-logs"),
    ),
  );
}

function sameNumber(
  left: number | null,
  right: number | string | { toString(): string } | null,
) {
  if (left === null && right === null) {
    return true;
  }

  if (left === null || right === null) {
    return false;
  }

  return Number(left) === Number(right);
}

// Schválený výkaz zůstane po úpravě schválený jen tomu, kdo ho smí schválit
// (stejné pravidlo jako decideWorkLog). Výjimka: výkaz na rozpracované faktuře
// se vrací ke schválení vždy — jinak by šla vystavit faktura se starými řádky.
async function editorKeepsApproval(
  currentUser: Awaited<ReturnType<typeof getCurrentUser>>,
  workLogId: string,
  matterChanged: boolean,
) {
  const prisma = getPrisma();
  const access = await getApprovalAccess(prisma, currentUser);
  const decisionWhere = approverDecisionWhere(currentUser, access);
  // Schvalovatel jen některých klientů: přesun na jiný spis jeho pravomoc
  // nepokrývá (ověřuje se původní zařazení výkazu).
  if (!decisionWhere || (matterChanged && !access.canApproveAll)) {
    return false;
  }
  const [approvable, draftInvoiceLines] = await Promise.all([
    prisma.workLog.count({ where: andWhere({ id: workLogId }, decisionWhere) }),
    prisma.invoiceLine.count({
      where: { workLogId, invoice: { status: InvoiceStatus.DRAFT } },
    }),
  ]);
  return approvable > 0 && draftInvoiceLines === 0;
}

export async function updateWorkLog(formData: FormData) {
  const prisma = getPrisma();
  const currentUser = await getCurrentUser();
  await assertCanAccessModule(currentUser, "module.workLogs");
  const workLogId = requiredString(formData, "id");
  const rawHours = requiredNumber(formData, "hours");
  const organization = await prisma.organization.findUniqueOrThrow({
    where: { id: currentUser.organizationId },
    select: { billingTimeIncrementMinutes: true },
  });
  // Guard against negative/zero or absurd hour counts (a crafted POST could
  // otherwise yield a negative amountCzk). Upper bound 24 = one day's work.
  if (!(rawHours > 0) || rawHours > 24) {
    throw new Error("Počet hodin musí být větší než 0 a nejvýše 24.");
  }
  const manualAmount = optionalNumber(formData, "amountCzk");
  const oldWorkLog = await prisma.workLog.findUniqueOrThrow({
    where: { id: workLogId },
  });
  assertCanEditRecord(currentUser, "WorkLog", oldWorkLog);
  // Nezměněné hodiny zůstanou (i když jsou z doby jiného kroku), změněné se
  // zaokrouhlí na krok kanceláře.
  const hours = resolveSubmittedHours(
    rawHours,
    oldWorkLog.hours,
    organization.billingTimeIncrementMinutes,
  );
  // Výkaz zamčený fakturou (vystavenou nebo rozpracovaným retainerovým draftem)
  // nelze editovat — jinak by se rozešel doklad/RetainerInvoicePeriod se
  // skutečnou prací. Uvolní se stornem/smazáním faktury (invoicedAt → null).
  if (oldWorkLog.invoicedAt) {
    throw new Error(
      "Výkaz je navázán na fakturu — nejprve fakturu stornujte nebo smažte.",
    );
  }

  // Subjekt výkazu může být kterýkoli klient spisu (hlavní klient projektu
  // nebo další subjekt s rolí Klient na projektu / případu).
  const matter = await resolveVisibleMatterSelection(
    prisma,
    currentUser,
    {
      subjectId: optionalString(formData, "subjectId"),
      projectId: optionalString(formData, "projectId"),
      caseId: optionalString(formData, "caseId"),
      taskId: optionalString(formData, "taskId"),
    },
    { allowAdditionalClients: true },
  );
  const { subjectId, projectId, caseId, taskId } = matter;

  // Non rate-viewers cannot change the rate — keep the stored value.
  const hourlyRate = canViewRates(currentUser)
    ? optionalNumber(formData, "hourlyRate")
    : oldWorkLog.hourlyRate != null
      ? Number(oldWorkLog.hourlyRate)
      : null;

  // Junior roles may switch between their own statuses but must never silently
  // downgrade a partner-approved BILLABLE item just by saving the form.
  const requestedBillingStatus = enumValue(
    BillingStatus,
    formData.get("billingStatus"),
    oldWorkLog.billingStatus,
  );
  const billingStatus = canSetBillableStatus(currentUser)
    ? requestedBillingStatus
    : resolveReportingBillingStatus(requestedBillingStatus);

  const hoursChanged = !sameNumber(hours, oldWorkLog.hours);
  const rateChanged = !sameNumber(hourlyRate, oldWorkLog.hourlyRate);
  const leavesWriteOff =
    oldWorkLog.billingStatus === BillingStatus.VISIBLE_WRITE_OFF &&
    billingStatus !== BillingStatus.VISIBLE_WRITE_OFF;
  // When neither hours nor rate changed, keep the stored amount. Non rate-viewers
  // don't submit amountCzk, so fall back to the existing value rather than
  // silently nulling it during an unrelated edit (e.g. fixing the description).
  const keepAmount = canViewRates(currentUser)
    ? manualAmount
    : oldWorkLog.amountCzk != null
      ? Number(oldWorkLog.amountCzk)
      : null;
  // Úprava schváleného výkazu ho vrací ke schválení („Upraveno“) — kromě
  // úprav od toho, kdo ho sám smí schválit (viz editorKeepsApproval).
  const approvalStatus =
    billingStatus === BillingStatus.INTERNAL_NON_BILLABLE
      ? ApprovalStatus.DRAFT
      : oldWorkLog.approvalStatus === ApprovalStatus.APPROVED
        ? // Stav změněný jen vynuceně (odpis → fakturovatelné bez „Nastavuje
          // fakturovatelnost“) se nesmí schválit sám — vrací se ke schválení.
          (billingStatus === oldWorkLog.billingStatus ||
            canSetBillableStatus(currentUser)) &&
          (await editorKeepsApproval(
            currentUser,
            workLogId,
            subjectId !== oldWorkLog.subjectId ||
              projectId !== oldWorkLog.projectId ||
              caseId !== oldWorkLog.caseId,
          ))
          ? ApprovalStatus.APPROVED
          : ApprovalStatus.ADJUSTED
        : oldWorkLog.approvalStatus;

  // amountCzk se z formuláře (manualAmount) bere jen pro rate-viewery
  // (ADMIN/PARTNER); junioři nikdy neurčují částku ručně — dostanou dopočet
  // z hodin×sazba, nebo zachování dříve uložené hodnoty.
  // Viditelný odpis je vždy 0 Kč (i po změně hodin); při návratu z odpisu se
  // částka dopočítá znovu, jinak by zůstala nulová.
  // Výkaz, který zůstává schválený a fakturovatelný, se sazbou vždy nese
  // hodiny × sazba: faktura se počítá ze sazby, ručně přepsaná částka by se
  // s ní rozešla. Bez sazby ruční částka zůstává (faktura ji převezme).
  const staysApprovedBillable =
    approvalStatus === ApprovalStatus.APPROVED &&
    billingStatus === BillingStatus.BILLABLE;
  const amountCzk =
    billingStatus === BillingStatus.VISIBLE_WRITE_OFF
      ? 0
      : hoursChanged ||
          rateChanged ||
          leavesWriteOff ||
          (staysApprovedBillable && hourlyRate !== null)
        ? hourlyRate !== null
          ? hours * hourlyRate
          : null
        : keepAmount;

  // Pracovníka smí změnit jen „Upravuje výkazy ostatních“; podvržené pole od
  // ostatních se ignoruje. Kontrola členství jen při skutečné změně, aby šel
  // uložit i výkaz kolegy, který už v kanceláři není.
  const requestedUserId = canEditAllWorkLogs(currentUser)
    ? optionalString(formData, "userId")
    : null;
  const userId =
    requestedUserId && requestedUserId !== oldWorkLog.userId
      ? requestedUserId
      : null;
  await assertUserInOrg(userId, currentUser.organizationId);

  const workLog = await prisma.workLog.update({
    where: { id: workLogId },
    data: {
      subjectId,
      projectId,
      caseId,
      taskId,
      ...(userId ? { userId } : {}),
      workDate: requiredDate(formData, "workDate"),
      hours,
      hourlyRate,
      amountCzk,
      description: optionalString(formData, "description"),
      billingStatus,
      approvalStatus,
      legalArea: optionalString(formData, "legalArea"),
      internalCategory: parseInternalCategory(formData),
    },
  });

  await prisma.auditLog.create({
    data: {
      entityType: "WorkLog",
      entityId: workLog.id,
      action: "UPDATE",
      changedById: currentUser.id,
      organizationId: currentUser.organizationId,
      oldValue: auditJson(oldWorkLog),
      newValue: auditJson(workLog),
    },
  });

  for (const path of [
    "/work-logs",
    "/work-logs/my",
    "/work-logs/timesheet",
    "/work-logs/approvals",
    "/billing/approvals",
    "/billing",
  ]) {
    revalidatePath(path);
  }
  // Detaily spisů a úkolů ukazují výkazy — původní i nově zvolené.
  for (const [segment, ids] of [
    ["projects", [oldWorkLog.projectId, workLog.projectId]],
    ["cases", [oldWorkLog.caseId, workLog.caseId]],
    ["tasks", [oldWorkLog.taskId, workLog.taskId]],
  ] as const) {
    for (const id of new Set(ids)) {
      if (id) {
        revalidatePath(`/${segment}/${id}`);
      }
    }
  }
  // Návrat tam, odkud byla úprava otevřena (vyfiltrovaný seznam, detail
  // projektu / případu / úkolu, výkaz pro klienta) — jen interní cesta.
  redirect(
    stripDialogParams(
      safeInternalRedirectPath(optionalString(formData, "returnTo"), "/work-logs"),
    ),
  );
}

async function setWorkLogArchived(formData: FormData, archived: boolean) {
  const prisma = getPrisma();
  // Zamčený výkaz (navázaný na fakturu/draft) nelze archivovat — bil by se
  // doklad od podkladu. Restore (archived=false) nech projít.
  if (archived) {
    const existing = await prisma.workLog.findUnique({
      where: { id: requiredString(formData, "id") },
      select: { invoicedAt: true },
    });
    if (existing?.invoicedAt) {
      throw new Error(
        "Výkaz je navázán na fakturu — nejprve fakturu stornujte nebo smažte.",
      );
    }
  }
  const workLog = await setArchived(formData, "WorkLog", archived, {
    find: (id) => prisma.workLog.findUniqueOrThrow({ where: { id } }),
    update: (id, data) => prisma.workLog.update({ where: { id }, data }),
  });
  revalidatePath("/work-logs");
  revalidatePath("/work-logs/my");
  revalidatePath(`/work-logs/${workLog.id}/edit`);
}

export async function archiveWorkLog(formData: FormData) {
  await setWorkLogArchived(formData, true);
}

export async function restoreWorkLog(formData: FormData) {
  await setWorkLogArchived(formData, false);
}
