// Lists cancelled Teams sessions whose calendar invite was never removed.
// Read-only: changes nothing, contacts nobody, needs only DATABASE_URL.
//
//   node scripts/list-leftover-invites.cjs          upcoming sessions
//   node scripts/list-leftover-invites.cjs --all    past sessions too
const { createRequire } = require("node:module");
const { Client } = createRequire(process.cwd() + "/")("pg");

// The app clears calendarEventId once an invite is removed. A cancelled copy of
// a booking that was moved shares its invite with the new copy, so it isn't one.
const QUERY = `
WITH leftover AS (
  SELECT b.id, b."participantName", b."participantEmail", b."dateKey", b.time, b."calendarEventId",
         p.name AS project, p.timezone, z.name AS zone, o.email AS owner, i.name AS interviewer,
         (b."dateKey" || ' ' || b.time)::timestamp AS local_start
  FROM "Booking" b
  JOIN "Project" p ON p.id = b."projectId"
  LEFT JOIN "Admin" o ON o.id = p."ownerId"
  LEFT JOIN "Admin" i ON i.id = b."adminId"
  LEFT JOIN pg_timezone_names z ON z.name = p.timezone
  WHERE b.status = 'cancelled' AND b."calendarEventId" IS NOT NULL
    AND NOT EXISTS (
      SELECT 1 FROM "Booking" other
      WHERE other."calendarEventId" = b."calendarEventId" AND other.status IN ('confirmed', 'completed')
    )
), timed AS (
  SELECT *, (local_start AT TIME ZONE COALESCE(zone, 'UTC')) > now() AS upcoming FROM leftover
)
SELECT DISTINCT ON (owner, local_start, "calendarEventId") * FROM timed
ORDER BY owner, local_start, "calendarEventId"`;

async function main() {
  const all = process.argv.includes("--all");
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is not set");
  const db = new Client({ connectionString: process.env.DATABASE_URL });
  db.on("error", () => {});
  let rows;
  try {
    await db.connect();
    await db.query("BEGIN READ ONLY");
    ({ rows } = await db.query(QUERY));
    await db.query("ROLLBACK");
  } catch (error) {
    throw new Error(`Could not read the database (${error?.code ?? "unknown"})`);
  } finally {
    await db.end().catch(() => {});
  }

  const upcoming = rows.filter((row) => row.upcoming);
  console.log(`\nCancelled Teams sessions that may still have a calendar invite: ${rows.length}`);
  console.log(`Upcoming: ${upcoming.length}. Already past: ${rows.length - upcoming.length}${all ? "" : " (add --all to list them)"}`);
  console.log("Nothing was changed. This reads the app's records, not Outlook, so check the calendar before deleting.");

  let owner;
  for (const row of all ? rows : upcoming) {
    if (row.owner !== owner) {
      owner = row.owner;
      console.log(`\nCalendar of ${owner ?? "an unknown owner"} (or whoever owned the project at the time)`);
    }
    console.log(`  ${row.dateKey} ${row.time} ${row.timezone}  "Booking: ${row.participantName}"${row.upcoming ? "" : "  (past)"}`);
    console.log(`     Project: ${row.project}. Invited: ${row.participantEmail}${row.interviewer ? ` and ${row.interviewer}` : ""}`);
  }
}

main().catch((error) => { console.error(`\nStopped: ${error.message}`); process.exitCode = 1; });
