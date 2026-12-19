export const meta = {
  id: 'xiangjiao.source',
  name: '香蕉短剧',
  version: '1.0.0',
  protocol: 1,
  description: '香蕉短剧（xjdj02.com）：AI短剧/AI漫剧/AI换脸/AI魔改分类与标签、搜索、详情分集与 HLS 播放。列表封面为 AES 密文图床（密钥运行时轮换），列表暂无封面，详情封面正常。',
  author: 'community',
  kind: 'source',
  mature: true,
  linkDomains: ['xjdj02.com', 'xjdj03.com', 'xjduanju.com', 'www.xjdj02.com', 'www.xjdj03.com'],
  defaultHeaders: {
    Referer: 'https://xjdj02.com/',
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
  },
  timeouts: { read: 20, playback: 30 },
};

const SITE = 'https://xjdj02.com';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';

// 主分类（导航实测）；pageStyle: num=/<n>/，path=/page/n，tag=/page/n/，none=单页
const CATEGORIES = [
  { id: 'ai-duanju', label: 'AI短剧', path: '/ai-duanju/', pageStyle: 'num' },
  { id: 'ai-manju', label: 'AI漫剧', path: '/ai-manju/', pageStyle: 'num' },
  { id: 'ai-huanlian', label: 'AI换脸', path: '/ai-huanlian/', pageStyle: 'num' },
  { id: 'ai-mogai', label: 'AI魔改', path: '/ai-mogai/', pageStyle: 'num' },
  { id: 'newest', label: '全部上新', path: '/newest', pageStyle: 'path' },
  { id: 'recommend', label: '精选推荐', path: '/recommend', pageStyle: 'path' },
  { id: 'ranks', label: '排行榜', path: '/ranks/hot/', pageStyle: 'none' },
];

// 标签（首页实测 slug）
const TAGS = [
  ['aiduanju', 'AI短剧'], ['aimanju', 'AI漫剧'], ['shunv', '熟女'], ['xiaoyuan', '校园'],
  ['chuanyue', '穿越'], ['zhichang', '职场'], ['dushi', '都市'], ['qihuan', '奇幻'],
  ['mingxing', '明星'], ['wanghong', '网红'], ['guochan', '国产'], ['nvshen', '女神'],
  ['shaonv', '少女'], ['heisi', '黑丝'], ['siwa', '丝袜'], ['zhifu', '制服'],
  ['hushi', '护士'], ['laoshi', '老师'], ['jiudian', '酒店'], ['zhubo', '主播'],
  ['qicheng', '骑乘'], ['koujiao', '口交'],
];

export default function (hg) {
  function origin() {
    const cur = hg.endpoint && hg.endpoint.current;
    if (cur && typeof cur.url === 'string' && cur.url) return cur.url.replace(/\/$/, '');
    return SITE;
  }

  function headers() {
    return {
      Accept: 'text/html,application/xhtml+xml,application/json,*/*',
      'User-Agent': UA,
      Referer: origin() + '/',
    };
  }

  function fail(code, message, extra) {
    throw new hg.PluginError(code, message, extra);
  }

  function pageOf(cursor) {
    const n = parseInt(cursor || '1', 10);
    return Number.isFinite(n) && n > 0 ? n : 1;
  }

  function decodeEntities(s) {
    return String(s || '')
      .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"').replace(/&#0?39;|&apos;/g, "'").replace(/&nbsp;/g, ' ')
      .replace(/&#(\d+);/g, function (_, n) { return String.fromCharCode(Number(n)); })
      .trim();
  }

  function textOf(html) {
    return decodeEntities(String(html || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' '));
  }

  function absUrl(raw) {
    const s = decodeEntities(raw || '');
    if (!s) return '';
    if (/^https?:\/\//i.test(s)) return s;
    if (s.indexOf('//') === 0) return 'https:' + s;
    return origin() + (s.charAt(0) === '/' ? s : '/' + s);
  }

  // ---- 网络 ----------------------------------------------------------------

  async function fetchPage(path, ctx, label) {
    const res = await hg.http.fetch({
      url: origin() + path,
      method: 'GET',
      headers: headers(),
      responseType: 'text',
      timeoutMs: 20000,
      retry: 1,
      signal: ctx && ctx.signal,
    });
    if (!res.ok) {
      if (res.status === 404) fail('NOT_FOUND', '内容不存在');
      if (res.status === 403 || res.status === 429) {
        fail('UPSTREAM_ERROR', (label || '站点') + '拒绝访问（HTTP ' + res.status + '），换个节点再试');
      }
      fail('UPSTREAM_ERROR', (label || '站点') + '暂时不可用（HTTP ' + res.status + '）');
    }
    const body = typeof res.data === 'string' ? res.data : '';
    if (/Just a moment|cf-challenge|请完成人机验证/.test(body)) {
      fail('UPSTREAM_ERROR', '源站需要人机验证，请稍后重试');
    }
    return body;
  }

  // ---- 列表解析 ------------------------------------------------------------
  // 卡片：<div class="xj-dcard"><a href="/detail/<id>/" aria-label="标题" class="xj-dcard__cover">
  //       <img data-enc-src="加密封面.bnc" alt="标题"><span class="xj-dcard__eps">全1集/更新至4集</span></a>
  //       <h3 class="xj-dcard__title">…<p class="xj-dcard__desc">简介
  //       <div class="xj-dcard__tags"><a href="/tag/<slug>/" class="xj-dcard__tag">标签</a>
  // 封面 .bnc 是 AES-ECB 密文，密钥由运行时脚本按时间派生、定期轮换，
  // 插件层拿不到稳定密钥，列表不给封面（详情页 og:image 是明文图）。
  function parseCards(html) {
    const items = [];
    const seen = {};
    const chunks = String(html || '').split(/class="xj-dcard"/);
    for (let i = 1; i < chunks.length && items.length < 60; i++) {
      const chunk = chunks[i];
      const idm = chunk.match(/href="\/detail\/([A-Za-z0-9_-]+)\/"/);
      if (!idm || seen[idm[1]]) continue;
      let title = '';
      const aria = chunk.match(/aria-label="([^"]+)"/);
      if (aria) title = decodeEntities(aria[1]);
      if (!title) {
        const alt = chunk.match(/<img[^>]*alt="([^"]*)"/);
        if (alt) title = decodeEntities(alt[1]);
      }
      if (!title) continue;
      seen[idm[1]] = true;
      const item = { id: idm[1], title: title.slice(0, 240), type: 'short', entryEpisodeId: '1' };
      const eps = chunk.match(/xj-dcard__eps"[^>]*>([\s\S]*?)<\/span>/);
      if (eps) {
        const t = textOf(eps[1]);
        const m = t.match(/(?:全|更新至)(\d+)集/);
        if (m) {
          item.episodeCount = Number(m[1]);
          if (t.indexOf('全') >= 0) {
            item.totalEpisodes = Number(m[1]);
            item.status = 'finished';
          } else {
            item.status = 'ongoing';
          }
        }
      }
      const desc = chunk.match(/xj-dcard__desc"[^>]*>([\s\S]*?)<\/p>/);
      if (desc) {
        const d = textOf(desc[1]);
        if (d) item.description = d.slice(0, 500);
      }
      const tags = [];
      const tagRe = /xj-dcard__tag"[^>]*>([^<]+)</g;
      let tm;
      while ((tm = tagRe.exec(chunk)) && tags.length < 10) {
        const t = decodeEntities(tm[1]);
        if (t) tags.push(t.slice(0, 30));
      }
      if (tags.length) item.tags = tags;
      items.push(item);
    }
    return items;
  }

  // 排行榜/上新页卡片形态可能不同，兜底：抓所有 /detail/ 链接 + 相邻标题文本
  function parseFallback(html) {
    const items = [];
    const seen = {};
    const re = /href="\/detail\/([A-Za-z0-9_-]+)\/"[^>]*(?:aria-label="([^"]+)")?[^>]*>([\s\S]{0,300}?)<\/a>/g;
    let m;
    while ((m = re.exec(String(html || ''))) && items.length < 60) {
      const id = m[1];
      if (seen[id]) continue;
      let title = m[2] ? decodeEntities(m[2]) : textOf(m[3]);
      title = title.replace(/^(立即播放|新上架|全\d+集|\d+天前更新至\d+集)\s*/, '').trim();
      if (!title || title === '立即播放') continue;
      seen[id] = true;
      items.push({ id: id, title: title.slice(0, 240), type: 'short', entryEpisodeId: '1' });
    }
    return items;
  }

  function parseList(html) {
    const cards = parseCards(html);
    return cards.length ? cards : parseFallback(html);
  }

  function listPath(cat, page) {
    if (page <= 1) return cat.path;
    if (cat.pageStyle === 'num') return cat.path + page + '/';
    if (cat.pageStyle === 'path') return cat.path + '/page/' + page;
    if (cat.pageStyle === 'tag') return cat.path + 'page/' + page + '/';
    return null;
  }

  async function listCategory(cat, page, ctx) {
    const path = listPath(cat, page);
    if (!path) return { items: [], next: null };
    const html = await fetchPage(path, ctx, cat.label);
    const items = parseList(html);
    // 分类页 30 条/页、标签页 20 条/页；满页才给下一页
    const full = cat.pageStyle === 'tag' ? items.length >= 20 : items.length >= 24;
    const next = cat.pageStyle !== 'none' && full ? String(page + 1) : null;
    return { items: items, next: next };
  }

  function findCategory(id) {
    for (let i = 0; i < CATEGORIES.length; i++) {
      if (CATEGORIES[i].id === id) return CATEGORIES[i];
    }
    if (id.indexOf('tag:') === 0) {
      const slug = id.slice(4);
      for (let i = 0; i < TAGS.length; i++) {
        if (TAGS[i][0] === slug) {
          return { id: id, label: TAGS[i][1], path: '/tag/' + slug + '/', pageStyle: 'tag' };
        }
      }
      return { id: id, label: slug, path: '/tag/' + encodeURIComponent(slug) + '/', pageStyle: 'tag' };
    }
    return null;
  }

  // ---- 详情与播放 ----------------------------------------------------------

  function episodeCountOf(html, id) {
    const links = {};
    const re = new RegExp('href="/video/' + id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '/(?:ep-(\\d+)\\/)?"', 'g');
    let m;
    let max = 0;
    while ((m = re.exec(html))) {
      const n = m[1] ? Number(m[1]) : 1;
      links[n] = true;
      if (n > max) max = n;
    }
    if (max > 0) return max;
    const t = textOf(html);
    const mm = t.match(/(?:全|更新至)(\d+)集/);
    return mm ? Number(mm[1]) : 1;
  }

  return {
    endpoints: {
      list() {
        return [
          { id: 'main', label: '主站', url: 'https://xjdj02.com' },
          { id: 'backup', label: '备用站', url: 'https://xjdj03.com' },
        ];
      },
    },

    home: {
      async getSections(params, ctx) {
        const defs = [
          { id: 'recommend', title: '精选推荐', layout: 'grid' },
          { id: 'ai-duanju', title: 'AI短剧', layout: 'row' },
          { id: 'newest', title: '全部上新', layout: 'row' },
          { id: 'ai-manju', title: 'AI漫剧', layout: 'row' },
          { id: 'ai-mogai', title: 'AI魔改', layout: 'row' },
        ];
        const results = await Promise.all(defs.map(function (d) {
          const cat = findCategory(d.id);
          return listCategory(cat, 1, ctx).catch(function () { return null; });
        }));
        const sections = [];
        for (let i = 0; i < defs.length; i++) {
          const r = results[i];
          if (!r || !r.items.length) continue;
          sections.push({
            id: defs[i].id,
            title: defs[i].title,
            layout: defs[i].layout,
            imageAspect: 'portrait',
            items: r.items.slice(0, 24),
            more: true,
          });
        }
        if (!sections.length) fail('UPSTREAM_ERROR', '首页暂时没有内容');
        return { items: sections, next: null };
      },

      async listSection(params, ctx) {
        const id = String((params && params.sectionId) || '');
        const cat = findCategory(id);
        if (!cat) return { items: [], next: null };
        return listCategory(cat, pageOf(params && params.cursor), ctx);
      },
    },

    feed: {
      async list(params, ctx) {
        return listCategory(findCategory('recommend'), pageOf(params && params.cursor), ctx);
      },
    },

    catalog: {
      getCategories() {
        const out = CATEGORIES.map(function (c) { return { id: c.id, label: c.label }; });
        out.push({
          id: 'tags',
          label: '标签',
          children: TAGS.map(function (t) { return { id: 'tag:' + t[0], label: t[1] }; }),
        });
        return out;
      },

      async list(params, ctx) {
        const id = String((params && params.categoryId) || 'ai-duanju');
        const cat = findCategory(id === 'tags' ? 'tag:aiduanju' : id);
        if (!cat) return { items: [], next: null };
        return listCategory(cat, pageOf(params && params.cursor), ctx);
      },
    },

    search: {
      async search(params, ctx) {
        const q = String((params && params.query) || '').trim();
        if (!q) return { items: [], next: null };
        const page = pageOf(params && params.cursor);
        // /search?q= 会 301 到 /search/<词>，分页是 /search/<词>/page-<n>
        const path = '/search/' + encodeURIComponent(q) + (page > 1 ? '/page-' + page : '');
        const html = await fetchPage(path, ctx, '搜索');
        const items = parseList(html);
        return { items: items, next: items.length >= 20 ? String(page + 1) : null };
      },
    },

    media: {
      async getDetail(params, ctx) {
        const id = String((params && params.id) || '').trim();
        if (!id) fail('INVALID_ARGUMENT', '缺少作品 ID');
        const html = await fetchPage('/detail/' + encodeURIComponent(id) + '/', ctx, '详情');

        let title = '';
        const ogt = html.match(/property="og:title" content="([^"]+)"/);
        if (ogt) title = decodeEntities(ogt[1]).replace(/\s*-\s*.*$/, '').trim();
        if (!title) {
          const tt = html.match(/<title>([^<]+)<\/title>/);
          if (tt) title = decodeEntities(tt[1]).replace(/\s*-\s*.*$/, '').trim();
        }
        if (!title) fail('UPSTREAM_CHANGED', '详情结构已变化');

        const detail = { id: id, title: title.slice(0, 240), type: 'short', entryEpisodeId: '1' };

        const ogi = html.match(/property="og:image" content="([^"]+)"/);
        if (ogi) detail.cover = absUrl(ogi[1]);

        const ogd = html.match(/property="og:description" content="([^"]+)"/);
        if (ogd) {
          const d = decodeEntities(ogd[1]).replace(/在线高清观看.*$/, '').trim();
          if (d) detail.description = d.slice(0, 1000);
        }

        const tags = [];
        const tagRe = /href="\/tag\/[A-Za-z0-9_-]+\/"[^>]*>([^<]{1,30})</g;
        let tm;
        const seenTag = {};
        while ((tm = tagRe.exec(html)) && tags.length < 15) {
          const t = decodeEntities(tm[1]);
          if (t && !seenTag[t]) {
            seenTag[t] = true;
            tags.push(t);
          }
        }
        if (tags.length) detail.tags = tags;

        const count = episodeCountOf(html, id);
        const episodes = [];
        for (let n = 1; n <= count && n <= 2000; n++) {
          episodes.push({ id: String(n), index: n, episodeNumber: n, label: String(n) });
        }
        detail.episodeCount = count;
        detail.playlists = [{ id: 'main', label: '正片', kind: 'main', episodes: episodes }];
        return detail;
      },

      async resolvePlayback(params, ctx) {
        const mediaId = String((params && params.mediaId) || '').trim();
        if (!mediaId) fail('INVALID_ARGUMENT', '缺少作品 ID');
        const epNum = parseInt((params && params.episodeId) || '1', 10);
        if (!Number.isFinite(epNum) || epNum <= 0) fail('INVALID_ARGUMENT', '分集无效');

        // 播放页 page-data 里有 content_id 与每集 chapter_id，取流接口认这两个
        const playPath = '/video/' + encodeURIComponent(mediaId) + '/' + (epNum > 1 ? 'ep-' + epNum + '/' : '');
        const html = await fetchPage(playPath, ctx, '播放页');
        const pdm = html.match(/id="page-data"[^>]*>([\s\S]*?)<\/script>/);
        if (!pdm) fail('UPSTREAM_CHANGED', '播放页结构已变化');
        // content_id/chapter_id 是 19 位雪花 ID，JSON.parse 会丢精度，必须按字符串刮
        const raw = pdm[1];
        const idm = raw.match(/"id"\s*:\s*"?(\d{10,})"?/);
        const contentId = idm ? idm[1] : '';
        const epIds = [];
        const epRe = /"id"\s*:\s*"?(\d{10,})"?\s*,\s*"label"/g;
        let em2;
        while ((em2 = epRe.exec(raw))) epIds.push(em2[1]);
        const chapterId = epIds[epNum - 1] || epIds[0] || '';
        if (!contentId || !chapterId) fail('UPSTREAM_CHANGED', '播放页结构已变化');

        const res = await hg.http.fetch({
          url: origin() + '/api/web/content/' + encodeURIComponent(contentId) + '/play',
          method: 'POST',
          headers: Object.assign(headers(), { 'Content-Type': 'application/json', Referer: origin() + playPath }),
          body: { json: { chapter_id: chapterId } },
          responseType: 'json',
          timeoutMs: 20000,
          retry: 0,
          signal: ctx && ctx.signal,
        });
        if (!res.ok) fail('UPSTREAM_ERROR', '取流失败（HTTP ' + res.status + '）');
        const body = res.data;
        if (!body || typeof body !== 'object') fail('UPSTREAM_CHANGED', '取流返回结构已变化');
        if (body.code !== 0) {
          const msg = typeof body.msg === 'string' ? body.msg : '';
          fail('CONTENT_LOCKED', msg || '没拿到播放地址，可能需要登录或购买');
        }
        const sources = body.data && Array.isArray(body.data.sources) ? body.data.sources : [];
        const streams = [];
        for (let i = 0; i < sources.length; i++) {
          const s = sources[i];
          if (!s || typeof s.url !== 'string' || !s.url) continue;
          streams.push({
            url: s.url,
            kind: 'media',
            format: s.container === 'hls' || /\.m3u8(\?|$)/i.test(s.url) ? 'hls' : 'progressive',
            label: '正片',
            headers: { Referer: origin() + '/', 'User-Agent': UA },
          });
        }
        if (!streams.length) fail('CONTENT_LOCKED', '没拿到播放地址，可能需要登录或购买');

        const out = { streams: streams };
        // 签名地址带 expired=<unix秒>，留 60 秒余量
        const em = streams[0].url.match(/[?&]expired=(\d{9,})/);
        if (em) {
          const expireMs = Number(em[1]) * 1000 - 60 * 1000;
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
        if (host !== 'xjdj02.com' && host !== 'xjdj03.com' && host !== 'xjduanju.com') return null;
        let m = u.pathname.match(/\/detail\/([A-Za-z0-9_-]+)/);
        if (m) return { mediaId: m[1] };
        m = u.pathname.match(/\/video\/([A-Za-z0-9_-]+)(?:\/ep-(\d+))?/);
        if (m) {
          const out = { mediaId: m[1] };
          if (m[2]) out.episodeId = m[2];
          return out;
        }
        return null;
      },
    },
  };
}
