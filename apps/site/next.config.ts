import type { NextConfig } from "next";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

const nextConfig: NextConfig = {
  output: "export",
  images: { unoptimized: true },
  trailingSlash: true,
  // Pin the workspace root: the repo has a second lockfile in the parent
  // (the Electron app), and Next otherwise guesses the wrong directory.
  turbopack: { root: dirname(fileURLToPath(import.meta.url)) },
};

export default nextConfig;
