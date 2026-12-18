import "./studio.css";
import { initNimiLifecycle } from "./runtime";
import { nimiMangaStudio } from "./studio-ui";

function bootstrapNimiMangaEditor(): void {
  // Passive startup: attaches to <nimi-shell> silently without ever prompting or blocking guest preview.
  initNimiLifecycle();
  nimiMangaStudio.mount();
}

if (typeof document !== "undefined") {
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", bootstrapNimiMangaEditor, { once: true });
  } else {
    bootstrapNimiMangaEditor();
  }
}
