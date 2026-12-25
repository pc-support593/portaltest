// 画面側の計算ロジックの確認(common.js・schedule.js の純粋な関数)。ブラウザなしで実行できる
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { ROOT, makeChecker } = require('./lib/harness');
const { check, done } = makeChecker('unit');

/** 画面のJS(グローバル関数をそのまま定義する形式)を、最小限のダミー環境で読み込み、指定した名前を取り出す */
function load(files, names) {
  const ctx = vm.createContext({
    console, setTimeout, clearTimeout, Promise, Date, Intl, TextEncoder,
    window: { addEventListener() {} },
    document: { addEventListener() {}, querySelector: () => null, querySelectorAll: () => [], getElementById: () => null },
    state: { date: new Date(2026, 9, 17) }, Auth: { init: () => new Promise(() => {}) }, // ページ起動処理(Auth.init)は進めない
    isoDate: d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
  });
  for (const file of [].concat(files)) {
    vm.runInContext(fs.readFileSync(path.join(ROOT, 'public', 'js', file), 'utf8'), ctx, { filename: file }); // const/let は同じ文脈の次のスクリプトから見える
  }
  // const/let はスクリプトの外から見えないので、最後に globalThis へ書き出して取り出す
  vm.runInContext(names.map(n => `try{globalThis.${n}=${n}}catch(e){}`).join(';'), ctx);
  return ctx;
}

const c = load(['common.js'], ['memberSearchTerms', 'memberSearchExpr', 'memberMatchesTerms', 'kindOfCategories', 'categoriesWithKind', 'meetingKindFieldHtml', 'tileLabelHtml', 'linkify', 'extractUrls', 'eventLinksHtml', 'displayName', 'fullNameOf', 'jstDateKey', 'isXmasSeason', 'isNewYearSeason', 'SEASONS', 'currentSeason', 'clipToDay', 'isBeforeHireDate', 'employeeTypeRank', 'compareMembersByRank', 'sortKeyFromEmail', 'compareRomajiGojuon', 'withTimeout', 'surname', 'esc', 'phoneListOf', 'searchPortalPages', 'isShiftTeamEligible', 'calendarGroupFor']);

// 名前
check('displayName: 会社名の括弧書きを除く(全角)', c.displayName('本田 悠(吉村一建設)') === '本田 悠');
check('displayName: 会社名の括弧書きを除く(半角)', c.displayName('本田 悠 (ゆめすみか)') === '本田 悠');
check('displayName: 該当しない名前は変えない', c.displayName('山田  太郎(営業)') === '山田  太郎(営業)');
check('displayName: 括弧書きだけなら元のまま', c.displayName('(吉村一建設)') === '(吉村一建設)');
check('fullNameOf: 姓 名(半角スペース1つ)', c.fullNameOf('本田', '悠', 'x') === '本田 悠');
check('fullNameOf: 姓か名が空なら表示名', c.fullNameOf('本田', '', '本田 悠(吉村一建設)') === '本田 悠');
check('fullNameOf: 前後の空白を除く', c.fullNameOf(' 本田 ', ' 悠 ', 'x') === '本田 悠');
check('surname: 全角スペース区切り', c.surname('本田　悠') === '本田');

// 予定表の取得範囲(2026-11-11 不具合対応): Graph の startDateTime/endDateTime に時差が無いと世界標準時として扱われ、
// 日本時間の「当日9:00〜翌日8:59」を取ってしまう。画面のJSの範囲指定に、すべて +09:00 が付いていることを確かめる
{
  const files = fs.readdirSync(path.join(ROOT, 'public', 'js')).filter(f => f.endsWith('.js'));
  const found = [], bad = [];
  files.forEach(f => {
    const src = fs.readFileSync(path.join(ROOT, 'public', 'js', f), 'utf8');
    for (const m of src.matchAll(/(start|end)DateTime=\$\{encodeURIComponent\((.*?)\)\}/g)) {
      found.push(`${f}:${m[1]}`);
      if (!/'T\d\d:\d\d:\d\d\+09:00'$/.test(m[2].trim())) bad.push(`${f}: ${m[0]}`);
    }
  });
  check('予定表の取得範囲: startDateTime/endDateTime の時刻に、すべて日本時間の時差(+09:00)が付いている', found.length >= 20 && bad.length === 0, `件数=${found.length} 付いていない箇所=${JSON.stringify(bad)}`);
}
// 日をまたぐ予定を、その日の範囲(0:00〜24:00)に切り詰める(2026-11-11)。時刻だけ切り出すと「22:00–08:00」になり、重複チェック・表示がずれる
{
  const clip = (s, e, day) => JSON.stringify(c.clipToDay(s, e, day));
  check('clipToDay: その日の中の予定は、そのままの時刻', clip('2026-11-11T10:00:00.0000000', '2026-11-11T11:00:00.0000000', '2026-11-11') === '{"start":"10:00","end":"11:00"}');
  check('clipToDay: 前日に始まり今日の朝に終わる予定は 00:00 から', clip('2026-11-10T22:00:00.0000000', '2026-11-11T08:00:00.0000000', '2026-11-11') === '{"start":"00:00","end":"08:00"}');
  check('clipToDay: 今日の夜に始まり翌日の早朝に終わる予定は 24:00 まで', clip('2026-11-11T22:00:00.0000000', '2026-11-12T06:00:00.0000000', '2026-11-11') === '{"start":"22:00","end":"24:00"}');
  check('clipToDay: 何日も続く予定・終日の予定は 00:00–24:00', clip('2026-11-10T09:00:00', '2026-11-13T18:00:00', '2026-11-11') === '{"start":"00:00","end":"24:00"}' && clip('2026-11-11T00:00:00', '2026-11-12T00:00:00', '2026-11-11') === '{"start":"00:00","end":"24:00"}');
  check('clipToDay: 月・年の境目をまたぐ予定も切り詰める', clip('2026-10-31T22:00:00', '2026-11-01T07:00:00', '2026-11-01') === '{"start":"00:00","end":"07:00"}' && clip('2026-12-31T23:00:00', '2027-01-01T01:00:00', '2026-12-31') === '{"start":"23:00","end":"24:00"}');
  check('clipToDay: その日にかからない予定(前日0時ちょうどに終わる・翌日に始まる・時刻が空)は null', c.clipToDay('2026-11-10T22:00:00', '2026-11-11T00:00:00', '2026-11-11') === null && c.clipToDay('2026-11-12T08:30:00', '2026-11-12T17:30:00', '2026-11-11') === null && c.clipToDay(undefined, '2026-11-11T10:00:00', '2026-11-11') === null);
  // 予約状況・今日の予定を作る箇所が、時刻を切り出すだけでなく clipToDay を通していること
  const src = f => fs.readFileSync(path.join(ROOT, 'public', 'js', f), 'utf8');
  const uses = {
    'portal.js': /clipToDay\(ev\.start\.dateTime, ev\.end\.dateTime, dateStr\)/,
    'schedule.js': /clipToDay\(ev\.start\.dateTime, ev\.end\.dateTime, dateStr\)/,
    'yumesumikaSchedule.js': /clipToDay\(ev\.start\.dateTime, ev\.end\.dateTime, dateStr\)/,
    'yoshimuraichiSchedule.js': /clipToDay\(ev\.start\.dateTime, ev\.end\.dateTime, dateStr\)/,
    'rooms.js': /clipToDay\(b\.startAt, b\.endAt, f\.date\)/
  };
  const missing = Object.keys(uses).filter(f => !uses[f].test(src(f)));
  check('clipToDay: トップの今日の予定・会議室の予約状況・会議室予約の重複チェックで使っている', missing.length === 0, `使っていないファイル=${JSON.stringify(missing)}`);
}
// 会議室予約画面(日別ポップアップ・月のカレンダー・Excel出力が通る bookingsFor / viewBookingsFor): 日をまたぐ予約は、かかる日すべてに切り詰めて出し、変更不可(2026-11-11)
{
  const r = load(['common.js', 'roomsData.js'], ['bookingsFor', 'bookingOnDay']);
  const over = { id: 'g1', room: 'car1', date: '2026-11-10', start: '17:00', end: '24:00', startAt: '2026-11-10T17:00:00.0000000', endAt: '2026-11-11T09:00:00.0000000', editable: true };
  const same = { id: 'g2', room: 'car1', date: '2026-11-11', start: '10:00', end: '11:00', startAt: '2026-11-11T10:00:00.0000000', endAt: '2026-11-11T11:00:00.0000000', editable: true };
  const legacy = { id: 's1', room: 'car1', date: '2026-11-11', start: '13:00', end: '14:00' };
  const fmt = list => list.map(b => `${b.id}:${b.date} ${b.start}-${b.end}${b.multiDay ? '(日またぎ)' : ''}`).join(',');
  check('会議室予約: 前日夕方〜今日朝の予約は、今日の分に 00:00–09:00 で出る(日またぎの印。取消のための editable はそのまま)。今日の中の予約・元の時刻が無い行はこれまでどおり',
    fmt(r.bookingsFor('car1', new Date(2026, 10, 11), [over, same, legacy])) === 'g1:2026-11-11 00:00-09:00(日またぎ),g2:2026-11-11 10:00-11:00,s1:2026-11-11 13:00-14:00'
    && r.bookingOnDay(over, '2026-11-11').editable === true);
  check('会議室予約: 日をまたぐ予約は、開始日にも 17:00–24:00 で出る(日またぎの印)。かからない日には出ない',
    fmt(r.bookingsFor('car1', new Date(2026, 10, 10), [over, same])) === 'g1:2026-11-10 17:00-24:00(日またぎ)' && r.bookingsFor('car1', new Date(2026, 10, 12), [over, same]).length === 0);
  check('会議室予約: 翌日0時ちょうどに終わる予約(終日など)は、日をまたぐ扱いにしない(元の行のまま)',
    !r.bookingOnDay({ ...same, startAt: '2026-11-11T00:00:00', endAt: '2026-11-12T00:00:00' }, '2026-11-11').multiDay && r.bookingOnDay({ ...same, startAt: '2026-11-11T00:00:00', endAt: '2026-11-12T00:00:00' }, '2026-11-12') === null);
  const mOver = { ...over, date: '2026-10-31', startAt: '2026-10-31T22:00:00', endAt: '2026-11-01T06:00:00' };
  const yOver = { ...over, date: '2026-12-31', startAt: '2026-12-31T20:00:00', endAt: '2027-01-01T08:00:00' };
  check('会議室予約: 月末・年末をまたぐ予約も、翌月・翌年の1日に切り詰めて出る',
    fmt([r.bookingOnDay(mOver, '2026-10-31'), r.bookingOnDay(mOver, '2026-11-01')]) === 'g1:2026-10-31 22:00-24:00(日またぎ),g1:2026-11-01 00:00-06:00(日またぎ)'
    && fmt([r.bookingOnDay(yOver, '2026-12-31'), r.bookingOnDay(yOver, '2027-01-01')]) === 'g1:2026-12-31 20:00-24:00(日またぎ),g1:2027-01-01 00:00-08:00(日またぎ)');
  const roomsSrc = fs.readFileSync(path.join(ROOT, 'public', 'js', 'rooms.js'), 'utf8');
  check('会議室予約: 日またぎの予約は「変更」を出さず取消だけ(説明付き)。月のカレンダーの予約からも変更フォームを開かない',
    /s\.editable && s\.multiDay \?/.test(roomsSrc) && roomsSrc.includes('日をまたぐ予約は、この画面では時間を変更できません') && /b\.editable !== false && !b\.multiDay/.test(roomsSrc));
  // 予約できる時間 8:00〜23:00(2026-11-12・ユーザー指示で21:00→23:00)。スケジュール画面の予約フォーム(schedule.js)と、会議室予約画面(rooms.js)の両方
  const sc = load(['common.js', 'roomsData.js', 'schedule.js'], ['hourOptions', 'plusOneHour']);
  const opts = sc.hourOptions();
  check('予約できる時間: スケジュール画面の選択肢は 08:00〜23:00(30分刻み・31個)。終了の自動設定(+1時間)の上限は 23:00',
    opts[0] === '08:00' && opts[opts.length - 1] === '23:00' && opts.length === 31 && opts.includes('22:30') && sc.plusOneHour('21:00') === '22:00' && sc.plusOneHour('22:30') === '23:00' && sc.plusOneHour('23:00') === '23:00');
  check('予約できる時間: 会議室予約画面も同じ(選択肢 h <= 22 と 23:00・+1時間の上限 23:00・日別ポップアップの枠は 23:00 まで)',
    /for \(let h = 8; h <= 22; h\+\+\)/.test(roomsSrc) && roomsSrc.includes("opts.push('23:00')") && /Math\.min\(h \* 60 \+ m \+ 60, 23 \* 60\)/.test(roomsSrc) && /min < 23 \* 60; min \+= 30/.test(roomsSrc) && !/21 \* 60/.test(roomsSrc));
  check('予約できる時間: 開始の選択肢は最後(23:00)を除く(会議室予約画面・スケジュール画面)',
    roomsSrc.includes('selOpts(f.start, opts.slice(0, -1))') && fs.readFileSync(path.join(ROOT, 'public', 'js', 'schedule.js'), 'utf8').includes('selOpts(f.start, opts.slice(0, -1))'));
  // Excel出力の時間(予約そのものの開始〜終了。切り詰めない)と並び(開始の早い順)を、実際の値で確かめる
  const x = load(['common.js', 'roomsData.js'], ['excelTimeOf', 'compareExcelItems']);
  const xt = b => x.excelTimeOf(b).time;
  check('会議室予約のExcel出力: 同じ日の予約は「HH:MM–HH:MM」、日をまたぐ予約は日付付き(年末年始も)、翌日0時ちょうどに終わる予約は「–24:00」',
    xt({ startAt: '2026-11-12T08:30:00.0000000', endAt: '2026-11-12T09:30:00.0000000' }) === '08:30–09:30'
    && xt({ startAt: '2026-11-11T17:00:00', endAt: '2026-11-12T09:00:00' }) === '11/11 17:00–11/12 09:00'
    && xt({ startAt: '2026-12-31T20:00:00', endAt: '2027-01-01T08:00:00' }) === '12/31 20:00–1/1 08:00'
    && xt({ startAt: '2026-11-12T22:00:00', endAt: '2026-11-13T00:00:00' }) === '22:00–24:00'
    && xt({ startAt: '2026-11-12T00:00:00', endAt: '2026-11-13T00:00:00' }) === '00:00–24:00'
    && xt({ date: '2026-11-12', start: '09:00', end: '10:00' }) === '09:00–10:00');
  const rowsX = [
    { room: 'B', ...x.excelTimeOf({ date: '2026-11-12', start: '22:30', end: '23:00' }) },
    { room: 'A', ...x.excelTimeOf({ startAt: '2026-11-12T08:30:00', endAt: '2026-11-12T09:30:00' }) },
    { room: 'A', ...x.excelTimeOf({ startAt: '2026-11-11T17:00:00', endAt: '2026-11-12T09:00:00' }) },
    { room: 'C', ...x.excelTimeOf({ date: '2026-11-12', start: '09:00', end: '10:00' }) },
    { room: 'B', ...x.excelTimeOf({ startAt: '2026-11-12T08:30:00', endAt: '2026-11-12T09:00:00' }) }
  ].sort(x.compareExcelItems).map(r => `${r.room} ${r.time}`).join(',');
  check('会議室予約のExcel出力: 並びは開始の早い順(前日開始が先頭)→終了の早い順→会議室名。元の時刻のある行とサーバー保存の行が混ざっても正しい',
    rowsX === 'A 11/11 17:00–11/12 09:00,B 08:30–09:00,A 08:30–09:30,C 09:00–10:00,B 22:30–23:00', rowsX);
  check('会議室予約のExcel出力: rooms.js は excelTimeOf と compareExcelItems を使う', roomsSrc.includes('const t = excelTimeOf(b);') && roomsSrc.includes('items.sort(compareExcelItems);'));
  check('会議室予約: 日またぎの予約の取消の確認文に、元の時間帯と「すべての日の分が取り消されます」を出す(表示と同じ bookingOnDay で判定)',
    roomsSrc.includes('すべての日の分が取り消されます') && /bookingOnDay\(row, startDay\)/.test(roomsSrc));
  check('会議室予約: 会議室予約画面(rooms.js の viewBookingsFor)も bookingOnDay を通す', /\.map\(b => bookingOnDay\(b, key\)\)/.test(fs.readFileSync(path.join(ROOT, 'public', 'js', 'rooms.js'), 'utf8')));
}
check('打ち合わせの区分: 分類項目から登録済みの区分を1つ取り出す(無ければ空)', c.kindOfCategories(['赤', '初回', '再提案'], ['初回', '再提案']) === '初回' && c.kindOfCategories(['赤'], ['初回']) === '' && c.kindOfCategories(null, ['初回']) === '' && c.kindOfCategories(['初回'], []) === '');
check('打ち合わせの区分: 保存する分類項目は、登録済みの区分だけを入れ替え、ほかの分類項目は残す', JSON.stringify(c.categoriesWithKind(['赤', '初回'], ['初回', '再提案'], '再提案')) === JSON.stringify(['赤', '再提案']) && JSON.stringify(c.categoriesWithKind(['赤', '初回'], ['初回'], '')) === JSON.stringify(['赤']) && JSON.stringify(c.categoriesWithKind(undefined, ['初回'], '初回')) === JSON.stringify(['初回']) && JSON.stringify(c.categoriesWithKind(['古い区分'], ['初回'], '初回')) === JSON.stringify(['古い区分', '初回']));
check('打ち合わせの区分: プルダウンは「選択しない」を先頭に持ち、選択中の値は一覧に無くても残す。値はエスケープする', c.meetingKindFieldHtml('f-kind', '').includes('id="f-kind"') && c.meetingKindFieldHtml('f-kind', '').includes('選択しない') && c.meetingKindFieldHtml('f-kind', '旧<b>').includes('旧&lt;b&gt;') && !c.meetingKindFieldHtml('f-kind', '旧<b>').includes('<b>') && c.meetingKindFieldHtml('f-kind', '旧').includes('value="旧" selected'));
// Excel出力(xlsxExport.js。2026-10-30): .xlsx(圧縮なしのZIP)を作り、読み戻して中身を確認する
const xl = load(['xlsxExport.js'], ['xlsxCrc32', 'buildDayXlsx', 'xlsxTextColor', 'xlsxLineCount']);
function unzipStored(buf) { // 圧縮なし(method 0)のZIPを読み戻す: { 名前: Buffer } とCRCの一致を返す
  const files = {}; let crcOk = true; let pos = 0;
  while (buf.readUInt32LE(pos) === 0x04034b50) {
    const crc = buf.readUInt32LE(pos + 14), size = buf.readUInt32LE(pos + 18), nlen = buf.readUInt16LE(pos + 26), elen = buf.readUInt16LE(pos + 28), method = buf.readUInt16LE(pos + 8);
    const name = buf.slice(pos + 30, pos + 30 + nlen).toString('utf8');
    const data = buf.slice(pos + 30 + nlen + elen, pos + 30 + nlen + elen + size);
    if (method !== 0 || xl.xlsxCrc32(data) !== crc) crcOk = false;
    files[name] = data; pos += 30 + nlen + elen + size;
  }
  const eocd = buf.readUInt32LE(buf.length - 22) === 0x06054b50 && buf.readUInt16LE(buf.length - 12) === Object.keys(files).length;
  return { files, crcOk, eocd };
}
const xrows = [
  { room: '会議室A', title: '山田様 <打合せ> & "確認"', time: '10:00–11:00', kind: '初回', color: '#f5b301' },
  { room: '会議室B', title: '=SUM(A1)', time: '13:00–14:00', kind: '', color: '#2f6f8f' },
  { room: '会議室A', title: 'あ'.repeat(40), time: '15:00–16:00', kind: '', color: '#f5b301' }
];
const xz = unzipStored(Buffer.from(xl.buildDayXlsx('2026年10月30日(金)', xrows)));
const xsheet = (xz.files['xl/worksheets/sheet1.xml'] || Buffer.alloc(0)).toString('utf8');
const xstyle = (xz.files['xl/styles.xml'] || Buffer.alloc(0)).toString('utf8');
check('Excel出力: ZIPが正しい(必要な6ファイル・CRC一致・終端あり)', xz.crcOk && xz.eocd && ['[Content_Types].xml', '_rels/.rels', 'xl/workbook.xml', 'xl/_rels/workbook.xml.rels', 'xl/styles.xml', 'xl/worksheets/sheet1.xml'].every(n => xz.files[n]), Object.keys(xz.files).join());
check('Excel出力: 見出し(会議室名・件名・時間・区分)と日付(D1・E1)、A3縦・テンプレートの列幅', ['会議室名', '件名', '時間', '区分'].every(h => xsheet.includes('>' + h + '<')) && xsheet.includes('r="D1"') && xsheet.includes('2026年10月30日(金)') && xsheet.includes('paperSize="8" orientation="portrait"') && xsheet.includes('width="38.5"') && xsheet.includes('width="44.75"'));
check('Excel出力: 予定が入力の順(時間順で渡した順)に、3行目から縦に並ぶ', xsheet.indexOf('r="A3"') > 0 && xsheet.indexOf('r="A3"') < xsheet.indexOf('r="A4"') && xsheet.indexOf('r="A4"') < xsheet.indexOf('r="A5"') && xsheet.includes('r="C3"') && xsheet.includes('10:00–11:00') && xsheet.includes('A1:E5'));
check('Excel出力: 文字はエスケープし、=で始まる件名も数式にならない(inlineStr)', xsheet.includes('山田様 &lt;打合せ&gt; &amp; &quot;確認&quot;') && !xsheet.includes('<f>') && xsheet.includes('=SUM(A1)') && xsheet.includes('t="inlineStr"'));
check('Excel出力: 行ごとに色の塗りつぶし(同じ色は共有)・文字色は明るい色=黒/暗い色=白・長い件名は行を高くする', (xstyle.match(/patternType="solid"/g) || []).length === 2 && xstyle.includes('rgb="FFF5B301"') && xstyle.includes('rgb="FF2F6F8F"') && xl.xlsxTextColor('#f5b301') === 'black' && xl.xlsxTextColor('#2f6f8f') === 'white' && xl.xlsxTextColor('zzz') === 'black' && xl.xlsxLineCount('あ'.repeat(40), 39.5) > 3 && xl.xlsxLineCount('短い', 39.5) === 1 && Number(/<row r="5" ht="([0-9.]+)"/.exec(xsheet)[1]) > 100);
check('Excel出力: 予定が0件でも作れる(見出しだけ)', unzipStored(Buffer.from(xl.buildDayXlsx('x', []))).crcOk);
// ゆめすみか展示場の新しいフォーマット(buildShowroomXlsx。2026-11-05): 番号・商談場所・お客様名・時間・担当者・区分。15件で1枚、16件目から2枚目
const xs = load(['xlsxExport.js'], ['buildShowroomXlsx']);
const srows = Array.from({ length: 17 }, (_, i) => ({ place: i === 0 ? '事務所棟3F Aテーブル(EV前)' : '平野 ' + i, title: i === 0 ? '山田様 <打合せ> & "確認"' : '客' + i, time: '10:00–11:00', owner: '山田 太郎', kind: i === 0 ? '初回' : '', color: i % 2 ? '#2f6f8f' : '#f5b301' }));
const sz = unzipStored(Buffer.from(xs.buildShowroomXlsx('2026年11月5日(木)', srows)));
const s1 = (sz.files['xl/worksheets/sheet1.xml'] || Buffer.alloc(0)).toString('utf8'), s2 = (sz.files['xl/worksheets/sheet2.xml'] || Buffer.alloc(0)).toString('utf8');
const swb = (sz.files['xl/workbook.xml'] || Buffer.alloc(0)).toString('utf8'), sst = (sz.files['xl/styles.xml'] || Buffer.alloc(0)).toString('utf8');
check('展示場Excel: ZIPが正しい・17件は2枚(1枚目・2枚目)・各シートはF1に日付(F1:G1を結合)', sz.crcOk && sz.eocd && swb.includes('name="1枚目"') && swb.includes('name="2枚目"') && !swb.includes('3枚目') && s1.includes('r="F1"') && s1.includes('2026年11月5日(木)') && s2.includes('2026年11月5日(木)') && s1.includes('<mergeCell ref="F1:G1"/>'));
check('展示場Excel: 見出しは C2商談場所・D2お客様名・E2時間・F2担当者・G2区分', ['C2>商談場所', 'D2>お客様名', 'E2>時間', 'F2>担当者', 'G2>区分'].every(h => { const [ref, t] = h.split('>'); return new RegExp('r="' + ref + '"[^>]*><is><t[^>]*>' + t + '<').test(s1); }));
check('展示場Excel: 1枚目は番号1〜15(3〜17行目)、2枚目は16〜30。予約が無い行も番号と枠を残す', /r="B3"[^>]*><v>1</.test(s1) && /r="B17"[^>]*><v>15</.test(s1) && /r="B3"[^>]*><v>16</.test(s2) && /r="B4"[^>]*><v>17</.test(s2) && /r="B17"[^>]*><v>30</.test(s2) && /r="C5"[^>]*\/>/.test(s2) && s2.includes('客15<') && s2.includes('客16<') && !s1.includes('客15<'));
check('展示場Excel: 1行に C=商談場所・D=件名・E=時間・F=担当者(姓 名)・G=区分 が入り、文字はエスケープされる', s1.includes('事務所棟3F Aテーブル(EV前)') && s1.includes('山田様 &lt;打合せ&gt; &amp; &quot;確認&quot;') && /r="E3"[^>]*><is><t[^>]*>10:00–11:00</.test(s1) && /r="F3"[^>]*><is><t[^>]*>山田 太郎</.test(s1) && /r="G3"[^>]*><is><t[^>]*>初回</.test(s1) && !s1.includes('<f>'));
const cellStyle = (sheet, ref) => (new RegExp('r="' + ref + '" s="([0-9]+)"').exec(sheet) || [])[1];
check('展示場Excel: C〜G の各行は会議室の色で塗り(同じ行は同じ書式)、B列の番号は塗らない・色は2種類だけ', (sst.match(/patternType="solid"/g) || []).length === 2 && ['C3', 'D3', 'E3', 'F3', 'G3'].every(r => cellStyle(s1, r) !== undefined) && cellStyle(s1, 'C3') === cellStyle(s1, 'F3') && cellStyle(s1, 'C3') !== cellStyle(s1, 'C4') && cellStyle(s1, 'B3') !== cellStyle(s1, 'C3'));
check('展示場Excel: 予約が0件でも1枚・番号1〜15の枠を作る', (() => { const z = unzipStored(Buffer.from(xs.buildShowroomXlsx('x', []))); const a = (z.files['xl/worksheets/sheet1.xml'] || Buffer.alloc(0)).toString('utf8'); return z.crcOk && !z.files['xl/worksheets/sheet2.xml'] && /r="B17"[^>]*><v>15</.test(a); })());
check('メンバー検索: 入力を空白(半角・全角)で語に分ける。ダブルクォートは除く', JSON.stringify(c.memberSearchTerms(' 山田　太郎  x ')) === JSON.stringify(['山田', '太郎', 'x']) && c.memberSearchTerms('').length === 0 && c.memberSearchTerms(null).length === 0 && JSON.stringify(c.memberSearchTerms('a"b')) === JSON.stringify(['a', 'b']));
check('メンバー検索: 検索式は、語ごとに、表示名・姓・名・メールのどれかに当て(OR)、複数の語はANDでつなぐ', c.memberSearchExpr(['yamada']) === '("displayName:yamada" OR "surname:yamada" OR "givenName:yamada" OR "mail:yamada")' && c.memberSearchExpr(['a', 'b']) === '("displayName:a" OR "surname:a" OR "givenName:a" OR "mail:a") AND ("displayName:b" OR "surname:b" OR "givenName:b" OR "mail:b")');
check('メンバー検索: 日本語の1語は、姓と名の境目を変えた組(前方一致のAND)も試す。2語以上・英数字だけの語では足さない', (() => { const x = c.memberSearchExpr(['山田太郎']); return x.startsWith('(') && x.includes('("surname:山" AND "givenName:田太郎")') && x.includes('("surname:山田" AND "givenName:太郎")') && x.includes('("surname:山田太" AND "givenName:郎")') && !x.includes('surname:山田太郎" AND') && !c.memberSearchExpr(['山田', '太郎']).includes('givenName:田') && !c.memberSearchExpr(['yamada']).includes(' AND '); })());
check('メンバー検索: 入力のダブルクォートとバックスラッシュは除く(検索式を壊さない)', JSON.stringify(c.memberSearchTerms('a' + String.fromCharCode(92) + 'b')) === JSON.stringify(['a', 'b']));
check('メンバー検索: 全ての語が、表示名・姓・名・姓名・メールのどこかに当たる人だけを残す(大文字小文字は区別しない)', (() => { const u = { displayName: '山田 太郎', surname: '山田', givenName: '太郎', mail: 'T-Yamada@yoshimuraichi.com' }; return c.memberMatchesTerms(u, ['山田']) && c.memberMatchesTerms(u, ['太郎']) && c.memberMatchesTerms(u, ['山田', '太郎']) && c.memberMatchesTerms(u, ['山田太郎']) && c.memberMatchesTerms(u, ['yamada']) && !c.memberMatchesTerms(u, ['山田', '花子']) && !c.memberMatchesTerms({ displayName: '山田 花子', surname: '山田', givenName: '花子', mail: 'h@x' }, ['山田', '太郎']) && c.memberMatchesTerms({ displayName: 'x' }, []); })());
check('tileLabelHtml: 「(」(全角・半角)があればその直前で改行し、2行目に「(」から出す。無い・先頭・空・HTMLは改行しない/エスケープ', c.tileLabelHtml('経費精算システム（Web入力）') === '経費精算システム<br>（Web入力）' && c.tileLabelHtml('勤怠(jinjer)') === '勤怠<br>(jinjer)' && c.tileLabelHtml('就業規則') === '就業規則' && c.tileLabelHtml('(旧)規程') === '(旧)規程' && c.tileLabelHtml('（旧）規程') === '（旧）規程' && c.tileLabelHtml('') === '' && c.tileLabelHtml(null) === '' && c.tileLabelHtml('<b>x(<i>)') === '&lt;b&gt;x<br>(&lt;i&gt;)');
check('esc: HTMLエスケープ', c.esc('<a href="x">&') === '&lt;a href=&quot;x&quot;&gt;&amp;');
check('phoneListOf: 携帯+事業所(空は除く)', JSON.stringify(c.phoneListOf({ mobilePhone: '090', businessPhones: ['03', ''] })) === '["090","03"]');

// 入社日(日本時間の暦で判定)
const now = new Date();
const dayMs = 86400000;
const key = d => c.jstDateKey(d);
check('入社日: 空は表示する(非表示にしない)', c.isBeforeHireDate('') === false && c.isBeforeHireDate(null) === false);
check('入社日: 読めない日付は表示する', c.isBeforeHireDate('abc') === false);
check('入社日: 入社日当日から表示する', c.isBeforeHireDate(key(now) + 'T00:00:00Z') === false);
check('入社日: 明日入社はまだ非表示', c.isBeforeHireDate(key(new Date(now.getTime() + dayMs)) + 'T00:00:00Z') === true);
check('入社日: 昨日入社は表示', c.isBeforeHireDate(key(new Date(now.getTime() - dayMs)) + 'T00:00:00Z') === false);
check('jstDateKey: UTC 15:00 は日本の翌日', c.jstDateKey(new Date('2026-10-16T15:00:00Z')) === '2026-10-17');
check('クリスマス飾り: 12/24・12/25 は期間内', c.isXmasSeason(new Date('2026-12-24T00:00:00+09:00')) && c.isXmasSeason(new Date('2026-12-25T23:59:00+09:00')));
check('クリスマス飾り: 12/23・12/26・1/1 は期間外(日本時間で判定)', !c.isXmasSeason(new Date('2026-12-23T23:59:00+09:00')) && !c.isXmasSeason(new Date('2026-12-26T00:00:00+09:00')) && !c.isXmasSeason(new Date('2027-01-01T00:00:00+09:00')));
check('お正月飾り: 1/1〜1/5 は期間内(毎年)', c.isNewYearSeason(new Date('2027-01-01T00:00:00+09:00')) && c.isNewYearSeason(new Date('2027-01-05T23:59:00+09:00')) && c.isNewYearSeason(new Date('2028-01-03T12:00:00+09:00')));
check('お正月飾り: 12/31・1/6 は期間外(日本時間で判定)', !c.isNewYearSeason(new Date('2026-12-31T23:59:00+09:00')) && !c.isNewYearSeason(new Date('2027-01-06T00:00:00+09:00')) && !c.isNewYearSeason(new Date('2026-06-15T12:00:00+09:00')));
const jd = s => new Date(s + 'T12:00:00+09:00');
check('季節の飾り: 各行事の初日・最終日は期間内(毎年。年は問わない)', [['2027-02-02','setsubun'],['2027-02-03','setsubun'],['2027-02-14','valentine'],['2027-03-03','hina'],['2027-03-25','sakura'],['2027-04-07','sakura'],['2027-05-05','kodomo'],['2027-07-07','tanabata'],['2027-08-08','obon'],['2028-08-15','obon'],['2027-09-17','tsukimi'],['2027-10-31','halloween'],['2027-11-10','momiji'],['2027-11-20','momiji']].every(([d, k]) => (c.currentSeason(jd(d)) || {}).key === k));
check('季節の飾り: お盆は8/15が最終日(8/7と8/16は期間外)', !c.currentSeason(jd('2027-08-07')) && !c.currentSeason(jd('2027-08-16')));
check('季節の飾り: 行事のない日・クリスマス・お正月の日は付かない', !c.currentSeason(jd('2027-06-15')) && !c.currentSeason(jd('2026-12-25')) && !c.currentSeason(jd('2027-01-03')));
check('季節の飾り: 期間は互いに重ならず、クリスマス・お正月とも重ならない', (() => {
  const all = c.SEASONS.map(x => [x.from, x.to]).concat([['12-24', '12-25'], ['01-01', '01-05']]);
  return all.every(([f, t], i) => f <= t && all.every(([f2, t2], j) => i === j || t < f2 || t2 < f));
})());

// 当番表・班の臨時交代の対象: @yoshimuraichi.com と、個別に加えた s-yamanaka@yumesumika.com だけ(他の @yumesumika.com は対象外)
check('当番表の対象: yoshimuraichi.com は対象・s-yamanaka@yumesumika.com も対象(大文字小文字は区別しない)', c.isShiftTeamEligible('a-b@yoshimuraichi.com') && c.isShiftTeamEligible('s-yamanaka@yumesumika.com') && c.isShiftTeamEligible('S-Yamanaka@Yumesumika.com'));
check('当番表の対象: 他の @yumesumika.com の人は対象外', !c.isShiftTeamEligible('k-ohira@yumesumika.com') && !c.isShiftTeamEligible(''));
check('s-yamanaka@yumesumika.com の定休グループは、ドメインの既定(水曜定休)のまま', c.calendarGroupFor('s-yamanaka@yumesumika.com', '') === 'wednesday_off');

// 検索: 機能が無効な環境では「出勤状況」を候補に出さない(整理案F)
check('検索: キー未設定の環境では出勤状況が出ない', !c.searchPortalPages('出勤状況').some(p => p.url === 'attendance.html') && c.searchPortalPages('出勤').some(p => p.url === 'today-attendance.html'));
c.Auth.config = { features: { attendance: true } };
check('検索: 有効な環境では出勤状況が出る', c.searchPortalPages('出勤状況').some(p => p.url === 'attendance.html'));

// 並び順
check('rank: 2以降は数字、1・空・非数字は順位なし', c.employeeTypeRank('2') === 2 && c.employeeTypeRank('10') === 10 && c.employeeTypeRank('1') === Infinity && c.employeeTypeRank('') === Infinity && c.employeeTypeRank('部長') === Infinity);
// URLのリンク化(2026-10-26・ユーザー依頼): http・httpsだけ。新しいタブ・noopener。他の文字は必ずエスケープ。日本語・末尾の句読点・閉じ括弧はURLに含めない
const NL = String.fromCharCode(10);
check('linkify: https のURLを、新しいタブで開くリンクにする(rel=noopener noreferrer)', c.linkify('資料: https://example.com/a?x=1&y=2 です') === '資料: <a href="https://example.com/a?x=1&amp;y=2" target="_blank" rel="noopener noreferrer" style="color:#1e5fa8;text-decoration:underline;word-break:break-all">https://example.com/a?x=1&amp;y=2</a> です', c.linkify('資料: https://example.com/a?x=1&y=2 です'));
check('linkify: URLの直後の日本語・句読点・閉じ括弧はリンクに含めない', c.linkify('(https://a.example/x)です。').includes('>https://a.example/x</a>)です。') && c.linkify('https://a.example/x。次').includes('>https://a.example/x</a>。次') && c.linkify('https://a.example/x、次').includes('>https://a.example/x</a>、次'));
check('linkify: 他のHTML・javascript: はリンクにせず、エスケープする', c.linkify('<script>alert(1)</script> javascript:alert(1) <a href="x">') === '&lt;script&gt;alert(1)&lt;/script&gt; javascript:alert(1) &lt;a href=&quot;x&quot;&gt;' && !c.linkify('"><img src=x onerror=alert(1)> https://a.example/"><b>').includes('<img') && !c.linkify('https://a.example/"onmouseover="x').includes('onmouseover="x"'));
check('linkify: 空・null・URLなしの文字はそのまま(エスケープのみ)。改行は保つ', c.linkify('') === '' && c.linkify(null) === '' && c.linkify('a' + NL + 'b<') === 'a' + NL + 'b&lt;');
check('extractUrls: 本文のURLを重複なし・最大件数で取り出す(Teams会議のURLを含む)', c.extractUrls('Teams: https://teams.microsoft.com/l/meetup-join/19%3ameeting_x/0?context=%7b%7d' + NL + 'また https://teams.microsoft.com/l/meetup-join/19%3ameeting_x/0?context=%7b%7d と https://b.example/p. https://c.example/q https://d.example/r', 3).join('|') === 'https://teams.microsoft.com/l/meetup-join/19%3ameeting_x/0?context=%7b%7d|https://b.example/p|https://c.example/q' && c.extractUrls('', 3).length === 0 && c.extractUrls(null).length === 0);
check('eventLinksHtml: 予定カードのURLの行は、新しいタブ・1行に収める・エスケープ済み。URLが無ければ空', c.eventLinksHtml(['https://a.example/x?y=1&z=2']).includes('target="_blank"') && c.eventLinksHtml(['https://a.example/x?y=1&z=2']).includes('text-overflow:ellipsis') && c.eventLinksHtml(['https://a.example/x?y=1&z=2']).includes('y=1&amp;z=2') && c.eventLinksHtml([]) === '' && c.eventLinksHtml(undefined) === '');
check('sortKey: 最初の「-」より後ろ', c.sortKeyFromEmail('t-tomofuji@yoshimuraichi.com') === 'tomofuji' && c.sortKeyFromEmail('first_last@x.com') === 'first_last');
const gojuon = ['kotani', 'chiba', 'higashi'].sort(c.compareRomajiGojuon);
check('五十音順: こ < ち < ひ(アルファベット順にならない)', gojuon.join() === 'kotani,chiba,higashi', gojuon.join());
const g2 = ['yamada', 'aoki', 'sato', 'nakamura', 'ishii', 'tanaka', 'kato', 'morimoto', 'wada'].sort(c.compareRomajiGojuon);
check('五十音順: あ→か→さ→た→な→ま→や→わ行', g2.join() === 'aoki,ishii,kato,sato,tanaka,nakamura,morimoto,yamada,wada', g2.join());
const members = [
  { empType: '', email: 'a-aoki@x.com' }, { empType: '3', email: 'z-zeta@x.com' }, { empType: '2', email: 'y-yama@x.com' }, { empType: '', email: 'k-kato@x.com' }
].sort(c.compareMembersByRank).map(m => m.email.split('-')[1].split('@')[0]);
check('メンバー順: 順位の小さい順→順位なしは五十音順', members.join() === 'yama,zeta,aoki,kato', members.join());

(async () => {
  // 時間制限
  let msg = '';
  try { await c.withTimeout(new Promise(r => setTimeout(() => r('late'), 300)), 50, '時間切れ'); } catch (e) { msg = e.message; }
  check('withTimeout: 時間内に終わらなければ失敗(メッセージ付き)', msg === '時間切れ', msg);
  check('withTimeout: 時間内なら結果を返す', await c.withTimeout(Promise.resolve(7), 500) === 7);

  // 週の予定
  const s = load(['roomsData.js', 'schedule.js'], ['weekStartOf', 'weekDatesFrom', 'eventCoversDay']);
  const sun = s.weekStartOf(new Date(2026, 9, 17)); // 土曜
  check('週の始まりは日曜(10/17土 → 10/11日)', sun.getDate() === 11 && sun.getDay() === 0);
  check('週は7日間(日〜土)', s.weekDatesFrom(sun).length === 7 && s.weekDatesFrom(sun)[6].getDay() === 6);
  check('日曜はその日が週の始まり', s.weekStartOf(new Date(2026, 9, 11)).getDate() === 11);
  const day = { date: '2026-10-13', endDate: '2026-10-13', isAllDay: false, start: '10:00', end: '11:00' };
  check('予定: 当日のみ', s.eventCoversDay(day, '2026-10-13') && !s.eventCoversDay(day, '2026-10-12') && !s.eventCoversDay(day, '2026-10-14'));
  const allDay = { date: '2026-10-13', endDate: '2026-10-14', isAllDay: true };
  check('予定: 終日は終了日を含まない(Graphの仕様)', s.eventCoversDay(allDay, '2026-10-13') && !s.eventCoversDay(allDay, '2026-10-14'));
  const multi = { date: '2026-10-13', endDate: '2026-10-15', isAllDay: false, start: '10:00', end: '09:00' };
  check('予定: 複数日にまたがる', s.eventCoversDay(multi, '2026-10-14') && s.eventCoversDay(multi, '2026-10-15') && !s.eventCoversDay(multi, '2026-10-16'));
  const midnight = { date: '2026-10-13', endDate: '2026-10-14', isAllDay: false, start: '20:00', end: '00:00' };
  check('予定: 翌日0時ちょうどに終わる予定は翌日に出さない', s.eventCoversDay(midnight, '2026-10-13') && !s.eventCoversDay(midnight, '2026-10-14'));

  // 社員名簿・出勤状況で共用の部門の組み立て(orgData.js)と、出勤状況の部門分け(attendance.js)
  const o = load(['common.js', 'roomsData.js', 'orgData.js', 'attendance.js'], ['buildGroups', 'splitByCompany', 'buildAttendanceGroups', 'groupsHtml', 'mergeOffs', 'rowHtml', 'LEFT_GROUP_ORDER']);
  const u = (email, name, empType = '', title = '') => ({ name, email, dept: '', title, empType, phone: '' });
  const people = [u('t-zeta@yoshimuraichi.com', 'ゼータ', '3'), u('a-aoki@yoshimuraichi.com', 'アオキ'), u('y-yama@yoshimuraichi.com', 'ヤマ', '2'), u('c-chief@yoshimuraichi.com', '会長さん', '1', '会長')];
  const depts = { 't-zeta@yoshimuraichi.com': ['営業部', '総務部'], 'a-aoki@yoshimuraichi.com': ['営業部'], 'y-yama@yoshimuraichi.com': ['営業部'] };
  const gs = o.buildGroups(people, ['会長', '社長'], { deptsOf: x => depts[x.email] || [], deptOrder: ['営業部', '総務部'] });
  check('buildGroups: 従業員の種類1は役職が見出しで先頭', gs[0].dept === '会長' && gs[0].members.length === 1, JSON.stringify(gs.map(g => g.dept)));
  check('buildGroups: 部門内は種類の数字の小さい順→五十音順', gs[1].members.map(m => m.name).join() === 'ヤマ,ゼータ,アオキ', gs[1].members.map(m => m.name).join());
  check('buildGroups: 複数部門の人は両方に出る', gs[2].dept === '総務部' && gs[2].members[0].name === 'ゼータ');
  // 社員名簿: 吉村一建設側は従業員の種類 1(会長・社長)と 2(専務取締役)を、役職の見出しとして一番上に出す(グループに入っていない専務も消えない)
  const hp = [u('t-zeta@yoshimuraichi.com', '専務 東', '2', '専務取締役'), u('m-mm@yoshimuraichi.com', '種類2の別の人', '2', '部長'), u('n-nn@yoshimuraichi.com', '種類2で役職なし', '2', ''), u('a-aoki@yoshimuraichi.com', '社長 友', '1', '代表取締役'), u('k-kato@yoshimuraichi.com', '会長 友', '1', '取締役会長'), u('s-sato@yoshimuraichi.com', '営業 一')];
  const hpDepts = { 's-sato@yoshimuraichi.com': ['営業部'], 'm-mm@yoshimuraichi.com': ['営業部'], 'n-nn@yoshimuraichi.com': ['営業部'] };
  const hg = o.buildGroups(hp, ['会長', '社長', '専務'], { deptsOf: x => hpDepts[x.email] || [], deptOrder: ['営業部'], headingTypes: ['1', '2'], headingRank: ['会長', '社長', '代表取締役', '専務'] });
  check('社員名簿: 従業員の種類1・2(2は役職に「専務」を含む人だけ)は役職の見出しで一番上(取締役会長→代表取締役→専務取締役の順)。グループに入っていない専務も出る', hg.map(g => g.dept).join() === '取締役会長,代表取締役,専務取締役,営業部' && hg.find(g => g.dept === '営業部').members.map(m => m.name).sort().join() === ['営業 一', '種類2の別の人', '種類2で役職なし'].sort().join(), hg.map(g => g.dept).join());
  const hgDefault = o.buildGroups(hp, ['会長', '社長', '専務'], { deptsOf: x => hpDepts[x.email] || [], deptOrder: ['営業部'] });
  check('社員名簿: 見出しの種類を指定しない既定(ゆめすみか側など)は、従来どおり種類1だけ(種類2はグループに入っていなければ出ない)', hgDefault.map(g => g.dept).sort().join() === ['代表取締役', '取締役会長', '営業部'].sort().join() && !hgDefault.some(g => g.dept === '専務取締役'));
  // 種類2を専務以外の人に付けても、その人は部門のグループに残る(役職が空の種類2も見出しにはしない)
  check('LEFT_GROUP_ORDER: 総務部が一番下', o.LEFT_GROUP_ORDER[o.LEFT_GROUP_ORDER.length - 1] === '総務部');
  const sp = o.splitByCompany([u('x@yumesumika.com', 'ゆめ'), u('y@yoshimuraichi.com', '吉村'), u('n-morishita@yoshimuraichi.com', '森下'), u('s-tada@yumesumika.com', '多田')]);
  // ゆめすみかの部門グループに入っている人は、@yoshimuraichi.com でも、左列に固定されている @yumesumika.com でも、右列(グループ未所属はこれまでどおり)
  const spg = o.splitByCompany([u('k@yoshimuraichi.com', '小谷'), u('s-tada@yumesumika.com', '多田'), u('y@yoshimuraichi.com', '吉村'), u('x@yumesumika.com', 'ゆめ')], { 'k@yoshimuraichi.com': ['設計'], 's-tada@yumesumika.com': ['福田/泉佐野展示場'] });
  check('splitByCompany: ゆめすみかのグループに入っている人は右列(ドメイン・左列固定より優先)。未所属はドメインどおり', spg.right.map(x => x.name).join() === '小谷,多田,ゆめ' && spg.left.map(x => x.name).join() === '吉村', JSON.stringify(spg));
  check('splitByCompany: ドメインで左右(個別指定が優先)', sp.right.map(x => x.name).join() === 'ゆめ,森下' && sp.left.map(x => x.name).join() === '吉村,多田', JSON.stringify(sp));

  const it = (email, name, left_at = '') => ({ email, name, left_at, attended: '09:00' });
  const orgLeft = [{ dept: '営業部', members: [{ email: 'a-aoki@x.com', name: 'アオキ 一' }, { email: 'b-bb@x.com', name: 'ビー 二' }] }, { dept: '総務部', members: [{ email: 'a-aoki@x.com', name: 'アオキ 一' }, { email: 'c-cc@x.com', name: 'シー 三' }, { email: '', name: '手動 追加' }] }];
  const items = [it('c-cc@x.com', 'jinjerシー', '18:00'), it('a-aoki@x.com', 'jinjerアオキ'), it('d-dd@x.com', 'jinjerディー'), it('', '台帳なし')];
  const ag = o.buildAttendanceGroups(orgLeft, items, { 'd-dd@x.com': 'ディー 四' });
  check('出勤状況: 社員名簿の部門・順で、出勤している人だけ', ag.map(g => g.dept + ':' + g.rows.map(r => r.name).join('/')).join(' | ') === '営業部:アオキ 一 | 総務部:アオキ 一/シー 三 | その他:ディー 四/台帳なし', ag.map(g => g.dept + ':' + g.rows.map(r => r.name).join('/')).join(' | '));
  check('出勤状況: 出勤者のいない部門は出さない', !ag.some(g => g.dept === ''));
  // 休みの表示(2026-11-02): 出勤の打刻と、休暇・休日(offs)を合わせる
  const dept = new Set(['a-aoki@x.com', 'h-hol@x.com']);
  const offsIn = [
    { email: 'a-aoki@x.com', name: 'A', kind: 'leave', label: '午前休', status: 'approved' },  // 出勤の打刻あり+半休 → 出勤の行に種類を付ける
    { email: 'c-cc@x.com', name: 'C', kind: 'leave', label: '休み', status: 'approved' },    // 出勤の打刻あり+全日休暇 → 出勤を優先(休みは出さない)
    { email: 'v-vv@x.com', name: 'V', kind: 'leave', label: '休み', status: 'pending' },     // 打刻なし → 休みだけの行(申請中)
    { email: 'h-hol@x.com', name: 'H', kind: 'holiday', label: '休み', status: 'approved' }, // 休日・部門に入っている → 出す
    { email: 'x-out@x.com', name: 'X', kind: 'holiday', label: '休み', status: 'approved' }, // 休日・部門に入っていない → 出さない
    { email: '', name: 'メールなし休日', kind: 'holiday', label: '休み', status: 'approved' } // 休日・メールなし → 出さない
  ];
  const mg2 = o.mergeOffs(items.slice(0, 2), offsIn, dept);
  const byE = e => mg2.find(i => i.email === e);
  check('休みの表示: 出勤の打刻がある人の全日休暇・休日は出さない。半休は出勤の行に種類を付ける', mg2.length === 4 && byE('a-aoki@x.com').offLabel === '午前休' && !byE('a-aoki@x.com').off && !mg2.some(i => i.email === 'c-cc@x.com' && i.off), JSON.stringify(mg2.map(i => [i.email, i.off, i.offLabel])));
  check('休みの表示: 打刻のない休暇は休みだけの行(申請中の印つき)。休日は部門に入る人だけ出す', byE('v-vv@x.com').off === true && byE('v-vv@x.com').pending === true && byE('h-hol@x.com').off === true && !byE('x-out@x.com') && !mg2.some(i => i.name === 'メールなし休日'));
  check('休みの表示: 元の配列は変えない・休みの情報がなくても動く', !('offLabel' in items[1]) && o.mergeOffs(items, undefined, null).length === items.length && o.mergeOffs(items, [], null).length === items.length);
  const offHtml = o.rowHtml({ email: 'v-vv@x.com', name: 'V', off: true, offLabel: '休み', pending: true, attended: '', left_at: '' }, 'V<b>');
  check('休みの表示: 休みの行は「休み」と出し、出勤時刻・出勤中は出さない。氏名はエスケープ', offHtml.includes('>休み<') && offHtml.includes('申請中') && !offHtml.includes('出勤中') && !offHtml.includes('〜') && offHtml.includes('V&lt;b&gt;'));
  check('休みの表示: 出勤の行に付く半休の種類', o.rowHtml({ email: 'a', name: 'A', attended: '09:00', left_at: '', offLabel: '午前休' }, 'A').includes('午前休') && o.rowHtml({ email: 'a', name: 'A', attended: '09:00', left_at: '' }, 'A').includes('出勤中'));
  check('出勤状況: 手動追加(メールなし)の人は出勤データに出ない', !JSON.stringify(ag).includes('手動'));
  const flat = o.buildAttendanceGroups(null, items, null);
  check('出勤状況: 部門情報がないときは見出しなしの1グループ', flat.length === 1 && flat[0].dept === '' && flat[0].rows.length === 4);
  const html = o.groupsHtml(ag);
  check('出勤状況: 描画に部門見出し(その他は末尾)', html.indexOf('営業部') < html.indexOf('総務部') && html.indexOf('総務部') < html.indexOf('その他'));
  check('出勤状況: 退勤済みは退勤時刻を出す', html.includes('退勤 18:00'));
  check('出勤状況: 出勤者なしのメッセージ', o.groupsHtml([]).includes('該当する方はいません'));
  // メールアドレスを持たない手動追加メンバー(物流事業係の2名)は、氏名で出勤データと突き合わせる
  const orgManual = [{ dept: '物流事業係', members: [{ email: '', name: '松岡 謙次' }, { email: '', name: '荒井 正義' }] }];
  const manualItems = [it('', '荒井　正義'), it('', '松岡謙次', '17:00'), it('', '別 人'), it('x@x.com', '荒井 正義')];
  const mg = o.buildAttendanceGroups(orgManual, manualItems, {});
  const mtxt = mg.map(g => g.dept + ':' + g.rows.map(r => r.name).join('/')).join(' | ');
  check('メールなしの手動メンバーは、氏名で「物流事業係」に出る(空白の違いは無視)', mtxt === '物流事業係:松岡 謙次/荒井 正義 | その他:荒井 正義/別 人', mtxt);
  check('メールなしの名簿メンバーに、メールありの同姓同名は紐づけない', !mg[0].rows.some(r => r.it.email === 'x@x.com'));

  // 組織図(orgChart.js): 従業員の種類の数字(1〜4)と手入力の役職から、5階層の枠組みに振り分ける(2026-10-20・ユーザーが整理)
  //   吉村一建設側: 1=①会長・社長 / 2=②専務取締役 / 3=③室長・マネージャー・部長 / 4=④次長 / なし=⑤。ゆめすみか側: 1=③常務取締役 / 2=④マネージャー / それ以外=⑤
  const oc = load(['common.js', 'orgChart.js'], ['buildOrgChart', 'ORG_CHART_FRAME', 'orgChartPeopleForAdmin', 'orgHanMatch']);
  const P = (name, email, title = '', empType = '') => ({ name, email, title, empType, phone: '' });
  const ocOrg = {
    left: [
      { dept: '取締役会長', members: [P('友藤 昭弘', 'a@x.com', '取締役会長', '1')] }, { dept: '代表取締役', members: [P('友藤 忠昭', 'b@x.com', '代表取締役', '1')] },
      { dept: '総務部', members: [P('東 伸考', 'c@x.com', '専務取締役', '2'), P('総務 一', 'z1@x.com')] }, // 専務は、どの部門のグループにいても②(種類=2)
      { dept: '購買部', members: [P('靍谷 佳憲', 'd@x.com', '取締役部長', '3'), P('次長 太郎', 'e@x.com', '次長', '4'), P('主任 花子', 'f@x.com'), P('課長 一郎', 'g@x.com'), P('一般 次郎', 'h@x.com')] },
      { dept: '不動産部', members: [P('広沢 成男', 'i@x.com')] },
      { dept: '物流事業係', members: [P('荒井 正義', '')] }, { dept: '工務部(本社)', members: [P('工務 太郎', 'j@x.com', '部長', '3')] }
    ],
    right: [
      { dept: '常務取締役', members: [P('森下 直美', 'k@y.com', '常務取締役', '1')] }, { dept: 'マネージャー', members: [P('大平 国弘', 'l@y.com', 'マネージャー', '2')] },
      { dept: '福田/泉佐野展示場', members: [P('店 長', 'm@y.com'), P('平 社員', 'n@y.com'), P('三 番', 'o@y.com', '', '3')] }
    ],
    names: { 'k@y.com': '森下 直美' }
  };
  const ocManual = [
    { email: 'g@x.com', dept: '', title: '課長', sort: 0 }, { email: 'f@x.com', dept: '', title: '主任', sort: 0 },
    { email: 'k@y.com', dept: '不動産部', title: '次長(兼任)', sort: 0 }, { email: 'name:荒井正義', dept: '', title: '主任', sort: 0 },
    { email: 'm@y.com', dept: '', title: '店長', sort: 0 }, { email: 'd@x.com', dept: '', title: '無視される', sort: 0 }
  ];
  const ch = oc.buildOrgChart(ocOrg, ocManual);
  const colOf = n => ch.columns.find(c => c.name === n);
  check('組織図: ①(従業員の種類1)=会長・社長が1つの枠(会長が先)、②(種類2)=専務取締役', ch.l1.map(p => p.name).join() === '友藤 昭弘,友藤 忠昭' && ch.l2.map(p => p.name + ':' + p.title).join() === '東 伸考:専務取締役');
  check('組織図: ②の人は、いたグループ(総務部)の列には重ねて出さない', colOf('総務部').sections[0].members.map(m => m.name).join() === '総務 一' && colOf('総務部').l3.length === 0);
  check('組織図: 購買部の③は種類3(MS365の役職を表示)、④は種類4', colOf('購買部').l3.map(p => p.name + ':' + p.title).join() === '靍谷 佳憲:取締役部長' && colOf('購買部').l4.map(p => p.name).join() === '次長 太郎');
  check('組織図: ⑤(種類なし)は手入力の役職順(課長→主任→役職なし)', colOf('購買部').sections[0].members.map(m => m.name + ':' + m.title).join() === '課長 一郎:課長,主任 花子:主任,一般 次郎:');
  check('組織図: ゆめすみかは③=種類1(常務取締役)・④=種類2(マネージャー)、⑤は店長が先。種類3以降は⑤', colOf('㈱ゆめすみか').l3[0].name === '森下 直美' && colOf('㈱ゆめすみか').l3[0].title === '常務取締役' && colOf('㈱ゆめすみか').l4[0].name === '大平 国弘' && colOf('㈱ゆめすみか').sections[0].members.map(m => m.name).join() === '店 長,平 社員,三 番');
  check('組織図: 兼任(手入力で部門を指定)は、MS365のグループに無くても④に載る(手入力の行は役職の文字で判定)', colOf('不動産部').l4.map(p => p.name + ':' + p.title).join() === '森下 直美:次長(兼任)');
  check('組織図: メールの無い手動メンバー(荒井 正義)は氏名のキーで手入力の役職が付く。物流事業係などは工務部ではなく、独立した部門(sides)', ch.sides.find(c => c.name === '物流事業係').sections[0].members[0].title === '主任' && !JSON.stringify(colOf('工務部')).includes('荒井') && ch.sides.map(c => c.name).join() === 'エクステリア事業係,外壁・2×4事業課(㈱来夢エンジニア),物流事業係,フレミング大工');
  check('組織図: 工務部の部長(種類3)は③に載る', colOf('工務部').l3.map(p => p.name).join() === '工務 太郎');
  // 従業員の種類が無ければ、役職が「部長」でも⑤(種類で決める)。「次長(兼任)」など括弧つきの手入力は、兼任の追加行だけ④に載る
  const ch2 = oc.buildOrgChart({ left: [{ dept: '総務部', members: [P('部長 本人', 'p1@x.com', '部長'), P('代理 人', 'p2@x.com', '部長代理', '3')] }], right: [{ dept: '福田/泉佐野展示場', members: [P('代 理', 'q1@y.com', '店長代理'), P('店 長', 'q2@y.com', '店長'), P('係 長', 'q3@y.com', '係長')] }], names: {} }, []);
  check('組織図: 従業員の種類の記載なしは、役職が「部長」でも⑤(階層は種類の数字で決まる)', ch2.columns.find(c => c.name === '総務部').l3.map(p => p.name).join() === '代理 人' && ch2.columns.find(c => c.name === '総務部').sections[0].members.map(p => p.name).join() === '部長 本人');
  check('組織図: ⑤の順は 店長→係長→店長代理(「店長代理」が「店長」と同じ順位にならない)', ch2.columns.find(c => c.name === '㈱ゆめすみか').sections[0].members.map(m => m.title).join() === '店長,係長,店長代理');
  // 兼任の手入力の行(従業員の種類を持たない)は、役職の文字で③④を判定する。「部長代理」などは⑤
  const chAdd = oc.buildOrgChart({ left: [], right: [], names: { 'a@x.com': '甲', 'b@x.com': '乙', 'c@x.com': '丙' } }, [{ email: 'a@x.com', dept: '購買部', title: '部長(兼任)', sort: 0 }, { email: 'b@x.com', dept: '購買部', title: '部長代理', sort: 0 }, { email: 'c@x.com', dept: '購買部', title: '次長', sort: 0 }]);
  check('組織図: 兼任の追加行は、「部長(兼任)」=③・「次長」=④・「部長代理」=⑤', chAdd.columns.find(c => c.name === '購買部').l3.map(p => p.name).join() === '甲' && chAdd.columns.find(c => c.name === '購買部').l4.map(p => p.name).join() === '丙' && chAdd.columns.find(c => c.name === '購買部').sections[0].members.map(p => p.name).join() === '乙');

  // グループに入っていない専務取締役(種類2)・常務取締役(ゆめすみか。種類1)も、会社別の全員の一覧(org.users)から拾う
  const chU = oc.buildOrgChart({ left: [{ dept: '購買部', members: [P('購買 一', 'z@x.com')] }], right: [{ dept: '福田/泉佐野展示場', members: [P('店 長', 'm@y.com')] }], names: {},
    users: { left: [P('東 伸考', 'c@x.com', '専務取締役', '2'), P('購買 一', 'z@x.com')], right: [P('森下 直美', 'k@y.com', '常務取締役', '1'), P('大平 国弘', 'l@y.com', 'マネージャー', '2'), P('店 長', 'm@y.com')] } }, []);
  check('組織図: どのグループにも入っていない専務取締役(種類2)も②に出る', chU.l2.map(p => p.name + ':' + p.title).join() === '東 伸考:専務取締役');
  check('組織図: どのグループにも入っていないゆめすみかの種類1・2も③④に出る', chU.columns.find(c => c.name === '㈱ゆめすみか').l3.map(p => p.name).join() === '森下 直美' && chU.columns.find(c => c.name === '㈱ゆめすみか').l4.map(p => p.name).join() === '大平 国弘' && chU.columns.find(c => c.name === '購買部').sections[0].members.map(m => m.name).join() === '購買 一');

  // 工務部: 従業員の種類(3以上)が2種類以上あれば、小さい数字=③部長・次の数字=④次長に分ける(番号が3・4でなくても)
  const chK = oc.buildOrgChart({ left: [{ dept: '工務部(本社)', members: [P('千葉 由樹', 'k1@x.com', '部長', '3'), P('佐藤 末明', 'k2@x.com', '次長', '5'), P('本社 一', 'k3@x.com')] }, { dept: '工務部(平野)', members: [P('平野 二', 'k4@x.com', '', '7')] }], right: [], names: {} }, []);
  const kk = chK.columns.find(c => c.name === '工務部');
  check('組織図: 工務部は、従業員の種類の小さい数字=③部長、次の数字=④次長に分かれる(同じ枠に入らない)', kk.l3.map(p => p.name).join() === '千葉 由樹' && kk.l4.map(p => p.name).join() === '佐藤 末明' && kk.sections.flatMap(s => s.members).map(m => m.name).sort().join() === ['本社 一', '平野 二'].sort().join());
  const kk2 = oc.buildOrgChart({ left: [{ dept: '工務部(本社)', members: [P('次長 のみ', 'k5@x.com', '次長', '4')] }], right: [], names: {} }, []).columns.find(c => c.name === '工務部');
  const kk3 = oc.buildOrgChart({ left: [{ dept: '工務部(本社)', members: [P('千葉 由樹', 'k6@x.com', '部長', '3'), P('佐藤 末明', 'k7@x.com', '次長', '3')] }], right: [], names: {} }, []).columns.find(c => c.name === '工務部');
  check('組織図: 工務部は、部長と次長の種類の数字が同じでも、役職が「次長」なら④に分かれる', kk3.l3.map(p => p.name).join() === '千葉 由樹' && kk3.l4.map(p => p.name).join() === '佐藤 末明');
  check('組織図: 工務部に種類が1つだけのときは、従来どおり(4=④次長。③にはしない)', kk2.l3.length === 0 && kk2.l4.map(p => p.name).join() === '次長 のみ');

  // 兼任の追加で区分を指定: 「部門名/区分名」の dept は、その区分に載る(指定なしは先頭の区分)
  const chSec = oc.buildOrgChart({ left: [], right: [{ dept: '福田/泉佐野展示場', members: [P('福田 一', 'f1@y.com')] }, { dept: '設計', members: [P('設計 一', 'd1@y.com')] }], names: { 'x1@x.com': '兼任 甲', 'x2@x.com': '兼任 乙', 'x3@x.com': '兼任 丙' } },
    [{ email: 'x1@x.com', dept: '㈱ゆめすみか/設計', title: '設計(兼)', sort: 0 }, { email: 'x2@x.com', dept: '㈱ゆめすみか', title: '店長(兼)', sort: 0 }, { email: 'x3@x.com', dept: '㈱ゆめすみか/存在しない区分', title: '主任(兼)', sort: 0 }]);
  const ymSec = chSec.columns.find(c => c.name === '㈱ゆめすみか').sections;
  check('組織図: 兼任の追加で区分を指定すると、その区分(ゆめすみかの設計)に載る・指定なしや存在しない区分は先頭の区分', ymSec.find(s => s.label === '設計').members.map(m => m.name).join() === '兼任 甲,設計 一' && ymSec.find(s => s.label === '福田/泉佐野展示場').members.map(m => m.name).sort().join() === ['福田 一', '兼任 乙', '兼任 丙'].sort().join());

  // 兼任の追加で選ぶ「MS365のグループ」と、組織図の部門・区分の対応(社員名簿のグループがすべて含まれる)
  { // 班(2026-10-26): 「部署グループのアドレスの@より前 + -han」で始まるグループ。親の区分のすぐ右の区分になり、親の一覧からは外れる。従業員の種類は見ない
    const parents = [{ label: '工務部(本社)', groupMail: 'koumu_1@yoshimuraichi.com' }, { label: '工務部(平野)', groupMail: 'koumu_2@yoshimuraichi.com' }];
    const hm = oc.orgHanMatch([{ mail: 'koumu_1-han2@yoshimuraichi.com', displayName: '2班' }, { mail: 'koumu_1-han1@yoshimuraichi.com', displayName: '1班' }, { mail: 'koumu_2-han1@yoshimuraichi.com', displayName: ' 平野1班 ' }, { mail: 'koumu_1@yoshimuraichi.com', displayName: '本社' }, { mail: 'koumu_1-han1@other.com', displayName: '他' }, { mail: 'koumu_10-han1@yoshimuraichi.com', displayName: '別' }, { mail: 'sekkei-han1@yoshimuraichi.com', displayName: '設計' }, { mail: '', displayName: 'メールなし' }], parents);
    check('組織図の班: 部署グループのアドレス+-hanで始まるグループだけを班として見つける(同じドメインのみ・親のグループ自身や前半が違うものは対象外)・アドレス順・表示名が枠の名前', hm.map(h => h.parent + ':' + h.label).join() === '工務部(本社):1班,工務部(本社):2班,工務部(平野):平野1班', JSON.stringify(hm));
    const Pm = (name, email, empType, title) => ({ name, email, title: title || '', empType: empType || '', phone: '' });
    const hOrg = { left: [{ dept: '工務部(本社)', members: [Pm('甲', 'a@x.com'), Pm('乙', 'b@x.com', '3'), Pm('丙', 'c@x.com')] }, { dept: '工務部(平野)', members: [Pm('丁', 'd@x.com')] }], right: [], names: {}, users: { left: [Pm('戊', 'z@x.com')], right: [] },
      han: [{ parent: '工務部(本社)', label: '1班', emails: ['b@x.com', 'z@x.com'] }, { parent: '工務部(本社)', label: '2班', emails: ['c@x.com'] }] };
    const hc = oc.buildOrgChart(hOrg, [{ email: 'a@x.com', dept: '工務部/2班', title: '', sort: 0 }]).columns.find(c => c.name === '工務部');
    check('組織図の班: 班は親の区分(本社)のすぐ右に並び(本社・1班・2班・平野・西宮)、班の人は親の一覧から外れる。親のグループにいない人も班に載る', hc.sections.map(x => x.label).join() === '本社,1班,2班,平野,西宮' && hc.sections[0].members.map(m => m.name).join() === '甲' && hc.sections[1].members.map(m => m.name).join() === '乙,戊' && hc.sections[2].members.map(m => m.name).join() === '丙', JSON.stringify(hc.sections.map(x => [x.label, x.members.map(m => m.name)])));
    check('組織図の班: 班の人は従業員の種類を見ない(種類3でも③に上がらず、班の一覧に載る)。同じ人は1回だけ(兼任の追加が班の区分でも、すでに載っていれば重ねない)', hc.l3.length === 0 && hc.sections.flatMap(x => x.members).filter(m => m.name === '甲').length === 1);
    const hc0 = oc.buildOrgChart({ ...hOrg, han: undefined }, []).columns.find(c => c.name === '工務部');
    check('組織図の班: 班が無ければ、これまでどおり(班の区分なし・種類3は③)', hc0.sections.map(x => x.label).join() === '本社,平野,西宮' && hc0.l3.map(m => m.name).join() === '乙');
  }
  { // 人数(2026-10-26): 部門=③④⑤の全員(部長・次長も)+補足(person=1・count=人数)。兼任は数えない。工務事務は単独。班は区分として独立(部門の合計には含める)。会長・社長・専務は数えない
    const Pn = (name, email, empType, title) => ({ name, email, title: title || '', empType: empType || '', phone: '' });
    const cOrg = { left: [
      { dept: '会長', members: [Pn('会長', 'ch@x.com', '1', '会長')] },
      { dept: '購買部', members: [Pn('部長', 'b1@x.com', '3', '部長'), Pn('次長', 'b2@x.com', '4', '次長'), Pn('甲', 'b3@x.com'), Pn('乙', 'b4@x.com')] },
      { dept: '工務部(本社)', members: [Pn('本1', 'k1@x.com'), Pn('本2', 'k2@x.com'), Pn('班1', 'k3@x.com'), Pn('事務', 'k4@x.com', '', '工務事務')] }
    ], right: [], names: {}, users: { left: [], right: [] },
    han: [{ parent: '工務部(本社)', label: '1班', emails: ['k3@x.com'] }],
    extras: [{ id: 1, dept: 'フレミング大工', kind: 'person', title: 'リーダー', name: '岸上大介', count: 0, sort: 1 }, { id: 2, dept: 'フレミング大工', kind: 'person', title: 'リーダー', name: '近藤正明', count: 0, sort: 2 }, { id: 3, dept: 'フレミング大工', kind: 'count', title: 'フィリピン', count: 3, sort: 3 }, { id: 4, dept: '設計企画部', kind: 'count', title: 'フィリピンCADセンター', count: 3, sort: 1 }] };
    const cc = oc.buildOrgChart(cOrg, [{ email: 'b3@x.com', dept: '購買部', title: '係長(兼任)', sort: 0 }, { email: 'z9@x.com', dept: '購買部', title: '次長(兼任)', sort: 0 }]);
    const col = n => cc.columns.find(c => c.name === n), side = n => cc.sides.find(c => c.name === n);
    check('組織図の人数: 部門=部長・次長・一覧の人(購買部=部長・次長・乙の3。役職に(兼任)の注記がある甲・兼任の追加行は数えない)', col('購買部').count === 3, String(col('購買部').count));
    check('組織図の人数: 班は区分として独立して数え(1班=1)、部門の合計には含める(工務部=本社2+班1=3。工務事務は別)。工務事務は単独(1)', col('工務部').sections.find(s => s.label === '本社').count === 2 && col('工務部').sections.find(s => s.label === '1班').count === 1 && col('工務部').count === 3 && cc.jimu.count === 1, JSON.stringify([col('工務部').count, cc.jimu.count]));
    check('組織図の人数: 補足は部門の人数に足す(フレミング大工=リーダー2+フィリピン3=5。設計企画部=0+3=3)。補足行は一番下・手動の人は役職+氏名', side('フレミング大工').count === 5 && col('設計企画部').count === 3 && side('フレミング大工').sections[0].members.map(m => m.extra === 'count' ? m.title + m.count : m.title + m.name).join() === 'リーダー岸上大介,リーダー近藤正明,フィリピン3', JSON.stringify(side('フレミング大工').sections[0].members));
    check('組織図の人数: 全体の合計=全部門+工務事務+補足+会長・社長・専務取締役(部門の人数には入れない)', cc.total === cc.columns.reduce((n, c) => n + c.count, 0) + cc.sides.reduce((n, c) => n + c.count, 0) + cc.jimu.count + cc.l1.length + cc.l2.length && cc.total === 3 + 3 + 3 + 5 + 1 + 1, String(cc.total));
    const jx = oc.buildOrgChart({ ...cOrg, extras: [{ id: 9, dept: '購買部', kind: 'count', title: '工務事務', count: 4, sort: 1 }] }, []);
    check('組織図の補足: 行の名前が「工務事務」の補足行は、工務事務の箱に入らず、部門の枠の補足行のまま(人数に足される)', jx.jimu.count === 1 && jx.columns.find(c => c.name === '購買部').count === 4 + 4 && jx.columns.find(c => c.name === '購買部').sections.flatMap(x => x.members).some(m => m.extra === 'count' && m.count === 4), JSON.stringify([jx.jimu.count, jx.columns.find(c => c.name === '購買部').count]));
    const noEx = oc.buildOrgChart({ ...cOrg, extras: undefined, han: undefined }, []);
    check('組織図の補足: 補足が無ければ、補足行のみの部門は空のまま(これまでどおり)。管理画面の役職一覧には補足行を出さない', noEx.sides.find(c => c.name === 'フレミング大工').count === 0 && oc.orgChartPeopleForAdmin(cOrg, []).every(r => !String(r.key).startsWith('extra:')));
  }
  { // 区分の名前の変更(福田展示場→福田/泉佐野展示場。2026-10-26): 旧い名前で保存された手入力の行(兼任)も、新しい名前の区分に載る。新しい名前で保存した行も載る
    const Pa = (name, email) => ({ name, email, title: '', empType: '', phone: '' });
    const aOrg = { left: [], right: [{ dept: '福田/泉佐野展示場', members: [Pa('福一', 'f1@x.com')] }, { dept: '設計', members: [Pa('設一', 's1@x.com')] }], names: { 'o1@x.com': '旧名の兼任', 'n1@x.com': '新名の兼任' }, users: { left: [], right: [] } };
    const aCol = oc.buildOrgChart(aOrg, [{ email: 'o1@x.com', dept: '㈱ゆめすみか/福田展示場', title: '店長(兼任)', sort: 0 }, { email: 'n1@x.com', dept: '㈱ゆめすみか/福田/泉佐野展示場', title: '係長(兼任)', sort: 0 }]).columns.find(c => c.name === '㈱ゆめすみか');
    const fk = aCol.sections.find(x => x.label === '福田/泉佐野展示場');
    check('組織図: 区分名「福田/泉佐野展示場」(スラッシュを含む)に、新旧どちらの名前で保存した兼任の行も載る(他の区分には載らない)', !!fk && fk.members.map(m => m.name).sort().join() === '新名の兼任,旧名の兼任,福一' && aCol.sections.find(x => x.label === '設計').members.map(m => m.name).join() === '設一', JSON.stringify(aCol.sections.map(x => [x.label, x.members.map(m => m.name)])));
  }
  const ocAll = load(['common.js', 'roomsData.js', 'orgData.js', 'orgChart.js'], ['orgChartGroupChoices', 'LEFT_GROUPS', 'YUMESUMIKA_GROUPS']);
  const gch = ocAll.orgChartGroupChoices();
  const gmap = Object.fromEntries(gch.map(c => [c.label, c.dept]));
  check('組織図: 兼任の追加で選ぶMS365のグループは、社員名簿のグループ(吉村一建設14+ゆめすみか7)をすべて含み、部門・区分に対応づく', [...ocAll.LEFT_GROUPS, ...ocAll.YUMESUMIKA_GROUPS].every(g => gmap[g.label]) && gch.length === 21, gch.length + ' ' + [...ocAll.LEFT_GROUPS, ...ocAll.YUMESUMIKA_GROUPS].filter(g => !gmap[g.label]).map(g => g.label).join());
  check('組織図: グループ→部門/区分(設計→㈱ゆめすみか/設計・工務部(平野)→工務部/平野・購買部→購買部・来夢エンジニア→事業課)', gmap['設計'] === '㈱ゆめすみか/設計' && gmap['工務部(平野)'] === '工務部/平野' && gmap['購買部'] === '購買部' && gmap['来夢エンジニア'] === '外壁・2×4事業課(㈱来夢エンジニア)');

  // ⑤の並びは、手入力の表示順の小さい順(役職に関係なく)。役職が空でも表示順だけの行で並べられる。同じ表示順なら役職の順
  const chSort = oc.buildOrgChart({ left: [{ dept: '購買部', members: [P('甲 一', 's1@x.com'), P('乙 二', 's2@x.com'), P('丙 三', 's3@x.com'), P('丁 四', 's4@x.com'), P('戊 五', 's5@x.com', '主任')] }], right: [], names: {} },
    [{ email: 's1@x.com', dept: '', title: '', sort: 3 }, { email: 's2@x.com', dept: '', title: '課長', sort: 2 }, { email: 's3@x.com', dept: '', title: '', sort: 1 }]);
  check('組織図: ⑤は表示順の小さい順(役職が空の人も)。表示順なし(0)は一番下(2026-11-05変更)で、同じ0の中は役職の順→名簿の順。役職が空の行はMS365の役職を消さない', chSort.columns.find(c => c.name === '購買部').sections[0].members.map(m => m.name).join() === '丙 三,乙 二,甲 一,戊 五,丁 四' && chSort.columns.find(c => c.name === '購買部').sections[0].members[3].title === '主任');

  const ocS = load(['orgChart.js'], ['orgSortKey']);
  check('組織図: 表示順の値 — 1以上はそのまま、0・空・文字列・負の数・null は「数字なし」(同じ値の一番下)', ocS.orgSortKey(3) === 3 && ocS.orgSortKey('2') === 2 && [0, '', 'x', -1, null, undefined, NaN].every(v => ocS.orgSortKey(v) === ocS.orgSortKey(0) && ocS.orgSortKey(v) > 9999));

  // 工務事務: 役職(手入力またはMS365)が「工務事務」の人は、本来の箱の一覧から外し、1つの箱(chart.jimu)にまとめる
  const jOrg = { left: [{ dept: 'カスタマーサポート室', members: [P('CS 一', 'j1@x.com'), P('CS 二', 'j2@x.com')] }, { dept: 'リフォーム部', members: [P('リ 一', 'j3@x.com', '工務事務')] }, { dept: '工務部(本社)', members: [P('工 一', 'j4@x.com'), P('工 二', 'j5@x.com')] }, { dept: '購買部', members: [P('購 一', 'j6@x.com')] }], right: [], names: {} };
  const jManual = [{ email: 'j1@x.com', dept: '', title: '工務事務', sort: 2 }, { email: 'j4@x.com', dept: '', title: '工務事務', sort: 1 }, { email: 'j5@x.com', dept: '', title: '事務員', sort: 0 }, { email: 'j6@x.com', dept: '', title: '工務事務', sort: 0 }];
  const chJ = oc.buildOrgChart(jOrg, jManual);
  check('組織図: 工務事務の人(手入力・MS365の役職)は、1つの箱にまとまり、並びは表示順の小さい順', chJ.jimu.name === '工務事務' && chJ.jimu.members.map(m => m.name).join() === '工 一,CS 一,リ 一,購 一' && chJ.jimu.parents.join() === 'カスタマーサポート室,リフォーム部,工務部');
  check('組織図: 工務事務の人は、本来の箱(⑤の一覧)から外れる。「事務員」は区別せず役職として残る', chJ.columns.find(c => c.name === 'カスタマーサポート室').sections[0].members.map(m => m.name).join() === 'CS 二' && chJ.columns.find(c => c.name === 'リフォーム部').sections[0].members.length === 0 && chJ.columns.find(c => c.name === '工務部').sections[0].members.map(m => m.name + ':' + m.title).join() === '工 二:事務員' && chJ.columns.find(c => c.name === '購買部').sections[0].members.length === 0);
  { // 「工務事務 主任」(先頭が工務事務+空白)は箱に入り、箱の中で「主任」が氏名の横に出る。「工務事務課長」のように空白なしでは入らない
    const sOrg = { left: [{ dept: 'カスタマーサポート室', members: [P('主 一', 's1@x.com'), P('主 二', 's2@x.com'), P('主 三', 's3@x.com')] }], right: [], names: {} };
    const sMan = [{ email: 's1@x.com', dept: '', title: '工務事務 主任', sort: 0 }, { email: 's2@x.com', dept: '', title: '工務事務　係長', sort: 0 }, { email: 's3@x.com', dept: '', title: '工務事務課長', sort: 0 }];
    const chS = oc.buildOrgChart(sOrg, sMan);
    check('組織図: 「工務事務 主任」(半角・全角の空白)は工務事務の箱に入り、続く役職が出る。空白なしの「工務事務課長」は入らない', chS.jimu.members.map(m => m.name + ':' + m.jimuSub).join() === '主 一:主任,主 二:係長' && chS.columns.find(c => c.name === 'カスタマーサポート室').sections.flatMap(s => s.members).some(m => m.name === '主 三'), JSON.stringify(chS.jimu.members.map(m => m.name + ':' + m.jimuSub)));
  }
  check('組織図: 工務事務の人も、管理画面の役職の一覧に出る(役職を直せる)', oc.orgChartPeopleForAdmin(jOrg, jManual).filter(r => r.dept === '工務事務').length === 4);

  check('組織図: 管理画面用の一覧に、⑤の人と兼任が含まれる', oc.orgChartPeopleForAdmin(ocOrg, ocManual).some(r => r.dept === '購買部' && r.name === '課長 一郎') && oc.buildOrgChart({ left: [], right: [], names: {} }, []).columns.length === oc.ORG_CHART_FRAME.columns.length);

  // 年間カレンダー: shift_holiday は文字枠(ラベル)を赤で表示し、日付枠は色を付けない
  const w = load(['common.js', 'workCalendar.js'], ['dayLabelsHtml']);
  const sh = w.dayLabelsHtml([{ type: 'shift_holiday', team: '', label: '創立記念日' }]);
  check('shift_holiday: 文字枠が赤(背景#d64545・白文字)', sh.includes('background:#d64545') && sh.includes('color:#ffffff') && sh.includes('創立記念日'), sh.slice(0, 160));
  check('shift_holiday: 班があれば「A班 …」', w.dayLabelsHtml([{ type: 'shift_holiday', team: 'A', label: '特別休' }]).includes('A班 特別休'));
  check('shift_holiday: labelが空なら「休日」', w.dayLabelsHtml([{ type: 'shift_holiday', team: '', label: '' }]).includes('>休日<'));
  check('shift_holiday: 他の種類(祝日)の見た目は変わらない', !w.dayLabelsHtml([{ type: 'holiday', team: '', label: '祝日' }]).includes('#d64545'));
  // 予約者・出席者の名前を「姓 名」にする(2026-11-05。common.js の resolveFullNames)
  {
    const calls = [];
    const ctx2 = vm.createContext({
      console: { error() {}, log: console.log }, setTimeout, clearTimeout, Promise, Date, Intl, TextEncoder,
      window: { addEventListener() {} },
      document: { addEventListener() {}, querySelector: () => null, querySelectorAll: () => [], getElementById: () => null },
      Auth: { mode: 'entra', init: () => new Promise(() => {}), getGraphToken: async () => 't' },
      fetch: async (url, opt) => {
        const reqs = JSON.parse(opt.body).requests; calls.push(reqs.map(r => r.url));
        const byUrl = { 'a@x.com': [200, { surname: '山田', givenName: '太郎' }], 'b@x.com': [200, { surname: '佐藤', givenName: '' }], 'c@x.com': [404, {}], 'd@x.com': [429, {}] };
        return { ok: true, status: 200, json: async () => ({ responses: reqs.map(r => { const k = decodeURIComponent(r.url.split('/users/')[1].split('?')[0]); const [status, body] = byUrl[k] || [404, {}]; return { id: r.id, status, body }; }) }) };
      }
    });
    vm.runInContext(fs.readFileSync(path.join(ROOT, 'public', 'js', 'common.js'), 'utf8'), ctx2, { filename: 'common.js' });
    vm.runInContext('globalThis.resolveFullNames = resolveFullNames; globalThis.applyOrganizerFullNames = applyOrganizerFullNames;', ctx2);
    const m1 = await ctx2.resolveFullNames(['A@x.com', 'b@x.com', 'c@x.com', 'd@x.com', '', null]);
    check('姓名: 姓・名が揃う人だけ「姓 名」になる(メールは大文字小文字を区別しない)。姓か名が空・MS365に居ない・429の人は入らない', m1.size === 1 && m1.get('a@x.com') === '山田 太郎', JSON.stringify([...m1]));
    const before = calls.length;
    const m2 = await ctx2.resolveFullNames(['a@x.com', 'b@x.com', 'c@x.com', 'd@x.com']);
    check('姓名: 取得済み(見つからない人を含む)は再取得しない。429の人だけ再取得する', m2.get('a@x.com') === '山田 太郎' && calls.length === before + 1 && calls[before].length === 1 && calls[before][0].includes('d%40x.com'), JSON.stringify(calls.slice(before)));
    const many = Array.from({ length: 45 }, (_, i) => `u${i}@x.com`);
    const callsBefore = calls.length;
    await ctx2.resolveFullNames(many);
    check('姓名: 20件ずつ$batchにまとめて取得する(45人=3回)', calls.length - callsBefore === 3 && calls[callsBefore].length === 20 && calls[callsBefore + 2].length === 5);
    const map = { r1: [{ organizer: '表示名A', organizerEmail: 'a@x.com' }, { organizer: '表示名B', organizerEmail: 'b@x.com' }], r2: null };
    await ctx2.applyOrganizerFullNames(map);
    check('姓名: 予約者は「姓 名」に置き換わり、取得できない人は表示名のまま。取得失敗(null)の会議室があっても落ちない', map.r1[0].organizer === '山田 太郎' && map.r1[1].organizer === '表示名B' && map.r2 === null);
    ctx2.Auth.mode = 'dev';
    check('姓名: devモードでは何も取得しない', (await ctx2.resolveFullNames(['zz@x.com'])).size === 0);
  }

  // ---- 複数の日程(連続した日・繰り返し。recurrence.js。2026-11-17・ユーザー指示) ----
  {
    const rc = load(['recurrence.js'], ['expandOccurrences', 'buildRecurrence', 'findRangeConflicts', 'addMonthsISO', 'addDaysISO', 'nthOfMonth']);
    const ex = o => rc.expandOccurrences({ endMode: 'date', ...o });
    check('日程: 2か月後の同じ日(月末は末日に丸める)', rc.addMonthsISO('2026-11-20', 2) === '2027-01-20' && rc.addMonthsISO('2026-12-31', 2) === '2027-02-28' && rc.addMonthsISO('2026-12-29', 2) === '2027-02-28');
    const d1 = ex({ start: '2026-11-20', kind: 'daily', endDate: '2026-11-22' });
    check('日程: 毎日(3日間)=11/20・21・22', d1.dates.join() === '2026-11-20,2026-11-21,2026-11-22' && !d1.error, JSON.stringify(d1));
    const d2 = ex({ start: '2026-11-20', kind: 'daily', weekdaysOnly: true, endDate: '2026-11-30' });
    check('日程: 毎日(平日だけ)は土日を除く(11/20金・23月〜27金・30月)', d2.dates.join() === '2026-11-20,2026-11-23,2026-11-24,2026-11-25,2026-11-26,2026-11-27,2026-11-30', d2.dates.join());
    const d3 = ex({ start: '2026-11-20', kind: 'weekly', weekdays: [1, 3], endDate: '2026-12-02' });
    check('日程: 毎週(月・水)。開始日(金)が当たらなくても、最初の該当日から', d3.dates.join() === '2026-11-23,2026-11-25,2026-11-30,2026-12-02', d3.dates.join());
    const d4 = rc.expandOccurrences({ start: '2026-11-02', kind: 'weekly', weekdays: [1], endMode: 'count', count: 4 });
    check('日程: 毎週(月)を4回', d4.dates.join() === '2026-11-02,2026-11-09,2026-11-16,2026-11-23', d4.dates.join());
    const d5 = ex({ start: '2026-11-20', kind: 'monthly', monthly: 'day', endDate: '2027-01-20' });
    check('日程: 毎月20日(2か月先まで)=11/20・12/20・1/20', d5.dates.join() === '2026-11-20,2026-12-20,2027-01-20', d5.dates.join());
    const d6 = ex({ start: '2026-11-11', kind: 'monthly', monthly: 'nth', endDate: '2027-01-11' });
    check('日程: 毎月 第2水曜(11/11は第2水曜)=11/11・12/9・1/13は範囲外', d6.dates.join() === '2026-11-11,2026-12-09' && rc.nthOfMonth('2026-11-11') === 2, d6.dates.join());
    check('日程: 終了日が2か月を超えるとエラー', /2か月以内/.test(ex({ start: '2026-11-20', kind: 'daily', endDate: '2027-01-21' }).error));
    check('日程: 終了日が開始日より前・未入力はエラー', /開始日以降/.test(ex({ start: '2026-11-20', kind: 'daily', endDate: '2026-11-19' }).error) && /終了日を入力/.test(ex({ start: '2026-11-20', kind: 'daily', endDate: '' }).error));
    check('日程: 回数が2か月に収まらないとエラー(毎月を4回)', /収まりません/.test(rc.expandOccurrences({ start: '2026-11-20', kind: 'monthly', monthly: 'day', endMode: 'count', count: 4 }).error));
    check('日程: 毎週で曜日が無い・回数0・29日以降の毎月◯日・第5曜日はエラー', /曜日を1つ/.test(ex({ start: '2026-11-20', kind: 'weekly', weekdays: [], endDate: '2026-11-30' }).error) && /回数/.test(rc.expandOccurrences({ start: '2026-11-20', kind: 'daily', endMode: 'count', count: 0 }).error) && /29/.test(ex({ start: '2026-11-30', kind: 'monthly', monthly: 'day', endDate: '2026-12-30' }).error) && /第5/.test(ex({ start: '2026-12-29', kind: 'monthly', monthly: 'nth', endDate: '2027-02-01' }).error));
    const rcr = rc.buildRecurrence({ start: '2026-11-23', kind: 'weekly', weekdays: [3, 1] }, ['2026-11-23', '2026-11-30']);
    check('日程: Graphの繰り返し(毎週・曜日はmonday,wednesday・開始日と終了日)', JSON.stringify(rcr) === JSON.stringify({ pattern: { type: 'weekly', interval: 1, daysOfWeek: ['monday', 'wednesday'], firstDayOfWeek: 'sunday' }, range: { type: 'endDate', startDate: '2026-11-23', endDate: '2026-11-30', recurrenceTimeZone: 'Tokyo Standard Time' } }), JSON.stringify(rcr));
    check('日程: Graphの繰り返し(毎日・平日だけ・毎月日・毎月第N曜日)', rc.buildRecurrence({ start: '2026-11-20', kind: 'daily' }, ['2026-11-20']).pattern.type === 'daily' && rc.buildRecurrence({ start: '2026-11-20', kind: 'daily', weekdaysOnly: true }, ['2026-11-20']).pattern.daysOfWeek.length === 5 && rc.buildRecurrence({ start: '2026-11-20', kind: 'monthly', monthly: 'day' }, ['2026-11-20']).pattern.dayOfMonth === 20 && JSON.stringify(rc.buildRecurrence({ start: '2026-11-11', kind: 'monthly', monthly: 'nth' }, ['2026-11-11']).pattern) === JSON.stringify({ type: 'relativeMonthly', interval: 1, daysOfWeek: ['wednesday'], index: 'second' }));
    const ivs = [{ date: '2026-11-20', start: '2026-11-20T10:00', end: '2026-11-20T11:00' }, { date: '2026-11-21', start: '2026-11-21T10:00', end: '2026-11-21T11:00' }];
    check('日程: 会議室の既存の予約と重なる回だけを返す(隣り合うだけ=終了と開始が同じ は重ならない)', rc.findRangeConflicts(ivs, [{ start: '2026-11-21T10:30', end: '2026-11-21T12:00' }, { start: '2026-11-20T11:00', end: '2026-11-20T12:00' }]).map(x => x.date).join() === '2026-11-21' && rc.findRangeConflicts(ivs, []).length === 0);
    check('日程: 連続した日(期間ずっと)は、途中の日をまたぐ予約とも重なる', rc.findRangeConflicts([{ date: '2026-11-20', start: '2026-11-20T09:00', end: '2026-11-22T17:00' }], [{ start: '2026-11-21T13:00', end: '2026-11-21T14:00' }]).length === 1);
  }
  process.exit(done() ? 1 : 0);
})().catch(e => { console.error('TEST ERROR', e); process.exit(2); });
