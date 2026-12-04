import type { InferenceProvider, InferenceProviderRegistry } from "@/types/inference";
import { ChutesInferenceProvider } from "./chutes-provider";
import { OpenRouterInferenceProvider } from "./openrouter-provider";

class DefaultInferenceProviderRegistry implements InferenceProviderRegistry {
  private readonly providers = new Map<string, InferenceProvider>();

  constructor(seed: InferenceProvider[]) {
    for (const provider of seed) {
      this.providers.set(provider.id, provider);
    }
  }

  getDefaultProviderId(): string {
    return "openrouter";
  }

  listProviders(): InferenceProvider[] {
    return [...this.providers.values()];
  }

  listAvailableProviders(): InferenceProvider[] {
    return this.listProviders().filter((provider) => provider.isAvailable());
  }

  getProvider(providerId?: string): InferenceProvider {
    const resolved = providerId ?? this.getDefaultProviderId();
    const provider = this.providers.get(resolved);
    if (!provider) {
      throw new Error(`Unknown inference provider: ${resolved}`);
    }
    return provider;
  }
}

let defaultRegistry: InferenceProviderRegistry | null = null;

function createDefaultRegistry(): InferenceProviderRegistry {
  return new DefaultInferenceProviderRegistry([
    new OpenRouterInferenceProvider(),
    new ChutesInferenceProvider(),
  ]);
}

/** Registry of inference backends. Injectable for tests via {@link setInferenceRegistry}. */
export function getInferenceRegistry(): InferenceProviderRegistry {
  if (!defaultRegistry) {
    defaultRegistry = createDefaultRegistry();
  }
  return defaultRegistry;
}

/** Replace the process-wide inference registry (tests only). */
export function setInferenceRegistry(registry: InferenceProviderRegistry | null): void {
  defaultRegistry = registry;
}