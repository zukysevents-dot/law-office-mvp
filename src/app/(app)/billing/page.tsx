import Link from "next/link";
import { FileSpreadsheet, FileDown } from "lucide-react";

import {
  deferWorkLogs,
  returnWorkLogsToApproval,
  setWorkLogsBillingIssuer,
  undeferWorkLogs,
} from "@/app/actions/billing";
import { markWorkLogsInvoiced } from "@/app/actions/invoices";
import { recordPayment } from "@/app/actions/payments";
import { FormActionButton } from "@/components/billing/form-action-button";
import { SelectAllCheckbox } from "@/components/billing/select-all-checkbox";
import { CascadingMatterSelect } from "@/components/cascading-matter-select";
import { Field, SelectInput, TextInput } from "@/components/form-field";
import { PageHeader } from "@/components/page-header";
import { Section } from "@/components/section";
import { Badge } from "@/components/ui/badge";
import { Button, ButtonLink } from "@/components/ui/button";
import { ConfirmDialogButton } from "@/components/ui/confirm-dialog";
import { DatabaseNotice } from "@/components/ui/database-notice";
import { EmptyState } from "@/components/ui/empty-state";
import { ModuleKey } from "@/generated/prisma/enums";
import { getCurrentUser } from "@/lib/auth";
import { assertModuleEnabled } from "@/lib/entitlements";
import {
  BILLING_ROW_LIMIT,
  OFFICE_ISSUER_VALUE,
  billingActionMessage,
  billingBeforePeriodWhere,
  billingFilterWhere,
  billingPeriodValue,
  billingStatusWhere,
  billingWorkLogInclude,
  invoiceableWorkLogWhere,
  parseBillingPeriod,
  readBillingFilters,
  shiftBillingPeriod,
  type BillingStatusFilter,
  type BillingWorkLog,
} from "@/lib/billing";
import { approvalFilterQuery, formatItemCount } from "@/lib/billing-approvals";
import { getApprovalAccess } from "@/lib/billing-approvals.server";
import { safeQuery } from "@/lib/db-safe";
import {
  formatCaseLabel,
  formatDate,
  formatDateUtc,
  formatHours,
  formatMoney,
} from "@/lib/format";
import {
  invoiceDisplayNumber,
  invoiceIssuerName,
  invoiceListInclude,
  invoicePaidSummary,
  type InvoiceListRow,
} from "@/lib/invoices";
import { invoiceStatusLabels } from "@/lib/labels";
import { getOrgUserOptions } from "@/lib/org-users";
import { getPrisma } from "@/lib/prisma";
import { formatRetainerPeriod } from "@/lib/retainer-billing";
import { filterFormKey, filterQuery, firstParam } from "@/lib/search-params";
import { invoiceStatusTone } from "@/lib/status-tones";
import {
  andWhere,
  canManageInvoices,
  canManageOrganization,
  caseVisibilityWhere,
  invoiceVisibilityWhere,
  projectVisibilityWhere,
  subjectVisibilityWhere,
  workLogVisibilityWhere,
} from "@/lib/permissions";
import { AccessDenied } from "@/components/access-denied";
import { moduleAccessDenial } from "@/lib/module-access.server";

export const dynamic = "force-dynamic";

type BillingProps = {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

type SummaryRow = { key: string; hours: number; amount: number; count: number };

type BillingPageData = {
  allowed: boolean;
  rows: BillingWorkLog[];
  capped: boolean;
  bySubject: SummaryRow[];
  byProject: SummaryRow[];
  byCase: SummaryRow[];
  totals: { hours: number; amount: number; count: number };
  subjects: Array<{ id: string; name: string; ico: string | null }>;
  projects: Array<{ id: string; name: string; mainSubjectId: string }>;
  cases: Array<{
    id: string;
    name: string;
    projectId: string;
    project: { name: string };
  }>;
  users: Array<{ id: string; name: string }>;
  /** Další fakturující subjekty kanceláře (nearchivované). */
  issuers: Array<{ id: string; legalName: string }>;
  officeIssuerName: string;
  /** Faktury, na kterých leží načtené vyfakturované výkazy. */
  invoices: InvoiceListRow[];
  /** Smí vracet výkazy ke schválení (schvalovací oprávnění). */
  canApprove: boolean;
  canManageBillingProfile: boolean;
  /**
   * Při zvoleném měsíci: kolik položek k fakturaci (stejné ostatní filtry)
   * patří do dřívějších měsíců — přesný měsíc by je jinak skryl.
   */
  olderOpenCount: number;
};

const emptyBillingData: BillingPageData = {
  allowed: false,
  rows: [],
  capped: false,
  bySubject: [],
  byProject: [],
  byCase: [],
  totals: { hours: 0, amount: 0, count: 0 },
  subjects: [],
  projects: [],
  cases: [],
  users: [],
  issuers: [],
  officeIssuerName: "Kancelář",
  invoices: [],
  canApprove: false,
  canManageBillingProfile: false,
  olderOpenCount: 0,
};

const statusFilterLabels: Record<BillingStatusFilter, string> = {
  "": "K fakturaci",
  DEFERRED: "Odložené",
  INVOICED: "Vyfakturováno",
  ALL: "Vše",
};

function summarize(
  rows: BillingWorkLog[],
  keyOf: (row: BillingWorkLog) => string,
) {
  const map = new Map<string, SummaryRow>();
  for (const row of rows) {
    const key = keyOf(row) || "Bez přiřazení";
    const entry = map.get(key) ?? { key, hours: 0, amount: 0, count: 0 };
    entry.hours += Number(row.hours ?? 0);
    entry.amount += Number(row.amountCzk ?? 0);
    entry.count += 1;
    map.set(key, entry);
  }
  return [...map.values()].sort((a, b) => b.amount - a.amount);
}

type RowGroup = {
  key: string;
  rows: BillingWorkLog[];
  hours: number;
  amount: number;
};

// Groups keep the order in which their first row appears.
function groupRows(
  rows: BillingWorkLog[],
  keyOf: (row: BillingWorkLog) => string,
): RowGroup[] {
  const map = new Map<string, RowGroup>();
  for (const row of rows) {
    const key = keyOf(row);
    const group = map.get(key) ?? { key, rows: [], hours: 0, amount: 0 };
    group.rows.push(row);
    group.hours += Number(row.hours ?? 0);
    group.amount += Number(row.amountCzk ?? 0);
    map.set(key, group);
  }
  return [...map.values()];
}

function periodLabel(value: string) {
  const period = parseBillingPeriod(value);
  return period ? formatRetainerPeriod(period.year, period.month) : value;
}

const checkboxClass =
  "h-4 w-4 rounded border-[#dce4e8] text-[#0e1822] focus:ring-[#17A2A2]";
const groupClass = "rounded-lg border border-[#dce4e8] bg-white";
const groupHeaderClass =
  "flex flex-wrap items-center gap-x-4 gap-y-1 border-b border-[#dce4e8] px-3 py-2 text-sm text-[#566673]";

export default async function BillingPage({ searchParams }: BillingProps) {
  const accessUser = await getCurrentUser();
  const accessDenied = await moduleAccessDenial(accessUser, "module.billing");
  if (accessDenied) {
    return <AccessDenied title="Fakturace" message={accessDenied} />;
  }

  const params = await searchParams;
  const filters = readBillingFilters((key) => firstParam(params, key));
  const actionError = billingActionMessage(firstParam(params, "billingError"));
  const selectedPeriod = parseBillingPeriod(filters.period);

  const result = await safeQuery<BillingPageData>(
    emptyBillingData,
    async () => {
      const prisma = getPrisma();
      const currentUser = await getCurrentUser();
      await assertModuleEnabled(currentUser, ModuleKey.BILLING);
      // Fakturace jen pro ADMIN/PARTNER + uživatele s grantem MANAGE_INVOICES.
      // Bez oprávnění vrátíme prázdná data a stránka vykreslí "Přístup odepřen"
      // — stejně jako /billing/retainers. Dřív zde byl assert, jehož výjimka
      // uživateli ukázala obecnou chybovou stránku ("Něco se pokazilo").
      if (!canManageInvoices(currentUser)) {
        return emptyBillingData;
      }
      const [
        rows,
        subjects,
        projects,
        cases,
        users,
        issuers,
        billingProfile,
        approvalAccess,
        olderOpenCount,
      ] = await Promise.all([
        prisma.workLog.findMany({
          where: andWhere(
            billingStatusWhere(filters.status),
            workLogVisibilityWhere(currentUser),
            billingFilterWhere(filters),
          ),
          orderBy: [{ workDate: "desc" }, { createdAt: "desc" }],
          include: billingWorkLogInclude,
          take: BILLING_ROW_LIMIT,
        }),
        prisma.subject.findMany({
          where: andWhere({ archivedAt: null }, subjectVisibilityWhere(currentUser)),
          orderBy: { name: "asc" },
          select: { id: true, name: true, ico: true },
        }),
        prisma.project.findMany({
          where: andWhere({ archivedAt: null }, projectVisibilityWhere(currentUser)),
          orderBy: { name: "asc" },
          select: { id: true, name: true, mainSubjectId: true },
        }),
        prisma.case.findMany({
          where: andWhere({ archivedAt: null }, caseVisibilityWhere(currentUser)),
          orderBy: { name: "asc" },
          select: {
            id: true,
            name: true,
            projectId: true,
            project: { select: { name: true } },
          },
        }),
        getOrgUserOptions(currentUser),
        prisma.billingIssuer.findMany({
          where: {
            organizationId: currentUser.organizationId,
            archivedAt: null,
          },
          orderBy: { legalName: "asc" },
          select: { id: true, legalName: true },
        }),
        prisma.organizationBillingProfile.findUnique({
          where: { organizationId: currentUser.organizationId },
          select: { legalName: true },
        }),
        getApprovalAccess(prisma, currentUser),
        selectedPeriod
          ? prisma.workLog.count({
              where: andWhere(
                invoiceableWorkLogWhere,
                workLogVisibilityWhere(currentUser),
                billingFilterWhere({ ...filters, period: "" }),
                billingBeforePeriodWhere(
                  selectedPeriod.year,
                  selectedPeriod.month,
                ),
              ),
            })
          : 0,
      ]);

      // invoicedInvoiceId has no FK — load the invoices of the invoiced rows
      // separately, through the user's invoice visibility.
      const invoiceIds = [
        ...new Set(
          rows
            .map((row) => row.invoicedInvoiceId)
            .filter((id): id is string => Boolean(id)),
        ),
      ];
      const invoices = invoiceIds.length
        ? await prisma.invoice.findMany({
            where: andWhere(invoiceVisibilityWhere(currentUser), {
              id: { in: invoiceIds },
            }),
            include: invoiceListInclude,
          })
        : [];

      const totals = rows.reduce(
        (acc, row) => ({
          hours: acc.hours + Number(row.hours ?? 0),
          amount: acc.amount + Number(row.amountCzk ?? 0),
          count: acc.count + 1,
        }),
        { hours: 0, amount: 0, count: 0 },
      );

      return {
        allowed: true,
        rows,
        capped: rows.length >= BILLING_ROW_LIMIT,
        bySubject: summarize(rows, (row) => row.subject?.name ?? ""),
        byProject: summarize(rows, (row) => row.project?.name ?? ""),
        byCase: summarize(rows, (row) => formatCaseLabel(row.case, "")),
        totals,
        subjects,
        projects,
        cases,
        users,
        issuers,
        officeIssuerName: billingProfile?.legalName ?? "Kancelář",
        invoices,
        canApprove: approvalAccess.canApprove,
        canManageBillingProfile: canManageOrganization(currentUser),
        olderOpenCount,
      };
    },
  );

  const query = filterQuery(filters);
  // The approval queue understands the same client/project/case/worker/date
  // filters, so "Ke schválení" opens it already narrowed.
  const approvalQuery = approvalFilterQuery(filters);
  const exportSuffix = query ? `&${query}` : "";

  if (result.databaseReady && !result.data.allowed) {
    return (
      <>
        <PageHeader
          title="Fakturace"
          description="Fakturační podklady – schválené a fakturovatelné výkazy práce, souhrny a export."
        />
        <Section title="Přístup odepřen">
          <p className="text-sm text-stone-600">
            Fakturační podklady vidí jen uživatelé s oprávněním „Spravuje fakturaci“. O přístup požádejte administrátora kanceláře (Nastavení → Oprávnění).
          </p>
        </Section>
      </>
    );
  }

  const data = result.data;
  const officeIssuerLabel = `${data.officeIssuerName} (kancelář)`;
  // Kancelář s jediným fakturujícím (jen svůj profil) pole „Fakturuje“ nevidí.
  const showIssuer =
    data.issuers.length > 0 || data.rows.some((row) => row.billingIssuerId);
  const issuerLabel = (row: BillingWorkLog) =>
    row.billingIssuer?.legalName ?? officeIssuerLabel;

  // Forms come back here (with the filters) after an action.
  const returnTo = query ? `/billing?${query}` : "/billing";
  const todayValue = new Date().toISOString().slice(0, 10);
  const basePeriod =
    selectedPeriod ?? parseBillingPeriod(billingPeriodValue(new Date()))!;
  const periodHref = (period: string) => {
    const next = filterQuery({ ...filters, period });
    return next ? `/billing?${next}` : "/billing";
  };
  const previousPeriod = shiftBillingPeriod(basePeriod, -1);
  const nextPeriod = shiftBillingPeriod(basePeriod, 1);

  const openGroups = groupRows(
    data.rows.filter((row) => !row.invoicedAt),
    (row) => `${row.subjectId ?? ""}|${row.billingIssuerId ?? ""}`,
  ).sort(
    (a, b) =>
      // Bez klienta až na konec.
      Number(!a.rows[0].subject) - Number(!b.rows[0].subject) ||
      (a.rows[0].subject?.name ?? "").localeCompare(
        b.rows[0].subject?.name ?? "",
        "cs",
      ) ||
      issuerLabel(a.rows[0]).localeCompare(issuerLabel(b.rows[0]), "cs"),
  );
  const invoicedGroups = groupRows(
    data.rows.filter((row) => row.invoicedAt),
    (row) => row.invoicedInvoiceId ?? "",
  );
  const invoiceById = new Map(data.invoices.map((invoice) => [invoice.id, invoice]));
  const showOpen = filters.status !== "INVOICED";
  const showInvoiced = filters.status === "INVOICED" || filters.status === "ALL";

  const cappedNotice = data.capped ? (
    <p className="mb-3 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900">
      Zobrazeno prvních {BILLING_ROW_LIMIT} položek a souhrny z nich.
      Zužte filtr, nebo použijte export pro kompletní podklady.
    </p>
  ) : null;

  return (
    <>
      <PageHeader
        title="Fakturace"
        description="Fakturační podklady – schválené a fakturovatelné výkazy práce, souhrny a export."
        action={
          <div className="flex flex-wrap gap-2">
            <ButtonLink
              href={
                approvalQuery
                  ? `/billing/approvals?${approvalQuery}`
                  : "/billing/approvals"
              }
              variant="secondary"
            >
              Ke schválení
            </ButtonLink>
            <ButtonLink href="/billing/retainers" variant="secondary">
              Paušály
            </ButtonLink>
            {data.canManageBillingProfile ? (
              <ButtonLink href="/settings/billing" variant="ghost">
                Fakturační údaje a fakturující
              </ButtonLink>
            ) : null}
            <ButtonLink href="/billing/invoices">Faktury</ButtonLink>
          </div>
        }
      />
      <DatabaseNotice databaseReady={result.databaseReady} error={result.error} />
      {actionError ? (
        <p
          role="alert"
          className="mb-4 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-900"
        >
          {actionError}
        </p>
      ) : null}
      <Section title="Filtry">
        <form key={filterFormKey(params)} className="grid gap-4">
          <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
            {/* Subjekt → jen jeho projekty → jen jejich případy (stejná kaskáda
                jako ve výkazech, úkolech a případech). */}
            <CascadingMatterSelect
              subjects={data.subjects.map((subject) => ({
                id: subject.id,
                name: subject.ico
                  ? `${subject.name}, IČO ${subject.ico}`
                  : subject.name,
              }))}
              projects={data.projects}
              cases={data.cases.map((legalCase) => ({
                id: legalCase.id,
                name: legalCase.name,
                projectId: legalCase.projectId,
                projectName: legalCase.project.name,
              }))}
              defaultSubjectId={filters.subjectId}
              defaultProjectId={filters.projectId}
              defaultCaseId={filters.caseId}
              subjectLabel="Subjekt"
              subjectPlaceholder="Všechny subjekty"
              filterMode
            />
            <Field label="Pracovník">
              <SelectInput name="userId" defaultValue={filters.userId}>
                <option value="">Všichni pracovníci</option>
                {data.users.map((user) => (
                  <option key={user.id} value={user.id}>
                    {user.name}
                  </option>
                ))}
              </SelectInput>
            </Field>
            <Field label="Datum od">
              <TextInput name="dateFrom" type="date" defaultValue={filters.dateFrom} />
            </Field>
            <Field label="Datum do">
              <TextInput name="dateTo" type="date" defaultValue={filters.dateTo} />
            </Field>
            <Field label="Fakturační měsíc">
              <TextInput
                name="period"
                type="month"
                placeholder="RRRR-MM"
                defaultValue={filters.period}
              />
            </Field>
            <Field label="Stav">
              <SelectInput name="status" defaultValue={filters.status}>
                {Object.entries(statusFilterLabels).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </SelectInput>
            </Field>
            {showIssuer ? (
              <Field label="Fakturuje">
                <SelectInput name="issuerId" defaultValue={filters.issuerId}>
                  <option value="">Kdokoli</option>
                  <option value={OFFICE_ISSUER_VALUE}>{officeIssuerLabel}</option>
                  {data.issuers.map((issuer) => (
                    <option key={issuer.id} value={issuer.id}>
                      {issuer.legalName}
                    </option>
                  ))}
                </SelectInput>
              </Field>
            ) : null}
          </div>
          {/* Fakturační měsíc = měsíc, do kterého výkaz patří k fakturaci:
              měsíc data práce, nebo měsíc, na který byl výkaz odložen. */}
          <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-[#566673]">
            <span>
              Fakturační měsíc:{" "}
              <strong className="font-medium text-[#0e1822]">
                {selectedPeriod ? periodLabel(filters.period) : "všechny měsíce"}
              </strong>
            </span>
            <Link href={periodHref(previousPeriod)} className="underline underline-offset-2">
              ‹ {periodLabel(previousPeriod)}
            </Link>
            {selectedPeriod ? (
              <Link href={periodHref("")} className="underline underline-offset-2">
                Všechny měsíce
              </Link>
            ) : (
              <Link
                href={periodHref(billingPeriodValue(new Date()))}
                className="underline underline-offset-2"
              >
                Tento měsíc
              </Link>
            )}
            <Link href={periodHref(nextPeriod)} className="underline underline-offset-2">
              {periodLabel(nextPeriod)} ›
            </Link>
          </p>
          <div className="flex flex-wrap gap-2">
            <Button type="submit" variant="secondary">
              Filtrovat
            </Button>
            {query ? (
              <ButtonLink href="/billing" variant="ghost">
                Zrušit filtry
              </ButtonLink>
            ) : null}
            <ButtonLink
              href={`/billing/export?format=xlsx${exportSuffix}`}
              variant="primary"
            >
              <FileSpreadsheet className="h-4 w-4" aria-hidden="true" />
              Export do Excelu
            </ButtonLink>
            <ButtonLink
              href={`/billing/export?format=csv${exportSuffix}`}
              variant="ghost"
            >
              <FileDown className="h-4 w-4" aria-hidden="true" />
              Export CSV
            </ButtonLink>
          </div>
        </form>
      </Section>

      <Section title="Souhrny">
        <div className="grid gap-3 text-sm md:grid-cols-3">
          <div className="rounded-lg border border-black/10 p-3">
            <p className="text-xs uppercase tracking-wide text-black/60">
              Hodiny celkem
            </p>
            <p className="text-lg font-semibold">
              {formatHours(data.totals.hours)}
            </p>
          </div>
          <div className="rounded-lg border border-black/10 p-3">
            <p className="text-xs uppercase tracking-wide text-black/60">
              Částka celkem
            </p>
            <p className="text-lg font-semibold">
              {formatMoney(data.totals.amount)}
            </p>
          </div>
          <div className="rounded-lg border border-black/10 p-3">
            <p className="text-xs uppercase tracking-wide text-black/60">
              Počet položek
            </p>
            <p className="text-lg font-semibold">{data.totals.count}</p>
          </div>
        </div>
        <div className="mt-6 grid gap-6 lg:grid-cols-3">
          <SummaryTable title="Podle klienta" rows={data.bySubject} />
          <SummaryTable title="Podle projektu" rows={data.byProject} />
          <SummaryTable title="Podle případu" rows={data.byCase} />
        </div>
      </Section>

      {showOpen ? (
        <Section title="Položky k fakturaci">
          {cappedNotice}
          {data.olderOpenCount > 0 ? (
            <p className="mb-3 rounded-md border border-[#dce4e8] bg-[#f6f8f9] px-3 py-2 text-sm text-[#566673]">
              Z dřívějších měsíců zbývá k fakturaci:{" "}
              {formatItemCount(data.olderOpenCount)}.{" "}
              <Link href={periodHref("")} className="underline underline-offset-2">
                Zobrazit všechny měsíce
              </Link>
            </p>
          ) : null}
          {openGroups.length > 0 ? (
            <div className="grid grid-cols-[minmax(0,1fr)] gap-4">
              <p className="text-sm text-[#566673]">
                Položky jsou seskupené podle klienta
                {showIssuer ? " a toho, kdo fakturuje" : ""}. Akce skupiny se
                týkají zaškrtnutých výkazů. „Označit jako vyfakturované“ výkazy
                uzamkne a založí evidenční (externí) fakturu, u které pak
                zaznamenáte úhradu; omyl vrátíte stornem té faktury.
              </p>
              {openGroups.map((group) => {
                const first = group.rows[0];
                const hasDeferred = group.rows.some((row) => row.billingPeriod);
                return (
                  <form key={group.key} className={groupClass}>
                    {/* Enter v poli (číslo faktury, měsíc) nesmí spustit první
                        tlačítko skupiny: implicitní odeslání bere první submit
                        formuláře a zakázaný nic neodešle. */}
                    <button type="submit" disabled hidden aria-hidden="true" />
                    <input type="hidden" name="returnTo" value={returnTo} />
                    <input
                      type="hidden"
                      name="subjectId"
                      value={first.subjectId ?? ""}
                    />
                    <div className={groupHeaderClass}>
                      <h3 className="text-base font-semibold text-[#0e1822]">
                        {first.subject?.name ?? "Bez klienta"}
                      </h3>
                      {showIssuer ? <span>Fakturuje: {issuerLabel(first)}</span> : null}
                      <span>
                        {group.rows.length} pol. · {formatHours(group.hours)} h ·{" "}
                        {formatMoney(group.amount)}
                      </span>
                    </div>
                    <div className="table-scroll">
                      <table className="w-max min-w-full">
                        <thead>
                          <tr>
                            <th>
                              <span className="flex items-center gap-2">
                                <SelectAllCheckbox
                                  name="workLogId"
                                  label="Vybrat vše"
                                  className={checkboxClass}
                                />
                                Vybrat
                              </span>
                            </th>
                            <th>Datum</th>
                            <th>Projekt</th>
                            <th>Případ</th>
                            <th>Pracovník</th>
                            {showIssuer ? <th>Fakturuje</th> : null}
                            <th>Hodiny</th>
                            <th>Sazba</th>
                            <th>Částka</th>
                            <th>Právní oblast</th>
                            <th>Popis</th>
                          </tr>
                        </thead>
                        <tbody>
                          {group.rows.map((row) => (
                            <tr key={row.id}>
                              <td>
                                <input
                                  type="checkbox"
                                  name="workLogId"
                                  value={row.id}
                                  defaultChecked
                                  aria-label={`Vybrat výkaz ${formatDateUtc(row.workDate)} ${row.user?.name ?? ""}`.trim()}
                                  className={checkboxClass}
                                />
                              </td>
                              <td>
                                <div className="flex flex-wrap items-center gap-1.5">
                                  {formatDateUtc(row.workDate)}
                                  {row.billingPeriod ? (
                                    <Badge tone="amber">
                                      Odloženo na{" "}
                                      {periodLabel(billingPeriodValue(row.billingPeriod))}
                                    </Badge>
                                  ) : null}
                                </div>
                              </td>
                              <td>{row.project?.name ?? "—"}</td>
                              <td>{formatCaseLabel(row.case)}</td>
                              <td>{row.user?.name ?? "—"}</td>
                              {showIssuer ? <td>{issuerLabel(row)}</td> : null}
                              <td>{formatHours(row.hours)}</td>
                              <td>{formatMoney(row.hourlyRate)}</td>
                              <td>{formatMoney(row.amountCzk)}</td>
                              <td>{row.legalArea ?? "—"}</td>
                              <td className="max-w-md">{row.description ?? "—"}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                    <div className="grid gap-3 border-t border-[#dce4e8] px-3 py-3">
                      <div className="flex flex-wrap items-end gap-3">
                        <Field label="Číslo faktury (volitelné)" className="w-52">
                          <TextInput
                            name="externalNumber"
                            maxLength={64}
                            disabled={!first.subjectId}
                          />
                        </Field>
                        <Field label="Datum vystavení" className="w-44">
                          <TextInput
                            name="issueDate"
                            type="date"
                            defaultValue={todayValue}
                            disabled={!first.subjectId}
                          />
                        </Field>
                        <FormActionButton
                          formAction={markWorkLogsInvoiced}
                          pendingLabel="Označuji…"
                          disabled={!first.subjectId}
                        >
                          Označit jako vyfakturované
                        </FormActionButton>
                      </div>
                      {first.subjectId ? null : (
                        <p className="text-sm text-[#566673]">
                          Výkazy bez klienta nelze označit jako vyfakturované –
                          faktura potřebuje odběratele. Doplňte klienta úpravou
                          výkazu.
                        </p>
                      )}
                      <div className="flex flex-wrap items-end gap-3">
                        <Field label="Odložit na měsíc" className="w-44">
                          <TextInput
                            name="deferTo"
                            type="month"
                            placeholder="RRRR-MM"
                            defaultValue={nextPeriod}
                          />
                        </Field>
                        <FormActionButton
                          formAction={deferWorkLogs}
                          variant="secondary"
                          pendingLabel="Odkládám…"
                        >
                          Odložit
                        </FormActionButton>
                        {hasDeferred ? (
                          <FormActionButton
                            formAction={undeferWorkLogs}
                            variant="ghost"
                            pendingLabel="Ruším…"
                          >
                            Zrušit odložení
                          </FormActionButton>
                        ) : null}
                        {/* I bez aktivních dalších fakturujících: výkazy s už
                            archivovaným fakturujícím jdou převést na kancelář. */}
                        {data.issuers.length > 0 || first.billingIssuerId ? (
                          <>
                            <Field label="Fakturuje nově" className="w-56">
                              <SelectInput
                                name="billingIssuerId"
                                defaultValue={
                                  first.billingIssuerId ?? OFFICE_ISSUER_VALUE
                                }
                              >
                                <option value={OFFICE_ISSUER_VALUE}>
                                  {officeIssuerLabel}
                                </option>
                                {data.issuers.map((issuer) => (
                                  <option key={issuer.id} value={issuer.id}>
                                    {issuer.legalName}
                                  </option>
                                ))}
                              </SelectInput>
                            </Field>
                            <FormActionButton
                              formAction={setWorkLogsBillingIssuer}
                              variant="secondary"
                              pendingLabel="Měním…"
                            >
                              Změnit fakturujícího
                            </FormActionButton>
                          </>
                        ) : null}
                        {data.canApprove ? (
                          <ConfirmDialogButton
                            label="Vrátit ke schválení"
                            title="Vrátit výkazy ke schválení"
                            message="Vrátit všechny zaškrtnuté výkazy této skupiny zpět ke schválení? Z fakturace zmizí, dokud je někdo znovu neschválí."
                            pendingLabel="Vracím…"
                            variant="ghost"
                            formAction={returnWorkLogsToApproval}
                          />
                        ) : null}
                      </div>
                    </div>
                  </form>
                );
              })}
            </div>
          ) : (
            <EmptyState>
              Žádné schválené fakturovatelné položky neodpovídají filtru.
            </EmptyState>
          )}
        </Section>
      ) : null}

      {showInvoiced ? (
        <Section title="Vyfakturováno">
          {showOpen ? null : cappedNotice}
          {invoicedGroups.length > 0 ? (
            <div className="grid grid-cols-[minmax(0,1fr)] gap-4">
              {invoicedGroups.map((group) => {
                const invoice = invoiceById.get(group.key);
                const paid = invoice ? invoicePaidSummary(invoice) : null;
                const payable =
                  invoice &&
                  (invoice.status === "ISSUED" ||
                    invoice.status === "SENT" ||
                    invoice.status === "PARTIALLY_PAID");
                return (
                  <div key={group.key} className={groupClass}>
                    <div className={groupHeaderClass}>
                      <h3 className="text-base font-semibold text-[#0e1822]">
                        {invoice ? (
                          <Link
                            href={`/billing/invoices/${invoice.id}`}
                            className="underline-offset-2 hover:underline"
                          >
                            {invoiceDisplayNumber(invoice) ?? "Rozpracovaná faktura"}
                          </Link>
                        ) : (
                          "Faktura mimo váš přístup"
                        )}
                      </h3>
                      <span>
                        {invoice?.subject.name ??
                          group.rows[0].subject?.name ??
                          "—"}
                      </span>
                      {invoice ? (
                        <>
                          {showIssuer ? (
                            <span>Fakturuje: {invoiceIssuerName(invoice)}</span>
                          ) : null}
                          <Badge tone={invoiceStatusTone(invoice.status)}>
                            {invoiceStatusLabels[invoice.status]}
                          </Badge>
                          {invoice.external ? <Badge>Externí</Badge> : null}
                          {invoice.issueDate ? (
                            <span>Vystaveno {formatDate(invoice.issueDate)}</span>
                          ) : null}
                          <span>
                            Celkem {formatMoney(invoice.totalCzk)} · Uhrazeno{" "}
                            {formatMoney(paid?.paid ?? 0)} · Zbývá{" "}
                            {formatMoney(paid?.remaining ?? 0)}
                          </span>
                        </>
                      ) : null}
                    </div>
                    {payable && paid ? (
                      <form
                        action={recordPayment}
                        className="flex flex-wrap items-end gap-3 border-b border-[#dce4e8] px-3 py-3"
                      >
                        <input type="hidden" name="invoiceId" value={invoice.id} />
                        {/* Výchozí částka = zbývá uhradit: beze změny „uhrazeno
                            celé“, nižší částka = částečná úhrada. */}
                        <Field label="Úhrada (Kč)" className="w-40">
                          <TextInput
                            name="amountCzk"
                            type="number"
                            step="0.01"
                            min="0.01"
                            defaultValue={
                              paid.remaining > 0 ? paid.remaining.toFixed(2) : ""
                            }
                            required
                          />
                        </Field>
                        <Field label="Datum úhrady" className="w-44">
                          <TextInput
                            name="paidAt"
                            type="date"
                            defaultValue={todayValue}
                          />
                        </Field>
                        <Button
                          type="submit"
                          variant="secondary"
                          pendingLabel="Ukládám…"
                        >
                          Zaznamenat úhradu
                        </Button>
                      </form>
                    ) : null}
                    <div className="table-scroll">
                      <table className="w-max min-w-full">
                        <thead>
                          <tr>
                            <th>Datum</th>
                            <th>Projekt</th>
                            <th>Případ</th>
                            <th>Pracovník</th>
                            <th>Hodiny</th>
                            <th>Sazba</th>
                            <th>Částka</th>
                            <th>Právní oblast</th>
                            <th>Popis</th>
                          </tr>
                        </thead>
                        <tbody>
                          {group.rows.map((row) => (
                            <tr key={row.id}>
                              <td>{formatDateUtc(row.workDate)}</td>
                              <td>{row.project?.name ?? "—"}</td>
                              <td>{formatCaseLabel(row.case)}</td>
                              <td>{row.user?.name ?? "—"}</td>
                              <td>{formatHours(row.hours)}</td>
                              <td>{formatMoney(row.hourlyRate)}</td>
                              <td>{formatMoney(row.amountCzk)}</td>
                              <td>{row.legalArea ?? "—"}</td>
                              <td className="max-w-md">{row.description ?? "—"}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            <EmptyState>Žádné vyfakturované položky neodpovídají filtru.</EmptyState>
          )}
        </Section>
      ) : null}
    </>
  );
}

function SummaryTable({ title, rows }: { title: string; rows: SummaryRow[] }) {
  return (
    <div>
      <h3 className="mb-2 text-sm font-semibold">{title}</h3>
      {rows.length > 0 ? (
        <div className="table-scroll">
          <table className="w-full text-sm">
            <thead>
              <tr>
                <th>Název</th>
                <th>Hodiny</th>
                <th>Částka</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.key}>
                  <td>{row.key}</td>
                  <td>{formatHours(row.hours)}</td>
                  <td>{formatMoney(row.amount)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <EmptyState>Žádná data.</EmptyState>
      )}
    </div>
  );
}
