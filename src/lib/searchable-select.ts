import { normalizeForSearch } from "@/lib/microsoft/drive-index";

export type SelectOption = {
  value: string;
  label: string;
  /** Nadpis skupiny; volby téže skupiny musí jít v seznamu za sebou. */
  group?: string;
};

/**
 * Volby, jejichž popisek obsahuje hledaný text kdekoli (bez ohledu na velikost
 * písmen a diakritiku), v původním pořadí a nejvýš `limit` kusů. `truncated`
 * říká, že shod je víc, než se vrátilo.
 */
export function filterSelectOptions<T extends SelectOption>(
  options: T[],
  query: string,
  limit: number,
): { options: T[]; truncated: boolean } {
  const needle = normalizeForSearch(query.trim());
  const matches = needle
    ? options.filter((option) =>
        normalizeForSearch(option.label).includes(needle),
      )
    : options;
  return {
    options: matches.slice(0, limit),
    truncated: matches.length > limit,
  };
}
