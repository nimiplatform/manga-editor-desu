# Manga Editor Desu!

Manga Editor Desu! adapted for Nimi Desktop and Hosted Web. Lay out multi-page manga and comic pages with 69 panel templates, knife panel slicing, 48 speech bubble styles, vertical and horizontal lettering, screentones, pen brushes, filters, and print-DPI export—enhanced with Nimi AI scriptwriting, optional panel illustration generation, and Nimi PC project archiving.

## First steps

1. Open the app to land directly in the Fabric.js manga studio workspace—no sign-in is required for panel templates, speech bubbles, lettering, brushes, screentones, multi-page editing, or local `.lz4`, PNG, and SVG export.
2. Pick a portrait or landscape panel template from the left sidebar, drag images into panels, add speech bubbles, or draw directly with brushes and screentones.
3. Click **Nimi AI Studio** in the top navigation bar to open the collapsible AI drawer:
   - **Script & Dialogue (`writer`)**: Generate panel breakdowns, speech-bubble dialogue, sound effects (SFX), or Japanese/English/Chinese manga translations with streaming output, cancel support, and one-click **Insert Text Bubble** onto the active canvas.
   - **Panel Artwork (`artist`, optional)**: Generate manga or comic panel illustrations from a prompt, preview and download PNGs, and click **Insert into Panel / Canvas** to place artwork straight into the selected panel frame or onto the canvas.
4. Open **File -> Nimi PC Projects** (or the **Projects** tab in the Nimi drawer) to save full multi-page `.lz4` manga projects to your Nimi PC and reopen them across sessions.

## Models and configuration

All AI routing and credentials are managed in Nimi Center on your Nimi PC. This app never asks for or stores third-party provider API keys for Nimi AI features.

- **AI Manga Script & Dialogue (`writer`, required for AI text):** Powers streaming panel scripts, speech-bubble dialogue writing/polishing, SFX suggestions, and JP/EN/ZH dialogue translation.
- **AI Panel Artwork (`artist`, optional):** Powers on-demand `image.generate` manga panel illustrations. Leave unset if you only need lettering, layout, and scriptwriting.

## Data handling and storage

- **Guest preview (before connecting Nimi):** Canvas work, local `.lz4` / PNG / SVG exports, settings, and browser auto-save (`IndexedDB` via `localforage`) stay strictly on your local browser. Nothing is uploaded to Nimi PC until you connect and save explicitly.
- **Nimi PC Saved Manga Projects (when connected):** Saving a project writes the full compressed multi-page archive (including embedded panel images, layers, speech bubbles, and history) to Nimi PC Runtime managed asset storage (`storage.assets`) with SHA-256 verification and an atomic index (`manga-editor-desu/v1/projects-index.json`), avoiding 256 KiB JSON document limits.
- **Guest-draft isolation:** Browser auto-saves stay strictly in your local browser and are never silently merged into an authenticated account's Nimi PC project archive; use **Save to Nimi PC** explicitly whenever you want to archive your active project to your Nimi PC.
- **Sign-out, revocation, or account switch:** Active AI streams and image generation jobs are canceled immediately, temporary artwork previews are revoked, and cached authenticated Nimi PC project listings are cleared from memory.

## Known limitations

- **Active session execution:** Canvas rendering, export, and AI generation run in your active window; reloading or closing the page stops in-flight AI jobs.
- **Separate Desktop and Web partitions:** Desktop (`managed-web`) and Hosted Web (`web`) use separate Nimi Runtime registrations. Export standard `.lz4` project files to transfer projects between partitions or upstream Manga Editor Desu!.
- **Offline state:** When disconnected from Nimi PC, Nimi PC project actions clearly report the disconnected state and never claim a save succeeded; local `.lz4`, PNG, and SVG downloads remain available at all times.

## Help and source

- Nimi adaptation repository: https://github.com/nimiplatform/manga-editor-desu
- Issue tracker and support: [Nimi Issues](https://github.com/nimiplatform/nimi/issues)
- Upstream project (GPL-3.0): https://github.com/new-sankaku/manga-editor-desu
