// Read the exact declarations a package consumer sees. The checker follows
// aliases and module augmentations (notably Circuit.simulate and peripherals).
import { isPrivateIdentifier, isTypeReferenceNode } from "typescript/ast";
import { API, SymbolFlags } from "typescript/sync";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const root = resolve(import.meta.dirname, "../../sdk/typescript");
const api = new API({ cwd: root });
const byName = (a, b) => (a.name < b.name ? -1 : a.name === b.name ? 0 : 1);
const link = (name) => `[${name}](#${name.toLowerCase()})`;
const code = (source) => ["\n```ts", source, "```"];
const title = (host) =>
  host ? "TypeScript · Workbench Host API" : "TypeScript · Node API";
function reference({ program, checker }, host) {
  const entry = program.getSourceFile(
    resolve(root, host ? "dist/index.d.ts" : "dist/node.d.ts"),
  );
  if (!entry) throw Error("Build the SDK before generating its reference");
  const exports = checker
    .getExportsOfModule(checker.getSymbolAtLocation(entry))
    .toSorted(byName);
  const symbols = new Map(
    exports.map((exp) => [
      exp.name,
      exp.flags & SymbolFlags.Alias ? checker.getAliasedSymbol(exp) : exp,
    ]),
  );
  const intro = host
    ? "从 `@vibe-logisim/sdk` 导入。适合自有宿主与浏览器传输。用 [createClient](#createclient) 读取自己管理的工作区。操作独立文件或连接用户窗口见 [Node API](api.md)。"
    : "从 `@vibe-logisim/sdk/node` 导入。先读 [入门与示例](README.md)。打开文件用 [Project](#project)，接入窗口用 [Client](#client)，观察设备用 [Simulation](#simulation)。宿主传输另见 [Host API](host-api.md)。";
  const out = ["# " + title(host), "", intro, ""];
  const classes = [],
    types = [],
    functions = [];
  const doc = (sym) => sym.getDocumentationComment(checker).trim();
  for (const [name, sym] of symbols) {
    if (!sym.declarations.length) throw Error("Unresolved SDK export: " + name);
    if (sym.flags & (SymbolFlags.Class | SymbolFlags.Interface))
      classes.push(name);
    else if (sym.flags & SymbolFlags.TypeAlias) types.push(name);
    else functions.push(name);
  }
  const groups = [
    ["对象", classes],
    ["函数与常量", functions],
    ["类型", types],
  ];
  for (const [label, names] of groups)
    if (names.length)
      out.push("**" + label + "**", "", names.map(link).join(" · "), "");
  // A type can shape a public call without being an importable name.
  // Keep homonyms local (e.g. Bindings in simulation and fragment).
  const exported = new Set(symbols.values());
  const support = new Map();
  function dependencies(node) {
    if (isTypeReferenceNode(node)) {
      let ref = checker.getSymbolAtLocation(node.typeName);
      if (ref?.flags & SymbolFlags.Alias) ref = checker.getAliasedSymbol(ref);
      if (
        ref?.flags & (SymbolFlags.TypeAlias | SymbolFlags.Interface) &&
        !exported.has(ref)
      ) {
        const target = ref.declarations[0].resolve();
        const module = target
          .getSourceFile()
          .fileName.replaceAll("\\", "/")
          .split("/dist/")
          .pop();
        if (/^(?:node|generated|index)[/.]/.test(module)) {
          const key = module.replace(/\.d\.ts$/, "") + "." + ref.name;
          if (!support.has(key)) {
            support.set(key, ref);
            dependencies(target);
          }
        }
      }
    }
    node.forEachChild(dependencies);
  }
  for (const name of [...classes, ...functions, ...types]) {
    const s = symbols.get(name);
    out.push("## " + name);
    if (name !== s.name && symbols.get(s.name) === s) {
      out.push("", link(s.name) + " 的导出别名。", "");
      continue;
    }
    if (doc(s)) out.push("", doc(s));
    const decl = s.declarations[0].resolve().getText();
    if (!classes.includes(name)) {
      dependencies(s.declarations[0].resolve());
      const signature = decl
        .replace(/^export (declare )?/, "")
        .replace(/^(type |function |const )\w+/, "$1" + name);
      out.push(...code(signature), "");
      continue;
    }
    const header = decl
      .split("{", 1)[0]
      .trim()
      .replace(/^export (declare )?/, "");
    const base = / extends (\w+)/.exec(header)?.[1];
    out.push("", "`" + header + "`");
    if (symbols.has(base)) out.push("", "继承 " + link(base) + " 的成员。");
    const declared = [...s.getExports().values(), ...s.getMembers().values()];
    // Include members of unexported base classes (e.g. timing traces).
    const inherited =
      base && !symbols.has(base) && base !== "Error"
        ? checker
            .getPropertiesOfType(checker.getDeclaredTypeOfSymbol(s))
            .filter((m) => !s.getMembers().has(m.escapedName))
        : [];
    for (const member of [...declared, ...inherited].sort(byName)) {
      if (
        member.flags & SymbolFlags.TypeParameter ||
        member.name === "prototype"
      )
        continue;
      const sigs = member.declarations
        .map((d) => d.resolve())
        .filter(
          (d) =>
            !(d.name && isPrivateIdentifier(d.name)) &&
            !/^(private|protected)\b/.test(d.getText()),
        )
        .map((d) => {
          dependencies(d);
          return d.getText();
        });
      if (!sigs.length) continue;
      const label = member.name.startsWith("__")
        ? sigs[0].split("(")[0]
        : member.name;
      out.push("", "### " + name + "." + label);
      if (doc(member)) out.push("", doc(member));
      const text = sigs.map((t) => t.replace(/\n    /g, "\n")).join("\n");
      if (text.includes("\n") || text.includes("`")) out.push(...code(text));
      else out.push("", "`" + text.replace(/;$/, "") + "`");
    }
    out.push("");
  }
  if (support.size) {
    out.push(
      "## 签名中用到的辅助类型",
      "",
      "按声明所在模块区分同名类型。这些名称不从当前入口导出。",
      "",
    );
    for (const path of [...support.keys()].sort()) {
      const ref = support.get(path);
      out.push("### " + path);
      if (doc(ref)) out.push("", doc(ref));
      out.push(
        ...code(
          ref.declarations[0]
            .resolve()
            .getText()
            .replace(/^export /, ""),
        ),
        "",
      );
    }
  }
  return out.join("\n").trimEnd() + "\n";
}

try {
  const project = api
    .createSnapshot({ openProjects: [resolve(root, "tsconfig.docs.json")] })
    .getProjects()[0];
  for (const [file, host] of [
    ["api.md", false],
    ["host-api.md", true],
  ]) {
    const path = resolve(root, file);
    const contents = reference(project, host);
    if (process.argv.includes("--check")) {
      if (readFileSync(path, "utf8") !== contents)
        throw Error(file + " changed. Run npm run docs:sdk.");
    } else writeFileSync(path, contents);
  }
} finally {
  api.close();
}
