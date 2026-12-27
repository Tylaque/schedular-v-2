-- Additive only: existing projects keep "deletedAt" = NULL, meaning "not deleted".
-- AlterEnum
ALTER TYPE "AuditAction" ADD VALUE 'project_deleted';
ALTER TYPE "AuditAction" ADD VALUE 'project_restored';

-- AlterTable
ALTER TABLE "Project" ADD COLUMN "deletedAt" TIMESTAMP(3);
ALTER TABLE "Project" ADD COLUMN "deletedBy" TEXT;
