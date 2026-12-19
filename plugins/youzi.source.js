// 柚子短剧（youzidj.com）HGhub 数据源插件
// 接口路径、线路与页面结构参考 Mnyyds/youzi guoapp 模块的公开源码事实，
// 本文件为独立实现。只解析站点公开页面与公开播放授权接口，不含登录与内容存储。
//
// 线路取舍：原模块是「发布页优先抓取最新线路并验证 + 已学域名缓存 30 天 +
// 种子线路」，且每次请求都收割页面里的新域名。本插件简化为：
// 先用缓存线路，失效后依次探测种子线路，种子全挂再抓发布页找新线路；
// 不做全站域名收割。站点换域名且种子/发布页同时失效时需要更新插件。

export const meta = {
  id: 'youzi.source',
  name: '柚子短剧',
  version: '1.0.0',
  protocol: 1,
  description: '柚子短剧（youzidj.com）：AI短剧/AI换脸/AI成人视频分类与标签、搜索、详情分集与 HLS 播放；线路自动探测切换，播放走站点访客会话授权接口。',
  author: 'community',
  kind: 'source',
  mature: true,
  linkDomains: ['youzidj.com', 'www.youzidj.com', 'yzdju.cc', 'yzdju1.lol', 'yzdju2.lol', 'yzdju3.lol'],
  defaultHeaders: {
    Referer: 'https://youzidj.com/',
    'User-Agent': 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Mobile Safari/537.36',
  },
  timeouts: { read: 20, playback: 30 },
};

const UA = 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Mobile Safari/537.36';

// 永久域名 youzidj.com 在前，其余是模块里记录的备用线路
const SEED_LINES = [
  'https://youzidj.com',
  'https://yzdju.cc',
  'https://yzdju1.lol',
  'https://yzdju2.lol',
  'https://yzdju3.lol',
];

// 发布页：公布最新线路的页面，种子线路全挂时从这里抓新域名
const PUBLISH_PAGES = [
  'https://yzdju.online',
  'https://yzdju1.online',
  'https://yzdju2.online',
  'https://yzdju3.online',
  'https://youzidj.github.io',
  'https://youziduanju.pages.dev',
];

// id -> [label, path]。三大栏目 + 题材分类；标签单独成组
const CATEGORIES = [
  { id: 'dramas', label: 'AI短剧·最新', path: '/dramas/' },
  { id: 'dramas-popular', label: 'AI短剧·热播', path: '/dramas/?sort=popular' },
  { id: 'cat-cultivation', label: '修仙', path: '/dramas/category/cultivation/' },
  { id: 'cat-wealthy-family', label: '豪门', path: '/dramas/category/wealthy-family/' },
  { id: 'cat-urban', label: '都市', path: '/dramas/category/urban/' },
  { id: 'cat-costume', label: '古装', path: '/dramas/category/costume/' },
  { id: 'cat-family-ethics', label: '家庭伦理', path: '/dramas/category/family-ethics/' },
  { id: 'cat-martial-arts', label: '武侠', path: '/dramas/category/martial-arts/' },
  { id: 'cat-campus', label: '校园', path: '/dramas/category/campus/' },
  { id: 'face', label: 'AI换脸', path: '/ai-face-swap/' },
  { id: 'adult', label: 'AI成人视频', path: '/ai-adult/' },
  { id: 'adult-real', label: 'AI真人', path: '/ai-adult/real/' },
  { id: 'adult-anime', label: 'AI动漫', path: '/ai-adult/anime/' },
  { id: 'adult-remix', label: 'AI魔改', path: '/ai-adult/remix/' },
];

const TAGS = [
  ['hou-gong', '后宫'], ['jie-di', '姐弟'], ['mu-zi', '母子'], ['shu-nu', '熟女'], ['yu-jie', '御姐'],
  ['lu-mao', '绿帽'], ['ren-qi', '人妻'], ['romance', '情感'], ['tiao-jiao', '调教'], ['qun-jiao', '群交'],
  ['kou-jiao', '口交'], ['fu-chou', '复仇'], ['tou-qing', '偷情'], ['qiang-jian', '强奸'], ['xuan-yi', '悬疑'],
  ['qi-huan', '奇幻'], ['yi-neng', '异能'], ['hou-ru', '后入'], ['xiong-mei', '兄妹'], ['xi-tong', '系统'],
  ['fu-nu', '父女'], ['chuan-yue', '穿越'], ['kong-jie', '空姐'], ['ju-ru', '巨乳'], ['yan-she', '颜射'],
  ['bai-hu', '白虎'], ['hu-shi', '护士'], ['feng-man', '丰满'], ['ru-jiao', '乳交'], ['mei-hei', '媚黑'],
  ['zu-jiao', '足交'], ['ming-xing', '明星'], ['nu-pu', '女仆'], ['wang-hong', '网红'], ['gang-jiao', '肛交'],
  ['jiao-shi', '教师'], ['luo-li', '萝莉'], ['ni-xi', '逆袭'], ['chong-sheng', '重生'], ['xiang-cun', '乡村'],
  ['zi-wei', '自慰'], ['meng-chong', '萌宠'], ['mi-shu', '秘书'], ['shi-sheng', '师生'],
];

const BASE_TTL_MS = 6 * 60 * 60 * 1000;
const COOKIE_TTL_MS = 12 * 60 * 60 * 1000;

export default function (hg) {
  let baseMemo = null; // { origin, at }
  let cookieMemo = ''; // 访客会话 cookie（eden_account=...）
  let cookieBase = '';
  let cookieAt = 0;
  const failedLines = {};
  const vidCache = {};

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
      .replace(/&quot;/g, '"').replace(/&#0?39;/g, "'").replace(/&nbsp;/g, ' ')
      .trim();
  }

  function cleanText(s) {
    return decodeEntities(String(s || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' '));
  }

  async function storageGet(key) {
    try {
      if (hg.storage && typeof hg.storage.get === 'function') return await hg.storage.get(key);
    } catch (err) { /* 存储不可用时只用内存缓存 */ }
    return null;
  }

  async function storageSet(key, value, ttlSec) {
    try {
      if (hg.storage && typeof hg.storage.set === 'function') {
        await hg.storage.set(key, value, ttlSec ? { ttlSec: ttlSec } : undefined);
      }
    } catch (err) { /* 忽略 */ }
  }

  // ---- 线路发现 ------------------------------------------------------------

  // 只接受含 youzidj / yzdju 的域名，排除发布页与 CDN/图床等子域
  function candidateLine(raw) {
    let host = '';
    try {
      const value = /^https?:\/\//i.test(String(raw)) ? String(raw) : 'https://' + String(raw).replace(/^\/+/, '');
      host = new URL(value).hostname.toLowerCase();
    } catch (err) {
      return '';
    }
    if (host.indexOf('youzidj') < 0 && host.indexOf('yzdju') < 0) return '';
    for (let i = 0; i < PUBLISH_PAGES.length; i++) {
      if (new URL(PUBLISH_PAGES[i]).hostname === host) return '';
    }
    const first = host.split('.')[0];
    if (['cdn', 'img', 'image', 'static', 'api', 'hls', 'hls-pilot'].indexOf(first) >= 0) return '';
    return 'https://' + host;
  }

  async function rawFetch(url, opts) {
    const o = opts || {};
    const headers = {
      'User-Agent': UA,
      Accept: o.accept || 'text/html,application/xhtml+xml',
      'Accept-Language': 'zh-CN,zh;q=0.9',
    };
    if (o.referer) headers.Referer = o.referer;
    if (o.origin) headers.Origin = o.origin;
    if (o.cookie) headers.Cookie = o.cookie;
    if (o.json) headers['Content-Type'] = 'application/json';
    const req = {
      url: url,
      method: o.method || 'GET',
      headers: headers,
      responseType: o.json ? 'json' : 'text',
      timeoutMs: o.timeoutMs || 15000,
      retry: o.method === 'POST' ? 0 : 1,
      signal: o.ctx && o.ctx.signal,
    };
    if (o.body !== undefined) req.body = { json: o.body };
    return hg.http.fetch(req);
  }

  // 探测一条线路：剧集页能打开且含 drama-card 才算活
  async function probeLine(origin, ctx) {
    try {
      const res = await rawFetch(origin + '/dramas/', { timeoutMs: 6000, ctx: ctx });
      const body = typeof res.data === 'string' ? res.data : '';
      return res.ok && body.indexOf('drama-card') >= 0 ? body : null;
    } catch (err) {
      if (err && err.code === 'CANCELLED') throw err;
      return null;
    }
  }

  async function harvestLines(ctx) {
    const found = [];
    for (let i = 0; i < PUBLISH_PAGES.length && found.length < 8; i++) {
      try {
        const res = await rawFetch(PUBLISH_PAGES[i] + '/', { timeoutMs: 8000, ctx: ctx });
        if (!res.ok || typeof res.data !== 'string') continue;
        const re = /https?:\/\/[a-z0-9.-]+\.[a-z]{2,24}/gi;
        let m;
        while ((m = re.exec(res.data.replace(/\\\//g, '/'))) !== null) {
          const line = candidateLine(m[0]);
          if (line && found.indexOf(line) < 0) found.push(line);
        }
      } catch (err) {
        if (err && err.code === 'CANCELLED') throw err;
      }
    }
    return found;
  }

  async function rememberBase(origin) {
    baseMemo = { origin: origin, at: Date.now() };
    await storageSet('youzi-base', JSON.stringify(baseMemo), 7 * 24 * 3600);
    return origin;
  }

  async function resolveBase(force, exclude, ctx) {
    if (!force && baseMemo && Date.now() - baseMemo.at < BASE_TTL_MS) return baseMemo.origin;

    if (!force) {
      const cachedRaw = await storageGet('youzi-base');
      let cached = null;
      try { cached = typeof cachedRaw === 'string' ? JSON.parse(cachedRaw) : cachedRaw; } catch (err) { cached = null; }
      const cachedOrigin = cached && cached.origin ? candidateLine(cached.origin) : '';
      if (cachedOrigin && !failedLines[cachedOrigin]) {
        if (Date.now() - (cached.at || 0) < BASE_TTL_MS) {
          baseMemo = { origin: cachedOrigin, at: cached.at };
          return cachedOrigin;
        }
        if (await probeLine(cachedOrigin, ctx)) return rememberBase(cachedOrigin);
        failedLines[cachedOrigin] = Date.now();
      }
    }

    const candidates = [];
    const add = function (list) {
      (list || []).forEach(function (origin) {
        const line = candidateLine(origin);
        if (line && line !== exclude && !failedLines[line] && candidates.indexOf(line) < 0) candidates.push(line);
      });
    };
    add(SEED_LINES);
    for (let i = 0; i < candidates.length; i++) {
      if (await probeLine(candidates[i], ctx)) return rememberBase(candidates[i]);
      failedLines[candidates[i]] = Date.now();
    }
    // 种子全挂才去发布页找新线路（原模块是发布页优先，这里为省请求改兜底）
    add(await harvestLines(ctx));
    for (let i = 0; i < candidates.length; i++) {
      if (failedLines[candidates[i]]) continue;
      if (await probeLine(candidates[i], ctx)) return rememberBase(candidates[i]);
      failedLines[candidates[i]] = Date.now();
    }
    fail('UPSTREAM_ERROR', '柚子短剧所有线路暂时都连不上');
  }

  function invalidateBase() {
    const failed = baseMemo && baseMemo.origin;
    if (failed) failedLines[failed] = Date.now();
    baseMemo = null;
    return failed;
  }

  // ---- 页面抓取 ------------------------------------------------------------

  async function fetchPage(path, ctx, label) {
    let base = await resolveBase(false, null, ctx);
    let res = null;
    try {
      res = await rawFetch(base + path, { referer: base + '/', cookie: cookieMemo, ctx: ctx });
    } catch (err) {
      if (err && err.code === 'CANCELLED') throw err;
      res = null;
    }
    if (!res || !res.ok || typeof res.data !== 'string' || res.data.length < 200) {
      // 当前线路不行就换一条再试一次
      const failed = invalidateBase();
      base = await resolveBase(true, failed, ctx);
      res = await rawFetch(base + path, { referer: base + '/', cookie: cookieMemo, ctx: ctx });
      if (!res.ok) {
        if (res.status === 404) fail('NOT_FOUND', '内容不存在');
        fail('UPSTREAM_ERROR', (label || '站点') + '暂时不可用（HTTP ' + res.status + '）');
      }
    }
    return { html: typeof res.data === 'string' ? res.data : '', base: base };
  }

  // ---- 卡片解析 ------------------------------------------------------------

  // id 形如 dramas:<slug> / adult:<slug> / face:<slug>
  function parseCards(html, base) {
    const items = [];
    const seen = {};
    const chunks = String(html || '').split(/<article[^>]+class="[^"]*drama-card[^"]*"/);
    for (let i = 1; i < chunks.length && items.length < 100; i++) {
      const block = chunks[i];
      const link = block.match(/href="[^"]*\/(dramas|ai-adult|ai-face-swap)\/([a-z0-9][a-z0-9-]*)\/"/i);
      if (!link) continue;
      const type = link[1] === 'dramas' ? 'dramas' : (link[1] === 'ai-adult' ? 'adult' : 'face');
      const slug = link[2].toLowerCase();
      if (['category', 'page', 'real', 'anime', 'remix'].indexOf(slug) >= 0) continue;
      const id = type + ':' + slug;
      if (seen[id]) continue;
      seen[id] = true;

      let title = '';
      const aria = block.match(/aria-label="查看详情：([^"]+)"/);
      if (aria) title = decodeEntities(aria[1]);
      if (!title) {
        const alt = block.match(/alt="([^"]+?)(?:海报)?"/);
        if (alt) title = decodeEntities(alt[1]);
      }
      if (!title) title = slug;

      const item = { id: id, title: title, type: 'short', entryEpisodeId: '1-1' };

      const img = block.match(/<img[^>]+src="([^"]+)"/);
      if (img) {
        let cover = /^https?:\/\//i.test(img[1]) ? img[1] : base + img[1];
        // 封面是普通 webp，无加密；960 宽换 480 省流量
        cover = cover.replace(/-960\.webp$/, '-480.webp');
        item.cover = cover;
      }

      const eps = block.match(/(更新至(\d+)集|全(\d+)集|(\d+)集可看)/);
      if (eps) {
        item.badge = eps[1];
        const count = Number(eps[2] || eps[3] || eps[4]);
        if (count > 0) item.episodeCount = count;
        if (eps[3]) item.status = 'finished';
        else if (eps[2]) item.status = 'ongoing';
      }

      items.push(item);
    }
    return items;
  }

  function hasNext(html, page) {
    return html.indexOf('/page/' + (page + 1) + '/') >= 0 || html.indexOf('page=' + (page + 1)) >= 0;
  }

  function pagePath(basePath, page) {
    if (page <= 1) return basePath;
    const q = basePath.indexOf('?');
    if (q >= 0) return basePath.slice(0, q) + 'page/' + page + '/?' + basePath.slice(q + 1);
    return basePath + 'page/' + page + '/';
  }

  function categoryOf(id) {
    const key = String(id || '');
    for (let i = 0; i < CATEGORIES.length; i++) {
      if (CATEGORIES[i].id === key) return CATEGORIES[i];
    }
    const tag = key.match(/^tag-([a-z0-9][a-z0-9-]{0,40})$/);
    if (tag) return { id: key, label: tag[1], path: '/tags/' + tag[1] + '/' };
    const cat = key.match(/^cat-([a-z0-9][a-z0-9-]{0,40})$/);
    if (cat) return { id: key, label: cat[1], path: '/dramas/category/' + cat[1] + '/' };
    return null;
  }

  async function listByPath(path, page, ctx, label) {
    const got = await fetchPage(pagePath(path, page), ctx, label);
    const items = parseCards(got.html, got.base);
    return { items: items, next: items.length && hasNext(got.html, page) ? String(page + 1) : null };
  }

  // ---- 详情 ----------------------------------------------------------------

  function detailPath(type, slug) {
    if (type === 'dramas') return '/dramas/' + slug + '/';
    if (type === 'adult') return '/ai-adult/' + slug + '/';
    return '/ai-face-swap/' + slug + '/';
  }

  function parseId(id) {
    const m = String(id || '').match(/^(dramas|adult|face):([a-z0-9][a-z0-9-]*)$/);
    return m ? { type: m[1], slug: m[2] } : null;
  }

  async function getDetailData(id, ctx) {
    const parsed = parseId(id);
    if (!parsed) fail('INVALID_ARGUMENT', '作品 ID 无效');
    const got = await fetchPage(detailPath(parsed.type, parsed.slug), ctx, '详情');
    const html = got.html;

    const title = cleanText((html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/) || [])[1] || parsed.slug);
    let cover = (html.match(/property="og:image"[^>]*content="([^"]+)"/) || [])[1] || '';
    if (cover && !/^https?:\/\//i.test(cover)) cover = got.base + cover;
    const intro = decodeEntities((html.match(/property="og:description"[^>]*content="([^"]+)"/) || [])[1] || '');

    const item = { id: id, title: title, type: 'short' };
    if (cover) item.cover = cover.replace(/-960\.webp$/, '-480.webp');
    if (intro) item.description = intro;

    const episodes = [];
    if (parsed.type === 'dramas') {
      // 多季剧详情页只有每季第一集，完整选集在 /season-N/ 分季页
      const seasonSet = {};
      const sre = /href="[^"]*\/dramas\/[a-z0-9-]+\/season-(\d+)\/"/g;
      let sm;
      while ((sm = sre.exec(html)) !== null) seasonSet[sm[1]] = true;
      const seasons = Object.keys(seasonSet).map(Number).sort(function (a, b) { return a - b; }).slice(0, 20);

      let pages = [html];
      if (seasons.length) {
        pages = [];
        for (let i = 0; i < seasons.length; i += 4) {
          const batch = seasons.slice(i, i + 4).map(function (n) {
            return fetchPage('/dramas/' + parsed.slug + '/season-' + n + '/', ctx, '分季')
              .then(function (r) { return r.html; })
              .catch(function (err) {
                if (err && err.code === 'CANCELLED') throw err;
                return '';
              });
          });
          const done = await Promise.all(batch);
          for (let j = 0; j < done.length; j++) if (done[j]) pages.push(done[j]);
        }
        if (!pages.length) pages = [html];
      }

      const multiSeason = seasons.length > 1;
      const seenEp = {};
      const raw = [];
      pages.forEach(function (pageHtml) {
        const re = /href="[^"]*\/dramas\/[a-z0-9-]+\/season-(\d+)\/episode-(\d+)\/"[^>]*>([\s\S]*?)<\/a>/g;
        let m;
        while ((m = re.exec(pageHtml)) !== null) {
          const key = m[1] + '-' + m[2];
          if (seenEp[key]) continue;
          seenEp[key] = true;
          raw.push({ season: Number(m[1]), ep: Number(m[2]), title: cleanText(m[3]) });
        }
      });
      raw.sort(function (a, b) { return a.season - b.season || a.ep - b.ep; });
      raw.forEach(function (c, idx) {
        const label = multiSeason ? ('第' + c.season + '季第' + c.ep + '集') : ('第' + c.ep + '集');
        const epTitle = c.title.replace(/^\d+\s*/, '').replace(/^立即观看\s*/, '');
        const episode = {
          id: c.season + '-' + c.ep,
          index: idx + 1,
          episodeNumber: idx + 1,
          label: label,
        };
        if (epTitle && epTitle !== '立即观看') episode.title = epTitle;
        episodes.push(episode);
      });
    }

    if (!episodes.length) {
      // AI换脸 / AI成人视频是单集
      episodes.push({ id: '0-1', index: 1, episodeNumber: 1, label: '正片' });
    }

    item.entryEpisodeId = episodes[0].id;
    item.episodeCount = episodes.length;
    item.totalEpisodes = episodes.length;
    item.playlists = [{ id: 'main', label: '正片', kind: 'main', episodes: episodes }];
    return item;
  }

  // ---- 播放：访客会话 + 官方授权接口 ---------------------------------------
  // 无签名、无 AES。流程：集页 HTML 里 data-video="<uuid>" 是播放标识；
  // POST /api/account/bootstrap 建访客会话（Set-Cookie: eden_account=...）；
  // 带 cookie POST /api/playback/<vid>?mode=native&startup=1（空 JSON 体）
  // 返回 { url, startup: [{ url, text }] }，text 是启动播放列表（m3u8 文本）。
  // 播放列表与分片都验 cookie，所以流地址必须带 Cookie + Referer 头。

  function cookieFromHeaders(headers) {
    const out = [];
    if (!headers) return '';
    const take = function (v) {
      const parts = Array.isArray(v) ? v : [v];
      for (let i = 0; i < parts.length; i++) {
        const pair = String(parts[i] || '').split(';')[0].trim();
        if (pair.indexOf('=') > 0) out.push(pair);
      }
    };
    if (Array.isArray(headers)) {
      for (let i = 0; i < headers.length; i++) {
        const h = headers[i];
        if (h && String(h.name || h.key || '').toLowerCase() === 'set-cookie') take(h.value);
      }
    } else {
      Object.keys(headers).forEach(function (k) {
        if (k.toLowerCase() === 'set-cookie') take(headers[k]);
      });
    }
    return out.join('; ');
  }

  function mergeCookie(oldCookie, add) {
    const map = {};
    const order = [];
    [oldCookie, add].forEach(function (c) {
      String(c || '').split(';').forEach(function (p) {
        const pair = p.trim();
        const eq = pair.indexOf('=');
        if (eq <= 0) return;
        const name = pair.slice(0, eq);
        if (!map[name]) order.push(name);
        map[name] = pair;
      });
    });
    return order.map(function (n) { return map[n]; }).join('; ');
  }

  async function ensureCookie(base, referer, ctx) {
    if (cookieMemo.indexOf('eden_account=') >= 0 && cookieBase === base
      && Date.now() - cookieAt < COOKIE_TTL_MS) {
      return cookieMemo;
    }
    const cachedRaw = await storageGet('youzi-cookie');
    let cached = null;
    try { cached = typeof cachedRaw === 'string' ? JSON.parse(cachedRaw) : cachedRaw; } catch (err) { cached = null; }
    if (cached && cached.cookie && cached.base === base
      && Date.now() - (cached.at || 0) < COOKIE_TTL_MS) {
      cookieMemo = cached.cookie;
      cookieBase = base;
      cookieAt = cached.at;
      return cookieMemo;
    }
    const res = await rawFetch(base + '/api/account/bootstrap', {
      method: 'POST', json: true, body: {}, referer: referer, origin: base,
      cookie: cookieMemo, accept: 'application/json', ctx: ctx,
    });
    cookieMemo = mergeCookie(cookieMemo, cookieFromHeaders(res.headers));
    cookieBase = base;
    cookieAt = Date.now();
    if (cookieMemo) {
      await storageSet('youzi-cookie', JSON.stringify({ cookie: cookieMemo, base: base, at: cookieAt }), 12 * 3600);
    }
    return cookieMemo;
  }

  async function resolvePlaybackData(params, ctx) {
    const parsed = parseId(String((params && params.mediaId) || '').trim());
    if (!parsed) fail('INVALID_ARGUMENT', '缺少作品 ID');

    let season = 1;
    let ep = 1;
    const epRaw = String((params && params.episodeId) || '').trim();
    const epMatch = epRaw.match(/^(\d+)-(\d+)$/);
    if (epMatch) {
      season = Number(epMatch[1]);
      ep = Number(epMatch[2]);
    } else if (/^\d+$/.test(epRaw)) {
      ep = Number(epRaw);
    }
    if (parsed.type !== 'dramas') { season = 0; ep = 1; }

    const base = await resolveBase(false, null, ctx);
    const path = parsed.type === 'dramas'
      ? '/dramas/' + parsed.slug + '/season-' + season + '/episode-' + ep + '/'
      : detailPath(parsed.type, parsed.slug);
    const pageUrl = base + path;

    const vidKey = parsed.type + ':' + parsed.slug + ':' + season + ':' + ep;
    let vid = vidCache[vidKey] || '';
    if (!vid) {
      const got = await fetchPage(path, ctx, '播放页');
      vid = (got.html.match(/data-video="([A-Za-z0-9-]{8,64})"/) || [])[1] || '';
      if (!vid) fail('CONTENT_LOCKED', '这一集没有返回播放标识');
      vidCache[vidKey] = vid;
    }

    let grant = null;
    let cookie = '';
    for (let attempt = 0; attempt < 2; attempt++) {
      cookie = await ensureCookie(base, pageUrl, ctx);
      const res = await rawFetch(base + '/api/playback/' + vid + '?mode=native&startup=1', {
        method: 'POST', json: true, body: {}, referer: pageUrl, origin: base,
        cookie: cookie, accept: 'application/json', timeoutMs: 20000, ctx: ctx,
      });
      cookieMemo = mergeCookie(cookieMemo, cookieFromHeaders(res.headers));
      cookie = cookieMemo;
      if (res.ok && res.data && typeof res.data === 'object' && res.data.url) {
        grant = res.data;
        break;
      }
      // 会话失效就清掉重建再试一次
      cookieMemo = '';
      cookieAt = 0;
      await storageSet('youzi-cookie', '', 1);
    }
    if (!grant || !grant.url) fail('CONTENT_LOCKED', '播放授权失败，请稍后重试');

    const streamHeaders = { 'User-Agent': UA, Referer: pageUrl };
    if (cookie) streamHeaders.Cookie = cookie;

    const streams = [];
    const seen = {};
    const pushStream = function (rawUrl, label) {
      if (typeof rawUrl !== 'string' || !rawUrl) return;
      const url = /^https?:\/\//i.test(rawUrl) ? rawUrl : base + rawUrl;
      if (seen[url]) return;
      seen[url] = true;
      streams.push({
        url: url,
        kind: 'media',
        format: /\.m3u8(\?|$)/i.test(url) ? 'hls' : 'progressive',
        label: label,
        headers: streamHeaders,
      });
    };

    // startup 里带启动播放列表文本的子列表优先（原模块靠内嵌文本绕开
    // master 二次请求；HGhub 流没有内嵌列表字段，退而给子列表地址，
    // 靠 Cookie 头过分片校验）
    let chosen = null;
    if (Array.isArray(grant.startup)) {
      for (let i = 0; i < grant.startup.length; i++) {
        const entry = grant.startup[i];
        if (entry && entry.text && entry.text.indexOf('#EXTINF') >= 0) { chosen = entry; break; }
      }
      if (!chosen && grant.startup.length) chosen = grant.startup[grant.startup.length - 1];
    }
    if (chosen && chosen.url) pushStream(chosen.url, '正片');
    pushStream(grant.url, streams.length ? '备用' : '正片');

    if (!streams.length) fail('CONTENT_LOCKED', '没拿到播放地址');
    return { streams: streams };
  }

  // ---- 插件对象 ------------------------------------------------------------

  const HOME_SECTIONS = [
    { id: 'dramas', title: 'AI短剧·最新', layout: 'grid' },
    { id: 'dramas-popular', title: 'AI短剧·热播', layout: 'row' },
    { id: 'face', title: 'AI换脸', layout: 'row' },
    { id: 'adult', title: 'AI成人视频', layout: 'row' },
  ];

  return {
    endpoints: {
      list() {
        return SEED_LINES.map(function (url, i) {
          return { id: 'line' + i, label: i === 0 ? '主站' : '备用线路' + i, url: url };
        });
      },
    },

    home: {
      async getSections(params, ctx) {
        const sections = [];
        // 宿主对同一主机限并发，分两批
        for (let i = 0; i < HOME_SECTIONS.length; i += 2) {
          const batch = HOME_SECTIONS.slice(i, i + 2).map(function (sec) {
            const cat = categoryOf(sec.id);
            return listByPath(cat.path, 1, ctx, sec.title)
              .then(function (r) { return { sec: sec, items: r.items }; })
              .catch(function (err) {
                if (err && err.code === 'CANCELLED') throw err;
                return { sec: sec, items: [] };
              });
          });
          const done = await Promise.all(batch);
          done.forEach(function (d) {
            if (!d.items.length) return;
            sections.push({
              id: d.sec.id,
              title: d.sec.title,
              layout: d.sec.layout,
              imageAspect: 'portrait',
              items: d.items.slice(0, 24),
              more: true,
            });
          });
        }
        if (!sections.length) fail('UPSTREAM_ERROR', '首页暂时没有内容');
        return { items: sections, next: null };
      },

      async listSection(params, ctx) {
        const cat = categoryOf(String((params && params.sectionId) || 'dramas')) || CATEGORIES[0];
        return listByPath(cat.path, pageOf(params && params.cursor), ctx, cat.label);
      },
    },

    feed: {
      async list(params, ctx) {
        return listByPath('/dramas/', pageOf(params && params.cursor), ctx, '推荐');
      },
    },

    catalog: {
      async getCategories(params, ctx) {
        const out = CATEGORIES.map(function (c) { return { id: c.id, label: c.label }; });
        out.push({
          id: 'tags',
          label: '标签',
          children: TAGS.map(function (t) { return { id: 'tag-' + t[0], label: t[1] }; }),
        });
        return out;
      },

      async list(params, ctx) {
        const id = String((params && params.categoryId) || 'dramas');
        const cat = categoryOf(id === 'tags' ? 'dramas' : id) || CATEGORIES[0];
        return listByPath(cat.path, pageOf(params && params.cursor), ctx, cat.label);
      },
    },

    search: {
      async search(params, ctx) {
        const q = String((params && params.query) || '').trim();
        if (!q) return { items: [], next: null };
        const page = pageOf(params && params.cursor);
        const path = '/search/?q=' + encodeURIComponent(q) + (page > 1 ? '&page=' + page : '');
        const got = await fetchPage(path, ctx, '搜索');
        const items = parseCards(got.html, got.base);
        return { items: items, next: items.length && hasNext(got.html, page) ? String(page + 1) : null };
      },
    },

    media: {
      async getDetail(params, ctx) {
        return getDetailData(String((params && params.id) || '').trim(), ctx);
      },

      async resolvePlayback(params, ctx) {
        return resolvePlaybackData(params, ctx);
      },

      matchUrl(params) {
        let u;
        try {
          u = new URL(String((params && params.url) || ''));
        } catch (err) {
          return null;
        }
        if (!candidateLine(u.href)) return null;
        let m = u.pathname.match(/^\/(dramas|ai-adult|ai-face-swap)\/([a-z0-9][a-z0-9-]*)\/(?:season-(\d+)\/episode-(\d+)\/)?$/);
        if (!m) return null;
        const type = m[1] === 'dramas' ? 'dramas' : (m[1] === 'ai-adult' ? 'adult' : 'face');
        if (['category', 'page', 'real', 'anime', 'remix'].indexOf(m[2]) >= 0) return null;
        const out = { mediaId: type + ':' + m[2] };
        if (m[3] && m[4]) out.episodeId = m[3] + '-' + m[4];
        return out;
      },
    },
  };
}
