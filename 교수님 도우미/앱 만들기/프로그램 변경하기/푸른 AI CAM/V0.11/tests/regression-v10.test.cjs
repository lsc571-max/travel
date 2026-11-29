// 변경 전후 비교: V0.10 vs V0.11 — V0.11 은 화면(3D 공구 회전, G코드 줄 연동)만 바꾼 버전이므로 가공 엔진 소스가 V0.10 과 같아야 한다
//  ① 엔진·포스트·검증기·시뮬레이션 계산 소스 파일이 V0.10 과 같은지 (버전·날짜 문자열 제외) → 같으면 계산 결과도 같다
//  ② 확인 삼아 200건의 G코드·검증 결과 비교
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

test('V0.11 은 화면 파일만 변경: 엔진 모듈 소스가 V0.10 과 동일 (버전·날짜 문자열 제외)', { skip: !has && 'V0.10 폴더 없음' }, () => {
  const mods = JSON.parse(fs.readFileSync(path.join(NEW_DIR, 'modules.json'), 'utf8')), oldMods = JSON.parse(fs.readFileSync(path.join(OLD_DIR, 'modules.json'), 'utf8'));
  assert.deepEqual(mods, oldMods, '모듈 목록');
  let n = 0;
  mods.core.forEach(f => {
    const a = fs.readFileSync(path.join(OLD_DIR, f), 'utf8'), b = fs.readFileSync(path.join(NEW_DIR, f), 'utf8');
    const nz = s => s.replace(/const VERSION = 'V[\d.]+';/, "const VERSION = 'V';").replace(/const BUILD_DATE = '[^']+';/, "const BUILD_DATE = '';");
    assert.equal(nz(b), nz(a), '엔진 파일 ' + f); n++;
  });
  assert.equal(fs.readFileSync(path.join(NEW_DIR, 'ui/storage.js'), 'utf8'), fs.readFileSync(path.join(OLD_DIR, 'ui/storage.js'), 'utf8'), '저장 모듈');
  console.log('  엔진 모듈 ' + n + '개 동일 (VERSION·BUILD_DATE 제외), 저장 모듈 동일');
});

test('V0.10 → V0.11 동일 결과: 200건 (새 기능 켠 것 포함)', { skip: !has && 'V0.10 폴더 없음' }, () => {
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
      return { issues: V.issues.map(x => x.level + '|' + x.msg.replace(/V0\.\d+/g, 'V')), text: g.text ? norm(g.text) : '', blocked: !!g.blocked, verr: v ? v.errors.map(e => e.line + ':' + e.msg) : [], air: g.air ? g.air.len : 0 };
    };
    const a = build(OLD), b = build(NEW);
    assert.deepEqual(b, a, '#' + n); if (a.text) gen++;
  }
  assert.ok(gen > 60, 'G코드 ' + gen + '건');
  console.log('  V0.10→V0.11 비교 200건, G코드 ' + gen + '건 동일');
});
