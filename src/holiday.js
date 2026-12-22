// シフト申請の申請(シフト表)。2026-11-18・ユーザー依頼(未実行.txt #230)。
// 不動産部・ゆめすみかのメンバーが、月ごとの決まった休み日数の範囲で、休みの日(公休)だけを自分で決めて申請する。
// - 承認は無い。見えるのはポータル管理者だけ(メンバー同士は見えない。本人は自分の分だけ)
// - キー=MS365(Entra ID)の従業員ID(employeeId)。jinjerの社員番号と同じ値(ユーザーが確認済み)
// - 対象者は、管理者が管理画面のボタンでMS365グループから取り込む(サーバーはGraphを呼ばない)。t-koi は対象外
// - 締め切りは月ごとに設定できる(空=締め切りなし)。過ぎると本人は変更できない(管理者の確認は引き続き可能)
// - 日付はISO 8601。月は暦の月(1日〜末日)。2027年1月分から
'use strict';

const START_MONTH = '2027-01';                 // この月より前は扱わない(ユーザー指示)
// Aグループ(シフト申請を本人が入力する側)だけから外す人。吉村一建設側(Bグループ)になった人(ユーザー指示 2026-12-22)。
// ゆめすみかのMS365グループにまだ入っていても、Aには入らない(Bの名簿には、吉村一建設のグループに入っていれば入る)
const A_EXCLUDE_EMAILS = new Set(['kotani@yoshimuraichi.com']);
const EXCLUDE_EMAILS = new Set(['t-koi@yoshimuraichi.com']); // 対象外(ユーザー指示 2026-12-22。kotani@ は同日に通常の扱いへ戻した)
const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_TARGETS = 500;

function daysInMonth(month) {
  const [y, m] = month.split('-').map(Number);
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

function isRealDate(s) {
  if (!DATE_RE.test(s)) return false;
  const [y, m, d] = s.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

function weekdayOf(date) {
  const [y, m, d] = date.split('-').map(Number);
  return '日月火水木金土'[new Date(Date.UTC(y, m - 1, d)).getUTCDay()];
}

/** 本人がその月を変更できるか。変更できないときは理由(画面に出す文)を返す。純粋な関数 */
function lockReasonOf(quota, month, today) {
  if (month < today.slice(0, 7)) return 'すでに終わった月です(閲覧のみ)';
  if (!quota) return 'この月の休み日数がまだ登録されていません';
  if (quota.deadline && today > quota.deadline) return `締め切り(${quota.deadline})を過ぎています`;
  return '';
}

// 本人(メンバー)の画面で見られる・申請できる最初の月(2026-12-22・ユーザー指示: 2027年4月から)。管理者の設定・CSVは START_MONTH(2027-01)から
// テストでは環境変数 HOLIDAY_MEMBER_START で変える(本番は設定しない=既定のまま)
const MEMBER_START_MONTH = /^\d{4}-\d{2}$/.test(process.env.HOLIDAY_MEMBER_START || '') ? process.env.HOLIDAY_MEMBER_START : '2027-04';

/** 本人が見られる月の範囲: 今月の前後2か月(2026-12-22・ユーザー指示)。MEMBER_START_MONTH より前は含めない。純粋な関数 */
function viewMonthsOf(today) {
  const [y, m] = today.slice(0, 7).split('-').map(Number);
  const out = [];
  for (let i = -2; i <= 2; i++) {
    const d = new Date(Date.UTC(y, m - 1 + i, 1));
    const mm = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
    if (mm >= MEMBER_START_MONTH && mm >= START_MONTH) out.push(mm);
  }
  return out;
}

/** 申請された日付の配列を検証して整える。エラーなら文言を返す */
function normalizeDates(dates, month, maxDays) {
  if (!Array.isArray(dates)) return { error: 'dates は配列で指定してください' };
  const set = new Set();
  for (const d of dates) {
    if (typeof d !== 'string' || !isRealDate(d) || d.slice(0, 7) !== month) return { error: `日付が不正です: ${String(d).slice(0, 12)}` };
    set.add(d);
  }
  if (set.size > maxDays) return { error: `休み日数(${maxDays}日)を超えています(${set.size}日)` };
  return { dates: [...set].sort() };
}

/** CSVの1セル(カンマ・引用符・改行を含むときは囲む) */
function csvCell(v) {
  const s = String(v == null ? '' : v);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** jinjer登録用CSVを作る(Portal/manual/template/CSV登録用テンプレート.csv と同じ並び)。
    1行目: 「YYYY年,M月,1,2,…,末日」、2行目: 「氏名,従業員ID,曜日…」、以降は1人1行(休みの日は「所」、それ以外は空欄)。純粋な関数 */
function buildCsv(month, members) {
  const n = daysInMonth(month);
  const [y, m] = month.split('-').map(Number);
  const days = Array.from({ length: n }, (_, i) => i + 1);
  const dateOf = d => `${month}-${String(d).padStart(2, '0')}`;
  const lines = [
    [`${y}年`, `${m}月`, ...days],
    ['氏名', '従業員ID', ...days.map(d => weekdayOf(dateOf(d)))],
    ...members.map(p => {
      const set = new Set(p.dates);
      return [p.name, p.employee_id, ...days.map(d => (set.has(dateOf(d)) ? '所' : ''))];
    })
  ];
  return lines.map(r => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
}

/** 文字列をShift_JIS(CP932)のバイト列にする。Node標準にはデコーダしか無いので、全2バイト符号を復号して逆引き表を作る(初回のみ)。
    変換できない文字は「?」にして unmappable に集める。jinjerのCSV(Shift_JIS)用。純粋な関数 */
let sjisMap = null;
function sjisTable() {
  if (sjisMap) return sjisMap;
  const dec = new TextDecoder('shift_jis');
  const map = new Map();
  const put = (ch, bytes) => { if (ch && ch.length === 1 && ch !== '\uFFFD' && !map.has(ch)) map.set(ch, bytes); };
  for (let b = 0x20; b <= 0x7e; b++) put(String.fromCharCode(b), [b]);
  for (let b = 0xa1; b <= 0xdf; b++) put(dec.decode(Uint8Array.of(b)), [b]);
  for (let hi = 0x81; hi <= 0xfc; hi++) {
    if ((hi > 0x9f && hi < 0xe0) || hi === 0xed || hi === 0xee) continue; // ED・EEはFA〜FCと重複する「NEC選定IBM拡張」。標準のCP932に合わせてFA〜FC側を使う
    for (let lo = 0x40; lo <= 0xfc; lo++) { if (lo === 0x7f) continue; put(dec.decode(Uint8Array.of(hi, lo)), [hi, lo]); }
  }
  sjisMap = map;
  return map;
}
function encodeSjis(str) {
  const map = sjisTable();
  const out = [];
  const bad = new Set();
  for (const ch of String(str)) {
    if (ch === '\r' || ch === '\n') { out.push(ch.charCodeAt(0)); continue; }
    const b = map.get(ch);
    if (b) out.push(...b); else { out.push(0x3f); bad.add(ch); }
  }
  return { bytes: Buffer.from(out), unmappable: [...bad] };
}

/** その月の日曜日(YYYY-MM-DD)の一覧。純粋な関数 */
function sundaysOf(month) {
  const n = daysInMonth(month);
  const out = [];
  for (let d = 1; d <= n; d++) {
    const date = `${month}-${String(d).padStart(2, '0')}`;
    if (weekdayOf(date) === '日') out.push(date);
  }
  return out;
}

/** Bグループの人の「所」の日。日曜日(自分の班の出勤番の日を除く)+出勤番の土曜日(自分の班の日を除く)+管理者が選んだ日(祝日等)+自分の班の振替休日。純粋な関数
    workDates=その人の班が出勤する日(Set。班未設定なら空=日曜・出勤番の土曜はすべて所)
    offDates=その人の班の振替休日(Set。年間カレンダーの shift_holiday。2026-12-22・ユーザー指示で「所」に含める。班未設定なら空)
    dutySaturdays=年間カレンダーで、どれかの班が出勤番になっている土曜日(Set)。その班だけが出勤し、ほかの班は「所」(2026-12-22・ユーザー指示)。
                  出勤番の登録が無い土曜日は「所」にしない(今までどおり) */
function bDatesOf(month, workDates, bDays, offDates = new Set(), dutySaturdays = new Set()) {
  const set = new Set(sundaysOf(month).filter(d => !workDates.has(d)));
  dutySaturdays.forEach(d => { if (d.startsWith(month + '-') && !workDates.has(d)) set.add(d); });
  bDays.forEach(d => { if (d.startsWith(month + '-')) set.add(d); });
  offDates.forEach(d => { if (d.startsWith(month + '-')) set.add(d); });
  return [...set].sort();
}

const EXPORT_KINDS = { yumesumika: 'ゆめすみか', yoshimura: '吉村一建設', laim: '来夢エンジニア' };
const B_COMPANIES = new Set(['yoshimura', 'laim']);

function register(app, db, { me, requireAdmin, jstNow, httpError }) {
  // 対象外にした人が、前に取り込んだ名簿に残っていれば外す(再取り込みを待たずに一覧・CSVから消す。何度走らせても同じ結果)
  for (const em of EXCLUDE_EMAILS) {
    db.prepare('DELETE FROM holiday_targets WHERE lower(email) = ?').run(em);
    db.prepare('DELETE FROM holiday_b_members WHERE lower(email) = ?').run(em);
  }
  for (const em of A_EXCLUDE_EMAILS) db.prepare('DELETE FROM holiday_targets WHERE lower(email) = ?').run(em);
  const nowIso = () => new Date().toISOString();
  const emailOf = req => String(me(req).email || '').trim().toLowerCase();
  const targetByEmail = email => (email ? db.prepare('SELECT employee_id, email, name, dept FROM holiday_targets WHERE email = ?').get(email) : undefined);
  const quotaOf = month => db.prepare('SELECT month, days, deadline FROM holiday_quota WHERE month = ?').get(month);
  const datesOf = (employeeId, month) => db.prepare('SELECT date FROM holiday_requests WHERE employee_id = ? AND date >= ? AND date <= ? ORDER BY date')
    .all(employeeId, `${month}-01`, `${month}-31`).map(r => r.date);

  function inTransaction(fn) {
    db.exec('BEGIN');
    try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; }
  }

  // ---- メンバー用(自分の分だけ) ----
  app.get('/api/holiday/me', (req, res) => {
    me(req);
    res.set('Cache-Control', 'no-store');
    const today = jstNow().date;
    const t = targetByEmail(emailOf(req));
    if (!t) return res.json({ target: false });
    // 見られる月=今月の前後2か月(前の月は閲覧のみ・今月以降は締め切りまで変更できる)。休み日数が未登録の月も一覧に出す(days=null)
    const months = viewMonthsOf(today).map(mm => { const q = quotaOf(mm); return { month: mm, days: q ? q.days : null, deadline: q ? q.deadline : '' }; });
    let month = String(req.query.month || '');
    if (month && !MONTH_RE.test(month)) return res.status(400).json({ error: '月の形式が不正です' });
    if (month && !months.some(x => x.month === month)) return res.status(400).json({ error: '見られるのは、今月の前後2か月です' });
    if (!month) { // 既定の月: 今月以降で休み日数が登録済みの最初の月。なければ今月(範囲内の最初の月)
      const cur = months.filter(x => x.month >= today.slice(0, 7));
      month = ((cur.find(x => x.days != null) || cur[0] || months[months.length - 1]) || {}).month || '';
    }
    if (!month) return res.json({ target: true, name: t.name, month: '', months, today });
    const quota = quotaOf(month);
    const lock = lockReasonOf(quota, month, today);
    res.json({
      target: true, name: t.name, month, months, today,
      days: quota ? quota.days : null, deadline: quota ? quota.deadline : '',
      locked: !!lock, lockReason: lock, dates: datesOf(t.employee_id, month)
    });
  });

  app.put('/api/holiday/me', (req, res) => {
    me(req);
    const t = targetByEmail(emailOf(req));
    if (!t) throw httpError(403, 'シフト申請の申請の対象ではありません');
    const month = String((req.body && req.body.month) || '');
    if (!MONTH_RE.test(month) || month < START_MONTH) return res.status(400).json({ error: '月が不正です' });
    const quota = quotaOf(month);
    const lock = lockReasonOf(quota, month, jstNow().date);
    if (lock) throw httpError(409, `変更できません: ${lock}`);
    const r = normalizeDates(req.body && req.body.dates, month, quota.days);
    if (r.error) return res.status(400).json({ error: r.error });
    inTransaction(() => {
      db.prepare('DELETE FROM holiday_requests WHERE employee_id = ? AND date >= ? AND date <= ?').run(t.employee_id, `${month}-01`, `${month}-31`);
      const ins = db.prepare('INSERT INTO holiday_requests (employee_id, date, updated_at) VALUES (?, ?, ?)');
      const at = nowIso();
      r.dates.forEach(d => ins.run(t.employee_id, d, at));
    });
    res.json({ ok: true, dates: r.dates });
  });

  // ---- 管理者用 ----
  app.get('/api/admin/holiday/quota', (req, res) => {
    if (!requireAdmin(req, res)) return;
    res.set('Cache-Control', 'no-store');
    // calendarLastMonth: 年間カレンダー(work_calendar)に登録されている一番後ろの月。画面はその年の12月まで月を出す
    const last = db.prepare('SELECT MAX(date) AS d FROM work_calendar').get();
    res.json({ startMonth: START_MONTH, calendarLastMonth: last && last.d ? String(last.d).slice(0, 7) : '',
      rows: db.prepare('SELECT month, days, deadline FROM holiday_quota ORDER BY month').all() });
  });

  app.put('/api/admin/holiday/quota', (req, res) => {
    if (!requireAdmin(req, res)) return;
    const month = String((req.body && req.body.month) || '');
    if (!MONTH_RE.test(month) || month < START_MONTH) return res.status(400).json({ error: `月は ${START_MONTH} 以降の YYYY-MM で指定してください` });
    const rawDays = req.body && req.body.days; // null・空文字・真偽値・配列は Number() で 0/1 になってしまうため、型と形式を先に確認する(レビュー指摘)
    const days = (typeof rawDays === 'number' || (typeof rawDays === 'string' && /^[0-9]+$/.test(rawDays))) ? Number(rawDays) : NaN;
    if (!Number.isInteger(days) || days < 0 || days > daysInMonth(month)) return res.status(400).json({ error: `休み日数は0〜${daysInMonth(month)}の整数で指定してください` });
    const deadline = String((req.body && req.body.deadline) || '').trim();
    if (deadline && !isRealDate(deadline)) return res.status(400).json({ error: '締め切りは YYYY-MM-DD で指定してください(空=締め切りなし)' });
    db.prepare(
      `INSERT INTO holiday_quota (month, days, deadline) VALUES (?, ?, ?)
       ON CONFLICT(month) DO UPDATE SET days = excluded.days, deadline = excluded.deadline`
    ).run(month, days, deadline);
    res.json({ ok: true });
  });

  app.get('/api/admin/holiday/overview', (req, res) => {
    if (!requireAdmin(req, res)) return;
    res.set('Cache-Control', 'no-store');
    const month = String(req.query.month || '');
    if (!MONTH_RE.test(month)) return res.status(400).json({ error: '月の形式が不正です' });
    const quota = quotaOf(month);
    const targets = db.prepare('SELECT employee_id, email, name, dept FROM holiday_targets ORDER BY dept, name').all();
    const byEmp = new Map(targets.map(t => [t.employee_id, []]));
    db.prepare('SELECT employee_id, date FROM holiday_requests WHERE date >= ? AND date <= ? ORDER BY date').all(`${month}-01`, `${month}-31`)
      .forEach(r => { if (byEmp.has(r.employee_id)) byEmp.get(r.employee_id).push(r.date); });
    res.json({
      month, days: quota ? quota.days : null, deadline: quota ? quota.deadline : '', today: jstNow().date,
      members: targets.map(t => ({ ...t, dates: byEmp.get(t.employee_id) }))
    });
  });

  /** Bグループの人の「所」の日を作る(班の出勤番の日を除いた日曜日・出勤番の土曜日+管理者が選んだ祝日等+班の振替休日)。
      班=当番表(shift_teams)の日曜定休グループ。出勤番・振替休日=年間カレンダー(work_calendar)の shift_work・shift_holiday */
  function bMembersWithDates(month, company) {
    const members = db.prepare('SELECT employee_id, email, name, company FROM holiday_b_members WHERE company = ? ORDER BY name').all(company);
    const bDays = db.prepare('SELECT date FROM holiday_b_days WHERE date >= ? AND date <= ?').all(`${month}-01`, `${month}-31`).map(r => r.date);
    const team = db.prepare("SELECT team FROM shift_teams WHERE email = ? AND calendar_group = 'sunday_off'");
    const teamDates = db.prepare("SELECT date FROM work_calendar WHERE calendar_group = 'sunday_off' AND type = ? AND team = ? AND date >= ? AND date <= ?");
    const byTeam = new Map(); // 班 → { work, off }
    // どれかの班が出勤番の土曜日(その班以外は「所」)。曜日は日付から計算する(日本の暦の日付なので UTC で曜日を見てよい)
    const dutySaturdays = new Set(db.prepare("SELECT DISTINCT date FROM work_calendar WHERE calendar_group = 'sunday_off' AND type = 'shift_work' AND team != '' AND date >= ? AND date <= ?")
      .all(`${month}-01`, `${month}-31`).map(r => r.date).filter(d => new Date(d + 'T00:00:00Z').getUTCDay() === 6));
    return members.map(m => {
      const t = (team.get(m.email) || {}).team || '';
      if (t && !byTeam.has(t)) {
        const of = type => new Set(teamDates.all(type, t, `${month}-01`, `${month}-31`).map(r => r.date));
        byTeam.set(t, { work: of('shift_work'), off: of('shift_holiday') });
      }
      const td = t ? byTeam.get(t) : { work: new Set(), off: new Set() };
      return { ...m, team: t, dates: bDatesOf(month, td.work, bDays, td.off, dutySaturdays) };
    });
  }

  function targetsWithDates(month, filter) {
    const targets = db.prepare('SELECT employee_id, name, dept FROM holiday_targets ORDER BY dept, name').all().filter(filter);
    const byEmp = new Map(targets.map(t => [t.employee_id, []]));
    db.prepare('SELECT employee_id, date FROM holiday_requests WHERE date >= ? AND date <= ? ORDER BY date').all(`${month}-01`, `${month}-31`)
      .forEach(r => { if (byEmp.has(r.employee_id)) byEmp.get(r.employee_id).push(r.date); });
    return targets.map(t => ({ ...t, dates: byEmp.get(t.employee_id) }));
  }

  /** AとBの両方に入っている人(テスト用)は、CSVでは1行にまとめ、「所」の日を足し合わせる(同じ従業員IDの行を2つ作らない) */
  function mergeById(list) {
    const by = new Map();
    for (const m of list) {
      const cur = by.get(m.employee_id);
      if (cur) cur.dates = [...new Set([...cur.dates, ...m.dates])].sort();
      else by.set(m.employee_id, { ...m, dates: [...m.dates] });
    }
    return [...by.values()];
  }

  /** jinjer登録用CSV。kind 省略=シフト申請の対象者(Aグループ)全員(従来どおり)。
      kind=yumesumika: ゆめすみか(A)/ yoshimura: 不動産部ほか(A)+吉村一建設のB / laim: 来夢エンジニア(B) */
  app.get('/api/admin/holiday/export', (req, res) => {
    if (!requireAdmin(req, res)) return;
    const month = String(req.query.month || '');
    if (!MONTH_RE.test(month)) return res.status(400).json({ error: '月の形式が不正です' });
    const kind = String(req.query.kind || '');
    if (kind && !EXPORT_KINDS[kind]) return res.status(400).json({ error: 'kind が不正です' });
    let members;
    if (!kind) members = targetsWithDates(month, () => true);
    else if (kind === 'yumesumika') members = targetsWithDates(month, t => t.dept === 'ゆめすみか');
    else if (kind === 'yoshimura') members = mergeById([...targetsWithDates(month, t => t.dept !== 'ゆめすみか'), ...bMembersWithDates(month, 'yoshimura')]);
    else members = bMembersWithDates(month, 'laim');
    const csv = buildCsv(month, members);
    const enc = encodeSjis(csv);
    // csv=UTF-8の文字列(確認用)、csvSjis=jinjerへ取り込むShift_JISのバイト列(base64)、unmappable=Shift_JISにできず「?」にした文字
    res.json({ filename: `シフト申請_${month}${kind ? '_' + EXPORT_KINDS[kind] : ''}.csv`, csv, csvSjis: enc.bytes.toString('base64'), unmappable: enc.unmappable, count: members.length });
  });

  // ---- Bグループ(不動産部・ゆめすみか以外。本人は入力せず、日曜日・出勤番の土曜日(どちらも自分の班の出勤番を除く)・管理者が選んだ日・班の振替休日が「所」) ----
  app.get('/api/admin/holiday/b', (req, res) => {
    if (!requireAdmin(req, res)) return;
    res.set('Cache-Control', 'no-store');
    const month = String(req.query.month || '');
    if (!MONTH_RE.test(month)) return res.status(400).json({ error: '月の形式が不正です' });
    const members = [...bMembersWithDates(month, 'yoshimura'), ...bMembersWithDates(month, 'laim')]
      .map(m => ({ name: m.name, company: m.company, team: m.team, count: m.dates.length }));
    const days = db.prepare('SELECT date FROM holiday_b_days WHERE date >= ? AND date <= ? ORDER BY date').all(`${month}-01`, `${month}-31`).map(r => r.date);
    // 年間カレンダー(日曜定休側=Bグループ)の祝日など(holiday)・お盆・年末年始(holiday_1)。管理画面が日付の下に名前を出し、
    // まだ保存していない月は最初から選択済みにする(登録は管理者が「保存」を押したとき。2026-12-22・ユーザー指示)
    const calendarDays = db.prepare("SELECT date, type, label FROM work_calendar WHERE calendar_group = 'sunday_off' AND type IN ('holiday', 'holiday_1') AND team = '' AND date >= ? AND date <= ? ORDER BY date, id")
      .all(`${month}-01`, `${month}-31`).map(r => ({ date: r.date, type: r.type, label: r.label || '' }));
    // 各班の出勤番(shift_work)・振替休日(shift_holiday)の日。管理画面が班ごとに色分けして出す(2026-12-22・ユーザー指示)
    const teamDays = db.prepare("SELECT date, type, team FROM work_calendar WHERE calendar_group = 'sunday_off' AND type IN ('shift_work', 'shift_holiday') AND team != '' AND date >= ? AND date <= ? ORDER BY date, team")
      .all(`${month}-01`, `${month}-31`).map(r => ({ date: r.date, type: r.type, team: r.team }));
    res.json({ month, days, calendarDays, teamDays, members, noTeam: members.filter(m => !m.team).length });
  });

  /** 「所」を入れる日(祝日等)を、その月の分だけ丸ごと入れ替える */
  app.put('/api/admin/holiday/b-days', (req, res) => {
    if (!requireAdmin(req, res)) return;
    const month = String((req.body && req.body.month) || '');
    if (!MONTH_RE.test(month) || month < START_MONTH) return res.status(400).json({ error: `月は ${START_MONTH} 以降の YYYY-MM で指定してください` });
    const dates = req.body && req.body.dates;
    if (!Array.isArray(dates) || dates.length > 31) return res.status(400).json({ error: 'dates が不正です' });
    const uniq = [...new Set(dates.map(String))];
    if (uniq.some(d => !isRealDate(d) || !d.startsWith(month + '-'))) return res.status(400).json({ error: '日付がその月の日付ではありません' });
    inTransaction(() => {
      db.prepare('DELETE FROM holiday_b_days WHERE date >= ? AND date <= ?').run(`${month}-01`, `${month}-31`);
      const ins = db.prepare('INSERT INTO holiday_b_days (date) VALUES (?)');
      uniq.forEach(d => ins.run(d));
    });
    res.json({ ok: true, count: uniq.length });
  });

  /** Bグループの名簿の入れ替え(管理画面がMS365グループから集めた {employee_id, email, name, company})。
      シフト申請の対象者(Aグループ)と重なる人は、Aを優先してBから外す */
  app.put('/api/admin/holiday/b-members', (req, res) => {
    if (!requireAdmin(req, res)) return;
    const list = req.body && req.body.members;
    if (!Array.isArray(list) || !list.length) return res.status(400).json({ error: 'members が空です' });
    if (list.length > MAX_TARGETS) return res.status(400).json({ error: `人数が多すぎます(${MAX_TARGETS}人まで)` });
    const aMails = new Set(db.prepare('SELECT email FROM holiday_targets').all().map(r => r.email));
    const rows = [], ids = new Set(), mails = new Set();
    let excluded = 0, overlap = 0;
    for (const m of list) {
      const email = String((m && m.email) || '').trim().toLowerCase();
      const id = String((m && m.employee_id) || '').trim();
      const company = String((m && m.company) || '');
      if (!email || !email.includes('@')) return res.status(400).json({ error: 'メールアドレスが空の人がいます' });
      if (!B_COMPANIES.has(company)) return res.status(400).json({ error: `company が不正です(${email})` });
      if (EXCLUDE_EMAILS.has(email)) { excluded++; continue; }
      if (aMails.has(email) && !(m && m.both === true)) { overlap++; continue; } // both=テスト用の人は、AとBの両方に入れる(画面のテスト用定数からだけ送られる)
      if (!id || id.length > 32) return res.status(400).json({ error: `従業員IDが空・不正な人がいます(${email})` });
      if (ids.has(id)) return res.status(400).json({ error: `従業員IDが重複しています(${id})` });
      if (mails.has(email)) return res.status(400).json({ error: `メールアドレスが重複しています(${email})` });
      ids.add(id); mails.add(email);
      rows.push({ id, email, name: String((m && m.name) || '').trim().slice(0, 60), company });
    }
    if (!rows.length) return res.status(400).json({ error: '対象者がいません' });
    inTransaction(() => {
      db.prepare('DELETE FROM holiday_b_members').run();
      const ins = db.prepare('INSERT INTO holiday_b_members (employee_id, email, name, company, synced_at) VALUES (?, ?, ?, ?, ?)');
      const at = nowIso();
      rows.forEach(r => ins.run(r.id, r.email, r.name, r.company, at));
    });
    res.json({ ok: true, count: rows.length, excluded, overlap });
  });

  /** 対象者の入れ替え。管理画面がMS365グループから集めた一覧({employee_id, email, name, dept})を受け取る。
      従業員IDの重複・空、メールの重複は丸ごと断る(キーが壊れるため)。除外メール(kotani)は黙って外す */
  app.put('/api/admin/holiday/targets', (req, res) => {
    if (!requireAdmin(req, res)) return;
    const list = req.body && req.body.members;
    if (!Array.isArray(list) || !list.length) return res.status(400).json({ error: 'members が空です' });
    if (list.length > MAX_TARGETS) return res.status(400).json({ error: `対象者が多すぎます(${MAX_TARGETS}人まで)` });
    const rows = [], ids = new Set(), mails = new Set();
    let excluded = 0;
    for (const m of list) {
      const email = String((m && m.email) || '').trim().toLowerCase();
      const id = String((m && m.employee_id) || '').trim();
      if (!email || !email.includes('@')) return res.status(400).json({ error: 'メールアドレスが空の人がいます' });
      if (EXCLUDE_EMAILS.has(email) || A_EXCLUDE_EMAILS.has(email)) { excluded++; continue; }
      if (!id || id.length > 32) return res.status(400).json({ error: `従業員IDが空・不正な人がいます(${email})` });
      if (ids.has(id)) return res.status(400).json({ error: `従業員IDが重複しています(${id})` });
      if (mails.has(email)) return res.status(400).json({ error: `メールアドレスが重複しています(${email})` });
      ids.add(id); mails.add(email);
      rows.push({ id, email, name: String((m && m.name) || '').trim().slice(0, 60), dept: String((m && m.dept) || '').trim().slice(0, 60) });
    }
    if (!rows.length) return res.status(400).json({ error: '対象者がいません' });
    inTransaction(() => {
      db.prepare('DELETE FROM holiday_targets').run();
      const ins = db.prepare('INSERT INTO holiday_targets (employee_id, email, name, dept, synced_at) VALUES (?, ?, ?, ?, ?)');
      const at = nowIso();
      rows.forEach(r => ins.run(r.id, r.email, r.name, r.dept, at));
    });
    res.json({ ok: true, count: rows.length, excluded });
  });

  app.get('/api/admin/holiday/targets', (req, res) => {
    if (!requireAdmin(req, res)) return;
    res.set('Cache-Control', 'no-store');
    // exclude=AもBも対象外の人、aExclude=Aだけ対象外の人。画面は、取り込みのとき従業員IDの有無を見る前にこの人たちを飛ばす(対象外の人のIDが未登録でも取り込めるように)
    res.json({ rows: db.prepare('SELECT employee_id, email, name, dept, synced_at FROM holiday_targets ORDER BY dept, name').all(), exclude: [...EXCLUDE_EMAILS], aExclude: [...A_EXCLUDE_EMAILS] });
  });
}

module.exports = { A_EXCLUDE_EMAILS, sundaysOf, bDatesOf, encodeSjis, viewMonthsOf, register, buildCsv, lockReasonOf, normalizeDates, daysInMonth, START_MONTH, MEMBER_START_MONTH, EXCLUDE_EMAILS };
