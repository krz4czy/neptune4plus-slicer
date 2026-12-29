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
  /* Wypelnienie gyroid: linie wzdluz przeciecia warstwy z powierzchnia  */
  /* gyroidu  f(x,y,z) = sin(kx)cos(ky) + sin(ky)cos(kz) + cos(kz)sin(kx) */
  /* Kontury f = 0 znajdujemy marching squares i przycinamy do wnetrza   */
  /* granic modelu. Okres dobieramy z gestosci: srednia dlugosc sciezki   */
  /* na jednostke powierzchni ~ 2.43 / okres, wiec gestosc ~ 2.43*LW/L.   */
  /* ------------------------------------------------------------------ */
  function gyroidPeriodForSpacing(spacing) {
    var per = spacing * 2.43;
    if (per < 2.4) per = 2.4;
    if (per > 32) per = 32;
    return per;
  }

  function flattenBoundaryEdges(boundaries) {
    var edges = [];
    for (var i = 0; i < boundaries.length; i++) {
      var poly = boundaries[i];
      for (var j = 0; j < poly.length; j++) {
        var A = poly[j], B = poly[(j + 1) % poly.length];
        edges.push([A[0], A[1], B[0], B[1]]);
      }
    }
    return edges;
  }

  function pointInBoundaries(boundaries, x, y) {
    var inside = false;
    for (var i = 0; i < boundaries.length; i++) {
      if (pointInPolygon(x, y, boundaries[i])) inside = !inside;
    }
    return inside;
  }

  function buildEdgeIndex(edges) {
    var cell = 5;
    var map = new Map();
    var big = [];
    for (var i = 0; i < edges.length; i++) {
      var e = edges[i];
      var cx0 = Math.floor(Math.min(e[0], e[2]) / cell), cx1 = Math.floor(Math.max(e[0], e[2]) / cell);
      var cy0 = Math.floor(Math.min(e[1], e[3]) / cell), cy1 = Math.floor(Math.max(e[1], e[3]) / cell);
      if ((cx1 - cx0 + 1) * (cy1 - cy0 + 1) > 36) { big.push(i); continue; }
      for (var cx = cx0; cx <= cx1; cx++) {
        for (var cy = cy0; cy <= cy1; cy++) {
          var key = cx + ',' + cy;
          if (!map.has(key)) map.set(key, []);
          map.get(key).push(i);
        }
      }
    }
    return { map: map, big: big, cell: cell };
  }

  // Przytnij jeden odcinek do wnetrza granic (even-odd); zwraca liste pododcinkow.
  function clipSegmentToBoundaries(x1, y1, x2, y2, boundaries, edges, edgeIndex) {
    var dx = x2 - x1, dy = y2 - y1;
    var ts = [0, 1];
    if (Math.abs(dx) > 1e-12 || Math.abs(dy) > 1e-12) {
      var cand = new Set(edgeIndex.big);
      var cx0 = Math.floor(Math.min(x1, x2) / edgeIndex.cell), cx1 = Math.floor(Math.max(x1, x2) / edgeIndex.cell);
      var cy0 = Math.floor(Math.min(y1, y2) / edgeIndex.cell), cy1 = Math.floor(Math.max(y1, y2) / edgeIndex.cell);
      for (var cx = cx0; cx <= cx1; cx++) {
        for (var cy = cy0; cy <= cy1; cy++) {
          var arr = edgeIndex.map.get(cx + ',' + cy);
          if (arr) for (var ai = 0; ai < arr.length; ai++) cand.add(arr[ai]);
        }
      }
      cand.forEach(function (ei) {
        var e = edges[ei];
        var ex = e[2] - e[0], ey = e[3] - e[1];
        var den = dx * ey - dy * ex;
        if (Math.abs(den) < 1e-12) return;
        var axp = e[0] - x1, ayp = e[1] - y1;
        var t = (axp * ey - ayp * ex) / den;
        var u = (axp * dy - ayp * dx) / den;
        if (t > 1e-9 && t < 1 - 1e-9 && u >= -1e-9 && u <= 1 + 1e-9) ts.push(t);
      });
    }
    ts.sort(function (a, b) { return a - b; });
    var dedup = [];
    for (var ti = 0; ti < ts.length; ti++) {
      if (!dedup.length || Math.abs(ts[ti] - dedup[dedup.length - 1]) > 1e-7) dedup.push(ts[ti]);
    }
    var out = [];
    for (var k = 0; k + 1 < dedup.length; k++) {
      var t0 = dedup[k], t1 = dedup[k + 1];
      if (t1 - t0 < 1e-9) continue;
      var mx = x1 + dx * (t0 + t1) / 2, my = y1 + dy * (t0 + t1) / 2;
      if (pointInBoundaries(boundaries, mx, my)) {
        out.push([[x1 + dx * t0, y1 + dy * t0], [x1 + dx * t1, y1 + dy * t1]]);
      }
    }
    return out;
  }

  function clipPolylineToBoundaries(pts, closed, boundaries, edges, edgeIndex) {
    var result = [];
    var current = null;
    var n = closed ? pts.length : pts.length - 1;
    for (var i = 0; i < n; i++) {
      var A = pts[i], B = pts[(i + 1) % pts.length];
      var subs = clipSegmentToBoundaries(A[0], A[1], B[0], B[1], boundaries, edges, edgeIndex);
      for (var si = 0; si < subs.length; si++) {
        var sub = subs[si];
        if (current && dist2(current[current.length - 1][0], current[current.length - 1][1], sub[0][0], sub[0][1]) < 0.0001) {
          current.push(sub[1]);
        } else {
          if (current && current.length >= 2) result.push(current);
          current = [sub[0], sub[1]];
        }
      }
    }
    if (current && current.length >= 2) result.push(current);
    return result;
  }

  function simplifyOpenPath(pts) {
    // 1) usun niemal-duplikaty punktow
    var cleaned = [];
    for (var i = 0; i < pts.length; i++) {
      var pt = pts[i];
      if (!cleaned.length || dist2(pt[0], pt[1], cleaned[cleaned.length - 1][0], cleaned[cleaned.length - 1][1]) > 0.0025) {
        cleaned.push(pt);
      }
    }
    if (cleaned.length < 3) return cleaned;
    // 2) Ramer-Douglas-Peucker, epsilon 0.22 mm (przycina gesto probkowane krzywe gyroidu)
    var keep = new Uint8Array(cleaned.length);
    keep[0] = 1; keep[cleaned.length - 1] = 1;
    var stack = [[0, cleaned.length - 1]];
    var EPS2 = 0.0484; // 0.22^2
    while (stack.length) {
      var range = stack.pop();
      var a = range[0], b = range[1];
      if (b - a < 2) continue;
      var ax = cleaned[a][0], ay = cleaned[a][1];
      var dx = cleaned[b][0] - ax, dy = cleaned[b][1] - ay;
      var len = Math.sqrt(dx * dx + dy * dy);
      var maxD2 = EPS2, maxI = -1;
      for (var k = a + 1; k < b; k++) {
        var px = cleaned[k][0] - ax, py = cleaned[k][1] - ay;
        var d2;
        if (len < 1e-12) d2 = px * px + py * py;
        else { var cr = px * dy - py * dx; d2 = (cr * cr) / (len * len); }
        if (d2 > maxD2) { maxD2 = d2; maxI = k; }
      }
      if (maxI > 0) {
        keep[maxI] = 1;
        stack.push([a, maxI]); stack.push([maxI, b]);
      }
    }
    var rdp = [];
    for (var r = 0; r < cleaned.length; r++) if (keep[r]) rdp.push(cleaned[r]);
    // 3) usun wspol-liniowe
    if (rdp.length < 3) return rdp;
    var out = [rdp[0]];
    for (var m = 1; m < rdp.length - 1; m++) {
      var prev = rdp[m - 1], cur = rdp[m], next = rdp[m + 1];
      var ax2 = cur[0] - prev[0], ay2 = cur[1] - prev[1];
      var bx2 = next[0] - cur[0], by2 = next[1] - cur[1];
      var la = Math.sqrt(ax2 * ax2 + ay2 * ay2), lb = Math.sqrt(bx2 * bx2 + by2 * by2);
      if (la * lb > 0 && Math.abs(ax2 * by2 - ay2 * bx2) / (la * lb) < 0.02 && ax2 * bx2 + ay2 * by2 > 0) continue;
      out.push(cur);
    }
    out.push(rdp[rdp.length - 1]);
    return out;
  }


  function rowIntervalsAtY(edges, y) {
    var xs = [];
    for (var i = 0; i < edges.length; i++) {
      var e = edges[i];
      if ((e[1] > y) !== (e[3] > y)) {
        var t = (y - e[1]) / (e[3] - e[1]);
        xs.push(e[0] + t * (e[2] - e[0]));
      }
    }
    xs.sort(function (a, b) { return a - b; });
    var out = [];
    for (var k = 0; k + 1 < xs.length; k += 2) out.push([xs[k], xs[k + 1]]);
    return out;
  }

  function intervalsOverlap(intervals, xa, xb, pad) {
    for (var i = 0; i < intervals.length; i++) {
      if (intervals[i][1] >= xa - pad && intervals[i][0] <= xb + pad) return true;
    }
    return false;
  }

  function generateGyroidInfill(boundaries, bbox2d, spacingTarget, zMid) {
    if (!boundaries.length || bbox2d.minX === Infinity) return [];
    var period = gyroidPeriodForSpacing(spacingTarget);
    var h = period / 7;
    if (h < 0.5) h = 0.5;
    if (h > 1.15) h = 1.15;
    var k = 2 * Math.PI / period;
    var cosZ = Math.cos(k * zMid);

    var x0 = Math.floor(bbox2d.minX / h) * h, x1 = Math.ceil(bbox2d.maxX / h) * h;
    var y0 = Math.floor(bbox2d.minY / h) * h, y1 = Math.ceil(bbox2d.maxY / h) * h;
    var nx = Math.max(2, Math.round((x1 - x0) / h) + 1);
    var ny = Math.max(2, Math.round((y1 - y0) / h) + 1);
    // zabezpieczenie przed absurdalnie duza siatka (bardzo duze modele)
    if (nx * ny > 400000) return [];

    var xs = [], sinX = [];
    for (var i = 0; i < nx; i++) { var xv = x0 + i * h; xs.push(xv); sinX.push(Math.sin(k * xv)); }
    var ys = [], sinY = [], cosY = [];
    for (var j = 0; j < ny; j++) { var yv = y0 + j * h; ys.push(yv); sinY.push(Math.sin(k * yv)); cosY.push(Math.cos(k * yv)); }

    var vals = new Float32Array(nx * ny);
    for (var jj = 0; jj < ny; jj++) {
      for (var ii = 0; ii < nx; ii++) {
        vals[jj * nx + ii] = sinX[ii] * cosY[jj] + cosZ * (sinX[ii] + sinY[jj]);
      }
    }

    var edges = flattenBoundaryEdges(boundaries);
    var rowIntervals = [];
    for (var rj = 0; rj < ny; rj++) rowIntervals.push(rowIntervalsAtY(edges, ys[rj]));

    var segments = [];
    function interpH(xa, xb, y, va, vb) { var t = va / (va - vb); return [xa + (xb - xa) * t, y]; }
    function interpV(x, ya, yb, va, vb) { var t = va / (va - vb); return [x, ya + (yb - ya) * t]; }
    function pushSeg(a, b) { if (a && b) segments.push([a[0], a[1], b[0], b[1]]); }

    for (var cj = 0; cj < ny - 1; cj++) {
      for (var ci = 0; ci < nx - 1; ci++) {
        var xa2 = xs[ci], xb2 = xs[ci + 1], ya2 = ys[cj], yb2 = ys[cj + 1];
        if (!intervalsOverlap(rowIntervals[cj], xa2, xb2, h) &&
            !intervalsOverlap(rowIntervals[cj + 1], xa2, xb2, h)) continue;
        var v00 = vals[cj * nx + ci], v10 = vals[cj * nx + ci + 1];
        var v11 = vals[(cj + 1) * nx + ci + 1], v01 = vals[(cj + 1) * nx + ci];
        var bits = (v00 >= 0 ? 1 : 0) | (v10 >= 0 ? 2 : 0) | (v11 >= 0 ? 4 : 0) | (v01 >= 0 ? 8 : 0);
        if (bits === 0 || bits === 15) continue;
        var eb = (v00 >= 0) !== (v10 >= 0) ? interpH(xa2, xb2, ya2, v00, v10) : null;
        var er = (v10 >= 0) !== (v11 >= 0) ? interpV(xb2, ya2, yb2, v10, v11) : null;
        var et = (v01 >= 0) !== (v11 >= 0) ? interpH(xa2, xb2, yb2, v01, v11) : null;
        var el = (v00 >= 0) !== (v01 >= 0) ? interpV(xa2, ya2, yb2, v00, v01) : null;
        switch (bits) {
          case 1: case 14: pushSeg(el, eb); break;
          case 2: case 13: pushSeg(eb, er); break;
          case 3: case 12: pushSeg(el, er); break;
          case 4: case 11: pushSeg(er, et); break;
          case 6: case 9: pushSeg(eb, et); break;
          case 7: case 8: pushSeg(el, et); break;
          case 5: case 10:
            var center = (v00 + v10 + v11 + v01) / 4;
            if ((bits === 5 && center >= 0) || (bits === 10 && center < 0)) {
              pushSeg(el, et); pushSeg(eb, er);
            } else {
              pushSeg(el, eb); pushSeg(er, et);
            }
            break;
        }
      }
    }
    if (!segments.length) return [];

    var chained = chainSegments(segments);
    var edgeIndex = buildEdgeIndex(edges);
    var paths = [];
    function addClipped(pts, closed) {
      var clipped = clipPolylineToBoundaries(pts, closed, boundaries, edges, edgeIndex);
      for (var ci2 = 0; ci2 < clipped.length; ci2++) {
        var simp = simplifyOpenPath(clipped[ci2]);
        if (simp.length >= 2) paths.push({ pts: simp, closed: false, type: 'infill' });
      }
    }
    for (var li3 = 0; li3 < chained.loops.length; li3++) addClipped(chained.loops[li3], true);
    for (var oi3 = 0; oi3 < chained.openPaths.length; oi3++) addClipped(chained.openPaths[oi3], false);
    return paths;
  }

  /* ------------------------------------------------------------------ */
  /* Podpory drzewiaste (tree supports)                                  */
  /* 1) Probkujemy dolne powierzchnie (zwisy) na trojkatach.             */
  /* 2) Grupujemy punkty w klastry -> jeden pien na klaster.             */
  /* 3) Pien stawiamy w miejscu, ktore jest wolne w pionie (szukamy      */
  /*    kandydatow promieniowo, jesli centroid jest zajety przez model). */
  /* 4) Od pnia rozchodza sie ukosne galezie do punktow styku, zakonczone */
  /*    plasterkami rownoleglymi do powierzchni (kontakt na calej         */
  /*    powierzchni, latwe odlamanie). Gdzie galaz kolidowalaby z modelem,*/
  /*    wracamy do pionowego slupka pod punktem.                          */
  /* Wynik: osobna siatka trojkatow podpór, ktora slicer tnie razem       */
  /* z modelem (w obrebie tych samych warstw).                            */
  /* ------------------------------------------------------------------ */

  function buildXYIndex(tris) {
    var cell = 10;
    var map = new Map();
    var big = [];
    var n = Math.floor(tris.length / 9);
    for (var i = 0; i < n; i++) {
      var b = i * 9;
      var minX = Math.min(tris[b], tris[b + 3], tris[b + 6]);
      var maxX = Math.max(tris[b], tris[b + 3], tris[b + 6]);
      var minY = Math.min(tris[b + 1], tris[b + 4], tris[b + 7]);
      var maxY = Math.max(tris[b + 1], tris[b + 4], tris[b + 7]);
      var cx0 = Math.floor(minX / cell), cx1 = Math.floor(maxX / cell);
      var cy0 = Math.floor(minY / cell), cy1 = Math.floor(maxY / cell);
      if ((cx1 - cx0 + 1) * (cy1 - cy0 + 1) > 225) { big.push(i); continue; }
      for (var cx = cx0; cx <= cx1; cx++) {
        for (var cy = cy0; cy <= cy1; cy++) {
          var key = cx + ',' + cy;
          if (!map.has(key)) map.set(key, []);
          map.get(key).push(i);
        }
      }
    }
    return { map: map, big: big, cell: cell };
  }

  // Przeciecia pionowej prostej (x,y) z siatka -> posortowane Z
  function raycastHits(tris, index, x, y) {
    var cell = index.cell;
    var key = Math.floor(x / cell) + ',' + Math.floor(y / cell);
    var cand = [];
    var arr = index.map.get(key);
    if (arr) for (var i = 0; i < arr.length; i++) cand.push(arr[i]);
    for (var j = 0; j < index.big.length; j++) cand.push(index.big[j]);
    var hits = [];
    for (var c = 0; c < cand.length; c++) {
      var b = cand[c] * 9;
      var x0 = tris[b], y0 = tris[b + 1], z0 = tris[b + 2];
      var x1 = tris[b + 3], y1 = tris[b + 4], z1 = tris[b + 5];
      var x2 = tris[b + 6], y2 = tris[b + 7], z2 = tris[b + 8];
      var v0x = x1 - x0, v0y = y1 - y0;
      var v1x = x2 - x0, v1y = y2 - y0;
      var den = v0x * v1y - v1x * v0y;
      if (Math.abs(den) < 1e-12) continue; // trojkat pionowy
      var px = x - x0, py = y - y0;
      var u = (px * v1y - v1x * py) / den;
      var v = (v0x * py - px * v0y) / den;
      if (u < -1e-7 || v < -1e-7 || u + v > 1 + 1e-7) continue;
      hits.push(z0 + u * (z1 - z0) + v * (z2 - z0));
    }
    hits.sort(function (a, b2) { return a - b2; });
    var dedup = [];
    for (var k = 0; k < hits.length; k++) {
      if (!dedup.length || Math.abs(hits[k] - dedup[dedup.length - 1]) > 0.02) dedup.push(hits[k]);
    }
    return dedup;
  }

  function solidIntervals(hits) {
    var out = [];
    for (var i = 0; i + 1 < hits.length; i += 2) out.push([hits[i], hits[i + 1]]);
    return out;
  }

  function pointInSolid(tris, index, x, y, z, tol) {
    tol = tol || 0;
    var iv = solidIntervals(raycastHits(tris, index, x, y));
    for (var i = 0; i < iv.length; i++) {
      if (z >= iv[i][0] - tol && z <= iv[i][1] + tol) return true;
    }
    return false;
  }

  function highestTopBelow(tris, index, x, y, zLimit) {
    var iv = solidIntervals(raycastHits(tris, index, x, y));
    var best = null;
    for (var i = 0; i < iv.length; i++) {
      if (iv[i][1] <= zLimit + 0.01 && (best === null || iv[i][1] > best)) best = iv[i][1];
    }
    return best;
  }

  // Walec/stozek miedzy punktami (p1->p2), dopisywany do listy trojkatow.
  function addCylinder(arr, p1, p2, r1, r2, sides) {
    var dx = p2[0] - p1[0], dy = p2[1] - p1[1], dz = p2[2] - p1[2];
    var len = Math.sqrt(dx * dx + dy * dy + dz * dz);
    if (len < 0.01) return;
    var ax = dx / len, ay = dy / len, az = dz / len;
    var ref = Math.abs(az) < 0.9 ? [0, 0, 1] : [1, 0, 0];
    // u = axis x ref, v = axis x u
    var ux = ay * ref[2] - az * ref[1], uy = az * ref[0] - ax * ref[2], uz = ax * ref[1] - ay * ref[0];
    var ul = Math.sqrt(ux * ux + uy * uy + uz * uz) || 1;
    ux /= ul; uy /= ul; uz /= ul;
    var vx = ay * uz - az * uy, vy = az * ux - ax * uz, vz = ax * uy - ay * ux;

    function ring(center, r) {
      var pts = [];
      for (var i = 0; i < sides; i++) {
        var t = i / sides * Math.PI * 2;
        var co = Math.cos(t) * r, si = Math.sin(t) * r;
        pts.push([center[0] + ux * co + vx * si, center[1] + uy * co + vy * si, center[2] + uz * co + vz * si]);
      }
      return pts;
    }
    function tri(a, b, c) { arr.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]); }

    var R1 = ring(p1, r1), R2 = ring(p2, r2);
    for (var i = 0; i < sides; i++) {
      var j = (i + 1) % sides;
      tri(R1[i], R1[j], R2[j]);
      tri(R1[i], R2[j], R2[i]);
      tri(p1, R1[j], R1[i]);
      tri(p2, R2[i], R2[j]);
    }
  }

  function segmentFree(tris, index, p1, p2) {
    var dx = p2[0] - p1[0], dy = p2[1] - p1[1], dz = p2[2] - p1[2];
    var len = Math.sqrt(dx * dx + dy * dy + dz * dz);
    if (len < 0.5) return true;
    var steps = Math.max(2, Math.ceil(len / 1.2));
    for (var s = 1; s < steps; s++) {
      var t = s / steps;
      var along = t * len;
      if (along < 0.3 || len - along < 0.7) continue; // okolice koncow (kontakt ze scianka)
      if (pointInSolid(tris, index, p1[0] + dx * t, p1[1] + dy * t, p1[2] + dz * t, 0)) return false;
    }
    return true;
  }

  function planTreeSupports(tris, opts) {
    var angleRad = (opts.supportAngle || 55) * Math.PI / 180;
    var cosThresh = Math.cos(angleRad); // |nz| > cos => powierzchnia "podwieszona"
    var bedX = opts.bedX || 320, bedY = opts.bedY || 320;
    var index = buildXYIndex(tris);
    var seen = new Map();
    var points = [];
    var nTri = Math.floor(tris.length / 9);

    for (var ti = 0; ti < nTri; ti++) {
      var b = ti * 9;
      var ax = tris[b], ay = tris[b + 1], az = tris[b + 2];
      var bx = tris[b + 3], by = tris[b + 4], bz = tris[b + 5];
      var cx = tris[b + 6], cy = tris[b + 7], cz = tris[b + 8];
      // normalna geometryczna
      var ux = bx - ax, uy = by - ay, uz = bz - az;
      var vx = cx - ax, vy = cy - ay, vz = cz - az;
      var nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
      var nl = Math.sqrt(nx * nx + ny * ny + nz * nz);
      if (nl < 1e-12) continue;
      nx /= nl; ny /= nl; nz /= nl;
      if (Math.abs(nz) <= cosThresh) continue; // za stroma — nie potrzebuje podpory
      if (nz > 0) { nx = -nx; ny = -ny; nz = -nz; } // orientacja "na zewnatrz / w dol"

      var cenZ = (az + bz + cz) / 3;
      if (cenZ <= 2.2) continue; // przy samej plycie podpory niepotrzebne
      var e1 = Math.sqrt(dist2(ax, ay, bx, by) + (az - bz) * (az - bz));
      var e2 = Math.sqrt(dist2(bx, by, cx, cy) + (bz - cz) * (bz - cz));
      var e3 = Math.sqrt(dist2(cx, cy, ax, ay) + (cz - az) * (cz - az));
      var ndiv = Math.max(1, Math.min(40, Math.ceil(Math.max(e1, e2, e3) / 4.0)));

      for (var i = 0; i <= ndiv; i++) {
        for (var j = 0; j <= ndiv - i; j++) {
          var wB = i / ndiv, wC = j / ndiv, wA = 1 - wB - wC;
          var px = ax * wA + bx * wB + cx * wC;
          var py = ay * wA + by * wB + cy * wC;
          var pz = az * wA + bz * wB + cz * wC;
          if (pz <= 2.2) continue;
          if (ndiv >= 6 && Math.min(wA, wB, wC) < 0.07) continue;
          var key = Math.round(px / 4.0) + ',' + Math.round(py / 4.0) + ',' + Math.round(pz / 4.0);
          if (seen.has(key)) continue;
          seen.set(key, true);
          // Wymagamy: pod punktem powietrze, nad punktem material (odporne na odwrocone sciany).
          if (pointInSolid(tris, index, px, py, pz - 0.3, 0.02)) continue;
          if (!pointInSolid(tris, index, px, py, pz + 0.3, 0.02)) continue;
          var top = highestTopBelow(tris, index, px, py, pz - 0.2);
          if (top !== null && pz - top < 1.2) continue; // mala szczelina pod zwisem — sam sie udzwignie
          points.push({
            x: px, y: py, z: pz, nx: nx, ny: ny, nz: nz,
            bottom: (top === null ? 0 : top)
          });
        }
      }
    }

    if (!points.length) {
      return { triangles: new Float32Array(0), touchPoints: [], trunkCount: 0, branchCount: 0, pillarCount: 0 };
    }
    // Limit punktow dla wydajnosci na telefonie
    if (points.length > 900) {
      var stride = Math.ceil(points.length / 900);
      points = points.filter(function (_, idx) { return idx % stride === 0; });
    }

    // --- klastry (jeden pien na grupe punktow) ---
    var clusters = [];
    for (var pi = 0; pi < points.length; pi++) {
      var p = points[pi];
      var best = null, bestScore = Infinity;
      for (var ci = 0; ci < clusters.length; ci++) {
        var cl = clusters[ci];
        var dxy = Math.sqrt(dist2(p.x, p.y, cl.cx, cl.cy));
        if (dxy > 6.5 || Math.abs(p.z - cl.cz) > 10) continue;
        var score = dxy + Math.abs(p.z - cl.cz) * 0.3;
        if (score < bestScore) { bestScore = score; best = cl; }
      }
      if (best) {
        best.pts.push(p);
        best.sx += p.x; best.sy += p.y; best.sz += p.z;
        best.cx = best.sx / best.pts.length;
        best.cy = best.sy / best.pts.length;
        best.cz = best.sz / best.pts.length;
      } else {
        clusters.push({ pts: [p], sx: p.x, sy: p.y, sz: p.z, cx: p.x, cy: p.y, cz: p.z });
      }
    }

    var sup = [];
    var trunkCount = 0, branchCount = 0, pillarCount = 0;

    function addPillar(p) {
      var bottomC = [p.x + p.nx * 1.0, p.y + p.ny * 1.0, p.z + p.nz * 1.0];
      addCylinder(sup, [p.x, p.y, p.bottom], bottomC, 1.45, 1.1, 10);
      pillarCount++;
    }

    for (var k = 0; k < clusters.length; k++) {
      var cluster = clusters[k];
      var minTouchZ = Infinity;
      for (var q = 0; q < cluster.pts.length; q++) minTouchZ = Math.min(minTouchZ, cluster.pts[q].z);
      var branchZ = Math.max(1.0, Math.min(minTouchZ - 1.2, minTouchZ * 0.55));
      if (branchZ < 1.0) branchZ = Math.max(0.4, minTouchZ - 1.2);

      // --- szukamy wolnego miejsca na pien ---
      var candidates = [[cluster.cx, cluster.cy]];
      for (var c2 = 0; c2 < cluster.pts.length; c2++) candidates.push([cluster.pts[c2].x, cluster.pts[c2].y]);
      var radii = [2, 3.5, 5, 7, 9, 12, 15, 18, 22];
      for (var r = 0; r < radii.length; r++) {
        for (var a = 0; a < 8; a++) {
          var ang = a / 8 * Math.PI * 2;
          candidates.push([cluster.cx + Math.cos(ang) * radii[r], cluster.cy + Math.sin(ang) * radii[r]]);
        }
      }
      var chosen = null, chosenScore = Infinity;
      for (var candI = 0; candI < candidates.length; candI++) {
        var candX = candidates[candI][0], candY = candidates[candI][1];
        if (candX < 3 || candY < 3 || candX > bedX - 3 || candY > bedY - 3) continue;
        var baseTop = highestTopBelow(tris, index, candX, candY, branchZ - 0.15);
        var baseZ = (baseTop === null ? 0 : baseTop);
        if (branchZ - baseZ < 0.8) continue;
        var iv = solidIntervals(raycastHits(tris, index, candX, candY));
        var blocked = false;
        for (var ivI = 0; ivI < iv.length; ivI++) {
          if (iv[ivI][1] > baseZ + 0.25 && iv[ivI][0] < branchZ - 0.1) { blocked = true; break; }
        }
        if (blocked) continue;
        var candScore = Math.sqrt(dist2(candX, candY, cluster.cx, cluster.cy)) + (baseTop !== null ? 4 : 0);
        if (candScore < chosenScore) {
          chosenScore = candScore;
          chosen = { x: candX, y: candY, baseZ: baseZ };
        }
      }

      var branchStart = null;
      if (chosen) {
        trunkCount++;
        if (branchZ - chosen.baseZ > 1.0) {
          addCylinder(sup, [chosen.x, chosen.y, chosen.baseZ], [chosen.x, chosen.y, branchZ], 2.4, 1.35, 10);
        }
        branchStart = [chosen.x, chosen.y, branchZ];
      }

      // --- galaz (lub slupek) + plasterek stykowy dla kazdego punktu ---
      for (var t = 0; t < cluster.pts.length; t++) {
        var tp = cluster.pts[t];
        var contactBot = [tp.x + tp.nx * 1.0, tp.y + tp.ny * 1.0, tp.z + tp.nz * 1.0];
        var contactTop = [tp.x + tp.nx * 0.22, tp.y + tp.ny * 0.22, tp.z + tp.nz * 0.22];
        addCylinder(sup, contactBot, contactTop, 1.15, 1.65, 10);
        if (branchStart && segmentFree(tris, index, branchStart, contactBot)) {
          addCylinder(sup, branchStart, contactBot, 1.25, 0.95, 8);
          branchCount++;
        } else {
          addPillar(tp);
        }
      }
    }

    return {
      triangles: new Float32Array(sup),
      touchPoints: points,
      trunkCount: trunkCount,
      branchCount: branchCount,
      pillarCount: pillarCount
    };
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
      infillPattern: 'gyroid', // 'gyroid' | 'rectilinear'
      solidLayers: 3,
      nozzleTemp: 242,
      bedTemp: 80,
      printSpeed: 80,       // mm/s — bazowa (wypełnienie), o ile nie podano prędkości per typ
      outerWallSpeed: null, // mm/s — ścianka zewnętrzna (null = 0.55 x printSpeed)
      innerWallSpeed: null, // mm/s — ścianki wewnętrzne (null = 0.8 x printSpeed)
      solidSpeed: null,     // mm/s — pełne warstwy góra/dół (null = 0.85 x printSpeed)
      sparseSpeed: null,    // mm/s — wypełnienie rzadkie (null = printSpeed)
      topLayers: 3,         // pełne warstwy od góry (też lokalne sufity)
      bottomLayers: 3,      // pełne warstwy od dołu (też lokalne podłogi)
      seam: 'rear',         // 'rear' = szew z tyłu modelu, 'none' = jak wyszło
      brimWidth: 0,         // mm — rąbek pierwszej warstwy (0 = wyłączony)
      pressureAdvance: 0.045, // mm — SET_PRESSURE_ADVANCE dla direct-drive PETG (0 = wyłączony)
      maxFlow: 10,          // mm3/s — limit przepływu PETG dla gorącej końcówki
      printAccel: 2500,     // mm/s2 — estymata czasu (przyspieszenia Klippera)
      travelAccel: 5000,    // mm/s2
      junctionDeviation: 0.05, // mm — estymata prędkości na zakrętach
      firstLayerSpeed: 30,  // mm/s
      travelSpeed: 250,     // mm/s
      retraction: 0.8,      // mm (direct drive)
      retractSpeed: 35,     // mm/s
      zHop: 0.3,            // mm
      bedX: 320,
      bedY: 320,
      scale: 1.0,
      center: true,
      skirt: true,
      supports: true,       // podpory drzewiaste (automatyczne)
      supportAngle: 55,     // kat zwisu od poziomu [deg], powyzej ktorego wkladamy podpory
      fanOffLayers: 2,
      fanSpeed: 40          // %
    }, options || {});

    if (options) {
      if (options.solidLayers != null) {
        if (options.topLayers == null) opts.topLayers = options.solidLayers;
        if (options.bottomLayers == null) opts.bottomLayers = options.solidLayers;
      }
    }
    if (opts.outerWallSpeed == null) opts.outerWallSpeed = opts.printSpeed * 0.55;
    if (opts.innerWallSpeed == null) opts.innerWallSpeed = opts.printSpeed * 0.8;
    if (opts.solidSpeed == null) opts.solidSpeed = opts.printSpeed * 0.85;
    if (opts.sparseSpeed == null) opts.sparseSpeed = opts.printSpeed;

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

    // --- podpory drzewiaste: planowanie na przeksztalconej siatce modelu ---
    var supportPlan = null;
    var supTris = null, supCount = 0;
    var supMinZs = null, supMaxZs = null, supOrder = null;
    var supTouchMap = null;
    if (opts.supports) {
      if (onProgress) {
        onProgress(0, totalLayers);
        await new Promise(function (res) { setTimeout(res, 0); }); // UI zdazy pokazac przygotowywanie
      }
      supportPlan = planTreeSupports(tris, opts);
      if (supportPlan.triangles.length >= 9) {
        supTris = supportPlan.triangles;
        supCount = Math.floor(supTris.length / 9);
        supMinZs = new Float32Array(supCount);
        supMaxZs = new Float32Array(supCount);
        supOrder = new Array(supCount);
        for (var sti = 0; sti < supCount; sti++) {
          var sb = sti * 9;
          var sz1 = supTris[sb + 2], sz2 = supTris[sb + 5], sz3 = supTris[sb + 8];
          supMinZs[sti] = Math.min(sz1, sz2, sz3);
          supMaxZs[sti] = Math.max(sz1, sz2, sz3);
          supOrder[sti] = sti;
        }
        supOrder.sort(function (a, b) { return supMinZs[a] - supMinZs[b]; });
        // mapa punktow styku (do rozpoznawania warstw "interface" podpory)
        supTouchMap = new Map();
        for (var tpI = 0; tpI < supportPlan.touchPoints.length; tpI++) {
          var tpp = supportPlan.touchPoints[tpI];
          var tkey = Math.floor(tpp.x / 5) + ',' + Math.floor(tpp.y / 5);
          if (!supTouchMap.has(tkey)) supTouchMap.set(tkey, []);
          supTouchMap.get(tkey).push(tpp);
        }
      }
    }
    function supportTouchNear(x, y, zSlice) {
      if (!supTouchMap) return false;
      var gx = Math.floor(x / 5), gy = Math.floor(y / 5);
      for (var dx = -1; dx <= 1; dx++) {
        for (var dy = -1; dy <= 1; dy++) {
          var arr2 = supTouchMap.get((gx + dx) + ',' + (gy + dy));
          if (!arr2) continue;
          for (var i2 = 0; i2 < arr2.length; i2++) {
            var tqq = arr2[i2];
            if (Math.abs(tqq.z - zSlice) < 1.4 && dist2(x, y, tqq.x, tqq.y) < 9) return true;
          }
        }
      }
      return false;
    }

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
    var supportFilamentMm = 0;
    var activePathType = null;

    function trapTime(d, v, a) {
      if (d <= 1e-9 || v <= 0) return 0;
      if (d < v * v / a) return 2 * Math.sqrt(d / a);
      return d / v + v / a;
    }
    // Czas ścieżki z przyspieszeniami i zwalnianiem na zakrętach (junction deviation).
    // Samo dzielenie długości/prędkość zaniżało czas nawet 2-3x na gęstym gyroidzie.
    function pathTime(pts, closed, speed) {
      var A = opts.printAccel, JD = opts.junctionDeviation;
      var lens = [], ux = [], uy = [];
      var n = pts.length, cnt = closed ? n : n - 1;
      for (var i = 0; i < cnt; i++) {
        var p = pts[i], q = pts[(i + 1) % n];
        var dx = q[0] - p[0], dy = q[1] - p[1], len = Math.sqrt(dx * dx + dy * dy);
        if (len < 1e-9) continue;
        lens.push(len); ux.push(dx / len); uy.push(dy / len);
      }
      var m = lens.length;
      if (!m) return 0;
      if (m === 1) return trapTime(lens[0], speed, A);
      var cs = new Array(m + 1);
      for (var i2 = 0; i2 <= m; i2++) cs[i2] = 0;
      for (var i3 = 1; i3 < m; i3++) {
        var dot = -(ux[i3 - 1] * ux[i3] + uy[i3 - 1] * uy[i3]);
        if (dot > 1) dot = 1; if (dot < -1) dot = -1;
        var phi = Math.acos(dot), sn = Math.sin(phi / 2);
        var vc = sn > 0.999 ? speed : Math.sqrt(Math.max(0, A * JD * sn / (1 - sn)));
        cs[i3] = Math.min(vc, speed);
      }
      for (var f = 0; f < m; f++) {
        var lim = Math.sqrt(cs[f] * cs[f] + 2 * A * lens[f]);
        if (cs[f + 1] > lim) cs[f + 1] = lim;
        if (cs[f + 1] > speed) cs[f + 1] = speed;
      }
      for (var b = m - 1; b >= 0; b--) {
        var lim2 = Math.sqrt(cs[b + 1] * cs[b + 1] + 2 * A * lens[b]);
        if (cs[b] > lim2) cs[b] = lim2;
        if (cs[b] > speed) cs[b] = speed;
      }
      var t = 0;
      for (var s2 = 0; s2 < m; s2++) {
        var d = lens[s2], v0 = cs[s2], v1 = cs[s2 + 1];
        var dacc = (2 * speed * speed - v0 * v0 - v1 * v1) / (2 * A);
        if (dacc >= d) {
          var vp = Math.sqrt(Math.max(0, (2 * A * d + v0 * v0 + v1 * v1) / 2));
          t += (vp - v0) / A + (vp - v1) / A;
        } else {
          t += (speed - v0) / A + (speed - v1) / A + (d - dacc) / speed;
        }
      }
      return t;
    }

    function extrudeTo(x, y, speedMmS) {
      var len = Math.sqrt(dist2(cur.x, cur.y, x, y));
      var de = len * opts.layerHeight * LW / FILAMENT_AREA;
      E += de;
      filamentMm += de;
      if (activePathType === 'support' || activePathType === 'supportInterface') supportFilamentMm += de;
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
      estTime += opts.retraction / opts.retractSpeed;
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
        // krotkie polaczenie (np. snake infill) — wytlaczaj w trakcie dojazdu (limit przeplywu!)
        var connSpeed = Math.min(opts.sparseSpeed * 0.8, opts.maxFlow / (opts.layerHeight * LW));
        extrudeTo(x, y, connSpeed);
        estTime += trapTime(d, connSpeed, opts.printAccel);
        return;
      }
      if (d > 0.8) {
        doRetract();
        if (opts.zHop > 0) {
          lines.push('G1 Z' + (z + opts.zHop).toFixed(3) + ' F1200');
          estTime += trapTime(opts.zHop, 20, opts.travelAccel);
          zHopped = true;
        }
      }
      lines.push('G0 X' + x.toFixed(2) + ' Y' + y.toFixed(2) +
        ' F' + Math.round(opts.travelSpeed * 60));
      cur.x = x; cur.y = y;
      estTime += trapTime(d, opts.travelSpeed, opts.travelAccel);
      if (zHopped) {
        lines.push('G1 Z' + z.toFixed(3) + ' F1200');
        estTime += trapTime(opts.zHop, 20, opts.travelAccel);
        zHopped = false;
      }
      cur.z = z;
    }
    function printPath(path, layerIndex, z) {
      var pts = path.pts;
      if (pts.length < 2) return;
      var speed;
      if (path.type === 'outer') speed = opts.outerWallSpeed;
      else if (path.type === 'wall') speed = opts.innerWallSpeed;
      else if (path.type === 'solid') speed = opts.solidSpeed;
      else if (path.type === 'support') speed = opts.sparseSpeed * 0.65;
      else if (path.type === 'supportInterface') speed = opts.sparseSpeed * 0.5;
      else speed = opts.sparseSpeed;
      if (layerIndex === 0) speed = Math.min(speed, opts.firstLayerSpeed);
      var flowCap = opts.maxFlow / (opts.layerHeight * LW);
      if (speed > flowCap) speed = flowCap;
      if (speed < 5) speed = 5;

      activePathType = path.type;
      travelTo(pts[0][0], pts[0][1], z, path.canConnect === true);
      doUnretract();
      for (var i = 1; i < pts.length; i++) extrudeTo(pts[i][0], pts[i][1], speed);
      if (path.closed) extrudeTo(pts[0][0], pts[0][1], speed);
      estTime += pathTime(pts, path.closed, speed);
      activePathType = null;
    }


    /* ---- lokalne warstwy solidne (flat top/bottom surfaces) ---- */
    // Globalne pierwsze/ostatnie warstwy to za mało: płaskie powierzchnie
    // w środku modelu (np. góra stopy, bark, góra zapinki) też muszą być
    // pełne, inaczej gyroid wychodzi na wierzch. Wykrywamy urwanie obrysu
    // między warstwami (próbki odsunięte 1,6 mm od krawędzi, żeby łagodne
    // kopuły nie były błędnie traktowane jak płaski sufit).
    var skinFlags = new Uint8Array(totalLayers); // bit1 = dół solidny, bit2 = góra solidna
    for (var sf0 = 0; sf0 < Math.min(opts.bottomLayers, totalLayers); sf0++) skinFlags[sf0] |= 1;
    for (var sf1 = Math.max(0, totalLayers - opts.topLayers); sf1 < totalLayers; sf1++) skinFlags[sf1] |= 2;
    var layerQueue = [];
    var prevOuterLoops = null;

    function endedLoopCentroids(prevLoops, nextLoops) {
      var ended = [];
      for (var i = 0; i < prevLoops.length; i++) {
        var lp = prevLoops[i];
        if (lp.length < 3) continue;
        var inset = offsetLoop(lp, 1.6);
        if (!inset || inset.length < 3) continue;
        var cx = 0, cy = 0;
        for (var v = 0; v < lp.length; v++) { cx += lp[v][0]; cy += lp[v][1]; }
        cx /= lp.length; cy /= lp.length;
        var step = Math.max(1, Math.floor(inset.length / 28));
        var hasOutside = false;
        for (var j = 0; j < inset.length; j += step) {
          var inside = false;
          for (var k = 0; k < nextLoops.length; k++) {
            if (pointInPolygon(inset[j][0], inset[j][1], nextLoops[k])) { inside = true; break; }
          }
          if (!inside) { hasOutside = true; break; }
        }
        if (hasOutside) ended.push({ x: cx, y: cy });
      }
      return ended;
    }

    function emitLayer(d) {
      var layer = d.layer, zTop = d.zTop, zSlice = d.zSlice;
      var isBottomSolid = (skinFlags[layer] & 1) !== 0;
      var isTopSolid = (skinFlags[layer] & 2) !== 0;
      if (layer === 0 && opts.brimWidth > 0 && d.outerLoops.length) {
        lines.push(';TYPE:Brim');
        for (var bl = 0; bl < d.outerLoops.length; bl++) {
          for (var bo = LW * 0.5; bo < opts.brimWidth; bo += LW) {
            var bpts = offsetLoop(d.outerLoops[bl], -bo);
            if (bpts && bpts.length >= 3) {
              printPath({ pts: bpts, closed: true, type: 'wall' }, 0, zTop);
            }
          }
        }
      }
      if (layer === 0 && opts.skirt && d.outerLoops.length) {
        lines.push(';TYPE:Skirt');
        for (var sk = 0; sk < d.outerLoops.length; sk++) {
          var skirtPts = offsetLoop(d.outerLoops[sk], -4);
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
      lines.push(';LAYER:' + (layer + 1) + '/' + totalLayers);
      if (layer === 0) lines.push(';TYPE:Bottom');
      if (layer === 0) {
        lines.push('M106 S0');
      } else if (layer === opts.fanOffLayers) {
        lines.push('M106 S' + Math.round(255 * opts.fanSpeed / 100));
      }
      var infillPaths = [];
      if (d.boundaries.length && d.layerBBox.minX !== Infinity) {
        var solidBnd = null, sparseBnd = null;
        if (isBottomSolid || isTopSolid) {
          if (isTopSolid && !isBottomSolid && d.topSolidLoops && d.topSolidLoops.size) {
            solidBnd = []; sparseBnd = [];
            for (var bi = 0; bi < d.boundaries.length; bi++) {
              if (d.topSolidLoops.has(d.boundaryLoops[bi])) solidBnd.push(d.boundaries[bi]);
              else sparseBnd.push(d.boundaries[bi]);
            }
            if (!solidBnd.length) { solidBnd = d.boundaries; sparseBnd = []; }
          } else {
            solidBnd = d.boundaries; sparseBnd = [];
          }
        } else {
          sparseBnd = d.boundaries;
        }
        if (solidBnd && solidBnd.length) {
          var solidPaths = generateInfill(solidBnd, d.layerBBox, LW * 0.98,
            (layer % 2 === 0) ? 45 : -45);
          for (var sp = 0; sp < solidPaths.length; sp++) {
            solidPaths[sp].type = 'solid';
            solidPaths[sp].canConnect = true;
          }
          infillPaths = infillPaths.concat(solidPaths);
        }
        if (sparseBnd && sparseBnd.length && opts.infillPercent > 0) {
          var spacing2 = LW * 100 / Math.max(1, opts.infillPercent);
          var sparse2;
          if (opts.infillPattern === 'rectilinear') {
            sparse2 = generateInfill(sparseBnd, d.layerBBox, spacing2,
              (layer % 2 === 0) ? 45 : -45);
            for (var ip2 = 0; ip2 < sparse2.length; ip2++) sparse2[ip2].canConnect = true;
          } else {
            sparse2 = generateGyroidInfill(sparseBnd, d.layerBBox, spacing2, zSlice);
          }
          infillPaths = infillPaths.concat(sparse2);
        }
      }
      if (d.supportPaths.length) lines.push(';TYPE:Support (tree)');
      var ordered = d.wallPaths.concat(d.supportPaths, infillPaths);
      for (var pp2 = 0; pp2 < ordered.length; pp2++) {
        printPath(ordered[pp2], layer, zTop);
      }
    }

    /* ---- glowna petla warstw ---- */
    var active = [];
    var ptr = 0;
    var supActive = [];
    var supPtr = 0;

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
        if (ptsHit.length === 2 && dist2(ptsHit[0][0], ptsHit[0][1], ptsHit[1][0], ptsHit[1][1]) > 1e-6) {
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
      var boundaryLoops = []; // obrys źródłowy dla każdego boundary (do lokalnych sufitów)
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
        // szew z tyłu modelu: obróć obrys tak, by zaczynał się od tylnej krawędzi
        if (loop.isOuter && opts.seam === 'rear' && loop.pts.length >= 3) {
          if (signedArea(loop.pts) < 0) loop.pts.reverse(); // CCW: offsetLoop nie odwróci nam startu
          var cenX = 0;
          for (var cxq = 0; cxq < loop.pts.length; cxq++) cenX += loop.pts[cxq][0];
          cenX /= loop.pts.length;
          var rearIdx = 0, rearY = -Infinity;
          for (var rj = 0; rj < loop.pts.length; rj++) {
            var py2 = loop.pts[rj][1];
            if (py2 > rearY + 1e-9 ||
                (Math.abs(py2 - rearY) <= 1e-9 && Math.abs(loop.pts[rj][0] - cenX) < Math.abs(loop.pts[rearIdx][0] - cenX))) {
              rearY = py2; rearIdx = rj;
            }
          }
          if (rearIdx > 0) loop.pts = loop.pts.slice(rearIdx).concat(loop.pts.slice(0, rearIdx));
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
        if (bnd) { boundaries.push(bnd); boundaryLoops.push(loop); }
        else if (opts.walls === 0) { boundaries.push(loop.pts); boundaryLoops.push(loop); }
      }

      // Otwarte lancuchy (np. drobne uszkodzenia siatki) — drukuj jako sciane
      for (var op = 0; op < chained.openPaths.length; op++) {
        if (chained.openPaths[op].length >= 2) {
          wallPaths.push({ pts: chained.openPaths[op], closed: false, type: 'wall' });
        }
      }

      // --- podpory drzewiaste: tnij siatke podpór w tej samej warstwie ---
      var supportPaths = [];
      if (supTris) {
        while (supPtr < supCount && supMinZs[supOrder[supPtr]] <= zSlice) {
          var soi = supOrder[supPtr++];
          if (supMaxZs[soi] >= zSlice) supActive.push(soi);
        }
        supActive = supActive.filter(function (idx) { return supMaxZs[idx] >= zSlice; });

        var supSegments = [];
        for (var sai = 0; sai < supActive.length; sai++) {
          var sbase = supActive[sai] * 9;
          var shits = [];
          collectHit(supTris[sbase], supTris[sbase + 1], supTris[sbase + 2],
                     supTris[sbase + 3], supTris[sbase + 4], supTris[sbase + 5], zSlice, shits);
          collectHit(supTris[sbase + 3], supTris[sbase + 4], supTris[sbase + 5],
                     supTris[sbase + 6], supTris[sbase + 7], supTris[sbase + 8], zSlice, shits);
          collectHit(supTris[sbase + 6], supTris[sbase + 7], supTris[sbase + 8],
                     supTris[sbase], supTris[sbase + 1], supTris[sbase + 2], zSlice, shits);
          if (shits.length === 2 && dist2(shits[0][0], shits[0][1], shits[1][0], shits[1][1]) > 1e-6) supSegments.push([shits[0][0], shits[0][1], shits[1][0], shits[1][1]]);
        }

        if (supSegments.length) {
          var supChained = chainSegments(supSegments);
          for (var sli = 0; sli < supChained.loops.length; sli++) {
            var sloop = supChained.loops[sli];
            var scx = 0, scy = 0;
            var sMinX = Infinity, sMinY = Infinity, sMaxX = -Infinity, sMaxY = -Infinity;
            for (var spv = 0; spv < sloop.length; spv++) {
              scx += sloop[spv][0]; scy += sloop[spv][1];
              if (sloop[spv][0] < sMinX) sMinX = sloop[spv][0];
              if (sloop[spv][0] > sMaxX) sMaxX = sloop[spv][0];
              if (sloop[spv][1] < sMinY) sMinY = sloop[spv][1];
              if (sloop[spv][1] > sMaxY) sMaxY = sloop[spv][1];
            }
            scx /= sloop.length; scy /= sloop.length;
            var isInterface = supportTouchNear(scx, scy, zSlice);
            var supType = isInterface ? 'supportInterface' : 'support';
            var sBox = { minX: sMinX, minY: sMinY, maxX: sMaxX, maxY: sMaxY };
            var sDim = Math.max(sMaxX - sMinX, sMaxY - sMinY);
            var sBoundary = offsetLoop(sloop, LW);
            // Cienkie galezie (srednica < 2.8 mm) drukujemy tylko scianka (rurociag),
            // pnie z rzadkim wypelnieniem, a pelne tylko warstwy stykowe i podstawe pnia.
            var solidSupport = isInterface || layer < 3;
            if (sBoundary && (solidSupport || sDim > 2.8)) {
              var sSpacing = solidSupport ? LW * 0.95 : 1.15;
              var sInfill = generateInfill([sBoundary], sBox, sSpacing, (layer % 2 === 0) ? 45 : -45);
              for (var sif = 0; sif < sInfill.length; sif++) {
                sInfill[sif].type = supType;
                sInfill[sif].canConnect = true;
                supportPaths.push(sInfill[sif]);
              }
            }
            supportPaths.push({ pts: sloop, closed: true, type: supType });
          }
          for (var sop = 0; sop < supChained.openPaths.length; sop++) {
            if (supChained.openPaths[sop].length >= 2) {
              supportPaths.push({ pts: supChained.openPaths[sop], closed: false, type: 'support' });
            }
          }
        }
      }

      // lokalne sufity/podłogi: porównaj obrysy z poprzednią warstwą
      var curOuter = [];
      for (var co = 0; co < loops.length; co++) if (loops[co].isOuter) curOuter.push(loops[co].pts);
      if (prevOuterLoops && prevOuterLoops.length && curOuter.length) {
        var endedTop = endedLoopCentroids(prevOuterLoops, curOuter);
        if (endedTop.length) {
          for (var q = 0; q < layerQueue.length; q++) {
            var qd = layerQueue[q];
            if (qd.layer < layer - opts.topLayers || qd.layer >= layer) continue;
            if (!qd.topSolidLoops) qd.topSolidLoops = new Set();
            for (var el = 0; el < qd.loops.length; el++) {
              var qloop = qd.loops[el];
              if (!qloop.isOuter) continue;
              var qcx = 0, qcy = 0;
              for (var qv = 0; qv < qloop.pts.length; qv++) { qcx += qloop.pts[qv][0]; qcy += qloop.pts[qv][1]; }
              qcx /= qloop.pts.length; qcy /= qloop.pts.length;
              for (var ec = 0; ec < endedTop.length; ec++) {
                var edx = qcx - endedTop[ec].x, edy = qcy - endedTop[ec].y;
                if (edx * edx + edy * edy < 36) { qd.topSolidLoops.add(qloop); break; }
              }
            }
            if (qd.topSolidLoops.size) skinFlags[qd.layer] |= 2;
          }
          // warstwy starsze niż kolejka (nie powinno się zdarzyć) też oznacz globalnie
          for (var k2 = Math.max(0, layer - opts.topLayers); k2 < layer; k2++) skinFlags[k2] |= 2;
        }
        var begunBottom = endedLoopCentroids(curOuter, prevOuterLoops);
        if (begunBottom.length) {
          var upTo = Math.min(totalLayers - 1, layer + opts.bottomLayers - 1);
          for (var k3 = layer; k3 <= upTo; k3++) skinFlags[k3] |= 1;
        }
      }
      prevOuterLoops = curOuter;

      // kolejkuj warstwę; emituj z opóźnieniem solidLayers, żeby flagi
      // lokalnych sufitów zdążyły się ustawić przed wypisaniem warstwy
      layerQueue.push({
        layer: layer, zTop: zTop, zSlice: zSlice,
        wallPaths: wallPaths, boundaries: boundaries, layerBBox: layerBBox,
        supportPaths: supportPaths, outerLoops: curOuter,
        loops: loops, boundaryLoops: boundaryLoops
      });
      while (layerQueue.length > Math.max(opts.topLayers, opts.bottomLayers)) emitLayer(layerQueue.shift());

      if (onProgress && (layer % 2 === 0 || layer === totalLayers - 1)) {
        onProgress(layer + 1, totalLayers);
        // oddaj sterowanie UI na iPhone (nie zamrazaj strony)
        await new Promise(function (res) { setTimeout(res, 0); });
      }
    }

    while (layerQueue.length) emitLayer(layerQueue.shift());

    // ---- naglowek i zakonczenie (dopisywane na poczatku / koncu) ----
    var filamentGrams = filamentMm * FILAMENT_AREA / 1000 * PETG_DENSITY;
    var _dNow = new Date();
    function _pad2(v) { return (v < 10 ? '0' : '') + v; }
    var generatedByLine = '; generated by NeptuneSlicer 1.0 on ' + _dNow.getFullYear() + '-' +
      _pad2(_dNow.getMonth() + 1) + '-' + _pad2(_dNow.getDate()) + ' at ' +
      _pad2(_dNow.getHours()) + ':' + _pad2(_dNow.getMinutes()) + ':' + _pad2(_dNow.getSeconds());
    var estimatedSeconds = Math.round(estTime);
    var header = [
      generatedByLine,
      ';TIME:' + estimatedSeconds,
      '; max_z_height: ' + modelHeight.toFixed(2),
      '; ====================================================================',
      '; Wygenerowane przez Neptune Slicer (webapp) - STL -> G-code',
      '; Drukarka: Elegoo Neptune 4 Plus (Klipper), stol 320x320x385 mm',
      '; Filament: PETG 1.75 mm, dysza 0.4 mm',
      '; Warstwy: ' + totalLayers + ' x ' + opts.layerHeight + ' mm',
      '; Scianki: ' + opts.walls + ', wypelnienie: ' + opts.infillPercent + '% (' + opts.infillPattern + ')',
      '; Temperatura dyszy: ' + opts.nozzleTemp + ' C, stolu: ' + opts.bedTemp + ' C',
      '; Szac. zuzycie filamentu: ' + filamentGrams.toFixed(1) + ' g (' +
        (filamentMm / 1000).toFixed(2) + ' m)',
      '; Podpory drzewiaste: ' + (supportPlan ?
        supportPlan.touchPoints.length + ' punktow styku, ' + supportPlan.trunkCount + ' pni, ' +
        (supportFilamentMm * FILAMENT_AREA / 1000 * PETG_DENSITY).toFixed(1) + ' g filamentu' :
        'wylaczone') + ' (kat zwisu od ' + opts.supportAngle + ' deg)',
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

    if (opts.pressureAdvance > 0) header.splice(header.length - 1, 0,
      'SET_PRESSURE_ADVANCE ADVANCE=' + opts.pressureAdvance.toFixed(3));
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
      '',
      '; --- Metadane dla Moonraker/Fluidd (format zgodny z PrusaSlicer/Orca) ---',
      '; estimated printing time = ' + formatDurationMeta(estimatedSeconds),
      '; layer_height = ' + opts.layerHeight,
      '; first_layer_height = ' + opts.layerHeight,
      '; filament used [mm] = ' + filamentMm.toFixed(1),
      '; filament used [g] = ' + filamentGrams.toFixed(1),
      '; total filament used [g] = ' + filamentGrams.toFixed(1),
      '; filament_type = PETG',
      '; filament_settings_id = PETG',
      '; nozzle_diameter = 0.4',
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
        infillPattern: opts.infillPattern,
        supportTouchPoints: supportPlan ? supportPlan.touchPoints.length : 0,
        supportTrunks: supportPlan ? supportPlan.trunkCount : 0,
        supportBranches: supportPlan ? supportPlan.branchCount : 0,
        supportPillars: supportPlan ? supportPlan.pillarCount : 0,
        supportFilamentMm: supportFilamentMm,
        supportFilamentGrams: supportFilamentMm * FILAMENT_AREA / 1000 * PETG_DENSITY,
        warnings: warnings
      }
    };
  }

  function collectHit(x1, y1, z1, x2, y2, z2, zPlane, out) {
    var above1 = z1 > zPlane, above2 = z2 > zPlane;
    var belowEq1 = z1 <= zPlane, belowEq2 = z2 <= zPlane;
    if ((belowEq1 && above2) || (belowEq2 && above1)) {
      var t = (zPlane - z1) / (z2 - z1);
      // Przy cieciu blisko wierzcholka (t~0/1) dosnapuj punkt do wierzcholka,
      // inaczej lancuchowanie odcinkow rozrywa petle (luka > tolerancji 0,06 mm).
      if (t < 0.03) out.push([x1, y1]);
      else if (t > 0.97) out.push([x2, y2]);
      else out.push([x1 + (x2 - x1) * t, y1 + (y2 - y1) * t]);
    }
  }

  // Format czasu dla metadanych Moonrakera (np. "1h 5m 30s") — parser Prusa/Orca
  // w Moonraker spacings szuka wzorcow (\d+)d/(\d+)h/(\d+)m/(\d+)s w tej linii.
  function formatDurationMeta(sec) {
    sec = Math.max(0, Math.round(sec));
    var d = Math.floor(sec / 86400);
    var h = Math.floor((sec % 86400) / 3600);
    var m = Math.floor((sec % 3600) / 60);
    var s = sec % 60;
    var parts = [];
    if (d) parts.push(d + 'd');
    if (h || d) parts.push(h + 'h');
    if (m || h || d) parts.push(m + 'm');
    parts.push(s + 's');
    return parts.join(' ');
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


  /* --- Kilka modeli na jednym stole (ZIP: "wszystkie na stole") ---
     Zachłanne pakowanie półkowe (shelf packing) na stole bedX x bedY:
     modele układane od największego pola powierzchni, w wierszach
     (półkach), z opcjonalnym obrotem o 90 stopni, gdy pasuje lepiej.
     Zwraca placements [{x,y,w,h,rotated}] w stole (min. róg, mm, po skali),
     w oryginalnej kolejności elementów wejściowych. */
  function packModelsOnBed(sizes, options) {
    var opts = Object.assign({ bedX: 320, bedY: 320, margin: 4, gap: 6 }, options || {});
    var innerW = opts.bedX - 2 * opts.margin;
    var innerH = opts.bedY - 2 * opts.margin;
    function orientations(sz) {
      if (Math.abs(sz.x - sz.y) < 1e-9) return [{ w: sz.x, h: sz.y, rot: false }];
      return [
        { w: sz.x, h: sz.y, rot: false },
        { w: sz.y, h: sz.x, rot: true }
      ];
    }
    function byShelf(order) {
      var placements = new Array(sizes.length);
      var x = 0, y = 0, rowH = 0, usedW = 0, fits = true, inRow = false;
      order.forEach(function (idx) {
        var ors = orientations(sizes[idx]).filter(function (o) { return o.w <= innerW + 1e-9; });
        if (!ors.length) {
          var o0 = orientations(sizes[idx])[0];
          fits = false;
          placements[idx] = { x: opts.margin, y: opts.margin + y, w: o0.w, h: o0.h, rotated: o0.rot };
          usedW = Math.max(usedW, o0.w);
          return;
        }
        function pickShortest(list) {
          var best = list[0];
          list.forEach(function (o) {
            if (o.h < best.h - 1e-9 || (Math.abs(o.h - best.h) <= 1e-9 && o.w < best.w)) best = o;
          });
          return best;
        }
        var choice = null;
        if (inRow) {
          var fitting = ors.filter(function (o) { return x + o.w <= innerW + 1e-9; });
          if (fitting.length) choice = pickShortest(fitting);
        }
        if (!choice) {
          if (inRow) { y += rowH + opts.gap; x = 0; rowH = 0; inRow = false; }
          choice = pickShortest(ors);
        }
        placements[idx] = {
          x: opts.margin + x, y: opts.margin + y,
          w: choice.w, h: choice.h, rotated: choice.rot
        };
        x += choice.w + opts.gap;
        rowH = Math.max(rowH, choice.h);
        inRow = true;
        usedW = Math.max(usedW, placements[idx].x - opts.margin + choice.w);
      });
      var usedH = inRow ? y + rowH : 0;
      if (usedH > innerH + 1e-9) fits = false;
      return { fits: fits, placements: placements, usedWidth: usedW, usedHeight: usedH, bedX: opts.bedX, bedY: opts.bedY };
    }
    var order = sizes.map(function (_, i) { return i; });
    order.sort(function (a, b) { return sizes[b].x * sizes[b].y - sizes[a].x * sizes[a].y; });
    return byShelf(order);
  }

  /* Scalanie kilku osobnych modeli w jedną siatkę rozłożoną na stole.
     parts: [{triangles}] (bbox liczony wewnątrz), alignments z packModelsOnBed.
     Każdy model jest najpierw sprowadzany dominimum (minX/minY/minZ -> 0),
     opcjonalnie obracany o 90 stopni, skalowany i przesuwany na swoją pozycję.
     Obrót o +90 stopni wokół Z jest rotacją właściwą (orientacja trójkątów bez zmian). */
  function buildPackedTriangles(parts, placements, scale) {
    var s = (scale == null) ? 1 : scale;
    var total = 0;
    parts.forEach(function (part) { total += part.triangles.length; });
    var out = new Float32Array(total);
    var off = 0;
    parts.forEach(function (part, pi) {
      var bb = computeBBox(part.triangles);
      var pl = placements[pi];
      var tris = part.triangles;
      var w0 = bb.sizeX * s;
      for (var i = 0; i < tris.length; i += 3) {
        var lx = (tris[i] - bb.minX) * s;
        var ly = (tris[i + 1] - bb.minY) * s;
        var lz = (tris[i + 2] - bb.minZ) * s;
        var rx, ry;
        if (pl.rotated) { rx = ly; ry = w0 - lx; }
        else { rx = lx; ry = ly; }
        out[off++] = rx + pl.x;
        out[off++] = ry + pl.y;
        out[off++] = lz;
      }
    });
    return out;
  }

  global.NeptuneSlicer = {
    detectFileType: detectFileType,
    parseSTL: parseSTL,
    parse3MF: parse3MF,
    computeBBox: computeBBox,
    meshVolume: meshVolume,
    planTreeSupports: planTreeSupports,
    generateGyroidInfill: generateGyroidInfill,
    generateInfill: generateInfill,
    formatDurationMeta: formatDurationMeta,
    sliceModel: sliceModel,
    packModelsOnBed: packModelsOnBed,
    buildPackedTriangles: buildPackedTriangles,
    formatTime: formatTime,
    FILAMENT_AREA: FILAMENT_AREA
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = global.NeptuneSlicer;
})(typeof window !== 'undefined' ? window : globalThis);
