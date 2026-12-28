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

  console.log('\nWSZYSTKIE TESTY OK');
})().catch(e => { console.error(e); process.exit(1); });
