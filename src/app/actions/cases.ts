"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { Prisma } from "@/generated/prisma/client";
import { CaseStatus, SubjectRole } from "@/generated/prisma/enums";
import { setArchived } from "@/lib/archive";
import { caseAssignmentInclude } from "@/lib/assignments";
import { auditJson } from "@/lib/audit";
import { getCurrentUser } from "@/lib/auth";
import {
  enumValue,
  optionalNumber,
  optionalString,
  requiredString,
} from "@/lib/form";
import {
  assignToMatters,
  resolveAssignee,
} from "@/lib/matter-assignments.server";
import { assertUserInOrg } from "@/lib/org-users";
import {
  andWhere,
  assertCanEditRecord,
  canViewRates,
  projectVisibilityWhere,
} from "@/lib/permissions";
import { getPrisma } from "@/lib/prisma";
import { assertCanAccessModule } from "@/lib/module-access.server";

// Map the per-project unique fileNumber violation (@@unique([projectId,
// fileNumber])) to a readable Czech message instead of a raw Prisma stack
// trace. Anything else rethrows unchanged.
function rethrowDuplicateFileNumber(error: unknown): never {
  if (
    error instanceof Prisma.PrismaClientKnownRequestError &&
    error.code === "P2002"
  ) {
    throw new Error("Případ s touto spisovou značkou už v projektu existuje.");
  }
  throw error;
}

type CurrentUser = Awaited<ReturnType<typeof getCurrentUser>>;

const PROJECT_NOT_FOUND = "Projekt nenalezen nebo k němu nemáte oprávnění.";

export type QuickCreateCaseResult =
  | {
      ok: true;
      case: { id: string; name: string; projectId: string; projectName: string };
    }
  | { ok: false; error: string };

// Společné jádro createCase a quickCreateCase: ověření viditelnosti projektu,
// případ, vazba Klient převzatá z projektu a audit v jedné transakci. Vrací
// null, když projekt není vidět.
async function createCaseRecord(
  currentUser: CurrentUser,
  data: {
    projectId: string;
    name: string;
    fileNumber?: string | null;
    responsibleUserId: string | null;
    status: CaseStatus;
    hourlyRate?: number | null;
    sharepointUrl?: string | null;
    note?: string | null;
  },
) {
  return getPrisma().$transaction(async (tx) => {
    // Scope by visibility so a case can't be grafted onto a project the user
    // can't see (the ethics wall must hold on writes, not just reads).
    const project = await tx.project.findFirst({
      where: andWhere(
        { id: data.projectId },
        projectVisibilityWhere(currentUser),
      ),
      select: {
        name: true,
        mainSubjectId: true,
        mainSubject: { select: { name: true } },
      },
    });
    if (!project) {
      return null;
    }
    const created = await tx.case
      .create({
        data: { organizationId: currentUser.organizationId, ...data },
      })
      .catch(rethrowDuplicateFileNumber);

    await tx.subjectRelation.create({
      data: {
        subjectId: project.mainSubjectId,
        relationType: "CASE",
        role: SubjectRole.CLIENT,
        caseId: created.id,
        projectId: data.projectId,
        createdById: currentUser.id,
        note: "Subjekt převzatý z projektu",
      },
    });

    await tx.auditLog.create({
      data: {
        entityType: "Case",
        entityId: created.id,
        action: "CREATE",
        changedById: currentUser.id,
        organizationId: currentUser.organizationId,
        newValue: {
          name: created.name,
          projectId: created.projectId,
          fileNumber: created.fileNumber,
        },
      },
    });

    return {
      legalCase: created,
      clientName: project.mainSubject.name,
      projectName: project.name,
    };
  });
}

export async function createCase(formData: FormData) {
  const prisma = getPrisma();
  const currentUser = await getCurrentUser();
  await assertCanAccessModule(currentUser, "module.cases");
  const status = enumValue(CaseStatus, formData.get("status"), CaseStatus.ACTIVE);
  const projectId = requiredString(formData, "projectId");
  const responsibleUserId = optionalString(formData, "responsibleUserId");
  await assertUserInOrg(responsibleUserId, currentUser.organizationId);
  // Volitelný „Tým řešitelů“ (aktivní tým kanceláře), ověřený před založením.
  const legalTeamId = optionalString(formData, "legalTeamId");
  const team = legalTeamId
    ? await resolveAssignee(prisma, currentUser, { kind: "team", id: legalTeamId })
    : null;

  const result = await createCaseRecord(currentUser, {
    projectId,
    name: requiredString(formData, "name"),
    fileNumber: optionalString(formData, "fileNumber"),
    responsibleUserId,
    status,
    // Rate only from users who may see rates; otherwise create leaves it
    // empty and update keeps the stored value.
    ...(canViewRates(currentUser)
      ? { hourlyRate: optionalNumber(formData, "hourlyRate") }
      : {}),
    sharepointUrl: optionalString(formData, "sharepointUrl"),
    note: optionalString(formData, "note"),
  });
  if (!result) {
    throw new Error(PROJECT_NOT_FOUND);
  }
  const { legalCase, clientName } = result;

  if (team) {
    await assignToMatters(
      prisma,
      currentUser,
      [
        {
          kind: "case",
          id: legalCase.id,
          name: legalCase.name,
          clientName,
          organizationId: legalCase.organizationId,
          projectId: legalCase.projectId,
        },
      ],
      team,
    );
    revalidatePath("/settings/assignments");
    revalidatePath(`/projects/${legalCase.projectId}`);
  }

  revalidatePath("/cases");
  redirect(`/cases/${legalCase.id}`);
}

// Rychlé založení případu z formuláře výkazu práce (CascadingMatterSelect):
// jen název a projekt, zakladatel je odpovědná osoba. Vrací výsledek místo
// přesměrování, aby rozepsaný výkaz zůstal otevřený (viz quickCreateProject).
export async function quickCreateCase(
  name: string,
  projectId: string,
): Promise<QuickCreateCaseResult> {
  const currentUser = await getCurrentUser();
  await assertCanAccessModule(currentUser, "module.cases");
  // Argumenty posílá klient — typ není zaručený.
  const trimmedName = typeof name === "string" ? name.trim() : "";
  if (!trimmedName) {
    return { ok: false, error: "Zadejte název případu." };
  }
  if (typeof projectId !== "string" || !projectId) {
    return { ok: false, error: "Nejdřív vyberte projekt." };
  }

  const result = await createCaseRecord(currentUser, {
    projectId,
    name: trimmedName,
    responsibleUserId: currentUser.id,
    status: CaseStatus.ACTIVE,
  });
  if (!result) {
    return { ok: false, error: PROJECT_NOT_FOUND };
  }

  revalidatePath("/cases");
  revalidatePath(`/projects/${projectId}`);
  const { id, name: caseName } = result.legalCase;
  return {
    ok: true,
    case: { id, name: caseName, projectId, projectName: result.projectName },
  };
}

export async function updateCase(formData: FormData) {
  const prisma = getPrisma();
  const currentUser = await getCurrentUser();
  await assertCanAccessModule(currentUser, "module.cases");
  const caseId = requiredString(formData, "id");
  const status = enumValue(CaseStatus, formData.get("status"), CaseStatus.ACTIVE);

  const projectId = requiredString(formData, "projectId");
  const responsibleUserId = optionalString(formData, "responsibleUserId");

  const oldCase = await prisma.case.findUniqueOrThrow({
    where: { id: caseId },
    include: caseAssignmentInclude,
  });
  assertCanEditRecord(currentUser, "Case", oldCase);
  await assertUserInOrg(responsibleUserId, currentUser.organizationId);

  // Re-filing the case must respect visibility — can't move it onto a project
  // the user can't see (IDOR guard, mirrors createCase).
  const project = await prisma.project.findFirst({
    where: andWhere({ id: projectId }, projectVisibilityWhere(currentUser)),
    select: { id: true },
  });
  if (!project) {
    throw new Error("Projekt nenalezen nebo k němu nemáte oprávnění.");
  }

  const legalCase = await prisma.case
    .update({
      where: { id: caseId },
      data: {
        projectId,
        name: requiredString(formData, "name"),
        fileNumber: optionalString(formData, "fileNumber"),
        responsibleUserId,
        status,
        // Rate only from users who may see rates; otherwise create leaves it
        // empty and update keeps the stored value.
        ...(canViewRates(currentUser)
          ? { hourlyRate: optionalNumber(formData, "hourlyRate") }
          : {}),
        sharepointUrl: optionalString(formData, "sharepointUrl"),
        note: optionalString(formData, "note"),
      },
    })
    .catch(rethrowDuplicateFileNumber);

  await prisma.auditLog.create({
    data: {
      entityType: "Case",
      entityId: legalCase.id,
      action: "UPDATE",
      changedById: currentUser.id,
      organizationId: currentUser.organizationId,
      oldValue: auditJson(oldCase),
      newValue: auditJson(legalCase),
    },
  });

  revalidatePath("/cases");
  revalidatePath(`/cases/${legalCase.id}`);
  revalidatePath(`/projects/${legalCase.projectId}`);
  redirect(`/cases/${legalCase.id}`);
}

async function setCaseArchived(formData: FormData, archived: boolean) {
  const prisma = getPrisma();
  const legalCase = await setArchived(formData, "Case", archived, {
    find: (id) => prisma.case.findUniqueOrThrow({ where: { id } }),
    update: (id, data) => prisma.case.update({ where: { id }, data }),
  });
  revalidatePath("/cases");
  revalidatePath(`/cases/${legalCase.id}`);
  revalidatePath(`/projects/${legalCase.projectId}`);
}

export async function archiveCase(formData: FormData) {
  await setCaseArchived(formData, true);
}

export async function restoreCase(formData: FormData) {
  await setCaseArchived(formData, false);
}
