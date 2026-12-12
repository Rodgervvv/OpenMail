import type { NextConfig } from "next";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

// GitHub Pages serves the project site at /<repo>/, so every URL Next emits
// (scripts, styles, images) must be prefixed or the deployed page 404s.
const isGithubPages = process.env.GITHUB_PAGES === "true";

const nextConfig: NextConfig = {
  output: "export",
  images: { unoptimized: true },
  trailingSlash: true,
  // Pin the workspace root: the repo has a second lockfile in the parent
  // (the Electron app), and Next otherwise guesses the wrong directory.
  turbopack: { root: dirname(fileURLToPath(import.meta.url)) },
  ...(isGithubPages ? { basePath: "/OpenMail", assetPrefix: "/OpenMail" } : {}),
};

export default nextConfig;
