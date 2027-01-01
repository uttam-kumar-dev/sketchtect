import {
  BaseEdge,
  EdgeLabelRenderer,
  Position,
  getSmoothStepPath,
  useStore,
  type EdgeProps,
} from "reactflow";

export type WireRouteMode = "auto" | "top" | "bottom" | "left" | "right";

export interface WireEdgeData {
  kind?: "sync" | "async" | "data_flow";
  route?: WireRouteMode;
  laneIndex?: number;
  laneCount?: number;
}

interface Box {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

function segmentIntersectsBox(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  box: Box,
  pad = 10,
): boolean {
  const x1 = box.x1 - pad;
  const y1 = box.y1 - pad;
  const x2 = box.x2 + pad;
  const y2 = box.y2 + pad;

  const minX = Math.min(ax, bx);
  const maxX = Math.max(ax, bx);
  const minY = Math.min(ay, by);
  const maxY = Math.max(ay, by);
  if (maxX < x1 || minX > x2 || maxY < y1 || minY > y2) return false;

  // Check if either endpoint lies inside or sample along segment.
  const steps = 8;
  for (let i = 1; i < steps; i++) {
    const t = i / steps;
    const px = ax + (bx - ax) * t;
    const py = ay + (by - ay) * t;
    if (px >= x1 && px <= x2 && py >= y1 && py <= y2) {
      return true;
    }
  }
  return false;
}

function buildRoundedOrthogonalPath(points: { x: number; y: number }[], radius = 8): string {
  if (points.length < 2) return "";
  let d = `M ${points[0].x} ${points[0].y}`;
  for (let i = 1; i < points.length - 1; i++) {
    const prev = points[i - 1];
    const curr = points[i];
    const next = points[i + 1];

    const dx1 = curr.x - prev.x;
    const dy1 = curr.y - prev.y;
    const len1 = Math.hypot(dx1, dy1);

    const dx2 = next.x - curr.x;
    const dy2 = next.y - curr.y;
    const len2 = Math.hypot(dx2, dy2);

    if (len1 < 1 || len2 < 1) {
      d += ` L ${curr.x} ${curr.y}`;
      continue;
    }

    const r = Math.min(radius, len1 / 2, len2 / 2);
    const p1x = curr.x - (dx1 / len1) * r;
    const p1y = curr.y - (dy1 / len1) * r;
    const p2x = curr.x + (dx2 / len2) * r;
    const p2y = curr.y + (dy2 / len2) * r;

    d += ` L ${p1x} ${p1y} Q ${curr.x} ${curr.y} ${p2x} ${p2y}`;
  }
  const last = points[points.length - 1];
  d += ` L ${last.x} ${last.y}`;
  return d;
}

export function WireEdge({
  id,
  source,
  target,
  sourceX,
  sourceY,
  targetX,
  targetY,
  sourcePosition,
  targetPosition,
  label,
  style,
  markerEnd,
  data,
  selected,
}: EdgeProps<WireEdgeData>) {
  const nodeBoxes = useStore((state) => {
    const boxes: { id: string; box: Box }[] = [];
    state.nodeInternals.forEach((node, nodeId) => {
      const pos = node.positionAbsolute ?? node.position;
      const w = node.width ?? (typeof node.style?.width === "number" ? node.style.width : 160);
      const h = node.height ?? (typeof node.style?.height === "number" ? node.style.height : 64);
      boxes.push({
        id: nodeId,
        box: { x1: pos.x, y1: pos.y, x2: pos.x + w, y2: pos.y + h },
      });
    });
    return boxes;
  });

  const routeMode: WireRouteMode = data?.route ?? "auto";
  const laneIndex = data?.laneIndex ?? 0;
  const laneCount = data?.laneCount ?? 1;
  const laneSpread = (laneIndex - (laneCount - 1) / 2) * 16;

  // Determine whether any intermediate node sits directly between source and target.
  const blockers = nodeBoxes.filter(
    ({ id: nid, box }) =>
      nid !== source &&
      nid !== target &&
      segmentIntersectsBox(sourceX, sourceY, targetX, targetY, box, 12),
  );

  let effectiveRoute: WireRouteMode = routeMode;
  if (routeMode === "auto" && blockers.length > 0) {
    // Route outside above or below the blocking cluster, whichever is shorter.
    const minBlockY = Math.min(...blockers.map((b) => b.box.y1));
    const maxBlockY = Math.max(...blockers.map((b) => b.box.y2));
    const topCost = Math.abs(sourceY - minBlockY) + Math.abs(targetY - minBlockY);
    const bottomCost = Math.abs(maxBlockY - sourceY) + Math.abs(maxBlockY - targetY);
    effectiveRoute = topCost <= bottomCost ? "top" : "bottom";
  }

  let edgePath = "";
  let labelX = (sourceX + targetX) / 2;
  let labelY = (sourceY + targetY) / 2;

  if (effectiveRoute !== "auto") {
    const relevantBoxes =
      routeMode === "auto"
        ? blockers.map((b) => b.box)
        : nodeBoxes.map((b) => b.box);

    const busMargin = 32 + Math.abs(laneIndex) * 14;
    const exitPad = 24;

    const sxOut =
      sourcePosition === Position.Left
        ? sourceX - exitPad
        : sourcePosition === Position.Right
          ? sourceX + exitPad
          : sourceX;
    const syOut =
      sourcePosition === Position.Top
        ? sourceY - exitPad
        : sourcePosition === Position.Bottom
          ? sourceY + exitPad
          : sourceY;
    const txOut =
      targetPosition === Position.Left
        ? targetX - exitPad
        : targetPosition === Position.Right
          ? targetX + exitPad
          : targetX;
    const tyOut =
      targetPosition === Position.Top
        ? targetY - exitPad
        : targetPosition === Position.Bottom
          ? targetY + exitPad
          : targetY;

    let pts: { x: number; y: number }[];
    if (effectiveRoute === "top" || effectiveRoute === "bottom") {
      const boundY =
        effectiveRoute === "top"
          ? Math.min(syOut, tyOut, ...relevantBoxes.map((b) => b.y1)) - busMargin
          : Math.max(syOut, tyOut, ...relevantBoxes.map((b) => b.y2)) + busMargin;
      pts = [
        { x: sourceX, y: sourceY },
        { x: sxOut, y: syOut },
        { x: sxOut, y: boundY },
        { x: txOut, y: boundY },
        { x: txOut, y: tyOut },
        { x: targetX, y: targetY },
      ];
      labelX = (sxOut + txOut) / 2;
      labelY = boundY;
    } else {
      const boundX =
        effectiveRoute === "left"
          ? Math.min(sxOut, txOut, ...relevantBoxes.map((b) => b.x1)) - busMargin
          : Math.max(sxOut, txOut, ...relevantBoxes.map((b) => b.x2)) + busMargin;
      pts = [
        { x: sourceX, y: sourceY },
        { x: sxOut, y: syOut },
        { x: boundX, y: syOut },
        { x: boundX, y: tyOut },
        { x: txOut, y: tyOut },
        { x: targetX, y: targetY },
      ];
      labelX = boundX;
      labelY = (syOut + tyOut) / 2;
    }
    edgePath = buildRoundedOrthogonalPath(pts, 8);
  } else {
    const [path, lx, ly] = getSmoothStepPath({
      sourceX,
      sourceY,
      sourcePosition,
      targetX,
      targetY,
      targetPosition,
      borderRadius: 8,
      offset: 24 + laneSpread,
    });
    edgePath = path;
    labelX = lx;
    labelY = ly;
  }

  return (
    <>
      <BaseEdge
        id={id}
        path={edgePath}
        markerEnd={markerEnd}
        style={{
          ...style,
          strokeWidth: selected ? 2.2 : (style?.strokeWidth ?? 1.6),
        }}
      />
      {label && (
        <EdgeLabelRenderer>
          <div
            className="wire-edge-label"
            style={{
              transform: `translate(-50%, -50%) translate(${labelX}px, ${labelY}px)`,
            }}
          >
            {label}
          </div>
        </EdgeLabelRenderer>
      )}
    </>
  );
}
