import { WorkLogsListPage } from "@/components/work-logs/work-logs-list-page";

export const dynamic = "force-dynamic";

type MyWorkLogsProps = {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

// Moje výkazy: stejný seznam jako Výkazy práce, jen výkazy přihlášeného
// uživatele (bez filtru „Pracovník“).
export default async function MyWorkLogsPage({ searchParams }: MyWorkLogsProps) {
  return (
    <WorkLogsListPage
      basePath="/work-logs/my"
      ownOnly
      params={await searchParams}
    />
  );
}
