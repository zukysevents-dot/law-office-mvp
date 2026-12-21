import ExcelJS from "exceljs";

// Column definition for a generated worksheet. `numFmt` marks a numeric column
// (cells stay numbers, formatted with the given Excel number format); without
// it the column is treated as text. Date columns should be passed as
// preformatted UTC strings (see formatDateUtc) so ExcelJS never shifts the
// calendar day via its local-timezone serial conversion.
// `sum` adds the column to the bold total row as a live SUM formula.
export type XlsxColumn = {
  header: string;
  key: string;
  width?: number;
  numFmt?: string;
  sum?: boolean;
};

type XlsxRow = Record<string, string | number | null>;

// Returns the formula of one cell (without "="), or null to keep the static
// value. `ref(key)` is the address of another column's cell in the same row.
export type XlsxRowFormula = (
  ref: (key: string) => string,
  row: XlsxRow,
) => string | null;

export type BuildXlsxOptions = {
  sheetName?: string;
  /** Text of the total row (written only when some column has `sum`). */
  totalLabel?: { key: string; text: string };
  /** Per-column row formulas; the row's static value stays as cached result. */
  rowFormula?: Record<string, XlsxRowFormula>;
};

function round2(value: number) {
  return Math.round(value * 100) / 100;
}

/**
 * Row formula „částka = hodiny × sazba“. Only where the product equals the
 * stored amount exactly — ručně upravené částky, odpisy s 0 Kč a součiny
 * zaokrouhlené na haléře zůstávají jako číslo, jinak by se součet v Excelu
 * rozešel s aplikací a fakturou.
 */
export function productFormula(
  hoursKey: string,
  rateKey: string,
  amountKey: string,
): XlsxRowFormula {
  return (ref, row) => {
    const hours = row[hoursKey];
    const rate = row[rateKey];
    const amount = row[amountKey];
    return typeof hours === "number" &&
      typeof rate === "number" &&
      typeof amount === "number" &&
      Math.abs(hours * rate - amount) < 1e-6
      ? `${ref(hoursKey)}*${ref(rateKey)}`
      : null;
  };
}

// Build an .xlsx workbook from columns + rows. An empty `rows` still emits the
// bold header row (and no total row). Formula cells carry a cached result so
// náhledy a programy bez přepočtu (LibreOffice, Numbers, e-mail) ukážou čísla.
export async function buildXlsx(
  columns: XlsxColumn[],
  rows: XlsxRow[],
  opts: BuildXlsxOptions = {},
) {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet(opts.sheetName ?? "Export");

  sheet.columns = columns.map(({ header, key, width }) => ({
    header,
    key,
    width: width ?? 16,
  }));
  sheet.getRow(1).font = { bold: true };
  sheet.views = [{ state: "frozen", ySplit: 1 }];

  const keys = new Set(columns.map((column) => column.key));
  // Formulas apply only to columns the caller kept (rate columns are dropped
  // for users without „Vidí sazby a částky“) and never reference a dropped one.
  const formulas = Object.entries(opts.rowFormula ?? {}).filter(([key]) =>
    keys.has(key),
  );

  for (const row of rows) {
    const added = sheet.addRow(row);
    for (const [key, build] of formulas) {
      let missing = false;
      const formula = build((refKey) => {
        if (!keys.has(refKey)) {
          missing = true;
          return "";
        }
        return `${sheet.getColumn(refKey).letter}${added.number}`;
      }, row);
      if (formula && !missing) {
        added.getCell(key).value = { formula, result: row[key] ?? undefined };
      }
    }
  }

  const lastDataRow = rows.length + 1;
  // The filter covers only the data rows, so sorting in Excel leaves the total
  // row at the bottom.
  sheet.autoFilter = {
    from: { row: 1, column: 1 },
    to: { row: lastDataRow, column: columns.length },
  };

  const sumColumns = columns.filter((column) => column.sum);
  if (rows.length > 0 && sumColumns.length > 0) {
    const total = sheet.addRow({});
    total.font = { bold: true };
    if (opts.totalLabel && keys.has(opts.totalLabel.key)) {
      total.getCell(opts.totalLabel.key).value = opts.totalLabel.text;
    }
    for (const { key } of sumColumns) {
      const letter = sheet.getColumn(key).letter;
      total.getCell(key).value = {
        formula: `SUM(${letter}2:${letter}${lastDataRow})`,
        result: round2(
          rows.reduce((sum, row) => sum + (Number(row[key]) || 0), 0),
        ),
      };
    }
  }

  for (const column of columns) {
    if (column.numFmt) {
      sheet.getColumn(column.key).numFmt = column.numFmt;
    }
  }

  return workbook.xlsx.writeBuffer();
}

// `filename` must be ASCII so the Content-Disposition header stays valid.
export function xlsxResponse(
  filename: string,
  buffer: Awaited<ReturnType<typeof buildXlsx>>,
) {
  return new Response(buffer, {
    headers: {
      "Content-Type":
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": `attachment; filename="${filename}"`,
    },
  });
}
