import { useEffect, useMemo, useState } from "react";
import { useDocuments } from "../../app/hooks";
import { MAX_DISPLAY_IMAGE_BYTES } from "../../../../../sdk/typescript/index.ts";
import { command } from "../../shared/transport";
import type { Document } from "../../shared/types";
import { referencedAssets, type DisplayDefinition } from "../studio/definition";

type Images = Readonly<Record<string, string>>;

export async function readDisplayImage(
  { id, revision }: Document,
  path: string,
) {
  const { data } = await command<{ data: string }>({
    op: "readDisplayImage",
    id,
    revision,
    path,
  });
  return data;
}

async function decodedImage(file: File) {
  if (file.size > MAX_DISPLAY_IMAGE_BYTES)
    throw Error(`图片不能超过 ${MAX_DISPLAY_IMAGE_BYTES / 1024 / 1024} MiB。`);
  const url = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(Error("无法读取图片。"));
    reader.readAsDataURL(file);
  });
  if (!/^data:image\/(png|jpeg|webp);base64,/i.test(url))
    throw Error("请选择 PNG、JPEG 或 WebP 图片。");
  const image = new Image();
  image.src = url;
  try {
    await image.decode();
  } catch {
    throw Error("无法打开这张图片，请检查文件是否完整。");
  }
  return url;
}

export async function importDisplayImage(
  { id, revision }: Pick<Document, "id" | "revision">,
  file: File,
) {
  const url = await decodedImage(file);
  const { path } = await command<{ path: string }>({
    op: "importDisplayImage",
    id,
    revision,
    data: url.slice(url.indexOf(",") + 1),
  });
  return { path, url };
}

function imageKey(assets: Images, name: string, path: string) {
  const existing = Object.keys(assets).find((key) => assets[key] === path);
  if (existing) return existing;
  const base = name.replace(/\.[^.]+$/, "").trim() || "图片";
  let key = base;
  for (let i = 2; Object.hasOwn(assets, key); i++) key = base + "-" + i;
  return key;
}

function useImageResources(
  doc: Document,
  entries: readonly (readonly [string, string])[],
) {
  const opening = useDocuments((s) => s.opening(doc.id));
  // A document id and revision can both recur after closing and reopening.
  const scope = useMemo(() => ({}), [opening, doc.id, doc.path]);
  const [loaded, setLoaded] = useState<{ scope: object; byPath: Images }>();
  const byPath = loaded?.scope === scope ? loaded.byPath : undefined;

  useEffect(() => {
    const paths = new Set(entries.map(([, path]) => path));
    const pending = [...paths].filter(
      (p) => !byPath || !Object.hasOwn(byPath, p),
    );
    const prune = byPath && Object.keys(byPath).some((p) => !paths.has(p));
    if (!pending.length && !prune) return;
    let stopped = false;
    async function load() {
      const next: Record<string, string> = Object.create(null);
      for (const path of paths)
        if (byPath && Object.hasOwn(byPath, path)) next[path] = byPath[path];
      // Avoid transferring an entire sheet of large pictures in parallel.
      async function worker() {
        while (!stopped && pending.length) {
          const path = pending.shift()!;
          try {
            next[path] = await readDisplayImage(doc, path);
          } catch {
            // Leave the affected object editable, including when a file is missing.
          }
        }
      }
      await Promise.all(
        Array.from({ length: Math.min(pending.length, 4) }, worker),
      );
      if (!stopped) setLoaded({ scope, byPath: next });
    }
    void load();
    return () => {
      stopped = true;
    };
    // Retry missing files on the next change, not on every simulation frame.
  }, [scope, doc.revision, entries]);

  const images = useMemo(() => {
    const result: Record<string, string> = Object.create(null);
    for (const [key, path] of entries)
      if (byPath && Object.hasOwn(byPath, path)) result[key] = byPath[path];
    return result;
  }, [entries, byPath]);

  function remember(path: string, url: string) {
    setLoaded((previous) => ({
      scope,
      byPath: {
        ...(previous?.scope === scope ? previous.byPath : {}),
        [path]: url,
      },
    }));
  }
  return { images, remember };
}

export function useDisplayImage(doc: Document, path: string) {
  const entries = useMemo(() => [[path, path]] as const, [path]);
  return useImageResources(doc, entries).images[path];
}

export function useDisplayResources(
  doc: Document,
  definition: DisplayDefinition | null,
) {
  const entries = useMemo(() => {
    if (!definition?.assets) return [];
    const assets = definition.assets;
    return referencedAssets(definition).map(
      (key) => [key, assets[key]] as const,
    );
  }, [definition]);
  const { images, remember } = useImageResources(doc, entries);
  async function importImage(file: File, revision = doc.revision) {
    const { path, url } = await importDisplayImage(
      { id: doc.id, revision },
      file,
    );
    const key = imageKey(definition?.assets ?? {}, file.name, path);
    remember(path, url);
    return { key, path, url };
  }
  return { images, importImage };
}
