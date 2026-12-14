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
    else if (p.action === 'rebuild') { rebuild_(book_()); res = { ok: true }; }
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
function teamKey_(t) {   // 띄어쓰기·대소문자·앞의 '팀'·뒤의 '조/팀' 차이는 같은 조로 본다
  const b = String(t).replace(/\s+/g, '').toLowerCase();
  return b.replace(/^(팀|team)/, '').replace(/(조|팀)$/, '') || b;
}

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

function canon_(rows) {   // 조 이름 표기가 갈리면 가장 많이 쓴 표기로 통일
  const c = {}, out = {};
  rows.forEach(function (r) { const k = teamKey_(r[1]), n = String(r[1]); c[k] = c[k] || {}; c[k][n] = (c[k][n] || 0) + 1; });
  Object.keys(c).forEach(function (k) { out[k] = Object.keys(c[k]).sort(function (a, b) { return c[k][b] - c[k][a]; })[0]; });
  return out;
}

function teams_() {
  const ss = book_(), rows = latest_(ss), cn = canon_(rows), map = {};
  rows.forEach(function (r) {
    const t = cn[teamKey_(r[1])]; map[t] = map[t] || {};
    map[t][String(r[3])] = 1; map[t][String(r[4])] = 1;
  });
  const out = {};
  Object.keys(map).forEach(function (t) { out[t] = Object.keys(map[t]).sort(); });
  return out;
}

function rebuild_(ss) {
  const rows = latest_(ss), cn = canon_(rows), g = {}, sub = {}, T = {};
  const nk = function (s) { return String(s).replace(/\s/g, ''); };
  const ko = function (a, b) { return String(a).localeCompare(String(b), 'ko'); };
  rows.forEach(function (r) {
    const tk = teamKey_(r[1]), k = tk + '|' + nk(r[4]);
    g[k] = g[k] || { tk: tk, team: cn[tk], name: r[4], scores: [], why: [] };
    g[k].scores.push(Number(r[5])); g[k].why.push(r[5] + '점: ' + r[6]);
    sub[r[2]] = [cn[tk], r[2], r[3], r[0]];
    T[tk] = T[tk] || { name: cn[tk], givers: {}, members: [] };
    T[tk].givers[nk(r[3])] = r[3];
  });
  const head = ['조', '이름', '받은 평가 수', '받은 점수', '최고', '최저', '최종 평균', '단순 평균', '계산 방식', '이유 모음'];
  const body = Object.keys(g).map(function (k) {
    const o = g[k], s = o.scores.slice().sort(function (a, b) { return a - b; }), n = s.length;
    const sum = s.reduce(function (a, b) { return a + b; }, 0);
    const trim = n >= TRIM_MIN;
    const fin = trim ? (sum - s[0] - s[n - 1]) / (n - 2) : sum / n;
    const row = [o.team, o.name, n, "'" + o.scores.join(', '),   // 앞의 ' = 글자로 저장(시트가 '9, 10, 9'를 날짜로 바꾸는 것 방지)
      s[n - 1], s[0], Math.round(fin * 100) / 100, Math.round(sum / n * 100) / 100,
      trim ? '최고·최하 제외 평균' : '단순 평균(평가 ' + n + '개)', o.why.join('\n')];
    T[o.tk].members.push(row);
    return row;
  }).sort(function (a, b) { return ko(a[0], b[0]) || ko(a[1], b[1]); });
  write_(ss.getSheetByName('집계'), head, body);
  const sb = Object.keys(sub).map(function (k) { return sub[k]; }).sort(function (a, b) { return ko(a[0], b[0]) || ko(a[2], b[2]); });
  write_(ss.getSheetByName('제출현황'), ['조', '학번', '이름', '최종 제출시각'], sb);

  // 조별 보기: 조마다 한 덩어리 (낸 사람 / 아직 안 낸 사람 / 조원별 점수)
  const W = 8, pad = function (a) { while (a.length < W) a.push(''); return a; };
  const out = [], titles = [], heads = [];
  Object.keys(T).sort(function (a, b) { return ko(T[a].name, T[b].name); }).forEach(function (tk) {
    const t = T[tk], gv = Object.keys(t.givers);
    const mem = t.members.sort(function (a, b) { return ko(a[1], b[1]); });
    const missing = mem.filter(function (m) { return !t.givers[nk(m[1])]; }).map(function (m) { return m[1]; });
    titles.push(out.length + 1);
    out.push(pad(['■ ' + t.name, '제출 ' + gv.length + '명']));
    out.push(pad(['낸 사람', gv.map(function (k) { return t.givers[k]; }).sort(ko).join(', ')]));
    out.push(pad(['아직 안 낸 사람', missing.length ? missing.join(', ') : '없음']));
    heads.push(out.length + 1);
    out.push(['이름', '받은 평가 수', '받은 점수', '최고', '최저', '최종 평균', '계산 방식', '이유 모음']);
    mem.forEach(function (m) { out.push([m[1], m[2], m[3], m[4], m[5], m[6], m[8], m[9]]); });
    out.push(pad([]));
  });
  let tv = ss.getSheetByName('조별 보기');
  if (!tv) tv = ss.insertSheet('조별 보기', 0);
  tv.clear();
  if (out.length) {
    tv.getRange(1, 1, out.length, W).setValues(out);
    try {
      tv.getRangeList(titles.map(function (r) { return 'A' + r + ':H' + r; })).setFontWeight('bold').setFontSize(13).setBackground('#111111').setFontColor('#ffffff');
      tv.getRangeList(heads.map(function (r) { return 'A' + r + ':H' + r; })).setFontWeight('bold').setBackground('#eeeeee');
      tv.getRange(1, 1, out.length, W).setVerticalAlignment('top');
      tv.getRange(1, 8, out.length, 1).setWrap(true);
      tv.setColumnWidth(1, 150); tv.setColumnWidth(2, 110); tv.setColumnWidth(3, 130); tv.setColumnWidth(7, 150); tv.setColumnWidth(8, 520);
    } catch (e) {}
  }
}

function write_(sh, head, body) {
  sh.clearContents();
  sh.getRange(1, 1, 1, head.length).setValues([head]).setFontWeight('bold');
  if (body.length) sh.getRange(2, 1, body.length, head.length).setValues(body);
  sh.setFrozenRows(1);
}
