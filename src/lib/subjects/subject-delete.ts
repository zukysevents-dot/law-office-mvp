import type { Prisma } from "@/generated/prisma/client";

// Permanent delete is only for a subject entered by mistake: one with no
// linked record at all. This is the single definition of "linked", shared by
// the delete action (the authority) and the detail page (shows the button).
//
// Listed here = everything the database would NOT keep safe on its own:
// - SetNull relations (work logs, references, conflict checks, data messages,
//   statutory roles in OTHER subjects) would silently lose their subject;
// - Cascade relations with a retention duty or stored files (AML, sanctions
//   screenings, portal access, documents) would vanish with it;
// - Restrict relations (roles in matters, projects, invoices, retainers) would
//   fail in the DB anyway; listing them turns that into a clean refusal.
// Deliberately NOT listed (the subject's own card, deleted with it): contact
// details, its own statutory bodies, contact persons, registry-watch events,
// billing approvers.
export const subjectDeleteBlockerSelect = {
  _count: {
    select: {
      relations: true,
      mainProjects: true,
      workLogs: true,
      invoices: true,
      retainerAgreements: true,
      references: true,
      conflictChecks: true,
      dataMessages: true,
      documents: true,
      amlIdentifications: true,
      sanctionsScreenings: true,
      statutoryRoles: true,
    },
  },
  // 1:1 relations are not part of _count.
  amlAssessment: { select: { id: true } },
  portalAccess: { select: { id: true } },
} as const satisfies Prisma.SubjectSelect;

export type SubjectDeleteBlockers = {
  _count: Record<keyof (typeof subjectDeleteBlockerSelect)["_count"]["select"], number>;
  amlAssessment: unknown;
  portalAccess: unknown;
};

export function hasSubjectDeleteBlockers(subject: SubjectDeleteBlockers): boolean {
  return (
    Object.values(subject._count).some((count) => count > 0) ||
    subject.amlAssessment != null ||
    subject.portalAccess != null
  );
}
