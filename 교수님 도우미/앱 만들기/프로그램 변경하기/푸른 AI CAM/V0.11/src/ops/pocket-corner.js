/* =====================================================================
 * 푸른 AI CAM - [가공 모듈: 포켓 코너 파기] ops/pocket-corner.js  (V0.10)
 * 역할: 사각 포켓의 네 모서리에 남는 둥근 살(R = 공구 반경)을 엔드밀로 위에서 아래로 내려가며 파낸다 (pocketCorner).
 *   - 위치: 공구 원이 모서리 꼭짓점을 지나도록, 모서리에서 대각선 안쪽으로 (공구 반경/√2, 공구 반경/√2).
 *     → 벽 밖으로 공구 반경의 약 29% 만큼 파고든다 (끼워 맞출 상대 부품의 직각 모서리가 들어갈 자리).
 *   - 깊이: 포켓 바닥보다 extra(0~0.3mm, 기본 0.1) 만큼 더. 관통 포켓은 더 파지 않는다.
 *   - 순서: 같은 포켓의 측벽 가공 뒤 (같은 그룹의 뒤 공정). 이미 깎인 포켓 모서리 옆에서 내려가므로 공구 옆면만 살을 깎는다.
 *     독립 NC 검증기는 '이미 깎인 곳 옆(공구 반경 60% 이내)에서 0.3mm 이내로 더 내려가는 하강'만 허용한다.
 *   - 경로: 코너마다 R점 → G01 하강(이송의 30%) → G00 R점. 코너 사이는 R점 높이에서 급속.
 * 의존: engine/*, ops/hole-common.js, ops/mill-common.js, ops/pocket.js (pocketDepth)
 * ===================================================================== */
(function (root) {
  'use strict';
  const P = root.PCAM, H = P.HOLE, MC = P.MILL;
  const { toNum, r3, EPS } = P;
  const PARAMS = { shape: 'rect', w: 40, h: 30, cr: 0, extra: 0.1 };
  const EXTRA_MAX = 0.3;
  const extraOf = op => (op.thru ? 0 : Math.max(0, Math.min(EXTRA_MAX, toNum(op.extra, 0.1))));
  const depthOf = (op, st) => P.pocketDepth(op, st) + extraOf(op);
  // 코너 4곳의 공구 중심 (포켓 중심 기준)
  function centers(op, tool) {
    const k = tool.dia / 2 / Math.SQRT2, ax = r3(toNum(op.w, 0) / 2 - k), ay = r3(toNum(op.h, 0) / 2 - k);
    return [[ax, ay], [-ax, ay], [-ax, -ay], [ax, -ay]];
  }
  function cornerMoves(s, tool, c) {
    const pk = s.pk, cs = centers(pk, tool), F = Math.max(1, Math.round(s.feed * 0.3)), B = MC.builder();
    cs.forEach((q, k) => {
      const x = r3(c.x + q[0]), y = r3(c.y + q[1]);
      if (k > 0) B.push(0, x, y, s.r);   // 다음 코너로 (R점 높이 급속)
      B.push(1, x, y, s.z, F);           // 위에서 아래로 하강
      B.push(0, x, y, s.r);              // R점으로 급속 복귀
    });
    return { sx: r3(c.x + cs[0][0]), sy: r3(c.y + cs[0][1]), moves: B.M };
  }
  // 검증기용 허용 영역: 코너마다 공구 지름 원, 바닥 = 포켓 바닥 − extra
  function regions(o, h, st, tool) {
    if (!tool || !(tool.dia > 0)) return [];
    const floorZ = -depthOf(o, st);
    return centers(o, tool).map(q => ({ shape: 'circle', cx: r3(h.x + q[0]), cy: r3(h.y + q[1]), w: 0, h: 0, cr: 0, dia: tool.dia + 0.02, floorZ, corner: true }));
  }
  function validate(ctx) {
    const { op, oi, ops, tool, d, on, add } = ctx;
    H.validateConditions(ctx);
    const rt = tool.dia / 2, e = toNum(op.extra, NaN);
    if (!(op.w > 0 && op.h > 0)) add('error', 5, on + ': 포켓 가로·세로가 0 이하입니다.');
    if (!(e >= 0 && e <= EXTRA_MAX + EPS)) add('error', 9, on + ': 바닥보다 더 파는 깊이는 0~' + EXTRA_MAX + 'mm 여야 합니다.');
    if (Math.min(toNum(op.w, 0), toNum(op.h, 0)) < 2 * tool.dia - EPS) add('error', 5, on + ': 포켓이 작아 코너 파기 자리가 서로 겹칩니다 (포켓 폭이 공구 지름의 2배 이상이어야 함).');
    if (toNum(op.cr, 0) >= rt - EPS) add('warn', 5, on + ': 코너 R' + op.cr + ' 이 공구 반경 이상이라 코너에 남는 살이 없습니다 (코너 파기가 필요 없음).');
    if (tool.flute > 0 && d.depth > tool.flute + EPS) add('error', 8, on + ': 코너 파기 깊이 ' + d.depth + ' 가 공구 유효 날 길이 ' + tool.flute + ' 를 넘습니다.');
    // 같은 그룹 앞 공정에, 같은 크기 포켓을 같은 지름 공구로 깎는 공정이 있어야 한다 (그 옆에서 내려감)
    const before = (ops || []).slice(0, oi).filter(o => { const df = P.OPS.get(o.type); return df && df.mill === 'pocket' && o.shape === 'rect' && Math.abs(toNum(o.w, 0) - op.w) < 1e-6 && Math.abs(toNum(o.h, 0) - op.h) < 1e-6; });
    if (!before.length) add('error', 5, on + ': 코너 파기는 같은 포켓을 먼저 깎은 뒤에 합니다 (앞에 같은 크기의 포켓 공정이 없음).');
    else {
      // [V0.10 검토] 그 포켓이 실제로 깎인 깊이·공구와 맞아야 한다: 옆에 이미 깎인 자리가 있어야 옆날로만 깎는다
      const st = ctx.st, tm = ctx.tm, deep = Math.max(...before.map(o => P.pocketDepth(o, st) - (/Rough$|Semi$/.test(o.type) ? toNum(o.allowFloor, 0) : 0)));
      if (d.depth > deep + EXTRA_MAX + EPS) add('error', 8, on + ': 코너 파기 깊이 ' + d.depth + ' 가 앞에서 깎은 포켓 깊이 ' + r3(deep) + ' 보다 ' + EXTRA_MAX + 'mm 넘게 깊습니다 — 안 깎인 소재로 수직 하강합니다. 포켓 깊이와 맞추세요.');
      const sameDia = before.some(o => { const t = tm && tm.get(o.toolNo); return t && Math.abs(t.dia - tool.dia) < 1e-6 && toNum(o.allowWall, 0) < 0.5 + EPS; });
      if (!sameDia) add('error', 4, on + ': 코너 파기 공구 Ø' + tool.dia + ' 와 같은 지름으로 깎은 포켓 공정이 앞에 없습니다 (같은 엔드밀로 측벽을 깎은 뒤에 코너를 팝니다).');
    }
    // 코너 자리는 포켓 벽 밖으로 나가므로 클램프와의 거리도 여기서 확인
    const proj = ctx.project, g = ctx.g;
    if (proj && g) (proj.clamps || []).forEach((c, ci) => {
      const cr = P.clampRect(c, rt + 1);
      if (g.holes.some(h => P.isNum(h.x) && P.isNum(h.y) && centers(op, tool).some(q => P.inRect(h.x + q[0], h.y + q[1], cr)))) add('error', 10, on + ': 코너 파기 자리가 클램프 ' + (ci + 1) + ' 와 겹칩니다 (공구 충돌).');
    });
    add('warn', 5, on + ': 코너 4곳을 벽 밖으로 ' + r3(rt * (1 - Math.SQRT1_2)) + 'mm' + (extraOf(op) > 0 ? ', 바닥 아래로 ' + r3(extraOf(op)) + 'mm' : '') + ' 더 팝니다 (도면에서 허용되는지 확인).');
    H.validateRPlane(ctx);
    if (toNum(op.r, 0) < 1 - EPS) add('error', 10, on + ': R점은 소재 상면 위 1mm 이상이어야 합니다 (급속 하강 안전 거리).');
  }
  P.OPS.register({
    id: 'pocketCorner', label: '포켓 코너 파기', code: 'G01', ncName: 'POCKET CORNER', ncUnit: 'POCKETS', stage: 0.6, role: 'mill', family: 'mill', toolTypes: ['endmill'],
    defaults: Object.assign({ depth: 5, r: 3 }, PARAMS), params: PARAMS, normalize: n => { n.shape = 'rect'; }, moves: cornerMoves, mill: 'corner',
    regions,
    ui: { q: false, dwell: false, thru: false, depthMode: false, pocket: true, corner: true },
    depth(op, tool, st) { const dd = depthOf(op, st); return { depth: r3(dd), full: r3(dd), tip: 0, z: r3(-dd) }; },
    ref: (tool, matKey) => MC.ref(tool, matKey, 'finish'),
    recommend: MC.recommend('finish'),
    conditions: H.conditionsWith({ tap: false }),
    validate,
    toolpath: () => ({ kind: 'path', spindle: 'cw' })
  });
  Object.assign(P, { cornerMoves, cornerCenters: centers, CORNER_PARAMS: PARAMS, CORNER_EXTRA_MAX: EXTRA_MAX });
})(typeof globalThis !== 'undefined' ? globalThis : this);
