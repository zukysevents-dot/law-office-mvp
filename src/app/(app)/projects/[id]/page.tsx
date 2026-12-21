import Link from "next/link";
import { notFound } from "next/navigation";

import { archiveProject, restoreProject } from "@/app/actions/projects";
import {
  addProjectAssignment,
  removeProjectAssignee,
  removeProjectTeamAssignment,
} from "@/app/actions/project-assignees";
import { addProjectSubjectRelation } from "@/app/actions/subject-relations";
import { ArchiveActionForm } from "@/components/archive-action-form";
import { AssigneeSection } from "@/components/assignee-section";
import {
  MatterCommentsSection,
  type MatterCommentRow,
} from "@/components/matter-comments-section";
import { ArchiveNotice } from "@/components/archive-notice";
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
import {
  personAssigneeDisplaySelect,
  teamAssignmentDisplaySelect,
} from "@/lib/assignments";
import { getTeamOptions } from "@/lib/assignments-overview.server";
import { getCurrentUser } from "@/lib/auth";
import { getOrgUserOptions } from "@/lib/org-users";
import { formatDate, formatHours, formatMoney } from "@/lib/format";
import {
  options,
  projectStatusLabels,
  subjectRoleLabels,
  taskStatusLabels,
} from "@/lib/labels";
import { safeQuery } from "@/lib/db-safe";
import {
  andWhere,
  canArchiveRecords,
  canEditAuthoredEntry,
  canEditRecord,
  canManageReferences,
  canOpenAssignments,
  canViewRates,
  caseVisibilityWhere,
  matterCommentVisibilityWhere,
  projectVisibilityWhere,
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
import { subjectRoleTone } from "@/lib/status-tones";
import { AccessDenied } from "@/components/access-denied";
import {
  canAccessModule,
  moduleAccessDenial,
} from "@/lib/module-access.server";
import {
  emptyWorkLogTotals,
  loadWorkLogTotals,
} from "@/lib/work-logs/totals";

export const dynamic = "force-dynamic";

type ProjectDetailProps = {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ sharepoint?: string }>;
};

async function loadProject(id: string) {
  const prisma = getPrisma();
  const currentUser = await getCurrentUser();

  // Úprava výkazu, souhrn a odkaz na seznam jen s přístupem do Výkazů práce.
  const canOpenWorkLogs = await canAccessModule(currentUser, "module.workLogs");
  const [
    project,
    subjects,
    users,
    teamOptions,
    commentRows,
    workLogTotals,
  ] = await Promise.all([
    prisma.project.findFirst({
      where: andWhere({ id }, projectVisibilityWhere(currentUser)),
      include: {
        mainSubject: { select: { id: true, name: true, ico: true } },
        responsibleUser: { select: { name: true } },
        assignees: personAssigneeDisplaySelect,
        teamAssignments: teamAssignmentDisplaySelect,
        subjectRelations: {
          orderBy: { createdAt: "desc" },
          include: {
            subject: { select: { id: true, name: true, ico: true } },
            case: { select: { id: true, name: true, fileNumber: true } },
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
            case: { select: { id: true, name: true, fileNumber: true } },
            subject: { select: { id: true, name: true } },
          },
        },
        cases: {
          where: andWhere(
            { archivedAt: null },
            caseVisibilityWhere(currentUser),
          ),
          orderBy: { createdAt: "desc" },
          select: { id: true, name: true, fileNumber: true, status: true },
        },
        tasks: {
          where: andWhere(
            { archivedAt: null },
            taskVisibilityWhere(currentUser),
          ),
          orderBy: { createdAt: "desc" },
          take: 10,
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
          orderBy: { workDate: "desc" },
          take: 10,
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
        { projectId: id, archivedAt: null },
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
    // Souhrn za celý projekt (výkazy na případech nesou i projectId).
    canOpenWorkLogs
      ? loadWorkLogTotals(
          prisma,
          andWhere(
            { projectId: id, archivedAt: null },
            workLogVisibilityWhere(currentUser),
          ),
          canViewRates(currentUser),
        )
      : emptyWorkLogTotals,
  ]);

  const comments: MatterCommentRow[] = commentRows.map((comment) => ({
    id: comment.id,
    body: comment.body,
    createdAt: comment.createdAt,
    editedAt: comment.editedAt,
    author: comment.author,
    canEdit: canEditAuthoredEntry(currentUser, comment),
  }));

  return {
    project,
    comments,
    subjects,
    users,
    teamOptions,
    canOpenAssignments: canOpenAssignments(currentUser),
    canArchive: canArchiveRecords(currentUser),
    canEdit: project ? canEditRecord(currentUser, "Project", project) : false,
    canManageReferences: canManageReferences(currentUser),
    canOpenWorkLogs,
    workLogTotals,
    editableWorkLogIds: canOpenWorkLogs
      ? (project?.workLogs ?? [])
          .filter(
            (log) =>
              !log.invoicedAt && canEditRecord(currentUser, "WorkLog", log),
          )
          .map((log) => log.id)
      : [],
  };
}

type ProjectDetailData = Awaited<ReturnType<typeof loadProject>>;

const emptyProjectDetail: ProjectDetailData = {
  project: null,
  comments: [],
  subjects: [],
  users: [],
  teamOptions: [],
  canOpenAssignments: false,
  canArchive: false,
  canEdit: false,
  canManageReferences: false,
  canOpenWorkLogs: false,
  workLogTotals: emptyWorkLogTotals,
  editableWorkLogIds: [],
};

export default async function ProjectDetailPage({
  params,
  searchParams,
}: ProjectDetailProps) {
  const accessUser = await getCurrentUser();
  const accessDenied = await moduleAccessDenial(accessUser, "module.projects");
  if (accessDenied) {
    return <AccessDenied title="Projekty" message={accessDenied} />;
  }
  const showRates = canViewRates(accessUser);

  const { id } = await params;
  const { sharepoint } = await searchParams;
  const result = await safeQuery<ProjectDetailData>(
    emptyProjectDetail,
    () => loadProject(id),
  );

  if (result.databaseReady && !result.data.project) {
    notFound();
  }

  const {
    project,
    comments,
    subjects,
    users,
    teamOptions,
    canOpenAssignments: showManageLink,
    canArchive,
    canEdit,
    canManageReferences,
    canOpenWorkLogs,
    workLogTotals,
    editableWorkLogIds,
  } = result.data;

  return (
    <>
      <PageHeader
        title={project?.name ?? "Detail projektu"}
        description="Projektový kontext, komentáře, případy, úkoly, reference a poslední výkazy práce."
        action={
          project ? (
            <>
              <ButtonLink
                href={`/cases?projectId=${project.id}#new-case`}
                variant="secondary"
              >
                Nový případ
              </ButtonLink>
              <ButtonLink
                href={`/tasks?projectId=${project.id}#new-task`}
                variant="secondary"
              >
                Nový úkol
              </ButtonLink>
              {canEdit ? (
                <ButtonLink href={`/projects/${project.id}/edit`}>
                  Upravit projekt
                </ButtonLink>
              ) : null}
              {canArchive ? (
                <ArchiveActionForm
                  action={project.archivedAt ? restoreProject : archiveProject}
                  id={project.id}
                  mode={project.archivedAt ? "restore" : "archive"}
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
      <ArchiveNotice archivedAt={project?.archivedAt ?? null} />
      <SharepointNotice status={sharepoint} />
      {project ? (
        <>
          <Section>
            <div className="grid gap-4 md:grid-cols-3">
              <div>
                <p className="text-xs font-semibold uppercase text-stone-500">Stav</p>
                <Badge tone="green">{projectStatusLabels[project.status]}</Badge>
              </div>
              <div>
                <p className="text-xs font-semibold uppercase text-stone-500">
                  Klient
                </p>
                <Link
                  href={`/subjects/${project.mainSubject.id}`}
                  className="font-medium text-emerald-950 hover:underline"
                >
                  {project.mainSubject.name}
                </Link>
              </div>
              <div>
                <p className="text-xs font-semibold uppercase text-stone-500">
                  Odpovědný
                </p>
                <p>{project.responsibleUser?.name ?? "—"}</p>
              </div>
              {showRates ? (
                <div>
                  <p className="text-xs font-semibold uppercase text-stone-500">
                    Hodinová sazba projektu
                  </p>
                  <p>{formatMoney(project.hourlyRate)}</p>
                </div>
              ) : null}
              <SharepointFolderField
                entityType="Project"
                id={project.id}
                url={project.sharepointUrl}
                canEdit={canEdit}
              />
              <div className="md:col-span-3">
                <p className="text-xs font-semibold uppercase text-stone-500">
                  Poznámka
                </p>
                <p className="whitespace-pre-wrap">{project.note ?? "—"}</p>
              </div>
            </div>
          </Section>
          <AssigneeSection
            title="Řešitelé projektu"
            kind="project"
            parentId={project.id}
            assignees={project.assignees}
            teams={project.teamAssignments}
            candidates={users}
            teamCandidates={teamOptions}
            addAction={addProjectAssignment}
            removeUserAction={removeProjectAssignee}
            removeTeamAction={removeProjectTeamAssignment}
            canEdit={canEdit}
            manageHref={showManageLink ? "/settings/assignments" : null}
          />
          <Section title="Subjektové vazby projektu">
            {project.subjectRelations.length > 0 ? (
              <div className="table-scroll">
                <table className="w-max min-w-full table-auto">
                  <thead>
                    <tr>
                      <th>Subjekt</th>
                      <th>IČO</th>
                      <th>Role</th>
                      <th>Případ</th>
                      <th>Poznámka</th>
                      <th>Vytvořeno</th>
                    </tr>
                  </thead>
                  <tbody>
                    {project.subjectRelations.map((relation) => (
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
                        <td>
                          {relation.case
                            ? `${relation.case.name}${
                                relation.case.fileNumber
                                  ? `, ${relation.case.fileNumber}`
                                  : ""
                              }`
                            : "—"}
                        </td>
                        <td>{relation.note ?? "—"}</td>
                        <td>{formatDate(relation.createdAt)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <EmptyState>Projekt zatím nemá další subjektové vazby.</EmptyState>
            )}
          </Section>
          {canEdit ? (
            <Section title="Přidat subjekt k projektu">
              <form action={addProjectSubjectRelation} className="grid gap-4">
                <p className="text-sm text-stone-600">
                  Na subjekty s rolí Klient lze vykazovat práci k projektu i ke
                  všem jeho případům a vystavit jim fakturu.
                </p>
                <input type="hidden" name="projectId" value={project.id} />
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
          <MatterCommentsSection
            kind="project"
            parentId={project.id}
            comments={comments}
          />
          <Section title="Případy">
            {project.cases.length > 0 ? (
              <div className="table-scroll">
                <table className="w-max min-w-full table-auto">
                  <thead>
                    <tr>
                      <th>Název</th>
                      <th>Spisová značka</th>
                      <th>Stav</th>
                    </tr>
                  </thead>
                  <tbody>
                    {project.cases.map((legalCase) => (
                      <tr key={legalCase.id}>
                        <td>
                          <Link
                            href={`/cases/${legalCase.id}`}
                            className="font-medium text-emerald-950 hover:underline"
                          >
                            {legalCase.name}
                          </Link>
                        </td>
                        <td>{legalCase.fileNumber ?? "—"}</td>
                        <td>{legalCase.status}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <EmptyState>Projekt zatím nemá založené případy.</EmptyState>
            )}
          </Section>
          <Section title="Poslední úkoly">
            {project.tasks.length > 0 ? (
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
                    {project.tasks.map((task) => (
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
                        <td>{formatDate(task.deadline)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <EmptyState>Projekt zatím nemá úkoly.</EmptyState>
            )}
          </Section>
          <Section title="Poslední výkazy práce">
            {canOpenWorkLogs ? (
              <div className="flex flex-wrap items-start justify-between gap-x-4">
                <WorkLogTotals totals={workLogTotals} label="Celkem za projekt" />
                <ButtonLink
                  href={`/work-logs?projectId=${project.id}`}
                  variant="secondary"
                  className="mb-3 h-8 px-3"
                >
                  Všechny výkazy projektu
                </ButtonLink>
              </div>
            ) : null}
            {project.workLogs.length > 0 ? (
              <div className="table-scroll">
                <table className="w-max min-w-full table-auto">
                  <thead>
                    <tr>
                      <th>Datum</th>
                      <th>Uživatel</th>
                      <th>Hodiny</th>
                      <th>Popis</th>
                      {editableWorkLogIds.length > 0 ? <th>Akce</th> : null}
                    </tr>
                  </thead>
                  <tbody>
                    {project.workLogs.map((log) => (
                      <tr key={log.id}>
                        <td>{formatDate(log.workDate)}</td>
                        <td>{log.user?.name ?? "—"}</td>
                        <td>{formatHours(log.hours)}</td>
                        <td>{log.description}</td>
                        {editableWorkLogIds.length > 0 ? (
                          <td>
                            {editableWorkLogIds.includes(log.id) ? (
                              <ButtonLink
                                href={`/work-logs/${log.id}/edit?returnTo=${encodeURIComponent(`/projects/${project.id}`)}`}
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
              <EmptyState>Projekt zatím nemá výkazy práce.</EmptyState>
            )}
          </Section>
          <Section title="Reference projektu">
            {project.references.length > 0 ? (
              <div className="table-scroll">
                <table className="w-max min-w-full table-auto">
                  <thead>
                    <tr>
                      <th>Název</th>
                      <th>Právní odvětví</th>
                      {showRates ? <th>Hodnota</th> : null}
                      <th>Období</th>
                      <th>Případ</th>
                      <th>Popis</th>
                    </tr>
                  </thead>
                  <tbody>
                    {project.references.map((reference) => (
                      <tr key={reference.id}>
                        <td className="font-medium text-stone-950">
                          {reference.title}
                        </td>
                        <td>{reference.legalArea ?? "—"}</td>
                        {showRates ? (
                          <td>{formatMoney(reference.valueCzk)}</td>
                        ) : null}
                        <td>
                          {formatDate(reference.startDate)} –{" "}
                          {reference.endDate
                            ? formatDate(reference.endDate)
                            : "Probíhající"}
                        </td>
                        <td>{reference.case?.name ?? "—"}</td>
                        <td className="max-w-md">{reference.description ?? "—"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <EmptyState>Projekt zatím nemá reference.</EmptyState>
            )}
          </Section>
          {canManageReferences ? (
            <Section title="Přidat referenci k projektu">
              <ReferenceForm
                returnTo={`/projects/${project.id}`}
                fixedProjectId={project.id}
                fixedSubjectId={project.mainSubject.id}
              />
            </Section>
          ) : null}
        </>
      ) : (
        <EmptyState>Detail projektu není dostupný bez databáze.</EmptyState>
      )}
    </>
  );
}
