// SQLite(node:sqlite 標準モジュール)のスキーマ定義とシード
// 管理画面のコンテンツ(お知らせ・全社スケジュール・クイックリンク)と
// ユーザー作成の会議室予約を保存する。WALモード(webinputsystemと同方式)。
const { DatabaseSync } = require('node:sqlite');
const fs = require('fs');
const path = require('path');

const DATA_DIR = path.join(__dirname, '..', 'data');
const DB_PATH = path.join(DATA_DIR, 'portal.db');

function open() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const db = new DatabaseSync(DB_PATH);
  db.exec('PRAGMA journal_mode = WAL');
  migrate(db);
  // 本番は SEED_SAMPLE_DATA=false でサンプルを入れずに起動する(後で true にして再起動すれば、空のテーブルにだけ投入される)
  if (process.env.SEED_SAMPLE_DATA !== 'false') seed(db);
  return db;
}

function migrate(db) {
  // 打ち合わせの区分は、初めてテーブルを作るときだけ「初回」を入れる(管理画面で消したあとに復活させない)
  const kindsExisted = !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='meeting_kinds'").get();
  db.exec(`
    CREATE TABLE IF NOT EXISTS news (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      tag TEXT NOT NULL DEFAULT '',
      title TEXT NOT NULL DEFAULT '',
      date TEXT NOT NULL DEFAULT '',
      body TEXT NOT NULL DEFAULT ''
    );
    CREATE TABLE IF NOT EXISTS schedule (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      date TEXT NOT NULL DEFAULT '',
      title TEXT NOT NULL DEFAULT '',
      sub TEXT NOT NULL DEFAULT '',
      body TEXT NOT NULL DEFAULT ''
    );
    CREATE TABLE IF NOT EXISTS links (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      char TEXT NOT NULL DEFAULT '',
      label TEXT NOT NULL DEFAULT '',
      url TEXT NOT NULL DEFAULT ''
    );
    CREATE TABLE IF NOT EXISTS policies (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      char TEXT NOT NULL DEFAULT '',
      label TEXT NOT NULL DEFAULT '',
      url TEXT NOT NULL DEFAULT ''
    );
    -- 便利なツール(2026-11-07・ユーザー指示)。社内規程(policies)と同じ仕組みのトップのタイル+何ができるかの短い説明。
    -- 項目は管理画面で登録する(サンプルのシードは入れない)。description は50字まで(server.js の pickFields で切り詰め)
    CREATE TABLE IF NOT EXISTS tools (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      char TEXT NOT NULL DEFAULT '',
      label TEXT NOT NULL DEFAULT '',
      description TEXT NOT NULL DEFAULT '',
      url TEXT NOT NULL DEFAULT ''
    );
    CREATE TABLE IF NOT EXISTS bookings (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      room TEXT NOT NULL,
      date TEXT NOT NULL,            -- ISO 8601 (YYYY-MM-DD)
      start TEXT NOT NULL,           -- HH:MM
      end TEXT NOT NULL,             -- HH:MM
      title TEXT NOT NULL,
      content TEXT NOT NULL DEFAULT '', -- 内容(任意の自由記述。件名とは別枠)
      owner TEXT NOT NULL,           -- 主催者の表示名(表示用)
      owner_email TEXT NOT NULL DEFAULT '', -- 主催者の同一性判定はこちら(同姓同名対策。Entra移行後はUPN)
      members TEXT NOT NULL DEFAULT '[]', -- 社内メンバー JSON [{name, dept, email}]
      guests TEXT NOT NULL DEFAULT '',    -- 外部参加者(自由入力)
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_bookings_date ON bookings(date);
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      dept TEXT NOT NULL DEFAULT '',
      email TEXT NOT NULL DEFAULT ''
    );
    CREATE TABLE IF NOT EXISTS user_layouts (
      email TEXT PRIMARY KEY,        -- ユーザーの同一性はメールで判定(bookingsと同方式)
      layout TEXT NOT NULL,          -- JSON { left: [sectionId...], right: [sectionId...] }
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS attachments (
      id TEXT PRIMARY KEY,           -- ランダムID(UUID)。保存ファイル名も同じ(元のファイル名は使わない)
      kind TEXT NOT NULL,            -- 'news'(お知らせ) | 'schedule'(全社スケジュール) | 'guide'(システム案内。2026-10-20)
      item_id INTEGER NOT NULL,      -- 添付先の news.id / schedule.id / guide.id
      original_name TEXT NOT NULL,   -- 表示・ダウンロード時のファイル名
      size INTEGER NOT NULL,
      mime TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_attachments_item ON attachments(kind, item_id);
    -- システム案内(案B)の記事(2026-10-20)。分野(cat)・種類(kind)の許容値はサーバー側(server.js の GUIDE_CATS / GUIDE_KINDS)で正規化する(CHECK制約は他のテーブルと同じく付けない)
    CREATE TABLE IF NOT EXISTS guide (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      cat TEXT NOT NULL DEFAULT '',          -- 分野: pc | network | m365 | jinjer | apply
      kind TEXT NOT NULL DEFAULT '手順',     -- 種類: 手順 | FAQ | 申請 | お知らせ
      title TEXT NOT NULL DEFAULT '',
      updated TEXT NOT NULL DEFAULT '',      -- ISO 8601 (YYYY-MM-DD)。保存時に空なら当日(日本時間)
      popular TEXT NOT NULL DEFAULT '',      -- '' | '1'(「よくある困りごと」に表示)
      body TEXT NOT NULL DEFAULT ''          -- 本文(20000字まで)
    );
    -- 添付ファイルから取り出した検索用の文字(2026-10-20)。正は元ファイル(data/uploads/<UUID>)で、このテーブルは再生成できる派生データ。
    -- 添付を消すとき(DELETE /api/attachments/:id・記事の削除)にアプリ側で一緒に消す(FKは使わない既存方針)。閲覧範囲は元の添付と同じ(サインイン済み全社員)
    -- 組織図の役職(2026-10-20)。MS365に無い「課長以下の役職」と「兼任」の手入力(組織図ページの補完データ。正のマスターは人・部門・上位役職=Entra ID)。
    -- email: 小文字のメールアドレス。メールを持たない手動メンバー(社員名簿の MANUAL_MEMBERS)は 'name:'+氏名(NFKC・空白除去)。dept: 組織図の部門名('' は部門を問わない既定)
    -- 表示の優先順: ①dept指定の行(兼任など) ②MS365の役職 ③dept=''の行(MS365に役職が無い人)
    CREATE TABLE IF NOT EXISTS orgchart_titles (
      email TEXT NOT NULL,
      dept TEXT NOT NULL DEFAULT '',
      title TEXT NOT NULL,                   -- 30字まで。例: 課長・係長・主任・次長(兼任)。空文字も可(表示順だけを指定する行。2026-10-21)
      sort INTEGER NOT NULL DEFAULT 0,       -- ⑤の表示順(小さい順。役職に関係なく。0=指定なしで先頭側・同じ値の中は役職の順→名簿の順)
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      PRIMARY KEY (email, dept)
    );
    -- 組織図の補足(2026-10-26・ユーザー依頼)。管理画面で入力する「手動で載せる人」と「人数だけの行」。組織図ページだけが使う(社員名簿・出勤状況には出ない)。
    -- dept: 組織図の部門名(ORG_CHART_FRAME の部門名。例: フレミング大工)。kind: 'person'(役職+氏名。人数は1) | 'count'(「フィリピン 3名」のような行。人数は count)
    -- 部門の枠の一番下に、sort の順(同じなら id 順)で並べる。部門の人数(見出しの数字)には、person は1・count は count を足す
    CREATE TABLE IF NOT EXISTS orgchart_extras (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      dept TEXT NOT NULL,
      kind TEXT NOT NULL,
      title TEXT NOT NULL DEFAULT '',        -- person: 役職(例: リーダー) / count: 行の名前(例: フィリピン)。30字まで
      name TEXT NOT NULL DEFAULT '',         -- person: 氏名(30字まで) / count: 空
      count INTEGER NOT NULL DEFAULT 0,      -- count: 人数(0〜9999) / person: 0
      sort INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    -- 打ち合わせの区分(2026-10-30・ユーザー依頼)。予定の作成・変更画面のプルダウンの選択肢。管理画面で登録する。選んだ区分は、Outlook(Exchange)の予定の分類項目(categories)に、label の文字のまま保存する
    -- label: 30字まで・重複なし(Outlook の分類項目名になる)。sort: 表示順(小さい順)
    CREATE TABLE IF NOT EXISTS meeting_kinds (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      label TEXT NOT NULL UNIQUE,
      sort INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS attachment_texts (
      attachment_id TEXT PRIMARY KEY,        -- attachments.id と同じUUID
      text TEXT NOT NULL DEFAULT '',         -- NFKC正規化済み・最大30万字。status が ok 以外は空
      status TEXT NOT NULL,                  -- 'ok' | 'empty'(文字なし。スキャン画像のPDFなど) | 'failed' | 'unsupported'(画像など)
      version INTEGER NOT NULL DEFAULT 1,    -- 抽出・正規化のルールの版(変えたら再抽出の対象を見分けるため)
      extracted_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS user_tile_orders (
      email TEXT NOT NULL,           -- ユーザーの同一性はメールで判定(user_layoutsと同方式)
      kind TEXT NOT NULL,            -- 'links'(業務システムリンク) | 'policies'(社内規程) | 'tools'(便利なツール)
      item_ids TEXT NOT NULL,        -- JSON [id, ...] メンバー個人の並び順(未保存の項目は末尾に出る)
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      PRIMARY KEY (email, kind)
    );
    CREATE TABLE IF NOT EXISTS user_links (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      email TEXT NOT NULL,           -- 持ち主(ユーザーの同一性はメールで判定。本人にしか見せない)
      label TEXT NOT NULL,           -- 名称(30字まで)
      url TEXT NOT NULL,             -- http(s)のみ(500字まで)
      char TEXT NOT NULL DEFAULT '', -- タイルの頭文字(2字まで)
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_user_links_email ON user_links(email);
    CREATE TABLE IF NOT EXISTS shift_teams (
      email TEXT PRIMARY KEY,
      calendar_group TEXT NOT NULL,  -- 'sunday_off' | 'wednesday_off'
      team TEXT NOT NULL             -- 'A' | 'B' | 'C'
    );
    CREATE TABLE IF NOT EXISTS work_calendar (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      date TEXT NOT NULL,              -- ISO 8601 (YYYY-MM-DD)
      calendar_group TEXT NOT NULL,    -- 'sunday_off' | 'wednesday_off'
      team TEXT NOT NULL DEFAULT '',   -- '' (全員対象: 祝日・行事) | 'A' | 'B' | 'C'
      type TEXT NOT NULL,              -- 'holiday' | 'holiday_1'(お盆・年末年始等。オレンジ表示) | 'event' | 'shift_work' | 'shift_off' | 'shift_holiday'(文字枠を赤で表示・日付枠は無色。2026-10-19)
      label TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_work_calendar_group_date ON work_calendar(calendar_group, date);
    CREATE TABLE IF NOT EXISTS shift_swaps (
      id             INTEGER PRIMARY KEY AUTOINCREMENT,
      date           TEXT NOT NULL,   -- ISO 8601 (YYYY-MM-DD)。その日1回だけの交代(ベースの班割当ては変えない)
      calendar_group TEXT NOT NULL,   -- 'sunday_off' | 'wednesday_off'
      email_out      TEXT NOT NULL,   -- 本来その日の出勤番だが、その日だけ休む人
      email_in       TEXT NOT NULL    -- その日だけ代わりに出勤する人
    );
    CREATE INDEX IF NOT EXISTS idx_shift_swaps_date_group ON shift_swaps(date, calendar_group);
    -- jinjer(人事システム)の休日休暇データのキャッシュ(2026-10-07)。取得はサーバーが定期実行/手動で行い、画面はここだけを読む。
    -- 休暇理由(reason)は取得しても保存しない(ユーザー指示: 詳細は不要)
    CREATE TABLE IF NOT EXISTS day_offs (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      date          TEXT NOT NULL,   -- ISO 8601 (YYYY-MM-DD)。対象日
      employee_id   TEXT NOT NULL,   -- jinjerの社員番号
      name          TEXT NOT NULL,   -- 職場氏名(姓 名)。取得できなければ社員番号
      kind          TEXT NOT NULL,   -- 休暇名(年次有休/振休/代休/特別休暇)
      span          TEXT NOT NULL,   -- 全日 / 午前半休 / 午後半休 / 半休 / 時間休 HH:MM-HH:MM
      status        TEXT NOT NULL,   -- 'pending'(申請中=未対応) | 'approved'(承認)。否認は保存しない
      synced_at     TEXT NOT NULL    -- 取得日時(ISO 8601, UTC)
    );
    CREATE INDEX IF NOT EXISTS idx_day_offs_date ON day_offs(date);
    -- jinjerの休暇・勤務予定から作る「本日の休み」(2026-11-02・ユーザー依頼。出勤状況の画面に出す)。今日の分だけ保持し、取り込みのたびに入れ替える(履歴は持たない)
    -- 休暇の理由・休暇名(年次有休など)は保存しない(氏名のみ)。kind: 'leave'(休暇)| 'holiday'(勤務予定が無い日=所定休日・祝日)。label: 画面に出す文字(休み/午前休/午後休/時間休…)
    CREATE TABLE IF NOT EXISTS attendance_offs (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      date        TEXT NOT NULL,   -- ISO 8601 (YYYY-MM-DD)。対象日(日本時間)
      employee_id TEXT NOT NULL,   -- jinjerの社員番号(画面には返さない)
      email       TEXT NOT NULL DEFAULT '', -- 社用メールアドレス(小文字)。MS365との紐づけキー。jinjerに未登録なら空
      name        TEXT NOT NULL DEFAULT '', -- jinjerの職場氏名(姓 名)。紐づけできない場合の表示用
      kind        TEXT NOT NULL,   -- 'leave' | 'holiday'
      label       TEXT NOT NULL,   -- 休み / 午前休 / 午後休 / 半休 / 時間休 HH:MM-HH:MM
      status      TEXT NOT NULL,   -- 'approved'(承認・休日) | 'pending'(休暇の申請中)。否認は保存しない
      synced_at   TEXT NOT NULL    -- 取得日時(ISO 8601, UTC)
    );
    CREATE INDEX IF NOT EXISTS idx_attendance_offs_date ON attendance_offs(date);
    CREATE TABLE IF NOT EXISTS attendance_offs_sync (
      id          INTEGER PRIMARY KEY CHECK (id = 1),
      target_date TEXT NOT NULL DEFAULT '',
      ok          INTEGER NOT NULL DEFAULT 0,
      message     TEXT NOT NULL DEFAULT '',
      run_at      TEXT NOT NULL DEFAULT '',
      ok_date     TEXT NOT NULL DEFAULT ''
    );
    -- jinjerの打刻データから作る「本日の出勤状況」(2026-10-17)。当日分だけ保持し、毎日リセット(前日以前は削除。履歴は持たない)
    CREATE TABLE IF NOT EXISTS attendance_today (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      date        TEXT NOT NULL,   -- ISO 8601 (YYYY-MM-DD)。対象日(日本時間)
      employee_id TEXT NOT NULL,   -- jinjerの社員番号
      email       TEXT NOT NULL,   -- 社用メールアドレス(小文字)。MS365との紐づけキー。jinjerに未登録なら空
      name        TEXT NOT NULL,   -- jinjerの職場氏名(姓 名)。画面ではMS365の氏名を優先し、これは紐づけできない場合の表示用
      attended    TEXT NOT NULL,   -- 出勤時刻 HH:MM
      left_at     TEXT NOT NULL DEFAULT '', -- 退勤時刻 HH:MM。空=退勤の打刻なし(出勤中として扱う)
      synced_at   TEXT NOT NULL    -- 取得日時(ISO 8601, UTC)
    );
    CREATE INDEX IF NOT EXISTS idx_attendance_today_date ON attendance_today(date);
    CREATE TABLE IF NOT EXISTS attendance_sync (
      id          INTEGER PRIMARY KEY CHECK (id = 1),
      target_date TEXT NOT NULL DEFAULT '',
      ok          INTEGER NOT NULL DEFAULT 0,
      message     TEXT NOT NULL DEFAULT '',
      run_at      TEXT NOT NULL DEFAULT '',
      ok_date     TEXT NOT NULL DEFAULT ''
    );
    -- 公休希望の申請(2026-11-18・ユーザー依頼 #230。src/holiday.js)。キー=MS365の従業員ID(employeeId。jinjerの社員番号と同じ値)
    -- 対象者(不動産部・ゆめすみか。kotaniは対象外)。管理者がMS365グループから取り込んで丸ごと入れ替える
    CREATE TABLE IF NOT EXISTS holiday_targets (
      employee_id TEXT PRIMARY KEY,           -- MS365の従業員ID(=jinjerの社員番号)
      email       TEXT NOT NULL UNIQUE,       -- 社用メールアドレス(小文字)。ログイン中の人との照合用
      name        TEXT NOT NULL DEFAULT '',   -- 氏名(姓 名)。表示・CSV用
      dept        TEXT NOT NULL DEFAULT '',   -- 所属(不動産部/ゆめすみか等)。並び順用
      synced_at   TEXT NOT NULL               -- 取り込み日時(ISO 8601, UTC)
    );
    -- 月ごとの休み日数と締め切り(管理者が登録。2027-01以降)
    CREATE TABLE IF NOT EXISTS holiday_quota (
      month    TEXT PRIMARY KEY,              -- YYYY-MM(暦の月)
      days     INTEGER NOT NULL,              -- その月の休み日数(全員共通)
      deadline TEXT NOT NULL DEFAULT ''       -- 締め切り日 YYYY-MM-DD(この日まで変更可)。空=締め切りなし
    );
    -- 申請された休みの日(1人1日1行。承認なし)
    CREATE TABLE IF NOT EXISTS holiday_requests (
      employee_id TEXT NOT NULL,
      date        TEXT NOT NULL,              -- ISO 8601 (YYYY-MM-DD)
      updated_at  TEXT NOT NULL,              -- 最終更新日時(ISO 8601, UTC)
      PRIMARY KEY (employee_id, date)
    );
    CREATE INDEX IF NOT EXISTS idx_holiday_requests_date ON holiday_requests(date);
    -- Bグループ(不動産部・ゆめすみか以外の全社員。2026-12-22・ユーザー依頼 #230の続き)。本人は入力しない。jinjer用CSVに「所」を入れるための名簿
    -- 管理者がMS365グループから取り込んで丸ごと入れ替える(holiday_targets とは別。ここに載っても公休希望の入力画面は使えない)
    CREATE TABLE IF NOT EXISTS holiday_b_members (
      employee_id TEXT PRIMARY KEY,           -- MS365の従業員ID(=jinjerの社員番号)
      email       TEXT NOT NULL UNIQUE,       -- 社用メールアドレス(小文字)。当番表(shift_teams)の班との照合用
      name        TEXT NOT NULL DEFAULT '',
      company     TEXT NOT NULL,              -- 'yoshimura'(吉村一建設) | 'laim'(来夢エンジニア)。CSVの出し分け用
      synced_at   TEXT NOT NULL
    );
    -- Bグループ全員に「所」を入れる日(祝日・会社の休み等。管理者がカレンダーで選ぶ)
    CREATE TABLE IF NOT EXISTS holiday_b_days (
      date TEXT PRIMARY KEY                   -- ISO 8601 (YYYY-MM-DD)
    );
    -- jinjer取込の実行状況(1行のみ id=1)
    CREATE TABLE IF NOT EXISTS day_offs_sync (
      id          INTEGER PRIMARY KEY CHECK (id = 1),
      target_date TEXT NOT NULL DEFAULT '',   -- 最後に取り込みを試みた対象日
      ok          INTEGER NOT NULL DEFAULT 0, -- 最後の実行が成功したか
      message     TEXT NOT NULL DEFAULT '',   -- 失敗時の理由(秘密情報は含めない)
      run_at      TEXT NOT NULL DEFAULT '',   -- 最後の実行日時(ISO 8601, UTC)
      ok_date     TEXT NOT NULL DEFAULT ''    -- 最後に成功した対象日(朝の自動実行の済み判定用)
    );
  `);
  if (!kindsExisted) db.prepare("INSERT OR IGNORE INTO meeting_kinds (label, sort) VALUES ('初回', 1)").run();
  // 既存DB向けの後方互換マイグレーション
  try { db.exec("ALTER TABLE bookings ADD COLUMN owner_email TEXT NOT NULL DEFAULT ''"); } catch { /* 追加済み */ }
  try { db.exec("ALTER TABLE bookings ADD COLUMN content TEXT NOT NULL DEFAULT ''"); } catch { /* 追加済み */ }
  // お知らせのトップ掲載期限(2026-08-21)。空文字は「期限なし=掲載日ベースの既定ルール」
  try { db.exec("ALTER TABLE news ADD COLUMN expires TEXT NOT NULL DEFAULT ''"); } catch { /* 追加済み */ }
  // お知らせの「トップの上に固定表示」(2026-10-13)。'1'=固定、空文字=通常。既存の行は通常(空文字)のまま
  try { db.exec("ALTER TABLE news ADD COLUMN pinned TEXT NOT NULL DEFAULT ''"); } catch { /* 追加済み */ }
  // 発信元(2026-12-21・ユーザー依頼): 登録した人の部署(登録時点の表示用文字列。変更では上書きしない)。空=表示しない
  try { db.exec("ALTER TABLE news ADD COLUMN owner TEXT NOT NULL DEFAULT ''"); } catch { /* 追加済み */ }

  // 全社スケジュールと年間カレンダーの連動(2026-10-06)。列の追加のみ(既存データは'both'/手入力扱いのまま)
  // calendar_scope: どの定休グループに表示するか 'both' | 'sunday_off' | 'wednesday_off'
  // source: 'csv'=年間カレンダーCSVの event 行から作られた項目 / ''=管理画面で手入力した項目
  try { db.exec("ALTER TABLE schedule ADD COLUMN calendar_scope TEXT NOT NULL DEFAULT 'both'"); } catch { /* 追加済み */ }
  try { db.exec("ALTER TABLE schedule ADD COLUMN source TEXT NOT NULL DEFAULT ''"); } catch { /* 追加済み */ }

  // 会議室マスタを実際のExchange会議室(5拠点33室)に変更した際のID移行(2026-08-20)。
  // 旧ダミー会議室IDのサンプル予約を、対応する実会議室IDへ付け替える(サンプルデータは削除しない方針のため)。
  // 冪等: 旧IDはもう新規生成されないので、該当行がなければ何もしない
  const ROOM_ID_MIGRATION = {
    a: 'hirano1', b: 'hirano2', hall: 'hirano4', ex: 'hirano5',
    os1: 'hanahaku1', os2: 'hanahaku2', osex: 'hanahaku4',
    sd1: 'nakamozu4', sd2: 'nakamozu2', gen: 'fukuda1', gen2: 'fukuda2'
  };
  const upd = db.prepare('UPDATE bookings SET room = ? WHERE room = ?');
  for (const [oldId, newId] of Object.entries(ROOM_ID_MIGRATION)) upd.run(newId, oldId);
}

// デザインハンドオフのダミーデータをそのまま初期値として投入(初回のみ)
function seed(db) {
  const count = t => db.prepare(`SELECT COUNT(*) AS c FROM ${t}`).get().c;

  if (count('news') === 0) {
    const ins = db.prepare('INSERT INTO news (tag, title, date, body) VALUES (?, ?, ?, ?)');
    [
      ['重要', '夏季休業期間のお知らせ(8/11〜8/15)', '2026-07-17',
        '本年度の夏季休業期間は 8月11日(火)〜8月15日(土) の5日間です。\n\n・休業中の緊急連絡は総務部 内線100(転送対応)まで\n・現場の稼働予定は各工事部長の指示に従ってください\n・休業前日の 8/10 は 16:00 までに戸締り・電源確認をお願いします\n\n休暇申請システムへの入力は不要です。'],
      ['総務', '健康診断の予約受付を開始しました', '2026-07-16',
        '本社・各営業所の定期健康診断の予約受付を開始しました。\n\n実施期間: 7月28日(火)〜8月8日(土)\n会場: 本社2F 多目的室(営業所は巡回健診車)\n\n予約はポータルの「健康診断予約」リンク、または総務部 内線102 まで。受診時は保険証と問診票をご持参ください。'],
      ['安全', '7月度 安全衛生委員会の議事録を掲載', '2026-07-15',
        '7月度 安全衛生委員会(7/14 開催)の議事録を社内ドキュメントに掲載しました。\n\n主な議題:\n・熱中症対策の徹底(WBGT値の測定と休憩ルール)\n・○○現場での指摘事項と是正状況\n・保護具の点検・交換スケジュール\n\n各現場責任者は朝礼での周知をお願いします。'],
      ['人事', '中途入社者のご紹介(工事部 2名)', '2026-07-14',
        '7月1日付で工事部に2名が入社しました。\n\n・佐藤 健一(施工管理・経験12年)\n・田中 美咲(積算・経験5年)\n\n配属は本社工事部です。見かけた際はぜひお声がけください。歓迎会は 7/31(金) を予定しています。'],
      ['IT', '社内Wi-Fi機器更新に伴う一時停止(7/26 夜間)', '2026-07-11',
        '社内Wi-Fi機器の更新作業のため、下記の時間帯は本社の無線LANが利用できません。\n\n停止日時: 7月26日(日) 22:00〜翌 5:00\n影響範囲: 本社全フロアの Wi-Fi(有線LANは利用可)\n\n作業完了後、接続に問題がある場合は情報システム課 内線205 までご連絡ください。']
    ].forEach(r => ins.run(...r));
  }

  if (count('schedule') === 0) {
    const ins = db.prepare('INSERT INTO schedule (date, title, sub, body) VALUES (?, ?, ?, ?)');
    [
      ['2026-07-24', '全社朝会(オンライン配信)', '9:00– 全社員',
        '月例の全社朝会をオンライン配信で実施します。\n\n・社長メッセージ\n・各部門トピックス\n・安全表彰\n\n現場からはモバイル端末での視聴が可能です。'],
      ['2026-08-01', '創立記念日(休業日)', '全社休業',
        '8月1日は創立記念日のため全社休業です。緊急連絡は総務部 内線100(転送対応)までお願いします。'],
      ['2026-08-20', '下期キックオフ総会', '本社ホール / 配信あり',
        '下期方針の共有と部門目標の発表を行います。\n\n会場: 本社1Fホール(オンライン配信あり)\n時間: 15:00〜17:00\n\n終了後、懇親会を予定しています。'],
      ['2026-09-05', '全社防災訓練', '各拠点 10:00–',
        '全拠点一斉の防災訓練を実施します。\n\n・避難経路の確認と避難訓練\n・安否確認システムの応答訓練\n\n現場は各現場の避難計画に基づき実施してください。']
    ].forEach(r => ins.run(...r));
  }

  if (count('links') === 0) {
    const ins = db.prepare('INSERT INTO links (char, label, url) VALUES (?, ?, ?)');
    [
      ['勤', '勤怠管理', 'http://192.168.1.235/zaionnex/'],
      ['経', '経費精算', '#'],
      ['申', '各種申請', '#'],
      ['会', '会議室予約', 'rooms.html'],
      ['工', '工事台帳', 'https://www.dandoli.jp/login?nextPage=/'],
      ['図', '図面管理', '#'],
      ['名', '社員名簿', '#'],
      ['S', 'SalesForce', 'https://yumesumika.my.salesforce.com/']
    ].forEach(r => ins.run(...r));
  }

  if (count('policies') === 0) {
    const ins = db.prepare('INSERT INTO policies (char, label, url) VALUES (?, ?, ?)');
    [
      ['就', '就業規則', '#'],
      ['経', '経費規程', '#'],
      ['慶', '慶弔規程', '#'],
      ['安', '安全衛生規程', '#'],
      ['個', '個人情報保護規程', '#']
    ].forEach(r => ins.run(...r));
  }

  // モックユーザー自身の予約デモ(初回のみ)。実データとして保存するので編集・削除が可能。
  // ※他人の予約デモは rooms.js の PATTERNS(クライアント側の擬似データ)のまま
  if (count('users') === 0 && count('bookings') === 0) {
    const series = [
      { room: 'hirano1', dow: 1, start: '10:00', end: '11:00', title: '営業企画 定例MTG' },
      { room: 'hirano2', dow: 5, start: '16:00', end: '17:00', title: '週次レビュー' },
      { room: 'hanahaku2', dow: 5, start: '13:00', end: '14:00', title: '本社定例(TV会議)' }
    ];
    const ins = db.prepare(
      'INSERT INTO bookings (room, date, start, end, title, owner, owner_email) VALUES (?, ?, ?, ?, ?, ?, ?)'
    );
    const pad = n => String(n).padStart(2, '0');
    const today = new Date();
    // 2週間前〜6週間後の該当曜日に展開
    for (let off = -14; off <= 42; off++) {
      const d = new Date(today.getFullYear(), today.getMonth(), today.getDate() + off);
      const iso = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
      series.filter(s => s.dow === d.getDay()).forEach(s => {
        ins.run(s.room, iso, s.start, s.end, s.title, '佐藤 美咲', 'm-sato@yoshimuraichi.com');
      });
    }
  }

  if (count('users') === 0) {
    const ins = db.prepare('INSERT INTO users (name, dept, email) VALUES (?, ?, ?)');
    [
      ['佐藤 美咲', '営業企画部', 'm-sato@yoshimuraichi.com'],
      ['田中 健太', '工事部', 'k-tanaka@yoshimuraichi.com'],
      ['鈴木 花子', '総務部', 'h-suzuki@yoshimuraichi.com'],
      ['佐藤 健一', '工事部', 'k-sato@yoshimuraichi.com'],
      ['田中 美咲', '工事部(積算)', 'm-tanaka@yoshimuraichi.com'],
      ['山本 大輔', '営業部', 'd-yamamoto@yoshimuraichi.com'],
      ['中村 由美', '人事部', 'y-nakamura@yoshimuraichi.com'],
      ['小林 誠', '情報システム課', 'm-kobayashi@yoshimuraichi.com'],
      ['加藤 剛', '安全衛生委員会', 't-kato@yoshimuraichi.com'],
      ['渡辺 恵', '経理部', 'm-watanabe@yoshimuraichi.com'],
      ['伊藤 隆', '大阪支店 営業', 't-ito@yoshimuraichi.com'],
      ['高橋 直子', '大阪支店 工事', 'n-takahashi@yoshimuraichi.com'],
      ['木村 修', '仙台営業所', 'o-kimura@yoshimuraichi.com'],
      ['林 美穂', '積算課', 'm-hayashi@yoshimuraichi.com'],
      ['吉田 亮', '工事部', 'r-yoshida@yoshimuraichi.com']
    ].forEach(r => ins.run(...r));
  }
}

module.exports = { open, DB_PATH };
