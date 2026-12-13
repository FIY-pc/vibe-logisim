import { SlidersHorizontal } from "lucide-react";
import { useSettings } from "../app/hooks";
import { useWorkbench } from "../app/provider";
import { standardGates, type GateOptions } from "../shared/settings";
import {
  Menu,
  MenuCheckboxItem,
  MenuItem,
  MenuSeparator,
} from "../shared/Menu";

export function LogicGateMenu({
  fields,
  applying,
  change,
  onError,
}: {
  fields: GateOptions;
  applying: boolean;
  change: (options: Partial<GateOptions>) => void;
  onError: (error: string) => void;
}) {
  const { stores } = useWorkbench();
  const defaults = useSettings((s) => s.gates);
  function remember(gates: GateOptions) {
    try {
      stores.settings.getState().saveGates(gates);
      onError("");
    } catch {
      onError("未能保存默认选项。本次生成仍可使用当前选项。");
    }
  }
  return (
    <Menu
      label="生成选项"
      title="设置门类型和输入数"
      disabled={applying}
      trigger={
        <>
          <SlidersHorizontal size={15} />
          {fields.nandOnly
            ? fields.twoInputOnly
              ? "二输入与非门"
              : "仅与非门"
            : fields.twoInputOnly
              ? "二输入门"
              : "标准门"}
        </>
      }
    >
      <MenuCheckboxItem
        checked={fields.nandOnly}
        onCheckedChange={(value) => change({ nandOnly: value })}
      >
        只用与非门 (NAND)
      </MenuCheckboxItem>
      <MenuCheckboxItem
        checked={fields.twoInputOnly}
        onCheckedChange={(value) => change({ twoInputOnly: value })}
      >
        多输入逻辑只用二输入门
      </MenuCheckboxItem>
      <MenuSeparator />
      <MenuItem
        disabled={
          defaults.twoInputOnly === fields.twoInputOnly &&
          defaults.nandOnly === fields.nandOnly
        }
        onSelect={() => remember(fields)}
      >
        将当前门设置为默认
      </MenuItem>
      <MenuItem
        disabled={
          !fields.nandOnly &&
          !fields.twoInputOnly &&
          !defaults.twoInputOnly &&
          !defaults.nandOnly
        }
        onSelect={() => {
          change(standardGates);
          remember(standardGates);
        }}
      >
        恢复标准门并清除默认设置
      </MenuItem>
    </Menu>
  );
}
