"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import type { Prisma } from "@/generated/prisma/client";
import { InvoiceStatus, ModuleKey } from "@/generated/prisma/enums";
import { auditJson } from "@/lib/audit";
import { getCurrentUser } from "@/lib/auth";
import {
  BillingActionError,
  billingReturnPath,
  deferredBillingPeriod,
  invoiceableWorkLogWhere,
  parseBillingPeriod,
  type BillingActionCode,
  type BillingPeriod,
} from "@/lib/billing";
import {
  APPROVAL_DISPOSITIONS,
  ApprovalSelectionError,
  applyApprovalDecision,
  approvalScopeWhere,
  approverDecisionWhere,
  BULK_DISPOSITIONS,
  bulkDecisionMessage,
  STALE_SELECTION_MESSAGE,
  parseBillingIssuerChoice,
  parseBulkWorkLogIds,
  returnableToApprovalWhere,
  returnToApprovalData,
  type ApprovalDisposition,
  type BulkDecisionState,
} from "@/lib/billing-approvals";
import { getApprovalAccess } from "@/lib/billing-approvals.server";
import { assertModuleEnabled } from "@/lib/entitlements";
import {
  optionalDate,
  optionalNumber,
  optionalString,
  requiredNumber,
  requiredString,
} from "@/lib/form";
import { assertCanAccessModule } from "@/lib/module-access.server";
import { assertUserInOrg } from "@/lib/org-users";
import {
  andWhere,
  assertCanManageInvoices,
  canViewRates,
  workLogVisibilityWhere,
} from "@/lib/permissions";
import { getPrisma } from "@/lib/prisma";
import { resolveSubmittedHours } from "@/lib/work-logs/time-rounding";

function revalidateApprovalSurfaces() {
  revalidatePath("/billing");
  revalidatePath("/billing/approvals");
  revalidatePath("/work-logs");
  revalidatePath("/work-logs/my");
  revalidatePath("/work-logs/approvals");
  revalidatePath("/dashboard");
}

// A "Fakturuje" choice from a form must be an active issuer of this office —
// the selects are org-scoped, but the action is a public endpoint.
async function isActiveBillingIssuer(
  db: Pick<Prisma.TransactionClient, "billingIssuer">,
  organizationId: string,
  issuerId: string,
) {
  const issuer = await db.billingIssuer.findFirst({
    where: { id: issuerId, organizationId, archivedAt: null },
    select: { id: true },
  });
  return Boolean(issuer);
}

// Schvalování výkazu do fakturačních podkladů. Kromě rozhodnutí umožňuje
// schvalovateli upravit popis, pracovníka, datum práce, hodiny i sazbu a zvolit,
// kdo výkaz fakturuje (částka se
// přepočítá). Rozhodnutí viz applyApprovalDecision (src/lib/billing-approvals.ts).
// Oprávnění: ADMIN/PARTNER celá kancelář, jinak jen klienti, u kterých je
// uživatel fakturačním schvalovatelem — stejná pravidla jako hromadná akce.
export async function decideWorkLog(formData: FormData) {
  const prisma = getPrisma();
  const currentUser = await getCurrentUser();
  // Jen modul kanceláře (entitlement), ne sekce Fakturace v matici: o schválení
  // rozhoduje funkce „Schvaluje výkazy celé kanceláře“ NEBO přiřazení schvalovatelem u klienta
  // (SubjectBillingApprover — kterýkoli člen, i koncipient), viz níže.
  await assertModuleEnabled(currentUser, ModuleKey.BILLING);

  const workLogId = requiredString(formData, "id");
  const disposition = requiredString(
    formData,
    "disposition",
  ) as ApprovalDisposition;
  if (!APPROVAL_DISPOSITIONS.includes(disposition)) {
    throw new Error("Neplatné rozhodnutí.");
  }

  const submittedHours = requiredNumber(formData, "hours");
  if (!(submittedHours > 0) || submittedHours > 24) {
    throw new Error("Počet hodin musí být větší než 0 a nejvýše 24.");
  }
  // Rates are partner-level information: an approver without VIEW_RATES never
  // sees the field, and a forged value is ignored — the stored rate is kept.
  const mayEditRate = canViewRates(currentUser);
  const hourlyRateRaw = mayEditRate
    ? optionalString(formData, "hourlyRate")
    : null;
  const hourlyRate = mayEditRate
    ? optionalNumber(formData, "hourlyRate")
    : undefined;
  if (hourlyRateRaw !== null && hourlyRate === null) {
    throw new Error("Neplatná hodinová sazba.");
  }
  if (
    hourlyRate !== null &&
    hourlyRate !== undefined &&
    (hourlyRate < 0 || hourlyRate > 9_999_999.99)
  ) {
    throw new Error("Hodinová sazba musí být nezáporná a v povoleném rozsahu.");
  }
  const description = optionalString(formData, "description");
  const userId = optionalString(formData, "userId");
  const workDate = optionalDate(formData, "workDate");
  if (workDate && Number.isNaN(workDate.getTime())) {
    throw new Error("Neplatné datum práce.");
  }
  // undefined = karta pole „Fakturuje“ nemá (kancelář bez dalších fakturujících).
  const issuerChoice = parseBillingIssuerChoice(formData.get("billingIssuerId"));

  const access = await getApprovalAccess(prisma, currentUser);
  const decisionWhere = approverDecisionWhere(currentUser, access);
  if (!decisionWhere) {
    throw new Error("Nemáte oprávnění k tomuto výkazu práce.");
  }
  // Form options are org-scoped, but the action is a public mutation endpoint:
  // enforce the tenant + active-account invariant server-side. Only for a
  // CHANGED worker — a log of a since-deactivated colleague must stay
  // decidable (the card posts the stored worker back unchanged). Read before
  // the transaction so the check needs no second connection inside it.
  if (userId) {
    const stored = await prisma.workLog.findFirst({
      where: andWhere({ id: workLogId }, decisionWhere),
      select: { userId: true },
    });
    if (stored?.userId !== userId) {
      await assertUserInOrg(userId, currentUser.organizationId);
    }
  }
  // Krok vykazování kanceláře (0,05 / 0,1 / 0,25 h) platí i pro úpravu hodin při
  // schvalování — stejně jako při vykázání a úpravě výkazu.
  const organization = await prisma.organization.findUniqueOrThrow({
    where: { id: currentUser.organizationId },
    select: { billingTimeIncrementMinutes: true },
  });

  await prisma.$transaction(async (tx) => {
    // Serialize billing decisions with invoice issuance. Once invoicedAt is set,
    // this action must not mutate the source data behind an immutable invoice.
    await tx.$queryRaw`SELECT id FROM "workLogs" WHERE id = ${workLogId} AND "organizationId" = ${currentUser.organizationId} FOR UPDATE`;

    const oldWorkLog = await tx.workLog.findFirst({
      where: andWhere({ id: workLogId }, decisionWhere),
    });
    if (!oldWorkLog) {
      throw new Error("Nemáte oprávnění k tomuto výkazu práce.");
    }
    if (oldWorkLog.invoicedAt) {
      throw new Error(
        "Výkaz je navázán na fakturu — nejprve fakturu stornujte nebo smažte.",
      );
    }

    // Same rule as the worker above: only a CHANGED issuer is validated, a
    // log with a since-archived issuer stays decidable.
    if (
      typeof issuerChoice === "string" &&
      issuerChoice !== oldWorkLog.billingIssuerId &&
      !(await isActiveBillingIssuer(tx, currentUser.organizationId, issuerChoice))
    ) {
      throw new Error("Vybraný fakturující subjekt nenalezen.");
    }

    const hours = resolveSubmittedHours(
      submittedHours,
      oldWorkLog.hours,
      organization.billingTimeIncrementMinutes,
    );
    const workLog = await tx.workLog.update({
      where: { id: workLogId },
      data: {
        ...applyApprovalDecision(oldWorkLog, disposition, {
          hours,
          hourlyRate,
          description,
          userId,
          workDate,
        }),
        ...(issuerChoice !== undefined ? { billingIssuerId: issuerChoice } : {}),
      },
    });

    await tx.auditLog.create({
      data: {
        entityType: "WorkLog",
        entityId: workLog.id,
        action: `BILLING_${disposition}`,
        changedById: currentUser.id,
        organizationId: currentUser.organizationId,
        oldValue: auditJson(oldWorkLog),
        newValue: auditJson(workLog),
      },
    });
  });

  revalidateApprovalSurfaces();
}

class StaleSelectionError extends Error {}

// Hromadné schválení / zamítnutí vybraných položek fronty (useActionState).
// All-or-nothing: every selected ID must still be pending, not invoiced and in
// the user's approver scope, otherwise nothing changes. Stored hours, rate and
// description are kept (unsaved card edits are not part of a bulk decision);
// the bulk bar may set who invoices the items ("Fakturuje", optional).
// One audit entry per item (newValue.bulk = true).
export async function bulkDecideWorkLogs(
  _previous: BulkDecisionState,
  formData: FormData,
): Promise<BulkDecisionState> {
  const prisma = getPrisma();
  const currentUser = await getCurrentUser();
  await assertModuleEnabled(currentUser, ModuleKey.BILLING);

  const access = await getApprovalAccess(prisma, currentUser);
  if (!access.canApprove) {
    return {
      status: "error",
      message: "Nemáte oprávnění schvalovat fakturační podklady.",
      at: Date.now(),
    };
  }

  const disposition = formData.get("disposition") as ApprovalDisposition;
  if (!BULK_DISPOSITIONS.includes(disposition)) {
    return { status: "error", message: "Neplatné rozhodnutí.", at: Date.now() };
  }

  let ids: string[];
  try {
    ids = parseBulkWorkLogIds(formData);
  } catch (error) {
    if (error instanceof ApprovalSelectionError) {
      return { status: "error", message: error.message, at: Date.now() };
    }
    throw error;
  }

  const organizationId = currentUser.organizationId;
  // undefined = „neměnit“ (nebo kancelář bez dalších fakturujících).
  const issuerChoice = parseBillingIssuerChoice(formData.get("billingIssuerId"));
  if (
    typeof issuerChoice === "string" &&
    !(await isActiveBillingIssuer(prisma, organizationId, issuerChoice))
  ) {
    return {
      status: "error",
      message: "Vybraný fakturující subjekt nenalezen.",
      at: Date.now(),
    };
  }
  let decided = 0;
  try {
    await prisma.$transaction(
      async (tx) => {
        // Same serialization with invoice issuance as decideWorkLog; ORDER BY
        // keeps the lock order stable between concurrent bulk requests.
        await tx.$queryRaw`SELECT id FROM "workLogs" WHERE id = ANY(${ids}::text[]) AND "organizationId" = ${organizationId} ORDER BY id FOR UPDATE`;

        // Org + pending + approver scope + not invoiced, all in one query.
        const olds = await tx.workLog.findMany({
          where: andWhere(
            approvalScopeWhere(currentUser, access),
            { id: { in: ids } },
            { invoicedAt: null },
          ),
          orderBy: { id: "asc" },
        });
        if (olds.length !== ids.length) {
          throw new StaleSelectionError();
        }

        const updated = [];
        for (const old of olds) {
          updated.push(
            await tx.workLog.update({
              where: { id: old.id },
              data: {
                ...applyApprovalDecision(old, disposition),
                ...(issuerChoice !== undefined
                  ? { billingIssuerId: issuerChoice }
                  : {}),
              },
            }),
          );
        }

        await tx.auditLog.createMany({
          data: updated.map((workLog, index) => ({
            entityType: "WorkLog",
            entityId: workLog.id,
            action: `BILLING_${disposition}`,
            changedById: currentUser.id,
            organizationId,
            oldValue: auditJson(olds[index]),
            newValue: auditJson({ ...workLog, bulk: true }),
          })),
        });
        decided = updated.length;
      },
      { timeout: 30_000 },
    );
  } catch (error) {
    if (error instanceof StaleSelectionError) {
      return {
        status: "error",
        message: STALE_SELECTION_MESSAGE,
        at: Date.now(),
      };
    }
    throw error;
  }

  revalidateApprovalSurfaces();
  return {
    status: "ok",
    decided,
    message: bulkDecisionMessage(disposition, decided),
    at: Date.now(),
  };
}

type BillingActionUser = Awaited<ReturnType<typeof getCurrentUser>>;
type LockedWorkLog = Prisma.WorkLogGetPayload<object>;

// Shared body of the form actions below (/billing groups, work-log detail):
// all-or-nothing change of the selected work logs under the same row locks as
// the approval decisions and invoice issuance, one audit entry per item. An
// expected refusal (BillingActionError) does not throw — the action returns to
// the page it came from with ?billingError=<code>.
async function runWorkLogBulkAction(
  formData: FormData,
  currentUser: BillingActionUser,
  action: string,
  /** Org + permission scope + the state the action requires. */
  where: Prisma.WorkLogWhereInput,
  dataFor: (old: LockedWorkLog) => Prisma.WorkLogUncheckedUpdateInput,
  precheck?: (tx: Prisma.TransactionClient, ids: string[]) => Promise<void>,
) {
  const organizationId = currentUser.organizationId;
  let error: BillingActionCode | undefined;
  try {
    let ids: string[];
    try {
      ids = parseBulkWorkLogIds(formData);
    } catch (selectionError) {
      if (selectionError instanceof ApprovalSelectionError) {
        throw new BillingActionError("selection");
      }
      throw selectionError;
    }
    await getPrisma().$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT id FROM "workLogs" WHERE id = ANY(${ids}::text[]) AND "organizationId" = ${organizationId} ORDER BY id FOR UPDATE`;
        const olds = await tx.workLog.findMany({
          where: andWhere(where, { organizationId, id: { in: ids } }),
          orderBy: { id: "asc" },
        });
        if (olds.length !== ids.length) {
          throw new BillingActionError("stale");
        }
        await precheck?.(tx, ids);

        const updated = [];
        for (const old of olds) {
          updated.push(
            await tx.workLog.update({ where: { id: old.id }, data: dataFor(old) }),
          );
        }
        await tx.auditLog.createMany({
          data: updated.map((workLog, index) => ({
            entityType: "WorkLog",
            entityId: workLog.id,
            action,
            changedById: currentUser.id,
            organizationId,
            oldValue: auditJson(olds[index]),
            newValue: auditJson(workLog),
          })),
        });
      },
      { timeout: 30_000 },
    );
  } catch (caught) {
    if (!(caught instanceof BillingActionError)) {
      throw caught;
    }
    error = caught.code;
  }

  revalidateApprovalSurfaces();
  revalidatePath("/billing/invoices");
  redirect(billingReturnPath(formData.get("returnTo"), error));
}

async function billingManagerUser() {
  const currentUser = await getCurrentUser();
  await assertCanAccessModule(currentUser, "module.billing");
  assertCanManageInvoices(currentUser);
  return currentUser;
}

async function setWorkLogsBillingPeriod(
  formData: FormData,
  currentUser: BillingActionUser,
  target: BillingPeriod | null,
) {
  await runWorkLogBulkAction(
    formData,
    currentUser,
    "BILLING_DEFER",
    andWhere(invoiceableWorkLogWhere, workLogVisibilityWhere(currentUser)),
    (old) => ({ billingPeriod: deferredBillingPeriod(target, old.workDate) }),
  );
}

// Odložení schválených, nevyfakturovaných výkazů do jiného fakturačního měsíce
// („Odložit“ na /billing). Datum práce se nemění — jen WorkLog.billingPeriod.
// Prázdný měsíc odklad zruší.
export async function deferWorkLogs(formData: FormData) {
  const currentUser = await billingManagerUser();

  const deferTo = optionalString(formData, "deferTo");
  const target = parseBillingPeriod(deferTo);
  if (deferTo && !target) {
    redirect(billingReturnPath(formData.get("returnTo"), "period"));
  }

  await setWorkLogsBillingPeriod(formData, currentUser, target);
}

// „Zrušit odložení“ — vlastní akce, ne příznak ve formuláři: tlačítko s
// formAction své name/value neposílá a pole „Odložit na měsíc“ je předvyplněné.
export async function undeferWorkLogs(formData: FormData) {
  await setWorkLogsBillingPeriod(formData, await billingManagerUser(), null);
}

// Změna fakturujícího u schválených, nevyfakturovaných výkazů („Změnit
// fakturujícího“ na /billing).
export async function setWorkLogsBillingIssuer(formData: FormData) {
  const currentUser = await billingManagerUser();

  const issuerChoice = parseBillingIssuerChoice(formData.get("billingIssuerId"));
  if (
    issuerChoice === undefined ||
    (issuerChoice !== null &&
      !(await isActiveBillingIssuer(
        getPrisma(),
        currentUser.organizationId,
        issuerChoice,
      )))
  ) {
    redirect(billingReturnPath(formData.get("returnTo"), "issuer"));
  }

  await runWorkLogBulkAction(
    formData,
    currentUser,
    "BILLING_SET_ISSUER",
    andWhere(invoiceableWorkLogWhere, workLogVisibilityWhere(currentUser)),
    () => ({ billingIssuerId: issuerChoice }),
  );
}

// „Vrátit ke schválení“: omylem schválený / zamítnutý / odepsaný výkaz se vrátí
// do fronty (SUBMITTED). Smí ten, kdo by výkaz směl schválit — stejná pravidla
// jako decideWorkLog (modul kanceláře + schvalovací oprávnění, ne sekce
// Fakturace). Vyfakturovaný výkaz vrátit nelze; výkaz na rozpracované faktuře
// také ne — faktura by se pak vystavila se starými řádky.
export async function returnWorkLogsToApproval(formData: FormData) {
  const currentUser = await getCurrentUser();
  await assertModuleEnabled(currentUser, ModuleKey.BILLING);
  const access = await getApprovalAccess(getPrisma(), currentUser);
  const decisionWhere = approverDecisionWhere(currentUser, access);
  if (!decisionWhere) {
    throw new Error("Nemáte oprávnění schvalovat fakturační podklady.");
  }

  await runWorkLogBulkAction(
    formData,
    currentUser,
    "BILLING_RETURN",
    andWhere(decisionWhere, returnableToApprovalWhere),
    (old) => returnToApprovalData(old),
    async (tx, ids) => {
      const onDraft = await tx.invoiceLine.count({
        where: {
          workLogId: { in: ids },
          invoice: { is: { status: InvoiceStatus.DRAFT } },
        },
      });
      if (onDraft > 0) {
        throw new BillingActionError("draftInvoice");
      }
    },
  );
}
