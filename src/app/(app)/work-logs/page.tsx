import { WorkLogsListPage } from "@/components/work-logs/work-logs-list-page";

export const dynamic = "force-dynamic";

type WorkLogsProps = {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

// Výkazy práce: všechny výkazy, které uživatel smí vidět. Obsah je sdílený se
// stránkou Moje výkazy (/work-logs/my).
export default async function WorkLogsPage({ searchParams }: WorkLogsProps) {
  return (
    <WorkLogsListPage
      basePath="/work-logs"
      ownOnly={false}
      params={await searchParams}
    />
  );
}
