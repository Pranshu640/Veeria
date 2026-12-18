import { ConvexHttpClient } from "convex/browser";
import { anyApi } from "convex/server";

// Tester emails live in Convex (apps/web/convex), never in the browser.
// CONVEX_URL is the deployment URL; TESTERS_SECRET must match the value set
// in the Convex deployment's environment variables.
const url = process.env.CONVEX_URL ?? process.env.NEXT_PUBLIC_CONVEX_URL;
const secret = process.env.TESTERS_SECRET;

export const testerCookie = "veeria_tester";

let client: ConvexHttpClient | undefined;

// Loose on purpose: real validation is the person reading our email.
const shape = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function cleanEmail(value: unknown) {
  if (typeof value !== "string") return undefined;
  const email = value.trim().toLowerCase();
  return email.length <= 254 && shape.test(email) ? email : undefined;
}

export async function saveTester(email: string, platform?: string) {
  if (!url || !secret)
    throw new Error("CONVEX_URL and TESTERS_SECRET must both be set");
  client ??= new ConvexHttpClient(url);
  await client.mutation(anyApi.testers.add, { secret, email, platform });
}
