"""Reuse an existing file's definition, or isolate an existing placement."""
from pathlib import Path

from .circuit import Circuit
from .errors import SDKError


def import_circuit(self, path, circuit=None, *, name=None, rename=None):
    """Copy a saved definition and its local dependencies into this draft."""
    source_revision = None
    if isinstance(path, Circuit):
        path._check()
        doc = path._owner
        if path._path or circuit is not None or doc._draft is not None or doc.dirty or doc.path is None:
            raise SDKError("Select a circuit definition from a saved source project.", code="REFERENCE")
        source_revision = doc.revision
        path, circuit = doc.path, path.name
    imported = self._change(
        "importCircuit", circuit=self.main.name, path=str(Path(path).resolve()),
        definition=circuit, name=name, rename=rename, sourceRevision=source_revision,
    )
    return self.circuit(imported)


def specialize_path(component, name):
    path = component.circuit._path
    root = component.circuit._root
    doc = component.circuit._owner
    doc._change("specializePath", circuit=root, path=path, component=component.id, name=name)
    # Each ancestor's definition changed. Rebind from the original root.
    parent = doc.circuit(root)
    for placement in path:
        parent = parent.component(placement).inside
    return parent.component(component.id)
