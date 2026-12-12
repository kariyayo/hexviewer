# HexViewer

Mac の **Hex Fiend** にインスパイアされた、ブラウザで動作する高速バイナリビューアです。  
**Bun.js**（TypeScript + Bun ネイティブバンドラ）で構築しており、静的サイトとして **GitHub Pages** でそのまま公開・利用できます。

## 主な機能

- **大容量ファイル対応（仮想スクロール + オンデマンド読み込み）**: `File.slice()` と 64KB ページ単位の LRU キャッシュにより、数 GB のファイルでもメモリを消費しすぎず即座に開いて軽快にスクロールできます。
- **Hex Fiend スタイルの 3 カラム表示**: オフセット（16進/10進切替可）・16進バイト列・テキスト（ASCII / UTF-8 / Latin-1）を同期表示。ホバーや範囲選択も左右連動します。
- **Data Inspector（サイドバー）**: 選択中のオフセットから、Little Endian / Big Endian を切り替えて `Binary`, `Octal`, `Int8/16/32/64`, `UInt8/16/32/64`, `Float32/64`, `UTF-8`, `Shift_JIS`, `RGB Color`, `Unix Timestamp` をリアルタイム解析します。ファイル先頭のマジックバイトからファイル形式（PNG, ELF, Mach-O, WASM, ZIP, PDF 等）も自動判定します。
- **検索・オフセット移動**:
  - Hex / Text 検索（大文字小文字区別なし対応、チャンク分割によるストリーミング検索・中断対応）
  - オフセット移動（`0x100`, `256`, `+0x20`, `-16`, `50%` などに対応）
- **コピー機能**: 選択範囲を Hex / ASCII テキスト / C 配列形式でコピー可能。
- **ライト / ダークテーマ**: OS 設定に追従し、ツールバーから手動切替も可能です。
- **完全クライアントサイド**: 選択したファイルは外部に一切送信されません。

## ショートカット

| キー | 操作 |
| --- | --- |
| `Cmd / Ctrl + O` | ファイルを開く |
| `Cmd / Ctrl + F` | 検索バーを開く |
| `Cmd / Ctrl + G` | オフセットへ移動 |
| `Cmd / Ctrl + I` | Data Inspector の表示切替 |
| `Cmd / Ctrl + C` | 選択範囲をコピー |
| `矢印 / PageUp / PageDown / Home / End` | カーソル移動（`Shift` 併用で範囲選択） |
| `Tab` | Hex ペイン / Text ペインのフォーカス切替 |

## CLI での起動方法

ローカルのバイナリファイルを引数で指定して、ブラウザで直接開けます（デフォルトポート: `22222`）。CLI モードでは指定したファイルのみが表示され、ブラウザ側からのファイル選び直し UI（「開く…」・ドラッグ＆ドロップ）は非表示になります。大容量ファイルもチャンク単位でオンデマンド配信されるため、メモリを圧迫せず高速に閲覧できます。

```bash
# ファイルを指定して起動 (デフォルトポート 22222、自動でブラウザを起動)
bun run start -- ./path/to/file.bin
# または
bun run src/cli.ts ./path/to/file.bin

# ポート番号を指定して起動
bun run src/cli.ts -p 30000 ./path/to/file.bin

# ブラウザを自動で開かずにサーバーのみ起動
bun run src/cli.ts --no-open ./path/to/file.bin
```

グローバルコマンド `hexviewer` として使いたい場合は `bun link` を実行します：

```bash
bun link
hexviewer ./path/to/file.bin
hexviewer -p 30000 ./path/to/file.bin
```

### CLI オプション

| オプション | 説明 |
| --- | --- |
| `-p, --port <number>` | 待ち受けポート番号（デフォルト: `22222`、`PORT` 環境変数でも指定可） |
| `-H, --host <host>` | バインドアドレス（デフォルト: `127.0.0.1`） |
| `--no-open` | 起動時にブラウザを自動で開かない |
| `-h, --help` | ヘルプを表示 |
| `-v, --version` | バージョンを表示 |

## 開発・ビルド方法（Bun.js）

```bash
# 依存パッケージのインストール
bun install

# 開発サーバー起動 (HMR対応: http://localhost:3000)
bun run dev

# テスト実行
bun test

# 型チェック
bun run typecheck

# GitHub Pages 向け静的ビルド (dist/ に出力)
bun run build

# シングルバイナリのローカルビルド (dist-bin/ に出力)
bun run build:bin

# ビルド結果のローカルプレビュー (http://localhost:4173)
bun run preview
```

## リリースページからのダウンロード / リリース方法

GitHub Releases ページから、Bun ランタイム不要で動くシングルバイナリをダウンロードできます（macOS Apple Silicon / Intel、Linux x64 / ARM64、Windows x64 対応）。

```bash
# 例: macOS (Apple Silicon) での展開・実行
tar -xzf hexviewer-v1.0.0-darwin-arm64.tar.gz
./hexviewer ./path/to/file.bin
```

> macOS でブラウザからダウンロードした際に Gatekeeper の警告が出る場合は、`xattr -d com.apple.quarantine ./hexviewer` を実行してください。

### 新しいリリースを作成する

`v*` 形式のタグをプッシュすると、以下が同時に自動実行されます：

- `.github/workflows/release.yml`: 全プラットフォーム向けシングルバイナリと `SHA256SUMS.txt` をビルドして GitHub Releases に公開
- `.github/workflows/deploy.yml`: 静的サイトをビルドして GitHub Pages を更新

```bash
git tag v1.0.0
git push origin v1.0.0
```

## GitHub Pages での公開方法

本リポジトリには GitHub Actions ワークフロー（`.github/workflows/deploy.yml`）が含まれています。

1. このリポジトリを GitHub にプッシュします。
2. GitHub リポジトリの **Settings → Pages → Build and deployment** で、**Source** に **GitHub Actions** を選択します。
3. **Settings → Environments → `github-pages` → Deployment branches and tags** で、タグ `v*` を許可するルールを追加します（初期設定では `main` ブランチのみ許可されているため）。
4. `v*` タグをプッシュすると（または Actions タブから手動実行すると）、テスト・ビルド・デプロイが実行され `https://<username>.github.io/<repo>/` で公開されます。
