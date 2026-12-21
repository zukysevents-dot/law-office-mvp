import Link from "next/link";
import { Plus } from "lucide-react";

import { createCase } from "@/app/actions/cases";
import { CascadingMatterSelect } from "@/components/cascading-matter-select";
import {
  AssigneeCell,
  AssigneeFilterField,
  TeamSelectField,
} from "@/components/assignee-cell";
import { ColumnVisibilityPanel } from "@/components/column-visibility-panel";
import { Field, SelectInput, TextArea, TextInput } from "@/components/form-field";
import { PageHeader } from "@/components/page-header";
import { RowClickNav } from "@/components/row-click-nav";
import { Section } from "@/components/section";
import { Badge } from "@/components/ui/badge";
import { Button, ButtonLink } from "@/components/ui/button";
import { DatabaseNotice } from "@/components/ui/database-notice";
import { EmptyState } from "@/components/ui/empty-state";
import {
  archiveFilterLabels,
  archivedWhere,
  archiveFilterValue,
} from "@/lib/archive-filter";
import {
  assigneeFilterValue,
  assigneeLabels,
  caseAssigneeFilterWhere,
  parseAssigneeFilter,
  personAssigneeDisplaySelect,
  teamAssignmentDisplaySelect,
} from "@/lib/assignments";
import { getTeamOptions } from "@/lib/assignments-overview.server";
import { getCurrentUser } from "@/lib/auth";
import { safeQuery } from "@/lib/db-safe";
import { formatDate } from "@/lib/format";
import { getOrgUserOptions } from "@/lib/org-users";
import { caseStatusLabels, options } from "@/lib/labels";
import {
  andWhere,
  canViewRates,
  caseVisibilityWhere,
  projectVisibilityWhere,
  subjectVisibilityWhere,
} from "@/lib/permissions";
import { getPrisma } from "@/lib/prisma";
import { filterFormKey } from "@/lib/search-params";
import {
  getCurrentTableView,
  getDefaultTableView,
} from "@/lib/table-view-preference-service";
import type { TableViewState } from "@/lib/table-view-preferences";
import { AccessDenied } from "@/components/access-denied";
import { moduleAccessDenial } from "@/lib/module-access.server";

export const dynamic = "force-dynamic";

type CasesPageProps = {
  searchParams: Promise<{
    archive?: string;
    projectId?: string;
    subjectId?: string;
    assignee?: string;
  }>;
};

type DisplayAssignees = {
  assignees: Array<{ user: { name: string } }>;
  teamAssignments: Array<{ legalTeam: { name: string } }>;
};

type CasesPageData = {
  cases: Array<{
    id: string;
    name: string;
    fileNumber: string | null;
    status: keyof typeof caseStatusLabels;
    sharepointUrl: string | null;
    note: string | null;
    createdAt: Date;
    updatedAt: Date;
    project: {
      id: string;
      name: string;
      mainSubject: { id: string; name: string } | null;
    } & DisplayAssignees;
    responsibleUser: { name: string } | null;
  } & DisplayAssignees>;
  projects: Array<{ id: string; name: string; mainSubjectId: string }>;
  subjects: Array<{ id: string; name: string }>;
  users: Array<{ id: string; name: string }>;
  teams: Array<{ id: string; name: string }>;
  tableView: TableViewState;
};

export default async function CasesPage({ searchParams }: CasesPageProps) {
  const accessUser = await getCurrentUser();
  const accessDenied = await moduleAccessDenial(accessUser, "module.cases");
  if (accessDenied) {
    return <AccessDenied title="Případy" message={accessDenied} />;
  }
  const showRates = canViewRates(accessUser);

  const params = await searchParams;
  const archive = archiveFilterValue(params.archive);
  const projectId = params.projectId ?? "";
  const subjectId = params.subjectId ?? "";
  const assigneeFilter = parseAssigneeFilter(params.assignee);
  const assignee = assigneeFilterValue(assigneeFilter);
  const result = await safeQuery<CasesPageData>(
    {
      cases: [],
      projects: [],
      subjects: [],
      users: [],
      teams: [],
      tableView: getDefaultTableView("cases"),
    },
    async () => {
      const prisma = getPrisma();
      const currentUser = await getCurrentUser();
      const tableView = await getCurrentTableView("cases");
      const [cases, projects, subjects, users, teams] = await Promise.all([
        prisma.case.findMany({
          where: andWhere(
            archivedWhere(archive),
            caseVisibilityWhere(currentUser),
            {
              ...(projectId ? { projectId } : {}),
              ...(subjectId
                ? { project: { mainSubjectId: subjectId } }
                : {}),
            },
            caseAssigneeFilterWhere(assigneeFilter, currentUser.id),
          ),
          orderBy: { createdAt: "desc" },
          include: {
            project: {
              select: {
                id: true,
                name: true,
                mainSubject: { select: { id: true, name: true } },
                assignees: personAssigneeDisplaySelect,
                teamAssignments: teamAssignmentDisplaySelect,
              },
            },
            responsibleUser: { select: { name: true } },
            assignees: personAssigneeDisplaySelect,
            teamAssignments: teamAssignmentDisplaySelect,
          },
        }),
        prisma.project.findMany({
          where: andWhere(
            { archivedAt: null },
            projectVisibilityWhere(currentUser),
          ),
          orderBy: { name: "asc" },
          select: { id: true, name: true, mainSubjectId: true },
        }),
        prisma.subject.findMany({
          where: andWhere(
            { archivedAt: null },
            subjectVisibilityWhere(currentUser),
          ),
          orderBy: { name: "asc" },
          select: { id: true, name: true },
        }),
        getOrgUserOptions(currentUser),
        getTeamOptions(prisma, currentUser.organizationId),
      ]);

      return { cases, projects, subjects, users, teams, tableView };
    },
  );
  const visibleColumnSet = new Set(result.data.tableView.visibleColumns);

  return (
    <>
      <PageHeader
        title="Případy"
        description="Případy jsou vedené pod projekty a mohou nést vlastní spisovou značku."
        action={
          <ButtonLink href="#new-case">
            <Plus className="h-4 w-4" aria-hidden="true" />
            Nový případ
          </ButtonLink>
        }
      />
      <DatabaseNotice
        databaseReady={result.databaseReady}
        error={result.error}
      />
      <Section>
        <form
          key={filterFormKey(params)}
          className="grid gap-3 md:grid-cols-2 xl:grid-cols-4"
        >
          <CascadingMatterSelect
            subjects={result.data.subjects}
            projects={result.data.projects}
            cases={[]}
            defaultSubjectId={subjectId}
            defaultProjectId={projectId}
            includeCase={false}
            filterMode
          />
          <AssigneeFilterField
            value={assignee}
            teams={result.data.teams}
            users={result.data.users}
          />
          <Field label="Archiv">
            <SelectInput name="archive" defaultValue={archive}>
              {Object.entries(archiveFilterLabels).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </SelectInput>
          </Field>
          <Button type="submit" variant="secondary" className="self-end">
            Filtrovat
          </Button>
          {subjectId || projectId || assignee || archive !== "active" ? (
            <ButtonLink href="/cases" variant="ghost" className="self-end">
              Zrušit filtry
            </ButtonLink>
          ) : null}
        </form>
      </Section>
      <Section title="Seznam případů">
        <ColumnVisibilityPanel
          tableKey="cases"
          columns={result.data.tableView.columns}
          visibleColumns={result.data.tableView.visibleColumns}
        />
        {result.data.cases.length > 0 ? (
          <RowClickNav>
          <div className="table-scroll">
            <table className="w-max min-w-full">
              <thead>
                <tr>
                  {result.data.tableView.columns
                    .filter((column) => visibleColumnSet.has(column.id))
                    .map((column) => (
                      <th key={column.id}>{column.label}</th>
                    ))}
                  <th>Akce</th>
                </tr>
              </thead>
              <tbody>
                {result.data.cases.map((legalCase) => (
                  <tr
                    key={legalCase.id}
                    data-href={`/cases/${legalCase.id}`}
                    tabIndex={0}
                    aria-label={`Otevřít případ ${legalCase.name}`}
                    className="cursor-pointer focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-emerald-900"
                  >
                    {visibleColumnSet.has("mainSubject") ? (
                      <td>
                        {legalCase.project.mainSubject ? (
                          <Link
                            href={`/subjects/${legalCase.project.mainSubject.id}`}
                            className="text-emerald-950 hover:underline"
                          >
                            {legalCase.project.mainSubject.name}
                          </Link>
                        ) : (
                          "—"
                        )}
                      </td>
                    ) : null}
                    {visibleColumnSet.has("name") ? (
                      <td className="max-w-xs">
                        <Link
                          href={`/cases/${legalCase.id}`}
                          className="font-medium text-emerald-950 hover:underline"
                        >
                          {legalCase.name}
                        </Link>
                      </td>
                    ) : null}
                    {visibleColumnSet.has("project") ? (
                      <td>
                        <Link
                          href={`/projects/${legalCase.project.id}`}
                          className="text-emerald-950 hover:underline"
                        >
                          {legalCase.project.name}
                        </Link>
                      </td>
                    ) : null}
                    {visibleColumnSet.has("fileNumber") ? (
                      <td>{legalCase.fileNumber ?? "—"}</td>
                    ) : null}
                    {visibleColumnSet.has("responsibleUser") ? (
                      <td>{legalCase.responsibleUser?.name ?? "—"}</td>
                    ) : null}
                    {visibleColumnSet.has("assignees") ? (
                      <td>
                        <AssigneeCell
                          labels={assigneeLabels(
                            legalCase.teamAssignments,
                            legalCase.assignees,
                          )}
                          inheritedLabels={assigneeLabels(
                            legalCase.project.teamAssignments,
                            legalCase.project.assignees,
                          )}
                        />
                      </td>
                    ) : null}
                    {visibleColumnSet.has("status") ? (
                      <td>
                        <Badge tone="green">
                          {caseStatusLabels[legalCase.status]}
                        </Badge>
                      </td>
                    ) : null}
                    {visibleColumnSet.has("sharePointUrl") ? (
                      <td className="max-w-xs truncate">
                        {legalCase.sharepointUrl ?? "—"}
                      </td>
                    ) : null}
                    {visibleColumnSet.has("note") ? (
                      <td className="max-w-md">{legalCase.note ?? "—"}</td>
                    ) : null}
                    {visibleColumnSet.has("createdAt") ? (
                      <td>{formatDate(legalCase.createdAt)}</td>
                    ) : null}
                    {visibleColumnSet.has("updatedAt") ? (
                      <td>{formatDate(legalCase.updatedAt)}</td>
                    ) : null}
                    <td>
                      <ButtonLink
                        href={`/cases/${legalCase.id}`}
                        variant="ghost"
                        className="h-8 px-3"
                      >
                        Detail
                      </ButtonLink>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          </RowClickNav>
        ) : (
          <EmptyState>
            {subjectId || projectId || assignee || archive !== "active"
              ? "Filtru neodpovídá žádný případ."
              : "Zatím nejsou založené žádné případy."}
          </EmptyState>
        )}
      </Section>
      <Section title="Nový případ" id="new-case" className="scroll-mt-6">
        <form action={createCase} className="grid gap-4">
          {/* createCase čte jen projectId; subjekt výběr projektu pouze zužuje. */}
          <CascadingMatterSelect
            key={`${subjectId}:${projectId}`}
            subjects={result.data.subjects}
            projects={result.data.projects}
            cases={[]}
            includeCase={false}
            requireProject
            subjectLabel="Subjekt"
            subjectPlaceholder="Vyberte subjekt"
            // Subjekt z URL, který v nabídce není (archivovaný, cizí), by
            // nabídku projektů vyprázdnil, aniž by byl ve výběru vidět.
            defaultSubjectId={
              result.data.subjects.some((subject) => subject.id === subjectId)
                ? subjectId
                : ""
            }
            defaultProjectId={projectId}
          />
          <Field label="Název případu">
            <TextInput name="name" required />
          </Field>
          <div className="grid gap-4 md:grid-cols-3">
            <Field label="Spisová značka">
              <TextInput name="fileNumber" />
            </Field>
            <Field label="Odpovědný uživatel">
              <SelectInput name="responsibleUserId">
                <option value="">Bez přiřazení</option>
                {result.data.users.map((user) => (
                  <option key={user.id} value={user.id}>
                    {user.name}
                  </option>
                ))}
              </SelectInput>
            </Field>
            <Field label="Stav">
              <SelectInput name="status" defaultValue="ACTIVE">
                {options.caseStatuses.map((status) => (
                  <option key={status} value={status}>
                    {caseStatusLabels[status]}
                  </option>
                ))}
              </SelectInput>
            </Field>
          </div>
          <TeamSelectField
            teams={result.data.teams}
            hint="Řešitelé projektu vidí případ automaticky. Další řešitele přidáte v detailu."
          />
          {showRates ? (
            <Field label="Hodinová sazba">
              <TextInput name="hourlyRate" type="number" min="0" step="0.01" />
            </Field>
          ) : null}
          <Field label="SharePoint URL">
            <TextInput name="sharepointUrl" type="url" />
          </Field>
          <Field label="Poznámka">
            <TextArea name="note" />
          </Field>
          <div>
            <Button type="submit" pendingLabel="Vytvářím…">Vytvořit případ</Button>
          </div>
        </form>
      </Section>
    </>
  );
}
