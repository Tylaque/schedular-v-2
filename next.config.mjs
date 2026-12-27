/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  // Load exceljs from node_modules at runtime: bundling it fails on an optional
  // AWS dependency of unzipper that this app never uses.
  serverExternalPackages: ["exceljs"],
  images: {
    unoptimized: true,
  },
  headers: async () => [
    {
      source: "/(.*)",
      headers: [
        {
          key: "X-Content-Type-Options",
          value: "nosniff",
        },
        {
          key: "X-Frame-Options",
          value: "DENY",
        },
        {
          key: "Referrer-Policy",
          value: "strict-origin-when-cross-origin",
        },
        {
          key: "Permissions-Policy",
          value: "camera=(), microphone=(), geolocation=()",
        },
        {
          key: "Content-Security-Policy",
          value: [
            "default-src 'self'",
            // 'unsafe-inline' required for Next.js hydration/routing scripts.
            // 'unsafe-eval' is only added in development: the Next.js dev
            // Fast Refresh runtime instantiates modules via eval. Production
            // builds never use eval, so production stays 'unsafe-inline'-only.
            process.env.NODE_ENV === "development"
              ? "script-src 'self' 'unsafe-inline' 'unsafe-eval'"
              : "script-src 'self' 'unsafe-inline'",
            // 'unsafe-inline' required for Tailwind CSS class-based styles
            // that Next.js injects as <style> tags during hydration.
            "style-src 'self' 'unsafe-inline'",
            "img-src 'self' data: blob:",
            "font-src 'self'",
            "connect-src 'self'",
            "frame-ancestors 'none'",
            "base-uri 'self'",
            "form-action 'self'",
          ].join("; "),
        },
      ],
    },
  ],
};

export default nextConfig;
