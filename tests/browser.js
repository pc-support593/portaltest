// 画面の確認(Edge をヘッドレスで操作。隔離したdevモードのサーバーに対して実行)
// 確認すること: 全ページの表示・PC/スマホ幅で横にはみ出さない・スマホのメニュー・お知らせの並びとNEW・
//               週の予定・スタッフ予定のタブ・通信失敗/無応答でも画面が表示される
// ※ 実際の会社のMS365(Graph)のデータでの表示は再現できない。テスト環境での確認は別に必要
'use strict';
const fs = require('fs');
const path = require('path');
const { ROOT, makeChecker, startSandbox, findEdge, launchEdge, sleep } = require('./lib/harness');
const { check, done } = makeChecker('browser');

const iso = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const addDays = n => { const d = new Date(); d.setDate(d.getDate() + n); return iso(d); };

(async () => {
  const edge = findEdge();
  if (!edge) { console.log('SKIP  Edge が見つからないため画面の確認を省略します(EDGE_PATH で指定できます)'); process.exit(3); }
  const sb = await startSandbox();
  const br = await launchEdge(edge);
  const api = async (method, url, body) => {
    const r = await fetch(sb.base + url, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    return r.json().catch(() => null);
  };
  const noOverflow = "document.documentElement.scrollWidth <= window.innerWidth + 1";
  try {
    // ---- 全ページ: 表示される・横にはみ出さない(PC 1280 / スマホ 390) ----
    // 機能が無効な環境では配信されないページ(出勤状況=jinjerキーが必要。本日のお休み=ENABLE_DAYOFFS)は、無効のときに404であることを確認する
    const gated = ['attendance.html', 'shift-table.html', 'today-off.html'];
    for (const p of gated) check(`${p}: キー未設定では配信されない(404)`, (await fetch(`${sb.base}/${p}`)).status === 404);
    const pages = fs.readdirSync(path.join(ROOT, 'public')).filter(f => f.endsWith('.html') && f !== 'igrace-login.html' && !gated.includes(f)).sort();
    for (const p of pages) {
      for (const w of [1280, 390]) {
        const shown = await br.open(`${sb.base}/${p}`, w);
        check(`${p} (${w}px): ログイン確認後に表示される`, shown);
        if (shown) {
          await sleep(500); // 初期描画の完了待ち
          const widths = await br.evaluate("[document.documentElement.scrollWidth, window.innerWidth].join('/')");
          check(`${p} (${w}px): 横にはみ出さない`, await br.evaluate(noOverflow), widths);
        }
      }
    }

    // ---- スマホ: ハンバーガーメニュー(第1段階) ----
    await br.open(`${sb.base}/index.html`, 390);
    const burger = await br.evaluate("!!document.querySelector('.portal-burger')");
    check('スマホ(390px): ハンバーガーボタンがある', burger);
    if (burger) {
      await br.evaluate("document.querySelector('.portal-burger').click()");
      check('スマホ: ボタンでメニューが開く', await br.evaluate("document.querySelector('.portal-mobile-menu').classList.contains('open')"));
      await br.evaluate("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))");
      check('スマホ: Escでメニューが閉じる', await br.evaluate("!document.querySelector('.portal-mobile-menu').classList.contains('open')"));
    }
    // スマホのトップの枠の並び(2026-11-06・ユーザー指示): お知らせ→今日の予定→業務システムリンク→全社スケジュール→社内規程(画面上の縦の位置で確認)
    const SP_TOP_ORDER = "(() => { const ids = ['sec-news','sec-today','sec-links','sec-schedule','sec-policies']; const ys = ids.map(id => document.getElementById(id).getBoundingClientRect().top); return ys.every((y, i) => i === 0 || y > ys[i - 1]); })()";
    check('スマホ(390px): トップの枠がお知らせ→今日の予定→業務システムリンク→全社スケジュール→社内規程の順', await br.evaluate(SP_TOP_ORDER));
    // 個人が並べ替えて保存した人(custom)は、スマホでもその配置(左の列→右の列)のまま
    await br.evaluate("applyLayout({ left: ['policies','today'], right: ['links','schedule','news','tasks'], custom: true })");
    check('スマホ: 個人が並べ替えた人は、保存した配置(左の列→右の列)のまま', await br.evaluate("(() => { const ids = ['sec-policies','sec-today','sec-links','sec-schedule','sec-news']; const ys = ids.map(id => document.getElementById(id).getBoundingClientRect().top); return ys.every((y, i) => i === 0 || y > ys[i - 1]); })()"));
    await br.evaluate("applyLayout({ left: ['news','schedule','links'], right: ['today','policies','tasks'], custom: false })");
    check('スマホ: 並べ替えていない人は、スマホ用の並びに戻る', await br.evaluate(SP_TOP_ORDER));

    // ---- スマホのトップの並び: 保存→開き直す の一連の流れ(2026-11-11・レビュー指摘5) ----
    const orderIs = ids => `(() => { const ys = ${JSON.stringify(ids)}.map(id => document.getElementById(id).getBoundingClientRect().top); return ys.every((y, i) => i === 0 || y > ys[i - 1]); })()`;
    const HAS_CUSTOM = "document.querySelector('.top-grid').classList.contains('layout-custom')";
    const DEFAULT7 = { left: ['news', 'schedule', 'links'], right: ['today', 'policies', 'tasks', 'tools'] };
    await api('PUT', '/api/layout', { left: ['policies', 'today'], right: ['links', 'schedule', 'news', 'tasks', 'tools'] });
    await br.open(`${sb.base}/index.html`, 390, 900, HAS_CUSTOM);
    check('スマホ(流れ): 並べ替えて保存した人は、開き直しても保存した配置(左の列→右の列)', await br.evaluate(HAS_CUSTOM) && await br.evaluate(orderIs(['sec-policies', 'sec-today', 'sec-links', 'sec-schedule', 'sec-news'])));
    // 前回の配置をブラウザに覚えておくので、配置の応答が返らなくても、開いた直後から保存した配置で出る(並びが途中で切り替わらない。指摘4)
    await br.setPreScript("(() => { const f = window.fetch; window.fetch = (u, o) => /\\/api\\/layout/.test(String(u)) ? new Promise(() => {}) : f(u, o); })();");
    await br.open(`${sb.base}/index.html`, 390);
    check('スマホ(流れ): 配置の応答が返らなくても、前回の配置ですぐに表示される', await br.evaluate(HAS_CUSTOM) && await br.evaluate(orderIs(['sec-policies', 'sec-today', 'sec-links', 'sec-schedule', 'sec-news'])));
    // 前回の配置が無く(ブラウザの保存を消した状態)、配置の取得にも失敗したら、スマホ用の並び
    await br.setPreScript("(() => { try { localStorage.clear(); } catch {} const f = window.fetch; window.fetch = (u, o) => /\\/api\\/layout/.test(String(u)) ? Promise.reject(new TypeError('Failed to fetch')) : f(u, o); })();");
    await br.open(`${sb.base}/index.html`, 390);
    check('スマホ(流れ): 配置の取得に失敗したら、スマホ用の並び', !(await br.evaluate(HAS_CUSTOM)) && await br.evaluate(SP_TOP_ORDER));
    await br.setPreScript(null);
    // 以前の初期配置(09-07〜10-08)のまま保存している人は、並べ替えていない扱い(案1)
    await api('PUT', '/api/layout', { left: ['news', 'links', 'policies'], right: ['today', 'schedule', 'tasks', 'tools'] });
    await br.open(`${sb.base}/index.html`, 390, 900, `!(${HAS_CUSTOM})`);
    check('スマホ(流れ): 以前の初期配置のまま保存している人は、スマホ用の並び', !(await br.evaluate(HAS_CUSTOM)) && await br.evaluate(SP_TOP_ORDER));
    // 保存の直後も、サーバーの判定に合わせる(初期配置に戻して保存したら、スマホ用の並び。指摘3)
    await api('PUT', '/api/layout', { left: ['policies', 'today'], right: ['links', 'schedule', 'news', 'tasks', 'tools'] });
    await br.open(`${sb.base}/index.html`, 390, 900, HAS_CUSTOM);
    await br.evaluate(`(async () => { applyLayout(${JSON.stringify({ ...DEFAULT7, custom: true })}); await saveLayout(); })()`);
    check('スマホ(流れ): 初期配置に戻して保存した直後に、スマホ用の並びになる', !(await br.evaluate(HAS_CUSTOM)) && await br.evaluate(SP_TOP_ORDER));
    check('スマホ(流れ): 保存の直後に、ブラウザの前回の配置も「並べ替えていない」に更新される', await br.evaluate("JSON.parse(localStorage.getItem(layoutCacheKey)).custom === false"));
    // 前回の配置は人ごと: 別の人のキーに並べ替えた配置があっても使わない(共有PC)。応答が返らない状況で確認
    const myKey = await br.evaluate('layoutCacheKey');
    const CUSTOM_CACHE = JSON.stringify(JSON.stringify({ left: ['policies', 'today'], right: ['links', 'schedule', 'news', 'tasks', 'tools'], custom: true }));
    await br.setPreScript(`(() => { try { localStorage.clear(); localStorage.setItem('portal.topLayout.other@example.com', ${CUSTOM_CACHE}); } catch {} const f = window.fetch; window.fetch = (u, o) => /\\/api\\/layout/.test(String(u)) ? new Promise(() => {}) : f(u, o); })();`);
    await br.open(`${sb.base}/index.html`, 390);
    check('スマホ(流れ): 別の人の前回の配置は使わない', !!myKey && !(await br.evaluate(HAS_CUSTOM)) && await br.evaluate(SP_TOP_ORDER));
    // 自分のキーの値が壊れていても止まらず、サーバーの配置で表示する
    await api('PUT', '/api/layout', { left: ['policies', 'today'], right: ['links', 'schedule', 'news', 'tasks', 'tools'] });
    await br.setPreScript(`(() => { try { localStorage.clear(); localStorage.setItem(${JSON.stringify(myKey)}, '{broken'); } catch {} })();`);
    await br.open(`${sb.base}/index.html`, 390, 900, HAS_CUSTOM);
    check('スマホ(流れ): 前回の配置が壊れていても、サーバーの配置で表示される', await br.evaluate(HAS_CUSTOM) && await br.evaluate(orderIs(['sec-policies', 'sec-today', 'sec-links', 'sec-schedule', 'sec-news'])));
    await br.setPreScript(null);
    await api('PUT', '/api/layout', DEFAULT7);
    await br.evaluate("(() => { try { localStorage.clear(); } catch {} })()");
    await br.open(`${sb.base}/index.html`, 1280);
    check('PC(1280px): トップは従来どおり2列(お知らせの右に今日の予定)', await br.evaluate("(() => { const n = document.getElementById('sec-news').getBoundingClientRect(), t = document.getElementById('sec-today').getBoundingClientRect(); return t.left > n.right && Math.abs(t.top - n.top) < 2; })()"));
    check('PC(1280px): ハンバーガーは表示されない', await br.evaluate("(() => { const b = document.querySelector('.portal-burger'); return !b || getComputedStyle(b).display === 'none'; })()"));

    // ---- 便利なツール(2026-11-07): PCは社内規程の下に説明つきのタイル、スマホは表示しない ----
    await br.open(`${sb.base}/index.html`, 1280, 900, "document.getElementById('tool-links').textContent.trim().length > 0");
    check('便利なツール: 未登録の間は「まだ登録がありません」', await br.evaluate("/まだ登録がありません/.test(document.getElementById('tool-links').textContent)"));
    await api('POST', '/api/admin/tools', { char: 'F', label: 'Forms', description: 'アンケートを作って回答を集計できる', url: 'https://forms.office.com/' });
    await api('POST', '/api/admin/tools', { char: 'N', label: 'OneNote', description: '', url: 'https://www.onenote.com/' });
    await br.open(`${sb.base}/index.html`, 1280, 900, "document.querySelectorAll('#tool-links [data-tile-id]').length === 2");
    check('便利なツール(PC): 説明つきのタイルが出る(説明が空のタイルは説明なし)', await br.evaluate("(() => { const t = [...document.querySelectorAll('#tool-links [data-tile-id]')]; return t.length === 2 && /Forms/.test(t[0].textContent) && t[0].querySelector('.tile-desc').textContent === 'アンケートを作って回答を集計できる' && !t[1].querySelector('.tile-desc') && t[0].target === '_blank'; })()"));
    check('便利なツール(PC): 右の列の一番下(社内規程の下)', await br.evaluate("(() => { const p = document.getElementById('sec-policies'), s = document.getElementById('sec-tools'); return p.parentElement.id === 'col-right' && p.parentElement.lastElementChild === s && s.getBoundingClientRect().top > p.getBoundingClientRect().bottom; })()"));
    await br.open(`${sb.base}/index.html`, 390);
    check('便利なツール(スマホ390px): 表示しない', await br.evaluate("getComputedStyle(document.getElementById('sec-tools')).display === 'none'"));
    await br.evaluate("applyLayout({ left: ['tools','policies','today'], right: ['links','schedule','news','tasks'], custom: true })");
    check('便利なツール(スマホ): 並べ替えた人でも表示しない', await br.evaluate("getComputedStyle(document.getElementById('sec-tools')).display === 'none'"));

    // ---- ITサポート(2026-12-08): TOPの上部。電話は押して発信できる。Formsは準備中。PC・スマホとも表示 ----
    await br.open(`${sb.base}/index.html`, 1280);
    check('ITサポートデスク(PC): あいさつ行の右端にボタンがあり、右の列の枠には入っていない(並べ替えの対象外)', await br.evaluate("(() => { const h = document.getElementById('it-support-head'), g = document.getElementById('greeting'), r = h.getBoundingClientRect(), gr = g.getBoundingClientRect(), c = document.getElementById('col-right').getBoundingClientRect(); return /ITサポートデスク\\(システムで困ったら\\)/.test(h.textContent) && r.height > 0 && r.left > gr.right && Math.abs(r.right - c.right) < 2 && !document.getElementById('sec-itsupport') && !document.querySelector('[data-section=itsupport]'); })()"));
    check('ITサポートデスク: 初めは閉じていて、ボタンだけが見える(中身・電話番号は出ない)', await br.evaluate("(() => { const b = document.getElementById('it-support'), h = document.getElementById('it-support-head'); return b.hidden && b.getBoundingClientRect().height === 0 && h.getAttribute('aria-expanded') === 'false'; })()"));
    check('ITサポートデスク: 押すと、ページの上に重ねて開く(下の枠の位置は動かない)・右の列の右端と幅に合う', await br.evaluate("(() => { const b = document.getElementById('it-support'), h = document.getElementById('it-support-head'), n = document.getElementById('sec-news'), t0 = n.getBoundingClientRect().top; h.click(); const p = b.getBoundingClientRect(), c = document.getElementById('col-right').getBoundingClientRect(), t1 = n.getBoundingClientRect().top; const ok = !b.hidden && p.height > 0 && getComputedStyle(b).position === 'absolute' && Math.abs(t1 - t0) < 1 && Math.abs(p.right - c.right) < 2 && Math.abs(p.width - c.width) < 2 && h.getAttribute('aria-expanded') === 'true' && p.top > h.getBoundingClientRect().bottom - 1; return ok; })()"));
    check('ITサポートデスク: 電話番号は tel: リンク(ハイフンなし)・受付時間と伝える内容・「まるごとサポート」の表記がある', await br.evaluate("(() => { const a = document.getElementById('it-support-tel'), t = document.getElementById('it-support').textContent; return a.getAttribute('href') === 'tel:0120160510' && /0120-160-510/.test(a.textContent) && /9:00〜17:30/.test(t) && /072-235-0488/.test(t) && /来夢エンジニア・ゆめすみか/.test(t) && /まるごとサポート/.test(t) && !/丸ごとサポート/.test(t); })()"));
    check('ITサポートデスク: ②(問い合わせフォーム・NTTの資料)は一旦表示しない', await br.evaluate("(() => { const t = document.getElementById('it-support'), f = document.getElementById('it-support-form'), p = [...t.querySelectorAll('a[href$=\".pdf\"]')]; return f.getBoundingClientRect().height === 0 && p.length === 2 && p.every(a => a.getBoundingClientRect().height === 0) && !/②/.test(t.innerText); })()"));
    check('ITサポートデスク: ✕・もう一度ボタン・枠の外のクリック・Escで閉じる', await br.evaluate("(() => { const b = document.getElementById('it-support'), h = document.getElementById('it-support-head'); const res = []; document.getElementById('it-support-close').click(); res.push(b.hidden); h.click(); h.click(); res.push(b.hidden); h.click(); document.body.click(); res.push(b.hidden); h.click(); document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); res.push(b.hidden); h.click(); b.click(); res.push(!b.hidden); document.body.click(); return res.every(Boolean) && b.hidden; })()"));
    await br.open(`${sb.base}/index.html`, 390);
    check('ITサポートデスク(スマホ390px): ボタンが表示され、開いても横にはみ出さず、電話番号が押せる', await br.evaluate("(() => { const h = document.getElementById('it-support-head'); const ok0 = h.getBoundingClientRect().height > 0 && h.getBoundingClientRect().right <= document.documentElement.clientWidth + 1; h.click(); const b = document.getElementById('it-support').getBoundingClientRect(), t = document.getElementById('it-support-tel').getBoundingClientRect(); return ok0 && b.left >= -1 && b.right <= document.documentElement.clientWidth + 1 && t.height > 0 && document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1; })()"));

    // ---- お知らせ: 固定/重要が先頭・NEW・期限切れは出さない ----
    const today = iso(new Date());
    await api('POST', '/api/admin/news', { tag: 'お知らせ', title: 'N-通常新しい', date: today });
    await api('POST', '/api/admin/news', { tag: 'お知らせ', title: 'N-通常古い', date: addDays(-20), expires: addDays(30) });
    await api('POST', '/api/admin/news', { tag: '重要', title: 'N-重要', date: addDays(-10), expires: addDays(30) });
    await api('POST', '/api/admin/news', { tag: 'お知らせ', title: 'N-固定', date: addDays(-15), expires: addDays(30), pinned: '1' });
    await api('POST', '/api/admin/news', { tag: 'お知らせ', title: 'N-期限切れ', date: addDays(-40), expires: addDays(-5) });
    await br.open(`${sb.base}/index.html`, 1280, 900, "document.querySelectorAll('#news-list [data-news]').length > 0");
    const rows = JSON.parse(await br.evaluate("JSON.stringify([...document.querySelectorAll('#news-list [data-news]')].map(b => b.textContent.replace(/\\s+/g, ' ').trim()))"));
    const titles = rows.map(r => (r.match(/N-[ぁ-んァ-ヶ一-龠]+/) || [''])[0]);
    check('お知らせ: 期限切れはトップに出ない', !titles.includes('N-期限切れ'), titles.join());
    check('お知らせ: 重要・固定が先頭の2件', new Set(titles.slice(0, 2)).size === 2 && titles.slice(0, 2).every(t => t === 'N-重要' || t === 'N-固定'), titles.join());
    check('お知らせ: その後は掲載日の新しい順', titles.slice(2).join() === 'N-通常新しい,N-通常古い', titles.join());
    check('お知らせ: NEWは掲載7日以内だけ', rows.filter(r => r.includes('NEW')).length === 1 && rows.find(r => r.includes('N-通常新しい')).includes('NEW'), rows.join(' | '));
    // お知らせのカテゴリ: PCでは出す・スマホでは出さない(トップの一覧・お知らせの詳細・過去のお知らせ。2026-11-17・ユーザー指示)。全社スケジュールの詳細の「全社行事」は出す
    const tagsShown = "[...document.querySelectorAll('.news-tag')].filter(e => e.getClientRects().length > 0).length";
    check('お知らせ(PC): カテゴリが出る', await br.evaluate(`document.querySelectorAll('#news-list .news-tag').length === 4 && ${tagsShown} === 4`));
    await br.open(`${sb.base}/index.html`, 390, 900, "document.querySelectorAll('#news-list [data-news]').length > 0");
    check('お知らせ(スマホ): 一覧にカテゴリが出ない(タイトル・NEWは出る)', await br.evaluate(`document.querySelectorAll('#news-list .news-tag').length === 4 && ${tagsShown} === 0 && /N-重要/.test(document.getElementById('news-list').textContent) && /NEW/.test(document.getElementById('news-list').textContent)`));
    await br.evaluate("document.querySelector('#news-list [data-news]').click()");
    check('お知らせ(スマホ): 詳細にもカテゴリが出ない', await br.evaluate(`!!document.getElementById('modal-box') && document.querySelectorAll('#modal-box .news-tag').length === 1 && ${tagsShown} === 0`));
    await br.evaluate("closeModal(); openNewsListModal([{ tag: '総務', title: 'N-過去', date: '2026-01-05' }])");
    check('お知らせ(スマホ): 過去のお知らせの一覧にもカテゴリが出ない', await br.evaluate(`/N-過去/.test(document.body.textContent) && document.querySelectorAll('.news-tag').length >= 1 && ${tagsShown} === 0`));
    // 発信元(2026-12-21): お知らせの詳細は、発信元(登録した人の部署)があるときだけ「発信: ○○」を出す。全社行事の詳細には出さない
    await br.evaluate("closeModal(); openModal({ isNews: true, tag: '総務', title: 'N-部署あり', date: '12/21 掲載', body: 'b', owner: '営業部', attachments: [] })");
    check('お知らせの詳細: 発信元があれば「発信: 営業部」を出す', await br.evaluate("/発信: 営業部/.test(document.getElementById('modal-box').textContent)"));
    await br.evaluate("closeModal(); openModal({ isNews: true, tag: '総務', title: 'N-部署なし', date: '12/21 掲載', body: 'b', owner: '', attachments: [] })");
    check('お知らせの詳細: 発信元が空なら「発信」を出さない', await br.evaluate("!/発信/.test(document.getElementById('modal-box').textContent)"));
    await br.evaluate("closeModal(); openModal({ tag: '全社行事', tagColor: '#2f6f8f', tagBg: '#e5f0f7', date: '1/1', title: 'S-行事', body: '', owner: '総務部', attachments: [] })");
    check('全社スケジュールの詳細(スマホ): 「全社行事」の表示は残る', await br.evaluate("[...document.querySelectorAll('#modal-box span')].some(s => s.textContent === '全社行事' && s.getClientRects().length > 0)"));
    await br.evaluate("closeModal()");

    // ---- システム案内(案B・案C。枠組み): トップのメニューにリンクがあり、ページが動く ----
    await br.open(`${sb.base}/index.html`, 1280);
    check('トップのメニューに「システム案内B」「システム案内C」がある', await br.evaluate("['system-guide-b.html', 'system-guide-c.html'].every(h => !!document.querySelector('header a[href=\"' + h + '\"]'))"));
    // 案B: 記事がまだ無い間は、仮の記事(プレビュー)を表示する
    await br.open(`${sb.base}/system-guide-b.html`, 1280, 900, "document.querySelectorAll('#gb-cats [data-cat]').length > 0");
    check('案B: 記事が無い間は、仮の記事(プレビュー)と案内を表示する', await br.evaluate("document.getElementById('gb-preview').style.display !== 'none' && document.querySelectorAll('#gb-list [data-article]').length > 0"));
    // 案B: 記事と添付(PDF)を登録 → DBの記事を表示・添付の中の文字で検索できる
    const mkG = async o => (await api('POST', '/api/admin/guide', o)).id;
    const gA = await mkG({ cat: 'network', kind: '手順', title: '社外から使う方法', body: '手順の説明', popular: '1' });
    const gB = await mkG({ cat: 'jinjer', kind: 'FAQ', title: '打刻の直し方', body: '打刻を修正したいとき' });
    const gC = await mkG({ cat: 'jinjer', kind: '申請', title: '休暇の申請方法', body: '申請の手順' });
    const upRes = await fetch(`${sb.base}/api/attachments?kind=guide&itemId=${gA}&name=${encodeURIComponent('VPNマニュアル.pdf')}`, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: fs.readFileSync(path.join(__dirname, 'fixtures', 'manual-ja.pdf')) });
    check('案B: 記事にPDFを添付できる', upRes.status === 200);
    await br.open(`${sb.base}/system-guide-b.html`, 1280, 900, "document.querySelectorAll('#gb-cats [data-cat]').length > 0 && document.getElementById('gb-preview').style.display === 'none'");
    check('案B: 登録した記事を表示し、仮の記事の案内は出ない・初期表示は「よくある困りごと」', await br.evaluate("document.getElementById('gb-preview').style.display === 'none' && document.querySelectorAll('#gb-cats [data-cat]').length === 5 && document.getElementById('gb-list-title').textContent === 'よくある困りごと' && document.querySelectorAll('#gb-list [data-article]').length === 1"));
    await br.evaluate("document.querySelector('#gb-cats [data-cat=jinjer]').click()");
    check('案B: 分野を押すと、その分野の記事だけに絞られる', await br.evaluate("document.getElementById('gb-list-title').textContent.includes('jinjer') && document.querySelectorAll('#gb-list [data-article]').length === 2"));
    await br.evaluate("document.querySelector('#gb-list [data-article]').click()");
    check('案B: 記事を押すと本文が開く', await br.evaluate("document.getElementById('gb-article').style.display !== 'none' && document.querySelector('#gb-article h2').textContent.length > 0"));
    await br.evaluate("(() => { const s = document.getElementById('gb-search'); s.value = '多要素認証'; s.dispatchEvent(new Event('input')); })()");
    await br.open(`${sb.base}/system-guide-b.html`, 1280, 900, "document.querySelectorAll('#gb-cats [data-cat]').length > 0"); // 画面を開き直して、検索欄の動きを別に確認
    await br.evaluate("(() => { const s = document.getElementById('gb-search'); s.value = '多要素認証'; s.dispatchEvent(new Event('input')); })()");
    await sleep(1200); // 入力から検索までの待ち(0.25秒)+サーバーの応答
    check('案B: 検索で、添付PDFの中の文字が見つかり、該当する添付と抜粋が出る', await br.evaluate("document.querySelectorAll('#gb-list [data-article]').length === 1 && document.getElementById('gb-list').textContent.includes('VPNマニュアル.pdf') && document.getElementById('gb-list').textContent.includes('多要素認証')"));
    await br.evaluate("document.querySelector('#gb-list [data-article]').click()");
    check('案B: 記事に添付ファイルのダウンロードボタンがある', await br.evaluate("document.querySelectorAll('#gb-article [data-dl]').length === 1 && document.getElementById('gb-article').textContent.includes('VPNマニュアル.pdf')"));
    await br.evaluate("(() => { const s = document.getElementById('gb-search'); s.value = '存在しない言葉'; s.dispatchEvent(new Event('input')); })()");
    await sleep(1000);
    check('案B: 該当なしの表示', await br.evaluate("document.getElementById('gb-list').textContent.includes('該当する記事はありません')"));
    await br.open(`${sb.base}/system-guide-c.html`, 1280, 900, "document.querySelectorAll('#gc-cats section').length > 0");
    check('案C: 分野のカードが5つ・リンク未設定は「準備中」', await br.evaluate("document.querySelectorAll('#gc-cats section').length === 5 && document.getElementById('gc-cats').textContent.includes('準備中')"));
    check('案C: 外部リンクは新しいタブで開く', await br.evaluate("[...document.querySelectorAll('#gc-cats a[href^=https]')].every(a => a.target === '_blank' && a.rel.includes('noopener'))"));

    // ---- 組織図(枠組み): メニューにあり、部門の列・階層の枠が描ける(devモードは社員名簿の取得ができないため、疑似データを渡して描く) ----
    await br.open(`${sb.base}/index.html`, 1280);
    check('トップのメニューに「組織図」がある', await br.evaluate("!!document.querySelector('header a[href=\"organization-chart.html\"]')"));
    // スマホ幅(390px)では、☰メニューにも検索にも「組織図」を出さない(2026-10-26・ユーザー指示)。PC幅には出る
    await br.open(`${sb.base}/index.html`, 390);
    check('スマホ幅(390px): ☰メニューに「組織図」が無い(他の項目はある)。ホームの検索にも出ない', await br.evaluate("(() => { const links = [...document.querySelectorAll('.portal-mobile-menu a')].map(a => a.textContent); return links.length >= 4 && links.includes('社員名簿') && !links.includes('組織図') && !searchPortalPages('組織図').some(p => p.url === 'organization-chart.html') && searchPortalPages('組織図').some(p => p.url === 'organization.html'); })()"));
    await br.open(`${sb.base}/index.html`, 1280);
    check('PC幅(1280px): ホームの検索には「組織図」が出る', await br.evaluate("searchPortalPages('組織図').some(p => p.url === 'organization-chart.html')"));
    // メニュー「出勤関連」(公休希望。2026-12-22・ユーザー指示): devモードは常に表示。上部メニュー→入力画面、ユーザーメニュー(管理者)→管理画面。検索の候補には出さない
    await sleep(600);
    check('メニュー「出勤関連」: 上部のメニュー(入力画面へ)とユーザーメニュー(管理画面へ。管理者)に出る・検索には出ない', await br.evaluate("(() => { const n = document.getElementById('attendance-nav-link'), m = document.getElementById('attendance-admin-link'); return !!n && n.style.display !== 'none' && n.textContent.startsWith('出勤関連') && n.getAttribute('href') === 'holiday-request.html' && !!m && m.style.display !== 'none' && m.textContent === '出勤関連' && m.getAttribute('href') === 'holiday-admin.html' && !searchPortalPages('公休').some(p => p.url === 'holiday-request.html'); })()"));
    // 「出勤関連」は、クリックで小メニュー(ユーザー名のメニューと同じ見た目)を開く。キー未設定の環境では出勤状況・月の休み予定表は出ない(2026-12-22・ユーザー指示)
    await br.evaluate("document.getElementById('attendance-nav-link').click()");
    await sleep(300);
    check('「出勤関連」をクリックすると小メニューが開く(シフト申請。キー未設定なので出勤状況・月の休み予定表は無い)・移動はしない', await br.evaluate("(() => { const p = document.querySelector('.portal-nav-menu'); const t = [...p.querySelectorAll('a')].map(x => x.textContent); return p.style.display === 'flex' && t.join() === 'シフト申請' && location.pathname.endsWith('index.html') && document.getElementById('attendance-nav-link').getAttribute('aria-expanded') === 'true'; })()"));
    await br.evaluate("document.body.click()");
    await sleep(200);
    check('小メニューは、外をクリックすると閉じる', await br.evaluate("document.querySelector('.portal-nav-menu').style.display === 'none'"));
    // お知らせ・全社スケジュールの本文のURLは、新しいタブで開くリンクになる(2026-10-26・ユーザー依頼)。本文のHTMLはリンクにしない
    check('トップのお知らせ等の本文: URLは新しいタブで開くリンクになり、<script>などはリンクにならずエスケープされる', await br.evaluate("(() => { openModal({ tag: 'お知らせ', tagColor: '#2e6fc0', tagBg: '#e8f0fa', date: '', title: 't', body: '資料 https://example.com/a?x=1&y=2 です <b>x</b>', owner: '総務部', attachments: [] }); const a = document.querySelector('#modal-root a[href^=\"https://example.com/a\"], a[href^=\"https://example.com/a\"]'); const root = a && a.closest('p'); return !!a && a.target === '_blank' && a.rel.includes('noopener') && a.textContent === 'https://example.com/a?x=1&y=2' && !!root && root.textContent.includes('<b>x</b>') && !root.querySelector('b'); })()"));
    await br.open(`${sb.base}/organization-chart.html`, 1280);
    await br.evaluate(`(() => {
      const P = (name, email, title, empType) => ({ name, email, title: title || '', empType: empType || '', phone: '' });
      const org = { left: [{ dept: '会長', members: [P('友藤 昭弘', 'a@x.com', '', '1')] }, { dept: '社長', members: [P('友藤 忠昭', 'b@x.com', '', '1')] }, { dept: '専務', members: [P('東 伸考', 'c@x.com', '', '2')] },
        { dept: '総務部', members: [P('部長 一', 'd@x.com', '部長', '3'), P('課長 二', 'e@x.com'), P('一般 三', 'f@x.com')] }], right: [], names: {} };
      renderOrgChart(buildOrgChart(org, [{ email: 'e@x.com', dept: '', title: '課長', sort: 0 }]));
    })()`);
    check('組織図: 部門の列が9つ・①会長社長/②専務の枠・③部長・⑤課長が描かれる', await br.evaluate("document.querySelectorAll('.oc-col').length === 9 && document.querySelector('.oc-l1').textContent.includes('友藤 昭弘') && document.querySelector('.oc-l1').textContent.includes('友藤 忠昭') && document.querySelector('.oc-l2').textContent.includes('東 伸考') && document.querySelector('.oc-l3').textContent.includes('部長 一') && document.querySelector('.oc-m .oc-title').textContent === '課長'"));
    await br.evaluate(`(() => {
      const P = (name, email, title, empType) => ({ name, email, title: title || '', empType: empType || '', phone: '' });
      const org = { left: [{ dept: '専務取締役', members: [P('東 伸考', 'c@x.com', '専務取締役', '2')] }, { dept: '工務部(本社)', members: [P('本社 一', 'h1@x.com')] }, { dept: '工務部(平野)', members: [P('平野 一', 'h2@x.com')] }, { dept: '工務部(西宮)', members: [P('西宮 一', 'h3@x.com')] }], right: [], names: {} };
      renderOrgChart(buildOrgChart(org, []));
    })()`);
    // 表示順が未入力・0の人は、同じ部門の一番下(1以上の数字を入れた人が、小さい順に上。2026-11-05・ユーザー指示)
    const ocOrder = await br.evaluate(`(() => {
      const P = (name, email, title, empType) => ({ name, email, title: title || '', empType: empType || '', phone: '' });
      const org = { left: [{ dept: '総務部', members: [P('課長 二', 'e@x.com', '課長'), P('一般 三', 'f@x.com'), P('一般 四', 'g@x.com'), P('一般 五', 'h@x.com')] }], right: [], names: {} };
      const ch = buildOrgChart(org, [{ email: 'f@x.com', dept: '', title: '', sort: 2 }, { email: 'g@x.com', dept: '', title: '', sort: 1 }, { email: 'h@x.com', dept: '', title: '', sort: 0 }]);
      const col = [...ch.columns, ...ch.sides].find(c => c.name.includes('総務'));
      return col.sections.flatMap(sec => sec.members.map(m => m.name)).join(',');
    })()`);
    check('組織図: 表示順の数字がない人(未入力・0)は、同じ部門の一番下。数字を入れた人は小さい順で上', ocOrder === '一般 四,一般 三,課長 二,一般 五' || (typeof ocOrder === 'string' && ocOrder.split(',').slice(-2).join(',') === '課長 二,一般 五' && ocOrder.indexOf('一般 四') < ocOrder.indexOf('一般 三')), String(ocOrder));
    check('組織図: 専務取締役が②の枠に出る', await br.evaluate("document.querySelector('.oc-l2') && document.querySelector('.oc-l2').textContent.includes('東 伸考')"));
    check('組織図: 工務部の小区分(本社・平野・西宮)は横に並ぶ(縦に積まない)', await br.evaluate("(() => { const s = [...document.querySelectorAll('.oc-col')].find(c => c.textContent.includes('工務部')).querySelectorAll('.oc-section'); return s.length === 3 && s[0].getBoundingClientRect().top === s[1].getBoundingClientRect().top && s[1].getBoundingClientRect().left > s[0].getBoundingClientRect().left; })()"));
    check('組織図: ゆめすみかの展示場などは、すべての列の下の段に、横に並べて置く(他の部門の人の一覧にかぶらない)', await br.evaluate("(() => { const P = (n, e) => ({ name: n, email: e, title: '', empType: '', phone: '' }); renderOrgChart(buildOrgChart({ left: [{ dept: '購買部', members: [P('甲 一', 'k1@x.com'), P('甲 二', 'k2@x.com'), P('甲 三', 'k3@x.com'), P('甲 四', 'k4@x.com'), P('甲 五', 'k5@x.com')] }], right: [{ dept: '福田/泉佐野展示場', members: [P('A 一', 'a@y.com')] }, { dept: '中百舌鳥展示場', members: [P('B 二', 'b@y.com')] }], names: {} }, [])); const tier = document.querySelector('.oc-tier'); const s = tier.querySelectorAll('.oc-section'); const colsBottom = Math.max(...[...document.querySelectorAll('.oc-col')].map(c => c.getBoundingClientRect().bottom)); return !!tier && s.length === 2 && s[0].getBoundingClientRect().top === s[1].getBoundingClientRect().top && tier.getBoundingClientRect().top >= colsBottom - 1 && !document.querySelector('.oc-col.oc-tier-link .oc-members'); })()"));
    // カスタマーサポート室の左の線(spine)に、事業係などを縦に並べる(横に長くしない)
    check('組織図: 事業係などは、それぞれ独立した枠で、間をあけて横に並ぶ(下の段。列は増えない)', await br.evaluate("(() => { const P = (n, e) => ({ name: n, email: e, title: '', empType: '', phone: '' }); renderOrgChart(buildOrgChart({ left: [{ dept: 'カスタマーサポート室', members: [P('CS 一', 'c1@x.com')] }, { dept: 'エクステリア事業係', members: [P('外 一', 'e1@x.com')] }, { dept: '物流事業係', members: [P('物 一', 'l1@x.com')] }], right: [], names: {} }, [])); const first = document.querySelector('.oc-col'); const sec = [...document.querySelectorAll('.oc-tier[data-kind=side]')]; const colsBottom = Math.max(...[...document.querySelectorAll('.oc-col')].map(c => c.getBoundingClientRect().bottom)); const r0 = sec[0].getBoundingClientRect(), r1 = sec[1].getBoundingClientRect(); return first.classList.contains('oc-has-side') && !!first.querySelector('.oc-spine') && sec.length === 2 && r0.top === r1.top && r1.left >= r0.right + 10 && r0.top >= colsBottom - 1 && sec[0].querySelector('.oc-tier-title').textContent === 'エクステリア事業係1' && document.querySelectorAll('.oc-col').length === 9; })()"));
    // 工務事務の箱: カスタマーサポート室・リフォーム部・工務部の下に置き、3部門と実線でつなぐ。人は2行に均等に並べる
    check('組織図: 工務事務の箱は、人数に合わせた大きさで、最大2列。3部門の下に出て実線でつながり、事業係などの行は、その下に回って線とかぶらない', await br.evaluate("(() => { const P = (n, e, t) => ({ name: n, email: e, title: t || '', empType: '', phone: '' }); renderOrgChart(buildOrgChart({ left: [{ dept: 'カスタマーサポート室', members: [P('CS 一', 'c1@x.com'), P('事 一', 'j1@x.com', '工務事務'), P('事 二', 'j2@x.com', '工務事務')] }, { dept: 'リフォーム部', members: [P('リ 一', 'r1@x.com'), P('事 三', 'j3@x.com', '工務事務')] }, { dept: '工務部(本社)', members: [P('工 一', 'k1@x.com'), P('事 四', 'j4@x.com', '工務事務'), P('事 五', 'j5@x.com', '工務事務')] }, { dept: 'エクステリア事業係', members: [P('外 一', 'e1@x.com')] }], right: [], names: {} }, [])); const t = document.querySelector('.oc-jimu'); const it = [...t.querySelectorAll('.oc-jm-n')]; const colsBottom = Math.max(...[...document.querySelectorAll('.oc-col')].map(c => c.getBoundingClientRect().bottom)); const lines = document.querySelectorAll('.oc-jline').length; const side = document.querySelector('.oc-tier[data-kind=side]'); const tr = t.getBoundingClientRect(); const span = document.querySelectorAll('.oc-col')[2].getBoundingClientRect().right - document.querySelectorAll('.oc-col')[0].getBoundingClientRect().left; return !!t && it.length === 5 && it[0].getBoundingClientRect().left === it[1].getBoundingClientRect().left && it[0].getBoundingClientRect().left === it[2].getBoundingClientRect().left && it[3].getBoundingClientRect().left > it[0].getBoundingClientRect().left && it[3].getBoundingClientRect().top === it[0].getBoundingClientRect().top && it[4].getBoundingClientRect().top > it[3].getBoundingClientRect().top && tr.width < span * 0.7 && tr.top > colsBottom && lines === 5 && side.getBoundingClientRect().top >= tr.bottom + 20 && ![...document.querySelectorAll('.oc-col .oc-m')].some(e => e.textContent.includes('事 ')); })()"));
    check('組織図: 工務事務が1人だけのときは1列(枠が小さい)', await br.evaluate("(() => { const P = (n, e, t) => ({ name: n, email: e, title: t || '', empType: '', phone: '' }); renderOrgChart(buildOrgChart({ left: [{ dept: 'カスタマーサポート室', members: [P('CS 一', 'c1@x.com'), P('事 一', 'j1@x.com', '工務事務')] }], right: [], names: {} }, [])); const t = document.querySelector('.oc-jimu'); return t.querySelectorAll('.oc-jm-n').length === 1 && t.getBoundingClientRect().width < 260; })()"));
    check('組織図: 画面の幅(1280px)でもページが横にはみ出さない(図の中だけスクロール)', await br.evaluate(noOverflow));
    check('組織図: 印刷用の設定(A3横)がある', await br.evaluate("[...document.styleSheets].some(ss => { try { return [...ss.cssRules].some(r => r.cssText.includes('A3') || r.cssText.includes('a3')); } catch { return false; } })"));
    // ゆめすみか: 上の帯=常務取締役・マネージャーを含む全体の人数、下の段の帯=下の箱(展示場など)に載っている人の合計(2026-10-26・ユーザー指示)
    check('組織図: ゆめすみかの上の帯は常務・マネージャーを含む人数、下の段の帯は下の箱の人の合計', await br.evaluate("(() => { const P = (n, e, t) => ({ name: n, email: e, title: '', empType: t || '', phone: '' }); const jo = P('常務', 'j1@y.com', '1'), ma = P('店長長', 'm1@y.com', '2'); renderOrgChart(buildOrgChart({ left: [], right: [{ dept: '福田/泉佐野展示場', members: [P('福一', 'f1@y.com'), P('福二', 'f2@y.com')] }, { dept: '設計', members: [P('設一', 's1@y.com')] }], names: {}, users: { left: [], right: [jo, ma] } }, [])); const up = [...document.querySelectorAll('.oc-dept')].find(e => e.textContent.includes('ゆめすみか')).querySelector('.oc-cnt').textContent; const low = document.querySelector('.oc-tier[data-kind=lower] .oc-tier-title .oc-cnt').textContent; return up === '5' && low === '3'; })()"));
    // 見出し「株式会社吉村一建設グループ 組織図」: 文字の大きさ36px。印刷では、ページの中央に寄せる(画面は左寄せのまま)(2026-10-26・ユーザー指示)
    check('組織図: 見出しは文字の大きさ36px。画面では左寄せのまま、印刷(print)ではページの中央に寄る(ISOの表記と重ならない)', await (async () => {
      const screenOk = await br.evaluate("(() => { const h = document.querySelector('.oc-h1'); return getComputedStyle(h).fontSize === '36px' && getComputedStyle(h).position !== 'absolute' && getComputedStyle(h).textAlign !== 'center'; })()");
      await br.send('Emulation.setEmulatedMedia', { media: 'print' });
      const printOk = await br.evaluate("(() => { const h = document.querySelector('.oc-h1'); const cs = getComputedStyle(h); const rg = document.createRange(); rg.selectNodeContents(h); const r = rg.getBoundingClientRect(); const iso = document.querySelector('.oc-iso').getBoundingClientRect(); const mid = (r.left + r.right) / 2; return cs.fontSize === '36px' && cs.textAlign === 'center' && Math.abs(mid - innerWidth / 2) < 30 && r.right < iso.left; })()");
      await br.send('Emulation.setEmulatedMedia', { media: '' });
      return screenOk && printOk;
    })());
    // 人数・補足行(2026-10-26・ユーザー依頼): 部門の帯の右・区分名の右・会長社長の枠の右上に数字。補足行は枠の一番下
    check('組織図: 部門の帯の右に人数(数字だけ)、会長・社長の枠の右上に合計。補足行(フィリピン 3名)は枠の一番下で、人数に足される', await br.evaluate("(() => { let n = 0; const P = (name, title, t) => ({ name, email: 'cn' + (++n) + '@x.com', title: title || '', empType: t || '', phone: '' }); const org = { left: [{ dept: '会長', members: [P('会長', '会長', '1')] }, { dept: '購買部', members: [P('部長', '部長', '3'), P('甲'), P('乙')] }], right: [], names: {}, users: { left: [], right: [] }, extras: [{ id: 1, dept: 'フレミング大工', kind: 'person', title: 'リーダー', name: '岸上 大介', count: 0, sort: 1 }, { id: 2, dept: 'フレミング大工', kind: 'count', title: 'フィリピン', count: 3, sort: 2 }, { id: 3, dept: '設計企画部', kind: 'count', title: 'フィリピンCADセンター', count: 3, sort: 1 }] }; renderOrgChart(buildOrgChart(org, [])); const cnt = nm => { const c = [...document.querySelectorAll('.oc-dept')].find(e => e.textContent.startsWith(nm)); return c && c.querySelector('.oc-cnt') && c.querySelector('.oc-cnt').textContent; }; const fl = [...document.querySelectorAll('.oc-tier-title')].find(e => e.textContent.startsWith('フレミング大工')); const flRows = fl.parentElement.querySelectorAll('.oc-section > div'); const last = flRows[flRows.length - 1]; return cnt('購買部') === '3' && cnt('設計企画部') === '3' && fl.querySelector('.oc-cnt').textContent === '4' && last.classList.contains('oc-extra') && last.textContent === 'フィリピン 3名' && document.querySelector('.oc-l1 .oc-total').textContent === '11'; })()"));
    // 見出しの右上に認証取得の表記(印刷にも出る)。以前の説明文(「社員名簿の情報から自動で作成します…」)は無い(2026-10-26・ユーザー指示)
    check('組織図: 見出しの右上に「ISO 本社・堺ゲストプラザ・倉庫事務所認証取得」があり、印刷にも出る(非表示の印を付けない)。以前の説明文は無い', await br.evaluate("(() => { const e = document.querySelector('.oc-iso'); if (!e) return false; const r = e.getBoundingClientRect(); return e.textContent === 'ISO 本社・堺ゲストプラザ・倉庫事務所認証取得' && !e.closest('.oc-noprint') && r.right <= innerWidth && r.right > innerWidth / 2 && !document.body.textContent.includes('社員名簿の情報から自動で作成します'); })()"));
    // 兼任の表示: 役職の後ろの「(兼任)」「(兼)」は外し、名前の後ろに一律「(兼任)」(2026-10-22・ユーザー指示)
    check('組織図: 役職の兼任注記の前後に空白(半角・全角)があっても、注記を外して名前の後ろに「(兼任)」。工務事務の箱でも同じ', await br.evaluate("(() => { const P = (name, email, title, empType) => ({ name, email, title, empType: empType || '', phone: '' }); const sp = String.fromCharCode(12288); const ch = buildOrgChart({ left: [{ dept: '購買部', members: [P('甲 一', 'a1@x.com', ''), P('乙 二', 'a2@x.com', ''), P('丙 三', 'a3@x.com', '')] }], right: [], names: {} }, [{ email: 'a1@x.com', dept: '', title: '係長 (兼任)', sort: 0 }, { email: 'a2@x.com', dept: '', title: '主任' + sp + '（兼）' + sp, sort: 0 }, { email: 'a3@x.com', dept: '', title: '工務事務 主任(兼任)', sort: 0 }]); renderOrgChart(ch); const t = [...document.querySelectorAll('.oc-title, .oc-jm-t')].map(e => e.textContent); const n = [...document.querySelectorAll('.oc-name, .oc-jm-n')].map(e => e.textContent); return t.every(x => !x.includes('兼') && x === x.trim()) && t.includes('係長') && t.includes('主任') && n.filter(x => x.endsWith('(兼任)')).length === 3; })()"));
    check('組織図: 兼任は、役職には付けず、名前の後ろに「(兼任)」と一律に表示する(役職に「次長(兼任)」「設計(兼)」と入力しても、追加行の兼任でも)', await br.evaluate("(() => { const P = (name, email, title, empType) => ({ name, email, title, empType: empType || '', phone: '' }); renderOrgChart(buildOrgChart({ left: [{ dept: '購買部', members: [P('甲 一', 'k1@x.com', '部長', '3'), P('乙 二', 'k2@x.com', ''), P('丙 三', 'k3@x.com', '')] }], right: [], names: {} }, [{ email: 'k2@x.com', dept: '', title: '設計(兼)', sort: 0 }, { email: 'k9@x.com', dept: '購買部', title: '次長(兼任)', sort: 0 }, { email: 'k3@x.com', dept: '購買部', title: '係長', sort: 0 }])); const t = document.getElementById('oc-chart').textContent; return !t.includes('(兼)') && !/[ぁ-んァ-ヶ一-龥](?:\(兼任\))/.test(document.querySelector('.oc-title').textContent) && [...document.querySelectorAll('.oc-kenmu')].length >= 1 && [...document.querySelectorAll('.oc-title')].every(e => !e.textContent.includes('兼')) && [...document.querySelectorAll('.oc-name')].some(e => e.textContent.endsWith('(兼任)')); })()"));
    // 2026-10-22: 印刷で線が消えない設定・マネージャーの箱から下の段への線が途切れない・役職と名前が列ごとに中央揃え
    check('組織図: 印刷(PDF)でも線と箱の色が消えない設定(print-color-adjust: exact)が、図の全要素にある', await br.evaluate("getComputedStyle(document.querySelector('.oc-spine') || document.querySelector('.oc-dept')).printColorAdjust === 'exact' && [...document.querySelectorAll('.oc-col')].every(c => getComputedStyle(c, '::before').printColorAdjust === 'exact')"));
    check('組織図: ゆめすみかの下の段へ、元の部門の下の線が途切れずにつながる(線の下端が下の段の上端に届く)', await br.evaluate("(() => { let n = 0; const P = (name, title, t) => ({ name, email: 'q' + (++n) + '@x.com', title: title || '', empType: t || '', phone: '' }); renderOrgChart(buildOrgChart({ left: [], right: [{ dept: 'マネージャー', members: [P('大平', 'マネージャー', '2')] }, { dept: '福田/泉佐野展示場', members: [P('福一'), P('福二')] }, { dept: '設計', members: [P('設一')] }], names: {} }, [])); const drop = document.querySelector('.oc-dropline'), tier = document.querySelector('.oc-tier[data-kind=lower]'); if (!drop || !tier) return false; const d = drop.getBoundingClientRect(), t = tier.getBoundingClientRect(); const e = drop.querySelector('.oc-dropline-ext'); if (!e) return false; const l = e.getBoundingClientRect(); return Math.abs(l.top - d.bottom) < 1 && l.bottom >= t.top - 1 && Math.abs(l.left - d.left) < 0.6 && Math.abs(l.right - d.right) < 0.6; })()"));
    check('組織図: ⑤の一覧は、役職の列・名前の列とも中央揃え', await br.evaluate("(() => { renderOrgChart(buildOrgChart({ left: [{ dept: '購買部', members: [{ name: '甲 一', email: 'z1@x.com', title: '部長', empType: '3', phone: '' }, { name: '乙 二', email: 'z2@x.com', title: '主任', empType: '', phone: '' }, { name: '丙 三', email: 'z3@x.com', title: '', empType: '', phone: '' }] }], right: [], names: {} }, [{ email: 'z2@x.com', dept: '', title: '主任', sort: 0 }])); const t = document.querySelector('.oc-members .oc-title'), n = document.querySelector('.oc-members .oc-name'); return !!t && getComputedStyle(t).textAlign === 'center' && getComputedStyle(n).textAlign === 'center'; })()"));
    // 印刷ボタン(beforeprint)で縮小(zoom)しても、事業係などの下の段の枠が重ならない(zoom中に位置を計算すると崩れた。2026-10-22・ユーザー指摘)
    check('組織図: 印刷時(beforeprint)に縮小しても、下の段の枠(事業係など・工務事務・ゆめすみか)が重ならず、線の太さが縮小後にそろって2pxになる。印刷後は元に戻る', await br.evaluate("(() => { let n = 0; const P = (name, title) => ({ name, email: 'pp' + (++n) + '@x.com', title: title || '', empType: '', phone: '' }); const mk = (pre, c) => Array.from({ length: c }, (_, i) => P(pre + i)); renderOrgChart(buildOrgChart({ left: [{ dept: 'カスタマーサポート室', members: [...mk('C', 6), P('事務', '工務事務')] }, { dept: 'リフォーム部', members: mk('R', 4) }, { dept: 'エクステリア事業係', members: mk('E', 5) }, { dept: '来夢エンジニア', members: mk('K', 4) }, { dept: '物流事業係', members: mk('B', 3) }, { dept: 'フレミング大工', members: mk('F', 7) }, { dept: '購買部', members: mk('G', 4) }, { dept: '不動産部', members: mk('U', 4) }, { dept: '建築営業部', members: mk('V', 8) }, { dept: '設計企画部', members: mk('W', 5) }, { dept: '総務部', members: mk('X', 4) }], right: [{ dept: '福田/泉佐野展示場', members: mk('H', 4) }, { dept: '中百舌鳥展示場', members: mk('H2', 4) }, { dept: '平野展示場', members: mk('H3', 4) }, { dept: '花博展示場', members: mk('H4', 4) }, { dept: '西宮展示場', members: mk('H5', 4) }, { dept: '設計', members: mk('S', 3) }, { dept: '広報企画室', members: mk('M', 3) }], names: {} }, [])); window.dispatchEvent(new Event('beforeprint')); const z = Number(document.getElementById('oc-chart').style.zoom); const R = [...document.querySelectorAll('.oc-tier')].map(t => t.getBoundingClientRect()); let ov = 0; for (let i = 0; i < R.length; i++) for (let j = i + 1; j < R.length; j++) { const a = R[i], b = R[j]; if (a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5) ov++; } const th = [...document.querySelectorAll('.oc-vline,.oc-jline,.oc-dropline')].map(e => { const b = e.getBoundingClientRect(); return Math.min(b.width, b.height); }); const thOk = th.length > 3 && th.every(t => Math.abs(t - 2) < 0.1); window.dispatchEvent(new Event('afterprint')); return R.length >= 4 && z > 0 && z < 1 && ov === 0 && thOk && document.getElementById('oc-chart').style.zoom === ''; })()"));

    // ---- 週の予定(スケジュール画面) ----
    await br.open(`${sb.base}/schedule.html`, 1280, 900, "document.querySelectorAll('#week-events [data-week-day]').length === 7");
    const week = JSON.parse(await br.evaluate("JSON.stringify({ n: document.querySelectorAll('#week-events [data-week-day]').length, first: document.querySelector('#week-events [data-week-day]')?.textContent.trim().slice(0, 12), title: document.getElementById('week-title')?.textContent })"));
    check('週の予定: 日〜土の7行が出る', week.n === 7, JSON.stringify(week));
    check('週の予定: 1行目は日曜', /\(日\)/.test(week.first || ''), week.first);
    check('週の予定: 見出しが「今週の予定」', /^今週の予定/.test(week.title || ''), week.title);

    // ---- 月の予定(スケジュール画面。2026-11-17・ユーザー指示) ----
    const MQ = "JSON.stringify({ n: document.querySelectorAll('#month-grid [data-month-day]').length, title: document.getElementById('month-title').textContent, ev: document.querySelectorAll('#month-grid .mv-cell:not(.mv-other) .mv-ev').length, dwHidden: getComputedStyle(document.getElementById('dw-grid')).display === 'none', monthShown: !document.getElementById('month-view').hidden, dayNav: getComputedStyle(document.getElementById('date-label')).display, pressed: document.getElementById('view-month').getAttribute('aria-pressed'), head: [...document.querySelectorAll('#month-grid .mv-head')].map(e => e.textContent).join('') })";
    const dayShown = await br.evaluate("getComputedStyle(document.getElementById('dw-grid')).display !== 'none' && document.getElementById('month-view').hidden");
    check('月の予定: 初めは「日・週」の画面(月は隠れている)', dayShown);
    const rl = JSON.parse(await br.evaluate("(() => { const c = document.getElementById('create-event').getBoundingClientRect(); const r = document.getElementById('rooms-link').getBoundingClientRect(); const rs = document.getElementById('site-grid').closest('section').getBoundingClientRect(); const ls = document.getElementById('personal-events').closest('section').getBoundingClientRect(); return JSON.stringify({ cr: c.right, ct: c.top, rl: r.left, rt: r.top, rb: r.bottom, rsl: rs.left, rst: rs.top, lsr: ls.right }); })()"));
    check('スケジュール(1280px): 予約リンクは右の枠(会議室・社用車の空き状況)の真上・左端にそろう。「＋予定を作成」は左の枠の右端(元の位置)', Math.abs(rl.rl - rl.rsl) < 4 && rl.rb <= rl.rst && Math.abs(rl.cr - rl.lsr) < 4 && Math.abs(rl.rt - rl.ct) < 6, JSON.stringify(rl));
    check('月の予定: 初めの表示で「日・週」のボタンが選択済み(青)、「月」は白', await br.evaluate("getComputedStyle(document.getElementById('view-week')).backgroundColor === 'rgb(30, 95, 168)' && getComputedStyle(document.getElementById('view-month')).backgroundColor === 'rgb(255, 255, 255)'"));
    await br.evaluate("(async () => { document.getElementById('view-month').click(); await new Promise(r => setTimeout(r, 400)); })()");
    const mv = JSON.parse(await br.evaluate(MQ));
    const nowD = new Date();
    check('月の予定: 「月」で月のカレンダーに切り替わり、日・週の画面と日付送りは隠れる', mv.dwHidden && mv.monthShown && mv.dayNav === 'none' && mv.pressed === 'true', JSON.stringify(mv));
    check('月の予定: 見出しが今月・曜日は日曜始まり・日のマスは7の倍数(35か42など)', mv.title === nowD.getFullYear() + '年' + (nowD.getMonth() + 1) + '月' && mv.head === '日月火水木金土' && mv.n % 7 === 0 && mv.n >= 28 && mv.n <= 42, JSON.stringify(mv));
    check('月の予定: 選択中の日(今日)に、予定(devのダミー3件)が出る', mv.ev === 3, JSON.stringify(mv));
    await br.evaluate("(async () => { document.getElementById('month-next').click(); await new Promise(r => setTimeout(r, 300)); })()");
    const nm = new Date(nowD.getFullYear(), nowD.getMonth() + 1, 1);
    check('月の予定: 「›」で次の月に進む(予定は今月の日にしか無いので、その月には出ない)', JSON.parse(await br.evaluate(MQ)).title === nm.getFullYear() + '年' + (nm.getMonth() + 1) + '月' && JSON.parse(await br.evaluate(MQ)).ev === 0);
    await br.evaluate("(async () => { document.getElementById('month-this').click(); await new Promise(r => setTimeout(r, 300)); })()");
    check('月の予定: 「今月」で今月に戻る', JSON.parse(await br.evaluate(MQ)).title === nowD.getFullYear() + '年' + (nowD.getMonth() + 1) + '月');
    // 日のマスのクリック: その日を選んで「日・週」の画面へ(今月の15日をクリックして確かめる)
    await br.evaluate("(async () => { [...document.querySelectorAll('#month-grid .mv-cell:not(.mv-other)')][14].click(); await new Promise(r => setTimeout(r, 400)); })()");
    check('月の予定: 日のマスをクリックすると、その日(15日)の予定作成フォームが開く。月の表示のまま', await br.evaluate("(() => document.getElementById('f-date') && document.getElementById('f-date').value.endsWith('-15') && document.getElementById('form-box').textContent.includes('予定を作成') && state.view === 'month' && !document.getElementById('month-view').hidden)()"));
    await br.evaluate("closeForm()");
    await br.evaluate("(async () => { [...document.querySelectorAll('#month-grid .mv-cell:not(.mv-other) .mv-num')][14].click(); await new Promise(r => setTimeout(r, 400)); })()");
    check('月の予定: 日付の数字をクリックすると、その日を選んで「日・週」の画面に戻る(フォームは開かない)', await br.evaluate("(() => { const d = state.date; return state.view === 'week' && d.getDate() === 15 && document.getElementById('month-view').hidden && getComputedStyle(document.getElementById('dw-grid')).display !== 'none' && document.getElementById('date-label').textContent.includes('15日'); })()"));
    // ---- 複数の日程(作成フォーム。2026-11-17・ユーザー指示) ----
    const SET = (sel, v, ev) => `(() => { const e = document.querySelector('${sel}'); e.value = '${v}'; e.dispatchEvent(new Event('${ev || 'change'}', { bubbles: true })); })()`;
    await br.evaluate("(async () => { openCreateForm(); await new Promise(r => setTimeout(r, 200)); })()");
    check('複数の日程: 作成フォームに「日程」の選択があり、初めは「-」(1日だけ。日付の欄・繰り返しの欄は出ない)', await br.evaluate("document.getElementById('f-mode').value === 'single' && document.getElementById('f-mode').selectedOptions[0].textContent === '-' && !document.getElementById('f-end-date') && !document.getElementById('f-rep-kind')"));
    check('複数の日程: 日付と日程は同じ1行に並ぶ(日付が左・日程が右)', await br.evaluate("(() => { const d = document.getElementById('f-date').getBoundingClientRect(), m = document.getElementById('f-mode').getBoundingClientRect(); return Math.abs(d.top - m.top) < 2 && d.left < m.left; })()"));
    await br.evaluate(SET('#f-mode', 'range'));
    check('複数の日程: 連続した日にしても、開始日と日程は1行のまま', await br.evaluate("(() => { const d = document.getElementById('f-date').getBoundingClientRect(), m = document.getElementById('f-mode').getBoundingClientRect(); return Math.abs(d.top - m.top) < 2; })()"));
    check('複数の日程: 「連続した日」で、終了日と時間の入れ方(期間ずっと/毎日同じ時間帯)が出て、日付の見出しが「開始日」になる', await br.evaluate("!!document.getElementById('f-end-date') && document.getElementById('f-range-kind').options.length === 2 && document.getElementById('f-end-date').value > document.getElementById('f-date').value && document.getElementById('f-date').previousElementSibling.textContent === '開始日' && document.getElementById('form-box').textContent.includes('最長2か月')"));
    await br.evaluate(SET('#f-mode', 'repeat'));
    check('複数の日程: 「繰り返し」で、毎日・毎週・毎月と、終わり(回数/終了日)が出る', await br.evaluate("[...document.getElementById('f-rep-kind').options].map(o => o.textContent).join() === '毎日,毎週,毎月' && [...document.getElementById('f-end-mode').options].map(o => o.textContent).join() === '回数で指定,終了日で指定' && !!document.getElementById('f-rep-count') && !!document.getElementById('f-weekdays-only')"));
    await br.evaluate(SET('#f-rep-kind', 'weekly'));
    check('複数の日程: 「毎週」で曜日(7つ)が出て、開始日の曜日が選ばれている', await br.evaluate("document.querySelectorAll('[data-wd]').length === 7 && document.querySelectorAll('[data-wd]:checked').length === 1 && Number(document.querySelector('[data-wd]:checked').dataset.wd) === parseISODate(formState.date).getDay()"));
    await br.evaluate(SET('#f-rep-kind', 'monthly'));
    check('複数の日程: 「毎月」で、「毎月◯日」と「第◯◯曜日」を選べる', await br.evaluate("[...document.getElementById('f-monthly-kind').options].length === 2 && /毎月[0-9]+日/.test(document.getElementById('f-monthly-kind').options[0].textContent) && /第[0-9].曜日/.test(document.getElementById('f-monthly-kind').options[1].textContent)"));
    await br.evaluate(SET('#f-rep-kind', 'weekly'));
    await br.evaluate("document.querySelector('[data-wd]:checked').click()");
    await br.evaluate(SET('#f-title', 'テスト', 'input'));
    await br.evaluate("document.getElementById('f-submit').click()");
    check('複数の日程: 毎週で曜日が1つも無いと、作成せずにエラー(自分の予定も作らない)', await br.evaluate("(async () => { await new Promise(r => setTimeout(r, 200)); return document.getElementById('f-error').textContent.includes('曜日を1つ以上'); })()"));
    await br.evaluate(SET('#f-rep-kind', 'daily'));
    await br.evaluate(SET('#f-end-mode', 'date'));
    await br.evaluate(SET('#f-rep-end', '2099-12-31'));
    await br.evaluate("document.getElementById('f-submit').click()");
    check('複数の日程: 終了日が2か月を超えると、作成せずにエラー', await br.evaluate("(async () => { await new Promise(r => setTimeout(r, 200)); return document.getElementById('f-error').textContent.includes('2か月以内'); })()"));
    await br.evaluate(SET('#f-mode', 'single'));
    check('複数の日程: 「1日だけ」に戻すと、複数日程の欄は消える', await br.evaluate("!document.getElementById('f-end-date') && !document.getElementById('f-rep-kind')"));
    // 繰り返しの1回分を開いたとき: 注意書きと「繰り返し全体を削除」のボタン(通常の予定には出ない)
    await br.evaluate("openEditForm({ id: 'x', seriesMasterId: 'm', editable: true, isAllDay: false, date: isoDate(new Date()), endDate: isoDate(new Date()), start: '10:00', end: '11:00', title: 't', place: '', attendees: [], bodyText: '', categories: [] })");
    check('複数の日程: 繰り返しの1回分を開くと、「繰り返し全体を削除」のボタンと注意書きが出る。複数日程の入力欄は出ない', await br.evaluate("!!document.getElementById('f-delete-series') && document.getElementById('form-box').textContent.includes('この1回分だけ') && !document.getElementById('f-mode')"));
    await br.evaluate("openEditForm({ id: 'y', seriesMasterId: '', editable: true, isAllDay: false, date: isoDate(new Date()), endDate: isoDate(new Date()), start: '10:00', end: '11:00', title: 't', place: '', attendees: [], bodyText: '', categories: [] })");
    check('複数の日程: 通常の予定を開いても、「繰り返し全体を削除」は出ない', await br.evaluate("!document.getElementById('f-delete-series') && !!document.getElementById('f-delete')"));
    await br.evaluate("closeForm()");
    await br.open(`${sb.base}/schedule.html`, 390, 800, "document.querySelectorAll('.mv-cell').length > 0");
    check('スケジュール(390px): 最初から「月」の表示で開く(日・週の画面は隠れ、「月」のボタンが選択済み)。PC幅は「日・週」', await br.evaluate("state.view === 'month' && !document.getElementById('month-view').hidden && document.getElementById('dw-grid').style.display === 'none' && document.getElementById('view-month').getAttribute('aria-pressed') === 'true'"));
    await br.evaluate("(async () => { document.getElementById('view-month').click(); await new Promise(r => setTimeout(r, 400)); })()");
    // スマホの「日・週」の表示(2026-12-03・ユーザー指示)
    await br.evaluate("(async () => { document.getElementById('view-week').click(); await new Promise(r => setTimeout(r, 400)); })()");
    const wk = JSON.parse(await br.evaluate("(() => { const q = id => document.getElementById(id).getBoundingClientRect(); const v = q('view-switch'), p = q('prev-day'), d = q('date-label'), n = q('next-day'), t = q('today-btn'), s1 = q('yoshimura-staff-schedule-link'), s2 = q('staff-schedule-link'); const hdr = document.getElementById('create-event-m').getBoundingClientRect(); const sec = document.getElementById('personal-events').closest('section').getBoundingClientRect(); return JSON.stringify({ vb: v.bottom, pt: p.top, pb: p.bottom, nt: n.top, tt: t.top, tr: t.right, s1t: s1.top, s2t: s2.top, s2r: s2.right, w: window.innerWidth, ce: getComputedStyle(document.getElementById('create-event')).display, cmr: hdr.right, secr: sec.right, cmt: hdr.top, sect: sec.top, cmb: hdr.bottom }); })()"));
    check('スマホの日・週(390px): 「‹ 年月日 › 今日」は「日・週/月」の下で1行に収まる', wk.pt >= wk.vb - 1 && Math.abs(wk.pt - wk.nt) < 6 && Math.abs(wk.pt - wk.tt) < 6 && wk.tr <= wk.w, JSON.stringify(wk));
    check('スマホの日・週(390px): スタッフ予定へのリンク2つは1行', Math.abs(wk.s1t - wk.s2t) < 6 && wk.s2r <= wk.w, JSON.stringify(wk));
    check('スマホの日・週(390px): 上の「＋予定を作成」は出ず、「自分の予定」の行の右端に「＋予定作成」が出る', wk.ce === 'none' && wk.secr - wk.cmr < 24 && wk.cmt >= wk.sect && wk.cmb - wk.sect < 70, JSON.stringify(wk));
    check('スマホの日・週(390px): 横にはみ出さない', await br.evaluate(noOverflow));
    await br.evaluate("(async () => { document.getElementById('view-month').click(); await new Promise(r => setTimeout(r, 400)); })()");
    check('月の予定(390px): 横にはみ出さない', await br.evaluate(noOverflow));
    check('月の予定(390px): カレンダーが画面の幅いっぱい(左右の余白が各8px以下)。日・週に戻すと余白は元に戻る', await br.evaluate("(async () => { const r = document.getElementById('month-view').getBoundingClientRect(); const full = r.left <= 8 && window.innerWidth - r.right <= 8 && r.width >= window.innerWidth - 16; document.getElementById('view-week').click(); await new Promise(x => setTimeout(x, 200)); const back = document.getElementById('sch-wrap').getBoundingClientRect(); const pad = parseFloat(getComputedStyle(document.getElementById('sch-wrap')).paddingLeft); document.getElementById('view-month').click(); await new Promise(x => setTimeout(x, 200)); return full && pad === 24; })()"));
    check('月の予定(390px): 枠の中に件名が出る(時刻は出ない)。下に「選んだ日の予定」が出て、予定の件名の全文が読める', await br.evaluate("(() => { const t = document.querySelector('.mv-title'); const p = document.querySelector('.mv-daypanel'); return !!t && getComputedStyle(t).display !== 'none' && (!document.querySelector('.mv-time') || getComputedStyle(document.querySelector('.mv-time')).display === 'none') && !!p && getComputedStyle(p).display !== 'none' && p.querySelectorAll('.mv-ptitle').length > 0 && p.textContent.includes(state.monthEvents[0].title); })()"));
    check('月の予定(390px): 日のマスをタップすると、予定作成フォームは開かず、下の一覧がその日に変わる。一覧のボタンで作成フォームが開く', await br.evaluate("(async () => { const cells = [...document.querySelectorAll('.mv-cell:not(.mv-other)')]; cells[19].click(); await new Promise(r => setTimeout(r, 200)); const noForm = !document.getElementById('f-date'); const head = document.querySelector('.mv-phead').textContent; const changed = head.includes(state.date.getDate() + '日'); document.querySelector('.mv-pcreate').click(); await new Promise(r => setTimeout(r, 200)); const opened = !!document.getElementById('f-date') && document.getElementById('f-date').value.endsWith('-' + String(state.date.getDate()).padStart(2, '0')); closeForm(); return noForm && changed && opened; })()"));
    check('月の予定(390px): 上の「＋予定を作成」は出ない。下のボタンの文言は「＋ 選択した日の予定を作成」', await br.evaluate("(() => getComputedStyle(document.getElementById('create-event')).display === 'none' && document.querySelector('.mv-pcreate').textContent.trim() === '＋ 選択した日の予定を作成')()"));
    check('月の予定(390px): 予約リンクは「日・週/月」ボタンの右横(同じ行)にある', await br.evaluate("(() => { const v = document.getElementById('view-switch').getBoundingClientRect(); const r = document.getElementById('rooms-pick').getBoundingClientRect(); return r.left >= v.right && Math.abs((r.top + r.bottom) / 2 - (v.top + v.bottom) / 2) < 12 && r.right <= window.innerWidth; })()"));
    check('月の予定(390px): 予約先はプルダウン+「空きを見る →」(長いリンクは出ない)。選び替えで行き先と右の枠が変わる', await br.evaluate("(async () => { const sel = document.getElementById('rooms-select'), go = document.getElementById('rooms-go'); const hidden = getComputedStyle(document.getElementById('rooms-link')).display === 'none'; const txt = go.textContent.trim() === '空きを見る →'; const opts = [...sel.options].map(o => o.value).join(','); sel.value = 'cars'; sel.dispatchEvent(new Event('change', { bubbles: true })); await new Promise(r => setTimeout(r, 300)); const carsOk = go.getAttribute('href') === 'rooms.html?view=cars' && state.gridTab === 'cars'; sel.value = 'yoshimura'; sel.dispatchEvent(new Event('change', { bubbles: true })); await new Promise(r => setTimeout(r, 300)); const yOk = go.getAttribute('href') === 'rooms.html?view=yoshimura' && state.gridTab === 'yoshimura'; const one = go.getBoundingClientRect().height < 44 && sel.getBoundingClientRect().top === sel.getBoundingClientRect().top; return hidden && txt && opts === 'yoshimura,sites,cars' && carsOk && yOk && one; })()"));
    await br.open(`${sb.base}/schedule.html`, 1280, 900, "document.querySelectorAll('#week-events [data-week-day]').length === 7");

    // 予定の作成: 区分けの会議室が1つだけ(社長室・会長室・専務室)なら最初から選択済み。2つ以上・ほかの区分けは「選択してください」(2026-12-22・ユーザー指示)
    const roomOpts = (site, extra = '') => br.evaluate(`(() => { const f = { resourceType: 'yoshimura', site: '${site}', room: '', roomBusy: {}, date: '2026-12-25', start: '10:00', end: '11:00', mode: 'single' ${extra} }; const html = roomOptionsHtml(f); return JSON.stringify({ room: f.room, selected: /<option value="[^"]+" selected>/.test(html), placeholder: /選択してください/.test(html) }); })()`);
    const ceoOpt = JSON.parse(await roomOpts('ceo')), execOpt = JSON.parse(await roomOpts('executive')), chairOpt = JSON.parse(await roomOpts('chairman'));
    check('予定の作成: 社長室・会長室・専務室は、1つだけなので最初から選択済み', ceoOpt.room === 'ceo1' && ceoOpt.selected && !ceoOpt.placeholder && execOpt.room === 'executive1' && chairOpt.room === 'chairman1');
    const honshaOpt = JSON.parse(await roomOpts('honsha')), annexOpt = JSON.parse(await roomOpts('annex'));
    check('予定の作成: 本社(1室)・アネックスプラザ(3室)は、自動では選ばず「選択してください」', honshaOpt.room === '' && honshaOpt.placeholder && annexOpt.room === '' && annexOpt.placeholder);
    const busyOpt = JSON.parse(await br.evaluate("(() => { const f = { resourceType: 'yoshimura', site: 'ceo', room: '', roomBusy: { ceo1: [{ start: '09:30', end: '10:30' }] }, date: '2026-12-25', start: '10:00', end: '11:00', mode: 'single' }; const html = roomOptionsHtml(f); return JSON.stringify({ room: f.room, empty: /空いている/.test(html) }); })()"));
    check('予定の作成: その1室が埋まっている時間帯は、選ばず「空いていません」', busyOpt.room === '' && busyOpt.empty);

    // ---- スタッフ予定: タブ(吉村一建設は2行固定) ----
    // 予定の編集画面: 「内容(任意)」に書かれたURLを、その下にリンクとして出す(今日の予定・予定のカードには内容を出さない)(2026-10-26・ユーザー指示)
    await br.open(`${sb.base}/schedule.html`, 1280, 900, "document.querySelectorAll('#week-events [data-week-day]').length === 7");
    check('予定の編集画面: 内容のURLがリンクとして出る(新しいタブ)。内容を書き換えるとリンクも変わる。URLが無ければ出ない。予定のカードには内容を出さない', await br.evaluate("(() => { openEditForm({ id: 'x1', date: '2026-10-26', start: '10:00', end: '11:00', title: 't', place: '', attendees: [], bodyText: '資料 https://example.com/a?x=1&y=2 です' }); const links = () => [...document.querySelectorAll('#f-content-links a')]; const a = links()[0]; const first = !!a && a.target === '_blank' && a.rel.includes('noopener') && a.textContent === 'https://example.com/a?x=1&y=2' && links().length === 1; const ta = document.getElementById('f-content'); ta.value = 'x https://b.example/p https://c.example/q'; ta.dispatchEvent(new Event('input')); const two = links().length === 2; ta.value = 'URLなし'; ta.dispatchEvent(new Event('input')); const none = links().length === 0; return first && two && none && !document.querySelector('#personal-events a[target]'); })()"));
    await br.open(`${sb.base}/yoshimuraichi-schedule.html`, 1280, 900, "document.querySelectorAll('#group-tabs .gt-tabs > div').length > 0");
    const tabRows = JSON.parse(await br.evaluate("JSON.stringify([...document.querySelectorAll('#group-tabs .gt-tabs > div')].map(r => [...r.querySelectorAll('button')].map(b => b.textContent.trim())))"));
    check('吉村一建設スタッフ予定: タブは2行', tabRows.length === 2, JSON.stringify(tabRows));
    check('吉村一建設スタッフ予定: 大工のタブは出さない', !tabRows.flat().some(t => t.includes('大工')), JSON.stringify(tabRows));
    check('吉村一建設スタッフ予定: 見出しに並び順の注記', await br.evaluate("document.body.textContent.includes('五十音順')"));
    // スタッフ予定2ページのスマホ幅: 「‹ 期間 › 今日」が1行に収まる(2026-12-03・ユーザー指示)
    for (const pg of ['yoshimuraichi-schedule.html', 'yumesumika-schedule.html']) {
      await br.open(`${sb.base}/${pg}`, 390, 800, "document.getElementById('date-label').textContent.length > 0");
      const nv = JSON.parse(await br.evaluate("(() => { const q = id => document.getElementById(id); const r = id => q(id).getBoundingClientRect(); const l = q('date-label'); return JSON.stringify({ p: r('prev-day').top, d: r('date-label').top, n: r('next-day').top, t: r('today-btn').top, tr: r('today-btn').right, w: window.innerWidth, ov: l.scrollWidth > l.clientWidth + 1, h: r('today-btn').height }); })()"));
      check(`スタッフ予定(${pg}・390px): 「‹ 期間 › 今日」が1行に収まり、期間の文字が切れない`, Math.abs(nv.p - nv.n) < 6 && Math.abs(nv.p - nv.t) < 8 && Math.abs(nv.p - nv.d) < 8 && nv.tr <= nv.w && !nv.ov, JSON.stringify(nv));
      // 部門の切り替え: スマホ幅はプルダウン(タブは出さない)・PC幅はタブ(プルダウンは出さない)。最初の選択は今の部門(2026-12-14・ユーザー指示)
      const gs = JSON.parse(await br.evaluate("(() => { const s = document.querySelector('#group-tabs .gt-select'); const t = document.querySelector('#group-tabs .gt-tabs'); const sel = s && s.options[s.selectedIndex]; const cur = document.querySelector('[data-group-tab]'); return JSON.stringify({ sv: !!s && s.offsetParent !== null, tv: !!t && t.offsetParent !== null, n: s ? s.options.length : 0, tabs: document.querySelectorAll('[data-group-tab]').length, selName: sel ? sel.textContent : '', title: document.getElementById('group-title').textContent, ov: document.documentElement.scrollWidth > window.innerWidth }); })()"));
      check(`スタッフ予定(${pg}・390px): 部門はプルダウンで、タブは出ない。選択肢の数はタブと同じ・最初の選択は表示中の部門・横にはみ出さない`, gs.sv && !gs.tv && gs.n === gs.tabs && gs.n > 1 && gs.title.startsWith(gs.selName) && !gs.ov, JSON.stringify(gs));
      const changed = await br.evaluate("(() => { const s = document.querySelector('#group-tabs .gt-select'); const other = [...s.options].find(o => o.value !== s.value); s.value = other.value; s.dispatchEvent(new Event('change')); return document.getElementById('group-title').textContent.startsWith(other.textContent) && document.querySelector('#group-tabs .gt-select').value === other.value; })()");
      check(`スタッフ予定(${pg}・390px): プルダウンで部門を変えると表示が切り替わる`, changed === true || changed === 'true');
      await br.open(`${sb.base}/${pg}`, 1280, 800, "document.getElementById('date-label').textContent.length > 0");
      check(`スタッフ予定(${pg}・PC幅): 部門はタブのまま(プルダウンは出さない)`, await br.evaluate("(() => { const s = document.querySelector('#group-tabs .gt-select'); const t = document.querySelector('#group-tabs .gt-tabs'); return !!s && s.offsetParent === null && !!t && t.offsetParent !== null && document.querySelectorAll('[data-group-tab]').length > 1; })()"));
    }

    // ---- 社員名簿の「出勤状況」ボタン: キー未設定では出さない ----
    await br.open(`${sb.base}/organization.html`, 1280);
    check('社員名簿: 出勤状況ボタンは、キー未設定では表示されない', await br.evaluate("(() => { const a = document.querySelector('[data-feature=attendance]'); return !!a && a.offsetParent === null; })()"));

    // ---- 通信の失敗・無応答でも画面が表示される(P004) ----
    await br.setPreScript("(() => { const f = window.fetch; window.fetch = (u, o) => String(u).includes('/api/me') ? Promise.reject(new TypeError('Failed to fetch')) : f(u, o); })();");
    check('/api/me が失敗しても画面は表示される', await br.open(`${sb.base}/index.html`, 1280, 900, null, 8000));
    await br.setPreScript("(() => { const f = window.fetch; window.fetch = (u, o) => String(u).includes('/api/me') ? new Promise(() => {}) : f(u, o); })();");
    check('/api/me が無応答でも約10秒以内に画面が表示される', await br.open(`${sb.base}/index.html`, 1280, 900, null, 14000));
    await br.setPreScript(null);

    // Excel出力のボタンは、ゆめすみかの展示場だけ(吉村一建設の会議室・社用車には出さない。2026-11-06・ユーザー指示)
    const excelBtn = {};
    for (const v of ['yumesumika', 'yoshimura', 'cars']) {
      await br.open(sb.base + '/rooms.html' + (v === 'yumesumika' ? '' : '?view=' + v), 1280);
      await sleep(600);
      excelBtn[v] = await br.evaluate("!!document.getElementById('export-excel')");
    }
    check('Excel出力のボタン: ゆめすみか展示場にはあり、吉村一建設の会議室・社用車には無い', excelBtn.yumesumika === true && excelBtn.yoshimura === false && excelBtn.cars === false, JSON.stringify(excelBtn));
    // 会議室予約のカレンダー(2026-12-04・ユーザー指示): 月間表示は簡易表示(1日3件まで・「+N件」)。スマホ幅は下の一覧
    await br.open(sb.base + '/rooms.html', 1280);
    await sleep(600);
    await br.evaluate("(() => { const r0 = vSiteRooms(state.site)[0].id; state.bookings = [1, 2, 3, 4, 5].map(i => ({ id: 'rc' + i, room: r0, date: '2026-12-15', start: '0' + (7 + i) + ':00', end: '0' + (7 + i) + ':30', title: 'お客様打ち合わせテスト予約' + i, owner: '試験 太郎' })); state.ym = { y: 2026, m: 11 }; state.room = '__all'; state.week = null; state.day = null; renderCalendar(); })()"); // 12月15日に5件(サンプル期間より後。実予約の扱い)
    const rcPc = JSON.parse(await br.evaluate("(() => { const cells = [...document.querySelectorAll('#calendar-card .hv-cell[data-date]')]; const counts = cells.map(c => c.querySelectorAll('.rc-ev').length); const p = document.querySelector('.rc-daypanel'); return JSON.stringify({ max: Math.max(...counts), more: document.querySelectorAll('.rc-more').length, any: counts.some(n => n > 0), panel: p ? getComputedStyle(p).display : null, full: document.querySelectorAll('#calendar-card .hv-cell [style*=\"flex-direction:column;background\"]').length }); })()"));
    check('会議室予約(1280px): 月間表示は1日に最大3件の簡易表示。超えた分は「+N件」。下の一覧はPCでは出ない', rcPc.any && rcPc.max <= 3 && rcPc.more > 0 && rcPc.panel === 'none' && rcPc.full === 0, JSON.stringify(rcPc));
    const rcW1 = JSON.parse(await br.evaluate("(() => { const cell = document.querySelector('#calendar-card .hv-cell[data-date=\"2026-12-15\"]'); const w = [...cell.parentElement.querySelectorAll('.hv-cell')].map(e => e.getBoundingClientRect().width); const h = [...document.querySelectorAll('#calendar-card > div:nth-of-type(3) > span')].map(e => e.getBoundingClientRect().width); return JSON.stringify({ w, spread: Math.max(...w) - Math.min(...w) }); })()"));
    check('会議室予約(1280px): 件名が長い予約があっても、1週の7日の列の幅は同じ(1日の列が広がらない)', rcW1.spread < 2, JSON.stringify(rcW1));
    await br.open(sb.base + '/rooms.html', 390);
    await sleep(600);
    await br.evaluate("(() => { const r0 = vSiteRooms(state.site)[0].id; state.bookings = [1, 2, 3, 4, 5].map(i => ({ id: 'rc' + i, room: r0, date: '2026-12-15', start: '0' + (7 + i) + ':00', end: '0' + (7 + i) + ':30', title: 'お客様打ち合わせテスト予約' + i, owner: '試験 太郎' })); state.ym = { y: 2026, m: 11 }; state.room = '__all'; state.week = null; state.day = null; state.panelDay = null; renderCalendar(); })()");
    const rcSp = JSON.parse(await br.evaluate("(async () => { const p = () => document.querySelector('.rc-daypanel'); const head0 = document.querySelector('.rc-phead').textContent; const shown = getComputedStyle(p()).display === 'flex'; const cell = document.querySelector('#calendar-card .hv-cell[data-date=\"2026-12-15\"]'); cell.click(); await new Promise(r => setTimeout(r, 200)); const head1 = document.querySelector('.rc-phead').textContent; const sel = !!document.querySelector('.hv-cell.rc-sel[data-date=\"2026-12-15\"]'); const noModal = !state.day; document.querySelector('.rc-popen').click(); await new Promise(r => setTimeout(r, 200)); const opened = !!state.day && state.day.d === 15; return JSON.stringify({ shown, head0, head1, sel, noModal, opened, titleHidden: getComputedStyle(document.querySelector('.rc-time') || document.body).display }); })()"));
    check('会議室予約(390px): 下に「選んだ日の予約」が出る。日をタップすると一覧がその日に変わり(日別の画面は開かない)、ボタンで日別の画面が開く', rcSp.shown && rcSp.head1.includes('15日') && rcSp.head0 !== rcSp.head1 && rcSp.sel && rcSp.noModal && rcSp.opened, JSON.stringify(rcSp));
    check('会議室予約(390px): 横にはみ出さない(月間表示)', await br.evaluate(noOverflow));
    check('会議室予約(390px): Excel出力のボタンは出ない(PCでは出る)', await br.evaluate("(() => { const b = document.getElementById('export-excel'); return !!b && getComputedStyle(b).display === 'none'; })()"));
    check('会議室予約(390px): 「＋ 新規予約」と「主催」「参加」の表示は出ない', await br.evaluate("(() => { const nb = document.getElementById('new-booking'); const lg = [...document.querySelectorAll('.rc-legend')]; return !!nb && getComputedStyle(nb).display === 'none' && lg.length === 2 && lg.every(e => getComputedStyle(e).display === 'none'); })()"));
    const rcW2 = JSON.parse(await br.evaluate("(() => { const cell = document.querySelector('#calendar-card .hv-cell[data-date=\"2026-12-15\"]'); const w = [...cell.parentElement.querySelectorAll('.hv-cell')].map(e => e.getBoundingClientRect().width); const h = [...document.querySelectorAll('#calendar-card > div:nth-of-type(3) > span')].map(e => e.getBoundingClientRect().width); return JSON.stringify({ w, spread: Math.max(...w) - Math.min(...w) }); })()"));
    check('会議室予約(390px): 件名が長い予約があっても、1週の7日の列の幅は同じ', rcW2.spread < 2, JSON.stringify(rcW2));
    await br.open(sb.base + '/rooms.html?view=yoshimura', 1280);
    await sleep(600);
    check('会議室予約(1280px): 「＋ 新規予約」と「主催」「参加」はPCでは出る。吉村一建設の画面の項目名は「区分け」ではなく「拠点」', await br.evaluate("(() => { const nb = document.getElementById('new-booking'); const tabs = document.getElementById('site-tabs') || document.body; return !!nb && getComputedStyle(nb).display !== 'none' && document.querySelectorAll('.rc-legend').length === 2 && !document.body.textContent.includes('区分け') && document.body.textContent.includes('拠点'); })()"));
    // マイリンク(2026-12-17): 業務システムリンクの枠に「＋ マイリンクを追加」。追加すると、共通のリンクと同じ並びに、小さな○印つきで出る
    for (const w of [1280, 390]) {
      await br.open(sb.base + '/index.html', w);
      await sleep(900);
      const before = JSON.parse(await br.evaluate("(() => { const g = document.getElementById('quick-links'); const a = document.getElementById('my-add'); return JSON.stringify({ add: !!a, addVisible: !!a && a.getBoundingClientRect().width > 0, marks: g.querySelectorAll('.my-mark').length }); })()"));
      check('マイリンク(' + w + 'px): 業務システムリンクの枠に「マイリンクを追加」が出る', before.add && before.addVisible, JSON.stringify(before));
      const after = JSON.parse(await br.evaluate("(async () => { document.getElementById('my-add').click(); await new Promise(r => setTimeout(r, 200)); document.getElementById('ml-label').value = '画面から追加' + innerWidth; document.getElementById('ml-url').value = 'https://example.com/ui' + innerWidth; document.getElementById('ml-save').click(); await new Promise(r => setTimeout(r, 800)); const g = document.getElementById('quick-links'); const tile = [...g.querySelectorAll('[data-tile-id]')].find(t => t.textContent.includes('画面から追加')); const mark = tile && tile.querySelector('.my-mark'); const edit = tile && tile.querySelector('.my-edit'); const legend = document.getElementById('my-legend'); const m = mark && mark.getBoundingClientRect(), t = tile && tile.getBoundingClientRect(); return JSON.stringify({ tile: !!tile, neg: !!tile && Number(tile.dataset.tileId) < 0, mark: !!mark, markInside: !!m && m.right <= t.right && m.top >= t.top, edit: !!edit, legend: legend && getComputedStyle(legend).display !== 'none', modalClosed: !document.getElementById('mylink-overlay'), overflow: document.documentElement.scrollWidth > innerWidth }); })()"));
      check('マイリンク(' + w + 'px): 追加すると、○印つきのタイルが出て、凡例(○ = 自分用)も出る。横にはみ出さない', after.tile && after.neg && after.mark && after.markInside && after.edit && after.legend && after.modalClosed && !after.overflow, JSON.stringify(after));
      const edited = JSON.parse(await br.evaluate("(async () => { const tile = [...document.querySelectorAll('#quick-links [data-tile-id]')].find(t => t.textContent.includes('画面から追加')); tile.querySelector('.my-edit').click(); await new Promise(r => setTimeout(r, 200)); const opened = !!document.getElementById('ml-del'); document.getElementById('ml-label').value = '編集後' + innerWidth; document.getElementById('ml-save').click(); await new Promise(r => setTimeout(r, 800)); const renamed = [...document.querySelectorAll('#quick-links [data-tile-id]')].some(t => t.textContent.includes('編集後')); const bad = (() => { return true; })(); window.confirm = () => true; const t2 = [...document.querySelectorAll('#quick-links [data-tile-id]')].find(t => t.textContent.includes('編集後')); t2.querySelector('.my-edit').click(); await new Promise(r => setTimeout(r, 200)); document.getElementById('ml-del').click(); await new Promise(r => setTimeout(r, 800)); const gone = ![...document.querySelectorAll('#quick-links [data-tile-id]')].some(t => t.textContent.includes('編集後')); return JSON.stringify({ opened, renamed, gone, url: location.pathname }); })()"));
      check('マイリンク(' + w + 'px): ✎で編集でき、削除もできる(編集ボタンを押してもリンク先へ移動しない)', edited.opened && edited.renamed && edited.gone && edited.url.endsWith('/index.html'), JSON.stringify(edited));
    }
    // ---- jinjerキーがある環境(ダミー)では、出勤状況のページとボタンが出る ----
    const sbk = await startSandbox({ JINJER_API_KEY: 'dummy', JINJER_SECRET_KEY: 'dummy' });
    try {
      for (const w of [1280, 390]) {
        const shown = await br.open(`${sbk.base}/attendance.html`, w);
        check(`attendance.html (${w}px): キーありでは表示される`, shown);
        if (shown) { await sleep(500); check(`attendance.html (${w}px): 横にはみ出さない`, await br.evaluate(noOverflow)); }
      }
      // 月の休み予定表: 横にはみ出さない(表は枠の中でスクロール)。サーバーの応答を差し替えて、名字だけ・振休の色・休日・申請中・出勤日は空欄を確認する
      const stData = { month: '2026-11', days: 30, today: '2026-11-04', stale: '', fetchedAt: new Date().toISOString(), people: [
        { email: 'a@x.com', name: '山田 太郎', cells: { '2026-11-02': { t: 'leave', label: '振休', pending: false, furi: true }, '2026-11-03': { t: 'leave', label: '午前休', pending: true, furi: false }, '2026-11-07': { t: 'holiday', label: '休日' } } },
        { email: 'b@x.com', name: '佐藤 花子', cells: {} } ] };
      await br.setPreScript(`(() => { const f = window.fetch; window.fetch = (u, o) => String(u).includes('/api/shift-table') ? Promise.resolve(new Response(JSON.stringify(${JSON.stringify(stData)}), { status: 200, headers: { 'Content-Type': 'application/json' } })) : f(u, o); })();`);
      for (const w of [1280, 390]) {
        const shown = await br.open(`${sbk.base}/shift-table.html`, w);
        check(`shift-table.html (${w}px): キーありでは表示される`, shown);
        if (shown) { await sleep(700); check(`shift-table.html (${w}px): 横にはみ出さない`, await br.evaluate(noOverflow)); }
      }
      await br.open(`${sbk.base}/shift-table.html`, 1280);
      await sleep(700);
      const stInfo = await br.evaluate("(() => { const t = [...document.querySelectorAll('#st-body td')].map(td => [td.textContent, getComputedStyle(td).color]); const names = [...document.querySelectorAll('#st-body td[style*=\"sticky\"]')].map(td => td.textContent); return JSON.stringify({ t, names, title: document.getElementById('st-title').textContent, next: document.getElementById('st-next').disabled }); })()");
      const si = JSON.parse(stInfo || '{}');
      check('月の休み予定表: 氏名は「姓 名」で表示・振休は別の文字色・申請中に※・休日・出勤日は空欄・現在の月では「次の月」が押せない',
        si.names && si.names.includes('山田 太郎') && si.names.includes('佐藤 花子') && !si.names.includes('山田') && si.t.some(([x, c]) => x === '振休' && c === 'rgb(123, 63, 160)') && si.t.some(([x, c]) => x === '午前休※' && c === 'rgb(178, 106, 0)') && si.t.some(([x]) => x === '休日') && si.t.filter(([x]) => x === '').length >= 40 && si.title.includes('2026年11月') && si.next === true, stInfo);
      // 月の休み予定表は、総務部(MS365グループ soumu@)の人にだけ表示する(2026-12-23・ユーザー指示)。判定 isAttendanceViewer を、グループの応答を差し替えて確認する
      const viewerOf = async (mode) => { // mode: 'soumu'=総務部に所属 / 'other'=所属せず / 'fail'=取得に失敗
        await br.evaluate(`(() => { window.__v = null; Auth.mode = 'entra'; Auth.getGraphToken = async () => 't';
          window.fetch = () => ${'${MODE}'} === 'fail' ? Promise.reject(new Error('x')) : Promise.resolve(new Response(JSON.stringify({ value: [{ mail: ${'${MODE}'} === 'soumu' ? 'Soumu@yoshimuraichi.com' : 'other@yoshimuraichi.com' }] }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
          isAttendanceViewer().then(v => { window.__v = String(v); }); })()`.split('${MODE}').join(JSON.stringify(mode)));
        await sleep(400);
        return br.evaluate('window.__v');
      };
      check('月の休み予定表: 総務部の人には表示する・総務部以外と、グループを取得できない人には表示しない(安全側)',
        (await viewerOf('soumu')) === 'true' && (await viewerOf('other')) === 'false' && (await viewerOf('fail')) === 'false');
      await br.setPreScript(null);
      // 「最新の情報に更新」を押しても、jinjerを呼ぶ取り込みAPIは使わず、保存済みデータの読み直し(GET)だけ
      await br.setPreScript("window.__calls = []; (() => { const f = window.fetch; window.fetch = (u, o) => { window.__calls.push((o && o.method || 'GET') + ' ' + String(u)); return f(u, o); }; })();");
      await br.open(`${sbk.base}/attendance.html`, 1280);
      await br.evaluate("document.getElementById('att-sync').click()");
      await sleep(800);
      const calls = JSON.parse(await br.evaluate('JSON.stringify(window.__calls)'));
      check('出勤状況: 更新ボタンは取り込みAPIを呼ばない', !calls.some(c => c.includes('/sync')) && calls.filter(c => c === 'GET /api/attendance').length >= 2, JSON.stringify(calls));
      await br.setPreScript(null);
      await br.open(`${sbk.base}/organization.html`, 1280);
      check('社員名簿: キーありでは出勤状況ボタンが右上に表示される', await br.evaluate("(() => { const a = document.querySelector('[data-feature=attendance]'); return !!a && a.offsetParent !== null && a.getBoundingClientRect().right > innerWidth - 100; })()"));
      await sleep(600);
      await br.evaluate("document.getElementById('attendance-nav-link').click()");
      await sleep(300);
      check('「出勤関連」の小メニュー: キーありでは、出勤状況・月の休み予定表・シフト申請が並び、リンク先が正しい', await br.evaluate("(() => { const l = [...document.querySelectorAll('.portal-nav-menu a')].map(x => x.textContent + '>' + x.getAttribute('href')); return l.join() === '出勤状況>attendance.html,月の休み予定表>shift-table.html,シフト申請>holiday-request.html'; })()"));
    } finally { await sbk.stop(); }

    // ---- お知らせ編集担当(Portal.NewsEditor。2026-12-14): 管理画面はお知らせのタブだけ。「管理」メニューは出る ----
    await br.open(sb.base + '/admin.html', 1280, 900, "document.querySelectorAll('#tab-row [data-tab]').length > 0");
    check('管理者: 管理画面のタブは、お知らせ以外(全社スケジュール・組織図の役職など)も出る', await br.evaluate("document.querySelectorAll('#tab-row [data-tab]').length >= 8"));
    const sbn = await startSandbox({ DEV_ROLES: 'Portal.NewsEditor' });
    try {
      await br.open(`${sbn.base}/admin.html`, 1280, 900, "document.querySelectorAll('#tab-row [data-tab]').length > 0");
      check('お知らせ編集担当: 管理画面のタブはお知らせだけ・「＋ 新規追加」は出る', await br.evaluate("(() => { const t = [...document.querySelectorAll('#tab-row [data-tab]')]; return t.length === 1 && t[0].dataset.tab === 'news' && !!document.getElementById('add-new'); })()"));
      await br.evaluate("document.getElementById('add-new').click()");
      await sleep(300);
      check('お知らせ編集担当: お知らせの追加画面が開く(重要・固定の設定欄がある)', await br.evaluate("(() => { const t = document.body.textContent; return t.includes('固定') && !!document.querySelector('#modal-root input, #modal-root textarea'); })()"));
      await br.open(`${sbn.base}/index.html`, 1280, 900, "document.getElementById('admin-nav-link')");
      await sleep(600);
      check('お知らせ編集担当: 「管理」メニューが表示される', await br.evaluate("(() => { const a = document.getElementById('admin-nav-link'); return !!a && getComputedStyle(a).display !== 'none'; })()"));
    } finally { await sbn.stop(); }
    const sb0 = await startSandbox({ DEV_ROLES: '' });
    try {
      await br.open(`${sb0.base}/index.html`, 1280, 900, "document.getElementById('greeting') && document.getElementById('greeting').textContent.length > 0");
      await sleep(600);
      check('権限なし: 「管理」メニューは表示されない', await br.evaluate("(() => { const a = document.getElementById('admin-nav-link'); return !a || getComputedStyle(a).display === 'none'; })()"));
      await br.open(`${sb0.base}/admin.html`, 1280);
      await sleep(600);
      check('権限なし: 管理画面を直接開いても、案内文だけが出る(タブは出ない)', await br.evaluate("document.getElementById('tab-row').style.display === 'none' && /Portal\\.NewsEditor/.test(document.body.textContent)"));
    } finally { await sb0.stop(); }

    // ---- 公休希望の申請(2026-11-18。#230): メンバーのカレンダー(スマホ幅)と管理者画面 ----
    {
      const me = (await api('GET', '/api/me')).email;
      await api('PUT', '/api/admin/holiday/targets', { members: [{ employee_id: '9001', email: me, name: '佐藤 美咲', dept: '不動産部' }, { employee_id: '9002', email: 'dev2@yumesumika.com', name: '開発 太郎', dept: 'ゆめすみか' }] });
      await api('PUT', '/api/admin/holiday/quota', { month: '2027-01', days: 2, deadline: '' });
      await br.open(sb.base + '/holiday-request.html', 390);
      await sleep(800);
      const cnt = "document.querySelectorAll('#hr-grid button').length";
      check('公休申請(390px): 2027年1月のカレンダー(31日分)・休み日数2日が出る・横にはみ出さない', await br.evaluate(cnt + ' === 31 && document.getElementById("hr-title").textContent === "2027年1月" && document.getElementById("hr-body").textContent.includes("2日")') && await br.evaluate(noOverflow));
      await br.evaluate("document.querySelector('#hr-grid [data-date=\"2027-01-05\"]').click()");
      await br.evaluate("document.querySelector('#hr-grid [data-date=\"2027-01-06\"]').click()");
      check('公休申請: 2日選ぶと、ほかの日は押せなくなる(休み日数まで)', await br.evaluate("document.querySelector('#hr-grid [data-date=\"2027-01-07\"]').disabled === true && document.querySelectorAll('#hr-grid [aria-pressed=true]').length === 2"));
      await br.evaluate("document.querySelector('#hr-grid [data-date=\"2027-01-06\"]').click()");
      await br.evaluate("document.getElementById('hr-save').click()");
      await sleep(700);
      check('公休申請: 保存すると1日だけ申請され、保存済みになる(APIにも反映)', await br.evaluate("document.getElementById('hr-msg').textContent.includes('保存しました')") && (await api('GET', '/api/admin/holiday/overview?month=2027-01')).members.find(p => p.employee_id === '9001').dates.join() === '2027-01-05');
      await br.open(sb.base + '/holiday-admin.html', 1280);
      await sleep(900);
      check('公休管理(管理者): 対象者・月ごとの設定・申請の一覧が出る(未入力の人が分かる)', await br.evaluate("(() => { const t = document.body.textContent; return t.includes('登録済み: 2人') && t.includes('2027年12月') && t.includes('未入力') && t.includes('佐藤 美咲') && !!document.querySelector('[data-csv=\"yoshimura\"]'); })()"));
      await br.open(sb.base + '/holiday-admin.html', 390);
      await sleep(900);
      check('公休管理(390px): 横にはみ出さない', await br.evaluate(noOverflow));
      // Bグループの「所」の日: 年間カレンダー(日曜定休側)の祝日など・お盆・年末年始を、名前つきで表示し、まだ保存していない月は選択済み(2026-12-22・ユーザー指示)
      await api('POST', '/api/admin/work-calendar/import', { csv: 'date,calendar_group,team,type,label\n2027-04-29,sunday_off,,holiday,昭和の日\n2027-04-30,sunday_off,,holiday_1,連休\n2027-04-28,wednesday_off,,holiday,水曜側の休み' });
      const openB = async () => {
        await br.open(sb.base + '/holiday-admin.html', 1280);
        await sleep(900);
        await br.evaluate("(() => { const s = document.getElementById('ha-month'); s.value = '2027-04'; s.dispatchEvent(new Event('change', { bubbles: true })); })()");
        await sleep(900);
      };
      const bSel = d => `document.querySelector('[data-b-day="${d}"]').style.backgroundColor === 'rgb(214, 69, 69)'`;
      await api('POST', '/api/admin/work-calendar/import', { csv: 'date,calendar_group,team,type,label\n2027-04-10,sunday_off,B,shift_work,出勤番\n2027-04-12,sunday_off,C,shift_holiday,振替休日' });
      await openB();
      check('公休管理B: カレンダーに班の印が出る(4/10=B班の出勤番は塗り・緑、4/12=C班の振替休日は枠だけ・橙)・凡例も出る', await br.evaluate(`(() => { const a = document.querySelector('[data-b-day="2027-04-10"] .ha-team-chip'), b = document.querySelector('[data-b-day="2027-04-12"] .ha-team-chip'); return !!a && !!b && a.textContent === 'B' && a.style.backgroundColor === 'rgb(31, 138, 77)' && b.textContent === 'C' && b.style.backgroundColor === 'rgb(255, 255, 255)' && b.style.borderColor === 'rgb(217, 130, 43)' && !document.querySelector('[data-b-day="2027-04-11"] .ha-team-chip') && /B班/.test(document.getElementById('ha-b-legend').textContent); })()`));
      check('公休管理B: 未保存の月は、年間カレンダーの休み(29日・30日)が名前つきで選択済み・未保存の案内が出る(水曜定休側の28日は出ない)', await br.evaluate(`!!document.getElementById('ha-b-preset') && ${bSel('2027-04-29')} && ${bSel('2027-04-30')} && !(${bSel('2027-04-28')}) && /昭和の日/.test(document.querySelector('[data-b-day="2027-04-29"]').textContent) && /連休/.test(document.querySelector('[data-b-day="2027-04-30"]').textContent) && !document.querySelector('[data-b-day="2027-04-28"] .ha-cal-label')`));
      check('公休管理B: 選択済みにしただけでは登録されない', (await api('GET', '/api/admin/holiday/b?month=2027-04')).days.length === 0);
      await br.evaluate("document.querySelector('[data-b-day=\"2027-04-30\"]').click()");
      await br.evaluate("document.getElementById('ha-b-days-save').click()");
      await sleep(800);
      check('公休管理B: 外した日を除いて保存できる(案内は消える)', (await api('GET', '/api/admin/holiday/b?month=2027-04')).days.join() === '2027-04-29' && await br.evaluate("!document.getElementById('ha-b-preset')"));
      await openB();
      check('公休管理B: 保存済みの月は、保存した内容のまま(年間カレンダーの日を勝手に選ばない)', await br.evaluate(`!document.getElementById('ha-b-preset') && ${bSel('2027-04-29')} && !(${bSel('2027-04-30')})`));
      await br.evaluate("document.getElementById('ha-b-days-cal').click()");
      check('公休管理B: 「年間カレンダーの休みを選ぶ」で、年間カレンダーの日を選び直せる', await br.evaluate(`${bSel('2027-04-29')} && ${bSel('2027-04-30')}`));
      // 未保存の選択があるときは、案内を出し、Bの入るCSV・月の切り替えの前に確かめる(2026-12-22 レビュー指摘1)
      check('公休管理B: 選び直して保存していない間は「まだ保存されていません」の案内が出る', await br.evaluate("!!document.getElementById('ha-b-unsaved')"));
      await br.evaluate("window.__confirms = []; window.confirm = m => { window.__confirms.push(m); return false; };");
      await br.evaluate("document.querySelector('[data-csv=\"yoshimura\"]').click()");
      check('公休管理B: 未保存のまま吉村一建設用CSVを押すと確認が出る(「キャンセル」でCSVは作らない)', await br.evaluate("window.__confirms.length === 1 && /保存されていません/.test(window.__confirms[0]) && /1日/.test(window.__confirms[0])"));
      await br.evaluate("(() => { const s = document.getElementById('ha-month'); s.value = '2027-05'; s.dispatchEvent(new Event('change', { bubbles: true })); })()");
      await sleep(300);
      check('公休管理B: 選び直して保存していないまま月を変えようとすると確認が出る(「キャンセル」で月は変わらない)', await br.evaluate(`window.__confirms.length === 2 && document.getElementById('ha-month').value === '2027-04' && ${bSel('2027-04-30')}`));
      await br.evaluate("document.querySelector('[data-csv=\"yumesumika\"]').click()");
      check('公休管理B: ゆめすみか用CSV(Bが入らない)では確認を出さない', await br.evaluate('window.__confirms.length === 2'));
      // 保存のメッセージが描き直しで消えない・0日で保存した直後は選択が空のまま(レビュー指摘2・8)
      // 押すたびにカレンダーが描き直されるので、選択中の日を1つずつ探し直して外す
      await br.evaluate("(() => { for (let i = 0; i < 40; i++) { const b = [...document.querySelectorAll('[data-b-day]')].find(x => x.style.backgroundColor === 'rgb(214, 69, 69)'); if (!b) break; b.click(); } })()");
      await br.evaluate("document.getElementById('ha-b-days-save').click()");
      await sleep(800);
      check('公休管理B: 0日で保存すると「0日 保存しました」が残り、選択は空のまま・案内は出ない', await br.evaluate("/0日 保存しました/.test(document.getElementById('ha-b-days-msg').textContent) && !document.querySelector('[data-b-day]').closest('div').querySelector('[style*=\"rgb(214, 69, 69)\"]') && !document.getElementById('ha-b-preset') && !document.getElementById('ha-b-unsaved')") && (await api('GET', '/api/admin/holiday/b?month=2027-04')).days.length === 0);
      // スマホ幅でも、名前つきの日のカレンダーが横にはみ出さない(レビュー指摘7)
      await br.open(sb.base + '/holiday-admin.html', 390);
      await sleep(900);
      await br.evaluate("(() => { const s = document.getElementById('ha-month'); s.value = '2027-04'; s.dispatchEvent(new Event('change', { bubbles: true })); })()");
      await sleep(900);
      check('公休管理B(390px): 名前つきの日があっても横にはみ出さない', await br.evaluate("!!document.querySelector('.ha-cal-label')") && await br.evaluate(noOverflow));
    }
  } finally {
    await br.close();
    await sb.stop();
  }
  process.exit(done() ? 1 : 0);
})().catch(e => { console.error('TEST ERROR', e); process.exit(2); });
