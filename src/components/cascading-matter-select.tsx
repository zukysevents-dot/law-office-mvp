"use client";

import { Plus } from "lucide-react";
import {
  useEffect,
  useEffectEvent,
  useId,
  useMemo,
  useRef,
  useState,
  useTransition,
} from "react";

import { quickCreateCase } from "@/app/actions/cases";
import { quickCreateProject } from "@/app/actions/projects";
import { TextInput } from "@/components/form-field";
import { FormResult } from "@/components/form-result";
import { Button } from "@/components/ui/button";
import { SearchableField } from "@/components/ui/searchable-select";
import {
  casesForSelection,
  groupTasksByMine,
  initialCascadeSelection,
  nextSelectionOnCaseChange,
  nextSelectionOnProjectChange,
  nextSelectionOnSubjectChange,
  nextSelectionOnTaskChange,
  projectsForSubject,
  subjectNeedsCase,
  tasksForSelection,
  type MatterCascadeLists,
  type MatterCascadeState,
} from "@/lib/matter-cascade";
import { withLocallyAdded } from "@/lib/matter-quick-create";

export type CascadingSubject = { id: string; name: string };
export type CascadingProject = {
  id: string;
  name: string;
  mainSubjectId: string | null;
  // Další klienti spisu (vazby s rolí Klient), viz src/lib/matter-cascade.ts.
  clientSubjectIds?: string[];
};
export type CascadingCase = {
  id: string;
  name: string;
  projectId: string | null;
  projectName: string;
  clientSubjectIds?: string[];
};
export type CascadingTask = {
  id: string;
  title: string;
  projectId: string | null;
  caseId: string | null;
  // Řešitel nebo dohled úkolu → skupina „Moje úkoly“ nahoře.
  mine?: boolean;
};

// Dependent client → project → case (→ task) pickers. Lawyers asked that every
// matter picker work top-down: choose the client first, then only that client's
// projects and cases appear, then only that project's cases, then only that
// matter's tasks. Selecting a deeper level back-fills the higher ones, and
// changing (or clearing) a parent clears every child that no longer belongs to
// it. The rules live in src/lib/matter-cascade.ts (unit-tested). All filtering
// is client-side over lists already loaded for the page; every picker is a
// SearchableSelect (type to search) posting the same field names
// (subjectId/projectId/caseId/taskId), so server actions and GET filters are
// unchanged — the server still validates the hierarchy.
export function CascadingMatterSelect({
  subjects,
  projects: projectsFromProps,
  cases: casesFromProps,
  tasks,
  includeTask = false,
  includeCase = true,
  requireSubject = false,
  requireProject = false,
  requireCase = false,
  requireCaseForCaseClients = false,
  defaultSubjectId = "",
  defaultProjectId = "",
  defaultCaseId = "",
  defaultTaskId = "",
  subjectLabel = "Klient",
  projectLabel = "Projekt",
  caseLabel = "Případ",
  subjectPlaceholder,
  projectPlaceholder,
  casePlaceholder,
  filterMode = false,
  className,
  quickCreate,
}: {
  subjects: CascadingSubject[];
  projects: CascadingProject[];
  cases: CascadingCase[];
  tasks?: CascadingTask[];
  includeTask?: boolean;
  includeCase?: boolean;
  requireSubject?: boolean;
  requireProject?: boolean;
  requireCase?: boolean;
  /**
   * Výkazy práce: klient přidaný jen k některým případům projektu se dá
   * vykázat jen s případem — výběr případu je pak povinný.
   */
  requireCaseForCaseClients?: boolean;
  defaultSubjectId?: string;
  defaultProjectId?: string;
  defaultCaseId?: string;
  defaultTaskId?: string;
  subjectLabel?: string;
  projectLabel?: string;
  caseLabel?: string;
  /** Text of the empty option; defaults depend on filterMode / require*. */
  subjectPlaceholder?: string;
  projectPlaceholder?: string;
  casePlaceholder?: string;
  filterMode?: boolean;
  /** Overrides the wrapper grid column classes. */
  className?: string;
  /**
   * Formulář výkazu práce: „Nový projekt“ / „Nový případ“ přímo pod výběrem
   * (jen název; quickCreateProject / quickCreateCase). Zapínat jen uživatelům,
   * kteří smějí projekty / případy zakládat. Výchozí stav: vypnuto.
   */
  quickCreate?: { project?: boolean; case?: boolean };
}) {
  // Rychle založené záznamy, dokud je nepřinesou obnovené props ze serveru.
  const [added, setAdded] = useState<{
    projects: CascadingProject[];
    cases: CascadingCase[];
  }>({ projects: [], cases: [] });
  const projects = useMemo(
    () => withLocallyAdded(projectsFromProps, added.projects),
    [projectsFromProps, added.projects],
  );
  const cases = useMemo(
    () => withLocallyAdded(casesFromProps, added.cases),
    [casesFromProps, added.cases],
  );
  const lists = useMemo<MatterCascadeLists>(
    () => ({ projects, cases, tasks: tasks ?? [] }),
    [projects, cases, tasks],
  );
  const [selection, setSelection] = useState<MatterCascadeState>(() =>
    initialCascadeSelection(
      {
        subjectId: defaultSubjectId,
        projectId: defaultProjectId,
        caseId: defaultCaseId,
        taskId: defaultTaskId,
      },
      lists,
    ),
  );

  // Formulář, jehož akce zůstává na stránce (nová lhůta), React po odeslání
  // resetuje. Výběr se pak musí vrátit k výchozím hodnotám i ve stavu, jinak by
  // pole byla prázdná, ale nabídky zůstaly zúžené podle minulého výběru.
  const wrapperRef = useRef<HTMLDivElement>(null);
  const resetSelection = useEffectEvent(() => {
    setSelection(
      initialCascadeSelection(
        {
          subjectId: defaultSubjectId,
          projectId: defaultProjectId,
          caseId: defaultCaseId,
          taskId: defaultTaskId,
        },
        lists,
      ),
    );
  });
  useEffect(() => {
    const form = wrapperRef.current?.closest("form");
    if (!form) {
      return;
    }
    const onReset = () => resetSelection();
    form.addEventListener("reset", onReset);
    return () => form.removeEventListener("reset", onReset);
  }, []);

  const subjectOptions = useMemo(
    () =>
      subjects.map((subject) => ({ value: subject.id, label: subject.name })),
    [subjects],
  );
  const projectOptions = useMemo(
    () =>
      projectsForSubject(projects, selection.subjectId, cases).map(
        (project) => ({ value: project.id, label: project.name }),
      ),
    [projects, cases, selection.subjectId],
  );
  const caseOptions = useMemo(
    () =>
      casesForSelection(cases, projects, selection).map((legalCase) => ({
        value: legalCase.id,
        label: legalCase.projectName
          ? `${legalCase.name} / ${legalCase.projectName}`
          : legalCase.name,
      })),
    [cases, projects, selection],
  );
  const taskOptions = useMemo(() => {
    const grouped = groupTasksByMine(
      tasks ? tasksForSelection(tasks, cases, projects, selection) : [],
    );
    const grouping = grouped.mine.length > 0;
    return [
      ...grouped.mine.map((task) => ({
        value: task.id,
        label: task.title,
        group: "Moje úkoly",
      })),
      ...grouped.others.map((task) => ({
        value: task.id,
        label: task.title,
        group: grouping ? "Ostatní úkoly" : undefined,
      })),
    ];
  }, [tasks, cases, projects, selection]);

  // In filterMode the selects become direct items of the parent filter grid
  // ("contents" alone — combined with "grid" the display would stay grid and
  // the three selects would stack in one column).
  const baseWrapperClass =
    className !== undefined
      ? `grid gap-4 ${className}`
      : filterMode
        ? "contents"
        : `grid gap-4 ${
            includeTask
              ? "md:grid-cols-2 xl:grid-cols-4"
              : includeCase
                ? "md:grid-cols-3"
                : "md:grid-cols-2"
          }`;
  // Řádek „Nový projekt / případ“ zvyšuje jen své buňky — ostatní pole se
  // nesmí roztáhnout na jejich výšku (select by sjel pod úroveň sousedů).
  const wrapperClass =
    quickCreate?.project || quickCreate?.case
      ? `${baseWrapperClass} items-start`
      : baseWrapperClass;

  const caseRequired =
    requireCase ||
    (requireCaseForCaseClients && subjectNeedsCase(selection, lists));

  const subjectEmpty =
    subjectPlaceholder ?? (filterMode ? "Všichni klienti" : "Vyberte klienta");
  const projectEmpty =
    projectPlaceholder ??
    (filterMode
      ? "Všechny projekty"
      : requireProject
        ? "Vyberte projekt"
        : "Bez projektu");
  const caseEmpty =
    casePlaceholder ??
    (filterMode
      ? "Všechny případy"
      : caseRequired
        ? "Vyberte případ"
        : "Bez případu");

  // Rychlé založení: akce vrátí záznam, ten se přidá do nabídky a vybere podle
  // pravidel kaskády. `lists` je z okamžiku kliknutí, nový záznam v něm není.
  async function createProject(name: string) {
    const result = await quickCreateProject(name, selection.subjectId);
    if (!result.ok) {
      return result.error;
    }
    const created = result.project;
    setAdded((current) => ({
      ...current,
      projects: [...current.projects, created],
    }));
    setSelection((state) =>
      nextSelectionOnProjectChange(state, created.id, {
        ...lists,
        projects: [...lists.projects, created],
      }),
    );
    return null;
  }

  async function createCase(name: string) {
    const result = await quickCreateCase(name, selection.projectId);
    if (!result.ok) {
      return result.error;
    }
    const created = result.case;
    setAdded((current) => ({ ...current, cases: [...current.cases, created] }));
    setSelection((state) =>
      nextSelectionOnCaseChange(state, created.id, {
        ...lists,
        cases: [...lists.cases, created],
      }),
    );
    return null;
  }

  const projectField = (
    <SearchableField
      label={projectLabel}
      name="projectId"
      options={projectOptions}
      value={selection.projectId}
      emptyLabel={projectEmpty}
      required={requireProject}
      onChange={(value) =>
        setSelection((state) =>
          nextSelectionOnProjectChange(state, value, lists),
        )
      }
    />
  );
  const caseField = (
    <SearchableField
      label={caseLabel}
      name="caseId"
      options={caseOptions}
      value={selection.caseId}
      emptyLabel={caseEmpty}
      required={caseRequired}
      onChange={(value) =>
        setSelection((state) => nextSelectionOnCaseChange(state, value, lists))
      }
    />
  );

  return (
    <div ref={wrapperRef} className={wrapperClass}>
      <SearchableField
        label={subjectLabel}
        name="subjectId"
        options={subjectOptions}
        value={selection.subjectId}
        emptyLabel={subjectEmpty}
        required={requireSubject}
        onChange={(value) =>
          setSelection((state) =>
            nextSelectionOnSubjectChange(state, value, lists),
          )
        }
      />
      {quickCreate?.project ? (
        <div className="grid gap-1.5">
          {projectField}
          <QuickCreate
            buttonLabel="Nový projekt"
            inputLabel="Název nového projektu"
            noun="Projekt"
            disabledHint={
              selection.subjectId
                ? null
                : `Nejdřív vyplňte pole „${subjectLabel}“.`
            }
            create={createProject}
          />
        </div>
      ) : (
        projectField
      )}
      {!includeCase ? null : quickCreate?.case ? (
        <div className="grid gap-1.5">
          {caseField}
          <QuickCreate
            buttonLabel="Nový případ"
            inputLabel="Název nového případu"
            noun="Případ"
            disabledHint={
              !selection.projectId
                ? `Nejdřív vyplňte pole „${projectLabel}“.`
                : // Nový případ nese jen klienty projektu — výběr by subjekt
                  // potichu přepnul na hlavního klienta (výkaz na jiného).
                  subjectNeedsCase(selection, lists)
                  ? "Zvolený subjekt je klientem jen některých případů projektu – nový případ pro něj tady založit nejde."
                  : null
            }
            create={createCase}
          />
        </div>
      ) : (
        caseField
      )}
      {includeTask ? (
        <SearchableField
          label="Úkol"
          name="taskId"
          options={taskOptions}
          value={selection.taskId}
          emptyLabel={filterMode ? "Všechny úkoly" : "Bez úkolu"}
          onChange={(value) =>
            setSelection((state) => nextSelectionOnTaskChange(state, value, lists))
          }
        />
      ) : null}
    </div>
  );
}

// „Nový projekt“ / „Nový případ“ pod výběrem: název + „Vytvořit“. Záměrně bez
// vlastního <form> — výběr žije uvnitř formuláře výkazu práce (a ten v nativním
// <dialog>, který není portál), vnořený formulář by byl neplatný. Akce se volá
// přes transition, takže se rozepsaný výkaz neodešle ani nevynuluje.
function QuickCreate({
  buttonLabel,
  inputLabel,
  noun,
  disabledHint,
  create,
}: {
  buttonLabel: string;
  inputLabel: string;
  noun: string;
  /** Proč teď založit nejde (chybí nadřazený výběr); null = lze. */
  disabledHint: string | null;
  /** Založí záznam; vrací text chyby, nebo null po úspěchu. */
  create: (name: string) => Promise<string | null>;
}) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [state, setState] = useState<{
    ok: boolean;
    message?: string;
    error?: string;
  }>({ ok: false });
  const [pending, startTransition] = useTransition();
  const toggleRef = useRef<HTMLButtonElement>(null);
  const panelId = useId();
  const expanded = open && !disabledHint;

  function close() {
    setOpen(false);
    // Pole s názvem zmizí — fokus se vrací na tlačítko, ne do prázdna.
    toggleRef.current?.focus();
  }

  function submit() {
    if (pending) {
      return;
    }
    const trimmed = name.trim();
    if (!trimmed) {
      setState({ ok: false, error: "Zadejte název." });
      return;
    }
    startTransition(async () => {
      let error: string | null;
      try {
        error = await create(trimmed);
      } catch {
        // Neošetřená chyba by spadla do error boundary a rozepsaný výkaz by
        // zmizel. (Přesměrování na přihlášení provede router i tak.)
        error = "Vytvoření se nezdařilo. Zkuste to prosím znovu.";
      }
      if (error) {
        setState({ ok: false, error });
        return;
      }
      setName("");
      setState({
        ok: true,
        message: `${noun} „${trimmed}“ byl vytvořen a vybrán.`,
      });
      close();
    });
  }

  return (
    <div className="grid gap-1.5">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <button
          ref={toggleRef}
          type="button"
          disabled={Boolean(disabledHint)}
          aria-expanded={expanded}
          aria-controls={expanded ? panelId : undefined}
          onClick={() => {
            setOpen(!expanded);
            setState({ ok: false });
          }}
          className="inline-flex min-h-8 items-center gap-1 rounded text-sm font-medium text-[#0e1822] underline-offset-2 hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#17A2A2] disabled:cursor-not-allowed disabled:no-underline disabled:opacity-50"
        >
          <Plus className="h-4 w-4" aria-hidden="true" />
          {buttonLabel}
        </button>
        {disabledHint ? (
          <span className="text-xs font-normal text-[#566673]">
            {disabledHint}
          </span>
        ) : null}
      </div>
      {expanded ? (
        <div id={panelId} className="flex flex-wrap items-center gap-2">
          {/* Bez `name`: název se nesmí odeslat s výkazem práce. */}
          <TextInput
            aria-label={inputLabel}
            placeholder={inputLabel}
            value={name}
            maxLength={200}
            autoFocus
            readOnly={pending}
            onChange={(event) => setName(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                // Enter by jinak odeslal celý výkaz práce.
                event.preventDefault();
                if (!event.nativeEvent.isComposing) {
                  submit();
                }
              } else if (event.key === "Escape") {
                // Esc zavře jen tento řádek, ne dialog s rozepsaným výkazem.
                event.preventDefault();
                // Chyba se týkala pole, které právě mizí.
                setState({ ok: false });
                close();
              }
            }}
            className="min-w-[10rem] flex-1"
          />
          <Button
            type="button"
            variant="secondary"
            pending={pending}
            pendingLabel="Vytvářím…"
            onClick={submit}
          >
            Vytvořit
          </Button>
        </div>
      ) : null}
      <FormResult state={state} />
    </div>
  );
}
