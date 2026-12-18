/**
 * When switching credential mode to Hosted, the UI may still hold a BYOK-only
 * provider id (e.g. `chutes` after Save BYOK). Hosted Save of an unavailable
 * provider returns PROVIDER_UNAVAILABLE and never flips client inference mode
 * off `byok`, so chat keeps sending BYOK headers to the real provider.
 *
 * Pick an available hosted catalogue entry (prefer current, then default, then
 * first available) so Hosted Save can succeed.
 */
export function resolveHostedProviderIdForModeSwitch(input: {
  currentProviderId: string;
  catalogue: {
    defaultProviderId: string;
    providers: ReadonlyArray<{ id: string; available: boolean }>;
  };
}): string {
  const { currentProviderId, catalogue } = input;
  const current = catalogue.providers.find((p) => p.id === currentProviderId);
  if (current?.available) {
    return currentProviderId;
  }
  const preferredDefault = catalogue.providers.find(
    (p) => p.id === catalogue.defaultProviderId && p.available,
  );
  if (preferredDefault) {
    return preferredDefault.id;
  }
  const firstAvailable = catalogue.providers.find((p) => p.available);
  return firstAvailable?.id ?? catalogue.defaultProviderId;
}
