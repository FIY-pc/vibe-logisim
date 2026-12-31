import { Channel, invoke } from "@tauri-apps/api/core";
import {
  createClient,
  httpTransport,
  type Request,
  type Transport,
  type WorkbenchEvent,
} from "../../../../sdk/typescript/index.ts";

export const desktop = () => "__TAURI_INTERNALS__" in window;

const ipc: Transport = {
  request: (request) => invoke("command", { request }),
  subscribe(listener) {
    let closed = false;
    const channel = new Channel<WorkbenchEvent>();
    channel.onmessage = (event) => {
      if (!closed) listener(event);
    };
    void invoke("events", { channel }).catch((error) => {
      if (!closed) listener({ topic: "connection", data: String(error) });
    });
    return () => {
      closed = true;
    };
  },
};

const browser = httpTransport("");
const current = () => (desktop() ? ipc : browser);
export const workbench = createClient({
  request: (request) => current().request(request),
  subscribe: (listener) => current().subscribe(listener),
});

// Non-circuit requests still use app-specific response types.
export const command = workbench.request as <T = unknown>(
  request: Request,
) => Promise<T>;
export async function openPath(library = false): Promise<string | null> {
  const { open } = await import("@tauri-apps/plugin-dialog");
  const result = await open({
    multiple: false,
    filters: [
      library
        ? { name: "Logisim 元件库", extensions: ["circ", "jar"] }
        : { name: "Logisim", extensions: ["circ"] },
    ],
  });
  return typeof result === "string" ? result : null;
}
export async function savePath(name: string): Promise<string | null> {
  const { save } = await import("@tauri-apps/plugin-dialog");
  return save({
    defaultPath: name,
    filters: [{ name: "Logisim", extensions: ["circ"] }],
  });
}
