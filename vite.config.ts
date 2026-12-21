import { cpSync, existsSync, mkdirSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { nimiAppVitePlugin } from "@nimiplatform/app-tools/vite";
import { defineConfig, type Plugin } from "vite";

const repoRoot = dirname(fileURLToPath(import.meta.url));
const UPSTREAM_DOCS_BASE = "https://new-sankaku.github.io/manga-editor-desu/";

/**
 * Exact fonts referenced by `css/common.css` (@font-face rules) plus license files.
 * Excludes unreferenced/Google-Fonts-hosted TTF/OTF files so the Desktop managed-web
 * package stays comfortably under the 64 MiB unpacked limit.
 */
const REFERENCED_FONT_FILES = [
  "readme.txt",
  "851CHIKARA-YOWAKU_002.ttf",
  "851H-kktt_004.ttf",
  "851CHIKARA-DZUYOKU_kanaB_004.ttf",
  "851MkPOP_101/851MkPOP_101.ttf",
  "ChalkJP_3/Chalk-JP.otf",
  "ChalkJP_3/OFL.txt",
  "ChalkJP_3/readme.txt"
];

/**
 * Replaces regex matches outside HTML comments (`<!-- ... -->`) so commented-out
 * upstream tags are never touched or turned into nested comments.
 */
function replaceOutsideHtmlComments(
  html: string,
  pattern: RegExp,
  replacer: (match: string) => string
): string {
  return html.replace(/<!--[\s\S]*?-->/g, comment => `\0COMMENT_START${comment}\0COMMENT_END`)
    .split(/(\0COMMENT_START[\s\S]*?\0COMMENT_END)/)
    .map(part => {
      if (part.startsWith("\0COMMENT_START")) {
        return part.slice("\0COMMENT_START".length, -"\0COMMENT_END".length);
      }
      return part.replace(pattern, replacer);
    })
    .join("");
}

/**
 * Curated upstream static asset copy + HTML cleanup for Nimi Desktop (`managed-web`)
 * and Hosted Web (`web`) builds.
 *
 * Manga Editor Desu! loads ~200 classic non-module scripts, ordered CSS files,
 * dynamic SVG template bundles (`js/svg/*.js`), and LZ4/Fabric.js runtimes via
 * relative paths. Preserving those files at their exact relative paths keeps 100%
 * of upstream behavior intact while excluding non-runtime bloat (`imgPromptHelper`
 * SD tag thumbnails, README previews, offline manuals, Google Analytics, and
 * unreferenced fonts) to stay well within Nimi Desktop package limits.
 */
function createMangaEditorUpstreamPlugins(outDir: string, isWebCarrier: boolean): Plugin[] {
  const stashedTags: string[] = [];

  const preAndCopyPlugin: Plugin = {
    name: "manga-editor-upstream-assets",
    transformIndexHtml: {
      order: "pre",
      handler(html, ctx) {
        stashedTags.length = 0;

        let next = html
          // Disable PWA manifest in Nimi Desktop & Hosted Web shells.
          .replace(/<link\s+rel="manifest"[^>]*>\s*/gi, "")
          // Strip Google Analytics external loader and inline tracker.
          .replace(/<script\s+async\s+src="third\/GoogleAnalytics\/googleAnalytics\.js"><\/script>\s*/gi, "")
          .replace(
            /\/\/ ========== Analytics ==========[\s\S]*?(?=\s*<\/script>)/i,
            "// Analytics disabled in Nimi build.\n        function gtag() {}\n        function trackCustomEvent() {}\n"
          )
          // Point external docs/help links to upstream docs:
          // - Hosted Web (`routing_mode: spa`) rewrites all `html/*` external help/legal links so no extra `.html` pages are shipped.
          // - Desktop (`managed-web`) rewrites only heavy offline manuals (`Minual`, `API_Help`) to keep package size lean.
          .replace(
            isWebCarrier ? /href="(html\/[^"]+)"/gi : /href="(html\/(?:Minual|API_Help)\/[^"]+)"/gi,
            `href="${UPSTREAM_DOCS_BASE}$1"`
          )
          // Mark Nimi mode before any classic script runs (guards Service Worker & local AI heartbeat polling).
          .replace(
            /<head>/i,
            "<head>\n    <script>window.__NIMI_MODE__ = true;</script>"
          );

        // During production builds, stash upstream classic stylesheet links and classic
        // `<script src="(js|third)/...">` tags outside HTML comments so Vite's Rollup
        // HTML pipeline does not reorder CSS, duplicate 24.5 MiB of fonts, or warn on
        // classic non-module scripts.
        if (!ctx.server) {
          next = replaceOutsideHtmlComments(
            next,
            /<link\s+[^>]*href="(?:css|third)\/[^"]+"[^>]*>|<script\s+[^>]*src="(?:js|third)\/[^"]+"[^>]*>\s*<\/script>/gi,
            match => {
              const idx = stashedTags.push(match) - 1;
              return `<template data-nimi-upstream-tag="${idx}"></template>`;
            }
          );
        }

        return next;
      }
    },
    // Run in `writeBundle` (`order: "pre"`, sequential) so all curated upstream assets exist
    // inside `outDir` BEFORE `nimiAppVitePlugin` packs `NIMI_WEB_ARCHIVE` in its `writeBundle` hook.
    writeBundle: {
      order: "pre",
      sequential: true,
      handler() {
        const copyDir = (rel: string, filter?: (src: string) => boolean) => {
          const src = resolve(repoRoot, rel);
          if (!existsSync(src)) return;
          cpSync(src, resolve(outDir, rel), {
            recursive: true,
            force: true,
            ...(filter ? { filter } : {})
          });
        };

        const copyFile = (rel: string) => {
          const src = resolve(repoRoot, rel);
          if (!existsSync(src)) return;
          const dst = resolve(outDir, rel);
          mkdirSync(dirname(dst), { recursive: true });
          cpSync(src, dst, { force: true });
        };

        copyDir("css");
        copyDir("js");
        copyDir("json_js");
        // Exclude stray upstream scratch HTML demo (`02_images_svg/Cursor/aaa.html`).
        copyDir("02_images_svg", src => !/\.html?$/i.test(src));

        // Exclude heavy SD tag preview gallery (30 MB) and GitHub README preview PNGs (4 MB).
        const excludedImageDirs = [
          resolve(repoRoot, "03_images/imgPromptHelper"),
          resolve(repoRoot, "03_images/PagePreview")
        ];
        copyDir(
          "03_images",
          src => !excludedImageDirs.some(dir => src === dir || src.startsWith(`${dir}\\`) || src.startsWith(`${dir}/`))
        );

        // Exclude GoogleAnalytics vendor bundle.
        const excludedThirdDirs = [resolve(repoRoot, "third/GoogleAnalytics")];
        copyDir(
          "third",
          src => !excludedThirdDirs.some(dir => src === dir || src.startsWith(`${dir}\\`) || src.startsWith(`${dir}/`))
        );

        // Hosted Web declares `routing_mode: spa`, so ship only `index.html` and link docs upstream.
        // Desktop (`managed-web`) keeps lightweight offline docs/legal pages while excluding heavy manuals (16.7 MB).
        if (!isWebCarrier) {
          const excludedHtmlDirs = [
            resolve(repoRoot, "html/Minual"),
            resolve(repoRoot, "html/API_Help"),
            resolve(repoRoot, "html/mockup")
          ];
          copyDir(
            "html",
            src => !excludedHtmlDirs.some(dir => src === dir || src.startsWith(`${dir}\\`) || src.startsWith(`${dir}/`))
          );
        }

        // Copy only the 5 actually referenced bundled fonts + license notices.
        for (const relFont of REFERENCED_FONT_FILES) {
          copyFile(join("font", relFont));
        }

        copyFile("favicon.ico");
        copyFile("favicon.svg");

        // Ensure service-worker.js is never shipped into Nimi managed-web/web payloads.
        const swDst = resolve(outDir, "service-worker.js");
        if (existsSync(swDst)) rmSync(swDst, { force: true });
      }
    }
  };

  const restoreTagsPlugin: Plugin = {
    name: "manga-editor-restore-upstream-tags",
    apply: "build",
    transformIndexHtml: {
      order: "post",
      handler(html) {
        return html.replace(/<template data-nimi-upstream-tag="(\d+)"><\/template>/g, (_m, rawIdx: string) => {
          const idx = Number(rawIdx);
          return stashedTags[idx] ?? "";
        });
      }
    }
  };

  return [preAndCopyPlugin, restoreTagsPlugin];
}

export default defineConfig(({ mode }) => {
  const isWebRelease = mode === "web-release";
  const isWebCarrier =
    mode === "web" || isWebRelease || process.env.NIMI_APP_CARRIER === "web";
  const outDir = resolve(repoRoot, isWebCarrier ? "dist-web" : "dist/renderer");

  return {
    root: repoRoot,
    ...(isWebRelease ? {} : { base: "./" }),
    publicDir: false,
    plugins: [
      nimiAppVitePlugin({
        root: repoRoot,
        ...(isWebCarrier ? { env: { NIMI_APP_CARRIER: "web" } } : {})
      }),
      ...createMangaEditorUpstreamPlugins(outDir, isWebCarrier)
    ],
    define: {
      "import.meta.env.VITE_NIMI_MODE": JSON.stringify("1")
    },
    server: {
      host: "127.0.0.1",
      port: 4412,
      strictPort: true
    },
    build: {
      outDir,
      ...(isWebRelease ? {} : { assetsDir: "assets" }),
      emptyOutDir: true
    }
  };
});
