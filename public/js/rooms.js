// 会議室予約画面。2026-07-01〜08-23はフローズンなサンプル表示(操作不可)、
// 2026-08-24以降はentraモードでは実際のExchangeと連携する予約(schedule.htmlと同じ仕組み。
// 主催者本人のみ変更・取消可能)、devモードでは従来どおりサーバー(SQLite)保存のサンプル動作。
// それより前(2026-06-30以前)は曜日パターンのダミー予約+SQLite保存。
// 拠点・会議室マスタは js/roomsData.js で定義(schedule.html と共有)。
// 社内メンバー検索(searchMembers)は entraモードのみ実データ(Graph /users)。
'use strict';

const OWNER_BAR = '#f5b301';   // 主催
const MEMBER_BAR = '#00d2c6';  // 参加

// 2026-08-24以降の予約をExchangeと連携する(falseにするとSQLite保存の従来動作に戻せる)。
// 実際に連携が効くのは entraモードのときだけ(devモードはGraphを呼べないため常にSQLite動作)
const REAL_ROOMS_ENABLED = true;
const useRealRooms = () => REAL_ROOMS_ENABLED && Auth.mode === 'entra';
// メールアドレスの大文字小文字を無視して比較する(GraphのSMTPアドレスとEntraのUPNの表記差対策)
const sameEmail = (a, b) => !!a && !!b && String(a).toLowerCase() === String(b).toLowerCase();

// ---- 表示ビューの切り替え(2026-08-22・共通化) ----
// このページはURLパラメータで表示対象を切り替える共通の予約カレンダー:
//   rooms.html                → ゆめすみか展示場(既存。サンプル期間+8/24以降実データ)
//   rooms.html?view=yoshimura → 吉村一建設会議室(全期間実データ。サンプル・SQLite保存なし)
//   rooms.html?view=cars      → 社用車(全期間実データ。サンプル・SQLite保存なし。2026-08-22追加)
// 以降のコードは V_SITES / V_ROOMS / vSiteRooms / vRoomById / viewBookingsFor 経由でマスタを参照する
const VIEW = (() => {
  const v = new URLSearchParams(location.search).get('view');
  return v === 'yoshimura' || v === 'cars' ? v : 'yumesumika';
})();
const V_SITES = VIEW === 'yoshimura' ? YOSHIMURA_GROUPS : VIEW === 'cars' ? CAR_GROUPS : SITES;
// 吉村一建設・社用車側は区分け/部門(group)を拠点(site)として扱い、以降のロジックを共通化する
const V_ROOMS = VIEW === 'yoshimura' ? YOSHIMURA_ROOMS.map(r => ({ ...r, site: r.group }))
  : VIEW === 'cars' ? CARS.map(r => ({ ...r, site: r.group }))
  : ROOMS;
const V_SITE_LABEL = VIEW === 'yoshimura' ? '拠点' : VIEW === 'cars' ? '部門' : '拠点';
const V_ITEM_LABEL = VIEW === 'cars' ? '社用車' : '会議室'; // 画面表示文言(社用車ビューでは「会議室」を言い換える)
const V_UNIT = VIEW === 'cars' ? '台' : '室'; // 数え方(社用車は「台」)
function vSiteRooms(siteId) { return V_ROOMS.filter(r => r.site === siteId); }
function vRoomById(id) { return V_ROOMS.find(r => r.id === id); }

/** ビューに応じた予約一覧。吉村一建設・社用車ビューは日付による分岐なし(全期間、渡した実予約のみ)。
    ゆめすみかビューは roomsData.js の bookingsFor(サンプル期間等の日付分岐)に従う */
function viewBookingsFor(roomId, date, extraBookings) {
  if (VIEW !== 'yumesumika') {
    const key = isoDate(date);
    // 日をまたぐ予約は、かかる日すべてに、その日の範囲に切り詰めて出す(roomsData.js の bookingOnDay。2026-11-11)
    return (extraBookings || [])
      .filter(b => b.room === roomId)
      .map(b => bookingOnDay(b, key)).filter(Boolean)
      .map(b => ({ ...b, user: true }))
      .sort((x, y) => x.start.localeCompare(y.start));
  }
  return bookingsFor(roomId, date, extraBookings);
}

let ME = { name: '' };
const now = new Date();
const state = {
  site: V_SITES[0].id,
  room: (vSiteRooms(V_SITES[0].id)[0] || {}).id || '__all',
  ym: { y: now.getFullYear(), m: now.getMonth() },
  week: null,       // 週のみ表示中のインデックス
  day: null,        // 日別ポップアップ対象 {y, m, d}
  legacy: [],       // サーバー(SQLite)保存の予約(サンプル・旧データ)
  real: [],         // Exchangeから取得した実予約(2026-08-24以降・entraモードのみ)
  realErrors: [],   // 実予約の取得に失敗した会議室名
  bookings: [],     // legacy + real を結合した表示用配列(mergeBookings()で更新)
  form: null        // 予約フォーム(editId があれば変更モード)
};
let candidates = []; // メンバー検索の候補
let searchSeq = 0; // 検索の通し番号(古い応答を捨てる)

// ---- ユーティリティ(SITES/ROOMS/YOSHIMURA_GROUPS/YOSHIMURA_ROOMS/PATTERNS/isoDate は roomsData.js で定義) ----
const pad = n => String(n).padStart(2, '0');
const WDAYS = ['日', '月', '火', '水', '木', '金', '土'];

/** 自分の関与: 'owner' | 'member' | null(同一性はメールで判定。パターンのダミーはフラグ) */
function statusOf(b) {
  if (b.mine || sameEmail(b.owner_email, ME.email)) return 'owner';
  if (b.part || (b.members || []).some(m => sameEmail(m.email, ME.email))) return 'member';
  return null;
}

/** 承諾待ち・自動辞退のバッジ(実予約のみ。会議室側の自動処理の反映待ち表示) */
function extraBadgeHtml(b) {
  if (!b.pending) return '';
  return b.declined
    ? '<span style="font-size:10px;font-weight:700;color:#ffffff;background:#c05a5a;border-radius:4px;padding:1px 6px;white-space:nowrap">自動辞退</span>'
    : '<span style="font-size:10px;font-weight:700;color:#4a3800;background:#f5b301;border-radius:4px;padding:1px 6px;white-space:nowrap">承諾待ち</span>';
}

function barColor(b, roomColor) {
  const st = statusOf(b);
  return st === 'owner' ? OWNER_BAR : st === 'member' ? MEMBER_BAR : roomColor;
}

function statusBadge(b) {
  const st = statusOf(b);
  if (st === 'owner') return '<span style="font-size:10px;font-weight:700;color:#4a3800;background:#f5b301;border-radius:4px;padding:1px 6px;white-space:nowrap">主催</span>';
  if (st === 'member') return '<span style="font-size:10px;font-weight:700;color:#00332f;background:#00d2c6;border-radius:4px;padding:1px 6px;white-space:nowrap">参加</span>';
  return '';
}

// ---- 拠点・会議室タブ ----

function renderSiteTabs() {
  const el = document.getElementById('site-tabs');
  el.innerHTML = `<span style="font-size:12px;font-weight:700;color:#8a99a8;margin-right:2px">${esc(V_SITE_LABEL)}</span>` +
    V_SITES.map(s => {
      const sel = s.id === state.site;
      const n = vSiteRooms(s.id).length;
      return `
      <button class="hv-site" data-site="${s.id}" style="display:flex;align-items:baseline;gap:8px;border:1px solid ${sel ? '#1e5fa8' : '#dfe8f0'};background:${sel ? '#1e5fa8' : '#ffffff'};color:${sel ? '#ffffff' : '#1c2b3a'};font-weight:700;border-radius:9px;padding:10px 18px;font-size:13px;cursor:pointer;font-family:inherit">
        <span>${esc(s.name)}</span>
        <span style="font-size:11px;font-weight:500;color:${sel ? '#bcd4ef' : '#8a99a8'}">${n}室</span>
      </button>`;
    }).join('');
  el.querySelectorAll('[data-site]').forEach(b => b.addEventListener('click', () => {
    state.site = b.dataset.site;
    state.room = (vSiteRooms(state.site)[0] || {}).id || '__all';
    state.day = null; state.week = null;
    navigate();
  }));
}

function renderRoomTabs() {
  const el = document.getElementById('room-tabs');
  const rooms = vSiteRooms(state.site);
  const isAll = state.room === '__all';
  // 「全ての会議室」だけは従来デザインのまま(白地+色ドット・2行分の高さ)
  const allTabHtml = `
      <button class="hv-room" data-room="__all" style="display:flex;align-items:center;border:1px solid ${isAll ? '#2e6fc0' : '#eef1f5'};background:${isAll ? '#eef4fb' : '#ffffff'};border-radius:9px;padding:9px 16px;cursor:pointer;text-align:left;font-family:inherit">
        <span style="display:flex;flex-direction:column;gap:1px;line-height:1.35">
          <span style="font-size:13px;font-weight:700;color:#1c2b3a">全ての${esc(V_ITEM_LABEL)}</span>
          <span style="font-size:11px;color:#6b7d8f">${rooms.length}${esc(V_UNIT)}をまとめて表示</span>
        </span>
      </button>`;
  // 各会議室は識別色で全面塗りつぶし+白文字。「全ての会議室」タブの高さに収まる2段組みで並べる
  // (grid-auto-flow:column + 2行。align-self:stretch で隣の全ての会議室タブと同じ高さに揃える)
  const roomBtnsHtml = rooms.map(r => {
    const sel = r.id === state.room;
    return `
      <button class="hv-roomfill" data-room="${r.id}" style="display:flex;align-items:center;border:2px solid ${sel ? '#1c2b3a' : 'transparent'};background:${r.color};border-radius:8px;padding:0 14px;cursor:pointer;font-family:inherit;white-space:nowrap">
        <span style="font-size:12px;font-weight:700;color:#ffffff">${esc(r.name)}</span>
      </button>`;
  }).join('');
  el.innerHTML = `<span style="font-size:12px;font-weight:700;color:#8a99a8;margin-right:2px">${esc(V_ITEM_LABEL)}</span>` +
    allTabHtml +
    `<div style="display:grid;grid-auto-flow:column;grid-template-rows:repeat(2,1fr);gap:6px;align-self:stretch;overflow-x:auto;max-width:100%">${roomBtnsHtml}</div>` +
    `<span style="margin-left:auto;display:flex;align-items:center;gap:14px">
      <span class="rc-legend" style="display:flex;align-items:center;gap:7px;font-size:11px;color:#6b7d8f"><span style="width:18px;height:10px;border-radius:3px;background:#f5b301"></span>主催</span>
      <span class="rc-legend" style="display:flex;align-items:center;gap:7px;font-size:11px;color:#6b7d8f"><span style="width:18px;height:10px;border-radius:3px;background:#00d2c6"></span>参加</span>
      <span style="display:flex;flex-direction:column;align-items:stretch;gap:6px">
        <a href="schedule.html" class="hv-btn-plain" style="border:1px solid #dfe8f0;background:#ffffff;color:#1c2b3a;font-weight:500;border-radius:9px;padding:8px 20px;font-size:13px;cursor:pointer;font-family:inherit;text-decoration:none;text-align:center;white-space:nowrap">← 戻る</a>
        <button id="new-booking" class="hv-btn-primary" style="border:none;background:#1e5fa8;color:#ffffff;font-weight:700;border-radius:9px;padding:8px 20px;font-size:13px;cursor:pointer;font-family:inherit;white-space:nowrap">＋ 新規予約</button>
      </span>
    </span>`;
  el.querySelectorAll('[data-room]').forEach(b => b.addEventListener('click', () => {
    state.room = b.dataset.room;
    state.day = null; state.week = null;
    render();
  }));
  el.querySelector('#new-booking').addEventListener('click', () => {
    const first = vSiteRooms(state.site)[0];
    openForm({
      isNew: true, site: state.site,
      room: state.room !== '__all' ? state.room : (first ? first.id : ''),
      date: defaultBookableDate(), start: '09:00', end: '10:00',
      title: '', content: '', members: [], guests: ''
    });
  });
}

// ---- カレンダー ----

function buildCells() {
  const { y, m } = state.ym;
  const first = new Date(y, m, 1);
  const start = new Date(y, m, 1 - ((first.getDay() + 6) % 7)); // 月曜起点
  const cells = [];
  for (let i = 0; i < 42; i++) {
    const d = new Date(start.getFullYear(), start.getMonth(), start.getDate() + i);
    if (i >= 35 && d.getMonth() !== m) break;
    cells.push(d);
  }
  return cells;
}

/** スマホ幅か(portal.css の 760px と同じ) */
function isMobileWidth() { return window.matchMedia('(max-width: 760px)').matches; }

function renderCalendar() {
  const el = document.getElementById('calendar-card');
  const isAll = state.room === '__all';
  const rooms = vSiteRooms(state.site);
  const site = V_SITES.find(s => s.id === state.site);
  const room = isAll
    ? { name: `全ての${V_ITEM_LABEL}`, meta: `${rooms.length}${V_UNIT}すべての予約を表示`, color: '#5a6a7a' }
    : vRoomById(state.room) || rooms[0];
  const { y, m } = state.ym;
  const today = new Date();

  const cells = buildCells();
  const weekCount = Math.ceil(cells.length / 7);
  const weekMode = typeof state.week === 'number' && state.week < weekCount;
  const visibleWeeks = weekMode ? [state.week] : Array.from({ length: weekCount }, (_, i) => i);

  const weekdayRow = ['月', '火', '水', '木', '金', '土', '日'].map((l, i) =>
    `<span style="padding:9px 0;text-align:center;font-size:12px;font-weight:700;color:${i === 6 ? '#c05a5a' : i === 5 ? '#2f6f8f' : '#6b7d8f'}">${l}</span>`
  ).join('');

  // その日の予約(全ての会議室のときは、会議室ごとの色を付けて開始順に)
  const dayBks = d => {
    if (isAll) {
      const out = [];
      rooms.forEach(r => viewBookingsFor(r.id, d, state.bookings).forEach(b => out.push({ ...b, roomName: r.name, roomColor: r.color })));
      out.sort((x, yb) => x.start.localeCompare(yb.start));
      return out;
    }
    return viewBookingsFor(room && vRoomById(state.room) ? state.room : rooms[0].id, d, state.bookings);
  };
  // 自分で変更・取消できる予約か。デザインサンプル・旧データは誰でも編集可能(ユーザー指示 2026-08-20)。
  // 2026-08-24以降の実予約(b.editable===false)は主催者本人のみ(Exchangeが強制)。日をまたぐ予約(multiDay)は変更フォームを開かない(取消はその日の一覧から。2026-11-11)
  const bkOwn = b => !!b.user && b.editable !== false && !b.multiDay;
  // 月間表示(週を選んでいないとき)は、schedule.html の月表示と同じ簡易表示(2026-12-04・ユーザー指示): 1日に3件まで・時間+件名を1行・超えた分は「+N件」。
  // 詳しい内容(会議室名・予約者・バッジ)は、日をクリックして開く日別の一覧と、スマホ幅の下の一覧で見る。週を選んだときは、従来のフル表示
  const compact = !weekMode;
  const MAX_CHIPS = 3;
  const compactChips = bks => {
    const shown = bks.slice(0, MAX_CHIPS).map(b => {
      const rc = b.roomColor || room.color;
      const own = bkOwn(b);
      return `<span class="rc-ev" ${own ? `data-chip-edit="${esc(b.id)}" ` : ''}title="${esc(`${b.start}–${b.end} ${b.roomName || room.name} ${b.owner || ''} ${b.title}`)}${own ? '(クリックで変更・取消)' : ''}" style="background:${rc};border-left:3px solid ${barColor(b, rc)}${own ? ';cursor:pointer' : ''}${b.pending ? ';opacity:0.65' : ''}"><span class="rc-time">${esc(b.start)}</span><span class="rc-title">${esc(b.title)}</span></span>`;
    }).join('');
    const more = bks.length > MAX_CHIPS ? `<span class="rc-more">+${bks.length - MAX_CHIPS}件</span>` : '';
    return shown + more;
  };
  // スマホ幅の下の一覧(選んだ日の予約。CSSで、スマホ幅だけ表示)。選んだ日が無いときは、今月なら今日・それ以外は1日
  const ymPrefix = `${y}-${String(m + 1).padStart(2, '0')}`;
  const panelDayNum = state.panelDay && state.panelDay.startsWith(ymPrefix) ? Number(state.panelDay.slice(8)) : (today.getFullYear() === y && today.getMonth() === m ? today.getDate() : 1);
  const panelKey = `${ymPrefix}-${String(panelDayNum).padStart(2, '0')}`;
  const panelHtml = () => {
    const pd = new Date(y, m, panelDayNum);
    const rows = dayBks(pd).map(b => {
      const rc = b.roomColor || room.color;
      const own = bkOwn(b);
      return `<div class="rc-prow" ${own ? `data-chip-edit="${esc(b.id)}" ` : ''}style="background:${rc};border-left:4px solid ${barColor(b, rc)}${own ? ';cursor:pointer' : ''}${b.pending ? ';opacity:0.65' : ''}"><span class="rc-pmeta">${esc(b.start)}–${esc(b.end)} / ${esc(b.roomName || room.name)} ${statusBadge(b)}${extraBadgeHtml(b)} ${esc(b.owner || '')}</span><span class="rc-ptitle">${esc(b.title)}</span></div>`;
    }).join('');
    return `<div class="rc-daypanel"><div class="rc-phead">${m + 1}月${panelDayNum}日(${['日', '月', '火', '水', '木', '金', '土'][pd.getDay()]})の予約</div>${rows || '<div class="rc-pempty">予約はありません</div>'}<button type="button" class="hv-btn-red rc-popen" data-open-day="${panelKey}">＋ 選択した日の予約を作成</button></div>`;
  };

  const weekRows = visibleWeeks.map(wi => {
    const days = cells.slice(wi * 7, wi * 7 + 7);
    const sel = weekMode;
    const cellsHtml = days.map(d => {
      const inMonth = d.getMonth() === m;
      const isToday = d.toDateString() === today.toDateString();
      const dow = d.getDay();
      const bks = inMonth ? dayBks(d) : [];
      const bg = !inMonth ? '#fbfcfd' : dow === 0 ? '#fdf7f7' : dow === 6 ? '#f7fafd' : '#ffffff';
      const dateColor = !inMonth ? '#c5cfda' : isToday ? '#ffffff' : dow === 0 ? '#c05a5a' : dow === 6 ? '#2f6f8f' : '#1c2b3a';
      const fullChips = bks.map(b => {
        const rc = b.roomColor || room.color;
        // デザインサンプル・旧データは誰でも編集可能(ユーザー指示 2026-08-20)。
        // 2026-08-24以降の実予約(b.editable===false)は主催者本人のみ(Exchangeが強制)
        // 日をまたぐ予約(multiDay)は、変更フォームを開かない(1日の中の時刻しか扱えないため。取消はその日の一覧から行える。2026-11-11)
        const own = bkOwn(b);
        return `
        <span ${own ? `data-chip-edit="${esc(b.id)}" title="クリックで変更・取消" ` : ''}style="display:flex;flex-direction:column;background:${rc};border-left:4px solid ${barColor(b, rc)};border-radius:4px;padding:4px 7px;line-height:1.35${own ? ';cursor:pointer' : ''}${b.pending ? ';opacity:0.65' : ''}">
          <span style="display:flex;align-items:center;gap:5px;flex-wrap:wrap">
            <span style="font-size:10px;font-weight:700;color:rgba(255,255,255,0.93)">${esc(b.start)}–${esc(b.end)}</span>
            <span style="font-size:10px;font-weight:700;color:rgba(255,255,255,0.93);word-break:normal;overflow-wrap:break-word">/ ${esc(b.roomName || room.name)}</span>
            ${statusBadge(b)}${extraBadgeHtml(b)}
            <span style="font-size:10px;font-weight:700;color:rgba(255,255,255,0.93)">${esc(b.owner)}</span>
          </span>
          <span style="font-size:11px;font-weight:500;color:#ffffff;word-break:normal;overflow-wrap:break-word">${esc(b.title)}</span>
        </span>`;
      }).join('');
      const chips = compact ? compactChips(bks) : fullChips;
      return `
      <button class="hv-cell${compact && inMonth && isoDate(d) === panelKey ? ' rc-sel' : ''}" ${inMonth ? `data-date="${isoDate(d)}"` : ''} style="display:flex;flex-direction:column;gap:4px;align-items:stretch;min-height:118px;border:none;border-right:1px solid #f2f5f9;border-bottom:1px solid #f2f5f9;background:${bg};padding:7px 8px;cursor:pointer;text-align:left;font-family:inherit">
        <span style="display:flex;align-items:center;gap:6px">
          <span style="font-size:13px;font-weight:700;color:${dateColor};background:${isToday ? '#1e5fa8' : 'transparent'};border-radius:50%;width:22px;height:22px;display:flex;align-items:center;justify-content:center">${d.getDate()}</span>
          <span class="rc-cnt" style="font-size:10px;color:#a8b5c2;margin-left:auto">${inMonth && bks.length ? `${bks.length}件` : ''}</span>
        </span>
        ${chips}
      </button>`;
    }).join('');
    return `
    <div style="display:grid;grid-template-columns:46px repeat(7,minmax(0,1fr))">
      <button class="hv-week" data-week="${wi}" style="display:flex;flex-direction:column;align-items:center;justify-content:center;gap:3px;border:none;border-right:1px solid #e8edf3;border-bottom:1px solid #f2f5f9;background:${sel ? '#1e5fa8' : '#f7fafd'};cursor:pointer;font-family:inherit;padding:6px 2px">
        <span style="font-size:11px;font-weight:700;color:${sel ? '#ffffff' : '#6b7d8f'};writing-mode:vertical-rl;letter-spacing:0.08em">${sel ? '月間' : `第${wi + 1}週`}</span>
      </button>
      ${cellsHtml}
    </div>`;
  }).join('');

  const weekDays = weekMode ? cells.slice(state.week * 7, state.week * 7 + 7) : [];
  const weekBanner = weekMode ? `
    <div style="display:flex;align-items:center;gap:12px;padding:10px 20px;background:#eef4fb;border-bottom:1px solid #dbe7f4">
      <span style="font-size:12px;font-weight:700;color:#1e5fa8">${weekDays[0].getDate()}日〜${weekDays[weekDays.length - 1].getDate()}日の週を表示中</span>
      <button id="exit-week" class="hv-btn-light" style="margin-left:auto;border:1px solid #c8dcf0;background:#ffffff;border-radius:7px;padding:5px 14px;cursor:pointer;color:#1e5fa8;font-size:12px;font-weight:700;font-family:inherit">月間表示に戻る</button>
    </div>` : '';

  el.innerHTML = `
    <div style="display:flex;align-items:center;gap:14px;padding:15px 20px;border-bottom:1px solid #e8edf3;flex-wrap:wrap">
      <span style="display:flex;align-items:center;gap:9px">
        <span style="width:12px;height:12px;border-radius:4px;background:${room.color}"></span>
        <h2 style="margin:0;font-size:16px;font-weight:700;white-space:nowrap">${esc(state.room === '__all' ? `${site.name} ・ 全ての${V_ITEM_LABEL}` : `${site.name} ${room.name}`)}</h2>
        <span style="font-size:12px;color:#6b7d8f;white-space:nowrap">${esc(room.meta)}</span>
      </span>
      <span style="display:flex;align-items:center;gap:6px;margin-left:auto">
        <button id="prev-month" class="hv-btn-light" style="border:1px solid #dfe8f0;background:#ffffff;border-radius:8px;width:32px;height:32px;cursor:pointer;color:#1e5fa8;font-size:14px;font-family:inherit">‹</button>
        <span style="font-size:15px;font-weight:700;min-width:118px;text-align:center;white-space:nowrap">${y}年 ${m + 1}月</span>
        <button id="next-month" class="hv-btn-light" style="border:1px solid #dfe8f0;background:#ffffff;border-radius:8px;width:32px;height:32px;cursor:pointer;color:#1e5fa8;font-size:14px;font-family:inherit">›</button>
        <button id="this-month" class="hv-btn-plain" style="border:1px solid #dfe8f0;background:#ffffff;border-radius:8px;padding:7px 14px;margin-left:6px;cursor:pointer;color:#1c2b3a;font-size:12px;font-weight:500;font-family:inherit">今月</button>
        ${VIEW === 'yumesumika' ? `<button id="export-excel" class="hv-btn-plain" title="表示中の拠点・会議室の、今日の予定をExcelで出力します(時間順)。区分は、自分の予定表にある予約だけ入ります" style="border:1px solid #dfe8f0;background:#ffffff;border-radius:8px;padding:7px 14px;cursor:pointer;color:#1c2b3a;font-size:12px;font-weight:500;font-family:inherit">Excel出力</button>` : ''}
      </span>
    </div>
    ${weekBanner}
    <div style="display:grid;grid-template-columns:46px repeat(7,minmax(0,1fr));border-bottom:1px solid #e8edf3">
      <span></span>${weekdayRow}
    </div>
    ${weekRows}
    ${compact ? panelHtml() : ''}
    ${calendarFooterHtml()}`;
  el.classList.toggle('rc-compact', compact);

  const shift = n => {
    const d = new Date(y, m + n, 1);
    state.ym = { y: d.getFullYear(), m: d.getMonth() };
    state.day = null; state.week = null;
    navigate();
  };
  el.querySelector('#prev-month').addEventListener('click', () => shift(-1));
  el.querySelector('#next-month').addEventListener('click', () => shift(1));
  el.querySelector('#this-month').addEventListener('click', () => {
    state.ym = { y: today.getFullYear(), m: today.getMonth() };
    state.day = null; state.week = null;
    navigate();
  });
  const exportBtn = el.querySelector('#export-excel'); // ゆめすみかの展示場だけにある(吉村一建設の会議室・社用車には出さない。2026-11-06・ユーザー指示)
  if (exportBtn) exportBtn.addEventListener('click', e => {
    const btn = e.currentTarget;
    if (btn.disabled) return;
    const label = btn.textContent;
    btn.disabled = true; btn.textContent = '作成中…';
    exportDayExcel()
      .catch(err => alert(`Excel出力に失敗しました(${err.message || err})`))
      .finally(() => { btn.disabled = false; btn.textContent = label; });
  });
  const exitBtn = el.querySelector('#exit-week');
  if (exitBtn) exitBtn.addEventListener('click', () => { state.week = null; render(); });
  el.querySelectorAll('[data-week]').forEach(b => b.addEventListener('click', () => {
    const wi = Number(b.dataset.week);
    state.week = weekMode && state.week === wi ? null : wi;
    state.day = null;
    render();
  }));
  el.querySelectorAll('[data-date]').forEach(b => b.addEventListener('click', () => {
    if (compact && isMobileWidth()) { state.panelDay = b.dataset.date; renderCalendar(); return; } // スマホ幅の月間表示: 下の一覧にその日を出す(日別の一覧・予約の作成は、一覧のボタンから)
    const [yy, mm, dd] = b.dataset.date.split('-').map(Number);
    state.day = { y: yy, m: mm - 1, d: dd };
    renderModals();
  }));
  el.querySelectorAll('[data-open-day]').forEach(b => b.addEventListener('click', () => {
    const [yy, mm, dd] = b.dataset.openDay.split('-').map(Number);
    state.day = { y: yy, m: mm - 1, d: dd };
    renderModals();
  }));
  // 自分の予約チップはクリックで直接「変更・取消」フォームを開く(セルの日別ポップアップより優先)
  el.querySelectorAll('[data-chip-edit]').forEach(chip => chip.addEventListener('click', e => {
    if (compact && isMobileWidth() && chip.classList.contains('rc-ev')) return; // スマホ幅の枠の中の細い帯は、タップでその日を選ぶ(変更は、下の一覧の予約から)
    e.stopPropagation();
    openEditBooking(chip.dataset.chipEdit);
  }));
}

// ---- Excel出力(表示中の拠点・会議室の、今日の予定。2026-10-30・ユーザー依頼。旧「CSV出力」) ----
// 会議室名・件名・時間・区分を縦に、時間順に出す。各行には、カレンダーと同じ色(主催=黄・参加=青緑・それ以外=会議室の色)を塗る。
// 区分は、自分の予定表にある予約だけ分かる(他の人の予約の分類項目は、会議室の予定表からは読めない)。自動辞退になった予約は、会議室を取れていないため出さない。
// 表示中の月に関係なく、今日の予定をその場で取り直す(別の月を表示中・読み込み中でも、漏らさない)。取得できなかった会議室があるときは、確認してから出す。

async function exportDayExcel() {
  const site = V_SITES.find(s => s.id === state.site);
  const rooms = state.room === '__all' ? vSiteRooms(state.site) : [vRoomById(state.room)];
  const today = new Date();
  let source = state.bookings;
  if (useRealRooms()) {
    const iso = isoDate(today);
    const { rows, errors } = await withTimeout(fetchRealRoomBookings(rooms, iso, iso), 20000, '今日の予定の取得に時間がかかっています。しばらくしてからもう一度お試しください');
    if (errors.length && !confirm(`取得できなかった${V_ITEM_LABEL}があります(${errors.join('、')})。
この${V_ITEM_LABEL}の予定は出力されません。このまま出力しますか?`)) return;
    source = state.legacy.concat(rows);
  }
  // 区分の名前(登録済みのもの)で、分類項目から区分を決める。取得できなかったときは、区分を空にして出す(予定の出力は止めない)
  let kindsOk = true;
  try { await withTimeout(loadMeetingKinds(), 8000, '区分の取得に時間がかかっています'); } catch { kindsOk = false; }
  if (!kindsOk && !MEETING_KINDS.length) alert('区分を取得できなかったため、区分の列は空で出力します。');
  const items = [];
  rooms.forEach(r => viewBookingsFor(r.id, today, source).forEach(b => {
    if (b.declined) return;
    // 時間は、予約そのもの(MS365 上の予約)の開始〜終了(日本時間)をそのまま出す(roomsData.js の excelTimeOf)。並びは開始の早い順(2026-11-12・ユーザー指示)
    const t = excelTimeOf(b);
    items.push({
      room: r.name, title: b.title, start: t.start, end: t.end,
      time: t.time,
      kind: kindOfCategories(b.categories, MEETING_KINDS),
      owner: b.owner || '', // 担当者(予約したアカウント。「姓 名」)
      color: barColor(b, r.color), roomColor: r.color
    });
  }));
  items.sort(compareExcelItems);
  const dateLabel = `${today.getFullYear()}年${today.getMonth() + 1}月${today.getDate()}日(${WDAYS[today.getDay()]})`;
  // ゆめすみかの展示場の新しいフォーマット(商談場所・お客様名・時間・担当者・区分。各行は会議室の色。2026-11-05・ユーザー指示)
  const bytes = buildShowroomXlsx(dateLabel, items.map(i => ({ place: i.room, title: i.title, time: i.time, owner: i.owner, kind: i.kind, color: i.roomColor })));
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([bytes], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
  a.download = `${V_ITEM_LABEL}予約_${site.name}_${isoDate(today).replace(/-/g, '')}.xlsx`;
  a.click();
  URL.revokeObjectURL(a.href);
}

// ---- 日別ポップアップ ----

function renderDayModal() {
  if (!state.day) return '';
  const isAll = state.room === '__all';
  const rooms = vSiteRooms(state.site);
  const site = V_SITES.find(s => s.id === state.site);
  const room = isAll ? { name: `全ての${V_ITEM_LABEL}`, meta: `${rooms.length}${V_UNIT}すべての予約を表示`, color: '#5a6a7a' } : vRoomById(state.room);
  const dd = new Date(state.day.y, state.day.m, state.day.d);
  const title = `${state.day.m + 1}月${state.day.d}日(${WDAYS[dd.getDay()]}) の空き状況`;

  let slotsHtml = '';
  if (isAll) {
    const all = [];
    rooms.forEach(r => viewBookingsFor(r.id, dd, state.bookings).forEach(b => all.push({ ...b, roomName: r.name, roomColor: r.color })));
    all.sort((x, yb) => x.start.localeCompare(yb.start));
    slotsHtml = all.length ? all.map(b => slotRow({
      time: `${b.start}–${b.end}`, label: b.title, owner: b.owner, booked: true,
      bg: b.roomColor, bar: barColor(b, b.roomColor), roomLabel: b.roomName, badge: statusBadge(b) + extraBadgeHtml(b),
      editable: !!b.user && b.editable !== false, multiDay: !!b.multiDay, id: b.id, pending: !!b.pending
    })).join('') : `
      <div style="display:flex;align-items:center;gap:14px;background:#fbfcfd;border-left:6px solid #e8edf3;border-radius:8px;padding:10px 14px">
        <span style="font-size:13px;font-weight:500;color:#8a99a8">この日の予約はありません</span>
      </div>`;
  } else {
    const bks = viewBookingsFor(state.room, dd, state.bookings);
    const parts = [];
    let prevHitId = null; // 同じ予約が続く2行目以降は、日をまたぐ予約の説明文を省く
    // 予約可能時間 8:00〜23:00。30分単位のスロット表示(ユーザー指示 2026-08-22。2026-11-12 に21:00→23:00。最終スロットは 22:30–23:00)
    for (let min = 8 * 60; min < 23 * 60; min += 30) {
      const label = `${pad(Math.floor(min / 60))}:${pad(min % 60)}`;
      const slotEnd = `${pad(Math.floor((min + 30) / 60))}:${pad((min + 30) % 60)}`;
      // 区間重なり判定(ゼロ埋めHH:MMなので文字列比較でよい)
      const hit = bks.find(b => b.start < slotEnd && b.end > label);
      const showNote = !!hit && hit.id !== prevHitId;
      prevHitId = hit ? hit.id : null;
      parts.push(hit
        ? slotRow({
            time: label, label: hit.title, owner: hit.owner, booked: true,
            bg: room.color, bar: barColor(hit, room.color), roomLabel: room.name, badge: statusBadge(hit) + extraBadgeHtml(hit),
            editable: !!hit.user && hit.editable !== false, multiDay: !!hit.multiDay, showNote, id: hit.id, pending: !!hit.pending
          })
        : slotRow({ time: label, label: '空き', booked: false, start: label }));
    }
    slotsHtml = parts.join('');
  }

  return `
  <div data-overlay="day" style="position:fixed;inset:0;background:rgba(20,40,65,0.45);display:flex;align-items:center;justify-content:center;padding:24px;z-index:100">
    <div data-stop style="background:#ffffff;border-radius:16px;box-shadow:0 12px 40px rgba(15,35,60,0.3);max-width:600px;width:100%;max-height:82vh;display:flex;flex-direction:column;overflow:hidden">
      <div style="display:flex;align-items:flex-start;gap:12px;padding:20px 26px 16px;border-bottom:1px solid #e4ebf2">
        <div style="display:flex;flex-direction:column;gap:6px;min-width:0">
          <span style="display:flex;align-items:center;gap:9px">
            <span style="width:10px;height:10px;border-radius:3px;background:${room.color}"></span>
            <span style="font-size:12px;color:#6b7d8f">${esc(`${site.name} ${room.name}`)} ・ ${esc(room.meta)}</span>
          </span>
          <h3 style="margin:0;font-size:19px;font-weight:700">${esc(title)}</h3>
        </div>
        <button class="hv-close" data-close-day style="margin-left:auto;border:none;background:#f0f4f8;border-radius:8px;width:32px;height:32px;cursor:pointer;color:#6b7d8f;font-size:15px;flex-shrink:0">✕</button>
      </div>
      <div style="padding:16px 26px;overflow-y:auto;display:flex;flex-direction:column;gap:6px">${slotsHtml}</div>
      <div style="padding:14px 26px;border-top:1px solid #e4ebf2;display:flex;align-items:center;gap:10px">
        <span style="margin-left:auto;display:flex;gap:10px">
          ${!isAll ? '<button id="quick-book" class="hv-btn-primary" style="border:none;background:#1e5fa8;color:#ffffff;border-radius:8px;padding:8px 20px;cursor:pointer;font-size:13px;font-weight:700;font-family:inherit">＋ 時間を指定して予約</button>' : ''}
          <button class="hv-btn-plain" data-close-day style="border:1px solid #dfe8f0;background:#ffffff;border-radius:8px;padding:8px 20px;cursor:pointer;color:#1c2b3a;font-size:13px;font-weight:500;font-family:inherit">閉じる</button>
        </span>
      </div>
    </div>
  </div>`;
}

function slotRow(s) {
  if (s.booked) {
    return `
    <div style="display:flex;align-items:center;gap:14px;background:${s.bg};border-left:6px solid ${s.bar};border-radius:8px;padding:10px 14px${s.pending ? ';opacity:0.65' : ''}">
      <span style="display:flex;flex-direction:column;gap:2px;min-width:0">
        <span style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
          <span style="font-size:12px;font-weight:700;color:rgba(255,255,255,0.93)">${esc(s.time)}</span>
          <span style="font-size:12px;color:rgba(255,255,255,0.93)">/</span>
          <span style="font-size:12px;font-weight:700;color:#ffffff;background:rgba(255,255,255,0.18);border-radius:5px;padding:2px 8px">${esc(s.roomLabel)}</span>
          ${s.badge}
        </span>
        <span style="font-size:13px;font-weight:700;color:#ffffff">${esc(s.label)}<span style="font-weight:500;color:rgba(255,255,255,0.93)"> ・ ${esc(s.owner)}</span></span>
        ${s.editable && s.multiDay && s.showNote !== false ? '<span style="font-size:11px;color:rgba(255,255,255,0.93)">日をまたぐ予約は、この画面では時間を変更できません</span>' : ''}
      </span>
      <span style="margin-left:auto;flex-shrink:0;display:flex;gap:8px">
        ${s.editable && s.multiDay ? `
          <button class="hv-btn-danger" data-cancel-id="${esc(s.id)}" style="font-size:12px;font-weight:500;color:#a8b5c2;background:#ffffff;border:1px solid #e4eaf1;border-radius:7px;padding:5px 14px;white-space:nowrap;cursor:pointer;font-family:inherit">取消</button>` : s.editable ? `
          <button class="hv-btn-light" data-edit-id="${esc(s.id)}" style="font-size:12px;font-weight:700;color:#1e5fa8;background:#ffffff;border:1px solid #c8dcf0;border-radius:7px;padding:5px 14px;white-space:nowrap;cursor:pointer;font-family:inherit">変更</button>
          <button class="hv-btn-danger" data-cancel-id="${esc(s.id)}" style="font-size:12px;font-weight:500;color:#a8b5c2;background:#ffffff;border:1px solid #e4eaf1;border-radius:7px;padding:5px 14px;white-space:nowrap;cursor:pointer;font-family:inherit">取消</button>` : ''}
      </span>
    </div>`;
  }
  return `
  <div style="display:flex;align-items:center;gap:14px;background:#fbfcfd;border-left:6px solid #e8edf3;border-radius:8px;padding:10px 14px">
    <span style="display:flex;flex-direction:column;gap:2px;min-width:0">
      <span style="font-size:12px;font-weight:700;color:#8a99a8">${esc(s.time)}</span>
      <span style="font-size:13px;font-weight:500;color:#8a99a8">空き</span>
    </span>
    <span style="margin-left:auto;flex-shrink:0">
      <button class="hv-btn-light" data-book-start="${esc(s.start)}" style="font-size:12px;font-weight:700;color:#1e5fa8;background:#ffffff;border:1px solid #c8dcf0;border-radius:7px;padding:5px 14px;white-space:nowrap;cursor:pointer;font-family:inherit">予約する</button>
    </span>
  </div>`;
}

// ---- 予約フォーム ----

function hourOptions() {
  // 予約可能時間は 8:00〜23:00(30分刻み。2026-11-12・ユーザー指示で21:00→23:00。schedule.js と同じ)
  const opts = [];
  for (let h = 8; h <= 22; h++) { opts.push(`${pad(h)}:00`); opts.push(`${pad(h)}:30`); }
  opts.push('23:00');
  return opts;
}

/** 'HH:MM' の1時間後を返す(上限23:00)。開始時間選択時の終了時間の自動設定に使う */
function plusOneHour(hhmm) {
  const [h, m] = hhmm.split(':').map(Number);
  const total = Math.min(h * 60 + m + 60, 23 * 60);
  return `${pad(Math.floor(total / 60))}:${pad(total % 60)}`;
}

function openForm(form) {
  // 打ち合わせの区分(Outlookの分類項目)。新規は未選択。変更(origKind=null)は、一覧の読み込み後に保存済みの分類項目から決める
  if (!form.origCategories) form.origCategories = [];
  if (form.origKind === undefined) { form.origKind = ''; form.kind = ''; }
  state.form = form;
  candidates = [];
  renderModals();
  const before = MEETING_KINDS.length;
  loadMeetingKinds().then(() => {
    const f = state.form;
    if (f !== form) return; // 読み込み中に、フォームが閉じた・開き直された
    let changed = MEETING_KINDS.length !== before;
    if (f.origKind === null) {
      f.origKind = kindOfCategories(f.origCategories, MEETING_KINDS);
      f.kind = f.origKind;
      changed = true;
    }
    if (changed) renderModals();
  });
}

/** 自分の予約を変更モードで開く(カレンダーチップ・日別ポップアップ共通) */
function openEditBooking(id) {
  const bk = state.bookings.find(x => String(x.id) === String(id));
  if (!bk) return;
  const room = vRoomById(bk.room);
  state.day = null;
  openForm({
    editId: bk.id, site: room ? room.site : state.site, room: bk.room, date: bk.date,
    start: bk.start, end: bk.end, title: bk.title, content: bk.content || '',
    members: (bk.members || []).slice(), guests: bk.guests || '',
    source: bk.source || 'legacy', myEventId: bk.myEventId || null,
    origCategories: bk.categories || [], origKind: null, kind: ''
  });
}

function formError(f) {
  if (!f.room) return `${V_ITEM_LABEL}を選択してください`;
  if (f.start >= f.end) return '終了時刻は開始時刻より後にしてください';
  if (VIEW !== 'yumesumika') {
    // 吉村一建設・社用車ビューは全期間実データのみ(サンプル期間・SQLite保存なし)
    if (Auth.mode !== 'entra') return 'この画面の予約にはサインインが必要です';
  } else if (f.date <= SAMPLE_HISTORY_END) {
    // 2026-07-01〜2026-08-23はフローズンなサンプル期間のため予約操作を行わない(ユーザー指示 2026-08-21)
    return 'この期間(8月23日以前)はサンプル表示のため予約の作成・変更はできません';
  }
  // 実予約は、Exchangeが過去日時の会議室予約を処理しないため作成・変更できない
  if (useRealRooms() && (VIEW !== 'yumesumika' || f.date > SAMPLE_HISTORY_END)) {
    const todayIso = isoDate(new Date());
    const nowHHMM = `${pad(new Date().getHours())}:${pad(new Date().getMinutes())}`;
    if (f.date < todayIso || (f.date === todayIso && f.end <= nowHHMM)) {
      return '過去の日時は予約できません';
    }
  }
  return '';
}

function renderFormModal() {
  const f = state.form;
  if (!f) return '';
  const isEdit = !!f.editId;
  const site = V_SITES.find(s => s.id === (f.site || state.site));
  const room = vRoomById(f.room);
  const opts = hourOptions();
  // 開始は最後(23:00)を除く(開始23:00では終了が選べず、必ず「終了時刻は開始時刻より後に」のエラーになるため。2026-11-12)
  const selOpts = (v, list = opts) => list.map(o => `<option value="${o}" ${o === v ? 'selected' : ''}>${o}</option>`).join('');

  const target = f.isNew ? `
    <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:12px">
      <label style="display:flex;flex-direction:column;gap:5px">
        <span style="font-size:12px;font-weight:700;color:#6b7d8f">${VIEW === 'yumesumika' ? '展示場' : esc(V_SITE_LABEL)}</span>
        <select id="form-site" class="in-input">${V_SITES.map(s => `<option value="${s.id}" ${s.id === f.site ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}</select>
      </label>
      <label style="display:flex;flex-direction:column;gap:5px">
        <span style="font-size:12px;font-weight:700;color:#6b7d8f">${esc(V_ITEM_LABEL)}</span>
        <select id="form-room" class="in-input">${vSiteRooms(f.site).map(r => `<option value="${r.id}" ${r.id === f.room ? 'selected' : ''}>${esc(r.name)}</option>`).join('')}</select>
      </label>
      <label style="display:flex;flex-direction:column;gap:5px">
        <span style="font-size:12px;font-weight:700;color:#6b7d8f">日付</span>
        <input type="date" id="form-date" class="in-input" value="${esc(f.date)}">
      </label>
    </div>` : `
    <div style="display:flex;align-items:center;gap:10px;background:#f5f8fb;border-radius:9px;padding:11px 15px">
      <span style="font-size:13px;font-weight:700">${esc(site.name)} ${esc(room ? room.name : '')}</span>
      <span style="margin-left:auto;font-size:13px;color:#6b7d8f">${esc(f.date.split('-').slice(1).map(Number).join('/'))}</span>
    </div>`;

  const chips = f.members.map((mb, i) => `
    <span style="display:flex;align-items:center;gap:6px;background:#e9f1fa;border:1px solid #c8dcf0;border-radius:16px;padding:3px 10px 3px 4px">
      <span style="width:22px;height:22px;border-radius:50%;background:#4a7fc0;color:#ffffff;display:flex;align-items:center;justify-content:center;font-size:11px;font-weight:700">${esc(mb.name.charAt(0))}</span>
      <span style="font-size:12px;font-weight:500;color:#1c2b3a">${esc(mb.name)}</span>
      <button data-rm-member="${i}" style="border:none;background:transparent;cursor:pointer;color:#6b7d8f;font-size:11px;padding:0 2px">✕</button>
    </span>`).join('');

  return `
  <div data-overlay="form" style="position:fixed;inset:0;background:rgba(20,40,65,0.5);display:flex;align-items:center;justify-content:center;padding:24px;z-index:110">
    <div data-stop style="background:#ffffff;border-radius:16px;box-shadow:0 12px 40px rgba(15,35,60,0.3);max-width:520px;width:100%;max-height:88vh;display:flex;flex-direction:column;overflow:hidden">
      <div style="display:flex;align-items:center;gap:12px;padding:20px 26px;border-bottom:1px solid #e4ebf2">
        <h3 style="margin:0;font-size:17px;font-weight:700">${isEdit ? '予約を変更' : `${V_ITEM_LABEL}を予約`}</h3>
        <button class="hv-close" data-close-form style="margin-left:auto;border:none;background:#f0f4f8;border-radius:8px;width:32px;height:32px;cursor:pointer;color:#6b7d8f;font-size:15px;flex-shrink:0">✕</button>
      </div>
      <div style="padding:20px 26px;display:flex;flex-direction:column;gap:14px;overflow-y:auto">
        ${target}
        <label style="display:flex;flex-direction:column;gap:5px">
          <span style="font-size:12px;font-weight:700;color:#6b7d8f">件名/お客様名</span>
          <input id="form-title" class="in-input" value="${esc(f.title)}" placeholder="例: 営業企画 定例MTG">
        </label>
        <label style="display:flex;flex-direction:column;gap:5px">
          <span style="font-size:12px;font-weight:700;color:#6b7d8f">内容(任意)</span>
          <textarea id="form-content" class="in-input" rows="3" placeholder="打合せの目的・議題など" style="resize:vertical">${esc(f.content)}</textarea>
        </label>
        <div style="display:flex;gap:12px;align-items:flex-end">
          <label style="display:flex;flex-direction:column;gap:5px;flex:1">
            <span style="font-size:12px;font-weight:700;color:#6b7d8f">開始</span>
            <select id="form-start" class="in-input">${selOpts(f.start, opts.slice(0, -1))}</select>
          </label>
          <span style="font-size:14px;color:#8a99a8;padding-bottom:10px">〜</span>
          <label style="display:flex;flex-direction:column;gap:5px;flex:1">
            <span style="font-size:12px;font-weight:700;color:#6b7d8f">終了</span>
            <select id="form-end" class="in-input">${selOpts(f.end)}</select>
          </label>
        </div>
        ${meetingKindVisible(VIEW, f.kind) ? meetingKindFieldHtml('form-kind', f.kind) : ''}
        <div style="display:flex;flex-direction:column;gap:5px;position:relative">
          <span style="display:flex;align-items:center;gap:8px">
            <span style="font-size:12px;font-weight:700;color:#6b7d8f">社内メンバー</span>
            ${Auth.mode === 'entra'
              ? ''
              : '<span style="font-size:10px;font-weight:700;color:#8a6d1f;background:#f7f0dc;border-radius:4px;padding:1px 7px">サンプル表示</span>'}
          </span>
          ${f.members.length ? `<div style="display:flex;flex-wrap:wrap;gap:6px;padding:2px 0">${chips}</div>` : ''}
          <input id="member-input" class="in-input" placeholder="${Auth.mode === 'entra' ? '名前・メールで検索' : '名前・部署・メールで検索'}" autocomplete="off">
          <div id="member-cands" style="position:absolute;top:100%;left:0;right:0;z-index:10"></div>
        </div>
        <label style="display:flex;flex-direction:column;gap:5px">
          <span style="font-size:12px;font-weight:700;color:#6b7d8f">外部参加者(任意)</span>
          <input id="form-guests" class="in-input" value="${esc(f.guests)}" placeholder="例: ○○商事 山田様 2名">
        </label>
        <span id="form-error" style="font-size:12px;color:#c05a5a">${formError(f)}</span>
      </div>
      <div style="padding:16px 26px;border-top:1px solid #e4ebf2;display:flex;gap:10px;align-items:center">
        ${isEdit ? '<button id="form-delete" class="hv-btn-danger" style="border:1px solid #f0d5d5;background:#fbeeee;color:#c05a5a;font-weight:500;border-radius:9px;padding:10px 16px;font-size:13px;cursor:pointer;font-family:inherit">この予約を取消</button>' : ''}
        <span style="margin-left:auto;display:flex;gap:10px">
          <button class="hv-btn-plain" data-close-form style="border:1px solid #dfe8f0;background:#ffffff;color:#6b7d8f;font-weight:500;border-radius:9px;padding:10px 18px;font-size:13px;cursor:pointer;font-family:inherit">キャンセル</button>
          <button id="form-submit" class="hv-btn-primary" style="border:none;background:#1e5fa8;color:#ffffff;font-weight:700;border-radius:9px;padding:10px 24px;font-size:13px;cursor:pointer;font-family:inherit">${isEdit ? '変更を保存' : '予約する'}</button>
        </span>
      </div>
    </div>
  </div>`;
}

function renderCandidates() {
  const box = document.getElementById('member-cands');
  if (!box) return;
  if (!candidates.length) { box.innerHTML = ''; return; }
  box.innerHTML = `
  <div style="background:#ffffff;border:1px solid #dfe8f0;border-radius:10px;box-shadow:0 6px 20px rgba(15,35,60,0.15);overflow:hidden;margin-top:4px">
    ${candidates.map((c, i) => `
      <button class="hv-cand" data-add-member="${i}" style="display:flex;align-items:center;gap:10px;width:100%;border:none;background:transparent;padding:9px 14px;cursor:pointer;text-align:left;font-family:inherit;${i < candidates.length - 1 ? 'border-bottom:1px solid #f2f5f9;' : ''}">
        <span style="width:26px;height:26px;border-radius:50%;background:#4a7fc0;color:#ffffff;display:flex;align-items:center;justify-content:center;font-size:12px;font-weight:700;flex-shrink:0">${esc(c.name.charAt(0))}</span>
        <span style="display:flex;flex-direction:column;line-height:1.35;min-width:0">
          <span style="font-size:13px;font-weight:500;color:#1c2b3a">${esc(c.name)}</span>
          <span style="font-size:11px;color:#6b7d8f">${c.dept ? `${esc(c.dept)} ・ ` : ''}${esc(c.email)}</span>
        </span>
      </button>`).join('')}
  </div>`;
  box.querySelectorAll('[data-add-member]').forEach(b => b.addEventListener('click', () => {
    const c = candidates[Number(b.dataset.addMember)];
    if (!state.form.members.some(m => m.email === c.email)) state.form.members.push(c);
    candidates = [];
    renderModals();
  }));
}

// searchMembers() は common.js で定義(schedule.js の参加者選択と共用)

let searchTimer = null;
function bindFormEvents(root) {
  const f = state.form;
  const on = (id, ev, fn) => { const el = root.querySelector('#' + id); if (el) el.addEventListener(ev, fn); };

  on('form-site', 'change', e => { f.site = e.target.value; f.room = (vSiteRooms(f.site)[0] || {}).id || ''; renderModals(); });
  on('form-room', 'change', e => { f.room = e.target.value; updateFormError(); });
  on('form-date', 'change', e => { f.date = e.target.value; });
  on('form-title', 'input', e => { f.title = e.target.value; });
  on('form-content', 'input', e => { f.content = e.target.value; });
  on('form-guests', 'input', e => { f.guests = e.target.value; });
  on('form-start', 'change', e => {
    f.start = e.target.value;
    f.end = plusOneHour(f.start); // 終了時間を開始+1時間に自動設定(ユーザー指示 2026-08-22)
    renderModals(); // 終了時間セレクトの表示を更新
  });
  on('form-end', 'change', e => { f.end = e.target.value; updateFormError(); });

  on('member-input', 'input', e => {
    const q = e.target.value.trim();
    clearTimeout(searchTimer);
    if (!q) { searchSeq++; candidates = []; renderCandidates(); return; } // 空にしたら、走っている検索の応答も捨てる
    searchTimer = setTimeout(async () => {
      const mySeq = ++searchSeq;
      try {
        const found = (await searchMembers(q))
          .filter(c => !f.members.some(m => m.email === c.email) && c.email !== ME.email);
        if (mySeq !== searchSeq) return; // 入力中に別の検索が走った場合、古い結果は捨てる
        candidates = found;
        renderCandidates();
      } catch { if (mySeq === searchSeq) { candidates = []; renderCandidates(); } /* 検索失敗時は候補を出さない(新しい検索があれば、そちらを優先) */ }
    }, 180);
  });

  root.querySelectorAll('[data-rm-member]').forEach(b => b.addEventListener('click', () => {
    f.members.splice(Number(b.dataset.rmMember), 1);
    renderModals();
  }));

  on('form-kind', 'change', e => { f.kind = e.target.value; });
  on('form-submit', 'click', submitForm);
  on('form-delete', 'click', async () => {
    if (f.source === 'graph') {
      if (!confirm(`この予約を取消しますか?(${V_ITEM_LABEL}や参加者には取消の通知が送られます)`)) return;
      try {
        const token = await Auth.getGraphToken(['Calendars.ReadWrite']);
        const res = await fetch(`https://graph.microsoft.com/v1.0/me/events/${f.myEventId}`, {
          method: 'DELETE', headers: { Authorization: `Bearer ${token}` }
        });
        if (!res.ok && res.status !== 404) throw new Error(`削除に失敗しました(HTTP ${res.status})`);
        state.form = null;
        await loadBookings();
        render();
      } catch (err) { alert(err.message || String(err)); }
      return;
    }
    if (!confirm('この予約を取消しますか?')) return;
    try {
      await api(`/api/bookings/${f.editId}`, { method: 'DELETE' });
      state.form = null;
      await loadBookings();
      render();
    } catch (err) { alert(err.message); }
  });
}

function updateFormError() {
  const el = document.getElementById('form-error');
  if (el && state.form) el.textContent = formError(state.form);
}

async function submitForm() {
  const f = state.form;
  const err = formError(f) || (!f.title.trim() ? '件名/お客様名を入力してください' : '');
  if (err) {
    const el = document.getElementById('form-error');
    if (el) el.textContent = err;
    return;
  }
  // 吉村一建設・社用車ビューは常に実予約(devモードはformErrorで既にブロック済み)。
  // ゆめすみかビューはentraモードかつ8/24以降のみ実予約
  const isReal = useRealRooms() && (VIEW !== 'yumesumika' || f.date > SAMPLE_HISTORY_END);
  if (isReal) await submitRealForm(f);
  else await submitLegacyForm(f);
}

/** 保存後は対象の拠点・会議室・月へ切り替えて結果を表示する(モーダルは閉じる) */
function afterSaveSwitchTo(f) {
  const room = vRoomById(f.room);
  state.site = room ? room.site : state.site;
  state.room = f.room;
  const [yy, mm] = f.date.split('-').map(Number);
  state.ym = { y: yy, m: mm - 1 };
  state.week = null; state.day = null; state.form = null;
}

/** サンプル・旧データ(SQLite保存)の作成・変更 */
async function submitLegacyForm(f) {
  const payload = {
    room: f.room, date: f.date, start: f.start, end: f.end,
    title: f.title, content: f.content, members: f.members, guests: f.guests
  };
  try {
    if (f.editId) await api(`/api/bookings/${f.editId}`, { method: 'PUT', body: payload });
    else await api('/api/bookings', { method: 'POST', body: payload });
    afterSaveSwitchTo(f);
    await loadBookings();
    render();
  } catch (e2) {
    const el = document.getElementById('form-error');
    if (el) el.textContent = e2.message;
  }
}

/** 2026-08-24以降の実予約(Exchange連携)の作成・変更。schedule.jsのsubmitCreateFormと同じ方式 */
async function submitRealForm(f) {
  const errEl = document.getElementById('form-error');
  const submitBtn = document.getElementById('form-submit');
  submitBtn.disabled = true;
  submitBtn.textContent = f.editId ? '保存中…' : '作成中…';

  const room = vRoomById(f.room);
  const site = V_SITES.find(s => s.id === room.site);
  try {
    // 重複の事前チェック(最新状況を取り直して判定)。変更時は自分の元の枠を重複扱いしない
    submitBtn.textContent = '空き状況を確認中…';
    const { rows: busyRows } = await fetchRealRoomBookings([room], f.date, f.date);
    const isOwnOriginalSlot = b => f.myEventId && b.myEventId === f.myEventId;
    // 日をまたぐ予約は、予約する日の範囲(0:00〜24:00)に切り詰めてから比べる(前日22:00〜今日8:00の予約 → 00:00–08:00。2026-11-11)
    const conflict = busyRows
      // 元の開始・終了(startAt)を持たない行は、従来どおりその日の行だけを比べる(黙って重複チェックから外さないため)
      .map(b => ({ b, t: b.startAt ? clipToDay(b.startAt, b.endAt, f.date) : (b.date === f.date ? { start: b.start, end: b.end } : null) }))
      .find(({ b, t }) => t && t.start < f.end && t.end > f.start && !isOwnOriginalSlot(b));
    if (conflict) {
      throw new Error(`この時間帯は既に予約があります(${conflict.t.start}–${conflict.t.end})。別の時間帯または${V_ITEM_LABEL}を選択してください`);
    }
    submitBtn.textContent = f.editId ? '保存中…' : '作成中…';

    const token = await Auth.getGraphToken(['Calendars.ReadWrite', 'Calendars.ReadWrite.Shared']);
    const attendees = f.members.map(m => ({ emailAddress: { address: m.email }, type: 'required' }));
    // 会議室は実際のExchangeリソースの出席者として追加する(サンプルではなく本物の予約)
    attendees.push({ emailAddress: { address: room.email, name: `${site.name} ${room.name}` }, type: 'resource' });

    const body = {
      subject: f.title.trim(),
      start: { dateTime: `${f.date}T${f.start}:00`, timeZone: 'Tokyo Standard Time' },
      end: { dateTime: `${f.date}T${f.end}:00`, timeZone: 'Tokyo Standard Time' },
      attendees
    };
    // locationEmailAddressで会議室本体と紐づける(文字列だけだと自動承諾時に場所が二重表記になる。schedule.jsと同じ対策)
    const loc = { displayName: `${site.name} ${room.name}`, locationEmailAddress: room.email, locationType: 'conferenceRoom' };
    body.location = loc;
    body.locations = [loc];
    const bodyText = encodeEventBody(f.content, f.guests);
    if (bodyText || f.myEventId) body.body = { contentType: 'text', content: bodyText };

    // 打ち合わせの区分: 新規は選んだときだけ、変更は区分を変えたときだけ、分類項目を送る(ほかの分類項目は残す)
    if (f.myEventId ? (f.origKind !== null && f.kind !== f.origKind) : !!f.kind) body.categories = categoriesWithKind(f.origCategories, MEETING_KINDS, f.kind);

    const url = f.myEventId
      ? `https://graph.microsoft.com/v1.0/me/events/${f.myEventId}`
      : 'https://graph.microsoft.com/v1.0/me/events';
    const res = await fetch(url, {
      method: f.myEventId ? 'PATCH' : 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    });
    if (!res.ok) {
      const err = await res.json().catch(() => null);
      throw new Error(err?.error?.message || `予定の${f.myEventId ? '変更' : '作成'}に失敗しました(HTTP ${res.status})`);
    }

    afterSaveSwitchTo(f);
    await loadBookings(); // 直後の取得で「承諾待ち」として即座に表示させる
    render();
    scheduleDelayedRefresh(); // 会議室側の自動承諾反映(数秒〜数十秒)を待って再取得し、確定表示に切り替える
  } catch (e) {
    errEl.textContent = e.message || String(e);
    submitBtn.disabled = false;
    submitBtn.textContent = f.editId ? '変更を保存' : '予約する';
  }
}

/** 会議室側の自動承諾/辞退の反映待ちで、少し時間を置いて再取得する(モーダルが開いていれば見送る) */
function scheduleDelayedRefresh() {
  const refresh = () => loadBookings().then(ok => { if (ok && !state.form) renderCalendar(); }).catch(() => {});
  setTimeout(refresh, 2500);
  setTimeout(refresh, 8000);
}

// ---- モーダルの描画・イベント ----

function renderModals() {
  const root = document.getElementById('modal-root');
  root.innerHTML = renderDayModal() + renderFormModal();

  root.querySelectorAll('[data-stop]').forEach(el => el.addEventListener('click', e => e.stopPropagation()));
  const dayOverlay = root.querySelector('[data-overlay="day"]');
  if (dayOverlay) dayOverlay.addEventListener('click', () => { state.day = null; renderModals(); });
  const formOverlay = root.querySelector('[data-overlay="form"]');
  if (formOverlay) formOverlay.addEventListener('click', () => { state.form = null; renderModals(); });
  root.querySelectorAll('[data-close-day]').forEach(b => b.addEventListener('click', () => { state.day = null; renderModals(); }));
  root.querySelectorAll('[data-close-form]').forEach(b => b.addEventListener('click', () => { state.form = null; renderModals(); }));

  // 日別ポップアップ内の操作(30分単位のスロットから予約。終了は開始+1時間を自動設定)
  root.querySelectorAll('[data-book-start]').forEach(b => b.addEventListener('click', () => {
    const start = b.dataset.bookStart;
    const d = state.day;
    openForm({
      site: state.site, room: state.room, date: isoDate(new Date(d.y, d.m, d.d)),
      start, end: plusOneHour(start), title: '', content: '', members: [], guests: ''
    });
  }));
  root.querySelectorAll('[data-cancel-id]').forEach(b => b.addEventListener('click', async () => {
    const row = state.bookings.find(x => String(x.id) === String(b.dataset.cancelId));
    // 日をまたぐ予約は、行にはその日の分の時刻しか出ないため、予約全体(元の時間帯)が取り消されることを確認の文に出す(2026-11-12)
    const startDay = row && row.startAt ? String(row.startAt).slice(0, 10) : '';
    const onStart = startDay ? bookingOnDay(row, startDay) : null; // 表示と同じ判定(開始日の翌日にもかかる=日をまたぐ)
    const md = s => `${Number(s.slice(5, 7))}/${Number(s.slice(8, 10))} ${s.slice(11, 16)}`;
    const span = onStart && onStart.multiDay ? `${md(String(row.startAt))}〜${md(String(row.endAt))}` : '';
    const msg = span
      ? `この予約(${span})全体を取消しますか?日をまたぐ予約は、すべての日の分が取り消されます(${V_ITEM_LABEL}や参加者には取消の通知が送られます)`
      : row && row.source === 'graph' ? `この予約を取消しますか?(${V_ITEM_LABEL}や参加者には取消の通知が送られます)` : 'この予約を取消しますか?';
    if (!confirm(msg)) return;
    try {
      if (row && row.source === 'graph') {
        const token = await Auth.getGraphToken(['Calendars.ReadWrite']);
        const res = await fetch(`https://graph.microsoft.com/v1.0/me/events/${row.myEventId}`, {
          method: 'DELETE', headers: { Authorization: `Bearer ${token}` }
        });
        if (!res.ok && res.status !== 404) throw new Error(`削除に失敗しました(HTTP ${res.status})`);
      } else {
        await api(`/api/bookings/${b.dataset.cancelId}`, { method: 'DELETE' });
      }
      await loadBookings();
      render();
      renderModals();
    } catch (err) { alert(err.message || String(err)); }
  }));
  root.querySelectorAll('[data-edit-id]').forEach(b => b.addEventListener('click', () => {
    openEditBooking(b.dataset.editId);
  }));

  const formRoot = root.querySelector('[data-overlay="form"]');
  if (formRoot) bindFormEvents(formRoot);
}

// ---- 実データ(Exchange)連携。2026-08-24以降・entraモードのみ有効 ----

/** 'YYYY-MM-DD' の翌日を返す */
function nextIsoDate(iso) {
  const [y, m, d] = iso.split('-').map(Number);
  return isoDate(new Date(y, m - 1, d + 1));
}

/** 新規予約フォームの初期日付。ゆめすみかビューで今日がサンプル期間中(〜8/23)なら実予約可能な直近日(8/24)に補正する */
function defaultBookableDate() {
  const todayIso = isoDate(new Date());
  if (VIEW === 'yumesumika' && todayIso >= SAMPLE_HISTORY_START && todayIso <= SAMPLE_HISTORY_END) return nextIsoDate(SAMPLE_HISTORY_END);
  return todayIso;
}

/** カレンダーの表示範囲(前月末〜翌月頭の余白日を含む42枠。buildCellsと同じ範囲) */
function gridRange() {
  const cells = buildCells();
  return { from: isoDate(cells[0]), to: isoDate(cells[cells.length - 1]) };
}

/** fetch + @odata.nextLink 追従(最大5ページ)。GraphのcalendarViewは既定10件/ページのため必須 */
async function graphGetAll(url, token) {
  let all = [];
  let next = url;
  for (let i = 0; i < 5 && next; i++) {
    const res = await fetch(next, {
      headers: { Authorization: `Bearer ${token}`, Prefer: 'outlook.timezone="Tokyo Standard Time", odata.maxpagesize=200' }
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    all = all.concat(data.value || []);
    next = data['@odata.nextLink'] || null;
  }
  return all;
}

/** 終日・複数日の予定はendを'24:00'にクランプする(そのままだと00:00–00:00表示になるため) */
function clampEventTimes(ev) {
  const startDate = ev.start.dateTime.slice(0, 10);
  const endDate = ev.end.dateTime.slice(0, 10);
  const start = ev.start.dateTime.slice(11, 16);
  let end = ev.end.dateTime.slice(11, 16);
  if (ev.isAllDay || endDate > startDate) end = '24:00';
  return { date: startDate, start, end };
}

/** Graphのattendeesから「社内メンバー」欄を再構成する(会議室・自分自身を除外) */
function attendeesToMembers(attendees, myEmail) {
  const roomEmails = new Set([...ROOMS, ...YOSHIMURA_ROOMS, ...CARS].map(r => r.email.toLowerCase())); // いずれのマスタの会議室・社用車も社内メンバー欄から除外する
  return (attendees || [])
    .filter(a => a.type !== 'resource')
    .map(a => ({ email: (a.emailAddress && a.emailAddress.address) || '', name: (a.emailAddress && a.emailAddress.name) || '' }))
    .filter(a => a.email && !roomEmails.has(a.email.toLowerCase()) && !sameEmail(a.email, myEmail));
}

/** 自分の予定表から会議室を出席者に含む予定を取得し、iCalUId+開始時刻をキーにしたMapを返す。
    会議室側のcalendarViewで取れるIDは会議室メールボックス側のコピーのIDで /me/events/{id} には
    使えないため、自分のコピーのID(myEventId)をここで別途取得して突き合わせる。 */
async function fetchMyRoomEvents(from, to, token) {
  const myEmail = (ME && ME.email) || '';
  const url = 'https://graph.microsoft.com/v1.0/me/calendarView' +
    `?startDateTime=${encodeURIComponent(from + 'T00:00:00+09:00')}` +
    `&endDateTime=${encodeURIComponent(to + 'T23:59:59+09:00')}` +
    '&$select=id,iCalUId,subject,start,end,attendees,body,isAllDay,type,isOrganizer,categories&$orderby=start/dateTime&$top=200';
  const events = await graphGetAll(url, token);
  const map = new Map();
  events.forEach(ev => {
    const roomAttendee = (ev.attendees || []).find(a => a.type === 'resource');
    if (!roomAttendee || !ev.iCalUId) return;
    const roomEmail = (roomAttendee.emailAddress && roomAttendee.emailAddress.address) || '';
    const room = V_ROOMS.find(r => sameEmail(r.email, roomEmail));
    if (!room) return;
    const { date, start, end } = clampEventTimes(ev);
    const key = `${ev.iCalUId}|${ev.start.dateTime.slice(0, 16)}`;
    const decoded = decodeEventBody(ev.body && ev.body.contentType === 'text' ? ev.body.content : '');
    map.set(key, {
      id: ev.id, roomId: room.id, isOrganizer: !!ev.isOrganizer, type: ev.type,
      date, start, end, startAt: ev.start.dateTime, endAt: ev.end.dateTime, title: ev.subject || '(件名なし)',
      members: attendeesToMembers(ev.attendees, myEmail),
      content: decoded.content, guests: decoded.guests, categories: ev.categories || [],
      roomResponse: (roomAttendee.status && roomAttendee.status.response) || 'none'
    });
  });
  return map;
}

/** 指定会議室群の指定期間の実予約(Exchange)を取得する。会議室ごとにtry/catchし、
    失敗した会議室は空扱い+errorsに名前を記録する(1室の失敗で全体を壊さない)。
    自分が作成直後で会議室側にまだ反映されていない予約は「承諾待ち」として別途表示する。 */
async function fetchRealRoomBookings(rooms, from, to) {
  if (!useRealRooms() || !rooms.length) return { rows: [], errors: [] };

  const token = await Auth.getGraphToken(['Calendars.ReadWrite', 'Calendars.ReadWrite.Shared']);
  const mine = await fetchMyRoomEvents(from, to, token).catch(() => new Map());

  const errors = [];
  const perRoom = await Promise.all(rooms.map(async room => {
    try {
      const url = `https://graph.microsoft.com/v1.0/users/${encodeURIComponent(room.email)}/calendarView` +
        `?startDateTime=${encodeURIComponent(from + 'T00:00:00+09:00')}` +
        `&endDateTime=${encodeURIComponent(to + 'T23:59:59+09:00')}` +
        '&$select=id,iCalUId,subject,start,end,organizer,type,isAllDay&$orderby=start/dateTime&$top=200';
      const events = await graphGetAll(url, token);
      return events.map(ev => {
        const { date, start, end } = clampEventTimes(ev);
        const key = `${ev.iCalUId}|${ev.start.dateTime.slice(0, 16)}`;
        const mineEv = mine.get(key);
        return {
          id: `graph:${room.id}:${ev.id}`, source: 'graph',
          room: room.id, date, start, end,
          // 元の開始・終了(日本時間)。日をまたぐ予約を、予約する日の範囲に切り詰めて重複チェックするため
          startAt: ev.start.dateTime, endAt: ev.end.dateTime,
          title: ev.subject || '(件名なし)',
          owner: (ev.organizer && ev.organizer.emailAddress && ev.organizer.emailAddress.name) || '',
          owner_email: (ev.organizer && ev.organizer.emailAddress && ev.organizer.emailAddress.address) || '',
          members: (mineEv && mineEv.members) || [],
          content: (mineEv && mineEv.content) || '',
          guests: (mineEv && mineEv.guests) || '',
          categories: (mineEv && mineEv.categories) || [],
          myEventId: (mineEv && mineEv.id) || null,
          editable: !!(mineEv && mineEv.id && mineEv.isOrganizer && ev.type === 'singleInstance')
        };
      });
    } catch (e) {
      console.error(`会議室「${room.name}」の予約取得に失敗しました`, e);
      errors.push(room.name);
      return [];
    }
  }));
  const rows = perRoom.flat();

  // 会議室側にまだ反映されていない自分の予約(承諾待ち)を追加する。既に反映済みのものと重複しないようにする
  const seenKeys = new Set(rows.map(r => `${r.room}|${r.date}|${r.start}|${r.end}`));
  const roomIdSet = new Set(rooms.map(r => r.id));
  const pending = [];
  mine.forEach(mineEv => {
    if (!roomIdSet.has(mineEv.roomId)) return;
    if (seenKeys.has(`${mineEv.roomId}|${mineEv.date}|${mineEv.start}|${mineEv.end}`)) return;
    pending.push({
      id: `pending:${mineEv.id}`, source: 'graph',
      room: mineEv.roomId, date: mineEv.date, start: mineEv.start, end: mineEv.end,
      startAt: mineEv.startAt, endAt: mineEv.endAt,
      title: mineEv.title, owner: (ME && ME.name) || '', owner_email: (ME && ME.email) || '',
      members: mineEv.members, content: mineEv.content, guests: mineEv.guests, categories: mineEv.categories, myEventId: mineEv.id,
      editable: mineEv.isOrganizer && mineEv.type === 'singleInstance',
      pending: true, declined: mineEv.roomResponse === 'declined'
    });
  });

  // 予約者・メンバーの名前を「姓 名」にする(2026-11-05・ユーザー指示)。取得できない人は、予定にある表示名のまま
  const all = rows.concat(pending);
  const names = await resolveFullNames(all.flatMap(r => [r.owner_email, ...(r.members || []).map(m => m.email)]));
  const nameOf = (email, fallback) => names.get(String(email || '').toLowerCase()) || fallback;
  const doneMembers = new Set(); // 同じ予定のメンバー配列が複数の行で共有されるため、1回だけ置き換える
  all.forEach(r => {
    r.owner = nameOf(r.owner_email, r.owner);
    if (r.members && !doneMembers.has(r.members)) { doneMembers.add(r.members); r.members.forEach(m => { m.name = nameOf(m.email, m.name); }); }
  });
  return { rows: all, errors };
}

/** 拠点別の「今どういう状態か」の説明文(実データ・サンプルの区別を必ず示す。CLAUDE.mdルール4) */
function calendarFooterHtml() {
  const today = new Date();
  const modeNote = VIEW !== 'yumesumika'
    ? (Auth.mode === 'entra'
      ? '実際の予約状況を表示しています(件名・主催者を表示)。'
      : 'サインインすると予約状況が表示されます。')
    : useRealRooms()
    ? '7/1〜8/23はサンプル表示(操作不可)。8/24以降は実際の予約です(件名・主催者を表示)。'
    : (Auth.mode === 'entra'
      ? '7/1〜8/23はサンプル表示(操作不可)。8/24以降はEntra IDでのサインイン後に実データ連携が有効になります。'
      : 'デザインサンプル表示です(Entra IDでサインインすると8/24以降が実データになります)。');
  const errorNote = (state.realErrors && state.realErrors.length)
    ? `<div style="width:100%;font-size:12px;color:#c05a5a;background:#fbeeee;border-radius:6px;padding:6px 10px">一部の${V_ITEM_LABEL}の予約を取得できませんでした(${esc(state.realErrors.join('、'))})。管理者に${V_ITEM_LABEL}カレンダーの参照権限(Reviewer)の付与を依頼してください。</div>`
    : '';
  return `
    <div style="padding:12px 20px;display:flex;align-items:center;gap:10px;flex-wrap:wrap">
      <span style="font-size:12px;color:#8a99a8">左端の「第N週」ボタンでその週だけを表示できます。${esc(modeNote)}</span>
      <span style="margin-left:auto;font-size:12px;color:#8a99a8">最終同期 ${pad(today.getHours())}:${pad(today.getMinutes())}</span>
      ${errorNote}
    </div>`;
}

// ---- 初期化 ----

function mergeBookings() {
  state.bookings = state.legacy.concat(state.real);
}

let loadSeq = 0;

/** サンプル・旧データ(SQLite)+ 実予約(Exchange。entraモードかつ8/24以降のみ)を取得する。
    連続クリック等で追い越された古い呼び出しの結果は捨てる(戻り値falseで判定)。 */
async function loadBookings() {
  const seq = ++loadSeq;
  const { from, to } = gridRange();
  let legacyPromise, realPromise;
  if (VIEW !== 'yumesumika') {
    // 吉村一建設・社用車ビュー: サンプル・SQLite保存は使わず、全期間を実データ(Exchange)から取得
    legacyPromise = Promise.resolve([]);
    realPromise = useRealRooms()
      ? fetchRealRoomBookings(vSiteRooms(state.site), from, to)
      : Promise.resolve({ rows: [], errors: [] });
  } else {
    const legacyUrl = useRealRooms() ? `/api/bookings?from=2000-01-01&to=${SAMPLE_HISTORY_END}` : '/api/bookings';
    const rooms = (useRealRooms() && to > SAMPLE_HISTORY_END) ? vSiteRooms(state.site) : [];
    const realFrom = from > SAMPLE_HISTORY_END ? from : nextIsoDate(SAMPLE_HISTORY_END);
    legacyPromise = api(legacyUrl);
    realPromise = rooms.length ? fetchRealRoomBookings(rooms, realFrom, to) : Promise.resolve({ rows: [], errors: [] });
  }

  const [legacy, real] = await Promise.all([legacyPromise, realPromise]);
  if (seq !== loadSeq) return false; // 追い越された古い結果は捨てる
  state.legacy = legacy;
  state.real = real.rows;
  state.realErrors = real.errors;
  mergeBookings();
  return true;
}

/** 拠点・月の切り替え時: 即座に再描画しつつ、裏で最新データを取得してカレンダーだけ差し替える
    (render()全体だとフォームモーダルが開いていた場合に消えてしまうため) */
function navigate() {
  render();
  loadBookings().then(ok => { if (ok && !state.form) renderCalendar(); }).catch(() => {});
}

function render() {
  renderSiteTabs();
  renderRoomTabs();
  renderCalendar();
  renderModals();
}

// 自動リフレッシュ(共通方針: 2分間隔・モーダル表示中と非表示タブはスキップ・差分があるときだけ静かに差し替え)
async function autoRefresh() {
  if (state.day || state.form || document.hidden) return;
  try {
    const prev = JSON.stringify(state.bookings);
    const ok = await loadBookings();
    if (!ok || state.day || state.form) return; // 取得中にモーダルが開いたら描き替えない(次回に反映)
    if (JSON.stringify(state.bookings) !== prev) render();
  } catch { /* 自動更新の失敗は静かに無視(次回に再試行) */ }
}

(async function init() {
  try {
    // ビューに応じてページタイトルを切り替える
    const viewPageTitle = VIEW === 'yoshimura' ? '吉村一建設 会議室予約' : VIEW === 'cars' ? '社用車予約' : null;
    if (viewPageTitle) {
      const titleEl = document.getElementById('page-title');
      if (titleEl) titleEl.textContent = viewPageTitle;
      document.title = `${viewPageTitle} - 吉村一建設 ポータル`;
    }
    ME = await Auth.init();
    await loadBookings();
    render();

    setInterval(autoRefresh, 2 * 60 * 1000);
  } catch (e) {
    console.error(e);
    document.getElementById('calendar-card').innerHTML =
      `<div style="padding:24px;font-size:13px;color:#c05a5a">読み込みに失敗しました: ${esc(e.message || e)}</div>`;
  }
})();
