/* Neptune Slicer PRO — UI (iPhone-first).
   Logika cięcia: slicer.js (NeptuneSlicer).
   Nowy interfejs: zakładki Model / Ustawienia / Eksport, karty profili,
   segmented controls, przełączniki, kontrola preflight, stały pasek akcji.
   Ustawienia zapamiętywane w localStorage. */
(function () {
  'use strict';

  var $ = function (id) { return document.getElementById(id); };

  /* ---------- ustawienia i presety ---------- */
  var DEFAULTS = {
    preset: 'referencja',
    layerHeight: 0.16, walls: 4, topLayers: 4, bottomLayers: 4, brimWidth: 0,
    infill: 20, infillPattern: 'rectilinear',
    nozzle: 246, bed: 80,
    speed: 70, outer: 35, inner: 55, solid: 50,
    supportAngle: 55,
    pressureAdvance: 0.045, scale: 100
  };
  var PRESETS = {
    referencja: { label: 'Referencja', layerHeight: 0.16, walls: 4, infill: 20, infillPattern: 'rectilinear', nozzle: 246, bed: 80, speed: 70, outer: 35, inner: 55, solid: 50, topLayers: 4, bottomLayers: 4, pressureAdvance: 0.045, brimWidth: 0 },
    standard:   { label: 'Standard',   layerHeight: 0.2,  walls: 3, infill: 15, infillPattern: 'rectilinear', nozzle: 245, bed: 80, speed: 80, outer: 40, inner: 60, solid: 55, topLayers: 3, bottomLayers: 3, pressureAdvance: 0.045, brimWidth: 0 },
    mocny:      { label: 'Mocny',      layerHeight: 0.2,  walls: 4, infill: 30, infillPattern: 'gyroid',      nozzle: 248, bed: 80, speed: 65, outer: 40, inner: 55, solid: 50, topLayers: 4, bottomLayers: 4, pressureAdvance: 0.05,  brimWidth: 0 },
    szybki:     { label: 'Szybki szkic', layerHeight: 0.28, walls: 2, infill: 10, infillPattern: 'rectilinear', nozzle: 243, bed: 75, speed: 100, outer: 50, inner: 80, solid: 75, topLayers: 2, bottomLayers: 2, pressureAdvance: 0.04, brimWidth: 0 },
    dokladny:   { label: 'Dokładny',   layerHeight: 0.12, walls: 4, infill: 20, infillPattern: 'gyroid',      nozzle: 243, bed: 80, speed: 55, outer: 30, inner: 45, solid: 40, topLayers: 5, bottomLayers: 4, pressureAdvance: 0.04, brimWidth: 0 }
  };
  var PROFILE_KEYS = ['layerHeight', 'walls', 'infill', 'infillPattern', 'nozzle', 'bed', 'speed', 'outer', 'inner', 'solid', 'topLayers', 'bottomLayers', 'pressureAdvance', 'brimWidth'];

  var S = {};
  Object.keys(DEFAULTS).forEach(function (k) { S[k] = DEFAULTS[k]; });
  var S_TOGGLES = { supports: true, center: true, skirt: true, zHop: true };
  try {
    var saved = JSON.parse(window.localStorage.getItem('neptuneSlicerPROv3') || 'null');
    if (saved && saved.S) {
      Object.keys(DEFAULTS).forEach(function (k) { if (saved.S[k] !== undefined) S[k] = saved.S[k]; });
      if (saved.toggles) Object.keys(S_TOGGLES).forEach(function (k) { if (saved.toggles[k] !== undefined) S_TOGGLES[k] = !!saved.toggles[k]; });
    }
  } catch (e) { /* tryb prywatny itp. — działamy na domyślnych */ }

  function saveSettings() {
    try {
      window.localStorage.setItem('neptuneSlicerPROv3', JSON.stringify({ S: S, toggles: S_TOGGLES }));
    } catch (e) { /* ignorujemy */ }
  }

  var state = {
    model: null,
    bbox: null,
    baseName: 'model',
    zipCandidates: [],
    resultBlob: null,
    resultUrl: null,
    resultName: '',
    resultFile: null,
    resultStats: null,
    downloadMode: 'download',
    slicing: false,
    zipMode: 'single',     // 'single' | 'all' (wszystkie na stole)
    zipPack: null,
    zipBaseName: '',
    packedCount: 0,
    tab: 'model',
    view: { az: 0.75, el: 0.55 }
  };

  /* ---------- pomocnicze ---------- */
  function formatBytes(bytes) {
    if (bytes < 1024) return bytes + ' B';
    if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
    return (bytes / 1024 / 1024).toFixed(2) + ' MB';
  }
  function escapeHtml(s) {
    return String(s).replace(/[&<>\"']/g, function (c) {
    var m = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
    return (c in m) ? m[c] : c;
    });
  }
  function numPL(v, digits) {
    var s = Number(v).toFixed(digits === undefined ? 2 : digits);
    return s.replace('.', ',');
  }
  function showError(html) {
    var box = state.tab === 'export' ? $('exportError') : $('errorBox');
    if (!box) box = $('errorBox');
    box.innerHTML = html;
    box.classList.remove('hidden');
  }
  function hideErrors() {
    ['errorBox', 'exportError'].forEach(function (id) { var b = $(id); if (b) b.classList.add('hidden'); });
  }
  function sanitizeBaseName(name) {
    var base = name.replace(/\.[^.]+$/, '').replace(/[^a-zA-Z0-9 _-]+/g, '_').trim();
    return base || 'model';
  }
  function detectLabel(type) {
    switch (type) {
      case 'stl-binary': return '<span class="tag tag-st">STL (binarny)</span>';
      case 'stl-ascii': return '<span class="tag tag-st">STL (tekstowy)</span>';
      case 'zip': return '<span class="tag tag-zip">ZIP — rozpakuję automatycznie</span>';
      default: return '<span class="tag tag-unk">nieznany typ — spróbuję jako STL</span>';
    }
  }
  function currentScale() {
    var v = parseFloat(S.scale);
    if (!isFinite(v) || v <= 0) return 1;
    return Math.min(3, Math.max(0.05, v / 100));
  }
  function presetLabel() {
    return PRESETS[S.preset] ? PRESETS[S.preset].label : 'Własny';
  }
  function patternLabel() { return S.infillPattern === 'gyroid' ? 'gyroid' : 'linie 45°'; }
  function packedDoesNotFit() {
    return state.zipMode === 'all' && !!state.zipPack && !state.zipPack.fits;
  }
  function packedRotatedCount() {
    if (!state.zipPack) return 0;
    return state.zipPack.placements.filter(function (pl) { return pl.rotated; }).length;
  }

  /* ---------- zakładki ---------- */
  function switchTab(name) {
    state.tab = name;
    ['model', 'settings', 'export'].forEach(function (t) {
      var view = $('view-' + t);
      if (view) view.classList.toggle('hidden', t !== name);
    });
    document.querySelectorAll('.tabBtn').forEach(function (btn) {
      var on = btn.getAttribute('data-tab') === name;
      btn.classList.toggle('is-active', on);
      btn.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    window.scrollTo({ top: 0, behavior: 'smooth' });
    if (name === 'model' && state.model) requestAnimationFrame(drawPreview);
    refreshCTA();
    refreshSummaries();
  }
  document.querySelectorAll('.tabBtn').forEach(function (btn) {
    btn.addEventListener('click', function () { switchTab(btn.getAttribute('data-tab')); });
  });

  /* ---------- pasek akcji (dolny CTA) ---------- */
  function refreshCTA() {
    var btn = $('ctaBtn'), title = $('ctaTitle'), sub = $('ctaSub');
    if (!btn || !title) return;
    btn.disabled = false;
    if (state.tab === 'model') {
      if (!state.model) {
        title.textContent = 'Neptune 4 Plus · PETG';
        sub.textContent = 'Wgraj model, żeby zacząć';
        btn.textContent = 'Wybierz model';
      } else {
        var b = state.bbox, s = currentScale();
        title.textContent = state.baseName;
        sub.textContent = numPL(b.sizeX * s, 0) + ' × ' + numPL(b.sizeY * s, 0) + ' × ' + numPL(b.sizeZ * s, 0) + ' mm · ' + presetLabel();
        btn.textContent = 'Dalej: Ustawienia';
      }
    } else if (state.tab === 'settings') {
      title.textContent = presetLabel() + ' · ' + numPL(S.layerHeight) + ' mm · ' + S.walls + ' ścianki';
      sub.textContent = S.nozzle + '°C dysza · ' + S.bed + '°C stół · zewn. ' + S.outer + ' mm/s';
      btn.textContent = 'Dalej: Eksport';
    } else {
      if (state.slicing) {
        title.textContent = 'Cięcie w toku…';
        sub.textContent = $('progressText') ? $('progressText').textContent : '';
        btn.textContent = 'Tnię model…';
        btn.disabled = true;
      } else if (!state.model) {
        title.textContent = 'Brak modelu';
        sub.textContent = 'Najpierw wgraj STL / ZIP';
        btn.textContent = 'Wróć do modelu';
      } else if (packedDoesNotFit()) {
        title.textContent = 'Nie mieści się na stole';
        sub.textContent = 'Zmniejsz skalę lub odznacz model (zakładka Model)';
        btn.textContent = 'Za duży układ';
        btn.disabled = true;
      } else if (state.resultBlob && state.resultStats) {
        title.textContent = 'G-code gotowy · ' + NeptuneSlicer.formatTime(state.resultStats.printTimeSec);
        sub.textContent = state.resultStats.layers + ' warstw · ' + state.resultStats.filamentGrams.toFixed(1) + ' g PETG';
        btn.textContent = state.downloadMode === 'share' ? 'Zapisz .gcode' : 'Pobierz .gcode';
      } else {
        title.textContent = numPL(S.layerHeight) + ' mm · ' + S.nozzle + '°C · ' + S.walls + ' ścianki';
        sub.textContent = state.baseName + ' — gotowe do cięcia';
        btn.textContent = 'Tnij model';
      }
    }
    syncSliceButton();
  }

  function syncSliceButton() {
    var b = $('btnSlice');
    if (!b) return;
    if (state.slicing) {
      b.disabled = true; b.innerHTML = '⏳&nbsp; Tnij model…';
    } else if (!state.model) {
      b.disabled = true; b.innerHTML = '✂&nbsp; Tnij model';
    } else if (packedDoesNotFit()) {
      b.disabled = true; b.innerHTML = '✂&nbsp; Nie mieści się na stole';
    } else {
      b.disabled = false; b.innerHTML = '✂&nbsp; Tnij model';
    }
    var chip = $('sliceStateChip');
    if (chip) {
      chip.textContent = state.slicing ? 'cięcie…' : (packedDoesNotFit() ? 'za duży układ' : (state.resultBlob ? 'gotowe ✓' : (state.model ? 'gotowy' : 'oczekuje')));
    }
  }

  $('ctaBtn').addEventListener('click', function () {
    if (state.tab === 'model') {
      if (!state.model) $('fileAny').click();
      else switchTab('settings');
    } else if (state.tab === 'settings') {
      switchTab('export');
    } else {
      if (!state.model) switchTab('model');
      else if (state.resultBlob) doDownload();
      else doSlice();
    }
  });

  /* ---------- podgląd 3D (cieniowana siatka, obracanie palcem) ---------- */
  var canvas = $('previewCanvas');
  var gl = null, glReady = false, glProg = null, glU = {}, glBufPos = null, glBufNorm = null, glBufLine = null;
  var glVertCount = 0, glLineCount = 0;
  var ctx = null;
  (function initGL() {
    try {
      gl = canvas.getContext('webgl', { antialias: true, alpha: true }) ||
           canvas.getContext('experimental-webgl', { antialias: true, alpha: true });
    } catch (e) { gl = null; }
    if (!gl) { ctx = canvas.getContext('2d'); return; } // fallback 2D (rzadki: starsze przeglądarki bez WebGL)
    var vsSrc = 'attribute vec3 aPos; attribute vec3 aNorm;' +
      'uniform mat4 uMVP; uniform mat3 uNMat; varying vec3 vN;' +
      'void main(){ gl_Position = uMVP * vec4(aPos, 1.0); vN = uNMat * aNorm; }';
    var fsSrc = 'precision mediump float; varying vec3 vN;' +
      'uniform vec3 uColor; uniform float uFlat; uniform float uAlpha;' +
      'void main(){ vec3 base = uColor;' +
      ' if (uFlat < 0.5) { vec3 n = normalize(vN); vec3 L = normalize(vec3(-0.45, 0.75, 0.85));' +
      ' float d = max(dot(n, L), 0.0); float rim = pow(1.0 - abs(n.z), 2.0) * 0.10;' +
      ' base = base * (0.34 + 0.72 * d) + rim; }' +
      ' gl_FragColor = vec4(base, uAlpha); }';
    function sh(type, src) {
      var o = gl.createShader(type);
      gl.shaderSource(o, src); gl.compileShader(o);
      return o;
    }
    var prog = gl.createProgram();
    gl.attachShader(prog, sh(gl.VERTEX_SHADER, vsSrc));
    gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, fsSrc));
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) { gl = null; ctx = canvas.getContext('2d'); return; }
    glProg = prog;
    glU = {
      mvp: gl.getUniformLocation(prog, 'uMVP'), nmat: gl.getUniformLocation(prog, 'uNMat'),
      color: gl.getUniformLocation(prog, 'uColor'), flat: gl.getUniformLocation(prog, 'uFlat'),
      alpha: gl.getUniformLocation(prog, 'uAlpha'),
      pos: gl.getAttribLocation(prog, 'aPos'), norm: gl.getAttribLocation(prog, 'aNorm')
    };
    glReady = true;
  })();

  function uploadModelToGPU() {
    if (!glReady || !state.model) return;
    var tris = state.model.triangles;
    var n = Math.floor(tris.length / 9);
    var normals = new Float32Array(tris.length);
    for (var i = 0; i < n; i++) {
      var o = i * 9;
      var ux = tris[o + 3] - tris[o], uy = tris[o + 4] - tris[o + 1], uz = tris[o + 5] - tris[o + 2];
      var vx = tris[o + 6] - tris[o], vy = tris[o + 7] - tris[o + 1], vz = tris[o + 8] - tris[o + 2];
      var nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
      var l = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1;
      nx /= l; ny /= l; nz /= l;
      for (var k = 0; k < 3; k++) {
        normals[o + k * 3] = nx; normals[o + k * 3 + 1] = ny; normals[o + k * 3 + 2] = nz;
      }
    }
    if (glBufPos) gl.deleteBuffer(glBufPos);
    if (glBufNorm) gl.deleteBuffer(glBufNorm);
    glBufPos = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, glBufPos);
    gl.bufferData(gl.ARRAY_BUFFER, tris, gl.STATIC_DRAW);
    glBufNorm = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, glBufNorm);
    gl.bufferData(gl.ARRAY_BUFFER, normals, gl.STATIC_DRAW);
    glVertCount = n * 3;
    // linie stołu (ramka + rzadka siatka) w układzie modelu
    var b = state.bbox;
    var cx0 = (b.minX + b.maxX) / 2, cy0 = (b.minY + b.maxY) / 2;
    var half = Math.max(b.sizeX, b.sizeY) * 0.62 + 4;
    var z0 = b.minZ;
    var pts = [];
    function seg2(ax, ay, bx2, by2) { pts.push(ax, ay, z0, bx2, by2, z0); }
    seg2(cx0 - half, cy0 - half, cx0 + half, cy0 - half);
    seg2(cx0 + half, cy0 - half, cx0 + half, cy0 + half);
    seg2(cx0 + half, cy0 + half, cx0 - half, cy0 + half);
    seg2(cx0 - half, cy0 + half, cx0 - half, cy0 - half);
    for (var gI = 1; gI < 4; gI++) {
      var f0 = gI / 4;
      seg2(cx0 - half + 2 * half * f0, cy0 - half, cx0 - half + 2 * half * f0, cy0 + half);
      seg2(cx0 - half, cy0 - half + 2 * half * f0, cx0 + half, cy0 - half + 2 * half * f0);
    }
    var lineArr = new Float32Array(pts);
    var lineNorm = new Float32Array(pts.length);
    for (var li = 0; li < lineNorm.length; li += 3) lineNorm[li + 2] = 1;
    if (glBufLine) { if (glBufLine.pos) gl.deleteBuffer(glBufLine.pos); if (glBufLine.norm) gl.deleteBuffer(glBufLine.norm); }
    glBufLine = { pos: gl.createBuffer(), norm: gl.createBuffer() };
    gl.bindBuffer(gl.ARRAY_BUFFER, glBufLine.pos); gl.bufferData(gl.ARRAY_BUFFER, lineArr, gl.STATIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, glBufLine.norm); gl.bufferData(gl.ARRAY_BUFFER, lineNorm, gl.STATIC_DRAW);
    glLineCount = lineArr.length / 3;
  }

  function mat4Ortho(l, r, bo, t, n, f) {
    return new Float32Array([
      2 / (r - l), 0, 0, 0,
      0, 2 / (t - bo), 0, 0,
      0, 0, -2 / (f - n), 0,
      -(r + l) / (r - l), -(t + bo) / (t - bo), -(f + n) / (f - n), 1
    ]);
  }
  function mat4Mul(a, b) { // a * b, kolumnowo (WebGL)
    var o = new Float32Array(16);
    for (var c = 0; c < 4; c++) for (var r = 0; r < 4; r++) {
      var v = 0;
      for (var k = 0; k < 4; k++) v += a[k * 4 + r] * b[c * 4 + k];
      o[c * 4 + r] = v;
    }
    return o;
  }

  function drawPreviewGL() {
    var b = state.bbox;
    if (!glBufPos) uploadModelToGPU();
    if (!glBufPos) return;
    var dpr = Math.min(2, window.devicePixelRatio || 1);
    var W = canvas.clientWidth || 320, H = canvas.clientHeight || 300;
    var pw = Math.round(W * dpr), ph = Math.round(H * dpr);
    if (canvas.width !== pw || canvas.height !== ph) { canvas.width = pw; canvas.height = ph; }
    gl.viewport(0, 0, pw, ph);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.enable(gl.DEPTH_TEST);
    gl.useProgram(glProg);
    var az = state.view.az, el = state.view.el;
    var cosAz = Math.cos(az), sinAz = Math.sin(az), cosEl = Math.cos(el), sinEl = Math.sin(el);
    // osie widoku (wiersze macierzy rotacji)
    var X = [cosAz, -sinAz, 0];
    var Y = [sinAz * sinEl, cosAz * sinEl, cosEl];
    var Z = [-sinAz * cosEl, -cosAz * cosEl, sinEl];
    var cx = (b.minX + b.maxX) / 2, cy = (b.minY + b.maxY) / 2, cz = (b.minZ + b.maxZ) / 2;
    var diag = Math.sqrt(b.sizeX * b.sizeX + b.sizeY * b.sizeY + b.sizeZ * b.sizeZ) || 1;
    var aspect = W / H;
    var fitH = diag * 0.60, fitW = fitH * aspect;
    if (fitW < diag * 0.60) { fitW = diag * 0.60; fitH = fitW / aspect; }
    var s = 1;
    var M = new Float32Array(16);
    M[0] = X[0] * s; M[4] = X[1] * s; M[8] = X[2] * s;
    M[1] = Y[0] * s; M[5] = Y[1] * s; M[9] = Y[2] * s;
    M[2] = Z[0] * s; M[6] = Z[1] * s; M[10] = Z[2] * s;
    M[12] = -(X[0] * cx + X[1] * cy + X[2] * cz) * s;
    M[13] = -(Y[0] * cx + Y[1] * cy + Y[2] * cz) * s;
    M[14] = -(Z[0] * cx + Z[1] * cy + Z[2] * cz) * s;
    M[15] = 1;
    var mvp = mat4Mul(mat4Ortho(-fitW, fitW, -fitH, fitH, -diag * 2, diag * 2), M);
    gl.uniformMatrix4fv(glU.mvp, false, mvp);
    var nmat = new Float32Array([X[0], Y[0], Z[0], X[1], Y[1], Z[1], X[2], Y[2], Z[2]]);
    gl.uniformMatrix3fv(glU.nmat, false, nmat);
    // bryła (pełna siatka, bez próbkowania — GPU)
    gl.uniform3f(glU.color, 0.50, 0.60, 0.78);
    gl.uniform1f(glU.flat, 0); gl.uniform1f(glU.alpha, 1);
    gl.bindBuffer(gl.ARRAY_BUFFER, glBufPos);
    gl.enableVertexAttribArray(glU.pos); gl.vertexAttribPointer(glU.pos, 3, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, glBufNorm);
    gl.enableVertexAttribArray(glU.norm); gl.vertexAttribPointer(glU.norm, 3, gl.FLOAT, false, 0, 0);
    gl.drawArrays(gl.TRIANGLES, 0, glVertCount);
    // siatka stołu (linie, półprzezroczyste)
    if (glBufLine) {
      gl.enable(gl.BLEND); gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      gl.uniform3f(glU.color, 1.0, 0.48, 0.10);
      gl.uniform1f(glU.flat, 1); gl.uniform1f(glU.alpha, 0.55);
      gl.bindBuffer(gl.ARRAY_BUFFER, glBufLine.pos);
      gl.vertexAttribPointer(glU.pos, 3, gl.FLOAT, false, 0, 0);
      gl.bindBuffer(gl.ARRAY_BUFFER, glBufLine.norm);
      gl.vertexAttribPointer(glU.norm, 3, gl.FLOAT, false, 0, 0);
      gl.drawArrays(gl.LINES, 0, glLineCount);
      gl.disable(gl.BLEND);
    }
  }

  function drawPreview() {
    if (!state.model) return;
    if (glReady) { drawPreviewGL(); return; }
    if (!ctx) return;
    var tris = state.model.triangles;
    var b = state.bbox;
    var dpr = Math.min(2, window.devicePixelRatio || 1);
    var W = canvas.clientWidth || 320, H = canvas.clientHeight || 300;
    canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);

    var cx = (b.minX + b.maxX) / 2, cy = (b.minY + b.maxY) / 2, cz = (b.minZ + b.maxZ) / 2;
    var diag = Math.sqrt(b.sizeX * b.sizeX + b.sizeY * b.sizeY + b.sizeZ * b.sizeZ) || 1;
    var scale = Math.min(W, H) * 0.94 / diag;
    var az = state.view.az, el = state.view.el;
    var cosAz = Math.cos(az), sinAz = Math.sin(az);
    var cosEl = Math.cos(el), sinEl = Math.sin(el);

    function proj(x, y, z) {
      var dx = x - cx, dy = y - cy, dz = z - cz;
      var rx = dx * cosAz - dy * sinAz;
      var ry = dx * sinAz + dy * cosAz;
      var rz2 = ry * sinEl + dz * cosEl;
      var ry2 = ry * cosEl - dz * sinEl;
      return [W / 2 + rx * scale, H / 2 - rz2 * scale, ry2];
    }

    // rama stołu + rzadka siatka
    var half = Math.max(b.sizeX, b.sizeY) * 0.62 + 4;
    var bedZ = b.minZ;
    var c000 = proj(cx - half, cy - half, bedZ), c100 = proj(cx + half, cy - half, bedZ);
    var c110 = proj(cx + half, cy + half, bedZ), c010 = proj(cx - half, cy + half, bedZ);
    ctx.strokeStyle = 'rgba(255,122,26,0.5)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(c000[0], c000[1]); ctx.lineTo(c100[0], c100[1]); ctx.lineTo(c110[0], c110[1]); ctx.lineTo(c010[0], c010[1]);
    ctx.closePath(); ctx.stroke();
    ctx.strokeStyle = 'rgba(147,160,184,0.14)';
    ctx.lineWidth = 1;
    for (var g = 1; g < 4; g++) {
      var f0 = g / 4;
      var pA = proj(cx - half + 2 * half * f0, cy - half, bedZ), pB = proj(cx - half + 2 * half * f0, cy + half, bedZ);
      var pC = proj(cx - half, cy - half + 2 * half * f0, bedZ), pD = proj(cx + half, cy - half + 2 * half * f0, bedZ);
      ctx.beginPath(); ctx.moveTo(pA[0], pA[1]); ctx.lineTo(pB[0], pB[1]); ctx.moveTo(pC[0], pC[1]); ctx.lineTo(pD[0], pD[1]); ctx.stroke();
    }

    // cieniowane trójkąty (próbkowanie dla wydajności na telefonie)
    var nTri = state.model.triangleCount;
    var stride = Math.max(1, Math.ceil(nTri / 16000));
    var faces = [];
    var lx = -0.45, ly = -0.65, lz = 0.85;
    var ll = Math.sqrt(lx * lx + ly * ly + lz * lz); lx /= ll; ly /= ll; lz /= ll;
    for (var i = 0; i < nTri; i += stride) {
      var o = i * 9;
      var x0 = tris[o], y0 = tris[o + 1], z0 = tris[o + 2];
      var x1 = tris[o + 3], y1 = tris[o + 4], z1 = tris[o + 5];
      var x2 = tris[o + 6], y2 = tris[o + 7], z2 = tris[o + 8];
      var ux = x1 - x0, uy = y1 - y0, uz = z1 - z0;
      var vx = x2 - x0, vy = y2 - y0, vz = z2 - z0;
      var nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
      var nl = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1;
      var diff = Math.abs((nx / nl) * lx + (ny / nl) * ly + (nz / nl) * lz);
      var p0 = proj(x0, y0, z0), p1 = proj(x1, y1, z1), p2 = proj(x2, y2, z2);
      faces.push({ p: [p0, p1, p2], d: (p0[2] + p1[2] + p2[2]) / 3, i: diff });
    }
    faces.sort(function (a, b2) { return b2.d - a.d; }); // od najdalszych
    var edge = stride === 1 && faces.length <= 7000;
    for (var j = 0; j < faces.length; j++) {
      var fc = faces[j];
      var t = 0.22 + 0.78 * fc.i;
      var r = Math.round(58 + (196 - 58) * t), gg = Math.round(72 + (210 - 72) * t), bb = Math.round(96 + (232 - 96) * t);
      ctx.beginPath();
      ctx.moveTo(fc.p[0][0], fc.p[0][1]); ctx.lineTo(fc.p[1][0], fc.p[1][1]); ctx.lineTo(fc.p[2][0], fc.p[2][1]);
      ctx.closePath();
      if (stride === 1) {
        ctx.fillStyle = 'rgb(' + r + ',' + gg + ',' + bb + ')';
        ctx.fill();
      } else {
        ctx.strokeStyle = 'rgba(150,170,205,0.30)';
        ctx.lineWidth = 1;
        ctx.stroke();
      }
      if (edge) {
        ctx.strokeStyle = 'rgba(10,14,22,0.16)';
        ctx.lineWidth = 0.6;
        ctx.stroke();
      }
    }
  }

  var dragging = false, lastX = 0, lastY = 0;
  canvas.addEventListener('pointerdown', function (e) {
    dragging = true; lastX = e.clientX; lastY = e.clientY;
    try { canvas.setPointerCapture(e.pointerId); } catch (err) {}
  });
  canvas.addEventListener('pointermove', function (e) {
    if (!dragging) return;
    state.view.az += (e.clientX - lastX) * 0.01;
    state.view.el = Math.max(-1.35, Math.min(1.35, state.view.el + (e.clientY - lastY) * 0.01));
    lastX = e.clientX; lastY = e.clientY;
    document.querySelectorAll('.viewBtn').forEach(function (x) { x.classList.remove('is-active'); });
    drawPreview();
  });
  ['pointerup', 'pointercancel'].forEach(function (ev) {
    canvas.addEventListener(ev, function () { dragging = false; });
  });
  window.addEventListener('resize', function () { if (state.model && state.tab === 'model') drawPreview(); });

  document.querySelectorAll('.viewBtn').forEach(function (btn) {
    btn.addEventListener('click', function () {
      var v = btn.getAttribute('data-viewpreset');
      if (v === 'iso') { state.view.az = 0.75; state.view.el = 0.55; }
      else if (v === 'front') { state.view.az = 0; state.view.el = 0.12; }
      else if (v === 'top') { state.view.az = 0.75; state.view.el = 1.32; }
      else if (v === 'side') { state.view.az = Math.PI / 2; state.view.el = 0.12; }
      document.querySelectorAll('.viewBtn').forEach(function (x) { x.classList.toggle('is-active', x === btn); });
      drawPreview();
    });
  });

  /* ---------- informacja o modelu ---------- */
  function modelDimsScaled() {
    var b = state.bbox, s = currentScale();
    return { x: b.sizeX * s, y: b.sizeY * s, z: b.sizeZ * s };
  }
  function fitsBed(d) { return d.x <= 320 && d.y <= 320 && d.z <= 385; }

  function updateModelInfo() {
    if (!state.model) return;
    var d = modelDimsScaled();
    var volCm3 = NeptuneSlicer.meshVolume(state.model.triangles) * Math.pow(currentScale(), 3) / 1000;
    $('statDims').textContent = numPL(d.x, 1) + ' × ' + numPL(d.y, 1) + ' × ' + numPL(d.z, 1);
    $('statTris').textContent = state.model.triangleCount.toLocaleString('pl-PL');
    $('statVol').textContent = numPL(volCm3, 1) + ' cm³';
    $('statMassSolid').textContent = '≈ ' + Math.round(volCm3 * 1.27) + ' g';
    $('statFormat').textContent = (state.model.format || '').toUpperCase();

    var warn = $('modelWarn');
    if (!fitsBed(d)) {
      var b = state.bbox;
      warn.innerHTML = '⚠️ <b>Za duży na stół!</b> Model ma ' + numPL(d.x, 1) + ' × ' + numPL(d.y, 1) + ' × ' + numPL(d.z, 1) +
        ' mm, a Neptune 4 Plus ma stół 320×320 mm i wysokość 385 mm. Zmniejsz skalę w Ustawieniach — np. do ' +
        Math.floor(Math.min(320 / b.sizeX, 320 / b.sizeY, 385 / b.sizeZ) * 100) + '%.';
      warn.classList.remove('hidden');
    } else {
      warn.classList.add('hidden');
    }
    refreshCTA();
    refreshSummaries();
  }

  /* ---------- ustawianie / czyszczenie modelu ---------- */
  function setupModel(parsed, displayName) {
    state.model = parsed;
    state.bbox = NeptuneSlicer.computeBBox(parsed.triangles);
    state.baseName = sanitizeBaseName(displayName || 'model');
    canvas.classList.remove('hidden');
    $('previewEmpty').classList.add('hidden');
    $('viewBtns').classList.remove('hidden');
    $('previewHint').classList.remove('hidden');
    $('modelStatsCard').classList.remove('hidden');
    var chipSc = (state.zipMode === 'all') ? 1 : currentScale();
    $('previewChip').textContent = Math.round(state.bbox.sizeX * chipSc) + ' × ' +
      Math.round(state.bbox.sizeY * chipSc) + ' × ' + Math.round(state.bbox.sizeZ * chipSc) + ' mm';
    updateModelInfo();
    uploadModelToGPU();
    requestAnimationFrame(drawPreview);
    syncSliceButton();
  }

  function clearModelUI() {
    state.zipMode = 'single';
    state.zipPack = null;
    state.packedCount = 0;
    document.querySelectorAll('#zipModeSeg button').forEach(function (btn) {
      btn.classList.toggle('is-active', btn.getAttribute('data-val') === 'single');
    });
    state.model = null;
    state.bbox = null;
    state.zipCandidates = [];
    canvas.classList.add('hidden');
    $('previewEmpty').classList.remove('hidden');
    $('viewBtns').classList.add('hidden');
    $('previewHint').classList.add('hidden');
    $('modelStatsCard').classList.add('hidden');
    $('modelWarn').classList.add('hidden');
    $('fileCard').classList.add('hidden');
    $('previewChip').textContent = 'brak modelu';
  }

  function resetResult() {
    var had = !!state.resultBlob;
    $('resultCard').classList.add('hidden');
    $('statSupports').classList.add('hidden');
    $('progressWrap').classList.add('hidden');
    $('progressFill').style.width = '0%';
    if (state.resultUrl) { URL.revokeObjectURL(state.resultUrl); state.resultUrl = null; }
    state.resultBlob = null;
    state.resultFile = null;
    state.resultStats = null;
    state.downloadMode = 'download';
    var dl = $('btnDownload');
    if (dl) dl.innerHTML = 'Pobierz plik .gcode';
    if (had && !state.slicing) refreshCTA();
  }

  function settingsChanged(markCustomToo) {
    if (markCustomToo && S.preset !== 'custom') {
      S.preset = 'custom';
      document.querySelectorAll('.profileCard').forEach(function (c) { c.classList.remove('is-active'); });
      $('presetState').textContent = 'Własny';
      $('exportProfileChip').textContent = 'Własny';
    }
    saveSettings();
    if (state.resultBlob && !state.slicing) resetResult();
    refreshSummaries();
    refreshCTA();
  }

  /* ---------- pobieranie ---------- */
  function triggerBrowserDownload() {
    if (!state.resultBlob) return;
    var url = URL.createObjectURL(state.resultBlob);
    var a = document.createElement('a');
    a.href = url;
    a.download = state.resultName || 'model.gcode';
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 60000);
  }

  function doDownload() {
    if (!state.resultBlob) return;
    if (state.downloadMode === 'share' && state.resultFile && navigator.share) {
      var p;
      try {
        p = navigator.share({ files: [state.resultFile], title: state.resultName || 'model.gcode' });
      } catch (err) {
        triggerBrowserDownload();
        return;
      }
      if (p && p.catch) p.catch(function (err) {
        if (!err || err.name !== 'AbortError') triggerBrowserDownload();
      });
      return;
    }
    triggerBrowserDownload();
  }

  $('btnDownload').addEventListener('click', doDownload);
  $('btnOpenGcode').addEventListener('click', function () {
    if (!state.resultBlob) return;
    if (!state.resultUrl) state.resultUrl = URL.createObjectURL(state.resultBlob);
    var w = window.open(state.resultUrl, '_blank');
    if (!w) window.location.href = state.resultUrl;
  });
  $('btnNewModel').addEventListener('click', function () {
    resetResult();
    clearModelUI();
    hideErrors();
    state.baseName = 'model';
    switchTab('model');
  });

  /* ---------- wczytywanie plików ---------- */
  async function handleFile(file) {
    hideErrors();
    resetResult();
    $('fileCard').classList.remove('hidden');
    $('zipSelectWrap').classList.add('hidden');
    $('fileName').textContent = file.name || '(plik bez nazwy)';
    $('fileMeta').innerHTML = 'Rozmiar: ' + formatBytes(file.size) + ' • analizuję zawartość…';
    clearModelUI();
    $('fileCard').classList.remove('hidden');
    $('fileName').textContent = file.name || '(plik bez nazwy)';

    try {
      var buf = await file.arrayBuffer();
      var detected = NeptuneSlicer.detectFileType(buf);
      $('fileMeta').innerHTML = 'Rozmiar: ' + formatBytes(file.size) + ' • Wykryto: ' + detectLabel(detected);

      if (detected === 'zip') {
        await handleZip(buf, file);
        return;
      }
      var parsed = NeptuneSlicer.parseSTL(buf);
      setupModel(parsed, file.name);
    } catch (err) {
      console.error(err);
      showError('<b>Nie udało się wczytać pliku.</b><br>' + escapeHtml(err.message || String(err)) +
        '<br><br>Sprawdź: czy to na pewno model STL / 3MF albo ZIP z modelem w środku?');
    }
    refreshCTA();
    refreshSummaries();
  }

  async function handleZip(buf, file) {
    if (typeof JSZip === 'undefined') {
      throw new Error('Nie udało się załadować biblioteki ZIP. Sprawdź połączenie z internetem i odśwież stronę.');
    }
    var zip = await JSZip.loadAsync(buf);
    var entries = [];
    zip.forEach(function (relPath, entry) {
      if (!entry.dir) entries.push(entry);
    });
    if (!entries.length) throw new Error('Ten ZIP jest pusty.');

    var candidates = [];
    var others = [];
    for (var i = 0; i < entries.length; i++) {
      var entry = entries[i];
      var nm = entry.name.toLowerCase();
      if (/\.stl$/.test(nm)) candidates.push({ name: entry.name, kind: 'stl', entry: entry });
      else if (/\.3mf$/.test(nm) || /3d\.model$/.test(nm)) others.push({ name: entry.name, kind: '3mf', entry: entry });
      else others.push({ name: entry.name, kind: 'other', entry: entry });
    }

    if (!candidates.length) {
      for (var j = 0; j < others.length && j < 60; j++) {
        try {
          var ebuf = await others[j].entry.async('arraybuffer');
          var t = NeptuneSlicer.detectFileType(ebuf);
          if (t === 'stl-binary' || t === 'stl-ascii') {
            candidates.push({ name: others[j].name, kind: 'stl', entry: others[j].entry });
          }
        } catch (e) { /* pomijamy pliki, których nie da się odczytać */ }
      }
    }
    candidates = candidates.concat(others.filter(function (o) { return o.kind === '3mf'; }));

    if (!candidates.length) {
      var names = entries.slice(0, 10).map(function (e) { return escapeHtml(e.name); }).join(', ');
      throw new Error('W tym ZIP-ie nie znalazłem modelu STL. Zawartość: ' + names +
        (entries.length > 10 ? '…' : '') + '.');
    }

    for (var k = 0; k < candidates.length; k++) {
      var d = candidates[k].entry._data;
      candidates[k].size = d && d.uncompressedSize ? d.uncompressedSize : 0;
    }
    candidates.sort(function (a, b) { return b.size - a.size; });
    candidates.forEach(function (c) {
      c.included = true;
      c.parsed = null;
      c.bbox = null;
      c.parseError = null;
    });
    state.zipCandidates = candidates;
    state.baseName = sanitizeBaseName(file.name);
    state.zipBaseName = sanitizeBaseName(file.name);
    state.zipMode = 'single';
    state.zipPack = null;
    state.packedCount = 0;

    var sel = $('stlSelect');
    sel.innerHTML = '';
    candidates.forEach(function (cand, idx) {
      var opt = document.createElement('option');
      opt.value = String(idx);
      opt.textContent = cand.name + (cand.size ? '  (' + formatBytes(cand.size) + ')' : '');
      sel.appendChild(opt);
    });
    if (candidates.length > 1) {
      $('zipSelectWrap').classList.remove('hidden');
      $('fileMeta').innerHTML = 'Rozmiar: ' + formatBytes(file.size) + ' • Wykryto: ' + detectLabel('zip') +
        '<br>Wybierz powyżej: jeden model albo wszystkie rozłożone na stole.';
    } else {
      $('fileMeta').innerHTML = 'Rozmiar: ' + formatBytes(file.size) + ' • Wykryto: ' + detectLabel('zip') +
        '<br>W środku: <b>' + escapeHtml(candidates[0].name) + '</b>';
    }
    buildZipChecklist();
    await setZipMode('single');
  }

  async function parseCandidate(cand) {
    var buf = await cand.entry.async('arraybuffer');
    if (cand.kind === '3mf') {
      var xml = new TextDecoder('utf-8').decode(buf);
      return NeptuneSlicer.parse3MF(xml);
    }
    return NeptuneSlicer.parseSTL(buf);
  }

  async function ensureCandidateParsed(cand) {
    if (cand.parsed) return true;
    try {
      cand.parsed = await parseCandidate(cand);
      cand.bbox = NeptuneSlicer.computeBBox(cand.parsed.triangles);
      cand.parseError = null;
      return true;
    } catch (err) {
      console.error(err);
      cand.parsed = null;
      cand.parseError = err.message || String(err);
      cand.included = false;
      return false;
    }
  }

  async function loadZipCandidate(index) {
    var cand = state.zipCandidates[index];
    if (!cand) return;
    hideErrors();
    try {
      var parsed = await ensureCandidateParsed(cand);
      if (!parsed) throw new Error(cand.parseError || 'nieznany błąd');
      setupModel(cand.parsed, cand.name);
    } catch (err) {
      console.error(err);
      showError('<b>Nie udało się otworzyć pliku z ZIP-a.</b><br>' + escapeHtml(err.message || String(err)));
    }
  }

  function candMetaText(cand) {
    if (cand.bbox) {
      return numPL(cand.bbox.sizeX, 0) + ' × ' + numPL(cand.bbox.sizeY, 0) + ' × ' + numPL(cand.bbox.sizeZ, 0) +
        ' mm · ' + formatBytes(cand.size || 0);
    }
    if (cand.parseError) return 'nie udało się otworzyć tego pliku';
    return formatBytes(cand.size || 0);
  }

  function buildZipChecklist() {
    var box = $('zipChecklist');
    if (!box) return;
    box.innerHTML = '';
    state.zipCandidates.forEach(function (cand) {
      var row = document.createElement('label');
      row.className = 'zipCheckRow' + (cand.included && !cand.parseError ? '' : ' is-off');
      var input = document.createElement('input');
      input.type = 'checkbox';
      input.checked = !!cand.included && !cand.parseError;
      input.disabled = !!cand.parseError;
      var txt = document.createElement('span');
      var nameEl = document.createElement('span');
      nameEl.className = 'zc-name';
      nameEl.textContent = cand.name;
      var metaEl = document.createElement('span');
      metaEl.className = 'zc-meta';
      metaEl.textContent = candMetaText(cand);
      txt.appendChild(nameEl);
      txt.appendChild(metaEl);
      row.appendChild(input);
      row.appendChild(txt);
      input.addEventListener('change', async function () {
        cand.included = this.checked;
        row.classList.toggle('is-off', !this.checked);
        if (this.checked) {
          var ok = await ensureCandidateParsed(cand);
          if (!ok) {
            this.checked = false;
            cand.included = false;
            row.classList.toggle('is-off', true);
            metaEl.textContent = candMetaText(cand);
            showError('<b>Nie udało się otworzyć:</b> ' + escapeHtml(cand.name) + '<br>' + escapeHtml(cand.parseError || ''));
            return;
          }
          metaEl.textContent = candMetaText(cand);
        }
        rebuildPacked();
      });
      box.appendChild(row);
    });
  }

  function rebuildPacked() {
    if (state.zipMode !== 'all') return;
    var included = state.zipCandidates.filter(function (c) { return c.included && c.parsed; });
    var info = $('zipLayoutInfo');
    if (!included.length) {
      state.model = null;
      state.bbox = null;
      state.zipPack = null;
      state.packedCount = 0;
      canvas.classList.add('hidden');
      $('previewEmpty').classList.remove('hidden');
      $('viewBtns').classList.add('hidden');
      $('previewHint').classList.add('hidden');
      $('modelStatsCard').classList.add('hidden');
      $('modelWarn').classList.add('hidden');
      $('previewChip').textContent = 'brak modelu';
      if (info) info.textContent = 'Nie wybrano żadnego modelu — zaznacz co najmniej jeden.';
      syncSliceButton();
      refreshCTA();
      refreshSummaries();
      return;
    }
    var sc = currentScale();
    var sizes = included.map(function (c) {
      return { x: c.bbox.sizeX * sc, y: c.bbox.sizeY * sc, z: c.bbox.sizeZ * sc };
    });
    var pack = NeptuneSlicer.packModelsOnBed(sizes, { margin: 4, gap: 6 });
    state.zipPack = pack;
    state.packedCount = included.length;
    var merged = NeptuneSlicer.buildPackedTriangles(
      included.map(function (c) { return c.parsed; }), pack.placements, sc);
    var packedParsed = {
      triangles: merged,
      triangleCount: Math.floor(merged.length / 9),
      format: 'zip x' + included.length
    };
    setupModel(packedParsed, (state.zipBaseName || 'model') + '-wszystkie.stl');
    var rot = packedRotatedCount();
    if (info) {
      info.textContent = pack.fits
        ? 'Układ na stole: ' + numPL(pack.usedWidth, 0) + ' × ' + numPL(pack.usedHeight, 0) +
          ' mm · ' + included.length + ' modeli' + (rot ? ' · ' + rot + ' obrócony o 90°' : '') +
          '. Każdy model siedzi podstawą na stole.'
        : '⚠ Te modele nie mieszczą się razem na stole 320 × 320 mm — zmniejsz skalę (Ustawienia) albo odznacz któryś model.';
    }
    refreshCTA();
    refreshSummaries();
  }

  async function setZipMode(mode) {
    state.zipMode = mode;
    document.querySelectorAll('#zipModeSeg button').forEach(function (btn) {
      btn.classList.toggle('is-active', btn.getAttribute('data-val') === mode);
    });
    var sw = $('zipSingleWrap'), aw = $('zipAllWrap');
    if (sw) sw.classList.toggle('hidden', mode !== 'single');
    if (aw) aw.classList.toggle('hidden', mode !== 'all');
    if (mode === 'single') {
      var sel = $('stlSelect');
      await loadZipCandidate(parseInt(sel && sel.value, 10) || 0);
    } else {
      hideErrors();
      resetResult();
      var info = $('zipLayoutInfo');
      if (info) info.textContent = 'Rozpakowuję wybrane modele…';
      for (var i = 0; i < state.zipCandidates.length; i++) {
        var cand = state.zipCandidates[i];
        if (cand.included) await ensureCandidateParsed(cand);
      }
      buildZipChecklist();
      rebuildPacked();
    }
    refreshCTA();
    refreshSummaries();
  }

  $('stlSelect').addEventListener('change', function () {
    loadZipCandidate(parseInt(this.value, 10) || 0);
  });
  document.querySelectorAll('#zipModeSeg button').forEach(function (btn) {
    btn.addEventListener('click', function () { setZipMode(btn.getAttribute('data-val')); });
  });

  /* ---------- wybór plików: główny input BEZ accept (iOS!) ---------- */
  function pickAny() { $('fileAny').click(); }
  document.querySelectorAll('.js-pick-any').forEach(function (el) {
    el.addEventListener('click', function (e) { e.stopPropagation(); pickAny(); });
  });
  $('btnPickZip').addEventListener('click', function (e) { e.stopPropagation(); $('fileZip').click(); });

  var dz = $('dropZone');
  dz.addEventListener('click', pickAny);
  dz.addEventListener('keydown', function (e) {
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pickAny(); }
  });
  ['dragenter', 'dragover'].forEach(function (ev) {
    dz.addEventListener(ev, function (e) { e.preventDefault(); dz.classList.add('drag'); });
  });
  ['dragleave', 'drop'].forEach(function (ev) {
    dz.addEventListener(ev, function (e) { e.preventDefault(); dz.classList.remove('drag'); });
  });
  dz.addEventListener('drop', function (e) {
    var files = e.dataTransfer && e.dataTransfer.files;
    if (files && files.length) handleFile(files[0]);
  });

  $('fileAny').addEventListener('change', function () {
    if (this.files && this.files.length) handleFile(this.files[0]);
    this.value = '';
  });
  $('fileZip').addEventListener('change', function () {
    if (this.files && this.files.length) handleFile(this.files[0]);
    this.value = '';
  });

  /* ---------- model testowy ---------- */
  $('btnDemo').addEventListener('click', function (e) {
    e.stopPropagation();
    function box(x0, y0, z0, x1, y1, z1) {
      var c = [[x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0], [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]];
      var f = [[0, 2, 1], [0, 3, 2], [4, 5, 6], [4, 6, 7], [0, 1, 5], [0, 5, 4], [1, 2, 6], [1, 6, 5], [2, 3, 7], [2, 7, 6], [3, 0, 4], [3, 4, 7]];
      var t = [];
      f.forEach(function (fc) { fc.forEach(function (ix) { t.push(c[ix][0], c[ix][1], c[ix][2]); }); });
      return t;
    }
    hideErrors();
    resetResult();
    $('fileCard').classList.remove('hidden');
    $('zipSelectWrap').classList.add('hidden');
    $('fileName').textContent = 'kostka-testowa.stl (wbudowany)';
    $('fileMeta').innerHTML = 'Rozmiar: — • Wykryto: ' + detectLabel('stl-binary');
    setupModel({ triangles: new Float32Array(box(0, 0, 0, 30, 30, 20)), triangleCount: 12, format: 'binary' },
      'kostka-testowa.stl');
  });

  /* ---------- kontrolki ustawień ---------- */
  var SLIDERS = [
    { id: 'infill', key: 'infill', label: 'infillVal', fmt: function (v) { return v + '%'; } },
    { id: 'nozzle', key: 'nozzle', label: 'nozzleVal', fmt: function (v) { return v + '°C'; } },
    { id: 'bed', key: 'bed', label: 'bedVal', fmt: function (v) { return v + '°C'; } },
    { id: 'speed', key: 'speed', label: 'speedVal', fmt: function (v) { return v + ' mm/s'; } },
    { id: 'spOuter', key: 'outer', label: 'spOuterVal', fmt: function (v) { return v + ' mm/s'; } },
    { id: 'spInner', key: 'inner', label: 'spInnerVal', fmt: function (v) { return v + ' mm/s'; } },
    { id: 'spSolid', key: 'solid', label: 'spSolidVal', fmt: function (v) { return v + ' mm/s'; } }
  ];

  function paintRange(el) {
    var min = parseFloat(el.min), max = parseFloat(el.max), v = parseFloat(el.value);
    var pct = max > min ? ((v - min) / (max - min) * 100) : 50;
    el.style.setProperty('--fill', pct + '%');
  }

  function segValueEquals(setting, raw) {
    var cur = S[setting];
    if (typeof cur === 'number') return Math.abs(parseFloat(raw) - cur) < 1e-9;
    return String(raw) === String(cur);
  }

  function refreshSegs() {
    document.querySelectorAll('.seg').forEach(function (group) {
      var setting = group.getAttribute('data-setting');
      if (!setting) return;
      group.querySelectorAll('button').forEach(function (btn) {
        btn.classList.toggle('is-active', segValueEquals(setting, btn.getAttribute('data-val')));
      });
      if (setting === 'supportAngle') {
        group.classList.toggle('is-disabled', !S_TOGGLES.supports);
      }
    });
  }

  function syncControls() {
    SLIDERS.forEach(function (cfg) {
      var el = $(cfg.id);
      el.value = S[cfg.key];
      $(cfg.label).textContent = cfg.fmt(S[cfg.key]);
      paintRange(el);
    });
    $('scale').value = S.scale;
    $('pAdvance').value = S.pressureAdvance;
    $('supportChk').checked = S_TOGGLES.supports;
    $('centerChk').checked = S_TOGGLES.center;
    $('skirtChk').checked = S_TOGGLES.skirt;
    $('zhopChk').checked = S_TOGGLES.zHop;
    refreshSegs();
    document.querySelectorAll('.profileCard').forEach(function (c) {
      c.classList.toggle('is-active', c.getAttribute('data-preset') === S.preset);
    });
    $('presetState').textContent = presetLabel();
    $('exportProfileChip').textContent = presetLabel();
  }

  function applyPreset(name) {
    var p = PRESETS[name];
    if (!p) return;
    S.preset = name;
    PROFILE_KEYS.forEach(function (k) { S[k] = p[k]; });
    syncControls();
    settingsChanged(false);
  }

  document.querySelectorAll('.profileCard').forEach(function (card) {
    card.addEventListener('click', function () { applyPreset(card.getAttribute('data-preset')); });
  });

  document.querySelectorAll('.seg[data-setting]').forEach(function (group) {
    var setting = group.getAttribute('data-setting');
    group.querySelectorAll('button').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var raw = btn.getAttribute('data-val');
        S[setting] = (typeof S[setting] === 'number') ? parseFloat(raw) : raw;
        refreshSegs();
        var isProfileKey = PROFILE_KEYS.indexOf(setting) >= 0;
        settingsChanged(isProfileKey);
        if (setting === 'supportAngle') { /* podpory nie są częścią profilu */ }
      });
    });
  });

  SLIDERS.forEach(function (cfg) {
    var el = $(cfg.id);
    el.addEventListener('input', function () {
      S[cfg.key] = parseFloat(el.value);
      $(cfg.label).textContent = cfg.fmt(S[cfg.key]);
      paintRange(el);
      settingsChanged(true);
    });
  });

  var scaleRepackTimer = null;
  $('scale').addEventListener('input', function () {
    var v = parseFloat(this.value);
    S.scale = isFinite(v) ? v : 100;
    saveSettings();
    if (state.resultBlob && !state.slicing) resetResult();
    if (state.zipMode === 'all') {
      if (scaleRepackTimer) clearTimeout(scaleRepackTimer);
      scaleRepackTimer = setTimeout(function () { rebuildPacked(); }, 300);
    } else {
      updateModelInfo();
    }
    refreshSummaries();
  });

  $('pAdvance').addEventListener('input', function () {
    var v = parseFloat(this.value);
    S.pressureAdvance = isFinite(v) ? Math.max(0, v) : 0;
    settingsChanged(true);
  });

  var TOGGLES = [
    { id: 'supportChk', key: 'supports' },
    { id: 'centerChk', key: 'center' },
    { id: 'skirtChk', key: 'skirt' },
    { id: 'zhopChk', key: 'zHop' }
  ];
  TOGGLES.forEach(function (cfg) {
    $(cfg.id).addEventListener('change', function () {
      S_TOGGLES[cfg.key] = this.checked;
      refreshSegs();
      saveSettings();
      if (state.resultBlob && !state.slicing) resetResult();
      refreshSummaries();
      refreshCTA();
      if (state.model) updateModelInfo();
    });
  });

  /* ---------- podsumowanie + preflight ---------- */
  function refreshSummaries() {
    var chipLayer = $('chipLayer');
    if (chipLayer) chipLayer.textContent = numPL(S.layerHeight) + ' mm · ' + S.walls + ' śc.';
    var chipInfill = $('chipInfill');
    if (chipInfill) chipInfill.textContent = S.infill + '% · ' + (S.infillPattern === 'gyroid' ? 'gyroid' : 'linie');
    var chipTS = $('chipTempSpeed');
    if (chipTS) chipTS.textContent = S.nozzle + '/' + S.bed + '°C · zewn. ' + S.outer;
    var chipSup = $('chipSupports');
    if (chipSup) chipSup.textContent = S_TOGGLES.supports ? ('drzewiaste ON · ' + S.supportAngle + '°') : 'wyłączone';

    var rows = [
      ['Profil', presetLabel()],
      ['Model', !state.model ? '— brak —' : (state.zipMode === 'all'
        ? state.zipBaseName + ' (ZIP ×' + state.packedCount + ' na stole)'
        : state.baseName)],
      ['Warstwa / ścianki', numPL(S.layerHeight) + ' mm · ' + S.walls],
      ['Wypełnienie', S.infill + '% · ' + patternLabel()],
      ['Skóry góra / dół', S.topLayers + ' / ' + S.bottomLayers + ' warstw'],
      ['Temperatury', 'dysza ' + S.nozzle + '°C · stół ' + S.bed + '°C'],
      ['Prędkości (4 typy)', S.outer + ' / ' + S.inner + ' / ' + S.solid + ' / ' + S.speed + ' mm/s'],
      ['Pressure advance', numPL(S.pressureAdvance, 3) + ' mm'],
      ['Skala', S.scale + '%'],
      ['Podpory', S_TOGGLES.supports ? ('drzewiaste od ' + S.supportAngle + '°') : 'wyłączone']
    ];
    var sl = $('summaryList');
    if (sl) {
      sl.innerHTML = rows.map(function (r) {
        return '<div class="srow"><dt>' + escapeHtml(r[0]) + '</dt><dd>' + escapeHtml(String(r[1])) + '</dd></div>';
      }).join('');
    }

    var items = [];
    if (!state.model) {
      items.push({ cls: 'warn', ico: '!', txt: '<b>Brak modelu</b> — wgraj plik w zakładce Model.' });
    } else {
      var d = modelDimsScaled();
      items.push({ cls: 'ok', ico: '✓', txt: '<b>Model wczytany:</b> ' + escapeHtml(state.baseName) + ' · ' + numPL(d.x, 1) + ' × ' + numPL(d.y, 1) + ' × ' + numPL(d.z, 1) + ' mm' });
      if (state.zipMode === 'all' && state.zipPack) {
        if (state.zipPack.fits) {
          items.push({ cls: 'ok', ico: '✓', txt: 'Wszystkie modele (×' + state.packedCount + ') mieszczą się na stole — układ ' +
            numPL(state.zipPack.usedWidth, 0) + ' × ' + numPL(state.zipPack.usedHeight, 0) + ' mm.' });
        } else {
          items.push({ cls: 'err', ico: '×', txt: '<b>Modele nie mieszczą się razem na stole</b> — zmniejsz skalę albo odznacz któryś model w zakładce Model.' });
        }
      } else if (fitsBed(d)) {
        items.push({ cls: 'ok', ico: '✓', txt: 'Mieści się na stole 320 × 320 mm (wys. maks. 385 mm).' });
      } else {
        items.push({ cls: 'err', ico: '×', txt: '<b>Za duży na stół</b> — zmniejsz skalę w Ustawieniach.' });
      }
    }
    items.push({
      cls: 'info', ico: 'i',
      txt: 'Profil <b>' + escapeHtml(presetLabel()) + '</b>: ' + numPL(S.layerHeight) + ' mm · ' + S.walls + ' ścianki · ' + S.infill + '% ' + patternLabel() + '.'
    });
    if (S.topLayers >= 3 && S.bottomLayers >= 3) {
      items.push({ cls: 'ok', ico: '✓', txt: 'Pełne skóry góra/dół (' + S.topLayers + '/' + S.bottomLayers + ') — płaskie powierzchnie będą solidne.' });
    } else {
      items.push({ cls: 'warn', ico: '!', txt: 'Cienkie skóry (' + S.topLayers + '/' + S.bottomLayers + ') — na płaskich powierzchniach może prześwitywać wypełnienie. Zalecane min. 3.' });
    }
    if (S.nozzle >= 240 && S.nozzle <= 252 && S.bed >= 75 && S.bed <= 85) {
      items.push({ cls: 'ok', ico: '✓', txt: 'Temperatury PETG w bezpiecznym zakresie (' + S.nozzle + '°C / ' + S.bed + '°C).' });
    } else {
      items.push({ cls: 'warn', ico: '!', txt: 'Temperatury: dysza ' + S.nozzle + '°C, stół ' + S.bed + '°C — dla PETG zwykle 242–250°C / 75–85°C.' });
    }
    if (S.outer <= 45) {
      items.push({ cls: 'ok', ico: '✓', txt: 'Ścianka zewnętrzna ' + S.outer + ' mm/s — gładka, błyszcząca powierzchnia jak na zdjęciu.' });
    } else {
      items.push({ cls: 'warn', ico: '!', txt: 'Ścianka zewnętrzna ' + S.outer + ' mm/s — powyżej 45 mm/s PETG traci połysk i robią się szczeliny. Zalecane ≤ 40 mm/s.' });
    }
    var pf = $('preflightList');
    if (pf) {
      pf.innerHTML = items.map(function (it) {
        return '<li class="pf-' + it.cls + '"><span class="pf-ico">' + it.ico + '</span><span>' + it.txt + '</span></li>';
      }).join('');
    }
  }

  /* ---------- cięcie ---------- */
  async function doSlice() {
    if (!state.model || state.slicing) return;
    if (packedDoesNotFit()) {
      switchTab('model');
      showError('<b>Modele nie mieszczą się razem na stole.</b><br>Zmniejsz skalę w Ustawieniach albo odznacz któryś model z listy przy ZIP-ie.');
      return;
    }
    hideErrors();
    resetResult();
    state.slicing = true;
    document.body.classList.add('is-slicing');
    $('progressWrap').classList.remove('hidden');
    $('progressFill').style.width = '2%';
    $('progressText').textContent = 'Przygotowywanie warstw…';
    refreshCTA();

    try {
      var result = await NeptuneSlicer.sliceModel(state.model.triangles, {
        layerHeight: parseFloat(S.layerHeight),
        walls: parseInt(S.walls, 10),
        infillPercent: parseInt(S.infill, 10),
        infillPattern: S.infillPattern,
        nozzleTemp: parseInt(S.nozzle, 10),
        bedTemp: parseInt(S.bed, 10),
        printSpeed: parseInt(S.speed, 10),
        outerWallSpeed: parseInt(S.outer, 10),
        innerWallSpeed: parseInt(S.inner, 10),
        solidSpeed: parseInt(S.solid, 10),
        topLayers: parseInt(S.topLayers, 10),
        bottomLayers: parseInt(S.bottomLayers, 10),
        pressureAdvance: parseFloat(S.pressureAdvance || 0),
        brimWidth: parseFloat(S.brimWidth || 0),
        seam: 'rear',
        scale: (state.zipMode === 'all' ? 1 : currentScale()),
        supports: S_TOGGLES.supports,
        supportAngle: parseInt(S.supportAngle, 10),
        center: S_TOGGLES.center,
        skirt: S_TOGGLES.skirt,
        zHop: S_TOGGLES.zHop ? 0.3 : 0
      }, function (done, total) {
        var pct = Math.round(done / total * 100);
        $('progressFill').style.width = Math.max(2, pct) + '%';
        $('progressText').textContent = done === 0
          ? 'Planuję podpory drzewiaste i przygotowuję warstwy…'
          : 'Warstwa ' + done + ' z ' + total + ' (' + pct + '%)…';
        if (state.tab === 'export') {
          $('ctaSub').textContent = $('progressText').textContent;
        }
      });

      $('progressFill').style.width = '100%';
      $('progressText').textContent = 'Gotowe!';

      var blob = new Blob([result.gcode], { type: 'application/octet-stream' });
      state.resultBlob = blob;
      state.resultStats = result.stats;
      state.resultUrl = URL.createObjectURL(blob);
      state.resultName = state.baseName + '.gcode';
      state.resultFile = null;
      try {
        state.resultFile = new File([result.gcode], state.resultName, { type: 'application/octet-stream' });
      } catch (e) { /* starsze przeglądarki bez konstruktora File */ }

      $('statLayers').textContent = result.stats.layers.toLocaleString('pl-PL');
      $('statFilament').textContent = result.stats.filamentGrams.toFixed(1) + ' g';
      $('statTime').textContent = NeptuneSlicer.formatTime(result.stats.printTimeSec);
      $('statSize').textContent = formatBytes(blob.size);

      var supEl = $('statSupports');
      if (result.stats.supportTouchPoints > 0) {
        supEl.innerHTML = '<b>Podpory drzewiaste:</b> ' + result.stats.supportTouchPoints +
          ' punktów styku, ' + result.stats.supportTrunks + ' pni • ok. ' +
          result.stats.supportFilamentGrams.toFixed(1) + ' g filamentu na podpory (już wliczone w zużycie powyżej).';
        supEl.classList.remove('hidden');
      } else {
        supEl.classList.add('hidden');
      }

      var rw = $('resultWarn');
      if (result.stats.warnings && result.stats.warnings.length) {
        rw.innerHTML = result.stats.warnings.map(escapeHtml).join('<br>');
        rw.classList.remove('hidden');
      } else rw.classList.add('hidden');

      $('resultCard').classList.remove('hidden');

      var isIOS = /iP(hone|ad|od)/.test(navigator.userAgent || '') ||
        (navigator.platform === 'MacIntel' && (navigator.maxTouchPoints || 0) > 1);
      var canShareFile = false;
      try {
        canShareFile = !!(state.resultFile && navigator.canShare &&
          navigator.canShare({ files: [state.resultFile] }));
      } catch (e) { canShareFile = false; }
      state.downloadMode = (isIOS && canShareFile) ? 'share' : 'download';
      var dlBtn = $('btnDownload');
      dlBtn.innerHTML = state.downloadMode === 'share'
        ? 'Udostępnij / Zapisz plik .gcode'
        : 'Pobierz plik .gcode';

      $('resultCard').scrollIntoView({ behavior: 'smooth', block: 'start' });
    } catch (err) {
      console.error(err);
      $('progressText').textContent = 'Błąd podczas cięcia.';
      showError('<b>Błąd cięcia.</b><br>' + escapeHtml(err.message || String(err)));
    } finally {
      state.slicing = false;
      document.body.classList.remove('is-slicing');
      refreshCTA();
    }
  }

  $('btnSlice').addEventListener('click', doSlice);

  /* ---------- start ---------- */
  syncControls();
  refreshSummaries();
  refreshCTA();
  switchTab('model');
})();
