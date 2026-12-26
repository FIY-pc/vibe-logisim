import { Link } from "@radix-ui/themes";
import { invoke } from "@tauri-apps/api/core";
import { LocateFixed } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { desktop } from "../shared/transport";

// This is only a candidate. The host matches the complete string against
// registrations made in this window. Never send these URLs to the browser.
export function locationUrl(url: string) {
  const match = /^http:\/\/127\.0\.0\.1:([1-9]\d{0,4})\/#([0-9a-f]{32})$/.exec(
    url,
  );
  return !!match && Number(match[1]) <= 65535;
}

export function LocationLink({
  url,
  children,
}: {
  url: string;
  children: ReactNode;
}) {
  const [registered, setRegistered] = useState<boolean>();
  const [opening, setOpening] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    if (!desktop()) return;
    let live = true;
    void invoke("program_location", { url, show: false }).then(
      () => {
        if (live) setRegistered(true);
      },
      () => {
        if (live) setRegistered(false);
      },
    );
    return () => {
      live = false;
    };
  }, [url]);

  if (!registered)
    return (
      <>
        {children}
        {registered === false && <small>（位置已失效）</small>}
      </>
    );

  async function reveal() {
    setError("");
    setOpening(true);
    try {
      await invoke("program_location", { url, show: true });
    } catch (e) {
      setError(typeof e === "string" ? e : "无法定位，请让助手重新标出。");
    } finally {
      setOpening(false);
    }
  }

  return (
    <>
      <Link asChild>
        <button
          type="button"
          className="message-reference"
          data-tip="在当前电路中定位"
          aria-label={
            typeof children === "string" ? "在电路中定位" + children : undefined
          }
          disabled={opening}
          onClick={() => void reveal()}
        >
          <LocateFixed size={14} aria-hidden /> {children || "查看电路位置"}
        </button>
      </Link>
      {error && <small role="alert">（{error}）</small>}
    </>
  );
}
