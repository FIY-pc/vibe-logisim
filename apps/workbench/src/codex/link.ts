import type { ClipboardEvent } from "react";
import { desktop } from "../shared/transport";

// A whole link in an empty field is navigation. A quotation, a sentence
// containing a link, files and pastes into an existing draft remain content.
export function pasteThread(
  event: ClipboardEvent<HTMLInputElement | HTMLTextAreaElement>,
  open: (link: string) => void,
) {
  if (
    !desktop() ||
    event.currentTarget.value ||
    event.clipboardData.files.length
  )
    return false;
  const link = event.clipboardData.getData("text/plain").trim();
  if (
    !/^codex:\/\/threads\/[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(link)
  )
    return false;
  event.preventDefault();
  open(link.toLowerCase());
  return true;
}
