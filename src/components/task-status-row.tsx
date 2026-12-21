"use client";

import { Save } from "lucide-react";
import { unstable_rethrow } from "next/navigation";
import {
  createContext,
  useContext,
  useOptimistic,
  useRef,
  useState,
  useTransition,
  type ComponentProps,
} from "react";

import { updateTaskStatus } from "@/app/actions/tasks";
import { SelectInput, TextInput } from "@/components/form-field";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import type { TaskStatus } from "@/generated/prisma/enums";
import { options, taskStatusLabels } from "@/lib/labels";
import { taskStatusRowClass, taskStatusTone } from "@/lib/status-tones";
import { cn } from "@/lib/utils";

// Prodleva před automatickým uložením: procházení zavřeného výběru šipkami
// neuloží každý mezikrok.
const AUTOSAVE_DELAY_MS = 700;

type TaskStatusContextValue = {
  /** Status k zobrazení: vybraný → právě ukládaný → uložený na serveru. */
  status: TaskStatus;
  /** Vybraný, ještě neodeslaný status. */
  picked: TaskStatus | null;
  setPicked: (status: TaskStatus | null) => void;
  /** Volat jen uvnitř transition: drží nový status, dokud ukládání běží. */
  setSaving: (status: TaskStatus) => void;
};

const TaskStatusContext = createContext<TaskStatusContextValue | null>(null);

// Řádek tabulky úkolů podbarvený podle statusu. Barva (i odznak a výběr v
// TaskStatusForm) se změní hned po výběru statusu, ještě před uložením; když
// uložení selže, vrátí se k hodnotě ze serveru.
export function TaskStatusRow({
  status,
  className,
  children,
  ...props
}: ComponentProps<"tr"> & { status: TaskStatus }) {
  const [saving, setSaving] = useOptimistic(status);
  const [picked, setPicked] = useState<TaskStatus | null>(null);
  const shown = picked ?? saving;

  return (
    <TaskStatusContext value={{ status: shown, picked, setPicked, setSaving }}>
      <tr {...props} className={cn(taskStatusRowClass(shown), className)}>
        {children}
      </tr>
    </TaskStatusContext>
  );
}

// Změna statusu v řádku (uvnitř TaskStatusRow): výběr se uloží sám po krátké
// prodlevě nebo při opuštění formuláře; komentář a tlačítko fungují jako dřív.
export function TaskStatusForm({
  taskId,
  title,
}: {
  taskId: string;
  title: string;
}) {
  const context = useContext(TaskStatusContext);
  if (!context) {
    throw new Error("TaskStatusForm patří dovnitř TaskStatusRow.");
  }
  const { status, picked, setPicked, setSaving } = context;
  const formRef = useRef<HTMLFormElement>(null);
  const timer = useRef<number | undefined>(undefined);
  const [failed, setFailed] = useState(false);
  const [isSaving, startSaving] = useTransition();

  function save() {
    window.clearTimeout(timer.current);
    const form = formRef.current;
    if (!form) {
      return;
    }
    const formData = new FormData(form);
    const next = formData.get("status") as TaskStatus;
    const note = form.elements.namedItem("note") as HTMLInputElement;
    const sentNote = note.value;
    setPicked(null);
    setFailed(false);
    startSaving(async () => {
      setSaving(next);
      try {
        await updateTaskStatus(formData);
        if (note.value === sentNote) {
          note.value = "";
        }
      } catch (error) {
        // Přesměrování (např. vypršelé přihlášení) vyřizuje Next.
        unstable_rethrow(error);
        setFailed(true);
      }
    });
  }

  return (
    <>
      <form
        ref={formRef}
        // Bez JavaScriptu (před hydratací) se odešle rovnou serverová akce.
        action={updateTaskStatus}
        onSubmit={(event) => {
          event.preventDefault();
          save();
        }}
        onBlur={(event) => {
          if (picked === null) {
            return;
          }
          if (event.currentTarget.contains(event.relatedTarget)) {
            // Uživatel pokračuje ke komentáři: počkat na odeslání formuláře,
            // aby se status uložil i s komentářem.
            window.clearTimeout(timer.current);
          } else {
            save();
          }
        }}
        className="grid min-w-0 gap-2"
      >
        <input type="hidden" name="taskId" value={taskId} />
        <div className="grid min-w-0 gap-2 xl:grid-cols-[minmax(0,1fr)_auto]">
          <SelectInput
            name="status"
            value={status}
            onChange={(event) => {
              setPicked(event.currentTarget.value as TaskStatus);
              window.clearTimeout(timer.current);
              timer.current = window.setTimeout(save, AUTOSAVE_DELAY_MS);
            }}
            aria-label={`Status úkolu ${title}`}
            className="min-w-0"
          >
            {options.taskStatuses.map((taskStatus) => (
              <option key={taskStatus} value={taskStatus}>
                {taskStatusLabels[taskStatus]}
              </option>
            ))}
          </SelectInput>
          <Button
            type="submit"
            variant="secondary"
            className="h-10 px-3"
            pending={isSaving}
          >
            <Save className="h-4 w-4" aria-hidden="true" />
            <span className="sr-only">Uložit status</span>
          </Button>
        </div>
        <TextInput
          name="note"
          placeholder="Komentář ke změně statusu"
          aria-label={`Komentář ke změně statusu úkolu ${title}`}
          className="min-w-0"
        />
      </form>
      {failed ? (
        <p role="alert" className="mt-2 text-xs text-red-800">
          Status se nepodařilo uložit. Zkuste to prosím znovu.
        </p>
      ) : null}
      <Badge tone={taskStatusTone(status)} className="mt-2">
        {taskStatusLabels[status]}
      </Badge>
    </>
  );
}
