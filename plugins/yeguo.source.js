// 野果短剧（yeguodj.com）HGhub HPP 1.0 插件，独立实现。
// 接口事实参考 guoapp-modules/yeguo 模块（公开代码）：
// - 接口基址与 AES 配置不在插件里写死，运行时从站点首页的 Nuxt 前端包中刮取
//   （version/mode/padding/key/iv/sign_key 公开字段），基址缺省为站点源 + /api.php。
// - 请求为明文表单（附 bundleId/oauth_id 等固定字段），响应信封的 data 为
//   AES-CBC/Pkcs7 密文（Base64），解密后是 {status,msg,data}。
// - 封面走与黄果同族的 AES-CBC 图床协议（key/iv 相同，模块声明 padding pkcs7）。

export const meta = {
  id: 'yeguo.source',
  name: '野果短剧',
  version: '1.0.0',
  protocol: 1,
  description: '野果短剧（yeguodj.com）：探索列表、题材筛选分类、搜索、详情分集与 HLS 播放。接口响应 AES-CBC 加密，配置运行时从站点前端包刮取；封面走 AES-CBC 图床协议。',
  author: 'community',
  kind: 'source',
  mature: true,
  linkDomains: ['yeguodj.com', 'www.yeguodj.com', 'ygdj32.com', 'ygdj33.com'],
  defaultHeaders: {
    Referer: 'https://yeguodj.com/',
    'User-Agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.6 Mobile/15E148 Safari/604.1',
  },
  timeouts: { read: 20, playback: 30 },
};

const SITES = [
  'https://yeguodj.com',
  'https://ygdj32.com',
  'https://ygdj33.com',
  'https://as.wgssxzmb.cc',
  'https://anyway.wgssxzmb.cc',
  'https://analyze.wgssxzmb.cc',
];
const UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.6 Mobile/15E148 Safari/604.1';

// 封面图床协议（与黄果同 key/iv；guoapp 模块声明 padding 为 pkcs7）
const IMAGE_KEY_ASCII = 'f5d965df75336270';
const IMAGE_IV_ASCII = '97b60394abc2fbe1';

const FILTER_FIELDS = [
  { field: 'theme', label: '题材' },
  { field: 'setting', label: '设定' },
  { field: 'background', label: '背景' },
  { field: 'time', label: '时代' },
  { field: 'recommend', label: '推荐' },
];

export default function (hg) {
  let accessCache = null;
  let cateCache = null;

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
    if (!Number.isFinite(n) || n <= 0) return 20;
    return Math.min(n, 50);
  }

  function randomId() {
    let out = '';
    for (let i = 0; i < 32; i++) out += Math.floor(Math.random() * 16).toString(16);
    return out;
  }

  // ---- 配置发现 ------------------------------------------------------------
  // 站点把接口基址和 AES key/iv/sign_key 写在前端包的公开字段里，
  // 形如 version:"v0",mode:"CBC",padding:"Pkcs7",key:"...",iv:"...",sign_key:"..."
  // key/iv 可能是 ASCII 字符串，也可能是下划线分隔的字节十进制串。

  function publicBytes(value) {
    const raw = String(value || '');
    if (!raw) return null;
    if (raw.indexOf('_') < 0) return hg.codec.utf8Encode(raw);
    const parts = raw.split('_');
    const bytes = [];
    for (let i = 0; i < parts.length; i++) {
      if (!/^\d+$/.test(parts[i]) || Number(parts[i]) > 255) return null;
      bytes.push(Number(parts[i]));
    }
    return new Uint8Array(bytes);
  }

  function parsePublicConfig(script) {
    const fields = {};
    const re = /\b(version|mode|padding|key|iv|sign_key)\s*:\s*(?:[A-Za-z_$][\w$]*\(\s*)?["'`]([^"'`\\\r\n]{1,512})["'`]/g;
    let m;
    let count = 0;
    while ((m = re.exec(script)) !== null && count < 32) {
      fields[m[1]] = m[2];
      count++;
    }
    if (fields.version !== 'v0' || fields.mode !== 'CBC' || fields.padding !== 'Pkcs7') return null;
    const key = publicBytes(fields.key);
    const iv = publicBytes(fields.iv);
    if (!key || !iv) return null;
    if ([16, 24, 32].indexOf(key.length) < 0 || iv.length !== 16) return null;
    return { key: key, iv: iv };
  }

  function parseApiBase(script, site) {
    // baseURL:fn() 形态时，找 fn 定义返回的字面量地址
    const callRe = /baseURL:([A-Za-z_$][\w$]*)\([A-Za-z_$]?[\w$]*\)/g;
    let m;
    while ((m = callRe.exec(script)) !== null) {
      const name = m[1].replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const def = script.match(new RegExp('(?:^|[^\\w$.])' + name + '\\s*=\\s*\\(\\)\\s*=>\\s*["\'`](https?://[^"\'`\\s]{1,512})["\'`]'));
      if (def) return def[1].replace(/\/$/, '');
    }
    return site + '/api.php';
  }

  async function fetchText(url, referer, ctx) {
    const res = await hg.http.fetch({
      url: url,
      method: 'GET',
      headers: { 'User-Agent': UA, Referer: referer, Accept: 'text/html,application/xhtml+xml,*/*' },
      responseType: 'text',
      timeoutMs: 15000,
      retry: 0,
      signal: ctx && ctx.signal,
    });
    if (!res.ok) fail('UPSTREAM_ERROR', '站点暂时不可用（HTTP ' + res.status + '）');
    return { body: String(res.data || ''), url: res.url || url };
  }

  function scriptUrls(html, pageUrl) {
    const out = [];
    const re = /<script[^>]+src=["']([^"']+)["']/g;
    let m;
    while ((m = re.exec(html)) !== null && out.length < 8) {
      try {
        const u = new URL(m[1], pageUrl);
        if (u.pathname.indexOf('/_nuxt/') >= 0 && /\.js$/.test(u.pathname)) out.push(u.href);
      } catch (err) { /* 跳过坏地址 */ }
    }
    return out;
  }

  function importUrls(script, entryUrl) {
    const out = [];
    const re = /from\s*["'`]([^"'`]+)["'`]|import\s*["'`]([^"'`]+)["'`]/g;
    let m;
    while ((m = re.exec(script)) !== null && out.length < 20) {
      const ref = m[1] || m[2];
      try {
        const u = new URL(ref, entryUrl);
        if (u.pathname.indexOf('/_nuxt/') >= 0 && /\.js$/.test(u.pathname) && out.indexOf(u.href) < 0) out.push(u.href);
      } catch (err) { /* 跳过 */ }
    }
    return out;
  }

  async function discoverAt(site, ctx) {
    const home = await fetchText(site + '/', site + '/', ctx);
    const entries = scriptUrls(home.body, home.url);
    if (!entries.length) fail('UPSTREAM_CHANGED', '野果页面未提供接口配置脚本');

    let config = null;
    let apiBase = '';
    const queue = entries.slice();
    const seen = {};
    while (queue.length && seenCount(seen) < 24 && (!config || !apiBase)) {
      const url = queue.shift();
      if (seen[url]) continue;
      seen[url] = true;
      let body;
      try {
        body = (await fetchText(url, home.url, ctx)).body;
      } catch (err) {
        if (err && err.code === 'CANCELLED') throw err;
        continue;
      }
      if (!config) config = parsePublicConfig(body);
      if (!apiBase) {
        const base = parseApiBase(body, site);
        if (base !== site + '/api.php') apiBase = base;
      }
      if (!config) {
        const imports = importUrls(body, url);
        for (let i = 0; i < imports.length; i++) if (!seen[imports[i]]) queue.push(imports[i]);
      }
    }
    if (!config) fail('UPSTREAM_CHANGED', '野果接口配置已变化，暂时无法解码');
    return {
      site: site,
      base: apiBase || site + '/api.php',
      key: config.key,
      iv: config.iv,
      identifier: randomId(),
    };
  }

  function seenCount(obj) {
    return Object.keys(obj).length;
  }

  async function access(ctx, force) {
    if (accessCache && !force) return accessCache;
    let lastErr = null;
    for (let i = 0; i < SITES.length; i++) {
      try {
        accessCache = await discoverAt(SITES[i], ctx);
        return accessCache;
      } catch (err) {
        if (err && err.code === 'CANCELLED') throw err;
        lastErr = err;
      }
    }
    throw lastErr || new hg.PluginError('UPSTREAM_ERROR', '野果线路暂不可用');
  }

  // ---- 接口调用 ------------------------------------------------------------
  // 请求明文表单；响应信封 data 为 AES-CBC/Pkcs7 密文，解密后 {status,msg,data}。
  // 信封带 sign 时模块会验签，这里跳过验签（解密成功且结构正确即接受）。

  function decodeEnvelope(text, acc) {
    let envelope;
    try {
      envelope = JSON.parse(text);
    } catch (err) {
      return null;
    }
    if (!envelope || typeof envelope !== 'object') return null;
    if (typeof envelope.data !== 'string') return envelope;
    let plain;
    try {
      const sealed = hg.codec.base64Decode(envelope.data.trim().replace(/ /g, '+'));
      plain = hg.crypto.aesDecrypt(
        { mode: 'cbc', key: acc.key, iv: acc.iv, padding: 'pkcs7' },
        sealed
      );
    } catch (err) {
      return null;
    }
    try {
      const payload = JSON.parse(hg.codec.utf8Decode(plain));
      return payload && typeof payload === 'object' ? payload : null;
    } catch (err) {
      return null;
    }
  }

  async function call(route, params, ctx, label) {
    for (let attempt = 0; attempt < 2; attempt++) {
      const acc = await access(ctx, attempt > 0);
      const values = {
        bundleId: 'com.pwa.mater',
        version: '1.3.2',
        oauth_type: 'web',
        language: 'zh',
        via: 'pwa',
        oauth_id: acc.identifier,
        trace_id: acc.identifier,
        token: '',
      };
      Object.assign(values, params || {});

      const isGet = route === '/api/home/contentOptions';
      const req = {
        url: acc.base + route,
        method: isGet ? 'GET' : 'POST',
        headers: {
          'User-Agent': UA,
          Accept: 'application/json, text/plain, */*',
          Origin: acc.site,
          Referer: acc.site + '/',
        },
        responseType: 'text',
        timeoutMs: 20000,
        retry: 0,
        signal: ctx && ctx.signal,
      };
      if (isGet) req.query = values;
      else req.body = { form: values };

      let res;
      try {
        res = await hg.http.fetch(req);
      } catch (err) {
        if (attempt === 0 && !(err && err.code === 'CANCELLED')) {
          accessCache = null;
          continue;
        }
        throw err;
      }
      if (!res.ok) {
        if (attempt === 0) { accessCache = null; continue; }
        fail('UPSTREAM_ERROR', (label || '野果') + '暂时不可用（HTTP ' + res.status + '）');
      }

      const payload = decodeEnvelope(String(res.data || ''), acc);
      if (!payload) {
        if (attempt === 0) { accessCache = null; continue; }
        fail('UPSTREAM_CHANGED', '野果接口响应解码失败，配置可能已变化');
      }
      if (String(payload.status) !== '1') {
        if (String(payload.status) === '-1') fail('CONTENT_LOCKED', '野果当前内容需要站源授权');
        fail('UPSTREAM_ERROR', String(payload.msg || '野果请求未完成'));
      }
      if (!payload.data || typeof payload.data !== 'object') {
        fail('UPSTREAM_CHANGED', '野果返回的数据格式无效');
      }
      return payload.data;
    }
    fail('UPSTREAM_ERROR', '野果请求失败');
  }

  // ---- 数据映射 ------------------------------------------------------------

  let imageCrypto = null;
  function coverRef(url, site) {
    let raw = '';
    if (typeof url === 'string') raw = url.trim();
    else if (url && typeof url === 'object') raw = String(url.url || url.contentUrl || url.thumbnailUrl || '').trim();
    if (!raw) return undefined;
    let resolved = raw;
    try {
      resolved = new URL(raw, site + '/').href;
    } catch (err) {
      return undefined;
    }
    if (!/^https?:\/\//i.test(resolved)) return undefined;
    if (!imageCrypto) {
      imageCrypto = {
        key: hg.codec.base64Encode(IMAGE_KEY_ASCII),
        iv: hg.codec.base64Encode(IMAGE_IV_ASCII),
      };
    }
    return {
      url: resolved,
      transform: { type: 'aes-cbc', key: imageCrypto.key, iv: imageCrypto.iv, padding: 'pkcs7' },
    };
  }

  function mediaItem(row, site) {
    if (!row || typeof row !== 'object') return null;
    const rawId = row.video_id != null ? row.video_id : row.id;
    const id = rawId != null ? String(rawId) : '';
    const title = String(row.title || '').trim();
    if (!/^\d+$/.test(id) || !title) return null;

    const item = { id: id, title: title, type: 'short' };
    const cover = coverRef(row.cover, site);
    if (cover) item.cover = cover;
    if (row.description) item.description = String(row.description).slice(0, 2000);

    if (Array.isArray(row.tags)) {
      const tags = [];
      for (let i = 0; i < row.tags.length && tags.length < 20; i++) {
        const t = typeof row.tags[i] === 'string' ? row.tags[i].trim() : '';
        if (t && tags.indexOf(t) < 0) tags.push(t.slice(0, 30));
      }
      if (tags.length) item.tags = tags;
    }

    const episodes = Math.max(
      num(row.episode_count) || 0,
      num(row.episodes) || 0,
      num(row.total_serial) || 0
    );
    if (episodes > 0) {
      item.episodeCount = episodes;
      item.totalEpisodes = episodes;
    }

    if (String(row.serialize_status) === '1') item.status = 'ongoing';
    else if (String(row.serialize_status) === '2') item.status = 'finished';

    const plays = num(row.play_count);
    if (plays != null) item.stats = { plays: plays, hot: plays };

    const published = Date.parse(String(row.published_at || row.created_at || '').replace(' ', 'T'));
    if (Number.isFinite(published)) {
      item.publishedAt = published;
      item.year = new Date(published).getFullYear();
    }

    if (row.is_vip === 1 || row.is_vip === true || row.is_vip === '1') item.badge = 'VIP';
    return item;
  }

  function pageResult(data, page, site) {
    const rows = data && Array.isArray(data.list) ? data.list : [];
    const items = [];
    const seen = {};
    for (let i = 0; i < rows.length && items.length < 100; i++) {
      const item = mediaItem(rows[i], site);
      if (!item || seen[item.id]) continue;
      seen[item.id] = true;
      items.push(item);
    }
    let next = null;
    const total = num(data && (data.total != null ? data.total : data.total_count));
    const limit = num(data && (data.limit != null ? data.limit : data.page_size)) || rows.length;
    if (data && (data.has_more === true || data.has_more === 1 || data.has_more === '1')) {
      next = String(page + 1);
    } else if (total != null && limit > 0) {
      next = page < Math.ceil(total / limit) ? String(page + 1) : null;
    } else if (rows.length >= 20) {
      next = String(page + 1);
    }
    if (!items.length) next = null;
    return { items: items, next: next };
  }

  async function explore(params, ctx, label) {
    const acc = await access(ctx, false);
    const data = await call('/api/theater/exploreList', params, ctx, label || '列表');
    return { data: data, site: acc.site };
  }

  // ---- 分类 ----------------------------------------------------------------

  async function categories(ctx) {
    if (cateCache) return cateCache;
    const data = await call('/api/home/contentOptions', {}, ctx, '分类');
    const filters = data && data.video_filter;
    const groups = [];
    if (filters && typeof filters === 'object') {
      for (let i = 0; i < FILTER_FIELDS.length; i++) {
        const field = FILTER_FIELDS[i].field;
        const options = filters[field] && Array.isArray(filters[field].list) ? filters[field].list : [];
        const children = [];
        for (let j = 0; j < options.length && children.length < 100; j++) {
          const row = options[j] || {};
          const value = row.value != null ? String(row.value) : '';
          const name = String(row.name || '').trim();
          if (!/^\d+$/.test(value) || value === '0' || !name) continue;
          children.push({ id: field + ':' + value, label: name.slice(0, 30) });
        }
        if (children.length) {
          groups.push({ id: 'group:' + field, label: FILTER_FIELDS[i].label, children: children });
        }
      }
    }
    cateCache = groups;
    return groups;
  }

  // ---- 插件对象 ------------------------------------------------------------

  return {
    endpoints: {
      list() {
        return SITES.map(function (url, i) {
          return { id: 'site' + i, label: i === 0 ? '主站' : '备用线路' + i, url: url };
        });
      },
    },

    home: {
      async getSections(params, ctx) {
        const first = await explore({ page: '1', limit: '20' }, ctx, '首页');
        const sections = [];
        const items = pageResult(first.data, 1, first.site).items;
        if (items.length) {
          sections.push({
            id: 'explore',
            title: '探索推荐',
            layout: 'grid',
            imageAspect: 'portrait',
            items: items,
            more: true,
          });
        }
        if (!sections.length) fail('UPSTREAM_ERROR', '首页暂时没有内容');
        return { items: sections, next: null };
      },

      async listSection(params, ctx) {
        const page = pageOf(params && params.cursor);
        const size = sizeOf(params && params.limit);
        const r = await explore({ page: String(page), limit: String(size) }, ctx, '探索');
        return pageResult(r.data, page, r.site);
      },
    },

    feed: {
      async list(params, ctx) {
        const page = pageOf(params && params.cursor);
        const size = sizeOf(params && params.limit);
        const r = await explore({ page: String(page), limit: String(size) }, ctx, '推荐');
        return pageResult(r.data, page, r.site);
      },
    },

    catalog: {
      async getCategories(params, ctx) {
        const groups = await categories(ctx);
        return [{ id: 'all', label: '全部' }].concat(groups);
      },

      async list(params, ctx) {
        const id = String((params && params.categoryId) || 'all');
        const page = pageOf(params && params.cursor);
        const size = sizeOf(params && params.limit);
        const query = { page: String(page), limit: String(size) };
        const m = id.match(/^(theme|setting|background|time|recommend):(\d+)$/);
        if (m) query[m[1]] = m[2];
        const r = await explore(query, ctx, '分类');
        return pageResult(r.data, page, r.site);
      },
    },

    search: {
      async search(params, ctx) {
        const q = String((params && params.query) || '').trim();
        if (!q) return { items: [], next: null };
        const page = pageOf(params && params.cursor);
        const size = sizeOf(params && params.limit);
        const acc = await access(ctx, false);
        const data = await call('/api/search/result', {
          page: String(page),
          limit: String(size),
          keyword: q,
          tab: 'video',
        }, ctx, '搜索');
        return pageResult(data, page, acc.site);
      },
    },

    media: {
      async getDetail(params, ctx) {
        const id = String((params && params.id) || '').trim();
        if (!/^\d+$/.test(id)) fail('INVALID_ARGUMENT', '缺少作品 ID');

        const acc = await access(ctx, false);
        const row = await call('/api/playlet/detail', {
          video_id: id,
          id: id,
          episode_id: '0',
          related_limit: '0',
        }, ctx, '详情');

        const item = mediaItem(row, acc.site);
        if (!item) fail('UPSTREAM_CHANGED', '详情结构已变化');

        const rows = Array.isArray(row.episodes) ? row.episodes : [];
        const episodes = [];
        const seen = {};
        for (let i = 0; i < rows.length; i++) {
          const ep = rows[i] || {};
          if (ep.is_adv === 1 || ep.is_adv === true || ep.is_adv === '1') continue;
          const epId = ep.id != null ? String(ep.id) : '';
          const sort = num(ep.sort);
          if (!/^\d+$/.test(epId) || sort == null || sort < 1 || seen[epId]) continue;
          seen[epId] = true;
          episodes.push({
            id: epId,
            index: 0,
            episodeNumber: sort,
            label: String(sort),
            title: String(ep.title || ('第 ' + sort + ' 集')),
          });
        }
        episodes.sort(function (a, b) { return a.episodeNumber - b.episodeNumber; });
        for (let i = 0; i < episodes.length; i++) episodes[i].index = i + 1;
        if (!episodes.length) fail('CONTENT_LOCKED', '这部剧还没有可播放的分集');

        const detail = Object.assign({}, item, {
          playlists: [{ id: 'main', label: '正片', kind: 'main', episodes: episodes }],
        });
        detail.episodeCount = episodes.length;
        if (!detail.totalEpisodes || detail.totalEpisodes < episodes.length) {
          detail.totalEpisodes = episodes.length;
        }
        return detail;
      },

      async resolvePlayback(params, ctx) {
        const mediaId = String((params && params.mediaId) || '').trim();
        const episodeId = String((params && params.episodeId) || '').trim();
        if (!/^\d+$/.test(mediaId)) fail('INVALID_ARGUMENT', '缺少作品 ID');
        if (!/^\d+$/.test(episodeId)) fail('INVALID_ARGUMENT', '分集无效，请从详情页选集播放');

        const acc = await access(ctx, false);
        const row = await call('/api/playlet/play', {
          playlet_id: mediaId,
          video_id: mediaId,
          episode_id: episodeId,
        }, ctx, '播放');

        if (row.is_adv === 1 || row.is_adv === true || row.is_adv === '1') {
          fail('CONTENT_LOCKED', '未返回该集正片，请重试');
        }

        const sort = num(row.episode_sort) || 1;
        const referer = acc.site + '/drama/video/' + mediaId + '/' + (sort > 1 ? 'ep-' + sort + '/' : '');
        const headers = { 'User-Agent': UA, Referer: referer, Origin: acc.site };

        const codecs = Array.isArray(params && params.codecs) ? params.codecs : [];
        const fields = codecs.indexOf('hevc') >= 0
          ? ['video_url_h265', 'video_url']
          : ['video_url', 'video_url_h265'];

        const streams = [];
        const seen = {};
        for (let i = 0; i < fields.length; i++) {
          const raw = row[fields[i]];
          if (typeof raw !== 'string' || !raw.trim()) continue;
          let url;
          try {
            url = new URL(raw.trim(), referer).href;
          } catch (err) {
            continue;
          }
          if (!/^https?:\/\//i.test(url) || seen[url]) continue;
          seen[url] = true;
          const stream = {
            url: url,
            kind: 'media',
            format: /\.m3u8(\?|$)/i.test(url) ? 'hls' : 'progressive',
            label: fields[i] === 'video_url_h265' ? 'H.265' : '正片',
            headers: headers,
          };
          if (fields[i] === 'video_url_h265') stream.codec = 'hevc';
          const dur = num(row.episode_duration);
          if (dur != null && dur > 0) stream.durationSec = dur;
          streams.push(stream);
        }
        if (!streams.length) fail('CONTENT_LOCKED', '没拿到播放地址，可能需要站源授权');
        return { streams: streams };
      },

      matchUrl(params) {
        let u;
        try {
          u = new URL(String((params && params.url) || ''));
        } catch (err) {
          return null;
        }
        const host = u.hostname.toLowerCase();
        const known = ['yeguodj.com', 'www.yeguodj.com', 'ygdj32.com', 'ygdj33.com'];
        if (known.indexOf(host) < 0) return null;
        const m = u.pathname.match(/\/drama\/video\/(\d+)/);
        if (!m) return null;
        return { mediaId: m[1] };
      },
    },
  };
}
