import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // next dev blocks every address but localhost: allow the public one too (a tunnel, to test from a phone)
  allowedDevOrigins: process.env.APP_URL ? [new URL(process.env.APP_URL).hostname] : [],
  // "npm run chat" sets it: no line for every request (the board asks again every 15 seconds). Errors still show.
  logging: process.env.QUIET_LOGS
    ? { incomingRequests: false, serverFunctions: false, browserToTerminal: "error" }
    : undefined,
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
