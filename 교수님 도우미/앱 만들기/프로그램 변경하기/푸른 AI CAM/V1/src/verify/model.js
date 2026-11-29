/* =====================================================================
 * 푸른 AI CAM - [검증 모듈: 모델 검증] verify/model.js
 * 역할: 입력값(프로젝트·장비·공정) 11개 항목 검증. 공통 항목(좌표·소재·중복·공구·클램프·NC 구조)은
 *       여기서, 가공 종류별 항목은 각 가공 모듈의 validate(ctx) 를 호출하여 검사한다.
 *       오류(error) 1건 이상이면 화면에서 NC 출력이 차단된다.
 * 의존: engine/*, ops/*, process/plan.js, post/registry.js
 * ===================================================================== */
(function (root) {
  'use strict';
  const P = root.PCAM;
  const { EPS, CLAMP_MARGIN, MAX_HOLES, FANUC_MAX, TOOL_TYPES, isNum, r3, toNum, fmt, toolMap, stockRect, segRectHit, clampRect, inRect } = P;
  const CHECKS = [
    { id: 1, name: '좌표값 유효성' },
    { id: 2, name: '소재 범위' },
    { id: 3, name: '중복·간섭 홀' },
    { id: 4, name: '공구 번호·종류' },
    { id: 5, name: '공구 직경·탭 기초 드릴' },
    { id: 6, name: '절삭 조건 (S·F·Vc)' },
    { id: 7, name: '탭 이송·장비 지원' },
    { id: 8, name: '가공 깊이' },
    { id: 9, name: '펙·사이클 조건' },
    { id: 10, name: '안전 높이·충돌' },
    { id: 11, name: 'NC 구조·장비 설정' }
  ];

  /* ---------------- 모델 검증 (11개 항목) ---------------- */
  function validateProject(project, machine) {
    const issues = [];
    const add = (level, cat, msg, ref) => issues.push({ level, cat, msg, ref: ref || null });
    const st = project.stock, set = project.settings;
    const tm = machine ? toolMap(machine) : new Map();
    if (!machine) { add('error', 11, '장비가 선택되지 않았습니다.'); return { issues, plan: { steps: [], info: [] } }; }
    const sr = stockRect(st);
    const under = toNum(st.under, 0);

    // 11. 장비·프로그램 기본 설정
    if (!P.POST.get(machine.control)) add('error', 11, '지원하지 않는 제어기입니다: ' + machine.control + ' (현재 FANUC 만 지원)');
    if (!(Number.isInteger(project.programNo) && project.programNo >= 1 && project.programNo <= 9999)) add('error', 11, '프로그램 번호는 1~9999 정수여야 합니다 (O0001 형식).');
    else if (project.programNo >= 8000) add('warn', 11, 'O8000~O9999는 장비에서 보호 영역(매크로)으로 쓰이는 경우가 많습니다.');
    if (!(machine.maxRpm > 0) || !(machine.maxFeed > 0)) add('error', 11, '장비의 최대 회전수/최대 이송속도 설정이 잘못되었습니다.');
    if (!/^G5[4-9]$/.test(set.wcs)) add('error', 11, '공작물 좌표계는 G54~G59 중 하나여야 합니다.');

    // 1. 소재·좌표 기본값
    if (!(st.sx > 0 && st.sy > 0 && st.sz > 0)) add('error', 1, '소재 크기(X, Y, 두께)는 0보다 커야 합니다.');
    if (st.sx > machine.travel.x || st.sy > machine.travel.y) add('error', 1, '소재 크기가 장비 X/Y 행정(' + machine.travel.x + '×' + machine.travel.y + ')을 초과합니다.');
    if (!(under >= 0)) add('error', 8, '소재 하부 여유는 0 이상이어야 합니다.');
    if (!(set.initialZ > 0)) add('error', 10, '초기점(안전 높이) Z는 0보다 커야 합니다.');
    if (set.initialZ > machine.travel.z) add('error', 1, '초기점 Z가 장비 Z 행정을 초과합니다.');

    // 툴 번호 중복
    const seen = new Set();
    (machine.tools || []).forEach(t => {
      if (seen.has(t.no)) add('error', 4, '장비 공구 목록에 T' + t.no + ' 번호가 중복되어 있습니다.');
      seen.add(t.no);
      if (!(t.dia > 0)) add('error', 4, 'T' + t.no + ' 공구 직경이 올바르지 않습니다.');
      if (t.type === 'tap' && !(t.pitch > 0)) add('error', 7, 'T' + t.no + ' 탭 피치가 올바르지 않습니다.');
    });

    let totalHoles = 0;
    const allHoles = [];
    project.groups.forEach(g => {
      if (g.refOnly) return; // [V1 검토] 보정 가공의 기준면 계산용 그룹 (원래 프로그램에서 이미 검사·가공됨, NC 에 나오지 않음)
      const gname = '[' + g.name + ']';
      const dia = P.holeDiaForGroup(g, tm);
      const rad = dia / 2;
      // 소재 범위·클램프는 이 홀에 쓰는 가장 큰 공구(스팟 드릴 포함) 반경으로 검사 (NC 검증기와 같은 기준)
      // [V0.5] 윤곽·평면·모따기 공정 (위치 = 형상 기준점). 포켓과 따로 검사
      const outl = g.ops.filter(o => P.OPS.get(o.type) && ['contour', 'face', 'chamfer'].includes(P.OPS.get(o.type).mill));
      const pext = (() => { const mo = g.ops.filter(o => P.OPS.get(o.type) && P.OPS.get(o.type).mill === 'pocket'); if (!mo.length) return null; let ex = 0, ey = 0; mo.forEach(o => { const e = P.pocketExtent(o); ex = Math.max(ex, e.ex); ey = Math.max(ey, e.ey); }); return { ex, ey, circle: mo.every(o => o.shape === 'circle') }; })();
      const cutRad = Math.max(rad, ...g.ops.map(o => { const t = tm.get(o.toolNo); return t && t.dia > 0 ? t.dia / 2 : 0; }));
      totalHoles += g.holes.length;
      if (g.holes.length && !g.ops.length) add('warn', 4, gname + ' 홀은 있지만 공정이 없어 가공되지 않습니다.', { gid: g.id });
      // 간편 입력 그룹: 필요한 공구가 없어 공정이 빠졌으면 차단 (예: 탭 지정인데 센터 드릴만 생성되는 경우)
      if (g.spec && P.planHoleSpec) {
        const plan0 = P.planHoleSpec(g.spec, machine, st, project.settings && project.settings.fixRun ? { fixRun: true } : undefined); // [V1] 보정 가공 모드는 보정 공정과 비교
        if (g.holes.length) plan0.missing.forEach(mm => add('error', 4, gname + ' ' + (g.spec.kind === 'tap' ? '탭' : '구멍') + ' 가공에 필요한 ' + (mm.type === 'tap' ? '탭 M' + mm.dia + '×' + mm.pitch : mm.type === 'center' ? '센터 드릴' : '드릴 Ø' + mm.dia) + ' 이(가) 장비에 없어 공정이 완성되지 않았습니다.', { gid: g.id }));
        if (g.holes.length) (plan0.notes || []).filter(n => n.block).forEach(n => add('error', 9, gname + ' ' + n.msg, { gid: g.id })); // [V1] 면별 보정·마모 보정 값 오류는 NC 차단
        // [V1 검토] 보정 가공: 보정값을 넣은 뒤 이 포켓의 다른 값(크기·깊이·R·위치·공구·소재)이 바뀌었으면 차단 — 이어받는 '깎인 상태'가 실제와 다름
        if (project.settings && project.settings.fixRun && g.spec.kind === 'pocket' && P.pocketFixRef && P.pocketFix(P.normalizePocketSpec(g.spec)).any) {
          if (!g.spec.fixRef) add('error', 11, gname + ' 보정값을 넣을 때의 원래 값 기록이 없습니다. [잰 값으로 치수 보정] 창에서 보정을 다시 적용해 주세요.', { gid: g.id });
          else if (g.spec.fixRef !== P.pocketFixRef(g, machine, st, project)) add('error', 11, gname + ' 보정값을 넣은 뒤 이 포켓의 다른 값(크기·깊이·R·위치·공구·소재 등)이 바뀌었습니다. 보정 가공은 원래 프로그램으로 깎은 상태를 이어받으므로, 값을 되돌리거나 — 바뀐 값으로 다시 깎았다면 — 다시 잰 뒤 보정을 다시 적용해 주세요.', { gid: g.id });
        }
        // 공정 내용까지 비교 (되돌리기·장비 변경 뒤 오래된 공정이 남는 것 방지)
        const sig = o => { const def = P.OPS.get(o.type); return [o.type, o.toolNo, P.r3(+o.depth), o.depthMode, !!o.thru, P.r3(+o.brk), P.r3(+o.q), P.r3(+o.r), P.r3(+o.dwell), !!o.auto].concat(def && def.params ? Object.keys(def.params).map(k => typeof def.params[k] === 'number' ? P.r3(+o[k]) : JSON.stringify(o[k] === undefined ? null : o[k])) : []).join('|'); }; // [V0.4·V0.5] 밀링 매개변수(형상 포함) 모두 비교
        if (g.holes.length && (g.ops.length !== plan0.ops.length || g.ops.some((o, k) => sig(o) !== sig(plan0.ops[k])))) add('error', 11, gname + ' 간편 입력과 공정 목록이 일치하지 않습니다 (설정 변경 후 갱신되지 않음). 가공 방법을 다시 선택하거나 값을 다시 입력하세요.', { gid: g.id });
      }
      if (!g.holes.length && g.ops.length) add('info', 4, gname + ' 공정은 있지만 홀이 없습니다.', { gid: g.id });

      // 1, 2. 좌표·소재 범위
      g.holes.forEach((h, hi) => {
        const ref = { gid: g.id, hid: h.id };
        const hn = gname + ' 홀 ' + (hi + 1);
        if (!isNum(h.x) || !isNum(h.y)) { add('error', 1, hn + ': 좌표가 숫자가 아닙니다.', ref); return; }
        if (Math.abs(h.x) > FANUC_MAX || Math.abs(h.y) > FANUC_MAX) add('error', 1, hn + ': 좌표가 입력 한계를 넘습니다.', ref);
        if (outl.length) {
          const sr0 = [[sr.x0, sr.y0], [sr.x1, sr.y0], [sr.x1, sr.y1], [sr.x0, sr.y1]], G = P.GEOM;
          outl.forEach(o => {
            const def = P.OPS.get(o.type), tool = tm.get(o.toolNo);
            if (def.mill === 'face' || !tool) return;
            const rg = def.regions(o, h, st, tool)[0], on = gname + ' 위치 ' + (hi + 1) + ' (' + def.label + ')';
            const partArea = Math.abs(G.area(rg.part));
            if (partArea < 1e-6) return;
            const inStock = G.overlapArea([rg.part], [sr0]);
            if (rg.kind === 'inside' && inStock < partArea - 0.01) add('error', 2, on + ': 안쪽 윤곽이 소재 밖으로 벗어납니다.', ref);
            if (rg.kind === 'outside' && inStock < 0.01) add('warn', 2, on + ': 윤곽이 소재 밖에 있어 공중에서 깎습니다 (위치를 확인하세요).', ref);
            // 공구가 지나는 범위(바깥 윤곽: 오프셋 띠 / 안쪽: 윤곽 안)와 클램프 겹침
            const sweep = rg.kind === 'outside' ? G.offsetPts([rg.part], rg.dMax + tool.dia / 2).map(e => e.outer) : [rg.part];
            project.clamps.forEach((c, ci) => {
              const cr = clampRect(c, 1), cp = [[cr.x0, cr.y0], [cr.x1, cr.y0], [cr.x1, cr.y1], [cr.x0, cr.y1]];
              if (G.overlapArea(sweep, [cp]) > 0.01) add('error', 10, on + ': 공구가 지나는 범위가 클램프 ' + (ci + 1) + ' 와 겹칩니다 (공구 충돌).', ref);
            });
          });
          return;
        }
        if (pext) {
          // 포켓: 실제 사각·원 크기로 소재 범위·벽 두께·클램프 검사
          const pn = gname + ' 포켓 ' + (hi + 1);
          const x0 = h.x - pext.ex, x1 = h.x + pext.ex, y0 = h.y - pext.ey, y1 = h.y + pext.ey;
          if (x0 < sr.x0 - EPS || x1 > sr.x1 + EPS || y0 < sr.y0 - EPS || y1 > sr.y1 + EPS) add('error', 2, pn + ' (X' + fmt(h.x) + ' Y' + fmt(h.y) + '): 포켓(' + r3(2 * pext.ex) + '×' + r3(2 * pext.ey) + ')이 소재 밖으로 벗어납니다.', ref);
          else { const wall = Math.min(x0 - sr.x0, sr.x1 - x1, y0 - sr.y0, sr.y1 - y1); if (wall < 1) add('warn', 2, pn + ': 소재 가장자리까지 남는 벽 두께가 ' + r3(wall) + 'mm 로 얇습니다.', ref); }
          project.clamps.forEach((c, ci) => { const cr = clampRect(c, 1); if (x0 <= cr.x1 && x1 >= cr.x0 && y0 <= cr.y1 && y1 >= cr.y0) add('error', 10, pn + ': 클램프 ' + (ci + 1) + ' 영역과 겹칩니다 (공구 충돌).', ref); });
          allHoles.push({ g, h, rad: pext.circle ? pext.ex : Math.hypot(pext.ex, pext.ey), hi, ref, hn: pn, mill: true }); // 사각은 모서리까지 (보수적)
          return;
        }
        if (h.x - cutRad < sr.x0 - EPS || h.x + cutRad > sr.x1 + EPS || h.y - cutRad < sr.y0 - EPS || h.y + cutRad > sr.y1 + EPS)
          add('error', 2, hn + ' (X' + fmt(h.x) + ' Y' + fmt(h.y) + '): ' + (cutRad > rad ? '공구' : '홀') + '(Ø' + r3(cutRad * 2) + ')이 소재 밖으로 벗어납니다.', ref);
        else {
          const wall = Math.min(h.x - rad - sr.x0, sr.x1 - h.x - rad, h.y - rad - sr.y0, sr.y1 - h.y - rad);
          if (dia > 0 && wall < Math.max(1, dia * 0.25)) add('warn', 2, hn + ': 소재 가장자리까지 남는 살 두께가 ' + r3(wall) + 'mm 로 얇습니다.', ref);
        }
        // 10. 클램프 영역
        project.clamps.forEach((c, ci) => {
          if (inRect(h.x, h.y, clampRect(c, cutRad + 1))) add('error', 10, hn + ': 클램프 ' + (ci + 1) + ' 영역과 겹칩니다 (공구 충돌).', ref);
        });
        allHoles.push({ g, h, rad, hi, ref, hn });
      });

      // 공정별 검사
      const ops = g.ops;
      ops.forEach((op, oi) => {
        const ref = { gid: g.id, opId: op.id };
        const def = P.OPS.get(op.type);
        if (!def) { add('error', 4, gname + ' 공정 ' + (oi + 1) + ': 지원하지 않는 가공 방식입니다 (' + op.type + ').', ref); return; }
        const on = gname + ' 공정 ' + (oi + 1) + ' (' + def.label + ')';
        const tool = tm.get(op.toolNo);
        // 4. 공구
        if (!Number.isInteger(op.toolNo) || op.toolNo < 1) { add('error', 4, on + ': 공구 번호가 올바르지 않습니다.', ref); return; }
        if (op.toolNo > machine.magazine) add('error', 4, on + ': T' + op.toolNo + ' 가 매거진 수(' + machine.magazine + ')를 초과합니다.', ref);
        if (!tool) { add('error', 4, on + ': T' + op.toolNo + ' 공구가 장비 공구 목록에 없습니다.', ref); return; }
        if (!def.toolTypes.includes(tool.type)) { add('error', 4, on + ': T' + op.toolNo + '(' + TOOL_TYPES[tool.type] + ')는 이 공정에 사용할 수 없습니다.', ref); return; }

        // 가공 모듈 전용 검증 (공통 순서: 조건 → 모듈 전용 → 깊이 → R점, ops/hole-common.js)
        const ctx = {
          op, oi, ops, tool, tm, machine, st, set, under, on, project, g,
          d: P.opDepth(op, tool, st), c: P.opConditions(op, tool, st.material, machine),
          add: (level, cat, msg, noRef) => add(level, cat, msg, noRef ? null : ref)
        };
        def.validate(ctx);
      });
    });

    if (totalHoles > MAX_HOLES) add('error', 1, '홀 수가 최대 ' + MAX_HOLES + '개를 초과합니다.');
    // 1. 홀 분포가 장비 행정 이내인지
    const xs = allHoles.map(a => a.h.x), ys = allHoles.map(a => a.h.y);
    if (xs.length && (Math.max(...xs) - Math.min(...xs) > machine.travel.x || Math.max(...ys) - Math.min(...ys) > machine.travel.y)) add('error', 1, '홀 분포 범위가 장비 X/Y 행정을 초과합니다.');

    // 3. 중복·간섭 홀 (공간 해시로 대량 홀도 빠르게 검사)
    const autoRef = project.settings.depthRef === 'auto';
    let maxRad = 0;
    allHoles.forEach((a, k) => { a.k = k; if (a.rad > maxRad) maxRad = a.rad; });
    const cell = Math.max(20, maxRad * 4), grid = new Map();
    allHoles.forEach(a => { const k = Math.floor(a.h.x / cell) + ',' + Math.floor(a.h.y / cell); if (!grid.has(k)) grid.set(k, []); grid.get(k).push(a); });
    let nDup = 0, nOv = 0;
    allHoles.forEach(a => {
      const cx = Math.floor(a.h.x / cell), cy = Math.floor(a.h.y / cell);
      for (let i = cx - 1; i <= cx + 1; i++) for (let j = cy - 1; j <= cy + 1; j++) {
        (grid.get(i + ',' + j) || []).forEach(b => {
          if (b.k <= a.k) return;
          const dist = Math.hypot(a.h.x - b.h.x, a.h.y - b.h.y);
          const same = a.g === b.g;
          // [V0.5] 자동 기준(새 프로젝트): 포켓 안 구멍·포켓 안 포켓은 정상 → 밀링 그룹이 끼면 중복·겹침 검사 제외
          if (autoRef && !same && (a.mill || b.mill)) return;
          if (dist < 0.01) {
            nDup++;
            if (nDup <= 50) add('error', 3, a.hn + ' 과 ' + b.hn + ' 의 위치가 같습니다 (' + (same ? '중복 홀' : '그룹 간 중복 홀') + ').', b.ref);
          } else if (dist < a.rad + b.rad - EPS) {
            nOv++;
            if (nOv <= 50) add('warn', 3, a.hn + ' 과 ' + b.hn + ' 이(가) 서로 겹칩니다 (중심 간격 ' + r3(dist) + 'mm).', b.ref);
          }
        });
      }
    });
    if (nDup > 50) add('error', 3, '중복 홀이 그 외 ' + (nDup - 50) + '건 더 있습니다.');
    if (nOv > 50) add('warn', 3, '겹치는 홀이 그 외 ' + (nOv - 50) + '건 더 있습니다.');

    // 10. 클램프 높이 vs 초기점 / G99 이동
    let maxClamp = -Infinity;
    project.clamps.forEach((c, ci) => {
      if (!(c.w !== 0 && c.h !== 0)) add('error', 10, '클램프 ' + (ci + 1) + ' 크기가 0입니다.');
      maxClamp = Math.max(maxClamp, c.height);
    });
    if (project.clamps.length && set.initialZ < maxClamp + CLAMP_MARGIN) add('error', 10, '초기점 Z' + set.initialZ + ' 가 클램프 최고 높이 ' + maxClamp + ' + 여유 ' + CLAMP_MARGIN + 'mm 보다 낮습니다 (이동 중 충돌).');

    const plan = P.buildPlan(project, machine);
    // [V0.6] 실가공 승인 (가공 종류 × 앱 버전)
    const apv = P.approvalOf(machine, plan);
    if (!apv.ok) add('warn', 11, apv.approved.length
      ? '장비 "' + machine.name + '" 에서 ' + P.VERSION + ' 으로 실가공 검증 전인 가공이 있습니다: ' + apv.missing.map(k => (P.OPS.get(k) || {}).label || k).join(', ') + '. NC 파일은 "검증용"으로 표시됩니다.'
      : '장비 "' + machine.name + '" 은(는) 실가공 검증 전입니다. NC 파일은 "검증용"으로 표시됩니다.');
    if (set.firstRun) add('info', 11, '첫 가공 모드: 공정마다 진입 전 M00 정지, 절삭 이송 ' + Math.round(Math.max(10, Math.min(100, toNum(set.firstFeed, 50)))) + '% (탭 제외). 싱글 블록으로 확인하세요.');
    // [V0.6] 공구 돌출 길이·홀더: 가장 깊은 곳(시작면 기준이 아니라 소재 윗면 기준)이 돌출 길이를 넘으면 홀더가 소재에 닿음
    const deep = new Map();
    plan.steps.forEach(s => { if (!s.tool) return; const d = Math.max(0, -s.z), cur = deep.get(s.tool.no); if (!cur || d > cur.d) deep.set(s.tool.no, { d, s }); });
    const noStick = [];
    deep.forEach(({ d, s }) => {
      const t = s.tool, ref = s.refs[0] ? { gid: s.refs[0].gid } : null;
      if (!(t.stick > 0)) { noStick.push('T' + t.no); return; }
      if (d > t.stick - 1 + EPS) add('error', 8, 'T' + t.no + ' 돌출 길이 ' + t.stick + 'mm 로는 깊이 ' + r3(d) + 'mm 를 가공할 수 없습니다 (홀더가 소재에 닿음, 여유 1mm). 공구를 더 길게 물리거나 [장비·공구]의 돌출 길이를 확인하세요.', ref);
      else if (d > t.stick - 3 + EPS) add('warn', 8, 'T' + t.no + ' 돌출 길이 ' + t.stick + 'mm 와 가공 깊이 ' + r3(d) + 'mm 의 차이가 3mm 미만입니다 (홀더 근접).', ref);
    });
    const noHolder = [...deep.values()].filter(({ s }) => s.tool.stick > 0 && !(s.tool.holderDia > 0)).map(({ s }) => 'T' + s.tool.no);
    if (noHolder.length && project.clamps.length) add('info', 8, '홀더 지름이 입력되지 않은 공구(' + noHolder.join(', ') + ')는 홀더-클램프 간섭을 검사하지 않습니다.');
    if (noStick.length) add('info', 8, '돌출 길이가 입력되지 않은 공구(' + noStick.join(', ') + ')는 홀더 간섭을 검사하지 않습니다. [장비·공구]에서 입력하면 검사합니다.');
    // [V0.6] 머신 좌표 Z 행정: G54 Z(머신)·공구 길이 H 를 입력하면 초기점·최저점이 행정 안인지
    if (P.isNum(set.g54Z) && set.g54Z !== null) {
      const noH = [...new Set(plan.steps.filter(s => s.tool && !(s.tool.hVal > 0)).map(s => 'T' + s.tool.no))];
      if (noH.length) add('info', 10, 'H 측정값이 없는 공구(' + noH.join(', ') + ')는 머신 Z 행정을 검사하지 않습니다.');
      plan.steps.forEach(s => {
        const t = s.tool; if (!t || !(t.hVal > 0)) return;
        const top = set.g54Z + t.hVal + toNum(set.initialZ, 50), bot = set.g54Z + t.hVal + s.z;
        if (top > 0 + EPS) add('error', 10, 'T' + t.no + ': 초기점 Z' + set.initialZ + ' 이 머신 좌표 ' + r3(top) + ' 로 Z 행정 위쪽(0)을 넘습니다 (G54 Z' + set.g54Z + ' + H' + t.hVal + '). 오버트래블 알람 위험.');
        if (bot < toNum(machine.zMin, -machine.travel.z) - EPS) add('error', 10, 'T' + t.no + ': 공정 ' + s.idx + ' 최저 Z' + s.z + ' 이 머신 좌표 ' + r3(bot) + ' 로 Z 행정 아래(' + machine.zMin + ')를 넘습니다.');
      });
    }
    // [V0.5] 먼저 가공된 바닥 기준으로 옮겨진 공정의 절대 깊이 검사 (소재 바닥·날 길이)
    plan.steps.forEach(s => {
      if (!(s.ref < 0 || s.top < 0)) return;
      const ref = s.refs[0] ? { gid: s.refs[0].gid } : null, nm = '[공정 ' + s.idx + ' ' + P.OPS.get(s.type).label + ']';
      // 관통 공정은 기준면을 더하지 않으므로(소재 바닥 기준) 각 모듈이 하부 여유로 검사
      if (s.z < -(st.sz + under) - EPS) add('error', 8, nm + ' 먼저 가공된 바닥(Z' + fmt(s.ref) + ') 기준 깊이를 더하면 공구 끝 Z' + fmt(s.z) + ' 가 소재 바닥 아래로 내려갑니다. 깊이를 줄이세요.', ref);
      if (s.tool && s.tool.flute > 0 && (s.top || 0) - s.z > s.tool.flute + EPS) add('error', 8, nm + ' 시작면 Z' + fmt(s.top || 0) + ' 에서 Z' + fmt(s.z) + ' 까지 ' + r3((s.top || 0) - s.z) + 'mm 가 T' + s.tool.no + ' 날 길이 ' + s.tool.flute + 'mm 를 넘습니다.', ref);
      // [V0.5 검토] 기준 바닥(포켓 등)이 아직 깎이지 않았는데 그 바닥 기준으로 깊게 들어감 → 순서 경고
      if (s.ref < (s.top || 0) - 2.05 && P.OPS.get(s.type).role !== 'spot' && !P.OPS.get(s.type).mill) add('warn', 8, nm + ' 기준이 되는 바닥(Z' + fmt(s.ref) + ')이 아직 가공되지 않았는데 이 공정이 먼저 윗면부터 뚫습니다. 포켓·평면을 먼저 가공하도록 목록 순서를 바꾸세요.', ref);
      if (s.ref < (s.top || 0) - 2.05 && P.OPS.get(s.type).mill) add('error', 8, nm + ' 기준이 되는 바닥(Z' + fmt(s.ref) + ')이 아직 가공되지 않았는데 이 밀링 공정이 먼저 윗면부터 깊게 깎습니다. 바깥 포켓·평면을 먼저 가공하도록 목록 순서를 바꾸세요.', ref);
      if (s.ref < 0) add('info', 8, nm + ' 다른 가공의 바닥 Z' + fmt(s.ref) + ' 를 기준으로 깊이를 계산했습니다' + (s.top < 0 ? ' (시작 Z' + fmt(s.top) + ', 빈 공간 공회전 생략)' : ' (그 가공보다 먼저 하므로 윗면에서 시작)') + '.', ref);
    });
    if (!plan.steps.length) add('error', 11, '가공할 홀/공정이 없습니다.');
    plan.info.forEach(m => add('info', 11, m));
    // [V0.10 검토] 코너 파기 자리(공구 원)가 바깥 가공의 벽에 걸림: 벽을 위에서부터 파고들게 되므로 차단
    plan.steps.forEach(s => { if (s.wallHit) add('error', 10, '[공정 ' + s.idx + ' ' + P.OPS.get(s.type).label + '] 코너 파기 자리가 이 포켓을 둘러싼 바깥 가공의 벽에 걸립니다 (코너는 포켓 벽 밖으로 공구 반경의 약 30% 나갑니다). 안쪽 포켓을 바깥 벽에서 더 띄우거나 [코너 처리]를 끄세요.', { gid: s.refs[0].gid }); });
    // [V0.10] 빠른 이송 + 재시작 블록: 앞 공정을 건너뛰고 중간부터 실행하면 '이미 깎인 곳'이 실제로는 안 깎였을 수 있음 → 경고
    if (set.airFeed && set.restart) add('warn', 11, '[이미 깎인 곳은 빠르게 지나가기]와 [재시작 블록]을 함께 켰습니다. 재시작 블록으로 중간부터 실행할 때는 앞 공정이 모두 끝난 상태여야 합니다 — 앞 공정을 건너뛰면 빠른 이송으로 소재에 닿을 수 있습니다.');
    if (set.airFeed && set.firstRun) add('info', 11, '첫 가공 모드에서는 [이미 깎인 곳은 빠르게 지나가기]를 적용하지 않습니다 (이송을 낮춰 확인하는 모드).');
    // [V0.10] 모따기 따라가기 안내: 포켓·윤곽과 같은 자리에 있는데 따로 입력한 모따기 / 따라가던 가공이 없어진 모따기
    // [V1 검토] 따라가는 모따기의 모양이 따라가는 가공과 다르면 차단 (화면은 고칠 때마다 맞추지만, 파일·외부 입력은 어긋날 수 있음 → 모따기 공구가 윗면을 파고듦)
    if (P.syncFollow) {
      const pc = { groups: P.clone(project.groups) };
      if (P.syncFollow(pc) > 0) pc.groups.forEach((g2, i) => { const g = project.groups[i]; if (JSON.stringify(g2.spec) !== JSON.stringify(g.spec) || JSON.stringify(g2.holes.map(h => [h.x, h.y])) !== JSON.stringify(g.holes.map(h => [h.x, h.y]))) add('error', 5, '[' + g.name + '] 모따기 모양·위치가 따라가는 가공과 다릅니다 (모따기 공구가 윗면을 파고들 수 있음). 값을 하나 고치면 자동으로 다시 맞춰집니다.'); });
    }
    if (P.followCandidate) project.groups.forEach(g => {
      const sp = g.spec; if (!sp || sp.kind !== 'chamfer') return;
      if (sp.follow && !P.followTarget(project, g)) { issues.push({ level: 'info', cat: 5, msg: '[' + g.name + '] 따라가던 가공이 없어져 지금 모양 그대로 둡니다. 다른 가공을 따라가게 하거나 직접 입력으로 바꿔 주세요.', ref: { gid: g.id }, advice: { kind: 'followLost', gid: g.id } }); return; }
      const c = P.followCandidate(project, g);
      if (c) issues.push({ level: 'info', cat: 5, msg: '[' + g.name + '] 모따기가 [' + c.name + '] 과(와) 같은 자리에 있습니다. [' + c.name + '] 의 크기를 바꾸면 모따기도 같이 바뀌도록 연결해 두시길 권합니다.', ref: { gid: g.id }, advice: { kind: 'follow', gid: g.id, src: c.id } });
    });
    // [V0.10] 가공 순서 안내 (오류·경고가 아닌 부드러운 권장): 화면은 advice 를 보고 [순서 자동 정리] 버튼을 붙인다
    (plan.order || []).forEach(c => {
      const hn = '[' + c.gh.name + ']', mn = '[' + c.gm.name + ']';
      const msg = c.done ? hn + ' 구멍 ' + c.n + '개가 ' + mn + ' 의 벽에 걸쳐 있어, 구멍을 먼저 뚫도록 가공 순서를 정했습니다 (드릴이 벽 쪽으로 밀리지 않게).'
        : hn + ' 구멍 ' + c.n + '개가 ' + mn + ' 의 벽(높이 ' + c.depth + 'mm)에 걸쳐 있습니다. 포켓을 먼저 깎으면 드릴이 벽 쪽으로 밀릴 수 있으니, 구멍을 먼저 뚫도록 순서를 바꾸시길 바랍니다.';
      issues.push({ level: 'info', cat: 11, msg, ref: { gid: c.gh.id }, advice: { kind: 'order', done: !!c.done, gh: c.gh.id, gm: c.gm.id, n: c.n } });
    });
    if (set.retract === 'G99' && project.clamps.length) {
      plan.steps.forEach(s => {
        const rad = s.tool ? s.tool.dia / 2 : 0;
        for (let k = 1; k < s.holes.length; k++) {
          const a = s.holes[k - 1], b = s.holes[k];
          project.clamps.forEach((c, ci) => {
            if (s.r < c.height + CLAMP_MARGIN && segRectHit(a.x, a.y, b.x, b.y, clampRect(c, rad + 1)))
              add('error', 10, '공정 ' + s.idx + ': G99(R점 복귀) 이동 경로가 클램프 ' + (ci + 1) + ' 위를 지나갑니다. G98 사용 또는 R점을 높이세요.', { gid: b.gid, hid: b.hid });
          });
        }
      });
    }
    return { issues, plan };
  }

  Object.assign(P, { CHECKS, validateProject });
})(typeof globalThis !== 'undefined' ? globalThis : this);
