// 91短剧（91crdjai.com）HGhub 数据源插件
// 接口路径与页面结构参考 twobirdsfly/Hentai-Park（AGPL-3.0）中 91短剧适配器的公开源码事实，
// 本文件为独立实现；如分发本文件，请遵守 AGPL-3.0 并保留本说明。
// 只解析站点公开页面与公开播放接口，不含登录、付费绕过或内容存储。

export const meta = {
  id: 'duanju91.source',
  name: '91短剧',
  version: '1.0.0',
  protocol: 1,
  description: '91短剧（91crdjai.com）：推荐、成人短剧/漫剧/真人剧/成人视频分类、排行榜、搜索、详情分集与 HLS 播放。封面走站点 AES-CBC 图床协议；播放带 CDN 鉴权头。',
  author: 'community',
  kind: 'source',
  mature: true,
  linkDomains: ['91crdjai.com', 'www.91crdjai.com'],
  defaultHeaders: {
    Referer: 'https://91crdjai.com/',
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
  },
  timeouts: { read: 15, playback: 20 },
};

const SITE = 'https://91crdjai.com';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';

// 与黄果/黄桃同一套图床协议：AES-CBC、无填充，key/iv 为 16 字节 ASCII，宿主要 Base64。
const IMAGE_KEY_ASCII = 'f5d965df75336270';
const IMAGE_IV_ASCII = '97b60394abc2fbe1';

// id 形如 duanju/12345；channel 是 /api/list/fragment 的 key 参数
const CATEGORIES = [
  { id: 'duanju', label: '成人短剧', channel: 'duanju' },
  { id: 'manju', label: '成人漫剧', channel: 'dongman-sm' },
  { id: 'zhenrenju', label: '真人剧', channel: 'zhibo-huifang' },
  { id: 'shipin', label: '成人视频', channel: 'videos' },
];

const SORTS = [
  { id: 'hot', label: '热门' },
  { id: 'new', label: '最新' },
];

export default function (hg) {
  let imageCrypto = null;

  function origin() {
    const cur = hg.endpoint && hg.endpoint.current;
    if (cur && typeof cur.url === 'string' && cur.url) return cur.url.replace(/\/$/, '');
    return SITE;
  }

  function headers(extra) {
    return Object.assign({ 'User-Agent': UA, Referer: origin() + '/' }, extra || {});
  }

  function fail(code, message, extra) {
    throw new hg.PluginError(code, message, extra);
  }

  function pageOf(cursor) {
    const n = parseInt(cursor || '1', 10);
    return Number.isFinite(n) && n > 0 ? n : 1;
  }

  function absolute(value) {
    if (typeof value !== 'string' || !value) return '';
    try {
      const u = new URL(value, origin());
      return /^https?:$/.test(u.protocol) ? u.href : '';
    } catch (err) {
      return '';
    }
  }

  function workIdOf(href) {
    const abs = absolute(href);
    if (!abs) return '';
    const m = new URL(abs).pathname.match(/^\/(duanju|manju|zhenrenju|shipin)\/([1-9]\d*)(?:-[^/]+)?\/(?:[1-9]\d*\/)?$/);
    return m ? m[1] + '/' + m[2] : '';
  }

  function validId(id) {
    return /^(?:duanju|manju|zhenrenju|shipin)\/[1-9]\d*$/.test(id);
  }

  function stripAuthKey(url) {
    const raw = String(url || '');
    if (raw.indexOf('auth_key=') < 0) return raw;
    const q = raw.indexOf('?');
    if (q < 0) return raw;
    const head = raw.slice(0, q);
    const kept = raw.slice(q + 1).split('&').filter(function (kv) { return kv && kv.indexOf('auth_key=') !== 0; });
    return kept.length ? head + '?' + kept.join('&') : head;
  }

  function coverRef(url) {
    const abs = absolute(url);
    if (!abs) return undefined;
    let host = '';
    try { host = new URL(abs).hostname.toLowerCase(); } catch (err) { return abs; }
    if (host.indexOf('pic.') !== 0) return abs;
    if (!imageCrypto) {
      imageCrypto = {
        key: hg.codec.base64Encode(IMAGE_KEY_ASCII),
        iv: hg.codec.base64Encode(IMAGE_IV_ASCII),
      };
    }
    return {
      url: stripAuthKey(abs),
      transform: { type: 'aes-cbc', key: imageCrypto.key, iv: imageCrypto.iv, padding: 'none' },
    };
  }

  async function fetchText(path, opts) {
    const o = opts || {};
    const res = await hg.http.fetch({
      url: origin() + path,
      method: 'GET',
      headers: headers({ 'Cache-Control': 'no-cache' }),
      query: o.query,
      responseType: 'text',
      timeoutMs: o.timeoutMs || 15000,
      retry: 1,
      signal: o.ctx && o.ctx.signal,
    });
    if (!res.ok) {
      if (res.status === 404) fail('NOT_FOUND', '内容不存在');
      if (res.status === 401) fail('CONTENT_LOCKED', '站点要求登录后访问');
      if (res.status === 403) fail('UPSTREAM_ERROR', '访问受限（HTTP 403）');
      fail('UPSTREAM_ERROR', (o.label || '站点') + '暂时不可用（HTTP ' + res.status + '）');
    }
    return typeof res.data === 'string' ? res.data : '';
  }

  async function fetchDoc(path, opts) {
    const html = await fetchText(path, opts);
    return { html: html, doc: hg.html.parse(html) };
  }

  function textOf(node) {
    return node ? String(node.text() || '').trim() : '';
  }

  function cardItem(card) {
    const id = workIdOf(card.attr('href'));
    const title = textOf(card.first('h3'));
    if (!id || !title) return null;
    const item = { id: id, title: title, type: 'short', entryEpisodeId: '1' };
    const img = card.first('.p-img') || card.first('img');
    const cover = coverRef(img && (img.attr('data-src') || img.attr('src')));
    if (cover) item.cover = cover;
    const score = parseFloat(textOf(card.first('.score')).replace('★', ''));
    if (Number.isFinite(score) && score > 0) item.score = score;
    const flag = textOf(card.first('.eps-flag'));
    const eps = flag.match(/(\d+)\s*集/);
    if (eps) item.episodeCount = Number(eps[1]);
    if (flag) item.badge = flag;
    return item;
  }

  function cardsOf(root) {
    const out = [];
    const seen = {};
    const nodes = (root && root.select('a.card')) || [];
    for (let i = 0; i < nodes.length && out.length < 100; i++) {
      const item = cardItem(nodes[i]);
      if (!item || seen[item.id]) continue;
      seen[item.id] = true;
      out.push(item);
    }
    return out;
  }

  function pagerNext(html, page) {
    const m = String(html).match(/class="pager"[^>]*data-pages="(\d+)"/) ||
      String(html).match(/data-pages="(\d+)"[^>]*class="pager"/);
    if (!m) return null;
    const pages = Number(m[1]);
    return Number.isFinite(pages) && page < pages ? String(page + 1) : null;
  }

  async function listFragment(categoryId, sort, page, ctx) {
    const cate = CATEGORIES.filter(function (c) { return c.id === categoryId; })[0] || CATEGORIES[0];
    const got = await fetchDoc('/api/list/fragment', {
      query: { scope: 'category', key: cate.channel, sort: sort, page: page },
      ctx: ctx,
      label: '列表',
    });
    const items = cardsOf(got.doc);
    return { items: items, next: items.length ? pagerNext(got.html, page) : null };
  }

  async function recommendItems(ctx) {
    const got = await fetchDoc('/', { ctx: ctx, label: '首页' });
    const out = [];
    const seen = {};
    const nodes = got.doc.select('.sh-slide') || [];
    for (let i = 0; i < nodes.length; i++) {
      const card = nodes[i];
      const link = card.first('.sh-more') || card.first('.sh-btn');
      const id = workIdOf(link && link.attr('href'));
      const title = textOf(card.first('.sh-title'));
      if (!id || !title || seen[id]) continue;
      seen[id] = true;
      const item = { id: id, title: title, type: 'short', entryEpisodeId: '1' };
      const img = card.first('.sh-poster');
      const cover = coverRef(img && (img.attr('data-src') || img.attr('src')));
      if (cover) {
        item.cover = cover;
        item.backdrop = cover;
      }
      const meta = card.first('.sh-meta');
      const score = parseFloat(textOf(meta && meta.first('strong')).replace('★', ''));
      if (Number.isFinite(score) && score > 0) item.score = score;
      out.push(item);
    }
    return out;
  }

  async function rankList(page, ctx) {
    const path = '/paihang/' + (page > 1 ? 'page/' + page + '/' : '');
    const got = await fetchDoc(path, { ctx: ctx, label: '排行榜' });
    const items = cardsOf(got.doc);
    return { items: items, next: items.length ? pagerNext(got.html, page) : null };
  }

  return {
    endpoints: {
      list() {
        return [{ id: 'main', label: '主站', url: SITE }];
      },
    },

    home: {
      async getSections(params, ctx) {
        const sections = [];
        const tasks = [recommendItems(ctx).catch(function () { return []; })].concat(
          CATEGORIES.map(function (c) {
            return listFragment(c.id, 'hot', 1, ctx).catch(function () { return { items: [] }; });
          })
        );
        const done = await Promise.all(tasks);
        if (done[0].length) {
          sections.push({ id: 'hero', title: '推荐', layout: 'banner', imageAspect: 'portrait', items: done[0].slice(0, 8) });
        }
        for (let i = 0; i < CATEGORIES.length; i++) {
          const items = done[1 + i].items;
          if (!items.length) continue;
          sections.push({
            id: 'cate:' + CATEGORIES[i].id,
            title: CATEGORIES[i].label,
            layout: 'row',
            imageAspect: 'portrait',
            items: items,
            more: true,
          });
        }
        if (!sections.length) fail('UPSTREAM_ERROR', '首页暂时没有内容');
        return { items: sections, next: null };
      },

      async listSection(params, ctx) {
        const id = String((params && params.sectionId) || '');
        const page = pageOf(params && params.cursor);
        if (id.indexOf('cate:') === 0) return listFragment(id.slice(5), 'hot', page, ctx);
        return { items: [], next: null };
      },
    },

    feed: {
      async list(params, ctx) {
        const page = pageOf(params && params.cursor);
        return listFragment('duanju', 'hot', page, ctx);
      },
    },

    catalog: {
      async getCategories() {
        const out = CATEGORIES.map(function (c) {
          return { id: c.id, label: c.label, sorts: SORTS };
        });
        out.push({ id: 'rank', label: '排行榜' });
        return out;
      },

      getFilters(params) {
        const id = String((params && params.categoryId) || '');
        return CATEGORIES.some(function (c) { return c.id === id; }) ? { sorts: SORTS } : {};
      },

      async list(params, ctx) {
        const id = String((params && params.categoryId) || 'duanju');
        const page = pageOf(params && params.cursor);
        if (id === 'rank') return rankList(page, ctx);
        const sort = SORTS.some(function (s) { return s.id === (params && params.sort); }) ? params.sort : 'hot';
        return listFragment(id, sort, page, ctx);
      },
    },

    search: {
      async search(params, ctx) {
        const q = String((params && params.query) || '').trim();
        if (!q) return { items: [], next: null };
        const page = pageOf(params && params.cursor);
        const path = '/search/' + encodeURIComponent(q) + '/' + (page > 1 ? page + '/' : '');
        const got = await fetchDoc(path, { ctx: ctx, label: '搜索' });
        const items = cardsOf(got.doc);
        return { items: items, next: items.length ? pagerNext(got.html, page) : null };
      },
    },

    media: {
      async getDetail(params, ctx) {
        const id = String((params && params.id) || '').trim();
        if (!validId(id)) fail('INVALID_ARGUMENT', '缺少作品 ID');

        const got = await fetchDoc('/' + id + '/', { ctx: ctx, label: '详情' });
        const doc = got.doc;
        const title = textOf(doc.first('.detail-title'));
        if (!title) fail('UPSTREAM_CHANGED', '详情结构已变化');

        const detail = { id: id, title: title, type: 'short', entryEpisodeId: '1' };
        const poster = doc.first('.d-poster');
        const img = poster ? poster.first('img') : null;
        const cover = coverRef(img && (img.attr('data-src') || img.attr('src')));
        if (cover) detail.cover = cover;

        const intro = textOf(doc.first('#viBody'));
        if (intro) detail.description = intro;

        const score = parseFloat(textOf(doc.first('.rv')));
        if (Number.isFinite(score) && score > 0) detail.score = score;

        const tags = [];
        const tagBox = doc.first('.d-tags');
        const tagNodes = (tagBox && tagBox.select('a')) || [];
        for (let i = 0; i < tagNodes.length && tags.length < 20; i++) {
          const name = textOf(tagNodes[i]);
          if (name && tags.indexOf(name) < 0) tags.push(name);
        }
        if (tags.length) detail.tags = tags;

        // 选集：详情页 .ep-grid 链接形如 /<分类>/<id>[-slug]/<集>/；正则兜底
        const numericId = id.split('/')[1];
        const epSet = {};
        const epRe = new RegExp('/(?:duanju|manju|zhenrenju|shipin)/' + numericId + '(?:-[^/"]+)?/([1-9]\\d*)/', 'g');
        let em;
        while ((em = epRe.exec(got.html))) epSet[em[1]] = true;
        let epNums = Object.keys(epSet).map(Number).sort(function (a, b) { return a - b; });
        if (!epNums.length) epNums = [1];
        const episodes = epNums.map(function (n, i) {
          return { id: String(n), index: i + 1, episodeNumber: n, label: String(n) };
        });
        detail.episodeCount = episodes.length;
        detail.totalEpisodes = episodes.length;
        detail.playlists = [{ id: 'main', label: '正片', kind: 'main', episodes: episodes }];
        return detail;
      },

      async resolvePlayback(params, ctx) {
        const mediaId = String((params && params.mediaId) || '').trim();
        if (!validId(mediaId)) fail('INVALID_ARGUMENT', '缺少作品 ID');
        const numericId = mediaId.split('/')[1];
        const epNum = parseInt((params && params.episodeId) || '1', 10);
        if (!Number.isFinite(epNum) || epNum <= 0) fail('INVALID_ARGUMENT', '分集无效');

        // 请求体必须是空 JSON，与黄果/黄桃同一套播放接口
        const res = await hg.http.fetch({
          url: origin() + '/api/videos/' + numericId + '/episodes/' + epNum + '/playback',
          method: 'POST',
          headers: headers({ Origin: origin(), Accept: 'application/json, text/plain, */*' }),
          body: { json: {} },
          responseType: 'json',
          timeoutMs: 15000,
          retry: 0,
          signal: ctx && ctx.signal,
        });
        if (!res.ok) fail('UPSTREAM_ERROR', '播放暂时不可用（HTTP ' + res.status + '）');
        const body = res.data;
        const data = body && body.data;
        if (!body || body.status !== 1 || !data) {
          fail('CONTENT_LOCKED', (body && body.msg) || '该分集暂无可用播放地址');
        }

        const streamHeaders = headers();
        const cdn = data.cdn;
        if (cdn && cdn.m3u8Enabled && typeof cdn.authValue === 'string' && cdn.authValue) {
          streamHeaders['x-cdn-auth'] = cdn.authValue;
          if (cdn.app != null) streamHeaders['x-cdn-app'] = String(cdn.app);
        }

        const raw = data.streams || {};
        const order = ['main', 'hevc', 'preview'];
        const streams = [];
        const seen = {};
        for (let i = 0; i < order.length; i++) {
          const url = raw[order[i]];
          if (typeof url !== 'string' || !url || seen[url]) continue;
          seen[url] = true;
          const stream = {
            url: url,
            kind: 'media',
            format: /\.m3u8(\?|$)/i.test(url) ? 'hls' : 'progressive',
            label: order[i] === 'hevc' ? 'HEVC' : order[i] === 'preview' ? '预览' : '正片',
            headers: streamHeaders,
          };
          if (order[i] === 'hevc') stream.codec = 'hevc';
          streams.push(stream);
        }
        if (!streams.length) fail('CONTENT_LOCKED', '没拿到播放地址，可能尚未更新');

        const out = { streams: streams };
        const ts = Number(data.timestamp);
        if (Number.isFinite(ts) && ts > 0) {
          const expireMs = ts * 1000 - 60 * 1000;
          if (expireMs > Date.now()) out.expiresAt = expireMs;
        }
        return out;
      },

      matchUrl(params) {
        let u;
        try {
          u = new URL(String((params && params.url) || ''));
        } catch (err) {
          return null;
        }
        const host = u.hostname.toLowerCase().replace(/^www\./, '');
        if (host !== '91crdjai.com') return null;
        const m = u.pathname.match(/^\/(duanju|manju|zhenrenju|shipin)\/([1-9]\d*)(?:-[^/]+)?\/(?:([1-9]\d*)\/)?$/);
        if (!m) return null;
        const out = { mediaId: m[1] + '/' + m[2] };
        if (m[3]) out.episodeId = m[3];
        return out;
      },
    },
  };
}
