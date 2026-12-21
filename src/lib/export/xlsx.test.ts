import assert from "node:assert/strict";
import { test } from "node:test";

import ExcelJS from "exceljs";

import { buildXlsx, productFormula, type XlsxColumn } from "./xlsx";

const COLUMNS: XlsxColumn[] = [
  { header: "Datum", key: "date" },
  { header: "Hodiny", key: "hours", numFmt: "0.00", sum: true },
  { header: "Sazba", key: "rate", numFmt: "#,##0.00" },
  { header: "Částka", key: "amount", numFmt: "#,##0.00", sum: true },
];

const ROWS = [
  { date: "01. 12. 2026", hours: 1.5, rate: 2000, amount: 3000 },
  // Ručně upravená částka: hodiny × sazba ≠ uložená částka.
  { date: "02. 12. 2026", hours: 2, rate: 2000, amount: 3500 },
  // Viditelný odpis: 0 Kč nesmí vzorec přepsat.
  { date: "03. 12. 2026", hours: 0.05, rate: 2000, amount: 0 },
];

const OPTIONS = {
  totalLabel: { key: "date", text: "Celkem" },
  rowFormula: { amount: productFormula("hours", "rate", "amount") },
};

async function readBack(buffer: Awaited<ReturnType<typeof buildXlsx>>) {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(buffer as ArrayBuffer);
  return workbook.worksheets[0];
}

test("buildXlsx: součtový řádek je vzorec SUM s uloženým výsledkem", async () => {
  const sheet = await readBack(await buildXlsx(COLUMNS, ROWS, OPTIONS));

  assert.equal(sheet.rowCount, 5);
  assert.equal(sheet.getCell("A5").value, "Celkem");
  assert.deepEqual(sheet.getCell("B5").value, {
    formula: "SUM(B2:B4)",
    result: 3.55,
  });
  assert.deepEqual(sheet.getCell("D5").value, {
    formula: "SUM(D2:D4)",
    result: 6500,
  });
  assert.equal(sheet.getCell("C5").value, null);
});

test("buildXlsx: částka je vzorec jen tam, kde sedí s uloženou částkou", async () => {
  const sheet = await readBack(await buildXlsx(COLUMNS, ROWS, OPTIONS));

  assert.deepEqual(sheet.getCell("D2").value, {
    formula: "B2*C2",
    result: 3000,
  });
  assert.equal(sheet.getCell("D3").value, 3500);
  assert.equal(sheet.getCell("D4").value, 0);
});

test("buildXlsx: bez sloupce sazby žádný vzorec na sazbu neodkazuje", async () => {
  const withoutRates = COLUMNS.filter(
    (column) => column.key !== "rate" && column.key !== "amount",
  );
  const sheet = await readBack(
    await buildXlsx(
      withoutRates,
      ROWS.map(({ date, hours }) => ({ date, hours })),
      OPTIONS,
    ),
  );

  assert.equal(sheet.columnCount, 2);
  assert.deepEqual(sheet.getCell("B5").value, {
    formula: "SUM(B2:B4)",
    result: 3.55,
  });
  sheet.eachRow((row) => {
    row.eachCell((cell) => {
      assert.doesNotMatch(JSON.stringify(cell.value), /2000|\*/);
    });
  });
});

test("buildXlsx: vzorec na chybějící sloupec se nezapíše", async () => {
  const withoutRate = COLUMNS.filter((column) => column.key !== "rate");
  const sheet = await readBack(
    await buildXlsx(
      withoutRate,
      ROWS.map(({ date, hours, amount }) => ({ date, hours, amount })),
      { rowFormula: { amount: (ref) => `${ref("hours")}*${ref("rate")}` } },
    ),
  );

  assert.equal(sheet.columnCount, 3);
  assert.equal(sheet.getCell("C2").value, 3000);
});

test("productFormula: součin zaokrouhlený na haléře zůstává číslem", async () => {
  const sheet = await readBack(
    await buildXlsx(
      COLUMNS,
      [{ date: "04. 12. 2026", hours: 0.05, rate: 1990.5, amount: 99.53 }],
      OPTIONS,
    ),
  );

  assert.equal(sheet.getCell("D2").value, 99.53);
});

test("buildXlsx: prázdný export má jen hlavičku, bez součtu", async () => {
  const sheet = await readBack(await buildXlsx(COLUMNS, [], OPTIONS));

  assert.equal(sheet.rowCount, 1);
  assert.equal(sheet.getCell("B1").value, "Hodiny");
});

test("buildXlsx: filtr přes datové řádky a ukotvená hlavička", async () => {
  const sheet = await readBack(await buildXlsx(COLUMNS, ROWS, OPTIONS));

  assert.equal(sheet.autoFilter, "A1:D4");
  assert.deepEqual(
    sheet.views.map((view) => [view.state, "ySplit" in view && view.ySplit]),
    [["frozen", 1]],
  );
});

test("buildXlsx: bez voleb zůstává výstup jako dřív (žádný součet)", async () => {
  const plain = COLUMNS.map(({ header, key }) => ({ header, key }));
  const sheet = await readBack(await buildXlsx(plain, ROWS));

  assert.equal(sheet.rowCount, 4);
  assert.equal(sheet.getCell("D2").value, 3000);
});
