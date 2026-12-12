/* 그늘 계산 모듈 — window.Shade
 * 의존: SunCalc(전역, suncalc@1.9.0). 좌표는 전부 [lng, lat].
 *
 *   var b  = map.querySourceFeatures('openmaptiles', { sourceLayer: 'building' });
 *   var fc = Shade.shadows(b, Shade.sun(new Date(), 37.5692, 126.978), { bounds: [w, s, e, n] }); // 지도 레이어용
 *   Shade.percentAlong(pathLngLat, fc);                                   // → { percent, covered }
 *   Shade.walkTimeline(pathLngLat, startDate, { buildings: b, bounds: [w, s, e, n] }); // 걸으며 10분 구간별
 *   Shade.bestStart(pathLngLat, date, { buildings: b, bounds: [w, s, e, n] });         // 출발 추천
 *
 * 건물 높이: OpenMapTiles는 높이·층수 태그가 없으면 render_height = 5 를 넣는다(서울 도심 건물 조각의 86~97%).
 * 그래서 render_height == 5 && render_min_height == 0 이면 "높이 모름"으로 보고 opts.unknownHeight(기본 10m, 3층)로 계산한다.
 * unknownHeight: null 을 주면 타일 값(5m) 그대로 쓴다.
 */
(function () {
  'use strict';

  var DEG = Math.PI / 180;
  var OMT_DEFAULT_HEIGHT = 5;   // OpenMapTiles가 높이 없을 때 채우는 값
  var UNKNOWN_HEIGHT = 10;      // 높이 모름 → 3층(10m)으로 침
  var now = (typeof performance !== 'undefined' && performance.now) ? function () { return performance.now(); } : Date.now;

  function mPerDeg(lat) { return { lng: 111320 * Math.cos(lat * DEG), lat: 110574 }; }

  /** 해 위치. azimuthDeg: 북=0 시계방향(동 90, 남 180, 서 270). altitudeDeg: 지평선 0. */
  function sun(date, lat, lng) {
    var p = SunCalc.getPosition(date, lat, lng);
    // SunCalc azimuth = 남 0, 서쪽 +, 라디안 → 북 0 시계방향 도
    var az = (p.azimuth / DEG + 180) % 360;
    if (az < 0) az += 360;
    return { azimuthDeg: az, altitudeDeg: p.altitude / DEG };
  }

  // 링의 부호 있는 넓이 (x=동, y=북 미터 기준, 반시계 = +)
  function signedArea(ring, kx, ky) {
    var s = 0;
    for (var i = 0, n = ring.length - 1; i < n; i++) {
      var a = ring[i], b = ring[i + 1];
      s += (a[0] * kx) * (b[1] * ky) - (b[0] * kx) * (a[1] * ky);
    }
    return s / 2;
  }

  /* ── 건물 준비: 피처 → 다각형 조각(높이·bbox) 목록. 같은 배열이면 캐시 ──
   * querySourceFeatures는 같은 타일 조각을 여러 번 주기도 하고, 높이 없는 건물 수천 개를
   * MultiPolygon 피처 하나로 묶어 주기도 한다 → 다각형 하나씩 풀어서 조각마다 bbox를 둔다.
   * 타일 경계에서 잘린 조각들(서로 버퍼만큼 겹침)은 그대로 둔다 — 잘린 변의 그림자도 실제 그림자 안이라 결과가 같다. */
  var prepCache = typeof WeakMap !== 'undefined' ? new WeakMap() : null;

  function prepare(buildings, unknownHeight) {
    if (unknownHeight === undefined) unknownHeight = UNKNOWN_HEIGHT;
    var c = prepCache && prepCache.get(buildings);
    if (c && c.unk === unknownHeight) return c.data;

    var parts = [], seen = new Set(), lat0 = null, est = 0;
    for (var bi = 0; bi < buildings.length; bi++) {
      var f = buildings[bi], g = f.geometry;
      if (!g || (g.type !== 'Polygon' && g.type !== 'MultiPolygon')) continue;
      var pr = f.properties || {};
      if (pr.hide_3d) continue; // building:part가 따로 있는 외곽선 (liberty building-3d와 같게)
      var h = pr.render_height != null ? +pr.render_height : null;
      var h0 = pr.render_min_height != null ? +pr.render_min_height : 0;
      var unknown = h == null || (h === OMT_DEFAULT_HEIGHT && h0 === 0);
      if (unknown && unknownHeight != null) h = unknownHeight;
      if (h == null) h = OMT_DEFAULT_HEIGHT;
      if (!(h > h0)) continue;

      var polys = g.type === 'Polygon' ? [g.coordinates] : g.coordinates;
      for (var pi = 0; pi < polys.length; pi++) {
        var rings = polys[pi], outer = rings[0];
        if (!outer || outer.length < 4) continue;
        var key = outer[0][0].toFixed(7) + ',' + outer[0][1].toFixed(7) + '|' + outer.length + '|' + h + '|' + h0;
        if (seen.has(key)) continue;
        seen.add(key);
        var w = Infinity, s = Infinity, e = -Infinity, n = -Infinity;
        for (var k = 0; k < outer.length; k++) {
          var p = outer[k];
          if (p[0] < w) w = p[0]; if (p[0] > e) e = p[0];
          if (p[1] < s) s = p[1]; if (p[1] > n) n = p[1];
        }
        if (lat0 == null) lat0 = (s + n) / 2;
        parts.push({ rings: rings, bbox: [w, s, e, n], h: h, h0: h0, est: unknown });
        if (unknown) est++;
      }
    }
    var data = { parts: parts, lat0: lat0 == null ? 37.5 : lat0, estimated: est };
    if (prepCache) prepCache.set(buildings, { unk: unknownHeight, data: data });
    return data;
  }

  // 해 → 그림자 방향 단위벡터(미터, 동/북)와 cot(고도)
  function shadowDir(s) {
    var shAz = (s.azimuthDeg + 180) * DEG; // 그림자 = 해 반대
    return { ux: Math.sin(shAz), uy: Math.cos(shAz), cot: 1 / Math.tan(s.altitudeDeg * DEG) };
  }

  // 조각 목록 → 그림자 피처들 (조각 하나 = MultiPolygon: 바닥 + 그림자 쪽을 향한 변의 사각형)
  function shadowFeatures(parts, s, lat0) {
    var m = mPerDeg(lat0), d = shadowDir(s), ux = d.ux, uy = d.uy, cot = d.cot;
    var out = [];
    for (var i = 0; i < parts.length; i++) {
      var P = parts[i], rings = P.rings;
      // 길이 = (높이 − 바닥높이)/tan(고도). 바닥높이가 있으면 그만큼 떨어져서 시작.
      var v0x = ux * P.h0 * cot / m.lng, v0y = uy * P.h0 * cot / m.lat;
      var v1x = ux * P.h * cot / m.lng, v1y = uy * P.h * cot / m.lat;
      var polys = [rings.map(function (ring) {
        return ring.map(function (p) { return [p[0] + v0x, p[1] + v0y]; });
      })];
      for (var ri = 0; ri < rings.length; ri++) {
        var ring = rings[ri];
        if (ring.length < 4) continue;
        // 몸통 바깥 법선 고르기 (링 방향 무관, 구멍 링은 몸통이 링 바깥)
        var sgn = signedArea(ring, m.lng, m.lat) > 0 ? 1 : -1;
        if (ri > 0) sgn = -sgn;
        for (var j = 0; j < ring.length - 1; j++) {
          var a = ring[j], b = ring[j + 1];
          var dx = (b[0] - a[0]) * m.lng, dy = (b[1] - a[1]) * m.lat;
          // 반시계 링의 바깥 법선 = (dy, −dx). 그림자 쪽을 향한 변만(겹침 줄이기), 평행한 변(≈0)도 생략
          if (sgn * (dy * ux - dx * uy) <= 1e-6) continue;
          polys.push([[
            [a[0] + v0x, a[1] + v0y], [b[0] + v0x, b[1] + v0y],
            [b[0] + v1x, b[1] + v1y], [a[0] + v1x, a[1] + v1y],
            [a[0] + v0x, a[1] + v0y]
          ]]);
        }
      }
      var bb = P.bbox;
      out.push({
        type: 'Feature',
        bbox: [Math.min(bb[0] + v0x, bb[0] + v1x), Math.min(bb[1] + v0y, bb[1] + v1y),
               Math.max(bb[2] + v0x, bb[2] + v1x), Math.max(bb[3] + v0y, bb[3] + v1y)],
        properties: { h: P.h, estimated: P.est },
        geometry: { type: 'MultiPolygon', coordinates: polys }
      });
    }
    return out;
  }

  /**
   * 그림자 FeatureCollection (지도 레이어 + percentAlong용).
   * opts.bounds: [서, 남, 동, 북] 건물을 가져온 범위 → percentAlong의 covered 계산에 씀
   * opts.unknownHeight: 높이 모름 건물 높이(기본 10, null이면 타일 값 5)
   * 해가 졌으면 features: [] + night: true
   */
  function shadows(buildings, s, opts) {
    opts = opts || {};
    var out = { type: 'FeatureCollection', features: [], night: false, bounds: opts.bounds || null, estimated: 0, parts: 0 };
    if (!s || s.altitudeDeg <= 0) { out.night = true; return out; }
    if (!buildings || !buildings.length) return out;
    var prep = prepare(buildings, opts.unknownHeight);
    out.features = shadowFeatures(prep.parts, s, prep.lat0);
    out.estimated = prep.estimated;
    out.parts = prep.parts.length;
    return out;
  }

  // 짝홀 규칙 점-다각형 (rings: 바깥 + 구멍)
  function pointInPolygon(pt, rings) {
    var x = pt[0], y = pt[1], inside = false;
    for (var r = 0; r < rings.length; r++) {
      var ring = rings[r];
      for (var i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        var xi = ring[i][0], yi = ring[i][1], xj = ring[j][0], yj = ring[j][1];
        if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) inside = !inside;
      }
    }
    return inside;
  }

  function inShadow(pt, features) {
    for (var i = 0; i < features.length; i++) {
      var f = features[i], bb = f.bbox;
      if (bb && (pt[0] < bb[0] || pt[0] > bb[2] || pt[1] < bb[1] || pt[1] > bb[3])) continue;
      var g = f.geometry;
      var polys = g.type === 'Polygon' ? [g.coordinates] : g.coordinates;
      for (var p = 0; p < polys.length; p++) if (pointInPolygon(pt, polys[p])) return true;
    }
    return false;
  }

  function inBounds(p, bb) { return !bb || (p[0] >= bb[0] && p[0] <= bb[2] && p[1] >= bb[1] && p[1] <= bb[3]); }

  // 경로를 stepMeters 간격 점으로 → { pts, dist(누적 m), length }
  function sample(path, stepMeters) {
    if (!path || !path.length) return { pts: [], dist: [], length: 0 };
    var m = mPerDeg(path[0][1]);
    var pts = [path[0]], dist = [0], carry = 0, total = 0;
    for (var i = 0; i < path.length - 1; i++) {
      var a = path[i], b = path[i + 1];
      var len = Math.hypot((b[0] - a[0]) * m.lng, (b[1] - a[1]) * m.lat);
      var d = stepMeters - carry;
      while (d <= len) {
        var t = d / len;
        pts.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
        dist.push(total + d);
        d += stepMeters;
      }
      carry = len - (d - stepMeters);
      total += len;
    }
    var last = path[path.length - 1];
    if (path.length > 1 && dist[dist.length - 1] < total - 1e-6) { pts.push(last); dist.push(total); }
    return { pts: pts, dist: dist, length: total };
  }
  function samplePath(path, stepMeters) { return sample(path, stepMeters).pts; }

  /**
   * 한 순간의 경로 그늘 비율 → { percent(0~100, bounds 안 구간 기준 · 밤이면 null), covered(0~100), samples }
   * covered가 낮으면 경로 대부분이 건물을 가져온 범위 밖이라 percent를 믿기 어렵다.
   */
  function percentAlong(path, fc, stepMeters) {
    var pts = samplePath(path, stepMeters || 5);
    if (!pts.length) return { percent: 0, covered: 0, samples: 0 };
    var bb = fc && fc.bounds, cov = 0, shade = 0;
    for (var i = 0; i < pts.length; i++) {
      if (!inBounds(pts[i], bb)) continue;
      cov++;
      if (fc && !fc.night && inShadow(pts[i], fc.features)) shade++;
    }
    return {
      percent: fc && fc.night ? null : (cov ? round1(shade / cov * 100) : 0),
      covered: round1(cov / pts.length * 100),
      samples: pts.length
    };
  }

  function round1(x) { return Math.round(x * 10) / 10; }

  /**
   * 걸어가는 동안의 그늘. 점마다 도착 시각 = start + 누적거리/속도, bucketMin 분 단위 구간마다
   * 가운데 시각의 해 위치로 그 구간 근처(구간 bbox에 그림자가 닿을 수 있는) 건물만 계산.
   * opts: { buildings, speedKmh=4, bucketMin=10, stepMeters=5, roundTrip=false, bounds, unknownHeight, lat, lng }
   * 왕복이면 구간은 반환점에서 끊긴다(갈 길 0~10·10~15분 → 올 길 15~25분…, 각 구간 leg = 'go' | 'back').
   * → { buckets:[{fromMin,toMin,fromM,toM,percent,night,leg,sun:{az,alt}}], total, covered, night,
   *     legs:{go,back}, distanceM, durationMin, segments(FeatureCollection, properties.state = shade|sun|night|unknown, leg) }
   * total/percent = 해가 떠 있고 건물을 아는(bounds 안) 점 중 그늘 비율. covered = bounds 안 점 비율.
   */
  function walkTimeline(path, start, opts) {
    opts = opts || {};
    var speed = opts.speedKmh || 4, bucketMin = opts.bucketMin || 10, step = opts.stepMeters || 5;
    var bb = opts.bounds || null;
    var prep = prepare(opts.buildings || [], opts.unknownHeight);

    // 점 + 누적거리 + 갈/올
    var go = sample(path, step), pts = go.pts.slice(), dist = go.dist.slice(), leg = go.pts.map(function () { return 'go'; });
    var totalLen = go.length;
    if (opts.roundTrip && path.length > 1) {
      var back = sample(path.slice().reverse(), step);
      for (var i = 1; i < back.pts.length; i++) { pts.push(back.pts[i]); dist.push(go.length + back.dist[i]); leg.push('back'); }
      totalLen += back.length;
    }
    var mPerMin = speed * 1000 / 60;
    var durationMin = totalLen / mPerMin;
    var lat = opts.lat != null ? opts.lat : path[0][1], lng = opts.lng != null ? opts.lng : path[0][0];
    var m = mPerDeg(prep.lat0);

    // 구간 나누기: 갈 길·올 길 각각 그 길 출발 시각부터 bucketMin 단위 (구간이 반환점을 넘지 않게). 시각은 계속 흐른다.
    var legSpans = [{ leg: 'go', from: 0, to: go.length }];
    if (totalLen > go.length) legSpans.push({ leg: 'back', from: go.length, to: totalLen });
    var groups = [];
    legSpans.forEach(function (L) {
      var startMin = L.from / mPerMin, endMin = L.to / mPerMin;
      var n = Math.max(1, Math.ceil((endMin - startMin) / bucketMin - 1e-9)), first = groups.length;
      for (var b = 0; b < n; b++) {
        groups.push({ leg: L.leg, fromMin: startMin + b * bucketMin, toMin: Math.min(startMin + (b + 1) * bucketMin, endMin), idx: [] });
      }
      for (var k = 0; k < pts.length; k++) {
        if (leg[k] !== L.leg) continue;
        groups[first + Math.min(n - 1, Math.floor((dist[k] / mPerMin - startMin) / bucketMin + 1e-9))].idx.push(k);
      }
    });

    var state = new Array(pts.length);
    var sh = 0, cov = 0, day = 0, nightN = 0;
    var legStat = { go: { s: 0, c: 0 }, back: { s: 0, c: 0 } };
    var buckets = [];
    for (var gi = 0; gi < groups.length; gi++) {
      var G = groups[gi], idx = G.idx;
      var t = new Date(start.getTime() + (G.fromMin + G.toMin) / 2 * 60000);
      var s = sun(t, lat, lng);
      var bk = {
        fromMin: round1(G.fromMin), toMin: round1(G.toMin),
        fromM: Math.round(idx.length ? dist[idx[0]] : 0), toM: Math.round(idx.length ? dist[idx[idx.length - 1]] : 0),
        percent: null, night: s.altitudeDeg <= 0, leg: G.leg,
        sun: { az: round1(s.azimuthDeg), alt: round1(s.altitudeDeg) }
      };

      var feats = null;
      if (!bk.night && idx.length) {
        // 구간 bbox
        var w = Infinity, so = Infinity, e = -Infinity, n = -Infinity;
        idx.forEach(function (k) { var p = pts[k]; if (p[0] < w) w = p[0]; if (p[0] > e) e = p[0]; if (p[1] < so) so = p[1]; if (p[1] > n) n = p[1]; });
        // 그림자가 구간 bbox에 닿을 수 있는 조각만 (조각 bbox를 제 높이 그림자만큼 늘려서 겹치는지)
        var d = shadowDir(s), cand = [];
        for (var q = 0; q < prep.parts.length; q++) {
          var P = prep.parts[q], pb = P.bbox;
          var vx = d.ux * P.h * d.cot / m.lng, vy = d.uy * P.h * d.cot / m.lat;
          if (Math.min(pb[0], pb[0] + vx) > e || Math.max(pb[2], pb[2] + vx) < w ||
              Math.min(pb[1], pb[1] + vy) > n || Math.max(pb[3], pb[3] + vy) < so) continue;
          cand.push(P);
        }
        feats = shadowFeatures(cand, s, prep.lat0);
      }
      var bs = 0, bc = 0;
      for (var z = 0; z < idx.length; z++) {
        var k2 = idx[z];
        if (!inBounds(pts[k2], bb)) { state[k2] = 'unknown'; continue; }
        cov++;
        if (bk.night) { state[k2] = 'night'; nightN++; continue; }
        bc++; day++;
        var inS = inShadow(pts[k2], feats);
        state[k2] = inS ? 'shade' : 'sun';
        if (inS) { bs++; sh++; }
        legStat[leg[k2]].c++; if (inS) legStat[leg[k2]].s++;
      }
      if (!bk.night && bc) bk.percent = round1(bs / bc * 100);
      buckets.push(bk);
    }

    // 그늘/햇빛 구간 선 (지도 칠하기용). 이웃 구간과 끝점을 공유해 끊김 없이.
    var segs = [], cur = null;
    for (i = 0; i < pts.length; i++) {
      var key = state[i] + '|' + leg[i];
      if (!cur || cur.key !== key) {
        if (cur) cur.coords.push(pts[i]);
        cur = { key: key, coords: i ? [pts[i - 1], pts[i]] : [pts[i]], state: state[i], leg: leg[i], from: dist[i] };
        segs.push(cur);
      } else cur.coords.push(pts[i]);
      cur.to = dist[i];
    }
    var segments = {
      type: 'FeatureCollection',
      features: segs.filter(function (sg) { return sg.coords.length > 1; }).map(function (sg) {
        return { type: 'Feature', properties: { state: sg.state, leg: sg.leg, fromM: Math.round(sg.from), toM: Math.round(sg.to) },
          geometry: { type: 'LineString', coordinates: sg.coords } };
      })
    };

    return {
      buckets: buckets,
      total: day ? round1(sh / day * 100) : null,
      covered: pts.length ? round1(cov / pts.length * 100) : 0,
      night: cov ? round1(nightN / cov * 100) : 0,
      legs: {
        go: legStat.go.c ? round1(legStat.go.s / legStat.go.c * 100) : null,
        back: legStat.back.c ? round1(legStat.back.s / legStat.back.c * 100) : null
      },
      distanceM: Math.round(totalLen),
      durationMin: round1(durationMin),
      samples: pts.length,
      segments: segments
    };
  }

  /**
   * 출발 시각 추천. date 날짜의 fromHour~toHour를 stepMin 간격으로 출발해 보고 total 최대인 시각.
   * 걷는 중 해가 minAltitude(기본 10°) 아래로 내려가는 출발은 뺀다(해 질 녘엔 어디나 그늘이라 의미 없음).
   * opts: walkTimeline opts + { fromHour=6, toHour=20, stepMin=30, minAltitude=10 }
   * → { best:{start,total}|null, top3:[{start,total}], list:[{start,total,ok}], ms }
   */
  function bestStart(path, date, opts) {
    opts = opts || {};
    var t0 = now();
    var from = opts.fromHour != null ? opts.fromHour : 6, to = opts.toHour != null ? opts.toHour : 20;
    var step = opts.stepMin || 30, minAlt = opts.minAltitude != null ? opts.minAltitude : 10;
    var list = [];
    for (var mm = from * 60; mm <= to * 60; mm += step) {
      var st = new Date(date);
      st.setHours(0, mm, 0, 0);
      var tl = walkTimeline(path, st, opts);
      var ok = tl.total != null && tl.buckets.every(function (b) { return b.sun.alt >= minAlt; });
      list.push({ start: st, total: tl.total, ok: ok });
    }
    var ranked = list.filter(function (x) { return x.ok; }).sort(function (a, b) { return b.total - a.total || a.start - b.start; });
    return { best: ranked[0] || null, top3: ranked.slice(0, 3), list: list, ms: round1(now() - t0) };
  }

  var DIRS = ['북', '북동', '동', '남동', '남', '남서', '서', '북서'];
  /** 방위각 → '남서' 같은 8방위 글자 */
  function dirName(azDeg) { return DIRS[Math.round(((azDeg % 360) + 360) % 360 / 45) % 8]; }

  window.Shade = {
    sun: sun,
    shadows: shadows,
    percentAlong: percentAlong,
    walkTimeline: walkTimeline,
    bestStart: bestStart,
    dirName: dirName,
    _pointInPolygon: pointInPolygon,
    _samplePath: samplePath
  };
})();
