import type { NextConfig } from "next";

// cacheComponents is intentionally disabled: every page in this app depends on the
// authenticated user and their market scope, so prerendering adds no value and
// risks caching sensitive, per-user content. Rendering is fully dynamic.
const nextConfig: NextConfig = {
  serverExternalPackages: ["pg", "unpdf", "mammoth"],
  poweredByHeader: false,
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Frame-Options", value: "DENY" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
        ],
      },
    ];
  },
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
