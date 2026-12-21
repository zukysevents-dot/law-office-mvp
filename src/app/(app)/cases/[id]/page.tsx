import Link from "next/link";
import { notFound } from "next/navigation";

import { archiveCase, restoreCase } from "@/app/actions/cases";
import {
  addCaseAssignment,
  removeCaseAssignee,
  removeCaseTeamAssignment,
} from "@/app/actions/case-assignees";
import { shareCase } from "@/app/actions/portal";
import { addCaseSubjectRelation } from "@/app/actions/subject-relations";
import { ArchiveActionForm } from "@/components/archive-action-form";
import { ArchiveNotice } from "@/components/archive-notice";
import { AssigneeSection } from "@/components/assignee-section";
import { CaseDeadlinesSection } from "@/components/case-deadlines-section";
import { deadlineDetailsSelect } from "@/components/deadlines/deadline-details";
import { deadlineExtensionsSelect } from "@/components/deadlines/deadline-extension-history";
import { DueDateText } from "@/components/due-date-text";
import { CaseDocumentsSection } from "@/components/case-documents-section";
import {
  MatterCommentsSection,
  type MatterCommentRow,
} from "@/components/matter-comments-section";
import { Field, SelectInput, TextArea } from "@/components/form-field";
import { PageHeader } from "@/components/page-header";
import { ReferenceForm } from "@/components/reference-form";
import { Section } from "@/components/section";
import { WorkLogTotals } from "@/components/work-log-totals";
import { SharepointFolderField } from "@/components/sharepoint-folder-field";
import { SharepointNotice } from "@/components/sharepoint-notice";
import { Badge } from "@/components/ui/badge";
import { Button, ButtonLink } from "@/components/ui/button";
import { SearchableField } from "@/components/ui/searchable-select";
import { DatabaseNotice } from "@/components/ui/database-notice";
import { EmptyState } from "@/components/ui/empty-state";
import { ModuleKey, SubjectRole } from "@/generated/prisma/enums";
import {
  personAssigneeDisplaySelect,
  teamAssignmentDisplaySelect,
} from "@/lib/assignments";
import { getTeamOptions } from "@/lib/assignments-overview.server";
import { getCurrentUser } from "@/lib/auth";
import { getOrgUserOptions } from "@/lib/org-users";
import { isModuleEnabled } from "@/lib/entitlements";
import { formatDate, formatDateUtc, formatHours, formatMoney } from "@/lib/format";
import {
  caseStatusLabels,
  options,
  subjectRoleLabels,
  taskStatusLabels,
} from "@/lib/labels";
import { safeQuery } from "@/lib/db-safe";
import {
  andWhere,
  canManageDeadlines,
  canManageDocuments,
  canManagePortal,
  canManageReferences,
  canArchiveRecords,
  canEditAuthoredEntry,
  canEditRecord,
  canOpenAssignments,
  canViewRates,
  caseVisibilityWhere,
  courtHearingVisibilityWhere,
  deadlineVisibilityWhere,
  documentTemplateVisibilityWhere,
  documentVisibilityWhere,
  matterCommentVisibilityWhere,
  referenceVisibilityWhere,
  subjectVisibilityWhere,
  taskVisibilityWhere,
  workLogVisibilityWhere,
} from "@/lib/permissions";
import { getPrisma } from "@/lib/prisma";
import {
  formatAssigneeNames,
  taskPeopleFromRecord,
  taskPeopleSelect,
} from "@/lib/tasks/task-people";
import { subjectRoleTone, taskDueDateState } from "@/lib/status-tones";
import { AccessDenied } from "@/components/access-denied";
import { canAccessModule, moduleAccessDenial } from "@/lib/module-access.server";
import {
  emptyWorkLogTotals,
  loadWorkLogTotals,
} from "@/lib/work-logs/totals";

export const dynamic = "force-dynamic";

type CaseDetailProps = {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ sharepoint?: string }>;
};

async function loadCase(id: string) {
  const prisma = getPrisma();
  const currentUser = await getCurrentUser();

  const [legalCase, subjects, assigneeCandidates, teamOptions, commentRows] = await Promise.all([
    prisma.case.findFirst({
      where: andWhere({ id }, caseVisibilityWhere(currentUser)),
      include: {
        project: {
          select: {
            id: true,
            name: true,
            mainSubject: { select: { id: true, name: true } },
            // Řešitelé projektu vidí i tento případ — ukazují se jako zdědění.
            responsibleUser: { select: { name: true } },
            assignees: personAssigneeDisplaySelect,
            teamAssignments: teamAssignmentDisplaySelect,
          },
        },
        responsibleUser: { select: { name: true } },
        assignees: personAssigneeDisplaySelect,
        teamAssignments: teamAssignmentDisplaySelect,
        subjectRelations: {
          orderBy: { createdAt: "desc" },
          include: {
            subject: { select: { id: true, name: true, ico: true } },
            createdBy: { select: { name: true } },
          },
        },
        references: {
          where: andWhere(
            { archivedAt: null },
            referenceVisibilityWhere(currentUser),
          ),
          orderBy: [{ endDate: "asc" }, { startDate: "desc" }],
          include: {
            project: { select: { id: true, name: true } },
            subject: { select: { id: true, name: true } },
          },
        },
        tasks: {
          where: andWhere(
            { archivedAt: null },
            taskVisibilityWhere(currentUser),
          ),
          orderBy: { createdAt: "desc" },
          select: {
            id: true,
            title: true,
            status: true,
            deadline: true,
            ...taskPeopleSelect,
          },
        },
        workLogs: {
          where: andWhere(
            { archivedAt: null },
            workLogVisibilityWhere(currentUser),
          ),
          orderBy: [{ workDate: "desc" }, { createdAt: "desc" }],
          take: 100,
          select: {
            id: true,
            // organizationId + userId: canEditRecord u odkazu „Upravit“.
            organizationId: true,
            userId: true,
            // Vyfakturovaný výkaz je zamčený fakturou — bez „Upravit“.
            invoicedAt: true,
            workDate: true,
            hours: true,
            description: true,
            user: { select: { name: true } },
            task: { select: { id: true, title: true } },
          },
        },
      },
    }),
    prisma.subject.findMany({
      where: andWhere(
        { archivedAt: null },
        subjectVisibilityWhere(currentUser),
      ),
      orderBy: { name: "asc" },
      select: { id: true, name: true, ico: true },
    }),
    // Kandidáti na řešitele = aktivní členové a aktivní týmy téže kanceláře.
    getOrgUserOptions(currentUser),
    getTeamOptions(prisma, currentUser.organizationId),
    prisma.matterComment.findMany({
      where: andWhere(
        { caseId: id, archivedAt: null },
        matterCommentVisibilityWhere(currentUser),
      ),
      orderBy: { createdAt: "desc" },
      take: 200,
      select: {
        id: true,
        organizationId: true,
        authorId: true,
        body: true,
        createdAt: true,
        editedAt: true,
        author: { select: { name: true } },
      },
    }),
  ]);

  const comments: MatterCommentRow[] = commentRows.map((comment) => ({
    id: comment.id,
    body: comment.body,
    createdAt: comment.createdAt,
    editedAt: comment.editedAt,
    author: comment.author,
    canEdit: canEditAuthoredEntry(currentUser, comment),
  }));

  // Výkazy: úprava, souhrn a odkaz na seznam jen s přístupem do Výkazů práce.
  const canOpenWorkLogs =
    legalCase != null &&
    (await canAccessModule(currentUser, "module.workLogs"));
  const workLogTotals = canOpenWorkLogs
    ? await loadWorkLogTotals(
        prisma,
        andWhere(
          { caseId: id, archivedAt: null },
          workLogVisibilityWhere(currentUser),
        ),
        canViewRates(currentUser),
      )
    : emptyWorkLogTotals;

  const deadlinesEnabled =
    legalCase != null &&
    (await canAccessModule(currentUser, "module.deadlines"));

  const [deadlines, hearings, memberRows, archivedDeadlineCount] = deadlinesEnabled
    ? await Promise.all([
        prisma.deadline.findMany({
          where: andWhere(
            { caseId: id, archivedAt: null },
            deadlineVisibilityWhere(currentUser),
          ),
          orderBy: { dueDate: "asc" },
          take: 200,
          select: {
            id: true,
            type: true,
            status: true,
            title: true,
            dueDate: true,
            completedAt: true,
            completionNote: true,
            responsibleUser: { select: { name: true } },
            completedBy: { select: { name: true } },
            extensions: deadlineExtensionsSelect,
            ...deadlineDetailsSelect,
          },
        }),
        prisma.courtHearing.findMany({
          where: andWhere(
            { caseId: id, archivedAt: null },
            courtHearingVisibilityWhere(currentUser),
          ),
          orderBy: { hearingAt: "asc" },
          take: 200,
          select: {
            id: true,
            court: true,
            hearingAt: true,
            room: true,
            responsibleUser: { select: { name: true } },
          },
        }),
        prisma.organizationMember.findMany({
          where: {
            organizationId: currentUser.organizationId ?? undefined,
            status: "ACTIVE",
          },
          orderBy: { user: { name: "asc" } },
          select: { user: { select: { id: true, name: true } } },
        }),
        prisma.deadline.count({
          where: andWhere(
            { caseId: id, archivedAt: { not: null } },
            deadlineVisibilityWhere(currentUser),
          ),
        }),
      ])
    : [[], [], [], 0];

  const documentsEnabled =
    legalCase != null &&
    (await canAccessModule(currentUser, "module.documents"));

  const [documents, templates] = documentsEnabled
    ? await Promise.all([
        prisma.document.findMany({
          where: andWhere(
            { caseId: id, archivedAt: null },
            documentVisibilityWhere(currentUser),
          ),
          orderBy: { createdAt: "desc" },
          take: 200,
          select: {
            id: true,
            kind: true,
            name: true,
            storageUrl: true,
            currentVersion: { select: { version: true } },
          },
        }),
        prisma.documentTemplate.findMany({
          where: andWhere(
            { archivedAt: null, active: true },
            documentTemplateVisibilityWhere(currentUser),
          ),
          orderBy: { name: "asc" },
          take: 200,
          select: { id: true, name: true },
        }),
      ])
    : [[], []];

  const canShareToPortal =
    legalCase != null &&
    canManagePortal(currentUser) &&
    (await isModuleEnabled(currentUser.organizationId, ModuleKey.CLIENT_PORTAL));
  const portalTargets = canShareToPortal
    ? await prisma.portalAccess.findMany({
        where: {
          organizationId: currentUser.organizationId ?? undefined,
          status: "ACTIVE",
        },
        orderBy: { subject: { name: "asc" } },
        select: { id: true, subject: { select: { name: true } } },
      })
    : [];

  return {
    legalCase,
    comments,
    subjects,
    assigneeCandidates,
    teamOptions,
    canOpenAssignments: canOpenAssignments(currentUser),
    canArchive: canArchiveRecords(currentUser),
    canEdit: legalCase ? canEditRecord(currentUser, "Case", legalCase) : false,
    canManageReferences: canManageReferences(currentUser),
    canOpenWorkLogs,
    workLogTotals,
    editableWorkLogIds: canOpenWorkLogs
      ? (legalCase?.workLogs ?? [])
          .filter(
            (log) =>
              !log.invoicedAt && canEditRecord(currentUser, "WorkLog", log),
          )
          .map((log) => log.id)
      : [],
    deadlinesEnabled,
    deadlines,
    archivedDeadlineCount,
    hearings,
    members: memberRows.map((row) => row.user),
    canManageDeadlines: canManageDeadlines(currentUser),
    documentsEnabled,
    documents,
    templates,
    canManageDocuments: canManageDocuments(currentUser),
    portalTargets,
  };
}

type CaseDetailData = Awaited<ReturnType<typeof loadCase>>;

const emptyCaseDetail: CaseDetailData = {
  legalCase: null,
  comments: [],
  subjects: [],
  assigneeCandidates: [],
  teamOptions: [],
  canOpenAssignments: false,
  canArchive: false,
  canEdit: false,
  canManageReferences: false,
  canOpenWorkLogs: false,
  workLogTotals: emptyWorkLogTotals,
  editableWorkLogIds: [],
  deadlinesEnabled: false,
  deadlines: [],
  archivedDeadlineCount: 0,
  hearings: [],
  members: [],
  canManageDeadlines: false,
  documentsEnabled: false,
  documents: [],
  templates: [],
  canManageDocuments: false,
  portalTargets: [],
};

export default async function CaseDetailPage({
  params,
  searchParams,
}: CaseDetailProps) {
  const accessUser = await getCurrentUser();
  const accessDenied = await moduleAccessDenial(accessUser, "module.cases");
  if (accessDenied) {
    return <AccessDenied title="Případy" message={accessDenied} />;
  }
  const showRates = canViewRates(accessUser);

  const { id } = await params;
  const { sharepoint } = await searchParams;
  const result = await safeQuery<CaseDetailData>(
    emptyCaseDetail,
    () => loadCase(id),
  );

  if (result.databaseReady && !result.data.legalCase) {
    notFound();
  }

  const {
    legalCase,
    comments,
    subjects,
    assigneeCandidates,
    teamOptions,
    canOpenAssignments: showManageLink,
    canArchive,
    canEdit,
    canManageReferences,
    canOpenWorkLogs,
    workLogTotals,
    editableWorkLogIds,
    deadlinesEnabled,
    deadlines,
    archivedDeadlineCount,
    hearings,
    members,
    canManageDeadlines: canManageDeadlinesFlag,
    documentsEnabled,
    documents,
    templates,
    canManageDocuments: canManageDocumentsFlag,
    portalTargets,
  } = result.data;
  const additionalClients = legalCase
    ? [
        ...new Map(
          legalCase.subjectRelations
            .filter(
              (relation) =>
                relation.role === SubjectRole.CLIENT &&
                relation.subject.id !== legalCase.project.mainSubject.id,
            )
            .map((relation) => [relation.subject.id, relation.subject]),
        ).values(),
      ]
    : [];

  return (
    <>
      <PageHeader
        title={legalCase?.name ?? "Detail případu"}
        description="Případový kontext, role subjektů, komentáře, reference a související úkoly."
        action={
          legalCase ? (
            <>
              {canEdit ? (
                <ButtonLink href={`/cases/${legalCase.id}/edit`}>
                  Upravit případ
                </ButtonLink>
              ) : null}
              {canArchive ? (
                <ArchiveActionForm
                  action={legalCase.archivedAt ? restoreCase : archiveCase}
                  id={legalCase.id}
                  mode={legalCase.archivedAt ? "restore" : "archive"}
                />
              ) : null}
            </>
          ) : null
        }
      />
      <DatabaseNotice
        databaseReady={result.databaseReady}
        error={result.error}
      />
      <ArchiveNotice archivedAt={legalCase?.archivedAt ?? null} />
      <SharepointNotice status={sharepoint} />
      {legalCase ? (
        <>
          <Section>
            <div className="grid gap-4 md:grid-cols-3">
              <div>
                <p className="text-xs font-semibold uppercase text-stone-500">Stav</p>
                <Badge tone="green">{caseStatusLabels[legalCase.status]}</Badge>
              </div>
              <div>
                <p className="text-xs font-semibold uppercase text-stone-500">
                  Projekt
                </p>
                <Link
                  href={`/projects/${legalCase.project.id}`}
                  className="font-medium text-emerald-950 hover:underline"
                >
                  {legalCase.project.name}
                </Link>
              </div>
              <div>
                <p className="text-xs font-semibold uppercase text-stone-500">
                  Spisová značka
                </p>
                <p>{legalCase.fileNumber ?? "—"}</p>
              </div>
              <div>
                <p className="text-xs font-semibold uppercase text-stone-500">
                  Klient
                </p>
                <Link
                  href={`/subjects/${legalCase.project.mainSubject.id}`}
                  className="font-medium text-emerald-950 hover:underline"
                >
                  {legalCase.project.mainSubject.name}
                </Link>
                {/* Více klientů na případu: subjekty s rolí Klient — na každého
                    z nich lze vykázat práci i vystavit fakturu. */}
                {additionalClients.length > 0 ? (
                  <p className="mt-1 text-sm text-stone-600">
                    Další klienti:{" "}
                    {additionalClients.map((subject, index) => (
                      <span key={subject.id}>
                        {index > 0 ? ", " : null}
                        <Link
                          href={`/subjects/${subject.id}`}
                          className="font-medium text-emerald-950 hover:underline"
                        >
                          {subject.name}
                        </Link>
                      </span>
                    ))}
                  </p>
                ) : null}
              </div>
              <div>
                <p className="text-xs font-semibold uppercase text-stone-500">
                  Odpovědný
                </p>
                <p>{legalCase.responsibleUser?.name ?? "—"}</p>
              </div>
              <div>
                <p className="text-xs font-semibold uppercase text-stone-500">
                  Vytvořeno
                </p>
                <p>{formatDate(legalCase.createdAt)}</p>
              </div>
              <SharepointFolderField
                entityType="Case"
                id={legalCase.id}
                url={legalCase.sharepointUrl}
                canEdit={canEdit}
              />
              <div className="md:col-span-3">
                <p className="text-xs font-semibold uppercase text-stone-500">
                  Poznámka
                </p>
                <p className="whitespace-pre-wrap">{legalCase.note ?? "—"}</p>
              </div>
            </div>
          </Section>
          <AssigneeSection
            title="Řešitelé případu"
            kind="case"
            parentId={legalCase.id}
            assignees={legalCase.assignees}
            teams={legalCase.teamAssignments}
            inherited={{
              responsibleName: legalCase.project.responsibleUser?.name ?? null,
              people: legalCase.project.assignees.map((row) => row.user.name),
              teams: legalCase.project.teamAssignments.map((row) => ({
                name: row.legalTeam.name,
                members: row.legalTeam.members.map((member) => member.user.name),
              })),
            }}
            candidates={assigneeCandidates}
            teamCandidates={teamOptions}
            addAction={addCaseAssignment}
            removeUserAction={removeCaseAssignee}
            removeTeamAction={removeCaseTeamAssignment}
            canEdit={canEdit}
            manageHref={showManageLink ? "/settings/assignments" : null}
          />
          <Section title="Role subjektů">
            {legalCase.subjectRelations.length > 0 ? (
              <div className="table-scroll">
                <table className="w-max min-w-full table-auto">
                  <thead>
                    <tr>
                      <th>Subjekt</th>
                      <th>IČO</th>
                      <th>Role</th>
                      <th>Poznámka</th>
                      <th>Datum</th>
                    </tr>
                  </thead>
                  <tbody>
                    {legalCase.subjectRelations.map((relation) => (
                      <tr key={relation.id}>
                        <td>
                          <Link
                            href={`/subjects/${relation.subject.id}`}
                            className="font-medium text-emerald-950 hover:underline"
                          >
                            {relation.subject.name}
                          </Link>
                        </td>
                        <td>{relation.subject.ico ?? "—"}</td>
                        <td>
                          <Badge tone={subjectRoleTone(relation.role)}>
                            {subjectRoleLabels[relation.role]}
                          </Badge>
                        </td>
                        <td>{relation.note ?? "—"}</td>
                        <td>{formatDate(relation.createdAt)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <EmptyState>Případ zatím nemá role subjektů.</EmptyState>
            )}
          </Section>
          {canEdit ? (
            <Section title="Přidat subjekt k případu">
              <form action={addCaseSubjectRelation} className="grid gap-4">
                <p className="text-sm text-stone-600">
                  Na subjekty s rolí Klient lze k tomuto případu vykazovat práci
                  a vystavit jim fakturu.
                </p>
                <input type="hidden" name="caseId" value={legalCase.id} />
                <input type="hidden" name="projectId" value={legalCase.project.id} />
                <div className="grid gap-4 md:grid-cols-2">
                  <SearchableField
                    label="Subjekt"
                    name="subjectId"
                    emptyLabel="Vyberte subjekt"
                    required
                    options={subjects.map((subject) => ({
                      value: subject.id,
                      label: subject.ico
                        ? `${subject.name}, IČO ${subject.ico}`
                        : subject.name,
                    }))}
                  />
                  <Field label="Role subjektu">
                    <SelectInput name="role" defaultValue="CLIENT">
                      {options.subjectRoles.map((role) => (
                        <option key={role} value={role}>
                          {subjectRoleLabels[role]}
                        </option>
                      ))}
                    </SelectInput>
                  </Field>
                </div>
                <Field label="Poznámka">
                  <TextArea name="note" />
                </Field>
                <div>
                  <Button type="submit" pendingLabel="Přidávám…">Přidat vazbu</Button>
                </div>
              </form>
            </Section>
          ) : null}
          {deadlinesEnabled ? (
            <CaseDeadlinesSection
              caseId={legalCase.id}
              deadlines={deadlines}
              archivedDeadlineCount={archivedDeadlineCount}
              hearings={hearings}
              members={members}
              canManage={canManageDeadlinesFlag}
            />
          ) : null}
          <MatterCommentsSection
            kind="case"
            parentId={legalCase.id}
            comments={comments}
          />
          <Section title="Úkoly případu">
            {legalCase.tasks.length > 0 ? (
              <div className="table-scroll">
                <table className="w-max min-w-full table-auto">
                  <thead>
                    <tr>
                      <th>Úkol</th>
                      <th>Řešitelé</th>
                      <th>Stav</th>
                      <th>Deadline</th>
                    </tr>
                  </thead>
                  <tbody>
                    {legalCase.tasks.map((task) => (
                      <tr key={task.id}>
                        <td>
                          <Link
                            href={`/tasks/${task.id}`}
                            className="font-medium text-emerald-950 hover:underline"
                          >
                            {task.title}
                          </Link>
                        </td>
                        <td>
                          {formatAssigneeNames(
                            taskPeopleFromRecord(task).assignees,
                          ) || "—"}
                        </td>
                        <td>{taskStatusLabels[task.status]}</td>
                        <td>
                          <DueDateText
                            date={task.deadline}
                            state={taskDueDateState(task.deadline, task.status)}
                          />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <EmptyState>Případ zatím nemá úkoly.</EmptyState>
            )}
          </Section>
          <Section title="Výkazy práce případu">
            {canOpenWorkLogs ? (
              <div className="flex flex-wrap items-start justify-between gap-x-4">
                <WorkLogTotals
                  totals={workLogTotals}
                  shownCount={legalCase.workLogs.length}
                  label="Celkem za případ"
                />
                <ButtonLink
                  href={`/work-logs?caseId=${legalCase.id}`}
                  variant="secondary"
                  className="mb-3 h-8 px-3"
                >
                  Všechny výkazy případu
                </ButtonLink>
              </div>
            ) : null}
            {legalCase.workLogs.length > 0 ? (
              <div className="table-scroll">
                <table className="w-max min-w-full table-auto">
                  <thead>
                    <tr>
                      <th>Datum</th>
                      <th>Pracovník</th>
                      <th>Úkol</th>
                      <th>Hodiny</th>
                      <th>Popis</th>
                      {editableWorkLogIds.length > 0 ? <th>Akce</th> : null}
                    </tr>
                  </thead>
                  <tbody>
                    {legalCase.workLogs.map((log) => (
                      <tr key={log.id}>
                        <td>{formatDateUtc(log.workDate)}</td>
                        <td>{log.user?.name ?? "—"}</td>
                        <td>
                          {log.task ? (
                            <Link
                              href={`/tasks/${log.task.id}`}
                              className="font-medium text-emerald-950 hover:underline"
                            >
                              {log.task.title}
                            </Link>
                          ) : (
                            "—"
                          )}
                        </td>
                        <td>{formatHours(log.hours)}</td>
                        <td className="max-w-md">{log.description ?? "—"}</td>
                        {editableWorkLogIds.length > 0 ? (
                          <td>
                            {editableWorkLogIds.includes(log.id) ? (
                              <ButtonLink
                                href={`/work-logs/${log.id}/edit?returnTo=${encodeURIComponent(`/cases/${legalCase.id}`)}`}
                                variant="ghost"
                                className="h-8 px-3"
                              >
                                Upravit
                              </ButtonLink>
                            ) : null}
                          </td>
                        ) : null}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <EmptyState>Případ zatím nemá výkazy práce.</EmptyState>
            )}
          </Section>
          {documentsEnabled ? (
            <CaseDocumentsSection
              caseId={legalCase.id}
              documents={documents}
              templates={templates}
              canManage={canManageDocumentsFlag}
            />
          ) : null}
          {portalTargets.length > 0 ? (
            <Section title="Sdílet spis s klientem">
              <form action={shareCase} className="flex flex-wrap items-end gap-3">
                <input type="hidden" name="caseId" value={legalCase.id} />
                <Field label="Klient (portálový přístup)">
                  <SelectInput
                    name="portalAccessId"
                    defaultValue={portalTargets[0].id}
                  >
                    {portalTargets.map((target) => (
                      <option key={target.id} value={target.id}>
                        {target.subject.name}
                      </option>
                    ))}
                  </SelectInput>
                </Field>
                <Button type="submit" variant="secondary">
                  Sdílet spis
                </Button>
              </form>
              <p className="mt-2 text-xs text-stone-600">
                Klient uvidí jen stav a spisovou značku, ne interní poznámky.
              </p>
            </Section>
          ) : null}
          <Section title="Reference případu">
            {legalCase.references.length > 0 ? (
              <div className="table-scroll">
                <table className="w-max min-w-full table-auto">
                  <thead>
                    <tr>
                      <th>Název</th>
                      <th>Právní odvětví</th>
                      {showRates ? <th>Hodnota</th> : null}
                      <th>Období</th>
                      <th>Subjekt</th>
                      <th>Popis</th>
                    </tr>
                  </thead>
                  <tbody>
                    {legalCase.references.map((reference) => (
                      <tr key={reference.id}>
                        <td className="font-medium text-stone-950">
                          {reference.title}
                        </td>
                        <td>{reference.legalArea ?? "—"}</td>
                        {showRates ? (
                          <td>{formatMoney(reference.valueCzk)}</td>
                        ) : null}
                        <td>
                          {formatDateUtc(reference.startDate)} –{" "}
                          {reference.endDate
                            ? formatDateUtc(reference.endDate)
                            : "Probíhající"}
                        </td>
                        <td>{reference.subject?.name ?? "—"}</td>
                        <td className="max-w-md">{reference.description ?? "—"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <EmptyState>Případ zatím nemá reference.</EmptyState>
            )}
          </Section>
          {canManageReferences ? (
            <Section title="Přidat referenci k případu">
              <ReferenceForm
                returnTo={`/cases/${legalCase.id}`}
                fixedProjectId={legalCase.project.id}
                fixedCaseId={legalCase.id}
                fixedSubjectId={legalCase.project.mainSubject.id}
              />
            </Section>
          ) : null}
        </>
      ) : (
        <EmptyState>Detail případu není dostupný bez databáze.</EmptyState>
      )}
    </>
  );
}
