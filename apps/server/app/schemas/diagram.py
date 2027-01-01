"""
Diagram schema.

This is the contract between the frontend canvas and the model layer.
The canvas serializes whatever the candidate draws into this shape, and
every model provider receives the same shape regardless of whether it
is a local model or an API model. Keeping this structured, instead of
only sending a rendered image, is what lets small local models reason
about the diagram reliably.

This mirrors packages/diagram-schema on the TypeScript side. If you
change one, change the other.
"""

from __future__ import annotations

from enum import Enum
from typing import Optional

from pydantic import BaseModel, Field, model_validator


class ComponentType(str, Enum):
    client = "client"
    load_balancer = "load_balancer"
    api_gateway = "api_gateway"
    service = "service"
    database = "database"
    cache = "cache"
    queue = "queue"
    cdn = "cdn"
    storage = "storage"
    custom = "custom"


class EdgeKind(str, Enum):
    sync = "sync"
    async_ = "async"
    data_flow = "data_flow"


class Position(BaseModel):
    x: float
    y: float


class DiagramNode(BaseModel):
    id: str
    type: ComponentType
    label: str
    notes: Optional[str] = None
    position: Position


class DiagramEdge(BaseModel):
    id: str
    source: str
    target: str
    label: Optional[str] = None
    kind: EdgeKind


class DiagramSnapshot(BaseModel):
    version: int = Field(..., description="Monotonic version, incremented on every meaningful change")
    timestamp: int = Field(..., description="Epoch milliseconds, used for report timelines")
    nodes: list[DiagramNode] = Field(default_factory=list)
    edges: list[DiagramEdge] = Field(default_factory=list)

    @model_validator(mode="after")
    def edges_reference_existing_nodes(self) -> "DiagramSnapshot":
        node_ids = {n.id for n in self.nodes}
        for edge in self.edges:
            if edge.source not in node_ids or edge.target not in node_ids:
                raise ValueError(f"Edge {edge.id} references a node id that does not exist")
        return self


class DiagramEventType(str, Enum):
    node_added = "node_added"
    node_moved = "node_moved"
    node_edited = "node_edited"
    node_removed = "node_removed"
    edge_added = "edge_added"
    edge_removed = "edge_removed"


class DiagramEvent(BaseModel):
    type: DiagramEventType
    timestamp: int
    node_id: Optional[str] = None
    edge_id: Optional[str] = None


def snapshot_to_prompt(snapshot: DiagramSnapshot) -> str:
    """
    Renders a snapshot down to a compact sanitized text block for the model prompt.
    Kept intentionally terse, since this gets sent on every model call.
    """
    def _clean(value: str, limit: int = 120) -> str:
        return value.replace("<", "").replace(">", "").replace("\r", " ").replace("\n", " ").strip()[:limit]

    node_lines = [
        f'- [{_clean(n.id, 60)}] {n.type.value}: "{_clean(n.label)}"'
        + (f" (notes: {_clean(n.notes, 300)})" if n.notes else "")
        for n in snapshot.nodes
    ]
    edge_lines = []
    for e in snapshot.edges:
        arrow = "-->>" if e.kind == EdgeKind.async_ else "-->"
        label = f" ({_clean(e.label)})" if e.label else ""
        edge_lines.append(f"- {_clean(e.source, 60)} {arrow} {_clean(e.target, 60)}{label}")

    lines = [f"Diagram version {snapshot.version}, {len(snapshot.nodes)} components:"]
    lines.extend(node_lines)
    lines.append("Connections:")
    lines.extend(edge_lines if edge_lines else ["(none yet)"])
    return "\n".join(lines)
