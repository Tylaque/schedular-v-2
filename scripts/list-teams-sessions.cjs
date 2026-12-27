// Lists upcoming Teams sessions made before the Teams time and link fix.
// Read-only: changes nothing, contacts nobody, needs only DATABASE_URL.
//
//   node scripts/list-teams-sessions.cjs                        before the fix is live
//   node scripts/list-teams-sessions.cjs 2026-12-28T10:00:00Z   after: when it went live
const { createRequire } = require("node:module");
const { Client } = createRequire(process.cwd() + "/")("pg");

// Before the fix, Teams was sent the project's local time as if it were UTC,
// and always 30 minutes. This works out what was sent; it does not ask Teams.
const QUERY = `
WITH sessions AS (
  SELECT b.id, b."participantName", b."participantEmail", p.name AS project, p.timezone, z.name AS zone,
         p."durationMinutes", b."teamsMeetingId", b."teamsJoinUrl", b."calendarEventId", b."rescheduledFromId",
         (b."dateKey" || ' ' || b.time)::timestamp AS local_start
  FROM "Booking" b
  JOIN "Project" p ON p.id = b."projectId"
  LEFT JOIN pg_timezone_names z ON z.name = p.timezone
  WHERE b.status = 'confirmed' AND b."meetingPlatform" = 'teams' AND b."createdAt" < $1::timestamp
)
SELECT *,
       to_char(local_start, 'YYYY-MM-DD HH24:MI') AS correct_start,
       to_char((local_start AT TIME ZONE 'UTC') AT TIME ZONE zone, 'YYYY-MM-DD HH24:MI') AS teams_start,
       to_char(local_start AT TIME ZONE zone AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI') AS correct_utc
FROM sessions
WHERE GREATEST(local_start AT TIME ZONE COALESCE(zone, 'UTC'), local_start AT TIME ZONE 'UTC') > now()
ORDER BY local_start AT TIME ZONE COALESCE(zone, 'UTC')`;

function problems(row) {
  const found = [];
  if (!row.zone) found.push(`project timezone "${row.timezone}" is not valid`);
  if (row.calendarEventId) {
    if (row.zone && row.teams_start !== row.correct_start) found.push(`WRONG TIME: the invite shows ${row.teams_start}`);
    if (row.durationMinutes !== 30) found.push(`WRONG LENGTH: the invite shows 30 minutes, not ${row.durationMinutes}`);
    if (row.rescheduledFromId) found.push("was rescheduled: the invite may still show an older time");
  } else {
    found.push("NO CALENDAR INVITE was recorded");
  }
  if (!row.teamsJoinUrl) found.push("NO LINK saved");
  return found;
}

async function main() {
  const before = new Date(process.argv[2] ?? Date.now());
  if (Number.isNaN(before.getTime())) throw new Error("That date is not valid. Use a form like 2026-12-28T10:00:00Z");
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is not set");
  const db = new Client({ connectionString: process.env.DATABASE_URL });
  db.on("error", () => {});
  let rows;
  try {
    await db.connect();
    await db.query("BEGIN READ ONLY");
    ({ rows } = await db.query(QUERY, [before.toISOString().replace("Z", "")]));
    await db.query("ROLLBACK");
  } catch (error) {
    throw new Error(`Could not read the database (${error?.code ?? "unknown"})`);
  } finally {
    await db.end().catch(() => {});
  }

  const affected = rows.map((row) => ({ row, found: problems(row) })).filter(({ found }) => found.length > 0);
  console.log(`\nUpcoming Teams sessions made before ${before.toISOString()}: ${rows.length}`);
  console.log(`With a wrong time, wrong length or missing link: ${affected.length}`);
  affected.forEach(({ row, found }, i) => {
    console.log(`\n${i + 1}. ${row.project}: ${row.participantName} <${row.participantEmail}>`);
    console.log(`   Correct time: ${row.correct_start} ${row.timezone}${row.correct_utc ? ` (${row.correct_utc} UTC)` : ""}, ${row.durationMinutes} min`);
    for (const problem of found) console.log(`   - ${problem}`);
    console.log(`   Booking ID: ${row.id}`);
  });
}

main().catch((error) => { console.error(`\nStopped: ${error.message}`); process.exitCode = 1; });
