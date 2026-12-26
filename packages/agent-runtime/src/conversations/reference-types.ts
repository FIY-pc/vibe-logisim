export interface ReferenceRegion {
  x: number;
  y: number;
  width: number;
  height: number;
}
type Target = { documentId: string; circuit: string; selection: string[] };
export type ReferenceInput =
  | {
      kind: "material";
      label: string;
      path: string;
      target?: Target;
      revision?: string;
      folderId?: string;
      pathVersion?: number;
      page?: number;
      region?: ReferenceRegion;
      /** A user-selected text range, distinct from the entire file. */
      textSelection?: boolean;
      text?: string;
      image?: string;
    }
  | { kind: "observation"; documentId: string; recordId: string };

export interface ReferenceSummary {
  id: string;
  kind: "material" | "observation";
  label: string;
  path?: string;
  target?: Target;
  revision?: string;
  folderId?: string;
  pathVersion?: number;
  page?: number;
  region?: ReferenceRegion;
  textSelection?: boolean;
  truncated?: boolean;
  hasImage: boolean;
}
export interface StoredReference extends ReferenceSummary {
  workspaceKey: string;
  text: string;
  image?: string;
}
