import { Field, SelectInput, TextInput } from "@/components/form-field";
import { options, taskRecurrenceUnitLabels } from "@/lib/labels";
import { MAX_RECURRENCE_INTERVAL } from "@/lib/tasks/recurrence";

// Pravidlo opakování úkolu ve formulářích „Nový úkol“ a „Upravit úkol“.
// Názvy polí čte readRecurrence v src/app/actions/tasks.ts.
export function TaskRecurrenceFields({
  defaultUnit = "",
  defaultInterval = 1,
  defaultEndDate = "",
}: {
  defaultUnit?: string;
  defaultInterval?: number;
  defaultEndDate?: string;
}) {
  return (
    <div className="grid gap-4 md:grid-cols-3">
      <Field label="Opakování">
        <SelectInput name="recurrenceUnit" defaultValue={defaultUnit}>
          <option value="">Neopakovat</option>
          {options.taskRecurrenceUnits.map((unit) => (
            <option key={unit} value={unit}>
              {taskRecurrenceUnitLabels[unit]}
            </option>
          ))}
        </SelectInput>
      </Field>
      <Field label="Interval opakování">
        <TextInput
          name="recurrenceInterval"
          type="number"
          min={1}
          max={MAX_RECURRENCE_INTERVAL}
          step={1}
          defaultValue={defaultInterval}
          title="1 = každý den / týden / měsíc / rok, 2 = každý druhý…"
        />
      </Field>
      <Field label="Opakovat do">
        <TextInput
          name="recurrenceEndDate"
          type="date"
          defaultValue={defaultEndDate}
        />
      </Field>
      <p className="text-xs text-stone-500 md:col-span-3">
        Po dokončení opakovaného úkolu se sám založí další, s termínem
        posunutým o zvolený interval (u úkolu bez termínu ode dne dokončení).
      </p>
    </div>
  );
}
