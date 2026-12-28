-- Each person's own timezone. Empty means "use the project's timezone".
ALTER TABLE "Admin" ADD COLUMN "timezone" TEXT;
ALTER TABLE "Booking" ADD COLUMN "participantTimezone" TEXT;
ALTER TABLE "WaitlistEntry" ADD COLUMN "timezone" TEXT;
