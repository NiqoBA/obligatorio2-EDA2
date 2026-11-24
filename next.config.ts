import type { NextConfig } from "next";

// cacheComponents is intentionally disabled: every page in this app depends on the
// authenticated user and their market scope, so prerendering adds no value and
// risks caching sensitive, per-user content. Rendering is fully dynamic.
const nextConfig: NextConfig = {
  serverExternalPackages: ["pg", "unpdf", "mammoth"],
  poweredByHeader: false,
  // Routes renamed in the UX integration sprint (keep old links working).
  async redirects() {
    return [
      { source: "/documents", destination: "/gerente/conocimiento", permanent: false },
      { source: "/documents/:id", destination: "/gerente/conocimiento/:id", permanent: false },
      { source: "/cards", destination: "/gerente/fichas", permanent: false },
      { source: "/cards/:id/edit", destination: "/fichas/:id/editar", permanent: false },
      { source: "/cards/:id", destination: "/fichas/:id", permanent: false },
      { source: "/search", destination: "/busqueda", permanent: false },
      { source: "/references", destination: "/gerente/conocimiento/referencias", permanent: false },
    ];
  },
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Frame-Options", value: "DENY" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "Permissions-Policy", value: "camera=(), microphone=(self), geolocation=()" },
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
