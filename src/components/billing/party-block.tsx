// One party of a printed document (invoice supplier / customer, provider and
// client on the client work report). Empty lines are skipped.
export function PartyBlock({
  title,
  lines,
}: {
  title: string;
  lines: Array<string | null | undefined>;
}) {
  return (
    <div>
      <p className="text-xs font-semibold uppercase tracking-wide text-stone-500">
        {title}
      </p>
      <div className="mt-1 space-y-0.5 text-sm text-stone-800">
        {lines.filter(Boolean).map((line, index) => (
          <p key={index} className="whitespace-pre-line">
            {line}
          </p>
        ))}
      </div>
    </div>
  );
}
