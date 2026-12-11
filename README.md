# Instagram 自動投稿パイプライン（ひばの森 / ヒバ総研）

`posts-scheduled.json` に投稿を登録しておくと、GitHub Actions が毎日 JST 19:00 に
チェックし、公開時刻を過ぎて `status: "approved"` になっている投稿を
Instagram Graph API 経由で自動公開します。

## 仕組み

```
posts-scheduled.json に投稿を追加（status: "draft" or "approved"）
        ↓
毎日19:00 (JST) に GitHub Actions が起動
        ↓
publish_at を過ぎていて status:"approved" の投稿を抽出
        ↓
Graph API: POST /{ig-user-id}/media → POST /{ig-user-id}/media_publish
        ↓
成功したら status を "published" に書き換えてコミット
失敗したら status を "error" にして error_message を記録（自動リトライはしない）
```

画像は `images/` 以下に置いたものを
`https://raw.githubusercontent.com/gk21603-sys/Instagram/main/images/...`
として直接参照します（このリポジトリが public であることが前提）。

## 使える写真（2026-10-16 更新）

カルーセル・ストーリーの `photo` には、hiba-website の `images/` にある写真をファイル名で指定する
（`scripts/build_carousels.py` / `build_story_cards.py` が `LOCAL_SRC_DIR` から読む）。

- **自社撮影**（`hiba-` `oma-` `factory-` `plant-` など）を優先する
- **ストック写真 `stock-*.jpg`** も使ってよい。ただし使えるのは
  hiba-website の `stock/ledger.json` で `"status": "approved"` のものだけ（Gentaが選んだ48点）。
  一覧と用途はプロジェクトの「素材ストック 第6便」台帳を見る
  - 犬・サウナ・寝室・線香、青森の風景（八甲田・岩木山・弘前・十和田・奥入瀬・八戸・龍飛崎・大間の弁天島・ねぶた）
  - ストック写真を「自社の工場・製品・ヒバ林」として見せない。撮影地が分かるものは、キャプションの地名と合わせる
  - 雪の針葉樹林など、ヒバ林と誤解される使い方はしない
- 新しくストック写真を足すときは、hiba-website の `stock/`（Unsplash→Actionsで取り込み）の手順で、
  Gentaに候補を見せて承認をもらってから取り込む。実写のみ（カメラ情報のないCG・AI風は使わない）、
  青森・大間・日本から離れすぎない写真に限る

## 投稿の追加方法

`posts-scheduled.json` に以下の形式でオブジェクトを追加してください。

```json
{
  "account": "hibanomori",
  "publish_at": "2026-08-04T19:00:00+09:00",
  "type": "image",
  "pillar": "A",
  "images": ["images/2026-08/hiba-oil-01.jpg"],
  "caption": "国有林の青森ヒバ。\n専属職人の手で、一滴ずつ蒸留しています。",
  "hashtags": ["#青森ヒバ", "#青森ヒバ精油", "#ひばの森"],
  "status": "draft"
}
```

| フィールド | 内容 |
|---|---|
| `account` | `hibanomori`（ひばの森）または `hibasoken`（ヒバ総研） |
| `publish_at` | 公開したい日時（ISO8601、`+09:00` で JST 指定） |
| `type` | `image`（1枚 or 複数枚でカルーセル）/ `carousel` / `reel` / `story`（ストーリーズ・画像1枚 or 動画1本） |
| `pillar` | 戦略上のコンテンツ柱（A〜E、任意の記録用） |
| `images` | リポジトリ内の画像パスの配列。先に `images/` 配下にpushしておくこと |
| `caption` | 本文 |
| `hashtags` | ハッシュタグの配列（caption の後ろに自動で連結される） |
| `status` | `draft`（下書き・配信対象外）→ 確認後 `approved` に変更 → 自動で `published` / `error` になる |
| `link` | `story` のみ。リンクスタンプのURL（研究ノート記事など）。下記参照 |
| `link_text` | `story` のみ。リンクスタンプの表示文言（省略時「研究ノートを読む」） |
| `products` | フィード投稿（image / carousel / reel）のみ。商品タグを付ける商品の Shopify handle の配列（例 `["hiba-essential-oil"]`）。下記参照 |

**`status` を `"approved"` にするまでは絶対に配信されません。** ドラフトを置いておいて、
内容を確認してから `approved` に書き換えて push するのが唯一の「確定」操作です。

## 手動テスト

Actions タブ → 「Publish scheduled Instagram posts」→ 「Run workflow」で
cron を待たずにその場で実行できます。`publish_at` を過去の日時にした
`status: "approved"` のテスト投稿を1件だけ用意して試すのが安全です。

## Secrets（Settings → Secrets and variables → Actions に登録済み）

- `META_ACCESS_TOKEN` — システムユーザーの長期アクセストークン（60日）
- `IG_USER_ID_HIBANOMORI` — ひばの森の Instagram Business Account ID
- `IG_USER_ID_HIBASOKEN` — ヒバ総研の Instagram Business Account ID

`META_ACCESS_TOKEN` は60日で失効します。期限が近づいたら Meta Business Suite の
システムユーザー（`auto-poster`）画面から再発行し、Secrets を更新してください。

## ストーリーズは Muse が投稿する（2026-12-11〜）

Graph API ではストーリーズにリンクスタンプを付けられないため、`type: "story"` の
エントリは GitHub Actions では公開せず（`scripts/publish.mjs` でスキップ）、
Muse が毎日キューの画像にリンクスタンプを付けて投稿します。

- story エントリには `link` にリンク先URL（研究ノート記事のURLなど）を入れること
- Muse は投稿後、`status` を `published` に書き換えて push します
- フィード投稿（image / carousel / reel）は従来通り GitHub Actions が公開します

## 制約

- ストーリーズは 2023年5月から Content Publishing API で公開可能（`type: "story"`）。ただし**リンクスタンプ・質問箱・アンケートなどのスタンプはAPIから付けられない**ため、ストーリーズは Muse 経由で投稿する（上記）
- ストーリーズは `caption` が無視される。文字は画像に焼き込む（`scripts/build_story_cards.py`）
- 24時間あたり50投稿までの上限があるが、週3〜4本の運用では問題にならない
- リール（動画）は処理完了まで最大2分ポーリングして待機します

## 商品タグ（Instagramショッピング、2026-12-11〜）

フィード投稿のエントリに `"products": ["hiba-essential-oil", "hiba-gensui-bathwater"]`
のように Shopify の handle を指定すると、公開時に商品タグが付きます。
handle は `product-tags.json`（handle → Metaカタログ product_id の対応表、2026-12-11 に
カタログ検索で作成）で解決します。新しい商品はこのファイルに追記してください
（product_id はバリアント単位。一部は詰替バリアントのIDですが、タグ先は商品ページです）。

- 商品が写っている投稿・商品紹介の投稿には付ける。風景や地域紹介の投稿には付けない
- タグ指定が原因で作成に失敗した場合はタグなしで作り直し、`product_tag_error` に理由を残す（投稿自体は止めない）
- 公開済み投稿への後付けは API ではできない（アプリの編集からのみ）

## 共同投稿（コラボ）

フィード（image / carousel）のエントリに `"collaborators": ["hiba_soken"]` を付けると共同投稿になる（最大3アカウント）。相手アカウントがアプリで招待を承認すると、相手のプロフィールとフォロワーのフィードにも出る。指定が原因で作成に失敗したときは共同投稿なしで作り直し、`collab_error` に理由を残す（投稿自体は止めない）。2026-11-07の企業理念の告知で初めて使用（@hiba_no_mori 主・@hiba_soken 招待）。
