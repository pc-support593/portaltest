// 管理画面: お知らせ / 全社スケジュール / 業務システムリンク(旧クイックリンク) の CRUD
// データはサーバー(SQLite)に保存され、ポータルトップに即時反映される。
'use strict';

// 一覧(お知らせ・全社スケジュール・業務システムリンク・社内規程)の2列目(名称・タイトル等)の幅。全角30文字が余裕を持って入る幅(13px×30=390px+余白。実測: 30文字=400px・31文字=403px)。
// 残りの幅を3列目(リンク先URL・補足等)に使う(2026-10-09・ユーザー指示。以前は2列目が余白をすべて使い、3列目は150px固定でURLが読めなかった)
const COL2_WIDTH = 410;

// 全社スケジュールの表示対象グループ(一覧に出す注記。'both'は注記なし)
const SCOPE_LABEL = { sunday_off: '【日曜定休のみ】', wednesday_off: '【水曜定休のみ】' };

// 本文(body)の最大文字数。お知らせ・全社スケジュールで共通(2026-10-08・ユーザー指示で500→2000に変更。
// server.js の pickFields() 側の上限とあわせて変更すること)
const BODY_MAX_LEN = 2000;

// 添付ファイル(お知らせ・全社スケジュール。2026-10-08・ユーザー指示: 1件につき3つまで・1ファイル10MBまで)。
// 上限・許可する種類は server.js の ATTACH_* と合わせること(サーバー側でも検査される)
const ATTACH_MAX_COUNT = 3;
const ATTACH_MAX_BYTES = 10 * 1024 * 1024;
const ATTACH_EXTS = ['pdf', 'png', 'jpg', 'jpeg', 'gif', 'docx', 'xlsx', 'pptx'];

/** 編集モーダルの「添付ファイル」欄。登録済み(draft.attachments)と、これから追加するファイル(draft.newFiles)を並べる */
function attachBlockHtml(d) {
  const saved = d.attachments || [];
  const added = d.newFiles || [];
  const room = ATTACH_MAX_COUNT - saved.length - added.length;
  const row = (icon, name, size, btn) => `
    <div style="display:flex;align-items:center;gap:8px;border:1px solid #e4eaf1;border-radius:8px;padding:7px 10px;font-size:13px">
      <span>${icon}</span><span style="min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(name)}</span>
      <span style="margin-left:auto;font-size:11px;color:#8a99a8;white-space:nowrap">${esc(fmtFileSize(size))}</span>${btn}
    </div>`;
  return `
        <div style="display:flex;flex-direction:column;gap:8px">
          <span style="font-size:12px;font-weight:700;color:#6b7d8f">添付ファイル(${ATTACH_MAX_COUNT}つまで・1つ${ATTACH_MAX_BYTES / 1024 / 1024}MBまで。PDF・画像・Word・Excel・PowerPoint)</span>
          ${saved.map((a, i) => row('📎', a.name, a.size,
            `<button type="button" data-del-saved="${i}" class="hv-btn-danger" style="border:1px solid #e4eaf1;background:#ffffff;border-radius:7px;padding:3px 10px;cursor:pointer;color:#a8b5c2;font-size:12px;font-family:inherit">削除</button>`)).join('')}
          ${added.map((f, i) => row('🆕', f.name, f.size,
            `<button type="button" data-del-new="${i}" class="hv-btn-danger" style="border:1px solid #e4eaf1;background:#ffffff;border-radius:7px;padding:3px 10px;cursor:pointer;color:#a8b5c2;font-size:12px;font-family:inherit">取消</button>`)).join('')}
          ${room > 0
            ? `<input id="attach-input" type="file" multiple accept=".${ATTACH_EXTS.join(',.')}" style="font-size:12px;font-family:inherit"><span style="font-size:11px;color:#8a99a8">あと${room}つ追加できます。追加したファイルは「${state.editId != null ? '更新する' : '追加する'}」を押したときに保存されます</span>`
            : '<span style="font-size:11px;color:#8a99a8">添付の上限(3つ)に達しています</span>'}
        </div>`;
}

/** 選んだファイルを順にアップロードする。失敗したファイルと理由を返す(1件の失敗で残りを止めない) */
async function uploadAttachments(kind, itemId, files) {
  const failed = [];
  const headers = { 'Content-Type': 'application/octet-stream' };
  if (Auth.mode === 'entra') {
    const token = await Auth.getApiToken();
    if (token) headers.Authorization = `Bearer ${token}`;
  }
  for (const file of files) {
    try {
      const res = await fetch(`/api/attachments?kind=${kind}&itemId=${itemId}&name=${encodeURIComponent(file.name)}`, {
        method: 'POST', headers, body: file
      });
      if (!res.ok) {
        let msg = `HTTP ${res.status}`;
        try { msg = (await res.json()).error || msg; } catch { /* 本文なし */ }
        throw new Error(msg);
      }
    } catch (e) {
      failed.push({ file, message: e.message || String(e) });
    }
  }
  return failed;
}

const GUIDE_CAT_LABEL = { pc: 'PC・周辺機器', network: 'ネットワーク', m365: 'MS365', jinjer: 'jinjer(人事)', apply: '申請・手続き' };
const CONFIG = {
  news: {
    label: 'お知らせ', hasBody: true,
    h1: 'カテゴリ', h2: 'タイトル', h3: '掲載日 / トップ掲載期限',
    fields: [
      { key: 'tag', label: 'カテゴリ', ph: '例: 重要 / 総務 / 安全' },
      { key: 'title', label: 'タイトル', ph: '例: 夏季休業期間のお知らせ' },
      { key: 'date', label: '掲載日', type: 'date' },
      { key: 'expires', label: 'トップ掲載期限(この日まで表示)', type: 'date' },
      { key: 'pinned', label: 'トップの一番上に固定表示する(カテゴリが「重要」のお知らせは、チェックしなくても自動で一番上)', type: 'checkbox' }
    ],
    cells: it => [it.tag, it.title, `${fmtMD(it.date)}${it.expires ? ` 〜 ${fmtMD(it.expires)}` : ''}${it.pinned === '1' ? ' [固定]' : ''}`]
  },
  schedule: {
    label: '全社スケジュール', hasBody: true,
    h1: '日付', h2: '行事名', h3: '補足(場所など)',
    fields: [
      { key: 'date', label: '日付', type: 'date' },
      { key: 'title', label: '行事名', ph: '例: 全社朝会' },
      { key: 'sub', label: '補足(場所など)', ph: '例: 9:00– 全社員' },
      { key: 'calendar_scope', label: '表示する定休グループ', type: 'select', defaultValue: 'both', options: [
        ['both', '両方(日曜定休・水曜定休)'], ['sunday_off', '日曜定休のみ'], ['wednesday_off', '水曜定休のみ']
      ] }
    ],
    cells: it => [fmtMD(it.date), it.title, [it.sub, SCOPE_LABEL[it.calendar_scope] || ''].filter(Boolean).join(' ')]
  },
  links: {
    label: '業務システムリンク', hasBody: false,
    h1: 'アイコン文字', h2: '名称', h3: 'リンク先URL',
    fields: [
      { key: 'char', label: 'アイコン文字(1文字)', ph: '例: 勤' },
      { key: 'label', label: '名称', ph: '例: 勤怠管理' },
      { key: 'url', label: 'リンク先URL', ph: '例: https://…' }
    ],
    cells: it => [it.char, it.label, it.url]
  },
  guide: {
    label: 'システム案内', hasBody: true, bodyMax: 20000,
    h1: '分野', h2: 'タイトル', h3: '種類 / 更新日',
    fields: [
      { key: 'cat', label: '分野', type: 'select', defaultValue: 'pc', options: [
        ['pc', 'PC・周辺機器'], ['network', 'ネットワーク'], ['m365', 'MS365'], ['jinjer', 'jinjer(人事)'], ['apply', '申請・手続き']
      ] },
      { key: 'kind', label: '種類', type: 'select', defaultValue: '手順', options: [['手順', '手順'], ['FAQ', 'FAQ'], ['申請', '申請'], ['お知らせ', 'お知らせ']] },
      { key: 'title', label: 'タイトル', ph: '例: 社外から社内システムを使うには' },
      { key: 'updated', label: '更新日(空なら保存した日)', type: 'date' },
      { key: 'popular', label: '入口の「よくある困りごと」に表示する', type: 'checkbox' }
    ],
    cells: it => [GUIDE_CAT_LABEL[it.cat] || '(分野なし)', it.title, `${it.kind || ''} ・ 更新 ${it.updated || ''}${it.popular === '1' ? ' [よくある]' : ''}`]
  },
  policies: {
    label: '社内規程', hasBody: false,
    h1: 'アイコン文字', h2: '名称', h3: 'リンク先URL',
    fields: [
      { key: 'char', label: 'アイコン文字(1文字)', ph: '例: 就' },
      { key: 'label', label: '名称', ph: '例: 就業規則' },
      { key: 'url', label: 'リンク先URL', ph: '例: https://…' }
    ],
    cells: it => [it.char, it.label, it.url]
  },
  tools: {
    label: '便利なツール', hasBody: false,
    h1: 'アイコン文字', h2: '名称', h3: '説明 / リンク先URL',
    fields: [
      { key: 'char', label: 'アイコン文字(1文字)', ph: '例: F' },
      { key: 'label', label: '名称', ph: '例: Forms' },
      { key: 'description', label: '何ができるか(50文字まで。トップのタイルに表示)', ph: '例: アンケートを作って回答を集計できる', max: 50, wide: true },
      { key: 'url', label: 'リンク先URL(http/https)', ph: '例: https://forms.office.com/…', wide: true }
    ],
    cells: it => [it.char, it.label, [it.description, it.url].filter(Boolean).join(' / ')]
  }
};

const state = {
  tab: 'news',
  newsOnly: false, // Portal.NewsEditor だけの人(お知らせのタブだけ出す)。init で設定
  data: { news: [], schedule: [], links: [], policies: [], tools: [], guide: [] },
  draft: null,    // 編集中の1件(null でモーダル閉)
  editId: null    // 編集対象のid(null で新規)
};

// ---- 出社日(A/B/C班ローテーション)年間カレンダー用のベスポーク管理タブ(2026-10-02追加) ----
// ドロップダウン選択(班の割当て)やファイルアップロード(CSV取込)は、上記の CONFIG/renderModal の
// 仕組み(どのkindも<input>で統一されている)に乗らないため、専用の描画関数を持つ別タブとして追加する
const BESPOKE_TABS = [
  { id: 'shift-teams', label: '当番表(A/B/C班)' },
  { id: 'shift-swaps', label: '班の臨時交代' },
  { id: 'work-calendar-import', label: '年間カレンダー取込' },
  { id: 'orgchart-titles', label: '組織図の役職' }, // 課長以下の役職・兼任の手入力(adminOrgChart.js。2026-10-20)
  { id: 'orgchart-extras', label: '組織図の補足' }, // 部門の枠の一番下に出す人数だけの行・手動の人(adminOrgExtras.js。2026-10-26)
  { id: 'meeting-kinds', label: '打ち合わせの区分' } // 予定の画面の「区分」プルダウンの選択肢(adminMeetingKinds.js。2026-10-30)
];
function isBespokeTab(tab) { return BESPOKE_TABS.some(t => t.id === tab); }

let shiftTeamsCache = null; // { people:[{name,email,department}], assignments:{email(小文字):{email,calendar_group,team}} }

/** 吉村一建設(@yoshimuraichi.com)の社員一覧(会議室・社用車の疑似メールは除外)+現在の班割当てを取得する。
    タブ切替のたびに再取得しないようキャッシュする(班を保存した際はキャッシュ自体を更新する) */
async function loadShiftTeamsData() {
  if (shiftTeamsCache) return shiftTeamsCache;
  const token = await Auth.getGraphToken(['User.Read.All']);
  const domainFilter = "endsWith(mail,'@yoshimuraichi.com')";
  let url = 'https://graph.microsoft.com/v1.0/users' +
    '?$select=id,displayName,surname,givenName,mail,department' +
    `&$filter=${encodeURIComponent(domainFilter)}` +
    '&$count=true&$orderby=displayName&$top=999';
  const raw = [];
  while (url) {
    const res = await fetch(url, { headers: { Authorization: `Bearer ${token}`, ConsistencyLevel: 'eventual' } });
    if (!res.ok) throw new Error(`社員一覧の取得に失敗しました(HTTP ${res.status})`);
    const data = await res.json();
    raw.push(...(data.value || []));
    url = data['@odata.nextLink'] || null;
  }
  // @yoshimuraichi.com 以外から個別に対象に加える人(SHIFT_TEAM_EXTRA_EMAILS)。1人ずつ取得し、失敗しても他の一覧は出す
  for (const extra of SHIFT_TEAM_EXTRA_EMAILS) {
    if (raw.some(m => (m.mail || '').toLowerCase() === extra)) continue;
    try {
      const r = await fetch('https://graph.microsoft.com/v1.0/users' +
        `?$select=id,displayName,surname,givenName,mail,department&$filter=${encodeURIComponent(`mail eq '${extra}'`)}`, { headers: { Authorization: `Bearer ${token}` } });
      if (r.ok) {
        const found = (await r.json()).value || [];
        if (!found.length) console.warn(`当番表の追加対象(${extra})がMS365で見つかりませんでした(メールアドレスの設定を確認してください)`);
        raw.push(...found);
      } else console.error(`当番表の追加対象(${extra})の取得に失敗しました(HTTP ${r.status})`);
    } catch (e) {
      console.error(`当番表の追加対象(${extra})の取得に失敗しました`, e);
    }
  }
  const resourceEmails = new Set([...ROOMS, ...YOSHIMURA_ROOMS, ...CARS].map(r => r.email.toLowerCase()));
  const people = raw
    .filter(m => m.mail && !resourceEmails.has(m.mail.toLowerCase()))
    .map(m => ({ name: fullNameOf(m.surname, m.givenName, m.displayName) || '(名前未設定)', email: m.mail, department: m.department || '' }))
    .sort((a, b) => a.name.localeCompare(b.name, 'ja'));
  const assignmentRows = await api('/api/shift-teams');
  const assignments = {};
  assignmentRows.forEach(r => { assignments[r.email.toLowerCase()] = r; });
  shiftTeamsCache = { people, assignments };
  return shiftTeamsCache;
}

async function renderShiftTeamsTab() {
  document.getElementById('table-head').innerHTML = `
    <span style="font-size:12px;color:#8a99a8;flex:1">氏名 / メールアドレス</span>
    <span style="font-size:12px;color:#8a99a8;width:110px">定休グループ</span>
    <span style="font-size:12px;color:#8a99a8;width:170px">班</span>`;
  const body = document.getElementById('table-body');
  body.innerHTML = '<div style="padding:32px 24px;text-align:center;font-size:13px;color:#8a99a8">読み込み中…</div>';
  let data;
  try {
    data = await loadShiftTeamsData();
  } catch (e) {
    body.innerHTML = `<div style="padding:24px;font-size:13px;color:#c05a5a">${esc(e.message || String(e))}</div>`;
    return;
  }
  if (state.tab !== 'shift-teams') return; // 取得中にタブが切り替わっていたら描き替えない

  body.innerHTML = data.people.map(p => {
    const current = data.assignments[p.email.toLowerCase()];
    const group = calendarGroupFor(p.email, p.department);
    const groupLabel = group === 'wednesday_off' ? '水曜定休' : '日曜定休';
    return `
    <div data-row="${esc(p.email)}" style="display:flex;align-items:center;gap:24px;padding:13px 24px;border-bottom:1px solid #f2f5f9">
      <span style="font-size:13px;flex:1;min-width:0;color:#1c2b3a">${esc(p.name)} <span style="color:#8a99a8;font-size:12px">${esc(p.email)}</span></span>
      <span style="font-size:12px;width:110px;color:#6b7d8f">${esc(groupLabel)}</span>
      <span style="width:170px;display:flex;align-items:center;gap:8px">
        <select class="in-input" data-team-select style="padding:6px 8px;font-size:12px">
          <option value="" ${!current ? 'selected' : ''}>未設定</option>
          <option value="A" ${current && current.team === 'A' ? 'selected' : ''}>A班</option>
          <option value="B" ${current && current.team === 'B' ? 'selected' : ''}>B班</option>
          <option value="C" ${current && current.team === 'C' ? 'selected' : ''}>C班</option>
        </select>
        <span data-save-result style="font-size:12px;white-space:nowrap"></span>
      </span>
    </div>`;
  }).join('');

  body.querySelectorAll('[data-row]').forEach(row => {
    const email = row.dataset.row;
    const select = row.querySelector('[data-team-select]');
    const resultEl = row.querySelector('[data-save-result]');
    select.addEventListener('change', async () => {
      resultEl.textContent = '保存中…'; resultEl.style.color = '#8a99a8';
      try {
        const person = shiftTeamsCache.people.find(p => p.email === email);
        const group = calendarGroupFor(person.email, person.department);
        if (select.value === '') {
          await api('/api/admin/shift-teams', { method: 'PUT', body: { email, unassign: true } });
          delete shiftTeamsCache.assignments[email.toLowerCase()];
        } else {
          await api('/api/admin/shift-teams', { method: 'PUT', body: { email, calendar_group: group, team: select.value } });
          shiftTeamsCache.assignments[email.toLowerCase()] = { email, calendar_group: group, team: select.value };
        }
        resultEl.textContent = '✓ 保存しました'; resultEl.style.color = '#2e7d52';
      } catch (e) {
        resultEl.textContent = `✗ ${e.message}`; resultEl.style.color = '#c05a5a';
      }
    });
  });
}

function personLabel(p, assignments) {
  const a = assignments[p.email.toLowerCase()];
  return `${p.name}(${a ? a.team + '班' : '班未設定'})`;
}

async function renderShiftSwapsTab() {
  document.getElementById('table-head').innerHTML = '';
  const body = document.getElementById('table-body');
  body.innerHTML = '<div style="padding:32px 24px;text-align:center;font-size:13px;color:#8a99a8">読み込み中…</div>';
  const pad = n => String(n).padStart(2, '0');
  const today = new Date();
  const todayIso = `${today.getFullYear()}-${pad(today.getMonth() + 1)}-${pad(today.getDate())}`;
  let data, swaps;
  try {
    data = await loadShiftTeamsData();
    swaps = await api(`/api/admin/shift-swaps?from=${todayIso}`);
  } catch (e) {
    body.innerHTML = `<div style="padding:24px;font-size:13px;color:#c05a5a">${esc(e.message || String(e))}</div>`;
    return;
  }
  if (state.tab !== 'shift-swaps') return;

  const options = data.people.map(p => `<option value="${esc(p.email)}">${esc(personLabel(p, data.assignments))}</option>`).join('');

  body.innerHTML = `
    <div style="padding:24px;display:flex;flex-direction:column;gap:18px;max-width:760px">
      <p style="margin:0;font-size:13px;color:#6b7d8f;line-height:1.8">
        特定の1日だけ、2人の出勤日を入れ替えます(例: 本来の出勤番の人がその日だけ休み、代わりに別の班の人が出勤)。<br>
        「当番表(A/B/C班)」の割当て自体は変更されません。次にその人の班の出勤番が来たときは通常どおりになります。
      </p>
      <div style="display:flex;flex-wrap:wrap;align-items:flex-end;gap:14px">
        <label style="display:flex;flex-direction:column;gap:5px">
          <span style="font-size:12px;font-weight:700;color:#6b7d8f">日付</span>
          <input id="swap-date" class="in-input" type="date" style="padding:7px 10px;font-size:13px">
        </label>
        <label style="display:flex;flex-direction:column;gap:5px">
          <span style="font-size:12px;font-weight:700;color:#6b7d8f">定休グループ</span>
          <select id="swap-group" class="in-input" style="padding:7px 10px;font-size:13px">
            <option value="sunday_off">日曜定休</option>
            <option value="wednesday_off">水曜定休</option>
          </select>
        </label>
        <label style="display:flex;flex-direction:column;gap:5px">
          <span style="font-size:12px;font-weight:700;color:#6b7d8f">休む人(本来の出勤番)</span>
          <select id="swap-out" class="in-input" style="padding:7px 10px;font-size:13px;min-width:200px">${options}</select>
        </label>
        <label style="display:flex;flex-direction:column;gap:5px">
          <span style="font-size:12px;font-weight:700;color:#6b7d8f">代わりに出勤する人</span>
          <select id="swap-in" class="in-input" style="padding:7px 10px;font-size:13px;min-width:200px">${options}</select>
        </label>
        <button id="swap-add-btn" class="hv-btn-primary" style="border:none;background:#1e5fa8;color:#ffffff;font-weight:700;border-radius:9px;padding:10px 22px;font-size:13px;cursor:pointer;font-family:inherit">登録する</button>
      </div>
      <span id="swap-error" style="font-size:12px;color:#c05a5a"></span>
      <div>
        <h4 style="margin:0 0 10px;font-size:13px;color:#1c2b3a">登録済みの交代(本日以降)</h4>
        <div id="swap-list"></div>
      </div>
    </div>`;

  function renderSwapList() {
    const listEl = document.getElementById('swap-list');
    if (!swaps.length) {
      listEl.innerHTML = '<p style="margin:0;font-size:13px;color:#8a99a8">登録はありません</p>';
      return;
    }
    const nameOf = email => {
      const p = data.people.find(x => x.email.toLowerCase() === email.toLowerCase());
      return p ? p.name : email;
    };
    listEl.innerHTML = swaps.map(s => `
      <div style="display:flex;align-items:center;gap:14px;padding:10px 0;border-bottom:1px solid #f2f5f9">
        <span style="font-size:13px;width:100px;color:#1c2b3a">${esc(fmtMD(s.date))}</span>
        <span style="font-size:12px;width:90px;color:#6b7d8f">${s.calendar_group === 'wednesday_off' ? '水曜定休' : '日曜定休'}</span>
        <span style="font-size:13px;flex:1;color:#1c2b3a">${esc(nameOf(s.email_out))} → ${esc(nameOf(s.email_in))}</span>
        <button data-del-swap="${s.id}" class="hv-btn-danger" style="border:1px solid #e4eaf1;background:#ffffff;border-radius:7px;padding:5px 16px;cursor:pointer;color:#a8b5c2;font-size:12px;font-weight:500;font-family:inherit">取消</button>
      </div>`).join('');
    listEl.querySelectorAll('[data-del-swap]').forEach(b => b.addEventListener('click', async () => {
      if (!confirm('この交代を取り消しますか?')) return;
      try {
        await api(`/api/admin/shift-swaps/${b.dataset.delSwap}`, { method: 'DELETE' });
        swaps = swaps.filter(s => String(s.id) !== b.dataset.delSwap);
        renderSwapList();
      } catch (e) { alert(e.message); }
    }));
  }
  renderSwapList();

  document.getElementById('swap-add-btn').addEventListener('click', async () => {
    const errorEl = document.getElementById('swap-error');
    errorEl.textContent = '';
    const date = document.getElementById('swap-date').value;
    const calendar_group = document.getElementById('swap-group').value;
    const email_out = document.getElementById('swap-out').value;
    const email_in = document.getElementById('swap-in').value;
    if (!date) { errorEl.textContent = '日付を指定してください'; return; }
    if (email_out === email_in) { errorEl.textContent = '休む人と出勤する人に同じ人は指定できません'; return; }
    try {
      const result = await api('/api/admin/shift-swaps', { method: 'POST', body: { date, calendar_group, email_out, email_in } });
      swaps.push({ id: result.id, date, calendar_group, email_out, email_in });
      swaps.sort((a, b) => a.date.localeCompare(b.date));
      renderSwapList();
    } catch (e) {
      errorEl.textContent = e.message;
    }
  });
}

function renderCalendarImportTab() {
  document.getElementById('table-head').innerHTML = '';
  const body = document.getElementById('table-body');
  body.innerHTML = `
    <div style="padding:24px;display:flex;flex-direction:column;gap:14px;max-width:640px">
      <p style="margin:0;font-size:13px;color:#6b7d8f;line-height:1.8">
        CSVファイル(1行目は見出し行 <code>date,calendar_group,team,type,label</code> 固定)を選択して取り込んでください。<br>
        ・文字コードはUTF-8で保存してください(Excelの「CSV UTF-8(コンマ区切り)」形式を推奨)<br>
        ・ラベルにカンマ(,)は使わないでください。複数項目は読点「、」で区切ってください<br>
        ・取り込むと、ファイルに含まれる定休グループ・日付範囲の既存データは置き換わります(再取込で修正可能)
      </p>
      <input id="csv-file-input" type="file" accept=".csv,text/csv" style="font-size:13px">
      <button id="csv-import-btn" class="hv-btn-primary" style="align-self:flex-start;border:none;background:#1e5fa8;color:#ffffff;font-weight:700;border-radius:9px;padding:10px 22px;font-size:13px;cursor:pointer;font-family:inherit">取り込む</button>
      <div id="csv-import-result" style="font-size:13px;line-height:1.8"></div>
    </div>`;
  const fileInput = document.getElementById('csv-file-input');
  const resultEl = document.getElementById('csv-import-result');
  document.getElementById('csv-import-btn').addEventListener('click', () => {
    const file = fileInput.files && fileInput.files[0];
    if (!file) { resultEl.innerHTML = '<span style="color:#c05a5a">ファイルを選択してください</span>'; return; }
    const reader = new FileReader();
    reader.onload = async () => {
      resultEl.innerHTML = '取り込み中…';
      try {
        const data = await api('/api/admin/work-calendar/import', { method: 'POST', body: { csv: reader.result } });
        resultEl.innerHTML = `<span style="color:#2e7d52">✓ ${data.imported}件を取り込みました</span><br>` +
          data.groups.map(g => `${esc(g.calendar_group)}: ${esc(g.from)}〜${esc(g.to)}(${g.count}件)`).join('<br>');
      } catch (e) {
        const errors = (e.data && e.data.errors) || [];
        resultEl.innerHTML = `<span style="color:#c05a5a">✗ ${esc(e.message)}</span>` +
          (errors.length ? '<ul style="margin:6px 0 0;padding-left:20px;color:#c05a5a">' + errors.map(x => `<li>${esc(x)}</li>`).join('') + '</ul>' : '');
      }
    };
    reader.readAsText(file, 'UTF-8');
  });
}

async function loadAll() {
  const content = await api('/api/content');
  state.data = content;
}

function renderTabs() {
  const el = document.getElementById('tab-row');
  const configButtons = Object.keys(CONFIG).filter(k => !state.newsOnly || k === 'news').map(k => {
    const sel = k === state.tab;
    return `
    <button class="hv-site" data-tab="${k}" style="display:flex;align-items:baseline;gap:7px;border:1px solid ${sel ? '#1e5fa8' : '#dfe8f0'};background:${sel ? '#1e5fa8' : '#ffffff'};color:${sel ? '#ffffff' : '#1c2b3a'};font-weight:700;border-radius:9px;padding:11px 20px;font-size:13px;cursor:pointer;font-family:inherit">
      <span>${CONFIG[k].label}</span>
      <span style="font-size:11px;font-weight:500;color:${sel ? '#bcd4ef' : '#8a99a8'}">${(state.data[k] || []).length}件</span>
    </button>`;
  }).join('');
  const bespokeButtons = (state.newsOnly ? [] : BESPOKE_TABS).map(t => {
    const sel = t.id === state.tab;
    return `
    <button class="hv-site" data-tab="${t.id}" style="border:1px solid ${sel ? '#1e5fa8' : '#dfe8f0'};background:${sel ? '#1e5fa8' : '#ffffff'};color:${sel ? '#ffffff' : '#1c2b3a'};font-weight:700;border-radius:9px;padding:11px 20px;font-size:13px;cursor:pointer;font-family:inherit">${esc(t.label)}</button>`;
  }).join('');
  el.innerHTML = configButtons + bespokeButtons +
    (isBespokeTab(state.tab) ? '' : '<button id="add-new" class="hv-btn-primary" style="margin-left:auto;border:none;background:#1e5fa8;color:#ffffff;font-weight:700;border-radius:9px;padding:11px 22px;font-size:13px;cursor:pointer;font-family:inherit">＋ 新規追加</button>');
  el.querySelectorAll('[data-tab]').forEach(b => b.addEventListener('click', () => {
    state.tab = b.dataset.tab; state.draft = null; state.editId = null;
    render();
  }));
  const addBtn = el.querySelector('#add-new');
  if (addBtn) addBtn.addEventListener('click', () => {
    state.draft = {}; state.editId = null;
    renderModal();
  });
}

function renderTable() {
  if (state.tab === 'shift-teams') { renderShiftTeamsTab(); return; }
  if (state.tab === 'shift-swaps') { renderShiftSwapsTab(); return; }
  if (state.tab === 'orgchart-titles') { renderOrgChartTitlesTab(); return; }
  if (state.tab === 'orgchart-extras') { renderOrgExtrasTab(); return; }
  if (state.tab === 'meeting-kinds') { renderMeetingKindsTab(); return; }
  if (state.tab === 'work-calendar-import') { renderCalendarImportTab(); return; }
  const cfg = CONFIG[state.tab];
  const items = state.data[state.tab] || [];
  document.getElementById('table-head').innerHTML = `
    <span style="font-size:12px;color:#8a99a8;width:90px;flex-shrink:0">${cfg.h1}</span>
    <span style="font-size:12px;color:#8a99a8;width:${COL2_WIDTH}px;flex-shrink:0">${cfg.h2}</span>
    <span style="font-size:12px;color:#8a99a8;flex:1;min-width:0">${cfg.h3}</span>
    <span style="width:150px;flex-shrink:0"></span>`;
  const body = document.getElementById('table-body');
  body.innerHTML = items.length ? items.map(it => {
    const c = cfg.cells(it);
    return `
    <div style="display:flex;align-items:center;gap:24px;padding:13px 24px;border-bottom:1px solid #f2f5f9">
      <span style="font-size:13px;width:90px;flex-shrink:0;color:#1c2b3a">${esc(c[0])}</span>
      <span title="${esc(c[1])}" style="font-size:13px;width:${COL2_WIDTH}px;flex-shrink:0;color:#1c2b3a;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(c[1])}</span>
      <span title="${esc(c[2])}" style="font-size:13px;flex:1;min-width:0;color:#6b7d8f;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(c[2])}</span>
      <span style="width:150px;display:flex;gap:8px;justify-content:flex-end;flex-shrink:0">
        <button class="hv-btn-light" data-edit="${it.id}" style="border:1px solid #c8dcf0;background:#ffffff;border-radius:7px;padding:5px 16px;cursor:pointer;color:#1e5fa8;font-size:12px;font-weight:500;font-family:inherit">編集</button>
        <button class="hv-btn-danger" data-del="${it.id}" style="border:1px solid #e4eaf1;background:#ffffff;border-radius:7px;padding:5px 16px;cursor:pointer;color:#a8b5c2;font-size:12px;font-weight:500;font-family:inherit">削除</button>
      </span>
    </div>`;
  }).join('') :
  '<div style="padding:32px 24px;text-align:center;font-size:13px;color:#8a99a8">登録がありません。「＋ 新規追加」から追加してください。</div>';

  body.querySelectorAll('[data-edit]').forEach(b => b.addEventListener('click', () => {
    const it = items.find(x => String(x.id) === b.dataset.edit);
    state.draft = { ...it }; state.editId = it.id;
    renderModal();
  }));
  body.querySelectorAll('[data-del]').forEach(b => b.addEventListener('click', async () => {
    if (!confirm('この項目を削除しますか?')) return;
    try {
      await api(`/api/admin/${state.tab}/${b.dataset.del}`, { method: 'DELETE' });
      await loadAll();
      render();
    } catch (e) { alert(e.message); }
  }));
}

function renderModal() {
  const root = document.getElementById('modal-root');
  if (isBespokeTab(state.tab) || !state.draft) { root.innerHTML = ''; return; }
  const cfg = CONFIG[state.tab];
  const d = state.draft;
  const isEdit = state.editId != null;
  const body = d.body || '';
  const bodyMax = cfg.bodyMax || BODY_MAX_LEN; // 本文の上限(システム案内の記事は長い手順を書くため20000字)
  root.innerHTML = `
  <div id="admin-overlay" style="position:fixed;inset:0;background:rgba(20,40,65,0.45);display:flex;align-items:center;justify-content:center;padding:24px;z-index:100">
    <div id="admin-box" style="background:#ffffff;border-radius:16px;box-shadow:0 12px 40px rgba(15,35,60,0.3);max-width:620px;width:100%;max-height:85vh;display:flex;flex-direction:column;overflow:hidden">
      <div style="display:flex;align-items:center;gap:12px;padding:20px 26px;border-bottom:1px solid #e4ebf2">
        <h3 style="margin:0;font-size:17px;font-weight:700">${cfg.label} — ${isEdit ? '編集' : '新規追加'}</h3>
        <button class="hv-close" data-cancel style="margin-left:auto;border:none;background:#f0f4f8;border-radius:8px;width:32px;height:32px;cursor:pointer;color:#6b7d8f;font-size:15px;flex-shrink:0">✕</button>
      </div>
      <div style="padding:20px 26px;overflow-y:auto;display:flex;flex-direction:column;gap:14px">
        <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:12px">
          ${cfg.fields.map(f => f.type === 'checkbox' ? `
          <label style="grid-column:1 / -1;display:flex;align-items:center;gap:8px;cursor:pointer">
            <input type="checkbox" data-field="${f.key}" ${d[f.key] === '1' ? 'checked' : ''}>
            <span style="font-size:12px;font-weight:700;color:#6b7d8f">${f.label}</span>
          </label>` : `
          <label style="${f.wide ? 'grid-column:1 / -1;' : ''}display:flex;flex-direction:column;gap:5px">
            <span style="font-size:12px;font-weight:700;color:#6b7d8f">${f.label}</span>
            ${f.type === 'select'
              ? `<select class="in-input" data-field="${f.key}">${f.options.map(([v, t]) =>
                  `<option value="${esc(v)}" ${(d[f.key] || f.defaultValue) === v ? 'selected' : ''}>${esc(t)}</option>`).join('')}</select>`
              : `<input class="in-input" type="${f.type || 'text'}" data-field="${f.key}" value="${esc(d[f.key] || '')}" placeholder="${esc(f.ph || '')}"${f.max ? ` maxlength="${f.max}"` : ''}>`}
          </label>`).join('')}
        </div>
        ${cfg.hasBody ? `
        <label style="display:flex;flex-direction:column;gap:5px">
          <span style="display:flex;align-items:baseline;gap:10px">
            <span style="font-size:12px;font-weight:700;color:#6b7d8f">本文(詳細画面に表示)</span>
            <span id="body-count" style="margin-left:auto;font-size:12px;color:${body.length >= bodyMax ? '#c05a5a' : '#8a99a8'}">${body.length} / ${bodyMax}文字</span>
          </span>
          <textarea id="body-input" class="in-input" rows="7" maxlength="${bodyMax}" placeholder="詳細を入力してください(最大${bodyMax}文字)。改行もそのまま表示されます。" style="line-height:1.7;resize:vertical">${esc(body)}</textarea>
        </label>` : ''}
      </div>
      <div style="padding:12px 26px;border-top:1px solid #eef1f5;flex-shrink:0;display:flex;flex-direction:column;gap:8px;max-height:45%;overflow-y:auto">
        ${cfg.hasBody ? attachBlockHtml(d) : ''}
        <span id="admin-error" style="font-size:12px;color:#c05a5a"></span>
      </div>
      <div style="padding:16px 26px;border-top:1px solid #e4ebf2;display:flex;gap:10px;justify-content:flex-end">
        <button class="hv-btn-plain" data-cancel style="border:1px solid #dfe8f0;background:#ffffff;color:#6b7d8f;font-weight:500;border-radius:9px;padding:10px 18px;font-size:13px;cursor:pointer;font-family:inherit">キャンセル</button>
        <button id="admin-save" class="hv-btn-primary" style="border:none;background:#1e5fa8;color:#ffffff;font-weight:700;border-radius:9px;padding:10px 24px;font-size:13px;cursor:pointer;font-family:inherit">${isEdit ? '更新する' : '追加する'}</button>
      </div>
    </div>
  </div>`;

  const close = () => { state.draft = null; state.editId = null; renderModal(); };
  root.querySelector('#admin-overlay').addEventListener('click', close);
  root.querySelector('#admin-box').addEventListener('click', e => e.stopPropagation());
  root.querySelectorAll('[data-cancel]').forEach(b => b.addEventListener('click', close));

  root.querySelectorAll('[data-field]').forEach(inp => inp.addEventListener('input', () => {
    state.draft[inp.dataset.field] = inp.type === 'checkbox' ? (inp.checked ? '1' : '') : inp.value;
  }));
  // 添付ファイルの操作(選択・取消・登録済みの削除)。入力中の内容は state.draft に保持されているので、再描画しても消えない
  const setError = msg => { root.querySelector('#admin-error').textContent = msg; };
  const attachInput = root.querySelector('#attach-input');
  if (attachInput) attachInput.addEventListener('change', () => {
    const d2 = state.draft;
    d2.newFiles = d2.newFiles || [];
    const problems = [];
    for (const file of attachInput.files) {
      const ext = (file.name.split('.').pop() || '').toLowerCase();
      if (!ATTACH_EXTS.includes(ext)) problems.push(`「${file.name}」は添付できない種類です`);
      else if (file.size > ATTACH_MAX_BYTES) problems.push(`「${file.name}」は大きすぎます(${fmtFileSize(file.size)}。10MBまで)`);
      else if ((d2.attachments || []).length + d2.newFiles.length >= ATTACH_MAX_COUNT) problems.push(`「${file.name}」は上限(${ATTACH_MAX_COUNT}つ)を超えるため追加しませんでした`);
      else d2.newFiles.push(file);
    }
    renderModal();
    if (problems.length) root.querySelector('#admin-error').textContent = problems.join(' / ');
  });
  root.querySelectorAll('[data-del-new]').forEach(b => b.addEventListener('click', () => {
    state.draft.newFiles.splice(Number(b.dataset.delNew), 1);
    renderModal();
  }));
  root.querySelectorAll('[data-del-saved]').forEach(b => b.addEventListener('click', async () => {
    const a = state.draft.attachments[Number(b.dataset.delSaved)];
    if (!confirm(`添付ファイル「${a.name}」を削除しますか?`)) return;
    try {
      await api(`/api/attachments/${encodeURIComponent(a.id)}`, { method: 'DELETE' });
      state.draft.attachments.splice(Number(b.dataset.delSaved), 1);
      await loadAll();
      renderModal();
    } catch (e) { setError(e.message); }
  }));

  const bodyInput = root.querySelector('#body-input');
  if (bodyInput) bodyInput.addEventListener('input', () => {
    state.draft.body = bodyInput.value.slice(0, (CONFIG[state.tab].bodyMax || BODY_MAX_LEN));
    const counter = root.querySelector('#body-count');
    counter.textContent = `${state.draft.body.length} / ${(CONFIG[state.tab].bodyMax || BODY_MAX_LEN)}文字`;
    counter.style.color = state.draft.body.length >= (CONFIG[state.tab].bodyMax || BODY_MAX_LEN) ? '#c05a5a' : '#8a99a8';
  });

  root.querySelector('#admin-save').addEventListener('click', async () => {
    const cfg2 = CONFIG[state.tab];
    const payload = {};
    cfg2.fields.forEach(f => payload[f.key] = (state.draft[f.key] || f.defaultValue || '').trim()); // 選択肢は、触らなくても表示中の既定値(defaultValue)で保存する
    if (cfg2.hasBody) payload.body = (state.draft.body || '').slice(0, (CONFIG[state.tab].bodyMax || BODY_MAX_LEN));
    if (!cfg2.fields.some(f => f.type !== 'select' && f.type !== 'checkbox' && payload[f.key])) {
      root.querySelector('#admin-error').textContent = 'いずれかの項目を入力してください';
      return;
    }
    try {
      let savedId = state.editId;
      if (isEdit) await api(`/api/admin/${state.tab}/${state.editId}`, { method: 'PUT', body: payload });
      else {
        if (state.tab === 'news') payload.owner = await myDepartment(); // 発信元=登録した人の部署(登録時だけ。取得できなければ空=表示しない)
        savedId = (await api(`/api/admin/${state.tab}`, { method: 'POST', body: payload })).id;
      }

      // 選んだ添付ファイルをアップロード。失敗したものがあれば、項目は保存済みのまま編集画面に戻して理由を示す
      const files = cfg2.hasBody ? (state.draft.newFiles || []) : [];
      if (files.length) {
        const failed = await uploadAttachments(state.tab, savedId, files);
        if (failed.length) {
          await loadAll();
          const saved = (state.data[state.tab] || []).find(x => x.id === savedId);
          state.editId = savedId;
          state.draft = { ...saved, newFiles: failed.map(f => f.file) };
          render();
          document.getElementById('admin-error').textContent =
            '内容は保存しましたが、次のファイルを添付できませんでした: ' + failed.map(f => `「${f.file.name}」${f.message}`).join(' / ');
          return;
        }
      }
      state.draft = null; state.editId = null;
      await loadAll();
      render();
    } catch (e) {
      root.querySelector('#admin-error').textContent = e.message;
    }
  });
}

function render() {
  renderTabs();
  renderTable();
  renderModal();
}

(async function init() {
  try {
    const user = await Auth.init();
    // URLを直接開かれた場合の保護(表示のみ。実際のCRUD操作はサーバー側で種類ごとに強制済み)
    if (!canOpenAdmin(user)) {
      document.getElementById('tab-row').style.display = 'none';
      document.querySelector('#tab-row').parentElement.querySelector('section').innerHTML =
        '<div style="padding:48px 24px;text-align:center;font-size:14px;color:#6b7d8f">この画面は Entra ID のアプリロール「Portal.Admin」(お知らせは「Portal.NewsEditor」)を持つユーザーのみ利用できます。</div>';
      return;
    }
    // お知らせ編集担当(Portal.NewsEditor)だけの人には、お知らせのタブだけを出す(2026-12-14)
    if (!(user.roles || []).includes('Portal.Admin')) state.newsOnly = true;
    await loadAll();
    render();
  } catch (e) {
    console.error(e);
    document.getElementById('table-body').innerHTML =
      `<div style="padding:24px;font-size:13px;color:#c05a5a">読み込みに失敗しました: ${esc(e.message || e)}</div>`;
  }
})();

/** 自分の部署(MS365の department)。お知らせの発信元に使う。取得できない・devモードのときは空文字(発信元は表示されない)。
    画面を止めないよう8秒で打ち切る(P004)。同じ画面の間は結果を使い回す */
let _myDepartmentPromise = null;
function myDepartment() {
  if (!_myDepartmentPromise) {
    _myDepartmentPromise = withTimeout((async () => {
      if (Auth.mode !== 'entra') return '';
      const token = await Auth.getGraphToken(['User.Read']);
      const res = await fetch('https://graph.microsoft.com/v1.0/me?$select=department', { headers: { Authorization: `Bearer ${token}` } });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return String((await res.json()).department || '').trim();
    })(), 8000, '部署の取得がタイムアウトしました').catch(e => { console.error('自分の部署を取得できませんでした(発信元なしで保存します)', e); _myDepartmentPromise = null; return ''; });
  }
  return _myDepartmentPromise;
}
