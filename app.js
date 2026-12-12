// 그늘산책 — 정적 목업. 데이터는 data/courses.json(경로는 tools/build-paths.mjs로 미리 계산). 화면 기준: ../ui-공통.md

const STYLE = 'https://tiles.openfreemap.org/styles/liberty';
const BUILDING_3D = 'building-3d'; // liberty 스타일에 들어 있는 fill-extrusion 레이어
const WALK_KMH = 4;
const ESRI_TILES = 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}';

// 지역 전체 범위 [서남, 동북] — 미니맵·빈 지역 보기
const REGION_BOUNDS = {
  서울: [[126.76, 37.41], [127.19, 37.72]],
  부산: [[128.75, 34.98], [129.32, 35.40]],
  강릉: [[128.68, 37.48], [129.12, 37.92]],
  제주: [[126.1, 33.1], [127.0, 33.6]],
};
const ZERO_PAD = { top: 0, bottom: 0, left: 0, right: 0 };
const PREVIEW_PAD = { top: 60, bottom: 120, left: 60, right: 60 }; // 출발점이 화면 아래쪽에 오게
const PREVIEW_PITCH = 20;

const $ = (sel) => document.querySelector(sel);
const tabsEl = $('.region-tabs');
const listEl = $('.card-list');
const listView = $('.list-view');
const detailEl = $('.detail');
const toastEl = $('.toast');
const accent = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim();

// ---------- 계산 도우미 ----------
const rad = (d) => (d * Math.PI) / 180;
const deg = (r) => (r * 180) / Math.PI;

function distM([lng1, lat1], [lng2, lat2]) {
  const a = Math.sin(rad(lat2 - lat1) / 2) ** 2 + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(rad(lng2 - lng1) / 2) ** 2;
  return 2 * 6371008.8 * Math.asin(Math.sqrt(a));
}

function bearingDeg([lng1, lat1], [lng2, lat2]) {
  const y = Math.sin(rad(lng2 - lng1)) * Math.cos(rad(lat2));
  const x = Math.cos(rad(lat1)) * Math.sin(rad(lat2)) - Math.sin(rad(lat1)) * Math.cos(rad(lat2)) * Math.cos(rad(lng2 - lng1));
  return (deg(Math.atan2(y, x)) + 360) % 360;
}

function fmtTime(km, { about = false } = {}) {
  const min = Math.round((km / WALK_KMH) * 60);
  const h = Math.floor(min / 60);
  const m = min % 60;
  const t = h === 0 ? `${m}분` : m === 0 ? `${h}시간` : `${h}시간 ${m}분`;
  return about ? `약 ${t}` : t;
}

const routeText = (c) => (c.loop ? `${c.from} 한 바퀴` : `${c.from} → ${c.to}`);

function metaText(c) {
  if (c.loop) return `${routeText(c)} · ${c.km}km · ${fmtTime(c.km, { about: true })}`;
  return `${routeText(c)} · ${c.km}km · 편도 ${fmtTime(c.km)} · 왕복 ${fmtTime(c.km * 2)}`;
}

// 진행 방향: 출발→도착, loop면 출발→출발에서 가장 먼 점
function headingOf(c) {
  const p = c.path;
  let to = p[p.length - 1];
  if (c.loop) {
    let best = 0;
    for (const q of p) { const d = distM(p[0], q); if (d > best) { best = d; to = q; } }
  }
  return bearingDeg(p[0], to);
}

// 진행 방향이 화면 위가 되게 돌린 상태에서 코스 전체가 들어오는 카메라
function previewCamera(c) {
  const bearing = headingOf(c);
  const pts = c.path.map((p) => maplibregl.MercatorCoordinate.fromLngLat(p));
  const cos = Math.cos(rad(bearing));
  const sin = Math.sin(rad(bearing));
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const { x, y } of pts) {
    const sx = x * cos + y * sin;
    const sy = -x * sin + y * cos;
    minX = Math.min(minX, sx); maxX = Math.max(maxX, sx);
    minY = Math.min(minY, sy); maxY = Math.max(maxY, sy);
  }
  const { clientWidth: w, clientHeight: h } = map.getContainer();
  const pad = PREVIEW_PAD;
  const scale = Math.min((w - pad.left - pad.right) / Math.max(maxX - minX, 1e-9), (h - pad.top - pad.bottom) / Math.max(maxY - minY, 1e-9));
  const zoom = Math.min(Math.log2(scale / 512), 16.5);
  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;
  const center = new maplibregl.MercatorCoordinate(cx * cos - cy * sin, cx * sin + cy * cos).toLngLat();
  return { center, zoom, bearing, pitch: PREVIEW_PITCH, padding: pad };
}

// ---------- 지도 ----------
const map = new maplibregl.Map({
  container: 'map',
  style: STYLE,
  bounds: REGION_BOUNDS['서울'],
  attributionControl: { customAttribution: '경로 © OSRM/FOSSGIS · © OpenStreetMap' },
});
map.addControl(new maplibregl.NavigationControl({ showCompass: true, visualizePitch: true }), 'top-right');

// 좌하단 산책 도구
map.getContainer().appendChild($('#tools-tpl').content.cloneNode(true));
const btn3d = $('#btn-3d');
const btnAerial = $('#btn-aerial');
const btnDrone = $('#btn-drone');

let mapReady = false;
map.on('load', () => {
  // 항공사진: 도로·건물 바닥 위, 글자 아래
  const firstSymbol = map.getStyle().layers.find((l) => l.type === 'symbol')?.id;
  map.addSource('esri', { type: 'raster', tiles: [ESRI_TILES], tileSize: 256, maxzoom: 19, attribution: 'Esri, Maxar, Earthstar Geographics' });
  map.addLayer({ id: 'esri', type: 'raster', source: 'esri', layout: { visibility: 'none' } }, firstSymbol);
  if (map.getLayer(BUILDING_3D)) {
    map.moveLayer(BUILDING_3D, firstSymbol); // 항공사진 위로
    map.setLayoutProperty(BUILDING_3D, 'visibility', 'none');
  }

  map.addSource('courses', { type: 'geojson', data: emptyFC() });
  map.addSource('ends', { type: 'geojson', data: emptyFC() });
  const width = ['case', ['get', 'sel'], 6, 4];
  map.addLayer({
    id: 'course-casing', type: 'line', source: 'courses',
    layout: { 'line-join': 'round', 'line-cap': 'round', 'line-sort-key': ['case', ['get', 'sel'], 1, 0] },
    paint: { 'line-color': '#fff', 'line-width': ['+', width, 3], 'line-opacity': 0.9 },
  });
  map.addLayer({
    id: 'course-line', type: 'line', source: 'courses',
    layout: { 'line-join': 'round', 'line-cap': 'round', 'line-sort-key': ['case', ['get', 'sel'], 1, 0] },
    paint: { 'line-color': accent, 'line-width': width },
  });
  map.addLayer({
    id: 'course-end', type: 'circle', source: 'ends',
    paint: { 'circle-radius': 6, 'circle-color': accent, 'circle-stroke-color': '#fff', 'circle-stroke-width': 2 },
  });
  mapReady = true;
  drawCourses();
});

function emptyFC() { return { type: 'FeatureCollection', features: [] }; }

// ---------- 미니맵 (북쪽 위 고정) ----------
const miniEl = document.createElement('div');
miniEl.className = 'minimap is-hidden';
miniEl.title = '지역 전체 보기';
map.getContainer().appendChild(miniEl);

const mini = new maplibregl.Map({
  container: miniEl,
  style: STYLE,
  bounds: REGION_BOUNDS['서울'],
  interactive: false,
  attributionControl: false,
});
let miniReady = false;
mini.on('load', () => {
  mini.addSource('view', { type: 'geojson', data: emptyFC() });
  mini.addSource('line', { type: 'geojson', data: emptyFC() });
  mini.addSource('spot', { type: 'geojson', data: emptyFC() });
  mini.addLayer({ id: 'view-fill', type: 'fill', source: 'view', paint: { 'fill-color': accent, 'fill-opacity': 0.12 } });
  mini.addLayer({ id: 'view-line', type: 'line', source: 'view', paint: { 'line-color': accent, 'line-width': 1.5 } });
  mini.addLayer({ id: 'line', type: 'line', source: 'line', paint: { 'line-color': accent, 'line-width': 2 } });
  mini.addLayer({
    id: 'spot', type: 'circle', source: 'spot',
    paint: { 'circle-radius': 4, 'circle-color': accent, 'circle-stroke-color': '#fff', 'circle-stroke-width': 1.5 },
  });
  miniReady = true;
  updateMini();
});

// ---------- 상태 ----------
let data = { regions: [], courses: [] };
let current = { region: null, courses: [], markers: [], cards: [], selected: -1 };
let endMarkers = [];
let aerialOn = false;
let is3d = false;

const selectedCourse = () => current.courses[current.selected] || null;

function updateMini(spot) {
  const c = selectedCourse();
  miniEl.classList.toggle('is-hidden', !c);
  if (!c || !miniReady) return;
  const { clientWidth: w, clientHeight: h } = map.getContainer();
  const ring = [[0, 0], [w, 0], [w, h], [0, h], [0, 0]].map((p) => map.unproject(p).toArray());
  mini.getSource('view').setData({ type: 'Feature', geometry: { type: 'Polygon', coordinates: [ring] } });
  mini.getSource('line').setData({ type: 'Feature', geometry: { type: 'LineString', coordinates: c.path } });
  mini.getSource('spot').setData({ type: 'Feature', geometry: { type: 'Point', coordinates: spot || c.path[0] } });
}
map.on('move', () => { if (!drone.active) updateMini(); });

miniEl.addEventListener('click', () => backToList());

// ---------- 지도 위 코스 선·표시 ----------
function drawCourses() {
  if (!mapReady) return;
  const sel = current.selected;
  const features = current.courses
    .map((c, i) => ({ type: 'Feature', properties: { idx: i, sel: i === sel }, geometry: { type: 'LineString', coordinates: c.path } }))
    .filter((f) => sel < 0 || f.properties.sel); // 고르면 그 코스만
  map.getSource('courses').setData({ type: 'FeatureCollection', features });

  endMarkers.forEach((m) => m.remove());
  endMarkers = [];
  const c = selectedCourse();
  map.getSource('ends').setData(c && !c.loop
    ? { type: 'Feature', geometry: { type: 'Point', coordinates: c.path[c.path.length - 1] } }
    : emptyFC());
  if (!c) return;
  const tag = (text, lngLat, offsetY) => {
    const el = document.createElement('div');
    el.className = 'end-tag';
    el.textContent = text;
    endMarkers.push(new maplibregl.Marker({ element: el, anchor: 'bottom', offset: [0, offsetY] }).setLngLat(lngLat).addTo(map));
  };
  tag(c.loop ? '출발·도착' : '출발', c.path[0], -20);
  if (!c.loop) tag('도착', c.path[c.path.length - 1], -8);
}

// ---------- 목록 ----------
function makeCard(c, i) {
  const li = document.createElement('li');
  li.className = 'card';
  li.tabIndex = 0;
  li.innerHTML = `
    <span class="card-num"></span>
    <div class="card-body">
      <div class="card-top"><span class="card-name"></span><a class="card-src" target="_blank" rel="noopener">출처 ↗</a></div>
      <div class="card-sub"></div>
      <div class="card-meta"></div>
    </div>`;
  li.querySelector('.card-num').textContent = i + 1;
  li.querySelector('.card-name').textContent = c.name;
  li.querySelector('.card-src').href = c.source;
  li.querySelector('.card-sub').textContent = `${c.kind} · ${c.desc}`;
  li.querySelector('.card-meta').textContent = metaText(c);
  li.querySelector('.card-src').addEventListener('click', (e) => e.stopPropagation());
  li.addEventListener('click', () => select(i));
  li.addEventListener('keydown', (e) => { if (e.key === 'Enter') select(i); });
  return li;
}

function regionView(region, courses) {
  if (courses.length === 0) return REGION_BOUNDS[region] || null;
  const b = new maplibregl.LngLatBounds();
  courses.forEach((c) => c.path.forEach((p) => b.extend(p)));
  return b;
}

function fitRegion({ animate = true } = {}) {
  const view = regionView(current.region, current.courses);
  if (!view) return;
  map.setPadding(ZERO_PAD);
  map.fitBounds(view, { padding: 60, maxZoom: 15, bearing: 0, pitch: 0, duration: animate ? 900 : 0 });
}

function showRegion(region, { animate = true } = {}) {
  stopDrone({ restoreCamera: false });
  for (const btn of tabsEl.querySelectorAll('button')) {
    btn.setAttribute('aria-pressed', btn.textContent === region ? 'true' : 'false');
  }
  current.markers.forEach((m) => m.remove());
  const courses = data.courses.filter((c) => c.region === region);
  current = { region, courses, markers: [], cards: [], selected: -1 };
  listEl.innerHTML = '';

  if (courses.length === 0) {
    const li = document.createElement('li');
    li.className = 'empty';
    li.textContent = '아직 등록된 곳이 없어요';
    listEl.appendChild(li);
  }
  courses.forEach((c, i) => {
    const card = makeCard(c, i);
    listEl.appendChild(card);
    current.cards.push(card);

    const el = document.createElement('div');
    el.className = 'pin';
    el.textContent = i + 1;
    el.title = c.name;
    el.addEventListener('click', (e) => { e.stopPropagation(); select(i); });
    const marker = new maplibregl.Marker({ element: el }).setLngLat(c.path[0]).addTo(map);
    current.markers.push(marker);
  });

  showList();
  fitRegion({ animate });
}

function showList() {
  detailEl.hidden = true;
  listView.hidden = false;
  current.cards.forEach((c) => c.classList.remove('is-selected'));
  current.markers.forEach((m) => { m.getElement().classList.remove('is-selected'); m.getElement().hidden = false; });
  drawCourses();
  updateMini();
}

function backToList() {
  stopDrone({ restoreCamera: false });
  current.selected = -1;
  showList();
  fitRegion();
}

// ---------- 상세(미리보기) ----------
function select(i) {
  stopDrone({ restoreCamera: false });
  current.selected = i;
  const c = current.courses[i];
  current.cards.forEach((card, j) => card.classList.toggle('is-selected', j === i));
  current.markers.forEach((m, j) => {
    m.getElement().classList.toggle('is-selected', j === i);
    m.getElement().hidden = j !== i; // 다른 코스는 숨김
  });

  fillDetail(c);
  listView.hidden = true;
  detailEl.hidden = false;
  $('.panel').scrollTop = 0;
  if (window.matchMedia('(max-width: 767px)').matches) detailEl.scrollIntoView({ block: 'start' });

  drawCourses();
  mini.fitBounds(REGION_BOUNDS[c.region] || regionView(c.region, current.courses), { padding: 8, duration: 0 });
  map.flyTo({ ...previewCamera(c), duration: 1200 });
  updateMini();
}

function fillDetail(c) {
  $('.detail-title').textContent = c.name;
  $('.detail-kind').textContent = c.kind;
  $('.detail-route').textContent = routeText(c);
  $('.detail-km').textContent = `${c.km}km`;
  $('.detail-t1').textContent = fmtTime(c.km);
  $('.detail-t1-label').textContent = c.loop ? '한 바퀴' : '편도';
  $('.detail-t2').textContent = fmtTime(c.km * 2);
  $('.detail-t2-box').hidden = c.loop;
  $('.detail-stats').classList.toggle('is-loop', c.loop);
  $('.detail-roads').textContent = (c.roads || []).join(' · ');
  $('.detail-roads-block').hidden = !(c.roads && c.roads.length);
  $('.detail-desc').textContent = c.desc;
  $('.detail-src').href = c.source;
  setDroneButton('idle');
}

$('.detail-back').addEventListener('click', backToList);

// ---------- 지도 도구 ----------
function toast(msg) {
  toastEl.textContent = msg;
  toastEl.classList.add('show');
  clearTimeout(toast.t);
  toast.t = setTimeout(() => toastEl.classList.remove('show'), 1800);
}

function setLayers({ aerial, buildings }) {
  if (!mapReady) return;
  map.setLayoutProperty('esri', 'visibility', aerial ? 'visible' : 'none');
  if (map.getLayer(BUILDING_3D)) map.setLayoutProperty(BUILDING_3D, 'visibility', buildings ? 'visible' : 'none');
}

btn3d.addEventListener('click', () => {
  is3d = !is3d;
  btn3d.setAttribute('aria-pressed', String(is3d));
  if (drone.active) return;
  setLayers({ aerial: aerialOn, buildings: is3d });
  map.easeTo(is3d ? { pitch: 60, zoom: Math.max(map.getZoom(), 15.5), duration: 900 } : { pitch: selectedCourse() ? PREVIEW_PITCH : 0, duration: 700 });
});

btnAerial.addEventListener('click', () => {
  aerialOn = !aerialOn;
  btnAerial.setAttribute('aria-pressed', String(aerialOn));
  if (!drone.active) setLayers({ aerial: aerialOn, buildings: is3d });
});

const shade = $('#shade-time');
shade.addEventListener('input', () => { $('#shade-label').textContent = `${shade.value}시`; });
shade.addEventListener('change', () => toast('시간대별 그늘은 준비 중이에요'));

// ---------- 드론뷰: 코스를 따라 출발→도착 비행 ----------
const drone = { active: false, raf: 0, timer: 0 };

function setDroneButton(state, pct = 0) {
  const primary = $('.detail-primary');
  const progress = $('.detail-progress');
  btnDrone.setAttribute('aria-pressed', String(state === 'flying'));
  btnDrone.textContent = state === 'flying' ? '■ 멈춤' : '드론뷰';
  if (state === 'flying') {
    primary.textContent = '■ 멈춤';
    progress.textContent = `비행 중 ${pct}%`;
  } else {
    primary.textContent = state === 'done' ? '↻ 다시 보기' : '▶ 드론뷰로 보기';
    progress.textContent = '';
  }
}

function toggleDrone() {
  if (drone.active) { stopDrone(); return; }
  const c = selectedCourse();
  if (!c) { toast('코스를 먼저 골라 주세요'); return; }
  startDrone(c);
}
$('.detail-primary').addEventListener('click', toggleDrone);
btnDrone.addEventListener('click', toggleDrone);

function droneCamera(center, bearing) {
  const h = map.getContainer().clientHeight;
  // 현재 위치를 화면 아래쪽에 두고 앞쪽 길이 보이게
  return { center, bearing, pitch: 60, zoom: 16, padding: { top: Math.round(h * 0.35), bottom: 0, left: 0, right: 0 } };
}

function startDrone(c) {
  const path = c.path;
  const cum = [0];
  for (let i = 1; i < path.length; i++) cum.push(cum[i - 1] + distM(path[i - 1], path[i]));
  const total = cum[cum.length - 1];

  const at = (s) => {
    s = Math.max(0, Math.min(total, s));
    let lo = 0, hi = cum.length - 1;
    while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (cum[mid] <= s) lo = mid; else hi = mid; }
    const seg = cum[hi] - cum[lo] || 1;
    const t = (s - cum[lo]) / seg;
    return [path[lo][0] + (path[hi][0] - path[lo][0]) * t, path[lo][1] + (path[hi][1] - path[lo][1]) * t];
  };
  const LOOK = 80; // 앞쪽 80m를 바라봄
  const aim = (s) => bearingDeg(at(s), at(Math.min(total, s + LOOK)) );

  drone.active = true;
  setDroneButton('flying', 0);
  setLayers({ aerial: true, buildings: true });

  const duration = 12000 + 6000 * Math.min(1, total / 8000); // 12~18초
  let bearing = aim(0);
  map.flyTo({ ...droneCamera(path[0], bearing), duration: 1500, essential: true });

  drone.timer = setTimeout(() => {
    let startT = 0;
    let lastT = 0;
    const frame = (now) => {
      if (!drone.active) return;
      if (!startT) { startT = now; lastT = now; }
      const t = Math.min(1, (now - startT) / duration);
      const eased = (1 - Math.cos(Math.PI * t)) / 2;
      const s = total * eased;
      const pos = at(s);
      // 진행 방향으로 부드럽게 돌리기
      const target = s >= total - 1 ? bearing : aim(s);
      const diff = ((target - bearing + 540) % 360) - 180;
      bearing = (bearing + diff * Math.min(1, (now - lastT) / 600) + 360) % 360;
      lastT = now;
      map.jumpTo(droneCamera(pos, bearing));
      updateMini(pos);
      setDroneButton('flying', Math.round(t * 100));
      if (t < 1) drone.raf = requestAnimationFrame(frame);
      else stopDrone({ finished: true });
    };
    drone.raf = requestAnimationFrame(frame);
  }, 1550);
}

function stopDrone({ restoreCamera = true, finished = false } = {}) {
  if (!drone.active) return;
  drone.active = false;
  cancelAnimationFrame(drone.raf);
  clearTimeout(drone.timer);
  setLayers({ aerial: aerialOn, buildings: is3d });
  setDroneButton(finished || restoreCamera ? 'done' : 'idle');
  const c = selectedCourse();
  if (restoreCamera && c) map.flyTo({ ...previewCamera(c), duration: 1500 });
  updateMini();
}

// 지도를 손으로 끌거나 돌리면 비행 멈춤
map.on('movestart', (e) => { if (drone.active && e.originalEvent) stopDrone(); });

// ---------- 시작 ----------
fetch('data/courses.json')
  .then((res) => {
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json();
  })
  .then((json) => {
    data = json;
    for (const region of data.regions) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = region;
      btn.addEventListener('click', () => showRegion(region));
      tabsEl.appendChild(btn);
    }
    if (data.regions.length > 0) showRegion(data.regions[0], { animate: false });
  })
  .catch((err) => {
    console.error('코스 데이터를 못 읽었어요', err);
    listEl.innerHTML = '<li class="empty">코스를 불러오지 못했어요. 미리 보기 서버로 열었는지 확인해 주세요.</li>';
  });
