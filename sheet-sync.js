// Trip Planner ↔ 구글 시트 변환·통신
// 앱 데이터(trips)와 시트 탭(여행·항공편·숙소·일정·맛집)의 행을 서로 바꾼다.
// 브라우저에서는 window.SheetSync, Node 테스트에서는 module.exports 로 쓴다.
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.SheetSync = api;
})(typeof self !== 'undefined' ? self : this, function () {
  const TABS = ['여행', '항공편', '숙소', '일정', '맛집'];
  // 내 여행기록 지도에서 직접 추가·삭제한 도시. 여행 일정과는 따로 (지도 → 일정으로는 연동하지 않는다)
  const MAP_TAB = '지도';

  // [앱 필드, 시트 열 이름]
  const FIELDS = {
    trip: [
      ['id', '여행ID'], ['title', '여행 제목'], ['subtitle', '설명'],
      ['startDate', '시작일'], ['endDate', '종료일'],
      ['centerLat', '지도 중심 위도'], ['centerLng', '지도 중심 경도'],
      ['image', '대표 이미지']
    ],
    flight: [
      ['type', '구분'], ['date', '날짜'], ['depTime', '출발 시각'], ['from', '출발지'],
      ['arrTime', '도착 시각'], ['to', '도착지'], ['flightNo', '항공편'], ['memo', '메모']
    ],
    lodging: [
      ['name', '숙소 이름'], ['checkIn', '체크인'], ['checkOut', '체크아웃'], ['address', '주소'],
      ['lat', '위도'], ['lng', '경도'], ['mapUrl', '구글지도 링크'], ['memo', '메모']
    ],
    route: [
      ['time', '시간'], ['name', '장소 이름'], ['category', '카테고리'], ['memo', '메모'],
      ['lat', '위도'], ['lng', '경도'], ['mapUrl', '구글지도 링크']
    ],
    food: [
      ['name', '식당 이름'], ['rating', '평점'], ['meal', '식사'], ['hours', '영업시간'],
      ['memo', '메모'], ['lat', '위도'], ['lng', '경도'], ['mapUrl', '구글지도 링크']
    ],
    mapCity: [
      ['kind', '구분'], ['name', '도시'], ['country', '나라'], ['cc', '나라 코드'], ['lat', '위도'], ['lng', '경도']
    ]
  };

  // 각 탭의 기본 열 순서 (시트에 탭이 없을 때 이 순서로 만든다)
  const HEADERS = {
    '여행': FIELDS.trip.map((f) => f[1]),
    '항공편': ['여행ID'].concat(FIELDS.flight.map((f) => f[1])),
    '숙소': ['여행ID'].concat(FIELDS.lodging.map((f) => f[1])),
    '일정': ['여행ID', 'Day', '순서'].concat(FIELDS.route.map((f) => f[1])),
    '맛집': ['여행ID', 'Day'].concat(FIELDS.food.map((f) => f[1])),
    [MAP_TAB]: FIELDS.mapCity.map((f) => f[1])
  };

  const CATEGORY_LABELS = {
    attraction: '관광명소',
    food: '음식점·카페',
    shop: '쇼핑·숙소',
    transport: '공항·교통',
    custom: '나만의 장소'
  };

  const WEEKDAYS = ['일', '월', '화', '수', '목', '금', '토'];

  // ---------- 작은 도우미 ----------
  function str(v) {
    if (v === undefined || v === null) return '';
    return String(v).trim();
  }

  function num(v) {
    if (v === undefined || v === null || v === '') return null;
    const n = typeof v === 'number' ? v : parseFloat(String(v).replace(/,/g, ''));
    return Number.isFinite(n) ? n : null;
  }

  function located(p) {
    return !!p && Number.isFinite(p.lat) && Number.isFinite(p.lng);
  }

  // 구글 Plus Code(예: 8Q99VPM8+VPC) → 그 칸의 가운데 [위도, 경도] / 아니면 null
  function decodePlusCode(code) {
    const A = '23456789CFGHJMPQRVWX';
    const c = str(code).replace('+', '').toUpperCase();
    if (c.length < 10 || [...c].some((ch) => A.indexOf(ch) === -1)) return null;
    let lat = -90;
    let lng = -180;
    let res = 20;
    for (let i = 0; i < 10; i += 2) {
      lat += A.indexOf(c[i]) * res;
      lng += A.indexOf(c[i + 1]) * res;
      if (i < 8) res /= 20;
    }
    let latRes = res;
    let lngRes = res;
    for (let i = 10; i < c.length; i++) {
      latRes /= 5;
      lngRes /= 4;
      const d = A.indexOf(c[i]);
      lat += Math.floor(d / 4) * latRes;
      lng += (d % 4) * lngRes;
    }
    lat += latRes / 2;
    lng += lngRes / 2;
    if (lat < -90 || lat > 90 || lng < -180 || lng > 180) return null;
    return [Number(lat.toFixed(6)), Number(lng.toFixed(6))];
  }

  // 구글 지도 링크 안에 든 좌표 [위도, 경도] / 없으면 null
  //  !3d..!4d.. (장소의 정확한 위치) → ?q=위도,경도 → Plus Code(!20s…) → @위도,경도(화면 가운데)
  function coordsFromMapUrl(url) {
    let s = str(url);
    if (!s) return null;
    try { s = decodeURIComponent(s); } catch (err) { /* 그대로 */ }
    const ok = (a, b) => Number.isFinite(a) && Number.isFinite(b) && Math.abs(a) <= 90 && Math.abs(b) <= 180 && !(a === 0 && b === 0);
    const NUM = '(-?\\d{1,3}(?:\\.\\d+)?)';
    let m = new RegExp('!3d' + NUM + '!4d' + NUM).exec(s);
    if (!m) m = new RegExp('[?&](?:q|query|ll|center|destination)=' + NUM + '\\s*,\\s*' + NUM + '(?![\\d.])').exec(s);
    if (m && ok(Number(m[1]), Number(m[2]))) return [Number(m[1]), Number(m[2])];
    const pc = /(?:!20s|^|[^0-9A-Z])([23456789CFGHJMPQRVWX]{8}\+[23456789CFGHJMPQRVWX]{2,3})(?![0-9A-Z])/i.exec(s);
    if (pc) {
      const c = decodePlusCode(pc[1]);
      if (c) return c;
    }
    m = new RegExp('@' + NUM + ',' + NUM).exec(s);
    if (m && ok(Number(m[1]), Number(m[2]))) return [Number(m[1]), Number(m[2])];
    return null;
  }

  // '2026-12-24', '2026. 12. 24', '2026/12/24' → Date(로컬) / 아니면 null
  function parseDate(s) {
    const m = str(s).match(/(\d{4})\D+(\d{1,2})\D+(\d{1,2})/);
    if (!m) return null;
    const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    return Number.isNaN(d.getTime()) ? null : d;
  }

  function dayLabel(trip, n) {
    const start = parseDate(trip && trip.startDate);
    if (!start) return 'Day ' + n;
    const d = new Date(start.getFullYear(), start.getMonth(), start.getDate() + (n - 1));
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    return `Day ${n} (${mm}.${dd} ${WEEKDAYS[d.getDay()]})`;
  }

  function tripDayCount(trip) {
    const s = parseDate(trip && trip.startDate);
    const e = parseDate(trip && trip.endDate);
    if (!s || !e || e < s) return 0;
    return Math.round((e - s) / 86400000) + 1;
  }

  function categoryKey(label) {
    const s = str(label);
    if (!s) return 'attraction';
    if (CATEGORY_LABELS[s]) return s;
    for (const k of Object.keys(CATEGORY_LABELS)) {
      if (CATEGORY_LABELS[k] === s) return k;
    }
    if (/관광|명소|볼거리/.test(s)) return 'attraction';
    if (/음식|식당|카페|맛집|디저트/.test(s)) return 'food';
    if (/쇼핑|숙소|호텔|백화점/.test(s)) return 'shop';
    if (/공항|교통|역|터미널|항공/.test(s)) return 'transport';
    return 'custom';
  }

  // 화면에 보일 맛집 한 줄 설명: ★4.5 · 저녁 · 목 17:00~02:00 · 메모
  function foodSummary(p) {
    const parts = [];
    if (p.rating !== null && p.rating !== undefined && p.rating !== '') parts.push('★' + p.rating);
    if (p.meal) parts.push(p.meal);
    if (p.hours) parts.push(p.hours);
    if (p.memo) parts.push(p.memo);
    return parts.join(' · ');
  }

  // foodSummary 의 반대: '동선 포함' 때 메모 한 줄로 합친 '★평점 · 식사 · 영업시간 · 메모'를 다시 칸별로 나눈다.
  // ★평점으로 시작할 때만 나누고, 영업시간은 '11:30'처럼 시각이 든 조각(첫째나 둘째)으로 알아본다.
  // 나눌 수 없으면 메모를 그대로 둔다 — 화면에 보이는 요약은 어느 쪽이든 같다.
  function splitFoodSummary(p) {
    const out = { rating: p.rating, meal: p.meal || '', hours: p.hours || '', memo: p.memo || '' };
    const hasRating = out.rating !== undefined && out.rating !== null && out.rating !== '';
    const m = /^★\s*(\d+(?:\.\d+)?)\s*(?:·\s*)?/.exec(out.memo);
    if (!m || hasRating) return out;
    out.rating = Number(m[1]);
    let rest = out.memo.slice(m[0].length);
    if (!out.meal && !out.hours) {
      const parts = rest.split(' · ');
      const hi = parts.findIndex((s) => /\d{1,2}:\d{2}/.test(s));
      if (hi === 0 || hi === 1) {
        if (hi === 1) out.meal = parts[0];
        out.hours = parts[hi];
        rest = parts.slice(hi + 1).join(' · ');
      }
    }
    out.memo = rest;
    return out;
  }

  // ---------- 예전 저장 형식 → 현재 형식 ----------
  function normalizeTrip(trip) {
    if (!trip || typeof trip !== 'object') return trip;
    if (!Array.isArray(trip.flights)) trip.flights = [];
    trip.flights = trip.flights.map((f) => {
      if (typeof f !== 'string') return f;
      const m = f.match(/^(가는편|오는편)\s+(.*)$/);
      return m ? { type: m[1], memo: m[2] } : { memo: f };
    });
    if (!Array.isArray(trip.lodgings)) trip.lodgings = [];
    if (!Array.isArray(trip.days)) trip.days = [];
    trip.days.forEach((day, i) => {
      if (!Number.isFinite(day.n)) day.n = i + 1;
      if (!Array.isArray(day.places)) day.places = [];
      day.places.forEach((p) => {
        if (p.lat !== null && p.lat !== undefined) p.lat = num(p.lat);
        if (p.lng !== null && p.lng !== undefined) p.lng = num(p.lng);
        if (p.excludeFromRoute) {
          if (p.rating === undefined) {
            const m = str(p.memo).match(/^★\s*([\d.]+)\s*·\s*(.*)$/);
            if (m) {
              const rest = m[2].split(' · ');
              p.rating = num(m[1]);
              p.meal = rest[0] || '';
              p.hours = rest[1] || '';
              p.memo = rest.slice(2).join(' · ');
            }
          }
        } else if (p.time === undefined) {
          const m = str(p.memo).match(/^(\d{1,2}:\d{2})\s+(.*)$/);
          if (m) {
            p.time = m[1];
            p.memo = m[2];
          }
        }
      });
    });
    return trip;
  }

  // 지도에서 고친 도시: { hidden: [{name, country, cc}], added: [{name, country, cc, lat, lng}] }
  function normalizeMapEdits(m) {
    if (!m || typeof m !== 'object') return null;
    const clean = (list, withCoords) => (Array.isArray(list) ? list : [])
      .filter((x) => x && str(x.name))
      .map((x) => {
        const item = { name: str(x.name), country: str(x.country), cc: str(x.cc).toLowerCase() };
        if (withCoords) {
          item.lat = num(x.lat);
          item.lng = num(x.lng);
        }
        if (x.extra && typeof x.extra === 'object') item.extra = x.extra;
        return item;
      });
    return { hidden: clean(m.hidden, false), added: clean(m.added, true) };
  }

  function normalizeState(state) {
    if (state && Array.isArray(state.trips)) state.trips.forEach(normalizeTrip);
    if (state && 'mapEdits' in state) state.mapEdits = normalizeMapEdits(state.mapEdits);
    return state;
  }

  // ---------- 앱 → 시트 행 ----------
  function pick(obj, fields) {
    const row = {};
    fields.forEach(([key, header]) => {
      const v = obj[key];
      row[header] = v === undefined || v === null ? '' : v;
    });
    return row;
  }

  function withExtra(row, obj) {
    if (obj && obj.extra && typeof obj.extra === 'object') {
      Object.keys(obj.extra).forEach((k) => {
        if (!(k in row)) row[k] = obj.extra[k];
      });
    }
    return row;
  }

  function toRows(state) {
    const out = { '여행': [], '항공편': [], '숙소': [], '일정': [], '맛집': [] };
    (state.trips || []).forEach((trip) => {
      const center = Array.isArray(trip.defaultCenter) ? trip.defaultCenter : [];
      const tripRow = pick(
        Object.assign({}, trip, { centerLat: center[0], centerLng: center[1] }),
        FIELDS.trip
      );
      out['여행'].push(withExtra(tripRow, trip));

      (trip.flights || []).forEach((f) => {
        out['항공편'].push(withExtra(Object.assign({ '여행ID': trip.id }, pick(f, FIELDS.flight)), f));
      });
      (trip.lodgings || []).forEach((l) => {
        out['숙소'].push(withExtra(Object.assign({ '여행ID': trip.id }, pick(l, FIELDS.lodging)), l));
      });
      (trip.days || []).forEach((day, i) => {
        const n = Number.isFinite(day.n) ? day.n : i + 1;
        let order = 0;
        (day.places || []).forEach((p) => {
          if (p.excludeFromRoute) {
            const row = Object.assign({ '여행ID': trip.id, 'Day': n }, pick(p, FIELDS.food));
            out['맛집'].push(withExtra(row, p));
          } else {
            order += 1;
            const row = Object.assign(
              { '여행ID': trip.id, 'Day': n, '순서': order },
              pick(Object.assign({}, p, { category: CATEGORY_LABELS[p.category] || CATEGORY_LABELS.attraction }), FIELDS.route)
            );
            out['일정'].push(withExtra(row, p));
          }
        });
      });
    });
    // 지도에서 고친 도시가 있을 때만 '지도' 탭을 보낸다 (없으면 시트에 탭을 만들지 않게)
    if (state.mapEdits) {
      const m = state.mapEdits;
      out[MAP_TAB] = (m.hidden || []).map((h) => withExtra(pick(Object.assign({}, h, { kind: '삭제', lat: '', lng: '' }), FIELDS.mapCity), h))
        .concat((m.added || []).map((a) => withExtra(pick(Object.assign({}, a, { kind: '추가' }), FIELDS.mapCity), a)));
    }
    return out;
  }

  // ---------- 시트 행 → 앱 ----------
  function read(row, fields, numeric) {
    const obj = {};
    const known = new Set();
    fields.forEach(([key, header]) => {
      known.add(header);
      obj[key] = numeric.includes(key) ? num(row[header]) : str(row[header]);
    });
    return { obj, known };
  }

  function extraOf(row, known) {
    const extra = {};
    Object.keys(row).forEach((k) => {
      if (known.has(k) || k === '여행ID' || k === 'Day' || k === '순서') return;
      if (row[k] === '' || row[k] === null || row[k] === undefined) return;
      extra[k] = row[k];
    });
    return Object.keys(extra).length ? extra : undefined;
  }

  // '지도' 탭 → { hidden, added }. 응답에 탭 자체가 없으면(지도 탭을 모르는 옛 스크립트) null
  function mapFromRows(data) {
    if (!data || !Array.isArray(data[MAP_TAB])) return null;
    const hidden = [];
    const added = [];
    data[MAP_TAB].forEach((row) => {
      const { obj, known } = read(row, FIELDS.mapCity, ['lat', 'lng']);
      if (!obj.name) return;
      const item = { name: obj.name, country: obj.country, cc: obj.cc.toLowerCase() };
      const isHidden = /삭제|숨김|hidden|delete/i.test(obj.kind);
      if (!isHidden) {
        item.lat = obj.lat;
        item.lng = obj.lng;
      }
      const extra = extraOf(row, known);
      if (extra) item.extra = extra;
      (isHidden ? hidden : added).push(item);
    });
    return { hidden, added };
  }

  function fromRows(data, prevState) {
    const tripsById = new Map();
    const order = [];

    function ensureTrip(id) {
      if (!tripsById.has(id)) {
        tripsById.set(id, {
          id, title: id, subtitle: '', startDate: '', endDate: '', image: '',
          defaultCenter: null, flights: [], lodgings: [], dayMap: new Map()
        });
        order.push(id);
      }
      return tripsById.get(id);
    }

    (data['여행'] || []).forEach((row, i) => {
      const { obj, known } = read(row, FIELDS.trip, ['centerLat', 'centerLng']);
      const id = obj.id || obj.title || 'trip-' + (i + 1);
      const t = ensureTrip(id);
      t.title = obj.title || id;
      t.subtitle = obj.subtitle;
      t.startDate = obj.startDate;
      t.endDate = obj.endDate;
      t.image = obj.image;
      if (Number.isFinite(obj.centerLat) && Number.isFinite(obj.centerLng)) t.defaultCenter = [obj.centerLat, obj.centerLng];
      const extra = extraOf(row, known);
      if (extra) t.extra = extra;
    });

    (data['항공편'] || []).forEach((row) => {
      const id = str(row['여행ID']);
      if (!id) return;
      const { obj, known } = read(row, FIELDS.flight, []);
      const extra = extraOf(row, known);
      if (extra) obj.extra = extra;
      ensureTrip(id).flights.push(obj);
    });

    (data['숙소'] || []).forEach((row) => {
      const id = str(row['여행ID']);
      if (!id) return;
      const { obj, known } = read(row, FIELDS.lodging, ['lat', 'lng']);
      const extra = extraOf(row, known);
      if (extra) obj.extra = extra;
      ensureTrip(id).lodgings.push(obj);
    });

    function dayOf(trip, n) {
      if (!trip.dayMap.has(n)) trip.dayMap.set(n, { route: [], food: [] });
      return trip.dayMap.get(n);
    }

    (data['일정'] || []).forEach((row, i) => {
      const id = str(row['여행ID']);
      if (!id) return;
      const { obj, known } = read(row, FIELDS.route, ['lat', 'lng']);
      if (!obj.name) return;
      obj.category = categoryKey(obj.category);
      const extra = extraOf(row, known);
      if (extra) obj.extra = extra;
      const n = Math.max(1, Math.round(num(row['Day']) || 1));
      const seq = num(row['순서']);
      dayOf(ensureTrip(id), n).route.push({ place: obj, seq: seq === null ? Infinity : seq, i });
    });

    (data['맛집'] || []).forEach((row) => {
      const id = str(row['여행ID']);
      if (!id) return;
      const { obj, known } = read(row, FIELDS.food, ['rating', 'lat', 'lng']);
      if (!obj.name) return;
      obj.category = 'food';
      obj.emoji = '🍽️';
      obj.excludeFromRoute = true;
      const extra = extraOf(row, known);
      if (extra) obj.extra = extra;
      const n = Math.max(1, Math.round(num(row['Day']) || 1));
      dayOf(ensureTrip(id), n).food.push(obj);
    });

    const prevTrips = new Map(((prevState && prevState.trips) || []).map((t) => [t.id, t]));

    return order.map((id) => {
      const t = tripsById.get(id);
      const nums = new Set(t.dayMap.keys());
      const span = tripDayCount(t);
      for (let n = 1; n <= span; n++) nums.add(n);
      if (nums.size === 0) nums.add(1);

      const days = Array.from(nums).sort((a, b) => a - b).map((n) => {
        const bucket = t.dayMap.get(n) || { route: [], food: [] };
        const route = bucket.route
          .sort((a, b) => (a.seq - b.seq) || (a.i - b.i))
          .map((r) => r.place);
        const places = route.concat(bucket.food).map((p, k) => {
          p.id = `${id}-d${n}-${k + 1}`;
          return p;
        });
        return { id: `${id}-day-${n}`, n, label: dayLabel(t, n), places };
      });

      let center = t.defaultCenter;
      if (!center) {
        const first = days.flatMap((d) => d.places).find(located);
        center = first ? [first.lat, first.lng] : [37.5665, 126.978];
      }

      const prev = prevTrips.get(id);
      const activeDayId = prev && days.some((d) => d.id === prev.activeDayId) ? prev.activeDayId : days[0].id;

      const trip = {
        id,
        title: t.title,
        subtitle: t.subtitle,
        startDate: t.startDate,
        endDate: t.endDate,
        image: t.image,
        defaultCenter: center,
        flights: t.flights,
        lodgings: t.lodgings,
        activeDayId,
        days
      };
      if (t.extra) trip.extra = t.extra;
      return trip;
    });
  }

  // ---------- 통신 (구글 Apps Script 웹 앱) ----------
  function isValidUrl(url) {
    return /^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/.test(url) ||
      /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?\/.*exec$/.test(url);
  }

  async function parseResponse(res) {
    const text = await res.text();
    try {
      return JSON.parse(text);
    } catch (err) {
      throw new Error('시트 스크립트가 JSON이 아닌 응답을 보냈습니다. 웹 앱 액세스 권한이 "모든 사용자"인지 확인해 주세요.');
    }
  }

  async function remoteRead(url) {
    const res = await fetch(url + (url.includes('?') ? '&' : '?') + 't=' + Date.now(), { redirect: 'follow' });
    const json = await parseResponse(res);
    if (!json.ok) throw new Error(json.error || '시트를 읽지 못했습니다.');
    return json;
  }

  async function remoteWrite(url, rows, baseHash, force) {
    const res = await fetch(url, {
      method: 'POST',
      redirect: 'follow',
      // text/plain 이어야 브라우저가 사전 요청(preflight) 없이 바로 보낸다
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({ action: 'write', data: rows, baseHash: baseHash || '', force: !!force })
    });
    return parseResponse(res);
  }

  // 좌표 없는 장소들의 위치를 시트 스크립트(구글 지도 지오코더)로 찾는다. 응답: { ok, results }
  async function remoteGeocode(url, items) {
    const res = await fetch(url, {
      method: 'POST',
      redirect: 'follow',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({ action: 'geocode', items })
    });
    return parseResponse(res);
  }

  return {
    TABS, MAP_TAB, HEADERS, FIELDS, CATEGORY_LABELS,
    located, decodePlusCode, coordsFromMapUrl, remoteGeocode, dayLabel, tripDayCount, categoryKey, foodSummary, splitFoodSummary,
    normalizeTrip, normalizeState, normalizeMapEdits, toRows, fromRows, mapFromRows,
    isValidUrl, remoteRead, remoteWrite
  };
});
