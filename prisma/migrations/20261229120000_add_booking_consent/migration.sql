-- Consent at booking. Only adds; nothing that already exists is changed.
-- CreateEnum
CREATE TYPE "ConsentTextKind" AS ENUM ('terms', 'recording', 'privacy');

-- CreateEnum
CREATE TYPE "ConsentChoice" AS ENUM ('given', 'declined', 'withdrawn');

-- AlterEnum
ALTER TYPE "AuditAction" ADD VALUE 'consent_wording_saved';
ALTER TYPE "AuditAction" ADD VALUE 'privacy_notice_published';
ALTER TYPE "AuditAction" ADD VALUE 'recording_permission_changed';

-- AlterEnum
ALTER TYPE "EmailCategory" ADD VALUE 'terms_reminder';
ALTER TYPE "EmailCategory" ADD VALUE 'recording_withdrawn';

-- AlterTable
ALTER TABLE "Booking"
  ADD COLUMN "recordingChoice" "ConsentChoice",
  ADD COLUMN "termsPending" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "termsRemindedAt" TIMESTAMP(3),
  ADD COLUMN "termsVersion" INTEGER,
  ADD COLUMN "zoomAutoRecord" BOOLEAN;

-- AlterTable
ALTER TABLE "Project"
  ADD COLUMN "recordingPermission" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "termsRequired" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "ConsentText" (
    "id" TEXT NOT NULL,
    "projectId" TEXT,
    "kind" "ConsentTextKind" NOT NULL,
    "version" INTEGER NOT NULL,
    "title" TEXT NOT NULL DEFAULT '',
    "summary" TEXT NOT NULL DEFAULT '',
    "bodyHtml" TEXT NOT NULL DEFAULT '',
    "contactEmail" TEXT,
    "savedBy" TEXT,
    "publishedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ConsentText_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ConsentRecord" (
    "id" TEXT NOT NULL,
    "projectId" TEXT,
    "bookingId" TEXT,
    "waitlistEntryId" TEXT,
    "participantName" TEXT NOT NULL,
    "participantEmail" TEXT NOT NULL,
    "textId" TEXT NOT NULL,
    "purpose" "ConsentTextKind" NOT NULL,
    "version" INTEGER NOT NULL,
    "choice" "ConsentChoice" NOT NULL,
    "source" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ConsentRecord_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ConsentText_projectId_kind_version_key" ON "ConsentText"("projectId", "kind", "version");

-- CreateIndex
CREATE INDEX "ConsentRecord_projectId_participantEmail_idx" ON "ConsentRecord"("projectId", "participantEmail");

-- CreateIndex
CREATE INDEX "ConsentRecord_bookingId_idx" ON "ConsentRecord"("bookingId");

-- AddForeignKey
ALTER TABLE "ConsentText" ADD CONSTRAINT "ConsentText_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ConsentRecord" ADD CONSTRAINT "ConsentRecord_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ConsentRecord" ADD CONSTRAINT "ConsentRecord_bookingId_fkey" FOREIGN KEY ("bookingId") REFERENCES "Booking"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ConsentRecord" ADD CONSTRAINT "ConsentRecord_waitlistEntryId_fkey" FOREIGN KEY ("waitlistEntryId") REFERENCES "WaitlistEntry"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ConsentRecord" ADD CONSTRAINT "ConsentRecord_textId_fkey" FOREIGN KEY ("textId") REFERENCES "ConsentText"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- A starting draft of the privacy notice. Not published, so nobody booking sees it.
INSERT INTO "ConsentText" ("id", "kind", "version", "title", "summary", "bodyHtml", "contactEmail")
VALUES ('privacy-draft', 'privacy', 0, 'Privacy notice',
  'We use your details to arrange and run your session.',
  '<p><strong>DRAFT for approval. Please have this checked by a qualified adviser, fill in the parts in [square brackets] and remove this line before publishing.</strong></p><h3>Who we are</h3><p>Career Connections Limited arranges and runs these sessions. We are the "data controller", which means we decide how your information is used and are responsible for looking after it. [Registered address and registration number]</p><h3>What we collect</h3><ul><li>Your name and email address</li><li>The date, time and timezone of your sessions</li><li>Your answers about our terms and about being recorded, and when you gave them</li><li>A recording of your session, only if you have said yes</li><li>Your network address, used for a short time to stop misuse of the booking page</li></ul><h3>Why we use it</h3><p>To arrange and run your session, to email you about it, and to keep a record of what you agreed to. [Legal basis for each use, to be confirmed]</p><h3>Recordings</h3><p>Recording is optional. We only record a session if you have said yes. We keep recordings for our records and may share them later if needed. [Who recordings may be shared with, and why] You can change your answer at any time from your booking page. Changing it does not delete a recording that has already been made. To ask about one, please contact us.</p><h3>Who we share it with</h3><p>The person running your session, and the companies that provide our video calls, calendar, email, hosting and database. [List of companies, and the countries where they keep information]</p><h3>How long we keep it</h3><p>[How long bookings, consent records and recordings are kept]</p><h3>Your rights</h3><p>You can ask to see, correct or delete your information, or ask us to stop using it. [Any other rights, and the law that applies] If you are unhappy with how we have handled it, you can complain to [name of the data protection regulator].</p>',
  'privacy@careerconnectionsltd.com');
