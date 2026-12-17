import type { Point } from "../generated/Point";
export type { Point } from "../generated/Point";
export type { Component } from "../generated/Component";
export type { Wire } from "../generated/Wire";
export type { Circuit } from "../generated/Circuit";
export type { DocumentView as Document } from "../generated/DocumentView";
export type { Edit } from "../generated/Edit";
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
  /** Selection came from the extensions section, including native shortcuts. */
  extension?: boolean;
  display?: boolean;
  picture?: boolean;
  mouse?: boolean;
  /** Optional library provided by the runtime, even before its first use. */
  builtin?: "TTL" | "I/O";
  defaults?: Record<string, string>;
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
  builtin?: "TTL";
  id: string;
  label: string;
  tools: CatalogTool[];
}
export type Tool = "select" | "wire" | "pan" | "poke";
