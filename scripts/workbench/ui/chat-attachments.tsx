import assert from "node:assert/strict";
import { act } from "react";
import { createRoot } from "./themed-root";
import { Workbench } from "./workbench";
import { useWorkbench } from "../../../apps/workbench/src/app/provider";
import { Chat } from "../../../apps/workbench/src/conversation/Chat";
import { quotedMaterials } from "../../../apps/workbench/src/conversation/quotation";
import {
  fileReference,
  pathReference,
  projectRelativePath,
} from "../../../apps/workbench/src/workspace/fileReference";
import { Files } from "../../../apps/workbench/src/workspace/Files";

export async function verifyChatAttachments() {
  const globals = globalThis as any;
  const previous = {
    command: globals.__command,
    subscribe: globals.__subscribe,
    desktop: globals.__desktop,
    invoke: globals.__nativeInvoke,
    point: document.elementFromPoint,
    platform: navigator.platform,
    scale: window.devicePixelRatio,
    clipboard: Object.getOwnPropertyDescriptor(navigator, "clipboard"),
  };
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const folder = {
    id: "chat-attachments",
    path: "/fixture/attachments",
    name: "attachments",
  };
  const doc = {
    id: "attachments-doc",
    name: "main.circ",
    path: folder.path + "/main.circ",
    revision: "r1",
    main: "main",
    circuits: [],
  };
  const png =
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a9XkAAAAASUVORK5CYII=";
  const refs = new Map<string, any>();
  const calls: any[] = [],
    errors: unknown[] = [],
    messages: any[] = [];
  let clipboard = "",
    rejectSend: ((reason: unknown) => void) | undefined;
  let failNext = false;
  let vision: boolean | undefined;
  const state = () => ({
    eventCursor: 0,
    available: true,
    busy: false,
    status: "idle",
    messages,
    conversationId: "attachments-conversation",
    model: "fixture",
    vision,
    services: [{ id: "fixture" }],
  });
  globals.__desktop = true;
  globals.__subscribe = () => () => {};
  const materialReads: string[] = [];
  globals.__nativeInvoke = async (name: string, args: { path: string }) => {
    if (name === "pick_chat_files") return [folder.path + "/课件 1.pptx"];
    if (name === "chat_file_path") return args.path;
    if (name === "read_chat_material") {
      materialReads.push(args.path);
      return new TextEncoder().encode("temporary text").buffer;
    }
    if (name === "read_chat_image")
      return { name: "native.png", mime: "image/png", data: png };
  };
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: {
      writeText: async (value: string) => {
        clipboard = value;
      },
      readText: async () => clipboard,
    },
  });
  globals.__command = async (request: any) => {
    calls.push(request);
    if (request.op === "folderList")
      return {
        folder,
        entries: [
          { name: "notes.txt", path: "notes.txt", directory: false, size: 4 },
        ],
      };
    if (request.op === "folderFilePath") {
      assert.equal(request.folder_id, folder.id);
      return {
        folderId: folder.id,
        path: request.path,
        location: folder.path + "/" + request.path,
      };
    }
    if (request.op === "folderRead") {
      if (request.path === "unknown.bin")
        throw new Error("文件不是 UTF-8 文本");
      if (request.path === "large") throw new Error("文件超过 2 MB，无法预览");
      if (request.path === "gone") throw new Error("文件不存在");
      return { text: "file evidence", revision: "r1" };
    }
    if (request.method === "conversations") return { conversations: [] };
    if (request.method === "stageReferences")
      return request.args.references.map((input: any) => {
        const id = crypto.randomUUID();
        const record = { ...input, id, hasImage: !!input.image };
        refs.set(id, record);
        const { image: _image, text: _text, ...summary } = record;
        return summary;
      });
    if (request.method === "readReferences")
      return request.args.ids.map((id: string) => refs.get(id));
    if (request.method === "ask") {
      if (failNext) {
        failNext = false;
        await new Promise((_, reject) => {
          rejectSend = reject;
        });
      }
      messages.push({
        id: crypto.randomUUID(),
        type: "user",
        text: request.args.question,
        canEdit: true,
        context: {
          references: request.args.references.map((id: string) => {
            const { image: _image, text: _text, ...summary } = refs.get(id);
            return summary;
          }),
        },
      });
    }
    return state();
  };
  function Fixture({ generation = 0 }: { generation?: number }) {
    const workbench = useWorkbench();
    return (
      <>
        <Files
          folder={folder}
          onFolder={() => {}}
          onOpen={() => {}}
          onPreview={() => {}}
          onError={(error) => errors.push(error)}
          onRename={async () => {}}
          onCopyFile={workbench.stores.files.getState().setCopiedFile}
        />
        <Chat
          key={generation}
          visible
          doc={doc as any}
          folder={folder}
          circuit="main"
          selection={[]}
          quotation={null}
          onQuoted={() => {}}
          onError={(error) => errors.push(error)}
          onFilesChanged={async () => {}}
        />
      </>
    );
  }
  const render = (generation = 0) =>
    act(async () =>
      root.render(
        <Workbench>
          <Fixture generation={generation} />
        </Workbench>,
      ),
    );
  const settle = () =>
    act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 25));
    });
  // Remounting the virtualized history can take several animation frames.
  const waitForHistory = async <T extends Element>(selector: string) => {
    for (let i = 0; i < 40; i++) {
      await settle();
      const element = container.querySelector<T>(selector);
      if (element) return element;
    }
    assert.fail(`Timed out waiting for chat history: ${selector}`);
  };
  const input = () =>
    container.querySelector<HTMLTextAreaElement>('[aria-label="消息"]')!;
  const send = () =>
    container.querySelector<HTMLButtonElement>('[aria-label="发送"]')!;
  const enter = async (target = input(), options: KeyboardEventInit = {}) => {
    await act(async () => {
      target.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Enter",
          bubbles: true,
          cancelable: true,
          ...options,
        }),
      );
    });
    await settle();
  };
  const paste = async (text: string, files: File[] = []) => {
    const event = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "clipboardData", {
      value: { files, getData: () => text },
    });
    await act(async () => {
      input().dispatchEvent(event);
    });
    await settle();
    return event.defaultPrevented;
  };
  const type = (text: string) =>
    act(async () => {
      Object.getOwnPropertyDescriptor(
        HTMLTextAreaElement.prototype,
        "value",
      )!.set!.call(input(), text);
      input().dispatchEvent(new Event("input", { bubbles: true }));
    });
  try {
    await render();
    await settle();
    const row = container.querySelector<HTMLElement>(
      '[data-file-path="notes.txt"] button',
    )!;
    assert(row);
    await act(async () => {
      row.focus();
      row.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "c",
          ctrlKey: !/Mac/.test(navigator.platform),
          metaKey: /Mac/.test(navigator.platform),
          bubbles: true,
          cancelable: true,
        }),
      );
    });
    // Platform shortcuts use one modifier; dispatch the platform's form.
    if (!clipboard)
      await act(async () =>
        row.dispatchEvent(
          new KeyboardEvent("keydown", {
            key: "c",
            ctrlKey: true,
            bubbles: true,
            cancelable: true,
          }),
        ),
      );
    assert.equal(clipboard, folder.path + "/notes.txt");
    assert(
      await paste(clipboard),
      "A copied project resource is handled as a reference",
    );
    assert.equal(input().value, "");
    assert(container.querySelector('[aria-label="取消引用 notes.txt"]'));
    assert.equal(
      await paste("ordinary text"),
      false,
      "Ordinary text stays on the browser's normal paste path",
    );
    const screenshot = new File(
      [Buffer.from(png, "base64")],
      "screenshot.png",
      { type: "image/png" },
    );
    assert(await paste("", [screenshot]));
    assert.equal(
      container.querySelectorAll(".is-draft .reference-thumbnail").length,
      1,
    );
    assert.equal(
      send().disabled,
      false,
      "Attachments can be sent without text",
    );
    failNext = true;
    await act(async () => send().click());
    assert(rejectSend);
    await type("next draft");
    await act(async () => rejectSend!(new Error("fixture: send refused")));
    await settle();
    assert.equal(
      input().value,
      "next draft",
      "A failed image send preserves subsequently typed text",
    );
    assert(container.querySelector('[aria-label="取消引用 screenshot.png"]'));
    assert(container.querySelector('[aria-label="取消引用 notes.txt"]'));
    assert(errors.some((error) => String(error).includes("send refused")));
    await type("");
    await act(async () => send().click());
    await settle();
    assert.equal(messages.length, 1);
    assert.equal(messages[0].text, "");
    assert.equal(messages[0].context.references.length, 2);
    assert.equal(
      container.querySelectorAll(".is-draft .reference-thumbnail").length,
      0,
    );
    await render(1);
    const thumbnail = ".message.user .reference-thumbnail";
    const restored = await waitForHistory(thumbnail);
    assert.equal(
      container.querySelectorAll(thumbnail).length,
      1,
      "Reopened history resolves the saved image from its reference ID",
    );
    assert.equal(restored.getAttribute("src"), "data:image/png;base64," + png);
    messages.push({
      type: "turn",
      id: "paused",
      status: "interrupted",
      stoppedByUser: true,
    });
    await render(2);
    await settle();
    assert(
      container.querySelector('[aria-label="继续回答"]'),
      "An empty user-paused composer offers continue",
    );
    // Native drop and DOM paste must use the same staging path, without importing to the project.
    Object.defineProperty(navigator, "platform", {
      value: "Linux x86_64",
      configurable: true,
    });
    Object.defineProperty(window, "devicePixelRatio", {
      value: 2,
      configurable: true,
    });
    document.elementFromPoint = (x, y) =>
      x === 10 && y === 10 ? input() : null;
    await act(async () =>
      globals.__fileDropHandler({
        payload: {
          type: "drop",
          paths: ["/outside/native.png"],
          position: { x: 10, y: 10 },
        },
      }),
    );
    await settle();
    assert(container.querySelector('[aria-label="取消引用 native.png"]'));
    assert.equal(
      container.querySelector('[aria-label="继续回答"]'),
      null,
      "An image alone switches back to sending a new message",
    );
    assert.equal(send().disabled, false);
    assert(
      !calls.some((call) => call.op === "folderImportPrepare"),
      "Chat image drops do not write project files",
    );
    await act(async () =>
      container
        .querySelector<HTMLButtonElement>('[aria-label="取消引用 native.png"]')!
        .click(),
    );
    await settle();
    assert(
      container.querySelector('[aria-label="继续回答"]'),
      "Removing the last attachment restores continue",
    );
    assert.equal(container.querySelector('[aria-label="发送"]'), null);

    // Restoring just the image enables a new question, not a continuation.
    const asks = () => calls.filter((call) => call.method === "ask");
    const beforeImage = asks().length;
    vision = false;
    await render(3);
    await settle();
    assert(await paste("", [screenshot]));
    const imageId = Array.from(refs.keys()).at(-1);
    assert.equal(send().disabled, true);
    await act(async () => send().click());
    await enter();
    assert.equal(
      asks().length,
      beforeImage,
      "An unsupported image stays in the draft",
    );
    vision = true;
    await render(4);
    await settle();
    assert.equal(send().disabled, false);
    for (const key of [
      { shiftKey: true },
      { isComposing: true },
      { keyCode: 229 },
    ])
      await enter(input(), key);
    assert.equal(
      asks().length,
      beforeImage,
      "Newlines and IME commits never send",
    );
    await enter();
    assert.equal(
      asks().length,
      beforeImage + 1,
      "Enter sends an image-only draft once",
    );
    const imageAsk = asks().at(-1).args;
    assert.deepEqual(imageAsk.references, [imageId]);
    assert.equal(imageAsk.question, "");
    assert.equal(imageAsk.continueTurnId, undefined);
    const sent = messages.at(-1);
    assert.equal(
      container.querySelector('[aria-label="取消引用 screenshot.png"]'),
      null,
    );
    await render(5);
    // An older message also has a rewrite button. Only click the sent image.
    const rewrite = await waitForHistory<HTMLButtonElement>(
      `[data-segment="${sent.id}"] button[aria-label="改写后追问"]:enabled`,
    );
    await act(async () => rewrite.click());
    const followUp = document.querySelector<HTMLTextAreaElement>(
      '[aria-label="追问内容"]',
    )!;
    assert.equal(followUp.value, "");
    await enter(followUp);
    assert.equal(
      asks().length,
      beforeImage + 2,
      "An image-only follow-up accepts Enter too",
    );
    const request = asks().at(-1);
    assert.equal(request.args.followUpMessageId, sent.id);
    assert.deepEqual(request.args.references, [imageId]);

    await act(async () =>
      globals.__fileDropHandler({
        payload: {
          type: "drop",
          paths: ["/outside/extra.txt"],
          position: { x: 10, y: 10 },
        },
      }),
    );
    await settle();
    assert(container.querySelector('[aria-label="取消引用 extra.txt"]'));
    const before = refs.size;
    await act(async () =>
      globals.__fileDropHandler({
        payload: {
          type: "drop",
          paths: ["/outside/slides.pptx"],
          position: { x: 10, y: 10 },
        },
      }),
    );
    await settle();
    assert.match(String(errors.at(-1)), /其他文件可从工程中引用/);
    assert.doesNotMatch(String(errors.at(-1)), /导出/);
    assert.deepEqual(materialReads, ["/outside/extra.txt"]);
    assert.equal(
      refs.size,
      before,
      "A binary drop cannot stage a text attachment",
    );
    assert(container.querySelector('[aria-label="取消引用 extra.txt"]'));
    const path = "资料/slides.PPTX";
    const fileCalls = calls.length;
    await act(async () =>
      globals.__fileDropHandler({
        payload: {
          type: "drop",
          paths: [folder.path + "/" + path],
          position: { x: 10, y: 10 },
        },
      }),
    );
    await settle();
    const latest = Array.from(refs.values()).at(-1);
    assert.equal(latest.path, path);
    assert.equal(latest.text, path);
    assert.equal(latest.folderId, folder.id);
    assert.equal(latest.hasImage, false);
    assert(container.querySelector('[aria-label="取消引用 slides.PPTX"]'));
    const [codex] = await quotedMaterials({
      id: "in-project",
      files: { folderId: folder.id, paths: [path] },
    });
    assert.equal(codex.text, folder.path + "/" + path);
    assert.equal(codex.label, "slides.PPTX");
    assert.deepEqual(
      calls
        .slice(fileCalls)
        .filter((c) => c.path === path)
        .map((c) => c.op),
      ["folderFilePath", "folderFilePath"],
    );
    assert.deepEqual(materialReads, ["/outside/extra.txt"]);
    await act(async () =>
      container
        .querySelector<HTMLButtonElement>('[aria-label="添加附件"]')!
        .click(),
    );
    await settle();
    assert(container.querySelector('[aria-label="取消引用 课件 1.pptx"]'));
    assert.equal(Array.from(refs.values()).at(-1).text, "课件 1.pptx");
    assert.deepEqual(materialReads, ["/outside/extra.txt"]);
    const [only] = await quotedMaterials({
      id: "path-only",
      files: { folderId: folder.id, paths: ["notes.txt"], pathOnly: true },
    });
    assert.equal(only.text, folder.path + "/notes.txt");
    for (const item of ["unknown.bin", "large"]) {
      const input = await fileReference(folder.id, item);
      assert(input.kind === "material" && input.text === item);
    }
    await assert.rejects(fileReference(folder.id, "gone"), /文件不存在/);
    assert.equal(
      projectRelativePath(folder.path, folder.path + "-other/notes.txt"),
      null,
    );
    assert.equal(
      projectRelativePath("\\\\?\\C:\\项目", "c:\\项目\\资料\\notes.pptx"),
      "资料/notes.pptx",
    );
    assert.equal(
      pathReference("\\\\?\\UNC\\server\\share\\a.ppt").text,
      "\\\\server\\share\\a.ppt",
    );
    assert(!calls.some((call) => call.op === "folderImportPrepare"));
    console.log(
      "PASS: file-tree copy becomes a chat reference; screenshot and native image drop share attachments, image-only sends recover on failure and survive history reload without project writes",
    );
  } finally {
    await act(async () => root.unmount());
    container.remove();
    globals.__command = previous.command;
    globals.__subscribe = previous.subscribe;
    globals.__desktop = previous.desktop;
    globals.__nativeInvoke = previous.invoke;
    document.elementFromPoint = previous.point;
    Object.defineProperty(navigator, "platform", {
      value: previous.platform,
      configurable: true,
    });
    Object.defineProperty(window, "devicePixelRatio", {
      value: previous.scale,
      configurable: true,
    });
    if (previous.clipboard)
      Object.defineProperty(navigator, "clipboard", previous.clipboard);
    else delete (navigator as any).clipboard;
    localStorage.removeItem(
      "vibe.draft:chat-attachments:attachments-conversation",
    );
    localStorage.removeItem(
      "vibe.draft:chat-attachments:attachments-conversation:references",
    );
  }
}
