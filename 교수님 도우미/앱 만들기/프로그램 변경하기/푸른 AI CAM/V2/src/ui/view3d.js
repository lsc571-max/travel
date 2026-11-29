/* =====================================================================
 * 푸른 AI CAM - [3D 화면·가공 시뮬레이션] ui/view3d.js
 * 역할: three.js(MIT, 파일 안에 포함)로 소재·가공면·공구·경로를 3D 로 표시하고,
 *       독립 NC 검증기가 해석한 실제 이동을 시간축으로 재생하며 소재를 깎는다 (sim/stock-sim.js).
 *   - 마우스: 왼쪽 드래그 회전 / 오른쪽·Shift 드래그 이동 / 휠 확대
 *   - 터치: 한 손가락 회전 / 두 손가락 확대·이동
 *   - 좌표계: CAM 좌표(X 오른쪽, Y 안쪽, Z 위)를 three(Y 위)로 변환해 표시
 * 의존: window.THREE, PCAM(SIM), 상태 제공 함수
 * ===================================================================== */
(function () {
  'use strict';
  const C = window.PCAM;
  window.PCAM_UI = window.PCAM_UI || {};

  const TAG_COLORS = { 0: [0.82, 0.85, 0.89], 1: [0.10, 0.66, 0.50], 2: [0.20, 0.45, 0.93], 3: [0.753, 0.31, 0.816], 4: [0.95, 0.56, 0.10], 5: [0.62, 0.72, 0.80], 6: [0.90, 0.30, 0.55] };
  const THRU = [0.13, 0.15, 0.18];
  // [V2] 3D 범례가 실제 면 색과 같은 값을 쓰게 (예전엔 범례는 CSS 색, 면은 이 값이라 어두운 화면에서 어긋남)
  const rgbOf = c => 'rgb(' + c.map(v => Math.round(v * 255)).join(',') + ')';
  window.PCAM_UI.tagRGB = k => rgbOf(k === 'thru' ? THRU : TAG_COLORS[k] || TAG_COLORS[0]);

  window.PCAM_UI.createView3D = function (host, hooks) {
    const THREE = window.THREE;
    const api = { ok: false };
    const disposeTree = g => g.traverse(o => { if (o.geometry) o.geometry.dispose(); if (o.material) o.material.dispose(); }); // 3D 묶음 정리 (3곳 공용)
    if (!THREE) { host.innerHTML = '<div class="v3-msg">3D 라이브러리를 불러오지 못했습니다.</div>'; return api; }
    let renderer;
    try { renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true }); }
    catch (e) { host.innerHTML = '<div class="v3-msg">이 브라우저(또는 PC)에서 3D(WebGL)를 쓸 수 없습니다. 2D 화면은 그대로 사용할 수 있습니다.</div>'; return api; }
    api.ok = true;
    renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
    renderer.outputEncoding = THREE.sRGBEncoding;
    renderer.localClippingEnabled = true; // 단면 보기
    host.appendChild(renderer.domElement);
    renderer.domElement.className = 'v3-canvas';
    renderer.domElement.setAttribute('aria-label', '3D 가공 시뮬레이션 화면');
    renderer.domElement.tabIndex = 0;

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(35, 1, 0.5, 20000);
    scene.add(new THREE.HemisphereLight(0xffffff, 0x8a93a0, 0.85));
    const sun = new THREE.DirectionalLight(0xffffff, 0.75); sun.position.set(-0.6, 1.2, 0.8); scene.add(sun);
    const fill = new THREE.DirectionalLight(0xbfd4ff, 0.25); fill.position.set(0.8, 0.4, -0.6); scene.add(fill);

    // CAM(x, y, z) → three(x, z, -y)
    const V = (x, y, z) => new THREE.Vector3(x, z, -y);
    let stockGroup = null, mesh = null, geo = null, sim = null, toolGroup = null, pathGroup = null, gridHelper = null, axes = null;
    let motions = [], tl = [], tools = new Map(), total = 0, simT = 0, cutIndex = 0, playing = false, speed = 10, lastFrame = 0;
    let baseSnap = null; // [V1] 시작 상태 (보정 가공: 원래 치수로 이미 깎인 소재). 없으면 생소재
    let target = new THREE.Vector3(), sph = { r: 300, th: -0.9, ph: 0.95 }, theme = 'light';
    let snaps = new Map(), zTop = 50, zClip = Infinity, clipMats = [];
    // 단면: 앞에서(CAM Y ≥ ys 쪽만 남김) · 옆에서(CAM X ≥ xs 쪽만 남김) · 모서리(앞·왼쪽 1/4 만 잘라냄)
    const section = new THREE.Plane(new THREE.Vector3(0, 0, -1), 0), sectionX = new THREE.Plane(new THREE.Vector3(1, 0, 0), 0);
    let sectionOn = false, sectionMode = 'y';
    function applySection() {
      const planes = !sectionOn ? [] : sectionMode === 'x' ? [sectionX] : sectionMode === 'q' ? [section, sectionX] : [section];
      const sig = sectionOn ? sectionMode : 'off'; // [V2] 단면 방식이 바뀐 재질만 셰이더를 다시 만듦 (평면 위치만 바뀌면 필요 없음)
      clipMats.forEach(m => { m.clippingPlanes = planes; m.clipIntersection = sectionOn && sectionMode === 'q'; if (m.userData.secSig !== sig) { m.userData.secSig = sig; m.needsUpdate = true; } }); render();
    }

    /* ---------- 카메라 (궤도) ---------- */
    function applyCam() {
      const { r, th, ph } = sph;
      camera.position.set(target.x + r * Math.sin(ph) * Math.sin(th), target.y + r * Math.cos(ph), target.z + r * Math.sin(ph) * Math.cos(th));
      camera.lookAt(target);
      render();
    }
    api.view = function (kind) {
      if (!sim) return;
      const cx = sim.x0 + sim.sx / 2, cy = sim.y0 + sim.sy / 2;
      target = V(cx, cy, sim.bottom / 2);
      // 소재 + 공구가 다니는 높이(초기점)까지 화면에 들어오게
      const top = Math.max(0, Math.min(zTop, 200));
      target = V(cx, cy, (sim.bottom + top) / 2);
      const size = Math.max(sim.sx, sim.sy, top - sim.bottom);
      sph.r = size * 2.0;
      if (kind === 'top') { sph.th = 0; sph.ph = 0.0001; }
      else if (kind === 'front') { sph.th = 0; sph.ph = Math.PI / 2 - 0.02; }
      else if (kind === 'side') { sph.th = Math.PI / 2; sph.ph = Math.PI / 2 - 0.02; }
      else { sph.th = -0.75; sph.ph = 0.95; }
      applyCam();
    };
    // 마우스·터치 궤도 조작
    (function controls() {
      const el = renderer.domElement, ptr = new Map();
      let mode = null, last = null, pinch = null;
      el.addEventListener('contextmenu', e => e.preventDefault());
      el.addEventListener('pointerdown', e => {
        el.setPointerCapture(e.pointerId); ptr.set(e.pointerId, { x: e.clientX, y: e.clientY });
        if (ptr.size === 2) { const [a, b] = [...ptr.values()]; pinch = { d: Math.hypot(a.x - b.x, a.y - b.y), mx: (a.x + b.x) / 2, my: (a.y + b.y) / 2 }; mode = 'pinch'; return; }
        mode = (e.button === 2 || e.shiftKey) ? 'pan' : 'rot'; last = { x: e.clientX, y: e.clientY };
      });
      el.addEventListener('pointermove', e => {
        hover(e);
        if (!ptr.has(e.pointerId)) return;
        ptr.set(e.pointerId, { x: e.clientX, y: e.clientY });
        if (mode === 'pinch' && ptr.size === 2) {
          const [a, b] = [...ptr.values()], d = Math.hypot(a.x - b.x, a.y - b.y), mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
          if (pinch.d > 0) sph.r = Math.max(5, Math.min(20000, sph.r * pinch.d / d));
          pan(mx - pinch.mx, my - pinch.my); pinch = { d, mx, my }; applyCam(); return;
        }
        if (!last) return;
        const dx = e.clientX - last.x, dy = e.clientY - last.y; last = { x: e.clientX, y: e.clientY };
        if (mode === 'rot') { sph.th -= dx * 0.008; sph.ph = Math.max(0.0001, Math.min(Math.PI - 0.0001, sph.ph - dy * 0.008)); applyCam(); }
        else if (mode === 'pan') { pan(dx, dy); applyCam(); }
      });
      const up = e => { ptr.delete(e.pointerId); if (ptr.size < 2) pinch = null; if (!ptr.size) { mode = null; last = null; } };
      el.addEventListener('pointerup', up); el.addEventListener('pointercancel', up);
      el.addEventListener('wheel', e => { e.preventDefault(); sph.r = Math.max(5, Math.min(20000, sph.r * (e.deltaY > 0 ? 1.12 : 1 / 1.12))); applyCam(); }, { passive: false });
      function pan(dx, dy) {
        const k = sph.r * 0.0016, right = new THREE.Vector3(), upv = new THREE.Vector3();
        camera.matrix.extractBasis(right, upv, new THREE.Vector3());
        target.addScaledVector(right, -dx * k).addScaledVector(upv, dy * k);
      }
    })();

    /* ---------- 마우스 위치의 X·Y·Z ---------- */
    const ray = new THREE.Raycaster(); let hoverT = 0;
    function hover(e) {
      if (!mesh || !hooks.onHover) return;
      const now = performance.now(); if (now - hoverT < 60) return; hoverT = now;
      const r = renderer.domElement.getBoundingClientRect();
      ray.setFromCamera({ x: ((e.clientX - r.left) / r.width) * 2 - 1, y: -((e.clientY - r.top) / r.height) * 2 + 1 }, camera);
      const hit = ray.intersectObject(mesh, false)[0];
      hooks.onHover(hit ? { x: hit.point.x, y: -hit.point.z, z: hit.point.y } : null);
    }

    /* ---------- 소재 메시 (높이맵 + 옆면 + 바닥) ---------- */
    function buildStock() {
      if (stockGroup) { scene.remove(stockGroup); disposeTree(stockGroup); }
      stockGroup = new THREE.Group();
      const { nx, ny } = sim;
      geo = new THREE.BufferGeometry();
      const pos = new Float32Array(nx * ny * 3), col = new Float32Array(nx * ny * 3), nor = new Float32Array(nx * ny * 3);
      geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
      geo.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
      const idx = new Uint32Array((nx - 1) * (ny - 1) * 6); let q = 0;
      for (let j = 0; j < ny - 1; j++) for (let i = 0; i < nx - 1; i++) {
        const a = j * nx + i, b = a + 1, c = a + nx, d = c + 1;
        idx[q++] = a; idx[q++] = c; idx[q++] = b; idx[q++] = b; idx[q++] = c; idx[q++] = d;
      }
      geo.setIndex(new THREE.BufferAttribute(idx, 1));
      updateRegion(0, nx - 1, 0, ny - 1);
      mesh = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ vertexColors: true, metalness: 0.08, roughness: 0.62, side: THREE.DoubleSide }));
      clipMats = [mesh.material];
      stockGroup.add(mesh);
      // 옆면·바닥 (높이맵 가장자리 아래 얇은 벽)
      const sideMat = new THREE.MeshStandardMaterial({ color: 0xaab3bd, metalness: 0.08, roughness: 0.7 });
      const walls = edgeWalls(sideMat); stockGroup.add(walls); clipMats.push(sideMat);
      // 소재 외곽선 (입체감)
      const edges = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(sim.sx, -sim.bottom, sim.sy)), new THREE.LineBasicMaterial({ color: theme === 'dark' ? 0x8fa3b8 : 0x55687c, transparent: true, opacity: 0.8 }));
      edges.position.copy(V(sim.x0 + sim.sx / 2, sim.y0 + sim.sy / 2, sim.bottom / 2)); stockGroup.add(edges); clipMats.push(edges.material);
      scene.add(stockGroup);
    }
    function edgeWalls(mat) {
      const g = new THREE.Group(), sx = sim.sx, sy = sim.sy, h = -sim.bottom, cx = sim.x0 + sx / 2, cy = sim.y0 + sy / 2;
      const add = (w, d, x, y) => { const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat); m.position.copy(V(x, y, -h / 2 - 0.01)); g.add(m); };
      // 높이맵 가장자리 아래 얇은 벽 4장 + 바닥
      add(sx, 0.02, cx, sim.y0); add(sx, 0.02, cx, sim.y0 + sy); add(0.02, sy, sim.x0, cy); add(0.02, sy, sim.x0 + sx, cy);
      const bot = new THREE.Mesh(new THREE.BoxGeometry(sx, 0.02, sy), mat); bot.position.copy(V(cx, cy, -h - 0.02)); g.add(bot);
      return g;
    }
    // 격자 일부(더러워진 영역)의 위치·색·법선 갱신
    function updateRegion(i0, i1, j0, j1) {
      const { nx, ny, h, tag, dx, x0, y0, bottom } = sim;
      const pos = geo.attributes.position.array, col = geo.attributes.color.array, nor = geo.attributes.normal.array;
      const a0 = Math.max(0, i0 - 1), a1 = Math.min(nx - 1, i1 + 1), b0 = Math.max(0, j0 - 1), b1 = Math.min(ny - 1, j1 + 1);
      for (let j = b0; j <= b1; j++) for (let i = a0; i <= a1; i++) {
        const k = j * nx + i, z = h[k], p = k * 3;
        pos[p] = x0 + i * dx; pos[p + 1] = z; pos[p + 2] = -(y0 + j * dx);
        const c = z <= bottom ? THRU : TAG_COLORS[tag[k]] || TAG_COLORS[0];
        const shade = z < -1e-3 ? 1 - 0.5 * Math.min(1, -z / Math.max(1, -bottom)) : 1; // 깊을수록 어둡게
        col[p] = c[0] * shade; col[p + 1] = c[1] * shade; col[p + 2] = c[2] * shade;
        const hl = h[j * nx + Math.max(0, i - 1)], hr = h[j * nx + Math.min(nx - 1, i + 1)];
        const hd = h[Math.max(0, j - 1) * nx + i], hu = h[Math.min(ny - 1, j + 1) * nx + i];
        let gx = (hl - hr), gy = 2 * dx, gz = -(hd - hu); const L = Math.hypot(gx, gy, gz) || 1;
        nor[p] = gx / L; nor[p + 1] = gy / L; nor[p + 2] = gz / L;
      }
      geo.attributes.position.needsUpdate = true; geo.attributes.color.needsUpdate = true; geo.attributes.normal.needsUpdate = true;
      geo.computeBoundingSphere();
    }
    function flushDirty() { if (sim && sim.dirty) { const d = sim.dirty; sim.dirty = null; updateRegion(d.i0, d.i1, d.j0, d.j1); } }

    /* ---------- 공구·경로 ---------- */
    // [V0.9] 공구 모양과 색: 날 부분은 종류별 색(눈에 띄게), 자루는 밝은 강철색, 홀더는 어두운 색
    const TOOL3D = Object.assign({ center: 0x0a9884, drill: 0x2463eb, tap: 0x7446ea, endmill: 0xee5d00, facemill: 0xffc60a, chamfer: 0xd6246e, reamer: 0x5c9c0a, boring: 0xc2410c, insert: 0x262c35, shank: 0xdfe5ec, holder: 0x323a45 }, (hooks && hooks.toolColors) || {});
    api.setToolColors = o => { Object.assign(TOOL3D, o || {}); if (toolGroup) { const no = toolGroup.userData.no; buildTool(tools.get(no) || null); if (toolGroup) toolGroup.userData.no = no; render(); } };
    // [V0.11] 공구 회전: 재생 중에만 주축 방향(M03, 위에서 볼 때 시계 방향)으로 돈다. 보기용 속도(초당 약 1.5바퀴) — 실제 회전수 그대로면 화면에서 멈춘 것처럼 보임
    //   · 주축 상태를 따라감: M03 뒤에만 돌고(M05·공구 교환 중에는 멈춤), 회전수가 높을수록 빠르게, 속도는 부드럽게 오르내림
    //   · 탭이 구멍에서 올라올 때는 반대 방향, 빠르게 돌 때는 날 둘레에 옅은 잔상
    let spinOn = !(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches), spinAng = 0, spinW = 0, spindle = null, blurMat = null;
    const spinTarget = () => { // 보기용 각속도(바퀴/초, 부호 = 방향: − 는 위에서 볼 때 시계 방향)
      const at = toolAt(simT); if (!at) return 0;
      const st = spindle ? spindle[at.i] : { rpm: 3000, dir: 1 }; if (!st || !st.dir || !(st.rpm > 0)) return 0;
      const tl0 = tools.get(at.m.t), m = at.m;
      const rev = tl0 && tl0.type === 'tap' && m.z1 > m.z0 + 1e-6 && Math.abs(m.x1 - m.x0) < 1e-6 && Math.abs(m.y1 - m.y0) < 1e-6 && m.z0 < 1; // 탭 빼기
      return -(st.dir * (rev ? -1 : 1)) * (0.8 + 2.7 * Math.min(1, st.rpm / 6000));
    };
    api.setSpin = v => { spinOn = !!v; if (!spinOn) { spinW = 0; if (blurMat) blurMat.opacity = 0; render(); } };
    api.spin = () => spinOn;
    api.spinAngle = () => spinAng;
    api.spinSpeed = () => spinW; // 지금 보기용 각속도 (바퀴/초, 시험용)
    api.setSpindle = a => { spindle = Array.isArray(a) ? a : null; };
    function buildTool(t) {
      if (toolGroup) { scene.remove(toolGroup); disposeTree(toolGroup); toolGroup = null; }
      if (!t) return;
      toolGroup = new THREE.Group(); toolGroup.rotation.y = spinAng;
      const R = t.dia / 2, L = Math.max(4 * R, Math.min(t.flute || 20, 60));
      const mat = (c, metal, rough) => new THREE.MeshStandardMaterial({ color: c, metalness: metal === undefined ? 0.55 : metal, roughness: rough === undefined ? 0.35 : rough });
      const cut = mat(TOOL3D[t.type] || TOOL3D.endmill, 0.25, 0.45); cut.emissive = new THREE.Color(TOOL3D[t.type] || TOOL3D.endmill); cut.emissiveIntensity = 0.18; // 환경맵이 없어 금속성이 높으면 검게 보임 → 낮은 금속성 + 약한 자체 발광
      const shank = mat(TOOL3D.shank, 0.45, 0.5), dark = mat(0x1f2630, 0.3, 0.6);
      const add = (geo, m, y, fn) => { const o = new THREE.Mesh(geo, m); o.position.y = y; if (fn) fn(o); toolGroup.add(o); return o; };
      const cyl = (r0, r1, h, seg) => new THREE.CylinderGeometry(r0, r1, h, seg || 32);
      // 날 홈(플루트) 느낌: 날 부분 둘레에 어두운 세로 띠
      const flutes = (n, r, y0, h) => { for (let i = 0; i < n; i++) { const a = i / n * Math.PI * 2; add(new THREE.BoxGeometry(Math.max(0.25, r * 0.28), h, Math.max(0.2, r * 0.12)), dark, y0 + h / 2, o => { o.position.x = Math.cos(a) * r * 0.97; o.position.z = Math.sin(a) * r * 0.97; o.rotation.y = -a + Math.PI / 2; }); } };
      let top = L; // 자루가 시작되는 높이
      if (t.type === 'facemill') {
        // 페이스 커터: 넓은 몸통(위로 갈수록 좁아짐) + 둘레의 인서트(날) + 가운데 아버
        const bh = Math.max(10, Math.min(R * 0.8, 32)), n = Math.max(4, Math.min(10, Math.round(R / 5)));
        add(cyl(R * 0.96, R * 0.96, bh * 0.55, 48), cut, bh * 0.275 + 0.6);
        add(cyl(R * 0.62, R * 0.96, bh * 0.45, 48), cut, bh * 0.55 + bh * 0.225 + 0.6);
        const ins = mat(TOOL3D.insert, 0.2, 0.45), iw = Math.max(2.2, R * 0.2), ih = Math.max(2.4, bh * 0.4);
        for (let i = 0; i < n; i++) { const a = i / n * Math.PI * 2; add(new THREE.BoxGeometry(iw, ih, Math.max(1, iw * 0.38)), ins, ih / 2, o => { o.position.x = Math.cos(a) * (R - iw * 0.2); o.position.z = Math.sin(a) * (R - iw * 0.2); o.rotation.y = -a + Math.PI / 2 + 0.35; }); add(new THREE.BoxGeometry(iw * 1.1, bh * 0.5, iw * 0.9), dark, bh * 0.3 + 0.6, o => { o.position.x = Math.cos(a + 0.22) * R * 0.9; o.position.z = Math.sin(a + 0.22) * R * 0.9; o.rotation.y = -a + Math.PI / 2; }); }
        add(cyl(R * 0.34, R * 0.34, 16, 32), shank, bh + 8.6); top = bh + 16;
      } else if (t.type === 'chamfer') {
        const tipR = Math.max(0.05, (t.tip || 0) / 2), coneH = (R - tipR) / Math.tan((t.angle || 90) / 2 * Math.PI / 180);
        add(cyl(R, tipR, coneH, 32), cut, coneH / 2); add(cyl(R * 0.6, R * 0.6, L, 24), shank, coneH + L / 2); top = coneH + L;
      } else if (t.type === 'drill' || t.type === 'center') {
        const tipL = R / Math.tan((t.angle || 118) / 2 * Math.PI / 180), fl = Math.min(L, Math.max(3 * R, (t.flute || L) * 0.8));
        add(new THREE.ConeGeometry(R, tipL, 32), cut, tipL / 2, o => { o.rotation.x = Math.PI; });
        add(cyl(R, R, fl, 32), cut, tipL + fl / 2); flutes(2, R, tipL, fl);
        if (L > fl) add(cyl(R * 0.96, R * 0.96, L - fl, 24), shank, tipL + fl + (L - fl) / 2);
        top = tipL + L;
      } else if (t.type === 'tap') {
        // 탭: 나사산 느낌의 고리 + 세로 홈
        const fl = Math.min(L, Math.max(2 * R, 5 * (t.pitch || 1) + R)), p = Math.max(0.6, Math.min(R * 0.5, (t.pitch || 1) * 1.4));
        add(cyl(R * 0.82, R * 0.6, R * 0.8, 24), cut, R * 0.4);
        for (let y = R * 0.8; y < R * 0.8 + fl - p * 0.5; y += p) add(cyl(R, R * 0.8, p * 0.5, 24), cut, y + p * 0.25), add(cyl(R * 0.8, R, p * 0.5, 24), cut, y + p * 0.75);
        flutes(3, R, R * 0.4, fl);
        add(cyl(R * 0.72, R * 0.72, Math.max(2, L - fl), 24), shank, R * 0.8 + fl + Math.max(2, L - fl) / 2); top = R * 0.8 + fl + Math.max(2, L - fl);
      } else if (t.type === 'boring') {
        // 보링 바: 가는 바 + 한쪽으로 튀어나온 날
        add(cyl(R * 0.62, R * 0.62, L, 24), shank, L / 2 + 1); add(new THREE.BoxGeometry(R * 0.9, Math.max(1.6, R * 0.35), Math.max(1.2, R * 0.3)), cut, Math.max(0.8, R * 0.18), o => { o.position.x = R * 0.55; }); top = L + 1;
      } else if (t.type === 'reamer') {
        const lead = Math.max(0.3, t.lead || 1), fl = Math.min(L, Math.max(3 * R, (t.flute || L) * 0.7));
        add(cyl(R, R * 0.86, lead, 32), cut, lead / 2); add(cyl(R, R, fl, 32), cut, lead + fl / 2); flutes(6, R, lead, fl);
        if (L > fl) add(cyl(R * 0.8, R * 0.8, L - fl, 24), shank, lead + fl + (L - fl) / 2); top = lead + L;
      } else {
        // 평 엔드밀: 날 부분(색) + 날 홈 + 자루
        const fl = Math.min(L, Math.max(2 * R, (t.flute || L) * 0.85)), n = Math.max(2, Math.min(6, t.z || 3));
        add(cyl(R, R, fl, 36), cut, fl / 2); flutes(n, R, 0.2, fl - 0.2);
        if (L > fl) add(cyl(R * 0.96, R * 0.96, L - fl, 24), shank, fl + (L - fl) / 2); top = L;
      }
      // 홀더: 공구 굵기에 맞추되 너무 커지지 않게 (페이스 커터는 아버 굵기 기준)
      const fm = t.type === 'facemill', hb = fm ? R * 0.34 : R, hr = fm ? Math.max(6, R * 0.42) : Math.min(22, Math.max(hb * 1.6, 6)), hr2 = fm ? Math.max(8, R * 0.6) : Math.min(30, Math.max(hb * 2.4, 10)); // 페이스 커터는 홀더를 몸통보다 가늘게 (위에서 봐도 노란 몸통이 보이도록)
      add(cyl(hr2, hr, 18, 32), mat(TOOL3D.holder, 0.6, 0.4), top + 9, null);
      add(cyl(hr2 * 1.12, hr2 * 1.12, 3, 32), mat(TOOL3D.holder, 0.6, 0.4), top + 19.5, null);
      // [V0.11] 홀더 플랜지의 드라이브 키 홈 두 개 — 홀더가 도는 것이 보이게
      for (let k = 0; k < 2; k++) add(new THREE.BoxGeometry(hr2 * 0.3, 3.15, hr2 * 0.32), mat(0x8793a1, 0.55, 0.45), top + 19.5, o => { o.position.x = (k ? -1 : 1) * hr2 * 1.0; });
      // 빠르게 돌 때 날 둘레의 옅은 잔상 (재생 중에만 보임)
      blurMat = new THREE.MeshBasicMaterial({ color: TOOL3D[t.type] || TOOL3D.endmill, transparent: true, opacity: 0, depthWrite: false });
      const bl = fm ? Math.max(6, Math.min(R * 0.4, 14)) : Math.min(L, Math.max(2 * R, (t.flute || L)));
      add(cyl(R * 1.03, R * 1.03, bl, 40), blurMat, bl / 2 + (fm ? 0 : 0), null);
      scene.add(toolGroup);
    }
    function buildPaths() {
      if (pathGroup) { scene.remove(pathGroup); disposeTree(pathGroup); }
      pathGroup = new THREE.Group();
      const rap = [], feed = [];
      motions.forEach(m => {
        const arr = m.k === 'rapid' ? rap : feed;
        if (m.k === 'arc') {
          let prev = C.SIM.motionPoint(m, 0);
          const n = 24;
          for (let s = 1; s <= n; s++) { const p = C.SIM.motionPoint(m, s / n); arr.push(prev.x, prev.z + 0.02, -prev.y, p.x, p.z + 0.02, -p.y); prev = p; }
        } else { const za = Math.min(m.z0, zClip), zb = Math.min(m.z1, zClip); if (m.k === 'rapid' && za === zb && m.x0 === m.x1 && m.y0 === m.y1) return; arr.push(m.x0, za + 0.02, -m.y0, m.x1, zb + 0.02, -m.y1); }
      });
      const mk = (arr, color, op) => { const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(arr, 3)); const l = new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color, transparent: true, opacity: op })); pathGroup.add(l); return l; };
      mk(rap, 0xf2994a, 0.35).name = 'rapid'; mk(feed, 0x12b76a, 0.85).name = 'feed';
      pathGroup.visible = api.showPaths !== false;
      scene.add(pathGroup);
    }
    function buildClamps(clamps) {
      clamps.forEach(c => {
        const x0 = Math.min(c.x, c.x + c.w), y0 = Math.min(c.y, c.y + c.h), w = Math.abs(c.w), d = Math.abs(c.h), hh = Math.max(1, c.height);
        const m = new THREE.Mesh(new THREE.BoxGeometry(w, hh, d), new THREE.MeshStandardMaterial({ color: 0xf08c00, transparent: true, opacity: 0.55, roughness: 0.6 }));
        clipMats.push(m.material);
        m.position.copy(V(x0 + w / 2, y0 + d / 2, hh / 2)); stockGroup.add(m);
      });
    }
    function decor() {
      if (gridHelper) scene.remove(gridHelper); if (axes) scene.remove(axes);
      const size = Math.max(sim.sx, sim.sy) * 1.8;
      gridHelper = new THREE.GridHelper(size, 24, theme === 'dark' ? 0x3a4654 : 0xc9d2dc, theme === 'dark' ? 0x26303a : 0xe3e8ee);
      gridHelper.position.copy(V(sim.x0 + sim.sx / 2, sim.y0 + sim.sy / 2, sim.bottom - 0.05)); scene.add(gridHelper);
      axes = new THREE.Group();
      const L = Math.max(15, Math.min(sim.sx, sim.sy) * 0.25);
      [[1, 0, 0, 0xe5484d], [0, 1, 0, 0x30a46c], [0, 0, 1, 0x3e63dd]].forEach(([x, y, z, c]) => {
        const g = new THREE.BufferGeometry().setFromPoints([V(0, 0, 0.05), V(x * L, y * L, z * L + 0.05)]);
        axes.add(new THREE.Line(g, new THREE.LineBasicMaterial({ color: c })));
      });
      scene.add(axes);
    }

    /* ---------- 재생 ---------- */
    function toolAt(t) {
      let i = 0; while (i < tl.length - 1 && tl[i].t1 < t) i++;
      const m = motions[i]; if (!m) return null;
      const seg = tl[i], u = seg.sec > 0 ? Math.min(1, Math.max(0, (t - seg.t0) / seg.sec)) : 1;
      return { i, u, m, p: C.SIM.motionPoint(m, u) };
    }
    // 시간 t 까지 소재를 깎음. 뒤로 가면 저장해 둔 중간 상태(공구 교환·일정 간격)에서 다시 시작
    function advanceTo(t) {
      if (t < simT - 1e-9) {
        let best = 0; snaps.forEach((v, b) => { if (b > best && tl[b].t0 <= t) best = b; });
        if (best > 0) { const sn = snaps.get(best); sim.h.set(sn.h); sim.tag.set(sn.tag); sim.dirty = { i0: 0, i1: sim.nx - 1, j0: 0, j1: sim.ny - 1 }; cutIndex = best; }
        else { if (baseSnap) { sim.h.set(baseSnap.h); sim.tag.set(baseSnap.tag); sim.dirty = { i0: 0, i1: sim.nx - 1, j0: 0, j1: sim.ny - 1 }; } else C.SIM.resetSim(sim); cutIndex = 0; }
        simT = 0;
      }
      while (cutIndex < motions.length && tl[cutIndex].t1 <= t) {
        const m = motions[cutIndex]; C.SIM.cutMotion(sim, m, tools.get(m.t)); cutIndex++;
        if (cutIndex < motions.length && !snaps.has(cutIndex) && (motions[cutIndex].t !== m.t || cutIndex % 1500 === 0)) snaps.set(cutIndex, { h: sim.h.slice(), tag: sim.tag.slice() });
      }
      const cur = motions[cutIndex];
      if (cur && t > tl[cutIndex].t0) { const u = (t - tl[cutIndex].t0) / Math.max(1e-9, tl[cutIndex].sec); C.SIM.cutMotion(sim, cur, tools.get(cur.t), 0, Math.min(1, u)); }
      simT = t;
      flushDirty();
      const at = toolAt(t);
      let curTool = null;
      if (at) {
        curTool = tools.get(at.m.t) || null;
        if (!toolGroup || toolGroup.userData.no !== (curTool && curTool.no)) { buildTool(curTool); if (toolGroup) toolGroup.userData.no = curTool && curTool.no; }
        if (toolGroup) { toolGroup.position.copy(V(at.p.x, at.p.y, at.p.z)); toolGroup.visible = t < total - 1e-9; } // 가공 완료 상태에서는 공구를 숨겨 결과가 잘 보이게
      }
      if (hooks.onProgress) hooks.onProgress({ t, total, at, tool: curTool });
      render();
    }
    // [V0.9] 재생 구간: 고른 공정의 시간 범위만 재생. 사이 구간은 건너뛰되, 건너뛴 공정이 깎은 모양은 반영 (소재는 순서대로 깎여 있어야 하므로)
    let ranges = null;
    api.setRanges = r => { ranges = r && r.length ? r.map(x => [x[0], x[1]]).sort((a, b) => a[0] - b[0]) : null; };
    api.ranges = () => ranges;
    function loop(ts) {
      if (!playing) return;
      const dt = lastFrame ? (ts - lastFrame) / 1000 : 0; lastFrame = ts;
      let t = simT + dt * speed;
      if (ranges) {
        const cur = ranges.find(r => simT >= r[0] - 1e-9 && simT < r[1] - 1e-9) || ranges.find(r => r[0] >= simT - 1e-9);
        if (!cur) { t = simT; playing = false; if (hooks.onState) hooks.onState('end'); }
        else if (simT < cur[0] - 1e-9) t = cur[0]; // 다음 고른 공정의 시작으로 건너뜀
        else if (t >= cur[1]) { const nx = ranges.find(r => r[0] >= cur[1] - 1e-9 && r !== cur); if (nx) t = nx[0] > cur[1] + 1e-9 ? nx[0] : Math.min(t, nx[1]); else { t = cur[1]; playing = false; if (hooks.onState) hooks.onState('end'); } }
      }
      if (t >= total) { t = total; playing = false; if (hooks.onState) hooks.onState('end'); }
      advanceTo(t);
      if (!playing && spinW) { spinW = 0; if (blurMat) blurMat.opacity = 0; render(); } // [V0.11 검토] 끝에서 멈출 때도 회전·잔상 0 (일시정지와 같게)
      if (spinOn && dt > 0 && playing) {
        const d = Math.min(dt, 0.1), tg = playing || t < total ? spinTarget() : 0;
        spinW += (tg - spinW) * Math.min(1, d * 5); if (Math.abs(spinW) < 0.02 && !tg) spinW = 0;
        spinAng = (spinAng + d * spinW * 2 * Math.PI) % (2 * Math.PI);
        if (toolGroup) { toolGroup.rotation.y = spinAng; if (blurMat) blurMat.opacity = Math.min(0.2, Math.abs(spinW) / 3.5 * 0.2); render(); }
      }
      if (playing) requestAnimationFrame(loop);
    }
    api.play = () => { if (!sim || !motions.length) return; if (ranges) { const last = ranges[ranges.length - 1]; if (simT >= last[1] - 1e-9 || !ranges.some(r => r[1] > simT + 1e-9)) api.seek(ranges[0][0]); else if (!ranges.some(r => simT >= r[0] - 1e-9 && simT < r[1])) api.seek((ranges.find(r => r[0] >= simT) || ranges[0])[0]); } else if (simT >= total) api.seek(0); playing = true; lastFrame = 0; if (hooks.onState) hooks.onState('play'); requestAnimationFrame(loop); };
    api.pause = () => { playing = false; spinW = 0; if (blurMat) { blurMat.opacity = 0; render(); } if (hooks.onState) hooks.onState('pause'); };
    api.isPlaying = () => playing;
    api.seek = t => { if (!sim) return; advanceTo(Math.max(0, Math.min(total, t))); };
    api.finish = () => { api.pause(); api.seek(total); };
    api.time = () => simT; // [V0.9] 지금 재생 위치(초) — 고른 공정만 재생하는지 확인용
    api.setSpeed = s => { speed = s; };
    api.stepOp = dir => { // 다음/이전 공구 교환 지점으로
      if (!tl.length) return;
      const at = toolAt(simT), cur = at ? at.m.t : null;
      if (dir > 0) { let i = at ? at.i : 0; while (i < motions.length && motions[i].t === cur) i++; let j = i; while (j < motions.length && motions[j].t === motions[i].t && motions[j].k === 'rapid') j++; if (j >= motions.length || (i < motions.length && motions[j].t !== motions[i].t)) j = i; api.seek(j < motions.length ? tl[j].t0 + 1e-6 : total); } // 다음 공구의 첫 절삭 시작점으로
      else { let i = at ? at.i : 0; while (i > 0 && motions[i - 1].t === cur) i--; let k = Math.max(0, i - 1); const prevT = motions[k] ? motions[k].t : null; while (k > 0 && motions[k - 1].t === prevT) k--; api.seek(i === 0 ? 0 : tl[k].t0); }
    };
    // setSection(null) = 끔, setSection(ys) = 앞에서(예전 방식), setSection({ mode: 'y'|'x'|'q', x, y })
    api.setSection = v => {
      sectionOn = v !== null && v !== undefined;
      if (sectionOn) { const o = typeof v === 'number' ? { mode: 'y', y: v } : v; sectionMode = o.mode || 'y'; if (isFinite(o.y)) section.constant = -o.y; if (isFinite(o.x)) sectionX.constant = -o.x; }
      applySection();
    };
    api.sectionMode = () => (sectionOn ? sectionMode : null);
    api.sectionOn = () => sectionOn;
    api.setShowPaths = v => { api.showPaths = v; if (pathGroup) pathGroup.visible = v; render(); };
    api.setTheme = th => { theme = th; scene.background = new THREE.Color(th === 'dark' ? 0x12171d : 0xf1f4f8); if (sim) decor(); render(); };

    /* ---------- 데이터 적용 ---------- */
    // data: { stock, motions, tools(Map), clamps, machine }
    api.load = function (data, keepCamera) {
      const first = !sim;
      sim = C.SIM.createSim(data.stock, { maxCells: data.maxCells || 160000 });
      baseSnap = null;
      if (data.pre && data.pre.length) { data.pre.forEach(m => { const t = data.tools.get(m.t); if (t) C.SIM.cutMotion(sim, m, t); }); baseSnap = { h: sim.h.slice(), tag: sim.tag.slice() }; } // [V1]
      motions = data.motions || []; tools = data.tools; tl = C.SIM.timeline(motions, data.machine);
      total = tl.length ? tl[tl.length - 1].t1 : 0; simT = 0; cutIndex = 0; playing = false; snaps = new Map();
      zClip = isFinite(data.zClip) ? data.zClip : Infinity; zTop = isFinite(data.zClip) ? data.zClip + 15 : 50;
      buildStock(); buildClamps(data.clamps || []); buildPaths(); decor(); buildTool(null); applySection();
      if (first || !keepCamera) api.view('iso');
      // 기본: 가공 완료 상태로 보여줌
      api.seek(data.startAt === 0 ? 0 : total);
      return { total, timeline: tl };
    };
    api.resize = function () {
      const w = host.clientWidth, h = host.clientHeight;
      if (!w || !h) return;
      renderer.setSize(w, h, false); camera.aspect = w / h; camera.updateProjectionMatrix(); render();
    };
    function render() { renderer.render(scene, camera); }
    api.render = render;
    api.snapshot = () => renderer.domElement.toDataURL('image/png');
    api.setTheme('light');
    if (window.ResizeObserver) new ResizeObserver(() => api.resize()).observe(host);
    return api;
  };
})();
