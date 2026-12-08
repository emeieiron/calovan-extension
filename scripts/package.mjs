#!/usr/bin/env node
/**
 * Verifies the built MV3 extension in dist/ and packages deterministic release
 * zip archives plus SHA-256 checksums for GitHub Releases and Chrome Load Unpacked.
 */
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const SEMVER_CHROME_RE = /^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$/;

const REQUIRED_HTML_PAGES = [
  "popup.html",
  "sidepanel.html",
  "offscreen.html",
  "mic-permission.html",
  "passkey-auth.html",
  "pip.html",
];

const REQUIRED_RUNTIME_SCRIPTS = ["floating-overlay.js"];

const FORBIDDEN_SEGMENTS = new Set([".git", "node_modules", "__MACOSX"]);
const FORBIDDEN_BASENAMES = new Set([
  ".DS_Store",
  "Thumbs.db",
  ".env",
  "CHROMEWEBSTORE.md",
]);
const FORBIDDEN_EXTENSIONS = new Set([".map", ".pem", ".crx", ".zip"]);

export function validateExtensionVersion(version, label = "version") {
  if (typeof version !== "string" || !SEMVER_CHROME_RE.test(version)) {
    throw new Error(
      `Invalid ${label} "${String(version)}": expected SemVer X.Y.Z without leading zeros.`,
    );
  }
  const parts = version.split(".").map(Number);
  if (parts.some((n) => !Number.isInteger(n) || n < 0 || n > 65535)) {
    throw new Error(
      `Invalid ${label} "${version}": Chrome manifest version components must be between 0 and 65535.`,
    );
  }
  return version;
}

export function collectManifestAssetPaths(manifest) {
  const paths = new Set();

  const add = (value) => {
    if (typeof value === "string" && value.trim()) {
      paths.add(value.trim());
    }
  };

  if (manifest.icons && typeof manifest.icons === "object") {
    for (const iconPath of Object.values(manifest.icons)) add(iconPath);
  }

  if (manifest.action && typeof manifest.action === "object") {
    add(manifest.action.default_popup);
    if (typeof manifest.action.default_icon === "string") {
      add(manifest.action.default_icon);
    } else if (
      manifest.action.default_icon &&
      typeof manifest.action.default_icon === "object"
    ) {
      for (const iconPath of Object.values(manifest.action.default_icon)) {
        add(iconPath);
      }
    }
  }

  if (manifest.side_panel && typeof manifest.side_panel === "object") {
    add(manifest.side_panel.default_path);
  }

  if (manifest.background && typeof manifest.background === "object") {
    add(manifest.background.service_worker);
  }

  if (Array.isArray(manifest.content_scripts)) {
    for (const cs of manifest.content_scripts) {
      if (Array.isArray(cs?.js)) {
        for (const jsPath of cs.js) add(jsPath);
      }
      if (Array.isArray(cs?.css)) {
        for (const cssPath of cs.css) add(cssPath);
      }
    }
  }

  if (Array.isArray(manifest.web_accessible_resources)) {
    for (const entry of manifest.web_accessible_resources) {
      if (Array.isArray(entry?.resources)) {
        for (const res of entry.resources) {
          if (typeof res === "string" && !res.includes("*")) add(res);
        }
      }
    }
  }

  return [...paths].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

function assertSafeRelativeFile(distDir, relPath, context) {
  if (path.isAbsolute(relPath)) {
    throw new Error(`${context} references absolute path "${relPath}"`);
  }
  const resolved = path.resolve(distDir, relPath);
  const rel = path.relative(distDir, resolved);
  if (rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new Error(`${context} escapes dist/: "${relPath}"`);
  }
  if (!fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) {
    throw new Error(`${context} references missing file "${relPath}"`);
  }
}

function collectDistFiles(distDir) {
  const files = [];

  function walk(currentDir, relPrefix) {
    const entries = fs.readdirSync(currentDir, { withFileTypes: true });
    for (const entry of entries) {
      const name = entry.name;
      if (
        FORBIDDEN_SEGMENTS.has(name) ||
        FORBIDDEN_BASENAMES.has(name) ||
        name.startsWith(".env.")
      ) {
        throw new Error(
          `Forbidden artifact found in dist/: ${relPrefix ? `${relPrefix}/${name}` : name}`,
        );
      }

      const fullPath = path.join(currentDir, name);
      const relPath = relPrefix ? `${relPrefix}/${name}` : name;

      if (entry.isDirectory()) {
        walk(fullPath, relPath);
      } else if (entry.isFile()) {
        const ext = path.extname(name).toLowerCase();
        if (FORBIDDEN_EXTENSIONS.has(ext)) {
          throw new Error(`Forbidden file extension in dist/: ${relPath}`);
        }
        files.push(relPath);
      } else {
        throw new Error(`Unsupported non-regular file in dist/: ${relPath}`);
      }
    }
  }

  walk(distDir, "");
  return files.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

function verifyHtmlAssetReferences(distDir, files) {
  const attrRe = /\b(?:src|href)=["']([^"']+)["']/g;
  for (const relPath of files) {
    if (!relPath.endsWith(".html")) continue;
    const html = fs.readFileSync(path.join(distDir, relPath), "utf8");
    const baseDir = path.dirname(relPath);
    for (const match of html.matchAll(attrRe)) {
      const ref = match[1].trim();
      if (
        !ref ||
        ref.startsWith("#") ||
        ref.startsWith("http://") ||
        ref.startsWith("https://") ||
        ref.startsWith("data:") ||
        ref.startsWith("chrome://") ||
        ref.startsWith("mailto:")
      ) {
        continue;
      }
      const cleanRef = ref.split(/[?#]/, 1)[0];
      const joined = baseDir === "." ? cleanRef : path.posix.join(baseDir, cleanRef);
      assertSafeRelativeFile(distDir, joined, `${relPath}`);
    }
  }
}

export function verifyDistDirectory({ rootDir, distDir, expectedVersion = null }) {
  if (!fs.existsSync(distDir) || !fs.statSync(distDir).isDirectory()) {
    throw new Error(`Missing build directory at ${distDir}. Run "npm run build" first.`);
  }

  const distManifestPath = path.join(distDir, "manifest.json");
  if (!fs.existsSync(distManifestPath)) {
    throw new Error(
      `Missing manifest.json at ${distManifestPath}. Run "npm run build" first.`,
    );
  }

  const distManifest = JSON.parse(fs.readFileSync(distManifestPath, "utf8"));
  if (distManifest.manifest_version !== 3) {
    throw new Error(
      `Expected manifest_version 3 in dist/manifest.json, got ${String(distManifest.manifest_version)}.`,
    );
  }

  const version = validateExtensionVersion(distManifest.version, "dist/manifest.json version");

  const pkgPath = path.join(rootDir, "package.json");
  if (fs.existsSync(pkgPath)) {
    const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8"));
    const pkgVersion = validateExtensionVersion(pkg.version, "package.json version");
    if (pkgVersion !== version) {
      throw new Error(
        `Version mismatch: package.json has "${pkgVersion}" while dist/manifest.json has "${version}".`,
      );
    }
  }

  const publicManifestPath = path.join(rootDir, "public", "manifest.json");
  if (fs.existsSync(publicManifestPath)) {
    const publicManifest = JSON.parse(fs.readFileSync(publicManifestPath, "utf8"));
    const publicVersion = validateExtensionVersion(
      publicManifest.version,
      "public/manifest.json version",
    );
    if (publicVersion !== version) {
      throw new Error(
        `Version mismatch: public/manifest.json has "${publicVersion}" while dist/manifest.json has "${version}".`,
      );
    }
  }

  if (expectedVersion !== null) {
    validateExtensionVersion(expectedVersion, "expected version");
    if (version !== expectedVersion) {
      throw new Error(
        `Version mismatch: expected "${expectedVersion}" but dist/manifest.json has "${version}".`,
      );
    }
  }

  for (const assetPath of collectManifestAssetPaths(distManifest)) {
    assertSafeRelativeFile(distDir, assetPath, "manifest.json");
  }

  for (const page of REQUIRED_HTML_PAGES) {
    assertSafeRelativeFile(distDir, page, "required extension page");
  }

  for (const scriptFile of REQUIRED_RUNTIME_SCRIPTS) {
    assertSafeRelativeFile(distDir, scriptFile, "required extension script");
  }

  const files = collectDistFiles(distDir);
  if (!files.includes("manifest.json")) {
    throw new Error("dist/manifest.json was not collected for packaging.");
  }

  verifyHtmlAssetReferences(distDir, files);

  return { version, manifest: distManifest, files };
}

function runZipCommand(cmd, args, options = {}) {
  try {
    return execFileSync(cmd, args, {
      encoding: "utf8",
      stdio: ["pipe", "pipe", "pipe"],
      ...options,
    });
  } catch (err) {
    if (err && typeof err === "object" && err.code === "ENOENT") {
      throw new Error(
        `The "${cmd}" CLI is required to package and verify extension zip archives.`,
      );
    }
    const stderr =
      err && typeof err === "object" && err.stderr ? String(err.stderr).trim() : "";
    throw new Error(
      `"${cmd} ${args.join(" ")}" failed${stderr ? `: ${stderr}` : ""}`,
    );
  }
}

function sha256File(filePath) {
  return crypto.createHash("sha256").update(fs.readFileSync(filePath)).digest("hex");
}

export function packageExtension({
  rootDir = process.cwd(),
  distDir = path.resolve(rootDir, "dist"),
  outDir = path.resolve(rootDir, "release"),
  expectedVersion = null,
} = {}) {
  const resolvedRoot = path.resolve(rootDir);
  const resolvedDist = path.resolve(distDir);
  const resolvedOut = path.resolve(outDir);

  if (resolvedOut === resolvedRoot || resolvedOut === path.parse(resolvedOut).root) {
    throw new Error(`Refusing to clean unsafe output directory: ${resolvedOut}`);
  }

  const { version, files } = verifyDistDirectory({
    rootDir: resolvedRoot,
    distDir: resolvedDist,
    expectedVersion,
  });

  fs.rmSync(resolvedOut, { recursive: true, force: true });
  fs.mkdirSync(resolvedOut, { recursive: true });

  const versionedName = `calovan-extension-${version}.zip`;
  const latestName = "calovan-extension.zip";
  const versionedZipPath = path.join(resolvedOut, versionedName);
  const latestZipPath = path.join(resolvedOut, latestName);

  runZipCommand("zip", ["-q", "-X", "-@", versionedZipPath], {
    cwd: resolvedDist,
    input: `${files.join("\n")}\n`,
  });

  // Verify zip archive integrity, exact flat-root entry list, and manifest payload
  runZipCommand("unzip", ["-t", "-qq", versionedZipPath]);
  const zipEntries = runZipCommand("unzip", ["-Z1", versionedZipPath])
    .split(/\r?\n/)
    .filter(Boolean);

  if (
    zipEntries.length !== files.length ||
    zipEntries.some((entry, idx) => entry !== files[idx])
  ) {
    throw new Error(
      `Packaged zip entries do not match dist/ file list (expected ${files.length}, got ${zipEntries.length}).`,
    );
  }

  const zippedManifest = JSON.parse(
    runZipCommand("unzip", ["-p", versionedZipPath, "manifest.json"]),
  );
  if (zippedManifest.version !== version) {
    throw new Error(
      `Packaged manifest.json version mismatch: expected "${version}", got "${String(zippedManifest.version)}".`,
    );
  }

  fs.copyFileSync(versionedZipPath, latestZipPath);
  runZipCommand("unzip", ["-t", "-qq", latestZipPath]);

  const sha256 = sha256File(versionedZipPath);
  const latestSha256 = sha256File(latestZipPath);
  if (sha256 !== latestSha256) {
    throw new Error("Stable zip alias checksum does not match versioned archive.");
  }

  fs.writeFileSync(
    path.join(resolvedOut, `${versionedName}.sha256`),
    `${sha256}  ${versionedName}\n`,
    "utf8",
  );
  fs.writeFileSync(
    path.join(resolvedOut, `${latestName}.sha256`),
    `${sha256}  ${latestName}\n`,
    "utf8",
  );

  const checksumLines = [
    `${sha256}  ${versionedName}`,
    `${sha256}  ${latestName}`,
  ].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  fs.writeFileSync(
    path.join(resolvedOut, "SHA256SUMS"),
    `${checksumLines.join("\n")}\n`,
    "utf8",
  );

  const zipBytes = fs.statSync(versionedZipPath).size;
  return {
    version,
    fileCount: files.length,
    zipBytes,
    sha256,
    outDir: resolvedOut,
    versionedZipPath,
    latestZipPath,
  };
}

function parseArgs(argv) {
  const args = {
    distDir: path.resolve("dist"),
    outDir: path.resolve("release"),
    expectedVersion: null,
  };

  for (let i = 2; i < argv.length; i++) {
    const flag = argv[i];
    const next = argv[i + 1];
    if (flag === "--dist" && next) {
      args.distDir = path.resolve(next);
      i++;
    } else if (flag === "--out" && next) {
      args.outDir = path.resolve(next);
      i++;
    } else if (flag === "--expected-version" && next) {
      args.expectedVersion = next.trim();
      i++;
    } else {
      throw new Error(`Unknown or incomplete argument: ${flag}`);
    }
  }

  return args;
}

function isDirectRun() {
  if (!process.argv[1]) return false;
  try {
    return (
      import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href
    );
  } catch {
    return import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
  }
}

if (isDirectRun()) {
  const args = parseArgs(process.argv);
  const result = packageExtension(args);
  console.log(
    `Packaged Calovan Extension v${result.version} (${result.fileCount} files, ${result.zipBytes} bytes, sha256=${result.sha256}) -> ${result.outDir}`,
  );
}
