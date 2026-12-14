// ゆめすみかスタッフ予定ページ(2026-10-01追加。ユーザー指示)。
// @yumesumika.com のスタッフだけを対象に、展示場(+設計)ごとのMS365グループのメンバー全員の
// 予定を表示する。メンバーの判定は Entra ID の department 属性ではなく、実際に運用されている
// MS365グループのメンバーシップを使う(ユーザー指示 2026-09-30〜10-01)。
// 表示形式は「日単位×2週間」の表(2026-10-02変更。ユーザー指示: 時間単位ではなく日単位で
// 2週分を見たい)。各日のマスには、その日の予定の件名を簡潔に並べる(複数件は改行)。
// 必要な追加Graph権限: GroupMember.Read.All(委任。グループメンバー一覧の取得に必要。要管理者同意)。
// 「本社」タブ(2026-10-02追加)のみMS365グループを介さず、指定されたメールアドレスを直接
// メンバーとして扱う(ユーザー指示。表示名の取得は既存のUser.Read.Allで足り新規権限は不要)。
// 予定の件名まで表示するには、各スタッフの個人カレンダーにもReviewer権限の付与が必要
// (会議室と同じ要領。未実行の場合は403になりその人の行にエラー表示。powershell.txt参照)。
// スタッフ予定の下に、その拠点の会議室予約状況も表示する(2026-10-02追加。ユーザー指示。
// ゆめすみか展示場の5拠点タブのみ対象。「本社」タブはメンバー表示のみでよいとのこと)。
'use strict';

const WDAYS = ['日', '月', '火', '水', '木', '金', '土'];

// 展示場(+設計)ごとのMS365グループ。泉佐野は対応するグループが未作成のため対象外
// (ユーザー指示 2026-10-01。グループが用意され次第ここに追記する)。
// 設計(sekkei)は hidden:true で一旦タブから非表示にしている(ユーザー指示 2026-10-02。
// 後で使う可能性があるため、仕組み(グループ定義・取得ロジック)はそのまま残す。
// 再表示する場合は hidden: true の行を削除するだけでよい)
// 「本社」(honsha)はMS365グループを介さず、指定された特定メンバーを直接扱う
// (ユーザー指示 2026-10-02。groupMailの代わりにmembers配列を持たせる)
const SHOWROOM_GROUPS = [
  { id: 'fukuda', name: '福田/泉佐野展示場', groupMail: 'yumesumika_1@yumesumika.com' },
  { id: 'nakamozu', name: '中百舌鳥展示場', groupMail: 'yumesumika_2@yumesumika.com' },
  { id: 'hirano', name: '平野展示場', groupMail: 'yumesumika_3@yumesumika.com' },
  { id: 'hanahaku', name: '花博展示場', groupMail: 'yumesumika_4@yumesumika.com' },
  { id: 'nishinomiya', name: '西宮展示場', groupMail: 'yumesumika_5@yumesumika.com' },
  { id: 'sekkei', name: '設計', groupMail: 'yumesumika_6@yumesumika.com', hidden: true },
  // 2026-10-13・ユーザー指示: k-ohira@yumesumika.com を追加(吉村一建設側の本社メンバーは yoshimuraichiSchedule.js の STAFF_GROUPS に別に持つ)
  { id: 'honsha', name: '本社', members: ['n-morishita@yoshimuraichi.com', 'k-ohira@yumesumika.com', 'e-sekiya@yoshimuraichi.com'] } // 表示順は配列の並びのまま(ユーザー指示 2026-10-13)
];

/** タブに表示する(非表示扱いでない)グループ一覧 */
function visibleGroups() { return SHOWROOM_GROUPS.filter(g => !g.hidden); }

const DAYS_SPAN = 14; // 2週間分

// 表示名の整形(displayName)は common.js の共通関数を使う(社員名簿と同じ。会社名の括弧書きを取り除く)

/** 表示開始日から14日分の日付配列を返す(時刻は切り捨て) */
function windowDates(startDate) {
  const base = new Date(startDate.getFullYear(), startDate.getMonth(), startDate.getDate());
  return Array.from({ length: DAYS_SPAN }, (_, i) => {
    const d = new Date(base);
    d.setDate(d.getDate() + i);
    return d;
  });
}

function windowLabel(startDate) {
  const dates = windowDates(startDate);
  const first = dates[0], last = dates[dates.length - 1];
  const fmt = d => `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日(${WDAYS[d.getDay()]})`;
  return `${fmt(first)} 〜 ${first.getFullYear() === last.getFullYear() ? `${last.getMonth() + 1}月${last.getDate()}日(${WDAYS[last.getDay()]})` : fmt(last)}`;
}

const state = {
  groupTab: visibleGroups()[0].id,
  date: new Date(), // 表示する2週間の開始日(会議室セクションは、このうち開始日ぶんを表示する)
  members: {},      // groupId -> [{id,name,email}] (グループ切替のたびに取得。日付切替では再取得しない)
  busy: null,       // email -> { byDate: { 'YYYY-MM-DD': [{time,subject}] } } | { error }
  roomsBusy: null,  // roomId -> [{start,end,subject,organizer,tentative}] | null(読み込み中)
  roomsSelected: null // 日付の見出しをクリックして選んだ展示場の会議室表示の日付('YYYY-MM-DD')。nullなら2週間の開始日
};

/** 会議室・展示場の予約状況を表示する日付('YYYY-MM-DD')。日付の見出しをクリックして選んだ日。
    選んでいない間は、表示中2週間の左端(開始日)(ユーザー指示 2026-10-10) */
function roomsDateKey() {
  return state.roomsSelected || isoDate(windowDates(state.date)[0]);
}
function roomsDateLabel(key) {
  const [, m, d] = key.split('-').map(Number);
  return `${m}/${d}`;
}

/** 会議室予約状況セクションを出すタブ(ゆめすみか展示場の5拠点のみ。本社・設計は対象外。
    ユーザー指示 2026-10-02: 「本社」タブはメンバー表示のみでよい)。
    roomsData.js の SITES/siteRooms(ゆめすみか展示場マスタ)をそのまま使う */
function roomsForTab(groupTab) {
  const site = SITES.find(s => s.id === groupTab);
  if (!site) return null;
  return { label: site.name, rooms: siteRooms(site.id) };
}

/** Graphのエラーレスポンスから可能な限り具体的なメッセージを取り出す
    (HTTPステータスだけだと原因切り分けに時間がかかるため) */
async function graphErrorMessage(res) {
  try {
    const data = await res.json();
    if (data && data.error) return `HTTP ${res.status}: ${data.error.code || ''} ${data.error.message || ''}`.trim();
  } catch { /* 本文がJSONでない場合はステータスのみ */ }
  return `HTTP ${res.status}`;
}

/** メールアドレスからMS365グループを特定し、そのメンバー一覧(社内メンバーのみ)を取得する */
async function fetchGroupMembers(groupMail) {
  const token = await Auth.getGraphToken(['GroupMember.Read.All']);
  const groupUrl = 'https://graph.microsoft.com/v1.0/groups' +
    `?$filter=${encodeURIComponent(`mail eq '${groupMail}'`)}&$select=id,displayName`;
  const groupRes = await fetch(groupUrl, { headers: { Authorization: `Bearer ${token}` } });
  if (!groupRes.ok) throw new Error(`グループの取得に失敗しました(${await graphErrorMessage(groupRes)})`);
  const groupData = await groupRes.json();
  const group = (groupData.value || [])[0];
  if (!group) throw new Error(`グループが見つかりませんでした(${groupMail})`);

  let url = `https://graph.microsoft.com/v1.0/groups/${group.id}/members?$select=id,displayName,surname,givenName,mail,employeeType,employeeHireDate&$top=200`;
  const members = [];
  while (url) {
    const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
    if (!res.ok) throw new Error(`メンバー一覧の取得に失敗しました(${await graphErrorMessage(res)})`);
    const data = await res.json();
    members.push(...(data.value || []));
    url = data['@odata.nextLink'] || null;
  }
  // 並び順は社員名簿と同じ(メールの姓のローマ字を五十音順に。common.js)
  return members.filter(m => m.mail && !isBeforeHireDate(m.employeeHireDate)).map(m => ({ id: m.id, name: fullNameOf(m.surname, m.givenName, m.displayName) || '(名前未設定)', email: m.mail, empType: String(m.employeeType || '').trim() })).sort(compareMembersByRank);
}

/** 表示中の2週間ぶんの予定(終日予定は除く)を、メンバーごとに1回のcalendarView呼び出しで
    まとめて取得し、日付(YYYY-MM-DD)ごとにグルーピングする。1人ずつtry/catchし、
    失敗した人は busy[email] = { error } にする(権限未設定等。1人の失敗で全体を壊さない) */
async function fetchPeopleBusy(startDate, people) {
  const token = await Auth.getGraphToken(['Calendars.ReadWrite.Shared']);
  const endDate = new Date(startDate);
  endDate.setDate(endDate.getDate() + DAYS_SPAN);
  const map = {};
  await Promise.all(people.map(async person => {
    try {
      const byDate = {};
      let url = `https://graph.microsoft.com/v1.0/users/${encodeURIComponent(person.email)}/calendarView` +
        `?startDateTime=${encodeURIComponent(isoDate(startDate) + 'T00:00:00+09:00')}` +
        `&endDateTime=${encodeURIComponent(isoDate(endDate) + 'T00:00:00+09:00')}` +
        '&$select=subject,start,end,isAllDay&$orderby=start/dateTime&$top=200';
      while (url) {
        const res = await fetch(url, { headers: { Authorization: `Bearer ${token}`, Prefer: 'outlook.timezone="Tokyo Standard Time"' } });
        if (!res.ok) throw new Error(await graphErrorMessage(res));
        const data = await res.json();
        (data.value || []).filter(ev => !ev.isAllDay).forEach(ev => {
          const dateKey = ev.start.dateTime.slice(0, 10);
          (byDate[dateKey] ||= []).push({ time: ev.start.dateTime.slice(11, 16), end: ev.end.dateTime.slice(11, 16), subject: ev.subject || '(件名なし)' });
        });
        url = data['@odata.nextLink'] || null;
      }
      map[person.email] = { byDate };
    } catch (e) {
      console.error(`「${person.name}」の予定取得に失敗しました`, e);
      map[person.email] = { error: e.message || String(e) };
    }
  }));
  return map;
}

/** 指定日の各会議室の予約状況(件名・予約者名)を並行取得する(schedule.jsの
    fetchCalendarViewBusyと同じ処理。このページではschedule.jsを読み込んでいないため
    同等の処理をここに持つ)。1件ずつtry/catchし、失敗した会議室は空扱いにする */
async function fetchRoomsBusy(dateStr, rooms) {
  const token = await Auth.getGraphToken(['Calendars.ReadWrite.Shared']);
  const map = {};
  await Promise.all(rooms.map(async room => {
    try {
      const url = `https://graph.microsoft.com/v1.0/users/${encodeURIComponent(room.email)}/calendarView` +
        `?startDateTime=${encodeURIComponent(dateStr + 'T00:00:00+09:00')}` +
        `&endDateTime=${encodeURIComponent(dateStr + 'T23:59:59+09:00')}` +
        '&$select=id,subject,start,end,organizer,showAs&$orderby=start/dateTime';
      const r = await fetch(url, { headers: { Authorization: `Bearer ${token}`, Prefer: 'outlook.timezone="Tokyo Standard Time"' } });
      if (!r.ok) throw new Error(await graphErrorMessage(r));
      const d = await r.json();
      // 日をまたぐ予約は、この日の範囲(0:00〜24:00)に切り詰める(前日22:00〜今日8:00 → 00:00–08:00)
      map[room.id] = (d.value || []).filter(ev => clipToDay(ev.start.dateTime, ev.end.dateTime, dateStr)).map(ev => ({
        ...clipToDay(ev.start.dateTime, ev.end.dateTime, dateStr),
        subject: ev.subject || '(件名なし)',
        organizer: (ev.organizer && ev.organizer.emailAddress && ev.organizer.emailAddress.name) || '',
        organizerEmail: (ev.organizer && ev.organizer.emailAddress && ev.organizer.emailAddress.address) || '',
        tentative: ev.showAs === 'tentative'
      }));
    } catch (e) {
      console.error(`「${room.name}」の予約状況取得に失敗しました`, e);
      map[room.id] = null;
    }
  }));
  await applyOrganizerFullNames(map);
  return map;
}

/** 会議室予約状況セクションのHTML(拠点内の各会議室をカード表示。schedule.jsの
    resourceGridHtmlを簡略化したもの。このページに削除機能は無いため表示のみ) */
function roomsSectionHtml(rooms, busyMap) {
  if (!busyMap) return '<p style="margin:0;padding:8px 0;font-size:13px;color:#8a99a8">読み込み中…</p>';
  return rooms.map(r => {
    const items = busyMap[r.id];
    const body = items === null
      ? '<p style="margin:0;padding:4px 0;font-size:12px;color:#c05a5a">取得に失敗しました</p>'
      : !items.length
        ? '<p style="margin:0;padding:4px 0;font-size:12px;color:#8a99a8">この日の予約はありません</p>'
        : items.map(b => `
          <div style="display:flex;align-items:center;gap:8px;background:${r.color};border-radius:6px;padding:6px 10px${b.tentative ? ';opacity:0.65' : ''}">
            <span style="font-size:11px;font-weight:700;color:#ffffff;white-space:nowrap">${esc(b.start)}–${esc(b.end)}</span>
            <span style="font-size:12px;font-weight:500;color:#ffffff;flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(b.subject)}${b.organizer ? ' ・ ' + esc(b.organizer) : ''}</span>
            ${b.tentative ? '<span style="font-size:10px;font-weight:700;color:#4a3800;background:#f5b301;border-radius:4px;padding:1px 6px;white-space:nowrap;flex-shrink:0">承諾待ち</span>' : ''}
          </div>`).join('');
    return `
    <div style="border:1px solid #eef1f5;border-radius:10px;overflow:hidden;display:flex;flex-direction:column">
      <div style="padding:9px 15px;background:#f7fafd;border-bottom:1px solid #eef1f5">
        <span style="font-size:13px;font-weight:700;color:#1c2b3a">${esc(r.name)}</span>
      </div>
      <div style="padding:10px 15px;display:flex;flex-direction:column;gap:6px">${body}</div>
    </div>`;
  }).join('');
}

function renderRooms() {
  const wrap = document.getElementById('rooms-wrap');
  const info = roomsForTab(state.groupTab);
  if (!info || Auth.mode !== 'entra') { wrap.style.display = 'none'; return; }
  wrap.style.display = '';
  document.getElementById('rooms-title').textContent = `${info.label}の会議室予約状況(${roomsDateLabel(roomsDateKey())})`;
  document.getElementById('rooms-section').innerHTML = roomsSectionHtml(info.rooms, state.roomsBusy);
}

/** 1人・1日ぶんのマスのHTML */
function dayCellHtml(entry, dateKey, isToday) {
  const base = `flex:1;min-width:200px;padding:6px 6px;border-bottom:1px solid #f2f5f9;border-left:1px solid #f5f7fa;${isToday ? 'background:#f2f6fb' : ''}`;
  if (!entry || entry.error) {
    return `<div style="${base}"><span style="font-size:10px;color:#c05a5a">取得失敗</span></div>`;
  }
  const items = (entry.byDate[dateKey] || []).slice().sort((a, b) => a.time.localeCompare(b.time));
  if (!items.length) return `<div style="${base}"></div>`;
  const body = items.map(it =>
    `<div title="${esc(it.time)}${it.end ? '–' + esc(it.end) : ''} ${esc(it.subject)}" style="font-size:11px;color:#1c2b3a;line-height:1.5;white-space:nowrap;overflow:hidden;text-overflow:ellipsis"><span style="font-weight:700;color:#1e5fa8">${esc(it.time)}${it.end ? '–' + esc(it.end) : ''}</span> ${esc(it.subject)}</div>`
  ).join('');
  return `<div style="${base}display:flex;flex-direction:column;gap:2px">${body}</div>`;
}

function renderGroupTabs() {
  const title = document.getElementById('group-title');
  const current = SHOWROOM_GROUPS.find(g => g.id === state.groupTab) || SHOWROOM_GROUPS[0];
  if (title) title.textContent = `${current.name}のスタッフ予定`;
  const el = document.getElementById('group-tabs');
  el.innerHTML = '<div class="gt-tabs" style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">' + visibleGroups().map(g => {
    const sel = g.id === state.groupTab;
    return `<button class="hv-site" data-group-tab="${g.id}" style="border:1px solid ${sel ? '#1e5fa8' : '#dfe8f0'};background:${sel ? '#1e5fa8' : '#ffffff'};color:${sel ? '#ffffff' : '#1c2b3a'};font-weight:700;border-radius:9px;padding:8px 18px;font-size:13px;cursor:pointer;font-family:inherit;white-space:nowrap">${esc(g.name)}</button>`;
  }).join('') + '</div>' + groupSelectHtml(visibleGroups(), state.groupTab);
  el.querySelectorAll('[data-group-tab]').forEach(b => b.addEventListener('click', () => {
    if (state.groupTab === b.dataset.groupTab) return;
    state.groupTab = b.dataset.groupTab;
    state.members = {}; // タブ切替時はメンバー一覧も取得し直す
    render();
  }));
  // スマホ幅(760px以下)ではタブの代わりにプルダウンを出す(表示の切り替えはCSS。選択したときの処理はタブと同じ)
  const sel = el.querySelector('.gt-select');
  if (sel) sel.addEventListener('change', () => {
    if (state.groupTab === sel.value) return;
    state.groupTab = sel.value;
    state.members = {};
    render();
  });
}

function renderTimeline() {
  const el = document.getElementById('timeline');
  if (Auth.mode !== 'entra') {
    el.innerHTML = '<p style="margin:0;padding:8px 0;font-size:13px;color:#8a99a8">devモードではスタッフ予定を確認できません(Entra IDでのサインインが必要です)</p>';
    return;
  }
  const members = state.members[state.groupTab];
  if (!members) { el.innerHTML = '<p style="margin:0;padding:8px 0;font-size:13px;color:#8a99a8">読み込み中…</p>'; return; }
  if (!members.length) { el.innerHTML = '<p style="margin:0;padding:8px 0;font-size:13px;color:#8a99a8">このグループにメンバーが見つかりませんでした</p>'; return; }
  if (!state.busy) { el.innerHTML = '<p style="margin:0;padding:8px 0;font-size:13px;color:#8a99a8">予定を取得中…</p>'; return; }

  const dates = windowDates(state.date);
  const todayKey = isoDate(new Date());
  const selKey = roomsDateKey(); // 会議室の予約状況を表示中の日付(下線で示す)
  const header = `<div style="display:flex">
    <div style="width:140px;flex-shrink:0;position:sticky;left:0;z-index:2;background:#ffffff"></div>
    ${dates.map(d => {
      const key = isoDate(d);
      return `<div data-room-date="${key}" title="クリックすると、この日の会議室の予約状況を表示します" style="cursor:pointer;flex:1;min-width:200px;text-align:center;font-size:11px;font-weight:700;color:${key === todayKey ? '#1e5fa8' : '#6b7d8f'};padding:6px 4px;border-bottom:${key === selKey ? '3px solid #1e5fa8' : '1px solid #eef1f5'};${key === todayKey ? 'background:#f2f6fb' : ''}">${d.getMonth() + 1}/${d.getDate()}(${WDAYS[d.getDay()]})</div>`;
    }).join('')}
  </div>`;
  const rows = members.map(p => {
    const entry = state.busy[p.email];
    return `<div style="display:flex;border-bottom:1px solid #f2f5f9">
      <div title="${esc(p.name)}" style="width:140px;flex-shrink:0;position:sticky;left:0;z-index:2;background:#ffffff;box-shadow:1px 0 0 #eef1f5;font-size:12px;font-weight:700;color:#1c2b3a;padding:7px 10px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(displayName(p.name))}</div>
      ${dates.map(d => dayCellHtml(entry, isoDate(d), isoDate(d) === todayKey)).join('')}
    </div>`;
  }).join('');
  el.innerHTML = `<div style="overflow-x:auto"><div style="min-width:3000px">${header}${rows}</div></div>`;
  el.querySelectorAll('[data-room-date]').forEach(h => h.addEventListener('click', () => selectRoomsDate(h.dataset.roomDate)));
}

async function loadMembers() {
  if (state.members[state.groupTab]) return;
  const group = SHOWROOM_GROUPS.find(g => g.id === state.groupTab);
  try {
    state.members[state.groupTab] = group.members
      ? await fetchStaticMembers(group.members)
      : await fetchGroupMembers(group.groupMail);
  } catch (e) {
    console.error(e);
    document.getElementById('timeline').innerHTML = `<p style="margin:0;padding:8px 0;font-size:13px;color:#c05a5a">${esc(e.message || String(e))}</p>`;
    throw e;
  }
}

async function render() {
  document.getElementById('date-label').textContent = windowLabel(state.date);
  renderGroupTabs();
  state.busy = null;
  state.roomsBusy = null;
  renderTimeline();
  renderRooms();
  if (Auth.mode !== 'entra') return;

  const roomsInfo = roomsForTab(state.groupTab);
  const roomsKey = roomsDateKey();
  const roomsPromise = roomsInfo ? fetchRoomsBusy(roomsKey, roomsInfo.rooms) : Promise.resolve(null);

  try {
    await loadMembers();
  } catch {
    // メンバー一覧のエラーメッセージは loadMembers 内で表示済み。会議室セクションは独立して継続する
    const failedRooms = await roomsPromise;
    if (roomsDateKey() === roomsKey) state.roomsBusy = failedRooms; // 取得中に別の日付が選ばれた場合は、その日の取得に任せる
    renderRooms();
    return;
  }
  renderTimeline();
  const members = state.members[state.groupTab];
  const [busy, roomsBusy] = await Promise.all([fetchPeopleBusy(state.date, members), roomsPromise]);
  state.busy = busy;
  if (roomsDateKey() === roomsKey) state.roomsBusy = roomsBusy; // 取得中に別の日付が選ばれた場合は、その日の取得に任せる
  renderTimeline();
  renderRooms();
}

/** 日付の見出しがクリックされたとき、その日の会議室の予約状況に切り替える(ユーザー指示 2026-10-10) */
async function selectRoomsDate(key) {
  if (Auth.mode !== 'entra' || roomsDateKey() === key) return;
  state.roomsSelected = key;
  renderTimeline(); // 下線の位置を更新
  const info = roomsForTab(state.groupTab);
  if (!info) return;
  const tab = state.groupTab;
  state.roomsBusy = null;
  renderRooms();
  const busy = await fetchRoomsBusy(key, info.rooms);
  if (roomsDateKey() !== key || state.groupTab !== tab) return; // 取得中に別の日付・タブが選ばれた場合は、古い結果で描き替えない
  state.roomsBusy = busy;
  renderRooms();
}

/** 表示する2週間を前後にずらす(2026-10-02変更: 1日ずつではなく2週間単位でずらす) */
function shiftWindow(n) {
  const d = new Date(state.date);
  d.setDate(d.getDate() + n * DAYS_SPAN);
  state.date = d;
  state.roomsSelected = null; // 2週間をずらしたら、会議室の日付の選択は解除(左端に戻す)
  render();
}

// 自動リフレッシュ(共通方針: 2分間隔・非表示タブはスキップ・差分があるときだけ静かに差し替え)
async function autoRefresh() {
  if (document.hidden || Auth.mode !== 'entra') return;
  const members = state.members[state.groupTab];
  const roomsInfo = roomsForTab(state.groupTab);
  try {
    if (members) {
      const busy = await fetchPeopleBusy(state.date, members);
      if (JSON.stringify(busy) !== JSON.stringify(state.busy)) {
        state.busy = busy;
        renderTimeline();
      }
    }
    if (roomsInfo) {
      const rKey = roomsDateKey();
      const roomsBusy = await fetchRoomsBusy(rKey, roomsInfo.rooms);
      if (roomsDateKey() === rKey && JSON.stringify(roomsBusy) !== JSON.stringify(state.roomsBusy)) {
        state.roomsBusy = roomsBusy;
        renderRooms();
      }
    }
  } catch { /* 自動更新の失敗は静かに無視(次回に再試行) */ }
}

(async function init() {
  try {
    await Auth.init();
    document.getElementById('prev-day').title = '前の2週間';
    document.getElementById('next-day').title = '次の2週間';
    document.getElementById('prev-day').addEventListener('click', () => shiftWindow(-1));
    document.getElementById('next-day').addEventListener('click', () => shiftWindow(1));
    document.getElementById('today-btn').addEventListener('click', () => { state.date = new Date(); state.roomsSelected = null; render(); });
    // 最初に開くタブ: ログインした人が入っているグループ(ユーザー指示 2026-10-15)。取得に失敗・5秒以内に返らなければ従来の先頭のタブ
    const defaultTab = await pickDefaultStaffTab(visibleGroups());
    if (defaultTab) state.groupTab = defaultTab;
    await render();
    if (Auth.mode === 'entra') setInterval(autoRefresh, 2 * 60 * 1000);
  } catch (e) {
    console.error(e);
    document.getElementById('timeline').innerHTML =
      `<p style="margin:0;padding:8px 0;font-size:13px;color:#c05a5a">読み込みに失敗しました: ${esc(e.message || e)}</p>`;
  }
})();
