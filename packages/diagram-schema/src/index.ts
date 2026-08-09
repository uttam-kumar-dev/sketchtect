/**
 * Shared diagram schema.
 *
 * This is the contract between the frontend canvas and the model layer.
 * The canvas serializes whatever the candidate draws into this shape,
 * and every model provider receives the same shape regardless of whether
 * it is a local model or an API model. Keeping this structured, instead
 * of only sending a rendered image, is what lets small local models
 * reason about the diagram reliably.
 */

export type ComponentType =
  | "client"
  | "load_balancer"
  | "api_gateway"
  | "service"
  | "database"
  | "cache"
  | "queue"
  | "cdn"
  | "storage"
  | "custom";

export interface DiagramNode {
  id: string;
  type: ComponentType;
  label: string;
  /** Free text notes the candidate attached to this node, if any. */
  notes?: string;
  position: { x: number; y: number };
}

export type EdgeKind = "sync" | "async" | "data_flow";

export interface DiagramEdge {
  id: string;
  source: string;
  target: string;
  label?: string;
  kind: EdgeKind;
}

export interface DiagramSnapshot {
  /** Monotonic version number, incremented on every meaningful change. */
  version: number;
  /** Server timestamp in epoch milliseconds, used for report timelines. */
  timestamp: number;
  nodes: DiagramNode[];
  edges: DiagramEdge[];
}

/**
 * A single edit the candidate made. The orchestrator logs a stream of
 * these, and the report engine later turns them into metrics like
 * "iteration count" and "diagram idle time".
 */
export type DiagramEventType =
  | "node_added"
  | "node_moved"
  | "node_edited"
  | "node_removed"
  | "edge_added"
  | "edge_removed";

export interface DiagramEvent {
  type: DiagramEventType;
  timestamp: number;
  nodeId?: string;
  edgeId?: string;
}

/** Basic structural validation, kept dependency free on purpose. */
export function isValidSnapshot(snapshot: DiagramSnapshot): boolean {
  const nodeIds = new Set(snapshot.nodes.map((n) => n.id));
  if (nodeIds.size !== snapshot.nodes.length) return false;
  for (const edge of snapshot.edges) {
    if (!nodeIds.has(edge.source) || !nodeIds.has(edge.target)) return false;
  }
  return true;
}

/**
 * Renders a snapshot down to a compact text block for the model prompt.
 * Kept intentionally terse, since this gets sent on every model call.
 */
export function snapshotToPrompt(snapshot: DiagramSnapshot): string {
  const nodeLines = snapshot.nodes.map(
    (n) => `- [${n.id}] ${n.type}: "${n.label}"${n.notes ? ` (notes: ${n.notes})` : ""}`
  );
  const edgeLines = snapshot.edges.map((e) => {
    const arrow = e.kind === "async" ? "-->>" : "-->";
    return `- ${e.source} ${arrow} ${e.target}${e.label ? ` (${e.label})` : ""}`;
  });
  return [
    `Diagram version ${snapshot.version}, ${snapshot.nodes.length} components:`,
    ...nodeLines,
    "Connections:",
    ...(edgeLines.length ? edgeLines : ["(none yet)"]),
  ].join("\n");
}
