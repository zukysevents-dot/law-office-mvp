"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import type { Prisma } from "@/generated/prisma/client";
import {
  OrganizationMemberStatus,
  TaskAssigneeRole,
  TaskDeadlineType,
  TaskEventType,
  TaskPriority,
  TaskRecurrenceUnit,
  TaskStatus,
} from "@/generated/prisma/enums";
import { setArchived } from "@/lib/archive";
import { auditCreateData, auditJson } from "@/lib/audit";
import { getCurrentUser } from "@/lib/auth";
import {
  enumValue,
  optionalDate,
  optionalNumber,
  optionalString,
  requiredString,
  stringList,
} from "@/lib/form";
import { pragueTodayIso } from "@/lib/deadlines";
import {
  queueTaskCommentNotifications,
  queueTaskCreatedNotifications,
  queueTaskDeadlineChangedNotifications,
  queueTaskPeopleAddedNotifications,
  queueTaskStatusNotifications,
  rearmTaskDeadlineNotifications,
} from "@/lib/notifications/notification-service";
import { resolveVisibleMatterSelection } from "@/lib/matter-integrity.server";
import { assertUserInOrg, assertUsersInOrg } from "@/lib/org-users";
import {
  andWhere,
  assertCanEditRecord,
  assertCanWorkOnTask,
  canEditRecord,
  taskVisibilityWhere,
} from "@/lib/permissions";
import { getPrisma } from "@/lib/prisma";
import { assertCanAccessModule } from "@/lib/module-access.server";
import {
  MAX_TASK_PEOPLE,
  diffTaskPeople,
  normalizeTaskPeople,
  taskAssigneeUserIds,
  taskSupervisorUserIds,
  type NormalizedTaskPeople,
  type TaskPersonRow,
} from "@/lib/tasks/task-people";
import {
  classifyDeadlineChange,
  clampPostponeReason,
  validatePostpone,
} from "@/lib/tasks/deadline-history";
import {
  clampRecurrenceInterval,
  planNextOccurrence,
} from "@/lib/tasks/recurrence";

type Tx = Prisma.TransactionClient;

// Výsledek akcí volaných přes useActionState (dialog „Odložit“): chyby
// validace se vrací inline, chybějící oprávnění také (bez výjimky).
export type TaskActionState = {
  ok: boolean;
  error?: string;
  submittedAt?: number;
};

function revalidateTaskPaths(task: {
  id: string;
  projectId: string | null;
  caseId: string | null;
}) {
  revalidatePath("/tasks");
  revalidatePath("/tasks/archive");
  revalidatePath("/tasks/my");
  revalidatePath(`/tasks/${task.id}`);
  if (task.projectId) {
    revalidatePath(`/projects/${task.projectId}`);
  }
  if (task.caseId) {
    revalidatePath(`/cases/${task.caseId}`);
  }
  revalidatePath("/dashboard");
}

// Řešitelé a dohled z formuláře (TaskPeopleFields): opakovaná pole
// assigneeIds (hlavní první) a supervisorIds, primaryAssigneeId. Starý
// formulář s jediným „assignedToId“ (otevřený v prohlížeči během nasazení)
// funguje dál jako jediný řešitel.
function readTaskPeople(
  formData: FormData,
  responsibleUserId: string | null,
): NormalizedTaskPeople {
  return normalizeTaskPeople({
    assigneeIds: stringList(formData, "assigneeIds", MAX_TASK_PEOPLE),
    supervisorIds: stringList(formData, "supervisorIds", MAX_TASK_PEOPLE),
    primaryAssigneeId: optionalString(formData, "primaryAssigneeId"),
    responsibleUserId,
    legacyAssignedToId: optionalString(formData, "assignedToId"),
  });
}

async function userNames(userIds: readonly string[]) {
  if (userIds.length === 0) {
    return new Map<string, string>();
  }
  const users = await getPrisma().user.findMany({
    where: { id: { in: [...new Set(userIds)] } },
    select: { id: true, name: true },
  });
  return new Map(users.map((user) => [user.id, user.name]));
}

// Zapíše změny řešitelů/dohledu v rámci transakce a každou změnu auditně
// zaznamená (entityType "TaskAssignee", entityId = id úkolu, akce ASSIGN /
// REMOVE / UPDATE). Vrací nově přidané řešitele a dohled (pro notifikace).
async function applyTaskPeople(
  tx: Tx,
  {
    taskId,
    organizationId,
    actorId,
    current,
    next,
    names,
  }: {
    taskId: string;
    organizationId: string;
    actorId: string;
    current: readonly TaskPersonRow[];
    next: NormalizedTaskPeople;
    names: ReadonlyMap<string, string>;
  },
) {
  const diff = diffTaskPeople(current, next);
  const entry = (userId: string, role: TaskAssigneeRole) => ({
    taskId,
    userId,
    userName: names.get(userId) ?? null,
    role,
  });

  if (diff.remove.length > 0) {
    await tx.taskAssignee.deleteMany({
      where: { taskId, userId: { in: diff.remove.map((row) => row.userId) } },
    });
  }
  if (diff.add.length > 0) {
    await tx.taskAssignee.createMany({
      data: diff.add.map((row) => ({
        organizationId,
        taskId,
        userId: row.userId,
        role: row.role,
        assignedById: actorId,
      })),
      skipDuplicates: true,
    });
  }
  for (const change of diff.changeRole) {
    await tx.taskAssignee.updateMany({
      where: { taskId, userId: change.userId },
      data: { role: change.to, assignedById: actorId },
    });
  }

  const audit = [
    ...diff.add.map((row) =>
      auditCreateData({
        organizationId,
        entityType: "TaskAssignee",
        entityId: taskId,
        action: "ASSIGN",
        changedById: actorId,
        newValue: entry(row.userId, row.role),
      }),
    ),
    ...diff.remove.map((row) =>
      auditCreateData({
        organizationId,
        entityType: "TaskAssignee",
        entityId: taskId,
        action: "REMOVE",
        changedById: actorId,
        oldValue: entry(row.userId, row.role),
      }),
    ),
    ...diff.changeRole.map((change) =>
      auditCreateData({
        organizationId,
        entityType: "TaskAssignee",
        entityId: taskId,
        action: "UPDATE",
        changedById: actorId,
        oldValue: entry(change.userId, change.from),
        newValue: entry(change.userId, change.to),
      }),
    ),
  ];
  if (audit.length > 0) {
    await tx.auditLog.createMany({ data: audit });
  }

  const becameRole = (role: TaskAssigneeRole) => [
    ...diff.add.filter((row) => row.role === role).map((row) => row.userId),
    ...diff.changeRole
      .filter((change) => change.to === role)
      .map((change) => change.userId),
  ];
  return {
    addedAssignees: becameRole(TaskAssigneeRole.ASSIGNEE),
    addedSupervisors: becameRole(TaskAssigneeRole.SUPERVISOR),
  };
}

function peopleRows(people: NormalizedTaskPeople): TaskPersonRow[] {
  return [
    ...people.assigneeIds.map((userId) => ({
      userId,
      role: TaskAssigneeRole.ASSIGNEE,
    })),
    ...people.supervisorIds.map((userId) => ({
      userId,
      role: TaskAssigneeRole.SUPERVISOR,
    })),
  ];
}

// Pravidlo opakování z formuláře (TaskRecurrenceFields); prázdná nebo neznámá
// jednotka = úkol se neopakuje.
function readRecurrence(formData: FormData) {
  const unit = optionalString(formData, "recurrenceUnit");
  const recurrenceUnit =
    Object.values(TaskRecurrenceUnit).find((value) => value === unit) ?? null;
  return {
    recurrenceUnit,
    recurrenceInterval: clampRecurrenceInterval(
      optionalNumber(formData, "recurrenceInterval"),
    ),
    recurrenceEndDate: recurrenceUnit
      ? optionalDate(formData, "recurrenceEndDate")
      : null,
  };
}

// Opakovaný úkol: při dokončení založí ve stejné transakci další výskyt
// a pravidlo přesune na něj. Vrací null, když se úkol neopakuje nebo série
// skončila (archivovaný projekt/případ, termín po datu konce). Záměrně
// neexportováno — export ze "use server" modulu by byl veřejná akce.
async function spawnNextOccurrence(tx: Tx, taskId: string, actorId: string) {
  const source = await tx.task.findUnique({
    where: { id: taskId },
    include: {
      assignees: {
        orderBy: { assignedAt: "asc" },
        select: { userId: true, role: true, user: { select: { name: true } } },
      },
      project: { select: { archivedAt: true } },
      case: { select: { archivedAt: true } },
    },
  });
  if (!source?.recurrenceUnit) {
    return null;
  }
  // Atomický zábor pravidla: znovuotevření + nové dokončení ani souběžné
  // odeslání nezaloží druhý výskyt.
  const claimed = await tx.task.updateMany({
    where: { id: taskId, recurrenceUnit: { not: null } },
    data: { recurrenceUnit: null },
  });
  if (claimed.count !== 1) {
    return null;
  }
  if (source.project?.archivedAt || source.case?.archivedAt) {
    return null;
  }
  const next = planNextOccurrence({
    deadline: source.deadline,
    startDate: source.startDate,
    unit: source.recurrenceUnit,
    interval: source.recurrenceInterval,
    endDate: source.recurrenceEndDate,
    todayIso: pragueTodayIso(),
  });
  if (!next) {
    return null;
  }

  // Lidé, kteří mezitím odešli, se do dalšího výskytu nepřenášejí (stejná
  // podmínka jako assertUsersInOrg).
  const { organizationId } = source;
  const assigneeIds = taskAssigneeUserIds(source);
  const supervisorIds = taskSupervisorUserIds(source);
  const members = await tx.organizationMember.findMany({
    where: {
      organizationId,
      userId: {
        in: [...assigneeIds, ...supervisorIds, source.responsibleUserId].filter(
          (id): id is string => Boolean(id),
        ),
      },
      status: OrganizationMemberStatus.ACTIVE,
      user: { is: { active: true } },
    },
    select: { userId: true },
  });
  const active = new Set(members.map((member) => member.userId));
  const responsibleUserId =
    source.responsibleUserId && active.has(source.responsibleUserId)
      ? source.responsibleUserId
      : null;
  const people = normalizeTaskPeople({
    assigneeIds: assigneeIds.filter((id) => active.has(id)),
    supervisorIds: supervisorIds.filter((id) => active.has(id)),
    primaryAssigneeId: source.assignedToId,
    responsibleUserId,
  });

  const created = await tx.task.create({
    data: {
      organizationId,
      title: source.title,
      projectId: source.projectId,
      caseId: source.caseId,
      createdById: source.createdById,
      assignedToId: people.primaryAssigneeId,
      responsibleUserId,
      status: TaskStatus.CREATED,
      priority: source.priority,
      deadlineType: source.deadlineType,
      shortDescription: source.shortDescription,
      detailedDescription: source.detailedDescription,
      sharepointUrl: source.sharepointUrl,
      startDate: next.startDate,
      deadline: next.deadline,
      recurrenceUnit: source.recurrenceUnit,
      recurrenceInterval: source.recurrenceInterval,
      recurrenceEndDate: source.recurrenceEndDate,
    },
  });
  await applyTaskPeople(tx, {
    taskId: created.id,
    organizationId,
    actorId,
    current: [],
    next: people,
    names: new Map(source.assignees.map((row) => [row.userId, row.user.name])),
  });
  await tx.auditLog.create({
    data: auditCreateData({
      organizationId,
      entityType: "Task",
      entityId: created.id,
      action: "CREATE",
      changedById: actorId,
      newValue: {
        title: created.title,
        status: created.status,
        assignedToId: created.assignedToId,
        assigneeIds: people.assigneeIds,
        supervisorIds: people.supervisorIds,
        responsibleUserId: created.responsibleUserId,
        deadline: created.deadline?.toISOString() ?? null,
        recurrenceUnit: created.recurrenceUnit,
        recurrenceInterval: created.recurrenceInterval,
        recurrenceEndDate: created.recurrenceEndDate?.toISOString() ?? null,
        recurredFromTaskId: source.id,
      },
    }),
  });
  await tx.taskEvent.createMany({
    data: [
      {
        organizationId,
        taskId: created.id,
        type: TaskEventType.RECURRED_FROM,
        actorId,
        relatedTaskId: source.id,
      },
      {
        organizationId,
        taskId: source.id,
        type: TaskEventType.RECURRED_TO,
        actorId,
        relatedTaskId: created.id,
      },
    ],
  });

  return { task: created, people };
}

// Po commitu: nový výskyt se musí objevit v seznamech a jeho lidé dostanou
// stejné upozornění jako u ručně založeného úkolu.
async function announceNextOccurrence(
  spawned: Awaited<ReturnType<typeof spawnNextOccurrence>>,
  actorUserId: string,
) {
  if (!spawned) {
    return;
  }
  revalidateTaskPaths(spawned.task);
  revalidatePath("/calendar");
  await queueTaskCreatedNotifications({
    task: { ...spawned.task, assignees: peopleRows(spawned.people) },
    actorUserId,
  });
}

export async function createTask(formData: FormData) {
  const prisma = getPrisma();
  const currentUser = await getCurrentUser();
  await assertCanAccessModule(currentUser, "module.tasks");
  const responsibleUserId = optionalString(formData, "responsibleUserId");
  const people = readTaskPeople(formData, responsibleUserId);
  const matter = await resolveVisibleMatterSelection(prisma, currentUser, {
    projectId: optionalString(formData, "projectId"),
    caseId: optionalString(formData, "caseId"),
  });

  // Řešitelé, dohled i odpovědná osoba musí patřit do kanceláře volajícího.
  await assertUsersInOrg(
    [...people.assigneeIds, ...people.supervisorIds],
    currentUser.organizationId,
  );
  await assertUserInOrg(responsibleUserId, currentUser.organizationId);
  const names = await userNames([
    ...people.assigneeIds,
    ...people.supervisorIds,
  ]);
  const organizationId = currentUser.organizationId;
  if (!organizationId) {
    throw new Error("Nemáte aktivní kancelář.");
  }

  // „Duplikovat“: kopie je běžný nový úkol z formuláře. Zdroj se jen
  // zaznamená (vazba, historie, audit) — a jen když ho uživatel vidí; cizí
  // nebo neviditelné ID se tiše ignoruje (žádný kanál pro zkoušení ID).
  const sourceTaskId = optionalString(formData, "sourceTaskId");
  const source = sourceTaskId
    ? await prisma.task.findFirst({
        where: andWhere(
          { id: sourceTaskId, organizationId },
          taskVisibilityWhere(currentUser),
        ),
        select: { id: true, title: true, projectId: true, caseId: true },
      })
    : null;

  const task = await prisma.$transaction(async (tx) => {
    const created = await tx.task.create({
      data: {
        organizationId,
        duplicatedFromTaskId: source?.id ?? null,
        title: requiredString(formData, "title"),
        projectId: matter.projectId,
        caseId: matter.caseId,
        createdById: currentUser.id,
        // Hlavní řešitel zůstává i ve sloupci assignedToId (kompatibilita).
        assignedToId: people.primaryAssigneeId,
        responsibleUserId,
        status: TaskStatus.CREATED,
        priority: enumValue(
          TaskPriority,
          formData.get("priority"),
          TaskPriority.STANDARD,
        ),
        deadlineType: enumValue(
          TaskDeadlineType,
          formData.get("deadlineType"),
          TaskDeadlineType.INTERNAL,
        ),
        shortDescription: optionalString(formData, "shortDescription"),
        detailedDescription: optionalString(formData, "detailedDescription"),
        sharepointUrl: optionalString(formData, "sharepointUrl"),
        startDate: optionalDate(formData, "startDate"),
        deadline: optionalDate(formData, "deadline"),
        ...readRecurrence(formData),
      },
    });

    await applyTaskPeople(tx, {
      taskId: created.id,
      organizationId,
      actorId: currentUser.id,
      current: [],
      next: people,
      names,
    });

    await tx.auditLog.create({
      data: {
        organizationId,
        entityType: "Task",
        entityId: created.id,
        action: "CREATE",
        changedById: currentUser.id,
        newValue: {
          title: created.title,
          status: created.status,
          assignedToId: created.assignedToId,
          assigneeIds: people.assigneeIds,
          supervisorIds: people.supervisorIds,
          responsibleUserId: created.responsibleUserId,
          deadline: created.deadline?.toISOString() ?? null,
          recurrenceUnit: created.recurrenceUnit,
          recurrenceInterval: created.recurrenceInterval,
          recurrenceEndDate: created.recurrenceEndDate?.toISOString() ?? null,
          duplicatedFromTaskId: created.duplicatedFromTaskId,
        },
      },
    });

    if (source) {
      await tx.taskEvent.createMany({
        data: [
          {
            organizationId,
            taskId: created.id,
            type: TaskEventType.DUPLICATED_FROM,
            actorId: currentUser.id,
            relatedTaskId: source.id,
          },
          {
            organizationId,
            taskId: source.id,
            type: TaskEventType.DUPLICATED_TO,
            actorId: currentUser.id,
            relatedTaskId: created.id,
          },
        ],
      });
      await tx.auditLog.create({
        data: auditCreateData({
          organizationId,
          entityType: "Task",
          entityId: source.id,
          action: "DUPLICATE",
          changedById: currentUser.id,
          newValue: { newTaskId: created.id, title: created.title },
        }),
      });
    }

    return created;
  });

  await queueTaskCreatedNotifications({
    task: { ...task, assignees: peopleRows(people) },
    actorUserId: currentUser.id,
  });

  revalidatePath("/tasks");
  revalidatePath("/tasks/my");
  revalidatePath("/dashboard");
  if (task.projectId) {
    revalidatePath(`/projects/${task.projectId}`);
  }
  if (task.caseId) {
    revalidatePath(`/cases/${task.caseId}`);
  }
  if (source) {
    revalidatePath(`/tasks/${source.id}`);
    revalidatePath("/tasks/archive");
  }
  // Redirect na detail nového úkolu — stejný vzor jako createSubject/updateTask.
  // Bez něj uživatel zůstal na /tasks se starým renderem a nový úkol v seznamu
  // vůbec neviděl (revalidatePath na force-dynamic stránce nemá co invalidovat
  // a refresh() se na tuto stránku nedostane spolehlivě).
  redirect(`/tasks/${task.id}`);
}

export async function updateTask(formData: FormData) {
  const prisma = getPrisma();
  const currentUser = await getCurrentUser();
  await assertCanAccessModule(currentUser, "module.tasks");
  const taskId = requiredString(formData, "id");
  const newStatus = enumValue(
    TaskStatus,
    formData.get("status"),
    TaskStatus.CREATED,
  );

  const oldTask = await prisma.task.findUniqueOrThrow({
    where: { id: taskId },
    include: {
      assignees: {
        orderBy: { assignedAt: "asc" },
        select: { userId: true, role: true, user: { select: { name: true } } },
      },
    },
  });
  // Řešitelé (i další) úkol upravit smí, dohled ne.
  assertCanEditRecord(currentUser, "Task", oldTask);

  // Re-filing the task must respect visibility — can't move it onto a
  // project/case the user can't see (IDOR guard, mirrors createTask).
  const responsibleUserId = optionalString(formData, "responsibleUserId");
  const people = readTaskPeople(formData, responsibleUserId);
  const matter = await resolveVisibleMatterSelection(prisma, currentUser, {
    projectId: optionalString(formData, "projectId"),
    caseId: optionalString(formData, "caseId"),
  });

  // Řešitelé, dohled i odpovědná osoba musí patřit do kanceláře volajícího.
  // Už uložené osoby se nekontrolují znovu (mohly mezitím odejít — jejich
  // odebrání musí projít), ověřují se jen nově přidaní.
  const currentIds = new Set(oldTask.assignees.map((row) => row.userId));
  if (oldTask.assignedToId) {
    currentIds.add(oldTask.assignedToId);
  }
  await assertUsersInOrg(
    [...people.assigneeIds, ...people.supervisorIds].filter(
      (id) => !currentIds.has(id),
    ),
    currentUser.organizationId,
  );
  if (responsibleUserId !== oldTask.responsibleUserId) {
    await assertUserInOrg(responsibleUserId, currentUser.organizationId);
  }
  const names = await userNames([
    ...people.assigneeIds,
    ...people.supervisorIds,
  ]);
  for (const row of oldTask.assignees) {
    if (!names.has(row.userId)) {
      names.set(row.userId, row.user.name);
    }
  }

  const newDeadline = optionalDate(formData, "deadline");
  const deadlineChange = classifyDeadlineChange(oldTask.deadline, newDeadline);

  const statusChanged = oldTask.status !== newStatus;
  const completedAt =
    statusChanged && newStatus === TaskStatus.COMPLETED ? new Date() : undefined;
  const shouldClearCompleted =
    statusChanged &&
    oldTask.status === TaskStatus.COMPLETED &&
    newStatus !== TaskStatus.COMPLETED;

  const { task, added, spawned } = await prisma.$transaction(async (tx) => {
    const updated = await tx.task.update({
      where: { id: taskId },
      data: {
        title: requiredString(formData, "title"),
        projectId: matter.projectId,
        caseId: matter.caseId,
        // Hlavní řešitel zůstává i ve sloupci assignedToId (kompatibilita).
        assignedToId: people.primaryAssigneeId,
        responsibleUserId,
        status: newStatus,
        priority: enumValue(
          TaskPriority,
          formData.get("priority"),
          TaskPriority.STANDARD,
        ),
        deadlineType: enumValue(
          TaskDeadlineType,
          formData.get("deadlineType"),
          TaskDeadlineType.INTERNAL,
        ),
        shortDescription: optionalString(formData, "shortDescription"),
        detailedDescription: optionalString(formData, "detailedDescription"),
        sharepointUrl: optionalString(formData, "sharepointUrl"),
        startDate: optionalDate(formData, "startDate"),
        deadline: newDeadline,
        // Formulář otevřený ještě před nasazením pole opakování neposílá —
        // uložené pravidlo se tím nesmí smazat.
        ...(formData.has("recurrenceUnit") ? readRecurrence(formData) : {}),
        ...(completedAt
          ? { completedAt, archivedAt: completedAt }
          : shouldClearCompleted
            ? { completedAt: null, archivedAt: null }
            : {}),
      },
    });

    if (statusChanged) {
      await tx.taskStatusHistory.create({
        data: {
          taskId,
          oldStatus: oldTask.status,
          newStatus,
          changedById: currentUser.id,
          note: "Status změněn při editaci úkolu",
        },
      });
    }

    // Změna termínu v úpravě úkolu se zapíše do historie úkolu (posun na
    // pozdější datum se počítá jako odložení) a znovu nastaví připomínky.
    if (deadlineChange) {
      await tx.taskEvent.create({
        data: {
          organizationId: oldTask.organizationId,
          taskId,
          type: deadlineChange,
          actorId: currentUser.id,
          oldDeadline: oldTask.deadline,
          newDeadline,
          viaEdit: true,
        },
      });
      await rearmTaskDeadlineNotifications(tx, taskId);
    }

    // Rozdíl se počítá proti uloženým řádkům. Hlavní řešitel zapsaný jen
    // starším kódem (assignedToId bez řádku) tu chybí, takže se mu řádek
    // dopíše (ASSIGN) — nová tabulka se tím srovná s assignedToId.
    const peopleChanges = await applyTaskPeople(tx, {
      taskId,
      organizationId: oldTask.organizationId,
      actorId: currentUser.id,
      current: oldTask.assignees.map((row) => ({
        userId: row.userId,
        role: row.role,
      })),
      next: people,
      names,
    });

    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    const { assignees: _oldAssignees, ...oldTaskFields } = oldTask;
    await tx.auditLog.create({
      data: {
        organizationId: currentUser.organizationId,
        entityType: "Task",
        entityId: taskId,
        action: "UPDATE",
        changedById: currentUser.id,
        oldValue: auditJson({
          ...oldTaskFields,
          assigneeIds: taskAssigneeUserIds(oldTask),
          supervisorIds: taskSupervisorUserIds(oldTask),
        }),
        newValue: auditJson({
          ...updated,
          assigneeIds: people.assigneeIds,
          supervisorIds: people.supervisorIds,
        }),
      },
    });

    // Až po zápisu lidí a pravidla z formuláře: další výskyt je převezme.
    // Ručně archivovaný úkol sérii ukončil — jeho dokončení další výskyt nezakládá.
    const spawned =
      completedAt && !oldTask.archivedAt
        ? await spawnNextOccurrence(tx, taskId, currentUser.id)
        : null;

    return { task: updated, added: peopleChanges, spawned };
  });

  revalidateTaskPaths(task);
  if (deadlineChange) {
    revalidatePath("/calendar");
  }
  await announceNextOccurrence(spawned, currentUser.id);

  await queueTaskPeopleAddedNotifications({
    task,
    addedAssigneeIds: added.addedAssignees,
    addedSupervisorIds: added.addedSupervisors,
    actorUserId: currentUser.id,
  });

  if (statusChanged) {
    await queueTaskStatusNotifications({
      task: { ...task, assignees: peopleRows(people) },
      oldStatus: oldTask.status,
      newStatus,
      actorUserId: currentUser.id,
    });
  }

  if (deadlineChange) {
    await queueTaskDeadlineChangedNotifications({
      task: { ...task, assignees: peopleRows(people) },
      oldDeadline: oldTask.deadline,
      newDeadline,
      actorUserId: currentUser.id,
      actorName: currentUser.name,
      mode: "edit",
    });
  }

  redirect(`/tasks/${task.id}`);
}

// „Odložit“ — posune termín úkolu na pozdější datum s volitelným důvodem.
// Odložení se zapíše do historie úkolu (TaskEvent), do auditního logu a pošle
// upozornění řešitelům, dohledu, odpovědné osobě a zadavateli. Smí ten, kdo
// smí úkol upravit (dohled ne). Pro useActionState: chyby se vrací inline.
export async function postponeTask(
  _previous: TaskActionState,
  formData: FormData,
): Promise<TaskActionState> {
  const submittedAt = Date.now();
  const prisma = getPrisma();
  const currentUser = await getCurrentUser();
  await assertCanAccessModule(currentUser, "module.tasks");
  const taskId = requiredString(formData, "taskId");
  const reason = clampPostponeReason(optionalString(formData, "reason"));

  const task = await prisma.task.findFirst({
    where: andWhere({ id: taskId }, taskVisibilityWhere(currentUser)),
    select: {
      id: true,
      title: true,
      organizationId: true,
      deadline: true,
      archivedAt: true,
      status: true,
      createdById: true,
      assignedToId: true,
      responsibleUserId: true,
      projectId: true,
      caseId: true,
      assignees: { select: { userId: true, role: true } },
    },
  });
  if (!task) {
    return { ok: false, error: "Úkol nenalezen.", submittedAt };
  }
  if (!canEditRecord(currentUser, "Task", task)) {
    return {
      ok: false,
      error: "Nemáte oprávnění odložit tento úkol.",
      submittedAt,
    };
  }

  const validation = validatePostpone({
    currentDeadline: task.deadline,
    newDeadlineIso: optionalString(formData, "newDeadline"),
    todayIso: pragueTodayIso(),
    closed: Boolean(task.archivedAt) || task.status === TaskStatus.COMPLETED,
  });
  if (!validation.ok) {
    return { ok: false, error: validation.error, submittedAt };
  }
  const { newDeadline } = validation;
  const oldDeadline = task.deadline;

  await prisma.$transaction(async (tx) => {
    await tx.task.update({
      where: { id: task.id },
      data: { deadline: newDeadline },
    });
    await tx.taskEvent.create({
      data: {
        organizationId: task.organizationId,
        taskId: task.id,
        type: TaskEventType.DEADLINE_POSTPONED,
        actorId: currentUser.id,
        oldDeadline,
        newDeadline,
        reason,
      },
    });
    await tx.auditLog.create({
      data: auditCreateData({
        organizationId: task.organizationId,
        entityType: "Task",
        entityId: task.id,
        action: "POSTPONE",
        changedById: currentUser.id,
        oldValue: { deadline: oldDeadline?.toISOString() ?? null },
        newValue: { deadline: newDeadline.toISOString(), reason },
      }),
    });
    await rearmTaskDeadlineNotifications(tx, task.id);
  });

  await queueTaskDeadlineChangedNotifications({
    task,
    oldDeadline,
    newDeadline,
    reason,
    actorUserId: currentUser.id,
    actorName: currentUser.name,
    mode: "postpone",
  });

  revalidateTaskPaths(task);
  revalidatePath("/calendar");

  return { ok: true, submittedAt };
}

export async function updateTaskStatus(formData: FormData) {
  const prisma = getPrisma();
  const currentUser = await getCurrentUser();
  await assertCanAccessModule(currentUser, "module.tasks");
  const taskId = requiredString(formData, "taskId");
  const newStatus = enumValue(
    TaskStatus,
    formData.get("status"),
    TaskStatus.CREATED,
  );
  const note = optionalString(formData, "note");

  const task = await prisma.task.findUniqueOrThrow({
    where: { id: taskId },
    select: {
      id: true,
      organizationId: true,
      status: true,
      archivedAt: true,
      title: true,
      createdById: true,
      assignedToId: true,
      responsibleUserId: true,
      assignees: { select: { userId: true, role: true } },
    },
  });
  // Status smí měnit každý, kdo úkol upravuje, a navíc dohled.
  assertCanWorkOnTask(currentUser, task);

  if (task.status === newStatus) {
    // Seznam úkolů ukládá status sám hned po výběru; komentář dopsaný až
    // potom by se jinak tiše zahodil, proto se uloží jako běžný komentář.
    if (note) {
      await saveTaskComment(currentUser, task, note);
    }
    return;
  }

  const completedAt = newStatus === TaskStatus.COMPLETED ? new Date() : null;

  const spawned = await prisma.$transaction(async (tx) => {
    await tx.task.update({
      where: { id: task.id },
      data: {
        status: newStatus,
        completedAt,
        archivedAt: completedAt,
      },
    });

    await tx.taskStatusHistory.create({
      data: {
        taskId: task.id,
        oldStatus: task.status,
        newStatus,
        changedById: currentUser.id,
        note,
      },
    });

    if (note) {
      await tx.taskComment.create({
        data: {
          taskId: task.id,
          authorId: currentUser.id,
          comment: note,
        },
      });
    }

    await tx.auditLog.create({
      data: {
        organizationId: currentUser.organizationId,
        entityType: "Task",
        entityId: task.id,
        action: "STATUS_CHANGE",
        changedById: currentUser.id,
        oldValue: { status: task.status },
        newValue: { status: newStatus, note },
      },
    });

    // Ručně archivovaný úkol sérii ukončil — jeho dokončení další výskyt nezakládá.
    return completedAt && !task.archivedAt
      ? spawnNextOccurrence(tx, task.id, currentUser.id)
      : null;
  });

  revalidatePath("/tasks");
  revalidatePath("/tasks/archive");
  revalidatePath("/tasks/my");
  revalidatePath(`/tasks/${task.id}`);
  revalidatePath("/dashboard");
  await announceNextOccurrence(spawned, currentUser.id);

  // Poznámka ke změně jde do e-mailu o změně statusu (žádný druhý e-mail
  // o komentáři).
  await queueTaskStatusNotifications({
    task,
    oldStatus: task.status,
    newStatus,
    actorUserId: currentUser.id,
    note,
  });
}

async function setTaskArchived(formData: FormData, archived: boolean) {
  const prisma = getPrisma();
  const task = await setArchived(formData, "Task", archived, {
    find: (id) => prisma.task.findUniqueOrThrow({ where: { id } }),
    update: (id, data) => prisma.task.update({ where: { id }, data }),
  });
  revalidatePath("/tasks");
  revalidatePath("/tasks/archive");
  revalidatePath("/tasks/my");
  revalidatePath(`/tasks/${task.id}`);
}

export async function archiveTask(formData: FormData) {
  await setTaskArchived(formData, true);
}

export async function restoreTask(formData: FormData) {
  await setTaskArchived(formData, false);
}

export async function addTaskComment(formData: FormData) {
  const prisma = getPrisma();
  const currentUser = await getCurrentUser();
  await assertCanAccessModule(currentUser, "module.tasks");
  const taskId = requiredString(formData, "taskId");
  const comment = requiredString(formData, "comment");
  const task = await prisma.task.findUniqueOrThrow({
    where: { id: taskId },
    select: {
      id: true,
      title: true,
      organizationId: true,
      createdById: true,
      assignedToId: true,
      responsibleUserId: true,
      assignees: { select: { userId: true, role: true } },
    },
  });
  // Komentovat smí každý, kdo úkol upravuje, a navíc dohled.
  assertCanWorkOnTask(currentUser, task);

  await saveTaskComment(currentUser, task, comment);
}

// Uloží komentář k úkolu (audit, upozornění, obnovení detailu). Oprávnění
// ověřuje volající.
async function saveTaskComment(
  currentUser: Awaited<ReturnType<typeof getCurrentUser>>,
  task: Parameters<typeof queueTaskCommentNotifications>[0]["task"],
  comment: string,
) {
  const prisma = getPrisma();
  const taskId = task.id;

  await prisma.taskComment.create({
    data: {
      taskId,
      authorId: currentUser.id,
      comment,
    },
  });

  await prisma.auditLog.create({
    data: {
      organizationId: currentUser.organizationId,
      entityType: "TaskComment",
      entityId: taskId,
      action: "CREATE",
      changedById: currentUser.id,
      newValue: { taskId, comment },
    },
  });

  await queueTaskCommentNotifications({
    task,
    actorUserId: currentUser.id,
    authorName: currentUser.name,
    comment,
  });

  revalidatePath(`/tasks/${taskId}`);
}
