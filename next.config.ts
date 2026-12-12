import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  env: {
    NEXT_PUBLIC_SW_BUILD_ID:
      process.env.SW_BUILD_ID ??
      process.env.VERCEL_GIT_COMMIT_SHA?.slice(0, 12) ??
      process.env.GITHUB_SHA?.slice(0, 12) ??
      "local-dev",
  },
};

export default nextConfig;