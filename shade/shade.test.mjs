// node shade.test.mjs — shade.js 단위 확인 (SunCalc는 가짜로 대신)
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';

const ctx = { window: {}, Math, Set, Date, SunCalc: null };
vm.createContext(ctx);
vm.runInContext(readFileSync(new URL('./shade.js', import.meta.url), 'utf8'), ctx);
const Shade = ctx.window.Shade;

let pass = 0;
const t = (name, fn) => { fn(); pass++; console.log('ok -', name); };
const near = (a, b, eps, msg) => assert.ok(Math.abs(a - b) <= eps, `${msg}: ${a} vs ${b}`);

// SunCalc 방위(남=0, 서 +, 라디안) → 북=0 시계방향 도
t('sun: 방위 변환', () => {
  const cases = [[0, 180], [Math.PI / 2, 270], [-Math.PI / 2, 90], [Math.PI, 0], [Math.PI / 4, 225]];
  for (const [az, want] of cases) {
    ctx.SunCalc = { getPosition: () => ({ azimuth: az, altitude: Math.PI / 4 }) };
    const s = Shade.sun(new Date(), 37.5, 127);
    near(s.azimuthDeg, want, 1e-9, `az ${az}`);
    near(s.altitudeDeg, 45, 1e-9, 'alt');
  }
});

// 위도 37.5692에 10m x 10m 건물
const LAT = 37.5692, LNG = 126.978;
const mLng = 111320 * Math.cos(LAT * Math.PI / 180), mLat = 110574;
const box = (h, h0) => ({
  id: 1,
  properties: { render_height: h, render_min_height: h0 ?? 0 },
  geometry: { type: 'Polygon', coordinates: [[
    [LNG, LAT], [LNG + 10 / mLng, LAT], [LNG + 10 / mLng, LAT + 10 / mLat], [LNG, LAT + 10 / mLat], [LNG, LAT]
  ]] }
});
// 그림자 전체 범위(미터, 건물 남서 모서리 기준)
const extentM = (fc) => {
  const [w, s, e, n] = fc.features[0].bbox;
  return { w: (w - LNG) * mLng, e: (e - LNG) * mLng, s: (s - LAT) * mLat, n: (n - LAT) * mLat };
};

t('shadows: 고도 45° · 높이 10m · 해 정남 → 정북으로 10m', () => {
  const fc = Shade.shadows([box(10)], { azimuthDeg: 180, altitudeDeg: 45 });
  const x = extentM(fc);
  near(x.n, 20, 0.01, '북쪽 끝 (건물 10 + 그림자 10)');
  near(x.s, 0, 0.01, '남쪽은 안 늘어남');
  near(x.w, 0, 0.01, '서'); near(x.e, 10, 0.01, '동');
});

t('shadows: 해가 서쪽(270°) → 그림자 동쪽', () => {
  const x = extentM(Shade.shadows([box(10)], { azimuthDeg: 270, altitudeDeg: 45 }));
  near(x.e, 20, 0.01, '동쪽 끝'); near(x.w, 0, 0.01, '서쪽 그대로');
});

t('shadows: 고도 30° → 길이 10/tan30 ≈ 17.32m', () => {
  const x = extentM(Shade.shadows([box(10)], { azimuthDeg: 180, altitudeDeg: 30 }));
  near(x.n - 10, 10 / Math.tan(Math.PI / 6), 0.01, '길이');
});

t('shadows: 바닥높이 4m 건물 부분 → 길이 (10-4)/tan45 = 6m, 4m 떨어져 시작', () => {
  const fc = Shade.shadows([box(10, 4)], { azimuthDeg: 180, altitudeDeg: 45 });
  const x = extentM(fc);
  near(x.s, 4, 0.01, '시작'); near(x.n, 20, 0.01, '끝');
});

t('shadows: 밤 · 중복 제거', () => {
  assert.equal(Shade.shadows([box(10)], { azimuthDeg: 0, altitudeDeg: -5 }).night, true);
  const fc = Shade.shadows([box(10), box(10)], { azimuthDeg: 180, altitudeDeg: 45 });
  assert.equal(fc.features.length, 1);
  // 해 정남: 바닥 1 + 북쪽 변 사각형 1 (나머지 변은 해 쪽이라 생략)
  assert.equal(fc.features[0].geometry.coordinates.length, 2);
});

t('shadows: 링 방향(시계/반시계) 상관없이 같은 결과', () => {
  const b = box(10); b.geometry.coordinates[0].reverse();
  const x = extentM(Shade.shadows([b], { azimuthDeg: 180, altitudeDeg: 45 }));
  near(x.n, 20, 0.01, '북쪽 끝');
});

t('pointInPolygon: 안/밖/구멍', () => {
  const sq = [[0, 0], [10, 0], [10, 10], [0, 10], [0, 0]];
  const hole = [[4, 4], [6, 4], [6, 6], [4, 6], [4, 4]];
  assert.equal(Shade._pointInPolygon([5, 5], [sq]), true);
  assert.equal(Shade._pointInPolygon([11, 5], [sq]), false);
  assert.equal(Shade._pointInPolygon([5, 5], [sq, hole]), false);
  assert.equal(Shade._pointInPolygon([2, 2], [sq, hole]), true);
  const L = [[0, 0], [10, 0], [10, 4], [4, 4], [4, 10], [0, 10], [0, 0]]; // ㄱ자
  assert.equal(Shade._pointInPolygon([7, 7], [L]), false);
  assert.equal(Shade._pointInPolygon([2, 8], [L]), true);
});

t('percentAlong: 그림자 안 경로 100%, 절반 걸친 경로 ≈50%, 범위 밖 covered', () => {
  const fc = Shade.shadows([box(10)], { azimuthDeg: 180, altitudeDeg: 45 });
  // 건물 북쪽 5m 지점을 동서로 10m (그림자 안)
  const yIn = LAT + 15 / mLat;
  assert.equal(Shade.percentAlong([[LNG + 1 / mLng, yIn], [LNG + 9 / mLng, yIn]], fc, 1).percent, 100);
  // 동쪽으로 20m 뻗은 길: 0~10m 그늘, 10~20m 햇빛
  const r = Shade.percentAlong([[LNG, yIn], [LNG + 20 / mLng, yIn]], fc, 1);
  near(r.percent, 50, 6, '절반');
  assert.equal(r.covered, 100);
  // bounds 를 경로 서쪽 절반만 주면 covered ≈ 50
  fc.bounds = [LNG - 1, LAT - 1, LNG + 10 / mLng, LAT + 1];
  near(Shade.percentAlong([[LNG, yIn], [LNG + 20 / mLng, yIn]], fc, 1).covered, 50, 6, 'covered');
});

t('samplePath: 100m를 5m 간격 → 21점', () => {
  assert.equal(Shade._samplePath([[LNG, LAT], [LNG + 100 / mLng, LAT]], 5).length, 21);
});


t('높이 모름(render_height 5) → 10m로 계산, unknownHeight:null이면 5m', () => {
  const x = extentM(Shade.shadows([box(5)], { azimuthDeg: 180, altitudeDeg: 45 }));
  near(x.n - 10, 10, 0.01, '10m');
  const y = extentM(Shade.shadows([box(5)], { azimuthDeg: 180, altitudeDeg: 45 }, { unknownHeight: null }));
  near(y.n - 10, 5, 0.01, '5m');
});

// ── walkTimeline: 서쪽에 높은 건물(30m), 그 동쪽 5m를 남→북으로 걷는 400m 직선 ──
// 가짜 해: 12시 전 = 동쪽(그림자 서쪽 → 길은 햇빛), 12시부터 = 서쪽(그림자 동쪽 → 길은 그늘), 19시부터 = 밤
const fakeSun = { getPosition: (d) => {
  const h = d.getHours() + d.getMinutes() / 60;
  return { azimuth: h < 12 ? -Math.PI / 2 : Math.PI / 2, altitude: h >= 19 ? -0.1 : Math.PI / 4 };
} };
const wall = { id: 9, properties: { render_height: 30, render_min_height: 0 }, geometry: { type: 'Polygon', coordinates: [[
  [LNG - 20 / mLng, LAT - 10 / mLat], [LNG - 2 / mLng, LAT - 10 / mLat], [LNG - 2 / mLng, LAT + 410 / mLat],
  [LNG - 20 / mLng, LAT + 410 / mLat], [LNG - 20 / mLng, LAT - 10 / mLat]
]] } };
const road = [[LNG + 5 / mLng, LAT], [LNG + 5 / mLng, LAT + 400 / mLat]];
const W = { buildings: [wall], speedKmh: 1, bucketMin: 10 }; // 400m를 24분에 → 구간 0~10, 10~20, 20~24분
const at = (h, m) => new Date(2026, 6, 1, h, m);
const pcts = (r) => [...r.buckets].map((b) => b.night ? 'night' : b.percent); // vm 배열 → 이 쪽 배열

t('walkTimeline: 출발 시각에 따라 구간 % 바뀜', () => {
  ctx.SunCalc = fakeSun;
  let r = Shade.walkTimeline(road, at(9, 0), W);
  assert.deepEqual(pcts(r), [0, 0, 0]); assert.equal(r.total, 0);
  assert.equal(r.distanceM, 400); near(r.durationMin, 24, 0.01, '24분');
  r = Shade.walkTimeline(road, at(14, 0), W);
  assert.deepEqual(pcts(r), [100, 100, 100]); assert.equal(r.total, 100);
  r = Shade.walkTimeline(road, at(11, 50), W); // 0~10분 가운데 11:55 = 햇빛, 그 뒤는 그늘
  assert.deepEqual(pcts(r), [0, 100, 100]);
  assert.equal(r.buckets[0].fromM, 0); near(r.buckets[1].fromM, 170, 5, '두 번째 구간 시작 거리');
  r = Shade.walkTimeline(road, at(18, 50), W); // 두 번째 구간부터 밤
  assert.deepEqual(pcts(r), [100, 'night', 'night']);
  assert.ok(r.segments.features.some((f) => f.properties.state === 'night'));
});

t('walkTimeline: 왕복이면 시간이 이어지고 갈/올 구분', () => {
  ctx.SunCalc = fakeSun;
  const r = Shade.walkTimeline(road, at(11, 40), { ...W, roundTrip: true }); // 48분: 11:40~12:28
  assert.equal(r.distanceM, 800);
  // 구간은 반환점에서 끊김: 갈 0~10·10~20·20~24분, 올 24~34·34~44·44~48분
  assert.equal([...r.buckets].map((b) => b.leg).join(), 'go,go,go,back,back,back');
  assert.equal(r.buckets[3].fromMin, 24); assert.equal(r.buckets[5].toMin, 48);
  assert.deepEqual(pcts(r), [0, 0, 100, 100, 100, 100]); // 갈 20~24분 가운데 12:02부터 그늘
  assert.equal(r.legs.back, 100);
  const legs = new Set(r.segments.features.map((f) => f.properties.leg));
  assert.ok(legs.has('go') && legs.has('back'));
});

t('walkTimeline: bounds 밖은 covered에서 빠지고 unknown 선', () => {
  ctx.SunCalc = fakeSun;
  const r = Shade.walkTimeline(road, at(14, 0), { ...W, bounds: [LNG - 1, LAT - 1, LNG + 1, LAT + 200 / mLat] });
  near(r.covered, 50, 3, 'covered'); assert.equal(r.total, 100);
  assert.ok(r.segments.features.some((f) => f.properties.state === 'unknown'));
});

t('bestStart: 그늘이 생기는 가장 이른 출발(12:00) 추천', () => {
  ctx.SunCalc = fakeSun;
  const r = Shade.bestStart(road, at(0, 0), W);
  assert.equal(r.best.start.getHours(), 12); assert.equal(r.best.start.getMinutes(), 0);
  assert.equal(r.best.total, 100);
  assert.equal(r.top3.length, 3);
  assert.ok(!r.list.find((x) => x.start.getHours() === 19).ok); // 밤 출발 제외
});

console.log(`\n${pass}개 통과`);
