/* =====================================================================
 * 푸른 AI CAM - [공정 관리: 포켓 간편 입력] process/pocket-wizard.js
 * 역할: 포켓 모양(사각/원형)·크기·깊이·코너 R 만 입력하면 공구·절입·황삭/정삭 공정을 구성한다.
 * 규칙 (결정적 계산)
 *   - 공구 자동: 보유 평 엔드밀 중 지름 ≤ 포켓 최소 폭의 75% 인 가장 큰 공구.
 *     사각 포켓에 코너 R 이 있으면 반경 ≤ 코너 R 인 공구를 우선 (모서리 R 그대로 가공)
 *   - 1회 절입(자동) = 공구 직경 × 재질 계수 (알루미늄·황동 0.5, 일반강·주철 0.3, 합금강 0.25, 스테인리스 0.2),
 *     날 길이의 90% 이내, 0.1mm 단위
 *   - 황삭: 측벽 여유 0.2 / 바닥 여유 0.1 (변경 가능), 경로 간격 50%
 *   - 정삭: 같은 공구, 최종 깊이·여유 0, 경로 간격 40%
 * [V1] 추가
 *   - 모서리별 코너 R (crEach + crs[오른위, 왼위, 왼아래, 오른아래])
 *   - 면별 보정 (fixXp·fixXm·fixYp·fixYm: 사각 네 벽, fixD: 원형 지름, fixZ: 바닥) — 잰 값이 도면보다 작을 때 '더 깎을 양'(0~0.5mm).
 *     포켓을 그만큼 넓히고(중심 ox, oy 이동) 깊게 만든다. opt.fixRun 이면 '보정 가공'(이미 원래 치수로 깎은 포켓의 정삭만 다시)만 구성.
 *   - 마모 보정 (wear 0~0.05mm): 측벽 정삭을 단으로 나눠 아래로 갈수록 벽을 조금 더 바깥으로 (맨 아래 단 +wear).
 *     [V1 검토] 공구 옆면이 위쪽 벽도 같이 지나가므로, 닳지 않은 공구라면 벽 전체가 최대 +wear 까지 커질 수 있다 → 닳거나 휘는 공구로 아래쪽에 살이 남을 때만.
 *     마모 보정을 켜면 정삭은 바닥 먼저 (측벽 먼저면 맨 아래 띠가 원래 치수로 다시 깎임)
 *   - 코너 파기 방식 (cornerHow: 'plunge' 수직 찍기 | 'helix' 돌면서 내려가기)
 *   - 정삭 순서 (finishOrder: 'floor' 바닥 먼저 | 'wall' 측벽 먼저)
 * 의존: engine/*, ops/pocket.js, process/hole-wizard.js (공구 추가·이름 공용)
 * ===================================================================== */
(function (root) {
  'use strict';
  const P = root.PCAM;
  const { toNum, r3, toolMap } = P;
  const AP_FACTOR = { AL6061: 0.5, C3604: 0.5, SS400: 0.3, S45C: 0.3, FC250: 0.3, SCM440: 0.25, SUS304: 0.2 };

  function newPocketSpec(extra) {
    // [V0.5] semi(중삭)·finishMode('split' = 바닥 정삭 + 측벽 정삭 따로, 'both' = 한 공정)·entry(진입)·relief(모서리 릴리프 구멍)
    return Object.assign({ kind: 'pocket', shape: 'rect', w: 40, h: 30, cr: 5, dia: 30, poly: null, depth: 5, thru: false, brk: 1, rough: true, finish: true, toolNo: 0, stepover: 50, stepdown: 0, allowWall: 0.2, allowFloor: 0.1,
      sides: 6, rot: 0, draft: 0, topR: 0, floorR: 0, profStep: 0.2, semi: false, semiStep: 0, semiWall: 0.1, semiFloor: 0.05, finishMode: 'split', finishFloor: true, finishWall: true, wallStep: 0, entry: 'helix', relief: false, corner: 'none', cornerExtra: 0.1,
      crEach: false, crs: null, fixXp: 0, fixXm: 0, fixYp: 0, fixYm: 0, fixZ: 0, fixD: 0, wear: 0, cornerHow: 'plunge', finishOrder: 'floor', fixRef: '' }, extra || {}); // [V0.10] corner: 'none' | 'drill'(모서리에 드릴 먼저 = relief) | 'mill'(엔드밀로 코너 파기)
  }
  function normalizePocketSpec(s) {
    const d = newPocketSpec(), o = { kind: 'pocket' };
    Object.keys(d).forEach(k => {
      if (k === 'kind') return;
      if (typeof d[k] === 'number') o[k] = toNum(s[k], d[k]);
      else if (typeof d[k] === 'boolean') o[k] = typeof s[k] === 'boolean' ? s[k] : d[k];
      else if (k === 'shape') o[k] = ['circle', 'poly', 'ngon'].includes(s[k]) ? s[k] : 'rect';
      else if (k === 'poly') o.poly = P.normPoly(s.poly);
      else if (k === 'fixRef') o.fixRef = typeof s.fixRef === 'string' ? s.fixRef.slice(0, 16) : ''; // [V1 검토] 보정값을 넣을 때의 원래 입력 지문
    });
    o.finishMode = s.finishMode === 'split' ? 'split' : 'both'; // 이전 버전 파일(값 없음)은 한 공정 정삭
    o.entry = (P.POCKET_ENTRIES || ['helix']).includes(s.entry) ? s.entry : 'helix';
    // [V0.10] 코너 처리: 이전 버전 파일(corner 없음)은 relief 값으로. relief 는 corner === 'drill' 과 항상 같게 유지
    o.corner = s.corner === 'drill' || s.corner === 'mill' ? s.corner : (s.relief === true ? 'drill' : 'none'); // relief 만 켠 입력(이전 버전·테스트)도 드릴 릴리프로
    o.relief = o.corner === 'drill';
    o.cornerExtra = Math.max(0, Math.min(P.CORNER_EXTRA_MAX || 0.3, toNum(s.cornerExtra, 0.1)));
    if (o.shape === 'poly' && !o.poly) o.shape = 'rect';
    o.toolNo = Math.max(0, Math.round(o.toolNo));
    // [V1]
    o.crs = P.normCrs ? P.normCrs(s.crs) : null; if (!o.crs) o.crEach = false;
    o.cornerHow = s.cornerHow === 'helix' ? 'helix' : 'plunge';
    o.finishOrder = s.finishOrder === 'wall' ? 'wall' : 'floor';
    // [V1 검토] 파일에서 터무니없는 값이 와도 경로 계산이 멈추지 않게 (범위 밖은 그대로 오류로 표시됨)
    ['fixXp', 'fixXm', 'fixYp', 'fixYm', 'fixZ', 'fixD'].forEach(k => { o[k] = Math.max(-1, Math.min(1, o[k])); });
    o.wear = Math.max(0, Math.min(1, o.wear));
    return o;
  }

  // [V1] 면별 보정 값 (사각: 네 벽, 원형: 지름, 공통: 바닥). any = 하나라도 있음
  function pocketFix(spec) {
    const n = k => toNum(spec[k], 0), rect = spec.shape === 'rect', circ = spec.shape === 'circle';
    const f = { xp: rect ? n('fixXp') : 0, xm: rect ? n('fixXm') : 0, yp: rect ? n('fixYp') : 0, ym: rect ? n('fixYm') : 0, d: circ ? n('fixD') : 0, z: spec.thru || !(rect || circ) ? 0 : n('fixZ') }; // [V1 검토] 바닥 보정도 사각·원형만 (다각·자유 형상은 쓰지 않음)
    f.side = rect ? Math.max(f.xp, f.xm, f.yp, f.ym) : circ ? f.d / 2 : 0;
    f.any = [f.xp, f.xm, f.yp, f.ym, f.d, f.z].some(v => Math.abs(v) > 1e-9);
    f.other = !rect && !circ && ['fixXp', 'fixXm', 'fixYp', 'fixYm', 'fixD', 'fixZ'].some(k => Math.abs(n(k)) > 1e-9); // 다각·자유 형상은 지원하지 않음
    return f;
  }
  function fixText(f) {
    const a = [];
    [['X+', f.xp], ['X−', f.xm], ['Y+', f.yp], ['Y−', f.ym]].forEach(([k, v]) => { if (v > 1e-9) a.push(k + ' ' + r3(v)); });
    if (f.d > 1e-9) a.push('지름 ' + r3(f.d)); if (f.z > 1e-9) a.push('바닥 ' + r3(f.z));
    return a.join(' · ');
  }
  function planPocketSpec(spec, machine, stock, opt) {
    spec = normalizePocketSpec(spec);
    const spec0 = spec; // 돌려주는 간편 입력은 원래 값 (보정은 공정에만 반영 — 저장값에 겹쳐 쌓이지 않게)
    const notes = [], missing = [], ops = [];
    const fixRun = !!(opt && opt.fixRun), fx = pocketFix(spec), FIXM = P.FIX_MAX;
    // [V1] 면별 보정 확인: 0 ~ 0.5mm, '더 깎을 양'만 (음수 = 이미 크게 깎임 → 보정 가공으로 고칠 수 없음)
    ['fixXp', 'fixXm', 'fixYp', 'fixYm', 'fixD', 'fixZ'].forEach(k => { const v = toNum(spec[k], 0); if (v < -1e-9) notes.push({ level: 'error', block: true, msg: '면별 보정은 \'더 깎을 양\'만 넣습니다 (0 이상). 이미 크게 깎인 곳은 보정 가공으로 고칠 수 없습니다.' }); else if (v > FIXM + 1e-9) notes.push({ level: 'error', block: true, msg: '면별 보정 ' + r3(v) + 'mm 는 너무 큽니다 (한 곳 ' + FIXM + 'mm 이하). 잰 값·단위를 다시 확인하세요.' }); });
    if (fx.other) notes.push({ level: 'warn', msg: '면별 보정은 사각·원형 포켓에만 씁니다 (넣은 보정값은 쓰지 않음).' });
    if (fx.any && toNum(spec.draft, 0) + toNum(spec.topR, 0) + toNum(spec.floorR, 0) > 1e-6) notes.push({ level: 'error', block: true, msg: '구배·R 이 있는 측벽에는 면별 보정을 쓰지 않습니다.' });
    if (fixRun && !fx.any) return { ops: [], notes: [{ level: 'info', msg: '보정값이 없어 보정 가공에서 뺍니다.' }], missing, spec: spec0, fix: fx };
    // [V1 검토] 보정 가공은 원래 가공과 같은 공구로 (치수가 커져 더 큰 공구가 골라지면 모서리 R·잔삭 상태가 달라짐)
    let baseOps = null; // [V1 재검증] 원래(보정 0) 공정 — 같은 공구, 원래 있던 코너 파기만
    if (fixRun) {
      const s0 = Object.assign({}, spec); FIX_KEYS.forEach(k => { s0[k] = 0; });
      baseOps = planPocketSpec(s0, machine, stock).ops;
      const bop = baseOps.find(o => /^pocket(Rough|Semi|Finish|Floor|Wall)$/.test(o.type));
      if (bop && !(spec.toolNo > 0)) spec = Object.assign({}, spec, { toolNo: bop.toolNo });
    }
    if (fx.any) {
      // 보정한 치수로 포켓을 다시 정의 (원래 입력값은 spec 에 그대로 두고, 공정에만 반영)
      spec = Object.assign({}, spec, { w: r3(toNum(spec.w, 0) + fx.xp + fx.xm), h: r3(toNum(spec.h, 0) + fx.yp + fx.ym), dia: r3(toNum(spec.dia, 0) + fx.d), depth: r3(toNum(spec.depth, 0) + fx.z) });
      notes.push({ level: 'info', msg: (fixRun ? '보정 가공: ' : '면별 보정 반영: ') + fixText(fx) + 'mm 더 깎음' + (fixRun ? ' — 원래 치수로 깎은 포켓의 정삭만 다시 합니다 (원점을 다시 잡지 마세요).' : '') });
    }
    const fox = r3((fx.xp - fx.xm) / 2), foy = r3((fx.yp - fx.ym) / 2); // 중심 이동
    const crs = spec.shape === 'rect' && spec.crEach && Array.isArray(spec.crs) ? spec.crs : null;
    const crMinPos = crs ? Math.min(...crs.filter(v => v > 0).concat([Infinity])) : spec.cr;
    // [V0.5] 다각(정다각형)은 공정에서 자유 형상(poly)으로 바꿔 같은 경로 엔진을 씀
    const geo = P.specGeo(spec);
    const mw = P.pocketMinWidth(geo);
    if (!(mw > 0)) return { ops, notes: [{ level: 'error', msg: '포켓 크기를 입력하세요.' }], missing, spec: spec0, fix: fx };
    if (!(spec.depth > 0)) return { ops, notes: [{ level: 'error', msg: '포켓 깊이를 입력하세요.' }], missing, spec: spec0, fix: fx };
    if (!spec.rough && !spec.finish) return { ops, notes: [{ level: 'error', msg: '황삭 또는 정삭을 하나 이상 선택하세요.' }], missing, spec: spec0, fix: fx };
    if (spec.finish && !spec.rough) notes.push({ level: 'error', msg: '정삭만으로는 포켓을 팔 수 없습니다. 황삭도 선택하세요.' });
    const sz = toNum(stock && stock.sz, 0);
    if (!spec.thru && spec.depth >= sz) notes.push({ level: 'error', msg: '포켓 깊이 ' + spec.depth + 'mm 가 소재 두께 ' + sz + 'mm 이상입니다. 끝까지 뚫으려면 [관통]을 체크하세요.' });
    const depth = spec.thru ? sz + spec.brk : spec.depth;

    // 공구 선택
    const ems = (machine.tools || []).filter(t => t.type === 'endmill').sort((a, b) => b.dia - a.dia || a.no - b.no);
    let tool = null;
    if (spec.toolNo > 0) {
      tool = toolMap(machine).get(spec.toolNo) || null;
      if (!tool || tool.type !== 'endmill') { notes.push({ level: 'error', msg: 'T' + spec.toolNo + ' 은(는) 평 엔드밀이 아닙니다. 공구를 다시 고르세요.' }); tool = null; }
    } else {
      const fitW = t => t.dia <= 0.75 * mw + 1e-9 && 2 * (t.dia / 2 + spec.allowWall) < mw - 0.25 && (spec.entry !== 'helix' || mw / 2 - t.dia / 2 - spec.allowWall >= 0.125 * t.dia + 0.01); // 헬리컬 진입 여유(최소 반경 = 공구 반경 25%) 포함
      const fitR = t => !['rect', 'ngon'].includes(spec.shape) || (crs ? !isFinite(crMinPos) || t.dia / 2 <= crMinPos + 1e-9 : spec.cr <= 0 || t.dia / 2 <= spec.cr + 1e-9); // [V1] 모서리별 R: 가장 작은 R(0 제외) 기준
      // [V0.5 검토] 자유 형상: 좁은 목이 남지 않는 가장 큰 공구 우선
      const reach = t => geo.shape !== 'poly' || !(P.GEOM.unreachable(P.GEOM.regionPaths(P.GEOM.shapeRegion(geo), 0, 0), t.dia / 2, 0).some(a => a > Math.max(1, 1.2 * t.dia * t.dia / 4)));
      // 진입 불가로 남기는 좁은 곳이 없는 공구 우선 (자유 형상)
      const clean = t => geo.shape !== 'poly' || (() => { const r = P.pocketMoves({ pk: Object.assign({}, P.POCKET_PARAMS, geo, { type: 'pocketRough', allowWall: spec.allowWall, allowFloor: spec.allowFloor, stepover: spec.stepover, stepdown: 1, entry: spec.entry }), type: 'pocketRough', z: -1, r: 3, feed: 100 }, t, { x: 0, y: 0 }, machine); return !r.error && !(r.warn && r.warn.length) && !(P.GEOM.stageExtra(P.GEOM.regionPaths(P.GEOM.shapeRegion(geo), 0, 0), t.dia / 2, spec.allowWall, 0) > Math.max(1.5, 0.3 * t.dia * t.dia / 4)); })();
      tool = ems.find(t => fitW(t) && fitR(t) && reach(t) && clean(t)) || ems.find(t => fitW(t) && fitR(t) && reach(t)) || ems.find(t => fitW(t) && fitR(t)) || null;
      if (!tool) {
        tool = ems.find(fitW) || null;
        if (tool && (spec.shape === 'rect' || spec.shape === 'ngon') && (crs ? isFinite(crMinPos) : spec.cr > 0)) notes.push({ level: 'warn', msg: '코너 R' + spec.cr + ' 보다 작은 엔드밀이 없어 T' + tool.no + ' Ø' + tool.dia + ' 를 씁니다. 모서리는 R' + r3(tool.dia / 2) + ' 로 남습니다.' });
      }
      if (!tool) {
        let want = Math.floor(Math.min(0.6 * mw, spec.shape === 'rect' && (crs ? isFinite(crMinPos) : spec.cr > 0) ? 2 * (crs ? crMinPos : spec.cr) : Infinity));
        want = Math.max(1, Math.min(want, 20));
        missing.push({ type: 'endmill', dia: want, why: '포켓 폭 ' + r3(mw) + 'mm' });
      }
    }
    if (tool) {
      const f = AP_FACTOR[stock && stock.material] || 0.3;
      let ap = spec.stepdown > 0 ? spec.stepdown : Math.max(0.1, Math.floor(tool.dia * f * 10) / 10);
      if (spec.stepdown <= 0 && tool.flute > 0) ap = Math.min(ap, Math.floor(tool.flute * 0.9 * 10) / 10);
      // [V0.5] 진입점 (선가공 구멍): 사각·원형은 중심, 자유 형상은 가장 넓은 곳
      let ex = 0, ey = 0;
      if (geo.shape === 'poly') {
        const L = P.GEOM.offsetEx(P.GEOM.regionPaths(P.GEOM.shapeRegion(geo), 0, 0), -(tool.dia / 2 + spec.allowWall));
        if (L.length) { const bc = L.map(P.MILL.bestCenter).sort((a, b) => b.fit - a.fit)[0]; ex = r3(bc.x); ey = r3(bc.y); }
      }
      const base = Object.assign({ depth: spec.depth, thru: spec.thru, brk: spec.brk, r: 3, entry: spec.entry, ex, ey, draft: spec.draft, topR: spec.topR, floorR: spec.floorR, profStep: spec.profStep }, geo, { ox: fox, oy: foy, crs }, fixRun ? { fixRun: 1 } : {});
      const prof = spec.draft > 1e-6 || spec.topR > 1e-6 || spec.floorR > 1e-6;
      const smallCorner = spec.shape === 'rect' && (crs ? crs.some(v => v < tool.dia / 2 - 1e-9) : spec.cr < tool.dia / 2 - 1e-9);
      const wear = Math.max(0, toNum(spec.wear, 0));
      if (wear > P.WEAR_MAX + 1e-9) notes.push({ level: 'error', block: true, msg: '마모 보정 ' + r3(wear) + 'mm 는 너무 큽니다 (0~' + P.WEAR_MAX + 'mm, 보통 0.02).' });
      else if (wear > 0 && (!spec.finish || spec.finishMode !== 'split' || !spec.finishWall || prof)) notes.push({ level: 'warn', msg: '마모 보정은 정삭을 [바닥·측벽 따로]로 하고 측벽 정삭을 켰을 때만 씁니다 (지금은 쓰지 않음).' });
      if (fixRun) {
        // [V1] 보정 가공: 원래 치수로 이미 깎인 포켓 → (바닥을 더 깎을 때) 바닥 정삭 → 측벽 정삭 → (코너 파기를 쓰던 포켓) 코너 파기
        // [V1 검토] 선가공 구멍 진입이던 포켓: 보정 가공은 구멍 자리로 수직 하강하지 않고 헬리컬(미지원 장비는 경사)로 — 바닥을 더 깎을 때 안 깎인 바닥으로 찍어 내리지 않게
        if (base.entry === 'drill') base.entry = machine && machine.helical === false ? 'ramp' : 'helix';
        const W = r3(fx.side), F0 = r3(fx.z), wp = { wallStep: Math.max(0, spec.wallStep), wear: wear <= P.WEAR_MAX + 1e-9 && spec.finishMode === 'split' && spec.finishWall && !prof ? wear : 0 };
        if (F0 > 1e-9) ops.push(P.newOp('pocketFloor', tool.no, Object.assign({}, base, { stepover: 40, stepdown: ap, allowWall: W, allowFloor: F0, auto: true })));
        if (W > 1e-9) ops.push(P.newOp('pocketWall', tool.no, Object.assign({}, base, { stepover: 40, stepdown: ap, allowWall: W, allowFloor: 0, auto: true }, wp)));
        if (spec.corner === 'mill' && smallCorner && W > 1e-9 && Math.min(spec.w, spec.h) >= 2 * tool.dia - 1e-9 && (!baseOps || baseOps.some(o => o.type === 'pocketCorner'))) ops.push(P.newOp('pocketCorner', tool.no, { depth: spec.depth, thru: spec.thru, brk: spec.brk, r: 3, shape: 'rect', w: spec.w, h: spec.h, cr: spec.cr, crs, ox: fox, oy: foy, how: spec.cornerHow === 'helix' ? 1 : 0, extra: spec.thru ? 0 : spec.cornerExtra, auto: true }));
        if (spec.corner === 'drill') notes.push({ level: 'info', msg: '모서리 릴리프 구멍은 보정 가공에서 다시 뚫지 않습니다.' });
        if (tool.flute > 0 && depth > tool.flute + 1e-9) notes.push({ level: 'error', msg: 'T' + tool.no + ' 날 길이 ' + tool.flute + 'mm 보다 포켓이 깊습니다.' });
        notes.push({ level: 'info', msg: 'T' + tool.no + ' Ø' + tool.dia + ' 엔드밀 — ' + (F0 > 1e-9 ? '바닥 ' + F0 + 'mm' : '') + (F0 > 1e-9 && W > 1e-9 ? ' → ' : '') + (W > 1e-9 ? '측벽(가장 많이 ' + W + 'mm)' : '') + ' 다시 정삭' });
        return { ops, notes, missing, spec: spec0, fix: fx };
      }
      const pre = preDrills(spec, machine, stock, tool, depth, ex, ey, notes, missing, { ox: fox, oy: foy, crs });
      ops.push(...pre);
      let pw = spec.allowWall, pf = spec.allowFloor;
      const names = [];
      if (spec.rough) { ops.push(P.newOp('pocketRough', tool.no, Object.assign({}, base, { stepover: spec.stepover, stepdown: ap, allowWall: pw, allowFloor: pf, auto: true }))); names.push('황삭'); }
      if (spec.semi && spec.rough) {
        const lw = Math.min(pw, Math.max(0, spec.semiWall)), lf = Math.min(pf, Math.max(0, spec.semiFloor));
        if (lw < pw - 1e-9 || lf < pf - 1e-9) {
          ops.push(P.newOp('pocketSemi', tool.no, Object.assign({}, base, { stepover: 40, stepdown: ap, allowWall: pw, allowFloor: pf, leaveWall: lw, leaveFloor: lf, semiStep: Math.max(0, spec.semiStep), auto: true })));
          names.push('중삭' + (spec.semiStep > 0 ? '(' + spec.semiStep + 'mm씩)' : '(한 번에)'));
          pw = lw; pf = lf;
        } else notes.push({ level: 'warn', msg: '중삭 여유가 황삭 여유보다 작지 않아 중삭을 생략합니다.' });
      }
      if (spec.finish && spec.finishMode === 'both' && !prof) { ops.push(P.newOp('pocketFinish', tool.no, Object.assign({}, base, { stepover: 40, stepdown: ap, allowWall: pw, allowFloor: pf, auto: true }))); names.push('정삭'); }
      else if (spec.finish && prof) {
        // 측벽 형상(구배·R): 바닥 정삭(가장 안쪽 벽까지) → 측벽 형상 계단 정삭
        if (pf > 1e-9) { ops.push(P.newOp('pocketFloor', tool.no, Object.assign({}, base, { stepover: 40, stepdown: ap, allowWall: pw, allowFloor: pf, auto: true }))); names.push('바닥 정삭'); pf = 0; }
        ops.push(P.newOp('pocketProfile', tool.no, Object.assign({}, base, { stepover: 40, stepdown: ap, allowWall: pw, allowFloor: pf, auto: true }))); names.push('측벽 형상(구배·R, ' + spec.profStep + 'mm 계단)'); pw = 0;
      }
      else if (spec.finish) {
        const wear1 = wear <= P.WEAR_MAX + 1e-9 ? wear : 0;
        const floorOp = () => { if (spec.finishFloor && pf > 1e-9) { ops.push(P.newOp('pocketFloor', tool.no, Object.assign({}, base, { stepover: 40, stepdown: ap, allowWall: pw, allowFloor: pf, auto: true }))); names.push('바닥 정삭'); pf = 0; } };
        const wallOp = () => { if (spec.finishWall && pw > 1e-9) { ops.push(P.newOp('pocketWall', tool.no, Object.assign({}, base, { stepover: 40, stepdown: ap, allowWall: pw, allowFloor: pf, wallStep: Math.max(0, spec.wallStep), wear: wear1, auto: true }))); names.push('측벽 정삭' + (spec.wallStep > 0 ? '(' + spec.wallStep + 'mm씩)' : '') + (wear1 > 0 ? '(아래 +' + wear1 + ')' : '')); pw = 0; } };
        // [V1 검토] 마모 보정을 쓰면 바닥 먼저: 측벽 먼저면 맨 아래 띠(바닥 여유 높이)를 바닥 정삭이 원래 치수로 다시 깎아 보정이 사라짐
        const wallFirst = spec.finishOrder === 'wall' && !(wear1 > 0 && spec.finishWall && spec.finishFloor && pf > 1e-9);
        if (spec.finishOrder === 'wall' && !wallFirst) notes.push({ level: 'info', msg: '아래쪽 더 깎기(마모 보정)를 켜서 정삭은 바닥 먼저 합니다 (측벽 먼저면 맨 아래 띠가 바닥 정삭에서 원래 치수로 다시 깎여 보정이 없어집니다).' });
        if (wallFirst) { wallOp(); floorOp(); } else { floorOp(); wallOp(); } // [V1] 정삭 순서: 측벽 먼저면 바닥 여유를 남긴 채 벽을 깎고, 바닥 정삭이 벽까지 마무리
        if (!spec.finishFloor && !spec.finishWall) notes.push({ level: 'warn', msg: '정삭(바닥·측벽)을 하나도 고르지 않았습니다.' });
      }
      // [V0.10] 코너 처리 — 엔드밀로 코너 파기: 측벽을 다 깎은 뒤, 네 모서리를 위에서 아래로 (바닥보다 조금 더)
      if (spec.corner === 'mill') {
        if (spec.shape !== 'rect') notes.push({ level: 'warn', msg: '엔드밀 코너 파기는 사각 포켓에만 넣습니다.' });
        else if (!smallCorner) notes.push({ level: 'info', msg: '코너 R' + spec.cr + ' 이 공구 반경 이상이라 코너 파기가 필요 없습니다.' });
        else if (prof) notes.push({ level: 'warn', msg: '측벽 형상(구배·R)이 있는 포켓에는 코너 파기를 넣지 않습니다.' });
        else if (!spec.finish || pw > 1e-9) notes.push({ level: 'warn', msg: '코너 파기는 측벽 정삭 뒤에 합니다. 정삭(측벽)을 켜면 코너 파기가 들어갑니다.' });
        else if (Math.min(spec.w, spec.h) < 2 * tool.dia - 1e-9) notes.push({ level: 'warn', msg: '포켓이 작아(공구 지름의 2배 미만) 코너 파기를 넣지 않습니다.' });
        else {
          const ex = spec.thru ? 0 : spec.cornerExtra;
          const nC = crs ? crs.filter(v => v < tool.dia / 2 - 1e-9).length : 4, hx = spec.cornerHow === 'helix';
          ops.push(P.newOp('pocketCorner', tool.no, { depth: spec.depth, thru: spec.thru, brk: spec.brk, r: 3, shape: 'rect', w: spec.w, h: spec.h, cr: spec.cr, crs, ox: fox, oy: foy, how: hx ? 1 : 0, extra: ex, auto: true })); names.push('코너 파기' + (hx ? '(나선)' : ''));
          notes.push({ level: 'warn', msg: '코너 파기: ' + (nC === 4 ? '네' : nC + '곳') + ' 모서리를 ' + (hx ? '돌면서 ' : '') + '벽 밖으로 ' + r3(tool.dia / 2 * (1 - Math.SQRT1_2)) + 'mm' + (ex > 0 ? ', 바닥보다 ' + ex + 'mm 더' : '') + ' 팝니다 (도면에서 허용되는지 확인).' });
        }
      }
      const levels = Math.max(1, Math.ceil((depth - spec.allowFloor) / ap - 1e-9));
      notes.push({ level: 'info', msg: 'T' + tool.no + ' Ø' + tool.dia + ' 엔드밀, 1회 절입 ' + ap + 'mm × ' + levels + '단' + (names.length > 1 ? ' → ' + names.slice(1).join(' → ') : '') + (spec.stepdown > 0 ? '' : ' (재질 기준 자동)') + (spec.entry === 'drill' ? ' · 선가공 구멍으로 진입' : spec.entry === 'ramp' ? ' · 램프 진입' : '') });
      if (spec.rough && (pw > 1e-9 || pf > 1e-9) && spec.finish) notes.push({ level: 'info', msg: '마지막 남은 여유: 측벽 ' + r3(pw) + ' · 바닥 ' + r3(pf) + 'mm' });
      if (tool.flute > 0 && depth > tool.flute) notes.push({ level: 'error', msg: 'T' + tool.no + ' 날 길이 ' + tool.flute + 'mm 보다 포켓이 깊습니다 (' + r3(depth) + 'mm). 긴 엔드밀이 필요합니다.' });
      if (machine.helical === false) notes.push({ level: 'warn', msg: '장비가 헬리컬 보간을 지원하지 않아 중심 수직 진입합니다 (중심 절삭 엔드밀 필요).' });
    }
    missing.forEach(mm => notes.push({ level: 'error', msg: '포켓에 맞는 평 엔드밀(Ø' + mm.dia + ' 이하)이 장비에 없습니다. [공구 추가]를 누르세요.' }));
    return { ops, notes, missing, spec: spec0, fix: fx };
  }

  /* ---------- [V0.5] 선가공 구멍·모서리 릴리프 구멍 ----------
   * 선가공(entry 'drill'): 진입점에 엔드밀 지름 이상(없으면 50% 이상) 드릴로 첫 단계 바닥(깊이 − 바닥 여유)까지 끝을 맞춰 뚫음
   * 모서리 릴리프(relief, 사각): 코너 R 이 공구 반경보다 작을 때 네 모서리에 구멍을 뚫어 직각 모서리 확보.
   *   구멍 반경 ρ ≥ 공구 반경/√2 (≈0.707) 이면 엔드밀이 남기는 모서리 살(R=공구 반경)이 모두 구멍 안에 들어감.
   *   중심 = 모서리에서 (ρ/√2, ρ/√2) 안쪽 → 구멍이 모서리 꼭짓점을 지남. 깊이 = 포켓 깊이(직경부 기준)
   */
  function preDrills(spec, machine, stock, tool, depth, ex, ey, notes, missing, sh) {
    const sox = sh ? sh.ox : 0, soy = sh ? sh.oy : 0, scrs = sh ? sh.crs : null; // [V1] 면별 보정으로 옮긴 중심 · 모서리별 R
    const out = [], drills = (machine.tools || []).filter(t => t.type === 'drill' && t.dia > 0).sort((a, b) => a.dia - b.dia);
    const ct = (machine.tools || []).filter(t => t.type === 'center').sort((a, b) => a.no - b.no)[0] || null;
    const add = (dt, at, extra, why, maxC) => {
      // [V0.5 검토] 센터 깊이는 포켓 바닥(황삭 바닥)을 넘지 않게
      if (ct) { const depthC = Math.max(0.1, Math.min(Math.floor((maxC || Infinity) * 10) / 10, Math.floor(Math.min(dt.dia + 0.4, ct.dia * 0.9) / 2 / Math.tan(toNum(ct.angle, 90) / 2 * Math.PI / 180) * 10) / 10)); out.push(P.newOp('center', ct.no, Object.assign({ depth: depthC, r: 3, auto: true }, at ? { at } : {}))); }
      const tipD = extra.depthMode === 'full' ? extra.depth + P.tipLength(dt) : extra.depth;
      const cyc = tipD / dt.dia > 3 ? 'peck' : 'drill';
      out.push(P.newOp(cyc, dt.no, Object.assign({ r: 3, q: Math.max(0.1, Math.floor(dt.dia * 10) / 10), auto: true }, extra, at ? { at } : {})));
      notes.push({ level: 'info', msg: why + ': T' + dt.no + ' Ø' + dt.dia + ' 드릴' + (ct ? ' (센터 T' + ct.no + ' 먼저)' : '') + ', 끝 깊이 ' + r3(tipD) + 'mm' });
    };
    if (spec.entry === 'drill' && spec.rough) {
      // [V0.5 검토] 드릴 구멍이 포켓 벽(측벽 여유)을 넘지 않게: 반경 ≤ 진입점에서 벽까지 − 측벽 여유 − 0.1
      const G = P.GEOM, reg = G.shapeRegion(P.specGeo(spec)), room = G.distToPts([reg.outer].concat(reg.islands || []), ex, ey) - spec.allowWall - 0.1;
      const fits = t => t.dia / 2 <= room + 1e-9;
      const dt = drills.find(t => fits(t) && t.dia >= tool.dia - 1e-9 && t.dia <= tool.dia * 1.6) || drills.filter(t => fits(t) && t.dia >= 0.5 * tool.dia - 1e-9 && t.dia < tool.dia).pop();
      const tip = r3(depth - spec.allowFloor);
      if (!dt) { missing.push({ type: 'drill', dia: Math.ceil(tool.dia), why: '포켓 선가공 구멍' }); notes.push({ level: 'error', msg: '선가공 구멍용 드릴(Ø' + Math.ceil(tool.dia) + ' 정도)이 없습니다. [공구 추가]를 누르세요.' }); }
      else add(dt, (spec.shape === 'poly' || spec.shape === 'ngon') && (ex || ey) ? [[ex, ey]] : sox || soy ? [[sox, soy]] : null, { depth: tip, depthMode: 'tip' }, '선가공 구멍(진입점)', tip);
    }
    if (spec.relief && spec.rough) {
      if (spec.shape !== 'rect') notes.push({ level: 'warn', msg: '모서리 릴리프 구멍은 사각 포켓에만 넣습니다.' });
      else if (scrs ? !scrs.some(v => v < tool.dia / 2 - 1e-9) : spec.cr >= tool.dia / 2 - 1e-9) notes.push({ level: 'info', msg: '코너 R' + (scrs ? '' : spec.cr) + ' 이 공구 반경 이상이라 모서리 릴리프 구멍이 필요 없습니다.' });
      else {
        const need = Math.SQRT2 * tool.dia / 2; // 구멍 반경 ≥ 공구 반경/√2 이면 모서리 살이 남지 않음
        const dt = drills.find(t => t.dia >= need - 1e-9 && t.dia <= tool.dia * 1.2 + 1e-9);
        if (!dt) { const want = Math.max(1, Math.ceil(need * 2) / 2); missing.push({ type: 'drill', dia: want, why: '모서리 릴리프 구멍' }); notes.push({ level: 'error', msg: '모서리 릴리프용 드릴(Ø' + want + ' 이상)이 없습니다. [공구 추가]를 누르세요.' }); }
        else {
          const rr = dt.dia / 2 / Math.SQRT2, ax = r3(spec.w / 2 - rr), ay = r3(spec.h / 2 - rr);
          const extra = spec.thru ? { thru: true, brk: spec.brk, depth: 10 } : { depth: r3(spec.depth), depthMode: 'full' };
          const at = [[ax, ay], [-ax, ay], [-ax, -ay], [ax, -ay]].map(q => [r3(q[0] + sox), r3(q[1] + soy)]).filter((q, k) => !scrs || scrs[k] < tool.dia / 2 - 1e-9);
          add(dt, at, extra, '모서리 릴리프 구멍 ' + at.length + '개', spec.thru ? undefined : spec.depth);
          notes.push({ level: 'warn', msg: '릴리프 구멍은 벽 밖으로 ' + r3(dt.dia / 2 - rr) + 'mm 파고들고, 끝 원뿔이 바닥 아래로 내려갑니다 (도면에서 허용되는지 확인).' });
        }
      }
    }
    return out;
  }

  // 간편 입력의 형상 → 공정 형상 (다각 → 자유 형상 점 목록)
  function specGeo(sp) {
    if (sp.shape === 'ngon') {
      const n = Math.max(3, Math.min(24, Math.round(toNum(sp.sides, 6))));
      return { shape: 'poly', w: sp.w, h: sp.h, cr: sp.cr, dia: sp.dia, poly: { outer: P.GEOM.ngonPoly(n, toNum(sp.dia, 0) / 2, toNum(sp.rot, 0), toNum(sp.cr, 0)).map(p => [r3(p[0]), r3(p[1])]), islands: [], name: n + '각' + (sp.cr > 0 ? ' R' + sp.cr : '') }, side: sp.side };
    }
    const g = { shape: sp.shape, w: sp.w, h: sp.h, cr: sp.cr, dia: sp.dia, poly: sp.shape === 'poly' ? sp.poly : null, side: sp.side };
    if (sp.kind === 'chamfer' && sp.shape === 'rect' && sp.crEach && Array.isArray(sp.crs)) g.crs = sp.crs.slice(); // [V1 검토] 모따기도 모서리별 R
    return g;
  }
  /* [V1] 보정 가공 모드: 프로젝트를 둘로 나눈다
   *   base = 원래 치수(보정값 0)로 다시 구성한 프로젝트 → 이미 기계에서 깎은 상태. 이 NC 의 검증 결과(깎인 상태)를 보정 가공 검증이 이어받는다
   *   run  = 보정값이 있는 포켓만, 보정 공정(정삭만)으로 구성한 프로젝트 → 실제로 출력하는 NC */
  const FIX_KEYS = ['fixXp', 'fixXm', 'fixYp', 'fixYm', 'fixZ', 'fixD'];
  function fixProjects(project, machine) {
    const base = P.clone(project), run = P.clone(project);
    base.settings.fixRun = false;
    base.groups.forEach(g => {
      if (!(g.spec && g.spec.kind === 'pocket' && pocketFix(normalizePocketSpec(g.spec)).any)) return;
      const s0 = Object.assign({}, g.spec); FIX_KEYS.forEach(k => { s0[k] = 0; });
      g.spec = s0; g.ops = planPocketSpec(s0, machine, project.stock).ops;
    });
    run.settings.fixRun = true; run.settings.airFeed = false;
    // [V1 검토] 보정하지 않는 그룹도 '기준면 계산용'(refOnly)으로 남김: 깊이 기준 '자동'에서 평면·바깥 포켓 아래의 포켓이
    //   원래와 같은 높이를 기준으로 깎이게 (빼 버리면 기준면이 사라져 바닥 보정이 허공을 깎고 아래쪽 벽은 보정되지 않았음). NC·검사에는 나오지 않음
    let n = 0;
    run.groups.forEach((g, i) => {
      if (g.spec && g.spec.kind === 'pocket' && pocketFix(normalizePocketSpec(g.spec)).any) { g.ops = planPocketSpec(g.spec, machine, project.stock, { fixRun: true }).ops; n++; }
      else { g.refOnly = true; g.ops = base.groups[i].ops; }
    });
    return { base, run, n };
  }
  // [V1 검토] 보정값을 넣을 때의 '원래 입력' 지문: 보정값을 뺀 간편 입력 + 위치 + 소재 + 원래 공정의 공구(번호·지름).
  //   보정 가공 때 지금 값과 다르면 = 깎은 뒤 다른 값이 바뀜 → 이어받는 '깎인 상태'가 실제와 달라 위험 → NC 차단
  //   project 를 주면 깊이 기준('자동'이면 이 포켓이 놓인 기준면 높이)도 넣는다 — 평면·바깥 포켓 깊이가 바뀌어도 차단
  const FIXREF_MEMO = new Map(); // [V2] pocketFixRef 의 기준면 계획 메모 (모든 포켓이 같은 계획을 씀 — 보정 모드 화면이 3배 이상 빠름)
  function pocketFixRef(g, machine, stock, project) {
    const s = normalizePocketSpec(g.spec || {}); FIX_KEYS.forEach(k => { s[k] = 0; }); s.fixRef = '';
    const tm = toolMap(machine), plan0 = planPocketSpec(s, machine, stock).ops, ops = plan0.map(o => [o.type, o.toolNo, (tm.get(o.toolNo) || {}).dia]);
    const o = { s, h: (g.holes || []).map(h => [h.x, h.y]), st: stock, ops };
    if (project && project.settings) {
      o.dr = project.settings.depthRef || 'top';
      if (o.dr === 'auto' && P.buildPlan) {
        const pc = P.clone(project); pc.settings.fixRun = false;
        pc.groups.forEach(x => {
          delete x.refOnly;
          if (x.id === g.id) { x.spec = s; x.ops = P.clone(plan0); }
          else if (x.spec && x.spec.kind === 'pocket' && pocketFix(normalizePocketSpec(x.spec)).any) { const s1 = normalizePocketSpec(x.spec); FIX_KEYS.forEach(k => { s1[k] = 0; }); x.spec = s1; x.ops = planPocketSpec(s1, machine, stock).ops; } // [V1 재검증] 다른 포켓도 보정 0 (원래 프로그램 기준) — 넣는 순서에 따라 지문이 달라지지 않게
        });
        const mk = JSON.stringify([pc.groups.map(x => Object.assign({}, x, { spec: undefined, ops: x.ops.map(o => Object.assign({}, o, { id: undefined })) })), pc.stock, pc.settings, machine]);
        let pl = FIXREF_MEMO.get(mk); if (!pl) { pl = P.buildPlan(pc, machine); if (FIXREF_MEMO.size > 8) FIXREF_MEMO.clear(); FIXREF_MEMO.set(mk, pl); }
        const refs = new Set(); pl.steps.forEach(st => { if (st.refs.some(r => r.gid === g.id)) refs.add(st.ref || 0); });
        o.ref = [...refs].sort((a, b) => a - b);
      }
    }
    return P.ncHash(JSON.stringify(o));
  }
  const hasFix = project => (project.groups || []).some(g => g.spec && g.spec.kind === 'pocket' && pocketFix(normalizePocketSpec(g.spec)).any);
  Object.assign(P, { newPocketSpec, normalizePocketSpec, planPocketSpec, AP_FACTOR, specGeo, pocketFix, pocketFixText: fixText, fixProjects, projectHasFix: hasFix, FIX_KEYS, pocketFixRef });
})(typeof globalThis !== 'undefined' ? globalThis : this);
