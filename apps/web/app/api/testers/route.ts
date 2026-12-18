import { NextResponse } from "next/server";
import { cleanEmail, saveTester, testerCookie } from "@/lib/testers";

const platforms = new Set(["macos", "windows", "linux", "other"]);

export async function POST(request: Request) {
  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    body = {};
  }
  if (!body || typeof body !== "object" || Array.isArray(body))
    return NextResponse.json({ error: "Send the form again." }, { status: 400 });
  // Bots fill every field; people never see this one.
  if (body.company) return NextResponse.json({ ok: true });
  const email = cleanEmail(body.email);
  if (!email)
    return NextResponse.json(
      { error: "That doesn’t look like an email address." },
      { status: 400 },
    );
  const platform =
    typeof body.platform === "string" && platforms.has(body.platform)
      ? body.platform
      : undefined;
  try {
    await saveTester(email, platform);
  } catch (error) {
    console.error("tester signup failed", error);
    return NextResponse.json(
      { error: "We couldn’t save that just now. Please try again in a minute." },
      { status: 503 },
    );
  }
  const response = NextResponse.json({ ok: true });
  response.cookies.set(testerCookie, "1", {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    maxAge: 60 * 60 * 24 * 365,
    path: "/",
  });
  return response;
}
