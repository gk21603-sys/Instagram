// scripts/publish.mjs
//
// posts-scheduled.json を読み、公開時刻を過ぎた status:"approved" の投稿を
// Instagram Graph API 経由で公開する。GitHub Actions から実行される想定。
//
// 画像URLは raw.githubusercontent.com 経由でこのリポジトリの images/ 以下を
// 直接参照する（リポジトリが public であることが前提）。

import { readFileSync, writeFileSync } from 'node:fs';

const GRAPH_VERSION = 'v21.0';
const DATA_PATH = 'posts-scheduled.json';

const TOKEN = process.env.META_ACCESS_TOKEN;
const IG_IDS = {
  hibanomori: process.env.IG_USER_ID_HIBANOMORI,
  hibasoken: process.env.IG_USER_ID_HIBASOKEN,
};

// 位置情報（ジオタグ）。FacebookページIDで指定する。
// 投稿ごとに "location_id" があればそれを優先し、なければこの既定値を使う。
// 緯度経度を持たないページを指定するとコンテナ作成時にエラーになる。
const DEFAULT_LOCATION_ID = process.env.DEFAULT_LOCATION_ID || '445290605556556'; // 大間町

const REPO = process.env.GITHUB_REPOSITORY || 'gk21603-sys/Instagram';
const BRANCH = process.env.GITHUB_REF_NAME || 'main';
const IMAGE_BASE = `https://raw.githubusercontent.com/${REPO}/${BRANCH}/`;

if (!TOKEN) {
  console.error('META_ACCESS_TOKEN が設定されていません。');
  process.exit(1);
}

function loadPosts() {
  const raw = readFileSync(DATA_PATH, 'utf-8');
  return JSON.parse(raw);
}

function savePosts(posts) {
  writeFileSync(DATA_PATH, JSON.stringify(posts, null, 2) + '\n');
}

async function graphPost(path, params) {
  const url = `https://graph.facebook.com/${GRAPH_VERSION}/${path}`;
  const body = new URLSearchParams({ ...params, access_token: TOKEN });
  const res = await fetch(url, { method: 'POST', body });
  const json = await res.json();
  if (!res.ok || json.error) {
    throw new Error(`Graph API error: ${JSON.stringify(json.error || json)}`);
  }
  return json;
}

async function graphGet(path, params) {
  const url = new URL(`https://graph.facebook.com/${GRAPH_VERSION}/${path}`);
  url.search = new URLSearchParams({ ...params, access_token: TOKEN }).toString();
  const res = await fetch(url);
  const json = await res.json();
  if (!res.ok || json.error) {
    throw new Error(`Graph API error: ${JSON.stringify(json.error || json)}`);
  }
  return json;
}

async function waitUntilFinished(containerId, timeoutMs = 120000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const status = await graphGet(containerId, { fields: 'status_code' });
    if (status.status_code === 'FINISHED') return;
    if (status.status_code === 'ERROR') {
      throw new Error('メディアコンテナの処理が失敗しました (status_code: ERROR)');
    }
    await new Promise((r) => setTimeout(r, 5000));
  }
  throw new Error('メディアコンテナの処理がタイムアウトしました');
}

function buildCaption(post) {
  const hashtags = (post.hashtags || []).join(' ');
  return [post.caption, hashtags].filter(Boolean).join('\n\n');
}

// フィード投稿にだけ付く。ストーリーズはAPIから位置情報を付けられない。
function locationParams(post) {
  const id = post.location_id || DEFAULT_LOCATION_ID;
  return id ? { location_id: String(id) } : {};
}

// 商品タグ（Instagramショッピング）。post.products に Shopify の handle
// （例 "hiba-essential-oil"）またはカタログ product_id の配列を指定する。
// handle は product-tags.json で product_id に解決する。
// 指定が原因で作成に失敗したときは、タグなしで作り直して投稿自体は止めない。
let PRODUCT_TAGS = {};
try {
  PRODUCT_TAGS = JSON.parse(readFileSync('product-tags.json', 'utf-8'));
} catch {
  PRODUCT_TAGS = {};
}

function productTagParams(post) {
  if (!Array.isArray(post.products) || post.products.length === 0) return {};
  const tags = [];
  for (const p of post.products) {
    const entry = PRODUCT_TAGS[p];
    const productId = entry ? entry.product_id : (/^\d+$/.test(String(p)) ? String(p) : null);
    if (!productId) {
      console.error(`  商品タグを解決できません: ${p}（product-tags.json に無い handle）`);
      continue;
    }
    tags.push({ product_id: productId, x: 0.5, y: 0.5 });
  }
  return tags.length > 0 ? { product_tags: JSON.stringify(tags) } : {};
}

// 共同投稿（コラボ）。post.collaborators にユーザー名の配列（最大3）。
// 相手アカウントがアプリで招待を承認すると、相手のプロフィールにも表示される。
// 指定が原因で作成に失敗したときは、共同投稿なしで作り直して投稿自体は止めない。
async function createWithCollab(igUserId, post, params) {
  const collab = Array.isArray(post.collaborators) && post.collaborators.length > 0;
  const tagParams = productTagParams(post);
  const hasTags = Object.keys(tagParams).length > 0;
  const full = {
    ...params,
    ...tagParams,
    ...(collab ? { collaborators: JSON.stringify(post.collaborators) } : {}),
  };
  if (!collab && !hasTags) return graphPost(`${igUserId}/media`, params);
  try {
    return await graphPost(`${igUserId}/media`, full);
  } catch (err) {
    if (hasTags) {
      console.error(`  商品タグ付きで失敗したため、タグなしで作り直します: ${err.message}`);
      post.product_tag_error = String(err.message || err);
      const { product_tags, ...withoutTags } = full;
      try {
        return await graphPost(`${igUserId}/media`, withoutTags);
      } catch (err2) {
        if (!collab) throw err2;
        console.error(`  共同投稿の指定で失敗したため、共同投稿なしで作り直します: ${err2.message}`);
        post.collab_error = String(err2.message || err2);
        return graphPost(`${igUserId}/media`, params);
      }
    }
    console.error(`  共同投稿の指定で失敗したため、共同投稿なしで作り直します: ${err.message}`);
    post.collab_error = String(err.message || err);
    return graphPost(`${igUserId}/media`, params);
  }
}

async function publishPost(post) {
  const igUserId = IG_IDS[post.account];
  if (!igUserId) {
    throw new Error(`account "${post.account}" に対応するIG User IDが未設定です`);
  }

  const caption = buildCaption(post);
  const loc = locationParams(post);

  // 単一画像
  if (post.type === 'image' && post.images.length === 1) {
    const container = await createWithCollab(igUserId, post, {
      image_url: IMAGE_BASE + post.images[0],
      caption,
      ...loc,
    });
    await waitUntilFinished(container.id);
    const publish = await graphPost(`${igUserId}/media_publish`, {
      creation_id: container.id,
    });
    return publish.id;
  }

  // カルーセル（画像2枚以上 or type:"carousel"）
  if (post.type === 'carousel' || (post.type === 'image' && post.images.length > 1)) {
    // 商品タグはカルーセル本体ではなく子要素に付ける（本体に付けると「メディアタイプ8が不明」で失敗する）。
    // 最後の1枚（商品のスライド）に付け、失敗したらタグなしで作り直す。
    const childTags = productTagParams(post);
    const childIds = [];
    for (let i = 0; i < post.images.length; i++) {
      const base = { image_url: IMAGE_BASE + post.images[i], is_carousel_item: 'true' };
      let child;
      if (i === post.images.length - 1 && childTags.product_tags) {
        try {
          child = await graphPost(`${igUserId}/media`, { ...base, ...childTags });
        } catch (err) {
          console.error(`  商品タグ付きの子要素で失敗したため、タグなしで作り直します: ${err.message}`);
          post.product_tag_error = String(err.message || err);
          child = await graphPost(`${igUserId}/media`, base);
        }
      } else {
        child = await graphPost(`${igUserId}/media`, base);
      }
      await waitUntilFinished(child.id);
      childIds.push(child.id);
    }
    const { products: _omitProducts, ...postNoTags } = post;
    const container = await createWithCollab(igUserId, postNoTags, {
      media_type: 'CAROUSEL',
      children: childIds.join(','),
      caption,
      ...loc,
    });
    if (postNoTags.collab_error) post.collab_error = postNoTags.collab_error;
    await waitUntilFinished(container.id);
    const publish = await graphPost(`${igUserId}/media_publish`, {
      creation_id: container.id,
    });
    return publish.id;
  }

  // ストーリーズ（画像1枚 or 動画1本）
  // 2023年5月からContent Publishing APIで公開可能。スタンプ・リンク・位置情報はAPIから付けられない
  if (post.type === 'story') {
    const src = post.images[0];
    const isVideo = /\.(mp4|mov)$/i.test(src);
    const container = await graphPost(`${igUserId}/media`, {
      media_type: 'STORIES',
      ...(isVideo ? { video_url: IMAGE_BASE + src } : { image_url: IMAGE_BASE + src }),
    });
    await waitUntilFinished(container.id);
    const publish = await graphPost(`${igUserId}/media_publish`, {
      creation_id: container.id,
    });
    return publish.id;
  }

  // リール（動画1本）
  if (post.type === 'reel') {
    const container = await createWithCollab(igUserId, post, {
      media_type: 'REELS',
      video_url: IMAGE_BASE + post.images[0],
      caption,
      ...loc,
    });
    await waitUntilFinished(container.id);
    const publish = await graphPost(`${igUserId}/media_publish`, {
      creation_id: container.id,
    });
    return publish.id;
  }

  throw new Error(`未対応の type です: ${post.type}`);
}

async function main() {
  const posts = loadPosts();
  const now = new Date();
  let changed = false;

  for (const post of posts) {
    if (post.status !== 'approved') continue;

    // 投稿実行は Muse が担当する（ストーリーズ 2026-12-11〜、フィード 2026-12-19〜）。
    // META_ACCESS_TOKEN 失効（2026-12-15）でフィードが止まったため、Actions 経由の投稿は廃止。
    // キュー（posts-scheduled.json）と画像置き場としてこのリポジトリは引き続き使う。
    // 商品タグは Muse 経由では付けられないため、products 指定のある投稿はアプリで手動タグ付けする。
    continue;

    const publishAt = new Date(post.publish_at);
    if (Number.isNaN(publishAt.getTime())) {
      console.error(`publish_at の形式が不正です: ${post.publish_at}`);
      continue;
    }
    if (publishAt > now) continue; // まだ時間になっていない

    console.log(`公開処理開始: account=${post.account} publish_at=${post.publish_at}`);
    try {
      const mediaId = await publishPost(post);
      post.status = 'published';
      post.published_media_id = mediaId;
      post.published_at = now.toISOString();
      changed = true;
      console.log(`  -> 成功: media_id=${mediaId}`);
    } catch (err) {
      post.status = 'error';
      post.error_message = String(err.message || err);
      changed = true;
      console.error(`  -> 失敗: ${post.error_message}`);
    }
  }

  if (changed) {
    savePosts(posts);
    console.log('posts-scheduled.json を更新しました。');
  } else {
    console.log('本日公開対象の投稿はありませんでした。');
  }
}

main().catch((err) => {
  console.error('予期しないエラー:', err);
  process.exit(1);
});
