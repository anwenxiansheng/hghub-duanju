// 黄桃短剧（aihuangdou.com）HGhub 数据源插件
// 接口路径与页面结构参考 twobirdsfly/Hentai-Park（AGPL-3.0）中黄豆短剧适配器的公开源码事实，
// 本文件为独立实现；如分发本文件，请遵守 AGPL-3.0 并保留本说明。
// 只解析站点公开页面与公开播放接口，不含登录、付费绕过或内容存储。

export const meta = {
  id: 'huangdou.source',
  name: '黄桃短剧',
  version: '1.0.0',
  protocol: 1,
  description: '黄桃短剧（aihuangdou.com）：首页推荐、AI短剧/漫剧/魔改分类、排行榜、搜索、详情分集与 HLS 播放。封面走站点 AES-CBC 图床协议；播放带 CDN 鉴权头。',
  author: 'community',
  kind: 'source',
  mature: true,
  linkDomains: ['aihuangdou.com', 'www.aihuangdou.com'],
  defaultHeaders: {
    Referer: 'https://aihuangdou.com/',
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
  },
  timeouts: { read: 15, playback: 20 },
};

const SITE = 'https://aihuangdou.com';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';

// 与黄果同一套图床协议：AES-CBC、无填充，key/iv 为 16 字节 ASCII，宿主要 Base64。
const IMAGE_KEY_ASCII = 'f5d965df75336270';
const IMAGE_IV_ASCII = '97b60394abc2fbe1';

// 分类 key 即 /api/list/fragment 的 key 参数（与分类接口 route 一致）
const CATEGORIES = [
  { id: 'duanju', label: 'AI短剧' },
  { id: 'dongman-sm', label: 'AI漫剧' },
  { id: 'videos', label: 'AI魔改' },
];

const SORTS = [
  { id: 'hot', label: '热门' },
  { id: 'new', label: '最新' },
  { id: 'score', label: '高分推荐' },
  { id: 'collect', label: '收藏' },
];

const RANKS = [
  { id: 'rank:hot', label: '热门榜' },
  { id: 'rank:week', label: '推荐榜' },
  { id: 'rank:rising', label: '潜力榜' },
];

export default function (hg) {
  let imageCrypto = null;

  function origin() {
    const cur = hg.endpoint && hg.endpoint.current;
    if (cur && typeof cur.url === 'string' && cur.url) return cur.url.replace(/\/$/, '');
    return SITE;
  }

  function headers(extra) {
    const o = origin();
    return Object.assign({
      'User-Agent': UA,
      Referer: o + '/',
    }, extra || {});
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

  // ---- 网络 ----------------------------------------------------------------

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

  // ---- 卡片解析 --------------------------------------------------------------

  function textOf(node) {
    return node ? String(node.text() || '').trim() : '';
  }

  function cardItem(card) {
    const link = card.first('a');
    const href = absolute(link && link.attr('href'));
    const m = href && new URL(href).pathname.match(/^\/drama\/([1-9]\d*)\/?$/);
    if (!m) return null;
    const title = textOf(card.first('h3')) || textOf(card.first('h2'));
    if (!title) return null;
    const img = card.first('img');
    const item = { id: m[1], title: title, type: 'short', entryEpisodeId: '1' };
    const cover = coverRef(img && (img.attr('data-src') || img.attr('src')));
    if (cover) item.cover = cover;
    const score = parseFloat(textOf(card.first('.card-score')));
    if (Number.isFinite(score) && score > 0) item.score = score;
    const flag = textOf(card.first('.eps-flag'));
    const eps = flag.match(/(\d+)\s*集/);
    if (eps) item.episodeCount = Number(eps[1]);
    if (/已完结|完结/.test(flag)) item.status = 'finished';
    else if (/更新中|连载/.test(flag)) item.status = 'ongoing';
    if (flag) item.badge = flag;
    return item;
  }

  function cardsOf(doc, selector) {
    const out = [];
    const seen = {};
    const nodes = doc.select(selector) || [];
    for (let i = 0; i < nodes.length && out.length < 100; i++) {
      const item = cardItem(nodes[i]);
      if (!item || seen[item.id]) continue;
      seen[item.id] = true;
      out.push(item);
    }
    return out;
  }

  function pagerNext(html, page) {
    const m = String(html).match(/data-page-jump[^>]*data-pages="(\d+)"/) ||
      String(html).match(/data-pages="(\d+)"[^>]*data-page-jump/);
    if (!m) return null;
    const pages = Number(m[1]);
    return Number.isFinite(pages) && page < pages ? String(page + 1) : null;
  }

  async function listFragment(channel, sort, page, ctx) {
    const got = await fetchDoc('/api/list/fragment', {
      query: { scope: 'ninechannel', key: channel, sort: sort, page: page },
      ctx: ctx,
      label: '列表',
    });
    const items = cardsOf(got.doc, '.drama-card');
    return { items: items, next: items.length ? pagerNext(got.html, page) : null };
  }

  async function rankItems(type, ctx) {
    const path = '/rankings/' + (type === 'hot' ? '' : type + '/');
    const got = await fetchDoc(path, { ctx: ctx, label: '排行榜' });
    let items = cardsOf(got.doc, '.rank-lead');
    items = items.concat(cardsOf(got.doc, '.rank-runner'), cardsOf(got.doc, '.rank-row'));
    const seen = {};
    return items.filter(function (it) {
      if (seen[it.id]) return false;
      seen[it.id] = true;
      return true;
    });
  }

  // ---- 插件对象 --------------------------------------------------------------

  return {
    endpoints: {
      list() {
        return [{ id: 'main', label: '主站', url: SITE }];
      },
    },

    home: {
      async getSections(params, ctx) {
        const sections = [];

        const heroTask = fetchDoc('/', { ctx: ctx, label: '首页' }).catch(function () { return null; });
        const rankTask = rankItems('hot', ctx).catch(function () { return []; });
        const catTasks = CATEGORIES.map(function (c) {
          return listFragment(c.id, 'hot', 1, ctx).catch(function () { return { items: [] }; });
        });
        const done = await Promise.all([heroTask, rankTask].concat(catTasks));

        const home = done[0];
        if (home) {
          const heroItems = [];
          const seen = {};
          const nodes = home.doc.select('.hero-card') || [];
          for (let i = 0; i < nodes.length; i++) {
            const m = String(nodes[i].attr('data-url') || '').match(/^\/drama\/([1-9]\d*)\/?$/);
            const title = String(nodes[i].attr('data-title') || '').trim();
            if (!m || !title || seen[m[1]]) continue;
            seen[m[1]] = true;
            const item = { id: m[1], title: title, type: 'short', entryEpisodeId: '1' };
            const img = nodes[i].first('img');
            const cover = coverRef(img && (img.attr('data-src') || img.attr('src')));
            if (cover) {
              item.cover = cover;
              item.backdrop = cover;
            }
            const score = Number(nodes[i].attr('data-score'));
            if (Number.isFinite(score) && score > 0) item.score = score;
            heroItems.push(item);
          }
          if (heroItems.length) {
            sections.push({ id: 'hero', title: '热播推荐', layout: 'banner', imageAspect: 'portrait', items: heroItems.slice(0, 8) });
          }
        }

        const rank = done[1];
        if (rank.length) {
          sections.push({ id: 'rank:hot', title: '热门榜', layout: 'row', imageAspect: 'portrait', items: rank, more: true });
        }

        for (let i = 0; i < CATEGORIES.length; i++) {
          const items = done[2 + i].items;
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
        if (id.indexOf('rank:') === 0) {
          return { items: page > 1 ? [] : await rankItems(id.slice(5), ctx), next: null };
        }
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
        out.push({ id: 'ranks', label: '排行榜', children: RANKS });
        return out;
      },

      getFilters(params) {
        const id = String((params && params.categoryId) || '');
        const known = CATEGORIES.some(function (c) { return c.id === id; });
        return known ? { sorts: SORTS } : {};
      },

      async list(params, ctx) {
        const id = String((params && params.categoryId) || 'duanju');
        const page = pageOf(params && params.cursor);
        if (id === 'ranks' || id.indexOf('rank:') === 0) {
          const type = id === 'ranks' ? 'hot' : id.slice(5);
          return { items: page > 1 ? [] : await rankItems(type, ctx), next: null };
        }
        const sort = SORTS.some(function (s) { return s.id === (params && params.sort); }) ? params.sort : 'hot';
        return listFragment(id, sort, page, ctx);
      },
    },

    search: {
      async search(params, ctx) {
        const q = String((params && params.query) || '').trim();
        if (!q) return { items: [], next: null };
        const page = pageOf(params && params.cursor);
        const path = '/search/video/' + encodeURIComponent(q) + '/' + (page > 1 ? page + '/' : '');
        const got = await fetchDoc(path, { ctx: ctx, label: '搜索' });
        const items = cardsOf(got.doc, '.drama-card');
        return { items: items, next: items.length ? pagerNext(got.html, page) : null };
      },
    },

    media: {
      async getDetail(params, ctx) {
        const id = String((params && params.id) || '').trim();
        if (!/^[1-9]\d*$/.test(id)) fail('INVALID_ARGUMENT', '缺少作品 ID');

        const got = await fetchDoc('/drama/' + id + '/', { ctx: ctx, label: '详情' });
        const doc = got.doc;
        const top = doc.first('.detail-top');
        if (!top) fail('UPSTREAM_CHANGED', '详情结构已变化');
        const title = textOf(top.first('h1'));
        if (!title) fail('UPSTREAM_CHANGED', '详情结构已变化');

        const detail = { id: id, title: title, type: 'short', entryEpisodeId: '1' };
        const coverBox = top.first('.detail-cover');
        const img = coverBox ? coverBox.first('img') : top.first('img');
        const cover = coverRef(img && (img.attr('data-src') || img.attr('src')));
        if (cover) detail.cover = cover;

        const intro = textOf(doc.first('#nineDetailIntro'));
        if (intro) detail.description = intro;

        const stats = top.first('.detail-stats');
        const score = parseFloat(textOf(stats && stats.first('em')));
        if (Number.isFinite(score) && score > 0) detail.score = score;

        const tags = [];
        const tagRe = /href="\/tag\/[^"]*"[^>]*>([^<]+)</g;
        let tm;
        while ((tm = tagRe.exec(got.html)) && tags.length < 20) {
          const name = tm[1].trim();
          if (name && tags.indexOf(name) < 0) tags.push(name);
        }
        if (tags.length) detail.tags = tags;

        // 选集：优先选集网格链接，单片则只有 1 集
        const epSet = {};
        const epRe = new RegExp('/video/' + id + '/(?:([1-9]\\d*)/)?(?=["\'?#])', 'g');
        let em;
        while ((em = epRe.exec(got.html))) epSet[em[1] || '1'] = true;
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
        if (!/^[1-9]\d*$/.test(mediaId)) fail('INVALID_ARGUMENT', '缺少作品 ID');
        const epNum = parseInt((params && params.episodeId) || '1', 10);
        if (!Number.isFinite(epNum) || epNum <= 0) fail('INVALID_ARGUMENT', '分集无效');

        // 请求体必须是空 JSON，与黄果同一套播放接口
        const res = await hg.http.fetch({
          url: origin() + '/api/videos/' + mediaId + '/episodes/' + epNum + '/playback',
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

        const raw = data.streams || {};
        const streamHeaders = headers();
        const cdn = data.cdn;
        if (cdn && cdn.m3u8Enabled && typeof cdn.authValue === 'string' && cdn.authValue) {
          streamHeaders['x-cdn-auth'] = cdn.authValue;
          if (cdn.app != null) streamHeaders['x-cdn-app'] = String(cdn.app);
        }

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
        if (host !== 'aihuangdou.com') return null;
        const m = u.pathname.match(/^\/(?:drama|video)\/([1-9]\d*)(?:\/([1-9]\d*))?\/?$/);
        if (!m) return null;
        const out = { mediaId: m[1] };
        if (m[2]) out.episodeId = m[2];
        return out;
      },
    },
  };
}
