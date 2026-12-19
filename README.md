# bms-radar

**BMZ Player（`mz-select`） / beatoraja・LR2oraja（`m-select`）** の選曲画面に、**10軸ノーツレーダー・推定難易度・IRプロフィール**を追加し、さらに単体 HTML で動作するプレイ解析ツール **bms-radar Analytics** をセットにした独立アドオンパッケージです。

![bms-radar 選曲画面プレビュー](Screenshot01.png)

---

## スクリーンショット

### 選曲画面（bms-radar）

| 低難易度帯（自動ズーム `枠:50 ×4`） | 超高難易度帯（枠突破・200 超オーバーフロー表示） |
| :---: | :---: |
| ![低難易度帯の自動ズーム表示](Screenshot02.png) | ![高難易度帯の枠突破表示](Screenshot03.png) |

### プレイ解析レポート（bms-radar Analytics）

| 累計プレイ解析 & 10軸プレイヤースキル | 日別プレイ解析 & カレンダー |
| :---: | :---: |
| ![bms-radar Analytics 累計プレイ解析](Screenshot04.png) | ![bms-radar Analytics 日別プレイ解析 & カレンダー](Screenshot05.png) |

---

## 概要・できること

### 1. 10軸ノーツレーダー（選曲画面リアルタイム描画）
手元の BMS 譜面をローカル解析し、以下の **10 軸（0〜500 点・クリア難度統一スケール）** を選曲画面に表示します。
- **解析軸**：物量 / 瞬間密度 / 軸 / ディレイ / スクラッチ / ギミック / LN（長押し） / 縦連 / ガチ押し / 同時押し
- **表示スタイル**：10 角形レーダー / 10 軸バー / 元の譜面情報（`ON`） / 非表示（`OFF`）をスキン設定から切替可能
- **トータル比率（`T/N`）表示**：レーダー左下に `TOTAL / 総ノーツ数` をリアルタイム表示
- **beatoraja / LR2oraja 向け軽量化**：3 段階の描画軽量化オプション（`OFF` / `ON (軽量)` / `超軽量 (枠線のみ)`）と LuaJ 自動スリム読込に対応

### 2. 複数ソース対応の推定難易度表示
選曲画面のレーダー左上に推定難易度（EASY / NORMAL / HARD）を表示します。
- **komasan 推定表 (`★` 基準)**（初期設定・高速） / **walkure 推定表 (`★` 基準)**：初回のみ自動取得＋永久ローカルキャッシュ
- **keiz_BMS Difficulty (V4.2, `st`/`sl`/`sr` 基準)**（オプション）：推論エンジン＋高速化バイナリシード（`keiz-seed.pak`）同梱（※ 未収録曲は初回推論に時間がかかるためオプション選択）

### 3. IR プロフィール表示
選曲画面のマスコット上部スペースに、自分の IR プロフィール（IR 名・ユーザー名・リコメンド値・段位・正方形アイコン）を表示します。
- 対応 IR：**rianIR** / **Bokutachi IR** / **BMS-IR (`★` / `st` / `sl`)**
- GUI のチェック 1 つで有効化でき、アイコン画像もスキンオプションから自由に差し替え可能

### 4. bms-radar Analytics（オフライン HTML プレイ解析）
`score.db` と 10 軸レーダー・推定難易度を突き合わせ、ブラウザで閲覧できる単体 HTML レポート（`play-report.html`）を生成します。
- **10軸プレイヤースキル（クリア力 / スコア力）**：正式難易度表対象・Top 20 枠平均で算出（3 段構えの CSV 改変検知付き）
- **得意・苦手 10 軸分析 & BPM 帯別分析**（FAST/SLOW 傾向含む）
- **日別プレイ解析 & カレンダー**：1 日のユニーク選曲数・打鍵数・ランプ/スコア/BP の日別累計更新まとめ

### 5. 高速・安全なローカル更新ツール
- **曲DBハイブリッド高速走査**：`library.db`（BMZ）および `songdata.db`（beatoraja / LR2oraja）を利用し、既知の曲フォルダをスキップしつつ新規導入フォルダのみ自動で実ファイル解析
- **進捗ダイアログ付き差分更新バッチ**：本体起動時バッチに組み込んで、新規譜面と IR プロフィールを自動更新可能

---

## 動作環境

- **前提スキン**：**BMZ Player** の `mz-select`、または **beatoraja / LR2oraja** の `m-select`（`m_select`）が別途導入済みであること
<<<<<<< HEAD
  - ※ 本パッケージは必要パーツのみの差分アドオンです（元スキンのフォント・音声・既存カスタマイズは上書きしません）。
  - ※ BMZ Player の `mz-select` を使う場合は、ユーザー側 `skins` フォルダ（`%APPDATA%\BMZ Player\skins\`）にコピーを作って導入してください。
  - `m-select`（mnpy様 Google Drive スキンフォルダ内）：https://drive.google.com/drive/folders/1De-sSKu-B2et1h1Bab7XKsaHm-NJBtiD
=======
  - ※ 本パッケージは必要パーツのみの差分アドオンです（元スキンのフォント・音声・既存カスタマイズは上書きしません）
  - ※BMZ Player の mz-selectを使う場合はユーザー側skinsフォルダにコピーを作って導入してください
  - m-select(mnpy様Google Driveスキンフォルダ内):https://drive.google.com/drive/folders/1De-sSKu-B2et1h1Bab7XKsaHm-NJBtiD
>>>>>>> a19e865142e5ee7c67b3e2ecd25757284ad1eb6c
- **Node.js 22.5 以上**（標準組み込みの `node:sqlite` を使用するため。外部 npm パッケージのインストールは不要）
- **Windows 10 / 11**（PowerShell 5.1+）

---

## 導入手順

パッケージは **スキンパーツ（`mz-select/`）** と **更新・解析ツール（`tools/`）** の 2 つに分かれています。

1. **スキンパーツの配置**
   - 本パッケージ内の `mz-select` フォルダの中身を、お使いの選曲スキンフォルダ（BMZ Player は `skins/mz-select/`、beatoraja / LR2oraja は `skin/m_select/`）へ上書きコピーします。
   - 追加・更新されるファイル：
     - `customize/advanced/default_chart/parts.lua`（`チャートを使用する` に 10 軸レーダー／10 軸バー分岐を追加）
     - `customize/advanced/bms-radar/`（本体モジュール・アセット・データ出力先 `data/`）
     - `customize/ir_icon/default.png`（プロフィールアイコン用サンプル・任意の正方形 PNG に差し替え可）
2. **初期設定とレーダー DB 作成**
   - パッケージ最上位の `tools/BMSレーダーCSV更新.bat` を起動します（`tools` フォルダはお好みの場所へ移動してもそのまま動作します）。
   - 「**設定（本体・DB・IRプロフィール）**」タブで以下を確認・設定します（本体種類・スキンフォルダ・曲DB・スコアDBは自動検出されますが、手動参照も可能です）：
     - 使用本体（`BMZ Player` / `beatoraja・LR2oraja`）、**スキンフォルダ**（`mz-select` / `m_select`）、曲DB（`library.db` / `songdata.db`）、スコアDB（`score.db`）
     - IR プロフィール表示を使う場合は「**選曲スキンで IR プロフィール表示パーツを有効化**」にチェックを入れ、各 IR の ID 等を入力して保存
   - 「**レーダー更新**」タブで「**BMZ設定から読込**（または **beatoraja設定読込**）」→「**全フォルダ更新**」を実行します。
     - ※ 生成される `radar.csv` / `radar.lua`（レーダー本体）および `est_*.csv` / `est_*.lua`（推定難易度）・`ir_profile.lua` は、指定したスキンフォルダ内の `customize/advanced/bms-radar/data/` に自動出力されます。
3. **スキン設定の切り替え**
   - BMZ Player / beatoraja のスキン設定から以下をお好みで選択してください：
     - **チャートを使用する**：`10軸レーダー` / `10軸バー` / `ON`（元の譜面情報） / `OFF`（非表示）
     - **推定難易度ソース**：`komasan`（既定） / `walkure` / `keiz_BMS Difficulty` / `非表示`
     - **描画軽量化 (beatoraja推奨)**：`OFF` / `ON (軽量)` / `超軽量 (枠線のみ)`
     - **IRプロフィール表示**：`rianIR` / `Bokutachi IR` / `BMS-IR (★ / st / sl)` / `非表示`

---

## 同梱ツールの使い方 (`tools/`)

| ファイル | 用途 |
| :--- | :--- |
| `BMSレーダーCSV更新.bat` | GUI（**bms-radar**）を起動し、本体・DB・IR設定、全件再計算、差分更新、推定難易度のみ反映を実行します。 |
| `BMSレーダー差分更新.bat` | 進捗ダイアログ付きで新規譜面の差分更新と IR プロフィール更新を一括実行します（完了後 1.2 秒で自動クローズ。`-NoGui` 引数で完全バックグラウンド実行も可能）。 |
| `BMSプレイ解析.bat` | **bms-radar Analytics** を実行し、`score.db` から単体 HTML レポート（`play-report.html`）を生成してブラウザで開きます。 |

### beatoraja / LR2oraja での快適動作のコツ
beatoraja / LR2oraja は LuaJ で動作するため、選曲スクロールの滑らかさを重視する場合はスキン設定で以下をおすすめします：
- **描画軽量化 (beatoraja推奨)**：`ON (軽量)` または `超軽量 (枠線のみ)`
- **チャートアニメーション**：`OFF`（または `チャートを使用する` → `10軸バー`）

---

## 技術仕様・オープンソース・ライセンス

- **計算式のオープンソース公開**：10 軸ノーツレーダーの解析アルゴリズム・キャリブレーション式、および `bms-radar Analytics` のプレイヤースキル算出ロジックはすべて **オープンソース（MIT License）** として公開しています。詳細な数式・設計仕様は [RADAR_FORMULA.md](RADAR_FORMULA.md) を参照してください。
  - 計算式の透明性を保ちつつ、公式計算式指紋（`Formula Hash`）と署名検証により、改ざんデータによるスキル値の水増しを自動検知する仕組みを備えています。
- **ライセンス**：本プロジェクトは [MIT License](LICENSE) のもとで公開されています。
- **サードパーティライセンス・クレジット**：同梱コンポーネント（[KEIZ2924/bms-analyzer](https://github.com/KEIZ2924/bms-analyzer) / MIT License）、元スキン（`m-select` by mnpy / `mz-select`）、および参照先サービスの詳細は [THIRD_PARTY_LICENSES.txt](THIRD_PARTY_LICENSES.txt) を参照してください。
