/** Runs with the product's Node and relocated dependencies, outside the checkout. */
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { tmpdir } from "node:os";
import { Worker } from "node:worker_threads";
import type {
  MaterialPage,
  MaterialRequest,
} from "../../packages/agent-runtime/src/materials/read.mts";

const worker = path.join(
  process.argv[2],
  "packages/agent-runtime/src/material-worker.mjs",
);

async function read(file: string, options: Omit<MaterialRequest, "path"> = {}) {
  const request = { path: path.basename(file), ...options };
  const child = new Worker(worker, { workerData: { file, request } });
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await new Promise<MaterialPage>((resolve, reject) => {
      timer = setTimeout(
        () => reject(new Error("Material worker timed out")),
        20000,
      );
      child.once("message", ({ value, error }) =>
        error ? reject(new Error(error)) : resolve(value),
      );
      child.once("error", reject);
      child.once("exit", (code) =>
        reject(new Error(`Material worker exited ${code}`)),
      );
    });
  } finally {
    clearTimeout(timer);
    await child.terminate();
  }
}

// The first page exercises a packed Chinese character map and a standard
// font. The second page contains a solid red image without any text.
function sample() {
  const stream = (content: string, attributes = "") =>
    `<< ${attributes} /Length ${content.length} >>\nstream\n${content}\nendstream`;
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 /MediaBox [0 0 96 64] >>",
    "<< /Type /Page /Parent 2 0 R /Resources << /Font << /Latin 5 0 R /Han 6 0 R >> >> /Contents 8 0 R >>",
    "<< /Type /Page /Parent 2 0 R /Resources << /XObject << /Scan 10 0 R >> >> /Contents 9 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    "<< /Type /Font /Subtype /Type0 /BaseFont /STSong-Light /Encoding /UniGB-UCS2-H /DescendantFonts [7 0 R] >>",
    "<< /Type /Font /Subtype /CIDFontType0 /BaseFont /STSong-Light /CIDSystemInfo << /Registry (Adobe) /Ordering (GB1) /Supplement 4 >> >>",
    stream("BT /Latin 14 Tf 6 34 Td (PDF) Tj /Han 14 Tf <75358DEF> Tj ET"),
    stream("q 96 0 0 64 0 0 cm /Scan Do Q"),
    stream(
      "ff0000>",
      "/Type /XObject /Subtype /Image /Width 1 /Height 1 /BitsPerComponent 8 /ColorSpace /DeviceRGB /Filter /ASCIIHexDecode",
    ),
  ];
  let data = "%PDF-1.7\n";
  const xref = ["0000000000 65535 f "];
  for (const [i, object] of objects.entries()) {
    xref.push(`${String(data.length).padStart(10, "0")} 00000 n `);
    data += `${i + 1} 0 obj\n${object}\nendobj\n`;
  }
  return (
    data +
    `xref\n0 ${xref.length}\n${xref.join("\n")}\ntrailer\n<< /Size ${xref.length} /Root 1 0 R >>\nstartxref\n${data.length}\n%%EOF\n`
  );
}

const directory = await mkdtemp(path.join(tmpdir(), "Material 电路 "));
try {
  const pdf = path.join(directory, "说明.pdf");
  await writeFile(pdf, sample());
  const first = await read(pdf, { page: 1, render: true });
  assert.equal(first.pages, 2);
  assert.match(first.text!, /PDF\s*电路/);
  assert.match(first.image!, /^data:image\/png;base64,/);
  const scan = await read(pdf, { page: 2 });
  assert(scan.scanned);
  assert.match(scan.image!, /^data:image\/png;base64,/);
  const file = path.join(directory, "图.png");
  await writeFile(file, Buffer.from(scan.image!.split(",")[1], "base64"));
  const png = await read(file);
  const { loadImage, createCanvas } = createRequire(worker)(
    "@napi-rs/canvas",
  ) as typeof import("@napi-rs/canvas");
  const image = await loadImage(
    Buffer.from(png.image!.split(",")[1], "base64"),
  );
  assert.deepEqual([image.width, image.height], [192, 128]);
  const context = createCanvas(1, 1).getContext("2d");
  context.drawImage(image, -90, -60);
  assert.deepEqual(
    [...context.getImageData(0, 0, 1, 1).data],
    [255, 0, 0, 255],
  );
  console.log(
    "Verified relocated material worker: Chinese and Latin text, image-only page, PNG dimensions and pixel.",
  );
} finally {
  await rm(directory, { recursive: true, force: true });
}
