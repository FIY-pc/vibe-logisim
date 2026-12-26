import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { DialogFrame, DialogBody } from "../shared/Dialog";
import type { CodexPicture } from "./transcript";

function Picture({
  image,
  link,
  index,
  show,
}: {
  image: CodexPicture;
  link: string;
  index: number;
  show: (url: string) => void;
}) {
  const button = useRef<HTMLButtonElement>(null);
  const [url, setUrl] = useState<string | null>();
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  const src = typeof image === "string" ? image : url;
  const ref = typeof image === "object" ? image : null;
  const { turnId, itemId, index: position, sourceKey } = ref ?? {};
  useEffect(() => {
    if (!turnId || !button.current) return;
    let active = true;
    const load = () => {
      void invoke<string | null>("codex_thread_image", {
        link,
        image: { turnId, itemId, index: position, sourceKey },
      }).then(
        (value) => {
          if (active) setUrl(value);
        },
        () => {
          if (active) setFailed(true);
        },
      );
    };
    // Keep stable thumbnails across transcript polls and avoid loading
    // images in distant pages of a long conversation.
    let observer: IntersectionObserver | undefined;
    if (typeof IntersectionObserver === "undefined") load();
    else {
      observer = new IntersectionObserver((entries) => {
        if (!active || !entries.some((e) => e.isIntersecting)) return;
        observer?.disconnect();
        load();
      });
      observer.observe(button.current);
    }
    return () => {
      active = false;
      observer?.disconnect();
    };
  }, [link, turnId, itemId, position, sourceKey, retry]);
  const canRetry = failed && !!ref;
  if (!image || url === null || (failed && !ref)) {
    return (
      <span className="codex-image-unavailable">
        附图 {index} {url === null ? "过大" : "无法预览"}，请在 Codex 中查看
      </span>
    );
  }
  return (
    <button
      ref={button}
      type="button"
      aria-label={
        (canRetry ? "重新载入附图 " : src ? "查看附图 " : "正在载入附图 ") +
        index
      }
      disabled={!canRetry && (!src || failed)}
      onClick={() => {
        if (canRetry) {
          setUrl(undefined);
          setFailed(false);
          setRetry((count) => count + 1);
        } else if (src) show(src);
      }}
    >
      {src && !failed ? (
        <img alt="" src={src} onError={() => setFailed(true)} />
      ) : (
        <span>{canRetry ? "重新载入" : "载入中…"}</span>
      )}
    </button>
  );
}

export function Pictures({
  images,
  link,
}: {
  images: CodexPicture[];
  link: string;
}) {
  const [open, setOpen] = useState<string>();
  return (
    <div className="codex-pictures">
      {images.map((image, i) => (
        <Picture
          key={image && typeof image !== "string" ? JSON.stringify(image) : i}
          image={image}
          link={link}
          index={i + 1}
          show={setOpen}
        />
      ))}
      {open && (
        <DialogFrame
          title="附图"
          aria-label="附图"
          closeLabel="关闭附图"
          className="reference-preview"
          maxWidth="850px"
          maxHeight="88dvh"
          onClose={() => setOpen(undefined)}
        >
          <DialogBody>
            <img alt="消息附图" src={open} />
          </DialogBody>
        </DialogFrame>
      )}
    </div>
  );
}
