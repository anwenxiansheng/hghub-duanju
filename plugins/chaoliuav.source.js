// H站里番（hentaigasm.com）HGhub 数据源插件
// 接口路径与页面结构参考 Mnyyds/chaoliuav 仓库内 hentaigasm guoapp 模块
// （hentaigasm-guoapp-1.0.8）公布的公开事实，本文件为独立实现。
// 站点为 WordPress 结构：分类/搜索是 HTML 列表页，详情页内嵌 mp4 直链。
// 只解析站点公开页面，不含登录、付费绕过或内容存储。

export const meta = {
  id: 'chaoliuav.source',
  name: 'H站里番',
  version: '1.0.0',
  protocol: 1,
  description: 'Hentaigasm 里番（hentaigasm.com）：最新里番、无码与题材分类、搜索、详情与 mp4 直链播放。日本动漫里番/肉番，英文标题。',
  author: 'community',
  kind: 'source',
  mature: true,
  // linkDomains 只用于「粘贴链接选插件」，播放 CDN 不参与匹配。
  linkDomains: ['hentaigasm.com', 'www.hentaigasm.com'],
  defaultHeaders: {
    Referer: 'https://hentaigasm.com/',
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
  },
  timeouts: { read: 20, playback: 30 },
};

const SITE = 'https://hentaigasm.com';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';

// 分类路径来自模块事实：new 是新番列表页，其余是 WordPress genre 归档页。
const CATEGORIES = [
  { id: 'new', label: '最新里番', path: '/hentai/new-hentai-release/' },
  { id: 'uncensored', label: '无码', path: '/genre/uncensored/' },
  { id: '3d', label: '3D动画', path: '/genre/3d/' },
  { id: 'anal', label: '肛交', path: '/genre/anal/' },
  { id: 'blowjob', label: '口交', path: '/genre/blowjob/' },
  { id: 'bondage', label: '捆绑', path: '/genre/bondage/' },
  { id: 'creampie', label: '中出', path: '/genre/creampie/' },
  { id: 'futanari', label: '扶她', path: '/genre/futanari/' },
  { id: 'harem', label: '后宫', path: '/genre/harem/' },
  { id: 'incest', label: '乱伦', path: '/genre/incest/' },
  { id: 'tentacle', label: '触手', path: '/genre/tentacle/' },
  { id: 'yuri', label: '百合', path: '/genre/yuri/' },
];

// 详情页 slug 不能是站点保留路径段
const RESERVED = {
  hentai: 1, genre: 1, page: 1, category: 1, tag: 1, search: 1,
  'wp-admin': 1, 'wp-content': 1, 'wp-includes': 1, feed: 1,
};

export default function (hg) {
  function origin() {
    const cur = hg.endpoint && hg.endpoint.current;
    if (cur && typeof cur.url === 'string' && cur.url) return cur.url.replace(/\/$/, '');
    return SITE;
  }

  function headers(extra) {
    const h = {
      'User-Agent': UA,
      Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
      'Accept-Language': 'en-US,en;q=0.9,zh-CN;q=0.8,zh;q=0.7',
      Referer: origin() + '/',
    };
    if (extra) {
      for (const k in extra) h[k] = extra[k];
    }
    return h;
  }

  function fail(code, message) {
    throw new hg.PluginError(code, message);
  }

  function pageOf(cursor) {
    const n = parseInt(cursor || '1', 10);
    return Number.isFinite(n) && n > 0 ? n : 1;
  }

  function categoryOf(id) {
    for (let i = 0; i < CATEGORIES.length; i++) {
      if (CATEGORIES[i].id === id) return CATEGORIES[i];
    }
    return CATEGORIES[0];
  }

  function decodeEntities(text) {
    return String(text == null ? '' : text)
      .replace(/&#(\d+);/g, function (m, n) { return String.fromCharCode(Number(n)); })
      .replace(/&#x([0-9a-fA-F]+);/g, function (m, n) { return String.fromCharCode(parseInt(n, 16)); })
      .replace(/&quot;/g, '"')
      .replace(/&#0?39;|&apos;/g, "'")
      .replace(/&nbsp;/g, ' ')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&amp;/g, '&');
  }

  function plainText(html) {
    return decodeEntities(String(html == null ? '' : html).replace(/<[^>]*>/g, ' '))
      .replace(/\s+/g, ' ')
      .trim();
  }

  // 站点标题带 Subbed/Uncensored/HD 等后缀，剥掉只留作品名
  function cleanTitle(raw) {
    const t = plainText(raw)
      .replace(/\s*[-–|]\s*(?:New Hentai|Hentaigasm|Episode Video).*$/i, '')
      .replace(/\b(?:Subbed|Uncensored|Censored)\b/gi, '')
      .replace(/\s+(?:HD|FHD|Full)\s*$/i, '')
      .replace(/\s{2,}/g, ' ')
      .trim();
    return t || plainText(raw);
  }

  function absUrl(u) {
    const s = decodeEntities(String(u == null ? '' : u)).trim();
    if (!s) return '';
    if (s.indexOf('//') === 0) return 'https:' + s;
    if (/^https?:\/\//i.test(s)) return s;
    return origin() + (s.charAt(0) === '/' ? s : '/' + s);
  }

  function slugOf(href) {
    let path = '';
    try {
      path = new URL(absUrl(href)).pathname;
    } catch (err) {
      const m = String(href || '').match(/hentaigasm\.com\/([^/?#]+)/i);
      path = m ? '/' + m[1] : '';
    }
    const parts = path.replace(/\/+$/, '').split('/').filter(Boolean);
    if (parts.length !== 1) return '';
    const slug = parts[0].toLowerCase();
    if (RESERVED[slug] || /^\d+$/.test(slug) || !/^[a-z0-9][a-z0-9-]*$/.test(slug)) return '';
    return slug;
  }

  async function fetchHtml(path, ctx, label) {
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
      if (res.status === 403) fail('UPSTREAM_ERROR', '站点拒绝访问（HTTP 403），可能需要换节点');
      fail('UPSTREAM_ERROR', (label || '站点') + '暂时不可用（HTTP ' + res.status + '）');
    }
    const html = typeof res.data === 'string' ? res.data : '';
    if (html.length < 200) fail('UPSTREAM_CHANGED', (label || '站点') + '返回内容异常');
    return html;
  }

  // 列表页每条作品是一个 id="post-<数字>" 的 item 块，内含 clip-link 与封面图
  function parseList(html) {
    const items = [];
    const seen = {};
    const blocks = String(html || '').split(/<div[^>]+id=["']post-(\d+)["'][^>]*>/i);
    // split 后奇数位是 postId、偶数位是块内容（首段为页头）
    for (let i = 1; i + 1 < blocks.length; i += 2) {
      const seg = blocks[i + 1].slice(0, 4000);
      const link = seg.match(/<a[^>]+class=["'][^"']*clip-link[^"']*["'][^>]*>/i) ||
        seg.match(/<h2[^>]*class=["'][^"']*title[^"']*["'][^>]*>\s*<a[^>]*>/i);
      if (!link) continue;
      const hrefM = link[0].match(/href=["']([^"']+)["']/i);
      if (!hrefM) continue;
      const slug = slugOf(hrefM[1]);
      if (!slug || seen[slug]) continue;

      let title = '';
      const titleAttr = link[0].match(/title=["']([^"']*)["']/i);
      if (titleAttr) title = cleanTitle(titleAttr[1]);
      if (!title) {
        const h2 = seg.match(/<h2[^>]*class=["'][^"']*title[^"']*["'][^>]*>\s*<a[^>]*>([\s\S]*?)<\/a>/i);
        if (h2) title = cleanTitle(h2[1]);
      }
      if (!title) title = cleanTitle(slug.replace(/-/g, ' '));

      const item = { id: slug, title: title, type: 'short', entryEpisodeId: '1', episodeCount: 1, totalEpisodes: 1 };
      const img = seg.match(/<img[^>]+(?:data-src|data-original|src)=["']([^"']+)["']/i);
      if (img) item.cover = absUrl(img[1]);
      seen[slug] = true;
      items.push(item);
    }

    // 结构变化时的宽松兜底：直接扫 clip-link
    if (!items.length) {
      const re = /<a[^>]+class=["'][^"']*clip-link[^"']*["'][^>]+href=["']([^"']+)["'][^>]*>/gi;
      let m;
      while ((m = re.exec(String(html || ''))) && items.length < 60) {
        const slug = slugOf(m[1]);
        if (!slug || seen[slug]) continue;
        const titleAttr = m[0].match(/title=["']([^"']*)["']/i);
        const item = {
          id: slug,
          title: titleAttr ? cleanTitle(titleAttr[1]) : cleanTitle(slug.replace(/-/g, ' ')),
          type: 'short', entryEpisodeId: '1', episodeCount: 1, totalEpisodes: 1,
        };
        seen[slug] = true;
        items.push(item);
      }
    }
    return items;
  }

  function hasNext(html, page) {
    const s = String(html || '');
    if (/class=["'][^"']*nextpostslink/i.test(s) || /rel=["']next["']/i.test(s)) return true;
    const re = /\/page\/(\d+)\//gi;
    let m;
    let max = page;
    while ((m = re.exec(s))) {
      const n = Number(m[1]);
      if (n > max) max = n;
    }
    return max > page;
  }

  async function listing(path, page, ctx, label) {
    const html = await fetchHtml(path, ctx, label);
    const items = parseList(html);
    return { items: items, next: items.length && hasNext(html, page) ? String(page + 1) : null };
  }

  function categoryPath(cate, page) {
    // orderby=date 保证新到旧，分页段插在 query 前
    return cate.path + (page > 1 ? 'page/' + page + '/' : '') + '?orderby=date';
  }

  function metaContent(html, property) {
    const re = new RegExp('<meta[^>]+property=["\']' + property + '["\'][^>]*>', 'i');
    const tag = String(html || '').match(re);
    if (!tag) return '';
    const m = tag[0].match(/content=["']([^"']*)["']/i);
    return m ? decodeEntities(m[1]) : '';
  }

  // 详情页播放地址：<source src>、jwplayer file 或页面内任意 mp4
  function playUrlOf(html) {
    const s = String(html || '');
    let m = s.match(/<source[^>]+src=["'](https?:\/\/[^"']+\.mp4[^"']*)["']/i);
    if (!m) m = s.match(/file:\s*["']([^"']+\.mp4[^"']*)["']/i);
    if (!m) m = s.match(/(https?:\/\/[^"'<>\s]+\.mp4[^"'<>\s]*)/i);
    if (!m) return '';
    let url = decodeEntities(m[1]).trim();
    if (url.indexOf('//') === 0) url = 'https:' + url;
    // 文件名可能带空格，逐段编码
    try {
      const u = new URL(url);
      u.pathname = u.pathname.split('/').map(function (seg) {
        return seg.indexOf(' ') >= 0 ? encodeURIComponent(seg) : seg;
      }).join('/');
      url = u.href;
    } catch (err) {
      url = url.replace(/ /g, '%20');
    }
    return /^https?:\/\//i.test(url) ? url : '';
  }

  function detailPath(id) {
    return '/' + id + '/';
  }

  return {
    endpoints: {
      list() {
        return [{ id: 'main', label: '主站', url: SITE }];
      },
    },

    home: {
      async getSections(params, ctx) {
        const wanted = ['new', 'uncensored', '3d', 'tentacle'];
        const tasks = wanted.map(function (id) {
          const cate = categoryOf(id);
          return listing(categoryPath(cate, 1), 1, ctx, cate.label)
            .catch(function () { return null; });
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
        const cate = categoryOf(id.indexOf('cate:') === 0 ? id.slice(5) : id);
        const page = pageOf(params && params.cursor);
        return listing(categoryPath(cate, page), page, ctx, cate.label);
      },
    },

    feed: {
      async list(params, ctx) {
        const cate = categoryOf('new');
        const page = pageOf(params && params.cursor);
        return listing(categoryPath(cate, page), page, ctx, cate.label);
      },
    },

    catalog: {
      async getCategories() {
        return CATEGORIES.map(function (c) { return { id: c.id, label: c.label }; });
      },

      async list(params, ctx) {
        const cate = categoryOf(String((params && params.categoryId) || 'new'));
        const page = pageOf(params && params.cursor);
        return listing(categoryPath(cate, page), page, ctx, cate.label);
      },
    },

    search: {
      async search(params, ctx) {
        const q = String((params && params.query) || '').trim();
        if (!q) return { items: [], next: null };
        const page = pageOf(params && params.cursor);
        const path = (page > 1 ? '/page/' + page + '/' : '/') + '?s=' + encodeURIComponent(q);
        return listing(path, page, ctx, '搜索');
      },
    },

    media: {
      async getDetail(params, ctx) {
        const id = String((params && params.id) || '').trim().toLowerCase();
        if (!id || RESERVED[id] || !/^[a-z0-9][a-z0-9-]*$/.test(id)) {
          fail('INVALID_ARGUMENT', '缺少作品 ID');
        }
        const html = await fetchHtml(detailPath(id), ctx, '详情');

        let title = '';
        const h1 = html.match(/<h1[^>]*class=["'][^"']*entry-title[^"']*["'][^>]*>([\s\S]*?)<\/h1>/i);
        if (h1) title = cleanTitle(h1[1]);
        if (!title) title = cleanTitle(metaContent(html, 'og:title'));
        if (!title) title = cleanTitle(id.replace(/-/g, ' '));

        const detail = {
          id: id, title: title, type: 'short', entryEpisodeId: '1',
          episodeCount: 1, totalEpisodes: 1,
          playlists: [{
            id: 'main', label: '正片', kind: 'main',
            episodes: [{ id: '1', index: 1, episodeNumber: 1, label: '正片' }],
          }],
        };

        const cover = metaContent(html, 'og:image');
        if (cover) detail.cover = absUrl(cover);

        const descM = html.match(/<div[^>]+class=["'][^"']*entry-content[^"']*["'][^>]*>([\s\S]*?)<\/div>/i);
        if (descM) {
          const desc = plainText(descM[1]).slice(0, 600);
          if (desc) detail.description = desc;
        }

        // 题材标签：详情页里的 /genre/<slug>/ 链接
        const tags = [];
        const genreRe = /href=["'][^"']*\/genre\/([a-z0-9-]+)\/?["'][^>]*>([^<]+)</gi;
        let gm;
        while ((gm = genreRe.exec(html)) && tags.length < 20) {
          const name = plainText(gm[2]);
          if (name && tags.indexOf(name) < 0) tags.push(name);
        }
        if (tags.length) detail.tags = tags;

        return detail;
      },

      async resolvePlayback(params, ctx) {
        const id = String((params && params.mediaId) || '').trim().toLowerCase();
        if (!id || RESERVED[id] || !/^[a-z0-9][a-z0-9-]*$/.test(id)) {
          fail('INVALID_ARGUMENT', '缺少播放参数');
        }
        const pageUrl = origin() + detailPath(id);
        const html = await fetchHtml(detailPath(id), ctx, '播放');
        const url = playUrlOf(html);
        if (!url) fail('CONTENT_LOCKED', '没找到播放地址，页面结构可能已变化');
        return {
          streams: [{
            url: url,
            kind: 'media',
            format: /\.m3u8(\?|$)/i.test(url) ? 'hls' : 'progressive',
            label: '正片',
            headers: headers({ Referer: pageUrl }),
          }],
        };
      },

      matchUrl(params) {
        let u;
        try {
          u = new URL(String((params && params.url) || ''));
        } catch (err) {
          return null;
        }
        const host = u.hostname.toLowerCase().replace(/^www\./, '');
        if (host !== 'hentaigasm.com') return null;
        const slug = slugOf(u.href);
        return slug ? { mediaId: slug, episodeId: '1' } : null;
      },
    },
  };
}
