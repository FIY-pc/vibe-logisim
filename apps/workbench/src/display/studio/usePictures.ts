import { useLayoutEffect, useRef, useState, type RefObject } from "react";
import type { DisplayEditorProps } from "./DisplayEditor";
import {
  check,
  reason,
  type ImageLayer,
  type DisplayDefinition,
} from "./definition";
import { newId, replaceLayer } from "./layers";
import { readDroppedPicture, usePictureDrop } from "./usePictureDrop";

interface Target {
  layer?: ImageLayer;
  frame?: number;
  at?: { x: number; y: number };
}
export function usePictures(
  definition: DisplayDefinition,
  importImage: DisplayEditorProps["importImage"],
  save: (d: DisplayDefinition, id: string) => void,
  report: (s: string) => void,
  paper: RefObject<HTMLDivElement | null>,
) {
  const input = useRef<HTMLInputElement>(null);
  const [pending, set] = useState(false);
  const latest = useRef<{
    definition: DisplayDefinition;
    save: typeof save;
  } | null>(null);
  const target = useRef<Target>({});
  // A drop always creates a new layer, even after cancelling "replace".
  usePictureDrop(paper, (file, at) => void load(file, { at }), report);
  useLayoutEffect(() => {
    latest.current = { definition, save };
    return () => {
      latest.current = null;
    };
  }, [definition, save]);
  function pick(layer?: ImageLayer, frame?: number) {
    if (pending) return;
    if (!importImage) {
      report("当前工程无法导入图片");
      return;
    }
    target.current = { layer, frame };
    input.current?.click();
  }
  async function load(
    source: File | string,
    { layer, frame, at } = target.current,
  ) {
    target.current = {};
    if (!importImage) return report("当前工程无法导入图片");
    if (pending) return report("正在导入图片，请稍后再试");
    set(true);
    report("");
    try {
      const file =
        typeof source === "string" ? await readDroppedPicture(source) : source;
      if (!latest.current) return;
      const resource = await importImage(file);
      if (!resource || !latest.current) return;
      const { key, path, url } = resource;
      const image = new Image();
      image.src = url;
      try {
        await image.decode();
      } catch {
        throw new Error("图片无法打开，请换一张图片");
      }
      if (!latest.current) return;
      check(
        JSON.stringify(latest.current.definition) ===
          JSON.stringify(definition),
        "导入期间画面已修改，请重新选择图片",
      );
      const {
        assets,
        layers,
        size: [w, h],
      } = definition;
      check(
        !assets || !Object.hasOwn(assets, key) || assets[key] === path,
        "同名素材已被使用，请换一个文件名",
      );
      const next = { ...definition, assets: { ...assets, [key]: path } };
      if (layer) {
        const source =
          typeof layer.source !== "string" && frame !== undefined
            ? {
                ...layer.source,
                frames: { ...layer.source.frames, [frame]: key },
              }
            : key;
        latest.current.save(
          { ...next, layers: replaceLayer(layers, { ...layer, source }) },
          layer.id,
        );
      } else {
        const scale = Math.min(
          1,
          w / image.naturalWidth,
          h / image.naturalHeight,
        );
        const object: ImageLayer = {
          id: newId(),
          kind: "image",
          source: key,
          x: at?.x ?? w / 2,
          y: at?.y ?? h / 2,
          width: Math.max(1, Math.round(image.naturalWidth * scale)),
          height: Math.max(1, Math.round(image.naturalHeight * scale)),
        };
        latest.current.save(
          { ...next, layers: [...layers, object] },
          object.id,
        );
      }
    } catch (e) {
      report(reason(e));
    } finally {
      set(false);
    }
  }
  return { input, pick, load, pending };
}
