import { Copy } from "lucide-react";
import { notFound } from "next/navigation";

import {
  archiveWorkLog,
  restoreWorkLog,
  updateWorkLog,
} from "@/app/actions/work-logs";
import { ArchiveActionForm } from "@/components/archive-action-form";
import { ArchiveNotice } from "@/components/archive-notice";
import { CascadingMatterSelect } from "@/components/cascading-matter-select";
import { Field, SelectInput, TextArea, TextInput } from "@/components/form-field";
import { WorkLogCategoryFields } from "@/components/work-log-category-fields";
import { PageHeader } from "@/components/page-header";
import { Section } from "@/components/section";
import { Button, ButtonLink } from "@/components/ui/button";
import { DatabaseNotice } from "@/components/ui/database-notice";
import { EmptyState } from "@/components/ui/empty-state";
import { getCurrentUser } from "@/lib/auth";
import { safeInternalRedirectPath } from "@/lib/form";
import { dateInputValue, numberInputValue } from "@/lib/form-values";
import {
  billingStatusLabels,
  internalTaskCategoryLabels,
  legalAreaOptions,
  options,
} from "@/lib/labels";
import { safeQuery } from "@/lib/db-safe";
import { getOrgUserOptions } from "@/lib/org-users";
import { BillingStatus } from "@/generated/prisma/enums";
import {
  andWhere,
  canArchiveRecords,
  canEditAllWorkLogs,
  canEditRecord,
  canSetBillableStatus,
  canViewRates,
  caseVisibilityWhere,
  projectVisibilityWhere,
  subjectVisibilityWhere,
  taskVisibilityWhere,
} from "@/lib/permissions";
import { getPrisma } from "@/lib/prisma";
import { firstParam } from "@/lib/search-params";
import { withAdditionalClients } from "@/lib/work-logs/create-form.server";
import { hoursInputStep } from "@/lib/work-logs/time-rounding";
import { AccessDenied } from "@/components/access-denied";
import { canAccessModule, moduleAccessDenial } from "@/lib/module-access.server";

export const dynamic = "force-dynamic";

type WorkLogEditProps = {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

const WORK_LOG_LIST_PATHS = ["/work-logs", "/work-logs/my"];

async function loadWorkLogEdit(id: string) {
  const prisma = getPrisma();
  const currentUser = await getCurrentUser();
  // Pracovníka smí změnit jen „Upravuje výkazy ostatních“.
  const canChangeWorker = canEditAllWorkLogs(currentUser);
  const workLog = await prisma.workLog.findUnique({
    where: { id },
    include: { user: { select: { id: true, name: true } } },
  });
  // Vlastní subjekt / projekt / případ / úkol výkazu zůstává ve výběru i po
  // archivaci (dokončený úkol se archivuje sám) — jinak by uložení vazbu
  // tiše smazalo.
  const activeOrOwn = (ownId: string | null | undefined) => ({
    OR: [{ archivedAt: null }, ...(ownId ? [{ id: ownId }] : [])],
  });
  const [
    subjects,
    projects,
    cases,
    tasks,
    organization,
    orgUsers,
    canCreateProject,
    canCreateCase,
  ] = await Promise.all([
    prisma.subject.findMany({
      where: andWhere(
        activeOrOwn(workLog?.subjectId),
        subjectVisibilityWhere(currentUser),
      ),
      orderBy: { name: "asc" },
      select: { id: true, name: true, ico: true },
    }),
    prisma.project.findMany({
      where: andWhere(
        activeOrOwn(workLog?.projectId),
        projectVisibilityWhere(currentUser),
      ),
      orderBy: { name: "asc" },
      select: { id: true, name: true, mainSubjectId: true },
    }),
    prisma.case.findMany({
      where: andWhere(
        activeOrOwn(workLog?.caseId),
        caseVisibilityWhere(currentUser),
      ),
      orderBy: { name: "asc" },
      select: {
        id: true,
        name: true,
        projectId: true,
        project: { select: { name: true } },
      },
    }),
    prisma.task.findMany({
      where: andWhere(
        activeOrOwn(workLog?.taskId),
        taskVisibilityWhere(currentUser),
      ),
      orderBy: { createdAt: "desc" },
      select: {
        id: true,
        title: true,
        projectId: true,
        caseId: true,
        // „Moje úkoly“ ve výběru: hlavní řešitel nebo řádek řešitele/dohledu.
        assignedToId: true,
        assignees: {
          where: { userId: currentUser.id },
          select: { userId: true },
        },
      },
    }),
    prisma.organization.findUnique({
      where: { id: currentUser.organizationId },
      select: { billingTimeIncrementMinutes: true },
    }),
    canChangeWorker ? getOrgUserOptions(currentUser) : [],
    canAccessModule(currentUser, "module.projects"),
    canAccessModule(currentUser, "module.cases"),
  ]);

  // Více klientů na spisu: výkaz lze vést i na dalšího klienta projektu /
  // případu (vazba s rolí Klient).
  const withClients = await withAdditionalClients(prisma, currentUser, {
    subjects,
    projects,
    cases,
  });

  // Stávající pracovník zůstává ve výběru, i když už není aktivním členem.
  const worker = workLog?.user;
  const workerOptions =
    worker && !orgUsers.some((user) => user.id === worker.id)
      ? [worker, ...orgUsers]
      : orgUsers;

  return {
    workLog:
      workLog && canEditRecord(currentUser, "WorkLog", workLog)
        ? workLog
        : null,
    canChangeWorker,
    workerOptions,
    subjects,
    projects: withClients.projects,
    cases: withClients.cases,
    tasks: tasks.map((task) => ({
      id: task.id,
      title: task.title,
      projectId: task.projectId,
      caseId: task.caseId,
      mine: task.assignedToId === currentUser.id || task.assignees.length > 0,
    })),
    canArchive: canArchiveRecords(currentUser),
    canViewRates: canViewRates(currentUser),
    canSetBillable: canSetBillableStatus(currentUser),
    timeIncrementMinutes: organization?.billingTimeIncrementMinutes ?? 15,
    canCreateProject,
    canCreateCase,
  };
}

type WorkLogEditData = Awaited<ReturnType<typeof loadWorkLogEdit>>;

const emptyWorkLogEdit: WorkLogEditData = {
  workLog: null,
  canChangeWorker: false,
  workerOptions: [],
  subjects: [],
  projects: [],
  cases: [],
  tasks: [],
  canArchive: false,
  canViewRates: false,
  canSetBillable: false,
  timeIncrementMinutes: 15,
  canCreateProject: false,
  canCreateCase: false,
};

export default async function WorkLogEditPage({
  params,
  searchParams,
}: WorkLogEditProps) {
  const accessUser = await getCurrentUser();
  const accessDenied = await moduleAccessDenial(accessUser, "module.workLogs");
  if (accessDenied) {
    return <AccessDenied title="Výkazy práce" message={accessDenied} />;
  }

  const { id } = await params;
  // Kam se vrátit po uložení / zrušení: vyfiltrovaný seznam, detail projektu,
  // případu či úkolu nebo výkaz pro klienta. Jen interní cesta.
  const returnTo = safeInternalRedirectPath(
    firstParam(await searchParams, "returnTo"),
    "/work-logs",
  );
  const [returnPath, returnQuery = ""] = returnTo.split("#")[0].split("?");
  const returnsToList = WORK_LOG_LIST_PATHS.includes(returnPath);
  // „Duplikovat“ otevírá dialog na seznamu výkazů — filtry z returnTo se
  // zachovají jen tehdy, když returnTo je seznam.
  const duplicateHref = (workLogId: string) => {
    const query = new URLSearchParams(returnsToList ? returnQuery : "");
    query.set("duplicate", workLogId);
    return `${returnsToList ? returnPath : "/work-logs"}?${query.toString()}`;
  };
  const result = await safeQuery<WorkLogEditData>(
    emptyWorkLogEdit,
    () => loadWorkLogEdit(id),
  );

  if (result.databaseReady && !result.data.workLog) {
    notFound();
  }

  const {
    workLog,
    canChangeWorker,
    workerOptions,
    subjects,
    projects,
    cases,
    tasks,
    canArchive,
    canViewRates: showRates,
    canSetBillable,
    timeIncrementMinutes,
    canCreateProject,
    canCreateCase,
  } = result.data;
  const billingStatusChoices: BillingStatus[] = canSetBillable
    ? [
        BillingStatus.BILLABLE,
        BillingStatus.INTERNAL_NON_BILLABLE,
      ]
    : [BillingStatus.BILLABLE, BillingStatus.INTERNAL_NON_BILLABLE];
  // Keep the current status selectable even if the role couldn't normally set it
  // (e.g. a junior editing a partner-approved BILLABLE item).
  const currentBillingStatus = workLog?.billingStatus;
  const billingStatusOptions = (
    currentBillingStatus && !billingStatusChoices.includes(currentBillingStatus)
      ? [currentBillingStatus, ...billingStatusChoices]
      : billingStatusChoices
  ).map((status) => ({ value: status, label: billingStatusLabels[status] }));

  return (
    <>
      <PageHeader
        title="Upravit výkaz práce"
        description="Úprava evidence práce, sazby, částky a fakturačních statusů."
        action={
          <>
            {workLog ? (
              <ButtonLink
                href={duplicateHref(workLog.id)}
                variant="secondary"
              >
                <Copy className="h-4 w-4" aria-hidden="true" />
                Duplikovat
              </ButtonLink>
            ) : null}
            {workLog ? (
              // Vyfakturovaný výkaz nejde archivovat (obnovit ano).
              canArchive && (workLog.archivedAt || !workLog.invoicedAt) ? (
                <ArchiveActionForm
                  action={workLog.archivedAt ? restoreWorkLog : archiveWorkLog}
                  id={workLog.id}
                  mode={workLog.archivedAt ? "restore" : "archive"}
                />
              ) : null
            ) : null}
            <ButtonLink href={returnTo} variant="secondary">
              {returnsToList ? "Zpět na výkazy" : "Zpět"}
            </ButtonLink>
          </>
        }
      />
      <DatabaseNotice
        databaseReady={result.databaseReady}
        error={result.error}
      />
      <ArchiveNotice archivedAt={workLog?.archivedAt ?? null} />
      {workLog?.invoicedAt ? (
        // Zamčeno fakturou: uložení by skončilo chybou, proto místo formuláře.
        <p className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
          Výkaz je vyfakturovaný, proto ho nelze upravit ani archivovat.
          Nejprve stornujte nebo smažte fakturu, na kterou je navázán.
        </p>
      ) : workLog ? (
        <Section>
          <form action={updateWorkLog} className="grid gap-4">
            <input type="hidden" name="id" value={workLog.id} />
            <input type="hidden" name="returnTo" value={returnTo} />
            {/* Stejná kaskáda jako u nového výkazu: subjekt → jeho projekty →
                jejich případy → úkoly; změna nadřazeného vynuluje nepasující. */}
            <CascadingMatterSelect
              subjects={subjects.map((subject) => ({
                id: subject.id,
                name: subject.ico
                  ? `${subject.name}, IČO ${subject.ico}`
                  : subject.name,
              }))}
              projects={projects}
              cases={cases.map((legalCase) => ({
                id: legalCase.id,
                name: legalCase.name,
                projectId: legalCase.projectId,
                projectName: legalCase.project.name,
                clientSubjectIds: legalCase.clientSubjectIds,
              }))}
              tasks={tasks}
              includeTask
              requireCaseForCaseClients
              subjectLabel="Subjekt"
              subjectPlaceholder="Bez subjektu"
              defaultSubjectId={workLog.subjectId ?? ""}
              defaultProjectId={workLog.projectId ?? ""}
              defaultCaseId={workLog.caseId ?? ""}
              defaultTaskId={workLog.taskId ?? ""}
              className="md:grid-cols-2"
              quickCreate={{ project: canCreateProject, case: canCreateCase }}
            />
            {canChangeWorker ? (
              <Field label="Pracovník">
                <SelectInput name="userId" defaultValue={workLog.userId ?? ""}>
                  {workLog.userId ? null : (
                    <option value="">Bez pracovníka</option>
                  )}
                  {workerOptions.map((user) => (
                    <option key={user.id} value={user.id}>
                      {user.name}
                    </option>
                  ))}
                </SelectInput>
              </Field>
            ) : null}
            <div className="grid gap-4 md:grid-cols-3">
              <Field label="Datum práce">
                <TextInput
                  name="workDate"
                  type="date"
                  defaultValue={dateInputValue(workLog.workDate)}
                  required
                />
              </Field>
              <Field label="Hodiny">
                <TextInput
                  name="hours"
                  type="number"
                  min="0"
                  step={hoursInputStep(timeIncrementMinutes, Number(workLog.hours))}
                  defaultValue={numberInputValue(workLog.hours)}
                  required
                />
              </Field>
              {showRates ? (
                <Field label="Sazba">
                  <TextInput
                    name="hourlyRate"
                    type="number"
                    min="0"
                    step="0.01"
                    defaultValue={numberInputValue(workLog.hourlyRate)}
                  />
                </Field>
              ) : null}
            </div>
            <div className={showRates ? "grid gap-4" : "hidden"}>
              {showRates ? (
                <Field label="Částka">
                  <TextInput
                    name="amountCzk"
                    type="number"
                    min="0"
                    step="0.01"
                    defaultValue={numberInputValue(workLog.amountCzk)}
                  />
                </Field>
              ) : null}
            </div>
            {/* Interní hodiny nabízejí interní kategorie místo právní oblasti. */}
            <WorkLogCategoryFields
              billingStatusOptions={billingStatusOptions}
              defaultBillingStatus={workLog.billingStatus}
              legalAreas={legalAreaOptions}
              internalCategories={options.internalTaskCategories.map(
                (category) => ({
                  value: category,
                  label: internalTaskCategoryLabels[category],
                }),
              )}
              defaultLegalArea={workLog.legalArea ?? ""}
              defaultInternalCategory={workLog.internalCategory ?? ""}
            />
            <Field label="Popis">
              <TextArea name="description" defaultValue={workLog.description ?? ""} />
            </Field>
            <div className="flex flex-wrap gap-2">
              <Button type="submit" pendingLabel="Ukládám…">Uložit výkaz</Button>
              <ButtonLink href={returnTo} variant="ghost">
                Zrušit
              </ButtonLink>
            </div>
          </form>
        </Section>
      ) : (
        <EmptyState>Editace výkazu není dostupná bez databáze.</EmptyState>
      )}
    </>
  );
}
