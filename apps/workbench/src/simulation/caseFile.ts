import { desktop } from "../shared/transport";

export type LoadedCases = {
  id: string;
  circuit: string;
  name: string;
  input: string;
};

// The circuit is a definition in the recipient's file, never a path, a
// revision, an instance location or a saved simulation.
export function caseFile(circuit: string, cases: unknown) {
  return JSON.stringify({ circuit, cases });
}

export function readCaseFile(text: string, fallback: string) {
  // Resolve the intended sheet, then send the ORIGINAL text to the host.
  // JSON.parse alone cannot reject duplicate keys. The host validates both
  // the target and all values, including repetitions, before any execution.
  let data;
  try {
    data = JSON.parse(text.replace(/^\uFEFF/, ""));
  } catch {
    throw new Error("请检查用例的 JSON 格式。");
  }
  if (typeof data?.circuit === "string")
    return { circuit: data.circuit as string, cases: data.cases };
  return { circuit: fallback, cases: data };
}

export async function exportCases({ input, circuit }: LoadedCases) {
  const text = caseFile(circuit, readCaseFile(input, circuit).cases);
  if (desktop()) {
    const { invoke } = await import("@tauri-apps/api/core");
    await invoke<boolean>("save_cases", { input: text });
    return;
  }
  const link = document.createElement("a");
  const url = URL.createObjectURL(
    new Blob([text], { type: "application/json" }),
  );
  link.href = url;
  link.download = "cases.json";
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
