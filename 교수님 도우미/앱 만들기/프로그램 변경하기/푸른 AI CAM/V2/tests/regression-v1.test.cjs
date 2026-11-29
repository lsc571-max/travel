// 변경 전후 비교: V1 vs V2
//  ① 바뀐 엔진 파일이 목록(CHANGED)뿐인지 — 목록 밖 엔진 파일은 V1 과 같아야 한다 (버전 문자열 제외)
//  ② V2 는 엔진 결과를 바꾸지 않는다: V1 새 기능(모서리별 R·면별 보정·보정 가공·마모 보정·코너 나선·측벽 먼저·모따기 따라가기)을 섞은
//     무작위 1,000건의 공정·입력 검사·G코드·독립 검증 결과(보정 가공 모드는 원래 NC → 보정 NC 이어받기까지)가 같아야 한다
//     (V2 엔진 변경은 속도 개선·값 범위 보호뿐. 화면 변경은 e2e 에서 확인)
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const fs = require('fs');
const OLD_DIR = path.resolve(__dirname, '../../V1/src');
const NEW_DIR = path.resolve(__dirname, '../src');
const has = fs.existsSync(path.join(OLD_DIR, 'load-node.cjs'));
const NEW = require('../src/load-node.cjs');
const OLD = has ? require(path.join(OLD_DIR, 'load-node.cjs')) : null;
const DATE = new Date(2026, 10, 29, 9, 0);
const norm = t => t.replace(/\(PUREUN AI CAM V[\d.]+ [^)]*\)/, '(PUREUN AI CAM)').replace(/\n\(NC HASH [^)]*\)/, '');
function rng(seed) { let s = seed >>> 0; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; }; }
// [V2] 속도 개선(계획 재사용·메모·상자 거름·3D 찍기), 값 범위 보호(null 항목·행정 초과 소재)
const CHANGED = ['engine/common.js', 'engine/project.js', 'ops/pocket.js', 'process/plan.js', 'process/pocket-wizard.js', 'post/registry.js', 'sim/stock-sim.js'];

test('V2 에서 바뀐 엔진 파일은 목록뿐 (나머지는 V1 과 같음)', { skip: !has && 'V1 폴더 없음' }, () => {
  const mods = JSON.parse(fs.readFileSync(path.join(NEW_DIR, 'modules.json'), 'utf8')), oldMods = JSON.parse(fs.readFileSync(path.join(OLD_DIR, 'modules.json'), 'utf8'));
  assert.deepEqual(mods, oldMods, '모듈 목록');
  const diff = mods.core.filter(f => fs.readFileSync(path.join(OLD_DIR, f), 'utf8') !== fs.readFileSync(path.join(NEW_DIR, f), 'utf8'));
  assert.deepEqual(diff.filter(f => !CHANGED.includes(f)), [], '목록 밖 변경');
  assert.ok(!diff.includes('verify/nc-fanuc.js'), '독립 검증기는 그대로');
  console.log('  바뀐 엔진 파일 ' + diff.length + '개: ' + diff.join(', '));
});

test('V1 → V2 동일 결과: V1 새 기능을 섞은 무작위 1,000건 (보정 가공 모드 포함)', { skip: !has && 'V1 폴더 없음' }, () => {
  const R = rng(20261130); let gen = 0, fixN = 0, verr = 0;
  const MAT = ['S45C', 'AL6061', 'SUS304', 'SS400'];
  for (let n = 0; n < 1000; n++) {
    const seq = []; for (let i = 0; i < 60; i++) seq.push(R());
    const build = C => {
      let i = 0; const r = () => seq[i++ % seq.length], pick = a => a[Math.floor(r() * a.length)];
      const m = C.defaultMachine(), p = C.newProject(m);
      if (r() < 0.15) m.helical = false;
      p.stock.material = pick(MAT); p.stock.sz = 15 + Math.round(r() * 15); p.stock.under = r() < 0.3 ? 3 : 0;
      const rc = C.stockRect(p.stock), cx = (rc.x0 + rc.x1) / 2, cy = (rc.y0 + rc.y1) / 2;
      const add = (name, spec, pts) => { const g = C.newGroup(name, p.groups.length); g.spec = spec; g.holes = pts.map((q, k) => ({ id: name + k, x: q[0], y: q[1] })); C.applyHoleSpec(g, m, p.stock); p.groups.push(g); return g; };
      if (r() < 0.35) add('F', C.newMillSpec('face', { depth: pick([0.3, 0.5, 1]) }), [[cx, cy]]);
      const shape = r() < 0.75 ? 'rect' : 'circle', cr = pick([0, 2, 5, 6]);
      const ps = { shape, w: 30 + Math.round(r() * 50), h: 24 + Math.round(r() * 30), dia: 20 + Math.round(r() * 30), cr, depth: 2 + Math.round(r() * 6),
        corner: pick(['none', 'drill', 'mill']), cornerHow: pick(['plunge', 'helix']), finishOrder: pick(['floor', 'wall']), wear: pick([0, 0, 0.02, 0.05]),
        semi: r() < 0.3, entry: pick(['helix', 'helix', 'ramp', 'drill']) };
      if (shape === 'rect' && r() < 0.3) { ps.crEach = true; ps.crs = [cr, pick([0, 3, 8]), cr, pick([0, 4])]; }
      const fix = r() < 0.4;
      if (fix) Object.assign(ps, shape === 'rect' ? { fixXp: pick([0, 0.02, 0.05]), fixYm: pick([0, 0.03, 0.1]), fixZ: pick([0, 0.02]) } : { fixD: pick([0.04, 0.1]), fixZ: pick([0, 0.03]) });
      const gp = add('P', C.newPocketSpec(ps), [[cx, cy]]);
      if (r() < 0.25) add('I', C.newPocketSpec({ shape: 'rect', w: 14, h: 12, cr: 3, depth: 3 }), [[cx, cy]]);
      if (r() < 0.3) { const ch = add('C', C.newMillSpec('chamfer', { shape: 'rect', side: 'in', cw: 0.5, follow: gp.id }), [[cx, cy]]); C.syncFollow(p); C.applyHoleSpec(ch, m, p.stock); }
      if (r() < 0.6) add('D', C.newHoleSpec('drill', { dia: pick([3.3, 5, 6.6, 9]), depth: 4 + Math.round(r() * 8) }), [[12 + Math.round(r() * 10), 12], [rc.x1 - 15, 15]]);
      if (r() < 0.4) add('T', C.newHoleSpec('tap', { size: pick([5, 6, 8]), depth: 8 }), [[20, rc.y1 - 15], [rc.x1 - 20, rc.y1 - 15]]);
      p.settings.toolOrder = r() < 0.5 ? 'tool' : 'group'; p.settings.depthRef = r() < 0.6 ? 'auto' : 'top'; p.settings.autoOrder = r() < 0.6; p.settings.airFeed = r() < 0.2; p.settings.firstRun = r() < 0.15; p.settings.restart = r() < 0.15;
      const ctx = (pp, g, V, carry) => Object.assign({ stock: pp.stock, machine: m, clamps: pp.clamps, settings: pp.settings, pockets: C.pocketRegions(pp, m), expected: g.hits, expectedCuts: g.cuts }, pp.settings.airFeed ? { cutFeed: C.cutFeedOf(V.plan) } : {}, carry ? { carryIn: carry } : {});
      const one = (pp, carry) => { const V = C.validateProject(pp, m), g = C.generateNC(pp, m, V.plan, { date: DATE }), v = g.text ? C.verifyNC(g.text, ctx(pp, g, V, carry)) : null;
        return { ops: pp.groups.map(x => x.ops.map(o => o.type + ':' + o.toolNo + ':' + o.depth)), issues: V.issues.map(x => x.level + '|' + x.msg.replace(/V\d+(\.\d+)?/g, 'V')), text: g.text ? norm(g.text) : '', blocked: !!g.blocked, verr: v ? v.errors.map(e => e.line + ':' + e.msg) : null, vwarn: v ? v.warnings.length : null, carry: v && v.carry ? JSON.stringify(v.carry).length : 0, v }; };
      const full = one(p);
      let fixr = null;
      if (fix && C.projectHasFix(p)) {
        gp.spec.fixRef = C.pocketFixRef(gp, m, p.stock, p); p.settings.fixRun = true;
        const fp = C.fixProjects(p, m), b = one(fp.base), rr = one(fp.run, b.v && b.v.carry);
        delete b.v; delete rr.v; fixr = { b, rr };
      }
      delete full.v;
      return { full, fixr };
    };
    const a = build(OLD), b = build(NEW);
    assert.deepEqual(b, a, '#' + n);
    if (a.full.text) gen++; if (a.fixr) fixN++; if (a.full.verr && a.full.verr.length) verr++;
  }
  assert.ok(gen > 500, 'G코드 ' + gen + '건'); assert.ok(fixN > 200, '보정 가공 ' + fixN + '건');
  console.log('  V1→V2 비교 1000건, G코드 ' + gen + '건·보정 가공 ' + fixN + '건 동일 (독립 검증 오류가 있는 경우 ' + verr + '건도 같은 오류)');
});

test('[V2] 소재 크기가 0 이하이거나 행정을 넘으면 G코드를 만들지 않음 · 저장 데이터의 null 항목은 건너뜀', () => {
  const C = NEW, m = C.defaultMachine(), p = C.newProject(m);
  const g = C.newGroup('D', 0); g.spec = C.newHoleSpec('drill', { dia: 5, depth: 5 }); g.holes = [{ id: 'a', x: 20, y: 20 }]; C.applyHoleSpec(g, m, p.stock); p.groups.push(g);
  assert.ok(C.generateNC(p, m).text.length > 0);
  for (const sx of [0, -5, 1e9]) { const q = C.clone(p); q.stock.sx = sx; const r = C.generateNC(q, m); assert.equal(r.text, ''); assert.match(r.blocked, /소재 크기/); }
  const n = C.normalizeProject({ name: 'x', groups: [null, { name: 'g', holes: [null, { x: 1, y: 2 }], ops: [null] }], clamps: [null] });
  assert.equal(n.groups.length, 1); assert.equal(n.groups[0].holes.length, 1); assert.equal(n.clamps.length, 0);
});
