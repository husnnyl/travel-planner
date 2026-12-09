/**
 * 여행 동선 플래너 ↔ 구글 시트 연결 스크립트
 *
 * 설치: 시트에서 [확장 프로그램 → Apps Script] → 이 코드를 붙여넣고 저장
 *       → [배포 → 새 배포 → 웹 앱] 실행 사용자 "나", 액세스 권한 "모든 사용자" → 배포
 *       → 나온 웹 앱 URL(…/exec)을 앱의 [구글 시트 연결]에 붙여넣기
 *
 * 웹 앱 URL을 아는 사람은 이 시트의 여행 탭을 읽고 쓸 수 있으니 URL은 공유하지 마세요.
 * 이 스크립트를 고친 뒤에는 [배포 → 배포 관리 → 수정 → 버전: 새 버전]으로 다시 배포해야 반영됩니다.
 */

const TABS = ['여행', '항공편', '숙소', '일정', '맛집'];
// 앱의 [내 여행기록] 지도에서 직접 추가·삭제한 도시. 처음 쓸 때 만들어진다.
const MAP_TAB = '지도';

const DEFAULT_HEADERS = {
  '여행': ['여행ID', '여행 제목', '설명', '시작일', '종료일', '지도 중심 위도', '지도 중심 경도', '대표 이미지'],
  '항공편': ['여행ID', '구분', '날짜', '출발 시각', '출발지', '도착 시각', '도착지', '항공편', '메모'],
  '숙소': ['여행ID', '숙소 이름', '체크인', '체크아웃', '주소', '위도', '경도', '구글지도 링크', '메모'],
  '일정': ['여행ID', 'Day', '순서', '시간', '장소 이름', '카테고리', '메모', '위도', '경도', '구글지도 링크'],
  '맛집': ['여행ID', 'Day', '식당 이름', '평점', '식사', '영업시간', '메모', '위도', '경도', '구글지도 링크'],
  '지도': ['구분', '도시', '나라', '나라 코드', '위도', '경도']
};

const CATEGORY_OPTIONS = ['관광명소', '음식점·카페', '쇼핑·숙소', '공항·교통', '나만의 장소'];

const GUIDE_LINES = [
  ['여행 동선 플래너 시트 안내'],
  [''],
  ['여행', '여행 한 건에 한 줄. 여행ID는 다른 탭과 연결하는 이름이라 자유롭게 정하되(예: osaka-2027) 다른 탭에도 똑같이 적어야 합니다.'],
  ['', '시작일·종료일(예: 2026-12-24)을 적으면 그 기간만큼 Day가 생기고 Day 이름에 날짜가 붙습니다.'],
  ['항공편', '여행ID별로 가는편·오는편 등을 한 줄씩 적습니다.'],
  ['숙소', '여행ID별 숙소. 위도·경도는 비워도 됩니다.'],
  ['일정', '지도에 번호와 화살표로 이어지는 방문 순서입니다. Day는 1, 2, 3… 숫자, 순서는 그날 안의 방문 순서입니다.'],
  ['', '카테고리: 관광명소, 음식점·카페, 쇼핑·숙소, 공항·교통, 나만의 장소 (핀 색이 달라집니다).'],
  ['', '위도·경도는 비워 두어도 됩니다. 앱이 장소 이름(숙소는 주소)으로 위치를 찾아 채웁니다. 못 찾은 곳은 앱에서 그 장소를 수정해 검색해 주세요.'],
  ['맛집', '동선에 넣지 않고 주변 후보로만 표시할 식당입니다. 앱에서 [동선 포함]을 누르면 일정 탭으로 옮겨집니다.'],
  ['지도', '앱의 [내 여행기록] 지도에서 직접 추가(구분: 추가)하거나 지운(구분: 삭제) 도시입니다. 여행 일정과는 따로라 여기를 고쳐도 일정은 바뀌지 않습니다.'],
  [''],
  ['참고', '열 순서는 바꿔도 되고, 메모용 열을 새로 추가해도 앱이 그대로 보존합니다. 열 이름(1행)만 바꾸지 마세요.'],
  ['', '앱에서 고친 내용은 몇 초 안에 이 시트에 저장되고, 시트에서 고친 내용은 앱을 다시 열거나 [시트에서 새로고침]을 누르면 반영됩니다.']
];

function doGet() {
  return respond_(readAll_());
}

/**
 * 처음 한 번 편집기에서 이 함수를 선택해 [실행]하면 권한 허용 창이 뜹니다.
 * 허용해야 웹 앱이 이 시트를 읽고 쓸 수 있습니다.
 */
function authorize() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  Logger.log('권한 확인 완료: ' + ss.getName());
}

function doPost(e) {
  let body;
  try {
    body = JSON.parse((e && e.postData && e.postData.contents) || '{}');
  } catch (err) {
    return respond_({ ok: false, error: '요청을 읽지 못했습니다.' });
  }
  // 좌표 없는 장소의 위치 찾기: 시트를 건드리지 않으니 잠금 없이
  if (body.action === 'geocode') {
    return respond_({ ok: true, results: geocodeAll_(body.items) });
  }

  const lock = LockService.getScriptLock();
  try {
    lock.waitLock(20000);
    if (body.action !== 'write' || !body.data) {
      return respond_({ ok: false, error: '알 수 없는 요청입니다.' });
    }
    const current = readAll_();
    if (!body.force && body.baseHash && body.baseHash !== current.hash) {
      return respond_({ ok: false, conflict: true, hash: current.hash });
    }
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    TABS.concat([MAP_TAB]).forEach(function (name) {
      if (Array.isArray(body.data[name])) writeTab_(ss, name, body.data[name]);
    });
    ensureGuide_(ss);
    removeEmptyDefaultSheet_(ss);
    SpreadsheetApp.flush();
    const after = readAll_();
    return respond_({ ok: true, hash: after.hash });
  } catch (err) {
    return respond_({ ok: false, error: String(err && err.message || err) });
  } finally {
    lock.releaseLock();
  }
}

/**
 * 장소 이름·주소로 위치 찾기 (구글 지도 지오코더, API 키 필요 없음).
 * items: [{ key, queries: ['장소 이름', …], bounds: { s, w, n, e } }]
 * → { key: [ [후보…] (queries[0]의 결과), [후보…] (queries[1]), … ] }
 *   후보: { lat, lng, address, types, partial } / 실패한 검색은 { error }
 * 고르는 일(동네 이름만 맞은 결과 버리기, 여행지에서 먼 곳 버리기)은 앱이 한다.
 */
function geocodeAll_(items) {
  const cache = CacheService.getScriptCache();
  const out = {};
  (Array.isArray(items) ? items : []).slice(0, 20).forEach(function (it) {
    if (!it || !it.key) return;
    const queries = (Array.isArray(it.queries) ? it.queries : [])
      .map(function (q) { return String(q || '').trim(); })
      .filter(function (q) { return q; })
      .slice(0, 3);
    out[it.key] = queries.map(function (q) { return geocodeOne_(cache, q, it.bounds); });
  });
  return out;
}

function geocodeOne_(cache, query, bounds) {
  const b = bounds && ['s', 'w', 'n', 'e'].every(function (k) { return isFinite(bounds[k]); }) ? bounds : null;
  const keyText = query + '|' + (b ? [b.s, b.w, b.n, b.e].map(function (x) { return Number(x).toFixed(2); }).join(',') : '');
  const cacheKey = 'geo1:' + Utilities.base64EncodeWebSafe(
    Utilities.computeDigest(Utilities.DigestAlgorithm.MD5, keyText, Utilities.Charset.UTF_8));
  const hit = cache.get(cacheKey);
  if (hit) return JSON.parse(hit);
  try {
    const geocoder = Maps.newGeocoder().setLanguage('ko');
    if (b) geocoder.setBounds(Number(b.s), Number(b.w), Number(b.n), Number(b.e));
    const res = geocoder.geocode(query);
    const status = res && res.status;
    if (status !== 'OK' && status !== 'ZERO_RESULTS') return { error: String(status || '응답 없음') };
    const list = (status === 'OK' ? res.results : []).slice(0, 3).map(function (r) {
      return {
        lat: r.geometry.location.lat,
        lng: r.geometry.location.lng,
        address: r.formatted_address || '',
        types: r.types || [],
        partial: !!r.partial_match
      };
    });
    cache.put(cacheKey, JSON.stringify(list), 21600);
    return list;
  } catch (err) {
    return { error: String(err && err.message || err) };
  }
}

function respond_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

function readAll_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const data = {};
  TABS.forEach(function (name) {
    data[name] = readTab_(ss.getSheetByName(name));
  });
  // 지도 탭은 내용이 있을 때만 해시에 넣는다 (지도 탭이 없던 때와 해시가 같아야 기기마다 충돌이 나지 않는다)
  const mapRows = readTab_(ss.getSheetByName(MAP_TAB));
  if (mapRows.length) data[MAP_TAB] = mapRows;
  const json = JSON.stringify(data);
  const digest = Utilities.computeDigest(Utilities.DigestAlgorithm.MD5, json, Utilities.Charset.UTF_8);
  data[MAP_TAB] = mapRows;
  return {
    ok: true,
    data: data,
    hash: Utilities.base64Encode(digest),
    sheetUrl: ss.getUrl(),
    sheetName: ss.getName()
  };
}

function readTab_(sheet) {
  if (!sheet || sheet.getLastRow() < 1 || sheet.getLastColumn() < 1) return [];
  const range = sheet.getDataRange();
  const values = range.getValues();
  const shown = range.getDisplayValues();
  const headers = values[0].map(function (h) { return String(h).trim(); });
  const rows = [];
  for (let r = 1; r < values.length; r++) {
    const row = {};
    let filled = false;
    headers.forEach(function (h, c) {
      if (!h) return;
      let v = values[r][c];
      if (v instanceof Date) v = shown[r][c];          // 날짜·시각은 보이는 그대로
      else if (typeof v === 'string') v = v.trim();
      if (v !== '' && v !== null) filled = true;
      row[h] = v;
    });
    if (filled) rows.push(row);
  }
  return rows;
}

function writeTab_(ss, name, rows) {
  let sheet = ss.getSheetByName(name);
  if (!sheet && name === MAP_TAB && !rows.length) return;   // 지도에서 고친 도시가 없으면 탭을 만들지 않는다
  const created = !sheet;
  if (created) sheet = ss.insertSheet(name, ss.getSheets().length);

  let headers = [];
  if (!created && sheet.getLastColumn() > 0) {
    headers = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0]
      .map(function (h) { return String(h).trim(); });
    while (headers.length && !headers[headers.length - 1]) headers.pop();
  }
  if (!headers.length) headers = DEFAULT_HEADERS[name].slice();
  rows.forEach(function (row) {
    Object.keys(row).forEach(function (k) {
      if (headers.indexOf(k) === -1) headers.push(k);
    });
  });
  sheet.getRange(1, 1, 1, headers.length).setValues([headers]);

  const lastRow = sheet.getLastRow();
  const width = Math.max(sheet.getLastColumn(), headers.length);
  if (lastRow > 1) sheet.getRange(2, 1, lastRow - 1, width).clearContent();

  if (rows.length) {
    const out = rows.map(function (row) {
      return headers.map(function (h) {
        const v = row[h];
        return v === undefined || v === null ? '' : v;
      });
    });
    // 글자가 든 열은 '텍스트' 서식으로: 날짜·시각·0으로 시작하는 값이 바뀌지 않게
    headers.forEach(function (h, c) {
      const hasText = out.some(function (r) { return typeof r[c] === 'string' && r[c] !== ''; });
      if (hasText) sheet.getRange(2, c + 1, out.length, 1).setNumberFormat('@');
    });
    sheet.getRange(2, 1, out.length, headers.length).setValues(out);
  }

  // 여행 대표 이미지(사진 데이터)는 길어서 칸 밖으로 넘치지 않게 잘라서만 보이게
  const imageCol = headers.indexOf('대표 이미지');
  if (name === '여행' && imageCol !== -1) {
    sheet.getRange(1, imageCol + 1, sheet.getMaxRows(), 1).setWrapStrategy(SpreadsheetApp.WrapStrategy.CLIP);
    sheet.setColumnWidth(imageCol + 1, 120);
  }

  if (created) formatTab_(sheet, name, headers);
}

function formatTab_(sheet, name, headers) {
  const header = sheet.getRange(1, 1, 1, headers.length);
  header.setFontWeight('bold').setBackground('#dbeafe').setFontColor('#1e3a8a');
  sheet.setFrozenRows(1);
  // 날짜·시각 열은 미리 텍스트 서식으로 (직접 입력할 때도 그대로 보이게)
  ['시작일', '종료일', '날짜', '출발 시각', '도착 시각', '체크인', '체크아웃', '시간'].forEach(function (h) {
    const c = headers.indexOf(h);
    if (c !== -1) sheet.getRange(2, c + 1, 999, 1).setNumberFormat('@');
  });
  if (name === MAP_TAB) {
    const c = headers.indexOf('구분');
    if (c !== -1) {
      sheet.getRange(2, c + 1, 999, 1).setDataValidation(
        SpreadsheetApp.newDataValidation().requireValueInList(['추가', '삭제'], true).setAllowInvalid(true).build());
    }
  }
  if (name === '일정') {
    const c = headers.indexOf('카테고리');
    if (c !== -1) {
      const rule = SpreadsheetApp.newDataValidation()
        .requireValueInList(CATEGORY_OPTIONS, true)
        .setAllowInvalid(true)
        .build();
      sheet.getRange(2, c + 1, 999, 1).setDataValidation(rule);
    }
  }
  sheet.autoResizeColumns(1, headers.length);
  headers.forEach(function (h, c) {
    if (/메모|설명|주소|링크/.test(h)) sheet.setColumnWidth(c + 1, 260);
  });
}

function ensureGuide_(ss) {
  if (ss.getSheetByName('안내')) return;
  const sheet = ss.insertSheet('안내', ss.getSheets().length);
  const rows = GUIDE_LINES.map(function (r) { return [r[0] || '', r[1] || '']; });
  sheet.getRange(1, 1, rows.length, 2).setValues(rows);
  sheet.getRange(1, 1).setFontWeight('bold').setFontSize(13);
  sheet.getRange(3, 1, rows.length - 2, 1).setFontWeight('bold');
  sheet.setColumnWidth(1, 90);
  sheet.setColumnWidth(2, 720);
  sheet.getRange(1, 2, rows.length, 1).setWrap(true);
}

// 새 스프레드시트에 처음부터 있던 빈 시트(시트1 / Sheet1)는 정리
function removeEmptyDefaultSheet_(ss) {
  ['시트1', 'Sheet1'].forEach(function (n) {
    const s = ss.getSheetByName(n);
    if (s && s.getLastRow() === 0 && ss.getSheets().length > 1) ss.deleteSheet(s);
  });
}
