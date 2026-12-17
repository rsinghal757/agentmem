import type { NextConfig } from "next";
import { assertE2eHooksAllowedForBuild } from "./src/lib/build/assert-e2e-hooks-allowed";
import { resolveSwBuildId } from "./src/lib/pwa/sw-build-id";

// Fail loud if NEXT_PUBLIC_E2E_* would bake into a client bundle incorrectly.
assertE2eHooksAllowedForBuild();

const nextConfig: NextConfig = {
  env: {
    NEXT_PUBLIC_SW_BUILD_ID: resolveSwBuildId(),
  },
};

export default nextConfig;