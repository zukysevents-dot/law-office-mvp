import { notFound } from "next/navigation";

import { updateTask } from "@/app/actions/tasks";
import { Field, SelectInput, TextArea, TextInput } from "@/components/form-field";
import { PageHeader } from "@/components/page-header";
import { Section } from "@/components/section";
import { TaskPeopleFields } from "@/components/task-people-fields";
import { TaskRecurrenceFields } from "@/components/task-recurrence-fields";
import { Button, ButtonLink } from "@/components/ui/button";
import { SearchableField } from "@/components/ui/searchable-select";
import { DatabaseNotice } from "@/components/ui/database-notice";
import { EmptyState } from "@/components/ui/empty-state";
import { getTeamOptionsWithMembers } from "@/lib/assignments-overview.server";
import { getCurrentUser } from "@/lib/auth";
import { dateInputValue } from "@/lib/form-values";
import {
  options,
  taskDeadlineTypeLabels,
  taskPriorityLabels,
  taskStatusLabels,
} from "@/lib/labels";
import { safeQuery } from "@/lib/db-safe";
import { getOrgUserOptions } from "@/lib/org-users";
import {
  andWhere,
  canEditRecord,
  caseVisibilityWhere,
  projectVisibilityWhere,
} from "@/lib/permissions";
import { getPrisma } from "@/lib/prisma";
import {
  taskPeopleFromRecord,
  taskPeopleSelect,
} from "@/lib/tasks/task-people";
import { AccessDenied } from "@/components/access-denied";
import { moduleAccessDenial } from "@/lib/module-access.server";

export const dynamic = "force-dynamic";

type TaskEditProps = {
  params: Promise<{ id: string }>;
};

async function loadTaskEdit(id: string) {
  const prisma = getPrisma();
  const currentUser = await getCurrentUser();
  const [task, projects, cases, users, teams] = await Promise.all([
    // Lidé na úkolu (obsahuje i userId/role, takže další řešitel projde
    // canEditRecord; dohled ne — úkol upravovat nesmí).
    prisma.task.findUnique({ where: { id }, include: taskPeopleSelect }),
    prisma.project.findMany({
      where: andWhere(
        { archivedAt: null },
        projectVisibilityWhere(currentUser),
      ),
      orderBy: { name: "asc" },
      select: { id: true, name: true },
    }),
    prisma.case.findMany({
      where: andWhere(
        { archivedAt: null },
        caseVisibilityWhere(currentUser),
      ),
      orderBy: { name: "asc" },
      select: {
        id: true,
        name: true,
        fileNumber: true,
        project: { select: { name: true } },
      },
    }),
    getOrgUserOptions(currentUser),
    getTeamOptionsWithMembers(prisma, currentUser.organizationId),
  ]);
  const editable = task && canEditRecord(currentUser, "Task", task) ? task : null;
  const people = editable ? taskPeopleFromRecord(editable) : null;

  // Uložení lidé, kteří už nejsou aktivními členy kanceláře, zůstávají
  // ve výběru (aby se dali odebrat a nezmizeli potichu při uložení).
  const userOptions = [...users];
  for (const person of [
    ...(people?.assignees ?? []),
    ...(people?.supervisors ?? []),
  ]) {
    if (!userOptions.some((user) => user.id === person.id)) {
      userOptions.push({ id: person.id, name: person.name });
    }
  }

  return {
    task: editable,
    people,
    projects,
    cases,
    users: userOptions,
    teams,
  };
}

type TaskEditData = Awaited<ReturnType<typeof loadTaskEdit>>;

const emptyTaskEdit: TaskEditData = {
  task: null,
  people: null,
  projects: [],
  cases: [],
  users: [],
  teams: [],
};

export default async function TaskEditPage({ params }: TaskEditProps) {
  const accessUser = await getCurrentUser();
  const accessDenied = await moduleAccessDenial(accessUser, "module.tasks");
  if (accessDenied) {
    return <AccessDenied title="Úkoly" message={accessDenied} />;
  }

  const { id } = await params;
  const result = await safeQuery<TaskEditData>(
    emptyTaskEdit,
    () => loadTaskEdit(id),
  );

  if (result.databaseReady && !result.data.task) {
    notFound();
  }

  const { task, people, projects, cases, users, teams } = result.data;

  return (
    <>
      <PageHeader
        title="Upravit úkol"
        description="Úprava zadání, odpovědností, workflow a termínů úkolu."
        action={
          <ButtonLink href={`/tasks/${id}`} variant="secondary">
            Zpět na detail
          </ButtonLink>
        }
      />
      <DatabaseNotice
        databaseReady={result.databaseReady}
        error={result.error}
      />
      {task ? (
        <Section>
          <form action={updateTask} className="grid gap-4">
            <input type="hidden" name="id" value={task.id} />
            <Field label="Název">
              <TextInput name="title" defaultValue={task.title} required />
            </Field>
            <div className="grid gap-4 md:grid-cols-2">
              <SearchableField
                label="Projekt"
                name="projectId"
                defaultValue={task.projectId ?? ""}
                emptyLabel="Bez projektu"
                options={projects.map((project) => ({
                  value: project.id,
                  label: project.name,
                }))}
              />
              <SearchableField
                label="Případ"
                name="caseId"
                defaultValue={task.caseId ?? ""}
                emptyLabel="Bez případu"
                options={cases.map((legalCase) => ({
                  value: legalCase.id,
                  label: `${legalCase.name}${
                    legalCase.fileNumber ? `, ${legalCase.fileNumber}` : ""
                  }${legalCase.project ? ` / ${legalCase.project.name}` : ""}`,
                }))}
              />
            </div>
            <TaskPeopleFields
              users={users}
              teams={teams}
              defaultAssigneeIds={people?.assignees.map((person) => person.id) ?? []}
              defaultSupervisorIds={
                people?.supervisors.map((person) => person.id) ?? []
              }
              defaultResponsibleUserId={task.responsibleUserId ?? ""}
              responsibleEmptyLabel="Bez odpovědné osoby"
            />
            <div className="grid gap-4 md:grid-cols-3">
              <Field label="Status">
                <SelectInput name="status" defaultValue={task.status}>
                  {options.taskStatuses.map((status) => (
                    <option key={status} value={status}>
                      {taskStatusLabels[status]}
                    </option>
                  ))}
                </SelectInput>
              </Field>
              <Field label="Priorita">
                <SelectInput name="priority" defaultValue={task.priority}>
                  {options.taskPriorities.map((priority) => (
                    <option key={priority} value={priority}>
                      {taskPriorityLabels[priority]}
                    </option>
                  ))}
                </SelectInput>
              </Field>
              <Field label="Typ deadline">
                <SelectInput name="deadlineType" defaultValue={task.deadlineType}>
                  {options.taskDeadlineTypes.map((deadlineType) => (
                    <option key={deadlineType} value={deadlineType}>
                      {taskDeadlineTypeLabels[deadlineType]}
                    </option>
                  ))}
                </SelectInput>
              </Field>
            </div>
            <div className="grid gap-4 md:grid-cols-2">
              <Field label="Start date">
                <TextInput
                  name="startDate"
                  type="date"
                  defaultValue={dateInputValue(task.startDate)}
                />
              </Field>
              <Field label="Deadline">
                <TextInput
                  name="deadline"
                  type="date"
                  defaultValue={dateInputValue(task.deadline)}
                />
              </Field>
            </div>
            <TaskRecurrenceFields
              defaultUnit={task.recurrenceUnit ?? ""}
              defaultInterval={task.recurrenceInterval}
              defaultEndDate={dateInputValue(task.recurrenceEndDate)}
            />
            <Field label="SharePoint URL">
              <TextInput
                name="sharepointUrl"
                type="url"
                defaultValue={task.sharepointUrl ?? ""}
              />
            </Field>
            <Field label="Krátký popis">
              <TextArea
                name="shortDescription"
                defaultValue={task.shortDescription ?? ""}
              />
            </Field>
            <Field label="Detailní popis">
              <TextArea
                name="detailedDescription"
                defaultValue={task.detailedDescription ?? ""}
                className="min-h-36"
              />
            </Field>
            <div className="flex flex-wrap gap-2">
              <Button type="submit" pendingLabel="Ukládám…">Uložit úkol</Button>
              <ButtonLink href={`/tasks/${task.id}`} variant="ghost">
                Zrušit
              </ButtonLink>
            </div>
          </form>
        </Section>
      ) : (
        <EmptyState>Editace úkolu není dostupná bez databáze.</EmptyState>
      )}
    </>
  );
}
