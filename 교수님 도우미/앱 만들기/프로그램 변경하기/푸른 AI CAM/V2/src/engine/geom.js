/* =====================================================================
 * 푸른 AI CAM - [공통 엔진: 2D 형상] engine/geom.js  (V0.5)
 * 역할: 가공 경로 생성기가 쓰는 다각형 연산 (오프셋·불리언·면적·포함 판정)
 *   - 계산은 Clipper 6.4.2 (Boost 라이선스, src/vendor) 정수 좌표(1µm 단위)로 수행
 *   - 다각형 표현: 점 배열 [[x, y], …] (닫힌 다각형, 마지막 점 = 첫 점 아님)
 *   - 영역(region) 표현: { outer: [[x,y]…], islands: [[[x,y]…], …] }  (섬 = 남겨 둘 부분)
 * 주의: 독립 NC 검증기(verify/nc-fanuc.js)는 이 모듈을 쓰지 않는다 (검증 독립성).
 * ===================================================================== */
(function (root) {
  'use strict';
  const P = root.PCAM;
  // 브라우저: 앞에서 불러온 window.ClipperLib / Node 테스트: vendor 파일을 직접 불러옴
  const CL = root.ClipperLib || (typeof require === 'function' ? require('../vendor/clipper-6.4.2.js') : null);
  const SC = 1000;          // mm → µm 정수
  const ARC_TOL = 0.004;    // 원호를 선분으로 나눌 때 허용 오차 (mm)
  const toNum = P.toNum;

  const toPath = (pts, dx, dy) => pts.map(p => ({ X: Math.round((p[0] + (dx || 0)) * SC), Y: Math.round((p[1] + (dy || 0)) * SC) }));
  const fromPath = path => path.map(q => [q.X / SC, q.Y / SC]);
  function area(pts) { let a = 0; for (let i = 0, n = pts.length; i < n; i++) { const p = pts[i], q = pts[(i + 1) % n]; a += p[0] * q[1] - q[0] * p[1]; } return a / 2; }
  const ccw = pts => (area(pts) < 0 ? pts.slice().reverse() : pts);
  const cw = pts => (area(pts) > 0 ? pts.slice().reverse() : pts);
  function bbox(list) {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    list.forEach(pts => pts.forEach(p => { x0 = Math.min(x0, p[0]); x1 = Math.max(x1, p[0]); y0 = Math.min(y0, p[1]); y1 = Math.max(y1, p[1]); }));
    return { x0, y0, x1, y1 };
  }
  function perimeter(pts) { let L = 0; for (let i = 0, n = pts.length; i < n; i++) { const p = pts[i], q = pts[(i + 1) % n]; L += Math.hypot(q[0] - p[0], q[1] - p[1]); } return L; }

  /* ---------- 기본 형상 → 다각형 ---------- */
  function arcSegs(r) { return Math.max(8, Math.ceil(Math.PI / Math.acos(Math.max(-1, 1 - ARC_TOL / Math.max(r, 1e-6))))); }
  function circlePoly(cx, cy, r) { const n = arcSegs(r), out = []; for (let i = 0; i < n; i++) { const a = 2 * Math.PI * i / n; out.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]); } return out; }
  // [V1] cr: 숫자(네 모서리 같음) 또는 [오른위, 왼위, 왼아래, 오른아래] 4개 (모서리별 R)
  function rrectPoly(cx, cy, w, h, cr) {
    if (Array.isArray(cr)) {
      const rs = cr.map(v => Math.max(0, Math.min(toNum(v, 0), w / 2, h / 2)));
      if (rs.every(v => Math.abs(v - rs[0]) < 1e-9)) return rrectPoly(cx, cy, w, h, rs[0]);
      const out = [], K = [[1, 1, 0], [-1, 1, Math.PI / 2], [-1, -1, Math.PI], [1, -1, 1.5 * Math.PI]];
      K.forEach(([sx, sy, a0], k) => {
        const r = rs[k], kx = cx + sx * (w / 2 - r), ky = cy + sy * (h / 2 - r);
        if (r < 1e-6) { out.push([cx + sx * w / 2, cy + sy * h / 2]); return; }
        const n = Math.max(2, Math.ceil(arcSegs(r) / 4));
        for (let i = 0; i <= n; i++) { const a = a0 + Math.PI / 2 * i / n; out.push([kx + r * Math.cos(a), ky + r * Math.sin(a)]); }
      });
      return out;
    }
    cr = Math.max(0, Math.min(cr, w / 2, h / 2));
    if (cr < 1e-6) return [[cx + w / 2, cy - h / 2], [cx + w / 2, cy + h / 2], [cx - w / 2, cy + h / 2], [cx - w / 2, cy - h / 2]];
    const out = [], n = Math.max(2, Math.ceil(arcSegs(cr) / 4));
    const corner = (kx, ky, a0) => { for (let i = 0; i <= n; i++) { const a = a0 + Math.PI / 2 * i / n; out.push([kx + cr * Math.cos(a), ky + cr * Math.sin(a)]); } };
    corner(cx + w / 2 - cr, cy + h / 2 - cr, 0); corner(cx - w / 2 + cr, cy + h / 2 - cr, Math.PI / 2);
    corner(cx - w / 2 + cr, cy - h / 2 + cr, Math.PI); corner(cx + w / 2 - cr, cy - h / 2 + cr, 1.5 * Math.PI);
    return out;
  }
  // [V0.5] 정다각형 (변 n, 외접원 반경 R, 회전 rot°, 모서리 R cr). 기본 방향: 아래 변이 수평
  function ngonPoly(n, R, rotDeg, cr) {
    n = Math.max(3, Math.min(24, Math.round(toNum(n, 6)))); R = Math.max(0, toNum(R, 0)); cr = Math.max(0, Math.min(toNum(cr, 0), R * Math.cos(Math.PI / n) - 1e-6));
    const out = [], base = toNum(rotDeg, 0) * Math.PI / 180 - Math.PI / 2 + Math.PI / n, half = Math.PI / n;
    for (let k = 0; k < n; k++) {
      const a = base + 2 * Math.PI * k / n;
      if (cr < 1e-6) { out.push([R * Math.cos(a), R * Math.sin(a)]); continue; }
      const d = R - cr / Math.cos(half), cx = d * Math.cos(a), cy = d * Math.sin(a);
      const seg = Math.max(1, Math.ceil(2 * half / (2 * Math.acos(Math.max(-1, 1 - ARC_TOL / cr)))));
      for (let j = 0; j <= seg; j++) { const t = a - half + 2 * half * j / seg; out.push([cx + cr * Math.cos(t), cy + cr * Math.sin(t)]); }
    }
    return out;
  }
  // 공정의 형상 매개변수 → 영역 (anchor 기준 상대 좌표)
  function shapeRegion(o) {
    if (o.shape === 'circle') return { outer: circlePoly(0, 0, toNum(o.dia, 0) / 2), islands: [] };
    if (o.shape === 'ngon') return { outer: ngonPoly(o.sides, toNum(o.dia, 0) / 2, o.rot, o.cr), islands: [] };
    if (o.shape === 'poly') {
      const pl = o.poly || {};
      return { outer: Array.isArray(pl.outer) ? ccw(pl.outer) : [], islands: Array.isArray(pl.islands) ? pl.islands.map(cw) : [] };
    }
    return { outer: rrectPoly(0, 0, toNum(o.w, 0), toNum(o.h, 0), Array.isArray(o.crs) && o.crs.length === 4 ? o.crs : toNum(o.cr, 0)), islands: [] }; // [V1] 모서리별 R
  }
  function regionPaths(reg, dx, dy) { return [toPath(ccw(reg.outer), dx, dy)].concat((reg.islands || []).map(isl => toPath(cw(isl), dx, dy))); }

  /* ---------- 오프셋 ---------- */
  // paths(Clipper 경로들, 바깥=반시계·구멍=시계) 를 delta(mm) 만큼 오프셋 → ExPolygon 목록 [{ outer, holes }]
  function offsetEx(paths, delta, tol) {
    const co = new CL.ClipperOffset(2, (tol || ARC_TOL) * SC); // [V0.5 검토] tol: 원호 근사 허용 오차 (황삭은 크게 → NC 줄 수 감소)
    co.AddPaths(paths, CL.JoinType.jtRound, CL.EndType.etClosedPolygon);
    const tree = new CL.PolyTree();
    co.Execute(tree, delta * SC);
    return CL.JS.PolyTreeToExPolygons(tree).map(e => ({ outer: e.outer, holes: e.holes || [] })).filter(e => Math.abs(CL.Clipper.Area(e.outer)) > 1e-3 * SC * SC);
  }
  const exPaths = ex => [ex.outer].concat(ex.holes);
  function offsetPts(list, delta) { return offsetEx(list.map(pts => toPath(pts)), delta).map(e => ({ outer: fromPath(e.outer), holes: e.holes.map(fromPath) })); }

  /* ---------- 판정 ---------- */
  // 점이 영역(Clipper 경로들) 안인지: 바깥 안이고 모든 구멍 밖
  function inPaths(paths, x, y) {
    const pt = { X: Math.round(x * SC), Y: Math.round(y * SC) };
    let inside = false;
    paths.forEach(p => { const r = CL.Clipper.PointInPolygon(pt, p); if (r !== 0) inside = !inside; });
    return inside;
  }
  function segDist(px, py, ax, ay, bx, by) {
    const vx = bx - ax, vy = by - ay, L2 = vx * vx + vy * vy;
    let t = L2 > 0 ? ((px - ax) * vx + (py - ay) * vy) / L2 : 0; t = Math.max(0, Math.min(1, t));
    return Math.hypot(px - ax - t * vx, py - ay - t * vy);
  }
  function distToPts(list, x, y) { let d = Infinity; list.forEach(pts => { for (let i = 0, n = pts.length; i < n; i++) { const a = pts[i], b = pts[(i + 1) % n]; d = Math.min(d, segDist(x, y, a[0], a[1], b[0], b[1])); } }); return d; }
  // 다각형 정리: 자기 교차·중복 점 제거. 결과 영역 목록
  function cleanRegion(reg) {
    const paths = regionPaths(reg, 0, 0);
    const c = new CL.Clipper(); c.AddPaths(paths, CL.PolyType.ptSubject, true);
    const tree = new CL.PolyTree(); c.Execute(CL.ClipType.ctUnion, tree, CL.PolyFillType.pftEvenOdd, CL.PolyFillType.pftEvenOdd);
    return CL.JS.PolyTreeToExPolygons(tree).map(e => ({ outer: fromPath(e.outer), islands: (e.holes || []).map(fromPath) }));
  }
  // 두 다각형 목록의 겹치는 면적 (mm²)
  function overlapArea(aList, bList) {
    const c = new CL.Clipper(); c.AddPaths(aList.map(p => toPath(ccw(p))), CL.PolyType.ptSubject, true); c.AddPaths(bList.map(p => toPath(ccw(p))), CL.PolyType.ptClip, true);
    const sol = new CL.Paths(); c.Execute(CL.ClipType.ctIntersection, sol, CL.PolyFillType.pftNonZero, CL.PolyFillType.pftNonZero);
    return sol.reduce((s, p) => s + Math.abs(CL.Clipper.Area(p)), 0) / (SC * SC);
  }

  // [V0.5 검토] 공구가 닿지 않는 부분: 영역 − (영역을 d 만큼 줄였다가 rt 만큼 다시 넓힌 것). 조각별 면적(mm²)
  function unreachable(paths, rt, aw) {
    const open = [].concat(...offsetEx([].concat(...offsetEx(paths, -(rt + aw)).map(exPaths)), rt + aw).map(exPaths));
    const c = new CL.Clipper(); c.AddPaths(paths, CL.PolyType.ptSubject, true); if (open.length) c.AddPaths(open, CL.PolyType.ptClip, true);
    const sol = new CL.Paths(); c.Execute(CL.ClipType.ctDifference, sol, CL.PolyFillType.pftNonZero, CL.PolyFillType.pftNonZero);
    return sol.map(p => Math.abs(CL.Clipper.Area(p)) / (SC * SC)).filter(a => a > 1e-3).sort((a, b) => b - a);
  }
  // [V0.5 검토] 단계 사이 '한 번에 깊게 깎을 살': 이번 단계(벽 여유 aw)가 깎는 곳 − 앞 단계(벽 여유 pw)가 깎은 곳.
  // 정상이면 벽을 따라 (pw − aw) 두께 띠(뾰족한 모서리는 몇 배)뿐 → 2(pw − aw)+0.05 만큼 줄이면 사라짐. 남으면 앞 단계가 못 들어간 좁은 곳(목·섬 틈)
  function stageExtra(paths, rt, pw, aw) {
    const cut = d => [].concat(...offsetEx([].concat(...offsetEx(paths, -(rt + d)).map(exPaths)), rt).map(exPaths));
    const A = cut(aw), B = cut(pw);
    if (!A.length) return 0;
    const c = new CL.Clipper(); c.AddPaths(A, CL.PolyType.ptSubject, true); if (B.length) c.AddPaths(B, CL.PolyType.ptClip, true);
    const sol = new CL.Paths(); c.Execute(CL.ClipType.ctDifference, sol, CL.PolyFillType.pftNonZero, CL.PolyFillType.pftNonZero);
    if (!sol.length) return 0;
    const core = offsetEx(sol, -(2.5 * Math.max(0, pw - aw) + 0.05)); // 뾰족한 모서리 띠(두께가 몇 배)는 지움
    return core.reduce((s, e) => s + Math.abs(CL.Clipper.Area(e.outer)) / (SC * SC), 0);
  }
  P.GEOM = Object.freeze({ unreachable, stageExtra, ngonPoly, SC, ARC_TOL, ok: !!CL, toPath, fromPath, area, ccw, cw, bbox, perimeter, circlePoly, rrectPoly, shapeRegion, regionPaths, offsetEx, exPaths, offsetPts, inPaths, segDist, distToPts, cleanRegion, overlapArea });
})(typeof globalThis !== 'undefined' ? globalThis : this);
