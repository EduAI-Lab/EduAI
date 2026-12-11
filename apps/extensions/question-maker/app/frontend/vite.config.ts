import path from "node:path";
import { fileURLToPath } from "node:url";

import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import type { Plugin } from "vite";
import { defineConfig } from "vitest/config";
import tsconfigPaths from "vite-tsconfig-paths";

// Relative, not `@eduai/ui/theme-bootstrap`: the config bundler leaves package
// imports to Node, which cannot load the package's TypeScript source.
import { THEME_BOOTSTRAP_SCRIPT } from "../../../../../packages/ui/src/lib/theme-bootstrap";

const frontendDir = path.dirname(fileURLToPath(import.meta.url));
const extensionRoot = path.resolve(frontendDir, "../..");
// frontendDir is <repo>/apps/extensions/question-maker/app/frontend, so the repo
// root is five levels up. Without the true root here, `server.fs.allow` excludes
// the hoisted root `node_modules`, and /@fs requests for the self-hosted Outfit
// woff2 files hit "outside of Vite serving allow list" (403) — QM then renders a
// fallback font in dev while Core/AI Tutor do not (#1575).
const monorepoRoot = path.resolve(frontendDir, "../../../../..");

/**
 * Puts the shared theme no-flash script (light by default, cross-app cookie
 * first) at the top of <head>, the same script Core and AI Tutor render, so
 * the three apps cannot drift apart again (#2356).
 */
const themeBootstrap: Plugin = {
  name: "eduai-theme-bootstrap",
  transformIndexHtml: () => [
    { tag: "script", children: THEME_BOOTSTRAP_SCRIPT, injectTo: "head-prepend" },
  ],
};

export default defineConfig({
  plugins: [themeBootstrap, tailwindcss(), react(), tsconfigPaths()],
  css: {
    devSourcemap: false,
  },
  resolve: {
    alias: {
      "@": path.resolve(frontendDir, "./src"),
    },
    dedupe: ["react", "react-dom"],
  },
  envDir: extensionRoot,
  envPrefix: "VITE_",
  server: {
    port: 5173,
    host: "0.0.0.0",
    // Explicit hosts only — avoid `allowedHosts: true` (DNS rebinding risk).
    allowedHosts: ["localhost", "127.0.0.1", "dev.questionmaker.eduai.ok.ubc.ca"],
    fs: {
      allow: [monorepoRoot],
    },
  },
  test: {
    clearMocks: true,
    environment: "jsdom",
    setupFiles: ["./src/tests/vitest.setup.ts"],
    passWithNoTests: true,
  },
});
