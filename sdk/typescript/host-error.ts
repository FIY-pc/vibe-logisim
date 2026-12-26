import type { ErrorCode, HostErrorShape, JsonValue } from "./index.ts";

/** A failed host request. `message` and `String(error)` are the user-facing text. */
export class HostError extends Error {
  /** Machine-readable cause of the host rejection. */
  readonly code: ErrorCode;
  readonly hint?: string;
  /**
   * Whether retry may be appropriate. Verify the latest document before repeating an
   * edit.
   */
  readonly retryable: boolean;
  readonly context?: JsonValue;
  constructor(shape: HostErrorShape) {
    super(shape.message);
    this.name = "HostError";
    this.code = shape.code;
    this.hint = shape.hint;
    this.retryable = shape.retryable;
    this.context = shape.context;
  }
  /** Return the host's user-facing message. */
  override toString() {
    return this.message;
  }
  /** Normalize a transport rejection while preserving structured host error details. */
  static from(reason: unknown): HostError {
    if (reason instanceof HostError) return reason;
    if (
      reason &&
      typeof reason === "object" &&
      typeof (reason as HostErrorShape).code === "string" &&
      typeof (reason as HostErrorShape).retryable === "boolean" &&
      typeof (reason as HostErrorShape).message === "string"
    )
      return new HostError(reason as HostErrorShape);
    const message =
      reason instanceof Error
        ? reason.message
        : typeof reason === "string" && reason
          ? reason
          : "请求失败";
    return new HostError({ code: "UNKNOWN", message, retryable: false });
  }
}
