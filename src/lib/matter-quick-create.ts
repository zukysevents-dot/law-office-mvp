// Rychlé založení projektu / případu ve výběru spisu (CascadingMatterSelect):
// nově založený záznam drží komponenta lokálně, dokud ho nepřinesou obnovené
// props ze serveru. Seznam z props má přednost — lokální položka se přidá jen
// tehdy, když v něm ještě není (žádné duplicitní <option>).
export function withLocallyAdded<T extends { id: string }>(
  fromProps: T[],
  added: T[],
): T[] {
  if (added.length === 0) {
    return fromProps;
  }
  const known = new Set(fromProps.map((item) => item.id));
  const missing = added.filter((item) => !known.has(item.id));
  // Stejná reference, když není co přidat — memoizace nad seznamem vydrží.
  return missing.length > 0 ? [...fromProps, ...missing] : fromProps;
}
