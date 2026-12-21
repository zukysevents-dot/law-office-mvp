import { expect, test, type Page } from "@playwright/test";

import {
  e2eName,
  expectNoErrorPage,
  expectOptionCount,
  openCombobox,
  pageAs,
  submitAndAwaitAction,
} from "./support/helpers";

/** Today as YYYY-MM-DD in the office time zone (the dialog's default date). */
function pragueToday() {
  return new Intl.DateTimeFormat("sv-SE", {
    timeZone: "Europe/Prague",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

async function ensureDescriptionColumn(page: Page) {
  if ((await page.getByRole("columnheader", { name: "Popis" }).count()) > 0) {
    return;
  }
  await page
    .getByTestId("column-visibility-panel")
    .getByRole("button", { name: /Sloupce/ })
    .click();
  const dialog = page.getByRole("dialog", { name: "Zobrazené sloupce" });
  await dialog.getByRole("checkbox", { name: "Popis", exact: true }).check();
  await dialog.getByRole("button", { name: "Uložit sloupce" }).click();
  await expect(dialog).toBeHidden();
}

/** Creates a work log through the "Nový výkaz" dialog. */
async function createWorkLog(
  page: Page,
  { description, date, hours }: { description: string; date: string; hours: string },
) {
  await page.goto("/work-logs?new=1");
  const dialog = page.getByRole("dialog", { name: "Nový výkaz práce" });
  await expect(dialog).toBeVisible();
  await dialog.getByLabel("Datum práce").fill(date);
  await dialog.getByLabel("Hodiny").fill(hours);
  await dialog.getByLabel("Popis práce").fill(description);
  await submitAndAwaitAction(
    page,
    dialog.getByRole("button", { name: "Vytvořit výkaz" }),
  );
  await expect(dialog).toBeHidden();
  await ensureDescriptionColumn(page);
  await expect(page.getByRole("row").filter({ hasText: description })).toHaveCount(1);
}

function rowWith(page: Page, text: string) {
  return page.getByRole("row").filter({ hasText: text });
}

test.describe("duplikace výkazu práce", () => {
  test("Duplikovat v řádku předvyplní dialog a uloží kopii s dnešním datem", async ({
    page,
  }) => {
    const description = e2eName("dup");
    await createWorkLog(page, { description, date: "2026-07-15", hours: "1.5" });

    await rowWith(page, description)
      .getByRole("link", { name: "Duplikovat" })
      .click();
    await expect(page).toHaveURL(/[?&]duplicate=/);
    const dialog = page.getByRole("dialog", { name: "Duplikovat výkaz práce" });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByText("Kopie výkazu z 15. 07. 2026.")).toBeVisible();
    await expect(dialog.getByLabel("Hodiny")).toHaveValue("1.5");
    await expect(dialog.getByLabel("Popis práce")).toHaveValue(description);
    await expect(dialog.getByLabel("Datum práce")).toHaveValue(pragueToday());

    const copy = `${description}-kopie`;
    await dialog.getByLabel("Popis práce").fill(copy);
    await submitAndAwaitAction(
      page,
      dialog.getByRole("button", { name: "Vytvořit kopii výkazu" }),
    );
    await expect(dialog).toBeHidden();
    await expectNoErrorPage(page);

    // Bez reloadu: kopie i originál jsou v seznamu, originál beze změny.
    await expect(rowWith(page, copy)).toHaveCount(1);
    const original = page
      .getByRole("row")
      .filter({ hasText: description })
      .filter({ hasNotText: copy });
    await expect(original).toHaveCount(1);
    await expect(original).toContainText("15. 07. 2026");
    await expect(rowWith(page, copy)).toContainText("Čeká na schválení");
  });

  test("zavření dialogu Esc vrátí URL bez parametru duplicate", async ({ page }) => {
    const description = e2eName("dupesc");
    await createWorkLog(page, { description, date: "2026-07-16", hours: "1" });

    await rowWith(page, description)
      .getByRole("link", { name: "Duplikovat" })
      .click();
    const dialog = page.getByRole("dialog", { name: "Duplikovat výkaz práce" });
    await expect(dialog).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(page).not.toHaveURL(/duplicate=/);
    await expect(rowWith(page, description)).toHaveCount(1);
  });

  test("na stránce Upravit výkaz je Duplikovat", async ({ page }) => {
    const description = e2eName("dupedit");
    await createWorkLog(page, { description, date: "2026-07-17", hours: "2" });

    const editHref = await rowWith(page, description)
      .getByRole("link", { name: "Upravit" })
      .getAttribute("href");
    expect(editHref).toMatch(/^\/work-logs\/[^/]+\/edit$/);
    const id = editHref!.split("/")[2];
    await page.goto(editHref!);
    await page.getByRole("link", { name: "Duplikovat" }).click();

    await expect(page).toHaveURL(new RegExp(`/work-logs\\?duplicate=${id}$`));
    const dialog = page.getByRole("dialog", { name: "Duplikovat výkaz práce" });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByLabel("Popis práce")).toHaveValue(description);
    await expect(dialog.getByLabel("Hodiny")).toHaveValue("2");
  });

  test("úprava z vyfiltrovaného seznamu se po uložení vrátí na stejné filtry", async ({
    page,
  }) => {
    const description = e2eName("editfiltr");
    const filtered = "/work-logs?dateFrom=2026-07-18&dateTo=2026-07-18";
    await createWorkLog(page, { description, date: "2026-07-18", hours: "1" });

    await page.goto(filtered);
    await rowWith(page, description).getByRole("link", { name: "Upravit" }).click();
    await expect(page).toHaveURL(/\/work-logs\/[^/]+\/edit\?returnTo=/);
    await expect(page.getByRole("link", { name: "Zpět na výkazy" })).toHaveAttribute(
      "href",
      filtered,
    );
    await page.getByLabel("Popis", { exact: true }).fill(`${description}-upraveno`);
    await submitAndAwaitAction(
      page,
      page.getByRole("button", { name: "Uložit výkaz" }),
    );
    await expect(page).toHaveURL(
      /\/work-logs\?dateFrom=2026-07-18&dateTo=2026-07-18$/,
    );
    await expect(rowWith(page, `${description}-upraveno`)).toHaveCount(1);
  });

  test("koncipient duplikuje vlastní výkaz bez pole Sazba", async ({ browser }) => {
    const page = await pageAs(browser, "trainee");
    const description = e2eName("dupkonc");
    await createWorkLog(page, { description, date: "2026-07-18", hours: "0.5" });

    await rowWith(page, description)
      .getByRole("link", { name: "Duplikovat" })
      .click();
    const dialog = page.getByRole("dialog", { name: "Duplikovat výkaz práce" });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByLabel("Sazba")).toHaveCount(0);
    await expect(dialog.getByLabel("Hodiny")).toHaveValue("0.5");

    const copy = `${description}-kopie`;
    await dialog.getByLabel("Popis práce").fill(copy);
    await submitAndAwaitAction(
      page,
      dialog.getByRole("button", { name: "Vytvořit kopii výkazu" }),
    );
    await expect(dialog).toBeHidden();
    await expect(rowWith(page, copy)).toHaveCount(1);
    await expect(page.getByRole("columnheader", { name: "Sazba" })).toHaveCount(0);
    await page.context().close();
  });

  test("neexistující výkaz k duplikaci otevře nový výkaz s upozorněním", async ({
    page,
  }) => {
    await page.goto("/work-logs?duplicate=neexistujici");
    await expectNoErrorPage(page);
    const dialog = page.getByRole("dialog", { name: "Nový výkaz práce" });
    await expect(dialog).toBeVisible();
    await expect(
      dialog.getByText(
        "Výkaz pro duplikaci nebyl nalezen nebo k němu nemáte přístup.",
      ),
    ).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Vytvořit výkaz" })).toBeVisible();
  });
});

test.describe("rychlé založení projektu a případu z výkazu práce", () => {
  test("Nový projekt a Nový případ v dialogu zachovají rozepsaný výkaz a vyberou se", async ({
    page,
  }) => {
    const description = e2eName("qpopis");
    const projectName = e2eName("qprojekt");
    const caseName = e2eName("qpripad");

    await page.goto("/work-logs?new=1", { waitUntil: "networkidle" });
    const dialog = page.getByRole("dialog", { name: "Nový výkaz práce" });
    await expect(dialog).toBeVisible();
    const subject = dialog.getByLabel("Subjekt", { exact: true });
    const project = dialog.getByLabel("Projekt", { exact: true });
    const legalCase = dialog.getByLabel("Případ", { exact: true });
    const newProject = dialog.getByRole("button", { name: "Nový projekt" });
    const newCase = dialog.getByRole("button", { name: "Nový případ" });
    const expectDraftKept = async () => {
      await expect(dialog).toBeVisible();
      await expect(page).toHaveURL(/[?&]new=1/);
      await expect(dialog.getByLabel("Datum práce")).toHaveValue("2026-07-20");
      await expect(dialog.getByLabel("Hodiny")).toHaveValue("1.5");
      await expect(dialog.getByLabel("Popis práce")).toHaveValue(description);
    };

    // Rozepsaný výkaz — nesmí se ztratit ani odeslat.
    await dialog.getByLabel("Datum práce").fill("2026-07-20");
    await dialog.getByLabel("Hodiny").fill("1.5");
    await dialog.getByLabel("Popis práce").fill(description);

    // Projekt potřebuje subjekt, případ projekt.
    await expect(newProject).toBeDisabled();
    await expect(newCase).toBeDisabled();
    // První skutečný subjekt (volba 0 je prázdná hodnota). Vyhledávací výběr
    // má jako hodnotu text zvolené volby.
    await (await openCombobox(subject)).nth(1).click();
    const subjectName = await subject.inputValue();
    expect(subjectName).not.toBe("");

    // Enter v poli názvu založí projekt, výkaz se neodešle.
    await newProject.click();
    const projectInput = dialog.getByLabel("Název nového projektu");
    await projectInput.fill(projectName);
    await Promise.all([
      page.waitForResponse((res) => res.request().method() === "POST"),
      projectInput.press("Enter"),
    ]);
    await expect(project).toHaveValue(projectName);
    await expect(
      dialog.getByText(`Projekt „${projectName}“ byl vytvořen a vybrán.`),
    ).toBeVisible();
    await expect(projectInput).toHaveCount(0);
    await expect(subject).toHaveValue(subjectName);
    await expectDraftKept();
    // Po obnovení dat ze serveru je projekt v nabídce jen jednou.
    await expectOptionCount(project, projectName, 1);

    // Tlačítkem „Vytvořit“ se založí případ v novém projektu.
    await newCase.click();
    await dialog.getByLabel("Název nového případu").fill(caseName);
    await submitAndAwaitAction(
      page,
      dialog.getByRole("button", { name: "Vytvořit", exact: true }),
    );
    await expect(legalCase).toHaveValue(new RegExp(caseName));
    await expect(project).toHaveValue(projectName);
    await expectOptionCount(legalCase, caseName, 1);
    await expectDraftKept();

    await submitAndAwaitAction(
      page,
      dialog.getByRole("button", { name: "Vytvořit výkaz" }),
    );
    await expect(dialog).toBeHidden();
    await expectNoErrorPage(page);
    await ensureDescriptionColumn(page);
    await expect(rowWith(page, description)).toHaveCount(1);

    // Úprava výkazu nabízí totéž a nový projekt i případ jsou vybrané.
    await rowWith(page, description).getByRole("link", { name: "Upravit" }).click();
    await expect(page).toHaveURL(/\/work-logs\/[^/]+\/edit/);
    await expect(page.getByLabel("Projekt", { exact: true })).toHaveValue(projectName);
    await expect(page.getByLabel("Případ", { exact: true })).toHaveValue(
      new RegExp(caseName),
    );
    await expect(page.getByRole("button", { name: "Nový projekt" })).toBeEnabled();
    await expect(page.getByRole("button", { name: "Nový případ" })).toBeEnabled();
  });

  test("Esc v poli názvu zavře jen rychlé založení, dialog výkazu zůstane", async ({
    page,
  }) => {
    await page.goto("/work-logs?new=1", { waitUntil: "networkidle" });
    const dialog = page.getByRole("dialog", { name: "Nový výkaz práce" });
    await expect(dialog).toBeVisible();
    await dialog.getByLabel("Popis práce").fill("rozepsáno");
    await (await openCombobox(dialog.getByLabel("Subjekt", { exact: true })))
      .nth(1)
      .click();
    await dialog.getByRole("button", { name: "Nový projekt" }).click();
    const input = dialog.getByLabel("Název nového projektu");
    await input.fill("nezaloží se");
    await input.press("Escape");

    await expect(input).toHaveCount(0);
    await expect(dialog).toBeVisible();
    await expect(dialog.getByLabel("Popis práce")).toHaveValue("rozepsáno");
    await expect(dialog.getByRole("button", { name: "Nový projekt" })).toBeFocused();
  });
});
