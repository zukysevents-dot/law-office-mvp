import Link from "next/link";
import { Plus } from "lucide-react";

import { createDeadline } from "@/app/actions/deadlines";
import { CascadingMatterSelect } from "@/components/cascading-matter-select";
import { DeadlineDetails } from "@/components/deadlines/deadline-details";
import { DeadlineExtendDialog } from "@/components/deadlines/deadline-extend-dialog";
import {
  DeadlineExtensionHistory,
  deadlineExtensionsSelect,
} from "@/components/deadlines/deadline-extension-history";
import { DeadlineFulfilDialog } from "@/components/deadlines/deadline-fulfil-dialog";
import { DueDateText } from "@/components/due-date-text";
import {
  ArchivedDeadlineActions,
  FulfilledDeadlineActions,
} from "@/components/deadlines/deadline-row-actions";
import { Field, SelectInput, TextArea, TextInput } from "@/components/form-field";
import { PageHeader } from "@/components/page-header";
import { Section } from "@/components/section";
import { Badge } from "@/components/ui/badge";
import { Button, ButtonLink } from "@/components/ui/button";
import { DatabaseNotice } from "@/components/ui/database-notice";
import { EmptyState } from "@/components/ui/empty-state";
import type { Prisma } from "@/generated/prisma/client";
import { DeadlineStatus, DeadlineType, ModuleKey } from "@/generated/prisma/enums";
import { getCurrentUser } from "@/lib/auth";
import { safeQuery } from "@/lib/db-safe";
import { assertModuleEnabled } from "@/lib/entitlements";
import {
  DEADLINE_LIST_VIEWS,
  deadlineListViewLabels,
  deadlineListWhere,
  normalizeDeadlineListView,
  type DeadlineListView,
} from "@/lib/deadlines";
import { dueDateState, overdueBefore } from "@/lib/due-date";
import { formatDateTime, formatDateTimeUtc, formatDateUtc } from "@/lib/format";
import { deadlineStatusLabels, deadlineTypeLabels } from "@/lib/labels";
import {
  andWhere,
  canManageDeadlines,
  caseVisibilityWhere,
  courtHearingVisibilityWhere,
  deadlineVisibilityWhere,
  projectVisibilityWhere,
  subjectVisibilityWhere,
} from "@/lib/permissions";
import { getPrisma } from "@/lib/prisma";
import { deadlineStatusTone, deadlineTypeTone } from "@/lib/status-tones";
import { withAdditionalClients } from "@/lib/work-logs/create-form.server";
import { cn } from "@/lib/utils";
import { AccessDenied } from "@/components/access-denied";
import { moduleAccessDenial } from "@/lib/module-access.server";

export const dynamic = "force-dynamic";

const UPCOMING_WINDOW_DAYS = 30;

const deadlineInclude = {
  case: { select: { id: true, name: true } },
  responsibleUser: { select: { name: true } },
  completedBy: { select: { name: true } },
  createdBy: { select: { name: true } },
  extensions: deadlineExtensionsSelect,
} satisfies Prisma.DeadlineInclude;

const hearingInclude = {
  case: { select: { id: true, name: true } },
  responsibleUser: { select: { name: true } },
} satisfies Prisma.CourtHearingInclude;

type DeadlineRow = Prisma.DeadlineGetPayload<{ include: typeof deadlineInclude }>;
type HearingRow = Prisma.CourtHearingGetPayload<{ include: typeof hearingInclude }>;

type Data = {
  view: DeadlineListView;
  overdue: DeadlineRow[];
  upcoming: DeadlineRow[];
  later: DeadlineRow[];
  fulfilled: DeadlineRow[];
  archived: DeadlineRow[];
  hearings: HearingRow[];
  // Kaskáda Subjekt → Projekt → Případ ve formuláři nové lhůty.
  subjects: Array<{ id: string; name: string }>;
  projects: Array<{
    id: string;
    name: string;
    mainSubjectId: string;
    clientSubjectIds: string[];
  }>;
  cases: Array<{
    id: string;
    name: string;
    projectId: string;
    project: { name: string };
    clientSubjectIds: string[];
  }>;
  members: Array<{ id: string; name: string }>;
  canManage: boolean;
  /** Lists narrowed to one case (link from the case detail). */
  caseFilter: { id: string; name: string } | null;
};

const emptyData: Data = {
  view: "active",
  overdue: [],
  upcoming: [],
  later: [],
  fulfilled: [],
  archived: [],
  hearings: [],
  subjects: [],
  projects: [],
  cases: [],
  members: [],
  canManage: false,
  caseFilter: null,
};

const caseLinkClass = "text-[#0e1822] underline-offset-2 hover:underline";

function ActiveDeadlineTable({
  rows,
  canManage,
  now,
}: {
  rows: DeadlineRow[];
  canManage: boolean;
  now: Date;
}) {
  return (
    <div className="table-scroll">
      <table className="w-max min-w-full">
        <thead>
          <tr>
            <th>Lhůta</th>
            <th>Typ</th>
            <th>Spis</th>
            <th>Termín</th>
            <th>Odpovědný</th>
            {canManage ? <th>Akce</th> : null}
          </tr>
        </thead>
        <tbody>
          {rows.map((deadline) => {
            const dueState = dueDateState(deadline.dueDate, now);
            return (
            <tr
              key={deadline.id}
              className={dueState === "today" ? "bg-red-50" : undefined}
            >
              <td className="font-medium text-stone-950">
                {deadline.title}
                <DeadlineDetails deadline={deadline} />
              </td>
              <td>
                <Badge tone={deadlineTypeTone(deadline.type)}>
                  {deadlineTypeLabels[deadline.type]}
                </Badge>
              </td>
              <td>
                <Link href={`/cases/${deadline.case.id}`} className={caseLinkClass}>
                  {deadline.case.name}
                </Link>
              </td>
              <td>
                <DueDateText
                  date={deadline.dueDate}
                  state={dueState === "upcoming" ? null : dueState}
                />
                <DeadlineExtensionHistory extensions={deadline.extensions} />
              </td>
              <td>{deadline.responsibleUser?.name ?? "—"}</td>
              {canManage ? (
                <td>
                  <div className="flex flex-wrap gap-2">
                    <DeadlineFulfilDialog
                      deadline={{
                        id: deadline.id,
                        title: deadline.title,
                        caseName: deadline.case.name,
                        dueDateLabel: formatDateUtc(deadline.dueDate),
                        overdue: dueState === "overdue",
                      }}
                    />
                    <DeadlineExtendDialog
                      deadline={{
                        id: deadline.id,
                        title: deadline.title,
                        caseName: deadline.case.name,
                        dueDateLabel: formatDateUtc(deadline.dueDate),
                        dueDateIso: deadline.dueDate.toISOString().slice(0, 10),
                      }}
                    />
                  </div>
                </td>
              ) : null}
            </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function ClosedDeadlineTable({
  rows,
  canManage,
  archived,
}: {
  rows: DeadlineRow[];
  canManage: boolean;
  archived: boolean;
}) {
  return (
    <div className="table-scroll">
      <table className="w-max min-w-full">
        <thead>
          <tr>
            <th>Lhůta</th>
            <th>Typ</th>
            <th>Spis</th>
            <th>Termín</th>
            <th>Stav</th>
            <th>Splněno dne</th>
            <th>Splnil(a)</th>
            <th>Poznámka</th>
            {archived ? <th>Archivováno</th> : null}
            {canManage ? <th>Akce</th> : null}
          </tr>
        </thead>
        <tbody>
          {rows.map((deadline) => {
            const fulfilled = deadline.status === DeadlineStatus.COMPLETED;
            return (
              <tr key={deadline.id}>
                <td className="font-medium text-stone-950">
                  {deadline.title}
                  <DeadlineDetails deadline={deadline} />
                </td>
                <td>
                  <Badge tone={deadlineTypeTone(deadline.type)}>
                    {deadlineTypeLabels[deadline.type]}
                  </Badge>
                </td>
                <td>
                  <Link href={`/cases/${deadline.case.id}`} className={caseLinkClass}>
                    {deadline.case.name}
                  </Link>
                </td>
                <td>
                  <span className="whitespace-nowrap">{formatDateUtc(deadline.dueDate)}</span>
                  <DeadlineExtensionHistory extensions={deadline.extensions} />
                </td>
                <td>
                  <Badge tone={deadlineStatusTone(deadline.status)}>
                    {deadlineStatusLabels[deadline.status]}
                  </Badge>
                </td>
                <td>{fulfilled ? formatDateUtc(deadline.completedAt) : "—"}</td>
                <td>{fulfilled ? (deadline.completedBy?.name ?? "—") : "—"}</td>
                <td className="max-w-xs whitespace-pre-line break-words">
                  {fulfilled ? (deadline.completionNote ?? "—") : "—"}
                </td>
                {/* A real timestamp (not a calendar day) → Prague time. */}
                {archived ? <td>{formatDateTime(deadline.archivedAt)}</td> : null}
                {canManage ? (
                  <td>
                    {fulfilled ? (
                      archived ? (
                        <ArchivedDeadlineActions deadlineId={deadline.id} />
                      ) : (
                        <FulfilledDeadlineActions deadlineId={deadline.id} />
                      )
                    ) : (
                      "—"
                    )}
                  </td>
                ) : null}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function deadlinesHref(view: DeadlineListView, caseId?: string | null) {
  const params = new URLSearchParams();
  if (view !== "active") {
    params.set("view", view);
  }
  if (caseId) {
    params.set("caseId", caseId);
  }
  const query = params.toString();
  return query ? `/deadlines?${query}` : "/deadlines";
}

function ViewTabs({
  view,
  caseId,
}: {
  view: DeadlineListView;
  caseId?: string | null;
}) {
  return (
    <nav aria-label="Zobrazení lhůt" className="flex flex-wrap gap-2">
      {DEADLINE_LIST_VIEWS.map((option) => {
        const current = option === view;
        return (
          <Link
            key={option}
            href={deadlinesHref(option, caseId)}
            aria-current={current ? "page" : undefined}
            className={cn(
              "inline-flex h-10 items-center rounded-md border px-4 text-sm font-medium transition focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0e1822]",
              current
                ? "border-[#0e1822] bg-[#0e1822] text-white"
                : "border-[#dce4e8] bg-white text-[#0e1822] hover:border-[#17A2A2]",
            )}
          >
            {deadlineListViewLabels[option]}
          </Link>
        );
      })}
    </nav>
  );
}

export default async function DeadlinesPage({
  searchParams,
}: {
  searchParams: Promise<{ view?: string | string[]; caseId?: string | string[] }>;
}) {
  const params = await searchParams;
  const view = normalizeDeadlineListView(
    Array.isArray(params.view) ? params.view[0] : params.view,
  );
  const rawCaseId = (Array.isArray(params.caseId) ? params.caseId[0] : params.caseId)?.trim();
  const requestedCaseId = rawCaseId && rawCaseId.length <= 64 ? rawCaseId : null;
  const accessUser = await getCurrentUser();
  const accessDenied = await moduleAccessDenial(accessUser, "module.deadlines");
  if (accessDenied) {
    return <AccessDenied title="Lhůtník" message={accessDenied} />;
  }

  const result = await safeQuery<Data>(emptyData, async () => {
    const currentUser = await getCurrentUser();
    await assertModuleEnabled(currentUser, ModuleKey.DEADLINES);

    const prisma = getPrisma();
    const now = new Date();
    // Lhůta s termínem dnes ještě není po termínu: patří mezi „Blíží se"
    // (zvýrazněná), „Po termínu" je až od následujícího dne (Europe/Prague).
    const todayStart = overdueBefore(now);
    const soon = new Date(
      now.getTime() + UPCOMING_WINDOW_DAYS * 24 * 60 * 60 * 1000,
    );

    // Optional case filter — only a case the viewer may see.
    const caseFilter = requestedCaseId
      ? await prisma.case.findFirst({
          where: andWhere<Prisma.CaseWhereInput>(
            { id: requestedCaseId },
            caseVisibilityWhere(currentUser),
          ),
          select: { id: true, name: true },
        })
      : null;
    const visibility = andWhere<Prisma.DeadlineWhereInput>(
      deadlineVisibilityWhere(currentUser),
      caseFilter ? { caseId: caseFilter.id } : {},
    );
    const activeWhere = deadlineListWhere("active");
    const listDeadlines = (where: Prisma.DeadlineWhereInput, orderBy: Prisma.DeadlineOrderByWithRelationInput) =>
      prisma.deadline.findMany({
        where: andWhere(where, visibility),
        include: deadlineInclude,
        orderBy,
        take: 500,
      });
    const none = Promise.resolve([] as DeadlineRow[]);
    // Hearings and the create form (cases, members) render only on „Aktivní".
    const activeView = view === "active";
    const formNeeded = activeView && canManageDeadlines(currentUser);

    const [
      overdue,
      upcoming,
      later,
      fulfilled,
      archived,
      hearings,
      subjects,
      projectRows,
      caseRows,
      memberRows,
    ] = await Promise.all([
      view === "active"
        ? listDeadlines({ ...activeWhere, dueDate: { lt: todayStart } }, { dueDate: "asc" })
        : none,
      view === "active"
        ? listDeadlines(
            { ...activeWhere, dueDate: { gte: todayStart, lte: soon } },
            { dueDate: "asc" },
          )
        : none,
      view === "active"
        ? listDeadlines({ ...activeWhere, dueDate: { gt: soon } }, { dueDate: "asc" })
        : none,
      view === "fulfilled"
        ? listDeadlines(deadlineListWhere("fulfilled"), { completedAt: "desc" })
        : none,
      view === "archived"
        ? listDeadlines(deadlineListWhere("archived"), { archivedAt: "desc" })
        : none,
      activeView
        ? prisma.courtHearing.findMany({
            where: andWhere(
              { archivedAt: null, hearingAt: { gte: now, lte: soon } },
              courtHearingVisibilityWhere(currentUser),
            ),
            include: hearingInclude,
            orderBy: { hearingAt: "asc" },
            take: 500,
          })
        : Promise.resolve([] as HearingRow[]),
      formNeeded
        ? prisma.subject.findMany({
            where: andWhere(
              { archivedAt: null },
              subjectVisibilityWhere(currentUser),
            ),
            orderBy: { name: "asc" },
            select: { id: true, name: true },
          })
        : Promise.resolve([] as Data["subjects"]),
      formNeeded
        ? prisma.project.findMany({
            where: andWhere(
              { archivedAt: null },
              projectVisibilityWhere(currentUser),
            ),
            orderBy: { name: "asc" },
            select: { id: true, name: true, mainSubjectId: true },
          })
        : Promise.resolve(
            [] as Array<{ id: string; name: string; mainSubjectId: string }>,
          ),
      formNeeded
        ? prisma.case.findMany({
            where: andWhere(
              { archivedAt: null },
              caseVisibilityWhere(currentUser),
            ),
            orderBy: [{ project: { name: "asc" } }, { name: "asc" }],
            select: {
              id: true,
              name: true,
              projectId: true,
              project: { select: { name: true } },
            },
            take: 1000,
          })
        : Promise.resolve(
            [] as Array<{
              id: string;
              name: string;
              projectId: string;
              project: { name: string };
            }>,
          ),
      formNeeded
        ? prisma.organizationMember.findMany({
            where: {
              organizationId: currentUser.organizationId,
              status: "ACTIVE",
            },
            orderBy: { user: { name: "asc" } },
            select: { user: { select: { id: true, name: true } } },
          })
        : Promise.resolve([] as Array<{ user: { id: string; name: string } }>),
    ]);

    // Další klienti spisů (vazby s rolí Klient), aby šel případ najít i přes
    // vedlejšího klienta.
    const { projects, cases } = await withAdditionalClients(prisma, currentUser, {
      subjects,
      projects: projectRows,
      cases: caseRows,
    });

    return {
      view,
      overdue,
      upcoming,
      later,
      fulfilled,
      archived,
      hearings,
      subjects,
      projects,
      cases,
      members: memberRows.map((row) => row.user),
      canManage: canManageDeadlines(currentUser),
      caseFilter,
    };
  });

  const data = result.data ?? { ...emptyData, view };
  const renderNow = new Date();

  return (
    <>
      <PageHeader
        title="Lhůtník"
        description="Aktivní lhůty, splněné a archivované lhůty a nadcházející soudní jednání."
        action={
          data.canManage ? (
            <ButtonLink href="/deadlines#new-deadline">
              <Plus className="h-4 w-4" aria-hidden="true" />
              Nová lhůta
            </ButtonLink>
          ) : null
        }
      />
      <DatabaseNotice databaseReady={result.databaseReady} error={result.error} />

      {data.canManage && data.view === "active" ? (
        <Section title="Nová lhůta" id="new-deadline" className="scroll-mt-6">
          <form action={createDeadline} className="grid gap-4">
            {/* createDeadline čte jen caseId; subjekt a projekt výběr případu pouze zužují. */}
            <CascadingMatterSelect
              key={data.caseFilter?.id ?? "all"}
              subjects={data.subjects}
              projects={data.projects}
              cases={data.cases.map((legalCase) => ({
                id: legalCase.id,
                name: legalCase.name,
                projectId: legalCase.projectId,
                projectName: legalCase.project.name,
                clientSubjectIds: legalCase.clientSubjectIds,
              }))}
              requireCase
              subjectLabel="Subjekt"
              subjectPlaceholder="Vyberte subjekt"
              projectPlaceholder="Vyberte projekt"
              defaultCaseId={data.caseFilter?.id ?? ""}
            />
            <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
              <Field label="Název lhůty">
                <TextInput name="title" required />
              </Field>
              <Field label="Typ">
                <SelectInput name="type" defaultValue={DeadlineType.PROCEDURAL}>
                  {Object.values(DeadlineType).map((type) => (
                    <option key={type} value={type}>
                      {deadlineTypeLabels[type]}
                    </option>
                  ))}
                </SelectInput>
              </Field>
              <Field label="Termín">
                <TextInput name="dueDate" type="date" required />
              </Field>
              <Field label="Odpovědný">
                <SelectInput name="responsibleUserId" defaultValue="">
                  <option value="">Bez přiřazení</option>
                  {data.members.map((member) => (
                    <option key={member.id} value={member.id}>
                      {member.name}
                    </option>
                  ))}
                </SelectInput>
              </Field>
              <Field label="Událost počátku">
                <TextInput name="originEvent" />
              </Field>
              <Field label="Datum počátku">
                <TextInput name="originDate" type="date" />
              </Field>
              <Field label="Pravidlo výpočtu">
                <TextInput name="computedRule" />
              </Field>
            </div>
            <Field label="Poznámka">
              <TextArea name="note" />
            </Field>
            <div>
              <Button type="submit" pendingLabel="Vytvářím…">Vytvořit lhůtu</Button>
            </div>
          </form>
        </Section>
      ) : null}

      <ViewTabs view={data.view} caseId={data.caseFilter?.id} />

      {data.caseFilter ? (
        <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-[#2c3a45]">
          <span>
            Jen lhůty spisu{" "}
            <Link href={`/cases/${data.caseFilter.id}`} className={caseLinkClass}>
              <strong className="font-semibold">{data.caseFilter.name}</strong>
            </Link>
          </span>
          <Link
            href={deadlinesHref(data.view)}
            className="font-medium text-[#0e1822] underline underline-offset-2"
          >
            Zobrazit lhůty všech spisů
          </Link>
        </p>
      ) : null}

      {data.view === "active" ? (
        <>
          <Section title="Po termínu">
            {data.overdue.length > 0 ? (
              <ActiveDeadlineTable rows={data.overdue} canManage={data.canManage} now={renderNow} />
            ) : (
              <EmptyState>Žádné lhůty po termínu.</EmptyState>
            )}
          </Section>

          <Section title={`Blíží se (do ${UPCOMING_WINDOW_DAYS} dní)`}>
            {data.upcoming.length > 0 ? (
              <ActiveDeadlineTable rows={data.upcoming} canManage={data.canManage} now={renderNow} />
            ) : (
              <EmptyState>Žádné lhůty v nejbližších dnech.</EmptyState>
            )}
          </Section>

          <Section title="Později">
            {data.later.length > 0 ? (
              <ActiveDeadlineTable rows={data.later} canManage={data.canManage} now={renderNow} />
            ) : (
              <EmptyState>Žádné další naplánované lhůty.</EmptyState>
            )}
          </Section>
        </>
      ) : null}

      {data.view === "fulfilled" ? (
        <Section title="Splněné lhůty">
          {data.fulfilled.length > 0 ? (
            <ClosedDeadlineTable
              rows={data.fulfilled}
              canManage={data.canManage}
              archived={false}
            />
          ) : (
            <EmptyState>Zatím žádné splněné lhůty.</EmptyState>
          )}
        </Section>
      ) : null}

      {data.view === "archived" ? (
        <Section title="Archiv lhůt">
          {data.archived.length > 0 ? (
            <ClosedDeadlineTable
              rows={data.archived}
              canManage={data.canManage}
              archived
            />
          ) : (
            <EmptyState>Archiv je prázdný.</EmptyState>
          )}
        </Section>
      ) : null}

      {data.view === "active" ? (
      <Section title={`Nadcházející soudní jednání (do ${UPCOMING_WINDOW_DAYS} dní)`}>
        {data.hearings.length > 0 ? (
          <div className="table-scroll">
            <table className="w-max min-w-full">
              <thead>
                <tr>
                  <th>Soud</th>
                  <th>Spis</th>
                  <th>Termín</th>
                  <th>Místnost</th>
                  <th>Odpovědný</th>
                </tr>
              </thead>
              <tbody>
                {data.hearings.map((hearing) => (
                  <tr key={hearing.id}>
                    <td className="font-medium text-stone-950">{hearing.court}</td>
                    <td>
                      <Link href={`/cases/${hearing.case.id}`} className={caseLinkClass}>
                        {hearing.case.name}
                      </Link>
                    </td>
                    <td>{formatDateTimeUtc(hearing.hearingAt)}</td>
                    <td>{hearing.room ?? "—"}</td>
                    <td>{hearing.responsibleUser?.name ?? "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <EmptyState>Žádná nadcházející jednání.</EmptyState>
        )}
      </Section>
      ) : null}
    </>
  );
}
