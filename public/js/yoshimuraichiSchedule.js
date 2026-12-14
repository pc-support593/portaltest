// 吉村一建設スタッフ予定ページ(2026-10-08追加。ユーザー指示)。ゆめすみかスタッフ予定(yumesumikaSchedule.js)と
// 同じ仕組みで、@yoshimuraichi.com のスタッフを、部署ごとのMS365グループのメンバーシップで分けて、
// 全員の予定を「日単位×2週間」の表で表示する。
// 必要なGraph権限は、ゆめすみか側と同じ(GroupMember.Read.All=グループメンバー取得、Calendars.ReadWrite.Shared=予定取得。
// いずれも同意済み。新規権限なし)。予定の件名まで表示するには、各スタッフの個人カレンダーにReviewer権限が必要
// (未付与の場合はその人の行に「取得失敗」と表示される。powershell.txt 8番)。
// ページ下の会議室予約状況は、ゆめすみか(展示場=タブごとに会議室が決まる)と異なり、吉村一建設の会議室は
// 人のグループと対応しないため、スタッフのタブとは別に、会議室専用のタブ(区分けごと)で切り替えて表示する
// (ユーザー指示 2026-10-08: 最初は全区分けを縦に並べていたが、タブで分けて表示する形に変更)。
// 会議室マスタは roomsData.js の YOSHIMURA_GROUPS / YOSHIMURA_ROOMS / yoshimuraGroupRooms を使う。
'use strict';

const WDAYS = ['日', '月', '火', '水', '木', '金', '土'];

// 部署ごとのMS365グループは common.js の YOSHIMURA_STAFF_GROUPS(社員名簿と共通。タブはこの並び順)。
// 最後に「本社」(MS365グループを介さず、指定のメールアドレスを直接メンバー扱い。ユーザー指示 2026-10-13:
// tomofuji@・t-tomofuji@・n-azuma@。tomofuji@とt-tomofuji@は別アドレスの別の人=会長と社長)。社員名簿の見出しには使わない(名簿はグループ判定)
const STAFF_GROUPS = [
  ...YOSHIMURA_STAFF_GROUPS,
  { id: 'honsha', name: '本社', members: ['tomofuji@yoshimuraichi.com', 't-tomofuji@yoshimuraichi.com', 'n-azuma@yoshimuraichi.com'] }
];

// タブは2行に固定する(ユーザー指示 2026-10-15)。下の並びのとおりに、1行目・2行目として表示する。
// フレミング大工(carpenter)は、スタッフ予定のタブから外した(社員名簿の見出しには残る)。部署を足す・並べ替えるときはこの配列を直す
const STAFF_TAB_ROWS = [
  ['fudosan', 'kenchiku', 'koumu_1', 'koumu_2', 'koumu_3', 'reform', 'customer'],
  ['honsha', 'sekkei_kikaku', 'exterior', 'logistics', 'raimu', 'koubai', 'soumu']
].map(row => row.map(id => STAFF_GROUPS.find(g => g.id === id)).filter(Boolean));
const STAFF_TABS = STAFF_TAB_ROWS.flat(); // 1行目→2行目の順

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
  groupTab: STAFF_TABS[0].id, // 最初に開くタブ(init で、ログインした人の所属グループに応じて切り替える)
  date: new Date(),    // 表示する2週間の開始日(会議室セクションは、このうち開始日ぶんを表示する)
  members: {},         // groupId -> [{id,name,email}] (グループ切替のたびに取得。日付切替では再取得しない)
  busy: null,          // email -> { byDate: { 'YYYY-MM-DD': [{time,subject}] } } | { error }
  roomsBusy: null,     // roomId -> [{start,end,subject,organizer,tentative}] | null(取得失敗) / 全体がnullなら読み込み中
  roomsDateKey: null,  // roomsBusy を取得した日付(同じ日のタブ切替では再取得しない)
  roomTab: YOSHIMURA_GROUPS[0].id, // 会議室セクションで選択中の区分け(スタッフのタブとは独立)
  roomsSelected: null  // 日付の見出しをクリックして選んだ会議室表示の日付('YYYY-MM-DD')。nullなら2週間の開始日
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

/** Graphのエラーレスポンスから可能な限り具体的なメッセージを取り出す */
async function graphErrorMessage(res) {
  try {
    const data = await res.json();
    if (data && data.error) return `HTTP ${res.status}: ${data.error.code || ''} ${data.error.message || ''}`.trim();
  } catch { /* 本文がJSONでない場合はステータスのみ */ }
  return `HTTP ${res.status}`;
}

/** メールアドレスからMS365グループを特定し、そのメンバー一覧(ユーザーのみ)を取得する。
    ゆめすみか側と異なり、グループの中に別のグループ(入れ子)が含まれていても、ユーザーだけに絞る */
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
  const isUser = m => (m['@odata.type'] || '#microsoft.graph.user') === '#microsoft.graph.user';
  // 並び順は社員名簿と同じ(メールの姓のローマ字を五十音順に。common.js)
  return members.filter(m => isUser(m) && m.mail && !isBeforeHireDate(m.employeeHireDate)).map(m => ({ id: m.id, name: fullNameOf(m.surname, m.givenName, m.displayName) || '(名前未設定)', email: m.mail, empType: String(m.employeeType || '').trim() })).sort(compareMembersByRank);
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

/** 指定日の各会議室の予約状況(件名・予約者名)を並行取得する。1件ずつtry/catchし、失敗した会議室は null にする */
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

/** 1つの区分けの会議室カード群のHTML(表示のみ。削除機能は無い) */
function roomCardsHtml(rooms, busyMap) {
  return rooms.map(r => {
    const items = busyMap[r.id];
    const body = items === null || items === undefined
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

/** 会議室予約状況セクション: 区分け(アネックスプラザ・ゲストプラザ・本社・社長室・会長室)のタブで切り替えて表示する。
    スタッフのタブとは独立。全10室は日付ごとに1回だけ取得し、区分けの切替では取得し直さない */
function renderRooms() {
  const wrap = document.getElementById('rooms-wrap');
  if (Auth.mode !== 'entra') { wrap.style.display = 'none'; return; }
  wrap.style.display = '';
  document.getElementById('rooms-title').textContent = `吉村一建設会議室の予約状況(${roomsDateLabel(roomsDateKey())})`;

  const tabs = document.getElementById('rooms-tabs');
  tabs.innerHTML = YOSHIMURA_GROUPS.map(g => {
    const sel = g.id === state.roomTab;
    return `<button class="hv-site" data-room-tab="${g.id}" style="border:1px solid ${sel ? '#1e5fa8' : '#dfe8f0'};background:${sel ? '#1e5fa8' : '#ffffff'};color:${sel ? '#ffffff' : '#1c2b3a'};font-weight:700;border-radius:9px;padding:8px 18px;font-size:13px;cursor:pointer;font-family:inherit;white-space:nowrap">${esc(g.name)}</button>`;
  }).join('');
  tabs.querySelectorAll('[data-room-tab]').forEach(b => b.addEventListener('click', () => {
    if (state.roomTab === b.dataset.roomTab) return;
    state.roomTab = b.dataset.roomTab;
    renderRooms();
  }));

  const section = document.getElementById('rooms-section');
  if (!state.roomsBusy) { section.innerHTML = '<p style="margin:0;padding:8px 0;font-size:13px;color:#8a99a8">読み込み中…</p>'; return; }
  section.innerHTML = roomCardsHtml(yoshimuraGroupRooms(state.roomTab), state.roomsBusy);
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
  const current = STAFF_GROUPS.find(g => g.id === state.groupTab) || STAFF_GROUPS[0];
  if (title) title.textContent = `${current.name}のスタッフ予定`;
  const el = document.getElementById('group-tabs');
  // 2行に固定(STAFF_TAB_ROWS)。画面が狭いときは、各行の中で折り返す
  el.innerHTML = '<div class="gt-tabs" style="display:flex;flex-direction:column;gap:8px">' + STAFF_TAB_ROWS.map(row => `<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">${row.map(g => {
    const sel = g.id === state.groupTab;
    return `<button class="hv-site" data-group-tab="${g.id}" style="border:1px solid ${sel ? '#1e5fa8' : '#dfe8f0'};background:${sel ? '#1e5fa8' : '#ffffff'};color:${sel ? '#ffffff' : '#1c2b3a'};font-weight:700;border-radius:9px;padding:8px 18px;font-size:13px;cursor:pointer;font-family:inherit;white-space:nowrap">${esc(g.name)}</button>`;
  }).join('')}</div>`).join('') + '</div>' + groupSelectHtml(STAFF_TABS, state.groupTab);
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
  const group = STAFF_GROUPS.find(g => g.id === state.groupTab);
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

/** 会議室の予約状況を読み込む。同じ日のタブ切替では取得し直さない(全タブで同じ内容のため) */
async function loadRooms() {
  const key = roomsDateKey();
  if (state.roomsBusy && state.roomsDateKey === key) { renderRooms(); return; }
  state.roomsBusy = null;
  renderRooms();
  const busy = await fetchRoomsBusy(key, YOSHIMURA_ROOMS);
  if (roomsDateKey() !== key) return; // 取得中に別の日付が選ばれた場合は、古い結果で描き替えない
  state.roomsBusy = busy;
  state.roomsDateKey = key;
  renderRooms();
}

async function render() {
  document.getElementById('date-label').textContent = windowLabel(state.date);
  renderGroupTabs();
  state.busy = null;
  renderTimeline();
  if (Auth.mode !== 'entra') { renderRooms(); return; }

  const roomsPromise = loadRooms(); // 会議室はメンバー取得と並行して読み込む(1件の失敗で全体を止めない)

  try {
    await loadMembers();
  } catch {
    // メンバー一覧のエラーメッセージは loadMembers 内で表示済み。会議室セクションは独立して継続する
    await roomsPromise;
    return;
  }
  renderTimeline();
  const members = state.members[state.groupTab];
  const tab = state.groupTab;
  const busy = await fetchPeopleBusy(state.date, members);
  if (state.groupTab !== tab) return; // 取得中に別のタブへ切り替えられた場合は、古い結果で描き替えない
  state.busy = busy;
  renderTimeline();
  await roomsPromise;
}

/** 日付の見出しがクリックされたとき、その日の会議室の予約状況に切り替える(ユーザー指示 2026-10-10) */
function selectRoomsDate(key) {
  if (Auth.mode !== 'entra' || roomsDateKey() === key) return;
  state.roomsSelected = key;
  renderTimeline(); // 下線の位置を更新
  loadRooms();
}

/** 表示する2週間を前後にずらす */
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
  const tab = state.groupTab;
  try {
    if (members) {
      const busy = await fetchPeopleBusy(state.date, members);
      if (state.groupTab === tab && JSON.stringify(busy) !== JSON.stringify(state.busy)) {
        state.busy = busy;
        renderTimeline();
      }
    }
    const key = roomsDateKey();
    const roomsBusy = await fetchRoomsBusy(key, YOSHIMURA_ROOMS);
    if (roomsDateKey() === key && JSON.stringify(roomsBusy) !== JSON.stringify(state.roomsBusy)) {
      state.roomsBusy = roomsBusy;
      state.roomsDateKey = key;
      renderRooms();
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
    const defaultTab = await pickDefaultStaffTab(STAFF_TABS);
    if (defaultTab) state.groupTab = defaultTab;
    await render();
    if (Auth.mode === 'entra') setInterval(autoRefresh, 2 * 60 * 1000);
  } catch (e) {
    console.error(e);
    document.getElementById('timeline').innerHTML =
      `<p style="margin:0;padding:8px 0;font-size:13px;color:#c05a5a">読み込みに失敗しました: ${esc(e.message || e)}</p>`;
  }
})();
