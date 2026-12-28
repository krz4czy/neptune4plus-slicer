/*
 * NeptuneSlicer — slicer STL -> G-code dzialajacy w 100% po stronie przegladarki.
 * Przeznaczony glownie dla Elegoo Neptune 4 Plus (Klipper, stol 320x320x385),
 * filament PETG, dysza 0.4 mm.
 *
 * Uzycie (Node lub przegladarka):
 *   var model = NeptuneSlicer.parseSTL(arrayBuffer);
 *   var result = await NeptuneSlicer.sliceModel(model.triangles, opts, onProgress);
 *   // result.gcode (string), result.stats {...}
 */
(function (global) {
  'use strict';

  var FILAMENT_AREA = Math.PI * Math.pow(1.75 / 2, 2); // mm^2, filament 1.75 mm
  var PETG_DENSITY = 1.27; // g/cm^3

  /* ------------------------------------------------------------------ */
  /* Wykrywanie typu pliku PO ZAWARTOSCI (nie po rozszerzeniu).        */
  /* Dzieki temu dziala plik .stl nazwany np. .txt albo bez rozszerzenia */
  /* ------------------------------------------------------------------ */
  function detectFileType(buffer) {
    if (!buffer || buffer.byteLength < 4) return 'unknown';
    var b = new Uint8Array(buffer);
    // ZIP / 3MF: "PK\x03\x04"
    if (b[0] === 0x50 && b[1] === 0x4b && b[2] === 0x03 && b[3] === 0x04) return 'zip';
    // ASCII STL zaczyna sie od "solid"
    var head = '';
    var n = Math.min(64, b.length);
    for (var i = 0; i < n; i++) head += String.fromCharCode(b[i]);
    if (/^\s*solid\b/.test(head) && /facet|vertex|endsolid/.test(
      head + asciiSnippet(buffer, 8192))) return 'stl-ascii';
    // Binarny STL: uint32 w bajtach 80..83 = liczba trojkatow i rozmiar sie zgadza
    if (buffer.byteLength >= 84) {
      var dv = new DataView(buffer);
      var count = dv.getUint32(80, true);
      if (count > 0 && 84 + count * 50 === buffer.byteLength) return 'stl-binary';
    }
    return 'unknown';
  }

  function asciiSnippet(buffer, maxBytes) {
    var b = new Uint8Array(buffer.slice(0, Math.min(maxBytes, buffer.byteLength)));
    var s = '';
    var step = 997; // tanie pobranie probek z calego poczatku pliku
    for (var i = 0; i < b.length; i += step) s += String.fromCharCode(b[i]);
    return s;
  }

  /* ------------------------------------------------------------------ */
  /* Parsowanie STL (binarny i ASCII) -> Float32Array [x,y,z, x,y,z...] */
  /* ------------------------------------------------------------------ */
  // Odrzuca trojkaty z wartosciami NaN/nieskonczonosc (zdarzaja sie w plikach z internetu)
  function sanitizeTriangles(tris) {
    var out = [];
    for (var i = 0; i + 8 < tris.length; i += 9) {
      var ok = true;
      for (var v = 0; v < 9; v++) {
        if (!isFinite(tris[i + v])) { ok = false; break; }
      }
      if (ok) for (var w = 0; w < 9; w++) out.push(tris[i + w]);
    }
    return new Float32Array(out);
  }

  function parseSTL(buffer) {
    var type = detectFileType(buffer);
    if (type === 'stl-binary') return finishParse(parseBinarySTL(buffer));
    if (type === 'stl-ascii') return finishParse(parseAsciiSTL(buffer));

    // Ostatnia nadzieja: jesli rozmiar pasuje do binarnego STL.
    if (buffer.byteLength >= 84) {
      var dv = new DataView(buffer);
      var count = dv.getUint32(80, true);
      if (count > 0 && 84 + count * 50 === buffer.byteLength) {
        return finishParse(parseBinarySTL(buffer));
      }
    }
    // ASCII moze miec np. BOM albo spacje na poczatku — sprobuj mimo wykrywania.
    var text = new TextDecoder('utf-8', { fatal: false }).decode(buffer.slice(0, 65536));
    if (/facet\s+normal/i.test(text)) return finishParse(parseAsciiSTL(buffer));

    throw new Error('Nie rozpoznano pliku jako STL. Upewnij sie, ze plik jest modelem STL ' +
      '(binarnym lub ASCII) albo plikiem ZIP z modelem STL w srodku.');
  }

  function finishParse(model) {
    model.triangles = sanitizeTriangles(model.triangles);
    model.triangleCount = model.triangles.length / 9;
    if (model.triangleCount === 0) throw new Error('Plik STL nie zawiera zadnych poprawnych trojkatow.');
    return model;
  }

  function parseBinarySTL(buffer) {
    var dv = new DataView(buffer);
    var count = dv.getUint32(80, true);
    var out = new Float32Array(count * 9);
    var off = 84;
    for (var i = 0; i < count; i++) {
      // pomin normalna (3 floaty), potem 3 wierzcholki, potem 2 bajty atrybutow
      for (var v = 0; v < 9; v++) {
        out[i * 9 + v] = dv.getFloat32(off + 12 + v * 4, true);
      }
      off += 50;
    }
    return { triangles: out, triangleCount: count, format: 'binary' };
  }

  function parseAsciiSTL(buffer) {
    var text = new TextDecoder('utf-8', { fatal: false }).decode(buffer);
    var re = /vertex\s+([-+0-9.eE]+)\s+([-+0-9.eE]+)\s+([-+0-9.eE]+)/g;
    var vals = [];
    var m;
    while ((m = re.exec(text)) !== null) {
      vals.push(parseFloat(m[1]), parseFloat(m[2]), parseFloat(m[3]));
    }
    if (vals.length < 9 || vals.length % 9 !== 0) {
      throw new Error('Plik ASCII STL wyglada na uszkodzony (nie znaleziono kompletnych trojkatow).');
    }
    return {
      triangles: new Float32Array(vals),
      triangleCount: vals.length / 9,
      format: 'ascii'
    };
  }

  /* ------------------------------------------------------------------ */
  /* Geometria pomocnicza                                                */
  /* ------------------------------------------------------------------ */
  function computeBBox(tris) {
    var minX = Infinity, minY = Infinity, minZ = Infinity;
    var maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    for (var i = 0; i < tris.length; i += 3) {
      var x = tris[i], y = tris[i + 1], z = tris[i + 2];
      if (x < minX) minX = x; if (x > maxX) maxX = x;
      if (y < minY) minY = y; if (y > maxY) maxY = y;
      if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
    }
    return {
      minX: minX, minY: minY, minZ: minZ,
      maxX: maxX, maxY: maxY, maxZ: maxZ,
      sizeX: maxX - minX, sizeY: maxY - minY, sizeZ: maxZ - minZ
    };
  }

  // Objetosc siatki (z twierdzenia o dywergencji) — do szacowania zuzycia filamentu.
  function meshVolume(tris) {
    var vol = 0;
    for (var i = 0; i < tris.length; i += 9) {
      var ax = tris[i], ay = tris[i + 1], az = tris[i + 2];
      var bx = tris[i + 3], by = tris[i + 4], bz = tris[i + 5];
      var cx = tris[i + 6], cy = tris[i + 7], cz = tris[i + 8];
      var crossX = by * cz - bz * cy;
      var crossY = bz * cx - bx * cz;
      var crossZ = bx * cy - by * cx;
      vol += (ax * crossX + ay * crossY + az * crossZ) / 6;
    }
    return Math.abs(vol);
  }

  function signedArea(pts) {
    var a = 0;
    for (var i = 0; i < pts.length; i++) {
      var p = pts[i], q = pts[(i + 1) % pts.length];
      a += p[0] * q[1] - q[0] * p[1];
    }
    return a / 2;
  }

  function pointInPolygon(x, y, pts) {
    var inside = false;
    for (var i = 0, j = pts.length - 1; i < pts.length; j = i++) {
      var xi = pts[i][0], yi = pts[i][1];
      var xj = pts[j][0], yj = pts[j][1];
      var intersect = ((yi > y) !== (yj > y)) &&
        (x < (xj - xi) * (y - yi) / (yj - yi) + xi);
      if (intersect) inside = !inside;
    }
    return inside;
  }

  function dist2(ax, ay, bx, by) {
    var dx = ax - bx, dy = ay - by;
    return dx * dx + dy * dy;
  }

  /* Offset wielokata: shrink > 0 = do srodka, shrink < 0 = na zewnatrz. */
  /* Zaklada wielokat prosty; zwraca null, gdy offset sie "zapada".     */
  function offsetLoop(inputPts, shrink) {
    var pts = inputPts.slice();
    if (signedArea(pts) < 0) pts.reverse(); // normalizacja: CCW (pole dodatnie)
    var origArea = signedArea(pts);
    var n = pts.length;
    if (n < 3) return null;

    // Linie przesunietych krawedzi (punkt startowy + kierunek)
    var starts = new Array(n), dirs = new Array(n);
    for (var i = 0; i < n; i++) {
      var p = pts[i], q = pts[(i + 1) % n];
      var dx = q[0] - p[0], dy = q[1] - p[1];
      var len = Math.sqrt(dx * dx + dy * dy) || 1;
      var ux = dx / len, uy = dy / len;
      // lewa normalna (do srodka dla CCW)
      starts[i] = [p[0] - uy * shrink, p[1] + ux * shrink];
      dirs[i] = [ux, uy];
    }

    var out = [];
    var maxMiter = Math.max(Math.abs(shrink) * 2.5, Math.abs(shrink) + 0.5);
    for (var k = 0; k < n; k++) {
      var prev = (k - 1 + n) % n;
      var P = starts[prev], U = dirs[prev];
      var Q = starts[k], V = dirs[k];
      var denom = U[0] * V[1] - U[1] * V[0]; // cross(U,V)
      var vx = pts[k][0], vy = pts[k][1];
      var ix, iy;
      if (Math.abs(denom) < 1e-9) {
        ix = Q[0]; iy = Q[1];
      } else {
        var t = ((Q[0] - P[0]) * V[1] - (Q[1] - P[1]) * V[0]) / denom;
        ix = P[0] + U[0] * t;
        iy = P[1] + U[1] * t;
      }
      // Przy ostrych katach przytnij miter, zeby nie powstawaly kolce.
      var mx = ix - vx, my = iy - vy;
      var mLen = Math.sqrt(mx * mx + my * my);
      if (mLen > maxMiter && mLen > 0) {
        ix = vx + mx / mLen * maxMiter;
        iy = vy + my / mLen * maxMiter;
      }
      if (out.length === 0 || dist2(ix, iy, out[out.length - 1][0], out[out.length - 1][1]) > 0.0004) {
        out.push([ix, iy]);
      }
    }
    if (out.length < 3) return null;
    var area = signedArea(out);
    if (shrink > 0 && (area <= 0 || area > origArea + 1e-6)) return null;
    if (shrink < 0 && area < origArea - 1e-6) return null;
    return out;
  }

  function simplifyLoop(pts) {
    // 1) usun punkty bliskie poprzednim
    var cleaned = [];
    for (var i = 0; i < pts.length; i++) {
      var p = pts[i];
      if (cleaned.length === 0 ||
          dist2(p[0], p[1], cleaned[cleaned.length - 1][0], cleaned[cleaned.length - 1][1]) > 0.0009) {
        cleaned.push(p);
      }
    }
    if (cleaned.length > 1 &&
        dist2(cleaned[0][0], cleaned[0][1],
              cleaned[cleaned.length - 1][0], cleaned[cleaned.length - 1][1]) <= 0.0009) {
      cleaned.pop();
    }
    // 2) usun punkty wspol-liniowe (zostawia tylko koraki kierunkow)
    var result = [];
    var n = cleaned.length;
    for (var k = 0; k < n; k++) {
      var prev = cleaned[(k - 1 + n) % n];
      var cur = cleaned[k];
      var next = cleaned[(k + 1) % n];
      var ax = cur[0] - prev[0], ay = cur[1] - prev[1];
      var bx = next[0] - cur[0], by = next[1] - cur[1];
      var cross = ax * by - ay * bx;
      var dot = ax * bx + ay * by;
      var la = Math.sqrt(ax * ax + ay * ay), lb = Math.sqrt(bx * bx + by * by);
      if (la * lb > 0 && Math.abs(cross) / (la * lb) < 0.02 && dot > 0) continue;
      result.push(cur);
    }
    return result.length >= 3 ? result : cleaned;
  }

  /* ------------------------------------------------------------------ */
  /* Lancuchowanie odcinkow z przekroju w petle                         */
  /* ------------------------------------------------------------------ */
  function chainSegments(segments) {
    var GRID = 20; // 0.05 mm
    var map = new Map();
    function keyOf(x, y) { return Math.round(x * GRID) + ',' + Math.round(y * GRID); }
    function addToMap(idx) {
      var s = segments[idx];
      var k1 = keyOf(s[0], s[1]), k2 = keyOf(s[2], s[3]);
      if (!map.has(k1)) map.set(k1, []);
      if (!map.has(k2)) map.set(k2, []);
      map.get(k1).push(idx);
      if (k2 !== k1) map.get(k2).push(idx);
    }
    for (var i = 0; i < segments.length; i++) addToMap(i);

    var used = new Uint8Array(segments.length);
    var loops = [];
    var openPaths = [];

    function findNext(x, y) {
      var gx = Math.round(x * GRID), gy = Math.round(y * GRID);
      var best = -1, bestD = 0.06 * 0.06, bestFlip = false;
      for (var dx = -1; dx <= 1; dx++) {
        for (var dy = -1; dy <= 1; dy++) {
          var arr = map.get((gx + dx) + ',' + (gy + dy));
          if (!arr) continue;
          for (var a = 0; a < arr.length; a++) {
            var idx = arr[a];
            if (used[idx]) continue;
            var s = segments[idx];
            var d1 = dist2(x, y, s[0], s[1]);
            var d2 = dist2(x, y, s[2], s[3]);
            if (d1 < bestD) { bestD = d1; best = idx; bestFlip = false; }
            if (d2 < bestD) { bestD = d2; best = idx; bestFlip = true; }
          }
        }
      }
      return best < 0 ? null : { idx: best, flip: bestFlip };
    }

    for (var s0 = 0; s0 < segments.length; s0++) {
      if (used[s0]) continue;
      used[s0] = 1;
      var seg = segments[s0];
      var pts = [[seg[0], seg[1]], [seg[2], seg[3]]];

      // wydluzenie na koniec
      var guard = segments.length + 5;
      while (guard-- > 0) {
        var end = pts[pts.length - 1];
        if (dist2(end[0], end[1], pts[0][0], pts[0][1]) <= 0.0036) break;
        var nxt = findNext(end[0], end[1]);
        if (!nxt) break;
        used[nxt.idx] = 1;
        var ns = segments[nxt.idx];
        var np = nxt.flip ? [ns[0], ns[1]] : [ns[2], ns[3]];
        pts.push(np);
      }
      // wydluzenie na poczatek
      guard = segments.length + 5;
      while (guard-- > 0) {
        var start = pts[0];
        if (pts.length > 2 &&
            dist2(start[0], start[1], pts[pts.length - 1][0], pts[pts.length - 1][1]) <= 0.0036) break;
        var prv = findNext(start[0], start[1]);
        if (!prv) break;
        used[prv.idx] = 1;
        var ps = segments[prv.idx];
        var pp = prv.flip ? [ps[2], ps[3]] : [ps[0], ps[1]];
        pts.unshift(pp);
      }

      var first = pts[0], last = pts[pts.length - 1];
      var closed = pts.length > 3 && dist2(first[0], first[1], last[0], last[1]) <= 0.0036;
      if (closed) {
        pts.pop();
        var simp = simplifyLoop(pts);
        if (simp.length >= 3 && Math.abs(signedArea(simp)) > 0.01) loops.push(simp);
      } else if (pts.length >= 2) {
        openPaths.push(pts);
      }
    }
    return { loops: loops, openPaths: openPaths };
  }

  /* ------------------------------------------------------------------ */
  /* Wypelnienie (infill) — linie proste przycinane do wielokatow       */
  /* ------------------------------------------------------------------ */
  function clipInfillLine(boundaryLoops, origin, dirU, dirN, nCoord) {
    // linia: punkt = N*nCoord, kierunek U ; szukamy przeciec z krawedziami
    var qx = dirN[0] * nCoord, qy = dirN[1] * nCoord;
    var ts = [];
    for (var li = 0; li < boundaryLoops.length; li++) {
      var poly = boundaryLoops[li];
      for (var i = 0; i < poly.length; i++) {
        var A = poly[i], B = poly[(i + 1) % poly.length];
        var ex = B[0] - A[0], ey = B[1] - A[1];
        var denom = dirU[0] * ey - dirU[1] * ex; // cross(U,E) = -(cross(E,U))
        if (Math.abs(denom) < 1e-12) continue;
        var ax = A[0] - qx, ay = A[1] - qy;
        // Q + tU = A + sE  =>  t = cross(A-Q, E)/cross(U,E), s = cross(A-Q, U)/cross(U,E)
        var t = (ax * ey - ay * ex) / denom;
        var s = (ax * dirU[1] - ay * dirU[0]) / denom;
        if (s >= -1e-9 && s <= 1 + 1e-9) ts.push(t);
      }
    }
    if (ts.length < 2) return [];
    ts.sort(function (a, b) { return a - b; });
    var segs = [];
    for (var k = 0; k + 1 < ts.length; k += 2) {
      var t0 = ts[k], t1 = ts[k + 1];
      if (t1 - t0 < 0.3) continue;
      // lekko skroc na koncach, zeby linie nie wychodzily poza scianki
      var trim = Math.min(0.22, (t1 - t0) * 0.2);
      segs.push([
        [qx + dirU[0] * (t0 + trim), qy + dirU[1] * (t0 + trim)],
        [qx + dirU[0] * (t1 - trim), qy + dirU[1] * (t1 - trim)]
      ]);
    }
    return segs;
  }

  function generateInfill(boundaries, bbox2d, spacing, angleDeg) {
    var rad = angleDeg * Math.PI / 180;
    var U = [Math.cos(rad), Math.sin(rad)];
    var N = [-U[1], U[0]];
    // zakres wspolrzednych prostopadlych
    var corners = [
      [bbox2d.minX, bbox2d.minY], [bbox2d.maxX, bbox2d.minY],
      [bbox2d.minX, bbox2d.maxY], [bbox2d.maxX, bbox2d.maxY]
    ];
    var nMin = Infinity, nMax = -Infinity;
    for (var c = 0; c < corners.length; c++) {
      var v = corners[c][0] * N[0] + corners[c][1] * N[1];
      if (v < nMin) nMin = v;
      if (v > nMax) nMax = v;
    }
    var paths = [];
    var lineIdx = 0;
    // offset linii wyrownany do siatki, zeby warstwy sie nie "bujjaly"
    var start = Math.ceil(nMin / spacing) * spacing;
    for (var nc = start; nc <= nMax; nc += spacing) {
      var segs = clipInfillLine(boundaries, null, U, N, nc);
      // snake: co druga linia odwrotny kierunek przebiegu
      if (lineIdx % 2 === 1) {
        segs.reverse();
        for (var s = 0; s < segs.length; s++) {
          var tmp = segs[s][0]; segs[s][0] = segs[s][1]; segs[s][1] = tmp;
        }
      }
      for (var j = 0; j < segs.length; j++) {
        paths.push({ pts: [segs[j][0], segs[j][1]], closed: false, type: 'infill' });
      }
      lineIdx++;
    }
    return paths;
  }

  /* ------------------------------------------------------------------ */
  /* Glowny slicer                                                       */
  /* ------------------------------------------------------------------ */
  async function sliceModel(inputTris, options, onProgress) {
    var opts = Object.assign({
      layerHeight: 0.2,
      lineWidth: 0.45,
      walls: 3,
      infillPercent: 15,
      solidLayers: 3,
      nozzleTemp: 242,
      bedTemp: 80,
      printSpeed: 50,       // mm/s
      firstLayerSpeed: 25,  // mm/s
      travelSpeed: 150,     // mm/s
      retraction: 0.8,      // mm (direct drive)
      retractSpeed: 35,     // mm/s
      zHop: 0.3,            // mm
      bedX: 320,
      bedY: 320,
      scale: 1.0,
      center: true,
      skirt: true,
      fanOffLayers: 2,
      fanSpeed: 40          // %
    }, options || {});

    var warnings = [];
    var triCount = Math.floor(inputTris.length / 9);
    if (triCount === 0) throw new Error('Model nie zawiera zadnych trojkatow.');

    var bbox = computeBBox(inputTris);
    var scaledSizeX = bbox.sizeX * opts.scale;
    var scaledSizeY = bbox.sizeY * opts.scale;
    var modelHeight = bbox.sizeZ * opts.scale;
    if (scaledSizeX > opts.bedX || scaledSizeY > opts.bedY) {
      warnings.push('UWAGA: model po przeskalowaniu (' +
        scaledSizeX.toFixed(1) + ' x ' + scaledSizeY.toFixed(1) + ' mm) jest wiekszy niz stol ' +
        opts.bedX + 'x' + opts.bedY + ' mm — wydruk zostanie uciety/przesuniety. Zmniejsz skale.');
    }
    if (modelHeight > 385) warnings.push('UWAGA: model jest wyzszy niz 385 mm (maks. wysokosc Neptune 4 Plus).');

    var cx = (bbox.minX + bbox.maxX) / 2;
    var cy = (bbox.minY + bbox.maxY) / 2;
    var offX, offY;
    if (opts.center) {
      offX = opts.bedX / 2 - cx * opts.scale;
      offY = opts.bedY / 2 - cy * opts.scale;
    } else {
      offX = 2 - bbox.minX * opts.scale;
      offY = 2 - bbox.minY * opts.scale;
    }

    // Przeksztalcona kopia trojkatow: skala + wycentrowanie + dno na z=0
    var tris = new Float32Array(inputTris.length);
    var minZof = bbox.minZ;
    for (var i = 0; i < inputTris.length; i += 3) {
      tris[i] = inputTris[i] * opts.scale + offX;
      tris[i + 1] = inputTris[i + 1] * opts.scale + offY;
      tris[i + 2] = (inputTris[i + 2] - minZof) * opts.scale;
    }

    var totalLayers = Math.max(1, Math.ceil(modelHeight / opts.layerHeight - 1e-9));
    var LW = opts.lineWidth;

    // min/max Z per trojkat + sortowanie po minZ (aktywna lista warstw)
    var minZs = new Float32Array(triCount);
    var maxZs = new Float32Array(triCount);
    var order = new Array(triCount);
    for (var ti = 0; ti < triCount; ti++) {
      var b0 = ti * 9;
      var z1 = tris[b0 + 2], z2 = tris[b0 + 5], z3 = tris[b0 + 8];
      minZs[ti] = Math.min(z1, z2, z3);
      maxZs[ti] = Math.max(z1, z2, z3);
      order[ti] = ti;
    }
    order.sort(function (a, b) { return minZs[a] - minZs[b]; });

    /* ---- pisarz G-code ---- */
    var lines = [];
    var E = 0;
    var filamentMm = 0;
    var estTime = 0; // sekundy
    var cur = { x: null, y: null, z: 0 };
    var isRetracted = false;
    var zHopped = false;

    function extrudeTo(x, y, speedMmS) {
      var len = Math.sqrt(dist2(cur.x, cur.y, x, y));
      var de = len * opts.layerHeight * LW / FILAMENT_AREA;
      E += de;
      filamentMm += de;
      estTime += len / speedMmS;
      lines.push('G1 X' + x.toFixed(2) + ' Y' + y.toFixed(2) + ' E' + E.toFixed(5) +
        ' F' + Math.round(speedMmS * 60));
      cur.x = x; cur.y = y;
    }
    function doRetract() {
      if (isRetracted) return;
      E -= opts.retraction;
      lines.push('G1 E' + E.toFixed(5) + ' F' + Math.round(opts.retractSpeed * 60));
      estTime += opts.retraction / opts.retractSpeed;
      isRetracted = true;
    }
    function doUnretract() {
      if (!isRetracted) return;
      E += opts.retraction;
      lines.push('G1 E' + E.toFixed(5) + ' F' + Math.round(opts.retractSpeed * 60));
      isRetracted = false;
    }
    function travelTo(x, y, z, allowConnect) {
      if (cur.x === null) {
        lines.push('G0 X' + x.toFixed(2) + ' Y' + y.toFixed(2) +
          ' F' + Math.round(opts.travelSpeed * 60));
        cur.x = x; cur.y = y; cur.z = z;
        return;
      }
      var d = Math.sqrt(dist2(cur.x, cur.y, x, y));
      if (d < 0.01) return;
      if (allowConnect && d < 2.2 && !isRetracted) {
        // krotkie polaczenie (np. snake infill) — wytlaczaj w trakcie dojazdu
        extrudeTo(x, y, opts.printSpeed * 0.8);
        return;
      }
      if (d > 0.8) {
        doRetract();
        if (opts.zHop > 0) {
          lines.push('G1 Z' + (z + opts.zHop).toFixed(3) + ' F1200');
          zHopped = true;
        }
      }
      lines.push('G0 X' + x.toFixed(2) + ' Y' + y.toFixed(2) +
        ' F' + Math.round(opts.travelSpeed * 60));
      cur.x = x; cur.y = y;
      estTime += d / opts.travelSpeed;
      if (zHopped) {
        lines.push('G1 Z' + z.toFixed(3) + ' F1200');
        zHopped = false;
      }
      cur.z = z;
    }
    function printPath(path, layerIndex, z) {
      var pts = path.pts;
      if (pts.length < 2) return;
      var speed;
      if (path.type === 'outer') speed = opts.printSpeed * 0.55;
      else if (path.type === 'wall') speed = opts.printSpeed * 0.8;
      else if (path.type === 'solid') speed = opts.printSpeed * 0.85;
      else speed = opts.printSpeed;
      if (layerIndex === 0) speed = Math.min(speed, opts.firstLayerSpeed);
      if (speed < 5) speed = 5;

      travelTo(pts[0][0], pts[0][1], z, path.canConnect === true);
      doUnretract();
      for (var i = 1; i < pts.length; i++) extrudeTo(pts[i][0], pts[i][1], speed);
      if (path.closed) extrudeTo(pts[0][0], pts[0][1], speed);
    }

    /* ---- glowna petla warstw ---- */
    var active = [];
    var ptr = 0;
    var firstLayerBoundaries = null;

    for (var layer = 0; layer < totalLayers; layer++) {
      var zTop = (layer + 1) * opts.layerHeight;
      var zSlice = Math.min(zTop - opts.layerHeight / 2, modelHeight - 0.001);
      if (zSlice < 0) zSlice = opts.layerHeight / 2;

      while (ptr < triCount && minZs[order[ptr]] <= zSlice) {
        var oi = order[ptr++];
        if (maxZs[oi] >= zSlice) active.push(oi);
      }
      active = active.filter(function (idx) { return maxZs[idx] >= zSlice; });

      // Przeciecia trojkatow z plaszczyzna warstwy
      var segments = [];
      for (var ai = 0; ai < active.length; ai++) {
        var base = active[ai] * 9;
        var p0x = tris[base], p0y = tris[base + 1], p0z = tris[base + 2];
        var p1x = tris[base + 3], p1y = tris[base + 4], p1z = tris[base + 5];
        var p2x = tris[base + 6], p2y = tris[base + 7], p2z = tris[base + 8];
        var ptsHit = [];
        // krawedz 0-1
        collectHit(p0x, p0y, p0z, p1x, p1y, p1z, zSlice, ptsHit);
        collectHit(p1x, p1y, p1z, p2x, p2y, p2z, zSlice, ptsHit);
        collectHit(p2x, p2y, p2z, p0x, p0y, p0z, zSlice, ptsHit);
        if (ptsHit.length === 2) {
          segments.push([ptsHit[0][0], ptsHit[0][1], ptsHit[1][0], ptsHit[1][1]]);
        }
      }

      var chained = chainSegments(segments);
      var loopsRaw = chained.loops;

      // Klasyfikacja: zewnetrzne vs otwory (glebokosc zawierania)
      var loops = [];
      for (var li2 = 0; li2 < loopsRaw.length; li2++) {
        var lp = loopsRaw[li2];
        var depth = 0;
        var testPt = lp[0];
        for (var lj = 0; lj < loopsRaw.length; lj++) {
          if (lj === li2) continue;
          if (pointInPolygon(testPt[0], testPt[1], loopsRaw[lj])) depth++;
        }
        var areaSign = signedArea(lp);
        loops.push({
          pts: lp,
          isOuter: (depth % 2 === 0),
          area: Math.abs(areaSign),
          ccw: areaSign > 0
        });
      }

      // Scianki (perimetry): od wewnatrz na zewnatrz
      var wallPaths = [];
      var boundaries = []; // do infill: zewnetrzne (po inset scianek) + otwory (po rozwinieciu)
      var layerBBox = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };

      for (var oi2 = 0; oi2 < loops.length; oi2++) {
        var loop = loops[oi2];
        for (var vp = 0; vp < loop.pts.length; vp++) {
          var vx = loop.pts[vp][0], vy = loop.pts[vp][1];
          if (vx < layerBBox.minX) layerBBox.minX = vx;
          if (vx > layerBBox.maxX) layerBBox.maxX = vx;
          if (vy < layerBBox.minY) layerBBox.minY = vy;
          if (vy > layerBBox.maxY) layerBBox.maxY = vy;
        }
        var wallSet = [];
        for (var w = 0; w < opts.walls; w++) {
          var offsetDist = w * LW;
          var wpts;
          if (w === 0) {
            wpts = loop.pts.slice();
            if (signedArea(wpts) < 0) wpts.reverse();
          } else if (loop.isOuter) {
            wpts = offsetLoop(loop.pts, offsetDist);
          } else {
            wpts = offsetLoop(loop.pts, -offsetDist); // otwor: rozszerz
          }
          if (!wpts || wpts.length < 3) break;
          wallSet.push({
            pts: wpts, closed: true,
            type: (w === 0 && loop.isOuter) ? 'outer' : 'wall'
          });
        }
        wallSet.reverse(); // najpierw scianki wewnetrzne, na koncu zewnetrzna
        for (var wj = 0; wj < wallSet.length; wj++) wallPaths.push(wallSet[wj]);

        // granica infillu
        var insetTotal = opts.walls * LW;
        var bnd = loop.isOuter ? offsetLoop(loop.pts, insetTotal) : offsetLoop(loop.pts, -insetTotal);
        if (bnd) boundaries.push(bnd);
        else if (opts.walls === 0) boundaries.push(loop.pts);
      }

      // Otwarte lancuchy (np. drobne uszkodzenia siatki) — drukuj jako sciane
      for (var op = 0; op < chained.openPaths.length; op++) {
        if (chained.openPaths[op].length >= 2) {
          wallPaths.push({ pts: chained.openPaths[op], closed: false, type: 'wall' });
        }
      }

      // Infill / wypelnienie solidne
      var isBottomSolid = layer < opts.solidLayers;
      var isTopSolid = layer >= totalLayers - opts.solidLayers;
      var infillPaths = [];
      if (boundaries.length && layerBBox.minX !== Infinity) {
        if (isBottomSolid || isTopSolid || opts.infillPercent <= 0 && (isBottomSolid || isTopSolid)) {
          // warstwy solidne (dol/gora) zawsze linie gest2, niezaleznie od %
          var solidPaths = generateInfill(boundaries, layerBBox, LW * 0.98,
            (layer % 2 === 0) ? 45 : -45);
          for (var sp = 0; sp < solidPaths.length; sp++) {
            solidPaths[sp].type = 'solid';
            solidPaths[sp].canConnect = true;
          }
          infillPaths = infillPaths.concat(solidPaths);
        } else if (opts.infillPercent > 0) {
          var spacing = LW * 100 / Math.max(1, opts.infillPercent);
          var sparse = generateInfill(boundaries, layerBBox, spacing,
            (layer % 2 === 0) ? 45 : -45);
          for (var ip = 0; ip < sparse.length; ip++) sparse[ip].canConnect = true;
          infillPaths = infillPaths.concat(sparse);
        }
      }

      // --- wypisywanie warstwy do G-code ---
      if (layer === 0) {
        firstLayerBoundaries = loops.filter(function (l) { return l.isOuter; })
          .map(function (l) { return l.pts; });
        // spusta (skirt) — jedna petla 4 mm od modelu, czysci dysze
        if (opts.skirt && firstLayerBoundaries.length) {
          lines.push(';TYPE:Skirt');
          for (var sk = 0; sk < firstLayerBoundaries.length; sk++) {
            var skirtPts = offsetLoop(firstLayerBoundaries[sk], -4);
            if (!skirtPts) continue;
            var ok = true;
            for (var sq = 0; sq < skirtPts.length; sq++) {
              if (skirtPts[sq][0] < 1 || skirtPts[sq][1] < 1 ||
                  skirtPts[sq][0] > opts.bedX - 1 || skirtPts[sq][1] > opts.bedY - 1) { ok = false; break; }
            }
            if (!ok) continue;
            printPath({ pts: skirtPts, closed: true, type: 'wall' }, 0, zTop);
          }
        }
      }

      lines.push(';LAYER:' + (layer + 1) + '/' + totalLayers);
      if (layer === 0) lines.push(';TYPE:Bottom');
      // wentylator: pierwsze warstwy 0, potem PETG umiarkowanie (ok. opts.fanSpeed%)
      if (layer === 0) {
        lines.push('M106 S0');
      } else if (layer === opts.fanOffLayers) {
        lines.push('M106 S' + Math.round(255 * opts.fanSpeed / 100));
      }

      // kolejnosc: scianki (wewnetrzne -> zewnetrzna), potem infill
      var ordered = wallPaths.concat(infillPaths);
      for (var pp2 = 0; pp2 < ordered.length; pp2++) {
        printPath(ordered[pp2], layer, zTop);
      }

      if (onProgress && (layer % 2 === 0 || layer === totalLayers - 1)) {
        onProgress(layer + 1, totalLayers);
        // oddaj sterowanie UI na iPhone (nie zamrazaj strony)
        await new Promise(function (res) { setTimeout(res, 0); });
      }
    }

    // ---- naglowek i zakonczenie (dopisywane na poczatku / koncu) ----
    var filamentGrams = filamentMm * FILAMENT_AREA / 1000 * PETG_DENSITY;
    var header = [
      '; ====================================================================',
      '; Wygenerowane przez Neptune Slicer (webapp) - STL -> G-code',
      '; Drukarka: Elegoo Neptune 4 Plus (Klipper), stol 320x320x385 mm',
      '; Filament: PETG 1.75 mm, dysza 0.4 mm',
      '; Warstwy: ' + totalLayers + ' x ' + opts.layerHeight + ' mm',
      '; Scianki: ' + opts.walls + ', wypelnienie: ' + opts.infillPercent + '%',
      '; Temperatura dyszy: ' + opts.nozzleTemp + ' C, stolu: ' + opts.bedTemp + ' C',
      '; Szac. zuzycie filamentu: ' + filamentGrams.toFixed(1) + ' g (' +
        (filamentMm / 1000).toFixed(2) + ' m)',
      '; Szac. czas druku: ' + formatTime(estTime),
      '; ====================================================================',
      'M104 S' + opts.nozzleTemp,
      'M140 S' + opts.bedTemp,
      'M190 S' + opts.bedTemp,
      'G28',
      'M109 S' + opts.nozzleTemp,
      'G21',
      'G90',
      'M82',
      'G92 E0',
      'M106 S0',
      '; Linia czyszczaca na przodzie stolu',
      'G1 Z0.4 F600',
      'G1 X10 Y3 F900',
      'G1 X110 Y3 F900 E18 F600',
      'G1 X110 Y3.8 F900',
      'G1 X10 Y3.8 F900 E36 F600',
      'G1 Z' + opts.layerHeight.toFixed(3) + ' F600',
      'G92 E0',
      ''
    ];

    var footer = [
      '',
      '; KONIEC WYDRUKU',
      'M400',
      'M104 S0',
      'M140 S0',
      'M107',
      'G91',
      'G1 Z10 F900',
      'G90',
      'G1 X10 Y' + (opts.bedY - 10) + ' F6000',
      'M84',
      '; Wygenerowano lokalnie w przegladarce - sprawdz podglad przed pierwszym wydrukiem!'
    ];

    var gcode = header.concat(lines).concat(footer).join('\n') + '\n';

    return {
      gcode: gcode,
      stats: {
        layers: totalLayers,
        layerHeight: opts.layerHeight,
        filamentMm: filamentMm,
        filamentMeters: filamentMm / 1000,
        filamentGrams: filamentGrams,
        printTimeSec: estTime,
        modelHeight: modelHeight,
        sizeX: scaledSizeX,
        sizeY: scaledSizeY,
        warnings: warnings
      }
    };
  }

  function collectHit(x1, y1, z1, x2, y2, z2, zPlane, out) {
    var above1 = z1 > zPlane, above2 = z2 > zPlane;
    var belowEq1 = z1 <= zPlane, belowEq2 = z2 <= zPlane;
    if ((belowEq1 && above2) || (belowEq2 && above1)) {
      var t = (zPlane - z1) / (z2 - z1);
      out.push([x1 + (x2 - x1) * t, y1 + (y2 - y1) * t]);
    }
  }

  function formatTime(sec) {
    sec = Math.round(sec);
    var h = Math.floor(sec / 3600);
    var m = Math.floor((sec % 3600) / 60);
    var s = sec % 60;
    function pad(v) { return (v < 10 ? '0' : '') + v; }
    if (h > 0) return h + ' g ' + pad(m) + ' min';
    if (m > 0) return m + ' min ' + pad(s) + ' s';
    return s + ' s';
  }

  /* ------------------------------------------------------------------ */
  /* Minimalny parser 3MF (plik ZIP z XML /3D/3D.model).                 */
  /* Obsluguje wiele <object> z lokalnymi listami wierzcholkow;          */
  /* transformacje z sekcji <build> sa pomijane (model na stole).       */
  /* ------------------------------------------------------------------ */
  function parse3MF(xmlText) {
    var triangles = [];
    var objectRe = /<object[\s\S]*?<\/object>/g;
    var chunks = xmlText.match(objectRe) || [xmlText];
    for (var c = 0; c < chunks.length; c++) {
      var chunk = chunks[c];
      var verts = [];
      var vRe = /<v\s+[^>]*x="([^"]+)"[^>]*y="([^"]+)"[^>]*z="([^"]+)"/g;
      var vm;
      while ((vm = vRe.exec(chunk)) !== null) {
        verts.push([parseFloat(vm[1]), parseFloat(vm[2]), parseFloat(vm[3])]);
      }
      if (!verts.length) continue;
      var tRe = /<t\s+[^>]*v1="(\d+)"[^>]*v2="(\d+)"[^>]*v3="(\d+)"/g;
      var tm;
      while ((tm = tRe.exec(chunk)) !== null) {
        var idx = [parseInt(tm[1], 10), parseInt(tm[2], 10), parseInt(tm[3], 10)];
        if (idx.some(function (i) { return !verts[i]; })) continue;
        for (var k = 0; k < 3; k++) triangles.push(verts[idx[k]][0], verts[idx[k]][1], verts[idx[k]][2]);
      }
    }
    if (!triangles.length) throw new Error('Nie znaleziono geometrii w pliku 3MF.');
    return {
      triangles: sanitizeTriangles(new Float32Array(triangles)),
      triangleCount: Math.floor(triangles.length / 9),
      format: '3mf'
    };
  }

  global.NeptuneSlicer = {
    detectFileType: detectFileType,
    parseSTL: parseSTL,
    parse3MF: parse3MF,
    computeBBox: computeBBox,
    meshVolume: meshVolume,
    sliceModel: sliceModel,
    formatTime: formatTime,
    FILAMENT_AREA: FILAMENT_AREA
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = global.NeptuneSlicer;
})(typeof window !== 'undefined' ? window : globalThis);
