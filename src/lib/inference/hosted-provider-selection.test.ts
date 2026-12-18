import { describe, expect, test } from "bun:test";
import { resolveHostedProviderIdForModeSwitch } from "./hosted-provider-selection";

/**
 * FAIL-on-413991d: after mvp-15 step 10 Save BYOK (chutes), Hosted switch kept
 * providerId=`chutes`. Acceptance bake has no CHUTES_API_KEY → hosted Save of
 * chutes returns PROVIDER_UNAVAILABLE → client mode stays `byok` → chat hits
 * https://llm.chutes.ai/v1/chat/completions (401 Invalid token) instead of the
 * acceptance stub. See push CI run 50249230599.
 */
describe("resolveHostedProviderIdForModeSwitch (acceptance BYOK→Hosted)", () => {
  test("FAIL-on-413991d: does not keep unavailable chutes after BYOK when acceptance is available", () => {
    const next = resolveHostedProviderIdForModeSwitch({
      currentProviderId: "chutes",
      catalogue: {
        defaultProviderId: "acceptance",
        providers: [
          { id: "acceptance", available: true },
          { id: "chutes", available: false },
          { id: "openrouter", available: false },
        ],
      },
    });
    expect(next).toBe("acceptance");
  });

  test("keeps current provider when it is already available", () => {
    expect(
      resolveHostedProviderIdForModeSwitch({
        currentProviderId: "openrouter",
        catalogue: {
          defaultProviderId: "acceptance",
          providers: [
            { id: "acceptance", available: true },
            { id: "openrouter", available: true },
          ],
        },
      }),
    ).toBe("openrouter");
  });

  test("falls back to first available when default is also unavailable", () => {
    expect(
      resolveHostedProviderIdForModeSwitch({
        currentProviderId: "chutes",
        catalogue: {
          defaultProviderId: "openrouter",
          providers: [
            { id: "acceptance", available: true },
            { id: "openrouter", available: false },
            { id: "chutes", available: false },
          ],
        },
      }),
    ).toBe("acceptance");
  });
});
