// V0.10 새 기능 시험: 가공 순서 자동 정리 · 이미 깎인 곳 빠르게 지나가기 · 포켓 코너 파기 · 모따기 따라가기
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const C = require('../src/load-node.cjs');
const DATE = new Date(2026, 10, 29, 9, 0);
function rng(seed) { let s = seed >>> 0; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; }; }
const mkProject = () => { const m = C.defaultMachine(), p = C.newProject(m); return { m, p }; };
const add = (p, m, name, spec, pts) => { const g = C.newGroup(name, p.groups.length); g.spec = spec; g.holes = pts.map((q, i) => ({ id: name + i, x: q[0], y: q[1] })); C.applyHoleSpec(g, m, p.stock); p.groups.push(g); return g; };
const ctxOf = (p, m, g, plan) => { const c = { stock: p.stock, machine: m, clamps: p.clamps, settings: p.settings, pockets: C.pocketRegions(p, m), expected: g.hits, expectedCuts: g.cuts }; if (p.settings.airFeed) c.cutFeed = C.cutFeedOf(plan); return c; };
const run = (p, m) => { const V = C.validateProject(p, m), g = C.generateNC(p, m, V.plan, { date: DATE }), v = g.text ? C.verifyNC(g.text, ctxOf(p, m, g, V.plan)) : null; return { V, g, v, errs: V.issues.filter(i => i.level === 'error') }; };
const order = V => V.plan.steps.map(s => s.type + '@' + [...new Set(s.refs.map(r => r.gid))].join('+'));

/* ---------------- 가공 순서 자동 정리 ---------------- */
test('순서 자동 정리: 포켓 벽에 걸친 구멍은 포켓보다 먼저, 안쪽·바깥 구멍은 그대로', () => {
  const { m, p } = mkProject();
  const pk = add(p, m, '포켓', C.newPocketSpec({ shape: 'rect', w: 60, h: 40, cr: 6, depth: 6 }), [[75, 50]]);
  const st = add(p, m, '걸친구멍', C.newHoleSpec('drill', { dia: 9, depth: 12 }), [[45, 50]]);
  const ins = add(p, m, '안쪽구멍', C.newHoleSpec('drill', { dia: 5, depth: 5 }), [[75, 50]]);
  const out = add(p, m, '바깥구멍', C.newHoleSpec('drill', { dia: 6.6, depth: 8 }), [[15, 15]]);
  assert.equal(p.settings.autoOrder, true, '새 프로젝트는 자동 정리 켬');
  let r = run(p, m);
  const idx = (V, g, mill) => V.plan.steps.findIndex(s => s.refs.some(x => x.gid === g.id) && (mill === undefined || !!C.OPS.get(s.type).mill === mill));
  const lastIdx = (V, g) => { let k = -1; V.plan.steps.forEach((s, i) => { if (s.refs.some(x => x.gid === g.id)) k = i; }); return k; };
  assert.ok(lastIdx(r.V, st) < idx(r.V, pk, true), '걸친 구멍의 모든 공정이 포켓보다 먼저: ' + order(r.V).join(' '));
  assert.ok(idx(r.V, ins) > idx(r.V, pk, true), '안쪽 구멍은 포켓 뒤');
  assert.ok(idx(r.V, out) > idx(r.V, pk, true), '바깥 구멍은 원래 순서(포켓 뒤)');
  const adv = r.V.issues.filter(i => i.advice);
  assert.equal(adv.length, 1); assert.equal(adv[0].level, 'info'); assert.equal(adv[0].advice.done, true); assert.match(adv[0].msg, /순서를 정했습니다/);
  assert.equal(r.errs.length, 0, r.errs.map(e => e.msg).join('|'));
  assert.equal(r.v.errors.length, 0, r.v.errors.map(e => e.msg).join('|')); assert.equal(r.v.match, true);
  // 걸친 구멍은 원래 윗면에서 시작 (포켓 바닥 기준 아님), 안쪽 구멍은 포켓 바닥 기준
  const sSt = r.V.plan.steps.find(s => s.type === 'drill' && s.refs.some(x => x.gid === st.id)), sIn = r.V.plan.steps.find(s => s.type === 'drill' && s.refs.some(x => x.gid === ins.id));
  assert.ok(!sSt.ref && !sSt.top, '걸친 구멍 기준면 = 윗면'); assert.equal(sIn.ref, -6, '안쪽 구멍 기준면 = 포켓 바닥');
  // 끄면: 순서는 예전 그대로, 오류·경고 없이 부드러운 권장만
  p.settings.autoOrder = false; r = run(p, m);
  assert.ok(idx(r.V, st) > idx(r.V, pk, true), '끄면 예전 순서');
  const a2 = r.V.issues.filter(i => i.advice);
  assert.equal(a2.length, 1); assert.equal(a2[0].level, 'info'); assert.equal(a2[0].advice.done, false); assert.match(a2[0].msg, /바꾸시길 바랍니다/);
  assert.ok(!r.V.issues.some(i => i.level !== 'info' && /걸쳐/.test(i.msg)), '빨간 오류·주황 경고로 내지 않음');
});
test('순서 자동 정리: 걸친 구멍이 없으면 계획이 그대로 (켬 = 끔)', () => {
  const R = rng(4242); let n = 0;
  for (let k = 0; k < 150; k++) {
    const { m, p } = mkProject();
    add(p, m, '포켓', C.newPocketSpec({ shape: 'rect', w: 50, h: 30, cr: 5, depth: 3 + Math.round(R() * 4) }), [[75, 50]]);
    add(p, m, '구멍', C.newHoleSpec('drill', { dia: 5, depth: 6 }), [[15 + Math.round(R() * 10), 15], [135, 85]]); // 포켓에서 멀리
    if (R() < 0.5) add(p, m, '평면', C.newMillSpec('face', { depth: 0.5 }), [[75, 50]]);
    p.settings.toolOrder = R() < 0.5 ? 'tool' : 'group';
    p.settings.autoOrder = true; const a = C.validateProject(p, m);
    p.settings.autoOrder = false; const b = C.validateProject(p, m);
    assert.deepEqual(order(a), order(b)); assert.equal(a.issues.filter(i => i.advice).length, 0); n++;
  }
  assert.equal(n, 150);
});
test('순서 자동 정리: 윤곽 벽에 걸친 구멍도 먼저, 탭 그룹은 센터·드릴·탭 순서 유지', () => {
  const { m, p } = mkProject();
  const ct = add(p, m, '윤곽', C.newMillSpec('contour', { shape: 'rect', w: 100, h: 60, cr: 0, depth: 5, side: 'out', sideWidth: 3 }), [[75, 50]]);
  const tp = add(p, m, '탭', C.newHoleSpec('tap', { tapD: 6, tapP: 1, tapDepth: 8 }), [[25, 50]]); // 부품 왼쪽 모서리(X25)에 걸침
  const r = run(p, m), steps = r.V.plan.steps;
  const tapSteps = steps.map((s, i) => (s.refs.some(x => x.gid === tp.id) ? i : -1)).filter(i => i >= 0), firstMill = steps.findIndex(s => s.refs.some(x => x.gid === ct.id));
  assert.ok(tapSteps.every(i => i < firstMill), order(r.V).join(' '));
  assert.deepEqual(tapSteps.map(i => C.OPS.get(steps[i].type).role), ['spot', 'drill', 'tap']);
  assert.equal(r.v.errors.length, 0, r.v.errors.map(e => e.msg).join('|'));
});

/* ---------------- 이미 깎인 곳 빠르게 지나가기 ---------------- */
const twoPockets = () => {
  const { m, p } = mkProject();
  add(p, m, '넓은포켓', C.newPocketSpec({ shape: 'rect', w: 110, h: 70, cr: 6, depth: 4 }), [[79, 51]]); // 중심이 같으면 '중복 위치' 오류라 화면에서 출력할 수 없음 → 조금 옮김
  add(p, m, '깊은포켓', C.newPocketSpec({ shape: 'rect', w: 40, h: 40, cr: 5, depth: 6 }), [[75, 50]]);
  p.settings.toolOrder = 'group'; p.settings.depthRef = 'top';
  p.groups.reverse(); // 깊은 작은 포켓을 먼저 깎고, 넓은 포켓이 그 위를 지나감
  return { m, p };
};
test('빠른 이송: 끄면 V0.9 와 같은 NC, 켜면 좌표는 그대로 두고 허공 구간의 F 만 올림 + 독립 검증 통과', () => {
  const { m, p } = twoPockets();
  p.settings.airFeed = false; const a = run(p, m);
  p.settings.airFeed = true; const b = run(p, m);
  assert.equal(a.errs.length, 0, '화면에서 출력할 수 있는 프로젝트: ' + a.errs.map(e => e.msg).join('|'));
  assert.equal(a.g.air.on, false); assert.equal(a.g.air.len, 0);
  assert.ok(b.g.air.len > 100 && b.g.air.saved > 5, JSON.stringify(b.g.air));
  assert.equal(b.v.errors.length, 0, b.v.errors.map(e => e.msg).join('|')); assert.equal(b.v.match, true);
  assert.ok(Math.abs(b.v.fastLen - b.g.air.len) < 0.5, '검증기가 독립으로 확인한 빠른 구간 길이 = 생성기 값: ' + b.v.fastLen + ' / ' + b.g.air.len);
  // 켠 NC 의 절삭 점 목록에서, 끈 NC 의 점이 순서대로 모두 나와야 함 (경로를 바꾸지 않고 중간 점만 추가)
  let j = 0; const sub = a.g.cuts.every(c => { while (j < b.g.cuts.length && !(b.g.cuts[j].x === c.x && b.g.cuts[j].y === c.y && b.g.cuts[j].z === c.z && b.g.cuts[j].t === c.t)) j++; return j++ < b.g.cuts.length; });
  assert.ok(sub, '원래 절삭 점이 모두 순서대로 남아 있음');
  // 추가된 점은 모두 원래 선분 위 (0.002mm 이내)
  const A = a.g.cuts, B = b.g.cuts; let ia = 0, prev = null;
  B.forEach(q => { if (ia < A.length && A[ia].x === q.x && A[ia].y === q.y && A[ia].z === q.z) { prev = A[ia]; ia++; return; } const nx = A[ia]; assert.ok(prev && nx, '사이 점'); const L = Math.hypot(nx.x - prev.x, nx.y - prev.y), d = Math.abs((nx.x - prev.x) * (prev.y - q.y) - (prev.x - q.x) * (nx.y - prev.y)) / L; assert.ok(d < 0.002 && q.z === prev.z && q.z === nx.z, '추가 점이 선분 위'); });
  // G00(급속)으로 바꾸지 않음, 장비 최대 이송을 넘지 않음, 빠른 이송은 계획 이송 × airPct 이하
  const strip = t => t.split('\n').filter(l => !/^\(/.test(l));
  assert.equal(strip(b.g.text).filter(l => /^G00/.test(l)).length, strip(a.g.text).filter(l => /^G00/.test(l)).length, '급속 줄 수 같음');
  const maxPlan = Math.max(...Object.values(C.cutFeedOf(b.V.plan)));
  const fs = (b.g.text.match(/F[\d.]+/g) || []).map(x => parseFloat(x.slice(1)));
  assert.ok(Math.max(...fs) <= m.maxFeed && Math.max(...fs) <= Math.round(maxPlan * p.settings.airPct / 100) + 1, 'F 상한');
  // 빠른 구간 뒤 절삭으로 돌아올 때 F 가 계획 값으로 돌아옴: 줄 단위로 모달 F 를 따라가며, 계획보다 빠른 F 는 '수평 G01' 줄에서만
  let F = 0; b.g.text.split('\n').forEach(l => { const mt = /F([\d.]+)/.exec(l); if (mt) F = parseFloat(mt[1]); if (/^G0[23]/.test(l) || (/^G01/.test(l) && / Z/.test(l))) assert.ok(F <= maxPlan + 0.5, '원호·하강 이동은 빠른 이송이 아님: ' + l + ' F' + F); });
});
test('빠른 이송: 안 깎인 소재에서는 올리지 않음 (포켓 하나, 평면 가공 첫 공정)', () => {
  const { m, p } = mkProject();
  add(p, m, '포켓', C.newPocketSpec({ shape: 'rect', w: 60, h: 40, cr: 6, depth: 6 }), [[75, 50]]);
  p.settings.airFeed = true;
  let r = run(p, m);
  assert.equal(r.g.air.len, 0, '자기 자신이 깎은 곳은 보지 않음 → 빠른 구간 없음');
  p.settings.airFeed = false; const off = run(p, m);
  assert.equal(r.g.text, off.g.text, '빠른 구간이 없으면 NC 가 완전히 같음');
  const q = mkProject(); add(q.p, q.m, '평면', C.newMillSpec('face', { depth: 0.5 }), [[75, 50]]); q.p.settings.airFeed = true;
  r = run(q.p, q.m); assert.equal(r.g.air.len, 0, '소재 밖(평면 가공의 양옆 걸침)은 허공으로 보지 않음');
});
test('빠른 이송: 결함 주입 — 절삭 줄의 F 를 올리면 독립 검증기가 차단', () => {
  const { m, p } = twoPockets(); p.settings.airFeed = true;
  const b = run(p, m), L = b.g.text.split('\n'), cf = C.cutFeedOf(b.V.plan);
  const nominal = Math.max(...Object.values(cf));
  // 계획 이송으로 깎는 수평 G01 줄 가운데 하나(첫 포켓 황삭)를 3배로
  const k = L.findIndex((l, i) => i > 30 && /^G01 X[-\d.]+ Y[-\d.]+$/.test(l));
  assert.ok(k > 0);
  const bad = L.slice(); bad[k] = bad[k] + ' F' + (nominal * 3) + '.';
  const v = C.verifyNC(bad.join('\n'), Object.assign(ctxOf(p, m, b.g, b.V.plan), { expected: null, expectedCuts: null }));
  assert.ok(v.errors.some(e => /빠른 이송/.test(e.msg) && /깎이지 않은 소재/.test(e.msg)), v.errors.map(e => e.msg).slice(0, 3).join('|'));
  // 원호에 빠른 이송 → 차단
  const ka = L.findIndex(l => /^G03 /.test(l)); const bad2 = L.slice(); bad2[ka] = bad2[ka].replace(/ F[\d.]+/, '') + ' F' + (nominal * 3) + '.';
  const v2 = C.verifyNC(bad2.join('\n'), Object.assign(ctxOf(p, m, b.g, b.V.plan), { expected: null, expectedCuts: null }));
  assert.ok(v2.errors.some(e => /수평 직선 이동에만/.test(e.msg)), v2.errors.map(e => e.msg).slice(0, 3).join('|'));
});
test('빠른 이송: 무작위 300건 — 켠 NC 가 모두 독립 검증 통과(빠른 이송 오류 0), 끈 NC 와 차단 여부·오류 같음', () => {
  const R = rng(1010); let gen = 0, boosted = 0, total = 0;
  for (let n = 0; n < 300; n++) {
    const { m, p } = mkProject();
    Object.assign(p.stock, { sx: 120 + Math.round(R() * 80), sy: 90 + Math.round(R() * 60), sz: 20 + Math.round(R() * 10) });
    const r = C.stockRect(p.stock), cx = (r.x0 + r.x1) / 2, cy = (r.y0 + r.y1) / 2;
    p.settings.toolOrder = R() < 0.5 ? 'tool' : 'group'; p.settings.depthRef = R() < 0.6 ? 'auto' : 'top'; p.settings.autoOrder = R() < 0.5; p.settings.airPct = 150 + Math.round(R() * 350);
    if (R() < 0.4) add(p, m, '평면', C.newMillSpec('face', { depth: 0.5 }), [[cx, cy]]);
    const ng = 2 + Math.floor(R() * 3);
    for (let i = 0; i < ng; i++) {
      const k = R(), at = [C.r3(cx + (R() - 0.5) * 40), C.r3(cy + (R() - 0.5) * 30)];
      if (k < 0.55) add(p, m, 'P' + i, C.newPocketSpec({ shape: R() < 0.7 ? 'rect' : 'circle', w: 24 + Math.round(R() * 70), h: 20 + Math.round(R() * 50), cr: 2 + Math.round(R() * 5), dia: 24 + Math.round(R() * 40), depth: 2 + Math.round(R() * 7), finishMode: R() < 0.5 ? 'split' : 'both', entry: R() < 0.8 ? 'helix' : 'ramp' }), [at]);
      else if (k < 0.7) add(p, m, 'C' + i, C.newMillSpec('contour', { w: p.stock.sx - 6, h: p.stock.sy - 6, cr: Math.round(R() * 5), depth: 3 + Math.round(R() * 5), sideWidth: 3 }), [[cx, cy]]);
      else add(p, m, 'D' + i, C.newHoleSpec('drill', { dia: [5, 6.6, 9][Math.floor(R() * 3)], depth: 4 + Math.round(R() * 8) }), [at, [C.r3(r.x0 + 10 + R() * 20), C.r3(r.y0 + 10)]]);
    }
    p.settings.airFeed = false; const a = run(p, m);
    p.settings.airFeed = true; const b = run(p, m);
    assert.equal(!!b.g.blocked, !!a.g.blocked, '차단 여부 #' + n);
    assert.deepEqual(b.errs.map(e => e.msg), a.errs.map(e => e.msg), '모델 오류 #' + n);
    if (!a.g.text) continue; gen++;
    assert.ok(!b.v.errors.some(e => /빠른 이송/.test(e.msg)), '#' + n + ' ' + b.v.errors.map(e => e.msg).slice(0, 2).join('|'));
    assert.deepEqual(b.v.errors.map(e => e.msg), a.v.errors.map(e => e.msg), '검증기 오류 #' + n);
    assert.equal(b.v.match, a.v.match, '예상 경로 일치 #' + n);
    // 검증기가 '빠른 이송'으로 세는 것은 그 공구의 계획 이송보다 빠른 이동만 (느린 접근 이송을 올린 것은 계획 이송 이하일 수 있음) → 생성기 값 이하
    assert.ok(b.v.fastLen <= b.g.air.len + 1, '#' + n + ' 길이 ' + b.v.fastLen + '/' + b.g.air.len);
    if (b.g.air.len > 0) boosted++; total += b.g.air.len;
  }
  assert.ok(gen > 150 && boosted > 30, 'G코드 ' + gen + '건, 빠른 구간 있는 것 ' + boosted + '건');
  console.log('  무작위 300건: G코드 ' + gen + '건, 빠른 구간이 생긴 것 ' + boosted + '건, 합계 ' + Math.round(total) + 'mm');
});
test('빠른 이송: 높이표는 모자라게 기록 (깎인 폭 < 공구 지름, 경사 이동은 높은 쪽)', () => {
  const st = { sx: 100, sy: 60, sz: 20, origin: 'LL', under: 0, material: 'S45C' }, md = C.AIR.model(st);
  assert.ok(md.ok && md.c === 0.5);
  C.AIR.cut(md, [{ g: 1, x: 80, y: 30, z: -3, f: 100 }], 5, { x: 20, y: 30, z: -5 }); // Z-5 → Z-3 경사: 높은 쪽(-3)으로 기록
  const at = (x, y) => md.h[Math.floor((y - md.y0) / md.c) * md.nx + Math.floor((x - md.x0) / md.c)];
  assert.ok(Math.abs(at(50, 30) + 3) < 1e-6); assert.ok(Math.abs(at(50, 33.9) + 3) < 1e-6, '반경 5 중 약 4.5 까지만 기록');
  assert.equal(at(50, 34.8), 0, '공구 가장자리(0.5mm 안쪽)는 안 깎인 것으로'); assert.equal(at(50, 36), 0);
  // 그 띠 위를 같은 공구로 같은 높이에서 지나가면: 폭이 모자라 허공 판정이 나지 않음 (같은 폭으로는 올리지 않음)
  const b = C.AIR.boost(md, [{ g: 1, x: 80, y: 30, z: -3, f: 100 }], 5, { x: 20, y: 30, z: -3 }, { pct: 300, maxFeed: 5000 });
  assert.equal(b.len, 0);
  // 더 작은 공구(반경 2)로 띠 가운데를 지나가면 허공, 앞뒤 완충 거리만큼은 느리게
  const c2 = C.AIR.boost(md, [{ g: 1, x: 80, y: 30, z: -3, f: 100 }], 2, { x: 20, y: 30, z: -3 }, { pct: 300, maxFeed: 5000 });
  assert.ok(c2.len > 30 && c2.moves.length === 3 && c2.moves[1].f === 300 && c2.moves[0].f === 100 && c2.moves[2].f === 100, JSON.stringify(c2.moves));
  assert.ok(c2.moves[0].x >= 20.9 && c2.moves[1].x <= 79.1, '이동의 처음·끝 완충 거리(1mm 이상)는 느리게: ' + c2.moves[0].x + ' ~ ' + c2.moves[1].x);
  // 더 깊이(Z-4) 지나가면 소재가 있으므로 올리지 않음
  assert.equal(C.AIR.boost(md, [{ g: 1, x: 80, y: 30, z: -4, f: 100 }], 2, { x: 20, y: 30, z: -4 }, { pct: 300, maxFeed: 5000 }).len, 0);
  // 소재 밖은 소재가 있는 것으로 봄
  assert.equal(C.AIR.boost(md, [{ g: 1, x: 150, y: 30, z: 1, f: 100 }], 2, { x: 101, y: 30, z: 1 }, { pct: 300, maxFeed: 5000 }).len, 0);
  // 장비 최대 이송 제한
  assert.equal(C.AIR.boost(md, [{ g: 1, x: 80, y: 30, z: -3, f: 100 }], 2, { x: 20, y: 30, z: -3 }, { pct: 500, maxFeed: 250 }).moves[1].f, 250);
});

/* ---------------- 포켓 코너 파기 ---------------- */
test('코너 파기: 사각 포켓 + 측벽 정삭 뒤에 4곳, 바닥보다 0.1 더, 독립 검증 통과', () => {
  const { m, p } = mkProject();
  const g = add(p, m, '포켓', C.newPocketSpec({ shape: 'rect', w: 60, h: 40, cr: 0, depth: 6, corner: 'mill' }), [[75, 50]]);
  assert.deepEqual(g.ops.map(o => o.type), ['pocketRough', 'pocketFloor', 'pocketWall', 'pocketCorner']);
  const r = run(p, m);
  assert.equal(r.errs.length, 0, r.errs.map(e => e.msg).join('|'));
  assert.equal(r.v.errors.length, 0, r.v.errors.map(e => e.msg).join('|')); assert.equal(r.v.match, true);
  const s = r.V.plan.steps.find(x => x.type === 'pocketCorner'); assert.equal(s.z, -6.1);
  const L = r.g.text.split('\n'), i0 = L.findIndex(l => /POCKET CORNER/.test(l)), blk = L.slice(i0, i0 + 20).filter(l => /^G01/.test(l));
  assert.equal(blk.length, 4); assert.ok(blk.every(l => / Z-6\.1/.test(l)));
  const k = 5 / Math.SQRT2; // T16 Ø10
  assert.match(blk[0], new RegExp('X' + String(C.r3(75 + 30 - k)).replace('.', '\\.') + ' Y' + String(C.r3(50 + 20 - k)).replace('.', '\\.')));
  assert.ok(r.V.issues.some(i => i.level === 'warn' && /벽 밖으로 1\.464mm/.test(i.msg)), '벽 밖으로 파고드는 양 안내');
});
test('코너 파기: 넣지 않는 경우(원형·코너 R 충분·정삭 끔)와 드릴 릴리프(relief) 호환', () => {
  const { m } = mkProject(), st = C.newProject(m).stock;
  const ty = spec => C.planPocketSpec(C.newPocketSpec(spec), m, st).ops.map(o => o.type);
  assert.ok(!ty({ shape: 'circle', dia: 40, depth: 5, corner: 'mill' }).includes('pocketCorner'));
  assert.ok(!ty({ shape: 'rect', w: 60, h: 40, cr: 6, depth: 5, corner: 'mill' }).includes('pocketCorner'), '코너 R ≥ 공구 반경');
  assert.ok(!ty({ shape: 'rect', w: 60, h: 40, cr: 0, depth: 5, corner: 'mill', finish: false }).includes('pocketCorner'), '정삭 없음');
  assert.ok(ty({ shape: 'rect', w: 60, h: 40, cr: 0, depth: 5, corner: 'mill' }).includes('pocketCorner'));
  // relief: true (이전 버전 파일) = corner 'drill'
  const n = C.normalizePocketSpec({ kind: 'pocket', shape: 'rect', w: 60, h: 40, cr: 0, depth: 5, relief: true });
  assert.equal(n.corner, 'drill'); assert.equal(n.relief, true);
  const n2 = C.normalizePocketSpec({ kind: 'pocket', shape: 'rect', w: 60, h: 40, cr: 0, depth: 5, corner: 'mill', relief: true });
  assert.equal(n2.corner, 'mill'); assert.equal(n2.relief, false);
  const n3 = C.normalizePocketSpec({ kind: 'pocket', shape: 'rect', w: 60, h: 40 });
  assert.equal(n3.corner, 'none'); assert.equal(n3.relief, false);
  assert.ok(ty({ shape: 'rect', w: 60, h: 40, cr: 0, depth: 5, corner: 'drill' }).some(t => t === 'drill' || t === 'peck'), '드릴 릴리프 구멍');
});
test('코너 파기: 포켓을 깎기 전에 코너부터 파면 차단 (모델 검증 + 독립 검증기)', () => {
  const { m, p } = mkProject();
  const g = add(p, m, '포켓', C.newPocketSpec({ shape: 'rect', w: 60, h: 40, cr: 0, depth: 6, corner: 'mill' }), [[75, 50]]);
  g.spec = null; g.ops = [g.ops[3]].concat(g.ops.slice(0, 3)); // 직접 구성으로 순서를 바꿈: 코너 파기를 맨 앞으로
  p.settings.toolOrder = 'group';
  const V = C.validateProject(p, m);
  assert.ok(V.issues.some(i => i.level === 'error' && /같은 포켓을 먼저 깎은 뒤/.test(i.msg)), V.issues.filter(i => i.level === 'error').map(i => i.msg).join('|'));
  // 모델 검증을 건너뛰고 NC 만 만들어도 독립 검증기가 막음 (안 깎인 소재로 수직 하강)
  const gg = C.POST.get('FANUC').generate(p, m, V.plan, { date: DATE });
  const v = C.verifyNC(gg.text, { stock: p.stock, machine: m, clamps: [], settings: p.settings, pockets: C.pocketRegions(p, m), expected: null });
  assert.ok(v.errors.some(e => /수직 하강/.test(e.msg)), v.errors.map(e => e.msg).slice(0, 3).join('|'));
});
test('코너 파기: 포켓 안 포켓(바닥 기준 자동)에서도 바닥 기준으로 내려가고 다른 구멍의 기준면을 바꾸지 않음', () => {
  const { m, p } = mkProject();
  add(p, m, '포켓', C.newPocketSpec({ shape: 'rect', w: 60, h: 40, cr: 0, depth: 6, corner: 'mill' }), [[75, 50]]);
  add(p, m, '안쪽구멍', C.newHoleSpec('drill', { dia: 5, depth: 5 }), [[75, 50]]);
  const r = run(p, m), d = r.V.plan.steps.find(s => s.type === 'drill');
  assert.equal(d.ref, -6, '구멍 기준면은 포켓 바닥(-6) — 코너 파기 깊이(-6.1)가 아님');
  assert.equal(r.v.errors.length, 0, r.v.errors.map(e => e.msg).join('|'));
});

/* ---------------- 모따기 따라가기 ---------------- */
test('모따기 따라가기: 포켓 크기·위치를 바꾸면 모따기도 같이, 대상이 없어지면 그대로 + 안내', () => {
  const { m, p } = mkProject();
  const pk = add(p, m, '포켓', C.newPocketSpec({ shape: 'rect', w: 60, h: 40, cr: 6, depth: 6 }), [[75, 50]]);
  const ch = add(p, m, '모따기', C.newMillSpec('chamfer', { shape: 'rect', w: 60, h: 40, cr: 6, side: 'in', cw: 0.5 }), [[75, 50]]);
  let V = C.validateProject(p, m);
  const a = V.issues.find(i => i.advice && i.advice.kind === 'follow');
  assert.ok(a && a.level === 'info' && a.advice.src === pk.id, '같은 자리 → 따라가기 권장');
  ch.spec.follow = pk.id; C.syncFollow(p); assert.equal(C.syncFollow(p), 0, '이미 같으면 바뀌는 것 없음');
  pk.spec.w = 90; pk.spec.h = 50; pk.spec.cr = 8; pk.holes = [{ id: 'a', x: 70, y: 45 }, { id: 'b', x: 70, y: 80 }];
  assert.ok(C.syncFollow(p) > 0); p.groups.forEach(g => C.applyHoleSpec(g, m, p.stock));
  assert.deepEqual([ch.spec.w, ch.spec.h, ch.spec.cr, ch.spec.side, ch.holes.length, ch.holes[1].y], [90, 50, 8, 'in', 2, 80]);
  assert.deepEqual([ch.ops[0].w, ch.ops[0].h, ch.ops[0].cr], [90, 50, 8]);
  assert.equal(ch.holes[0].id, '모따기0', '위치 id 는 유지');
  const n = C.normalizeProject(JSON.parse(JSON.stringify(p)));
  assert.equal(n.groups[1].spec.follow, pk.id, '저장·불러오기 뒤에도 연결 유지');
  V = C.validateProject(p, m); assert.ok(!V.issues.some(i => i.advice && /follow/.test(i.advice.kind)));
  // 원형 포켓으로 바꾸면 모따기도 원형
  pk.spec.shape = 'circle'; pk.spec.dia = 44; C.syncFollow(p); assert.deepEqual([ch.spec.shape, ch.spec.dia], ['circle', 44]);
  // 윤곽(바깥)을 따라가면 바깥 모서리
  const ct = add(p, m, '윤곽', C.newMillSpec('contour', { shape: 'rect', w: 100, h: 60, side: 'out', depth: 5 }), [[75, 50]]);
  ch.spec.follow = ct.id; C.syncFollow(p); assert.deepEqual([ch.spec.shape, ch.spec.w, ch.spec.side], ['rect', 100, 'out']);
  // 대상 삭제
  p.groups = p.groups.filter(g => g !== ct); const before = JSON.stringify(ch.spec);
  assert.equal(C.syncFollow(p), 0); assert.equal(JSON.stringify(ch.spec), before);
  V = C.validateProject(p, m); assert.ok(V.issues.some(i => i.advice && i.advice.kind === 'followLost' && i.level === 'info'));
  // 자기 자신·구멍 그룹은 따라갈 수 없음
  ch.spec.follow = ch.id; assert.equal(C.followTarget(p, ch), null);
});
test('빠른 이송: 첫 가공 모드에서는 올리지 않음, 켜면 NC 머리말에 작업자 안내, 재시작 블록과 함께 켜면 경고', () => {
  const { m, p } = twoPockets(); p.settings.airFeed = true;
  let r = run(p, m);
  assert.ok(r.g.air.len > 100); assert.match(r.g.text, /\(FAST FEED IN CUT-AWAY AREAS - RUN ALL OPERATIONS IN ORDER\)/);
  assert.ok(!r.V.issues.some(i => /재시작 블록/.test(i.msg)));
  p.settings.firstRun = true; r = run(p, m);
  assert.equal(r.g.air.on, false); assert.equal(r.g.air.len, 0); assert.match(r.g.air.why, /첫 가공 모드/); assert.ok(!/FAST FEED IN CUT-AWAY/.test(r.g.text));
  const plan = Math.max(...Object.values(C.cutFeedOf(r.V.plan))), fs = (r.g.text.match(/F[\d.]+/g) || []).map(x => parseFloat(x.slice(1)));
  assert.ok(Math.max(...fs) <= plan, '첫 가공 모드: 모든 이송이 계획 이송 이하');
  assert.equal(r.v.errors.length, 0, r.v.errors.map(e => e.msg).join('|'));
  p.settings.firstRun = false; p.settings.restart = true; r = run(p, m);
  assert.ok(r.V.issues.some(i => i.level === 'warn' && /재시작 블록/.test(i.msg) && /빠르게/.test(i.msg)));
  assert.equal(r.v.errors.length, 0, r.v.errors.map(e => e.msg).join('|'));
  p.settings.airFeed = false; r = run(p, m); assert.ok(!r.V.issues.some(i => /빠르게/.test(i.msg)), '끄면 안내·경고 없음');
});
test('새 설정 기본값: 새 프로젝트는 순서 자동 정리 켬·빠른 이송 끔, 이전 파일(값 없음)은 둘 다 끔', () => {
  const { p } = mkProject();
  assert.deepEqual([p.settings.autoOrder, p.settings.airFeed, p.settings.airPct], [true, false, 300]);
  const old = JSON.parse(JSON.stringify(p)); delete old.settings.autoOrder; delete old.settings.airFeed; delete old.settings.airPct;
  const n = C.normalizeProject(old);
  assert.deepEqual([n.settings.autoOrder, n.settings.airFeed, n.settings.airPct], [false, false, 300]);
  assert.equal(C.normalizeProject(Object.assign(old, { settings: Object.assign(old.settings, { airPct: 9999 }) })).settings.airPct, 500);
  assert.ok(/^V\d/.test(C.VERSION)); // 버전 글자는 v1.test 에서 확인
});

/* ---------------- 독립 검증(검증자 C) 지적 재현 시험 ---------------- */
const g81 = t => t.split('\n').filter(l => /G8[123] |G73 /.test(l));
test('[검토 F1] 순서 자동 정리 + 선가공·릴리프 드릴이 있는 포켓: 구멍의 R점이 소재 속으로 잡히지 않음 (드릴은 깎인 면으로 세지 않음)', () => {
  for (const [entry, corner] of [['drill', 'none'], ['helix', 'drill'], ['helix', 'none']]) {
    const { m, p } = mkProject();
    add(p, m, '포켓', C.newPocketSpec({ shape: 'rect', w: 60, h: 40, cr: entry === 'drill' ? 6 : 0, depth: 6, entry, corner }), [[75, 50]]);
    add(p, m, '구멍', C.newHoleSpec('drill', { dia: 5, depth: 8 }), [[45, 50], [60, 40]]); // 벽에 걸침 + 포켓 안
    const r = run(p, m);
    assert.equal(r.errs.length, 0, entry + '/' + corner + ' ' + r.errs.map(e => e.msg).join('|'));
    assert.equal(r.v.errors.length, 0, entry + '/' + corner + ' ' + r.v.errors.map(e => e.msg).join('|'));
    // 포켓을 깎기 전에 뚫는 구멍은 모두 소재 윗면 위 R점에서 시작
    const firstMill = r.V.plan.steps.findIndex(s => C.OPS.get(s.type).mill);
    r.V.plan.steps.slice(0, firstMill).forEach(s => assert.ok(s.r > 0, 'R점 ' + s.r + ' (' + s.type + ')'));
  }
});
test('[검토 F6] 걸친 구멍과 포켓 안 구멍이 한 그룹: 걸친 구멍만 먼저(윗면에서), 안쪽 구멍은 포켓 뒤(바닥에서)', () => {
  const { m, p } = mkProject(); p.stock.sz = 30;
  const pk = add(p, m, '포켓', C.newPocketSpec({ shape: 'rect', w: 60, h: 40, cr: 6, depth: 10 }), [[75, 50]]);
  const hg = add(p, m, '구멍', C.newHoleSpec('drill', { dia: 5, depth: 12 }), [[45, 50], [75, 50]]);
  const r = run(p, m), st = r.V.plan.steps, firstMill = st.findIndex(s => s.refs.some(x => x.gid === pk.id) && C.OPS.get(s.type).mill);
  const drills = st.map((s, i) => ({ s, i })).filter(x => x.s.type === 'drill' && x.s.refs.some(q => q.gid === hg.id));
  const strad = drills.find(x => x.s.holes.some(h => h.x === 45)), ins = drills.find(x => x.s.holes.some(h => h.x === 75));
  assert.ok(strad && ins && strad !== ins, '위치별로 공정이 나뉨');
  assert.ok(strad.i < firstMill && strad.s.holes.length === 1 && strad.s.r === 3 && !strad.s.ref, '걸친 구멍: 포켓 앞, 윗면 기준, R3');
  assert.ok(ins.i > firstMill && ins.s.holes.length === 1 && ins.s.ref === -10 && ins.s.r === -7, '안쪽 구멍: 포켓 뒤, 바닥 기준 (R' + ins.s.r + ')');
  assert.ok(g81(r.g.text).some(l => /X45\. Y50\. Z-13\.502 R3\./.test(l)) && g81(r.g.text).some(l => /X75\. Y50\. Z-23\.502 R-7\./.test(l)), g81(r.g.text).join(' / '));
  assert.ok(!r.V.issues.some(i => /아직 가공되지 않았는데/.test(i.msg)), '서로 어긋나는 경고가 뜨지 않음');
  assert.equal(r.errs.length, 0); assert.equal(r.v.errors.length, 0, r.v.errors.map(e => e.msg).join('|'));
  const adv = r.V.issues.filter(i => i.advice); assert.equal(adv.length, 1); assert.equal(adv[0].advice.done, true); assert.equal(adv[0].advice.n, 1);
});
test('[검토 F2] 포켓 안 포켓의 코너 파기가 바깥 포켓 벽에 걸리면 모델 검증에서 차단, 충분히 떨어지면 정상', () => {
  const mk = gap => { const { m, p } = mkProject(); add(p, m, '바깥', C.newPocketSpec({ shape: 'rect', w: 80, h: 60, cr: 5, depth: 6 }), [[75, 50]]); add(p, m, '안쪽', C.newPocketSpec({ shape: 'rect', w: 30, h: 25, cr: 0, depth: 3, corner: 'mill' }), [[115 - 15 - gap, 50]]); return run(p, m); };
  const near = mk(0.5);
  assert.ok(near.errs.some(e => /코너 파기 자리가 .*바깥 가공의 벽에 걸립니다/.test(e.msg)), near.errs.map(e => e.msg).join('|'));
  assert.ok(near.g.blocked || near.errs.length > 0);
  const far = mk(6);
  assert.equal(far.errs.length, 0, far.errs.map(e => e.msg).join('|')); assert.equal(far.v.errors.length, 0, far.v.errors.map(e => e.msg).join('|'));
  const cs = far.V.plan.steps.find(s => s.type === 'pocketCorner'); assert.equal(cs.z, -9.1); assert.equal(cs.ref, -6); assert.ok(cs.top <= -5.9 && cs.r < 0, '바깥 포켓 바닥에서 시작');
});
test('[검토 F3] 직접 구성에서 코너 파기 깊이가 포켓보다 깊으면: 모델 검증 오류 + 헬리컬 미지원 장비에서도 독립 검증기가 차단', () => {
  for (const helical of [true, false]) {
    const { m, p } = mkProject(); m.helical = helical;
    const g = add(p, m, '포켓', C.newPocketSpec({ shape: 'rect', w: 60, h: 40, cr: 0, depth: 4, corner: 'mill' }), [[75, 50]]);
    g.spec = null; const co = g.ops[g.ops.length - 1]; co.depth = 12; co.extra = 0.3;
    const V = C.validateProject(p, m);
    assert.ok(V.issues.some(i => i.level === 'error' && /코너 파기 깊이 .* 앞에서 깎은 포켓 깊이/.test(i.msg)), 'helical ' + helical + ': ' + V.issues.filter(i => i.level === 'error').map(i => i.msg).join('|'));
    const gg = C.POST.get('FANUC').generate(p, m, V.plan, { date: DATE });
    const v = C.verifyNC(gg.text, { stock: p.stock, machine: m, clamps: [], settings: p.settings, pockets: C.pocketRegions(p, m), expected: null });
    assert.ok(v.errors.some(e => /수직 하강/.test(e.msg)), 'helical ' + helical + ' 검증기: ' + v.errors.map(e => e.msg).slice(0, 2).join('|'));
  }
  // 다른 지름 공구로 코너만 파는 직접 구성도 차단
  const { m, p } = mkProject();
  const g = add(p, m, '포켓', C.newPocketSpec({ shape: 'rect', w: 60, h: 40, cr: 0, depth: 4, corner: 'mill' }), [[75, 50]]);
  g.spec = null; const other = m.tools.find(t => t.type === 'endmill' && t.dia !== C.toolMap(m).get(g.ops[0].toolNo).dia); g.ops[g.ops.length - 1].toolNo = other.no;
  assert.ok(C.validateProject(p, m).issues.some(i => i.level === 'error' && /같은 지름으로 깎은 포켓 공정이 앞에 없습니다/.test(i.msg)));
  // 클램프 옆 코너
  const q = mkProject(); add(q.p, q.m, '포켓', C.newPocketSpec({ shape: 'rect', w: 60, h: 40, cr: 0, depth: 4, corner: 'mill' }), [[75, 50]]);
  q.p.clamps.push({ id: 'c1', x: 106.5, y: 60, w: 20, h: 20, height: 30 });
  assert.ok(C.validateProject(q.p, q.m).issues.some(i => i.level === 'error' && /코너 파기 자리가 클램프/.test(i.msg)));
});
test('[검토 F4] 독립 검증기: 이동과 나란한 얇은 벽을 빠른 이송으로 깎으면 차단, 벽이 없으면 통과 / 첫 가공 모드의 기준 이송', () => {
  const m = C.defaultMachine(), st = { material: 'S45C', sx: 200, sy: 140, sz: 20, origin: 'LL', under: 0 };
  const nc = xb => ['%', 'O0001 (RIB TEST)', 'G21', 'G00 G17 G40 G49 G80 G90 G94', 'G91 G28 Z0.', 'G90', 'T16 M06', 'G00 G90 G54 X60. Y30. S2000 M03', 'G43 Z50. H16 M08', 'G00 Z1.',
    'G01 X60. Y110. Z-5. F300.', 'G01 X60. Y30.', 'G00 Z50.', 'G00 X' + xb + '. Y30.', 'G00 Z1.', 'G01 X' + xb + '. Y110. Z-5. F300.', 'G01 X' + xb + '. Y30.', 'G00 Z50.',
    'G00 X60. Y32.', 'G00 Z1.', 'G01 Z-2. F300.', 'G01 X' + ((60 + xb) / 2) + ' Y32.', 'G01 X' + ((60 + xb) / 2) + ' Y42.', 'G01 X' + ((60 + xb) / 2) + ' Y98. F900.', 'G01 X' + ((60 + xb) / 2) + ' Y108. F300.', 'G01 X60. Y108.', 'G00 Z50.', 'M09', 'M05', 'G91 G28 Z0.', 'G90', 'M30', '%'].join('\n');
  const ctx = { stock: st, machine: m, clamps: [], settings: { initialZ: 50, wcs: 'G54' }, pockets: [{ shape: 'rect', cx: 100, cy: 70, w: 190, h: 130, cr: 0, dia: 0, floorZ: -5 }], expected: null, cutFeed: { 16: 300 } };
  const wall = C.verifyNC(nc(71), ctx); // Ø10 홈 두 개 사이에 1mm 벽 (X65.5±0.5) — 그 위를 Z-2 에서 F900 으로 지나감
  assert.ok(wall.errors.some(e => /빠른 이송/.test(e.msg) && /깎이지 않은 소재/.test(e.msg)), wall.errors.map(e => e.msg).slice(0, 3).join('|'));
  const open = C.verifyNC(nc(68), ctx); // 홈이 겹쳐 벽이 없음
  assert.ok(!open.errors.some(e => /빠른 이송/.test(e.msg)), open.errors.map(e => e.msg).slice(0, 3).join('|'));
  assert.ok(open.fastLen > 50);
  // 첫 가공 모드: NC 이송이 firstFeed % 로 줄어 있으므로 기준도 줄여서 본다
  const { m: m2, p } = mkProject(); add(p, m2, '포켓', C.newPocketSpec({ shape: 'rect', w: 60, h: 40, cr: 6, depth: 6 }), [[75, 50]]);
  p.settings.airFeed = true; p.settings.firstRun = true; p.settings.firstFeed = 30;
  const r = run(p, m2), L = r.g.text.split('\n'), k = L.findIndex((l, i) => i > 30 && /^G01 X[-\d.]+ Y[-\d.]+$/.test(l));
  const plan = Math.max(...Object.values(C.cutFeedOf(r.V.plan))), bad = L.slice(); bad[k] += ' F' + Math.round(plan * 0.9) + '.'; // 100% 계획 이송보다는 낮지만 첫 가공 이송의 3배
  const v = C.verifyNC(bad.join('\n'), Object.assign(ctxOf(p, m2, r.g, r.V.plan), { expected: null, expectedCuts: null }));
  assert.ok(v.errors.some(e => /빠른 이송/.test(e.msg)), v.errors.map(e => e.msg).slice(0, 2).join('|'));
});
test('[검토 F5] 빠른 이송을 켜도 독립 검증 시간이 폭증하지 않음 (평면 + 포켓 2개: 3초 이내)', () => {
  const { m, p } = mkProject();
  add(p, m, '평면', C.newMillSpec('face', { depth: 0.5 }), [[75, 50]]);
  add(p, m, '깊은포켓', C.newPocketSpec({ shape: 'rect', w: 100, h: 60, cr: 6, depth: 8 }), [[75, 50]]);
  add(p, m, '넓은포켓', C.newPocketSpec({ shape: 'rect', w: 130, h: 84, cr: 6, depth: 4 }), [[76, 50]]);
  p.settings.toolOrder = 'group'; p.settings.depthRef = 'top'; p.settings.airFeed = true;
  const V = C.validateProject(p, m), g = C.generateNC(p, m, V.plan, { date: DATE });
  const t0 = Date.now(), v = C.verifyNC(g.text, ctxOf(p, m, g, V.plan)), ms = Date.now() - t0;
  assert.ok(g.air.len > 1000, '빠른 구간 ' + g.air.len); assert.equal(v.errors.filter(e => /빠른 이송/.test(e.msg)).length, 0);
  assert.ok(ms < 3000, '독립 검증 ' + ms + 'ms');
  console.log('  빠른 구간 ' + Math.round(g.air.len) + 'mm, 독립 검증 ' + ms + 'ms');
});
test('[검토 F7·기존] 코너 파기·선가공 드릴은 다른 가공의 시작면이 되지 않고, 겹친 포켓의 선가공 구멍은 그 포켓 바닥을 넘지 않음', () => {
  // F7: 코너 파기(바닥 −3.3)가 아니라 포켓 바닥(−3)에서 시작
  let { m, p } = mkProject();
  add(p, m, 'A', C.newPocketSpec({ shape: 'rect', w: 50, h: 40, cr: 0, depth: 3, corner: 'mill', cornerExtra: 0.3 }), [[75, 50]]);
  add(p, m, '구멍', C.newHoleSpec('drill', { dia: 5, depth: 6 }), [[60, 50]]);
  add(p, m, 'B', C.newPocketSpec({ shape: 'rect', w: 60, h: 30, cr: 6, depth: 8 }), [[40, 50]]);
  p.settings.toolOrder = 'group'; p.settings.autoOrder = false;
  let r = run(p, m); const hs = r.V.plan.steps.filter(s => !C.OPS.get(s.type).mill);
  assert.ok(hs.length && hs.every(s => s.top === -3), hs.map(s => s.type + ' 시작면 ' + s.top).join(', '));
  // 기존 결함(V0.9 에도 있던 것): 포켓 B(깊이 5, 선가공 구멍 진입)의 중심만 포켓 A(깊이 3) 안 → 선가공 드릴이 A 바닥 기준으로 더 깊이 뚫리던 것
  ({ m, p } = mkProject());
  add(p, m, 'A', C.newPocketSpec({ shape: 'rect', w: 60, h: 40, cr: 5, depth: 3 }), [[75, 50]]);
  add(p, m, 'B', C.newPocketSpec({ shape: 'rect', w: 60, h: 40, cr: 5, depth: 5, entry: 'drill' }), [[95, 60]]);
  p.settings.autoOrder = false; r = run(p, m);
  const dz = g81(r.g.text).map(l => parseFloat(/Z(-?[\d.]+)/.exec(l)[1]));
  assert.ok(dz.length && Math.min(...dz) >= -5 - 1e-9, '선가공 드릴 끝 ' + Math.min(...dz) + ' (포켓 B 바닥 Z-5 를 넘지 않아야 함)');
  assert.equal(r.v.errors.length, 0, r.v.errors.map(e => e.msg).join('|'));
});
test('[검토 F9] 소재 윗면(Z0) 이상의 수평 이동은 빠른 이송 대상이 아님', () => {
  const md = C.AIR.model({ sx: 100, sy: 60, sz: 20, origin: 'LL', under: 0, material: 'S45C' });
  assert.equal(C.AIR.boost(md, [{ g: 1, x: 80, y: 30, z: 0, f: 100 }], 3, { x: 20, y: 30, z: 0 }, { pct: 300, maxFeed: 5000 }).len, 0);
  assert.equal(C.AIR.boost(md, [{ g: 1, x: 80, y: 30, z: 0.5, f: 100 }], 3, { x: 20, y: 30, z: 0.5 }, { pct: 300, maxFeed: 5000 }).len, 0);
});
