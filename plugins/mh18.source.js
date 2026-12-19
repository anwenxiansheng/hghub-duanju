export const meta = {
  id: 'mh18.source',
  name: '禁漫天堂视频',
  version: '1.0.0',
  protocol: 1,
  description: '禁漫天堂（18mh.net）动漫视频：里番视频、H动漫、同人热播、3D动漫与标签分类，搜索、详情与 HLS 播放。封面 .bnc 密文换同路径明文图；播放地址带时效 token，每次播放重新取详情页刷新。',
  author: 'community',
  kind: 'source',
  mature: true,
  linkDomains: ['18mh.net', 'www.18mh.net'],
  defaultHeaders: {
    Referer: 'https://18mh.net/cartoon/all',
    'User-Agent': 'Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36',
  },
  timeouts: { read: 20, playback: 30 },
};

const SITE = 'https://18mh.net';
const UA = 'Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36';

// 站点已拆栏目：/cartoon 动漫（里番）、/mv 视频、/drama 短剧。本插件只做动漫。
// 动漫分类只有同人热播/3D动漫两个代码分类，里番靠标签页。
const CATEGORIES = [
  { id: 'all', label: '全部动漫', path: '/cartoon/all', pageStyle: 'page' },
  { id: 'tag:里番视频', label: '里番视频', path: '/cartoon/tag/' + encodeURIComponent('里番视频'), pageStyle: 'num' },
  { id: 'tag:h动漫', label: 'H动漫', path: '/cartoon/tag/' + encodeURIComponent('h动漫'), pageStyle: 'num' },
  { id: 'trrb', label: '同人热播', path: '/cartoon/all/trrb', pageStyle: 'num' },
  { id: '3ddm', label: '3D动漫', path: '/cartoon/all/3ddm', pageStyle: 'num' },
];

const TAGS = ['巨乳', '口交', '后入', '口爆', '内射中出', '御姐', 'JK', '痴女', '丝袜', '调教', '萝莉', '潮吹', '3P', '苗条', '白虎', '乳交', '魔法少女'];

export default function (hg) {
  function origin() {
    const cur = hg.endpoint && hg.endpoint.current;
    if (cur && typeof cur.url === 'string' && cur.url) return cur.url.replace(/\/$/, '');
    return SITE;
  }

  function headers() {
    return {
      Accept: 'text/html,application/xhtml+xml,*/*',
      'User-Agent': UA,
      Referer: origin() + '/cartoon/all',
    };
  }

  function fail(code, message, extra) {
    throw new hg.PluginError(code, message, extra);
  }

  function num(value) {
    const n = Number(value);
    return Number.isFinite(n) ? n : undefined;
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

  // 图床 .bnc 是 AES 密文，同路径有明文图，绝大多数是 .jpg（实测），
  // 少数 .png/.webp/.jpeg 插件层没法逐张探测，先按 .jpg 给。
  function coverOf(raw) {
    const u = absUrl(raw);
    if (!u || /loading\.svg/i.test(u)) return undefined;
    return u.replace(/\.bnc(?=\?|#|$)/i, '.jpg');
  }

  function durationSec(text) {
    const m = String(text || '').trim().match(/^(?:(\d+):)?(\d{1,2}):(\d{2})$/);
    if (!m) return undefined;
    return (Number(m[1] || 0) * 3600) + (Number(m[2]) * 60) + Number(m[3]);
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
      if (res.status === 403 || res.status === 429) fail('UPSTREAM_ERROR', (label || '站点') + '拒绝访问（HTTP ' + res.status + '），可能触发了人机验证，稍后再试');
      fail('UPSTREAM_ERROR', (label || '站点') + '暂时不可用（HTTP ' + res.status + '）');
    }
    const body = typeof res.data === 'string' ? res.data : '';
    if (/Just a moment|cf-challenge|请完成人机验证/.test(body)) {
      fail('UPSTREAM_ERROR', '源站需要人机验证，请稍后重试');
    }
    return body;
  }

  // ---- 列表解析 ------------------------------------------------------------

  // 卡片：<li class="jm-vcard">…<a href="/cartoon/detail/<id>"><img data-src="封面" alt="标题">
  //       <span class="jm-vcard__dur">14:00</span>…<span class="jm-tag">标签</span>
  function parseCards(html) {
    const items = [];
    const seen = {};
    const chunks = String(html || '').split(/<li class="jm-vcard">/);
    for (let i = 1; i < chunks.length && items.length < 60; i++) {
      const chunk = chunks[i];
      const idm = chunk.match(/href="\/(?:cartoon|mv)\/detail\/(\d{1,10})"/);
      if (!idm || seen[idm[1]]) continue;
      const img = chunk.match(/<img[^>]*>/);
      let title = '';
      let cover;
      if (img) {
        const alt = img[0].match(/alt="([^"]*)"/);
        if (alt) title = decodeEntities(alt[1]);
        const src = img[0].match(/data-src="([^"]*)"/) || img[0].match(/\ssrc="([^"]*)"/);
        if (src) cover = coverOf(src[1]);
      }
      if (!title) {
        const h = chunk.match(/jm-vcard__title[^>]*>([\s\S]*?)<\/h3>/);
        if (h) title = textOf(h[1]);
      }
      if (!title) continue;
      seen[idm[1]] = true;
      const item = { id: idm[1], title: title.slice(0, 240), type: 'video', entryEpisodeId: '1' };
      if (cover) item.cover = cover;
      const dur = chunk.match(/jm-vcard__dur[^>]*>([^<]+)</);
      if (dur) {
        const sec = durationSec(dur[1]);
        if (sec) item.durationSec = sec;
      }
      const tags = [];
      const tagRe = /class="jm-tag"[^>]*>([\s\S]*?)<\/span>/g;
      let tm;
      while ((tm = tagRe.exec(chunk)) && tags.length < 10) {
        const t = textOf(tm[1]);
        if (t) tags.push(t.slice(0, 30));
      }
      if (tags.length) item.tags = tags;
      items.push(item);
    }
    return items;
  }

  // 搜索行：<a class="jm-rrow" href="/cartoon/detail/<id>" data-type="video">…
  function parseSearchRows(html) {
    const items = [];
    const seen = {};
    const chunks = String(html || '').split(/<a class="jm-rrow"/);
    for (let i = 1; i < chunks.length && items.length < 60; i++) {
      const chunk = chunks[i];
      const idm = chunk.match(/href="\/(?:cartoon|mv)\/detail\/(\d{1,10})"/);
      if (!idm || seen[idm[1]]) continue;
      const titleEl = chunk.match(/jm-rrow__title[^>]*>([\s\S]*?)<\//);
      const img = chunk.match(/<img[^>]*>/);
      let title = titleEl ? textOf(titleEl[1]) : '';
      let cover;
      if (img) {
        if (!title) {
          const alt = img[0].match(/alt="([^"]*)"/);
          if (alt) title = decodeEntities(alt[1]);
        }
        const src = img[0].match(/data-src="([^"]*)"/) || img[0].match(/\ssrc="([^"]*)"/);
        if (src) cover = coverOf(src[1]);
      }
      if (!title) continue;
      seen[idm[1]] = true;
      const item = { id: idm[1], title: title.slice(0, 240), type: 'video', entryEpisodeId: '1' };
      if (cover) item.cover = cover;
      const timeEl = chunk.match(/jm-rrow__time[^>]*>([^<]+)</);
      if (timeEl) {
        const sec = durationSec(timeEl[1]);
        if (sec) item.durationSec = sec;
      }
      items.push(item);
    }
    return items;
  }

  function hasNext(html, page) {
    const re = /href="([^"]+)"[^>]*>\s*下一页/g;
    let m;
    while ((m = re.exec(html))) {
      if (m[1].endsWith('/page/' + (page + 1)) || m[1].endsWith('/' + (page + 1))) return true;
    }
    return false;
  }

  function pagePath(base, style, page) {
    if (page <= 1) return base;
    return style === 'page' ? base + '/page/' + page : base + '/' + page;
  }

  async function listAt(base, style, page, ctx, label) {
    const html = await fetchPage(pagePath(base, style, page), ctx, label);
    const items = parseCards(html);
    if (!items.length && page === 1 && html.indexOf('jm-vcard') < 0 && html.indexOf('jm-grid') < 0) {
      fail('UPSTREAM_CHANGED', (label || '列表') + '结构已变化');
    }
    return { items: items, next: items.length && hasNext(html, page) ? String(page + 1) : null };
  }

  function categoryOf(id) {
    for (let i = 0; i < CATEGORIES.length; i++) if (CATEGORIES[i].id === id) return CATEGORIES[i];
    if (id.indexOf('tag:') === 0) {
      const tag = id.slice(4);
      return { id: id, label: tag, path: '/cartoon/tag/' + encodeURIComponent(tag), pageStyle: 'num' };
    }
    return CATEGORIES[0];
  }

  // ---- 详情 ----------------------------------------------------------------

  // 详情页内嵌 const _detail_ = {...}，view_url 是带时效 token 的
  // /media/m3u8 代理地址，每次播放重新取详情页刷新，不缓存。
  function extractDetail(html) {
    const marker = 'const _detail_';
    const start = String(html || '').indexOf(marker);
    if (start < 0) return null;
    let i = html.indexOf('{', start + marker.length);
    if (i < 0) return null;
    let depth = 0;
    let inStr = false;
    let esc = false;
    for (let k = i; k < html.length; k++) {
      const c = html[k];
      if (inStr) {
        if (esc) esc = false;
        else if (c === '\\') esc = true;
        else if (c === '"') inStr = false;
      } else if (c === '"') inStr = true;
      else if (c === '{') depth++;
      else if (c === '}') {
        depth--;
        if (depth === 0) {
          try { return JSON.parse(html.slice(i, k + 1)); } catch (err) { return null; }
        }
      }
    }
    return null;
  }

  async function fetchDetail(id, ctx) {
    const html = await fetchPage('/cartoon/detail/' + id, ctx, '详情');
    const data = extractDetail(html);
    if (!data || Number(data.id) !== Number(id)) fail('UPSTREAM_CHANGED', '详情结构已变化，未找到视频数据');
    return data;
  }

  function detailItem(id, d) {
    const title = decodeEntities(d.title || '');
    if (!title) fail('UPSTREAM_CHANGED', '详情结构已变化，未找到标题');
    const item = { id: String(id), title: title.slice(0, 240), type: 'video', entryEpisodeId: '1' };
    const cover = coverOf(d.cover || d.frontend_cover || d.backend_cover);
    if (cover) item.cover = cover;
    const desc = decodeEntities(d.summary || d.seo_desc || '');
    if (desc) item.description = desc.slice(0, 2000);
    const dur = num(d.duration);
    if (dur != null && dur > 0) item.durationSec = dur;
    const plays = num(d.view_count_raw != null ? d.view_count_raw : d.view_num);
    if (plays != null) item.stats = { plays: plays };
    const created = Date.parse(String(d.created_at || '').replace(' ', 'T'));
    if (Number.isFinite(created)) {
      item.publishedAt = created;
      item.year = new Date(created).getFullYear();
    }
    if (Array.isArray(d.tag)) {
      const tags = [];
      for (let i = 0; i < d.tag.length && tags.length < 20; i++) {
        const t = d.tag[i] && (d.tag[i].title || d.tag[i].name);
        if (t) tags.push(String(t).slice(0, 30));
      }
      if (tags.length) item.tags = tags;
    }
    return item;
  }

  // ---- 插件对象 ------------------------------------------------------------

  return {
    endpoints: {
      list() {
        return [{ id: 'main', label: '主站', url: SITE }];
      },
    },

    home: {
      async getSections(params, ctx) {
        const defs = [
          { id: 'tag:里番视频', title: '里番视频' },
          { id: 'all', title: '全部动漫' },
          { id: 'trrb', title: '同人热播' },
        ];
        const results = await Promise.all(defs.map(function (def) {
          const cate = categoryOf(def.id);
          return listAt(cate.path, cate.pageStyle, 1, ctx, def.title).catch(function () { return null; });
        }));
        const sections = [];
        for (let i = 0; i < defs.length; i++) {
          if (!results[i] || !results[i].items.length) continue;
          sections.push({
            id: defs[i].id,
            title: defs[i].title,
            layout: i === 0 ? 'banner' : 'row',
            imageAspect: 'landscape',
            items: i === 0 ? results[i].items.slice(0, 8).map(function (it) {
              const copy = Object.assign({}, it);
              if (!copy.backdrop && copy.cover) copy.backdrop = copy.cover;
              return copy;
            }) : results[i].items,
            more: true,
          });
        }
        if (!sections.length) fail('UPSTREAM_ERROR', '首页暂时没有内容');
        return { items: sections, next: null };
      },

      async listSection(params, ctx) {
        const cate = categoryOf(String((params && params.sectionId) || 'all'));
        return listAt(cate.path, cate.pageStyle, pageOf(params && params.cursor), ctx, cate.label);
      },
    },

    feed: {
      async list(params, ctx) {
        const cate = categoryOf('tag:里番视频');
        return listAt(cate.path, cate.pageStyle, pageOf(params && params.cursor), ctx, '里番视频');
      },
    },

    catalog: {
      async getCategories() {
        const out = CATEGORIES.map(function (c) { return { id: c.id, label: c.label }; });
        out.push({
          id: 'tags',
          label: '标签',
          children: TAGS.map(function (t) { return { id: 'tag:' + t, label: t }; }),
        });
        return out;
      },

      async list(params, ctx) {
        const id = String((params && params.categoryId) || 'all');
        const cate = categoryOf(id === 'tags' ? 'tag:里番视频' : id);
        return listAt(cate.path, cate.pageStyle, pageOf(params && params.cursor), ctx, cate.label);
      },
    },

    search: {
      async search(params, ctx) {
        const q = String((params && params.query) || '').trim();
        if (!q) return { items: [], next: null };
        const page = pageOf(params && params.cursor);
        const base = '/cartoon/search/' + encodeURIComponent(q.slice(0, 200));
        const html = await fetchPage(pagePath(base, 'page', page), ctx, '搜索');
        const items = parseSearchRows(html);
        if (!items.length && page === 1 && html.indexOf('jm-rrow') < 0 && html.indexOf('jm-rlist') < 0) {
          fail('UPSTREAM_CHANGED', '搜索结构已变化');
        }
        return { items: items, next: items.length && hasNext(html, page) ? String(page + 1) : null };
      },
    },

    media: {
      async getDetail(params, ctx) {
        const id = String((params && params.id) || '').trim();
        if (!/^\d{1,10}$/.test(id)) fail('INVALID_ARGUMENT', '缺少作品 ID');
        const d = await fetchDetail(id, ctx);
        const item = detailItem(id, d);
        const locked = !d.view_url && num(d.coin) > 0;
        const episode = { id: '1', index: 1, episodeNumber: 1, label: '正片' };
        if (item.durationSec) episode.durationSec = item.durationSec;
        if (locked) {
          episode.locked = true;
          episode.lockReason = '需要金币或会员';
        }
        return Object.assign({}, item, {
          episodeCount: 1,
          totalEpisodes: 1,
          playlists: [{ id: 'main', label: '正片', kind: 'main', episodes: [episode] }],
        });
      },

      async resolvePlayback(params, ctx) {
        const mediaId = String((params && params.mediaId) || '').trim();
        if (!/^\d{1,10}$/.test(mediaId)) fail('INVALID_ARGUMENT', '缺少作品 ID');
        // 播放地址带时效 token，每次重新取详情页刷新
        const d = await fetchDetail(mediaId, ctx);
        const raw = d.view_url || d.url || '';
        if (!raw) {
          if (num(d.coin) > 0) fail('CONTENT_LOCKED', '该视频需要金币或会员，请在源站查看');
          fail('CONTENT_LOCKED', '没拿到播放地址，可能需要登录或视频已下架');
        }
        const url = absUrl(raw);
        const out = {
          streams: [{
            url: url,
            kind: 'media',
            format: /\.m3u8(\?|$)/i.test(url) || url.indexOf('/media/m3u8') >= 0 ? 'hls' : 'progressive',
            label: '正片',
            headers: { 'User-Agent': UA, Referer: origin() + '/cartoon/detail/' + mediaId },
          }],
        };
        const exp = url.match(/[?&]exp=(\d{9,})/);
        if (exp) {
          const expireMs = Number(exp[1]) * 1000 - 60 * 1000;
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
        if (host !== '18mh.net') return null;
        const m = u.pathname.match(/\/(?:cartoon|mv)\/detail\/(\d{1,10})/);
        if (!m) return null;
        return { mediaId: m[1], episodeId: '1' };
      },
    },
  };
}
