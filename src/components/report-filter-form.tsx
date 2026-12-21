import { Field, SelectInput, TextInput } from "@/components/form-field";
import { Button } from "@/components/ui/button";
import { SearchableField } from "@/components/ui/searchable-select";
import { legalAreaOptions } from "@/lib/labels";
import type { ReportFilterOptions } from "@/lib/reporting/options";
import type { ReportFilters } from "@/lib/reporting/filters";

// Shared GET filter form for every report view. Submits to the current page,
// preserving the selection via the report querystring.
export function ReportFilterForm({
  filters,
  options,
}: {
  filters: ReportFilters;
  options: ReportFilterOptions;
}) {
  return (
    <form className="grid gap-4">
      <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
        <SearchableField
          label="Subjekt"
          name="subjectId"
          defaultValue={filters.subjectId}
          emptyLabel="Všechny subjekty"
          options={options.subjects.map((subject) => ({
            value: subject.id,
            label: subject.ico
              ? `${subject.name}, IČO ${subject.ico}`
              : subject.name,
          }))}
        />
        <SearchableField
          label="Projekt"
          name="projectId"
          defaultValue={filters.projectId}
          emptyLabel="Všechny projekty"
          options={options.projects.map((project) => ({
            value: project.id,
            label: project.name,
          }))}
        />
        <SearchableField
          label="Případ"
          name="caseId"
          defaultValue={filters.caseId}
          emptyLabel="Všechny případy"
          options={options.cases.map((legalCase) => ({
            value: legalCase.id,
            label: `${legalCase.name} / ${legalCase.project.name}`,
          }))}
        />
        <Field label="Pracovník">
          <SelectInput name="userId" defaultValue={filters.userId}>
            <option value="">Všichni pracovníci</option>
            {options.users.map((user) => (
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
          <TextInput name="dateFrom" type="date" defaultValue={filters.dateFrom} />
        </Field>
        <Field label="Datum do">
          <TextInput name="dateTo" type="date" defaultValue={filters.dateTo} />
        </Field>
      </div>
      <div>
        <Button type="submit" variant="secondary">
          Filtrovat
        </Button>
      </div>
    </form>
  );
}
