/* =====================================================================
 * 푸른 AI CAM - [공통 엔진: 프로젝트] engine/project.js
 * 역할: 프로젝트·공정·공정 묶음 데이터 정규화(외부 JSON 방어), 그룹 대표 직경
 * 의존: engine/common.js, ops/registry.js
 * ===================================================================== */
(function (root) {
  'use strict';
  const P = root.PCAM;
  const { uid, toNum, MATERIALS, ORIGIN_LABEL, GROUP_COLORS, MAX_HOLES, newProject, newOp } = P;
  const isSpot = t => { const d = P.OPS.get(t); return !!d && d.role === 'spot'; };

  // 지원하지 않는 가공 방식은 다른 가공으로 바꾸지 않는다 → null (호출하는 쪽에서 제외·경고)
  function normalizeOp(o) {
    if (!P.OPS.get(o && o.type)) return null;
    const type = o.type;
    const n = newOp(type, Math.round(toNum(o && o.toolNo, 1)));
    if (o && typeof o.id === 'string') n.id = o.id;
    ['depth', 'brk', 'r', 'q', 'dwell', 'rpm', 'feed'].forEach(k => { n[k] = toNum(o && o[k], n[k]); });
    n.depthMode = o && o.depthMode === 'full' ? 'full' : 'tip';
    n.thru = !!(o && o.thru); n.auto = !(o && o.auto === false);
    const def = P.OPS.get(type);
    if (def.params) Object.keys(def.params).forEach(k => { const dv = def.params[k]; n[k] = typeof dv === 'number' ? toNum(o[k], n[k]) : (k === 'shape' ? (o[k] === 'circle' ? 'circle' : 'rect') : n[k]); });
    if (def.normalize) def.normalize(n, o || {}); // [V0.5] 모듈 전용 매개변수(자유 형상·방향 등)
    if (o && o.toolSpec) n.toolSpec = { type: String(o.toolSpec.type), dia: toNum(o.toolSpec.dia, 0), pitch: toNum(o.toolSpec.pitch, 0) };
    return n;
  }
  function normalizeProject(p) {
    const d = newProject(null);
    p = p || {};
    const s = p.stock || {}, st = p.settings || {};
    // 지원하지 않는 가공 방식(개발 예정·상위 버전 파일)은 다른 가공으로 바꾸지 않고 제외 + 경고
    const dropped = [];
    const keepOp = (o, g) => { if (P.OPS.get(o && o.type)) return true; dropped.push('[' + String((g && g.name) || '그룹').slice(0, 40) + '] ' + String(o && o.type).slice(0, 30)); return false; };
    const out = {
      schema: 1, id: typeof p.id === 'string' ? p.id : uid('p'), name: String(p.name || d.name).slice(0, 60),
      programNo: Math.round(toNum(p.programNo, 1)), createdAt: String(p.createdAt || d.createdAt), updatedAt: String(p.updatedAt || d.updatedAt),
      machineId: typeof p.machineId === 'string' ? p.machineId : null,
      stock: { material: MATERIALS[s.material] ? s.material : 'S45C', sx: toNum(s.sx, 150), sy: toNum(s.sy, 100), sz: toNum(s.sz, 20), origin: ORIGIN_LABEL[s.origin] ? s.origin : 'LL', under: toNum(s.under, 0) },
      settings: {
        initialZ: toNum(st.initialZ, 50), retract: st.retract === 'G99' ? 'G99' : 'G98', wcs: /^G5[4-9]$/.test(st.wcs) ? st.wcs : 'G54',
        coolant: st.coolant !== false, m01: st.m01 !== false, seqNo: !!st.seqNo, toolOrder: st.toolOrder === 'group' ? 'group' : 'tool',
        pathOrder: ['input', 'nearest', 'zigzag'].includes(st.pathOrder) ? st.pathOrder : 'nearest',
        depthRef: st.depthRef === 'auto' ? 'auto' : 'top', // [V0.5] 이전 버전 파일(값 없음)은 기존대로 Z0 기준
        // [V0.6] 첫 가공 모드(M00·이송 %), 공구별 재시작 블록, G54 Z 머신 좌표(선택, null = 미입력)
        firstRun: !!st.firstRun, firstFeed: Math.max(10, Math.min(100, Math.round(toNum(st.firstFeed, 50)))), restart: !!st.restart,
        g54Z: st.g54Z === null || st.g54Z === undefined || st.g54Z === '' || !isFinite(Number(st.g54Z)) ? null : Math.max(-2000, Math.min(0, Number(st.g54Z))),
        // [V0.10] 가공 순서 자동 정리(벽에 걸친 구멍 먼저), 이미 깎인 곳 빠르게 지나가기(이송 %). 이전 버전 파일(값 없음)은 끔 → 기존과 같은 NC
        autoOrder: !!st.autoOrder, airFeed: !!st.airFeed, airPct: Math.max(150, Math.min(500, Math.round(toNum(st.airPct, 300)))),
        fixRun: !!st.fixRun // [V1] 보정 가공 모드 (면별 보정한 포켓의 정삭만 출력)
      },
      clamps: Array.isArray(p.clamps) ? p.clamps.slice(0, 50).filter(x => x && typeof x === 'object').map(c => ({ id: typeof c.id === 'string' ? c.id : uid('c'), x: toNum(c.x, 0), y: toNum(c.y, 0), w: toNum(c.w, 10), h: toNum(c.h, 10), height: toNum(c.height, 30) })) : [],
      groups: Array.isArray(p.groups) ? p.groups.slice(0, 200).filter(x => x && typeof x === 'object').map((g, i) => ({ // [V2] 저장 데이터의 null 항목은 건너뜀 (예전: 하나만 있어도 전체가 '새로 시작')
        id: typeof g.id === 'string' ? g.id : uid('g'), name: String(g.name || '홀 그룹').slice(0, 40),
        color: /^#[0-9a-fA-F]{6}$/.test(g.color) ? g.color : GROUP_COLORS[i % GROUP_COLORS.length],
        holes: Array.isArray(g.holes) ? g.holes.slice(0, MAX_HOLES).filter(x => x && typeof x === 'object').map(h => ({ id: typeof h.id === 'string' ? h.id : uid('h'), x: toNum(h.x, NaN), y: toNum(h.y, NaN) })) : [],
        ops: Array.isArray(g.ops) ? g.ops.slice(0, 20).filter(o => o && typeof o === 'object' && keepOp(o, g)).map(normalizeOp) : [],
        spec: g.spec && P.normalizeHoleSpec ? P.normalizeHoleSpec(g.spec) : null // 구멍·탭 간편 입력 (없으면 직접 구성)
      })) : []
    };
    if (dropped.length) out.importWarnings = ['지원하지 않는 가공 방식이라 제외한 공정 ' + dropped.length + '개: ' + dropped.slice(0, 5).join(', ')];
    return out;
  }
  function normalizeBundle(b) {
    b = b || {};
    const src = Array.isArray(b.ops) ? b.ops.slice(0, 20) : [];
    const ops = src.map(normalizeOp).filter(Boolean).map(n => { delete n.id; return n; });
    const out = { id: typeof b.id === 'string' ? b.id : uid('b'), name: String(b.name || '공정 묶음').slice(0, 60), desc: String(b.desc || '').slice(0, 200), ops };
    if (ops.length < src.length) out.importWarnings = ['공정 묶음 "' + out.name + '": 지원하지 않는 가공 방식 ' + (src.length - ops.length) + '개 제외'];
    return out;
  }


  // 그룹 대표 홀 직경 (센터 드릴 제외 최대 공구 직경, 없으면 전체 최대)
  function holeDiaForGroup(group, tools) {
    let d = 0;
    // 포켓 그룹은 포켓 크기(사각은 긴 변)를 대표 직경으로 사용
    group.ops.forEach(op => { const df = P.OPS.get(op.type); if (df && df.mill === 'pocket') { const e = P.pocketExtent(op); d = Math.max(d, 2 * Math.max(e.ex, e.ey)); } });
    if (d) return d;
    group.ops.forEach(op => { const t = tools.get(op.toolNo); if (t && t.dia > d && !isSpot(op.type)) d = t.dia; });
    if (!d) group.ops.forEach(op => { const t = tools.get(op.toolNo); if (t && t.dia > d) d = t.dia; });
    return d;
  }

  Object.assign(P, { normalizeOp, normalizeProject, normalizeBundle, holeDiaForGroup });
})(typeof globalThis !== 'undefined' ? globalThis : this);
