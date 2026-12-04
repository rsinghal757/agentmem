import { NextResponse } from "next/server";
import { requireUserId } from "@/lib/auth";
import { buildInferenceCatalogue } from "@/lib/inference/catalogue";
import { getInferenceRegistry } from "@/lib/inference/registry";

export async function GET() {
  const userId = await requireUserId();
  if (!userId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const catalogue = await buildInferenceCatalogue(getInferenceRegistry());
  return NextResponse.json(catalogue);
}