import Link from "next/link";

import type { Prisma } from "@/generated/prisma/client";
import { formatDate, formatDateTime, formatDateUtc } from "@/lib/format";

/** Prisma select of the fields shown in „Detail lhůty". */
export const deadlineDetailsSelect = {
  originEvent: true,
  originDate: true,
  computedRule: true,
  note: true,
  sourceDataMessageId: true,
  createdAt: true,
  createdBy: { select: { name: true } },
} satisfies Prisma.DeadlineSelect;

export type DeadlineDetailsRow = {
  originEvent: string | null;
  originDate: Date | null;
  computedRule: string | null;
  note: string | null;
  sourceDataMessageId: string | null;
  createdAt: Date;
  createdBy: { name: string } | null;
};

// Rozbalitelný „Detail lhůty" pod názvem: co se zadalo při založení (událost a
// datum počátku, pravidlo výpočtu, poznámka) a kdo a kdy lhůtu založil.
export function DeadlineDetails({ deadline }: { deadline: DeadlineDetailsRow }) {
  return (
    <details
      className="mt-1 text-xs font-normal text-[#566673]"
      data-testid="deadline-details"
    >
      <summary className="cursor-pointer select-none font-medium">Detail lhůty</summary>
      <dl className="mt-1 grid max-w-sm gap-1.5 whitespace-normal border-l-2 border-[#dce4e8] pl-3">
        <div>
          <dt className="font-medium text-[#0e1822]">Událost počátku</dt>
          <dd className="break-words">{deadline.originEvent ?? "—"}</dd>
        </div>
        <div>
          <dt className="font-medium text-[#0e1822]">Datum počátku</dt>
          <dd>
            {/* Z datové zprávy je to skutečný čas doručení — stejný formát jako na detailu datové zprávy; ručně zadané datum je kalendářní den v UTC. */}
            {deadline.sourceDataMessageId
              ? formatDate(deadline.originDate)
              : formatDateUtc(deadline.originDate)}
          </dd>
        </div>
        <div>
          <dt className="font-medium text-[#0e1822]">Pravidlo výpočtu</dt>
          <dd className="break-words">{deadline.computedRule ?? "—"}</dd>
        </div>
        <div>
          <dt className="font-medium text-[#0e1822]">Poznámka</dt>
          <dd className="whitespace-pre-line break-words">{deadline.note ?? "—"}</dd>
        </div>
        {deadline.sourceDataMessageId ? (
          <div>
            <dt className="font-medium text-[#0e1822]">Vznikla z datové zprávy</dt>
            <dd>
              <Link
                href={`/data-boxes/${deadline.sourceDataMessageId}`}
                className="text-[#0e1822] underline underline-offset-2"
              >
                Otevřít datovou zprávu
              </Link>
            </dd>
          </div>
        ) : null}
        <div>
          <dt className="font-medium text-[#0e1822]">Založil(a)</dt>
          <dd>
            {deadline.createdBy?.name ?? "—"} · {formatDateTime(deadline.createdAt)}
          </dd>
        </div>
      </dl>
    </details>
  );
}
