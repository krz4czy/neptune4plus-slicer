/* Testy slicera w Node:  node test/slicer.test.js */
const fs = require('fs');
const os = require('os');
const path = require('path');
const S = require('../src/slicer.js');

function binarySTL(tris) { // tris: plaska lista wspolrzednych (9 na trojkat)
  const count = tris.length / 9;
  const buf = Buffer.alloc(84 + count * 50);
  buf.write('test model', 0, 'ascii');
  buf.writeUInt32LE(count, 80);
  let off = 84;
  for (let i = 0; i < count; i++) {
    for (let v = 0; v < 9; v++) buf.writeFloatLE(tris[i * 9 + v], off + 12 + v * 4);
    off += 50;
  }
  return buf;
}
function box(x0, y0, z0, x1, y1, z1) {
  const c = [[x0,y0,z0],[x1,y0,z0],[x1,y1,z0],[x0,y1,z0],[x0,y0,z1],[x1,y0,z1],[x1,y1,z1],[x0,y1,z1]];
  const faces = [[0,2,1],[0,3,2],[4,5,6],[4,6,7],[0,1,5],[0,5,4],[1,2,6],[1,6,5],[2,3,7],[2,7,6],[3,0,4],[3,4,7]];
  const tris = [];
  for (const f of faces) for (const ix of f) tris.push(c[ix]);
  return tris.flat();
}
function toAB(buf) { return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength); }
function assert(cond, msg) { if (!cond) { console.error('FAIL:', msg); process.exit(1); } console.log('ok -', msg); }

(async () => {
  // 1) Binarny STL o "zlym" rozszerzeniu rozpoznawany po zawartosci
  const buf = binarySTL(box(0, 0, 0, 20, 20, 20));
  assert(S.detectFileType(toAB(buf)) === 'stl-binary', 'wykrywanie binarnego STL po magicznych bajtach');
  const model = S.parseSTL(toAB(buf));
  assert(model.triangleCount === 12, 'parsowanie: 12 trojkatow szescianu');
  assert(Math.abs(S.meshVolume(model.triangles) - 8000) < 1, 'objetosc szescianu 20mm = 8000 mm3');

  // 2) Cięcie szescianu
  const res = await S.sliceModel(model.triangles,
    { layerHeight: 0.2, walls: 3, infillPercent: 15, nozzleTemp: 242, bedTemp: 80 });
  assert(res.stats.layers === 100, '100 warstw dla 20 mm / 0.2 mm');
  assert(res.gcode.includes('M109 S242') && res.gcode.includes('M190 S80'), 'naglowek PETG (dysza/stol)');
  assert(res.gcode.split('\n').filter(l => l.startsWith(';LAYER:')).length === 100, 'komentarze warstw');
  assert(res.stats.filamentGrams > 2 && res.stats.filamentGrams < 6, 'szacunek filamentu ~2-6 g: ' + res.stats.filamentGrams.toFixed(1) + ' g');
  let outOfBed = 0;
  for (const line of res.gcode.split('\n')) {
    const mx = line.match(/X(-?[\d.]+)/), my = line.match(/Y(-?[\d.]+)/);
    if (mx && (parseFloat(mx[1]) < 0 || parseFloat(mx[1]) > 320)) outOfBed++;
    if (my && (parseFloat(my[1]) < 0 || parseFloat(my[1]) > 320)) outOfBed++;
  }
  assert(outOfBed === 0, 'wszystkie wspolrzedne w granicach stolu 320x320');

  // 3) ASCII STL
  const cube = box(0, 0, 0, 10, 10, 10);
  let ascii = 'solid test\n';
  for (let i = 0; i < cube.length; i += 9) {
    ascii += ' facet normal 0 0 0\n  outer loop\n';
    for (let v = 0; v < 3; v++) ascii += `   vertex ${cube[i+v*3]} ${cube[i+v*3+1]} ${cube[i+v*3+2]}\n`;
    ascii += '  endloop\n endfacet\n';
  }
  ascii += 'endsolid test\n';
  const ab = new TextEncoder().encode(ascii).buffer;
  assert(S.detectFileType(ab) === 'stl-ascii', 'wykrywanie ASCII STL');
  assert(S.parseSTL(ab).triangleCount === 12, 'parsowanie ASCII STL');

  // 4) Minimalny 3MF
  const xml = '<?xml version="1.0"?><model><resources><object id="1"><mesh><vertices>' +
    '<v x="0" y="0" z="0"/><v x="10" y="0" z="0"/><v x="0" y="10" z="0"/><v x="0" y="0" z="10"/>' +
    '</vertices><triangles><t v1="0" v2="1" v3="3"/><t v1="0" v2="3" v3="2"/><t v1="0" v2="2" v3="1"/>' +
    '</triangles></mesh></object></resources></model>';
  const m3 = S.parse3MF(xml);
  assert(m3.triangleCount === 3, 'parsowanie 3MF (3 trojkaty)');

  // 5) Zbyt duży model -> ostrzezenie
  const big = S.parseSTL(toAB(binarySTL(box(0, 0, 0, 400, 10, 10))));
  const resBig = await S.sliceModel(big.triangles, { layerHeight: 0.28 });
  assert(resBig.stats.warnings.length > 0, 'ostrzezenie o modelu wiekszym niz stol');


  // 6) Podpory drzewiaste: model "grzybek" (nozka + kapelusz z duzym zwisem)
  const mushroom = new Float32Array(
    box(15, 15, 0, 25, 25, 20).concat(box(0, 0, 20, 40, 40, 30)));
  const plan = S.planTreeSupports(mushroom, { supportAngle: 55, bedX: 320, bedY: 320 });
  assert(plan.touchPoints.length > 20, 'podpory: znaleziono punkty styku pod kapeluszem: ' + plan.touchPoints.length);
  assert(plan.trunkCount > 0, 'podpory: zaplanowano pnie: ' + plan.trunkCount);
  assert(plan.triangles.length > 0, 'podpory: wygenerowano siatke podpór (' + (plan.triangles.length / 9) + ' trojkatow)');

  const resSup = await S.sliceModel(mushroom,
    { layerHeight: 0.2, walls: 3, infillPercent: 15, supports: true, supportAngle: 55 });
  assert(resSup.stats.supportTouchPoints > 0, 'podpory w statystykach cięcia');
  assert(resSup.stats.supportFilamentGrams > 0.3, 'podpory zuzywaja filament: ' + resSup.stats.supportFilamentGrams.toFixed(1) + ' g');
  assert(resSup.gcode.includes(';TYPE:Support'), 'G-code zawiera warstwy podpór (TYPE:Support)');
  let supOut = 0;
  for (const line of resSup.gcode.split('\n')) {
    const mx = line.match(/X(-?[\d.]+)/), my = line.match(/Y(-?[\d.]+)/);
    if (mx && (parseFloat(mx[1]) < 0 || parseFloat(mx[1]) > 320)) supOut++;
    if (my && (parseFloat(my[1]) < 0 || parseFloat(my[1]) > 320)) supOut++;
  }
  assert(supOut === 0, 'podpory tez w granicach stolu 320x320');

  const resNoSup = await S.sliceModel(mushroom,
    { layerHeight: 0.2, supports: false });
  assert(resNoSup.stats.supportTouchPoints === 0 && !resNoSup.gcode.includes(';TYPE:Support'),
    'wylaczenie podpór dziala (brak TYPE:Support)');

  const cubePlan = S.planTreeSupports(S.parseSTL(toAB(binarySTL(box(0, 0, 0, 20, 20, 20)))).triangles,
    { supportAngle: 55, bedX: 320, bedY: 320 });
  assert(cubePlan.touchPoints.length === 0, 'szescian bez zwisow -> zero podpór');


  // 7) Metadane czasu dla Moonraker/Fluidd (format Prusa/Orca + Cura TIME)
  function moonrakerPrusaTime(line) {
    const pats = [/(\d+)d/, /(\d+)h/, /(\d+)m/, /(\d+)s/];
    const mult = [86400, 3600, 60, 1];
    let total = 0;
    pats.forEach((re, i) => { const mm = line.match(re); if (mm) total += parseInt(mm[1], 10) * mult[i]; });
    return total;
  }
  for (const sec of [0, 45, 600, 3661, 5025, 90061]) {
    const line = '; estimated printing time = ' + S.formatDurationMeta(sec);
    assert(moonrakerPrusaTime(line) === sec, 'formatDurationMeta dla Moonrakera: ' + sec + ' s');
  }

  // 8) Wypelnienie gyroid: gestosc, granice modelu, metadane w G-code
  const sq = [[[0, 0], [100, 0], [100, 100], [0, 100]]];
  const sqBbox = { minX: 0, minY: 0, maxX: 100, maxY: 100 };
  const gPaths = S.generateGyroidInfill(sq, sqBbox, 0.45 * 100 / 20, 7.3);
  assert(gPaths.length > 10, 'gyroid: wygenerowano sciezki (' + gPaths.length + ')');
  let gLen = 0, gOut = 0;
  for (const gp of gPaths) {
    for (let gi = 1; gi < gp.pts.length; gi++) {
      gLen += Math.hypot(gp.pts[gi][0] - gp.pts[gi - 1][0], gp.pts[gi][1] - gp.pts[gi - 1][1]);
    }
    for (const pt of gp.pts) {
      if (pt[0] < -0.01 || pt[0] > 100.01 || pt[1] < -0.01 || pt[1] > 100.01) gOut++;
    }
  }
  const gDensity = gLen * 0.45 / 10000 * 100;
  assert(gDensity > 14 && gDensity < 27, 'gyroid 20% -> zmierzona gestosc ' + gDensity.toFixed(1) + '%');
  assert(gOut === 0, 'gyroid: wszystkie punkty wewnatrz modelu');

  const cubeG = new Float32Array(box(0, 0, 0, 24, 24, 18));
  const resG = await S.sliceModel(cubeG,
    { layerHeight: 0.2, walls: 3, infillPercent: 15, infillPattern: 'gyroid', supports: false });
  assert(resG.stats.infillPattern === 'gyroid', 'gyroid w statystykach cięcia');
  const timeMatch = resG.gcode.match(/^;TIME:(\d+)$/m);
  assert(timeMatch !== null, 'G-code zawiera ;TIME: (Cura/Moonraker)');
  assert(Math.abs(parseInt(timeMatch[1], 10) - Math.round(resG.stats.printTimeSec)) <= 1,
    ';TIME: zgodne ze statystykami (' + timeMatch[1] + ' s)');
  const estLine = (resG.gcode.match(/^; estimated printing time.*$/m) || [])[0] || '';
  assert(moonrakerPrusaTime(estLine) === parseInt(timeMatch[1], 10),
    'Moonraker (Prusa parser) odczytuje czas ze stopki: ' + estLine);
  assert(/^; generated by NeptuneSlicer 1\.0 on \d{4}-\d{2}-\d{2} at \d{2}:\d{2}:\d{2}$/m.test(resG.gcode),
    'linia generated-by rozpoznawalna przez Moonrakera');

  const resR = await S.sliceModel(cubeG,
    { layerHeight: 0.2, walls: 3, infillPercent: 15, infillPattern: 'rectilinear', supports: false });
  assert(resR.stats.infillPattern === 'rectilinear' && /^;TIME:\d+$/m.test(resR.gcode),
    'rectilinear nadal dostepny i tez ma ;TIME:');
  assert(resG.gcode !== resR.gcode, 'gyroid i rectilinear daja rozny G-code');

  // 9) PRO: prędkosci per typ, limit przeplywu, seam z tylu, brim, warstwy top/bottom
  const resPro = await S.sliceModel(cubeG,
    { layerHeight: 0.2, walls: 3, infillPercent: 15, infillPattern: 'rectilinear', supports: false,
      printSpeed: 200, outerWallSpeed: 33, innerWallSpeed: 44, solidSpeed: 55, sparseSpeed: 200, brimWidth: 5 });
  assert(resPro.gcode.includes('F1980'), 'PRO: scianka zewn. 33 mm/s -> F1980');
  assert(resPro.gcode.includes('F2640'), 'PRO: scianka wewn. 44 mm/s -> F2640');
  assert(resPro.gcode.includes(';TYPE:Brim'), 'PRO: brim obecny w G-code');
  assert(resPro.gcode.includes('SET_PRESSURE_ADVANCE'), 'PRO: pressure advance w kodzie startowym');
  let maxF = 0;
  for (const mm of resPro.gcode.matchAll(/G1 X[^\n]*E[^\n]*F(\d+)/g)) maxF = Math.max(maxF, parseInt(mm[1], 10));
  assert(maxF <= 6667, 'PRO: limit przeplywu 10 mm3/s trzyma predkosc wyciskania (max F=' + maxF + ')');
  const l1part = resPro.gcode.split(';LAYER:1/')[1] || '';
  const m1 = l1part.match(/G1 X[\d.]+ Y([\d.]+)[^\n]*E/);
  assert(m1 && parseFloat(m1[1]) > 165, 'PRO: seam z tylu modelu (pierwszy ruch warstwy 1, Y=' + (m1 ? m1[1] : '?') + ')');
  const resTop1 = await S.sliceModel(cubeG,
    { layerHeight: 0.2, walls: 3, infillPercent: 10, infillPattern: 'rectilinear', supports: false, topLayers: 1, bottomLayers: 1 });
  const resTop5 = await S.sliceModel(cubeG,
    { layerHeight: 0.2, walls: 3, infillPercent: 10, infillPattern: 'rectilinear', supports: false, topLayers: 5, bottomLayers: 5 });
  assert(resTop5.stats.filamentGrams > resTop1.stats.filamentGrams + 0.25,
    'PRO: wiecej warstw solidnych = wiecej filamentu (' + resTop1.stats.filamentGrams.toFixed(1) +
    ' g vs ' + resTop5.stats.filamentGrams.toFixed(1) + ' g)');


  // 10) ZIP "wszystkie na stole": pakowanie półkowe + scalanie modeli
  const sizes10 = [
    { x: 150, y: 80 }, { x: 80, y: 150 },
    { x: 100, y: 100 }, { x: 100, y: 100 }, { x: 100, y: 100 }
  ];
  const pack10 = S.packModelsOnBed(sizes10, { bedX: 320, bedY: 320, margin: 4, gap: 6 });
  assert(pack10.fits, 'PACK: 5 modeli miesci sie na stole 320x320 (uzyte ' +
    Math.round(pack10.usedWidth) + 'x' + Math.round(pack10.usedHeight) + ' mm)');
  let overlap10 = false;
  for (let a = 0; a < pack10.placements.length; a++) {
    for (let b = a + 1; b < pack10.placements.length; b++) {
      const A = pack10.placements[a], B = pack10.placements[b];
      const sep = (A.x + A.w <= B.x + 1e-9) || (B.x + B.w <= A.x + 1e-9) ||
                  (A.y + A.h <= B.y + 1e-9) || (B.y + B.h <= A.y + 1e-9);
      if (!sep) overlap10 = true;
    }
  }
  assert(!overlap10, 'PACK: zadne dwa modele sie nie nakladaja');
  const packBig = S.packModelsOnBed([{ x: 400, y: 50 }, { x: 50, y: 50 }]);
  assert(!packBig.fits, 'PACK: model wiekszy niz stol -> fits=false');

  const cubeA10 = new Float32Array(box(0, 0, 0, 40, 30, 20));
  const cubeB10 = new Float32Array(box(100, 100, 5, 140, 130, 25)); // ten sam rozmiar, inny offset/Z w STL
  const parts10 = [{ triangles: cubeA10 }, { triangles: cubeB10 }];
  const sizesAB = parts10.map(pt => {
    const bb = S.computeBBox(pt.triangles);
    return { x: bb.sizeX, y: bb.sizeY, z: bb.sizeZ };
  });
  const packAB = S.packModelsOnBed(sizesAB);
  assert(packAB.fits, 'PACK: dwie kostki miesca sie na stole');
  const merged10 = S.buildPackedTriangles(parts10, packAB.placements, 1);
  const bbMerged = S.computeBBox(merged10);
  assert(Math.abs(bbMerged.sizeX - packAB.usedWidth) < 0.01 &&
         Math.abs(bbMerged.sizeY - packAB.usedHeight) < 0.01,
    'PACK: scalona bryla ma wymiary ukladu (' + bbMerged.sizeX.toFixed(1) + 'x' + bbMerged.sizeY.toFixed(1) + ')');
  assert(Math.abs(bbMerged.minZ) < 0.01, 'PACK: oba modele siedza na stole (minZ=0)');
  const resOne10 = await S.sliceModel(cubeA10,
    { layerHeight: 0.2, walls: 3, infillPercent: 10, infillPattern: 'rectilinear', supports: false });
  const resAll10 = await S.sliceModel(merged10,
    { layerHeight: 0.2, walls: 3, infillPercent: 10, infillPattern: 'rectilinear', supports: false, scale: 1 });
  assert(resAll10.stats.filamentGrams > resOne10.stats.filamentGrams * 1.6,
    'PACK: wspolne ciecie drukuje oba modele (' + resAll10.stats.filamentGrams.toFixed(1) +
    ' g vs ' + resOne10.stats.filamentGrams.toFixed(1) + ' g pojedynczo)');
  // obrót o 90 stopni trzyma orientację i mieści się w prostokącie placementu
  const tall = new Float32Array(box(0, 0, 0, 120, 40, 10));
  const bbTall = S.computeBBox(tall);
  const mergedRot = S.buildPackedTriangles([{ triangles: tall }],
    [{ x: 4, y: 4, w: bbTall.sizeY, h: bbTall.sizeX, rotated: true }], 1);
  const bbRot = S.computeBBox(mergedRot);
  assert(Math.abs(bbRot.sizeX - 40) < 0.01 && Math.abs(bbRot.sizeY - 120) < 0.01,
    'PACK: obrot 90 stopni zamienia X/Y (' + bbRot.sizeX.toFixed(1) + 'x' + bbRot.sizeY.toFixed(1) + ')');
  const resRot = await S.sliceModel(mergedRot,
    { layerHeight: 0.2, walls: 2, infillPercent: 0, infillPattern: 'rectilinear', supports: false, scale: 1 });
  assert(resRot.stats.layers === 50, 'PACK: obrócony model tnie się poprawnie (50 warstw)');

  console.log('\nWSZYSTKIE TESTY OK');
})().catch(e => { console.error(e); process.exit(1); });
