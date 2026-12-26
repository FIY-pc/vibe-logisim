import { useRef } from "react";
import { keepMovedFocus } from "../shared/layer";
import { Switch, Tabs } from "@radix-ui/themes";
import { ExternalLink, Settings as Gear } from "lucide-react";
import {
  useDocuments,
  useEditor,
  useFiles,
  useView,
  useNotices,
  useSettings,
  useShell,
} from "../app/hooks";
import { useClassroom } from "../classroom/Classroom";
import { Button, IconButton } from "../design/ui";
import type { AutoSaveMode } from "../../../../sdk/typescript/index.ts";
import { Select } from "../shared/Select";
import { DialogFrame } from "../shared/Dialog";
import { bindingLabel } from "../shared/shortcuts";
import { tip } from "../shared/Tooltips";
import { brandLockup, brandName } from "../../brand";
import { showExplorer } from "./store";
import type { FeedbackController } from "./Feedback";
import { ShortcutSettings } from "./ShortcutSettings";
import "./Settings.css";

function SavePreferences() {
  const mode = useDocuments((state) => state.autoSaveMode);
  const apply = useDocuments((state) => state.setAutoSaveMode);
  const busy = useShell((state) => state.busy);
  const pending = useShell((state) => state.pending > 0);
  const onError = useNotices((state) => state.onError);
  const save = (next: AutoSaveMode) =>
    void busy(() => apply(next)).catch(onError);
  return (
    <section>
      <h3>文件</h3>
      <label>
        自动保存
        <Switch
          aria-label="自动保存"
          checked={mode !== "off"}
          disabled={pending}
          onCheckedChange={(enabled) => save(enabled ? "project" : "off")}
        />
      </label>
      {mode !== "off" && (
        <label>
          保存范围
          <Select
            label="保存范围"
            disabled={pending}
            value={mode}
            onChange={(value) => save(value === "all" ? "all" : "project")}
            options={[
              { value: "project", label: "仅项目文件夹内的电路" },
              { value: "all", label: "包括单独打开的电路" },
            ]}
          />
        </label>
      )}
    </section>
  );
}

function DisplayPreferences() {
  const { doc } = useView();
  const folder = useFiles((s) => s.folder);
  const rail = useShell(showExplorer);
  const setSide = useShell((s) => s.setSide);
  const toggleKey = useSettings((s) => s.labels.rail);
  const accelerate = useSettings((s) => s.accelerateCanvas);
  const setAcceleration = useSettings((s) => s.setCanvasAcceleration);
  const grid = useEditor((s) => s.showGrid);
  const setGrid = useEditor((s) => s.setShowGrid);
  return (
    <section>
      <h3>显示</h3>
      {(doc || folder) && (
        <label>
          <span>显示项目栏 {toggleKey && <kbd>{toggleKey}</kbd>}</span>
          <Switch
            aria-label="显示项目栏"
            checked={rail}
            onCheckedChange={(shown) => setSide("rail", shown)}
          />
        </label>
      )}
      <label>
        显示对齐网格
        <Switch
          aria-label="显示对齐网格"
          checked={grid}
          onCheckedChange={setGrid}
        />
      </label>
      <label>
        加速画布绘制
        <Switch
          aria-label="加速画布绘制"
          checked={accelerate}
          onCheckedChange={setAcceleration}
        />
      </label>
    </section>
  );
}

export function Settings({ feedback }: { feedback: FeedbackController }) {
  const trigger = useRef<HTMLButtonElement>(null);
  const classroom = useClassroom();
  const open = useSettings((s) => s.open);
  const setOpen = useSettings((s) => s.setOpen);
  const bindings = useSettings((s) => s.bindings);
  const saveBindings = useSettings((s) => s.saveBindings);
  const close = () => setOpen(false);
  const { status } = feedback;
  return (
    <>
      <IconButton
        ref={trigger}
        aria-label="设置"
        aria-haspopup="dialog"
        {...tip("设置", bindingLabel("Mod+,"))}
        onClick={() => setOpen(true)}
      >
        <Gear size={16} />
      </IconButton>
      {open && (
        <DialogFrame
          title="设置"
          aria-label="设置"
          onClose={close}
          dismissOnOutside
          maxWidth="640px"
          className="preferences"
          onCloseAutoFocus={(event) => {
            if (document.activeElement?.closest('[aria-modal="true"]'))
              keepMovedFocus(event, trigger.current);
          }}
        >
          <Tabs.Root defaultValue="general">
            <Tabs.List aria-label="设置分类">
              <Tabs.Trigger value="general">常规</Tabs.Trigger>
              <Tabs.Trigger value="shortcuts">快捷键</Tabs.Trigger>
              <Tabs.Trigger value="about">关于与反馈</Tabs.Trigger>
            </Tabs.List>
            <Tabs.Content value="general" className="preference-groups">
              <SavePreferences />
              <DisplayPreferences />
              <section>
                <h3>课堂</h3>
                <div>
                  <Button
                    color="gray"
                    variant="soft"
                    aria-label="课堂管理"
                    title={classroom.status || undefined}
                    onClick={() => {
                      close();
                      classroom.show();
                    }}
                  >
                    课堂管理…
                  </Button>
                  {classroom.sharing && <span>自动同步</span>}
                </div>
              </section>
            </Tabs.Content>
            <Tabs.Content value="shortcuts">
              <ShortcutSettings bindings={bindings} onChange={saveBindings} />
            </Tabs.Content>
            <Tabs.Content value="about" className="preference-groups">
              <section>
                <div className="product-info">
                  <img
                    src={brandLockup}
                    alt={brandName}
                    width="196"
                    height="50"
                    draggable={false}
                  />
                  <span>{status?.current}</span>
                </div>
                <label>
                  自动检查更新
                  <Switch
                    aria-label="自动检查更新"
                    checked={!!status?.enabled && !status.forcedOff}
                    disabled={!status || status.forcedOff}
                    onCheckedChange={(value) =>
                      void feedback.setAutomatic(value)
                    }
                  />
                </label>
                <div>
                  <Button
                    color="gray"
                    variant="soft"
                    disabled={feedback.checking || status?.forcedOff}
                    onClick={() => {
                      close();
                      void feedback.checkNow();
                    }}
                  >
                    {feedback.checking ? "正在检查…" : "立即检查更新"}
                  </Button>
                  <Button
                    variant="ghost"
                    onClick={() => void feedback.openRelease()}
                  >
                    版本记录 <ExternalLink size={14} />
                  </Button>
                </div>
              </section>
              <section>
                <h3>反馈</h3>
                <Button
                  color="gray"
                  variant="soft"
                  onClick={() => {
                    close();
                    feedback.setDialogOpen(true);
                  }}
                >
                  反馈问题…
                </Button>
              </section>
            </Tabs.Content>
          </Tabs.Root>
        </DialogFrame>
      )}
      {classroom.dialog}
    </>
  );
}
