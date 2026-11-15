import { NextResponse } from "next/server";
import prismadb from "@/lib/prismadb";
import { getEndUser } from "@/lib/admin-access";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "PUT, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, X-User-Token",
};

const LANGUAGES = ["fi", "en"];

export async function OPTIONS() {
  return NextResponse.json({}, { headers: corsHeaders });
}

// PUT /api/user/language { language: "fi" | "en" } — the app's language
// choice, so pushes and emails reach the user in it. Signed-in users only.
export async function PUT(req: Request) {
  const user = await getEndUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401, headers: corsHeaders });

  const { language } = await req.json().catch(() => ({}));
  if (!LANGUAGES.includes(language)) {
    return NextResponse.json({ error: "Unsupported language" }, { status: 400, headers: corsHeaders });
  }

  if (user.language !== language) {
    await prismadb.user.update({ where: { id: user.id }, data: { language } });
  }
  return NextResponse.json({ language }, { headers: corsHeaders });
}

export const runtime = "nodejs";
