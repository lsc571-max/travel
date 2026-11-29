// 변경 전후 비교: V0.9 vs V0.10 — V0.10 의 새 기능(가공 순서 자동 정리·이미 깎인 곳 빠르게·코너 파기·모따기 따라가기)을 쓰지 않으면 결과가 V0.9 와 같아야 한다
//  ① 엔진·포스트·검증기·시뮬레이션 소스 파일이 V0.9 과 같은지 (버전·날짜 문자열 제외)
//  ② 구멍·탭·리머·보링·포켓(단계·진입·다각·측벽 형상)·윤곽·평면·모따기 프로젝트 1,000건의 검증 결과·G코드·독립 검증 결과
// 허용하는 차이: NC 머리말의 버전 주석과 그에 따른 해시 줄
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const fs = require('fs');
const OLD_DIR = path.resolve(__dirname, '../../V0.9/src');
const NEW_DIR = path.resolve(__dirname, '../src');
const has = fs.existsSync(path.join(OLD_DIR, 'load-node.cjs'));
const NEW = require('../src/load-node.cjs');
const OLD = has ? require(path.join(OLD_DIR, 'load-node.cjs')) : null;
const DATE = new Date(2026, 10, 28, 9, 0);
const norm = t => t.replace(/\(PUREUN AI CAM V[\d.]+ [^)]*\)/, '(PUREUN AI CAM)').replace(/\n\(NC HASH [^)]*\)/, '');
function rng(seed) { let s = seed >>> 0; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; }; }
const pick = (R, a) => a[Math.floor(R() * a.length)];

// V0.10 은 엔진을 바꾼 버전: 바뀐 엔진 파일이 아래 목록뿐인지 확인 (나머지는 V0.9 와 같아야 함)
const CHANGED = ['engine/common.js', 'engine/project.js', 'ops/air-feed.js', 'ops/pocket-corner.js', 'ops/pocket.js', 'process/plan.js', 'process/pocket-wizard.js', 'process/mill-wizard.js', 'post/fanuc.js', 'verify/model.js', 'verify/nc-fanuc.js'];
// [V1] V1 에서 더 바뀐 엔진 파일 (V1 변경 범위는 regression-v011.test.cjs 가 따로 확인)
CHANGED.push('engine/geom.js', 'process/hole-wizard.js', 'ops/chamfer.js', 'post/registry.js', 'sim/stock-sim.js');
test('V0.10 엔진 변경 범위: 목록에 없는 엔진 파일은 V0.9 와 같음', { skip: !has && 'V0.9 폴더 없음' }, () => {
  const mods = JSON.parse(fs.readFileSync(path.join(NEW_DIR, 'modules.json'), 'utf8')), oldMods = JSON.parse(fs.readFileSync(path.join(OLD_DIR, 'modules.json'), 'utf8'));
  const added = mods.core.filter(f => !oldMods.core.includes(f));
  assert.deepEqual(added.sort(), ['ops/air-feed.js', 'ops/pocket-corner.js'], '추가된 엔진 모듈');
  assert.deepEqual(oldMods.core.filter(f => !mods.core.includes(f)), [], '빠진 엔진 모듈 없음');
  let same = 0; const diff = [];
  oldMods.core.forEach(f => { const a = fs.readFileSync(path.join(OLD_DIR, f), 'utf8'), b = fs.readFileSync(path.join(NEW_DIR, f), 'utf8'); if (a === b) same++; else diff.push(f); });
  assert.deepEqual(diff.filter(f => !CHANGED.includes(f)), [], '목록 밖에서 바뀐 엔진 파일');
  console.log('  엔진 모듈 ' + same + '개 동일, 바뀐 파일 ' + diff.length + '개: ' + diff.join(', '));
});
test('V0.9 → V0.10 동일 결과: 1,000건 (리머·보링·첫 가공·재시작 블록 포함)', { skip: !has && 'V0.9 폴더 없음' }, () => {
  const R = rng(100910);
  let gen = 0, mill = 0, fine = 0, nFixed = 0;
  for (let n = 0; n < 1000; n++) {
    const m = OLD.defaultMachine(); m.helical = R() < 0.9;
    const p = OLD.newProject(m);
    Object.assign(p.stock, { sx: 100 + Math.round(R() * 150), sy: 80 + Math.round(R() * 100), sz: 15 + Math.round(R() * 25), origin: pick(R, ['LL', 'UL', 'LR', 'UR', 'C']), under: Math.round(R() * 5), material: pick(R, Object.keys(OLD.MATERIALS)) });
    Object.assign(p.settings, { retract: R() < 0.5 ? 'G98' : 'G99', seqNo: R() < 0.3, toolOrder: R() < 0.5 ? 'tool' : 'group', depthRef: R() < 0.7 ? 'auto' : 'top', firstRun: R() < 0.2, restart: R() < 0.2 });
    const r = OLD.stockRect(p.stock), cx = (r.x0 + r.x1) / 2, cy = (r.y0 + r.y1) / 2;
    for (let gi = 0; gi < 1 + Math.floor(R() * 3); gi++) {
      const g = OLD.newGroup('G' + gi, gi), k = R();
      const at = [OLD.r3(cx + (R() - 0.5) * 30), OLD.r3(cy + (R() - 0.5) * 20)];
      const holes = (pre) => { for (let i = 0; i < 1 + Math.floor(R() * 5); i++) g.holes.push({ id: pre + gi + i, x: OLD.r3(r.x0 + 8 + R() * (p.stock.sx - 16)), y: OLD.r3(r.y0 + 8 + R() * (p.stock.sy - 16)) }); };
      if (k < 0.28) { g.spec = OLD.newPocketSpec({ shape: pick(R, ['rect', 'circle', 'ngon']), w: 20 + Math.round(R() * 30), h: 16 + Math.round(R() * 20), cr: Math.round(R() * 6), dia: 20 + Math.round(R() * 25), sides: 5 + Math.floor(R() * 4), depth: 2 + Math.round(R() * 8), semi: R() < 0.3, finishMode: R() < 0.5 ? 'split' : 'both', entry: pick(R, ['helix', 'ramp', 'drill']), draft: R() < 0.15 ? 5 : 0, topR: R() < 0.1 ? 1 : 0 }); g.holes.push({ id: 'p' + gi, x: at[0], y: at[1] }); mill++; }
      else if (k < 0.38) { g.spec = OLD.newMillSpec('contour', { w: p.stock.sx - 6, h: p.stock.sy - 6, cr: Math.round(R() * 5), depth: 3 + Math.round(R() * 5), sideWidth: 3 }); g.holes.push({ id: 'c' + gi, x: OLD.r3(cx), y: OLD.r3(cy) }); mill++; }
      else if (k < 0.44) { g.spec = OLD.newMillSpec('face', { depth: 0.5 }); g.holes.push({ id: 'f' + gi, x: OLD.r3(cx), y: OLD.r3(cy) }); mill++; }
      else if (k < 0.5) { g.spec = OLD.newMillSpec('chamfer', { shape: 'circle', dia: 12 + Math.round(R() * 10), side: 'in', cw: 0.5 }); g.holes.push({ id: 'h' + gi, x: at[0], y: at[1] }); mill++; }
      else if (k < 0.68) { g.spec = OLD.newHoleSpec('drill', { dia: pick(R, [3.3, 5, 6.6, 6.8, 8.5, 9]), depth: 3 + Math.round(R() * 15), thru: R() < 0.2 }); holes('d'); }
      else if (k < 0.78) { g.spec = OLD.newHoleSpec('ream', { dia: pick(R, [6, 8, 10]), depth: 5 + Math.round(R() * 8) }); holes('r'); fine++; }
      else if (k < 0.86) { g.spec = OLD.newHoleSpec('bore', { dia: pick(R, [20, 25]), depth: 5 + Math.round(R() * 8) }); g.holes.push({ id: 'b' + gi, x: at[0], y: at[1] }); fine++; }
      else { g.spec = OLD.newHoleSpec('tap', { tapD: pick(R, [4, 5, 6, 8, 10]), tapDepth: 5 + Math.round(R() * 10) }); holes('t'); }
      OLD.applyHoleSpec(g, m, p.stock);
      g.ops.forEach((o, i) => { o.id = 'o' + gi + i; });
      p.groups.push(g);
    }
    const pa = JSON.parse(JSON.stringify(p)), pb = NEW.normalizeProject(JSON.parse(JSON.stringify(p)));
    const mb = NEW.normalizeMachine(JSON.parse(JSON.stringify(m)));
    pb.groups.forEach(g => { if (g.spec) NEW.applyHoleSpec(g, mb, pb.stock); });
    const opsOf = q => JSON.parse(JSON.stringify(q.groups.map(g => g.ops.map(o => { const c = Object.assign({}, o, { id: 0 }); [['crs', null], ['ox', 0], ['oy', 0], ['wear', 0], ['fixRun', 0], ['how', 0]].forEach(([k, d]) => { if (c[k] === d) delete c[k]; }); return c; })))); // [V1] 새 칸이 기본값이면 비교에서 뺌 (V1 새 기능을 안 쓴 공정은 예전과 같음) // JSON 으로 맞춰 비교 (undefined 칸 제외)
    assert.deepEqual(opsOf(pb), opsOf(pa), '자동 구성 공정 #' + n);
    const va = OLD.validateProject(pa, m), vb = NEW.validateProject(pb, mb);
    // [V0.10 검토] 의도한 수정 2가지에 해당하는 프로젝트는 결과가 달라질 수 있다 → 따로 세고, 달라진 쪽(V0.10)이 독립 검증을 통과하는지만 확인
    //  ① 포켓·윤곽 그룹 안의 구멍 공정(선가공·릴리프 구멍)이 그 포켓과 다른 기준면·시작면을 받던 것 (V0.9: 포켓 바닥보다 깊게 뚫릴 수 있었음)
    //  ② 다른 그룹의 드릴(선가공·릴리프)을 '이미 깎인 면'으로 세어 시작면이 드릴 끝 깊이로 잡히던 것 (V0.9: 독립 검증기가 차단)
    const millOf = C0 => t => !!(C0.OPS.get(t) || {}).mill;
    const isMillA = millOf(OLD), stA = va.plan.steps;
    const fixed1 = stA.some(s1 => !isMillA(s1.type) && s1.holes.some(h => stA.some(s2 => isMillA(s2.type) && (OLD.OPS.get(s2.type).mill === 'pocket' || OLD.OPS.get(s2.type).mill === 'contour') && s2.holes.some(h2 => h2.gid === h.gid && h2.hid === h.hid) && ((s1.ref || 0) !== (s2.ref || 0) || ((s1.top || 0) !== (s2.top || 0) && (s1.top || 0) < (s2.top || 0))))));
    const millFloor = stA.filter(s2 => isMillA(s2.type)).reduce((z, s2) => Math.min(z, s2.z), 0);
    const fixed2 = stA.some(s1 => (s1.top || 0) < millFloor - 1e-6);
    if (fixed1 || fixed2) {
      nFixed++;
      const gb0 = NEW.generateNC(pb, mb, vb.plan, { date: DATE });
      if (gb0.text) { const rb0 = NEW.verifyNC(gb0.text, { stock: pb.stock, machine: mb, clamps: pb.clamps, settings: pb.settings, pockets: NEW.pocketRegions(pb, mb), expected: gb0.hits, expectedCuts: gb0.cuts }); const ga0 = OLD.generateNC(pa, m, va.plan, { date: DATE }), ra0 = ga0.text ? OLD.verifyNC(ga0.text, { stock: pa.stock, machine: m, clamps: pa.clamps, settings: pa.settings, pockets: OLD.pocketRegions(pa, m), expected: ga0.hits, expectedCuts: ga0.cuts }) : null; assert.ok(!ra0 || rb0.errors.length <= ra0.errors.length, '수정으로 검증기 오류가 늘면 안 됨 #' + n + ': ' + rb0.errors.map(e => e.msg).slice(0, 2).join('|')); }
      continue;
    }
    const key = v => v.issues.filter(i => !i.advice).map(i => i.level + '|' + i.cat + '|' + i.msg.replace(/V0\.\d+/g, 'V')).sort(); // [V0.10] 새 권장 안내(advice)는 비교에서 제외
    assert.deepEqual(key(vb), key(va), '검증 결과 #' + n);
    const ga = OLD.generateNC(pa, m, va.plan, { date: DATE }), gb = NEW.generateNC(pb, mb, vb.plan, { date: DATE });
    assert.equal(!!gb.blocked, !!ga.blocked, '차단 여부 #' + n);
    if (!ga.text) continue;
    gen++;
    assert.equal(norm(gb.text), norm(ga.text), 'G코드 #' + n);
    const ctx = (q, mm, C) => ({ stock: q.stock, machine: mm, clamps: q.clamps, settings: q.settings, pockets: C.pocketRegions(q, mm), expected: null });
    const ra = OLD.verifyNC(ga.text, ctx(pa, m, OLD)), rb = NEW.verifyNC(gb.text, ctx(pb, mb, NEW));
    assert.deepEqual(rb.errors.map(e => e.msg), ra.errors.map(e => e.msg), '검증기 오류 #' + n);
    assert.deepEqual(rb.warnings.map(e => e.msg), ra.warnings.map(e => e.msg), '검증기 경고 #' + n);
  }
  assert.ok(gen > 280 && mill > 300 && fine > 100, 'G코드 ' + gen + ', 밀링 ' + mill + ', 리머·보링 ' + fine);
  assert.ok(nFixed < 80, '의도한 수정에 해당하는 프로젝트가 너무 많음: ' + nFixed);
  console.log('  (의도한 수정 — 선가공·릴리프 구멍의 기준면 — 에 해당해 비교에서 뺀 프로젝트 ' + nFixed + '건: V0.10 쪽 검증기 오류가 늘지 않음을 확인)');
  console.log('  V0.9→V0.10 비교 1000건, G코드 ' + gen + '건 동일 (밀링 그룹 ' + mill + '개, 리머·보링 그룹 ' + fine + '개)');
});
