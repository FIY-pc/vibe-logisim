export interface Invitation {
  id: string;
  invitation: string;
  executable: string;
}

export type Client = "Codex" | "Claude Code" | "MCP JSON";

/** Single-use launch commands. No configuration files or global settings.
 * Quote the entire argument, including paths with spaces and apostrophes. */
export function launchCommand(
  { executable, invitation }: Invitation,
  client: Client,
  windows: boolean,
): string {
  const server = { command: executable, args: ["--mcp", invitation] };
  const json = JSON.stringify({ mcpServers: { vibe_logisim: server } });
  if (client === "MCP JSON") return json;
  const command = client === "Codex" ? "codex -c " : "claude --mcp-config ";
  const config =
    client === "Codex"
      ? `mcp_servers.vibe_logisim={command=${JSON.stringify(executable)},args=${JSON.stringify(server.args)}}`
      : json;
  if (!windows) return command + "'" + config.replaceAll("'", "'\\''") + "'";
  // Cmd shims and Windows PowerShell use legacy native argument handling.
  // Limit the preference to this invocation and keep path punctuation,
  // including smart quotes, inside the JSON/TOML string as Unicode escapes.
  const argument = config
    .replace(
      /['&%!^|<>()`$\u2018-\u201f]/g,
      (c) => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"),
    )
    .replaceAll('"', '\\"');
  return `& { $PSNativeCommandArgumentPassing = 'Legacy'; ${command}'${argument}' }`;
}
