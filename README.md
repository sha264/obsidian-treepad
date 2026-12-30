# Treepad

[Japanese guide](#日本語)

**The ideal Markdown tree editor, inside Obsidian.**

Treepad shows the active note as a tree beside it, and lets you edit either one: type in the note or work
directly in the tree, and both stay in sync in real time. The note remains the single source of truth, plain
Markdown, so nothing is converted, locked in or stored elsewhere.

![Treepad next to a note, with the selected subtree highlighted in both](images/desktop.png)

## Why Treepad

Mind maps and logic trees change from moment to moment while you think, so editing them has to be quick
and intuitive. Existing tree tools never felt right: while building a mind map or a logic tree I kept
thinking, "this would be so much faster if I could just edit it as text." Treepad brings the two together,
so you can switch between intuitive tree operations and fast keyboard editing of the Markdown at any time.

Use it for:

- Mind maps
- Logic trees (why, what, how)
- Decision trees
- Task lists and project plans
- Outlines for writing
- Structuring what you know

## Highlights

- **Tree and Markdown, side by side.** Headings and list items become nodes. Edit the note with the keyboard
  or the tree with the mouse or touch; every change appears on the other side instantly.
- **Controls right where you look.** Add a child or sibling, copy, cut, paste and mark as important with
  buttons placed around the selected node, so your eyes stay on the node you are working on. Turn on
  **Multicolor importance marks** in the plugin settings to give a node one of seven colors.
- **Markdown formatting in the nodes.** Bold, italics, strikethrough, code, links, wikilinks and tags are
  shown in the tree, and task checkboxes can be ticked there.
- **Obsidian's own syntax.** Callouts (folding ones too), `==highlights==` and footnotes look as they do in reading view, and
  `%%comments%%` and `^block-ids` are hidden. Editing a node shows its source, and nothing is lost when it moves.
- **Images in the tree.** PNG, JPEG and WebP images of your vault, embedded (`![[image.png]]`) or as Markdown
  images, appear as thumbnails on desktop and mobile, and in exports.
- **Focus on a subtree, not on folding.** Selecting a node colors its whole subtree in the tree and in the
  note. Fit the view to it, and copy, cut or paste it as a unit; a copied subtree keeps its structure when
  pasted into another note or another app.
- **Markdown is the single source of truth (SSOT).** The note is the only place your data lives. The tree is
  drawn from the Markdown, and every edit in the tree is written back to the note as a small, exact edit
  that Obsidian's undo can reverse, so there is never a second copy to drift out of sync and everything
  else in the note is left untouched.
- **Export.** Save the whole tree as a PDF or a PNG, next to the note, with task checkboxes, mark colors and
  link underlines; links to websites stay clickable in the PDF.
- **Desktop and mobile.** The tree opens beside the note on desktop and tablets, and full screen with touch
  gestures on phones. It follows Obsidian's theme, accent color and language (English and Japanese).

| Dark theme | Phone |
| --- | --- |
| ![Treepad in the dark theme](images/dark.png) | ![Treepad full screen on a phone](images/phone.png) |

## Installation

### From within Obsidian

1. Open **Settings → Community plugins** and turn on community plugins if they are off.
2. Select **Browse**, search for **Treepad**, then select **Install** and **Enable**.

### Manually

1. Download `main.js`, `manifest.json` and `styles.css` from the
   [latest release](https://github.com/sha264/obsidian-treepad/releases/latest).
2. Copy them into `<your vault>/.obsidian/plugins/treepad/`.
3. Reload Obsidian and enable **Treepad** under **Settings → Community plugins**.

## Usage

1. Open a Markdown note.
2. Select the Treepad icon in the ribbon, or run **Treepad: Open tree view** from the command palette.
3. Select a node to highlight it in the note. Double-click it (double-tap on a phone) to rename it, and use the buttons around the selected node to add a child or sibling, copy, cut or paste.
4. Drag a node before, after or into another node to move it (on a phone, cut and paste). Undo any change
   with Obsidian's undo.

The tree edits the note in editing mode. In reading mode it shows the tree and highlights the selection, and
asks you to switch to editing mode before changing anything.

### Commands

| Command | What it does |
| --- | --- |
| Treepad: Open tree view | Opens the tree for the active note, or brings it to the front |
| Treepad: Save PDF | Saves the tree as a PDF next to the note |
| Treepad: Save PNG | Saves the tree as a PNG next to the note |

The plugin sets no hotkeys; assign your own under **Settings → Hotkeys**.

## Privacy

Treepad collects no data and has no telemetry. Its only network use is downloading missing or damaged PDF
fonts when you export a PDF. Four fonts are available, Noto Sans JP, Noto Sans SC, Noto Sans TC, and Noto Emoji.
The PDF exporter checks font coverage as needed for the document’s characters and Obsidian’s language; it does
not download all four fonts at once. It downloads each needed font from
[this repository’s PDF fonts release](https://github.com/sha264/obsidian-treepad/releases) (a `pdf-fonts-…`
prerelease, separate from the plugin versions), verifies it against the checksum built into the plugin, and caches
it in the plugin folder. Valid cached fonts are reused offline. The fonts are separate from the plugin’s main file,
and other features work offline.

It reads and writes only the notes in your vault and its own plugin folder (where it keeps the fonts and the
"Align by depth" and "Multicolor importance marks" settings). It changes a note only when you edit the tree, and creates a file only when you
confirm an export. Links in the tree open only when you select them. It shows images of the
vault in the tree and never loads images from the web. On mobile it reads them with Obsidian's API; on desktop it reads
the image files directly with Node.js, refusing files outside the vault and links that lead out of it.

- **Clipboard**: Copy, Cut and Paste of nodes, and copying a code block or a node image, use the system clipboard
  only when you choose them. Copied subtrees are also kept in the app's local storage so you can paste them into
  another note. On iOS, nodes are copied and cut through a private clipboard in the app's IndexedDB instead of the
  system clipboard, so an unfinished cut can be recovered.
- **Base64**: image exports and the branch export preview encode the images in the export as Base64 (data URLs) on
  your device; nothing is sent anywhere.

## Compatibility

Requires Obsidian 1.13.7 or later on desktop or mobile. On iOS before 16.4 the plugin still loads, but a few
uncommon forms of bare URLs may stay plain text.

## Development

[Download history](https://github.com/sha264/obsidian-treepad/tree/download-stats/obsidian) shows GitHub release downloads collected every two hours, per-version counts and daily changes. Times and daily boundaries are shown in JST; the CSV files keep UTC timestamps.

The plugin shares its Markdown parser and tree interface with the [Treepad web app](https://treepad.pages.dev/),
and this repository is exported from that shared source. Bug reports and ideas are welcome as
[issues](https://github.com/sha264/obsidian-treepad/issues). Pull requests are not accepted, because each
export replaces the contents of this repository.

```bash
npm ci
npm run build      # main.js, manifest.json and styles.css for a release, at the repository root
npm run build:dev  # obsidian/dist, with the PDF fonts in a fonts folder for local testing
```

## License

[MIT](LICENSE). Treepad is an original project, not a fork. The Noto Sans JP, SC and TC fonts and Noto Emoji used for
PDFs are licensed under the SIL Open Font License 1.1 ([licenses](assets/pdf-fonts)). The bundled packages
(unified, remark, pdf-lib, fontkit and their dependencies) keep their own licenses, which the release build
reproduces at the top of `main.js`.

## 日本語

**理想的な Markdown ツリーエディタを、Obsidian に。**

開いているノートを、すぐ横にツリーとして表示します。ノートをキーボードで書いても、ツリーを直接操作しても、
両方がリアルタイムに同期します。データはノートの Markdown にだけ保存されるので、別の形式に変換したり、別の場所に
保存したりすることはありません。

### 作った理由

マインドマップやロジックツリーは、考えているあいだ刻々と形を変えていきます。だからこそ、素早く直感的に編集できる
ことが大切です。既存のツリーアプリの操作には満足できず、作っている最中に「これをエディタで編集できたら速いのに」
と何度も感じました。Treepad は、直感的なツリー操作と Markdown のキーボード入力を両立させ、情報の構造化を快適な
操作で支えることを目指しています。

**用途**：マインドマップ、ロジックツリー（Why・What・How）、ディシジョンツリー、タスク管理、アウトライン作成、
知識の構造化

### 特長

- **Markdown とツリーの双方向リアルタイム同期**：見出しとリストの項目がノードになり、どちらで編集してもすぐに
  もう一方へ反映されます。
- **操作はノードのすぐそばに**：子・兄弟の追加、コピー・切り取り・貼り付け、重要マークのボタンが、選んだノードの
  周りに表示されます。最低限の視線移動で編集可能です。プラグインの設定で「重要マークの多色選択」をオンにすると、
  7色から重要マークの色を選べます。
- **ノードにも Markdown の装飾を表示**：太字・斜体・取り消し線・コード・リンク・ウィキリンク・タグがそのまま
  表示され、タスクのチェックもツリーで切り替えられます。
- **折り畳みではなく、部分木にフォーカス**：ノードを選ぶと、その部分木全体がツリーとノートの両方で色付けされます。
  部分木に合わせて表示したり、部分木ごとコピー・切り取り・貼り付けしたりでき、ほかのノートや外部のアプリにも
  構造を保ったまま貼り付けられます。
- **Markdown が信頼できる唯一の情報源**：データを持つのはノートの Markdown だけです。ツリーは Markdown から描き、
  ツリーでの編集もすべて Markdown に書き戻されます。
- **書き出し**：ツリーを PDF または PNG として、ノートと同じフォルダーに保存できます。タスクのチェックボックス、
  重要マークの色、リンクの下線も書き出し、PDF ではウェブサイトへのリンクをクリックして開けます。
- **PC とスマホ**：PC とタブレットではノートの右に、スマホでは全画面で表示し、タッチ操作に対応します。テーマと
  アクセント色、表示言語（日本語・英語）は Obsidian に合わせます。

### 使い方

Markdown ノートを開き、リボンのアイコンかコマンド「Treepad: ツリービューを開く」でツリーを表示します。

### プライバシー

データの収集や利用状況の計測はしません。通信するのは、PDFを書き出すときに、必要なフォントが端末にないか破損している場合だけです。
フォントはNoto Sans JP・SC・TCとNoto Emojiの4種類です。PDFに含まれる文字とObsidianの言語に応じて必要なものを個別に取得し、
初回に4種類すべてをまとめてダウンロードするわけではありません。インストール済みの版に対応する
[このリポジトリのリリース](https://github.com/sha264/obsidian-treepad/releases)から取得し、プラグインに組み込んだチェックサムで
確認してからプラグインのフォルダーに保存します。正常な保存済みフォントはオフラインで再利用します。フォントはプラグイン本体とは
別で、ほかの機能もオフラインで使えます。保管庫のノートとプラグインのフォルダー以外は読み書きしません。
