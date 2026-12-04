import { describe, expect, test } from "bun:test";
import { buildInferenceCatalogue } from "./catalogue";
import type { InferenceProvider, InferenceProviderRegistry } from "@/types/inference";
import { OPENROUTER_PRIVACY } from "./privacy-metadata";

class StubProvider implements InferenceProvider {
  constructor(
    readonly id: string,
    readonly available: boolean,
    private readonly models: Awaited<ReturnType<InferenceProvider["listModels"]>>,
  ) {}

  readonly displayName = "Stub";
  readonly privacyClass = "remote-standard" as const;
  readonly capabilities = { tools: true, streaming: true } as const;

  isAvailable(): boolean {
    return this.available;
  }

  getProviderPrivacy() {
    return OPENROUTER_PRIVACY;
  }

  getDefaultModelId(): string {
    return "stub/model";
  }

  async listModels() {
    return this.models;
  }

  createLanguageModel(): never {
    throw new Error("not used");
  }
}

class StubRegistry implements InferenceProviderRegistry {
  constructor(private readonly providers: InferenceProvider[]) {}

  getDefaultProviderId(): string {
    return "openrouter";
  }

  listProviders(): InferenceProvider[] {
    return this.providers;
  }

  listAvailableProviders(): InferenceProvider[] {
    return this.providers.filter((p) => p.isAvailable());
  }

  getProvider(providerId?: string): InferenceProvider {
    const id = providerId ?? this.getDefaultProviderId();
    const provider = this.providers.find((p) => p.id === id);
    if (!provider) {
      throw new Error(`missing ${id}`);
    }
    return provider;
  }
}

describe("inference catalogue", () => {
  test("marks unavailable providers and skips live models", async () => {
    const catalogue = await buildInferenceCatalogue(
      new StubRegistry([
        new StubProvider(
          "openrouter",
          true,
          [{ id: "a", privacy: { noteContentLeavesDevice: true, confidentialCompute: false, retention: "unknown" } }],
        ),
        new StubProvider("chutes", false, []),
      ]),
    );

    expect(catalogue.defaultProviderId).toBe("openrouter");
    expect(catalogue.providers).toHaveLength(2);
    const chutes = catalogue.providers.find((p) => p.id === "chutes");
    expect(chutes?.available).toBe(false);
    expect(chutes?.models).toEqual([]);
    const openrouter = catalogue.providers.find((p) => p.id === "openrouter");
    expect(openrouter?.models).toHaveLength(1);
    expect(openrouter?.privacy.noteContentLeavesDevice).toBe(true);
  });
});