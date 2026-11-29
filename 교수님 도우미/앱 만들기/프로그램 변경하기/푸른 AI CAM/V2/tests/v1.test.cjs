// V1 새 기능 시험: 모서리별 코너 R · 면별 보정(보정 가공) · 마모 보정 · 코너 나선 파기 · 정삭 순서 · 목록 순서 기본값
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const C = require('../src/load-node.cjs');
const DATE = new Date(2026, 10, 29, 9, 0);
const EPS = 0.003;
const mkProject = () => { const m = C.defaultMachine(), p = C.newProject(m); return { m, p }; };
const add = (p, m, name, spec, pts) => { const g = C.newGroup(name, p.groups.length); g.spec = spec; g.holes = pts.map((q, i) => ({ id: name + i, x: q[0], y: q[1] })); C.applyHoleSpec(g, m, p.stock); p.groups.push(g); return g; };
const ctxOf = (p, m, g, carryIn) => ({ stock: p.stock, machine: m, clamps: p.clamps, settings: p.settings, pockets: C.pocketRegions(p, m), expected: g.hits, expectedCuts: g.cuts || [], carryIn });
const run = (p, m, carryIn) => { const V = C.validateProject(p, m), g = C.generateNC(p, m, V.plan, { date: DATE }), v = g.text ? C.verifyNC(g.text, ctxOf(p, m, g, carryIn)) : null; return { V, g, v, errs: V.issues.filter(i => i.level === 'error') }; };
const opOf = (g, type) => g.ops.find(o => o.type === type);
const tm = m => C.toolMap(m);
// 공정 하나의 공구 중심 경로 (절대 좌표)
const movesOf = (op, m, h) => { const t = tm(m).get(op.toolNo), def = C.OPS.get(op.type), d = def.depth(op, t, { sz: 20 }); return (def.moves || C.pocketMoves)({ pk: op, type: op.type, z: d.z, r: op.r, feed: 300 }, t, { x: h.x, y: h.y }, m); };
// 원호를 점으로 풀기
function pts(res) {
  const out = []; let px = res.sx, py = res.sy;
  res.moves.forEach(mv => {
    if (mv.g === 2 || mv.g === 3) {
      const cx = px + mv.i, cy = py + mv.j, r = Math.hypot(px - cx, py - cy); let a0 = Math.atan2(py - cy, px - cx), a1 = Math.atan2(mv.y - cy, mv.x - cx);
      if (mv.g === 3) { while (a1 <= a0 + 1e-9) a1 += 2 * Math.PI; } else { while (a1 >= a0 - 1e-9) a1 -= 2 * Math.PI; }
      const n = Math.max(8, Math.ceil(Math.abs(a1 - a0) / 0.05)); for (let k = 1; k <= n; k++) { const a = a0 + (a1 - a0) * k / n; out.push({ x: cx + r * Math.cos(a), y: cy + r * Math.sin(a), z: mv.z, g: mv.g }); }
    } else { const n = Math.max(1, Math.ceil(Math.hypot(mv.x - px, mv.y - py) / 0.2)); for (let k = 1; k <= n; k++) out.push({ x: px + (mv.x - px) * k / n, y: py + (mv.y - py) * k / n, z: mv.z, g: mv.g }); }
    px = mv.x; py = mv.y;
  });
  return out;
}

test('새 프로젝트는 목록 순서 = NC 순서 (toolOrder group), 이전 파일은 저장된 값 그대로', () => {
  const { p } = mkProject();
  assert.equal(p.settings.toolOrder, 'group');
  assert.equal(C.normalizeProject({ settings: { toolOrder: 'tool' } }).settings.toolOrder, 'tool');
  assert.equal(C.normalizeProject({ settings: {} }).settings.toolOrder, 'tool', '값 없는 옛 파일은 예전 동작(공구 교환 최소화)');
  assert.equal(C.normalizeProject({ settings: {} }).settings.fixRun, false);
  assert.match(C.VERSION, /^V\d+$/, '버전 이름 V1, V2 …');
});

test('모서리별 코너 R: 경로가 영역을 넘지 않고(과삭 없음), 각 모서리에 그 R 로 닿음, 검증 통과', () => {
  const { m, p } = mkProject();
  const g = add(p, m, 'P', C.newPocketSpec({ shape: 'rect', w: 60, h: 40, cr: 6, crEach: true, crs: [8, 6, 5, 12], depth: 6 }), [[75, 50]]);
  const wall = opOf(g, 'pocketWall'), t = tm(m).get(wall.toolNo), rt = t.dia / 2;
  assert.deepEqual(wall.crs, [8, 6, 5, 12]);
  const rg = C.millRegions(p, m).find(r => r.crs), P0 = pts(movesOf(wall, m, g.holes[0]));
  const out = P0.filter(q => q.z < 0 && !C.inPocketRegion(rg, q.x, q.y, rt, 0.002));
  assert.equal(out.length, 0, '영역 밖 점 ' + out.length);
  // 모서리마다: 모서리 원 중심에서 가장 먼 공구 끝 = R (안쪽 모서리 원에 접함)
  [[1, 1, 8], [-1, 1, 6], [-1, -1, 5], [1, -1, 12]].forEach(([sx, sy, r]) => {
    const kx = 75 + sx * (30 - r), ky = 50 + sy * (20 - r);
    const near = P0.filter(q => q.z < 0 && sx * (q.x - kx) >= -1e-9 && sy * (q.y - ky) >= -1e-9);
    const far = Math.max(...near.map(q => Math.hypot(q.x - kx, q.y - ky) + rt));
    assert.ok(Math.abs(far - r) < 0.01, '모서리 ' + [sx, sy] + ' R' + r + ' → ' + far.toFixed(4));
  });
  const r = run(p, m);
  assert.equal(r.errs.length, 0, r.errs.map(e => e.msg).join('|'));
  assert.equal(r.v.errors.length, 0, r.v.errors.map(e => e.line + ':' + e.msg).join('|'));
});

test('모서리별 R: 공구는 가장 작은 R(0 제외) 기준, 공구 반경보다 작은 모서리만 코너 파기·릴리프 구멍', () => {
  const { m, p } = mkProject();
  const g = add(p, m, 'P', C.newPocketSpec({ shape: 'rect', w: 60, h: 40, cr: 6, crEach: true, crs: [8, 0, 8, 0], depth: 6, corner: 'mill' }), [[75, 50]]);
  const c = opOf(g, 'pocketCorner'), t = tm(m).get(c.toolNo);
  assert.equal(C.cornerCenters(c, t).length, 2);
  const res = movesOf(c, m, g.holes[0]);
  assert.equal(res.moves.filter(mv => mv.g === 1 && mv.z < -5).length, 2, '두 곳만 하강');
  const g2 = add(p, m, 'Q', C.newPocketSpec({ shape: 'rect', w: 60, h: 40, cr: 6, crEach: true, crs: [8, 0, 8, 0], depth: 6, corner: 'drill' }), [[75, 50]]);
  const dr = g2.ops.find(o => o.type === 'drill' || o.type === 'peck');
  assert.equal(dr.at.length, 2, '릴리프 구멍 2개');
});

test('면별 보정: 그 면만 정확히 그만큼 더 깎음 (사각 X+0.03 · Y−0.05 · 바닥 0.02)', () => {
  const { m, p } = mkProject();
  const g = add(p, m, 'P', C.newPocketSpec({ shape: 'rect', w: 60, h: 40, cr: 6, depth: 6, fixXp: 0.03, fixYm: 0.05, fixZ: 0.02 }), [[75, 50]]);
  assert.equal(g.spec.w, 60, '간편 입력의 원래 값은 그대로 (보정이 겹쳐 쌓이지 않게)');
  assert.equal(g.spec.fixXp, 0.03);
  const wall = opOf(g, 'pocketWall'), t = tm(m).get(wall.toolNo), rt = t.dia / 2;
  assert.ok(Math.abs(wall.w - 60.03) < 1e-9 && Math.abs(wall.h - 40.05) < 1e-9 && Math.abs(wall.depth - 6.02) < 1e-9);
  const P0 = pts(movesOf(wall, m, g.holes[0])).filter(q => q.z < 0);
  const xmax = Math.max(...P0.map(q => q.x)) + rt, xmin = Math.min(...P0.map(q => q.x)) - rt, ymax = Math.max(...P0.map(q => q.y)) + rt, ymin = Math.min(...P0.map(q => q.y)) - rt;
  assert.ok(Math.abs(xmax - 105.03) < EPS, 'X+ 벽 ' + xmax); assert.ok(Math.abs(xmin - 45) < EPS, 'X− 벽 그대로 ' + xmin);
  assert.ok(Math.abs(ymax - 70) < EPS, 'Y+ 벽 그대로 ' + ymax); assert.ok(Math.abs(ymin - 29.95) < EPS, 'Y− 벽 ' + ymin);
  assert.ok(Math.abs(Math.min(...P0.map(q => q.z)) + 6.02) < 1e-9, '바닥 Z-6.02');
  // 다시 적용해도 겹쳐 쌓이지 않음
  C.applyHoleSpec(g, m, p.stock); assert.ok(Math.abs(opOf(g, 'pocketWall').w - 60.03) < 1e-9);
  const r = run(p, m);
  assert.equal(r.errs.length, 0, r.errs.map(e => e.msg).join('|')); assert.equal(r.v.errors.length, 0, r.v.errors.map(e => e.msg).join('|'));
});

test('면별 보정: 원형은 지름, 음수·0.5mm 초과·구배 포켓은 NC 차단', () => {
  const { m, p } = mkProject();
  const g = add(p, m, 'C', C.newPocketSpec({ shape: 'circle', dia: 30, depth: 5, fixD: 0.04 }), [[75, 50]]);
  assert.ok(Math.abs(opOf(g, 'pocketWall').dia - 30.04) < 1e-9);
  assert.equal(run(p, m).errs.length, 0);
  [{ fixXp: -0.02 }, { fixYp: 5 }, { fixZ: 0.6 }, { fixXm: 0.03, draft: 3 }].forEach(f => {
    const q = mkProject(); add(q.p, q.m, 'P', C.newPocketSpec(Object.assign({ shape: 'rect', w: 60, h: 40, cr: 6, depth: 6 }, f)), [[75, 50]]);
    const r = run(q.p, q.m);
    assert.ok(r.errs.length > 0, JSON.stringify(f) + ' 는 차단돼야 함');
  });
});

test('보정 가공 모드: 보정한 포켓의 정삭만 출력, 원래 치수 NC 를 이어받아 검증 통과 / 생소재로는 차단', () => {
  const { m, p } = mkProject();
  add(p, m, '구멍', C.newHoleSpec('drill', { dia: 9, depth: 12 }), [[15, 15]]);
  const gP = add(p, m, 'P', C.newPocketSpec({ shape: 'rect', w: 60, h: 40, cr: 1, depth: 6, corner: 'mill', cornerHow: 'helix', wear: 0.02, fixXp: 0.03, fixYp: 0.05, fixYm: 0.05, fixZ: 0.02 }), [[75, 50]]);
  add(p, m, 'P2', C.newPocketSpec({ shape: 'rect', w: 20, h: 20, cr: 6, depth: 4 }), [[20, 70]]);
  gP.spec.fixRef = C.pocketFixRef(gP, m, p.stock, p); // 화면의 [확인 — 적용]이 하는 일: 지금 값 = 깎은 상태로 기록
  p.settings.fixRun = true;
  assert.equal(C.projectHasFix(p), true);
  const fp = C.fixProjects(p, m);
  const fg = fp.run.groups.filter(g => !g.refOnly);
  assert.equal(fp.n, 1); assert.equal(fg.length, 1, '보정값 있는 포켓만 (나머지는 기준면 계산용 refOnly)');
  assert.deepEqual(fp.run.groups.map(g => !!g.refOnly), [true, false, true]);
  assert.deepEqual(fg[0].ops.map(o => o.type), ['pocketFloor', 'pocketWall', 'pocketCorner']);
  assert.ok(fg[0].ops.filter(o => o.type !== 'pocketCorner').every(o => o.fixRun === 1), '보정 공정 표시');
  assert.equal(fp.base.groups.length, 3);
  assert.ok(Math.abs(fp.base.groups[1].ops.find(o => o.type === 'pocketWall').w - 60) < 1e-9, '원래 치수');
  const rb = run(fp.base, m); assert.equal(rb.v.errors.length, 0);
  const rr = run(fp.run, m, rb.v.carry);
  assert.equal(rr.errs.length, 0, rr.errs.map(e => e.msg).join('|'));
  assert.equal(rr.v.errors.length, 0, rr.v.errors.map(e => e.line + ':' + e.msg).join('|'));
  assert.match(rr.g.text, /\(CORRECTION RUN - POCKET FINISH ONLY/);
  assert.doesNotMatch(rr.g.text, /POCKET ROUGH/);
  const raw = run(fp.run, m, null);
  assert.ok(raw.v.errors.length > 0, '이어받지 않으면(생소재) 수직 하강으로 차단');
  // 보정값이 없으면 보정 가공에서 빠짐
  const q = mkProject(); add(q.p, q.m, 'P', C.newPocketSpec({ shape: 'rect', w: 60, h: 40, cr: 6, depth: 6 }), [[75, 50]]);
  assert.equal(C.fixProjects(q.p, q.m).n, 0); assert.equal(C.projectHasFix(q.p), false);
});

test('마모 보정: 측벽을 단으로 나누고 아래로 갈수록 더 깎음 (맨 아래 +0.02, 맨 위 단은 그보다 적게), 검증 통과', () => {
  const { m, p } = mkProject();
  const g = add(p, m, 'P', C.newPocketSpec({ shape: 'rect', w: 60, h: 40, cr: 6, depth: 9, wear: 0.02 }), [[75, 50]]);
  const wall = opOf(g, 'pocketWall'), t = tm(m).get(wall.toolNo), rt = t.dia / 2;
  assert.equal(wall.wear, 0.02);
  const P0 = pts(movesOf(wall, m, g.holes[0])).filter(q => q.z < 0);
  const zs = [...new Set(P0.map(q => q.z))].sort((a, b) => a - b);
  assert.ok(zs.length >= 3, '단으로 나눔 ' + zs.join(','));
  const ext = z => Math.max(...P0.filter(q => q.z === z).map(q => q.x)) + rt - 105;
  assert.ok(Math.abs(ext(zs[0]) - 0.02) < EPS, '맨 아래 +0.02: ' + ext(zs[0]));
  assert.ok(ext(zs[zs.length - 1]) < 0.02 - 0.005 && ext(zs[zs.length - 1]) > 0, '맨 위 단은 더 적게: ' + ext(zs[zs.length - 1]));
  for (let i = 1; i < zs.length; i++) assert.ok(ext(zs[i]) <= ext(zs[i - 1]) + 1e-9, '위로 갈수록 줄어듦');
  const r = run(p, m); assert.equal(r.errs.length, 0, r.errs.map(e => e.msg).join('|')); assert.equal(r.v.errors.length, 0, r.v.errors.map(e => e.msg).join('|'));
  // 마모 보정은 0~0.05 만, 측벽 정삭 공정에만
  const q = mkProject(); add(q.p, q.m, 'P', C.newPocketSpec({ shape: 'rect', w: 60, h: 40, cr: 6, depth: 6, wear: 0.08 }), [[75, 50]]);
  assert.ok(run(q.p, q.m).errs.some(e => /마모 보정/.test(e.msg)));
});

test('코너 나선 파기: 원이 수직 하강 자리를 지나고 벽 밖으로 더 나가지 않음, 검증 통과 / 헬리컬 미지원 장비는 수직', () => {
  const { m, p } = mkProject();
  const g = add(p, m, 'P', C.newPocketSpec({ shape: 'rect', w: 60, h: 40, cr: 0, depth: 6, corner: 'mill', cornerHow: 'helix' }), [[75, 50]]);
  const c = opOf(g, 'pocketCorner'), t = tm(m).get(c.toolNo), rt = t.dia / 2;
  assert.equal(c.how, 1);
  const res = movesOf(c, m, g.holes[0]);
  assert.ok(res.moves.filter(mv => mv.g === 3 && mv.z < 0).length > 8, '나선(G03 + Z)');
  const P0 = pts(res).filter(q => q.z < 0);
  // 벽 밖으로 파고드는 양: 수직 하강과 같은 R·(1 − 1/√2) 이하
  const into = Math.max(...P0.map(q => Math.max(q.x + rt - 105, 45 - (q.x - rt), q.y + rt - 70, 30 - (q.y - rt))));
  assert.ok(into <= rt * (1 - Math.SQRT1_2) + 0.002, '벽 밖 ' + into);
  const r = run(p, m); assert.equal(r.errs.length, 0, r.errs.map(e => e.msg).join('|')); assert.equal(r.v.errors.length, 0, r.v.errors.map(e => e.line + ':' + e.msg).join('|'));
  // [V1 검토] 허용 영역이 넓지 않음: 코너 파기 블록 전체를 벽 쪽으로 0.1mm 만 옮겨도 검증기가 잡아야 함 (예전엔 1.5mm 도 통과)
  const L = r.g.text.split('\n'), i0 = L.findIndex(l => /POCKET CORNER/.test(l)); assert.ok(i0 > 0);
  for (const dd of [0.1, 1.5]) {
    const bad = L.map((ln, i) => i > i0 && /^G0?[0123] /.test(ln) ? ln.replace(/X(-?[\d.]+)/, (a, v) => 'X' + (+v + dd).toFixed(3)).replace(/Y(-?[\d.]+)/, (a, v) => 'Y' + (+v + dd).toFixed(3)) : ln).join('\n');
    const vb = C.verifyNC(bad, ctxOf(p, m, r.g));
    assert.ok(vb.errors.some(e => /가공 영역/.test(e.msg)), '벽 쪽으로 ' + dd + 'mm 옮긴 나선이 통과하면 안 됨');
  }
  const m2 = C.defaultMachine(); m2.helical = false;
  const res2 = movesOf(c, m2, g.holes[0]);
  assert.equal(res2.moves.filter(mv => mv.g === 3).length, 0, '헬리컬 미지원 → 수직');
});

test('정삭 순서 측벽 먼저: 측벽 정삭이 바닥 여유를 남기고, 바닥 정삭이 벽까지 마무리 — 검증 통과', () => {
  const { m, p } = mkProject();
  const g = add(p, m, 'P', C.newPocketSpec({ shape: 'rect', w: 60, h: 40, cr: 6, depth: 6, finishOrder: 'wall' }), [[75, 50]]);
  assert.deepEqual(g.ops.map(o => o.type), ['pocketRough', 'pocketWall', 'pocketFloor']);
  assert.equal(opOf(g, 'pocketWall').allowFloor, 0.1); assert.equal(opOf(g, 'pocketFloor').allowWall, 0);
  const r = run(p, m); assert.equal(r.errs.length, 0, r.errs.map(e => e.msg).join('|')); assert.equal(r.v.errors.length, 0, r.v.errors.map(e => e.msg).join('|'));
});

test('V1 옵션을 쓰지 않으면 공정이 예전(V0.11)과 같은 모양 (새 매개변수 기본값)', () => {
  const { m, p } = mkProject();
  const g = add(p, m, 'P', C.newPocketSpec({ shape: 'rect', w: 60, h: 40, cr: 6, depth: 6 }), [[75, 50]]);
  g.ops.forEach(o => { assert.equal(o.crs, null); assert.equal(o.ox, 0); assert.equal(o.oy, 0); assert.equal(o.wear, 0); assert.ok(!o.fixRun); });
});

test('[V1 검토] 모서리별 R 포켓을 따라가는 모따기: R 도 따라가고(윗면 파고듦 없음) 검증 통과 / 어긋나면 NC 차단', () => {
  const { m, p } = mkProject();
  const pk = add(p, m, 'P', C.newPocketSpec({ shape: 'rect', w: 60, h: 40, cr: 8, crEach: true, crs: [8, 0, 8, 0], depth: 6, corner: 'none' }), [[75, 50]]);
  const ch = add(p, m, 'C', C.newMillSpec('chamfer', { shape: 'rect', w: 60, h: 40, cr: 8, side: 'in', cw: 0.5, follow: pk.id }), [[75, 50]]);
  assert.ok(C.syncFollow(p) > 0); p.groups.forEach(g => C.applyHoleSpec(g, m, p.stock));
  assert.equal(ch.spec.crEach, true); assert.deepEqual(ch.spec.crs, [8, 0, 8, 0]); assert.deepEqual(ch.ops[0].crs, [8, 0, 8, 0]);
  assert.equal(C.syncFollow(p), 0);
  // 모따기 공구 경로가 포켓 윤곽(모서리별 R) 바깥으로 cw 이상 나가지 않음: 왼위(R0) 모서리 근처 점이 실제로 그 모서리까지 감
  const op = ch.ops[0], t = tm(m).get(op.toolNo), d = C.OPS.get(op.type).depth(op, t, p.stock);
  const res = C.OPS.get(op.type).moves({ pk: op, type: op.type, z: d.z, r: op.r, feed: 300 }, t, { x: 75, y: 50 }, m);
  const P0 = pts(res).filter(q => q.z < 0), reach = Math.min(...P0.map(q => Math.hypot(q.x - 45, q.y - 70)));
  assert.ok(reach < 2, 'R0 모서리까지 따라감 ' + reach);
  const r = run(p, m); assert.equal(r.errs.length, 0, r.errs.map(e => e.msg).join('|')); assert.equal(r.v.errors.length, 0, r.v.errors.map(e => e.line + ':' + e.msg).join('|'));
  // 파일 등으로 어긋난 경우(모따기는 R 하나, 포켓은 모서리별) → 차단
  ch.spec.crEach = false; ch.spec.crs = null; C.applyHoleSpec(ch, m, p.stock);
  const V = C.validateProject(p, m); assert.ok(V.issues.some(i => i.level === 'error' && /따라가는 가공과 다릅니다/.test(i.msg)));
});

test('[V1 검토] 보정 가공 안전: 깎은 뒤 값이 바뀌면 차단 · 기록 없으면 차단 · 원래와 같은 공구 · 생소재 검증 차단(헬리컬 미지원 포함) · 선가공 구멍 포켓도 가능', () => {
  const mk = (extra, mods) => {
    const { m, p } = mkProject(); if (mods) mods(m, p);
    const g = add(p, m, 'P', C.newPocketSpec(Object.assign({ shape: 'rect', w: 60, h: 40, cr: 6, depth: 6, fixXp: 0.04, fixZ: 0.02 }, extra)), [[75, 50]]);
    g.spec.fixRef = C.pocketFixRef(g, m, p.stock, p); p.settings.fixRun = true; return { m, p, g };
  };
  const both = o => { const fp = C.fixProjects(o.p, o.m), rb = run(fp.base, o.m), rr = run(fp.run, o.m, rb.v && rb.v.carry); return { fp, rb, rr }; };
  // 정상
  let o = mk(); let r = both(o); assert.equal(r.rr.errs.length, 0, r.rr.errs.map(e => e.msg).join('|')); assert.equal(r.rr.v.errors.length, 0);
  // 깎은 뒤 깊이·R·위치·소재를 바꾸면 차단
  for (const ch of [g => { g.spec.depth = 7; }, g => { g.spec.cr = 4; }, g => { g.holes[0].x = 76; }, (g, p) => { p.stock.sz = 25; }]) {
    o = mk(); ch(o.g, o.p); o.p.groups.forEach(g => C.applyHoleSpec(g, o.m, o.p.stock)); r = both(o);
    assert.ok(r.rr.errs.some(e => /다른 값.*바뀌었습니다/.test(e.msg)), '값을 바꾼 뒤 보정 가공은 차단');
  }
  // 기록 없음 → 차단
  o = mk(); o.g.spec.fixRef = ''; r = both(o); assert.ok(r.rr.errs.some(e => /원래 값 기록이 없습니다/.test(e.msg)));
  // 원래와 같은 공구: 치수가 커져도 더 큰 공구로 바뀌지 않음 (경계: 포켓 폭이 공구 선택 경계 바로 아래)
  for (const w of [7.9, 10.5, 13, 13.2]) { // 보정 치수(+0.5)라면 한 단계 큰 공구가 골라지는 폭
    o = mk({ w, h: w, cr: 0, fixXp: 0.3, fixXm: 0.2, fixYp: 0.3, fixYm: 0.2, fixZ: 0 });
    const fp = C.fixProjects(o.p, o.m), bt = fp.base.groups[0].ops.find(x => /^pocket/.test(x.type)).toolNo;
    fp.run.groups.filter(g => !g.refOnly)[0].ops.forEach(x => assert.equal(x.toolNo, bt, '폭 ' + w + ': 원래 공구 T' + bt));
  }
  // 생소재 기준 검증은 보정 가공 NC 를 통과시키지 않음 (헬리컬 미지원 장비도)
  o = mk({}, m => { m.helical = false; }); r = both(o);
  const raw = C.verifyNC(r.rr.g.text, ctxOf(r.fp.run, o.m, r.rr.g, null));
  assert.ok(raw.errors.some(e => /보정 가공 NC/.test(e.msg)), '생소재 검증 차단');
  // 선가공 구멍(entry drill) 포켓: 보정 가공 가능
  o = mk({ entry: 'drill' }); r = both(o);
  assert.equal(r.rr.errs.length, 0, r.rr.errs.map(e => e.msg).join('|')); assert.equal(r.rr.v.errors.length, 0, r.rr.v.errors.map(e => e.msg).join('|'));
});

test('[V1 검토] 값 범위: 마모 보정 + R≈공구 반경도 NC 가 막히지 않음 · 음수 모서리 R 은 0 · 파일의 터무니없는 보정값도 멈추지 않고 차단 · 다각형 바닥 보정은 쓰지 않음', () => {
  for (const d of [-0.004, 0, 0.001, 0.003, 0.019]) {
    const { m, p } = mkProject(); const t = m.tools.find(x => x.type === 'endmill' && x.dia === 10);
    add(p, m, 'P', C.newPocketSpec({ shape: 'rect', w: 60, h: 40, cr: 5 + d, depth: 6, wear: 0.02, toolNo: t.no }), [[75, 50]]);
    const r = run(p, m); assert.equal(r.errs.length, 0, d + ' ' + r.errs.map(e => e.msg).join('|')); assert.equal(r.v.errors.length, 0, d + ' ' + r.v.errors.map(e => e.msg).join('|'));
  }
  assert.deepEqual(C.normCrs([3, -2, 0, 4]), [3, 0, 0, 4]);
  const s = C.normalizePocketSpec({ kind: 'pocket', fixXp: 1e9, wear: -3 }); assert.equal(s.fixXp, 1); assert.equal(s.wear, 0);
  const { m, p } = mkProject(); add(p, m, 'P', C.newPocketSpec({ shape: 'rect', w: 60, h: 40, cr: 6, depth: 6, fixXp: 1e9 }), [[75, 50]]);
  assert.ok(run(p, m).errs.some(e => /0\.5/.test(e.msg)));
  const f = C.pocketFix(C.normalizePocketSpec({ kind: 'pocket', shape: 'ngon', sides: 6, dia: 40, fixZ: 0.05 })); assert.equal(f.z, 0); assert.equal(f.any, false); assert.equal(f.other, true);
});

test('[V1 검토] 마모 보정을 켜면 정삭은 바닥 먼저 (측벽 먼저를 골라도)', () => {
  const { m, p } = mkProject();
  const g = add(p, m, 'P', C.newPocketSpec({ shape: 'rect', w: 60, h: 40, cr: 6, depth: 6, finishOrder: 'wall', wear: 0.02 }), [[75, 50]]);
  assert.deepEqual(g.ops.map(o => o.type), ['pocketRough', 'pocketFloor', 'pocketWall']);
  const r = run(p, m); assert.equal(r.errs.length, 0); assert.equal(r.v.errors.length, 0);
  assert.ok(C.planPocketSpec(g.spec, m, p.stock).notes.some(n => /바닥 먼저/.test(n.msg)), '바닥 먼저로 바꾼 이유 안내');
});

test('[V1 재검증] 깊이 기준 자동: 평면 아래·포켓 안 포켓의 보정 가공이 원래와 같은 기준 높이에서 (기준면 그룹은 NC 에 안 나옴) · 평면 깊이를 바꾸면 차단', () => {
  const zFin = t => { let z = 0; t.split('\n').forEach(l => { const mz = /^G0?[123] .*Z(-?[\d.]+)/.exec(l); if (mz && +mz[1] < z) z = +mz[1]; }); return z; };
  const cases = [
    ['평면 0.5 + 포켓 5', (p, m) => { const f = C.newGroup('F', 0); f.spec = C.newMillSpec('face', { depth: 0.5 }); f.holes = [{ id: 'f', x: 75, y: 50 }]; C.applyHoleSpec(f, m, p.stock); p.groups.push(f); return add(p, m, 'P', C.newPocketSpec({ w: 40, h: 30, cr: 5, depth: 5, fixXp: 0.1, fixZ: 0.05 }), [[75, 50]]); }, -5.55, /FACE/],
    ['바깥 포켓 3 + 안쪽 포켓 4', (p, m) => { add(p, m, 'O', C.newPocketSpec({ w: 60, h: 50, cr: 6, depth: 3 }), [[75, 50]]); return add(p, m, 'P', C.newPocketSpec({ w: 30, h: 20, cr: 5, depth: 4, fixXp: 0.1, fixZ: 0.05 }), [[75, 50]]); }, -7.05, /POCKET ROUGH/]
  ];
  for (const [name, setup, zWant, notIn] of cases) {
    const { m, p } = mkProject(); p.settings.depthRef = 'auto'; const g = setup(p, m);
    g.spec.fixRef = C.pocketFixRef(g, m, p.stock, p); p.settings.fixRun = true;
    const fp = C.fixProjects(p, m); assert.equal(fp.n, 1);
    const rb = run(fp.base, m), rr = run(fp.run, m, rb.v.carry);
    assert.equal(rr.errs.length, 0, name + ' ' + rr.errs.map(e => e.msg).join('|')); assert.equal(rr.v.errors.length, 0, name + ' ' + rr.v.errors.map(e => e.msg).join('|'));
    assert.ok(Math.abs(zFin(rr.g.text) - zWant) < 0.002, name + ': 보정 바닥 Z ' + zFin(rr.g.text) + ' (원하는 값 ' + zWant + ')');
    assert.doesNotMatch(rr.g.text, notIn, name + ': 기준면 그룹은 보정 NC 에 나오지 않음');
    assert.equal(rr.V.plan.steps.every(s => s.refs.every(r => r.gid === g.id)), true);
  }
  // 깎은 뒤 평면 깊이를 바꾸면(기준면이 달라짐) 보정 가공 차단
  const { m, p } = mkProject(); p.settings.depthRef = 'auto'; const g = cases[0][1](p, m);
  g.spec.fixRef = C.pocketFixRef(g, m, p.stock, p); p.settings.fixRun = true;
  p.groups[0].spec.depth = 0.8; C.applyHoleSpec(p.groups[0], m, p.stock);
  const fp = C.fixProjects(p, m), rr = run(fp.run, m, run(fp.base, m).v.carry);
  assert.ok(rr.errs.some(e => /다른 값.*바뀌었습니다/.test(e.msg)), '평면 깊이 변경 → 차단');
});

test('[V1 재검증] 선가공 구멍 진입 포켓의 바닥 보정 0.3~0.5: 보정 가공은 헬리컬로 들어가 검증 통과 (구멍 자리 수직 하강 없음)', () => {
  for (const fz of [0.1, 0.3, 0.45]) {
    const { m, p } = mkProject();
    const g = add(p, m, 'P', C.newPocketSpec({ shape: 'rect', w: 50, h: 36, cr: 6, depth: 6, entry: 'drill', fixXp: 0.05, fixZ: fz }), [[75, 50]]);
    g.spec.fixRef = C.pocketFixRef(g, m, p.stock, p); p.settings.fixRun = true;
    const fp = C.fixProjects(p, m), rb = run(fp.base, m), rr = run(fp.run, m, rb.v.carry);
    assert.ok(fp.run.groups[0].ops.every(o => o.entry !== 'drill'));
    assert.equal(rr.errs.length, 0, fz + ' ' + rr.errs.map(e => e.msg).join('|')); assert.equal(rr.v.errors.length, 0, fz + ' ' + rr.v.errors.map(e => e.line + ':' + e.msg).join('|'));
  }
});

test('[V1 재검증] fixRef 는 저장·불러오기에서 유지되고, 지문 계산에는 들어가지 않음', () => {
  const { m, p } = mkProject(); const g = add(p, m, 'P', C.newPocketSpec({ shape: 'rect', w: 60, h: 40, cr: 6, depth: 6 }), [[75, 50]]);
  const r0 = C.pocketFixRef(g, m, p.stock, p); g.spec.fixRef = r0;
  assert.equal(C.pocketFixRef(g, m, p.stock, p), r0, 'fixRef 를 넣어도 지문은 같음');
  const n = C.normalizeProject(JSON.parse(JSON.stringify(p))); assert.equal(n.groups[0].spec.fixRef, r0);
  g.spec.depth = 7; assert.notEqual(C.pocketFixRef(g, m, p.stock, p), r0);
});

test('[V1 재검증] 정삭 한 번에 + 코너 파기: 원래 프로그램에 코너 파기가 없으면 보정 가공에도 넣지 않음 · 바깥·안쪽 포켓 둘 다 보정해도 넣는 순서와 상관없이 통과', () => {
  { const { m, p } = mkProject();
    const g = add(p, m, 'P', C.newPocketSpec({ shape: 'rect', w: 60, h: 40, cr: 0, depth: 6, finishMode: 'both', corner: 'mill', fixXp: 0.05 }), [[75, 50]]);
    g.spec.fixRef = C.pocketFixRef(g, m, p.stock, p); p.settings.fixRun = true;
    const fp = C.fixProjects(p, m), hasBase = fp.base.groups[0].ops.some(o => o.type === 'pocketCorner'), hasRun = fp.run.groups[0].ops.some(o => o.type === 'pocketCorner');
    assert.equal(hasRun, hasBase, '원래 ' + hasBase + ' / 보정 ' + hasRun);
    const rb = run(fp.base, m), rr = run(fp.run, m, rb.v.carry);
    const vP = C.verifyNC(rr.g.text, Object.assign(ctxOf(p, m, rr.g, rb.v.carry), { pockets: C.pocketRegions(p, m) })); // 화면과 같은 영역(전체 프로젝트)
    assert.equal(rr.errs.length, 0, rr.errs.map(e => e.msg).join('|')); assert.equal(vP.errors.length, 0, vP.errors.map(e => e.msg).join('|')); }
  for (const order of [['O', 'I'], ['I', 'O']]) {
    const { m, p } = mkProject(); p.settings.depthRef = 'auto';
    const go = add(p, m, 'O', C.newPocketSpec({ w: 60, h: 50, cr: 6, depth: 3 }), [[75, 50]]), gi = add(p, m, 'I', C.newPocketSpec({ w: 30, h: 20, cr: 5, depth: 4 }), [[75, 50]]);
    const fixIt = { O: () => { Object.assign(go.spec, { fixXp: 0.05, fixZ: 0.1 }); go.spec.fixRef = C.pocketFixRef(go, m, p.stock, p); }, I: () => { Object.assign(gi.spec, { fixXp: 0.05, fixZ: 0.05 }); gi.spec.fixRef = C.pocketFixRef(gi, m, p.stock, p); } };
    order.forEach(k => { fixIt[k](); p.groups.forEach(g => C.applyHoleSpec(g, m, p.stock)); });
    p.settings.fixRun = true;
    const fp = C.fixProjects(p, m), rb = run(fp.base, m), rr = run(fp.run, m, rb.v.carry);
    assert.equal(rr.errs.length, 0, order.join('→') + ' ' + rr.errs.map(e => e.msg).join('|')); assert.equal(rr.v.errors.length, 0, order.join('→') + ' ' + rr.v.errors.map(e => e.msg).join('|'));
  }
});
