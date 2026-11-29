/* =====================================================================
 * 푸른 AI CAM - [가공 모듈 공통: 이미 깎인 곳 빠르게 지나가기] ops/air-feed.js  (V0.10)
 * 역할: 앞 공정이 이미 깎아 낸 곳(허공)을 지나는 절삭 이송(G01) 구간을 찾아 이송만 올린다.
 *       경로(좌표)는 바꾸지 않고, 직선 이동을 [느림 → 빠름 → 느림] 으로 나눌 뿐이다. 급속(G00)으로 바꾸지 않는다.
 * 안전 원칙 (결정적 계산, AI 미사용 · 모자라게 판단하는 쪽으로만 틀림)
 *   - 소재 모델: 소재 윗면을 격자(기본 0.5mm)로 나눈 높이표. 처음에는 전부 Z0(안 깎임). 소재 밖은 '소재 있음'으로 본다.
 *   - 깎임 기록: 평 엔드밀·페이스밀의 절삭 이동만. 공구 반경에서 (격자 대각선 + 0.1mm)를 뺀 폭만 깎였다고 적는다.
 *     경사 이동은 높은 쪽 Z 로 적는다. 드릴·탭·모따기는 적지 않는다(= 아직 소재가 있다고 본다).
 *   - 허공 판정: 공구 중심 주위 한 변 2×(반경 + 격자 대각선 + 0.5mm) 정사각형 안이 모두 지금 Z 이하로 깎여 있어야 한다.
 *   - 빠른 구간 앞뒤로 완충 거리(guard)를 두고, 짧은 구간(minLen 미만)은 올리지 않는다. 수평(같은 Z) 직선 이동만 대상.
 *   - 한 위치의 경로를 만들 때는 '그 경로를 시작하기 전까지' 깎인 것만 본다 (자기 자신이 방금 깎은 곳은 보지 않음).
 * 의존: engine/common.js
 * ===================================================================== */
(function (root) {
  'use strict';
  const P = root.PCAM;
  const { r3, stockRect } = P;
  const MAX_CELLS = 4e6, DIAG = Math.SQRT1_2; // 격자 반 대각선 = 0.7071 × 한 변

  // 소재 높이표. 격자 수가 너무 많으면(아주 큰 소재) ok=false → 기능을 쓰지 않는다
  function model(stock, cell) {
    const sr = stockRect(stock), c = cell > 0 ? cell : 0.5;
    const nx = Math.ceil((sr.x1 - sr.x0) / c - 1e-9), ny = Math.ceil((sr.y1 - sr.y0) / c - 1e-9);
    if (!(nx > 0 && ny > 0) || nx * ny > MAX_CELLS) return { ok: false, why: '소재가 너무 커서 이미 깎인 곳 판정을 하지 않습니다.' };
    return { ok: true, x0: sr.x0, y0: sr.y0, c, nx, ny, h: new Float32Array(nx * ny) };
  }
  // 원호를 짧은 직선으로 (활꼴 높이 0.01mm 이하)
  function chords(a, mv) {
    const cx = a.x + mv.i, cy = a.y + mv.j, rad = Math.hypot(mv.i, mv.j);
    if (!(rad > 1e-6)) return [[a.x, a.y, mv.x, mv.y]];
    let a0 = Math.atan2(a.y - cy, a.x - cx), a1 = Math.atan2(mv.y - cy, mv.x - cx), sweep = a1 - a0;
    if (mv.g === 3) { while (sweep <= 1e-9) sweep += 2 * Math.PI; } else { while (sweep >= -1e-9) sweep -= 2 * Math.PI; }
    const step = 2 * Math.acos(Math.max(0, 1 - 0.01 / rad)) || 0.2, n = Math.max(2, Math.ceil(Math.abs(sweep) / step)), out = [];
    let px = a.x, py = a.y;
    for (let k = 1; k <= n; k++) { const t = a0 + sweep * k / n, x = k === n ? mv.x : cx + rad * Math.cos(t), y = k === n ? mv.y : cy + rad * Math.sin(t); out.push([px, py, x, y]); px = x; py = y; }
    return out;
  }
  // 선분 (x0,y0)-(x1,y1) 에서 rr 안에 중심이 들어오는 칸을 z 까지 내림
  function capsule(m, x0, y0, x1, y1, rr, z) {
    const c = m.c, ia = Math.max(0, Math.floor((Math.min(x0, x1) - rr - m.x0) / c)), ib = Math.min(m.nx - 1, Math.floor((Math.max(x0, x1) + rr - m.x0) / c));
    const ja = Math.max(0, Math.floor((Math.min(y0, y1) - rr - m.y0) / c)), jb = Math.min(m.ny - 1, Math.floor((Math.max(y0, y1) + rr - m.y0) / c));
    const dx = x1 - x0, dy = y1 - y0, L2 = dx * dx + dy * dy, r2 = rr * rr;
    for (let j = ja; j <= jb; j++) {
      const py = m.y0 + (j + 0.5) * c;
      for (let i = ia; i <= ib; i++) {
        const px = m.x0 + (i + 0.5) * c;
        let t = L2 > 1e-12 ? ((px - x0) * dx + (py - y0) * dy) / L2 : 0; t = t < 0 ? 0 : t > 1 ? 1 : t;
        const ex = px - (x0 + dx * t), ey = py - (y0 + dy * t);
        if (ex * ex + ey * ey <= r2) { const k = j * m.nx + i; if (z < m.h[k]) m.h[k] = z; }
      }
    }
  }
  // 절삭 이동을 높이표에 기록 (평 공구 반경 R). start = 경로 시작 위치 {x, y, z}
  function cut(m, moves, R, start) {
    if (!m || !m.ok) return;
    const rr = R - DIAG * m.c - 0.1;
    let a = { x: start.x, y: start.y, z: start.z };
    moves.forEach(mv => {
      if (mv.g !== 0 && rr > 0) {
        const z = Math.max(a.z, mv.z);
        if (z < 0) {
          if (mv.g === 1) capsule(m, a.x, a.y, mv.x, mv.y, rr, z);
          else chords(a, mv).forEach(s => capsule(m, s[0], s[1], s[2], s[3], rr - 0.01, z));
        }
      }
      a = mv;
    });
  }
  // 선분 주변의 '막힌 칸' 누적표 → 정사각형 안에 막힌 칸이 있는지 O(1) 로 확인
  function freeRuns(m, x0, y0, x1, y1, z, s) {
    const c = m.c, L = Math.hypot(x1 - x0, y1 - y0);
    const ia = Math.floor((Math.min(x0, x1) - s - m.x0) / c), ib = Math.floor((Math.max(x0, x1) + s - m.x0) / c);
    const ja = Math.floor((Math.min(y0, y1) - s - m.y0) / c), jb = Math.floor((Math.max(y0, y1) + s - m.y0) / c);
    const w = ib - ia + 1, hgt = jb - ja + 1;
    if (w * hgt > 6e6) return [];
    const S = new Int32Array((w + 1) * (hgt + 1));
    for (let j = 0; j < hgt; j++) {
      const gj = ja + j; let row = 0;
      for (let i = 0; i < w; i++) {
        const gi = ia + i;
        const blocked = gi < 0 || gj < 0 || gi >= m.nx || gj >= m.ny || m.h[gj * m.nx + gi] > z + 1e-6;
        row += blocked ? 1 : 0;
        S[(j + 1) * (w + 1) + i + 1] = S[j * (w + 1) + i + 1] + row;
      }
    }
    const blockedIn = (px, py) => {
      const a = Math.floor((px - s - m.x0) / c) - ia, b = Math.floor((px + s - m.x0) / c) - ia, d = Math.floor((py - s - m.y0) / c) - ja, e = Math.floor((py + s - m.y0) / c) - ja;
      return S[(e + 1) * (w + 1) + b + 1] - S[d * (w + 1) + b + 1] - S[(e + 1) * (w + 1) + a] + S[d * (w + 1) + a];
    };
    const n = Math.max(1, Math.ceil(L / (c / 2))), runs = [];
    let st = -1;
    for (let k = 0; k <= n; k++) {
      const t = k / n, free = blockedIn(x0 + (x1 - x0) * t, y0 + (y1 - y0) * t) === 0;
      if (free && st < 0) st = k; if (!free && st >= 0) { runs.push([st / n * L, (k - 1) / n * L]); st = -1; }
    }
    if (st >= 0) runs.push([st / n * L, L]);
    return runs;
  }
  /* 이송 올리기: moves 를 그대로 두고, 허공인 수평 직선 구간만 나눠서 빠른 이송(fa)을 준 새 목록을 돌려준다.
   * opt: { pct(이송 %, 기본 300), maxFeed(장비 최대 절삭 이송), guard, minLen }  → { moves, len(빠른 구간 합계 mm), saved(줄어든 시간 초) } */
  function boost(m, moves, R, start, opt) {
    const out = { moves, len: 0, saved: 0 };
    if (!m || !m.ok || !(R > 0)) return out;
    const pct = Math.max(100, Math.min(1000, opt && opt.pct > 0 ? opt.pct : 300)), maxF = opt && opt.maxFeed > 0 ? opt.maxFeed : Infinity;
    const guard = opt && opt.guard >= 0 ? opt.guard : Math.min(5, Math.max(1, R / 2)), minLen = opt && opt.minLen > 0 ? opt.minLen : 5;
    const s = R + DIAG * m.c + 0.5, res = [];
    let a = { x: start.x, y: start.y, z: start.z };
    moves.forEach(mv => {
      const flat = mv.g === 1 && Math.abs(mv.z - a.z) < 1e-9 && mv.z < 0, L = flat ? Math.hypot(mv.x - a.x, mv.y - a.y) : 0; // 소재 윗면(Z0) 아래의 수평 직선만 (윗면 위는 판정 대상이 아님)
      const fa = flat ? Math.min(maxF, Math.round(mv.f * pct / 100)) : 0;
      if (!flat || L < minLen || !(fa > mv.f)) { res.push(mv); a = mv; return; }
      const runs = freeRuns(m, a.x, a.y, mv.x, mv.y, mv.z, s).map(r => [r[0] + guard, r[1] - guard]).filter(r => r[1] - r[0] >= minLen);
      if (!runs.length) { res.push(mv); a = mv; return; }
      const ux = (mv.x - a.x) / L, uy = (mv.y - a.y) / L, at = d => ({ x: r3(a.x + ux * d), y: r3(a.y + uy * d) });
      let pos = 0;
      runs.forEach(r => {
        if (r[0] > pos + 1e-6) { const p = at(r[0]); res.push({ g: 1, x: p.x, y: p.y, z: mv.z, f: mv.f }); }
        const last = r[1] >= L - 1e-6, q = last ? { x: mv.x, y: mv.y } : at(r[1]);
        res.push({ g: 1, x: q.x, y: q.y, z: mv.z, f: fa, air: true });
        out.len += r[1] - Math.max(r[0], pos); out.saved += (r[1] - r[0]) * 60 * (1 / mv.f - 1 / fa); pos = r[1];
      });
      if (pos < L - 1e-6) res.push(mv);
      a = mv;
    });
    out.moves = res; out.len = r3(out.len); out.saved = Math.round(out.saved * 10) / 10;
    return out;
  }
  P.AIR = { model, cut, boost, _freeRuns: freeRuns };
})(typeof globalThis !== 'undefined' ? globalThis : this);
