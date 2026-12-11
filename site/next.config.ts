import type { NextConfig } from "next";

// GitHub Pages serves the project site at /<repo>/, so every URL Next emits
// (scripts, styles, images) must be prefixed or the deployed page 404s.
const isGithubPages = process.env.GITHUB_PAGES === "true";

const nextConfig: NextConfig = {
  output: "export",
  images: { unoptimized: true },
  trailingSlash: true,
  ...(isGithubPages ? { basePath: "/OpenMail", assetPrefix: "/OpenMail" } : {}),
};

export default nextConfig;
