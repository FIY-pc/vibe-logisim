import { X } from "lucide-react";
import { useWorkbench } from "../app/provider";
import { IconButton } from "../design/ui";

/** Each right-hand tool owns its header. Hiding one keeps its state. */
export function ReviewClose() {
  const { stores } = useWorkbench();
  return (
    <IconButton
      variant="ghost"
      color="gray"
      data-tip="收起工作栏"
      aria-label="收起工作栏"
      onClick={() => stores.shell.getState().setSide("review", false)}
    >
      <X size={16} />
    </IconButton>
  );
}
