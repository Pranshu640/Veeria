import postgres from "postgres";

// Tester emails live in Postgres, never in the browser. Any Postgres works:
// Vercel's Neon or Supabase integrations set one of these variables.
const url = process.env.DATABASE_URL ?? process.env.POSTGRES_URL;

export const testerCookie = "veeria_tester";

let client: ReturnType<typeof postgres> | undefined;
let ready: Promise<unknown> | undefined;

function db() {
  if (!url) return undefined;
  client ??= postgres(url, { max: 1, idle_timeout: 20, prepare: false });
  ready ??= client`
    create table if not exists testers (
      email text primary key,
      platform text,
      signups integer not null default 1,
      first_seen timestamptz not null default now(),
      last_seen timestamptz not null default now()
    )
  `.catch((error) => {
    ready = undefined;
    throw error;
  });
  return client;
}

// Loose on purpose: real validation is the person reading our email.
const shape = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function cleanEmail(value: unknown) {
  if (typeof value !== "string") return undefined;
  const email = value.trim().toLowerCase();
  return email.length <= 254 && shape.test(email) ? email : undefined;
}

export async function saveTester(email: string, platform?: string) {
  const sql = db();
  if (!sql) throw new Error("No DATABASE_URL or POSTGRES_URL is set");
  await ready;
  await sql`
    insert into testers (email, platform)
    values (${email}, ${platform ?? null})
    on conflict (email) do update
      set signups = testers.signups + 1,
          last_seen = now(),
          platform = coalesce(excluded.platform, testers.platform)
  `;
}
