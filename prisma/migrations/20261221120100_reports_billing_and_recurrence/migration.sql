-- Hlášení klienta (test2112): opakování úkolů, fakturační měsíc a fakturující
-- subjekt u výkazu, evidenční údaj do hlavičky přehledu pro klienta a externě
-- vystavené faktury.
--
-- Produkční bezpečnost (expand-only):
--  - jen nový typ, nové sloupce (nullable nebo s DEFAULT), dva indexy a jeden
--    cizí klíč nad novým nullable sloupcem; nic se nemaže, nepřejmenovává ani
--    nemění typ. Existující řádky dostanou "recurrenceInterval" = 1 a
--    "external" = false přes DEFAULT, ostatní nové sloupce zůstanou NULL;
--  - NULL znamená dosavadní chování: úkol se neopakuje, výkaz patří do měsíce
--    podle "workDate" a fakturuje ho hlavní profil kanceláře;
--  - použití typu "TaskRecurrenceUnit" hned po CREATE TYPE je v PostgreSQL
--    legální. Hodnoty přidané přes ALTER TYPE … ADD VALUE jsou v předchozí
--    migraci (reports_enum_values) a tady se nepoužívají;
--  - starý kód nové sloupce nečte ani nezapisuje, takže při rolling deploy
--    běží dál beze změny;
--  - žádná migrace, která už je na origin/main, se neupravuje.

-- CreateEnum
CREATE TYPE "TaskRecurrenceUnit" AS ENUM ('DAY', 'WEEK', 'MONTH', 'YEAR');

-- AlterTable
ALTER TABLE "tasks" ADD COLUMN     "recurrenceEndDate" TIMESTAMP(3),
ADD COLUMN     "recurrenceInterval" INTEGER NOT NULL DEFAULT 1,
ADD COLUMN     "recurrenceUnit" "TaskRecurrenceUnit";

-- AlterTable
ALTER TABLE "workLogs" ADD COLUMN     "billingIssuerId" TEXT,
ADD COLUMN     "billingPeriod" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "organizationBillingProfiles" ADD COLUMN     "registrationNote" TEXT;

-- AlterTable
ALTER TABLE "billingIssuers" ADD COLUMN     "registrationNote" TEXT;

-- AlterTable
ALTER TABLE "invoices" ADD COLUMN     "external" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "externalNumber" TEXT;

-- CreateIndex
CREATE INDEX "workLogs_organizationId_billingPeriod_idx" ON "workLogs"("organizationId", "billingPeriod");

-- CreateIndex
CREATE INDEX "workLogs_billingIssuerId_idx" ON "workLogs"("billingIssuerId");

-- AddForeignKey
ALTER TABLE "workLogs" ADD CONSTRAINT "workLogs_billingIssuerId_fkey" FOREIGN KEY ("billingIssuerId") REFERENCES "billingIssuers"("id") ON DELETE SET NULL ON UPDATE CASCADE;
