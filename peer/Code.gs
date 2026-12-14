/**
 * 게임기획의이해 상호평가 — 백엔드 (Google Apps Script 웹앱)
 * 학생 제출 → 내 구글 드라이브의 스프레드시트 「게임기획의이해_상호평가_2026-2」에 쌓임
 *   · 응답      : 제출 원본 (한 줄 = 한 명에 대한 평가)
 *   · 집계      : 조원별 받은 점수 · 최고/최저 제외 평균 · 이유 모음
 *   · 제출현황  : 누가 냈는지
 * 배포: 웹 앱 / 실행 주체 = 나 / 액세스 = 모든 사용자
 * 통신: 읽기·쓰기 모두 GET + JSONP (교차도메인 CORS·POST 리다이렉트 회피)
 */
const SHEET_TITLE = '게임기획의이해_상호평가_2026-2';
const KEY = 'gp26';            // 링크 ?k= 값과 같아야 제출됨
const TRIM_MIN = 3;            // 받은 점수가 이 개수 이상일 때만 최고·최하 제외

function doGet(e) {
  const p = (e && e.parameter) || {};
  const cb = /^[A-Za-z_$][\w$]{0,60}$/.test(p.callback || '') ? p.callback : '';
  let res;
  try {
    if (p.action === 'ping') res = { ok: true };
    else if (p.k !== KEY) res = { ok: false, error: '링크가 올바르지 않습니다. 교수님이 준 주소로 다시 들어와 주세요.' };
    else if (p.action === 'teams') res = { ok: true, teams: teams_() };
    else if (p.action === 'submit') res = submit_(JSON.parse(p.payload));
    else res = { ok: false, error: 'unknown action' };
  } catch (err) {
    res = { ok: false, error: String(err && err.message || err) };
  }
  const body = JSON.stringify(res);
  return cb
    ? ContentService.createTextOutput(cb + '(' + body + ')').setMimeType(ContentService.MimeType.JAVASCRIPT)
    : ContentService.createTextOutput(body).setMimeType(ContentService.MimeType.JSON);
}

/** 편집기에서 한 번 실행 → 권한 승인 + 시트 생성 + 주소 확인 */
function setup() {
  const ss = book_();
  Logger.log(ss.getUrl());
  return ss.getUrl();
}

function book_() {
  const props = PropertiesService.getScriptProperties();
  const id = props.getProperty('SHEET_ID');
  if (id) { try { return SpreadsheetApp.openById(id); } catch (e) {} }
  const ss = SpreadsheetApp.create(SHEET_TITLE);
  const s = ss.getSheets()[0];
  s.setName('응답');
  s.appendRow(['제출시각', '조', '평가자 학번', '평가자 이름', '평가받는 조원', '점수', '이유', '제출ID']);
  s.setFrozenRows(1);
  ss.insertSheet('집계');
  ss.insertSheet('제출현황');
  props.setProperty('SHEET_ID', ss.getId());
  return ss;
}

function clean_(v, max) {
  let s = String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, max);
  if (/^[=+\-@]/.test(s)) s = "'" + s;   // 수식 주입 방지
  return s;
}
function teamKey_(t) { return String(t).replace(/\s+/g, '').replace(/조$/, ''); }

function submit_(d) {
  const team = clean_(d.team, 30), sid = clean_(d.sid, 12), name = clean_(d.name, 20);
  if (!team || !name || !/^\d{6,10}$/.test(sid)) throw new Error('조 이름·학번·이름을 확인해 주세요.');
  if (!Array.isArray(d.rows) || !d.rows.length || d.rows.length > 12) throw new Error('평가할 조원을 입력해 주세요.');
  const seen = {};
  const rows = d.rows.map(function (r) {
    const m = clean_(r.name, 20), sc = Number(r.score), why = clean_(r.reason, 300);
    if (!m) throw new Error('조원 이름이 비어 있습니다.');
    if (m.replace(/\s/g, '') === name.replace(/\s/g, '')) throw new Error('자기 자신은 평가하지 않습니다.');
    if (seen[m]) throw new Error('같은 조원이 두 번 들어갔습니다: ' + m);
    seen[m] = 1;
    if (!(sc >= 0 && sc <= 10 && Math.floor(sc) === sc)) throw new Error(m + ' 점수를 0~10으로 골라 주세요.');
    if (why.length < 5) throw new Error(m + ' 이유를 조금 더 적어 주세요.');
    return [m, sc, why];
  });
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const ss = book_(), s = ss.getSheetByName('응답');
    const now = new Date();
    // 긴 제출은 여러 조각으로 나뉘어 온다 → 같은 제출ID로 묶는다
    const subId = (typeof d.subId === 'string' && d.subId.indexOf(sid + '-') === 0 && /^\d{6,10}-\d{10,16}$/.test(d.subId)) ? d.subId : sid + '-' + now.getTime();
    const out = rows.map(function (r) { return [now, team, sid, name, r[0], r[1], r[2], subId]; });
    s.getRange(s.getLastRow() + 1, 1, out.length, 8).setValues(out);
    rebuild_(ss);
  } finally { lock.releaseLock(); }
  return { ok: true, count: rows.length };
}

/** 학번별 최신 제출만 남긴 응답 */
function latest_(ss) {
  const v = ss.getSheetByName('응답').getDataRange().getValues().slice(1);
  const last = {};
  v.forEach(function (r) { const t = new Date(r[0]).getTime(); if (!last[r[2]] || t >= last[r[2]].t) last[r[2]] = { t: t, id: r[7] }; });
  const keep = {};   // 같은 제출 안에서 같은 조원이 두 번 들어오면(재전송) 마지막 것만
  const key = function (r) { return r[7] + '|' + String(r[4]).replace(/\s/g, ''); };
  v.forEach(function (r, i) { if (last[r[2]] && last[r[2]].id === r[7]) keep[key(r)] = i; });
  return v.filter(function (r, i) { return keep[key(r)] === i; });
}

function teams_() {
  const ss = book_(), map = {};
  latest_(ss).forEach(function (r) {
    const t = String(r[1]); map[t] = map[t] || {};
    map[t][String(r[3])] = 1; map[t][String(r[4])] = 1;
  });
  const out = {};
  Object.keys(map).forEach(function (t) { out[t] = Object.keys(map[t]).sort(); });
  return out;
}

function rebuild_(ss) {
  const rows = latest_(ss), g = {}, sub = {};
  rows.forEach(function (r) {
    const tk = teamKey_(r[1]), k = tk + '|' + String(r[4]).replace(/\s/g, '');
    g[k] = g[k] || { team: r[1], name: r[4], scores: [], why: [] };
    g[k].scores.push(Number(r[5])); g[k].why.push(r[5] + '점: ' + r[6]);
    sub[r[2]] = [r[1], r[2], r[3], r[0]];
  });
  const head = ['조', '이름', '받은 평가 수', '받은 점수', '최고', '최저', '최종 평균', '단순 평균', '계산 방식', '이유 모음'];
  const body = Object.keys(g).map(function (k) {
    const o = g[k], s = o.scores.slice().sort(function (a, b) { return a - b; }), n = s.length;
    const sum = s.reduce(function (a, b) { return a + b; }, 0);
    const trim = n >= TRIM_MIN;
    const fin = trim ? (sum - s[0] - s[n - 1]) / (n - 2) : sum / n;
    return [o.team, o.name, n, o.scores.join(', '), s[n - 1], s[0], Math.round(fin * 100) / 100, Math.round(sum / n * 100) / 100,
      trim ? '최고·최하 제외 평균' : '단순 평균(평가 ' + n + '개)', o.why.join('\n')];
  }).sort(function (a, b) { return String(a[0]).localeCompare(String(b[0]), 'ko') || String(a[1]).localeCompare(String(b[1]), 'ko'); });
  write_(ss.getSheetByName('집계'), head, body);
  const sb = Object.keys(sub).map(function (k) { return sub[k]; })
    .sort(function (a, b) { return String(a[0]).localeCompare(String(b[0]), 'ko') || String(a[2]).localeCompare(String(b[2]), 'ko'); });
  write_(ss.getSheetByName('제출현황'), ['조', '학번', '이름', '최종 제출시각'], sb);
}

function write_(sh, head, body) {
  sh.clearContents();
  sh.getRange(1, 1, 1, head.length).setValues([head]).setFontWeight('bold');
  if (body.length) sh.getRange(2, 1, body.length, head.length).setValues(body);
  sh.setFrozenRows(1);
}
