// 公休希望の申請(メンバー用。スマホで押しやすいカレンダー)。2026-11-18・ユーザー依頼 #230。
// 自分の休みたい日(公休)をタップして選び、「保存」で申請する。承認は無い。締め切り(設定があれば)までは何度でも変更できる。
// 休み日数(全員共通・管理者が月ごとに登録)を超える選択はできない。サーバー(src/holiday.js)が同じ検証をする。
'use strict';

const hrEl = id => document.getElementById(id);
const WD = ['日', '月', '火', '水', '木', '金', '土'];
let state = null;      // /api/holiday/me の結果
let picked = new Set(); // 画面で選択中の日付
let saved = new Set();  // 保存済みの日付
let busy = false;

function hrShift(month, n) {
  const [y, m] = month.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1 + n, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

function hrDirty() {
  return picked.size !== saved.size || [...picked].some(d => !saved.has(d));
}

function hrMsg(text, ok) {
  const m = hrEl('hr-msg');
  if (m) { m.textContent = text || ''; m.style.color = ok ? '#1f7a4d' : '#c05a5a'; }
}

function hrRender() {
  const body = hrEl('hr-body');
  if (!state) return;
  if (!state.target) {
    hrEl('hr-title').textContent = '公休希望の申請';
    body.innerHTML = '<p style="margin:0;padding:16px;background:#ffffff;border-radius:12px;font-size:14px;color:#4a5b6c;line-height:1.7">この画面は、不動産部・ゆめすみかのメンバーが公休希望を申請するための画面です。あなたは申請の対象ではありません。</p>';
    return;
  }
  if (!state.month) {
    hrEl('hr-title').textContent = '公休希望の申請';
    body.innerHTML = '<p style="margin:0;padding:16px;background:#ffffff;border-radius:12px;font-size:14px;color:#4a5b6c;line-height:1.7">公休希望の申請は、2027年4月分から始まります。申請できる月になったら、この画面に出ます。</p>';
    return;
  }
  const [y, m] = state.month.split('-').map(Number);
  hrEl('hr-title').textContent = `${y}年${m}月`;
  const idx = state.months.findIndex(x => x.month === state.month);
  hrEl('hr-prev').disabled = idx <= 0;
  hrEl('hr-next').disabled = idx < 0 || idx >= state.months.length - 1;
  hrEl('hr-prev').style.opacity = hrEl('hr-prev').disabled ? '0.35' : '1';
  hrEl('hr-next').style.opacity = hrEl('hr-next').disabled ? '0.35' : '1';
  if (state.days == null && !saved.size) { // 休み日数が未登録で、申請も無い月(前の月は閲覧のみ)
    body.innerHTML = `<p style="margin:0;padding:16px;background:#ffffff;border-radius:12px;font-size:14px;color:#4a5b6c;line-height:1.7">${state.locked && state.lockReason ? esc(state.lockReason) + '。' : ''}この月の休み日数がまだ登録されていません。</p>`;
    return;
  }
  const n = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const first = new Date(Date.UTC(y, m - 1, 1)).getUTCDay();
  const locked = state.locked;
  const over = state.days != null && picked.size >= state.days;
  const cells = [];
  for (let i = 0; i < first; i++) cells.push('<div></div>');
  for (let d = 1; d <= n; d++) {
    const date = `${state.month}-${String(d).padStart(2, '0')}`;
    const on = picked.has(date);
    const past = date < state.today;
    const disabled = locked || past || (!on && over);
    const wd = (first + d - 1) % 7;
    const color = on ? '#ffffff' : wd === 0 ? '#c05a5a' : wd === 6 ? '#2e6fc0' : '#1e3a5f';
    const bg = on ? '#d64545' : past ? '#f4f6f9' : '#ffffff';
    cells.push(`<button type="button" data-date="${date}" ${disabled ? 'disabled' : ''} aria-pressed="${on}" style="height:48px;border:1px solid ${on ? '#d64545' : '#dfe8f0'};border-radius:8px;background:${bg};color:${color};font-size:15px;font-weight:${on ? 700 : 500};font-family:inherit;cursor:${disabled ? 'default' : 'pointer'};opacity:${disabled && !on ? 0.45 : 1};padding:0;display:flex;flex-direction:column;align-items:center;justify-content:center;line-height:1.15">${d}${on ? '<span style="font-size:10px;font-weight:700">休</span>' : ''}</button>`);
  }
  const remain = state.days == null ? 0 : state.days - picked.size;
  const counter = state.days == null ? `選択 <b style="color:#d64545">${picked.size}日</b>`
    : remain >= 0
    ? `今月の休み日数 <b>${state.days}日</b> ／ 選択 <b style="color:#d64545">${picked.size}日</b>(残り${remain}日)`
    : `選択が休み日数を超えています(${picked.size}日)`;
  const notice = locked
    ? `<p style="margin:0;padding:10px 12px;background:#fdf6e7;border-radius:8px;font-size:13px;color:#7a6420">変更できません: ${esc(state.lockReason)}</p>`
    : state.deadline ? `<p style="margin:0;font-size:12px;color:#6b7d8f">締め切り: ${esc(state.deadline)}(この日まで変更できます)</p>` : '';
  body.innerHTML = `
    <div style="background:#ffffff;border-radius:12px;box-shadow:0 1px 3px rgba(30,60,100,0.08);padding:12px">
      <div style="font-size:13px;color:#1e3a5f;margin-bottom:10px">${counter}</div>
      <div style="display:grid;grid-template-columns:repeat(7,1fr);gap:4px;text-align:center;font-size:12px;margin-bottom:4px">
        ${WD.map((w, i) => `<div style="color:${i === 0 ? '#c05a5a' : i === 6 ? '#2e6fc0' : '#6b7d8f'};font-weight:700">${w}</div>`).join('')}
      </div>
      <div id="hr-grid" style="display:grid;grid-template-columns:repeat(7,1fr);gap:4px">${cells.join('')}</div>
    </div>
    ${notice}
    ${locked ? '' : `<button id="hr-save" type="button" style="height:48px;border:none;border-radius:10px;background:#d64545;color:#ffffff;font-size:16px;font-weight:700;font-family:inherit;cursor:pointer;opacity:${hrDirty() ? 1 : 0.45}" ${hrDirty() ? '' : 'disabled'}>保存する</button>`}
    <p id="hr-msg" style="margin:0;min-height:18px;font-size:13px"></p>
    <p style="margin:0;font-size:11px;color:#8a99a8;line-height:1.6">休みにしたい日をタップして選び、「保存する」を押してください。もう一度タップすると解除できます。有給・振休・欠勤は、ここでは入力しません。</p>`;
}

async function hrLoad(month) {
  state = await api('/api/holiday/me' + (month ? `?month=${encodeURIComponent(month)}` : ''));
  saved = new Set(state.dates || []);
  picked = new Set(saved);
  hrRender();
}

async function hrSave() {
  if (busy || !state || !hrDirty()) return;
  busy = true;
  hrEl('hr-save').disabled = true;
  try {
    const r = await api('/api/holiday/me', { method: 'PUT', body: { month: state.month, dates: [...picked].sort() } });
    saved = new Set(r.dates);
    picked = new Set(saved);
    hrRender();
    hrMsg('保存しました', true);
  } catch (e) {
    hrRender();
    hrMsg(`保存できませんでした: ${e.message || e}`, false);
  } finally { busy = false; }
}

function hrGo(n) {
  if (!state || !state.month) return;
  if (hrDirty() && !confirm('保存していない変更があります。破棄して移動しますか?')) return;
  const idx = state.months.findIndex(x => x.month === state.month);
  const target = state.months[idx + n]; // 今月の前後2か月の範囲で、隣の月へ移る
  if (!target) return;
  hrLoad(target.month).catch(e => { hrEl('hr-body').innerHTML = `<p style="margin:0;color:#c05a5a;font-size:13px">読み込みに失敗しました: ${esc(e.message || e)}</p>`; });
}

(async function init() {
  try {
    await Auth.init();
    hrEl('hr-prev').addEventListener('click', () => hrGo(-1));
    hrEl('hr-next').addEventListener('click', () => hrGo(1));
    hrEl('hr-body').addEventListener('click', ev => {
      const t = ev.target.closest('button');
      if (!t || t.disabled) return;
      if (t.id === 'hr-save') return hrSave();
      const d = t.dataset.date;
      if (!d || !state || state.locked) return;
      if (picked.has(d)) picked.delete(d);
      else if (state.days != null && picked.size < state.days) picked.add(d);
      hrRender();
    });
    window.addEventListener('beforeunload', ev => { if (hrDirty()) { ev.preventDefault(); ev.returnValue = ''; } });
    await hrLoad('');
  } catch (e) {
    console.error(e);
    hrEl('hr-body').innerHTML = `<p style="margin:0;color:#c05a5a;font-size:13px">読み込みに失敗しました: ${esc(e.message || e)}</p>`;
  }
})();
