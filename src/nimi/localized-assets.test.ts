import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const repoRoot = resolve(import.meta.dirname, "../..");
const require = createRequire(import.meta.url);

describe("localized static executable dependencies (Masonry & Flag Icons)", () => {
  it("resolves installed masonry-layout and flag-icon-css assets locally", () => {
    const masonryPath = join(
      dirname(require.resolve("masonry-layout/package.json")),
      "dist/masonry.pkgd.min.js"
    );
    expect(existsSync(masonryPath)).toBe(true);

    const flagDir = dirname(require.resolve("flag-icon-css/package.json"));
    expect(existsSync(join(flagDir, "css/flag-icons.min.css"))).toBe(true);
    for (const code of ["us", "jp", "kr", "cn", "fr", "ru", "es", "de"]) {
      expect(existsSync(join(flagDir, `flags/4x3/${code}.svg`))).toBe(true);
    }
  });

  it("removes unpkg.com and cdnjs.cloudflare.com from built desktop and web index.html", () => {
    for (const relDir of ["dist/renderer", "dist-web"]) {
      const outDir = join(repoRoot, relDir);
      const htmlPath = join(outDir, "index.html");
      if (!existsSync(htmlPath)) continue;

      const html = readFileSync(htmlPath, "utf8");
      expect(html).not.toContain("unpkg.com");
      expect(html).not.toContain("cdnjs.cloudflare.com");
      expect(html).toContain('src="third/masonry/masonry.pkgd.min.js"');
      expect(html).toContain('href="third/flag-icon-css/css/flag-icons.min.css"');

      expect(existsSync(join(outDir, "third/masonry/masonry.pkgd.min.js"))).toBe(true);
      expect(existsSync(join(outDir, "third/flag-icon-css/css/flag-icons.min.css"))).toBe(true);
      for (const code of ["us", "jp", "kr", "cn", "fr", "ru", "es", "de"]) {
        expect(existsSync(join(outDir, `third/flag-icon-css/flags/4x3/${code}.svg`))).toBe(true);
      }
    }
  });
});
