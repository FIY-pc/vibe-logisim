import { Select } from "@radix-ui/themes";
import type { useTableDrop } from "./useTableDrop";

export function LogicTableDropStatus({
  drop,
}: {
  drop: ReturnType<typeof useTableDrop>;
}) {
  const { loading, sheets, error } = drop.status!;
  return (
    <div className="logic-row">
      {loading && <span role="status">正在读取真值表…</span>}
      {sheets && (
        <Select.Root
          value=""
          onValueChange={(value) => drop.choose(sheets[Number(value)])}
        >
          <Select.Trigger
            autoFocus
            variant="soft"
            aria-label="选择工作表"
            placeholder="选择工作表"
          />
          <Select.Content
            onKeyDown={(event) => {
              // The item already selected the sheet. WebKit can otherwise
              // activate the newly focused first cell with this same Enter.
              if (event.key === "Enter") event.preventDefault();
            }}
          >
            {sheets.map(({ name }, i) => (
              <Select.Item key={i} value={String(i)}>
                {name}
              </Select.Item>
            ))}
          </Select.Content>
        </Select.Root>
      )}
      {error && <span role="alert">{error}</span>}
    </div>
  );
}
