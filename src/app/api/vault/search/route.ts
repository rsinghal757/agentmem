import { NextResponse } from "next/server";
import { vaultSearch } from "@/lib/vault/search";
import { getVaultStorage } from "@/lib/vault/storage";
import { requireHostedUserId } from "@/lib/auth";

/** GET /api/vault/search?q=query&mode=fulltext&limit=5 */
export async function GET(request: Request) {
  const userId = await requireHostedUserId();
  if (!userId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { searchParams } = new URL(request.url);
  const query = searchParams.get("q") || "";
  const modeParam = searchParams.get("mode") || "fulltext";
  if (!["fulltext", "semantic", "hybrid"].includes(modeParam)) {
    return NextResponse.json({ error: "Invalid search mode" }, { status: 400 });
  }
  const mode = modeParam as "fulltext" | "semantic" | "hybrid";
  const limit = parseInt(searchParams.get("limit") || "5", 10);
  const embeddingsParam = searchParams.get("embeddings");
  const embeddingsEnabled =
    embeddingsParam === "1" ||
    embeddingsParam === "true" ||
    searchParams.get("embeddingsEnabled") === "true";

  if (!query) {
    return NextResponse.json(
      { error: "Query parameter 'q' is required" },
      { status: 400 },
    );
  }

  try {
    const results = await vaultSearch(
      userId,
      query,
      mode,
      limit,
      getVaultStorage(),
      { embeddingsEnabled },
    );
    return NextResponse.json({ results, count: results.length });
  } catch (error) {
    console.error("[Vault Search] Error:", error);
    return NextResponse.json(
      { error: "Search failed" },
      { status: 500 },
    );
  }
}
