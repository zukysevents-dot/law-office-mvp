// Opakování úkolu: čistá datumová logika (unit testy). Termíny jsou data bez
// času na UTC půlnoci, stejně jako Task.deadline. Další výskyt zakládá akce
// při dokončení úkolu (src/app/actions/tasks.ts).

import type { TaskRecurrenceUnit } from "@/generated/prisma/enums";
import {
  addToIsoDate,
  deadlineIso,
  formatTaskDeadline,
  parseIsoDate,
} from "@/lib/tasks/deadline-history";

export const MAX_RECURRENCE_INTERVAL = 365;

/** Celé číslo 1–365; prázdná nebo neplatná hodnota → 1. */
export function clampRecurrenceInterval(value: number | null | undefined): number {
  const interval = Math.trunc(value ?? 1);
  return Number.isFinite(interval)
    ? Math.min(Math.max(interval, 1), MAX_RECURRENCE_INTERVAL)
    : 1;
}

/**
 * Nejbližší termín `base + k × interval` (k ≥ 1), který není v minulosti —
 * zmeškaná období se přeskočí, termín připadající na dnešek platí.
 * Neplatný vstup → "".
 */
export function nextOccurrenceIso(
  baseIso: string,
  unit: TaskRecurrenceUnit,
  interval: number,
  todayIso: string,
): string {
  if (!parseIsoDate(baseIso) || !parseIsoDate(todayIso)) {
    return "";
  }
  const count = clampRecurrenceInterval(interval);
  const days = unit === "DAY" ? count : unit === "WEEK" ? count * 7 : 0;
  const months = unit === "MONTH" ? count : unit === "YEAR" ? count * 12 : 0;
  // Každý krok se počítá od původního termínu, aby se zarovnání na konec
  // měsíce nenasčítalo (31. 1. → 28. 2. → 31. 3.).
  for (let step = 1; ; step += 1) {
    const candidate = addToIsoDate(baseIso, {
      days: days * step,
      months: months * step,
    });
    // Rok nad 9999 (termín 9999-…) už není `YYYY-MM-DD`: porovnání řetězců by
    // nikdy neskončilo, série tím končí.
    if (candidate.startsWith("+")) {
      return "";
    }
    if (candidate >= todayIso) {
      return candidate;
    }
  }
}

/**
 * Termín a začátek dalšího výskytu, nebo null, když série skončila (další
 * termín by byl až po `endDate`). Úkol bez termínu se počítá ode dneška;
 * začátek se posune o stejný počet dní jako termín.
 */
export function planNextOccurrence({
  deadline,
  startDate,
  unit,
  interval,
  endDate,
  todayIso,
}: {
  deadline: Date | null;
  startDate: Date | null;
  unit: TaskRecurrenceUnit;
  interval: number;
  endDate: Date | null;
  /** Dnešek v Praze (`YYYY-MM-DD`). */
  todayIso: string;
}): { deadline: Date; startDate: Date } | null {
  const today = parseIsoDate(todayIso);
  const base = deadline ?? today;
  if (!today || !base) {
    return null;
  }
  // shortcut: po zarovnání (31. → 28.) zůstávají další výskyty na 28.; až to
  // bude vadit, uložit u úkolu původní den v měsíci.
  const nextIso = nextOccurrenceIso(deadlineIso(base), unit, interval, todayIso);
  const next = parseIsoDate(nextIso);
  if (!next || (endDate && nextIso > deadlineIso(endDate))) {
    return null;
  }
  return {
    deadline: next,
    startDate:
      deadline && startDate
        ? new Date(startDate.getTime() + next.getTime() - deadline.getTime())
        : today,
  };
}

const unitForms: Record<TaskRecurrenceUnit, [one: string, few: string, many: string]> = {
  DAY: ["Každý den", "dny", "dní"],
  WEEK: ["Každý týden", "týdny", "týdnů"],
  MONTH: ["Každý měsíc", "měsíce", "měsíců"],
  YEAR: ["Každý rok", "roky", "let"],
};

/** „Každý týden“, „Každé 2 měsíce do 31. 12. 2027“; bez opakování → null. */
export function describeRecurrence(
  unit: TaskRecurrenceUnit | null | undefined,
  interval: number,
  endDate: Date | null | undefined,
): string | null {
  if (!unit) {
    return null;
  }
  const count = clampRecurrenceInterval(interval);
  const [one, few, many] = unitForms[unit];
  const text =
    count === 1 ? one : count < 5 ? `Každé ${count} ${few}` : `Každých ${count} ${many}`;
  return endDate ? `${text} do ${formatTaskDeadline(endDate)}` : text;
}
