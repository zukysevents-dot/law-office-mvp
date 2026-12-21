import { countLabel, formatHours, formatMoney } from "@/lib/format";
import type { WorkLogTotals as Totals } from "@/lib/work-logs/totals";

// Souhrn za celý výběr výkazů (seznam výkazů, detail projektu a případu).
// Odstavec, ne řádek tabulky — e2e počítají řádky tabulek podle role.
export function WorkLogTotals({
  totals,
  shownCount,
  label = "Celkem ve výběru",
}: {
  totals: Totals;
  /** Počet zobrazených řádků; je-li menší než celkový, přidá se upozornění. */
  shownCount?: number;
  label?: string;
}) {
  if (totals.count === 0) {
    return null;
  }
  return (
    <p className="mb-3 text-sm text-[#566673]" data-work-log-totals>
      {label}:{" "}
      <strong className="font-semibold text-[#0e1822]">
        {countLabel(totals.count, ["výkaz", "výkazy", "výkazů"])}
      </strong>
      {" · "}
      <strong className="font-semibold text-[#0e1822]">
        {formatHours(totals.hours)} h
      </strong>{" "}
      (z toho fakturovatelné {formatHours(totals.billableHours)} h)
      {totals.amountCzk !== null ? (
        <>
          {" · částka "}
          <strong className="font-semibold text-[#0e1822]">
            {formatMoney(totals.amountCzk)}
          </strong>
        </>
      ) : null}
      {shownCount !== undefined && shownCount < totals.count
        ? ` · zobrazeno prvních ${shownCount} z ${totals.count}`
        : null}
    </p>
  );
}
