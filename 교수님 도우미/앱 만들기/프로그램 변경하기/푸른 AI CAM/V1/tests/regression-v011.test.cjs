// 변경 전후 비교: V0.11 vs V1
//  ① 바뀐 엔진 파일이 목록(CHANGED)뿐인지 — 목록 밖 엔진 파일은 V0.11 과 같아야 한다 (버전 문자열 제외)
//  ② V1 새 기능을 쓰지 않으면(모서리별 R·면별 보정·마모 보정·코너 나선·측벽 먼저·보정 가공 모드) 1,000건의 공정·검증 결과·G코드·독립 검증 결과가 같아야 한다
//     (V1 은 새 프로젝트의 기본 공정 순서를 '목록 순서'로 바꿨으므로, 비교할 때는 두 버전 모두 같은 순서 값을 넣는다)
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const fs = require('fs');
const OLD_DIR = path.resolve(__dirname, '../../V0.11/src');
const NEW_DIR = path.resolve(__dirname, '../src');
const has = fs.existsSync(path.join(OLD_DIR, 'load-node.cjs'));
const NEW = require('../src/load-node.cjs');
const OLD = has ? require(path.join(OLD_DIR, 'load-node.cjs')) : null;
const DATE = new Date(2026, 10, 29, 9, 0);
const norm = t => t.replace(/\(PUREUN AI CAM V[\d.]+ [^)]*\)/, '(PUREUN AI CAM)').replace(/\n\(NC HASH [^)]*\)/, '');
function rng(seed) { let s = seed >>> 0; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; }; }
const CHANGED = ['engine/common.js', 'engine/geom.js', 'engine/project.js', 'ops/pocket.js', 'ops/pocket-corner.js', 'process/plan.js', 'process/hole-wizard.js', 'process/pocket-wizard.js', 'post/fanuc.js', 'verify/model.js',
  'ops/chamfer.js', 'process/mill-wizard.js', 'verify/nc-fanuc.js']; // [V1 검토] 모따기 모서리별 R 따라가기 · 보정 가공 NC 생소재 검증 차단

test('V1 에서 바뀐 엔진 파일은 목록뿐 (나머지는 V0.11 과 같음)', { skip: !has && 'V0.11 폴더 없음' }, () => {
  const mods = JSON.parse(fs.readFileSync(path.join(NEW_DIR, 'modules.json'), 'utf8')), oldMods = JSON.parse(fs.readFileSync(path.join(OLD_DIR, 'modules.json'), 'utf8'));
  assert.deepEqual(mods, oldMods, '모듈 목록');
  const diff = mods.core.filter(f => fs.readFileSync(path.join(OLD_DIR, f), 'utf8') !== fs.readFileSync(path.join(NEW_DIR, f), 'utf8'));
  assert.deepEqual(diff.filter(f => !CHANGED.includes(f)), [], '목록 밖 변경');
  // [V1 재검증] 저장 모듈은 'NC 저장 때의 포켓 지문(cutRefs)' 읽기 두 줄만 추가 — 그 밖은 같아야 함
  const noCut = t => t.split('\n').filter(l => !/cutRefs|\[V1 재검증\] 전체 NC 저장 때의 포켓 지문/.test(l)).join('\n');
  assert.equal(noCut(fs.readFileSync(path.join(NEW_DIR, 'ui/storage.js'), 'utf8')), noCut(fs.readFileSync(path.join(OLD_DIR, 'ui/storage.js'), 'utf8')), '저장 모듈');
  console.log('  바뀐 엔진 파일 ' + diff.length + '개: ' + diff.join(', '));
});

test('V0.11 → V1 동일 결과: 1,000건 (V1 새 기능을 쓰지 않을 때)', { skip: !has && 'V0.11 폴더 없음' }, () => {
  const R = rng(20261129); let gen = 0, verr = 0;
  const MAT = ['S45C', 'AL6061', 'SUS304', 'SS400'];
  for (let n = 0; n < 1000; n++) {
    const seq = []; for (let i = 0; i < 40; i++) seq.push(R());
    const build = C => {
      let i = 0; const r = () => seq[i++ % seq.length];
      const m = C.defaultMachine(), p = C.newProject(m);
      p.stock.material = MAT[Math.floor(r() * MAT.length)]; p.stock.sz = 15 + Math.round(r() * 15); p.stock.under = r() < 0.3 ? 3 : 0;
      const rc = C.stockRect(p.stock), cx = (rc.x0 + rc.x1) / 2, cy = (rc.y0 + rc.y1) / 2;
      const add = (name, spec, pts) => { const g = C.newGroup(name, p.groups.length); g.spec = spec; g.holes = pts.map((q, k) => ({ id: name + k, x: q[0], y: q[1] })); C.applyHoleSpec(g, m, p.stock); p.groups.push(g); };
      const shape = r() < 0.7 ? 'rect' : 'circle';
      add('P', C.newPocketSpec({ shape, w: 30 + Math.round(r() * 50), h: 24 + Math.round(r() * 30), dia: 20 + Math.round(r() * 30), cr: [0, 2, 6][Math.floor(r() * 3)], depth: 2 + Math.round(r() * 6), corner: ['none', 'drill', 'mill'][Math.floor(r() * 3)], semi: r() < 0.3, finishMode: r() < 0.8 ? 'split' : 'both', wallStep: r() < 0.3 ? 2 : 0, entry: ['helix', 'ramp', 'drill'][Math.floor(r() * 3)], thru: r() < 0.1 }), [[cx, cy]]);
      if (r() < 0.6) add('D', C.newHoleSpec('drill', { dia: [3.3, 5, 6.6, 9][Math.floor(r() * 4)], depth: 4 + Math.round(r() * 8) }), [[12 + Math.round(r() * 10), 12], [rc.x1 - 15, 15]]);
      if (r() < 0.5) add('T', C.newHoleSpec('tap', { size: [5, 6, 8][Math.floor(r() * 3)], depth: 8 }), [[20, rc.y1 - 15], [rc.x1 - 20, rc.y1 - 15]]);
      if (r() < 0.3) add('F', C.newMillSpec ? C.newMillSpec('face', {}) : null, [[cx, cy]]);
      p.groups = p.groups.filter(g => g.spec);
      p.settings.toolOrder = r() < 0.5 ? 'tool' : 'group'; p.settings.depthRef = r() < 0.6 ? 'auto' : 'top'; p.settings.autoOrder = r() < 0.6; p.settings.airFeed = r() < 0.3; p.settings.firstRun = r() < 0.2; p.settings.restart = r() < 0.2;
      const V = C.validateProject(p, m), g = C.generateNC(p, m, V.plan, { date: DATE });
      const v = g.text ? C.verifyNC(g.text, Object.assign({ stock: p.stock, machine: m, clamps: p.clamps, settings: p.settings, pockets: C.pocketRegions(p, m), expected: g.hits, expectedCuts: g.cuts }, p.settings.airFeed ? { cutFeed: C.cutFeedOf(V.plan) } : {})) : null;
      return { ops: p.groups.map(g => g.ops.map(o => o.type + ':' + o.toolNo + ':' + o.depth)), issues: V.issues.map(x => x.level + '|' + x.msg.replace(/V\d+(\.\d+)?/g, 'V')), text: g.text ? norm(g.text) : '', blocked: !!g.blocked, verr: v ? v.errors.map(e => e.line + ':' + e.msg) : [] };
    };
    const a = build(OLD), b = build(NEW);
    assert.deepEqual(b, a, '#' + n);
    if (a.text) gen++; if (a.verr.length) verr++;
  }
  assert.ok(gen > 500, 'G코드 ' + gen + '건');
  console.log('  V0.11→V1 비교 1000건, G코드 ' + gen + '건 동일 (독립 검증 오류가 있는 경우 ' + verr + '건도 같은 오류)');
});
