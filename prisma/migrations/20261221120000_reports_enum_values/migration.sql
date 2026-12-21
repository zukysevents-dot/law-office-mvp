-- Hlášení klienta (test2112): nové hodnoty existujících enumů – typ odměny
-- „Ex offo“ a události opakování úkolu.
-- ADD VALUE je ve VLASTNÍ migraci a hodnoty se v ní nepoužívají, takže
-- `migrate deploy` projde bezpečně (stejný vzor jako task_notification_types).
-- Expand-only: starý kód hodnoty nezná, ale řádky s nimi vytváří jen nový kód.
-- Hodnoty se přidávají na konec typu; pořadí ve výběrech určuje schema.prisma
-- (EX_OFFO před OTHER), ne pořadí v databázi.

-- AlterEnum
ALTER TYPE "FeeType" ADD VALUE IF NOT EXISTS 'EX_OFFO';

-- AlterEnum
ALTER TYPE "TaskEventType" ADD VALUE IF NOT EXISTS 'RECURRED_FROM';
ALTER TYPE "TaskEventType" ADD VALUE IF NOT EXISTS 'RECURRED_TO';
