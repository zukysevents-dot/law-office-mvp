"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { Prisma } from "@/generated/prisma/client";
import {
  InvoiceStatus,
  SubjectContactType,
  VatMode,
} from "@/generated/prisma/enums";
import { auditJson } from "@/lib/audit";
import { getCurrentUser } from "@/lib/auth";
import {
  BillingActionError,
  billingReturnPath,
  type BillingActionCode,
} from "@/lib/billing";
import { ApprovalSelectionError, parseBulkWorkLogIds } from "@/lib/billing-approvals";
import { computeInvoiceTotals, computeLine, round2 } from "@/lib/billing-calc";
import { buildIsdocXml } from "@/lib/export/isdoc";
import {
  IsdocExportError,
  mapInvoiceToIsdocInput,
} from "@/lib/export/invoice-export-mapper";
import { optionalDate, optionalString, requiredString } from "@/lib/form";
import {
  buildInvoiceEmail,
  isValidEmail,
  isWithinResendDedupeWindow,
} from "@/lib/invoice-email";
import {
  areLockedWorkLogsInvoiceable,
  DEFAULT_VAT_RATE,
  EXTERNAL_INVOICE_MESSAGE,
  formatInvoiceNumber,
  INVOICE_MATTER_MISMATCH_MESSAGE,
  invoiceLineWorkLogIds,
  vatModeForProfile,
} from "@/lib/invoices";
import { resolveMatterSelection } from "@/lib/matter-integrity";
import { getSmtpTransporter } from "@/lib/notifications/notification-service";
import {
  andWhere,
  assertCanManageInvoices,
  invoiceVisibilityWhere,
  workLogVisibilityWhere,
} from "@/lib/permissions";
import { getPrisma } from "@/lib/prisma";
import { assertCanAccessModule } from "@/lib/module-access.server";
import { pickInvoiceRecipient, subjectEmails } from "@/lib/subjects/contacts";

const MS_PER_DAY = 24 * 60 * 60 * 1000;

function toNum(value: unknown): number {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

type InvoiceActionUser = Awaited<ReturnType<typeof getCurrentUser>>;

type InvoiceFromWorkLogsInput = {
  subjectId: string;
  // Volitelný spis (projekt / případ) zvoleného klienta. Faktura ho nese a do
  // faktury smí jen výkazy z tohoto spisu.
  requestedProjectId: string | null;
  requestedCaseId: string | null;
  // Volitelný fakturující subjekt (jinak hlavní profil kanceláře).
  issuerId: string | null;
  /** Deduplicated, non-empty. */
  workLogIds: string[];
  /** Externí faktura vzniká rovnou vystavená — viz markWorkLogsInvoiced. */
  extra?: Pick<
    Prisma.InvoiceUncheckedCreateInput,
    "status" | "external" | "externalNumber" | "issueDate" | "issuedById"
  >;
};

// Shared by createInvoiceFromWorkLogs (DRAFT) and markWorkLogsInvoiced
// (external, born ISSUED): validates the client, the matter, the issuer and
// that every selected work-log is an invoiceable log of THIS client the user
// may see, then creates the invoice with one line per work-log. Expected
// refusals are BillingActionError (a Czech message + a code the /billing page
// can print); the callers write their own audit entry.
async function createInvoiceFromWorkLogsTx(
  tx: Prisma.TransactionClient,
  currentUser: InvoiceActionUser,
  {
    subjectId,
    requestedProjectId,
    requestedCaseId,
    issuerId,
    workLogIds,
    extra,
  }: InvoiceFromWorkLogsInput,
) {
  const organizationId = currentUser.organizationId;

  const subject = await tx.subject.findFirst({
    where: { id: subjectId, organizationId },
  });
  if (!subject) {
    throw new Error("Klient nenalezen.");
  }

  // The project/case must belong to this client (org-scoped lookup + the
  // shared hierarchy resolver: a case back-fills its project). A forged POST
  // mixing another client's matter fails here.
  let projectId: string | null = null;
  let caseId: string | null = null;
  if (requestedProjectId || requestedCaseId) {
    const [project, legalCase] = await Promise.all([
      requestedProjectId
        ? tx.project.findFirst({
            where: { id: requestedProjectId, organizationId },
            select: { id: true, mainSubjectId: true },
          })
        : null,
      requestedCaseId
        ? tx.case.findFirst({
            where: { id: requestedCaseId, organizationId },
            select: {
              id: true,
              projectId: true,
              project: { select: { mainSubjectId: true } },
            },
          })
        : null,
    ]);
    if (
      (requestedProjectId && !project) ||
      (requestedCaseId && !legalCase)
    ) {
      throw new Error(INVOICE_MATTER_MISMATCH_MESSAGE);
    }
    let resolved;
    try {
      resolved = resolveMatterSelection(
        {
          subjectId,
          projectId: requestedProjectId,
          caseId: requestedCaseId,
        },
        {
          project,
          legalCase: legalCase
            ? {
                id: legalCase.id,
                projectId: legalCase.projectId,
                mainSubjectId: legalCase.project.mainSubjectId,
              }
            : null,
          // Více klientů na spisu: fakturovat lze i dalšímu klientovi
          // projektu / případu. Skutečnou bránou je vazba výkazů níže —
          // každý vybraný výkaz musí nést tohoto klienta i tento spis, a ty
          // vznikly jen přes ověřený výběr (resolveVisibleMatterSelection).
          additionalClientSubjectIds: [subjectId],
        },
      );
    } catch {
      throw new Error(INVOICE_MATTER_MISMATCH_MESSAGE);
    }
    if (resolved.subjectId !== subjectId) {
      throw new Error(INVOICE_MATTER_MISMATCH_MESSAGE);
    }
    projectId = resolved.projectId;
    caseId = resolved.caseId;
  }

  // Only work-logs the user may see (visibility), belonging to THIS client,
  // approved, billable, and not yet invoiced. workLogVisibilityWhere carries
  // the org clause; binding subjectId is the authoritative gate against a
  // direct POST that mixes another client's work-logs onto this invoice.
  const workLogs = await tx.workLog.findMany({
    where: andWhere(workLogVisibilityWhere(currentUser), {
      id: { in: workLogIds },
      subjectId,
      ...(projectId ? { projectId } : {}),
      ...(caseId ? { caseId } : {}),
      archivedAt: null,
      billingStatus: "BILLABLE",
      approvalStatus: "APPROVED",
      invoicedAt: null,
    }),
    orderBy: { workDate: "asc" },
  });
  // Every selected id must resolve to an invoiceable work-log of this client.
  // A mismatch means some id belongs to another client / isn't billable — fail
  // loudly rather than silently issuing a partial or cross-client invoice.
  if (workLogs.length !== workLogIds.length) {
    throw new BillingActionError("client");
  }

  const profile = await tx.organizationBillingProfile.findUnique({
    where: { organizationId },
  });
  // DPH režim se řídí zvoleným fakturujícím subjektem (nebo profilem kanceláře).
  let issuerVatPayer = profile?.vatPayer ?? false;
  if (issuerId) {
    const issuer = await tx.billingIssuer.findFirst({
      where: { id: issuerId, organizationId, archivedAt: null },
      select: { vatPayer: true },
    });
    if (!issuer) {
      throw new BillingActionError("issuer");
    }
    issuerVatPayer = issuer.vatPayer;
  }
  const vatMode = vatModeForProfile(issuerVatPayer);

  const lineInputs = workLogs.map((wl) => {
    const hours = toNum(wl.hours);
    const amount = toNum(wl.amountCzk);
    const rate =
      wl.hourlyRate != null
        ? toNum(wl.hourlyRate)
        : hours > 0 && wl.amountCzk != null
          ? round2(amount / hours)
          : 0;
    // A work-log with a value but no rate and no hours can't be priced
    // automatically — fail loudly instead of silently invoicing zero.
    if (rate === 0 && amount > 0) {
      throw new BillingActionError("unpriced");
    }
    return {
      quantity: hours,
      unitPriceCzk: rate,
      vatRate: DEFAULT_VAT_RATE,
      workLogId: wl.id,
      description: wl.description?.trim() || "Právní služby",
    };
  });

  const totals = computeInvoiceTotals(lineInputs, vatMode);

  const invoice = await tx.invoice.create({
    data: {
      organizationId,
      subjectId,
      status: InvoiceStatus.DRAFT,
      vatMode,
      subtotalCzk: totals.subtotal,
      vatCzk: totals.vat,
      totalCzk: totals.total,
      createdById: currentUser.id,
      issuerId: issuerId || null,
      projectId,
      caseId,
      ...extra,
      lines: {
        create: lineInputs.map((li, index) => {
          const r = computeLine(li, vatMode);
          return {
            description: li.description,
            quantity: li.quantity,
            unit: "h",
            unitPriceCzk: li.unitPriceCzk,
            vatRate: vatMode === VatMode.NON_PAYER ? 0 : li.vatRate,
            lineBaseCzk: r.base,
            lineVatCzk: r.vat,
            amountCzk: r.total,
            workLogId: li.workLogId,
            position: index,
          };
        }),
      },
    },
  });

  return {
    invoice,
    projectId,
    caseId,
    lineCount: lineInputs.length,
    totalCzk: totals.total,
  };
}

// B-4: build a DRAFT invoice from selected APPROVED, not-yet-invoiced work-logs.
// Lines carry workLogId for traceability; the work-logs are NOT marked invoiced
// here — that happens at issue (so an abandoned draft frees nothing).
export async function createInvoiceFromWorkLogs(formData: FormData) {
  const prisma = getPrisma();
  const currentUser = await getCurrentUser();
  await assertCanAccessModule(currentUser, "module.billing");
  assertCanManageInvoices(currentUser);

  const subjectId = requiredString(formData, "subjectId");
  const requestedProjectId = optionalString(formData, "projectId");
  const requestedCaseId = optionalString(formData, "caseId");
  const issuerId = optionalString(formData, "issuerId");
  // Dedupe: a repeated id in the POST must not trip the count check below
  // (Prisma `id: { in }` collapses duplicates, so the raw list could be longer).
  const workLogIds = [
    ...new Set(
      formData
        .getAll("workLogId")
        .filter((v): v is string => typeof v === "string" && v.length > 0),
    ),
  ];

  if (workLogIds.length === 0) {
    throw new Error("Vyberte alespoň jeden výkaz k fakturaci.");
  }

  let invoiceId = "";

  await prisma.$transaction(async (tx) => {
    const { invoice, projectId, caseId, lineCount, totalCzk } =
      await createInvoiceFromWorkLogsTx(tx, currentUser, {
        subjectId,
        requestedProjectId,
        requestedCaseId,
        issuerId,
        workLogIds,
      });

    await tx.auditLog.create({
      data: {
        entityType: "Invoice",
        entityId: invoice.id,
        action: "CREATE",
        changedById: currentUser.id,
        organizationId: currentUser.organizationId,
        newValue: auditJson({
          subjectId,
          projectId,
          caseId,
          status: invoice.status,
          lineCount,
          totalCzk,
        }),
      },
    });

    invoiceId = invoice.id;
  });

  revalidatePath("/billing/invoices");
  revalidatePath("/billing");
  redirect(`/billing/invoices/${invoiceId}`);
}

// „Označit jako vyfakturované“ na /billing: doklad vystavil jiný systém (nebo
// advokát sám), tady se jen eviduje, že vybrané výkazy klienta jsou
// vyfakturované. Vzniká externí faktura — rovnou ISSUED, bez čísla z řady
// kanceláře a bez snapshotů — aby se výkazy uzamkly stejně jako u vystavené
// faktury a bylo kam evidovat úhrady. Omyl se vrací stornem faktury
// (cancelInvoice výkazy uvolní). Fakturujícího určují samy výkazy
// (WorkLog.billingIssuerId), ne formulář.
export async function markWorkLogsInvoiced(formData: FormData) {
  const prisma = getPrisma();
  const currentUser = await getCurrentUser();
  await assertCanAccessModule(currentUser, "module.billing");
  assertCanManageInvoices(currentUser);

  const organizationId = currentUser.organizationId;
  let error: BillingActionCode | undefined;
  try {
    // Výkaz bez vlastního klienta (starší data) na fakturu nepatří.
    const subjectId = optionalString(formData, "subjectId");
    if (!subjectId) {
      throw new BillingActionError("client");
    }
    let workLogIds: string[];
    try {
      workLogIds = parseBulkWorkLogIds(formData);
    } catch (selectionError) {
      if (selectionError instanceof ApprovalSelectionError) {
        throw new BillingActionError("selection");
      }
      throw selectionError;
    }
    const issueDate = optionalDate(formData, "issueDate") ?? new Date();
    if (Number.isNaN(issueDate.getTime())) {
      throw new BillingActionError("date");
    }
    const externalNumber =
      optionalString(formData, "externalNumber")?.slice(0, 64) ?? null;

    await prisma.$transaction(
      async (tx) => {
        // Same serialization with approval decisions / other invoices as
        // issueInvoice: lock first, validate the state after.
        await tx.$queryRaw`SELECT id FROM "workLogs" WHERE id = ANY(${workLogIds}::text[]) AND "organizationId" = ${organizationId} ORDER BY id FOR UPDATE`;

        const issuers = await tx.workLog.findMany({
          where: { id: { in: workLogIds }, organizationId },
          select: { billingIssuerId: true },
          distinct: ["billingIssuerId"],
        });
        if (issuers.length > 1) {
          throw new BillingActionError("mixedIssuers");
        }

        const { invoice, lineCount, totalCzk } =
          await createInvoiceFromWorkLogsTx(tx, currentUser, {
            subjectId,
            requestedProjectId: null,
            requestedCaseId: null,
            issuerId: issuers[0]?.billingIssuerId ?? null,
            workLogIds,
            extra: {
              status: InvoiceStatus.ISSUED,
              external: true,
              externalNumber,
              issueDate,
              issuedById: currentUser.id,
            },
          });

        await tx.workLog.updateMany({
          where: { id: { in: workLogIds }, invoicedAt: null },
          data: { invoicedAt: issueDate, invoicedInvoiceId: invoice.id },
        });

        await tx.auditLog.create({
          data: {
            entityType: "Invoice",
            entityId: invoice.id,
            action: "ISSUE_EXTERNAL",
            changedById: currentUser.id,
            organizationId,
            newValue: auditJson({
              subjectId,
              issuerId: invoice.issuerId,
              status: invoice.status,
              externalNumber,
              lineCount,
              totalCzk,
            }),
          },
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

  revalidatePath("/billing");
  revalidatePath("/billing/invoices");
  revalidatePath("/work-logs");
  redirect(billingReturnPath(formData.get("returnTo"), error));
}

// B-3: issue a DRAFT → ISSUED. Assigns a gap-free number under a FOR UPDATE
// lock on the org+year sequence row, snapshots issuer/customer, recomputes
// totals authoritatively, and marks the source work-logs invoiced — all atomic.
export async function issueInvoice(formData: FormData) {
  const prisma = getPrisma();
  const currentUser = await getCurrentUser();
  await assertCanAccessModule(currentUser, "module.billing");
  assertCanManageInvoices(currentUser);

  const organizationId = currentUser.organizationId;
  const invoiceId = requiredString(formData, "invoiceId");
  const issueDate = optionalDate(formData, "issueDate") ?? new Date();
  const dueDateInput = optionalDate(formData, "dueDate");
  const taxDateInput = optionalDate(formData, "taxDate");
  const variableSymbolInput = optionalString(formData, "variableSymbol");

  await prisma.$transaction(async (tx) => {
    const invoice = await tx.invoice.findFirst({
      where: andWhere(invoiceVisibilityWhere(currentUser), { id: invoiceId }),
      include: { lines: true },
    });
    if (!invoice) {
      throw new Error("Faktura nenalezena.");
    }
    if (invoice.status !== InvoiceStatus.DRAFT) {
      throw new Error("Fakturu lze vystavit pouze z rozpracovaného stavu.");
    }
    if (invoice.lines.length === 0) {
      throw new Error("Faktura nemá žádné položky.");
    }
    const workLogIds = invoiceLineWorkLogIds(invoice.lines);
    if (!workLogIds) {
      throw new Error(
        "Fakturu lze vystavit pouze z jedinečných schválených výkazů práce. Vytvořte ji znovu z přehledu fakturace.",
      );
    }

    const profile = await tx.organizationBillingProfile.findUnique({
      where: { organizationId },
    });
    if (!profile) {
      throw new Error(
        "Nejprve vyplňte fakturační údaje kanceláře (Nastavení → Fakturační údaje).",
      );
    }
    // Resolve the issuer (supplier) for this invoice: a selected additional
    // issuer or the office's main profile. Determines vatMode + the frozen
    // supplier snapshot. vatMode is authoritative — never trust client input;
    // a non-VAT-payer can never issue an invoice with VAT, and vice versa.
    const issuer = {
      legalName: profile.legalName,
      ico: profile.ico,
      dic: profile.dic,
      address: profile.address,
      bankAccount: profile.bankAccount,
      iban: profile.iban,
      vatPayer: profile.vatPayer,
    };
    if (invoice.issuerId) {
      const selected = await tx.billingIssuer.findFirst({
        where: { id: invoice.issuerId, organizationId },
      });
      if (!selected) {
        throw new Error("Vybraný fakturující subjekt nenalezen.");
      }
      issuer.legalName = selected.legalName;
      issuer.ico = selected.ico;
      issuer.dic = selected.dic;
      issuer.address = selected.address;
      issuer.bankAccount = selected.bankAccount;
      issuer.iban = selected.iban;
      issuer.vatPayer = selected.vatPayer;
    }
    const vatMode = vatModeForProfile(issuer.vatPayer);

    const year = issueDate.getUTCFullYear();
    const month = issueDate.getUTCMonth() + 1;

    // Ensure the sequence row exists (race-safe), then lock it so concurrent
    // issues serialize on the same number assignment.
    await tx.$executeRaw`
      INSERT INTO "invoiceNumberSequences" ("id", "organizationId", "year", "prefix", "lastNumber", "createdAt", "updatedAt")
      VALUES (${`seq_${organizationId}_${year}`}, ${organizationId}, ${year}, '', 0, now(), now())
      ON CONFLICT ("organizationId", "year") DO NOTHING`;

    const seqRows = await tx.$queryRaw<
      Array<{ id: string; lastNumber: number; prefix: string }>
    >`SELECT "id", "lastNumber", "prefix" FROM "invoiceNumberSequences"
      WHERE "organizationId" = ${organizationId} AND "year" = ${year} FOR UPDATE`;
    const seq = seqRows[0];
    if (!seq) {
      throw new Error("Nepodařilo se získat číselnou řadu faktur.");
    }

    const nextNumber = Number(seq.lastNumber) + 1;
    // Prefix je nově konfigurovatelný na fakturačním profilu kanceláře; číselná
    // řada (lastNumber) zůstává po ročníku, v čísle se navíc zobrazuje měsíc.
    const number = formatInvoiceNumber(
      profile.invoicePrefix,
      year,
      month,
      nextNumber,
    );

    await tx.invoiceNumberSequence.update({
      where: { id: seq.id },
      data: { lastNumber: nextNumber },
    });

    // Lock source work-logs in a deterministic order BEFORE checking their
    // current state. This serializes invoice issuance with billing decisions;
    // without the locks, a concurrent rejection could commit after our count
    // query but before updateMany and still be marked invoiced.
    workLogIds.sort();
    if (workLogIds.length > 0) {
      await tx.$queryRaw`SELECT id FROM "workLogs" WHERE id IN (${Prisma.join(
        workLogIds,
      )}) AND "organizationId" = ${organizationId} ORDER BY id FOR UPDATE`;

      const lockedWorkLogs = await tx.workLog.findMany({
        where: {
          id: { in: workLogIds },
          organizationId,
        },
        select: {
          id: true,
          organizationId: true,
          archivedAt: true,
          billingStatus: true,
          approvalStatus: true,
          invoicedAt: true,
        },
      });
      if (
        !areLockedWorkLogsInvoiceable(
          lockedWorkLogs,
          workLogIds,
          organizationId,
        )
      ) {
        throw new Error(
          "Některý z výkazů už nelze fakturovat (byl mezitím zafakturován, archivován nebo změněn). Vytvořte fakturu znovu.",
        );
      }
    }

    // Authoritative recompute + persist per-line amounts for the issuer's vatMode.
    const lineInputs = invoice.lines.map((l) => ({
      quantity: toNum(l.quantity),
      unitPriceCzk: toNum(l.unitPriceCzk),
      vatRate: toNum(l.vatRate),
    }));
    const totals = computeInvoiceTotals(lineInputs, vatMode);

    for (const line of invoice.lines) {
      const input = {
        quantity: toNum(line.quantity),
        unitPriceCzk: toNum(line.unitPriceCzk),
        vatRate: toNum(line.vatRate),
      };
      const r = computeLine(input, vatMode);
      await tx.invoiceLine.update({
        where: { id: line.id },
        data: {
          vatRate: vatMode === VatMode.NON_PAYER ? 0 : input.vatRate,
          lineBaseCzk: r.base,
          lineVatCzk: r.vat,
          amountCzk: r.total,
        },
      });
    }

    const subject = await tx.subject.findUnique({
      where: { id: invoice.subjectId },
    });

    const dueDate =
      dueDateInput ??
      new Date(issueDate.getTime() + profile.defaultDueDays * MS_PER_DAY);
    const taxDate = taxDateInput ?? issueDate;
    const numberDigits = number.replace(/\D/g, "");
    // CZ variable symbol is max 10 digits — clamp so banks/QR payments accept it.
    const variableSymbol = (variableSymbolInput ?? (numberDigits || number)).slice(
      0,
      10,
    );

    const updated = await tx.invoice.update({
      where: { id: invoice.id },
      data: {
        status: InvoiceStatus.ISSUED,
        number,
        numberSeq: nextNumber,
        numberYear: year,
        variableSymbol,
        vatMode,
        issueDate,
        dueDate,
        taxDate,
        subtotalCzk: totals.subtotal,
        vatCzk: totals.vat,
        totalCzk: totals.total,
        supplierSnapshot: {
          legalName: issuer.legalName,
          ico: issuer.ico,
          dic: issuer.dic,
          address: issuer.address,
          bankAccount: issuer.bankAccount,
          iban: issuer.iban,
          vatPayer: issuer.vatPayer,
        },
        customerSnapshot: subject
          ? {
              name: subject.name,
              ico: subject.ico,
              dic: subject.dic,
              address: subject.address,
              vatPayer: subject.vatPayer,
            }
          : undefined,
        issuedById: currentUser.id,
      },
    });

    if (workLogIds.length > 0) {
      await tx.workLog.updateMany({
        where: { id: { in: workLogIds }, invoicedAt: null },
        data: { invoicedAt: issueDate, invoicedInvoiceId: invoice.id },
      });
    }

    await tx.auditLog.create({
      data: {
        entityType: "Invoice",
        entityId: invoice.id,
        action: "ISSUE",
        changedById: currentUser.id,
        organizationId: currentUser.organizationId,
        oldValue: auditJson({ status: invoice.status }),
        newValue: auditJson({
          status: updated.status,
          number,
          totalCzk: totals.total,
        }),
      },
    });
  });

  revalidatePath("/billing/invoices");
  revalidatePath(`/billing/invoices/${invoiceId}`);
  revalidatePath("/billing");
}

// Cancel an ISSUED+ invoice: mark CANCELLED (number is NOT recycled — a gap is
// legal) and release its work-logs so they can be re-invoiced.
export async function cancelInvoice(formData: FormData) {
  const prisma = getPrisma();
  const currentUser = await getCurrentUser();
  await assertCanAccessModule(currentUser, "module.billing");
  assertCanManageInvoices(currentUser);

  const invoiceId = requiredString(formData, "invoiceId");
  const reason = optionalString(formData, "cancelReason");

  await prisma.$transaction(async (tx) => {
    const invoice = await tx.invoice.findFirst({
      where: andWhere(invoiceVisibilityWhere(currentUser), { id: invoiceId }),
      include: { lines: true },
    });
    if (!invoice) {
      throw new Error("Faktura nenalezena.");
    }
    if (invoice.status === InvoiceStatus.DRAFT) {
      throw new Error("Rozpracovanou fakturu nelze stornovat — smažte ji.");
    }
    if (invoice.status === InvoiceStatus.CANCELLED) {
      throw new Error("Faktura je již stornovaná.");
    }
    // A (partially) paid invoice must not be plainly cancelled: that would
    // release its work-logs for re-invoicing while the recorded payments stay
    // attached here — opening the door to billing already-paid work twice. The
    // correct correction is a credit note (dobropis).
    if (
      invoice.status === InvoiceStatus.PAID ||
      invoice.status === InvoiceStatus.PARTIALLY_PAID
    ) {
      throw new Error(
        "Uhrazenou ani částečně uhrazenou fakturu nelze stornovat — vystavte opravný daňový doklad (dobropis).",
      );
    }

    const updated = await tx.invoice.update({
      where: { id: invoice.id },
      data: {
        status: InvoiceStatus.CANCELLED,
        cancelledAt: new Date(),
        cancelReason: reason,
      },
    });

    // Uvolni VŠECHNY work-logy zamčené touto fakturou — řádkové i retainerové
    // (kryté/přesahové bez vlastního řádku) — aby je šlo znovu vyfakturovat.
    await tx.workLog.updateMany({
      where: { invoicedInvoiceId: invoice.id },
      data: { invoicedAt: null, invoicedInvoiceId: null },
    });
    // Retainerové období smaž, aby unique neblokoval re-fakturaci měsíce.
    await tx.retainerInvoicePeriod.deleteMany({
      where: { invoiceId: invoice.id },
    });

    await tx.auditLog.create({
      data: {
        entityType: "Invoice",
        entityId: invoice.id,
        action: "CANCEL",
        changedById: currentUser.id,
        organizationId: currentUser.organizationId,
        oldValue: auditJson({ status: invoice.status }),
        newValue: auditJson({ status: updated.status, reason }),
      },
    });
  });

  revalidatePath("/billing/invoices");
  revalidatePath(`/billing/invoices/${invoiceId}`);
  revalidatePath("/billing");
}

// Invoices that may be e-mailed to the client — same set ISDOC export allows
// (immutable, issued documents). DRAFT (no number/snapshot) and CANCELLED are
// excluded.
const EMAILABLE_STATUSES = new Set<InvoiceStatus>([
  InvoiceStatus.ISSUED,
  InvoiceStatus.SENT,
  InvoiceStatus.PARTIALLY_PAID,
  InvoiceStatus.PAID,
]);

// Content-Disposition / attachment filename must stay ASCII-safe.
function isdocAttachmentFilename(invoiceNumber: string | null): string {
  const safe = (invoiceNumber ?? "").replace(/[^A-Za-z0-9_-]/g, "_");
  return `faktura_${safe || "export"}.isdoc`;
}

// Pull the bank/issuer fields out of the frozen supplierSnapshot (Json) defensively.
function supplierFromSnapshot(snapshot: unknown) {
  if (!snapshot || typeof snapshot !== "object") {
    return null;
  }
  const s = snapshot as Record<string, unknown>;
  const str = (v: unknown) => (typeof v === "string" ? v : null);
  return {
    legalName: str(s.legalName),
    bankAccount: str(s.bankAccount),
    iban: str(s.iban),
  };
}

// B-3b: send an issued invoice to the client by e-mail (ISDOC attached). Reuses
// the SMTP transporter from the notification service — one mail config. On a
// successful send an ISSUED invoice transitions to SENT; re-sending a SENT/paid
// invoice is allowed and only re-audited. Degrades loudly when SMTP is not
// configured (matching the rest of the e-mail stack).
export async function emailInvoice(formData: FormData) {
  const prisma = getPrisma();
  const currentUser = await getCurrentUser();
  await assertCanAccessModule(currentUser, "module.billing");
  assertCanManageInvoices(currentUser);

  const invoiceId = requiredString(formData, "invoiceId");
  const recipientOverride = optionalString(formData, "recipientEmail");
  const customMessage = optionalString(formData, "message");

  const invoice = await prisma.invoice.findFirst({
    where: andWhere(invoiceVisibilityWhere(currentUser), { id: invoiceId }),
    include: {
      lines: { orderBy: { position: "asc" } },
      subject: {
        select: {
          id: true,
          name: true,
          email: true,
          contacts: {
            where: { type: SubjectContactType.EMAIL },
            orderBy: { position: "asc" },
            select: { type: true, value: true, label: true, isPrimary: true },
          },
        },
      },
    },
  });
  if (!invoice) {
    throw new Error("Faktura nenalezena.");
  }
  if (!EMAILABLE_STATUSES.has(invoice.status)) {
    throw new Error("E-mailem lze odeslat jen vystavenou fakturu.");
  }
  if (invoice.external) {
    throw new Error(EXTERNAL_INVOICE_MESSAGE);
  }

  const subjectEmail = pickInvoiceRecipient(
    invoice.subject.contacts,
    invoice.subject.email,
  );
  const knownEmails = subjectEmails(invoice.subject.contacts, invoice.subject.email).map(
    (email) => email.toLowerCase(),
  );
  const recipient = (recipientOverride ?? subjectEmail).trim();
  if (!isValidEmail(recipient)) {
    throw new Error(
      "Klient nemá platnou e-mailovou adresu — zadejte ji ručně do pole příjemce.",
    );
  }
  // Příjemce odlišný od adresy evidované u klienta — auditujeme zvlášť, ať jde
  // dohledat, kam doklad skutečně šel a že šlo o ruční přepis.
  const recipientOverridden = !knownEmails.includes(recipient.toLowerCase());

  // Idempotence: odmítni opakované odeslání těsně po předchozím (dvojí klik /
  // retry akce). Okno je krátké, vědomé pozdější přeposlání zůstává možné.
  const lastSent = await prisma.auditLog.findFirst({
    where: { entityType: "Invoice", entityId: invoice.id, action: "EMAIL_SENT" },
    orderBy: { createdAt: "desc" },
    select: { createdAt: true },
  });
  if (
    isWithinResendDedupeWindow(lastSent?.createdAt.getTime() ?? null, Date.now())
  ) {
    throw new Error(
      "Faktura byla právě odeslána. Pokud chcete e-mail poslat znovu, zkuste to za chvíli.",
    );
  }

  const transporter = getSmtpTransporter();
  if (!transporter) {
    throw new Error(
      "Odesílání e-mailů není nakonfigurováno (SMTP). Kontaktujte správce systému.",
    );
  }

  // ISDOC attachment — if it can't be built (missing snapshot etc.), send the
  // summary e-mail without it rather than failing the whole send.
  const attachments: Array<{
    filename: string;
    content: string;
    contentType: string;
  }> = [];
  let hadIsdoc = false;
  try {
    const xml = buildIsdocXml(mapInvoiceToIsdocInput(invoice));
    attachments.push({
      filename: isdocAttachmentFilename(invoice.number),
      content: xml,
      contentType: "application/xml; charset=utf-8",
    });
    hadIsdoc = true;
  } catch (error) {
    if (!(error instanceof IsdocExportError)) {
      throw error;
    }
  }

  const supplier = supplierFromSnapshot(invoice.supplierSnapshot);
  const email = buildInvoiceEmail(
    {
      number: invoice.number,
      issueDate: invoice.issueDate,
      dueDate: invoice.dueDate,
      variableSymbol: invoice.variableSymbol,
      subtotalCzk: invoice.subtotalCzk,
      vatCzk: invoice.vatCzk,
      totalCzk: invoice.totalCzk,
      vatMode: invoice.vatMode,
      supplier,
    },
    { senderName: supplier?.legalName, customMessage },
  );

  try {
    await transporter.sendMail({
      from: process.env.SMTP_FROM,
      to: recipient,
      subject: email.subject,
      text: email.text,
      html: email.html,
      attachments,
    });
  } catch (error) {
    // SMTP je nakonfigurované, ale doručení selhalo (timeout/auth/relay). Nech
    // stopu (bez PII obsahu) a vyhoď srozumitelnou hlášku; status zůstane ISSUED.
    await prisma.auditLog.create({
      data: {
        entityType: "Invoice",
        entityId: invoice.id,
        action: "EMAIL_FAILED",
        changedById: currentUser.id,
        organizationId: currentUser.organizationId,
        newValue: auditJson({
          recipient,
          reason: (error instanceof Error ? error.message : String(error)).slice(
            0,
            200,
          ),
        }),
      },
    });
    throw new Error(
      "Odeslání e-mailu selhalo. Zkontrolujte nastavení SMTP a zkuste to znovu.",
    );
  }

  // The mail is out; record it and advance the status atomically. The update is
  // guarded by status=ISSUED (TOCTOU: faktura mohla být mezitím stornována — pak
  // ji do SENT nepřeklápíme). Re-send vystavené/zaplacené faktury jen audituje.
  await prisma.$transaction(async (tx) => {
    await tx.invoice.updateMany({
      where: { id: invoice.id, status: InvoiceStatus.ISSUED },
      data: { status: InvoiceStatus.SENT },
    });
    await tx.auditLog.create({
      data: {
        entityType: "Invoice",
        entityId: invoice.id,
        action: "EMAIL_SENT",
        changedById: currentUser.id,
        organizationId: currentUser.organizationId,
        newValue: auditJson({
          recipient,
          override: recipientOverridden,
          hadIsdoc,
          subjectId: invoice.subject.id,
        }),
      },
    });
  });

  revalidatePath("/billing/invoices");
  revalidatePath(`/billing/invoices/${invoiceId}`);
  revalidatePath("/billing");
}

// Delete a DRAFT invoice (cascade removes its lines). ISSUED+ are never deleted.
export async function deleteDraftInvoice(formData: FormData) {
  const prisma = getPrisma();
  const currentUser = await getCurrentUser();
  await assertCanAccessModule(currentUser, "module.billing");
  assertCanManageInvoices(currentUser);

  const invoiceId = requiredString(formData, "invoiceId");

  await prisma.$transaction(async (tx) => {
    // Načtení i kontrola statusu UVNITŘ tx (atomické, jako cancel/issue) —
    // brání souběžnému smazání faktury, která mezitím přešla do ISSUED.
    const invoice = await tx.invoice.findFirst({
      where: andWhere(invoiceVisibilityWhere(currentUser), { id: invoiceId }),
    });
    if (!invoice) {
      throw new Error("Faktura nenalezena.");
    }
    if (invoice.status !== InvoiceStatus.DRAFT) {
      throw new Error("Smazat lze pouze rozpracovanou fakturu.");
    }

    // Retainerový DRAFT zamyká kryté/přesahové work-logy (na rozdíl od běžného
    // draftu) — uvolni je před smazáním, ať je lze znovu vyfakturovat.
    await tx.workLog.updateMany({
      where: { invoicedInvoiceId: invoiceId },
      data: { invoicedAt: null, invoicedInvoiceId: null },
    });
    // Cascade smaže řádky i případný RetainerInvoicePeriod.
    await tx.invoice.delete({ where: { id: invoiceId } });
    await tx.auditLog.create({
      data: {
        entityType: "Invoice",
        entityId: invoiceId,
        action: "DELETE",
        changedById: currentUser.id,
        organizationId: currentUser.organizationId,
        oldValue: auditJson({ status: invoice.status, number: invoice.number }),
      },
    });
  });

  revalidatePath("/billing/invoices");
  redirect("/billing/invoices");
}
