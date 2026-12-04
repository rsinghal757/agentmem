import type { NextConfig } from "next";
import { SW_BUILD_ID } from "./src/lib/pwa/generated-sw-build-id";

const nextConfig: NextConfig = {
  env: {
    NEXT_PUBLIC_SW_BUILD_ID: SW_BUILD_ID,
  },
};

export default nextConfig;
