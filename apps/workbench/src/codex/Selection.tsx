import { useState, useEffect, useRef } from "react";
import { Paperclip, Plus, X, CircuitBoard } from "lucide-react";
import {
  useConversation,
  useDocuments,
  useEditor,
  useSelection,
  useSettings,
  useView,
} from "../app/hooks";
import type { Projection } from "../conversation/store";
import { Button, IconButton, MessageComposer } from "../design/ui";
import { quotation, registerReference } from "../editor/publishReference";
import { useCodexAccess } from "../external/CodexIntegration";
import { DialogBody, DialogFrame } from "../shared/Dialog";
import {
  attachmentTypes,
  dataUrl,
  describeSelection,
  selectionPrompt,
  quotedMaterials,
  material,
  temporaryFile,
  type Material,
} from "../conversation/quotation";
import type { Quotation } from "../conversation/references";
import { desktop } from "../shared/transport";
import { pathReference } from "../workspace/fileReference";
import { useNativeAttachments } from "../conversation/useNativeAttachments";

export function useMaterials(
  thread: Projection,
  visible: boolean,
  quote: Quotation | null,
  take: (id: string) => void,
) {
  const { scope, link, submitting, materials = [] } = thread;
  const access = useCodexAccess();
  const generation = useSettings((s) => s.codexGeneration);
  const selected = useSelection();
  const { doc, circuit, instance } = useView();
  const selectionKey = JSON.stringify([
    doc?.id,
    doc?.revision,
    circuit?.name,
    instance,
    selected,
  ]);

  const capture = useEditor((s) => s.captureSelection);
  const docs = useDocuments((s) => s.docs);
  const valid = (m: Material) =>
    !m.live ||
    (access &&
      generation === m.live.generation &&
      docs.some((d) => d.id === m.live!.documentId));
  const attached = materials.some(
    (m) => m.selectionKey === selectionKey && valid(m),
  );
  const update = useConversation((s) => s.updateProjection);
  const [preview, setPreview] = useState<Material>();
  const fileInput = useRef<HTMLInputElement>(null);
  function error(e: unknown) {
    update(scope, link, () => ({
      error: e instanceof Error ? e.message : String(e),
    }));
  }
  // Late results belong to the originating draft even after switching chats.
  async function stage(read: () => Promise<Material[]>, prompt?: string) {
    update(scope, link, (t) => ({
      attaching: (t.attaching ?? 0) + 1,
      error: "",
    }));
    try {
      const items = await read();
      update(scope, link, (t) => ({
        materials: [...(t.materials || []), ...items],
        draft: prompt ? [t.draft, prompt].filter(Boolean).join("\n") : t.draft,
      }));
    } catch (e) {
      error(e);
    } finally {
      update(scope, link, (t) => ({
        attaching: Math.max(0, (t.attaching ?? 1) - 1),
      }));
    }
  }
  const taken = useRef("");
  useEffect(() => {
    if (!quote || taken.current === quote.id || submitting) return;
    taken.current = quote.id;
    take(quote.id);
    void stage(() => quotedMaterials(quote));
  }, [quote?.id, submitting]);
  const addFile = (file: File | string) =>
    stage(async () => [
      typeof file === "string"
        ? { id: crypto.randomUUID(), ...pathReference(file) }
        : await material(await temporaryFile(file)),
    ]);
  const { hovering, choose } = useNativeAttachments(
    visible && !submitting,
    addFile,
    error,
    scope + ":" + link,
  );
  function attach(prompt?: string, whole = false) {
    if (submitting || thread.attaching) return;
    const selection = capture.current?.(whole);
    if (!selection) return error("选区已变化，请重新选择。");
    const { data, image } = selection;
    if (whole) data.label = data.circuit + " · 整张电路";
    if (attached && !data.sample) {
      if (prompt)
        update(scope, link, (t) => ({
          draft: [t.draft, selectionPrompt(prompt, data)]
            .filter(Boolean)
            .join("\n"),
        }));
      void image.catch(() => null);
      return;
    }
    void stage(
      async () => {
        const id = crypto.randomUUID();
        const label = data.label;
        const pinned = data.sample ? undefined : selectionKey;
        if (access) {
          let failure: unknown;
          const key = await registerReference(
            data,
            image,
            (e) => {
              failure = e;
            },
            "codex",
          );
          if (!key)
            throw (
              failure ||
              new Error("无法附上选区，请检查 Codex 的电路访问权限。")
            );
          return [
            {
              id,
              label,
              selectionKey: pinned,
              text: quotation(label, key),
              live: { documentId: data.id, generation },
            },
          ];
        }
        const picture = await image.catch(() => null);
        const geometry = describeSelection(data);
        // A large drawing may still fit as a picture. Never send a partial list.
        const pictureOnly = geometry.length > 10000;
        if (pictureOnly && !picture)
          throw new Error("电路太大，请框选要讨论的部分。");
        const title = pictureOnly ? label + " · 仅附图" : label;
        return [
          {
            id,
            label: title,
            selectionKey: pinned,
            text: pictureOnly ? "" : geometry,
            image: picture ? await dataUrl(picture) : undefined,
          },
        ];
      },
      prompt ? selectionPrompt(prompt, data) : undefined,
    );
  }
  const images = materials.flatMap((m) => (m.image ? [m.image] : []));
  const tooLarge =
    images.length > 8 ||
    images.reduce((n, s) => n + s.length, 0) > 6 * 1024 * 1024;
  const chips = (
    <>
      {!!(materials.length || thread.attaching) && (
        <MessageComposer.Attachments
          role="region"
          aria-label="待发送引用"
          tabIndex={0}
        >
          <div className="reference-chips is-draft">
            {materials.map((m) => (
              <span key={m.id}>
                {m.live ? (
                  <span className="codex-selection" data-valid={valid(m)}>
                    <CircuitBoard size={16} />
                    <span>
                      {m.label}
                      {!valid(m) && " · 引用已失效"}
                    </span>
                  </span>
                ) : (
                  <Button
                    variant="soft"
                    color="gray"
                    aria-label={m.label}
                    onClick={() => setPreview(m)}
                  >
                    {m.image ? (
                      <img
                        className="reference-thumbnail"
                        src={m.image}
                        alt=""
                      />
                    ) : (
                      <Paperclip size={16} />
                    )}
                    <span className="reference-name">{m.label}</span>
                  </Button>
                )}
                <IconButton
                  variant="ghost"
                  color="gray"
                  aria-label={"取消引用 " + m.label}
                  disabled={submitting}
                  onClick={() =>
                    update(scope, link, (t) => ({
                      materials: t.materials?.filter((i) => i.id !== m.id),
                      error: "",
                    }))
                  }
                >
                  <X size={16} />
                </IconButton>
              </span>
            ))}
            {!!thread.attaching && <span role="status">正在添加引用…</span>}
            {tooLarge && (
              <span role="alert">图片过大或过多，请缩小或分开发送。</span>
            )}
          </div>
        </MessageComposer.Attachments>
      )}
      {preview && (
        <DialogFrame
          title={preview.label}
          aria-label={"引用 " + preview.label}
          closeLabel="关闭引用"
          className="reference-preview"
          maxWidth="850px"
          maxHeight="88dvh"
          onClose={() => setPreview(undefined)}
        >
          <DialogBody>
            {preview.image && <img src={preview.image} alt={preview.label} />}
            {preview.text && <pre>{preview.text}</pre>}
          </DialogBody>
        </DialogFrame>
      )}
    </>
  );
  const actions = (
    <>
      {selected.length > 0 && !attached && (
        <Button
          type="button"
          variant="ghost"
          color="gray"
          disabled={submitting || !!thread.attaching}
          onClick={() => attach()}
        >
          <Plus size={16} />
          附上选区
        </Button>
      )}
      <input
        type="file"
        hidden
        ref={fileInput}
        multiple
        accept={attachmentTypes}
        onChange={(e) => {
          for (const file of Array.from(e.target.files || []))
            void addFile(file);
          e.target.value = "";
        }}
      />
      <IconButton
        variant="ghost"
        color="gray"
        disabled={submitting}
        aria-label="添加附件"
        data-tip="添加附件"
        onClick={desktop() ? choose : () => fileInput.current?.click()}
      >
        <Paperclip size={16} />
      </IconButton>
    </>
  );
  return {
    available: materials.every(valid) && !tooLarge,
    images,
    chips,
    actions,
    attach,
    addFile,
    addCopied: (path: string) =>
      stage(() =>
        quotedMaterials({
          id: crypto.randomUUID(),
          files: { folderId: scope, paths: [path] },
        }),
      ),
    hovering,
  };
}
