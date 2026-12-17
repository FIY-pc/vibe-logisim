import { useLayoutEffect, useRef, useState } from "react";
import type { DisplayEditorProps } from "./DisplayEditor";
import {
  check,
  reason,
  type ImageLayer,
  type DisplayDefinition,
} from "./definition";
import { newId, replaceLayer } from "./layers";

interface Target {
  layer?: ImageLayer;
  frame?: number;
}
export function usePictures(
  definition: DisplayDefinition,
  importImage: DisplayEditorProps["importImage"],
  save: (d: DisplayDefinition, id: string) => void,
  report: (s: string) => void,
) {
  const input = useRef<HTMLInputElement>(null);
  const [pending, set] = useState(false);
  const latest = useRef<DisplayDefinition | null>(definition);
  const target = useRef<Target>({});
  useLayoutEffect(() => {
    latest.current = definition;
    return () => {
      latest.current = null;
    };
  }, [definition]);
  function pick(layer?: ImageLayer, frame?: number) {
    if (pending) return;
    if (!importImage) {
      report("当前工程无法导入图片");
      return;
    }
    target.current = { layer, frame };
    input.current?.click();
  }
  async function load(file: File) {
    if (!importImage || pending) return;
    const { layer, frame } = target.current;
    set(true);
    report("");
    try {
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
        JSON.stringify(latest.current) === JSON.stringify(definition),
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
        save(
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
          x: w / 2,
          y: h / 2,
          width: Math.max(1, Math.round(image.naturalWidth * scale)),
          height: Math.max(1, Math.round(image.naturalHeight * scale)),
        };
        save({ ...next, layers: [...layers, object] }, object.id);
      }
    } catch (e) {
      report(reason(e));
    } finally {
      set(false);
    }
  }
  return { input, pick, load, pending };
}
