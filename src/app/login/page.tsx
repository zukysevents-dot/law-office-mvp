import Link from "next/link";
import { redirect } from "next/navigation";

import { loginAction } from "@/app/actions/auth";
import { AuthShell } from "@/components/auth-shell";
import { Field, TextInput } from "@/components/form-field";
import { Button } from "@/components/ui/button";
import { getOptionalAuthUser } from "@/lib/auth";
import { safeInternalRedirectPath } from "@/lib/form";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "Přihlášení",
};

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const error = typeof params.error === "string" ? params.error : undefined;
  const from = typeof params.from === "string" ? params.from : "/dashboard";
  const passwordSet = params.passwordSet === "1";

  // Already signed in (bookmark on /login): go straight into the app. Checked
  // against the DB here, not in the proxy — see src/proxy.ts. Not after a
  // password setup: that link may be opened in a browser where a DIFFERENT
  // account is signed in, and the new user must get the form — and, after a
  // mistyped password there (?error), the error rather than that other
  // account's session. A DB outage must not take the login form down with it.
  if (
    !passwordSet &&
    !error &&
    (await getOptionalAuthUser().catch(() => null))
  ) {
    redirect(safeInternalRedirectPath(params.from, "/dashboard"));
  }

  return (
    <AuthShell>
      <h1 className="text-center text-xl font-semibold text-[var(--iv-ink)]">
        Přihlášení
      </h1>
      <p className="mb-6 mt-1 text-center text-sm text-[var(--iv-muted)]">
        Pracovní prostředí pro vaši advokátní kancelář
      </p>

      {passwordSet && !error ? (
        <p
          role="status"
          className="mb-4 rounded-md bg-emerald-50 px-3 py-2 text-sm text-emerald-900"
        >
          Heslo je nastavené. Přihlaste se novým heslem.
        </p>
      ) : null}

      {error ? (
        <p
          role="alert"
          className="mb-4 rounded-md bg-red-50 px-3 py-2 text-sm text-red-800"
        >
          {error === "rate"
            ? "Příliš mnoho neúspěšných pokusů. Zkuste to prosím za 15 minut."
            : "Nesprávný e-mail nebo heslo."}
        </p>
      ) : null}

      <form action={loginAction} className="grid gap-4">
        <input type="hidden" name="from" value={from} />
        <Field label="E-mail">
          <TextInput
            name="email"
            type="email"
            autoComplete="username"
            required
          />
        </Field>
        <Field label="Heslo">
          <TextInput
            name="password"
            type="password"
            autoComplete="current-password"
            required
          />
        </Field>
        <Button type="submit" className="mt-2 w-full" pendingLabel="Přihlašuji…">
          Přihlásit se
        </Button>
      </form>

      {/* Bez tohoto odkazu byl /login slepá ulička: nový uživatel se odsud
          nedostal na registraci ani zpět na úvodní stránku. */}
      <p className="mt-6 text-center text-sm text-[var(--iv-muted)]">
        Nemáte účet?{" "}
        <Link
          href="/register"
          className="font-medium text-[var(--iv-teal-ink)] hover:underline"
        >
          Zaregistrujte se
        </Link>
      </p>
      <p className="mt-2 text-center text-sm">
        <Link
          href="/"
          className="text-[var(--iv-muted)] underline-offset-2 hover:underline"
        >
          Zpět na úvodní stránku
        </Link>
      </p>
    </AuthShell>
  );
}
