import { useEffect, useState } from "react";
import { useShell, useSimulation, useView } from "../app/hooks";
import { useWorkbench } from "../app/provider";
import { panelRoot } from "../simulation/store";
import { isDevice, recover, sourceFor } from "./binding";
import { parseProfile } from "./profile";
import type { Document } from "../shared/types";

// A previous automatic list of pins does not constitute a saved design.
// Inspecting the sidecar must not attach devices, grant control or persist a layout.
export async function hasLegacyPanel(doc: Document, root: string) {
  const source = await sourceFor(doc);
  const saved = recover(doc, root, source, true);
  if (saved?.layout || saved?.display) return true;
  const profile = saved?.profile ?? source.profile;
  if (!profile) return false;
  const { device } = parseProfile(profile);
  return !!doc.circuits
    .find((c) => c.name === root)
    ?.components.some((p) => isDevice(doc, p) && p.name === device);
}

export function useLegacyPanel() {
  const view = useView();
  const { doc } = view;
  const root = useSimulation((s) => panelRoot(s, view));
  const { stores } = useWorkbench();
  const request = useShell((s) => s.panelRequest);
  const [found, setFound] = useState<{ doc: Document; root: string }>();
  useEffect(() => {
    let current = true;
    const resolved = (exists: boolean) => {
      if (!current) return;
      setFound(exists && doc && root ? { doc, root } : undefined);
      const shell = stores.shell.getState();
      if (
        shell.right === "peripherals" &&
        shell.panelRequest === request &&
        (!exists || request?.root !== root || request?.documentId !== doc?.id)
      ) {
        shell.setSide("review", false);
        stores.shell.setState({
          right: "chat",
          panelRequest: undefined,
          panelClock: undefined,
        });
      }
    };
    if (doc?.path && root)
      void hasLegacyPanel(doc, root).then(resolved, () => resolved(false));
    else resolved(false);
    return () => {
      current = false;
    };
  }, [doc, root, request, stores]);
  return found?.doc === doc && found?.root === root && !!root;
}
