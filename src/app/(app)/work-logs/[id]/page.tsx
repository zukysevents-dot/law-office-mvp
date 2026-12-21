import Link from "next/link";
import { notFound } from "next/navigation";

import { returnWorkLogsToApproval } from "@/app/actions/billing";
import { AccessDenied } from "@/components/access-denied";
import { ArchiveNotice } from "@/components/archive-notice";
import { PageHeader } from "@/components/page-header";
import { Section } from "@/components/section";
import { Badge } from "@/components/ui/badge";
import { Button, ButtonLink } from "@/components/ui/button";
import { DatabaseNotice } from "@/components/ui/database-notice";
import { EmptyState } from "@/components/ui/empty-state";
import { ModuleKey } from "@/generated/prisma/enums";
import { getCurrentUser } from "@/lib/auth";
import { billingActionMessage } from "@/lib/billing";
import {
  approverDecisionWhere,
  returnableToApprovalWhere,
} from "@/lib/billing-approvals";
import { getApprovalAccess } from "@/lib/billing-approvals.server";
import { safeQuery } from "@/lib/db-safe";
import { isModuleEnabled } from "@/lib/entitlements";
import { formatCaseLabel, formatDateUtc, formatHours, formatMoney } from "@/lib/format";
import {
  approvalStatusLabels,
  billingStatusLabels,
  internalTaskCategoryLabels,
} from "@/lib/labels";
import { moduleAccessDenial } from "@/lib/module-access.server";
import {
  andWhere,
  billingApproverWorkLogWhere,
  canEditRecord,
  canViewRates,
  workLogVisibilityWhere,
} from "@/lib/permissions";
import { getPrisma } from "@/lib/prisma";
import { safeInternalRedirectPath } from "@/lib/form";
import { firstParam, type SearchParamValue } from "@/lib/search-params";
import { billingStatusTone } from "@/lib/status-tones";

export const dynamic = "force-dynamic";

type WorkLogDetailProps = {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, SearchParamValue>>;
};

// Detail výkazu práce jen ke čtení (cíl odkazů ze zpětné vazby). Úpravy
// zůstávají na /work-logs/[id]/edit pro toho, kdo výkaz smí upravit.
async function loadWorkLog(id: string) {
  const currentUser = await getCurrentUser();
  const prisma = getPrisma();
  // Stejný rozsah jako seznam výkazů: schvalovatel u klienta vidí i výkazy,
  // které schvaluje, jinak by „Detail“ ze seznamu končil 404.
  const access = await getApprovalAccess(prisma, currentUser);
  const visible =
    access.canApprove && !access.canApproveAll
      ? andWhere(
          { organizationId: currentUser.organizationId },
          {
            OR: [
              workLogVisibilityWhere(currentUser),
              billingApproverWorkLogWhere(currentUser.id),
            ],
          },
        )
      : workLogVisibilityWhere(currentUser);
  const workLog = await prisma.workLog.findFirst({
    where: andWhere({ id }, visible),
    select: {
      id: true,
      organizationId: true,
      userId: true,
      workDate: true,
      hours: true,
      amountCzk: true,
      description: true,
      billingStatus: true,
      approvalStatus: true,
      legalArea: true,
      internalCategory: true,
      archivedAt: true,
      invoicedAt: true,
      user: { select: { name: true } },
      subject: { select: { id: true, name: true } },
      project: { select: { id: true, name: true } },
      case: { select: { id: true, name: true, fileNumber: true } },
      task: { select: { id: true, title: true } },
    },
  });
  // „Vrátit ke schválení“ jen tomu, kdo by tento výkaz směl schválit, a jen u
  // rozhodnutého, nevyfakturovaného výkazu — stejná podmínka jako v akci.
  let canReturnToApproval = false;
  if (
    workLog &&
    !workLog.invoicedAt &&
    (await isModuleEnabled(currentUser.organizationId, ModuleKey.BILLING))
  ) {
    const decisionWhere = approverDecisionWhere(currentUser, access);
    canReturnToApproval =
      decisionWhere !== null &&
      (await prisma.workLog.count({
        where: andWhere({ id }, decisionWhere, returnableToApprovalWhere),
      })) > 0;
  }
  return {
    workLog,
    // Vyfakturovaný výkaz je zamčený fakturou — úpravu nenabízet.
    canEdit: workLog
      ? !workLog.invoicedAt && canEditRecord(currentUser, "WorkLog", workLog)
      : false,
    canReturnToApproval,
  };
}

type WorkLogDetailData = Awaited<ReturnType<typeof loadWorkLog>>;

function Item({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <p className="text-xs font-semibold uppercase text-stone-500">{label}</p>
      <div>{children}</div>
    </div>
  );
}

const linkClass = "font-medium text-emerald-950 hover:underline";

export default async function WorkLogDetailPage({
  params,
  searchParams,
}: WorkLogDetailProps) {
  const accessUser = await getCurrentUser();
  const accessDenied = await moduleAccessDenial(accessUser, "module.workLogs");
  if (accessDenied) {
    return <AccessDenied title="Výkazy práce" message={accessDenied} />;
  }
  const showRates = canViewRates(accessUser);

  const { id } = await params;
  const query = await searchParams;
  const billingError = billingActionMessage(firstParam(query, "billingError"));
  // Návrat do stejně vyfiltrovaného seznamu, ze kterého uživatel přišel.
  const returnTo = safeInternalRedirectPath(
    firstParam(query, "returnTo"),
    "/work-logs",
  );
  const returnQuery =
    returnTo === "/work-logs" ? "" : `?returnTo=${encodeURIComponent(returnTo)}`;
  const result = await safeQuery<WorkLogDetailData>(
    { workLog: null, canEdit: false, canReturnToApproval: false },
    () => loadWorkLog(id),
  );
  if (result.databaseReady && !result.data.workLog) {
    notFound();
  }
  const { workLog, canEdit, canReturnToApproval } = result.data;

  return (
    <>
      <PageHeader
        title="Detail výkazu práce"
        description={
          workLog
            ? `${formatDateUtc(workLog.workDate)} · ${workLog.user?.name ?? "—"}`
            : undefined
        }
        action={
          <>
            {workLog && canEdit ? (
              <ButtonLink href={`/work-logs/${workLog.id}/edit${returnQuery}`}>
                Upravit výkaz
              </ButtonLink>
            ) : null}
            <ButtonLink href={returnTo} variant="secondary">
              Zpět na výkazy
            </ButtonLink>
          </>
        }
      />
      <DatabaseNotice databaseReady={result.databaseReady} error={result.error} />
      <ArchiveNotice archivedAt={workLog?.archivedAt ?? null} />
      {billingError ? (
        <p
          role="alert"
          className="mb-4 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-900"
        >
          {billingError}
        </p>
      ) : null}
      {workLog ? (
        <Section>
          <div className="grid gap-4 md:grid-cols-3">
            <Item label="Datum">{formatDateUtc(workLog.workDate)}</Item>
            <Item label="Pracovník">{workLog.user?.name ?? "—"}</Item>
            <Item label="Hodiny">{formatHours(workLog.hours)} h</Item>
            <Item label="Klient">
              {workLog.subject ? (
                <Link href={`/subjects/${workLog.subject.id}`} className={linkClass}>
                  {workLog.subject.name}
                </Link>
              ) : (
                "—"
              )}
            </Item>
            <Item label="Projekt">
              {workLog.project ? (
                <Link href={`/projects/${workLog.project.id}`} className={linkClass}>
                  {workLog.project.name}
                </Link>
              ) : (
                "—"
              )}
            </Item>
            <Item label="Případ">
              {workLog.case ? (
                <Link href={`/cases/${workLog.case.id}`} className={linkClass}>
                  {formatCaseLabel(workLog.case)}
                </Link>
              ) : (
                "—"
              )}
            </Item>
            <Item label="Úkol">
              {workLog.task ? (
                <Link href={`/tasks/${workLog.task.id}`} className={linkClass}>
                  {workLog.task.title}
                </Link>
              ) : (
                "—"
              )}
            </Item>
            <Item label="Fakturace">
              <Badge tone={billingStatusTone(workLog.billingStatus)}>
                {billingStatusLabels[workLog.billingStatus]}
              </Badge>
            </Item>
            <Item label="Schválení">
              <div className="flex flex-wrap items-center gap-2">
                <span>{approvalStatusLabels[workLog.approvalStatus]}</span>
                {workLog.invoicedAt ? (
                  <Badge tone="dark">Vyfakturováno</Badge>
                ) : canReturnToApproval ? (
                  <form action={returnWorkLogsToApproval}>
                    <input type="hidden" name="workLogId" value={workLog.id} />
                    <input
                      type="hidden"
                      name="returnTo"
                      value={`/work-logs/${workLog.id}${returnQuery}`}
                    />
                    <Button
                      type="submit"
                      variant="ghost"
                      className="h-8 px-3"
                      pendingLabel="Vracím…"
                    >
                      Vrátit ke schválení
                    </Button>
                  </form>
                ) : null}
              </div>
            </Item>
            <Item label={workLog.internalCategory ? "Kategorie" : "Právní oblast"}>
              {workLog.internalCategory
                ? internalTaskCategoryLabels[workLog.internalCategory]
                : workLog.legalArea ?? "—"}
            </Item>
            {showRates ? (
              <Item label="Částka">{formatMoney(workLog.amountCzk)}</Item>
            ) : null}
            <div className="md:col-span-3">
              <Item label="Popis">
                <p className="whitespace-pre-wrap">{workLog.description ?? "—"}</p>
              </Item>
            </div>
          </div>
        </Section>
      ) : (
        <EmptyState>Detail výkazu není dostupný bez databáze.</EmptyState>
      )}
    </>
  );
}
