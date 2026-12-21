import { expect, test, type Page } from "@playwright/test";

import {
  chooseOption,
  e2eName,
  expectNoErrorPage,
  expectOptionCount,
  openCombobox,
  submitAndAwaitAction,
} from "./support/helpers";

// Seed: ABC s.r.o. (IČO 12345678) má projekt „Soudní spor ABC“ s případem
// „Žaloba na zaplacení“, XYZ s.r.o. (IČO 87654321) žádný projekt nemá.
const CASE_OPTION = "Žaloba na zaplacení / Soudní spor ABC";

/** Approved billable work log of ABC / Soudní spor ABC / Žaloba na zaplacení. */
async function createApprovedAbcWorkLog(page: Page, description: string) {
  await page.goto("/work-logs?new=1");
  const dialog = page.getByRole("dialog", { name: "Nový výkaz práce" });
  await expect(dialog).toBeVisible();
  // Výběr případu doplní projekt i subjekt.
  await chooseOption(dialog.getByLabel("Případ"), "Žaloba na zaplacení");
  await expect(dialog.getByLabel("Subjekt")).not.toHaveValue("");
  await dialog.getByLabel("Datum práce").fill("2031-03-03");
  await dialog.getByLabel("Hodiny").fill("1");
  await dialog.getByLabel("Popis práce").fill(description);
  await submitAndAwaitAction(
    page,
    dialog.getByRole("button", { name: "Vytvořit výkaz" }),
  );
  await expect(dialog).toBeHidden();

  await page.goto(`/billing/approvals?q=${encodeURIComponent(description)}`);
  const card = page.getByTestId("approval-card");
  await expect(card).toHaveCount(1);
  await submitAndAwaitAction(page, card.getByRole("button", { name: "Schválit" }));
  await expect(page.getByTestId("approval-card")).toHaveCount(0);
}

test.describe("fakturace – klient → projekt → případ", () => {
  test("filtr fakturace nabízí jen projekty a případy zvoleného subjektu", async ({
    page,
  }) => {
    await page.goto("/billing");
    const subject = page.getByRole("combobox", { name: "Subjekt" });
    const project = page.getByRole("combobox", { name: "Projekt" });
    const legalCase = page.getByRole("combobox", { name: "Případ" });

    await chooseOption(subject, "XYZ s.r.o.");
    await expectOptionCount(project, "Soudní spor ABC", 0);
    await expectOptionCount(legalCase, CASE_OPTION, 0);

    await chooseOption(subject, "ABC s.r.o.");
    await expectOptionCount(project, "Soudní spor ABC", 1);
    await expectOptionCount(legalCase, CASE_OPTION, 1);

    // Výběr případu doplní projekt.
    await chooseOption(legalCase, "Žaloba na zaplacení");
    await expect(project).not.toHaveValue("");

    // Změna subjektu vynuluje projekt i případ.
    await chooseOption(subject, "XYZ s.r.o.");
    await expect(project).toHaveValue("");
    await expect(legalCase).toHaveValue("");

    await page.getByRole("button", { name: "Filtrovat" }).click();
    await expect(page).toHaveURL(/subjectId=/);
    await expectNoErrorPage(page);
  });

  test("nová faktura načte výkazy jen zvoleného projektu a případu", async ({
    page,
  }) => {
    const description = e2eName("fakt");
    await createApprovedAbcWorkLog(page, description);

    await page.goto("/billing/invoices/new");
    const subject = page.getByRole("combobox", {
      name: "Klient s nevyfakturovanými výkazy",
    });
    const project = page.getByRole("combobox", { name: "Projekt" });
    const legalCase = page.getByRole("combobox", { name: "Případ" });

    await chooseOption(subject, "ABC s.r.o.");
    await chooseOption(project, "Soudní spor ABC");
    await chooseOption(legalCase, "Žaloba na zaplacení");
    await page.getByRole("button", { name: "Načíst výkazy" }).click();

    await expect(page).toHaveURL(/projectId=/);
    await expect(page).toHaveURL(/caseId=/);
    await expect(page.getByRole("row").filter({ hasText: description })).toHaveCount(1);
    // Výběr zůstane po načtení zachovaný.
    await expect(project).not.toHaveValue("");
    await expect(legalCase).not.toHaveValue("");
  });

  test("cizí projekt v URL nové faktury se ignoruje", async ({ page }) => {
    await createApprovedAbcWorkLog(page, e2eName("faktcizi"));
    await page.goto("/billing/invoices/new");
    const subject = page.getByRole("combobox", {
      name: "Klient s nevyfakturovanými výkazy",
    });
    // Id subjektu nese skrytý input vedle viditelného pole výběru.
    await chooseOption(subject, "ABC s.r.o.");
    const abcValue = await subject
      .locator("xpath=..")
      .locator('input[type="hidden"][name="subjectId"]')
      .inputValue();
    expect(abcValue).toBeTruthy();
    await page.goto(
      `/billing/invoices/new?subjectId=${abcValue}&projectId=neexistujici&caseId=neexistujici`,
    );
    await expectNoErrorPage(page);
    await expect(page.getByRole("combobox", { name: "Projekt" })).toHaveValue("");
    await expect(page.getByRole("combobox", { name: "Případ" })).toHaveValue("");
  });

  test("nový paušál nabízí jen projekty zvoleného klienta", async ({ page }) => {
    await page.goto("/billing/retainers");
    const subject = page.getByRole("combobox", { name: "Klient" });
    const project = page.getByRole("combobox", { name: "Projekt (volitelné)" });

    await chooseOption(subject, "XYZ s.r.o.");
    // Bez projektů zbývá v nabídce jen prázdná volba.
    const projectOptions = await openCombobox(project);
    await expect(projectOptions).toHaveCount(1);
    await expect(projectOptions).toHaveText("Celý klient");
    await project.press("Escape");

    await chooseOption(subject, "ABC s.r.o.");
    await expectOptionCount(project, "Soudní spor ABC", 1);
  });

  test("úprava výkazu: změna subjektu vynuluje projekt i případ", async ({ page }) => {
    const description = e2eName("editkask");
    await page.goto("/work-logs?new=1");
    const dialog = page.getByRole("dialog", { name: "Nový výkaz práce" });
    await chooseOption(dialog.getByLabel("Případ"), "Žaloba na zaplacení");
    await dialog.getByLabel("Datum práce").fill("2026-07-20");
    await dialog.getByLabel("Hodiny").fill("1");
    await dialog.getByLabel("Popis práce").fill(description);
    await submitAndAwaitAction(
      page,
      dialog.getByRole("button", { name: "Vytvořit výkaz" }),
    );
    await expect(dialog).toBeHidden();

    await page
      .getByRole("row")
      .filter({ hasText: description })
      .getByRole("link", { name: "Upravit" })
      .click();
    await expect(page).toHaveURL(/\/work-logs\/[^/]+\/edit$/);
    const project = page.getByRole("combobox", { name: "Projekt" });
    const legalCase = page.getByRole("combobox", { name: "Případ" });
    await expect(project).not.toHaveValue("");
    await expect(legalCase).not.toHaveValue("");

    await chooseOption(page.getByRole("combobox", { name: "Subjekt" }), "XYZ s.r.o.");
    await expect(project).toHaveValue("");
    await expect(legalCase).toHaveValue("");
    await expectOptionCount(project, "Soudní spor ABC", 0);
  });
});
