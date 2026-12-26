export interface Invitation {
  id: string;
  invitation: string;
  executable: string;
  python?: string | null;
}

export type Client = "Codex" | "Claude Code" | "MCP JSON" | "Python";

/** Single-use launch commands. No configuration files or global settings.
 * Quote the entire argument, including paths with spaces and apostrophes. */
export function launchCommand(
  { executable, invitation, python }: Invitation,
  client: Client,
  windows: boolean,
): string {
  if (client === "Python") {
    if (!python) throw new Error("当前安装缺少 Python 开发库。");
    const quote = (s: string) =>
      windows
        ? "('" +
          s.replace(
            /['\u2018-\u201f]/g,
            (c) => "' + [char]" + c.charCodeAt(0) + " + '",
          ) +
          "')"
        : "'" + s.replaceAll("'", "'\\''") + "'";
    const args = `-I -B -S ${quote(python)} --app ${quote(executable)} connect ${quote(invitation)}`;
    if (!windows) return "python3 " + args;

    // Match the portable launcher's interpreter order. Resolve an absolute
    // executable before passing the invitation. No aliases, profile functions,
    // relative PATH entries, current-directory lookup or second launch.
    return [
      "& {",
      "foreach ($name in 'py.exe','python.exe') {",
      "foreach ($dir in ($env:PATH -split ';')) {",
      `$dir = $dir.Trim('"');`,
      String.raw`if ($dir -notmatch '^[A-Z]:[\\/]') { continue };`,
      "$exe = [IO.Path]::Combine($dir, $name);",
      "if (![IO.File]::Exists($exe)) { continue };",
      "$exe = [IO.Path]::GetFullPath($exe);",
      "if ([IO.Path]::GetDirectoryName($exe) -eq $PWD.ProviderPath) { continue };",
      "$opts = @(); if ($name -eq 'py.exe') { $opts += '-3' };",
      // Splat the script block's trailing arguments once, after the fixed
      // invitation. The literal separator also permits scripts starting in '-'.
      `& $exe @opts ${args} ('--') @args; return`,
      "} };",
      "throw 'Python 3.10 or later is required.' }",
    ].join(" ");
  }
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
