import "server-only";

import type { ApprovalStatus, BillingStatus } from "@/generated/prisma/enums";
import type { getCurrentUser } from "@/lib/auth";
import {
  APPROVAL_ROW_LIMIT,
  approvalFilterWhere,
  approvalScopeWhere,
  type ApprovalAccess,
  type ApprovalFilters,
} from "@/lib/billing-approvals";
import { billingWorkLogInclude } from "@/lib/billing";
import { formatCaseLabel, formatDateUtc } from "@/lib/format";
import { getOrgUserOptions } from "@/lib/org-users";
import {
  andWhere,
  canApproveWorkLogs,
  canViewRates,
} from "@/lib/permissions";
import type { getPrisma } from "@/lib/prisma";

type Prisma = ReturnType<typeof getPrisma>;
type CurrentUser = Awaited<ReturnType<typeof getCurrentUser>>;

/**
 * Who may decide approval items: the function „Schvaluje výkazy celé
 * kanceláře“ (function.approveWorkLogs) everything, other users only the
 * clients they are assigned to as billing approvers (SubjectBillingApprover).
 */
export async function getApprovalAccess(
  prisma: Prisma,
  user: CurrentUser,
): Promise<ApprovalAccess> {
  const canApproveAll = canApproveWorkLogs(user);
  if (canApproveAll) {
    return { canApproveAll: true, canApprove: true };
  }
  const assignments = await prisma.subjectBillingApprover.count({
    where: { organizationId: user.organizationId, userId: user.id },
  });
  return { canApproveAll: false, canApprove: assignments > 0 };
}

export type ApprovalQueueRow = {
  id: string;
  workDate: string;
  /** "14. 02. 2031" — formatted on the server (work dates are UTC days). */
  workDateLabel: string;
  subjectName: string | null;
  projectName: string | null;
  caseLabel: string | null;
  taskTitle: string | null;
  userId: string | null;
  userName: string | null;
  hours: number;
  /** Always null for viewers without VIEW_RATES (never sent to the client). */
  hourlyRate: number | null;
  description: string | null;
  billingStatus: BillingStatus;
  approvalStatus: ApprovalStatus;
  /** Kdo výkaz fakturuje; null = profil kanceláře. */
  billingIssuerId: string | null;
  /** Jméno uloženého fakturujícího (i archivovaného, který už není v nabídce). */
  billingIssuerName: string | null;
};

export type ApprovalQueueData = {
  rows: ApprovalQueueRow[];
  totals: { count: number; hours: number };
  capped: boolean;
  access: ApprovalAccess;
  /** Whether rates are shown (and editable) on the cards. */
  showRates: boolean;
  users: Array<{ id: string; name: string }>;
  /** Krok vykazování kanceláře v minutách (3 = 0,05 h, 6 = 0,1 h, 15 = 0,25 h). */
  timeIncrementMinutes: number;
  /**
   * Další fakturující subjekty kanceláře pro pole „Fakturuje“ — jen id a název
   * (jde do klientské komponenty; bankovní údaje tam nesmí). Prázdné = kancelář
   * fakturuje jen svým profilem a pole se nevykreslí.
   */
  issuers: Array<{ id: string; name: string }>;
  /** Název hlavního fakturačního profilu kanceláře (volba „kancelář“). */
  officeIssuerName: string;
  options: {
    subjects: Array<{ id: string; name: string }>;
    projects: Array<{
      id: string;
      name: string;
      mainSubjectId: string;
      clientSubjectIds?: string[];
    }>;
    cases: Array<{
      id: string;
      name: string;
      projectId: string;
      projectName: string;
      clientSubjectIds?: string[];
    }>;
    users: Array<{ id: string; name: string }>;
  };
};

export async function loadApprovalQueue(
  prisma: Prisma,
  user: CurrentUser,
  filters: ApprovalFilters,
): Promise<ApprovalQueueData> {
  const access = await getApprovalAccess(prisma, user);
  // Rates are partner-level information (canViewRates, like /work-logs). The
  // rows are props of a client component, so a hidden field is not enough —
  // the value must not be serialized into the page payload at all.
  const showRates = canViewRates(user) && access.canApprove;
  const scope = approvalScopeWhere(user, access);
  const where = andWhere(scope, approvalFilterWhere(filters));

  const [
    rows,
    aggregate,
    groups,
    orgUsers,
    organization,
    issuers,
    billingProfile,
  ] = await Promise.all([
    prisma.workLog.findMany({
      where,
      orderBy: [{ workDate: "desc" }, { createdAt: "desc" }],
      include: { ...billingWorkLogInclude, task: { select: { title: true } } },
      take: APPROVAL_ROW_LIMIT,
    }),
    prisma.workLog.aggregate({
      where,
      _count: { _all: true },
      _sum: { hours: true },
    }),
    // Filter options = only what actually waits in this user's queue, so an
    // approver sees exactly the clients they may approve (even when the
    // matter itself isn't in their normal visibility).
    prisma.workLog.groupBy({
      by: ["subjectId", "projectId", "caseId", "userId"],
      where: scope,
    }),
    getOrgUserOptions(user),
    prisma.organization.findUnique({
      where: { id: user.organizationId },
      select: { billingTimeIncrementMinutes: true, name: true },
    }),
    prisma.billingIssuer.findMany({
      where: { organizationId: user.organizationId, archivedAt: null },
      orderBy: { legalName: "asc" },
      select: { id: true, legalName: true },
    }),
    prisma.organizationBillingProfile.findUnique({
      where: { organizationId: user.organizationId },
      select: { legalName: true },
    }),
  ]);

  const caseIds = new Set<string>();
  const projectIds = new Set<string>();
  const subjectIds = new Set<string>();
  const userIds = new Set<string>();
  // Klienti, na které ve frontě opravdu jsou výkazy daného projektu / případu
  // (i další klienti spisu, nejen hlavní) — kaskáda filtru je pak nabídne.
  const projectClients = new Map<string, Set<string>>();
  const caseClients = new Map<string, Set<string>>();
  const addClient = (
    map: Map<string, Set<string>>,
    key: string | null,
    subjectId: string | null,
  ) => {
    if (!key || !subjectId) return;
    const set = map.get(key) ?? new Set<string>();
    set.add(subjectId);
    map.set(key, set);
  };
  for (const group of groups) {
    if (group.caseId) caseIds.add(group.caseId);
    if (group.projectId) projectIds.add(group.projectId);
    if (group.subjectId) subjectIds.add(group.subjectId);
    if (group.userId) userIds.add(group.userId);
    addClient(group.caseId ? caseClients : projectClients, group.caseId ?? group.projectId, group.subjectId);
  }

  const cases = caseIds.size
    ? await prisma.case.findMany({
        where: { id: { in: [...caseIds] }, organizationId: user.organizationId },
        orderBy: { name: "asc" },
        select: {
          id: true,
          name: true,
          projectId: true,
          project: { select: { name: true } },
        },
      })
    : [];
  for (const legalCase of cases) {
    projectIds.add(legalCase.projectId);
  }
  const projects = projectIds.size
    ? await prisma.project.findMany({
        where: {
          id: { in: [...projectIds] },
          organizationId: user.organizationId,
        },
        orderBy: { name: "asc" },
        select: { id: true, name: true, mainSubjectId: true },
      })
    : [];
  for (const project of projects) {
    subjectIds.add(project.mainSubjectId);
  }
  const subjects = subjectIds.size
    ? await prisma.subject.findMany({
        where: {
          id: { in: [...subjectIds] },
          organizationId: user.organizationId,
        },
        orderBy: { name: "asc" },
        select: { id: true, name: true, ico: true },
      })
    : [];

  return {
    rows: rows.map((row) => ({
      id: row.id,
      workDate: row.workDate.toISOString(),
      workDateLabel: formatDateUtc(row.workDate),
      subjectName: row.subject?.name ?? null,
      projectName: row.project?.name ?? null,
      caseLabel: row.case ? formatCaseLabel(row.case) : null,
      taskTitle: row.task?.title ?? null,
      userId: row.userId,
      userName: row.user?.name ?? null,
      hours: Number(row.hours),
      hourlyRate:
        showRates && row.hourlyRate != null ? Number(row.hourlyRate) : null,
      description: row.description,
      billingStatus: row.billingStatus,
      approvalStatus: row.approvalStatus,
      billingIssuerId: row.billingIssuerId,
      billingIssuerName: row.billingIssuer?.legalName ?? null,
    })),
    totals: {
      count: aggregate._count._all,
      hours: Number(aggregate._sum.hours ?? 0),
    },
    capped: aggregate._count._all > rows.length,
    access,
    showRates,
    users: orgUsers,
    timeIncrementMinutes: organization?.billingTimeIncrementMinutes ?? 15,
    issuers: issuers.map((issuer) => ({ id: issuer.id, name: issuer.legalName })),
    officeIssuerName:
      billingProfile?.legalName ?? organization?.name ?? "Kancelář",
    options: {
      subjects: subjects.map((subject) => ({
        id: subject.id,
        name: subject.ico ? `${subject.name}, IČO ${subject.ico}` : subject.name,
      })),
      projects: projects.map((project) => ({
        ...project,
        clientSubjectIds: [...(projectClients.get(project.id) ?? [])].filter(
          (id) => id !== project.mainSubjectId,
        ),
      })),
      cases: cases.map((legalCase) => ({
        id: legalCase.id,
        name: legalCase.name,
        projectId: legalCase.projectId,
        projectName: legalCase.project.name,
        clientSubjectIds: [...(caseClients.get(legalCase.id) ?? [])],
      })),
      users: orgUsers.filter((option) => userIds.has(option.id)),
    },
  };
}

/** Pending items in the user's approval scope (header badge on /work-logs). */
export async function countApprovalQueue(
  prisma: Prisma,
  user: CurrentUser,
  access: ApprovalAccess,
): Promise<number> {
  return prisma.workLog.count({ where: approvalScopeWhere(user, access) });
}
