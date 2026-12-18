import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // next dev blocks every address but localhost: allow the public one too (a tunnel, to test from a phone)
  allowedDevOrigins: process.env.APP_URL ? [new URL(process.env.APP_URL).hostname] : [],
  cacheComponents: true,
  partialPrefetching: true,
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
