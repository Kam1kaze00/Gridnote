export const normalAngle = (n) => (((Math.round(n) % 360) + 540) % 360) - 180;
export function dragAngle(n, shift) {
  const near = Math.round(n / 90) * 90;
  return normalAngle(
    shift ? Math.round(n / 15) * 15 : Math.abs(n - near) <= 2 ? near : n,
  );
}
export function center([[x, y], [w, h]]) {
  return [x + w / 2, y + h / 2];
}
export function around([x, y], [cx, cy], angle) {
  const a = (angle * Math.PI) / 180,
    c = Math.cos(a),
    s = Math.sin(a);
  return [cx + (x - cx) * c - (y - cy) * s, cy + (x - cx) * s + (y - cy) * c];
}
export function uprightFrame(o) {
  const f = o.layoutFrame || o.frame;
  if (!o.rotation || !o.rotationAspect) return f;
  const [cx, cy] = center(f),
    a = (o.rotation * Math.PI) / 180,
    r = o.rotationAspect;
  const h = f[1][0] / (Math.abs(Math.cos(a)) * r + Math.abs(Math.sin(a))),
    w = r * h;
  return [
    [cx - w / 2, cy - h / 2],
    [w, h],
  ];
}
// Keep the visible part of a page fragment when its original layout extends past a page break.
function rectangle([[x, y], [w, h]]) {
  return [
    [x, y],
    [x + w, y],
    [x + w, y + h],
    [x, y + h],
  ];
}
function clippedPolygon(points, [[x, y], [w, h]]) {
  for (const [axis, edge, sign] of [
    [0, x, 1],
    [0, x + w, -1],
    [1, y, 1],
    [1, y + h, -1],
  ]) {
    const out = [];
    for (let i = 0; i < points.length; i++) {
      const b = points[i],
        a = points[(i + points.length - 1) % points.length];
      const inA = (a[axis] - edge) * sign >= 0,
        inB = (b[axis] - edge) * sign >= 0;
      if (inA !== inB) {
        const t = (edge - a[axis]) / (b[axis] - a[axis]);
        out.push(a.map((value, k) => value + t * (b[k] - value)));
      }
      if (inB) out.push(b);
    }
    points = out;
  }
  return points;
}
function rangeOf(points) {
  const xs = points.map((p) => p[0]),
    ys = points.map((p) => p[1]);
  const x = Math.min(...xs),
    y = Math.min(...ys);
  return [
    [x, y],
    [Math.max(...xs) - x, Math.max(...ys) - y],
  ];
}
export function turned(o, degrees) {
  const angle = normalAngle(degrees),
    delta = angle - (o.rotation || 0);
  if (!delta) return o;
  const pivot = center(o.frame);
  const cut = o.layoutFrame || o.rotationMask;
  const mask = cut
    ? clippedPolygon(o.rotationMask || rectangle(o.frame), o.frame).map((p) =>
        around(p, pivot, delta),
      )
    : null;
  if (mask && mask.length < 3) return o;
  const visible = mask ? rangeOf(mask) : null;
  if (visible && visible[1].some((n) => n <= 0)) return o;
  if (o.content.ink) {
    const pts = o.content.ink._0.map((p) => ({
      ...p,
      position: around(p.position, pivot, delta),
    }));
    let l = Infinity,
      t = Infinity,
      r = -Infinity,
      b = -Infinity;
    for (const {
      position: [x, y],
      radius,
    } of pts) {
      l = Math.min(l, x - radius);
      r = Math.max(r, x + radius);
      t = Math.min(t, y - radius);
      b = Math.max(b, y + radius);
    }
    return {
      ...o,
      frame: [
        [l, t],
        [r - l, b - t],
      ],
      ...(mask
        ? {
            rotationMask: mask,
            layoutFrame: [
              [l, t],
              [r - l, b - t],
            ],
            frame: visible,
          }
        : {}),
      rotation: angle,
      content: { ink: { ...o.content.ink, _0: pts } },
    };
  }
  const [w, h] = uprightFrame(o)[1],
    a = (angle * Math.PI) / 180,
    c = Math.abs(Math.cos(a)),
    s = Math.abs(Math.sin(a)),
    bw = w * c + h * s,
    bh = w * s + h * c;
  const layoutCenter = around(center(o.layoutFrame || o.frame), pivot, delta);
  const layout = [
    [layoutCenter[0] - bw / 2, layoutCenter[1] - bh / 2],
    [bw, bh],
  ];
  return {
    ...o,
    rotation: angle,
    rotationAspect: w / h,
    layoutFrame: mask ? layout : null,
    frame: visible || layout,
    ...(mask ? { rotationMask: mask } : {}),
  };
}
