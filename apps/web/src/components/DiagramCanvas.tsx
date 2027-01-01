import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import ReactFlow, {
  Background,
  BackgroundVariant,
  ConnectionLineType,
  ConnectionMode,
  Controls,
  Handle,
  MarkerType,
  NodeResizer,
  Position,
  addEdge,
  applyEdgeChanges,
  applyNodeChanges,
  useEdgesState,
  useNodesState,
  type Connection,
  type Edge,
  type Node,
  type NodeProps,
} from "reactflow";
import "reactflow/dist/style.css";
import { WireEdge, type WireRouteMode } from "./WireEdge";
import type {
  ComponentType,
  DiagramEdge,
  DiagramNode,
  EdgeKind,
} from "../../../../packages/diagram-schema/src/index";

const COMPONENT_TYPES: { type: ComponentType; label: string; color: string }[] = [
  { type: "client", label: "Client", color: "#4A4F4B" },
  { type: "load_balancer", label: "Load balancer", color: "#255E80" },
  { type: "api_gateway", label: "API gateway", color: "#1B4D4B" },
  { type: "service", label: "Service", color: "#5A4587" },
  { type: "database", label: "Database", color: "#1E6B47" },
  { type: "cache", label: "Cache", color: "#9A6012" },
  { type: "queue", label: "Message queue", color: "#9E3E26" },
  { type: "cdn", label: "CDN", color: "#8C3460" },
  { type: "storage", label: "Storage", color: "#4B5563" },
  { type: "custom", label: "Custom component", color: "#6B706B" },
];

const EDGE_COLOR = "#1B4D4B";
const FREEHAND_COLOR = "#9A6012";

function colorFor(type: ComponentType) {
  return COMPONENT_TYPES.find((c) => c.type === type)?.color ?? "#8b98a5";
}

// Target handles on top/left, source handles on right/bottom. Drag from
// the right or bottom edge of one component to the top or left edge of
// another to connect them, standard left-to-right / top-to-bottom flow
// for a system diagram, but any node can be either end of any edge.
// NodeResizer gives every node drag handles when selected, so resizing
// does not require zooming the whole canvas.
interface SchemaNodeData {
  label: string;
  type: ComponentType;
  notes?: string;
}

function SchemaNode({ data, selected }: NodeProps<SchemaNodeData>) {
  const color = colorFor(data.type);
  const isCustom = data.type === "custom";
  return (
    <div className="schema-node" style={{ borderColor: color }}>
      <NodeResizer color={color} isVisible={selected} minWidth={120} minHeight={54} />
      <Handle type="target" position={Position.Top} id="top" style={{ background: color, borderColor: color }} />
      <Handle type="target" position={Position.Left} id="left" style={{ background: color, borderColor: color }} />
      <div className="node-type" style={{ color }}>
        {isCustom ? data.label : data.type.replace(/_/g, " ")}
      </div>
      {isCustom ? (
        <div className="node-custom-description">{data.notes || "Add a description"}</div>
      ) : (
        <>
          <div className="node-label">{data.label}</div>
          {data.notes && <div className="node-notes">{data.notes}</div>}
        </>
      )}
      <Handle type="source" position={Position.Right} id="right" style={{ background: color, borderColor: color }} />
      <Handle
        type="source"
        position={Position.Bottom}
        id="bottom"
        style={{ background: color, borderColor: color }}
      />
    </div>
  );
}

const nodeTypes = { schema: SchemaNode };
const edgeTypes = { wire: WireEdge };

function assignWireLanes(edges: Edge[]): Edge[] {
  const bySource = new Map<string, Edge[]>();
  edges.forEach((edge) => {
    const bucket = bySource.get(edge.source) ?? [];
    bucket.push(edge);
    bySource.set(edge.source, bucket);
  });

  return edges.map((edge) => {
    const bucket = bySource.get(edge.source) ?? [edge];
    const laneIndex = bucket.findIndex((item) => item.id === edge.id);
    return {
      ...edge,
      type: "wire",
      data: {
        ...(edge.data ?? {}),
        laneIndex,
        laneCount: bucket.length,
      },
    };
  });
}

interface Point {
  x: number;
  y: number;
}

interface DiagramCanvasProps {
  onChange: (payload: { nodes: DiagramNode[]; edges: DiagramEdge[] }) => void;
  initialDiagram?: {
    version: number;
    nodes: DiagramNode[];
    edges: DiagramEdge[];
  } | null;
}

export function DiagramCanvas({ onChange, initialDiagram }: DiagramCanvasProps) {
  const [nodes, setNodes, onNodesChange] = useNodesState<SchemaNodeData>([]);
  const [edges, setEdges, onEdgesChange] = useEdgesState([]);
  const idCounter = useRef(0);
  const hydratedVersionRef = useRef<number | null>(null);
  const [componentQuery, setComponentQuery] = useState("");

  useEffect(() => {
    if (!initialDiagram || hydratedVersionRef.current === initialDiagram.version) return;
    hydratedVersionRef.current = initialDiagram.version;

    let maxId = idCounter.current;
    const restoredNodes: Node<SchemaNodeData>[] = initialDiagram.nodes.map((n, idx) => {
      const match = /(\d+)$/.exec(n.id);
      if (match) maxId = Math.max(maxId, parseInt(match[1], 10));
      return {
        id: n.id,
        type: "schema",
        position: n.position ?? { x: (idx % 3) * 210, y: Math.floor(idx / 3) * 110 },
        data: {
          label: n.label,
          type: n.type,
          notes: n.notes,
        },
      };
    });

    const restoredEdges: Edge[] = assignWireLanes(
      initialDiagram.edges.map((e) => {
        const match = /(\d+)$/.exec(e.id);
        if (match) maxId = Math.max(maxId, parseInt(match[1], 10));
        const kind = e.kind ?? "sync";
        return {
          id: e.id,
          source: e.source,
          target: e.target,
          type: "wire",
          label: e.label,
          data: { kind, route: "auto" as WireRouteMode },
          style: {
            stroke: EDGE_COLOR,
            strokeWidth: 1.6,
            strokeDasharray: kind === "async" ? "5 4" : undefined,
          },
          markerEnd: { type: MarkerType.ArrowClosed, color: EDGE_COLOR, width: 16, height: 16 },
        };
      }),
    );

    idCounter.current = maxId;
    setNodes(restoredNodes);
    setEdges(restoredEdges);
  }, [initialDiagram, setNodes, setEdges]);

  const nodesRef = useRef(nodes);
  const edgesRef = useRef(edges);
  nodesRef.current = nodes;
  edgesRef.current = edges;

  const emitChange = useCallback(
    (nextNodes: Node[], nextEdges: Edge[]) => {
      const diagramNodes: DiagramNode[] = nextNodes.map((n) => ({
        id: n.id,
        type: (n.data as any).type,
        label: (n.data as any).label,
        notes: (n.data as any).notes || undefined,
        position: n.position,
      }));
      const diagramEdges: DiagramEdge[] = nextEdges.map((e) => ({
        id: e.id,
        source: e.source,
        target: e.target,
        label: e.label as string | undefined,
        kind: ((e.data as { kind?: EdgeKind } | undefined)?.kind ?? "sync"),
      }));
      onChange({ nodes: diagramNodes, edges: diagramEdges });
    },
    [onChange]
  );

  const handleNodesChange = useCallback(
    (changes: Parameters<typeof onNodesChange>[0]) => {
      setNodes((nds) => {
        const next = applyNodeChanges(changes, nds);
        setTimeout(() => emitChange(next, edgesRef.current), 0);
        return next;
      });
    },
    [setNodes, emitChange]
  );

  const handleEdgesChange = useCallback(
    (changes: Parameters<typeof onEdgesChange>[0]) => {
      setEdges((eds) => {
        const next = applyEdgeChanges(changes, eds);
        setTimeout(() => emitChange(nodesRef.current, next), 0);
        return next;
      });
    },
    [setEdges, emitChange]
  );

  const deleteSelected = useCallback(() => {
    const selectedNodeIds = new Set(nodesRef.current.filter((n) => n.selected).map((n) => n.id));
    const nextNodes = nodesRef.current.filter((n) => !n.selected);
    const nextEdges = edgesRef.current.filter(
      (e) => !e.selected && !selectedNodeIds.has(e.source) && !selectedNodeIds.has(e.target)
    );
    setNodes(nextNodes);
    setEdges(nextEdges);
    emitChange(nextNodes, nextEdges);
  }, [setNodes, setEdges, emitChange]);

  const handleConnect = useCallback(
    (connection: Connection) => {
      setEdges((eds) => {
        const next = assignWireLanes(
          addEdge(
            {
              ...connection,
              type: "wire",
              data: { kind: "sync", route: "auto" as WireRouteMode },
              style: { stroke: EDGE_COLOR, strokeWidth: 1.6 },
              markerEnd: { type: MarkerType.ArrowClosed, color: EDGE_COLOR, width: 16, height: 16 },
            },
            eds,
          ),
        );
        emitChange(nodesRef.current, next);
        return next;
      });
    },
    [setEdges, emitChange]
  );

  const addNode = useCallback(
    (type: ComponentType, label: string, notes = "") => {
      idCounter.current += 1;
      const NODE_WIDTH = 160;
      const NODE_HEIGHT = 64;
      const START_X = 56;
      const START_Y = 56;
      const COL_STEP = 212;
      const ROW_STEP = 112;
      const COLS = 4;
      const PAD = 20;

      const existing = nodesRef.current;
      let chosenPos = { x: START_X, y: START_Y };
      for (let slot = 0; slot < 80; slot++) {
        const col = slot % COLS;
        const row = Math.floor(slot / COLS);
        const cx = START_X + col * COL_STEP;
        const cy = START_Y + row * ROW_STEP;
        const overlaps = existing.some((n) => {
          const nw = typeof n.style?.width === "number" ? n.style.width : NODE_WIDTH;
          const nh = typeof n.style?.height === "number" ? n.style.height : NODE_HEIGHT;
          return (
            cx < n.position.x + nw + PAD &&
            cx + NODE_WIDTH + PAD > n.position.x &&
            cy < n.position.y + nh + PAD &&
            cy + NODE_HEIGHT + PAD > n.position.y
          );
        });
        if (!overlaps) {
          chosenPos = { x: cx, y: cy };
          break;
        }
      }

      const newNode: Node = {
        id: `n${idCounter.current}-${Date.now()}`,
        type: "schema",
        position: chosenPos,
        // Explicit starting size so NodeResizer has something to grow
        // or shrink from right away, rather than an implicit auto size.
        style: { width: NODE_WIDTH, height: NODE_HEIGHT },
        data: { label, type, notes },
      };
      setNodes((nds) => {
        const next = [...nds, newNode];
        emitChange(next, edgesRef.current);
        return next;
      });
    },
    [setNodes, emitChange]
  );

  const updateSelectedNode = useCallback((patch: Partial<SchemaNodeData>) => {
    setNodes((current) => {
      const next = current.map((node) =>
        node.selected ? { ...node, data: { ...node.data, ...patch } } : node
      );
      emitChange(next, edgesRef.current);
      return next;
    });
  }, [setNodes, emitChange]);

  const updateSelectedEdge = useCallback((patch: { label?: string; kind?: EdgeKind; route?: WireRouteMode }) => {
    setEdges((current) => {
      const next = current.map((edge) => {
        if (!edge.selected) return edge;
        const kind = patch.kind ?? (edge.data as { kind?: EdgeKind } | undefined)?.kind ?? "sync";
        const route = patch.route ?? (edge.data as { route?: WireRouteMode } | undefined)?.route ?? "auto";
        return {
          ...edge,
          type: "wire",
          label: patch.label ?? edge.label,
          data: { ...edge.data, kind, route },
          style: {
            ...edge.style,
            stroke: EDGE_COLOR,
            strokeWidth: 1.6,
            strokeDasharray: kind === "async" ? "5 4" : undefined,
          },
        };
      });
      emitChange(nodesRef.current, next);
      return next;
    });
  }, [setEdges, emitChange]);

  // --- Freehand drawing --------------------------------------------------
  // Intentionally separate from the structured nodes/edges: this is a
  // visual annotation layer only, not sent to the interviewer model,
  // which reasons over the structured diagram, not pixels. Painted
  // imperatively onto a <canvas> rather than through React state, so
  // dragging the pen does not trigger any React re-renders (an earlier
  // version forced a re-render on every pointermove, which was enough
  // to visibly break the React Flow canvas mid-drag).
  const [drawMode, setDrawMode] = useState<"none" | "draw" | "erase">("none");
  const [hasStrokes, setHasStrokes] = useState(false);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const ctxRef = useRef<CanvasRenderingContext2D | null>(null);
  const strokesRef = useRef<{ points: Point[]; isEraser: boolean }[]>([]);
  const currentPointsRef = useRef<Point[]>([]);
  const isDrawingRef = useRef(false);
  const currentIsEraserRef = useRef(false);

  const redrawAll = useCallback((ctx: CanvasRenderingContext2D, width: number, height: number) => {
    ctx.clearRect(0, 0, width, height);
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    for (const stroke of strokesRef.current) {
      if (stroke.points.length < 2) continue;
      if (stroke.isEraser) {
        ctx.globalCompositeOperation = "destination-out";
        ctx.lineWidth = 15;
      } else {
        ctx.globalCompositeOperation = "source-over";
        ctx.strokeStyle = FREEHAND_COLOR;
        ctx.lineWidth = 2.5;
      }
      ctx.beginPath();
      ctx.moveTo(stroke.points[0].x, stroke.points[0].y);
      for (let i = 1; i < stroke.points.length; i++) ctx.lineTo(stroke.points[i].x, stroke.points[i].y);
      ctx.stroke();
    }
    ctx.globalCompositeOperation = "source-over";
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    const container = canvas?.parentElement;
    if (!canvas || !container) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctxRef.current = ctx;

    const resize = () => {
      const rect = container.getBoundingClientRect();
      const dpr = window.devicePixelRatio || 1;
      // Setting width/height resets the canvas's pixel buffer and
      // transform, so this is always safe to call again on resize.
      canvas.width = rect.width * dpr;
      canvas.height = rect.height * dpr;
      canvas.style.width = `${rect.width}px`;
      canvas.style.height = `${rect.height}px`;
      ctx.scale(dpr, dpr);
      redrawAll(ctx, rect.width, rect.height);
    };

    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(container);
    return () => observer.disconnect();
  }, [redrawAll]);

  const pointFromEvent = (e: React.PointerEvent<HTMLCanvasElement>): Point => {
    const rect = e.currentTarget.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  };

  const handlePointerDown = useCallback((e: React.PointerEvent<HTMLCanvasElement>) => {
    if (drawMode === "none") return;
    const ctx = ctxRef.current;
    if (!ctx) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    const point = pointFromEvent(e);
    isDrawingRef.current = true;
    currentPointsRef.current = [point];
    currentIsEraserRef.current = drawMode === "erase";

    if (currentIsEraserRef.current) {
      ctx.globalCompositeOperation = "destination-out";
      ctx.lineWidth = 15;
    } else {
      ctx.globalCompositeOperation = "source-over";
      ctx.strokeStyle = FREEHAND_COLOR;
      ctx.lineWidth = 2.5;
    }

    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.beginPath();
    ctx.moveTo(point.x, point.y);
  }, [drawMode]);

  const handlePointerMove = useCallback((e: React.PointerEvent<HTMLCanvasElement>) => {
    if (drawMode === "none" || !isDrawingRef.current) return;
    const ctx = ctxRef.current;
    if (!ctx) return;
    const point = pointFromEvent(e);
    currentPointsRef.current.push(point);
    ctx.lineTo(point.x, point.y);
    ctx.stroke();
  }, [drawMode]);

  const finishStroke = useCallback(() => {
    if (!isDrawingRef.current) return;
    isDrawingRef.current = false;
    if (currentPointsRef.current.length > 1) {
      strokesRef.current.push({
        points: currentPointsRef.current,
        isEraser: currentIsEraserRef.current,
      });
      setHasStrokes(true);
    }
    currentPointsRef.current = [];
  }, []);

  const clearDrawing = useCallback(() => {
    strokesRef.current = [];
    const canvas = canvasRef.current;
    const ctx = ctxRef.current;
    if (canvas && ctx) {
      const rect = canvas.getBoundingClientRect();
      ctx.clearRect(0, 0, rect.width, rect.height);
    }
    setHasStrokes(false);
  }, []);

  const trayItems = useMemo(() => COMPONENT_TYPES, []);
  const hasSelection = nodes.some((n) => n.selected) || edges.some((e) => e.selected);
  const selectedNode = nodes.find((node) => node.selected);
  const selectedEdge = edges.find((edge) => edge.selected);
  const normalizedQuery = componentQuery.trim().toLowerCase();
  const filteredTrayItems = normalizedQuery
    ? trayItems.filter((item) => item.label.toLowerCase().includes(normalizedQuery) || item.type.includes(normalizedQuery))
    : trayItems.filter((item) => item.type !== "custom");

  const addCustomComponent = () => {
    const name = componentQuery.trim();
    if (!name) return;
    addNode("custom", name, name);
    setComponentQuery("");
  };

  return (
    <div className="canvas-panel">
      <div className="canvas-toolbar">
        <div className="component-tray-group">
          <div className="component-search">
            <input
              value={componentQuery}
              onChange={(event) => setComponentQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key !== "Enter") return;
                event.preventDefault();
                if (filteredTrayItems.length === 1) {
                  const item = filteredTrayItems[0];
                  addNode(item.type, item.label);
                  setComponentQuery("");
                } else addCustomComponent();
              }}
              placeholder="Search or add component..."
              aria-label="Search or add a diagram component"
            />
            {normalizedQuery && (
              <button type="button" className="tray-button custom-add-button" onClick={addCustomComponent}>
                + Add "{componentQuery.trim()}"
              </button>
            )}
          </div>
          {filteredTrayItems.map((item) => (
            <button
              key={item.type}
              type="button"
              className="tray-button"
              onClick={() => addNode(item.type, item.label)}
              title={`Add ${item.label}`}
            >
              <span className="tray-swatch" style={{ background: item.color }} />
              {item.label}
            </button>
          ))}
        </div>

        <div className="canvas-tools-group">
          <span className="tray-divider" aria-hidden="true" />
          <button
            type="button"
            className={`tray-button tray-tool ${drawMode === "draw" ? "active" : ""}`}
            onClick={() => setDrawMode((d) => (d === "draw" ? "none" : "draw"))}
            title={drawMode === "draw" ? "Switch back to arranging components" : "Sketch freehand notes or arrows on the canvas"}
          >
            <PencilIcon /> Draw
          </button>
          <button
            type="button"
            className={`tray-button tray-tool ${drawMode === "erase" ? "active" : ""}`}
            onClick={() => setDrawMode((d) => (d === "erase" ? "none" : "erase"))}
            title={drawMode === "erase" ? "Switch back to arranging components" : "Erase freehand notes"}
          >
            <EraserIcon /> Erase
          </button>
          {hasSelection && (
            <button
              type="button"
              className="tray-button tray-tool danger"
              onClick={deleteSelected}
              title="Delete selected components or connections (Backspace / Delete)"
            >
              <TrashIcon /> Delete
            </button>
          )}
          {hasStrokes && (
            <button type="button" className="tray-button tray-tool" onClick={clearDrawing} title="Clear the freehand sketch">
              Clear sketch
            </button>
          )}
        </div>
      </div>

      {(selectedNode || selectedEdge) && (
        <div className="canvas-inspector-bar">
          {selectedNode && (
            <div className="diagram-inspector">
              <span className="inspector-badge">Node</span>
              <input
                value={selectedNode.data.label}
                onChange={(event) => updateSelectedNode({ label: event.target.value })}
                aria-label="Component name"
                placeholder="Component name"
              />
              <select
                value={selectedNode.data.type}
                onChange={(event) => updateSelectedNode({ type: event.target.value as ComponentType })}
                aria-label="Component type"
              >
                {trayItems.map((item) => (
                  <option key={item.type} value={item.type}>
                    {item.label}
                  </option>
                ))}
              </select>
              <input
                className="inspector-notes"
                value={selectedNode.data.notes ?? ""}
                onChange={(event) => updateSelectedNode({ notes: event.target.value })}
                aria-label="Component description"
                placeholder="Responsibility / notes..."
              />
            </div>
          )}
          {selectedEdge && (
            <div className="diagram-inspector edge-inspector">
              <span className="inspector-badge">Connection</span>
              <select
                value={(selectedEdge.data as { kind?: EdgeKind } | undefined)?.kind ?? "sync"}
                onChange={(event) => updateSelectedEdge({ kind: event.target.value as EdgeKind })}
                aria-label="Connection type"
              >
                <option value="sync">Synchronous request</option>
                <option value="async">Asynchronous event</option>
                <option value="data_flow">Data flow</option>
              </select>
              <select
                value={(selectedEdge.data as { route?: WireRouteMode } | undefined)?.route ?? "auto"}
                onChange={(event) => updateSelectedEdge({ route: event.target.value as WireRouteMode })}
                aria-label="Wire route"
                title="Route wire around nodes"
              >
                <option value="auto">Auto wire</option>
                <option value="top">Route top</option>
                <option value="bottom">Route bottom</option>
                <option value="left">Route left</option>
                <option value="right">Route right</option>
              </select>
              <input
                className="inspector-notes"
                value={(selectedEdge.label as string | undefined) ?? ""}
                onChange={(event) => updateSelectedEdge({ label: event.target.value })}
                aria-label="Connection description"
                placeholder="Flow label, e.g. notification.created"
              />
            </div>
          )}
        </div>
      )}

      <div className="canvas-flow">
        <ReactFlow
          nodes={nodes}
          edges={edges}
          onNodesChange={handleNodesChange}
          onEdgesChange={handleEdgesChange}
          onConnect={handleConnect}
          nodeTypes={nodeTypes}
          edgeTypes={edgeTypes}
          connectionMode={ConnectionMode.Loose}
          connectionLineType={ConnectionLineType.SmoothStep}
          fitView
          panOnDrag={drawMode === "none"}
          zoomOnScroll={drawMode === "none"}
          nodesDraggable={drawMode === "none"}
          defaultEdgeOptions={{
            type: "wire",
            style: { stroke: EDGE_COLOR, strokeWidth: 1.6 },
            markerEnd: { type: MarkerType.ArrowClosed, color: EDGE_COLOR, width: 16, height: 16 },
          }}
          proOptions={{ hideAttribution: true }}
        >
          <Background variant={BackgroundVariant.Dots} gap={20} size={1.1} color="#ccc8bc" />
          <Controls showInteractive={false} />
        </ReactFlow>

        <div className={`freehand-layer ${drawMode !== "none" ? "active" : ""} ${drawMode === "erase" ? "erase-mode" : ""}`}>
          <canvas
            ref={canvasRef}
            className="freehand-canvas"
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={finishStroke}
            onPointerLeave={finishStroke}
          />
        </div>

        {nodes.length === 0 && !hasStrokes && (
          <div className="empty-canvas-hint">
            Add a component from the tray above, or hit Draw to sketch freehand
          </div>
        )}
      </div>
    </div>
  );
}

function PencilIcon() {
  return (
    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
      <path
        d="M12 20h9M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4 12.5-12.5Z"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function EraserIcon() {
  return (
    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
      <path
        d="m7 21-4.3-4.3c-1-1-1-2.5 0-3.4l9.6-9.6c1-1 2.5-1 3.4 0l5.6 5.6c1 1 1 2.5 0 3.4L13 21"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path d="M22 21H7" strokeLinecap="round" strokeLinejoin="round" />
      <path d="m5 11 9 9" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function TrashIcon() {
  return (
    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M3 6h18" />
      <path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6" />
      <path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2" />
    </svg>
  );
}
