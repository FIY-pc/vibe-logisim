import { decodeBase64 } from "./binary";
import type { PDFDocumentProxy } from "pdfjs-dist";

// The reference picker and the viewer use the same pinned offline files.
// Keep this as a browser import so the bundler does not emit another copy.
const source = "/pdf-viewer/build/pdf.mjs";

/** Opens a base64 PDF with the bundled worker, character maps and fonts. */
export async function openPdf(data: string): Promise<PDFDocumentProxy> {
  const { GlobalWorkerOptions, getDocument }: typeof import("pdfjs-dist") =
    await import(/* @vite-ignore */ source);
  GlobalWorkerOptions.workerSrc = "/pdf-viewer/build/pdf.worker.mjs";
  return getDocument({
    cMapUrl: "/pdf-viewer/web/cmaps/",
    cMapPacked: true,
    standardFontDataUrl: "/pdf-viewer/web/standard_fonts/",
    wasmUrl: "/pdf-viewer/web/wasm/",
    iccUrl: "/pdf-viewer/web/iccs/",
    data: decodeBase64(data),
  }).promise;
}

export async function pageText(pdf: PDFDocumentProxy, page: number) {
  const contents = await (await pdf.getPage(page)).getTextContent();
  return contents.items
    .map((item) => ("str" in item ? item.str + (item.hasEOL ? "\n" : " ") : ""))
    .join("");
}
