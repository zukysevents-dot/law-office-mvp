import { ModuleKey } from "@/generated/prisma/enums";
import { writeAuditLog } from "@/lib/audit";
import { getCurrentUser } from "@/lib/auth";
import { assertModuleEnabled } from "@/lib/entitlements";
import { buildIsdocXml } from "@/lib/export/isdoc";
import {
  IsdocExportError,
  mapInvoiceToIsdocInput,
} from "@/lib/export/invoice-export-mapper";
import { EXTERNAL_INVOICE_MESSAGE } from "@/lib/invoices";
import {
  andWhere,
  assertCanManageInvoices,
  invoiceVisibilityWhere,
} from "@/lib/permissions";
import { getPrisma } from "@/lib/prisma";
import { canAccessModule } from "@/lib/module-access.server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Content-Disposition must stay ASCII; derive a safe filename from the number.
function isdocFilename(invoiceNumber: string | null): string {
  const safe = (invoiceNumber ?? "").replace(/[^A-Za-z0-9_-]/g, "_");
  return `faktura_${safe || "export"}.isdoc`;
}

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const currentUser = await getCurrentUser();
  await assertModuleEnabled(currentUser, ModuleKey.BILLING);
  if (!(await canAccessModule(currentUser, "module.billing"))) {
    return new Response("Přístup odepřen.", { status: 403 });
  }
  assertCanManageInvoices(currentUser);

  const prisma = getPrisma();
  // Same visibility gate as the invoice detail page — org isolation + role
  // visibility are enforced here, so export never exposes more than viewing.
  const invoice = await prisma.invoice.findFirst({
    where: andWhere(invoiceVisibilityWhere(currentUser), { id }),
    include: { lines: { orderBy: { position: "asc" } } },
  });

  if (!invoice) {
    return new Response("Faktura nenalezena.", { status: 404 });
  }
  // Externí faktura nemá číslo ani snapshot dodavatele — export by vydával
  // evidenční záznam za doklad kanceláře.
  if (invoice.external) {
    return new Response(EXTERNAL_INVOICE_MESSAGE, { status: 422 });
  }

  let xml: string;
  try {
    xml = buildIsdocXml(mapInvoiceToIsdocInput(invoice));
  } catch (error) {
    if (error instanceof IsdocExportError) {
      return new Response(error.message, { status: 422 });
    }
    throw error;
  }

  await writeAuditLog({
    organizationId: currentUser.organizationId,
    entityType: "Invoice",
    entityId: invoice.id,
    action: "EXPORT_ISDOC",
    changedById: currentUser.id,
  });

  return new Response(xml, {
    headers: {
      "Content-Type": "application/xml; charset=utf-8",
      "Content-Disposition": `attachment; filename="${isdocFilename(invoice.number)}"`,
    },
  });
}
