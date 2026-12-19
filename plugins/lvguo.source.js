export const meta = {
  id: 'lvguo.source',
  name: '绿果短剧',
  version: '1.0.0',
  protocol: 1,
  description: '绿果短剧（lvguodj.com）：推荐/最新/最热/新上架与魔创、魔改、午夜、漫剧分类，搜索、详情分集与 HLS 播放。播放需先换年龄令牌，插件内自动处理。',
  author: 'community',
  kind: 'source',
  mature: true,
  // linkDomains 只用于「粘贴链接选插件」，CDN 不参与匹配。
  linkDomains: ['lvguodj.com', 'www.lvguodj.com'],
  defaultHeaders: {
    Referer: 'https://www.lvguodj.com/',
    'User-Agent': 'Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
  },
  timeouts: { read: 20, playback: 30 },
};

const SITE = 'https://www.lvguodj.com';
const UA = 'Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';
const TOKEN_KEY = 'lvguo-age-token';

// 前四个是排序，后四个是站点分类名（category 参数传中文原名）。
const CATEGORIES = [
  { id: 'recommend', label: '推荐', query: { sort: 'recommend' } },
  { id: 'latest', label: '最新', query: { sort: 'latest' } },
  { id: 'hot', label: '最热', query: { sort: 'hot' } },
  { id: 'newest', label: '新上架', query: { sort: 'newest' } },
  { id: 'mochuang', label: '魔创', query: { category: '魔创' } },
  { id: 'mogai', label: '魔改', query: { category: '魔改' } },
  { id: 'midnight', label: '午夜', query: { category: '午夜' } },
  { id: 'manju', label: '漫剧', query: { category: '漫剧' } },
];

export default function (hg) {
  let memToken = '';

  function origin() {
    const cur = hg.endpoint && hg.endpoint.current;
    if (cur && typeof cur.url === 'string' && cur.url) return cur.url.replace(/\/$/, '');
    return SITE;
  }

  function headers(extra) {
    const o = origin();
    const h = {
      Accept: 'application/json',
      'User-Agent': UA,
      Referer: o + '/',
      Origin: o,
    };
    if (extra) {
      for (const k in extra) h[k] = extra[k];
    }
    return h;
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

  function sizeOf(limit) {
    const n = parseInt(limit, 10);
    if (!Number.isFinite(n) || n <= 0) return 24;
    return Math.min(n, 50);
  }

  // ---- 网络 ----------------------------------------------------------------

  // 接口信封：{ data, total, limit, page }，没有 status 字段。
  async function api(path, opts) {
    const o = opts || {};
    const req = {
      url: origin() + path,
      method: o.method || 'GET',
      headers: headers(o.headers),
      responseType: 'json',
      timeoutMs: o.timeoutMs || 20000,
      retry: o.method === 'POST' ? 0 : 1,
      signal: o.ctx && o.ctx.signal,
    };
    if (o.query) req.query = o.query;
    if (o.body !== undefined) req.body = { json: o.body };

    const res = await hg.http.fetch(req);
    const label = o.label || '站点';
    if (!res.ok) {
      if (res.status === 404) fail('NOT_FOUND', '内容不存在');
      fail('UPSTREAM_ERROR', label + '暂时不可用（HTTP ' + res.status + '）');
    }
    const body = res.data;
    if (!body || typeof body !== 'object' || body.data === undefined) {
      fail('UPSTREAM_CHANGED', label + '返回结构已变化');
    }
    return body;
  }

  function rowsOf(body) {
    const data = body && body.data;
    if (Array.isArray(data)) return data;
    if (data && Array.isArray(data.items)) return data.items;
    if (data && Array.isArray(data.list)) return data.list;
    if (data && Array.isArray(data.data)) return data.data;
    return [];
  }

  function nextOf(body, page, size) {
    const total = num(body && body.total);
    const limit = num(body && body.limit) || size;
    if (total != null && total > 0) return page * limit < total ? String(page + 1) : null;
    return rowsOf(body).length >= limit ? String(page + 1) : null;
  }

  async function listDramas(query, page, size, ctx, label) {
    const q = Object.assign({}, query, { page: page, limit: size });
    const body = await api('/api/v1/dramas', { query: q, ctx: ctx, label: label || '列表' });
    return { items: mapItems(rowsOf(body)), next: nextOf(body, page, size) };
  }

  function categoryOf(id) {
    for (let i = 0; i < CATEGORIES.length; i++) {
      if (CATEGORIES[i].id === id) return CATEGORIES[i];
    }
    return CATEGORIES[0];
  }

  // ---- 数据映射 ------------------------------------------------------------

  function tagsOf(raw) {
    let list = [];
    if (Array.isArray(raw)) list = raw;
    else if (typeof raw === 'string' && raw.trim()) list = raw.split(/[,，、/|]/);
    const out = [];
    for (let i = 0; i < list.length && out.length < 20; i++) {
      const t = list[i];
      const name = typeof t === 'string' ? t.trim() : t && (t.name || t.title);
      if (name) out.push(String(name).slice(0, 30));
    }
    return out.length ? out : undefined;
  }

  function mediaItem(raw) {
    if (!raw || typeof raw !== 'object' || raw.id == null) return null;
    const id = String(raw.id);
    const title = String(raw.title || raw.name || '').trim();
    if (!title) return null;

    const item = { id, title, type: 'short' };

    const cover = raw.cover_url || raw.cover || raw.image;
    if (typeof cover === 'string' && cover) item.cover = cover;

    const desc = raw.description || raw.intro;
    if (desc) item.description = String(desc);

    const tags = tagsOf(raw.tags);
    if (tags) item.tags = tags;
    if (raw.category && (!tags || tags.indexOf(String(raw.category)) < 0)) {
      item.badge = String(raw.category).slice(0, 8);
    }

    const total = num(raw.total_episodes);
    const published = num(raw.episode_count);
    if (total != null && total > 0) item.totalEpisodes = total;
    if (published != null && published > 0) item.episodeCount = published;
    if (total != null && total > 0 && published != null) {
      item.status = published >= total ? 'finished' : 'ongoing';
    }

    const stats = {};
    const plays = num(raw.total_views);
    if (plays != null) stats.plays = plays;
    const hot = num(raw.views_7d);
    if (hot != null) stats.hot = hot;
    if (Object.keys(stats).length) item.stats = stats;

    const created = Date.parse(String(raw.created_at || ''));
    if (Number.isFinite(created)) {
      item.publishedAt = created;
      item.year = new Date(created).getFullYear();
    }

    return item;
  }

  function mapItems(rows) {
    const out = [];
    const seen = {};
    for (let i = 0; i < rows.length && out.length < 100; i++) {
      const item = mediaItem(rows[i]);
      if (!item || seen[item.id]) continue;
      seen[item.id] = true;
      out.push(item);
    }
    return out;
  }

  // 分集 id 用接口的分集记录 id（取流接口认的是它，不是集号）。
  function episodesOf(rows) {
    const list = [];
    for (let i = 0; i < rows.length; i++) {
      const ep = rows[i];
      if (!ep || typeof ep !== 'object' || ep.id == null) continue;
      const no = num(ep.episode_number) || list.length + 1;
      const e = {
        id: String(ep.id),
        index: 0,
        episodeNumber: no,
        label: ep.title ? String(ep.title) : '第' + no + '集',
      };
      const dur = num(ep.duration);
      if (dur != null && dur > 0) e.durationSec = dur;
      if (ep.has_video === false || (ep.status && ep.status !== 'published')) {
        e.locked = true;
        e.lockReason = '暂不可播';
      }
      list.push(e);
    }
    list.sort(function (a, b) { return a.episodeNumber - b.episodeNumber; });
    for (let i = 0; i < list.length; i++) list[i].index = i + 1;
    return list;
  }

  // ---- 年龄令牌 ------------------------------------------------------------

  async function fetchToken(ctx) {
    const body = await api('/api/v1/age/confirm', {
      method: 'POST',
      body: {},
      ctx: ctx,
      label: '年龄确认',
    });
    const token = body.data && body.data.token ? String(body.data.token) : '';
    if (!token) fail('UPSTREAM_CHANGED', '年龄确认返回结构已变化');
    memToken = token;
    try {
      await hg.storage.set(TOKEN_KEY, token, { ttlSec: 6 * 3600 });
    } catch (err) { /* 存储不可用就只用内存缓存 */ }
    return token;
  }

  async function ageToken(ctx, forceRefresh) {
    if (!forceRefresh) {
      if (memToken) return memToken;
      try {
        const cached = await hg.storage.get(TOKEN_KEY);
        if (cached && typeof cached === 'string') {
          memToken = cached;
          return cached;
        }
      } catch (err) { /* 忽略，走新换 */ }
    }
    return fetchToken(ctx);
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
        const wanted = ['recommend', 'latest', 'mochuang', 'midnight'];
        const tasks = wanted.map(function (id) {
          const cate = categoryOf(id);
          return listDramas(cate.query, 1, 20, ctx, cate.label).catch(function () { return null; });
        });
        const done = await Promise.all(tasks);

        const sections = [];
        for (let i = 0; i < wanted.length; i++) {
          const cate = categoryOf(wanted[i]);
          const items = done[i] ? done[i].items : [];
          if (!items.length) continue;
          sections.push({
            id: 'cate:' + cate.id,
            title: cate.label,
            layout: i === 0 ? 'banner' : 'grid',
            imageAspect: 'portrait',
            items: i === 0
              ? items.slice(0, 8).map(function (it) {
                  const copy = Object.assign({}, it);
                  if (!copy.backdrop && copy.cover) copy.backdrop = copy.cover;
                  return copy;
                })
              : items,
            more: true,
          });
        }
        if (!sections.length) fail('UPSTREAM_ERROR', '首页暂时没有内容');
        return { items: sections, next: null };
      },

      async listSection(params, ctx) {
        const id = String((params && params.sectionId) || '');
        const page = pageOf(params && params.cursor);
        const size = sizeOf(params && params.limit);
        const cateId = id.indexOf('cate:') === 0 ? id.slice(5) : id;
        const cate = categoryOf(cateId);
        return listDramas(cate.query, page, size, ctx, cate.label);
      },
    },

    feed: {
      async list(params, ctx) {
        const page = pageOf(params && params.cursor);
        const size = sizeOf(params && params.limit);
        return listDramas({ sort: 'recommend' }, page, size, ctx, '推荐');
      },
    },

    catalog: {
      async getCategories() {
        return CATEGORIES.map(function (c) { return { id: c.id, label: c.label }; });
      },

      async list(params, ctx) {
        const cate = categoryOf(String((params && params.categoryId) || 'recommend'));
        const page = pageOf(params && params.cursor);
        const size = sizeOf(params && params.limit);
        return listDramas(cate.query, page, size, ctx, cate.label);
      },
    },

    search: {
      async search(params, ctx) {
        const q = String((params && params.query) || '').trim();
        if (!q) return { items: [], next: null };
        const page = pageOf(params && params.cursor);
        const size = sizeOf(params && params.limit);
        return listDramas({ q: q }, page, size, ctx, '搜索');
      },
    },

    media: {
      async getDetail(params, ctx) {
        const id = String((params && params.id) || '').trim();
        if (!id) fail('INVALID_ARGUMENT', '缺少作品 ID');

        const body = await api('/api/v1/dramas/' + encodeURIComponent(id), { ctx: ctx, label: '详情' });
        const data = body.data;
        if (!data || typeof data !== 'object') fail('UPSTREAM_CHANGED', '详情结构已变化');

        const item = mediaItem(Object.assign({}, data, { id: data.id != null ? data.id : id }));
        if (!item) fail('UPSTREAM_CHANGED', '详情结构已变化');

        let rows = Array.isArray(data.episodes) ? data.episodes : [];
        if (!rows.length) {
          try {
            const epBody = await api('/api/v1/dramas/' + encodeURIComponent(id) + '/episodes', {
              ctx: ctx,
              label: '分集',
            });
            rows = rowsOf(epBody);
          } catch (err) {
            if (err && err.code === 'CANCELLED') throw err;
          }
        }

        const episodes = episodesOf(rows);
        if (!episodes.length) fail('CONTENT_LOCKED', '这部剧还没有可播放的分集');

        const detail = Object.assign({}, item, {
          playlists: [{ id: 'main', label: '正片', kind: 'main', episodes: episodes }],
        });
        if (!detail.episodeCount || detail.episodeCount < episodes.length) {
          detail.episodeCount = episodes.length;
        }
        if (!detail.totalEpisodes) detail.totalEpisodes = episodes.length;

        const people = [];
        if (data.cast_names) {
          const names = String(data.cast_names).split(/[,，、/]/);
          for (let i = 0; i < names.length && people.length < 20; i++) {
            const name = names[i].trim();
            if (name) people.push({ name: name, role: '演员' });
          }
        }
        if (data.creator_nickname) {
          people.push({ name: String(data.creator_nickname), role: '作者' });
        }
        if (people.length) detail.people = people;

        return detail;
      },

      async resolvePlayback(params, ctx) {
        const mediaId = String((params && params.mediaId) || '').trim();
        const episodeId = String((params && params.episodeId) || '').trim();
        if (!mediaId || !episodeId) fail('INVALID_ARGUMENT', '缺少播放参数');

        const path = '/api/v1/dramas/' + encodeURIComponent(mediaId) +
          '/episodes/' + encodeURIComponent(episodeId) + '/play-url';

        let data = null;
        for (let attempt = 0; attempt < 2; attempt++) {
          const token = await ageToken(ctx, attempt > 0);
          try {
            const body = await api(path, {
              headers: { 'X-Age-Token': token },
              ctx: ctx,
              label: '播放',
              timeoutMs: 20000,
            });
            data = body.data;
            if (data && data.url) break;
          } catch (err) {
            if (err && err.code === 'CANCELLED') throw err;
            if (attempt === 1) throw err;
            // 令牌可能过期，换一个再试
          }
        }

        const url = data && data.url ? String(data.url).replace(/&amp;/g, '&') : '';
        if (!url) fail('CONTENT_LOCKED', '没拿到播放地址，可能尚未更新');

        const out = {
          streams: [{
            url: url,
            kind: 'media',
            format: /\.m3u8(\?|$)/i.test(url) ? 'hls' : 'progressive',
            label: '正片',
            headers: headers(),
          }],
        };
        const expiresIn = num(data.expires_in);
        if (expiresIn != null && expiresIn > 120) {
          out.expiresAt = Date.now() + (expiresIn - 60) * 1000;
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
        if (host !== 'lvguodj.com') return null;
        const m = u.pathname.match(/\/drama\/(\d+)/);
        if (!m) return null;
        const out = { mediaId: m[1] };
        const ep = u.searchParams.get('ep') || '';
        if (/^\d+$/.test(ep)) out.episodeId = ep;
        return out;
      },
    },
  };
}
