import Link from "next/link";
import { redirect } from "next/navigation";

import { AccessDenied } from "@/components/access-denied";
import { PartyBlock } from "@/components/billing/party-block";
import { CascadingMatterSelect } from "@/components/cascading-matter-select";
import {
  Field,
  SelectInput,
  TextArea,
  TextInput,
} from "@/components/form-field";
import { PageHeader } from "@/components/page-header";
import { PrintButton } from "@/components/print-button";
import { Section } from "@/components/section";
import { Button, ButtonLink } from "@/components/ui/button";
import { DatabaseNotice } from "@/components/ui/database-notice";
import { EmptyState } from "@/components/ui/empty-state";
import { formatItemCount } from "@/lib/billing-approvals";
import { getCurrentUser } from "@/lib/auth";
import { safeQuery } from "@/lib/db-safe";
import {
  formatCaseLabel,
  formatDateUtc,
  formatHours,
  formatMoney,
} from "@/lib/format";
import { legalAreaOptions } from "@/lib/labels";
import { initialCascadeSelection } from "@/lib/matter-cascade";
import { moduleAccessDenial } from "@/lib/module-access.server";
import { getOrgUserOptions } from "@/lib/org-users";
import {
  andWhere,
  canEditRecord,
  canViewRates,
  scopeOf,
  subjectVisibilityWhere,
  workLogVisibilityWhere,
} from "@/lib/permissions";
import { getPrisma } from "@/lib/prisma";
import {
  filterFormKey,
  firstParam,
  hrefWithout,
  parseDateBoundary,
} from "@/lib/search-params";
import {
  commonIssuerId,
  computeTimesheetTotals,
  parseBoolean,
  readTimesheetFilters,
  resolveShowAmounts,
  timesheetPositionLabel,
  timesheetWhere,
  TIMESHEET_ROW_LIMIT,
  type TimesheetTotals,
} from "@/lib/timesheet";
import {
  emptyWorkLogFormOptions,
  loadWorkLogFormOptions,
  type WorkLogFormOptions,
} from "@/lib/work-logs/create-form.server";
import { todayDateInputValue } from "@/lib/work-logs/duplicate";

export const dynamic = "force-dynamic";

const PAGE_PATH = "/work-logs/timesheet";
const DEFAULT_TITLE = "Výkaz práce";
// Value of the "Vystavuje" select for the office's own billing profile.
const OFFICE_ISSUER = "office";
// shortcut: nadpis a poznámka žijí v URL (bez uloženého výkazu), proto krátké;
// delší nebo trvalé texty = uložený výkaz (model ClientReport).
const TITLE_MAX = 120;
const NOTE_MAX = 500;

const noticeClass =
  "rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900";
const rowActionClass =
  "font-medium text-[#0e1822] underline underline-offset-2 hover:text-[#17A2A2]";

type TimesheetRow = {
  id: string;
  workDate: Date;
  hours: unknown;
  hourlyRate: unknown;
  amountCzk: unknown;
  description: string | null;
  billingIssuerId: string | null;
  project: { name: string } | null;
  case: { name: string; fileNumber: string | null } | null;
  user: { role: string } | null;
  canEdit: boolean;
};

type Party = {
  legalName: string;
  address: string | null;
  ico: string | null;
  dic: string | null;
  registrationNote: string | null;
};

type TimesheetData = {
  rows: TimesheetRow[];
  capped: boolean;
  totals: TimesheetTotals;
  client: {
    name: string;
    address: string | null;
    ico: string | null;
    dic: string | null;
  } | null;
  // Fakturační profil kanceláře; bez něj aspoň název kanceláře.
  office: Party;
  issuers: Array<Party & { id: string }>;
  options: WorkLogFormOptions;
  users: Array<{ id: string; name: string }>;
  canViewRates: boolean;
  // Rozsah výkazů uživatele není „Vše“ → klientský výkaz nemusí být úplný.
  narrowedScope: boolean;
};

const partySelect = {
  legalName: true,
  address: true,
  ico: true,
  dic: true,
  registrationNote: true,
} as const;

type Props = {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

export default async function ClientTimesheetPage({ searchParams }: Props) {
  const accessUser = await getCurrentUser();
  const accessDenied = await moduleAccessDenial(accessUser, "module.workLogs");
  if (accessDenied) {
    return <AccessDenied title="Výkazy práce" message={accessDenied} />;
  }

  const params = await searchParams;
  const filters = readTimesheetFilters((key) => firstParam(params, key));
  // Show-amounts is requested via URL but only honored when the role may see
  // pricing — resolved against canViewRates below (never trust the query alone).
  const amountsRequested = parseBoolean(firstParam(params, "amounts"), true);
  // Volitelně zobrazit pozici pracovníka (ne jméno). Výchozí vypnuto.
  const showPosition = parseBoolean(firstParam(params, "worker"), false);
  const showCase = parseBoolean(firstParam(params, "showCase"), true);
  const issuerParam = firstParam(params, "issuerId");
  const title =
    firstParam(params, "title").trim().slice(0, TITLE_MAX) || DEFAULT_TITLE;
  const note = firstParam(params, "note").trim().slice(0, NOTE_MAX);
  const issuedParam = firstParam(params, "issued");
  const issued = parseDateBoundary(issuedParam, false)
    ? issuedParam
    : todayDateInputValue();
  const from = parseDateBoundary(filters.dateFrom, false);
  const to = parseDateBoundary(filters.dateTo, true);

  const result = await safeQuery<TimesheetData>(
    {
      rows: [],
      capped: false,
      totals: { count: 0, totalHours: 0, totalAmountCzk: 0 },
      client: null,
      office: {
        legalName: "",
        address: null,
        ico: null,
        dic: null,
        registrationNote: null,
      },
      issuers: [],
      options: emptyWorkLogFormOptions,
      users: [],
      canViewRates: false,
      narrowedScope: false,
    },
    async () => {
      const prisma = getPrisma();
      const currentUser = await getCurrentUser();
      const organizationId = currentUser.organizationId;

      const [found, client, profile, organization, issuers, options, users] =
        await Promise.all([
          prisma.workLog.findMany({
            where: andWhere(
              workLogVisibilityWhere(currentUser),
              timesheetWhere(filters),
            ),
            orderBy: [{ workDate: "asc" }, { createdAt: "asc" }],
            // One extra row tells us the report was cut off.
            take: TIMESHEET_ROW_LIMIT + 1,
            select: {
              id: true,
              organizationId: true,
              userId: true,
              invoicedAt: true,
              billingIssuerId: true,
              workDate: true,
              hours: true,
              hourlyRate: true,
              amountCzk: true,
              description: true,
              project: { select: { name: true } },
              case: { select: { name: true, fileNumber: true } },
              user: { select: { role: true } },
            },
          }),
          filters.subjectId
            ? prisma.subject.findFirst({
                where: andWhere(subjectVisibilityWhere(currentUser), {
                  id: filters.subjectId,
                }),
                select: { name: true, address: true, ico: true, dic: true },
              })
            : null,
          prisma.organizationBillingProfile.findUnique({
            where: { organizationId },
            select: partySelect,
          }),
          prisma.organization.findUnique({
            where: { id: organizationId },
            select: { name: true },
          }),
          prisma.billingIssuer.findMany({
            where: { organizationId, archivedAt: null },
            orderBy: { legalName: "asc" },
            select: { id: true, ...partySelect },
          }),
          loadWorkLogFormOptions(prisma, currentUser),
          getOrgUserOptions(currentUser),
        ]);

      // Odkaz jen s projektem / případem (např. z výkazů spisu): výběr klienta
      // se ve formuláři předvyplní z projektu, ale výkaz by klienta neměl —
      // doplníme ho do adresy, aby formulář, výkaz i export říkaly totéž.
      const backfilledSubjectId = filters.subjectId
        ? ""
        : initialCascadeSelection(filters, options).subjectId;
      if (backfilledSubjectId) {
        redirect(
          hrefWithout(PAGE_PATH, params, ["subjectId"], {
            subjectId: backfilledSubjectId,
          }),
        );
      }

      const rows = found.slice(0, TIMESHEET_ROW_LIMIT).map((row) => ({
        id: row.id,
        workDate: row.workDate,
        hours: row.hours,
        hourlyRate: row.hourlyRate,
        amountCzk: row.amountCzk,
        description: row.description,
        billingIssuerId: row.billingIssuerId,
        project: row.project,
        case: row.case,
        user: row.user,
        // Vyfakturovaný výkaz už upravit nejde (updateWorkLog ho odmítne).
        canEdit: canEditRecord(currentUser, "WorkLog", row) && !row.invoicedAt,
      }));

      return {
        rows,
        capped: found.length > TIMESHEET_ROW_LIMIT,
        totals: computeTimesheetTotals(
          rows.map((row) => ({
            hours: row.hours as never,
            amountCzk: row.amountCzk as never,
          })),
        ),
        client,
        office: profile ?? {
          legalName: organization?.name ?? "",
          address: null,
          ico: null,
          dic: null,
          registrationNote: null,
        },
        issuers,
        options,
        users,
        canViewRates: canViewRates(currentUser),
        narrowedScope: scopeOf(currentUser, "scope.workLogs") !== "ALL",
      };
    },
  );

  const data = result.data;
  const showAmounts = resolveShowAmounts(data.canViewRates, amountsRequested);
  const periodLabel =
    from || to
      ? `${from ? formatDateUtc(from) : "…"} – ${to ? formatDateUtc(to) : "…"}`
      : "celé období";

  // Bez (platné) volby v URL: fakturující, kterého mají všechny řádky společného.
  const issuerChoice =
    issuerParam === OFFICE_ISSUER ||
    data.issuers.some((item) => item.id === issuerParam)
      ? issuerParam
      : "";
  const issuer =
    data.issuers.find(
      (item) => item.id === (issuerChoice || commonIssuerId(data.rows)),
    ) ?? null;
  const provider = issuer ?? data.office;

  const currentHref = hrefWithout(PAGE_PATH, params, []);
  const hasSettings = Object.values(params).some(Boolean);
  const excludeHref = (id: string) =>
    hrefWithout(PAGE_PATH, params, ["exclude"], {
      exclude: [...filters.exclude, id].join(","),
    });
  const exportParams = Object.keys(params).flatMap((key) => {
    const value = firstParam(params, key);
    return value ? [[key, value] as const] : [];
  });
  const leadingColumns = 2 + (showCase ? 1 : 0) + (showPosition ? 1 : 0);

  // Zpět do seznamu se stejnými filtry, se kterými byl výkaz otevřen (seznam
  // je sem předává pod stejnými názvy parametrů).
  const backQuery = new URLSearchParams(
    (
      [
        "subjectId",
        "projectId",
        "caseId",
        "userId",
        "legalArea",
        "dateFrom",
        "dateTo",
      ] as const
    ).flatMap((key) => (filters[key] ? [[key, filters[key]]] : [])),
  ).toString();
  const backHref = backQuery ? `/work-logs?${backQuery}` : "/work-logs";

  return (
    <>
      <div className="no-print">
        <PageHeader
          title="Výkaz práce pro klienta"
          description="Vyberte, co má výkaz obsahovat, zkontrolujte řádky a výkaz vytiskněte, uložte jako PDF nebo stáhněte do Excelu."
          action={
            <>
              <ButtonLink href={backHref} variant="secondary">
                Zpět na výkazy
              </ButtonLink>
              {/* Formulář místo odkazu: Next odkazy přednačítá a export by se
                  tím spouštěl (a zapisoval do auditu) bez kliknutí. */}
              <form action={`${PAGE_PATH}/export`} method="get">
                {exportParams.map(([key, value]) => (
                  <input key={key} type="hidden" name={key} value={value} />
                ))}
                <Button type="submit" variant="secondary">
                  Export do Excelu
                </Button>
              </form>
              <PrintButton />
            </>
          }
        />
        <DatabaseNotice
          databaseReady={result.databaseReady}
          error={result.error}
        />
        <Section title="Nastavení výkazu">
          {/* Bez `exclude` v klíči: „Vynechat“ nesmí formulář přemontovat a
              zahodit rozepsané, ještě nepoužité nastavení. */}
          <form key={filterFormKey(params, ["exclude"])} className="grid gap-5">
            {filters.exclude.length > 0 ? (
              <input
                type="hidden"
                name="exclude"
                value={filters.exclude.join(",")}
              />
            ) : null}
            <fieldset className="grid min-w-0 gap-3">
              <legend className="mb-3 text-sm font-semibold text-[#0e1822]">
                Co výkaz obsahuje
              </legend>
              <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
                <CascadingMatterSelect
                  subjects={data.options.subjects.map((subject) => ({
                    id: subject.id,
                    name: subject.ico
                      ? `${subject.name}, IČO ${subject.ico}`
                      : subject.name,
                  }))}
                  projects={data.options.projects}
                  cases={data.options.cases.map((legalCase) => ({
                    id: legalCase.id,
                    name: legalCase.name,
                    projectId: legalCase.projectId,
                    projectName: legalCase.project.name,
                    clientSubjectIds: legalCase.clientSubjectIds,
                  }))}
                  defaultSubjectId={filters.subjectId}
                  defaultProjectId={filters.projectId}
                  defaultCaseId={filters.caseId}
                  subjectLabel="Klient"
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
                <Field label="Právní oblast">
                  <SelectInput name="legalArea" defaultValue={filters.legalArea}>
                    <option value="">Všechny oblasti</option>
                    {legalAreaOptions.map((area) => (
                      <option key={area} value={area}>
                        {area}
                      </option>
                    ))}
                  </SelectInput>
                </Field>
                <Field label="Datum od">
                  <TextInput
                    name="dateFrom"
                    type="date"
                    defaultValue={filters.dateFrom}
                  />
                </Field>
                <Field label="Datum do">
                  <TextInput
                    name="dateTo"
                    type="date"
                    defaultValue={filters.dateTo}
                  />
                </Field>
                <Field label="Rozsah">
                  <SelectInput name="scope" defaultValue={filters.scope}>
                    <option value="billable">Jen fakturovatelné</option>
                    <option value="all">Veškerá evidovaná práce</option>
                  </SelectInput>
                </Field>
                <Field label="Stav schválení">
                  <SelectInput name="approval" defaultValue={filters.approval}>
                    <option value="any">Vše kromě zamítnutých</option>
                    <option value="approved">Jen schválené</option>
                  </SelectInput>
                </Field>
                <Field label="Fakturováno">
                  <SelectInput name="invoiced" defaultValue={filters.invoiced}>
                    <option value="any">Vše</option>
                    <option value="no">Jen nevyfakturované</option>
                    <option value="yes">Jen vyfakturované</option>
                  </SelectInput>
                </Field>
              </div>
            </fieldset>
            <fieldset className="grid min-w-0 gap-3">
              <legend className="mb-3 text-sm font-semibold text-[#0e1822]">
                Hlavička a vzhled
              </legend>
              <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
                {data.issuers.length > 0 ? (
                  <Field label="Vystavuje">
                    {/* Prázdná volba se neukládá do adresy natrvalo: po změně
                        klienta se fakturující znovu určí z jeho výkazů. */}
                    <SelectInput name="issuerId" defaultValue={issuerChoice}>
                      <option value="">Automaticky podle výkazů</option>
                      <option value={OFFICE_ISSUER}>
                        {data.office.legalName
                          ? `${data.office.legalName} (kancelář)`
                          : "Kancelář"}
                      </option>
                      {data.issuers.map((item) => (
                        <option key={item.id} value={item.id}>
                          {item.legalName}
                        </option>
                      ))}
                    </SelectInput>
                  </Field>
                ) : null}
                <Field label="Vystaveno">
                  <TextInput name="issued" type="date" defaultValue={issued} />
                </Field>
                <Field label="Nadpis výkazu" className="md:col-span-2">
                  <TextInput
                    name="title"
                    maxLength={TITLE_MAX}
                    defaultValue={title}
                  />
                </Field>
                <Field label="Sloupec Případ">
                  <SelectInput
                    name="showCase"
                    defaultValue={showCase ? "1" : "0"}
                  >
                    <option value="1">Zobrazit</option>
                    <option value="0">Skrýt</option>
                  </SelectInput>
                </Field>
                <Field label="Sloupec Pozice">
                  <SelectInput
                    name="worker"
                    defaultValue={showPosition ? "1" : "0"}
                  >
                    <option value="0">Skrýt</option>
                    <option value="1">Zobrazit</option>
                  </SelectInput>
                </Field>
                {data.canViewRates ? (
                  <Field label="Sazby a částky">
                    <SelectInput
                      name="amounts"
                      defaultValue={amountsRequested ? "1" : "0"}
                    >
                      <option value="1">Zobrazit</option>
                      <option value="0">Skrýt</option>
                    </SelectInput>
                  </Field>
                ) : null}
              </div>
              <Field label="Poznámka pod výkazem">
                <TextArea
                  name="note"
                  maxLength={NOTE_MAX}
                  defaultValue={note}
                  placeholder="Např. shrnutí odvedené práce nebo informace k vyúčtování."
                />
              </Field>
            </fieldset>
            <div className="flex flex-wrap gap-2">
              <Button type="submit" variant="secondary">
                Použít nastavení
              </Button>
              {hasSettings ? (
                <ButtonLink href={PAGE_PATH} variant="ghost">
                  Výchozí nastavení
                </ButtonLink>
              ) : null}
            </div>
          </form>
        </Section>

        <div className="my-4 grid gap-2">
          {result.databaseReady && !filters.subjectId ? (
            <p className={noticeClass}>
              Není vybrán klient — výkaz teď obsahuje práci pro všechny
              klienty. Klienta vyberte v nastavení výkazu.
            </p>
          ) : null}
          {data.capped ? (
            <p className={noticeClass}>
              Výkaz zobrazuje prvních {TIMESHEET_ROW_LIMIT} řádků a součty jen
              z nich. Zužte období nebo filtry, aby byl výkaz úplný.
            </p>
          ) : null}
          {data.narrowedScope ? (
            <p className={noticeClass}>
              Výkaz obsahuje jen výkazy práce, které podle svých oprávnění
              vidíte — práce kolegů v něm může chybět. Úplný výkaz vytvoří
              uživatel s rozsahem výkazů „Vše“ (Nastavení → Oprávnění).
            </p>
          ) : null}
          {filters.exclude.length > 0 ? (
            <p className={noticeClass}>
              Ručně vynechané řádky: {filters.exclude.length}.{" "}
              <Link
                href={hrefWithout(PAGE_PATH, params, ["exclude"])}
                className={rowActionClass}
                scroll={false}
              >
                Vrátit vynechané
              </Link>
            </p>
          ) : null}
        </div>
      </div>

      <article className="mx-auto max-w-4xl rounded-lg border border-[#dce4e8] bg-white p-8 text-stone-900 shadow-sm print:border-0 print:shadow-none">
        <header className="flex items-start justify-between gap-6">
          <div>
            {/* h2, ne h1: stránka už má nadpis v PageHeader a dva h1 matou
                čtečky obrazovky. V tisku je vizuálně stále hlavní titulek. */}
            <h2 className="text-2xl font-semibold text-[#0e1822]">{title}</h2>
            <p className="mt-1 text-sm text-stone-600">Období: {periodLabel}</p>
          </div>
          <p className="text-right text-sm text-stone-700">
            Vystaveno: {formatDateUtc(parseDateBoundary(issued, false))}
          </p>
        </header>

        <div className="mt-8 grid grid-cols-2 gap-8">
          <PartyBlock
            title="Poskytovatel právních služeb"
            lines={[
              provider.legalName,
              provider.address,
              provider.ico ? `IČO: ${provider.ico}` : null,
              provider.dic ? `DIČ: ${provider.dic}` : null,
              provider.registrationNote,
            ]}
          />
          {data.client ? (
            <PartyBlock
              title="Klient"
              lines={[
                data.client.name,
                data.client.address,
                data.client.ico ? `IČO: ${data.client.ico}` : null,
                data.client.dic ? `DIČ: ${data.client.dic}` : null,
              ]}
            />
          ) : null}
        </div>

        {data.rows.length > 0 ? (
          <table className="mt-8 w-full text-sm">
            <thead>
              <tr className="border-b border-stone-300 text-left">
                <th className="py-2 pr-3">Datum</th>
                {showCase ? <th className="py-2 pr-3">Případ</th> : null}
                <th className="py-2 pr-3">Popis</th>
                {showPosition ? <th className="py-2 pr-3">Pozice</th> : null}
                <th className="py-2 text-right">Hodiny</th>
                {showAmounts ? (
                  <>
                    <th className="py-2 pl-3 text-right">Sazba</th>
                    <th className="py-2 pl-3 text-right">Částka</th>
                  </>
                ) : null}
                <th className="no-print py-2 pl-4 text-right">Akce</th>
              </tr>
            </thead>
            <tbody>
              {data.rows.map((row) => (
                <tr
                  key={row.id}
                  className="break-inside-avoid border-b border-stone-100 align-top"
                >
                  <td className="py-2 pr-3 whitespace-nowrap">
                    {formatDateUtc(row.workDate)}
                  </td>
                  {showCase ? (
                    <td className="py-2 pr-3">
                      {formatCaseLabel(row.case, row.project?.name ?? "—")}
                    </td>
                  ) : null}
                  <td className="py-2 pr-3">{row.description ?? "—"}</td>
                  {showPosition ? (
                    <td className="py-2 pr-3 whitespace-nowrap">
                      {timesheetPositionLabel(row.user?.role)}
                    </td>
                  ) : null}
                  <td className="py-2 text-right whitespace-nowrap">
                    {formatHours(row.hours as never)}
                  </td>
                  {showAmounts ? (
                    <>
                      <td className="py-2 pl-3 text-right whitespace-nowrap">
                        {formatMoney(row.hourlyRate as never)}
                      </td>
                      <td className="py-2 pl-3 text-right whitespace-nowrap">
                        {formatMoney(row.amountCzk as never)}
                      </td>
                    </>
                  ) : null}
                  <td className="no-print py-2 pl-4 text-right whitespace-nowrap">
                    {row.canEdit ? (
                      <>
                        {/* prefetch={false}: jinak by se v produkci přednačítala
                            editace každého řádku výkazu. */}
                        <Link
                          href={`/work-logs/${row.id}/edit?returnTo=${encodeURIComponent(currentHref)}`}
                          className={rowActionClass}
                          prefetch={false}
                        >
                          Upravit
                        </Link>
                        {" · "}
                      </>
                    ) : null}
                    <Link
                      href={excludeHref(row.id)}
                      className={rowActionClass}
                      prefetch={false}
                      scroll={false}
                    >
                      Vynechat
                    </Link>
                  </td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr className="border-t-2 border-stone-300 font-semibold text-[#0e1822]">
                <td className="py-2" colSpan={leadingColumns}>
                  Celkem ({formatItemCount(data.totals.count)})
                </td>
                <td className="py-2 text-right whitespace-nowrap">
                  {formatHours(data.totals.totalHours)}
                </td>
                {showAmounts ? (
                  <>
                    <td className="py-2" />
                    <td className="py-2 pl-3 text-right whitespace-nowrap">
                      {formatMoney(data.totals.totalAmountCzk)}
                    </td>
                  </>
                ) : null}
                <td className="no-print py-2" />
              </tr>
            </tfoot>
          </table>
        ) : (
          <div className="mt-8">
            <EmptyState>
              Pro zvolené nastavení nejsou žádné výkazy práce.
            </EmptyState>
          </div>
        )}

        {note ? (
          <p className="mt-6 text-sm whitespace-pre-line text-stone-800">
            {note}
          </p>
        ) : null}
        {data.rows.length > 0 ? (
          <p className="mt-6 text-xs text-stone-600">
            {filters.scope === "billable"
              ? "Výkaz obsahuje pouze fakturovatelnou práci."
              : "Výkaz obsahuje veškerou evidovanou práci."}
          </p>
        ) : null}
      </article>
    </>
  );
}
