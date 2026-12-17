# mz-select BMS 10軸ノーツレーダー & プレイ解析プラグイン (`bms-radar`)

BMZ Player / beatoraja 用選曲スキン `mz-select`（`m-select`）に、以下の機能を追加する独立プラグインパッケージです。

- **10軸ノーツレーダー（10角形レーダー / 10軸バー）**：物量・瞬間密度・軸・ディレイ・スクラッチ・ギミック・LN・縦連・ガチ押し・同時押しの 10 軸をローカル解析して選曲画面にリアルタイム描画します。
- **複数ソース対応の推定難易度表示**：`BMS-IR` / `komasan` / `walkure` / `keiz_BMS Difficulty (V4.2, st/sl/sr)` の 4 ソースをスキンオプションから切り替え可能です。
- **IR プロフィール表示**：`rianIR` / `Bokutachi IR` / `BMS-IR (★ / st / sl)` のリコメンド値・段位・正方形アイコンを選曲画面に表示します。
- **単体 HTML プレイ解析ツール**：`score.db` と 10 軸レーダー・難易度推定値を突き合わせ、10 軸プレイヤースキル（クリア力 / スコア力 Top 20 枠）・得意/苦手分析・BPM 帯別分析・日別カレンダー履歴をオフライン HTML レポートとして出力します。

---

## 動作環境

- **BMZ Player**（`mz-select` / `m-select` スキン）
- **Node.js 22.5 以上**（`node:sqlite` を使用するため 22.5+ 推奨。外部 npm パッケージ不要）
- Windows 10 / 11（PowerShell 5.1+）

---

## 導入手順

1. 本パッケージ内の `mz-select` フォルダを、お使いの `BMZ Player/skins/mz-select/` に上書きコピーします。
   - `mz-select/customize/advanced/default_chart/parts.lua`（`チャートを使用する` に `10軸レーダー` / `10軸バー` 分岐を追加した薄いラッパー）が更新されます。
   - `mz-select/customize/advanced/bms-radar/`（本体モジュール・アセット・データ・ツール一式）が追加されます。
   - `mz-select/customize/ir_icon/default.png` が追加されます（お好みの正方形 PNG に差し替え可能）。
2. IR プロフィール表示を使う場合は、`mz-select/customize/advanced/enable.txt` をテキストエディタで開き、末尾に以下を 1 行追記します：
   ```text
   bms-radar/parts.lua
   ```
3. `mz-select/customize/advanced/bms-radar/tools/BMSレーダーCSV更新.bat` を実行し、GUI からレーダー DB（`bms-radar/data/radar*.csv` / `.lua`）を生成します。
4. BMZ Player のスキン設定から以下をお好みで選択します：
   - **チャートを使用する**：`10軸レーダー` / `10軸バー` / `ON`（元の譜面情報） / `OFF`（完全非表示）
   - **推定難易度ソース**：`BMS-IR` / `komasan` / `walkure` / `keiz_BMS Difficulty` / `非表示`
   - **IRプロフィール表示**：`rianIR` / `Bokutachi IR` / `BMS-IR (★ / st / sl)` / `非表示`

---

## 同梱ツールの使い方 (`bms-radar/tools/`)

| ファイル | 用途 |
| :--- | :--- |
| `BMSレーダーCSV更新.bat` | GUI を起動して全件再計算・差分更新・推定難易度のみ反映を実行します。 |
| `BMSレーダー差分更新.bat` | 新規追加譜面の差分更新・keiz モデル自動更新・IR プロフィール更新をバックグラウンドで一括実行します（BMZ 起動時バッチに組み込む用途に最適）。 |
| `BMSプレイ解析.bat` | BMZ Player の `score.db` を自動検出し、単体 HTML レポート（`play-report.html`）を生成してブラウザで開きます。 |

### IR プロフィール設定（任意）
IR プロフィール表示を使う場合は、`tools/.ir-profile-config.sample.json` を `.ir-profile-config.json` にリネームし、ご自身の ID / ユーザー名 / URL を記入してから `BMSレーダー差分更新.bat`（または GUI の「IRプロフィール更新」）を実行してください。
※ BMS-IR の `★` / `st` / `sl` リコメンド値は、BMZ Player の `library.db` に登録されているリコメンドテーブルから自動取得も可能です。

---

## ライセンス・クレジット

- 本パッケージ内の `tools/keiz-sdk/` には、[KEIZ2924/bms-analyzer](https://github.com/KEIZ2924/bms-analyzer)（MIT License）の推論エンジンおよび V4.2 モデル重みが含まれています。
- スコア力算出の軸別基準レートは、Bokutachi IR（`boku.tachi.ac`）の公開スコア統計からキャリブレーションした固定値（`.ir-score-calibration.json`）を使用しています。
