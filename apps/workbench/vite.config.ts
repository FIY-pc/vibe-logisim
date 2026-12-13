import { defineConfig, normalizePath } from "vite";
import { fileURLToPath } from "node:url";
import { brandIcon, brandName } from "./brand";
import react from "@vitejs/plugin-react";
import { createRequire } from "node:module";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { pdfViewerFiles } from "../../scripts/workbench/pdf-viewer.mts";
// Serve the same offline PDF resources in development and packaged builds.
const pdfVersion = createRequire(import.meta.url)(
  "pdfjs-dist/package.json",
).version;
const pdfFiles = await pdfViewerFiles(
  path.resolve(import.meta.dirname, "../.."),
  pdfVersion,
);
export default defineConfig({
  // Lazy readers must not trigger a dependency reload halfway through adding a reference.
  optimizeDeps: {
    include: [
      "pptx-react-viewer",
      "pptx-react-viewer/i18n/zh-CN",
      "ooxml-core/pptx",
      "ooxml-ui/pptx",
    ],
  },
  plugins: [
    react(),
    {
      name: "workbench-brand",
      transformIndexHtml: {
        // Let Vite fingerprint the same SVG that the title bar uses.
        order: "pre",
        handler() {
          const href = normalizePath(
            path.relative(import.meta.dirname, fileURLToPath(brandIcon)),
          );
          return [
            { tag: "title", children: brandName },
            {
              tag: "link",
              attrs: { rel: "icon", type: "image/svg+xml", href },
            },
          ];
        },
      },
    },
    {
      name: "offline-pdf-resources",
      configureServer(server) {
        server.middlewares.use((req, res, next) => {
          const file = pdfFiles.get((req.url || "").split("?")[0].slice(1));
          if (!file) return next();
          readFile(file)
            .then((bytes) => {
              res.setHeader(
                "Content-Type",
                (
                  {
                    ".wasm": "application/wasm",
                    ".html": "text/html; charset=utf-8",
                    ".mjs": "text/javascript",
                    ".css": "text/css",
                    ".json": "application/json",
                    ".svg": "image/svg+xml",
                    ".png": "image/png",
                    ".ftl": "text/plain; charset=utf-8",
                  } as Record<string, string>
                )[path.extname(file)] || "application/octet-stream",
              );
              res.end(bytes);
            })
            .catch(next);
        });
      },
      async generateBundle() {
        for (const [fileName, file] of pdfFiles)
          this.emitFile({
            type: "asset",
            fileName,
            source: await readFile(file),
          });
      },
    },
  ],
  // Follow the host's port so several previews can run side by side.
  server: {
    proxy: {
      "/api": `http://127.0.0.1:${process.env.VIBE_WORKBENCH_PORT || "8793"}`,
    },
  },
  clearScreen: false,
});
