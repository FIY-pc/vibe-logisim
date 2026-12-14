import { Button, TextField } from "../design/ui";
import { useId, useRef, useState } from "react";
import { fieldHistory } from "./fieldHistory";
import { Callout } from "@radix-ui/themes";
import { DialogFrame, DialogBody, DialogFooter } from "./Dialog";

export function TextPrompt({
  title,
  initial = "",
  onSubmit,
  onClose,
}: {
  title: string;
  initial?: string;
  onSubmit: (value: string) => Promise<void>;
  onClose: () => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const errorId = useId();
  const [value, setValue] = useState(initial),
    [pending, setPending] = useState(false),
    [error, setError] = useState("");
  return (
    <DialogFrame
      title={title}
      className="input-dialog"
      aria-label={title}
      maxWidth="440px"
      onClose={onClose}
      closeDisabled={pending}
      onOpenAutoFocus={() => {
        const extension = /\.[\w-]{1,8}$/.exec(initial);
        if (extension?.index)
          input.current?.setSelectionRange(0, extension.index);
      }}
    >
      <form
        className="dialog-form"
        onSubmit={(event) => {
          event.preventDefault();
          if (!value.trim() || pending) return;
          setPending(true);
          setError("");
          void onSubmit(value.trim())
            .then(onClose)
            .catch((error) => {
              setError(error instanceof Error ? error.message : String(error));
              input.current?.focus();
            })
            .finally(() => setPending(false));
        }}
      >
        <DialogBody>
          <TextField.Root
            ref={input}
            data-autofocus
            required
            {...fieldHistory}
            aria-label={title}
            aria-invalid={Boolean(error)}
            aria-describedby={error ? errorId : undefined}
            value={value}
            onChange={(event) => {
              setValue(event.target.value);
              setError("");
            }}
            readOnly={pending}
          />
          {error && (
            <Callout.Root id={errorId} color="red" role="alert">
              <Callout.Text>{error}</Callout.Text>
            </Callout.Root>
          )}
        </DialogBody>
        <DialogFooter>
          <Button
            type="button"
            variant="soft"
            color="gray"
            onClick={onClose}
            disabled={pending}
          >
            取消
          </Button>
          <Button type="submit" loading={pending} disabled={!value.trim()}>
            确定
          </Button>
        </DialogFooter>
      </form>
    </DialogFrame>
  );
}
