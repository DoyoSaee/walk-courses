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
const PITCH_3D = 40;          // 블록 3D 기본 기울기
const PITCH_FLAT_PREVIEW = 20;
const UNKNOWN_H = 10;         // 높이 정보 없는 건물(render_height 5 & min 0)은 10m (그늘 모듈과 같은 기준)
const previewPitch = () => (is3d ? PITCH_3D : PITCH_FLAT_PREVIEW);
const basePitch = () => (is3d ? PITCH_3D : 0);
const DRONE_PITCH = 45;
const DRONE_LOOK_M = 180;     // 앞쪽 180m 지점을 바라봄
const DRONE_TURN_MAX = 30;    // 초당 최대 회전(도)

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
  return { center, zoom, bearing, pitch: previewPitch(), padding: pad };
}

// ---------- 지도 ----------
const map = new maplibregl.Map({
  container: 'map',
  style: STYLE,
  bounds: REGION_BOUNDS['서울'],
  attributionControl: { compact: window.matchMedia('(max-width: 767px)').matches, customAttribution: '경로 © OSRM/FOSSGIS · © OpenStreetMap' },
});
map.addControl(new maplibregl.NavigationControl({ showCompass: true, visualizePitch: true }), 'top-right');
// 좁은 화면: 출처 표기를 ⓘ 버튼으로 접어 둠(누르면 펼침) — 좌하단 도구와 겹치지 않게
map.once('load', () => {
  if (window.matchMedia('(max-width: 767px)').matches) {
    map.getContainer().querySelector('.maplibregl-ctrl-attrib')?.classList.remove('maplibregl-compact-show');
  }
});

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
  map.addLayer({
    id: 'esri', type: 'raster', source: 'esri', layout: { visibility: 'none' },
    // 위성사진이 너무 어둡지 않게 살짝 밝히고, 켜고 끌 때 서서히
    paint: { 'raster-opacity': 0, 'raster-opacity-transition': { duration: 600 }, 'raster-brightness-min': 0.12, 'raster-contrast': -0.05 },
  }, firstSymbol);
  if (map.getLayer(BUILDING_3D)) {
    map.moveLayer(BUILDING_3D, firstSymbol); // 항공사진 위로
    // 장난감 블록처럼: 밝은 회색, 높을수록 아주 살짝 진하게, 위에서 비추는 흰 빛
    const h = ['case', ['all', ['==', ['get', 'render_height'], 5], ['==', ['coalesce', ['get', 'render_min_height'], 0], 0]], UNKNOWN_H, ['coalesce', ['get', 'render_height'], 0]];
    map.setPaintProperty(BUILDING_3D, 'fill-extrusion-height', h);
    map.setPaintProperty(BUILDING_3D, 'fill-extrusion-base', ['coalesce', ['get', 'render_min_height'], 0]);
    map.setPaintProperty(BUILDING_3D, 'fill-extrusion-color', ['interpolate', ['linear'], h, 0, '#e4e4e7', 60, '#dcdce0', 150, '#d4d4d8']);
    map.setPaintProperty(BUILDING_3D, 'fill-extrusion-opacity', 0.95);
    map.setPaintProperty(BUILDING_3D, 'fill-extrusion-vertical-gradient', true);
    map.setLight({ anchor: 'viewport', color: '#ffffff', intensity: 0.35, position: [1.15, 210, 20] });
  }
  setLayers({ aerial: aerialOn, buildings: is3d });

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
// 장소 상자: 좌상단, [사진] [위치] 탭 — 사진 = 위키미디어 대표 사진(data의 image), 위치 = 미니맵
const boxEl = document.createElement('div');
boxEl.className = 'place-box is-hidden';
boxEl.dataset.tab = 'map';
boxEl.innerHTML = `
  <div class="place-box-tabs" role="tablist" hidden>
    <button type="button" data-tab="photo" aria-pressed="false">사진</button>
    <button type="button" data-tab="map" aria-pressed="true">위치</button>
  </div>
  <div class="place-box-view">
    <figure class="place-photo"><img alt=""></figure>
    <div class="minimap" title="지역 전체 보기"></div>
  </div>
  <div class="place-caption">
    <span class="place-name"></span>
    <a class="place-credit" target="_blank" rel="noopener"></a>
  </div>`;
map.getContainer().appendChild(boxEl);
const boxTabs = boxEl.querySelector('.place-box-tabs');
const photoImg = boxEl.querySelector('.place-photo img');
const boxName = boxEl.querySelector('.place-name');
const boxCredit = boxEl.querySelector('.place-credit');
const miniEl = boxEl.querySelector('.minimap');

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
let is3d = true; // 처음부터 블록 3D

const selectedCourse = () => current.courses[current.selected] || null;

function updateMini(spot) {
  const c = selectedCourse();
  boxEl.classList.toggle('is-hidden', !c);
  if (!c || !miniReady) return;
  const { clientWidth: w, clientHeight: h } = map.getContainer();
  const ring = [[0, 0], [w, 0], [w, h], [0, h], [0, 0]].map((p) => map.unproject(p).toArray());
  mini.getSource('view').setData({ type: 'Feature', geometry: { type: 'Polygon', coordinates: [ring] } });
  mini.getSource('line').setData({ type: 'Feature', geometry: { type: 'LineString', coordinates: c.path } });
  mini.getSource('spot').setData({ type: 'Feature', geometry: { type: 'Point', coordinates: spot || c.path[0] } });
}
map.on('move', () => { if (!drone.active) updateMini(); });

miniEl.addEventListener('click', () => backToList());

function setBoxTab(tab) {
  boxEl.dataset.tab = tab;
  boxTabs.querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', b.dataset.tab === tab ? 'true' : 'false'));
  if (tab === 'map') { mini.resize(); updateMini(); }
}
boxTabs.addEventListener('click', (e) => {
  const btn = e.target.closest('button');
  if (btn) setBoxTab(btn.dataset.tab);
});

// 사진이 있으면 사진 탭부터, 없거나 못 불러오면 위치만
function fillPlaceBox(c) {
  boxName.textContent = c.name;
  photoImg.classList.remove('is-loaded');
  if (!c.image) {
    photoImg.removeAttribute('src');
    boxTabs.hidden = true;
    setBoxTab('map');
    return;
  }
  const src = c.image.src;
  photoImg.alt = `${c.name} 사진`;
  photoImg.onload = () => { if (photoImg.getAttribute('src') === src) photoImg.classList.add('is-loaded'); };
  photoImg.onerror = () => {
    if (photoImg.getAttribute('src') !== src) return;
    boxTabs.hidden = true;
    setBoxTab('map');
  };
  photoImg.src = src;
  boxCredit.href = c.image.page;
  boxCredit.textContent = `사진: ${c.image.author} · ${c.image.license}`;
  boxCredit.title = boxCredit.textContent;
  boxTabs.hidden = false;
  setBoxTab('photo');
}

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
  tag(c.loop ? '출발·도착' : '출발', c.path[0], -26);
  if (!c.loop) tag('도착', c.path[c.path.length - 1], -8);
}

// ---------- 목록 ----------
const SEARCH_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>';

function note(text, cls = 'empty') {
  const li = document.createElement('li');
  li.className = cls;
  li.textContent = text;
  return li;
}

function makeCard(c, i, { showRegion = false } = {}) {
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
  if (showRegion) {
    const badge = document.createElement('span');
    badge.className = 'badge';
    badge.textContent = c.region;
    li.querySelector('.card-name').after(badge);
  }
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
  map.fitBounds(view, { padding: 60, maxZoom: 15, bearing: 0, pitch: basePitch(), duration: animate ? 900 : 0 });
}

function showRegion(region, { animate = true } = {}) {
  activeRegion = region;
  tabsEl.classList.remove('is-searching');
  for (const btn of tabsEl.querySelectorAll('button')) {
    btn.setAttribute('aria-pressed', btn.textContent === region ? 'true' : 'false');
  }
  listEl.innerHTML = '';
  const courses = data.courses.filter((c) => c.region === region);
  if (courses.length === 0) listEl.appendChild(note('아직 등록된 곳이 없어요'));
  renderCourses(courses, { region });
  fitRegion({ animate });
}

// 코스 목록을 카드+핀+선으로 그린다 (지역 목록·검색 결과 공용)
function renderCourses(courses, { region = null, showRegion = false } = {}) {
  stopDrone({ restoreCamera: false });
  clearGeoSelection();
  current.markers.forEach((m) => m.remove());
  current = { region, courses, markers: [], cards: [], selected: -1 };
  courses.forEach((c, i) => {
    const card = makeCard(c, i, { showRegion });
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
  if (current.region) fitRegion();
  else fitCourses(current.courses);
}

function fitCourses(courses) {
  if (!courses.length) return;
  const b = new maplibregl.LngLatBounds();
  courses.forEach((c) => c.path.forEach((p) => b.extend(p)));
  map.setPadding(ZERO_PAD);
  map.fitBounds(b, { padding: 60, maxZoom: 15, bearing: 0, pitch: basePitch(), duration: 900 });
}

// ---------- 검색 ----------
// 목록 검색 = 입력할 때마다 우리 데이터 전체에서 / 지도 검색 = Enter일 때만 Nominatim (자동완성 금지, 같은 검색어는 캐시)
const NOMINATIM = 'https://nominatim.openstreetmap.org/search';
const searchInput = $('.search-input');
const searchClear = $('.search-clear');
const searchSpinner = $('.search-spinner');
const geoCache = new Map();
let geo = { query: '', results: null, status: 'idle' };
let geoMarker = null;
let activeRegion = null;

const norm = (v) => String(v || '').replace(/\s+/g, '').toLowerCase();

function clearGeoSelection() {
  if (geoMarker) { geoMarker.remove(); geoMarker = null; }
}

function makeGeoCard(r) {
  const li = document.createElement('li');
  li.className = 'card is-geo';
  li.tabIndex = 0;
  li.innerHTML = `<span class="card-icon">${SEARCH_ICON}</span>
    <div class="card-body"><div class="card-top"><span class="card-name"></span></div><div class="card-sub"></div></div>`;
  const name = r.name || r.display_name.split(',')[0];
  li.querySelector('.card-name').textContent = name;
  li.querySelector('.card-sub').textContent = r.display_name;
  const go = () => {
    clearGeoSelection();
    listEl.querySelectorAll('.card').forEach((c) => c.classList.toggle('is-selected', c === li));
    const lngLat = [Number(r.lon), Number(r.lat)];
    const el = document.createElement('div');
    el.className = 'pin is-geo';
    el.innerHTML = SEARCH_ICON;
    el.title = name;
    geoMarker = new maplibregl.Marker({ element: el }).setLngLat(lngLat).addTo(map);
    map.setPadding(ZERO_PAD);
    map.flyTo({ center: lngLat, zoom: 15, bearing: 0, pitch: basePitch(), duration: 1200 });
  };
  li.addEventListener('click', go);
  li.addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); });
  return li;
}

function renderSearch({ fit = true } = {}) {
  const q = norm(searchInput.value);
  tabsEl.classList.add('is-searching');
  listEl.innerHTML = '';

  const geoForThis = geo.query === q;
  if (geoForThis && geo.status === 'error') {
    listEl.appendChild(note('지도 검색이 잠깐 안 돼요'));
  } else if (geoForThis && geo.results) {
    listEl.appendChild(note('지도 검색 결과', 'list-label'));
    if (geo.results.length === 0) listEl.appendChild(note('지도에서도 못 찾았어요'));
    geo.results.forEach((r) => listEl.appendChild(makeGeoCard(r)));
  }

  const hits = data.courses.filter((c) =>
    [c.name, c.desc, c.kind, c.from, c.to, ...(c.roads || [])].some((v) => norm(v).includes(q)));
  if (hits.length === 0) {
    if (!(geoForThis && geo.results)) listEl.appendChild(note('목록에 없어요 · Enter로 지도에서 찾기'));
  } else if (geoForThis && geo.results) {
    listEl.appendChild(note('목록', 'list-label'));
  }
  renderCourses(hits, { showRegion: true });
  if (fit) fitCourses(hits);
}

function clearSearch() {
  searchInput.value = '';
  searchClear.hidden = true;
  geo = { query: '', results: null, status: 'idle' };
  searchSpinner.hidden = true;
  showRegion(activeRegion);
}

async function searchMap() {
  const raw = searchInput.value.trim();
  const q = norm(raw);
  if (!q) return;
  if (geoCache.has(q)) {
    geo = { query: q, results: geoCache.get(q), status: 'idle' };
    renderSearch({ fit: false });
    return;
  }
  searchSpinner.hidden = false;
  try {
    const res = await fetch(`${NOMINATIM}?format=jsonv2&countrycodes=kr&limit=5&accept-language=ko&q=${encodeURIComponent(raw)}`);
    if (!res.ok) throw new Error(res.status);
    const results = await res.json();
    geoCache.set(q, results);
    if (norm(searchInput.value) === q) geo = { query: q, results, status: 'idle' };
  } catch {
    if (norm(searchInput.value) === q) geo = { query: q, results: null, status: 'error' };
  } finally {
    searchSpinner.hidden = true;
  }
  if (norm(searchInput.value) === q) renderSearch({ fit: false });
}

searchInput.addEventListener('input', () => {
  searchClear.hidden = searchInput.value === '';
  if (norm(searchInput.value) === '') { clearSearch(); return; }
  renderSearch();
});
searchInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); searchMap(); }
  else if (e.key === 'Escape') clearSearch();
});
searchClear.addEventListener('click', () => { clearSearch(); searchInput.focus(); });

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
  fillPlaceBox(c);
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
  // 위성사진은 opacity로 서서히 바꾸고, 다 사라진 뒤에 숨김(타일 안 받게)
  clearTimeout(setLayers.t);
  if (aerial) {
    map.setLayoutProperty('esri', 'visibility', 'visible');
    map.setPaintProperty('esri', 'raster-opacity', 1);
  } else {
    map.setPaintProperty('esri', 'raster-opacity', 0);
    setLayers.t = setTimeout(() => map.setLayoutProperty('esri', 'visibility', 'none'), 650);
  }
  if (map.getLayer(BUILDING_3D)) map.setLayoutProperty(BUILDING_3D, 'visibility', buildings ? 'visible' : 'none');
}

btn3d.addEventListener('click', () => {
  is3d = !is3d;
  btn3d.setAttribute('aria-pressed', String(is3d));
  if (drone.active) return;
  setLayers({ aerial: aerialOn, buildings: is3d });
  map.easeTo({ pitch: selectedCourse() ? previewPitch() : basePitch(), duration: 700 });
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
  return { center, bearing, pitch: DRONE_PITCH, zoom: 16, padding: { top: Math.round(h * 0.35), bottom: 0, left: 0, right: 0 } };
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
  const aim = (s) => bearingDeg(at(s), at(Math.min(total, s + DRONE_LOOK_M)));

  drone.active = true;
  setDroneButton('flying', 0);
  setBoxTab('map'); // 비행 중엔 위치 탭: 미니맵 점이 따라 움직임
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
      // 앞쪽 지점 쪽으로 부드럽게, 초당 DRONE_TURN_MAX도 넘지 않게 돌리기
      const target = s >= total - 1 ? bearing : aim(s);
      const diff = ((target - bearing + 540) % 360) - 180;
      const dt = (now - lastT) / 1000;
      const step = Math.max(-DRONE_TURN_MAX * dt, Math.min(DRONE_TURN_MAX * dt, diff * Math.min(1, dt / 0.6)));
      bearing = (bearing + step + 360) % 360;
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
      btn.addEventListener('click', () => {
        if (searchInput.value) {
          searchInput.value = '';
          searchClear.hidden = true;
          geo = { query: '', results: null, status: 'idle' };
        }
        showRegion(region);
      });
      tabsEl.appendChild(btn);
    }
    if (data.regions.length > 0) showRegion(data.regions[0], { animate: false });
  })
  .catch((err) => {
    console.error('코스 데이터를 못 읽었어요', err);
    listEl.innerHTML = '<li class="empty">코스를 불러오지 못했어요. 미리 보기 서버로 열었는지 확인해 주세요.</li>';
  });
