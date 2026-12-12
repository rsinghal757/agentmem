import { isAcceptanceE2EEnabled } from "./acceptance-mode";
import { AcceptanceIdentityProvider } from "./acceptance-identity";
import { AcceptanceInferenceProvider } from "./acceptance-inference";
import { setIdentityProvider } from "@/lib/identity/identity";
import { getInferenceRegistry, setInferenceRegistry } from "@/lib/inference/registry";
import type { InferenceProvider, InferenceProviderRegistry } from "@/types/inference";

let bootstrapped = false;

class AcceptanceAwareRegistry implements InferenceProviderRegistry {
  private readonly acceptance = new AcceptanceInferenceProvider();
  private readonly inner: InferenceProviderRegistry;

  constructor(inner: InferenceProviderRegistry) {
    this.inner = inner;
  }

  getDefaultProviderId(): string {
    return this.acceptance.id;
  }

  listProviders(): InferenceProvider[] {
    return [this.acceptance, ...this.inner.listProviders()];
  }

  listAvailableProviders(): InferenceProvider[] {
    return this.listProviders().filter((p) => p.isAvailable());
  }

  getProvider(providerId?: string): InferenceProvider {
    const id = providerId ?? this.getDefaultProviderId();
    if (id === this.acceptance.id) return this.acceptance;
    return this.inner.getProvider(id);
  }
}

/**
 * Install acceptance identity + inference stubs once per process when enabled.
 * Safe to call from route handlers / instrumentation.
 */
export function ensureAcceptanceE2EBootstrapped(): void {
  if (bootstrapped || !isAcceptanceE2EEnabled()) return;
  bootstrapped = true;
  setIdentityProvider(new AcceptanceIdentityProvider());
  setInferenceRegistry(new AcceptanceAwareRegistry(getInferenceRegistry()));
}

/** Test helper. */
export function resetAcceptanceE2EBootstrapForTests(): void {
  bootstrapped = false;
  setIdentityProvider(null);
  setInferenceRegistry(null);
}
