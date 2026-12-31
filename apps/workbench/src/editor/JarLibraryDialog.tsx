import { useEffect, useRef, useState } from "react";
import { Button, Text, TextField } from "../design/ui";
import { DialogBody, DialogFrame } from "../shared/Dialog";

export type JarSelection =
  | {
      kind: "jar";
      path: string;
      class: string | null;
      add: (entry: string) => Promise<void>;
    }
  | { kind: "circuit"; path: string; add: () => Promise<void> };

export function JarLibraryDialog({
  jar,
  close,
}: {
  jar: JarSelection;
  close: () => void;
}) {
  const direct = jar.kind === "jar";
  const [entry, setEntry] = useState(direct ? (jar.class ?? "") : "");
  const [showEntry, setShowEntry] = useState(direct && !jar.class);
  const field = useRef<HTMLInputElement>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const disabled = pending || (direct && !entry.trim());
  useEffect(() => {
    if (error) {
      field.current?.focus();
      field.current?.select();
    }
  }, [error]);
  const add = async () => {
    if (disabled) return;
    setPending(true);
    setError("");
    try {
      if (direct) await jar.add(entry.trim());
      else await jar.add();
      close();
    } catch (e) {
      setPending(false);
      const message = e instanceof Error ? e.message : String(e);
      // ITA includes the raw library descriptor when it cannot load the class.
      // Keep file-change and host errors intact.
      const unavailable = /^组件库不可用[:：]\s*jar#/.test(message);
      if (direct && (unavailable || message.includes("入口类")))
        setShowEntry(true);
      setError(
        !unavailable
          ? message
          : direct
            ? "无法加载这个元件库。请核对入口类和依赖文件。"
            : "无法加载引用的 JAR 元件库。请检查库和依赖文件。",
      );
    }
  };
  return (
    <DialogFrame
      title={direct ? "添加 JAR 元件库？" : "添加元件库？"}
      className="input-dialog"
      maxWidth="420px"
      onClose={close}
      closeDisabled={pending}
      footer={
        <>
          <Button
            variant="soft"
            color="gray"
            disabled={pending}
            onClick={close}
          >
            取消
          </Button>
          <Button
            variant="solid"
            disabled={disabled}
            loading={pending}
            onClick={() => void add()}
          >
            信任并添加
          </Button>
        </>
      }
    >
      <DialogBody>
        <Text as="p" style={{ overflowWrap: "anywhere" }}>
          「<bdi>{jar.path.split(/[\\/]/).at(-1)}</bdi>」
          {direct
            ? "会在本机运行 Java 代码。请确认你信任这个元件库的来源。"
            : "引用了 JAR 元件库。添加时会在本机运行这些库中的代码，请确认你信任它们的来源。"}
        </Text>
        {direct && showEntry && (
          <label>
            <Text as="span">
              {jar.class ? "元件库入口类" : "库中未声明入口类，请填写完整类名"}
            </Text>
            <TextField.Root
              data-autofocus
              ref={field}
              mt="1"
              placeholder="例如 demo.MyLibrary"
              value={entry}
              disabled={pending}
              onChange={(e) => {
                setEntry(e.target.value);
                setError("");
              }}
            />
          </label>
        )}
        {error && (
          <Text
            as="p"
            role="alert"
            color="red"
            style={{ overflowWrap: "anywhere" }}
          >
            {error}
          </Text>
        )}
      </DialogBody>
    </DialogFrame>
  );
}
