import { useRef, useState, type ReactNode } from "react";
import { Button, Text, TextArea } from "../design/ui";
import { DialogBody, DialogFrame } from "../shared/Dialog";
import { isComposing } from "../shared/shortcuts";
import { useAutoSize } from "../shared/useAutoSize";
import type { Message } from "./ConversationContent";

/** Keep the current draft and the original message mounted and untouched. */
export function FollowUpDialog({
  source,
  references,
  disabled,
  onSend,
  onSentFocus,
  onClose,
}: {
  source: Message;
  references: ReactNode;
  disabled: boolean;
  onSend: (question: string) => Promise<void>;
  onSentFocus: () => void;
  onClose: () => void;
}) {
  const [text, setText] = useState(source.text || "");
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const input = useRef<HTMLTextAreaElement>(null);
  const sent = useRef(false);
  useAutoSize(input, text);
  const context = source.context;
  const target = [
    context?.documentName,
    !context?.references?.some((r) => r.target) && context?.circuit,
    !context?.references?.some((r) => r.target) && context?.selection?.length
      ? "原选区"
      : null,
  ]
    .filter(Boolean)
    .join(" · ");
  const canSend =
    !disabled &&
    !pending &&
    (text.trim() !== "" || !!context?.references?.length);
  const submit = async () => {
    if (!canSend) return;
    setPending(true);
    setError("");
    try {
      await onSend(text);
      sent.current = true;
      onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
      setPending(false);
      input.current?.focus();
    }
  };
  return (
    <DialogFrame
      title="改写后追问"
      maxWidth="500px"
      onClose={onClose}
      onOpenAutoFocus={() =>
        input.current?.setSelectionRange(text.length, text.length)
      }
      onCloseAutoFocus={(event) => {
        if (!sent.current) return;
        event.preventDefault();
        onSentFocus();
      }}
      closeDisabled={pending}
      footer={
        <>
          <Button
            variant="soft"
            color="gray"
            disabled={pending}
            onClick={onClose}
          >
            取消
          </Button>
          <Button
            variant="solid"
            disabled={!canSend}
            loading={pending}
            onClick={() => void submit()}
          >
            发送追问
          </Button>
        </>
      }
    >
      <DialogBody className="message-edit">
        <TextArea
          ref={input}
          data-autofocus
          className="message-edit-input"
          aria-label="追问内容"
          value={text}
          readOnly={pending}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (isComposing(e.nativeEvent)) return;
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              if (text.trim()) void submit();
            }
          }}
        />
        {target && (
          <Text kind="meta" color="gray">
            {target}
          </Text>
        )}
        {references}
        {error && (
          <Text as="p" color="red" role="alert">
            {error}
          </Text>
        )}
      </DialogBody>
    </DialogFrame>
  );
}
