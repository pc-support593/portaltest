// APIの確認(隔離したdevモードのサーバーに対して実行。添付ファイルの検証・お知らせの固定・基本の入出力)
'use strict';
const fs = require('fs');
const path = require('path');
const { makeChecker, startSandbox } = require('./lib/harness');
const { officeDummy } = require('./lib/zip');
const { check, done } = makeChecker('api');
let B, UPLOADS;
const json = async (method, url, body) => {
  const r = await fetch(B + url, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  let d = null; try { d = await r.json(); } catch {}
  return { status: r.status, data: d };
};
const up = async (kind, id, name, buf) => {
  const r = await fetch(`${B}/api/attachments?kind=${kind}&itemId=${id}&name=${encodeURIComponent(name)}`, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: buf });
  let d = null; try { d = await r.json(); } catch {}
  return { status: r.status, data: d };
};
const zipish = (folder, extra = '') => Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.from(`[Content_Types].xml ${folder}document.xml ${extra}`), Buffer.alloc(64)]);
const files = {
  pdf: Buffer.from('%PDF-1.4\n%test\n'),
  png: Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32)]),
  jpg: Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(32)]),
  gif: Buffer.from('GIF89a' + 'x'.repeat(20)),
  docx: zipish('word/'), xlsx: zipish('xl/'), pptx: zipish('ppt/')
};

(async () => {
  const sb = await startSandbox();
  B = sb.base; UPLOADS = path.join(sb.dir, 'data', 'uploads');
  try {
  // 基本
  const cfg = (await json('GET', '/api/config')).data;
  check('/api/config: devモード', cfg.authMode === 'dev');
  check('/api/me: モックユーザー', (await json('GET', '/api/me')).status === 200);
  check('jinjerキー未設定: 出勤状況の機能は無効(features)', cfg.features && cfg.features.attendance === false && cfg.features.dayOffs === false, JSON.stringify(cfg.features));
  check('jinjerキー未設定: /api/attendance は404', (await json('GET', '/api/attendance')).status === 404 && (await json('GET', '/API/Attendance')).status === 404 && (await fetch(B + '/attendance.html')).status === 404 && (await fetch(B + '/js/attendance.js')).status === 404);
  check('jinjerキー未設定: 月間の休み表も無効(ページ・API・js が404)', (await json('GET', '/api/shift-table')).status === 404 && (await json('GET', '/API/Shift-Table')).status === 404 && (await fetch(B + '/shift-table.html')).status === 404 && (await fetch(B + '/js/shiftTable.js')).status === 404);
  check('本日のお休みは無効(404)', (await fetch(B + '/today-off.html')).status === 404 && (await json('GET', '/api/day-offs')).status === 404);
  const pin = (await json('POST', '/api/admin/news', { title: '固定テスト', pinned: '1' })).data.id;
  check('お知らせの固定(pinned)が保存される', ((await json('GET', '/api/content')).data.news.find(n => n.id === pin) || {}).pinned === '1');
  await json('PUT', `/api/admin/news/${pin}`, { title: '固定テスト2' });
  check('pinnedを送らない更新では固定が外れない', ((await json('GET', '/api/content')).data.news.find(n => n.id === pin) || {}).pinned === '1');
  // 発信元(2026-12-21): 登録時に送られた部署だけを保存し、変更では上書きしない。制御文字を除き30字まで。お知らせ以外には保存しない
  const own = (await json('POST', '/api/admin/news', { title: '発信元テスト', owner: ' 営業部\u0007 ' })).data.id;
  const ownOf = async id => ((await json('GET', '/api/content')).data.news.find(n => n.id === id) || {}).owner;
  check('お知らせの発信元(owner)は登録時に保存される(制御文字は除く)', await ownOf(own) === '営業部');
  await json('PUT', `/api/admin/news/${own}`, { title: '発信元テスト2', owner: '総務部' });
  check('お知らせの発信元は変更(PUT)では上書きされない', await ownOf(own) === '営業部');
  const ownLong = (await json('POST', '/api/admin/news', { title: '長い発信元', owner: 'あ'.repeat(40) })).data.id;
  check('お知らせの発信元は30字までに切る・送らなければ空', (await ownOf(ownLong)).length === 30 && await ownOf(pin) === '');
  check('存在しないAPIは404', (await json('GET', '/api/no-such')).status === 404);
  // トップの配置: 個人が並べ替えたか(custom)。スマホの並びの切り替えに使う(2026-11-06)
  const lay0 = (await json('GET', '/api/layout')).data;
  check('配置: 保存が無い人は初期配置・custom=false', lay0.custom === false && lay0.left.join() === 'news,schedule,links' && lay0.right.join() === 'today,policies,tasks,tools', JSON.stringify(lay0));
  await json('PUT', '/api/layout', { left: ['today', 'news'], right: ['links', 'schedule', 'policies', 'tasks'] });
  const lay1 = (await json('GET', '/api/layout')).data;
  check('配置: 並べ替えて保存した人は custom=true・保存した配置', lay1.custom === true && lay1.left.join() === 'today,news', JSON.stringify(lay1));
  await json('PUT', '/api/layout', { left: ['news', 'schedule', 'links'], right: ['today', 'policies', 'tasks'] });
  check('配置: 初期配置と同じ並びに戻して保存した人は custom=false', (await json('GET', '/api/layout')).data.custom === false);
  check('配置: custom を含めて送っても保存できる(余分な項目は無視)', (await json('PUT', '/api/layout', { left: ['news', 'schedule', 'links'], right: ['today', 'policies', 'tasks'], custom: true })).status === 200 && (await json('GET', '/api/layout')).data.custom === false);

  // 便利なツールの枠の追加(2026-11-07): 追加前に保存された6枠の配置も無効にしない(tools を policies の直後に補う)
  const { DatabaseSync } = require('node:sqlite');
  const rawDb = new DatabaseSync(path.join(sb.dir, 'data', 'portal.db'));
  const myEmail = (await json('GET', '/api/me')).data.email;
  const setSavedLayout = l => rawDb.prepare('UPDATE user_layouts SET layout = ? WHERE email = ?').run(JSON.stringify(l), myEmail);
  setSavedLayout({ left: ['policies', 'today'], right: ['links', 'schedule', 'news', 'tasks'] }); // 追加前に並べ替えて保存した人(DBは6枠のまま)
  const layOld = (await json('GET', '/api/layout')).data;
  check('配置: 追加前に並べ替えた人は custom=true のまま、tools が右の列の一番下に入る', layOld.custom === true && layOld.left.join() === 'policies,today' && layOld.right.join() === 'links,schedule,news,tasks,tools', JSON.stringify(layOld));
  setSavedLayout({ left: ['news', 'schedule', 'links'], right: ['today', 'policies', 'tasks'] }); // 追加前の初期配置のまま保存していた人
  const layOldDef = (await json('GET', '/api/layout')).data;
  check('配置: 追加前の初期配置のまま保存していた人は custom=false(新しい初期配置と同じ)', layOldDef.custom === false && layOldDef.right.join() === 'today,policies,tasks,tools', JSON.stringify(layOldDef));
  // 以前の初期配置(2026-09-07〜10-08)のまま保存していた人は、並べ替えていない扱い(2026-11-11・ユーザー指示=案1)。PCではその配置のまま
  setSavedLayout({ left: ['news', 'links', 'policies'], right: ['today', 'schedule', 'tasks'] });
  const layPrev = (await json('GET', '/api/layout')).data;
  check('配置: 以前の初期配置(09-07〜10-08)のまま保存していた人は custom=false・配置はそのまま', layPrev.custom === false && layPrev.left.join() === 'news,links,policies' && layPrev.right.join() === 'today,schedule,tasks,tools', JSON.stringify(layPrev));
  setSavedLayout({ left: ['news', 'links', 'tasks', 'policies'], right: ['today', 'schedule'] }); // 以前の初期配置で、見えない枠(tasks)だけ位置が違う
  check('配置: 以前の初期配置で見えない枠だけ位置が違う人も custom=false', (await json('GET', '/api/layout')).data.custom === false);
  setSavedLayout({ left: ['links', 'news', 'policies'], right: ['today', 'schedule', 'tasks'] }); // 以前の初期配置から並べ替えた人
  check('配置: 以前の初期配置から並べ替えた人は custom=true', (await json('GET', '/api/layout')).data.custom === true);
  setSavedLayout({ left: ['news', 'news'], right: ['today', 'policies', 'tasks', 'links'] }); // 壊れた配置(重複・不足)は補っても通さない
  setSavedLayout({ left: ['news', 'schedule', 'links'], right: ['today', 'policies', 'tasks', 'tools', 'itsupport'] }); // 一度だけ枠にしていた ITサポート(取りやめ)が残っている配置
  const layRemoved = (await json('GET', '/api/layout')).data;
  check('配置: 取りやめた枠(itsupport)が保存済みの配置に残っていても無視し、並べ替えた扱いにもしない', layRemoved.right.join() === 'today,policies,tasks,tools' && layRemoved.custom === false, JSON.stringify(layRemoved));
  check('配置: 取りやめた枠(itsupport)を含めて保存しても受け付け、保存しない', (await json('PUT', '/api/layout', { left: ['news', 'schedule', 'links'], right: ['today', 'policies', 'tasks', 'tools', 'itsupport'] })).status === 200 && (await json('GET', '/api/layout')).data.right.join() === 'today,policies,tasks,tools');
  check('配置: 壊れた配置は初期配置に戻す', (await json('GET', '/api/layout')).data.custom === false);
  rawDb.close();
  check('配置: 7枠の保存ができる', (await json('PUT', '/api/layout', { left: ['tools', 'news', 'schedule', 'links'], right: ['today', 'policies', 'tasks'] })).status === 200 && (await json('GET', '/api/layout')).data.left.join() === 'tools,news,schedule,links');
  check('配置: 不明な枠は保存できない', (await json('PUT', '/api/layout', { left: ['news', 'schedule', 'links', 'zzz'], right: ['today', 'policies', 'tools', 'tasks'] })).status === 400);
  // 保存の応答にも判定(custom)を返す。画面は保存直後もこれでスマホの並びを切り替える(GETと同じ判定)
  const putCustom = (await json('PUT', '/api/layout', { left: ['today', 'news'], right: ['links', 'schedule', 'policies', 'tasks', 'tools'] })).data;
  const putDefault = (await json('PUT', '/api/layout', { left: ['news', 'schedule', 'links'], right: ['today', 'policies', 'tasks', 'tools'] })).data;
  const putPrev = (await json('PUT', '/api/layout', { left: ['news', 'links', 'policies'], right: ['today', 'schedule', 'tasks', 'tools'] })).data;
  check('配置: 保存の応答の custom がGETと同じ判定(並べ替え=true/初期配置=false/以前の初期配置=false)', putCustom.custom === true && putDefault.custom === false && putPrev.custom === false, JSON.stringify([putCustom, putDefault, putPrev]));
  await json('PUT', '/api/layout', { left: ['news', 'schedule', 'links'], right: ['today', 'policies', 'tasks', 'tools'] });

  // 便利なツール(2026-11-07): 登録・説明の上限(50文字)・URLの制限・トップ用の取得・個人の並び
  const longDesc = 'あ'.repeat(49) + '😀' + 'い'.repeat(5);
  const tool = (await json('POST', '/api/admin/tools', { char: 'F', label: 'Forms', description: longDesc, url: 'https://forms.office.com/' })).data.id;
  const savedTool = (await json('GET', '/api/content')).data.tools.find(t => t.id === tool) || {};
  check('便利なツール: 登録できて /api/content に出る', savedTool.label === 'Forms' && savedTool.url === 'https://forms.office.com/', JSON.stringify(savedTool));
  check('便利なツール: 説明は50文字まで(絵文字を途中で切らない)', Array.from(savedTool.description || '').length === 50 && savedTool.description.endsWith('😀'), savedTool.description);
  check('便利なツール: javascript: のURLは登録できない', (await json('POST', '/api/admin/tools', { label: 'x', url: 'javascript:alert(1)' })).status === 400);
  for (const bad of ['java\tscript:alert(1)', 'java\nscript:alert(1)', ' javascript:alert(1)', '\u0001javascript:alert(1)', 'JaVa\r\nScRiPt:alert(1)', 'data:text/html,x', 'vbscript:x']) {
    check('URLの検査: ' + JSON.stringify(bad) + ' は登録できない', (await json('POST', '/api/admin/tools', { label: 'x', url: bad })).status === 400);
  }
  check('URLの検査: https と相対パスは登録できる', (await json('POST', '/api/admin/tools', { label: 'ok1', url: 'https://example.com/a?b=1' })).status === 200 && (await json('POST', '/api/admin/tools', { label: 'ok2', url: '/guide.html' })).status === 200);
  // PCで枠(便利なツール・タスク)の位置を変えただけの人は、スマホの並びを変えない(custom=false)
  await json('PUT', '/api/layout', { left: ['tools', 'news', 'schedule', 'links'], right: ['today', 'policies', 'tasks'] });
  check('配置: スマホに出ない枠(tools)の位置だけ変えた人は custom=false', (await json('GET', '/api/layout')).data.custom === false);
  await json('PUT', '/api/layout', { left: ['news', 'schedule', 'links'], right: ['policies', 'today', 'tasks', 'tools'] });
  check('配置: スマホに出る枠(policies)の位置を変えた人は custom=true', (await json('GET', '/api/layout')).data.custom === true);
  await json('PUT', '/api/layout', { left: ['news', 'schedule', 'links'], right: ['today', 'policies', 'tasks', 'tools'] });
  await json('PUT', `/api/admin/tools/${tool}`, { char: 'F', label: 'Forms', description: 'アンケート', url: 'https://forms.office.com/' });
  check('便利なツール: 説明を更新できる', ((await json('GET', '/api/content')).data.tools.find(t => t.id === tool) || {}).description === 'アンケート');
  // マイリンク(2026-12-17): 本人用のリンク。http(s)のみ・20件まで・名称必須。並びはマイリンクのIDを負の数で混ぜて保存できる
  const ml1 = await json('POST', '/api/my-links', { label: 'テスト用リンク', url: 'https://example.com/a' });
  check('マイリンク: 追加できる(頭文字は名称の1文字目)', ml1.status === 201 && ml1.data.char === 'テ' && ml1.data.id > 0, JSON.stringify(ml1.data));
  check('マイリンク: javascript: や http(s)以外・相対URL・空の名称は断る', (await json('POST', '/api/my-links', { label: 'x', url: 'javascript:alert(1)' })).status === 400 && (await json('POST', '/api/my-links', { label: 'x', url: 'java\tscript:alert(1)' })).status === 400 && (await json('POST', '/api/my-links', { label: 'x', url: 'rooms.html' })).status === 400 && (await json('POST', '/api/my-links', { label: '  ', url: 'https://example.com' })).status === 400);
  check('マイリンク: 一覧に出る・名称は30字までに切る', (await json('GET', '/api/my-links')).data.links.some(l => l.id === ml1.data.id) && (await json('POST', '/api/my-links', { label: 'あ'.repeat(40), url: 'https://example.com/long' })).data.label.length === 30);
  const mlUp = await json('PUT', '/api/my-links/' + ml1.data.id, { label: '変更後', url: 'https://example.com/b', char: '変' });
  check('マイリンク: 変更できる', mlUp.status === 200 && (await json('GET', '/api/my-links')).data.links.find(l => l.id === ml1.data.id).label === '変更後');
  check('マイリンク: 共通のリンクの並びに、マイリンク(負の数)を混ぜて保存できる', (await json('PUT', '/api/tile-order', { kind: 'links', ids: [-ml1.data.id] })).status === 200 && (await json('GET', '/api/tile-order?kind=links')).data.ids.join() === String(-ml1.data.id));
  // 実在する他人の行で確かめる(存在しないIDの404では、本人のメールで絞っていなくても通ってしまう)
  const mlDb = new DatabaseSync(path.join(sb.dir, 'data', 'portal.db'));
  const otherId = Number(mlDb.prepare("INSERT INTO user_links (email, label, url, char) VALUES ('other.person@example.com', '他人のリンク', 'https://example.com/other', '他')").run().lastInsertRowid);
  check('マイリンク: 実在する他人の行は変更・削除できず(404)、一覧にも出ない', (await json('PUT', '/api/my-links/' + otherId, { label: 'x', url: 'https://example.com' })).status === 404 && (await json('DELETE', '/api/my-links/' + otherId)).status === 404 && !(await json('GET', '/api/my-links')).data.links.some(l => l.id === otherId) && mlDb.prepare('SELECT label FROM user_links WHERE id = ?').get(otherId).label === '他人のリンク');
  mlDb.prepare('DELETE FROM user_links WHERE id = ?').run(otherId);
  check('マイリンク: 削除できる', (await json('DELETE', '/api/my-links/' + ml1.data.id)).status === 200 && !(await json('GET', '/api/my-links')).data.links.some(l => l.id === ml1.data.id));
  let mlFull = null;
  for (let i = 0; i < 25; i++) { const r = await json('POST', '/api/my-links', { label: 'L' + i, url: 'https://example.com/' + i }); if (r.status !== 201) { mlFull = r; break; } }
  check('マイリンク: 20件を超えると断る', !!mlFull && mlFull.status === 400 && (await json('GET', '/api/my-links')).data.links.length === 20, JSON.stringify(mlFull && mlFull.data));
  for (const l of (await json('GET', '/api/my-links')).data.links) await json('DELETE', '/api/my-links/' + l.id);
  const mlPar = await Promise.all(Array.from({ length: 25 }, (_, n) => json('POST', '/api/my-links', { label: 'P' + n, url: 'https://example.com/p' + n })));
  check('マイリンク: 同時に25件追加しても20件で止まる', mlPar.filter(r => r.status === 201).length === 20 && (await json('GET', '/api/my-links')).data.links.length === 20);
  check('マイリンク: 持ち主のメールは小文字で保存される', mlDb.prepare('SELECT COUNT(*) AS n FROM user_links WHERE email = ?').get(myEmail.toLowerCase()).n === 20);
  for (const l of (await json('GET', '/api/my-links')).data.links) await json('DELETE', '/api/my-links/' + l.id);
  check('便利なツール: 個人の並びを保存できる', (await json('PUT', '/api/tile-order', { kind: 'tools', ids: [tool] })).status === 200 && (await json('GET', '/api/tile-order?kind=tools')).data.ids.join() === String(tool));
  check('便利なツール: 削除できる', (await json('DELETE', `/api/admin/tools/${tool}`)).status === 200 && !(await json('GET', '/api/content')).data.tools.some(t => t.id === tool));

  const news = (await json('POST', '/api/admin/news', { title: '添付テスト', date: '2026-10-09' })).data.id;
  const sched = (await json('POST', '/api/admin/schedule', { title: '行事テスト', date: '2026-10-20' })).data.id;

  // 許可する種類(1件につき3つまでなので、種類ごとに別のお知らせへ)
  for (const ext of Object.keys(files)) {
    const id = (await json('POST', '/api/admin/news', { title: 'type-' + ext })).data.id;
    const r = await up('news', id, `ファイル.${ext}`, files[ext]);
    check(`許可: .${ext}`, r.status === 200, r.data && (r.data.error || ''));
  }

  // 3つまで
  const r1 = await up('news', news, 'a.pdf', files.pdf), r2 = await up('news', news, 'b.png', files.png), r3 = await up('news', news, 'c.docx', files.docx);
  check('1〜3件目は添付できる', [r1, r2, r3].every(r => r.status === 200));
  const r4 = await up('news', news, 'd.pdf', files.pdf);
  check('4件目は断る', r4.status === 400 && /3つまで/.test(r4.data.error), r4.data.error);

  // 拒否するもの
  const bad = [
    ['実行ファイルをpdfに改名', 'evil.pdf', Buffer.from('MZ\x90\x00 this is an exe')],
    ['HTMLをpngに改名', 'x.png', Buffer.from('<html><script>alert(1)</script></html>')],
    ['マクロ入りdocx', 'macro.docx', zipish('word/', 'vbaProject.bin')],
    ['docxの中身がxlsx', 'wrong.docx', zipish('xl/')],
    ['拡張子 .html', 'a.html', Buffer.from('<html>')],
    ['拡張子 .svg', 'a.svg', Buffer.from('<svg>')],
    ['拡張子 .exe', 'a.exe', Buffer.from('MZ')],
    ['拡張子 .docm', 'a.docm', zipish('word/')],
    ['古い形式 .doc', 'a.doc', Buffer.from('xxxx')],
    ['拡張子なし', 'noext', Buffer.from('xxxx')]
  ];
  const sink = (await json('POST', '/api/admin/news', { title: 'bad' })).data.id;
  for (const [label, name, buf] of bad) {
    const r = await up('news', sink, name, buf);
    check(`拒否: ${label}`, r.status === 400, r.data && r.data.error);
  }
  const empty = await up('news', sink, 'e.pdf', Buffer.alloc(0));
  check('拒否: 空ファイル', empty.status === 400, empty.data && empty.data.error);
  check('存在しない添付先は404', (await up('news', 99999, 'a.pdf', files.pdf)).status === 404);
  check('kindが不正は400', (await up('links', 1, 'a.pdf', files.pdf)).status === 400);

  // 10MB超
  const big = Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(10 * 1024 * 1024 + 10)]);
  const rb = await up('news', sink, 'big.pdf', big);
  check('10MB超は413(日本語メッセージ)', rb.status === 413 && /10MB/.test(rb.data.error), rb.data && rb.data.error);
  const ok10 = Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(10 * 1024 * 1024 - 100)]);
  check('10MB以内は通る', (await up('news', sink, 'ok10.pdf', ok10)).status === 200);

  // パス・名前の安全性
  const trav = await up('schedule', sched, '../../etc/passwd.pdf', files.pdf);
  check('パス区切りは除去される', trav.status === 200 && trav.data.name === 'passwd.pdf', trav.data && trav.data.name);
  const files1 = fs.readdirSync(UPLOADS);
  check('保存ファイル名はUUID(元の名前を使わない)', files1.every(n => /^[0-9a-f-]{36}$/.test(n)), String(files1.length) + '件');

  // 一覧とダウンロード
  const content = (await json('GET', '/api/content')).data;
  const item = content.news.find(n => n.id === news);
  check('/api/content に添付が付く', item.attachments.length === 3 && item.attachments[0].name === 'a.pdf', JSON.stringify(item.attachments.map(a => a.name)));
  const dl = await fetch(`${B}/api/attachments/${item.attachments[0].id}/download`);
  const got = Buffer.from(await dl.arrayBuffer());
  check('ダウンロード: 内容が一致', got.equals(files.pdf));
  check('ダウンロード: Content-Type', dl.headers.get('content-type') === 'application/pdf', dl.headers.get('content-type'));
  check('ダウンロード: 保存扱い・nosniff・no-store', /attachment/.test(dl.headers.get('content-disposition')) && dl.headers.get('x-content-type-options') === 'nosniff' && /no-store/.test(dl.headers.get('cache-control')), dl.headers.get('content-disposition'));
  const dlJa = await fetch(`${B}/api/attachments/${content.news.find(n => n.title === 'type-pdf').attachments[0].id}/download`);
  check('日本語ファイル名が保持される', decodeURIComponent((dlJa.headers.get('content-disposition').match(/filename\*=UTF-8''(.+)$/) || [])[1] || '') === 'ファイル.pdf', dlJa.headers.get('content-disposition'));
  check('存在しないIDは404', (await fetch(`${B}/api/attachments/not-exist/download`)).status === 404);

  // CSV由来の行事に添付すると手入力扱いになる
  const imp = await json('POST', '/api/admin/work-calendar/import', { csv: 'date,calendar_group,team,type,label\n2027-04-01,sunday_off,,event,入社式' });
  const csvItem = (await json('GET', '/api/content')).data.schedule.find(s => s.source === 'csv');
  await up('schedule', csvItem.id, 'k.pdf', files.pdf);
  const after = (await json('GET', '/api/content')).data.schedule.find(s => s.id === csvItem.id);
  check('CSV由来の行事に添付→手入力扱い(source="")', after.source === '' && after.attachments.length === 1, 'source=' + JSON.stringify(after.source));
  await json('POST', '/api/admin/work-calendar/import', { csv: 'date,calendar_group,team,type,label\n2027-04-01,sunday_off,,holiday,x' });
  const survive = (await json('GET', '/api/content')).data.schedule.find(s => s.id === csvItem.id);
  check('再取込でも添付つきの行事は消えない', !!survive && survive.attachments.length === 1);

  // システム案内(案B): 記事のCRUD・添付の中の文字の検索(PDF・Office)・削除の連動
  const gpdf = fs.readFileSync(path.join(__dirname, 'fixtures', 'manual-ja.pdf'));
  const mkGuide = async o => (await json('POST', '/api/admin/guide', o)).data.id;
  const g1 = await mkGuide({ cat: 'network', kind: '手順', title: '社外から社内システムを使うには', body: '手順の概要です', popular: '1' });
  const g2 = await mkGuide({ cat: 'm365', kind: 'FAQ', title: 'パスワードを変更する', body: '変更の手順は添付を見てください' });
  const g3 = await mkGuide({ cat: 'bogus', kind: 'bogus', title: '分野と種類が不正' });
  const gl = (await json('GET', '/api/guide')).data;
  check('システム案内: 記事を登録でき、分野・種類の定義(categories/kinds)が返る', gl.articles.length === 3 && gl.categories.length === 5 && gl.kinds.includes('FAQ'));
  const a3 = gl.articles.find(a => a.id === g3);
  check('システム案内: 許可外の分野は空・種類は「手順」に正規化', a3.cat === '' && a3.kind === '手順', JSON.stringify([a3.cat, a3.kind]));
  check('システム案内: 更新日が空なら当日(YYYY-MM-DD)', /^\d{4}-\d{2}-\d{2}$/.test(a3.updated));
  check('システム案内: タイトルが無いと登録できない', (await json('POST', '/api/admin/guide', { cat: 'pc', body: 'x' })).status === 400);
  const longBody = 'あ'.repeat(15000);
  const g4 = await mkGuide({ cat: 'pc', title: '長い本文', body: longBody });
  check('システム案内: 本文は20000字まで(お知らせの2000字制限は受けない)', (await json('GET', '/api/guide')).data.articles.find(a => a.id === g4).body.length === 15000);
  await json('PUT', '/api/admin/guide/' + g1, { cat: 'network', kind: '手順', title: '社外から社内システムを使うには(更新)', body: '本文' });
  check('システム案内: popularを送らない更新では「よくある」表示が外れない', (await json('GET', '/api/guide')).data.articles.find(a => a.id === g1).popular === '1');

  const upG = (id, name, buf) => up('guide', id, name, buf);
  const rp = await upG(g1, 'VPN接続マニュアル.pdf', gpdf);
  check('システム案内: PDFを添付できる', rp.status === 200, JSON.stringify(rp.data));
  const rd = await upG(g2, 'password.docx', officeDummy('docx', '<w:document><w:p><w:r><w:t>パスワード変更の画面手順 ＭＦＡ</w:t></w:r></w:p></w:document>'));
  const rx = await upG(g2, 'list.xlsx', officeDummy('xlsx', '<sst><si><t>機器購入の申請番号</t></si></sst>'));
  check('システム案内: Word・Excelも添付できる', rd.status === 200 && rx.status === 200);
  const searchG = async q => (await json('GET', '/api/guide?q=' + encodeURIComponent(q))).data.articles;
  const rs1 = await searchG('多要素認証');
  check('添付PDFの中の文字で検索できる(記事の本文・タイトルに無い語)', rs1.length === 1 && rs1[0].id === g1 && rs1[0].hits.length === 1 && rs1[0].hits[0].name === 'VPN接続マニュアル.pdf' && rs1[0].hits[0].snippet.includes('多要素認証'), JSON.stringify(rs1.map(a => [a.id, a.hits])));
  check('PDFの康熙部首(⼿順)が正規化され、「手順」で添付からも見つかる', (await searchG('手順1')).some(a => a.id === g1 && a.hits.length === 1));
  check('Word添付の中の文字で検索できる(全角ＭＦＡ→半角・大文字小文字を区別しない)', (await searchG('mfa')).some(a => a.id === g2 && a.hits.some(h => h.name === 'password.docx')));
  check('Excel添付の中の文字で検索できる', (await searchG('申請番号')).some(a => a.id === g2 && a.hits.some(h => h.name === 'list.xlsx')));
  check('複数の語はすべて含むものだけ(AND。タイトル+添付をまたいでもよい)', (await searchG('社外 多要素認証')).some(a => a.id === g1) && (await searchG('社外 申請番号')).length === 0);
  check('記事のタイトル・本文でも検索できる(添付ヒットなし)', (await searchG('概要')).length === 0 && (await searchG('更新')).some(a => a.id === g1) && (await searchG('更新')).find(a => a.id === g1).inBody === true);
  check('該当なしは空', (await searchG('存在しない言葉xyz')).length === 0);
  check('検索語なしの一覧では、添付の本文(text)を返さない', !JSON.stringify((await json('GET', '/api/guide')).data).includes('多要素認証'));
  const brokenPdf = await upG(g1, 'broken.pdf', Buffer.from('%PDF-1.4 壊れたPDF'));
  check('壊れたPDFでも、添付そのものは成功する(文字は取り出せない)', brokenPdf.status === 200);
  const third = await upG(g1, 'third.pdf', gpdf);
  const ng = await upG(g1, 'x.pdf', gpdf);
  check('システム案内の添付も、1件3つまで(4つ目は断る)', third.status === 200 && ng.status === 400);
  // 添付の削除で、検索用の文字も消える
  const delId = (await json('GET', '/api/guide')).data.articles.find(a => a.id === g1).attachments.find(a => a.name === 'VPN接続マニュアル.pdf').id;
  await json('DELETE', '/api/attachments/' + delId);
  check('添付を削除すると、その添付の文字は検索されなくなる(残りの添付は検索される)', (await searchG('多要素認証')).every(a => a.hits.every(h => h.name !== 'VPN接続マニュアル.pdf')) && (await searchG('多要素認証')).some(a => a.hits.some(h => h.name === 'third.pdf')));
  // 記事の削除で、添付とその文字も消える
  const before2 = fs.readdirSync(UPLOADS).length;
  const delG2 = await json('DELETE', '/api/admin/guide/' + g2);
  check('記事を削除すると、添付ファイルも消える(検索にも出ない)', delG2.status === 200 && fs.readdirSync(UPLOADS).length === before2 - 2 && (await searchG('申請番号')).length === 0);

  // 組織図の役職(orgchart_titles)
  const putT = o => json('PUT', '/api/admin/orgchart-titles', o);
  const getT = async () => (await json('GET', '/api/orgchart-titles')).data;
  check('組織図の役職: 登録でき、メールは小文字・前後空白除去で保存される', (await putT({ email: '  K-Test@Yoshimuraichi.com ', dept: '', title: '課長', sort: 2 })).status === 200 && (await getT()).some(r => r.email === 'k-test@yoshimuraichi.com' && r.title === '課長' && r.sort === 2));
  await putT({ email: 'K-TEST@yoshimuraichi.com', dept: '', title: '係長' });
  check('組織図の役職: 大文字小文字違いのメールでも行が増えない(上書き)', (await getT()).filter(r => r.email === 'k-test@yoshimuraichi.com' && r.dept === '').length === 1 && (await getT()).find(r => r.email === 'k-test@yoshimuraichi.com').title === '係長');
  await putT({ email: 'k-test@yoshimuraichi.com', dept: '不動産部', title: '次長(兼任)' });
  check('組織図の役職: 部門を指定した行(兼任)は、既定の行とは別に持てる', (await getT()).filter(r => r.email === 'k-test@yoshimuraichi.com').length === 2);
  await putT({ email: 'name:荒井　正義', dept: '', title: '主任' });
  check('組織図の役職: メールの無い人は「name:氏名」のキー(空白は全角・半角とも除去)', (await getT()).some(r => r.email === 'name:荒井正義' && r.title === '主任'));
  await putT({ email: 'm@y.com', dept: '㈱ゆめすみか', title: '次長(兼任)' });
  check('組織図の役職: 部門名「㈱ゆめすみか」が正規化で変わらず、そのまま保存・取得できる(NFKCで「(株)」にしない)', (await getT()).some(r => r.email === 'm@y.com' && r.dept === '㈱ゆめすみか'));
  check('組織図の役職: 役職が31字以上・制御文字・メールなしは拒否', (await putT({ email: 'a@x.com', dept: '', title: 'あ'.repeat(31) })).status === 400 && (await putT({ email: 'a@x.com', dept: '', title: 'a' + String.fromCharCode(10) + 'b' })).status === 400 && (await putT({ email: '', dept: '', title: '課長' })).status === 400);
  await putT({ email: 'k-test@yoshimuraichi.com', dept: '', title: '' });
  await putT({ email: 's-sort@yoshimuraichi.com', dept: '', title: '', sort: 5 });
  check('組織図の役職: 役職が空でも、表示順(1以上)があれば行が残る(役職なしの人の並び順だけを指定できる)', (await getT()).some(r => r.email === 's-sort@yoshimuraichi.com' && r.title === '' && r.sort === 5));
  await putT({ email: 's-sort@yoshimuraichi.com', dept: '', title: '', sort: 0 });
  check('組織図の役職: 役職も表示順(0)も空にすると、行が削除される', !(await getT()).some(r => r.email === 's-sort@yoshimuraichi.com'));
  check('組織図の役職: 役職を空にすると行が削除される', !(await getT()).some(r => r.email === 'k-test@yoshimuraichi.com' && r.dept === '') && (await getT()).some(r => r.email === 'k-test@yoshimuraichi.com' && r.dept === '不動産部'));
  check('組織図の役職: 返す項目は email・dept・title・sort だけ', Object.keys((await getT())[0]).sort().join() === 'dept,email,sort,title');

  // 組織図の補足(orgchart_extras。2026-10-26): 人数だけの行・手動の人。一覧ごと置き換える
  const putX = items => json('PUT', '/api/admin/orgchart-extras', { items });
  const getX = async () => (await json('GET', '/api/orgchart-extras')).data;
  const okX = await putX([{ dept: 'フレミング大工', kind: 'person', title: 'リーダー', name: '岸上　大介', sort: 1 }, { dept: 'フレミング大工', kind: 'count', title: 'フィリピン', count: 3, sort: 3 }, { dept: '外壁・2×4事業課(㈱来夢エンジニア)', kind: 'count', title: 'フィリピン', count: 5 }]);
  const gx = await getX();
  check('組織図の補足: 登録でき、取得できる(人数だけの行・手動の人。部門名の㈱はそのまま)', okX.status === 200 && gx.length === 3 && gx.some(r => r.dept === '外壁・2×4事業課(㈱来夢エンジニア)' && r.kind === 'count' && r.count === 5) && gx.some(r => r.kind === 'person' && r.name === '岸上 大介' && r.count === 0), JSON.stringify(gx));
  check('組織図の補足: 返す項目は id・dept・kind・title・name・count・sort だけ', Object.keys(gx[0]).sort().join() === 'count,dept,id,kind,name,sort,title');
  await putX([{ dept: '設計企画部', kind: 'count', title: 'フィリピンCADセンター', count: 3 }]);
  check('組織図の補足: 保存は一覧ごとの置き換え(前の行は残らない)', (await getX()).length === 1 && (await getX())[0].dept === '設計企画部');
  check('組織図の補足: 不正な入力は拒否(人数の範囲・氏名なし・行の名前なし・種類・長さ・制御文字・201行)', (await putX([{ dept: '設計企画部', kind: 'count', title: 'x', count: 10000 }])).status === 400 && (await putX([{ dept: '設計企画部', kind: 'count', title: 'x', count: -1 }])).status === 400 && (await putX([{ dept: '設計企画部', kind: 'person', title: 'リーダー', name: '' }])).status === 400 && (await putX([{ dept: '設計企画部', kind: 'count', title: '', count: 1 }])).status === 400 && (await putX([{ dept: '設計企画部', kind: 'other', title: 'x' }])).status === 400 && (await putX([{ dept: '設計企画部', kind: 'count', title: 'あ'.repeat(31), count: 1 }])).status === 400 && (await putX([{ dept: '', kind: 'count', title: 'x', count: 1 }])).status === 400 && (await putX([{ dept: '設計企画部', kind: 'count', title: 'x\u0001', count: 1 }])).status === 400 && (await putX(Array.from({ length: 201 }, () => ({ dept: '設計企画部', kind: 'count', title: 'x', count: 1 })))).status === 400);
  check('組織図の補足: 不正な入力で拒否されたとき、前の内容は残る(途中までの置き換えをしない)', (await getX()).length === 1 && (await getX())[0].title === 'フィリピンCADセンター');
  await putX([]);
  check('組織図の補足: 空の一覧で全て削除できる', (await getX()).length === 0);

  // 打ち合わせの区分(meeting_kinds。2026-10-30): 予定の画面のプルダウンの選択肢。一覧ごと置き換える。初めて作るときだけ「初回」が入る
  const putK = items => json('PUT', '/api/admin/meeting-kinds', { items });
  const getK = async () => (await json('GET', '/api/meeting-kinds')).data;
  const k0 = await getK();
  check('打ち合わせの区分: 初めて作ったときは「初回」だけが入っている。返す項目は id・label・sort だけ', k0.length === 1 && k0[0].label === '初回' && Object.keys(k0[0]).sort().join() === 'id,label,sort', JSON.stringify(k0));
  const okK = await putK([{ label: '再提案', sort: 2 }, { label: '初回', sort: 1 }, { label: '　契約　', sort: 3 }]);
  const k1 = await getK();
  check('打ち合わせの区分: 登録でき、表示順(小さい順)で返る。前後の空白は除く', okK.status === 200 && k1.map(r => r.label).join() === '初回,再提案,契約', JSON.stringify(k1));
  const circled = ['①初回', '②再提案', '③⑨契約', '④～⑧'];
  await putK(circled.map((label, i) => ({ label, sort: i + 1 })));
  check('打ち合わせの区分: 丸数字(①〜⑨)は、そのまま保存・表示される(「1」などに変わらない)', (await getK()).map(r => r.label).join() === circled.join(), JSON.stringify(await getK()));
  await putK([{ label: '再提案', sort: 2 }, { label: '初回', sort: 1 }, { label: '　契約　', sort: 3 }]);
  check('打ち合わせの区分: 不正な入力は拒否(空・31字・重複(大文字小文字違いも)・セミコロン・制御文字・31件)', (await putK([{ label: '' }])).status === 400 && (await putK([{ label: 'あ'.repeat(31) }])).status === 400 && (await putK([{ label: '初回' }, { label: '初回' }])).status === 400 && (await putK([{ label: 'a;b' }])).status === 400 && (await putK([{ label: 'Ab' }, { label: 'aB' }])).status === 400 && (await putK([{ label: 'a' + String.fromCharCode(1) }])).status === 400 && (await putK(Array.from({ length: 31 }, (_, i) => ({ label: 'k' + i })))).status === 400);
  check('打ち合わせの区分: 不正な入力で拒否されたとき、前の内容は残る', (await getK()).map(r => r.label).join() === '初回,再提案,契約');
  await putK([]);
  check('打ち合わせの区分: 空の一覧で全て削除できる(再起動しても「初回」は復活しない設計)', (await getK()).length === 0);
  await putK([{ label: '初回', sort: 1 }]);

  // 年間カレンダー: typeに shift_holiday を指定できる(team空・A、他の種類との重複チェックの対象外)
  const csvOk = ['date,calendar_group,team,type,label', '2027-05-01,sunday_off,,shift_holiday,創立記念日', '2027-05-02,sunday_off,A,shift_holiday,特別休', '2027-05-02,sunday_off,A,shift_work,x'].join('\n');
  const impOk = await json('POST', '/api/admin/work-calendar/import', { csv: csvOk });
  check('年間カレンダー取込: shift_holiday を受け付ける(shift_workと同じ日・班でも可)', impOk.status === 200, JSON.stringify(impOk.data));
  const wc = (await json('GET', '/api/work-calendar?group=sunday_off&from=2027-05-01&to=2027-05-31')).data;
  check('年間カレンダー取得: shift_holiday が返る', Array.isArray(wc) ? wc.some(r => r.type === 'shift_holiday' && r.label === '創立記念日') : JSON.stringify(wc).includes('shift_holiday'), JSON.stringify(wc).slice(0, 160));
  const impBad = await json('POST', '/api/admin/work-calendar/import', { csv: ['date,calendar_group,team,type,label', '2027-05-03,sunday_off,,shift_holidayX,x'].join('\n') });
  check('年間カレンダー取込: 不正なtypeは断る', impBad.status === 400);

  // 削除
  const before = fs.readdirSync(UPLOADS).length;
  const one = item.attachments[1];
  const del = await json('DELETE', `/api/attachments/${one.id}`);
  check('添付の削除: 200・ファイルも消える', del.status === 200 && fs.readdirSync(UPLOADS).length === before - 1 && !fs.existsSync(path.join(UPLOADS, one.id)));
  check('削除済みは404', (await json('DELETE', `/api/attachments/${one.id}`)).status === 404);
  const del2 = await json('DELETE', `/api/admin/news/${news}`);
  const left = (await json('GET', '/api/content')).data.news.find(n => n.id === news);
  check('お知らせ削除で添付ファイルも消える', del2.status === 200 && !left && fs.readdirSync(UPLOADS).length === before - 1 - 2, `uploads=${fs.readdirSync(UPLOADS).length}`);

  // ---- 公休希望の申請(2026-11-18。src/holiday.js。#230) ----
  const hl_H = require(path.join(__dirname, '..', 'src', 'holiday.js'));
  check('公休: 終わった月・締め切り超過・日数未登録は変更不可。締め切り当日までは変更可', hl_H.lockReasonOf(null, '2027-01', '2026-11-18') !== '' && hl_H.lockReasonOf({ days: 3, deadline: '' }, '2026-10', '2026-11-18') !== '' && hl_H.lockReasonOf({ days: 3, deadline: '2026-11-17' }, '2027-01', '2026-11-18') !== '' && hl_H.lockReasonOf({ days: 3, deadline: '2026-11-18' }, '2027-01', '2026-11-18') === '' && hl_H.lockReasonOf({ days: 3, deadline: '' }, '2027-01', '2026-11-18') === '');
  check('公休: 日付の検証(別の月・存在しない日・日数超過はエラー、重複は整える)', hl_H.normalizeDates(['2027-01-05', '2027-02-01'], '2027-01', 3).error && hl_H.normalizeDates(['2027-01-32'], '2027-01', 3).error && hl_H.normalizeDates(['2027-01-01', '2027-01-02', '2027-01-03', '2027-01-04'], '2027-01', 3).error && hl_H.normalizeDates(['2027-01-05', '2027-01-05', '2027-01-03'], '2027-01', 3).dates.join() === '2027-01-03,2027-01-05');
  const hl_csvT = hl_H.buildCsv('2027-02', [{ name: '佐藤 美咲', employee_id: '9001', dates: ['2027-02-03', '2027-02-28'] }, { name: 'A,B', employee_id: '9002', dates: [] }]).split('\r\n');
  const hl_row1 = '佐藤 美咲,9001,' + Array.from({ length: 28 }, (_, i) => (i + 1 === 3 || i + 1 === 28 ? '所' : '')).join(',');
  check('公休: CSVの並び(1行目=年月と日付、2行目=氏名・従業員ID・曜日、休みは所、それ以外は空欄)', hl_csvT[0].startsWith('2027年,2月,1,2,3') && hl_csvT[0].endsWith(',28') && hl_csvT[1].startsWith('氏名,従業員ID,月,火,水') && hl_csvT[2] === hl_row1 && hl_csvT[3].startsWith('"A,B",9002,,'), JSON.stringify(hl_csvT.slice(0, 3)).slice(0, 200));

  check('公休: 対象者の登録前は対象外(target=false)・申請は403', (await json('GET', '/api/holiday/me')).data.target === false && (await json('PUT', '/api/holiday/me', { month: '2027-01', dates: [] })).status === 403);
  check('公休: 対象者の登録は、従業員IDの重複・空、メールの空、空の一覧を断る', (await json('PUT', '/api/admin/holiday/targets', { members: [{ employee_id: '1', email: 'a@x.com' }, { employee_id: '1', email: 'b@x.com' }] })).status === 400 && (await json('PUT', '/api/admin/holiday/targets', { members: [{ employee_id: '', email: 'a@x.com' }] })).status === 400 && (await json('PUT', '/api/admin/holiday/targets', { members: [{ employee_id: '1', email: '' }] })).status === 400 && (await json('PUT', '/api/admin/holiday/targets', { members: [] })).status === 400);
  const hl_me0 = (await json('GET', '/api/me')).data.email;
  const hl_putT = await json('PUT', '/api/admin/holiday/targets', { members: [{ employee_id: '9001', email: hl_me0, name: '佐藤 美咲', dept: '不動産部' }, { employee_id: '9002', email: 'dev2@yumesumika.com', name: '開発 太郎', dept: 'ゆめすみか' }, { employee_id: '9003', email: 'T-Koi@yoshimuraichi.com', name: '小谷 例外', dept: '不動産部' }, { employee_id: '9005', email: 'Kotani@yoshimuraichi.com', name: '小谷 B側', dept: 'ゆめすみか' }] });
  check('公休: 対象者を登録(t-koiは大文字小文字を問わず対象外・kotani@はB側になったのでAには入らない)', hl_putT.status === 200 && hl_putT.data.count === 2 && hl_putT.data.excluded === 2, JSON.stringify(hl_putT.data));
  { const g = (await json('GET', '/api/admin/holiday/targets')).data; check('公休: 対象外の一覧を画面へ返す(取り込みで、対象外の人の従業員ID未登録を理由に止めないため)', g.exclude.includes('t-koi@yoshimuraichi.com') && g.aExclude.includes('kotani@yoshimuraichi.com') && !g.exclude.includes('kotani@yoshimuraichi.com'), JSON.stringify(g.exclude) + JSON.stringify(g.aExclude)); }
  check('公休: 休み日数の登録は2027-01以降・日数は月の日数まで・締め切りは日付', (await json('PUT', '/api/admin/holiday/quota', { month: '2026-12', days: 3 })).status === 400 && (await json('PUT', '/api/admin/holiday/quota', { month: '2027-01', days: 32 })).status === 400 && (await json('PUT', '/api/admin/holiday/quota', { month: '2027-01', days: 3, deadline: '2026-13-01' })).status === 400 && (await json('PUT', '/api/admin/holiday/quota', { month: 'abc', days: 3 })).status === 400 && (await json('PUT', '/api/admin/holiday/quota', { month: '2027-01', days: 'x' })).status === 400 && (await json('PUT', '/api/admin/holiday/quota', { month: '2027-01', days: null })).status === 400 && (await json('PUT', '/api/admin/holiday/quota', { month: '2027-01', days: '' })).status === 400 && (await json('PUT', '/api/admin/holiday/quota', { month: '2027-01', days: true })).status === 400 && (await json('PUT', '/api/admin/holiday/quota', { month: '2027-04', days: '5' })).status === 200 && (await json('GET', '/api/admin/holiday/quota')).data.rows.some(r => r.month === '2027-04' && r.days === 5));
  check('公休: 休み日数の登録。日数が未登録の月は変更不可(409)', (await json('PUT', '/api/admin/holiday/quota', { month: '2027-01', days: 3, deadline: '' })).status === 200 && (await json('PUT', '/api/holiday/me', { month: '2027-02', dates: [] })).status === 409);
  // 見られる月=今月の前後2か月(2026-12-22)。2027年1月より前は含めない。前の月は閲覧のみ・範囲外の月は400
  check('公休: 見られる月は今月の前後2か月(本人の画面は2027-04より前は含めない)', hl_H.viewMonthsOf('2027-03-10').join() === '2027-04,2027-05' && hl_H.viewMonthsOf('2026-12-22').join() === '' && hl_H.viewMonthsOf('2027-04-05').join() === '2027-04,2027-05,2027-06' && hl_H.viewMonthsOf('2027-07-05').join() === '2027-05,2027-06,2027-07,2027-08,2027-09' && hl_H.MEMBER_START_MONTH === '2027-04');
  check('公休: 前の月は変更不可(閲覧のみ)・休み日数が未登録でも前の月は「終わった月」と案内', /閲覧のみ/.test(hl_H.lockReasonOf(null, '2027-02', '2027-03-10')) && /閲覧のみ/.test(hl_H.lockReasonOf({ days: 3, deadline: '' }, '2027-02', '2027-03-10')) && hl_H.lockReasonOf({ days: 3, deadline: '' }, '2027-05', '2027-03-10') === '');
  const hl_win = (await json('GET', '/api/holiday/me')).data;
  check('公休: 本人の月の一覧は前後2か月で、休み日数が未登録の月も出る(days=null)。範囲外の月は400', Array.isArray(hl_win.months) && hl_win.months.length >= 1 && hl_win.months.every(m => /^\d{4}-\d{2}$/.test(m.month)) && (await json('GET', '/api/holiday/me?month=2030-01')).status === 400);
  const hl_m1 = (await json('GET', '/api/holiday/me?month=2027-01')).data;
  check('公休: 本人の画面データ(対象・日数3・変更可・申請なし・月の一覧)', hl_m1.target === true && hl_m1.days === 3 && hl_m1.locked === false && hl_m1.dates.length === 0 && hl_m1.months.some(x => x.month === '2027-01'), JSON.stringify(hl_m1));
  check('公休: 日数を超える・別の月の日付・配列でない指定は400', (await json('PUT', '/api/holiday/me', { month: '2027-01', dates: ['2027-01-04', '2027-01-05', '2027-01-06', '2027-01-07'] })).status === 400 && (await json('PUT', '/api/holiday/me', { month: '2027-01', dates: ['2027-02-01'] })).status === 400 && (await json('PUT', '/api/holiday/me', { month: '2027-01', dates: 'x' })).status === 400);
  check('公休: 申請を保存・再取得できる。保存し直すと置き換わる', (await json('PUT', '/api/holiday/me', { month: '2027-01', dates: ['2027-01-07', '2027-01-05', '2027-01-06'] })).status === 200 && (await json('GET', '/api/holiday/me?month=2027-01')).data.dates.join() === '2027-01-05,2027-01-06,2027-01-07' && (await json('PUT', '/api/holiday/me', { month: '2027-01', dates: ['2027-01-20'] })).status === 200 && (await json('GET', '/api/holiday/me?month=2027-01')).data.dates.join() === '2027-01-20');
  const hl_ov = (await json('GET', '/api/admin/holiday/overview?month=2027-01')).data;
  check('公休: 管理者の一覧(対象2人・本人の申請・日数)', hl_ov.members.length === 2 && hl_ov.days === 3 && hl_ov.members.find(p => p.employee_id === '9001').dates.join() === '2027-01-20' && hl_ov.members.find(p => p.employee_id === '9002').dates.length === 0, JSON.stringify(hl_ov).slice(0, 200));
  const hl_ex = (await json('GET', '/api/admin/holiday/export?month=2027-01')).data;
  check('公休: CSV出力(ファイル名・従業員ID・所)', hl_ex.filename === 'シフト申請_2027-01.csv' && hl_ex.csv.includes('9001,') && hl_ex.csv.split('\r\n')[0].startsWith('2027年,1月,1,2') && (hl_ex.csv.match(/所/g) || []).length === 1, hl_ex.csv.slice(0, 120));
  const hl_sj = Buffer.from(hl_ex.csvSjis, 'base64');
  check('公休: CSVはShift_JIS(BOMなし・復号すると元のCSVと一致)', hl_sj[0] === 0x32 && hl_sj[0] !== 0xef && new TextDecoder('shift_jis').decode(hl_sj) === hl_ex.csv && Array.isArray(hl_ex.unmappable), hl_sj.slice(0, 8).toString('hex'));
  const hl_enc = hl_H.encodeSjis('髙﨑 太郎😀');
  check('公休: Shift_JIS変換(髙・﨑は変換でき、絵文字は?+報告)', hl_enc.bytes.includes(0xfb) && hl_enc.unmappable.join('') === '😀', JSON.stringify(hl_enc.unmappable));

  // ---- Bグループ(日曜日(班の出勤番を除く)+管理者が選んだ日が「所」) ----
  const hb_u = (await json('PUT', '/api/admin/holiday/b-members', { members: [
    { employee_id: '9101', email: 'hb1@yoshimuraichi.com', name: '吉村 太郎', company: 'yoshimura' },
    { employee_id: '9102', email: 'hb2@yoshimuraichi.com', name: '来夢 花子', company: 'laim' },
    { employee_id: '9103', email: hl_me0, name: 'A重複', company: 'yoshimura' },
    { employee_id: '9104', email: 't-koi@yoshimuraichi.com', name: '小谷', company: 'yoshimura' }] }));
  check('公休B: 名簿の取り込み(Aと重なる人・t-koiは外す)', hb_u.status === 200 && hb_u.data.count === 2 && hb_u.data.overlap === 1 && hb_u.data.excluded === 1, JSON.stringify(hb_u.data));
  { // both=true の人(テスト用)は、Aと重なってもBに入れる。吉村一建設用CSVでは1行にまとめる
    const base = [{ employee_id: '9101', email: 'hb1@yoshimuraichi.com', name: '吉村 太郎', company: 'yoshimura' }, { employee_id: '9102', email: 'hb2@yoshimuraichi.com', name: '来夢 花子', company: 'laim' }];
    const rb = await json('PUT', '/api/admin/holiday/b-members', { members: [...base, { employee_id: '9001', email: hl_me0, name: '佐藤 美咲', company: 'yoshimura', both: true }] });
    check('公休B: both の人はAと重なってもBに入る(overlapに数えない)', rb.status === 200 && rb.data.count === 3 && rb.data.overlap === 0, JSON.stringify(rb.data));
    const ex = (await json('GET', '/api/admin/holiday/export?month=2027-01&kind=yoshimura')).data;
    check('公休B: AとBの両方の人は、吉村一建設用CSVで1行(同じ従業員IDを2行にしない)', (ex.csv.match(/,9001,/g) || []).length === 1, ex.csv);
    await json('PUT', '/api/admin/holiday/b-members', { members: base });
  }
  check('公休B: 不正な company は400', (await json('PUT', '/api/admin/holiday/b-members', { members: [{ employee_id: '1', email: 'x@yoshimuraichi.com', name: 'x', company: 'zzz' }] })).status === 400);
  await json('PUT', '/api/admin/shift-teams', { email: 'hb1@yoshimuraichi.com', calendar_group: 'sunday_off', team: 'A' });
  await json('POST', '/api/admin/work-calendar/import', { csv: 'date,calendar_group,team,type,label\n2027-01-10,sunday_off,A,shift_work,出勤番\n2027-01-24,sunday_off,B,shift_work,出勤番' });
  check('公休B: 「所」の日(祝日等)の保存・不正な日付は400', (await json('PUT', '/api/admin/holiday/b-days', { month: '2027-01', dates: ['2027-01-01', '2027-01-11'] })).status === 200
    && (await json('PUT', '/api/admin/holiday/b-days', { month: '2027-01', dates: ['2027-02-01'] })).status === 400
    && (await json('PUT', '/api/admin/holiday/b-days', { month: '2026-12', dates: [] })).status === 400);
  const hb_y = (await json('GET', '/api/admin/holiday/export?month=2027-01&kind=yoshimura')).data;
  const hb_row = (csv, name) => (csv.split('\r\n').find(l => l.startsWith(name + ',')) || '').split(',').slice(2).map((c, i) => (c ? i + 1 : 0)).filter(Boolean).join();
  check('公休B: 吉村一建設用=Aの不動産部+B(班Aは10日が出勤番で空欄・日曜3,17,24,31と祝日1,11が所)', hb_y.filename === 'シフト申請_2027-01_吉村一建設.csv' && hb_row(hb_y.csv, '吉村 太郎') === '1,3,11,17,24,31' && hb_y.csv.includes('佐藤 美咲,9001,') && !hb_y.csv.includes('来夢 花子') && !hb_y.csv.includes('開発 太郎'), hb_y.csv);
  const hb_l = (await json('GET', '/api/admin/holiday/export?month=2027-01&kind=laim')).data;
  check('公休B: 来夢エンジニア用=班未設定は日曜すべて+祝日', hb_row(hb_l.csv, '来夢 花子') === '1,3,10,11,17,24,31' && !hb_l.csv.includes('吉村 太郎'), hb_l.csv);
  const hb_m = (await json('GET', '/api/admin/holiday/export?month=2027-01&kind=yumesumika')).data;
  check('公休B: ゆめすみか用=ゆめすみかのAだけ・不正なkindは400', hb_m.csv.includes('開発 太郎,9002,') && !hb_m.csv.includes('吉村 太郎') && (await json('GET', '/api/admin/holiday/export?month=2027-01&kind=zzz')).status === 400);
  const hb_o = (await json('GET', '/api/admin/holiday/b?month=2027-01')).data;
  check('公休B: 一覧に各班の出勤番の日(teamDays)が入る', JSON.stringify(hb_o.teamDays) === JSON.stringify([{ date: '2027-01-10', type: 'shift_work', team: 'A' }, { date: '2027-01-24', type: 'shift_work', team: 'B' }]), JSON.stringify(hb_o.teamDays));
  check('公休B: 一覧(日・人数・班未設定)', hb_o.days.join() === '2027-01-01,2027-01-11' && hb_o.members.length === 2 && hb_o.noTeam === 1, JSON.stringify(hb_o));
  // 班の振替休日(年間カレンダーの shift_holiday)は、その班の人だけ「所」。祝日など・お盆・年末年始(holiday・holiday_1)は管理画面に渡す(2026-12-22・ユーザー指示)
  // 出勤番の土曜日は、その班だけが出勤し、ほかの班は「所」(2026-12-22・ユーザー指示)。2027-01 の土曜日=2,9,16,23,30
  await json('POST', '/api/admin/work-calendar/import', { csv: 'date,calendar_group,team,type,label\n2027-01-01,sunday_off,,holiday,元日\n2027-01-02,sunday_off,,holiday_1,年始休み\n2027-01-09,sunday_off,A,shift_work,Ａ班出勤\n2027-01-10,sunday_off,A,shift_work,出勤番\n2027-01-13,sunday_off,A,shift_holiday,振替休日\n2027-01-16,sunday_off,B,shift_work,Ｂ班出勤\n2027-01-20,sunday_off,B,shift_holiday,振替休日\n2027-01-24,sunday_off,B,shift_work,出勤番\n2027-01-27,wednesday_off,A,shift_holiday,振替休日\n2027-01-30,wednesday_off,C,shift_work,水曜側の出勤' });
  const hb_y2 = (await json('GET', '/api/admin/holiday/export?month=2027-01&kind=yoshimura')).data;
  check('公休B: 班Aの人=班Aの振替休日(13日)と、班Bが出勤番の土曜(16日)も「所」。自分の班の出勤番の土曜(9日)・班Bの振替休日(20日)・出勤番の無い土曜(23日)・水曜定休側(27日・30日)は入らない', hb_row(hb_y2.csv, '吉村 太郎') === '1,3,11,13,16,17,24,31', hb_y2.csv);
  const hb_l2 = (await json('GET', '/api/admin/holiday/export?month=2027-01&kind=laim')).data;
  check('公休B: 班未設定の人=振替休日は入らず、日曜すべて+出勤番の土曜すべて(9日・16日)+祝日', hb_row(hb_l2.csv, '来夢 花子') === '1,3,9,10,11,16,17,24,31', hb_l2.csv);
  check('公休B: bDatesOf(純粋な関数)=出勤番の土曜は自分の班の日だけ除く', JSON.stringify(hl_H.bDatesOf('2027-04', new Set(['2027-04-03']), [], new Set(['2027-04-02']), new Set(['2027-04-03', '2027-04-17']))) === JSON.stringify(['2027-04-02', '2027-04-04', '2027-04-11', '2027-04-17', '2027-04-18', '2027-04-25']));
  const hb_o2 = (await json('GET', '/api/admin/holiday/b?month=2027-01')).data;
  check('公休B: 一覧に年間カレンダーの祝日など・お盆・年末年始(日曜定休側)を名前つきで返す', JSON.stringify(hb_o2.calendarDays) === JSON.stringify([{ date: '2027-01-01', type: 'holiday', label: '元日' }, { date: '2027-01-02', type: 'holiday_1', label: '年始休み' }]) && hb_o2.days.join() === '2027-01-01,2027-01-11', JSON.stringify(hb_o2.calendarDays));
  await json('POST', '/api/admin/work-calendar/import', { csv: 'date,calendar_group,team,type,label\n2027-02-11,sunday_off,,holiday,建国記念の日\n2027-02-12,sunday_off,A,holiday,A班だけの休み' });
  check('公休B: 班つきの休みの行は calendarDays に入れない(全員分の事前選択にしない)', JSON.stringify((await json('GET', '/api/admin/holiday/b?month=2027-02')).data.calendarDays.map(c => c.date)) === JSON.stringify(['2027-02-11']));
  check('公休B: 年間カレンダーの休みが無い月は calendarDays が空', ((await json('GET', '/api/admin/holiday/b?month=2027-03')).data.calendarDays || null).length === 0);
  { // 年間カレンダーに2028年が入ると、管理画面が月を広げられるよう、最後の月を返す。2028年の休み日数も登録できる
    await json('POST', '/api/admin/work-calendar/import', { csv: 'date,calendar_group,team,type,label\n2028-03-01,sunday_off,,event,テスト行事' });
    const q = await json('GET', '/api/admin/holiday/quota');
    check('公休: 年間カレンダーの最後の月を返す(2028年のカレンダーを取り込むと管理画面の月が広がる)', q.data && q.data.calendarLastMonth === '2028-03');
    check('公休: 2028年の休み日数も登録できる', (await json('PUT', '/api/admin/holiday/quota', { month: '2028-01', days: 4, deadline: '' })).status === 200);
  }
  await json('PUT', '/api/admin/holiday/quota', { month: '2027-01', days: 3, deadline: '2026-01-01' });
  check('公休: 締め切りを過ぎると本人は変更できない(409)・画面データも変更不可。管理者の一覧は見られる', (await json('PUT', '/api/holiday/me', { month: '2027-01', dates: ['2027-01-21'] })).status === 409 && (await json('GET', '/api/holiday/me?month=2027-01')).data.locked === true && (await json('GET', '/api/admin/holiday/overview?month=2027-01')).status === 200);
  await json('PUT', '/api/admin/holiday/quota', { month: '2027-01', days: 3, deadline: '' });
  await json('PUT', '/api/admin/holiday/targets', { members: [{ employee_id: '9002', email: 'dev2@yumesumika.com', name: '開発 太郎', dept: 'ゆめすみか' }] });
  check('公休: 対象から外れた人は対象外(target=false・申請403・一覧に出ない)', (await json('GET', '/api/holiday/me')).data.target === false && (await json('PUT', '/api/holiday/me', { month: '2027-01', dates: ['2027-01-21'] })).status === 403 && (await json('GET', '/api/admin/holiday/overview?month=2027-01')).data.members.length === 1);
  check('公休: 画面(holiday-request.html・holiday-admin.html・js)が配信される', (await fetch(B + '/holiday-request.html')).status === 200 && (await fetch(B + '/holiday-admin.html')).status === 200 && (await fetch(B + '/js/holidayRequest.js')).status === 200 && (await fetch(B + '/js/holidayAdmin.js')).status === 200);

  } finally { await sb.stop(); }

  // jinjerキーがある環境(ダミー。宛先は到達しない)では出勤状況が有効になる
  const sb2 = await startSandbox({ JINJER_API_KEY: 'dummy', JINJER_SECRET_KEY: 'dummy' });
  try {
    B = sb2.base;
    const cfg2 = (await json('GET', '/api/config')).data;
    check('jinjerキーあり: 出勤状況が有効(features)', cfg2.features.attendance === true && cfg2.features.dayOffs === false, JSON.stringify(cfg2.features));
    const att = await json('GET', '/api/attendance');
    check('jinjerキーあり: /api/attendance が使える', att.status === 200 && att.data.configured === true && Array.isArray(att.data.items), JSON.stringify(att.data).slice(0, 120));
    check('jinjerキーあり: 手動取り込みAPI(POST /api/attendance/sync)は無い(jinjerを呼ぶのはサーバーの自動取り込みだけ)', (await json('POST', '/api/attendance/sync')).status === 404);
    check('jinjerキーあり: attendance.html が配信される', (await fetch(B + '/attendance.html')).status === 200);
    check('jinjerキーあり: 月間の休み表(shift-table.html・js)が配信される。来月・形式不正は400(jinjerを呼ばない)', (await fetch(B + '/shift-table.html')).status === 200 && (await fetch(B + '/js/shiftTable.js')).status === 200 && (await json('GET', '/api/shift-table?month=2999-01')).status === 400 && (await json('GET', '/api/shift-table?month=abc')).status === 400);
  } finally { await sb2.stop(); }

  // お知らせ編集担当(Portal.NewsEditor。2026-12-14): お知らせの追加・変更・削除と、お知らせへの添付だけができる。ほかは管理者(Portal.Admin)のみ
  const sbN = await startSandbox({ DEV_ROLES: 'Portal.Admin' });
  try {
    B = sbN.base;
    // 管理者として、お知らせ以外(全社スケジュール・システム案内)の項目と添付を先に用意し、同じDBのままお知らせ編集担当で起動し直す
    const sSch = await json('POST', '/api/admin/schedule', { title: 'N-用意した行事', date: '2026-12-20' });
    const sGuide = await json('POST', '/api/admin/guide', { title: 'N-用意した記事', cat: 'pc', kind: '手順', body: 'x' });
    const aSch = await up('schedule', sSch.data.id, '行事.pdf', files.pdf);
    const aGuide = await up('guide', sGuide.data.id, '記事.pdf', files.pdf);
    check('(準備)管理者が全社スケジュール・システム案内に添付できた', sSch.status === 200 && sGuide.status === 200 && aSch.status === 200 && aGuide.status === 200);
    check('管理者: 存在しない種類(constructor など)は500ではなく404', (await json('POST', '/api/admin/constructor', { title: 'x' })).status === 404 && (await json('GET', '/api/admin/constructor')).status === 404);
    await sbN.restart({ DEV_ROLES: 'Portal.NewsEditor' });
    B = sbN.base;
    check('お知らせ編集担当: 全社スケジュール・システム案内の実在の添付は削除できない(403)・添付は残る', (await json('DELETE', `/api/attachments/${aSch.data.id}`)).status === 403 && (await json('DELETE', `/api/attachments/${aGuide.data.id}`)).status === 403 && (await fetch(`${B}/api/attachments/${aSch.data.id}/download`)).status === 200 && (await fetch(`${B}/api/attachments/${aGuide.data.id}/download`)).status === 200);
    check('お知らせ編集担当: システム案内への添付は403', (await up('guide', sGuide.data.id, '追加.pdf', files.pdf)).status === 403);
    check('お知らせ編集担当: /api/me の roles', JSON.stringify((await json('GET', '/api/me')).data.roles) === '["Portal.NewsEditor"]');
    const nw = await json('POST', '/api/admin/news', { tag: 'お知らせ', title: 'N-編集担当が追加', date: '2026-12-14', pinned: '1' });
    check('お知らせ編集担当: お知らせを追加できる(固定表示も可)', nw.status === 200 && Number.isInteger(nw.data.id));
    check('お知らせ編集担当: お知らせを変更できる(重要・固定の設定)', (await json('PUT', `/api/admin/news/${nw.data.id}`, { tag: '重要', title: 'N-編集担当が変更', date: '2026-12-14', pinned: '1' })).status === 200);
    const nup = await up('news', nw.data.id, '案内.pdf', files.pdf);
    check('お知らせ編集担当: お知らせに添付できる・添付を削除できる', nup.status === 200 && (await json('DELETE', `/api/attachments/${nup.data.id}`)).status === 200);
    check('お知らせ編集担当: 全社スケジュール・リンク・規程・ツール・システム案内の追加は403', (await Promise.all(['schedule', 'links', 'policies', 'tools', 'guide'].map(k => json('POST', `/api/admin/${k}`, { title: 'x', label: 'x', char: 'x', url: '', date: '2026-12-14' })))).every(r => r.status === 403));
    check('お知らせ編集担当: 全社スケジュールの変更・削除は403', (await json('PUT', '/api/admin/schedule/1', { title: 'x', date: '2026-12-14' })).status === 403 && (await json('DELETE', '/api/admin/schedule/1')).status === 403);
    check('お知らせ編集担当: 全社スケジュールへの添付は403', (await up('schedule', 1, '案内.pdf', files.pdf)).status === 403);
    check('お知らせ編集担当: 当番表・カレンダー取込・組織図の役職・打ち合わせの区分は403', (await Promise.all([
      json('PUT', '/api/admin/shift-teams', { email: 'a@yoshimuraichi.com', unassign: true }),
      json('POST', '/api/admin/work-calendar/import', { csv: 'date,calendar_group,team,type,label\n' }),
      json('PUT', '/api/admin/orgchart-titles', { items: [] }),
      json('PUT', '/api/admin/meeting-kinds', { items: [] })
    ])).every(r => r.status === 403));
    check('お知らせ編集担当: お知らせを削除できる', (await json('DELETE', `/api/admin/news/${nw.data.id}`)).status === 200);
    check('お知らせ編集担当: 存在しない添付の削除は403(管理者以外には存在の有無を教えない)', (await json('DELETE', '/api/attachments/00000000-0000-0000-0000-000000000000')).status === 403);
  } finally { await sbN.stop(); }

  // 管理者の権限もお知らせ編集担当の権限も無い人は、お知らせも編集できない
  const sb0 = await startSandbox({ DEV_ROLES: '' });
  try {
    B = sb0.base;
    check('権限なし: お知らせの追加・変更・削除は403', (await json('POST', '/api/admin/news', { tag: 'お知らせ', title: 'x', date: '2026-12-14' })).status === 403 && (await json('PUT', '/api/admin/news/1', { title: 'x', date: '2026-12-14' })).status === 403 && (await json('DELETE', '/api/admin/news/1')).status === 403);
    check('権限なし: お知らせの添付は403・閲覧(/api/content)はできる', (await up('news', 1, '案内.pdf', files.pdf)).status === 403 && (await json('GET', '/api/content')).status === 200);
  } finally { await sb0.stop(); }
  process.exit(done() ? 1 : 0);
})().catch(e => { console.error("TEST ERROR", e); process.exit(2); });
