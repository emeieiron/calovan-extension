import fs from "node:fs";
import path from "node:path";
import esbuild from "esbuild";
import { build as viteBuild } from "vite";
import react from "@vitejs/plugin-react";

const root = process.cwd();
const distDir = path.join(root, "dist");

fs.rmSync(distDir, { recursive: true, force: true });
fs.mkdirSync(distDir, { recursive: true });

// 1. Build HTML extension pages (popup, sidepanel, offscreen, mic-permission, pip, passkey-auth) via Vite
await viteBuild({
  root,
  configFile: false,
  base: "./",
  plugins: [react()],
  publicDir: "public",
  build: {
    outDir: distDir,
    emptyOutDir: false,
    sourcemap: false,
    target: "chrome120",
    rollupOptions: {
      input: {
        popup: path.join(root, "popup.html"),
        sidepanel: path.join(root, "sidepanel.html"),
        offscreen: path.join(root, "offscreen.html"),
        "mic-permission": path.join(root, "mic-permission.html"),
        "passkey-auth": path.join(root, "passkey-auth.html"),
        pip: path.join(root, "pip.html"),
      },
      output: {
        entryFileNames: "assets/[name].js",
        chunkFileNames: "assets/[name]-[hash].js",
        assetFileNames: "assets/[name]-[hash][extname]",
      },
    },
  },
});

// 2. Build Background Service Worker as self-contained ES module
await esbuild.build({
  entryPoints: [path.join(root, "src/background/serviceWorker.ts")],
  outfile: path.join(distDir, "background.js"),
  bundle: true,
  format: "esm",
  platform: "browser",
  target: ["chrome120"],
  minify: true,
});

// 3. Build Content Script (React Shadow DOM overlay) as self-contained IIFE
await esbuild.build({
  entryPoints: [path.join(root, "src/content/index.tsx")],
  outfile: path.join(distDir, "content.js"),
  bundle: true,
  format: "iife",
  platform: "browser",
  target: ["chrome120"],
  jsx: "automatic",
  minify: true,
  loader: {
    ".css": "text",
  },
  define: {
    "process.env.NODE_ENV": '"production"',
  },
});

// 4. Build MAIN-world read-only page bridge as self-contained IIFE
await esbuild.build({
  entryPoints: [path.join(root, "src/content/pageBridge.ts")],
  outfile: path.join(distDir, "page-bridge.js"),
  bundle: true,
  format: "iife",
  platform: "browser",
  target: ["chrome120"],
  minify: true,
});

// 5. Build Option 1 Companion Signer MAIN-world bridge & isolated content script
await esbuild.build({
  entryPoints: [path.join(root, "src/content/signerBridge.ts")],
  outfile: path.join(distDir, "signer-bridge.js"),
  bundle: true,
  format: "iife",
  platform: "browser",
  target: ["chrome120"],
  minify: true,
});

await esbuild.build({
  entryPoints: [path.join(root, "src/content/signerContent.ts")],
  outfile: path.join(distDir, "signer-content.js"),
  bundle: true,
  format: "iife",
  platform: "browser",
  target: ["chrome120"],
  minify: true,
});

// 6. Build on-demand cross-tab floating room overlay as self-contained IIFE
await esbuild.build({
  entryPoints: [path.join(root, "src/content/floatingOverlay.ts")],
  outfile: path.join(distDir, "floating-overlay.js"),
  bundle: true,
  format: "iife",
  platform: "browser",
  target: ["chrome120"],
  minify: true,
});

console.log("Calovan Live Chrome Extension built cleanly to dist/");
