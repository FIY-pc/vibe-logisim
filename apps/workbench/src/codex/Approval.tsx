import { Button } from "../design/ui";

type Action =
  | {
      kind: "command";
      stdin: boolean;
      command: string | null;
      network: { host: string; protocol: string } | null;
      permissions: unknown;
    }
  | {
      kind: "fileChange";
      changes: {
        path: string;
        kind: { type: string; move_path?: string | null };
        diff: string;
      }[];
      grantRoot: string | null;
    }
  | { kind: "permissions"; permissions: unknown };

export interface Approval {
  id: string;
  action: Action;
  reason: string | null;
  cwd: string;
  environment: string | null;
  cancelOnRefusal: boolean;
}

export function approvalLabels(action: Action) {
  switch (action.kind) {
    case "permissions":
      return { title: "Codex 请求额外权限", allow: "本轮允许" };
    case "fileChange":
      return { title: "Codex 请求改动文件", allow: "允许这次改动" };
    case "command":
      if (action.stdin)
        return { title: "Codex 请求向终端输入", allow: "允许这次输入" };
      if (action.network)
        return { title: "Codex 请求连接网络", allow: "允许这次连接" };
      return {
        title:
          action.permissions == null
            ? "Codex 请求执行命令"
            : "Codex 请求临时授权执行命令",
        allow: "允许这条命令",
      };
  }
}

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function target(path: unknown) {
  if (!record(path)) return;
  if (path.type === "path" && typeof path.path === "string") return path.path;
  if (path.type === "glob_pattern" && typeof path.pattern === "string")
    return "匹配 " + path.pattern;
  if (path.type !== "special" || !record(path.value)) return;
  const { kind, subpath } = path.value;
  switch (kind) {
    case "root":
      return "文件系统根目录";
    case "project_roots":
      return "项目根目录" + (typeof subpath === "string" ? "/" + subpath : "");
    case "tmpdir":
      return "临时目录";
    case "slash_tmp":
      return "/tmp";
  }
}

// Different versions send read/write lists, structured entries, or both.
// Never present a partial reading as the full scope of a grant.
function PermissionList({ value }: { value: unknown }) {
  const rows = new Set<string>();
  let unknown = false;
  const fields = (obj: unknown, keys: string[]) => {
    if (!record(obj)) {
      unknown = true;
      return {};
    }
    if (Object.keys(obj).some((key) => !keys.includes(key) && obj[key] != null))
      unknown = true;
    return obj;
  };
  const add = (access: unknown, path: unknown) => {
    const verb =
      access === "read"
        ? "读取"
        : access === "write"
          ? "写入"
          : access === "deny"
            ? "禁止访问"
            : null;
    if (verb && typeof path === "string" && path.trim())
      rows.add(verb + "  " + path);
    else unknown = true;
  };
  const { network, fileSystem } = fields(value, ["network", "fileSystem"]);
  if (network != null) {
    const { enabled } = fields(network, ["enabled"]);
    if (enabled === true) rows.add("访问网络");
    else if (enabled === false) rows.add("停用网络访问");
    else if (enabled != null) unknown = true;
  }
  if (fileSystem != null) {
    const fs = fields(fileSystem, [
      "read",
      "write",
      "entries",
      "globScanMaxDepth",
    ]);
    for (const mode of ["read", "write", "entries"]) {
      const list = fs[mode];
      if (list == null) continue;
      if (!Array.isArray(list)) {
        unknown = true;
        continue;
      }
      for (const item of list) {
        if (mode === "entries") {
          const { access, path } = fields(item, ["access", "path"]);
          add(access, target(path));
        } else add(mode, item);
      }
    }
    if (typeof fs.globScanMaxDepth === "number")
      rows.add("路径匹配最多扫描 " + fs.globScanMaxDepth + " 层");
    else if (fs.globScanMaxDepth != null) unknown = true;
  }
  return (
    <>
      {Array.from(rows, (row) => (
        <div key={row}>{row}</div>
      ))}
      {(unknown || !rows.size) && (
        <strong>无法完整识别权限，请先核对详情。</strong>
      )}
      <details>
        <summary>权限详情</summary>
        <pre>{JSON.stringify(value, null, 2)}</pre>
      </details>
    </>
  );
}

function Request({ action }: { action: Action }) {
  if (action.kind === "permissions")
    return (
      <>
        <div>本轮结束前可重复使用以下权限。</div>
        <PermissionList value={action.permissions} />
      </>
    );
  if (action.kind === "fileChange")
    return (
      <>
        {action.changes.map(({ path, kind }, index) => (
          <div key={index}>
            {kind.type === "delete"
              ? "删除"
              : kind.type === "add"
                ? "新增"
                : kind.move_path
                  ? "移动并修改"
                  : "修改"}
            {"  "}
            {path}
            {kind.move_path && " → " + kind.move_path}
          </div>
        ))}
        {action.grantRoot && (
          <div>请求写入 {action.grantRoot}，仅批准当前改动</div>
        )}
        <details>
          <summary>改动内容</summary>
          {action.changes.map(({ path, diff }, index) => (
            <pre key={index}>
              {path}
              {"\n"}
              {diff}
            </pre>
          ))}
        </details>
      </>
    );
  return (
    <>
      {action.network && (
        <div>
          {action.network.protocol.toUpperCase()} {action.network.host}
        </div>
      )}
      {action.command && <pre>{action.command}</pre>}
      {action.permissions != null && (
        <>
          <div>附加权限仅这次有效</div>
          <PermissionList value={action.permissions} />
        </>
      )}
    </>
  );
}

export function ApprovalCard({
  approval,
  disabled,
  answer,
}: {
  approval: Approval;
  disabled: boolean;
  answer: (allow: boolean) => void;
}) {
  const { action, reason, environment, cwd, cancelOnRefusal } = approval;
  return (
    <section className="codex-approval" aria-label="Codex 请求许可">
      <div
        tabIndex={0}
        className="codex-approval-detail"
        role="group"
        aria-label="请求内容"
      >
        <Request action={action} />
        {environment && <div>执行环境 {environment}</div>}
        {cwd && <div className="codex-directory">工作目录 {cwd}</div>}
        {reason && <div>{reason}</div>}
      </div>
      <div className="codex-execution-row">
        <Button
          color="gray"
          variant="soft"
          disabled={disabled}
          onClick={() => answer(false)}
        >
          {cancelOnRefusal ? "拒绝并停止本轮" : "拒绝"}
        </Button>
        <Button disabled={disabled} onClick={() => answer(true)}>
          {approvalLabels(action).allow}
        </Button>
      </div>
    </section>
  );
}
