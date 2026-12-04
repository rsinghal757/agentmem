import type {
  InferenceCatalogue,
  InferenceProvider,
  InferenceProviderRegistry,
} from "@/types/inference";

/** Build a settings-facing catalogue from the registry (uses live listModels per provider). */
export async function buildInferenceCatalogue(
  registry: InferenceProviderRegistry,
): Promise<InferenceCatalogue> {
  const providers = registry.listProviders();
  const entries = await Promise.all(providers.map((p) => catalogueEntryForProvider(p)));

  return {
    defaultProviderId: registry.getDefaultProviderId(),
    providers: entries,
  };
}

async function catalogueEntryForProvider(provider: InferenceProvider) {
  const models = provider.isAvailable() ? await provider.listModels() : [];
  return {
    id: provider.id,
    displayName: provider.displayName,
    privacyClass: provider.privacyClass,
    available: provider.isAvailable(),
    privacy: provider.getProviderPrivacy(),
    capabilities: provider.capabilities,
    models,
    defaultModelId: provider.getDefaultModelId(),
  };
}