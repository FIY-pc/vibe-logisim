import type { Point } from "../../../../sdk/typescript/index.ts";
import type { VramKind } from "../display/vram";
export type {
  Point,
  Component,
  Wire,
  Circuit,
  DocumentView as Document,
  Edit,
} from "../../../../sdk/typescript/index.ts";
export interface Bounds extends Point {
  width: number;
  height: number;
}
export interface XmlNode {
  tag: string;
  attributes: Record<string, string>;
  text: string | null;
  children: XmlNode[];
  exited?: boolean;
}
export interface CatalogTool {
  /** Selection came from the extensions section. */
  extension?: boolean;
  display?: boolean;
  vram?: VramKind;
  mouse?: boolean;
  button?: boolean;
  /** Optional library provided by the runtime, even before its first use. */
  builtin?: "TTL" | "I/O";
  keywords?: string;
  /** Palette preset only. Both roles place an ordinary Pin. */
  pinRole?: "input" | "output";
  /** A direct toolbar choice places one part unless repetition was requested. */
  quick?: boolean;
  name: string;
  label: string;
  /** The runtime's own name for the part, when the label translates it. */
  nativeLabel?: string;
  library: string;
  icon?: string;
  disabled?: string;
}
export interface CatalogGroup {
  section?: "extension" | "project";
  builtin?: CatalogTool["builtin"];
  id: string;
  label: string;
  tools: CatalogTool[];
}
export type Tool = "select" | "wire" | "pan" | "poke";
