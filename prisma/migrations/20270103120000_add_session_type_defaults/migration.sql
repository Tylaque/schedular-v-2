-- Default project settings for each session type. Adds one new table; nothing that exists is changed.
-- CreateTable
CREATE TABLE "SessionTypeDefaults" (
    "sessionTypeId" TEXT NOT NULL,
    "durationMinutes" INTEGER,
    "dailyStart" TEXT,
    "dailyEnd" TEXT,
    "includeWeekends" BOOLEAN,
    "bufferMinutes" INTEGER,
    "minNoticeHours" INTEGER,
    "sessionCapacity" INTEGER,
    "assignmentMode" "AssignmentMode",
    "certificationIds" TEXT[],
    "meetingPlatform" "MeetingPlatformPreference",
    "reminderHours" DOUBLE PRECISION[],
    "termsRequired" BOOLEAN NOT NULL DEFAULT false,
    "recordingPermission" BOOLEAN NOT NULL DEFAULT false,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SessionTypeDefaults_pkey" PRIMARY KEY ("sessionTypeId")
);

-- AddForeignKey
ALTER TABLE "SessionTypeDefaults" ADD CONSTRAINT "SessionTypeDefaults_sessionTypeId_fkey" FOREIGN KEY ("sessionTypeId") REFERENCES "SessionType"("id") ON DELETE CASCADE ON UPDATE CASCADE;
