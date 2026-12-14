import { Button, IconButton } from "../design/ui";
import { useEffect, useState } from "react";
import { X } from "lucide-react";
import { useNotices, useShell, useView } from "../app/hooks";

const NOTICE_TIME = 6000;

/** The current notice. It goes away by itself after a few seconds, unless the
 * pointer or focus is on it. */
export function Notice() {
  const notice = useNotices((state) => state.notice);
  const setNotice = useNotices((state) => state.setNotice);
  const about = useNotices((state) => state.noticeScope);
  const { scope } = useView();
  const outdated = about !== null && about !== scope;
  const [held, setHeld] = useState(false);
  useEffect(() => {
    if (!notice || outdated) {
      setHeld(false);
      if (notice) setNotice((current) => (current === notice ? "" : current));
      return;
    }
    if (held) return;
    const timer = setTimeout(
      () => setNotice((current) => (current === notice ? "" : current)),
      NOTICE_TIME,
    );
    return () => clearTimeout(timer);
  }, [notice, held, setNotice, outdated]);
  if (!notice || outdated) return null;
  return (
    <div
      className="capture-notice"
      role="status"
      onPointerEnter={() => setHeld(true)}
      onPointerLeave={() => setHeld(false)}
      onFocus={() => setHeld(true)}
      onBlur={() => setHeld(false)}
    >
      <span>{notice}</span>
      <IconButton aria-label="关闭提示" onClick={() => setNotice("")}>
        <X size={13} />
      </IconButton>
    </div>
  );
}

/** The current error. */
export function ErrorBar() {
  const error = useNotices((state) => state.error);
  const setError = useNotices((state) => state.setError);
  const retryOpen = useNotices((state) => state.retryOpen);
  const busy = useShell((state) => !!state.pending);
  if (!error) return null;
  return (
    <div className="error-bar" role="alert">
      <span tabIndex={0}>{error}</span>
      {retryOpen && (
        <Button
          color="red"
          variant="soft"
          disabled={busy}
          onClick={() => retryOpen()}
        >
          重试
        </Button>
      )}
      <IconButton aria-label="关闭错误" onClick={() => setError("")}>
        <X size={15} />
      </IconButton>
    </div>
  );
}
