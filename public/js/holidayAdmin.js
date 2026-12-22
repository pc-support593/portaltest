// シフト申請の管理(管理者用)。2026-11-18・ユーザー依頼 #230。サーバーでも requireAdmin で強制している(この画面の判定は表示だけ)。
// ①対象者の取り込み(MS365グループ→従業員ID付きで登録) ②月ごとの休み日数・締め切り ③申請の一覧とjinjer用CSV。
'use strict';

const haEl = id => document.getElementById(id);
const HA_WD = ['日', '月', '火', '水', '木', '金', '土'];
let haExclude = [], haAExclude = [], haCalLast = '', haQuota = [], haStart = '2027-01', haTargets = [], haMonth = '', haB = null, haBSel = new Set();

// 対象グループ: 不動産部とゆめすみか(t-koiはサーバー側で対象外にする)
const HA_GROUPS = () => [
  { dept: '不動産部', groupMail: 'fudosan@yoshimuraichi.com' },
  ...YUMESUMIKA_GROUPS.map(g => ({ dept: 'ゆめすみか', groupMail: g.groupMail }))
];

function haMonths() { // 2027-01〜2027-12。登録済みの休み日数・年間カレンダーがあれば、その月のある年の12月まで広げる(年1回のカレンダー登録で翌年が出る)
  const out = [];
  const [sy, sm] = haStart.split('-').map(Number);
  let last = '2027-12';
  haQuota.forEach(r => { if (r.month > last) last = r.month; });
  if (haCalLast && haCalLast > last) last = haCalLast;
  last = last.slice(0, 4) + '-12';
  for (let i = 0; ; i++) {
    const d = new Date(Date.UTC(sy, sm - 1 + i, 1));
    const m = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
    out.push(m);
    if (m >= last) break;
  }
  return out;
}

// テスト環境の動作確認用に、グループ外から対象者へ加える人(2026-12-22・ユーザー指示)。
// **本番環境には反映しない**(この定数を本番の holidayAdmin.js へ持ち込まないこと。本番は不動産部・ゆめすみかのグループだけ)
const HA_TEST_EXTRA = [
  { email: 'y-honda@yoshimuraichi.com', dept: 'テスト' },
  { email: 'y-morimoto@yoshimuraichi.com', dept: 'テスト' } // 2026-12-22・ユーザー指示(y-honda と同様、本番には反映しない)
];

/** グループ外の1人を、従業員ID付きで取得する(MS365の /users/{メール}。User.Read.All=既存の権限) */
async function haFetchOneUser(email) {
  const token = await Auth.getGraphToken(['User.Read.All']);
  const res = await fetch(`https://graph.microsoft.com/v1.0/users/${encodeURIComponent(email)}?$select=mail,employeeId,surname,givenName,displayName,accountEnabled`, { headers: { Authorization: `Bearer ${token}` } });
  if (!res.ok) throw new Error(await graphErrorMessage(res, `ユーザーの取得に失敗しました(${email})`));
  return res.json();
}

/** MS365グループのメンバー(ユーザーのみ)を、従業員ID付きで取得する */
async function haFetchGroupUsers(g) {
  const token = await Auth.getGraphToken(['GroupMember.Read.All']);
  const gr = await fetch('https://graph.microsoft.com/v1.0/groups?$filter=' + encodeURIComponent(`mail eq '${g.groupMail}'`) + '&$select=id', { headers: { Authorization: `Bearer ${token}` } });
  if (!gr.ok) throw new Error(await graphErrorMessage(gr, `グループの取得に失敗しました(${g.groupMail})`));
  const group = ((await gr.json()).value || [])[0];
  if (!group) throw new Error(`グループが見つかりませんでした(${g.groupMail})`);
  let url = `https://graph.microsoft.com/v1.0/groups/${group.id}/members/microsoft.graph.user?$select=mail,employeeId,surname,givenName,displayName,accountEnabled&$top=200`;
  const users = [];
  while (url) {
    const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
    if (!res.ok) throw new Error(await graphErrorMessage(res, `メンバー一覧の取得に失敗しました(${g.groupMail})`));
    const data = await res.json();
    users.push(...(data.value || []));
    url = data['@odata.nextLink'] || null;
  }
  return users;
}

async function haImport() {
  const msg = haEl('ha-import-msg');
  const btn = haEl('ha-import');
  btn.disabled = true;
  msg.style.color = '#6b7d8f';
  msg.textContent = '取り込み中…';
  try {
    let members;
    if (Auth.mode !== 'entra') {
      members = [ // devモード(Graphなし)の動作確認用サンプル
        { employee_id: '9001', email: 'm-sato@yoshimuraichi.com', name: '佐藤 美咲', dept: '不動産部' },
        { employee_id: '9002', email: 'dev2@yumesumika.com', name: '開発 太郎', dept: 'ゆめすみか' },
        { employee_id: '9003', email: 't-koi@yoshimuraichi.com', name: '小谷 例外', dept: '不動産部' }
      ];
    } else {
      const byEmail = new Map(), noId = [];
      for (const g of HA_GROUPS()) { // 1グループでも失敗したら全体を中止(一部だけで入れ替えて人が消えないように)
        for (const u of await haFetchGroupUsers(g)) {
          const email = String(u.mail || '').trim().toLowerCase();
          if (!email || u.accountEnabled === false || byEmail.has(email)) continue;
          if (haExclude.includes(email) || haAExclude.includes(email)) continue; // 対象外の人は、従業員IDが未登録でも取り込みを止めない
          const name = fullNameOf(u.surname, u.givenName, u.displayName) || email;
          if (!String(u.employeeId || '').trim()) { noId.push(name); continue; }
          byEmail.set(email, { employee_id: String(u.employeeId).trim(), email, name, dept: g.dept });
        }
      }
      for (const x of HA_TEST_EXTRA) { // テスト用の追加対象者(上の定数)
        if (byEmail.has(x.email)) continue;
        const u = await haFetchOneUser(x.email);
        const name = fullNameOf(u.surname, u.givenName, u.displayName) || x.email;
        if (!String(u.employeeId || '').trim()) { noId.push(name); continue; }
        byEmail.set(x.email, { employee_id: String(u.employeeId).trim(), email: x.email, name, dept: x.dept });
      }
      if (noId.length) throw new Error(`従業員IDが未登録の人がいます(${noId.length}人): ${noId.slice(0, 5).join('、')}${noId.length > 5 ? ' ほか' : ''}`);
      members = [...byEmail.values()];
    }
    const r = await api('/api/admin/holiday/targets', { method: 'PUT', body: { members } });
    msg.style.color = '#1f7a4d';
    msg.textContent = `${r.count}人を対象者に登録しました${r.excluded ? `(対象外 ${r.excluded}人を除く)` : ''}`;
    await haLoadAll();
    haRender();
  } catch (e) {
    console.error(e);
    msg.style.color = '#c05a5a';
    msg.textContent = `取り込めませんでした(対象者は変更していません): ${e.message || e}`;
  } finally { btn.disabled = false; }
}

// Bグループ(不動産部・ゆめすみか以外)の名簿: 吉村一建設の部署グループ(不動産部を除く)。来夢エンジニアのグループは company='laim'
// ※グループに入っていない人(会長・社長・専務など)は取り込まれない。必要ならグループに入れる
const HA_B_GROUPS = () => YOSHIMURA_STAFF_GROUPS.filter(g => g.id !== 'fudosan').map(g => ({ dept: g.name, groupMail: g.groupMail, company: g.id === 'raimu' ? 'laim' : 'yoshimura' }));

async function haImportB() {
  const msg = haEl('ha-b-import-msg');
  const btn = haEl('ha-b-import');
  btn.disabled = true;
  msg.style.color = '#6b7d8f';
  msg.textContent = '取り込み中…';
  try {
    let members;
    if (Auth.mode !== 'entra') {
      members = [
        { employee_id: '9101', email: 'b1@yoshimuraichi.com', name: '吉村 太郎', company: 'yoshimura' },
        { employee_id: '9102', email: 'b2@yoshimuraichi.com', name: '来夢 花子', company: 'laim' }
      ];
    } else {
      const byEmail = new Map(), noId = [];
      for (const g of HA_B_GROUPS()) {
        for (const u of await haFetchGroupUsers(g)) {
          const email = String(u.mail || '').trim().toLowerCase();
          if (!email || u.accountEnabled === false) continue;
          if (haExclude.includes(email)) continue; // 対象外の人は、従業員IDが未登録でも取り込みを止めない
          const prev = byEmail.get(email);
          if (prev && prev.company === 'laim') continue; // 来夢エンジニアのグループに入っている人は、来夢用に出す
          const name = fullNameOf(u.surname, u.givenName, u.displayName) || email;
          if (!String(u.employeeId || '').trim()) { noId.push(name); continue; }
          byEmail.set(email, { employee_id: String(u.employeeId).trim(), email, name, company: g.company });
        }
      }
      for (const x of HA_TEST_EXTRA) { // テスト用の2人は、Aと同時にBにも入れる(both=Aと重なっても外さない。本番では使わない)
        const email = x.email;
        if (haExclude.includes(email)) continue;
        const u = await haFetchOneUser(email);
        const name = fullNameOf(u.surname, u.givenName, u.displayName) || email;
        if (!String(u.employeeId || '').trim()) { noId.push(name); continue; }
        byEmail.set(email, { employee_id: String(u.employeeId).trim(), email, name, company: 'yoshimura', both: true });
      }
      if (noId.length) throw new Error(`従業員IDが未登録の人がいます(${noId.length}人): ${[...new Set(noId)].slice(0, 5).join('、')}${noId.length > 5 ? ' ほか' : ''}`);
      members = [...byEmail.values()];
    }
    const r = await api('/api/admin/holiday/b-members', { method: 'PUT', body: { members } });
    msg.style.color = '#1f7a4d';
    msg.textContent = `${r.count}人を登録しました${r.overlap ? `(シフト申請の対象者と重なる ${r.overlap}人はAグループ側に残しました)` : ''}`;
    await haLoadB();
    haRenderB();
  } catch (e) {
    console.error(e);
    msg.style.color = '#c05a5a';
    msg.textContent = `取り込めませんでした(名簿は変更していません): ${e.message || e}`;
  } finally { btn.disabled = false; }
}

// 年間カレンダーの祝日など・お盆・年末年始(2026-12-22・ユーザー指示)。まだ保存していない月(「所」の日が0日)は、最初から選択済みにする。
// 登録は今までどおり管理者が「保存」を押したとき(選択済みにしただけでは登録されない)。保存済みの月は保存した内容のまま
let haBPreset = false;
let haBDirty = false; // 管理者が③の日を押して選び直したか(月を切り替える前の確認に使う)
async function haLoadB() {
  haB = await api(`/api/admin/holiday/b?month=${encodeURIComponent(haMonth)}`);
  haBDirty = false;
  const cal = (haB.calendarDays || []).map(c => c.date);
  haBPreset = !haB.days.length && cal.length > 0;
  haBSel = new Set(haBPreset ? cal : haB.days);
}

/** 年間カレンダーの休み(この月の分)を選択に足す(保存は「保存」ボタンで) */
function haAddCalendarDays() {
  (haB && haB.calendarDays || []).forEach(c => haBSel.add(c.date));
  haRenderB();
}

async function haSaveBDays() {
  // 文言は描き直した後に出す(カレンダーと同じ枠の中にあるため、先に出すと描き直しで消える)
  const show = (color, text) => { const msg = haEl('ha-b-days-msg'); if (msg) { msg.style.color = color; msg.textContent = text; } };
  let r;
  try {
    r = await api('/api/admin/holiday/b-days', { method: 'PUT', body: { month: haMonth, dates: [...haBSel].sort() } });
  } catch (e) {
    show('#c05a5a', `保存できませんでした: ${e.message || e}`);
    return;
  }
  // 保存はできている。表示の読み直しに失敗しても「保存できませんでした」とは出さない(2026-12-22 レビュー指摘8)
  try {
    await haLoadB();
    if (!r.count) haBSel = new Set(); // 0日で保存した直後は、年間カレンダーの日を選び直さない(開き直すと、未保存の月として選択済みに戻る)
    haBPreset = false;
    haRenderB();
    show('#1f7a4d', `${haMonth} の「所」の日を ${r.count}日 保存しました`);
  } catch (e) {
    show('#b26a00', `${haMonth} の「所」の日を ${r.count}日 保存しました(表示の更新に失敗しました。画面を再読み込みしてください)`);
  }
}

function haBInfoHtml() {
  if (!haB) return '';
  const cnt = c => haB.members.filter(x => x.company === c).length;
  return `<p style="margin:10px 0 0;font-size:12px;color:#4a5b6c;line-height:1.7">登録済み: 吉村一建設 <b>${cnt('yoshimura')}人</b>、来夢エンジニア <b>${cnt('laim')}人</b>${haB.noTeam ? `<br><span style="color:#b26a00">班が未設定 ${haB.noTeam}人(日曜日と、出勤番がある土曜日をすべて「所」にします。当番表で班を設定してください)</span>` : ''}</p>`;
}

// 班の色(A=青・B=緑・C=橙。それ以外の班名は灰色)。出勤番=塗り、振替休日=枠だけ
const HA_TEAM_COLORS = { A: '#1e5fa8', B: '#1f8a4d', C: '#d9822b' };
const haTeamShort = t => String(t).normalize('NFKC').replace(/班$/, '').trim(); // 「Ａ班」「A」どちらも「A」にそろえる
const haTeamColor = t => HA_TEAM_COLORS[haTeamShort(t).toUpperCase()] || '#6b7d8f';
const haTeamName = t => haTeamShort(t) + '班';

function haTeamChipsHtml(date, on) {
  const rows = (haB.teamDays || []).filter(x => x.date === date);
  if (!rows.length) return '';
  const chips = rows.map(x => {
    const col = haTeamColor(x.team);
    const off = x.type === 'shift_holiday';
    const label = esc(haTeamShort(x.team));
    // 選択中(赤い背景)の日でも読めるよう、白地のチップにする
    return `<span class="ha-team-chip" title="${esc(x.team)}${off ? ' 振替休日' : ' 出勤番'}" style="display:inline-block;min-width:13px;padding:0 2px;border-radius:7px;font-size:9px;line-height:13px;font-weight:700;border:1.5px solid ${col};${off ? `background:#fff;color:${col}` : `background:${col};color:#fff`}">${label}</span>`;
  }).join('');
  return `<span style="display:flex;gap:2px;justify-content:center;flex-wrap:wrap;margin-top:2px">${chips}</span>`;
}

function haTeamLegendHtml() {
  const teams = [...new Set([...(haB.teamDays || []).map(x => x.team), ...haB.members.map(x => x.team).filter(Boolean)])].sort();
  if (!teams.length) return '';
  const count = t => haB.members.filter(x => x.team === t).length;
  const items = teams.map(t => {
    const col = haTeamColor(t);
    return `<span style="display:inline-flex;align-items:center;gap:4px;margin-right:10px"><span style="display:inline-block;min-width:13px;padding:0 2px;border-radius:7px;font-size:9px;line-height:13px;font-weight:700;background:${col};color:#fff;text-align:center">${esc(haTeamShort(t))}</span>${esc(haTeamName(t))} ${count(t)}人</span>`;
  }).join('');
  return `<p id="ha-b-legend" style="margin:8px 0 0;font-size:11px;color:#4a5b6c;line-height:1.9">${items}<br>塗りの印=その班の出勤番の日(その班以外は「所」) / 枠だけの印=その班の振替休日(その班の人だけ「所」)</p>`;
}

function haBHtml() {
  if (!haB) return '';
  const [y, m] = haMonth.split('-').map(Number);
  const n = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const first = new Date(Date.UTC(y, m - 1, 1)).getUTCDay();
  // 年間カレンダーの休みの名前(同じ日に複数あれば「・」でつなぐ)。holiday=祝日など(赤)・holiday_1=お盆・年末年始(オレンジ)
  const calByDate = new Map();
  (haB.calendarDays || []).forEach(c => {
    const cur = calByDate.get(c.date);
    calByDate.set(c.date, { label: cur ? [cur.label, c.label].filter(Boolean).join('・') : c.label, type: cur && cur.type === 'holiday_1' ? cur.type : c.type });
  });
  const cells = Array(first).fill('<div></div>');
  for (let d = 1; d <= n; d++) {
    const date = `${haMonth}-${String(d).padStart(2, '0')}`;
    const wd = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
    const on = haBSel.has(date);
    const c = on ? '#ffffff' : wd === 0 ? '#c05a5a' : wd === 6 ? '#2e6fc0' : '#1e3a5f';
    const cal = calByDate.get(date);
    const calColor = on ? '#ffffff' : cal && cal.type === 'holiday_1' ? '#d9822b' : '#c05a5a';
    const chips = haTeamChipsHtml(date, on);
    const calHtml = cal ? `<span class="ha-cal-label" style="display:block;font-size:9px;line-height:1.2;font-weight:500;color:${calColor};overflow:hidden;text-overflow:ellipsis;white-space:nowrap;padding:0 2px">${esc(cal.label || '休日')}</span>` : '';
    cells.push(`<button type="button" data-b-day="${date}"${cal ? ` data-cal-day="1" title="${esc(cal.label || '休日')}(年間カレンダー)"` : ''} style="border:1px solid ${on ? '#d64545' : cal ? '#f0c9c9' : '#dfe8f0'};background:${on ? '#d64545' : '#ffffff'};color:${c};border-radius:8px;padding:${cal || chips ? '4px 0 3px' : '8px 0'};font-size:13px;font-family:inherit;cursor:pointer;font-weight:${on ? 700 : 500};min-width:0">${d}${calHtml}${chips}</button>`);
  }
  const head = HA_WD.map((w, i) => `<div style="text-align:center;font-size:11px;color:${i === 0 ? '#c05a5a' : i === 6 ? '#2e6fc0' : '#6b7d8f'}">${w}</div>`).join('');
  const hasCal = calByDate.size > 0;
  // 選んだ日が保存済みの内容と違う間は、案内を出す(保存するまでCSVにも人数にも入らない。2026-12-22 レビュー指摘1・2)
  const noteStyle = 'margin:0 0 8px;font-size:12px;color:#b26a00;line-height:1.7;font-weight:600';
  const preset = haBPreset && haBUnsaved()
    ? `<p id="ha-b-preset" style="${noteStyle}">この月は「所」の日が登録されていません(まだ保存していない、または0日で保存した月です)。年間カレンダーの祝日・お盆・年末年始を選択済みにしています。内容を確かめて「この月の「所」の日を保存」を押すと登録されます(保存するまでCSVには入りません)。</p>`
    : haBUnsaved() ? `<p id="ha-b-unsaved" style="${noteStyle}">選んだ日は、まだ保存されていません。「この月の「所」の日を保存」を押すと登録されます(保存するまでCSVには入りません)。</p>` : '';
  return `<p style="margin:0 0 8px;font-size:12px;color:#4a5b6c;line-height:1.7">日付を押すと、その日が全員の「所」になります(赤=選択中)。日曜日は、班の出勤番の日を除いて自動で「所」になるので、選ばなくてかまいません。年間カレンダーで班の出勤番がある土曜日は、その班以外の人が自動で「所」になります。班の振替休日(年間カレンダー)も、その班の人だけ自動で「所」になります。${hasCal ? '日付の下の名前は、年間カレンダーの祝日・お盆・年末年始です。' : ''}</p>
    ${preset}
    <div style="display:grid;grid-template-columns:repeat(7,minmax(34px,1fr));gap:4px;max-width:340px">${head}${cells.join('')}</div>
    ${haTeamLegendHtml()}
    <div style="margin-top:8px;display:flex;flex-wrap:wrap;gap:8px;align-items:center"><button id="ha-b-days-save" type="button" style="border:1px solid #dfe8f0;background:#ffffff;border-radius:8px;padding:6px 14px;font-size:13px;font-family:inherit;cursor:pointer;color:#1e5fa8;font-weight:600">この月の「所」の日を保存</button>${hasCal ? '<button id="ha-b-days-cal" type="button" style="border:1px solid #dfe8f0;background:#ffffff;border-radius:8px;padding:6px 14px;font-size:13px;font-family:inherit;cursor:pointer;color:#4a5b6c">年間カレンダーの休みを選ぶ</button>' : ''}<span id="ha-b-days-msg" style="font-size:12px"></span></div>`;
}

function haRenderB() {
  const el = haEl('ha-b');
  if (el) el.innerHTML = haBHtml();
  const inf = haEl('ha-b-info');
  if (inf) inf.innerHTML = haBInfoHtml();
}

async function haSaveQuota(month) {
  const days = haEl(`ha-days-${month}`).value.trim();
  const deadline = haEl(`ha-dl-${month}`).value.trim();
  const msg = haEl('ha-quota-msg');
  if (days === '') { msg.style.color = '#c05a5a'; msg.textContent = `${month}: 休み日数を入れてください`; return; }
  try {
    await api('/api/admin/holiday/quota', { method: 'PUT', body: { month, days: Number(days), deadline } });
    msg.style.color = '#1f7a4d';
    msg.textContent = `${month} を保存しました`;
    await haLoadAll();
    haRender();
  } catch (e) {
    msg.style.color = '#c05a5a';
    msg.textContent = `${month} を保存できませんでした: ${e.message || e}`;
  }
}

/** ③の「所」の選択が、保存済みの内容と違うか(画面で選んだだけでは、CSVにも人数にも入らない) */
function haBUnsaved() {
  return !!haB && [...haBSel].sort().join() !== [...haB.days].sort().join();
}

async function haDownload(kind) {
  // Bグループが入るCSV(吉村一建設用・来夢エンジニア用)は、保存済みの「所」の日で作る。未保存の選択があれば確かめる(2026-12-22 レビュー指摘1)
  if ((kind === 'yoshimura' || kind === 'laim') && haBUnsaved()
    && !confirm(`③ の「所」の日が保存されていません(画面で選んでいるだけです)。\nCSVは保存済みの内容(${haB.days.length}日)で作ります。よろしいですか?\n(選んだ日を入れるには、先に「この月の「所」の日を保存」を押してください)`)) return;
  try {
    const r = await api(`/api/admin/holiday/export?month=${encodeURIComponent(haMonth)}${kind ? '&kind=' + kind : ''}`);
    // jinjerのテンプレートと同じ Shift_JIS(BOMなし)で渡す(サーバーが変換済み)
    const bin = atob(r.csvSjis);
    const bytes = Uint8Array.from(bin, c => c.charCodeAt(0));
    if (r.unmappable && r.unmappable.length) alert(`Shift_JISにできない文字があり「?」になりました: ${r.unmappable.join(' ')}\n該当の氏名をjinjerの表記に合わせて確認してください。`);
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([bytes], { type: 'text/csv' }));
    a.download = r.filename;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  } catch (e) { alert(`CSVを作れませんでした: ${e.message || e}`); }
}

function haOverviewHtml(o) {
  if (!o) return '';
  const [y, m] = o.month.split('-').map(Number);
  const n = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const dayHead = Array.from({ length: n }, (_, i) => {
    const wd = new Date(Date.UTC(y, m - 1, i + 1)).getUTCDay();
    const c = wd === 0 ? '#c05a5a' : wd === 6 ? '#2e6fc0' : '#6b7d8f';
    return `<th style="padding:4px 2px;font-size:11px;color:${c};min-width:26px;border-left:1px solid #f2f5f9">${i + 1}<br>${HA_WD[wd]}</th>`;
  }).join('');
  const rows = o.members.map(p => {
    const set = new Set(p.dates);
    const cnt = p.dates.length;
    const none = cnt === 0;
    const bad = o.days != null && cnt > o.days;
    const cells = Array.from({ length: n }, (_, i) => {
      const d = `${o.month}-${String(i + 1).padStart(2, '0')}`;
      return `<td style="text-align:center;font-size:11px;padding:4px 2px;border-left:1px solid #f2f5f9;${set.has(d) ? 'background:#fde8e8;color:#d64545;font-weight:700' : ''}">${set.has(d) ? '所' : ''}</td>`;
    }).join('');
    return `<tr style="border-top:1px solid #f2f5f9"><td style="padding:4px 10px;font-size:12px;white-space:nowrap;position:sticky;left:0;background:#ffffff">${esc(p.name)}</td><td style="padding:4px 6px;font-size:11px;color:#8a99a8;white-space:nowrap">${esc(p.dept)}</td><td style="padding:4px 8px;font-size:12px;text-align:center;white-space:nowrap;font-weight:700;color:${bad ? '#c05a5a' : none ? '#b26a00' : '#1e3a5f'}">${none ? '未入力' : `${cnt}/${o.days == null ? '-' : o.days}`}</td>${cells}</tr>`;
  }).join('');
  const done = o.members.filter(p => p.dates.length).length;
  return `<p style="margin:0 0 8px;font-size:12px;color:#4a5b6c">入力済み <b>${done}</b>人 / 対象 <b>${o.members.length}</b>人 ・ 休み日数 ${o.days == null ? '<span style="color:#c05a5a">未登録</span>' : o.days + '日'} ・ 締め切り ${o.deadline ? esc(o.deadline) : 'なし'}</p>
    <div style="overflow:auto;max-height:60vh;border:1px solid #e8edf3;border-radius:8px"><table style="border-collapse:collapse;min-width:100%"><thead><tr style="background:#f6f9fc"><th style="padding:4px 10px;text-align:left;font-size:11px;position:sticky;left:0;background:#f6f9fc">氏名</th><th style="font-size:11px;padding:4px 6px;text-align:left">所属</th><th style="font-size:11px;padding:4px 8px">日数</th>${dayHead}</tr></thead><tbody>${rows}</tbody></table></div>`;
}

let haOverview = null;
async function haLoadOverview() {
  haOverview = await api(`/api/admin/holiday/overview?month=${encodeURIComponent(haMonth)}`);
}

async function haLoadAll() {
  const [q, t] = await Promise.all([api('/api/admin/holiday/quota'), api('/api/admin/holiday/targets')]);
  haQuota = q.rows; haStart = q.startMonth; haCalLast = q.calendarLastMonth || ''; haTargets = t.rows; haExclude = t.exclude || []; haAExclude = t.aExclude || [];
  if (!haMonth) {
    const today = new Date(Date.now() + 9 * 3600 * 1000).toISOString().slice(0, 7); // 日本時間の月
    haMonth = haMonths().find(m => m >= today) || haStart;
  }
  await haLoadOverview();
  await haLoadB();
}

function haRender() {
  const q = new Map(haQuota.map(r => [r.month, r]));
  const sec = 'background:#ffffff;border-radius:12px;box-shadow:0 1px 3px rgba(30,60,100,0.08);padding:16px 18px';
  const h2 = 'margin:0 0 10px;font-size:15px;font-weight:700';
  const p = 'margin:0 0 10px;font-size:12px;color:#4a5b6c;line-height:1.7';
  const inp = 'border:1px solid #dfe8f0;border-radius:6px;padding:6px 8px;font-size:13px;font-family:inherit';
  const btn = 'border:1px solid #dfe8f0;background:#ffffff;border-radius:8px;padding:7px 14px;font-size:13px;font-family:inherit;cursor:pointer;color:#1e5fa8;font-weight:600;white-space:nowrap';
  const kinds = {};
  haTargets.forEach(t => { kinds[t.dept] = (kinds[t.dept] || 0) + 1; });
  const kindText = Object.keys(kinds).length ? '(' + Object.entries(kinds).map(([k, v]) => `${esc(k)} ${v}人`).join('、') + ')' : '';
  haEl('ha-body').innerHTML = `
    <div style="display:flex;flex-direction:column;gap:14px">
      <div class="ha-cols">
        <section class="ha-s1" style="${sec}">
          <h2 style="${h2}">① 対象者(Aグループ: 不動産部・ゆめすみか)</h2>
          <p style="${p}">不動産部・ゆめすみかのMS365グループのメンバーを、従業員ID付きで登録します(t-koi@yoshimuraichi.com は対象外)。人の入れ替わりがあったら、もう一度押してください。</p>
          <p style="${p}">登録済み: <b>${haTargets.length}人</b>${kindText}</p>
          <button id="ha-import" type="button" style="${btn}">MS365グループから対象者を取り込む</button>
          <p id="ha-import-msg" style="margin:8px 0 0;font-size:12px;min-height:16px"></p>
        </section>
        <section class="ha-s3" style="${sec}">
        <h2 style="${h2}">③ Bグループ(不動産部・ゆめすみか以外)の「所」</h2>
        <div>
          <div>
            <p style="${p}">本人の入力は無く、CSVの「所」は、日曜日と出勤番がある土曜日(どちらもその人の班の出勤番の日を除く)、その人の班の振替休日、下のカレンダーで選んで保存した日(祝日・会社の休み)になります。対象の月は、④ で選んだ月です。</p>
            <button id="ha-b-import" type="button" style="${btn}">MS365グループから名簿を取り込む</button>
            <p id="ha-b-import-msg" style="margin:8px 0 0;font-size:12px;min-height:16px"></p>
            <div id="ha-b-info">${haBInfoHtml()}</div>
          </div>
          <div id="ha-b" style="width:340px;max-width:100%;margin-top:12px">${haBHtml()}</div>
        </div>
      </section>
        <section class="ha-s2" style="${sec}">
          <h2 style="${h2}">② 月ごとの休み日数・締め切り</h2>
          <p style="${p}">休み日数は全員共通です。締め切りは、その日まで本人が変更できます(空欄=締め切りなし)。日数が未登録の月は、メンバーが申請できません。</p>
          <div class="ha-qhead"><span>月</span><span>休み日数</span><span>締め切り日</span><span></span></div>
          ${haMonths().map(m => {
            const r = q.get(m);
            return `<div class="ha-qrow">
              <div class="m" style="font-size:13px;font-weight:700;white-space:nowrap">${m.replace('-', '年')}月</div>
              <div class="d ha-q-days"><input id="ha-days-${m}" type="number" min="0" max="31" value="${r ? r.days : ''}" placeholder="日数" style="${inp};width:72px"><span style="font-size:12px">日</span></div>
              <div class="l"><input id="ha-dl-${m}" type="date" value="${r ? esc(r.deadline) : ''}" style="${inp}"></div>
              <div class="s"><button type="button" data-save-quota="${m}" style="${btn};width:100%;padding:6px 0">保存</button></div>
            </div>`;
          }).join('')}
          <p id="ha-quota-msg" style="margin:8px 0 0;font-size:12px;min-height:16px"></p>
        </section>
      </div>
      <section style="${sec}">
        <h2 style="${h2}">④ 申請の一覧とjinjer登録用CSV</h2>
        <div class="ha-csvbar">
          <select id="ha-month" style="${inp}">${haMonths().map(m => `<option value="${m}" ${m === haMonth ? 'selected' : ''}>${m.replace('-', '年')}月</option>`).join('')}</select>
          <button data-csv="yumesumika" type="button" style="${btn}">ゆめすみか用CSV</button>
          <button data-csv="yoshimura" type="button" style="${btn}">吉村一建設用CSV(不動産部を含む)</button>
          <button data-csv="laim" type="button" style="${btn}">来夢エンジニア用CSV</button>
          <button data-csv="" type="button" style="${btn};font-weight:400">シフト申請の全員分(確認用)</button>
        </div>
        <div class="ha-note">
          <div>休みの日は「所」、それ以外は空欄。文字コードはShift_JISで、jinjerのCSV登録用テンプレートと同じ並びです。</div>
          <div><b>ゆめすみか・不動産部</b>: 本人が選んだ日 ／ <b>吉村一建設(不動産部以外)・来夢エンジニア</b>: 日曜日・出勤番がある土曜日(班の出勤番を除く)+班の振替休日+ ③ で選んで保存した日</div>
        </div>
        <div id="ha-overview">${haOverviewHtml(haOverview)}</div>
      </section>
    </div>`;
}

(async function init() {
  try {
    const user = await Auth.init();
    if (!(user.roles || []).includes('Portal.Admin')) {
      haEl('ha-body').innerHTML = '<div style="padding:48px 24px;text-align:center;font-size:14px;color:#6b7d8f">この画面は Entra ID のアプリロール「Portal.Admin」を持つユーザーのみ利用できます。</div>';
      return;
    }
    haEl('ha-body').addEventListener('click', ev => {
      const b = ev.target.closest('button');
      if (!b) return;
      if (b.id === 'ha-import') haImport();
      else if (b.dataset.csv !== undefined) haDownload(b.dataset.csv);
      else if (b.id === 'ha-b-import') haImportB();
      else if (b.id === 'ha-b-days-save') haSaveBDays();
      else if (b.id === 'ha-b-days-cal') { haBDirty = true; haAddCalendarDays(); }
      else if (b.dataset.bDay) { const d = b.dataset.bDay; if (haBSel.has(d)) haBSel.delete(d); else haBSel.add(d); haBDirty = true; haRenderB(); }
      else if (b.dataset.saveQuota) haSaveQuota(b.dataset.saveQuota);
    });
    haEl('ha-body').addEventListener('change', async ev => {
      if (ev.target.id !== 'ha-month') return;
      // ③で日を選び直して保存していないまま月を変えると、その選択は消える(年間カレンダーの事前選択だけなら、開き直せば同じなので聞かない)
      if (haBDirty && haBUnsaved() && !confirm('③ で選んだ「所」の日が保存されていません。月を切り替えると、選んだ内容は消えます。よろしいですか?')) {
        ev.target.value = haMonth;
        return;
      }
      haMonth = ev.target.value;
      try { await haLoadOverview(); haEl('ha-overview').innerHTML = haOverviewHtml(haOverview); await haLoadB(); haRenderB(); }
      catch (e) { haEl('ha-overview').innerHTML = `<p style="color:#c05a5a;font-size:13px">読み込みに失敗しました: ${esc(e.message || e)}</p>`; }
    });
    await haLoadAll();
    haRender();
  } catch (e) {
    console.error(e);
    haEl('ha-body').innerHTML = `<p style="margin:0;color:#c05a5a;font-size:13px">読み込みに失敗しました: ${esc(e.message || e)}</p>`;
  }
})();
