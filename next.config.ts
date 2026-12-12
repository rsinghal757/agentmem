import type { NextConfig } from "next";
import { resolveSwBuildId } from "./src/lib/pwa/sw-build-id";

const nextConfig: NextConfig = {
  env: {
    NEXT_PUBLIC_SW_BUILD_ID: resolveSwBuildId(),
  },
};

export default nextConfig;