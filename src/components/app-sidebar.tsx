"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  AlarmClock,
  BarChart3,
  Briefcase,
  BriefcaseBusiness,
  Building2,
  CalendarClock,
  CalendarDays,
  CalendarOff,
  CalendarRange,
  ClipboardList,
  Clock3,
  Archive,
  FileSpreadsheet,
  FileText,
  FolderOpen,
  Gauge,
  Inbox,
  KeyRound,
  Users,
  LayoutDashboard,
  LibraryBig,
  ListChecks,
  ListTodo,
  LogOut,
  Megaphone,
  Menu,
  MessageSquareText,
  Radar,
  Receipt,
  ScrollText,
  Search,
  Settings,
  ShieldAlert,
  ShieldCheck,
  UsersRound,
} from "lucide-react";

import { logoutAction } from "@/app/actions/auth";
import { OPEN_SEARCH_EVENT } from "@/components/command-palette";
import {
  IuriverseLogo,
  OrbitMark,
} from "@/components/landing/iuriverse-logo";
import { Dialog } from "@/components/ui/dialog";
import { SubmitButton } from "@/components/ui/submit-button";
import type { ModulePermissionKey } from "@/lib/permission-catalog";
import { cn } from "@/lib/utils";

// Function-level gates for nav items whose page needs more than the module
// (e.g. invoices need "Spravuje fakturaci"). UX only — pages/actions enforce.
export type NavFunctionGate =
  | "manageInvoices"
  | "manageOrganization"
  | "managePermissions"
  | "manageHr"
  | "manageAssignments";

type NavItem = {
  href: string;
  label: string;
  icon: typeof LayoutDashboard;
  // Module permission (matrix row "Moduly a sekce"). The server passes the
  // modules the user may open (permission ∧ office entitlement); items without
  // `permission` are always visible (dashboard, settings).
  permission?: ModulePermissionKey;
  requires?: NavFunctionGate;
};

// Grouped navigation. Sections give the (now 20+) items a hierarchy instead of
// one flat scroll. A section whose items are all hidden (module not accessible)
// is dropped entirely, so the rail never shows an empty header.
type NavSection = {
  title: string;
  items: NavItem[];
};

const navSections: NavSection[] = [
  {
    title: "Přehled",
    items: [
      { href: "/dashboard", label: "Dashboard", icon: LayoutDashboard },
      {
        href: "/documents",
        label: "Spisovna",
        icon: FolderOpen,
        permission: "module.documents",
      },
    ],
  },
  {
    title: "Spisy",
    items: [
      { href: "/subjects", label: "Subjekty", icon: Building2, permission: "module.subjects" },
      {
        href: "/conflict-check",
        label: "Conflict check",
        icon: ShieldCheck,
        permission: "module.conflictCheck",
      },
      { href: "/registry", label: "Hlídání rejstříků", icon: Radar, permission: "module.registry" },
      { href: "/aml", label: "AML / KYC", icon: ShieldAlert, permission: "module.aml" },
      {
        href: "/projects",
        label: "Projekty",
        icon: BriefcaseBusiness,
        permission: "module.projects",
      },
      { href: "/cases", label: "Případy", icon: FileText, permission: "module.cases" },
      {
        href: "/data-boxes",
        label: "Datové schránky",
        icon: Inbox,
        permission: "module.dataBoxes",
      },
    ],
  },
  {
    title: "Práce",
    items: [
      { href: "/tasks", label: "Úkoly", icon: ListTodo, permission: "module.tasks" },
      { href: "/tasks/my", label: "Moje úkoly", icon: ListChecks, permission: "module.tasks" },
      { href: "/tasks/archive", label: "Archiv úkolů", icon: Archive, permission: "module.tasks" },
      { href: "/work-logs", label: "Výkazy práce", icon: Clock3, permission: "module.workLogs" },
      { href: "/work-logs/my", label: "Moje výkazy", icon: ClipboardList, permission: "module.workLogs" },
      {
        href: "/feedback",
        label: "Zpětná vazba",
        icon: MessageSquareText,
        permission: "module.workLogs",
      },
      {
        href: "/billing",
        label: "Fakturace",
        icon: Receipt,
        permission: "module.billing",
        requires: "manageInvoices",
      },
      { href: "/reports", label: "Reporty", icon: BarChart3, permission: "module.reports" },
      { href: "/performance", label: "Výkonnost", icon: Gauge, permission: "module.performance" },
      { href: "/references", label: "Reference", icon: LibraryBig, permission: "module.references" },
    ],
  },
  {
    title: "Lhůty & dokumenty",
    items: [
      { href: "/deadlines", label: "Lhůtník", icon: AlarmClock, permission: "module.deadlines" },
      { href: "/calendar", label: "Kalendář", icon: CalendarDays, permission: "module.calendar" },
      {
        href: "/documents/sharepoint",
        label: "SharePoint",
        icon: FolderOpen,
        permission: "module.documents",
      },
    ],
  },
  {
    title: "HR",
    items: [
      { href: "/hr/news", label: "Aktuality", icon: Megaphone, permission: "module.hr" },
      { href: "/hr/employees", label: "Zaměstnanci", icon: Users, permission: "module.hr" },
      { href: "/hr/attendance", label: "Docházka", icon: CalendarClock, permission: "module.hr" },
      { href: "/hr/planning", label: "Plánování", icon: CalendarRange, permission: "module.hr" },
      { href: "/hr/absences", label: "Absence", icon: CalendarOff, permission: "module.hr" },
      {
        href: "/hr/exports",
        label: "Mzdový export",
        icon: FileSpreadsheet,
        permission: "module.hr",
        requires: "manageHr",
      },
    ],
  },
  {
    title: "Správa",
    items: [
      { href: "/audit-log", label: "Audit log", icon: ScrollText, permission: "module.auditLog" },
      {
        href: "/settings/organization",
        label: "Kancelář",
        icon: Briefcase,
        requires: "manageOrganization",
      },
      {
        href: "/settings/assignments",
        label: "Týmy a řešitelé",
        icon: UsersRound,
        requires: "manageAssignments",
      },
      {
        href: "/settings/permissions",
        label: "Oprávnění",
        icon: KeyRound,
        requires: "managePermissions",
      },
      { href: "/settings", label: "Nastavení", icon: Settings },
    ],
  },
];

function getActiveHref(pathname: string, items: NavItem[]) {
  const match = items
    .filter((item) => {
      if (item.href === "/dashboard") {
        return pathname === "/dashboard";
      }

      return pathname === item.href || pathname.startsWith(`${item.href}/`);
    })
    .sort((a, b) => b.href.length - a.href.length)[0];

  return match?.href ?? "/dashboard";
}

export function AppSidebar({
  allowedModules,
  functions,
  userName,
  userRole,
}: {
  // Module permission keys the user may open (permission ∧ entitlement).
  allowedModules?: string[];
  functions?: Partial<Record<NavFunctionGate, boolean>>;
  userName?: string;
  userRole?: string;
}) {
  const pathname = usePathname();
  const [open, setOpen] = useState(false);

  // The drawer is a phone/tablet affordance: growing past the lg breakpoint
  // (rotate, resize) closes it. Esc, ×, click outside, focus trap, focus
  // return and scroll lock come from the shared Dialog primitive.
  useEffect(() => {
    if (!open) {
      return;
    }
    function onResize() {
      if (window.innerWidth >= 1024) {
        setOpen(false);
      }
    }
    window.addEventListener("resize", onResize, { passive: true });
    return () => window.removeEventListener("resize", onResize);
  }, [open]);
  // Missing props → empty lists → gated items hidden (fail-closed UX). The
  // authoritative checks are canAccessModule / assert* on pages and actions.
  const allowed = allowedModules ?? [];
  const visibleSections = navSections
    .map((section) => ({
      ...section,
      items: section.items.filter((item) => {
        if (item.permission && !allowed.includes(item.permission)) return false;
        if (item.requires && !functions?.[item.requires]) return false;
        return true;
      }),
    }))
    .filter((section) => section.items.length > 0);
  const activeHref = getActiveHref(
    pathname,
    visibleSections.flatMap((section) => section.items),
  );

  const accountFooter = (
    <div className="mt-auto border-t border-white/10 pt-3">
      <div className="hidden min-w-0 px-3 pb-2 xl:block">
        <p className="truncate text-sm font-medium text-white">{userName}</p>
        <p className="truncate text-xs text-[#aebecb]">{userRole}</p>
      </div>
      <form action={logoutAction}>
        <SubmitButton
          title="Odhlásit se"
          className="flex h-11 w-full min-w-0 items-center gap-3 rounded-md px-3 text-sm font-medium text-[#dbe7ec] transition hover:bg-[#17A2A2]/15 hover:text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#17A2A2] lg:h-10 lg:w-11 lg:justify-center lg:px-0 xl:w-auto xl:justify-start xl:px-3"
        >
          <LogOut className="h-5 w-5 shrink-0 lg:h-4 lg:w-4" aria-hidden="true" />
          <span className="min-w-0 truncate lg:sr-only xl:not-sr-only">
            Odhlásit se
          </span>
        </SubmitButton>
      </form>
    </div>
  );

  const railItemClass =
    "flex h-11 max-w-full min-w-0 items-center gap-3 rounded-md px-3 text-sm font-medium transition focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#17A2A2] lg:h-10 lg:w-11 lg:justify-center lg:px-0 xl:w-auto xl:justify-start xl:px-3";
  const railIdleClass = "text-[#dbe7ec] hover:bg-[#17A2A2]/15 hover:text-white";

  const renderLink = (item: NavItem) => {
    const Icon = item.icon;
    const active = item.href === activeHref;

    return (
      <Link
        key={item.href}
        href={item.href}
        title={item.label}
        aria-current={active ? "page" : undefined}
        onClick={() => setOpen(false)}
        className={cn(
          railItemClass,
          active ? "bg-[#17A2A2] text-[#0e1822]" : railIdleClass,
        )}
      >
        <Icon className="h-5 w-5 shrink-0 lg:h-4 lg:w-4" aria-hidden="true" />
        <span className="min-w-0 truncate lg:sr-only xl:not-sr-only">
          {item.label}
        </span>
      </Link>
    );
  };

  // ⌘K alone made global search invisible — and unusable on a touch device,
  // where there is no keyboard shortcut at all. This is the visible entry point;
  // the palette itself listens for the event.
  function openSearch() {
    setOpen(false);
    window.dispatchEvent(new Event(OPEN_SEARCH_EVENT));
  }

  const searchTrigger = (
    <div className="flex w-full flex-col items-stretch border-b border-white/10 pb-2 lg:items-center xl:items-stretch">
      {/* Přístupné jméno je záměrně konkrétnější než viditelný text: „Hledat"
          nese i odesílací tlačítko filtru na většině seznamů, takže by samotné
          „Hledat" bylo pro čtečku i pro testy nejednoznačné. */}
      <button
        type="button"
        onClick={openSearch}
        aria-label="Hledat v celé aplikaci"
        title="Hledat v celé aplikaci (⌘K)"
        className={cn(railItemClass, railIdleClass)}
      >
        <Search className="h-5 w-5 shrink-0 lg:h-4 lg:w-4" aria-hidden="true" />
        <span className="min-w-0 truncate lg:sr-only xl:not-sr-only">
          Hledat
        </span>
        <kbd
          aria-hidden="true"
          className="ml-auto hidden rounded border border-white/20 px-1.5 py-0.5 text-[10px] font-medium text-[#aebecb] xl:inline"
        >
          ⌘K
        </kbd>
      </button>
    </div>
  );

  // One render reused by the mobile drawer and the desktop rail. Section headers
  // show at full width (mobile + xl); on the collapsed lg rail they're hidden
  // and the top border alone separates the icon groups.
  const navContent = visibleSections.map((section, index) => (
    <div
      key={section.title}
      className={cn(
        "flex w-full flex-col gap-1 items-stretch lg:items-center xl:items-stretch",
        index > 0 && "mt-1 border-t border-white/10 pt-2",
      )}
    >
      <p className="px-3 pb-1 text-[11px] font-semibold uppercase tracking-wider text-[#aebecb] lg:hidden xl:block">
        {section.title}
      </p>
      {section.items.map(renderLink)}
    </div>
  ));

  return (
    <aside className="w-full max-w-full shrink-0 overflow-x-hidden bg-[var(--iv-deep)] text-white lg:min-h-screen lg:w-20 lg:self-stretch lg:overflow-visible xl:w-72">
      {/* Mobile top bar (fixed) — hidden from lg up where the rail takes over. */}
      <div className="fixed inset-x-0 top-0 z-40 flex h-16 items-center justify-between gap-3 border-b border-white/10 bg-[var(--iv-deep)] px-4 lg:hidden">
        <Link
          href="/dashboard"
          className="flex min-w-0 items-center overflow-hidden rounded-md focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--iv-teal-bright)]"
          aria-label="IURIVERSE"
        >
          <IuriverseLogo
            tone="light"
            className="gap-2"
            markClassName="h-8 w-8"
          />
        </Link>
        <div className="flex items-center gap-1">
        <button
          type="button"
          onClick={openSearch}
          aria-label="Hledat v celé aplikaci"
          className="inline-flex h-11 w-11 items-center justify-center rounded-md text-[#dbe7ec] transition hover:bg-[#17A2A2]/15 hover:text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#17A2A2]"
        >
          <Search className="h-6 w-6" aria-hidden="true" />
        </button>
        <button
          type="button"
          onClick={() => setOpen(true)}
          aria-expanded={open}
          aria-controls="mobile-nav"
          aria-haspopup="dialog"
          aria-label="Otevřít menu"
          className="inline-flex h-11 w-11 items-center justify-center rounded-md text-[#dbe7ec] transition hover:bg-[#17A2A2]/15 hover:text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#17A2A2]"
        >
          <Menu className="h-6 w-6" aria-hidden="true" />
        </button>
        </div>
      </div>
      {/* Spacer so page content clears the fixed mobile bar. */}
      <div className="h-16 lg:hidden" aria-hidden="true" />
      {/* Mobile drawer — a full-screen modal Dialog with its own header (logo +
          × at the toggle's position). While open the page behind, including
          the top bar, is inert: a stray tap can't activate anything there. */}
      <Dialog
        open={open}
        onOpenChange={setOpen}
        title="Menu"
        size="full"
        closeLabel="Zavřít menu"
        panelId="mobile-nav"
        tone="dark"
        className="lg:hidden"
        header={
          <Link
            href="/dashboard"
            onClick={() => setOpen(false)}
            className="flex h-12 min-w-0 items-center overflow-hidden rounded-md focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--iv-teal-bright)]"
            aria-label="IURIVERSE"
          >
            <IuriverseLogo tone="light" className="gap-2" markClassName="h-8 w-8" />
          </Link>
        }
      >
        <nav
          aria-label="Hlavní navigace"
          className="flex min-h-full flex-col gap-1 border-t border-white/10 p-3"
        >
          {searchTrigger}
          {navContent}
          {accountFooter}
        </nav>
      </Dialog>

      {/* Desktop rail — unchanged from lg up. */}
      <div className="hidden lg:fixed lg:top-0 lg:flex lg:h-screen lg:w-20 lg:flex-col xl:w-72">
        <div className="flex h-20 min-w-0 items-center border-b border-white/10 px-4 xl:px-5">
          <Link
            href="/dashboard"
            className="flex min-w-0 max-w-full items-center overflow-hidden rounded-md focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--iv-teal-bright)]"
            aria-label="IURIVERSE"
          >
            {/* Přepínač viditelnosti musí být na obalu, ne na samotném logu:
                IuriverseLogo si nese vlastní `inline-flex`, které v Tailwindu
                přebilo `hidden` — na 1024–1279 px se pak v úzké liště zobrazil
                oříznutý wordmark a značka se smrskla na nulovou šířku. */}
            <span className="hidden xl:inline-flex">
              <IuriverseLogo tone="light" markClassName="h-8 w-8" />
            </span>
            <OrbitMark className="h-11 w-11 shrink-0 xl:hidden" />
          </Link>
        </div>
        <nav
          aria-label="Hlavní navigace"
          className="flex min-w-0 flex-1 flex-col flex-nowrap items-center gap-2 overflow-x-hidden overflow-y-auto p-3 xl:items-stretch"
        >
          {searchTrigger}
          {navContent}
          {accountFooter}
        </nav>
      </div>
    </aside>
  );
}
