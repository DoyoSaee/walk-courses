// 코스 경로(선)를 미리 계산해 data/courses.json 에 넣는다. 앱은 실행 중에 길찾기 서버를 부르지 않는다.
// 실행: node tools/build-paths.mjs            (전체)
//       node tools/build-paths.mjs 청계천 석촌호수  (일부만)
//
// 경로 출처: FOSSGIS 도보 OSRM (https://routing.openstreetmap.de, 키 없음, © OpenStreetMap)
//  - OSM Overpass에서 이름 있는 도보 relation/way(남산둘레길·석촌호수 둘레길·갈맷길 등)를 먼저 찾아봤지만
//    코스 하나를 통째로 이은 relation이 없어(2026-12 기준) 9개 모두 경유점 + OSRM 으로 만든다.
//  - 경유점은 물길·해안을 따라가게 손으로 골랐다. 경로가 엉뚱하면 여기 경유점을 고치고 다시 돌린다.
//  - 호수 한 바퀴(lake)는 Overpass에서 호수 모양(relation)을 받아 물가에서 바깥으로 몇 m 떨어진 점을 고르게 뽑아
//    경유점으로 쓴다(물가 산책로에 붙게).
// 요청 사이 1.2초 이상, User-Agent 헤더 포함, 코스당 1~2번 호출.

import { readFile, writeFile } from 'node:fs/promises';

const OVERPASS = 'https://overpass-api.de/api/interpreter';
const OSRM = 'https://routing.openstreetmap.de/routed-foot/route/v1/driving/';
const UA = 'walk-courses-prototype/0.1 (github.com/DoyoSaee/walk-courses)';
const FILE = new URL('../data/courses.json', import.meta.url);
const SIMPLIFY_M = 5;

// refKm = 처음 자료의 km(비교용). wp = [lng, lat] 경유점. loop면 마지막에 출발점으로 돌아온다.
const COURSES = {
  청계천: { from: '청계광장', to: '고산자교', refKm: 5.8,
    // 물길(waterway=청계천) 선을 Overpass에서 받아 그 위 250m마다 점을 찍어 물가 산책로를 따라가게
    line: { query: 'way(37.560,126.975,37.580,127.045)["waterway"]["name"="청계천"];', from: [126.97798, 37.56921], to: [127.0370, 37.5700], step: 250 } },
  경의선숲길: { from: '연남동', to: '효창공원앞역', refKm: 6.3, wp: [
    [126.9165, 37.5672], [126.9244, 37.5590], [126.93497, 37.55249], [126.94188, 37.54783],
    [126.9516, 37.5442], [126.96139, 37.53934]] },
  '남산 둘레길': { from: '국립극장', to: '국립극장', loop: true, refKm: 7.5, wp: [
    // 국립극장 → 북측순환로 → 남산도서관 → 남측 숲길(야외식물원·소나무숲) → 국립극장
    [127.0001, 37.5529], [126.9915, 37.5562], [126.9824, 37.5524], [126.9921, 37.5467],
    [126.9958, 37.5419], [126.99549, 37.54530], [127.0001, 37.5529]] },
  석촌호수: { from: '석촌호수', to: '석촌호수', loop: true, refKm: 2.5,
    lake: { relation: 9856886, offset: 25, n: 14, start: [127.1003, 37.5118] } },
  '이기대 해안산책로': { from: '동생말', to: '오륙도 해맞이공원', refKm: 4.7, wp: [
    [129.12119, 35.13199], [129.12093, 35.13039], [129.12359, 35.12284], [129.12169, 35.10140], [129.12342, 35.10160]] },
  '해운대 블루라인파크': { from: '미포', to: '송정해변', refKm: 4.8, wp: [
    [129.17285, 35.15821], [129.1810, 35.1590], [129.19137, 35.16129], [129.19618, 35.16420],
    [129.1990, 35.1730], [129.20335, 35.18046]] },
  '흰여울 해안산책로': { from: '절영해안산책로 입구', to: '75광장', refKm: 3, wp: [
    [129.0415, 35.0815], [129.04565, 35.07740], [129.04857, 35.07576], [129.05774, 35.07058]] },
  '경포호 둘레길': { from: '경포호', to: '경포호', loop: true, refKm: 4.3,
    // OSM 호수 모양엔 바다로 나가는 물길·가시연습지까지 들어 있어 호숫가 자전거·보행 겸용 길 위에 직접 찍은 점을 쓴다
    // 서·북쪽 = OSM way 471365798, 남·동쪽 = OSM way 77738503 위의 점
    wp: [[128.90046, 37.79946], [128.90338, 37.80126], [128.90514, 37.80343], [128.90606, 37.80414], [128.90889, 37.80302],
      [128.90952, 37.7985], [128.90772, 37.79738], [128.9065, 37.79405], [128.90158, 37.79123], [128.89954, 37.79025],
      [128.89719, 37.79162], [128.89688, 37.79432], [128.8982, 37.79764], [128.90046, 37.79946]] },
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

// ---- 호수 한 바퀴 경유점 (Overpass) ----
async function overpass(q) {
  for (let tryNo = 1; ; tryNo++) {
    const res = await fetch(OVERPASS, { method: 'POST', headers: { 'User-Agent': UA, 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'data=' + encodeURIComponent(q) });
    if (res.ok) return res.json();
    if (tryNo >= 6) throw new Error(`Overpass HTTP ${res.status}`);
    await sleep(8000 * tryNo); // 붐빌 때(502/429) 점점 오래 기다렸다 다시
  }
}

function outerRing(rel) {
  // outer 조각들을 끝점끼리 이어 고리 하나로
  const parts = rel.members.filter((m) => m.role === 'outer').map((m) => m.geometry.map((g) => [g.lon, g.lat]));
  const ring = parts.shift();
  while (parts.length) {
    const end = ring[ring.length - 1];
    const i = parts.findIndex((p) => dist(p[0], end) < 1 || dist(p[p.length - 1], end) < 1);
    if (i < 0) break;
    const [p] = parts.splice(i, 1);
    ring.push(...(dist(p[0], end) < 1 ? p : p.reverse()).slice(1));
  }
  return ring;
}

function inside([x, y], ring) {
  let c = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i], [xj, yj] = ring[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) c = !c;
  }
  return c;
}

async function lakeWaypoints({ relation, offset, n, start, maxLng = 180, skip = [] }) {
  const j = await overpass(`[out:json][timeout:60];relation(${relation});out geom;`);
  const ring = outerRing(j.elements[0]);
  const cum = [0];
  for (let i = 1; i < ring.length; i++) cum.push(cum[i - 1] + dist(ring[i - 1], ring[i]));
  const total = cum[cum.length - 1];
  const at = (s) => {
    let i = cum.findIndex((c) => c >= s);
    if (i <= 0) i = 1;
    const t = (s - cum[i - 1]) / (cum[i] - cum[i - 1] || 1);
    return [ring[i - 1][0] + (ring[i][0] - ring[i - 1][0]) * t, ring[i - 1][1] + (ring[i][1] - ring[i - 1][1]) * t];
  };
  const mPerDegLat = 111320;
  const pts = [];
  for (let k = 0; k < n; k++) {
    const s = (total * k) / n;
    const p = at(s), a = at(Math.max(0, s - 10)), b = at(Math.min(total, s + 10));
    const mPerDegLng = mPerDegLat * Math.cos(rad(p[1]));
    let nx = -(b[1] - a[1]) * mPerDegLat, ny = (b[0] - a[0]) * mPerDegLng; // 접선에 수직(미터)
    const len = Math.hypot(nx, ny) || 1;
    nx /= len; ny /= len;
    let q = [p[0] + (nx * offset) / mPerDegLng, p[1] + (ny * offset) / mPerDegLat];
    if (inside(q, ring)) q = [p[0] - (nx * offset) / mPerDegLng, p[1] - (ny * offset) / mPerDegLat];
    // 바다로 빠지는 물길 쪽(maxLng 동쪽)과 물가 길이 끊긴 곳(skip 상자)은 빼기
    const skipped = skip.some(([x0, y0, x1, y1]) => q[0] >= x0 && q[0] <= x1 && q[1] >= y0 && q[1] <= y1);
    if (q[0] <= maxLng && !skipped) pts.push(q);
  }
  // 출발점에 가장 가까운 점부터 시작해 한 바퀴 돌아 제자리로
  let k0 = 0;
  pts.forEach((p, k) => { if (dist(p, start) < dist(pts[k0], start)) k0 = k; });
  const wp = [...pts.slice(k0), ...pts.slice(0, k0)];
  return [...wp, wp[0]];
}

// ---- 물길·길 선을 따라가는 경유점 (Overpass) ----
async function lineWaypoints({ query, from, to, step }) {
  const j = await overpass(`[out:json][timeout:60];${query}out geom;`);
  const parts = j.elements.filter((e) => e.geometry).map((e) => e.geometry.map((g) => [g.lon, g.lat]));
  // 조각들을 끝점끼리 이어 가장 긴 선 하나로
  let line = parts.shift();
  for (let grew = true; grew && parts.length; ) {
    grew = false;
    for (let i = 0; i < parts.length; i++) {
      const p = parts[i], a = line[0], b = line[line.length - 1];
      if (dist(p[0], b) < 2) line = [...line, ...p.slice(1)];
      else if (dist(p[p.length - 1], b) < 2) line = [...line, ...p.reverse().slice(1)];
      else if (dist(p[p.length - 1], a) < 2) line = [...p, ...line.slice(1)];
      else if (dist(p[0], a) < 2) line = [...p.reverse(), ...line.slice(1)];
      else continue;
      parts.splice(i, 1); grew = true; break;
    }
  }
  const nearest = (q) => line.reduce((best, p, i) => (dist(p, q) < dist(line[best], q) ? i : best), 0);
  let i0 = nearest(from), i1 = nearest(to);
  if (i0 > i1) { line.reverse(); i0 = line.length - 1 - i0; i1 = line.length - 1 - i1; }
  const seg = line.slice(i0, i1 + 1);
  const wp = [from];
  let acc = 0;
  for (let i = 1; i < seg.length; i++) {
    acc += dist(seg[i - 1], seg[i]);
    if (acc >= step) { wp.push(seg[i]); acc = 0; }
  }
  wp.push(seg[seg.length - 1]);
  return wp;
}

// ---- 같은 길을 갔다 되돌아오는 구간(경유점이 옆길에 붙어 생긴 것) 찾아 빼기 ----
function removeSpurs(pts, loop) {
  const cumOf = (a) => { const c = [0]; for (let i = 1; i < a.length; i++) c.push(c[i - 1] + dist(a[i - 1], a[i])); return c; };
  const total = cumOf(pts).at(-1);
  let removed = 0;
  for (let changed = true; changed; ) {
    changed = false;
    const cum = cumOf(pts);
    for (let i = 0; i < pts.length && !changed; i++) {
      for (let j = pts.length - 1; j > i + 1; j--) {
        const L = cum[j] - cum[i];
        if (L < 40 || L > total * 0.5 || dist(pts[i], pts[j]) > 25) continue;
        let far = 0;
        for (let k = i + 1; k < j; k++) far = Math.max(far, dist(pts[i], pts[k]));
        if (far < L * 0.42) continue; // 나갔다 그대로 돌아오는 모양만(고리 모양은 그대로 둠)
        removed += L - dist(pts[i], pts[j]);
        pts.splice(i + 1, j - i - 1);
        changed = true;
        break;
      }
    }
  }
  // 끝이 막다른 곳(출발·도착 쪽 꼬리)은 loop가 아니면 그대로 둔다
  return removed;
}

const maxStraight = (pts) => pts.slice(1).reduce((m, p, i) => Math.max(m, dist(pts[i], p)), 0);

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
    if (name && !/계단|진출입|출입구|엘리베이터/.test(name)) byName.set(name, (byName.get(name) || 0) + s.distance);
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

  const wp = cfg.lake ? await lakeWaypoints(cfg.lake) : cfg.line ? await lineWaypoints(cfg.line) : cfg.wp;
  if (cfg.lake || cfg.line) await sleep(1300);
  if (process.env.DEBUG) console.log(JSON.stringify(wp));
  const r = await route(wp);
  const full = r.geometry.coordinates;
  const spurM = removeSpurs(full, cfg.loop);
  const path = simplify(full, SIMPLIFY_M).map(([lng, lat]) => [round5(lng), round5(lat)]);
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
  console.log(`${c.name.padEnd(12)} ${String(km).padStart(4)}km (자료 ${cfg.refKm}km, ${diff >= 0 ? '+' : ''}${Math.round(diff * 100)}%)${Math.abs(diff) > 0.3 ? ' ⚠30%↑' : ''}  되돌아온 구간 뺌 ${Math.round(spurM)}m  최대 직선 ${Math.round(maxStraight(path))}m  점 ${path.length}개  길: ${c.roads.join(' · ') || '-'}`);
}

// path만 한 줄로, 나머지는 보기 좋게
const KEYS = ['region', 'name', 'desc', 'kind', 'km', 'lat', 'lng', 'source', 'from', 'to', 'loop', 'roads', 'image', 'path'];
const courseJson = (c) => '    {\n' + KEYS.filter((k) => k in c).map((k) => `      ${JSON.stringify(k)}: ${JSON.stringify(c[k])}`).join(',\n') + '\n    }';
const out = `{\n  "regions": ${JSON.stringify(data.regions)},\n  "courses": [\n${data.courses.map(courseJson).join(',\n')}\n  ]\n}\n`;
await writeFile(FILE, out);
console.log('저장:', FILE.pathname);
