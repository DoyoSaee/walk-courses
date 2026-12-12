// 코스마다 위키백과 대표 사진·저작자·라이선스를 미리 받아 data/courses.json 의 image 필드에 넣는다(앱 실행 중엔 안 부름).
// 실행: node tools/fetch-images.mjs
// 규칙: 위키미디어 공용(Commons) 파일만 쓴다(한국어 위키백과에만 있는 파일 = 비자유/공정이용일 수 있어 뺌). 로고도 뺌.
//       User-Agent 헤더, 요청 사이 1초. 못 찾으면 image 를 지운다.

import { readFile, writeFile } from 'node:fs/promises';

const FILE = new URL('../data/courses.json', import.meta.url);
const UA = 'walk-courses-prototype/0.1 (https://github.com/DoyoSaee/walk-courses)'; // 위키미디어는 연락 가능한 URL이 든 UA를 요구(없으면 429)
const KO = 'https://ko.wikipedia.org/w/api.php';

// 코스 이름 → 찾아볼 위키백과 문서 제목(앞에서부터)
const TITLES = {
  청계천: ['청계천'],
  경의선숲길: ['경의선숲길', '경의선 숲길'],
  '남산 둘레길': ['남산 (서울)'],
  석촌호수: ['석촌호수'],
  '이기대 해안산책로': ['이기대', '이기대공원'],
  '해운대 블루라인파크': ['해운대 블루라인파크'],
  '흰여울 해안산책로': ['흰여울문화마을'],
  '경포호 둘레길': ['경포호'],
  '송정 솔숲길': ['송정해수욕장 (강릉)', '강문해변'],
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const strip = (html) => String(html || '').replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim();

async function api(params) {
  await sleep(1000);
  const res = await fetch(`${KO}?${new URLSearchParams({ format: 'json', ...params })}`, { headers: { 'User-Agent': UA } });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

async function imageFor(title) {
  const j = await api({ action: 'query', prop: 'pageimages', piprop: 'thumbnail|name', pithumbsize: '640', titles: title, redirects: '1' });
  const page = Object.values(j.query?.pages || {})[0];
  if (!page || page.missing !== undefined || !page.pageimage || !page.thumbnail) return null;
  const file = page.pageimage;
  if (/logo|로고|emblem|symbol/i.test(file)) return null;

  const info = await api({ action: 'query', prop: 'imageinfo', iiprop: 'extmetadata|url', titles: `File:${file}` });
  const ii = Object.values(info.query?.pages || {})[0];
  if (!ii || ii.imagerepository !== 'shared') return null; // Commons 파일만
  const meta = ii.imageinfo?.[0]?.extmetadata || {};
  const license = strip(meta.LicenseShortName?.value);
  if (!license || /fair use|non-free|비자유/i.test(license)) return null;
  return {
    src: page.thumbnail.source,
    width: page.thumbnail.width,
    height: page.thumbnail.height,
    page: ii.imageinfo[0].descriptionurl,
    author: strip(meta.Artist?.value) || '작자 미상',
    license,
  };
}

const data = JSON.parse(await readFile(FILE, 'utf8'));
for (const c of data.courses) {
  let image = null;
  let failed = false;
  for (const t of TITLES[c.name] || [c.name]) {
    try { image = await imageFor(t); } catch (e) { failed = true; console.log(`  ${t}: ${e.message}`); }
    if (image) { console.log(`${c.name}: ${t} → ${image.page.split('/').pop()} (${image.author} · ${image.license})`); break; }
  }
  if (image) c.image = image;
  else if (failed) console.log(`${c.name}: 요청 실패 — 원래 값 그대로 둠`);
  else { delete c.image; console.log(`${c.name}: 사진 없음`); }
}

// build-paths.mjs 와 같은 모양으로 저장 (path 한 줄)
const KEYS = ['region', 'name', 'desc', 'kind', 'km', 'lat', 'lng', 'source', 'from', 'to', 'loop', 'roads', 'image', 'path'];
const courseJson = (c) => '    {\n' + KEYS.filter((k) => k in c).map((k) => `      ${JSON.stringify(k)}: ${JSON.stringify(c[k])}`).join(',\n') + '\n    }';
await writeFile(FILE, `{\n  "regions": ${JSON.stringify(data.regions)},\n  "courses": [\n${data.courses.map(courseJson).join(',\n')}\n  ]\n}\n`);
console.log('저장:', FILE.pathname);
