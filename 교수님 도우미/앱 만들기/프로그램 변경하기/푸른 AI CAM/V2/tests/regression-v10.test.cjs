// 변경 전후 비교: V0.10 vs V1 — V1 의 새 기능(모서리별 R·면별 보정·마모 보정·코너 나선·정삭 순서)을 쓰지 않으면 결과가 V0.10 과 같아야 한다
//  (V0.11 은 엔진이 V0.10 과 같았고, V1 은 엔진을 바꿨으므로 '소스 동일' 확인은 V1 에서 뺐다. 바뀐 파일 목록은 regression-v011.test.cjs 가 확인)
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const fs = require('fs');
const OLD_DIR = path.resolve(__dirname, '../../V0.10/src');
const NEW_DIR = path.resolve(__dirname, '../src');
const has = fs.existsSync(path.join(OLD_DIR, 'load-node.cjs'));
const NEW = require('../src/load-node.cjs');
const OLD = has ? require(path.join(OLD_DIR, 'load-node.cjs')) : null;
const DATE = new Date(2026, 10, 29, 9, 0);
const norm = t => t.replace(/\(PUREUN AI CAM V[\d.]+ [^)]*\)/, '(PUREUN AI CAM)').replace(/\n\(NC HASH [^)]*\)/, '');
function rng(seed) { let s = seed >>> 0; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; }; }

test('V0.10 → V1 동일 결과: 200건 (V0.10 새 기능 켠 것 포함, V1 새 기능 끔)', { skip: !has && 'V0.10 폴더 없음' }, () => {
  const R = rng(1111); let gen = 0;
  for (let n = 0; n < 200; n++) {
    const mk = C => {
      const m = C.defaultMachine(), p = C.newProject(m), r = C.stockRect(p.stock), cx = (r.x0 + r.x1) / 2, cy = (r.y0 + r.y1) / 2; let k = 0;
      const add = (name, spec, pts) => { const g = C.newGroup(name, p.groups.length); g.spec = spec; g.holes = pts.map((q, i) => ({ id: name + i, x: q[0], y: q[1] })); C.applyHoleSpec(g, m, p.stock); g.ops.forEach(o => { o.id = 'o' + (k++); }); g.id = 'g' + p.groups.length; p.groups.push(g); };
      return { m, p, add, cx, cy };
    };
    const seq = []; for (let i = 0; i < 12; i++) seq.push(R());
    const build = C => {
      const { m, p, add, cx, cy } = mk(C); let i = 0; const r = () => seq[i++ % seq.length];
      add('P', C.newPocketSpec({ shape: 'rect', w: 40 + Math.round(r() * 40), h: 30 + Math.round(r() * 20), cr: r() < 0.5 ? 0 : 6, depth: 3 + Math.round(r() * 5), corner: ['none', 'drill', 'mill'][Math.floor(r() * 3)] }), [[cx, cy]]);
      add('W', C.newPocketSpec({ shape: 'rect', w: 100, h: 64, cr: 6, depth: 2 + Math.round(r() * 2) }), [[cx + 3, cy + 1]]);
      add('D', C.newHoleSpec('drill', { dia: 6.6, depth: 6 + Math.round(r() * 6) }), [[cx - 20 - Math.round(r() * 20), cy], [20, 20]]);
      p.settings.toolOrder = r() < 0.5 ? 'tool' : 'group'; p.settings.depthRef = r() < 0.5 ? 'auto' : 'top'; p.settings.autoOrder = r() < 0.7; p.settings.airFeed = r() < 0.6;
      const V = C.validateProject(p, m), g = C.generateNC(p, m, V.plan, { date: DATE });
      const v = g.text ? C.verifyNC(g.text, Object.assign({ stock: p.stock, machine: m, clamps: p.clamps, settings: p.settings, pockets: C.pocketRegions(p, m), expected: g.hits, expectedCuts: g.cuts }, p.settings.airFeed ? { cutFeed: C.cutFeedOf(V.plan) } : {})) : null;
      return { issues: V.issues.map(x => x.level + '|' + x.msg.replace(/V\d+(\.\d+)?/g, 'V')), text: g.text ? norm(g.text) : '', blocked: !!g.blocked, verr: v ? v.errors.map(e => e.line + ':' + e.msg) : [], air: g.air ? g.air.len : 0 };
    };
    const a = build(OLD), b = build(NEW);
    assert.deepEqual(b, a, '#' + n); if (a.text) gen++;
  }
  assert.ok(gen > 60, 'G코드 ' + gen + '건');
  console.log('  V0.10→V1 비교 200건, G코드 ' + gen + '건 동일');
});
