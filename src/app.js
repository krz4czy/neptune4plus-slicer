/* Neptune Slicer — UI (iPhone-first). Logika cięcia: slicer.js (NeptuneSlicer). */
(function () {
  'use strict';

  var $ = function (id) { return document.getElementById(id); };

  var state = {
    model: null,          // {triangles, triangleCount, format}
    bbox: null,
    baseName: 'model',
    zipCandidates: [],    // [{name, size, kind:'stl'|'3mf', entry}]
    resultBlob: null,
    resultUrl: null,
    resultName: '',
    resultFile: null,     // File (blob) do Web Share na iOS
    downloadMode: 'download', // 'download' | 'share' (iOS: udostepnianie zamiast <a download>)
    view: { az: 0.75, el: 0.55 }
  };

  /* ---------- pomocnicze ---------- */
  function formatBytes(bytes) {
    if (bytes < 1024) return bytes + ' B';
    if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
    return (bytes / 1024 / 1024).toFixed(2) + ' MB';
  }
  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function showError(html) {
    var box = $('errorBox');
    box.innerHTML = html;
    box.classList.remove('hidden');
  }
  function hideError() { $('errorBox').classList.add('hidden'); }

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
    var v = parseFloat($('scale').value);
    if (!isFinite(v) || v <= 0) return 1;
    return Math.min(3, Math.max(0.05, v / 100));
  }

  /* ---------- informacja o modelu ---------- */
  function updateModelInfo() {
    if (!state.model) return;
    var b = state.bbox;
    var s = currentScale();
    var x = b.sizeX * s, y = b.sizeY * s, z = b.sizeZ * s;
    var volCm3 = NeptuneSlicer.meshVolume(state.model.triangles) * Math.pow(s, 3) / 1000;
    var gramsSolid = volCm3 * 1.27;
    $('modelInfo').innerHTML =
      '📐 Wymiary: <b>' + x.toFixed(1) + ' × ' + y.toFixed(1) + ' × ' + z.toFixed(1) + ' mm</b><br>' +
      'Trójkąty: <b>' + state.model.triangleCount.toLocaleString('pl-PL') + '</b> • Format: <b>' +
      escapeHtml((state.model.format || '').toUpperCase()) + '</b><br>' +
      'Objętość bryły: <b>' + volCm3.toFixed(1) + ' cm³</b> (100% lite = ok. ' + gramsSolid.toFixed(0) + ' g PETG)';

    var warn = $('modelWarn');
    if (x > 320 || y > 320 || z > 385) {
      warn.innerHTML = '⚠️ <b>Za duży na stół!</b> Model ma ' + x.toFixed(1) + ' × ' + y.toFixed(1) +
        ' × ' + z.toFixed(1) + ' mm, a Neptune 4 Plus ma stół 320×320 mm i wysokość 385 mm. ' +
        'Zmniejsz skalę (pole „Skala modelu”) — np. do ' +
        Math.floor(Math.min(320 / b.sizeX, 320 / b.sizeY, 385 / b.sizeZ) * 100) + '%.';
      warn.classList.remove('hidden');
    } else {
      warn.classList.add('hidden');
    }
  }

  /* ---------- podgląd 3D (canvas 2D, obracanie palcem) ---------- */
  var canvas = $('previewCanvas');
  var ctx = canvas.getContext('2d');

  function drawPreview() {
    if (!state.model) return;
    var tris = state.model.triangles;
    var b = state.bbox;
    var dpr = Math.min(2, window.devicePixelRatio || 1);
    var W = canvas.clientWidth || 320, H = 240;
    canvas.width = W * dpr; canvas.height = H * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);

    var cx = (b.minX + b.maxX) / 2, cy = (b.minY + b.maxY) / 2, cz = (b.minZ + b.maxZ) / 2;
    var diag = Math.sqrt(b.sizeX * b.sizeX + b.sizeY * b.sizeY + b.sizeZ * b.sizeZ) || 1;
    var scale = Math.min(W, H) * 0.92 / diag;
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

    // ramka "stołu" pod modelem (podgląd: tylko obramowanie wokół modelu,
    // pełne 320x320 sprawiłoby, że model byłby niewidoczny)
    var half = Math.max(b.sizeX, b.sizeY) * 0.78 + 4;
    var bedZ = b.minZ;
    var corners = [
      proj(cx - half, cy - half, bedZ), proj(cx + half, cy - half, bedZ),
      proj(cx + half, cy + half, bedZ), proj(cx - half, cy + half, bedZ)
    ];
    ctx.strokeStyle = 'rgba(255,122,26,0.55)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(corners[0][0], corners[0][1]);
    for (var c = 1; c < 4; c++) ctx.lineTo(corners[c][0], corners[c][1]);
    ctx.closePath();
    ctx.stroke();

    // siatka modelu (próbkowanie dla wydajności na telefonie)
    var nTri = state.model.triangleCount;
    var stride = Math.max(1, Math.ceil(nTri / 5000));
    ctx.strokeStyle = 'rgba(190,210,255,0.28)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (var i = 0; i < nTri; i += stride) {
      var o = i * 9;
      var p0 = proj(tris[o], tris[o + 1], tris[o + 2]);
      var p1 = proj(tris[o + 3], tris[o + 4], tris[o + 5]);
      var p2 = proj(tris[o + 6], tris[o + 7], tris[o + 8]);
      ctx.moveTo(p0[0], p0[1]); ctx.lineTo(p1[0], p1[1]);
      ctx.moveTo(p1[0], p1[1]); ctx.lineTo(p2[0], p2[1]);
      ctx.moveTo(p2[0], p2[1]); ctx.lineTo(p0[0], p0[1]);
    }
    ctx.stroke();
  }

  var dragging = false, lastX = 0, lastY = 0;
  canvas.addEventListener('pointerdown', function (e) {
    dragging = true; lastX = e.clientX; lastY = e.clientY;
    canvas.setPointerCapture(e.pointerId);
  });
  canvas.addEventListener('pointermove', function (e) {
    if (!dragging) return;
    state.view.az += (e.clientX - lastX) * 0.01;
    state.view.el = Math.max(-1.3, Math.min(1.3, state.view.el + (e.clientY - lastY) * 0.01));
    lastX = e.clientX; lastY = e.clientY;
    drawPreview();
  });
  ['pointerup', 'pointercancel'].forEach(function (ev) {
    canvas.addEventListener(ev, function () { dragging = false; });
  });
  window.addEventListener('resize', function () { if (state.model) drawPreview(); });

  /* ---------- ustawianie modelu ---------- */
  function setupModel(parsed, displayName) {
    state.model = parsed;
    state.bbox = NeptuneSlicer.computeBBox(parsed.triangles);
    state.baseName = sanitizeBaseName(displayName || 'model');
    canvas.classList.remove('hidden');
    $('previewHint').classList.remove('hidden');
    $('modelInfoBox').classList.remove('hidden');
    updateModelInfo();
    // podgląd po chwili — canvas musi mieć już layout (clientWidth)
    requestAnimationFrame(drawPreview);
    $('btnSlice').disabled = false;
  }

  function resetResult() {
    $('resultCard').classList.add('hidden');
    $('statSupports').classList.add('hidden');
    $('progressWrap').classList.add('hidden');
    if (state.resultUrl) { URL.revokeObjectURL(state.resultUrl); state.resultUrl = null; }
    state.resultBlob = null;
    state.resultFile = null;
    state.downloadMode = 'download';
    var dlBtnReset = $('btnDownload');
    if (dlBtnReset) dlBtnReset.innerHTML = '⬇️&nbsp; Pobierz plik .gcode';
  }

  /* Pobieranie pliku wynikowego.
     UWAGA iOS: Safari nie obsluguje rzetelnie <a download> z blobem
     (przy text/plain otwiera podglad zamiast pobrac), dlatego:
     - na iOS glowny przycisk wywoluje Web Share z plikiem („Zapisz w Plikach”),
     - na innych platformach programowy klik w <a> ze swiezym blob URL,
     - zawsze dostepny jest przycisk podgladu jako droga ratunkowa. */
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

  $('btnDownload').addEventListener('click', function () {
    if (!state.resultBlob) return;
    if (state.downloadMode === 'share' && state.resultFile && navigator.share) {
      var sharePromise;
      try {
        sharePromise = navigator.share({
          files: [state.resultFile],
          title: state.resultName || 'model.gcode'
        });
      } catch (err) {
        triggerBrowserDownload();
        return;
      }
      if (sharePromise && sharePromise.catch) {
        sharePromise.catch(function (err) {
          if (!err || err.name !== 'AbortError') triggerBrowserDownload();
        });
      }
      return;
    }
    triggerBrowserDownload();
  });

  $('btnOpenGcode').addEventListener('click', function () {
    if (!state.resultBlob) return;
    if (!state.resultUrl) state.resultUrl = URL.createObjectURL(state.resultBlob);
    var w = window.open(state.resultUrl, '_blank');
    if (!w) window.location.href = state.resultUrl;
  });

  /* ---------- wczytywanie plików (dowolne rozszerzenie) ---------- */
  async function handleFile(file) {
    hideError();
    resetResult();
    $('fileCard').classList.remove('hidden');
    $('zipSelectWrap').classList.add('hidden');
    $('fileName').textContent = file.name || '(plik bez nazwy)';
    $('fileMeta').innerHTML = 'Rozmiar: ' + formatBytes(file.size) + ' • analizuję zawartość…';
    $('modelInfoBox').classList.add('hidden');
    $('modelWarn').classList.add('hidden');
    canvas.classList.add('hidden');
    $('previewHint').classList.add('hidden');
    state.model = null;
    $('btnSlice').disabled = true;

    try {
      var buf = await file.arrayBuffer();
      var detected = NeptuneSlicer.detectFileType(buf);
      $('fileMeta').innerHTML = 'Rozmiar: ' + formatBytes(file.size) + ' • Wykryto: ' + detectLabel(detected);

      if (detected === 'zip') {
        await handleZip(buf, file);
        return;
      }
      // STL albo plik o dziwnym rozszerzeniu — parsujemy po zawartości
      var parsed = NeptuneSlicer.parseSTL(buf);
      setupModel(parsed, file.name);
    } catch (err) {
      console.error(err);
      showError('<b>Nie udało się wczytać pliku.</b><br>' + escapeHtml(err.message || String(err)) +
        '<br><br>Sprawdź: czy to na pewno model STL albo ZIP z modelem w środku? ' +
        'Jeśli plik jest duży z Thingiverse/Printables, wypakuj go najpierw (ZIP też powinien zadziałać automatycznie).');
    }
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

    // brak .stl po nazwie? sprawdź zawartość pozostałych plików (dowolne rozszerzenie!)
    if (!candidates.length) {
      for (var j = 0; j < others.length && j < 60; j++) {
        try {
          var ebuf = await others[j].entry.async('arraybuffer');
          var t = NeptuneSlicer.detectFileType(ebuf);
          if (t === 'stl-binary' || t === 'stl-ascii') {
            candidates.push({ name: others[j].name, kind: 'stl', entry: others[j].entry });
          }
        } catch (e) { /* pomijamy pliki, ktorych nie da sie odczytac */ }
      }
    }
    candidates = candidates.concat(others.filter(function (o) { return o.kind === '3mf'; }));

    if (!candidates.length) {
      var names = entries.slice(0, 10).map(function (e) { return escapeHtml(e.name); }).join(', ');
      throw new Error('W tym ZIP-ie nie znalazłem modelu STL. Zawartość: ' + names +
        (entries.length > 10 ? '…' : '') + '.');
    }

    // rozmiar kazdego kandydata (JSZip trzyma _data.uncompressedSize)
    for (var k = 0; k < candidates.length; k++) {
      var d = candidates[k].entry._data;
      candidates[k].size = d && d.uncompressedSize ? d.uncompressedSize : 0;
    }
    candidates.sort(function (a, b) { return b.size - a.size; });
    state.zipCandidates = candidates;
    state.baseName = sanitizeBaseName(file.name);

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
        '<br>Największy model zostanie pocięty jako pierwszy — możesz wybrać inny z listy powyżej.';
    } else {
      $('fileMeta').innerHTML = 'Rozmiar: ' + formatBytes(file.size) + ' • Wykryto: ' + detectLabel('zip') +
        '<br>W środku: <b>' + escapeHtml(candidates[0].name) + '</b>';
    }
    await loadZipCandidate(0);
  }

  async function loadZipCandidate(index) {
    var cand = state.zipCandidates[index];
    if (!cand) return;
    hideError();
    try {
      var buf = await cand.entry.async('arraybuffer');
      var parsed;
      if (cand.kind === '3mf') {
        var xml = new TextDecoder('utf-8').decode(buf);
        parsed = NeptuneSlicer.parse3MF(xml);
      } else {
        parsed = NeptuneSlicer.parseSTL(buf);
      }
      setupModel(parsed, cand.name);
    } catch (err) {
      console.error(err);
      showError('<b>Nie udało się otworzyć pliku z ZIP-a.</b><br>' + escapeHtml(err.message || String(err)));
    }
  }

  $('stlSelect').addEventListener('change', function () {
    loadZipCandidate(parseInt(this.value, 10) || 0);
  });

  /* ---------- wybór plików: główny przycisk BEZ accept (iOS!) ---------- */
  $('btnPickAny').addEventListener('click', function () { $('fileAny').click(); });
  $('btnPickZip').addEventListener('click', function () { $('fileZip').click(); });

  $('fileAny').addEventListener('change', function () {
    if (this.files && this.files.length) handleFile(this.files[0]);
    this.value = '';
  });
  $('fileZip').addEventListener('change', function () {
    if (this.files && this.files.length) handleFile(this.files[0]);
    this.value = '';
  });

  var dz = $('dropZone');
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

  /* ---------- model testowy (kostka z otworem) — bez pliku ---------- */
  $('btnDemo').addEventListener('click', function () {
    function box(x0, y0, z0, x1, y1, z1) {
      var c = [[x0,y0,z0],[x1,y0,z0],[x1,y1,z0],[x0,y1,z0],[x0,y0,z1],[x1,y0,z1],[x1,y1,z1],[x0,y1,z1]];
      var f = [[0,2,1],[0,3,2],[4,5,6],[4,6,7],[0,1,5],[0,5,4],[1,2,6],[1,6,5],[2,3,7],[2,7,6],[3,0,4],[3,4,7]];
      var t = [];
      f.forEach(function (fc) { fc.forEach(function (ix) { t.push(c[ix][0], c[ix][1], c[ix][2]); }); });
      return t;
    }
    hideError();
    resetResult();
    $('fileCard').classList.remove('hidden');
    $('zipSelectWrap').classList.add('hidden');
    $('fileName').textContent = 'kostka-testowa.stl (wbudowany)';
    $('fileMeta').innerHTML = 'Rozmiar: — • Wykryto: ' + detectLabel('stl-binary');
    setupModel({ triangles: new Float32Array(box(0, 0, 0, 30, 30, 20)), triangleCount: 12, format: 'binary' },
      'kostka-testowa.stl');
  });

  /* ---------- presety i slidery ---------- */
  var PRESETS = {
    standard: { layerHeight: '0.2', walls: '3', infill: 15, infillPattern: 'gyroid', nozzle: 245, bed: 80, speed: 80, outer: 45, inner: 65, solid: 60, top: '3', bottom: '3', ka: 0.045, brim: '0' },
    mocny:    { layerHeight: '0.2', walls: '4', infill: 30, infillPattern: 'gyroid', nozzle: 247, bed: 80, speed: 65, outer: 40, inner: 55, solid: 50, top: '4', bottom: '4', ka: 0.05, brim: '0' },
    szybki:   { layerHeight: '0.28', walls: '2', infill: 10, infillPattern: 'rectilinear', nozzle: 243, bed: 75, speed: 100, outer: 50, inner: 80, solid: 75, top: '2', bottom: '2', ka: 0.04, brim: '0' },
    dokladny: { layerHeight: '0.12', walls: '3', infill: 20, infillPattern: 'gyroid', nozzle: 242, bed: 80, speed: 60, outer: 35, inner: 50, solid: 45, top: '4', bottom: '4', ka: 0.04, brim: '0' }
  };

  function refreshSliderLabels() {
    $('infillVal').textContent = $('infill').value + '%';
    $('nozzleVal').textContent = $('nozzle').value + '°C';
    $('bedVal').textContent = $('bed').value + '°C';
    $('speedVal').textContent = $('speed').value + ' mm/s';
    if ($('spOuterVal')) $('spOuterVal').textContent = $('spOuter').value + ' mm/s';
    if ($('spInnerVal')) $('spInnerVal').textContent = $('spInner').value + ' mm/s';
    if ($('spSolidVal')) $('spSolidVal').textContent = $('spSolid').value + ' mm/s';
  }
  function applyPreset(name) {
    var p = PRESETS[name];
    if (!p) return;
    $('layerHeight').value = p.layerHeight;
    $('walls').value = String(p.walls);
    $('infill').value = p.infill;
    if (p.infillPattern) $('infillPattern').value = p.infillPattern;
    $('nozzle').value = p.nozzle;
    $('bed').value = p.bed;
    $('speed').value = p.speed;
    if ($('spOuter')) { $('spOuter').value = p.outer; $('spInner').value = p.inner; $('spSolid').value = p.solid; }
    if ($('topLayers')) { $('topLayers').value = p.top; $('bottomLayers').value = p.bottom; }
    if ($('pAdvance')) { $('pAdvance').value = p.ka; $('brimWidth').value = p.brim; }
    refreshSliderLabels();
  }
  $('preset').addEventListener('change', function () { applyPreset(this.value); });
  ['infill', 'nozzle', 'bed', 'speed', 'spOuter', 'spInner', 'spSolid', 'pAdvance'].forEach(function (id) {
    $(id).addEventListener('input', function () {
      refreshSliderLabels();
      $('preset').value = 'custom';
    });
  });
  ['layerHeight', 'walls', 'infillPattern', 'topLayers', 'bottomLayers', 'brimWidth'].forEach(function (id) {
    $(id).addEventListener('change', function () { $('preset').value = 'custom'; });
  });
  $('scale').addEventListener('input', updateModelInfo);
  $('supportChk').addEventListener('change', function () {
    $('supportAngle').disabled = !this.checked;
    $('preset').value = 'custom';
  });
  $('supportAngle').addEventListener('change', function () { $('preset').value = 'custom'; });
  refreshSliderLabels();

  /* ---------- cięcie ---------- */
  $('btnSlice').addEventListener('click', async function () {
    if (!state.model) return;
    hideError();
    resetResult();
    var btn = $('btnSlice');
    btn.disabled = true;
    btn.textContent = '⏳ Tnię model…';
    $('progressWrap').classList.remove('hidden');
    $('progressFill').style.width = '2%';
    $('progressText').textContent = 'Przygotowywanie warstw…';

    try {
      var result = await NeptuneSlicer.sliceModel(state.model.triangles, {
        layerHeight: parseFloat($('layerHeight').value),
        walls: parseInt($('walls').value, 10),
        infillPercent: parseInt($('infill').value, 10),
        infillPattern: $('infillPattern').value,
        nozzleTemp: parseInt($('nozzle').value, 10),
        bedTemp: parseInt($('bed').value, 10),
        printSpeed: parseInt($('speed').value, 10),
        outerWallSpeed: parseInt($('spOuter').value, 10),
        innerWallSpeed: parseInt($('spInner').value, 10),
        solidSpeed: parseInt($('spSolid').value, 10),
        topLayers: parseInt($('topLayers').value, 10),
        bottomLayers: parseInt($('bottomLayers').value, 10),
        pressureAdvance: parseFloat($('pAdvance').value || 0),
        brimWidth: parseFloat($('brimWidth').value || 0),
        seam: 'rear',
        scale: currentScale(),
        supports: $('supportChk').checked,
        supportAngle: parseInt($('supportAngle').value, 10),
        center: $('centerChk').checked,
        skirt: $('skirtChk').checked,
        zHop: $('zhopChk').checked ? 0.3 : 0
      }, function (done, total) {
        var pct = Math.round(done / total * 100);
        $('progressFill').style.width = Math.max(2, pct) + '%';
        $('progressText').textContent = done === 0
          ? 'Planuję podpory drzewiaste i przygotowuję warstwy…'
          : 'Warstwa ' + done + ' z ' + total + ' (' + pct + '%)…';
      });

      $('progressFill').style.width = '100%';
      $('progressText').textContent = 'Gotowe! 🎉';

      // application/octet-stream: Safari przy text/plain otwiera podglad bloba
      // zamiast pobrac plik — octet-stream wymusza prawdziwe pobranie/zapis.
      var blob = new Blob([result.gcode], { type: 'application/octet-stream' });
      state.resultBlob = blob;
      state.resultUrl = URL.createObjectURL(blob);
      state.resultName = state.baseName + '.gcode';
      state.resultFile = null;
      try {
        state.resultFile = new File([result.gcode], state.resultName, { type: 'application/octet-stream' });
      } catch (e) { /* starsze przegladarki bez konstruktora File */ }

      $('statLayers').textContent = result.stats.layers.toLocaleString('pl-PL');
      $('statFilament').textContent = result.stats.filamentGrams.toFixed(1) + ' g';
      $('statTime').textContent = NeptuneSlicer.formatTime(result.stats.printTimeSec);
      $('statSize').textContent = formatBytes(blob.size);

      var supEl = $('statSupports');
      if (result.stats.supportTouchPoints > 0) {
        supEl.innerHTML = '🌳 <b>Podpory drzewiaste:</b> ' + result.stats.supportTouchPoints +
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

      // Na iOS Safari pobieranie blobow przez <a download> nie dziala niezawodnie,
      // wiec tam glowny przycisk udostepnia plik (systemowe „Zapisz w Plikach”).
      var isIOS = /iP(hone|ad|od)/.test(navigator.userAgent || '') ||
        (navigator.platform === 'MacIntel' && (navigator.maxTouchPoints || 0) > 1);
      var canShareFile = false;
      try {
        canShareFile = !!(state.resultFile && navigator.canShare &&
          navigator.canShare({ files: [state.resultFile] }));
      } catch (e) { canShareFile = false; }
      state.downloadMode = (isIOS && canShareFile) ? 'share' : 'download';
      $('btnDownload').innerHTML = state.downloadMode === 'share'
        ? '↗️&nbsp; Zapisz plik .gcode (udostępnij)'
        : '⬇️&nbsp; Pobierz plik .gcode';

      $('resultCard').scrollIntoView({ behavior: 'smooth', block: 'start' });
    } catch (err) {
      console.error(err);
      $('progressText').textContent = 'Błąd podczas cięcia.';
      showError('<b>Błąd cięcia.</b><br>' + escapeHtml(err.message || String(err)));
    } finally {
      btn.disabled = false;
      btn.innerHTML = '✂️&nbsp; Tnij model';
    }
  });
})();
