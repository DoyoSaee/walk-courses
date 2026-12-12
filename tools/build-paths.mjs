// 코스 경로(선)를 미리 계산해 data/courses.json 에 넣는다. 앱은 실행 중에 길찾기 서버를 부르지 않는다.
// 실행: node tools/build-paths.mjs            (전체)
//       node tools/build-paths.mjs 청계천 석촌호수  (일부만)
//
// 경로 출처: FOSSGIS 도보 OSRM (https://routing.openstreetmap.de, 키 없음, © OpenStreetMap)
//  - OSM Overpass에서 이름 있는 도보 relation/way(남산둘레길·석촌호수 둘레길·갈맷길 등)를 먼저 찾아봤지만
//    코스 하나를 통째로 이은 relation이 없어(2026-12 기준) 9개 모두 경유점 + OSRM 으로 만든다.
//  - 경유점은 물길·해안·호숫가를 따라가게 손으로 골랐다. 경로가 엉뚱하면 여기 경유점을 고치고 다시 돌린다.
// 요청 사이 1.2초 이상, User-Agent 헤더 포함, 코스당 1번 호출.

import { readFile, writeFile } from 'node:fs/promises';

const OSRM = 'https://routing.openstreetmap.de/routed-foot/route/v1/driving/';
const UA = 'walk-courses-prototype/0.1 (github.com/DoyoSaee/walk-courses)';
const FILE = new URL('../data/courses.json', import.meta.url);
const SIMPLIFY_M = 5;

// refKm = 처음 자료의 km(비교용). wp = [lng, lat] 경유점. loop면 마지막에 출발점으로 돌아온다.
const COURSES = {
  청계천: { from: '청계광장', to: '고산자교', refKm: 5.8, wp: [
    [126.97798, 37.56921], [126.9880, 37.5690], [126.9985, 37.5691], [127.0090, 37.5702],
    [127.02338, 37.57173], [127.0300, 37.5713], [127.0372, 37.5702]] },
  경의선숲길: { from: '연남동(가좌역 쪽)', to: '원효로(효창공원앞역 쪽)', refKm: 6.3, wp: [
    [126.9165, 37.5672], [126.9244, 37.5590], [126.93497, 37.55249], [126.94188, 37.54783],
    [126.9516, 37.5442], [126.96139, 37.53934]] },
  '남산 둘레길': { from: '국립극장', to: '국립극장', loop: true, refKm: 7.5, wp: [
    [127.0001, 37.5529], [126.9915, 37.5562], [126.9824, 37.5524],
    [126.99516, 37.54771], [126.99425, 37.54498], [127.0001, 37.5529]] },
  석촌호수: { from: '석촌호수', to: '석촌호수', loop: true, refKm: 2.5, wp: [
    [127.1026, 37.5113], [127.1000, 37.5125], [127.0981, 37.5105], [127.1000, 37.5080],
    [127.1026, 37.5100], [127.1045, 37.5118], [127.1072, 37.5092], [127.1042, 37.5076], [127.1026, 37.5113]] },
  '이기대 해안산책로': { from: '동생말', to: '오륙도 해맞이공원', refKm: 4.7, wp: [
    [129.12119, 35.13199], [129.12093, 35.13039], [129.12359, 35.12284], [129.12169, 35.10140], [129.12342, 35.10160]] },
  '해운대 블루라인파크': { from: '미포', to: '송정 해변', refKm: 4.8, wp: [
    [129.17285, 35.15821], [129.1810, 35.1590], [129.19137, 35.16129], [129.19618, 35.16420],
    [129.1990, 35.1730], [129.20335, 35.18046]] },
  '흰여울 해안산책로': { from: '절영해안산책로 입구', to: '흰여울 끝(75광장 쪽)', refKm: 3, wp: [
    [129.0415, 35.0815], [129.04565, 35.07740], [129.04857, 35.07576], [129.05774, 35.07058]] },
  '경포호 둘레길': { from: '경포호', to: '경포호', loop: true, refKm: 4.1, wp: [
    [128.9028, 37.7972], [128.9070, 37.8010], [128.9110, 37.7960], [128.9050, 37.7885],
    [128.8975, 37.7920], [128.8985, 37.7975], [128.9028, 37.7972]] },
  '송정 솔숲길': { from: '강문해변', to: '안목해변', refKm: 3.5, wp: [
    [128.9183, 37.7958], [128.9290, 37.7870], [128.9410, 37.7800], [128.9480, 37.7715]] },
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const R = 6371008.8;
const rad = (d) => (d * Math.PI) / 180;

function dist([lng1, lat1], [lng2, lat2]) {
  const a = Math.sin(rad(lat2 - lat1) / 2) ** 2 + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(rad(lng2 - lng1) / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}
const lineLength = (pts) => pts.slice(1).reduce((s, p, i) => s + dist(pts[i], p), 0);

// Douglas-Peucker (경로 근처 평면 근사, 미터 단위)
function simplify(pts, tol) {
  const lat0 = rad(pts[0][1]);
  const xy = pts.map(([lng, lat]) => [rad(lng) * R * Math.cos(lat0), rad(lat) * R]);
  const keep = new Uint8Array(pts.length);
  keep[0] = keep[pts.length - 1] = 1;
  const stack = [[0, pts.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    const [ax, ay] = xy[a], [bx, by] = xy[b];
    const dx = bx - ax, dy = by - ay, len2 = dx * dx + dy * dy;
    let maxD = 0, idx = -1;
    for (let i = a + 1; i < b; i++) {
      const [px, py] = xy[i];
      let t = len2 ? ((px - ax) * dx + (py - ay) * dy) / len2 : 0;
      t = Math.max(0, Math.min(1, t));
      const d = Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
      if (d > maxD) { maxD = d; idx = i; }
    }
    if (maxD > tol) { keep[idx] = 1; stack.push([a, idx], [idx, b]); }
  }
  return pts.filter((_, i) => keep[i]);
}

async function route(wp) {
  const url = OSRM + wp.map((p) => p.join(',')).join(';') + '?overview=full&geometries=geojson&steps=true';
  for (let tryNo = 1; ; tryNo++) {
    const res = await fetch(url, { headers: { 'User-Agent': UA } });
    if (res.ok) {
      const j = await res.json();
      if (j.code === 'Ok') return j.routes[0];
      throw new Error(`OSRM ${j.code}: ${j.message || ''}`);
    }
    if (tryNo >= 3) throw new Error(`OSRM HTTP ${res.status}`);
    await sleep(3000 * tryNo);
  }
}

function topRoads(r) {
  const byName = new Map();
  for (const leg of r.legs) for (const s of leg.steps) {
    const name = (s.name || '').trim();
    if (name) byName.set(name, (byName.get(name) || 0) + s.distance);
  }
  return [...byName].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([n]) => n);
}

const round5 = (n) => Math.round(n * 1e5) / 1e5;

const data = JSON.parse(await readFile(FILE, 'utf8'));
const only = process.argv.slice(2);
let first = true;

for (const c of data.courses) {
  const cfg = COURSES[c.name];
  if (!cfg || (only.length && !only.includes(c.name))) continue;
  if (!first) await sleep(1300);
  first = false;

  const r = await route(cfg.wp);
  const path = simplify(r.geometry.coordinates, SIMPLIFY_M).map(([lng, lat]) => [round5(lng), round5(lat)]);
  const km = Math.round(lineLength(path) / 100) / 10;
  const diff = (km - cfg.refKm) / cfg.refKm;

  Object.assign(c, {
    from: cfg.from,
    to: cfg.loop ? cfg.from : cfg.to,
    loop: Boolean(cfg.loop),
    km,
    lat: path[0][1],
    lng: path[0][0],
    roads: topRoads(r),
    path,
  });
  console.log(`${c.name.padEnd(12)} ${String(km).padStart(4)}km (자료 ${cfg.refKm}km, ${diff >= 0 ? '+' : ''}${Math.round(diff * 100)}%)${Math.abs(diff) > 0.3 ? '  ⚠ 30% 넘게 차이' : ''}  점 ${path.length}개  길: ${c.roads.join(' · ') || '-'}`);
}

// path만 한 줄로, 나머지는 보기 좋게
const KEYS = ['region', 'name', 'desc', 'kind', 'km', 'lat', 'lng', 'source', 'from', 'to', 'loop', 'roads', 'path'];
const courseJson = (c) => '    {\n' + KEYS.filter((k) => k in c).map((k) => `      ${JSON.stringify(k)}: ${JSON.stringify(c[k])}`).join(',\n') + '\n    }';
const out = `{\n  "regions": ${JSON.stringify(data.regions)},\n  "courses": [\n${data.courses.map(courseJson).join(',\n')}\n  ]\n}\n`;
await writeFile(FILE, out);
console.log('저장:', FILE.pathname);
