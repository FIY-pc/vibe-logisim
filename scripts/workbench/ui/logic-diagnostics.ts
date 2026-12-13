import assert from "node:assert/strict";
import { diagnosticSelection } from "../../../apps/workbench/src/editor/logicDiagnostics";
import {
  emptyLogic,
  expressionDraft,
} from "../../../apps/workbench/src/editor/logicDraft";
import { HostError } from "../../../apps/workbench/src/shared/host-error";
import type { JsonValue } from "../../../apps/workbench/src/generated/serde_json/JsonValue";

export function verifyDiagnosticOffsets() {
  const sample = "  X = A + B\n\n   和 ＝   𠀀 & )\nZ = A + Wrong";
  const issue = (logic: JsonValue, text = sample) =>
    diagnosticSelection(
      { ...emptyLogic, text },
      new HostError({
        code: "INVALID_COMMAND",
        message: "Rejected",
        retryable: false,
        context: { logic },
      }),
    );
  const selected = (logic: JsonValue, text = sample) => {
    const marker = issue(logic, text);
    assert(marker);
    return text.slice(marker.start, marker.end);
  };
  assert.equal(selected({ output: "和", character: 5, length: 1 }), ")");
  assert.equal(selected({ output: "和", character: 1, length: 1 }), "𠀀");
  assert.equal(selected({ input: "Wrong" }), "Wrong");
  assert.equal(selected({ output: "Z", operand: "A" }), "A");
  assert.equal(
    selected({ output: "X", character: 3, length: 2 }, "X= A OR B"),
    "OR",
  );
  assert.equal(
    issue({ output: "和", character: 5, length: 0 })?.end,
    sample.indexOf(")"),
  );
  assert.equal(
    issue({ output: "Y", operand: "Z" }, "X=A\n\nY=Z\nZ=B")?.start,
    7,
  );
  assert.equal(issue({ output: "和" }, "和=A\n和=B")?.start, 4);
  assert.equal(issue({ input: "A1" }, "Y=A + A10"), undefined);
  assert.equal(issue({ output: "和", character: 99 }), undefined);
  const fields = {
    ...emptyLogic,
    inputs: "A， B",
    outputs: "S 合",
    mode: "table" as const,
  };
  const error = new HostError({
    code: "INVALID_COMMAND",
    message: "Rejected",
    retryable: false,
    context: { logic: { output: "合" } },
  });
  assert.deepEqual(diagnosticSelection(fields, error), {
    field: "outputs",
    start: 2,
    end: 3,
  });
  assert.equal(diagnosticSelection(fields, new Error("No data")), undefined);
  assert.equal(
    diagnosticSelection(
      fields,
      new HostError({ ...error, code: "STALE_REVISION" }),
    ),
    undefined,
  );
  for (const [line, at] of [
    ["A", 1],
    ["  A ＝ ", 5],
    ["A=B=C", 3],
    ["= D", 0],
    ["A=B\n\nC", 6],
  ] as const) {
    const draft = { ...emptyLogic, text: line };
    assert.throws(
      () => expressionDraft(draft),
      (error) => {
        const selection = diagnosticSelection(draft, error);
        assert.deepEqual(selection, { field: "text", start: at, end: at });
        return true;
      },
    );
  }
}
