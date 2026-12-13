// 肉视频短剧（rou.video）HGhub 数据源插件
// 接口路径与页面结构参考 twobirdsfly/Hentai-Park（AGPL-3.0）中肉视频短剧适配器的公开源码事实，
// 本文件为独立实现；如分发本文件，请遵守 AGPL-3.0 并保留本说明。
// 只解析站点公开页面与公开播放接口，不含登录、付费绕过或内容存储。

export const meta = {
  id: 'roushipin.source',
  name: '肉视频短剧',
  version: '1.0.1',
  protocol: 1,
  description: '肉视频短剧（rou.video）：AI短剧推荐、最新与标签分类、搜索、详情分集与 HLS 播放。每集对应独立视频 ID，播放走 /api/hls/ 接口。',
  author: 'community',
  kind: 'source',
  mature: true,
  linkDomains: ['rou.video', 'www.rou.video'],
  defaultHeaders: {
    Referer: 'https://rou.video/',
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
  },
  timeouts: { read: 15, playback: 20 },
  features: ['transform.segment'],
};

const SITE = 'https://rou.video';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';

// 站点标签用繁体，分类即 /series 的 tag 参数
const CATEGORIES = [
  { id: 'AI短劇', label: 'AI短剧' },
  { id: '現代', label: '现代' },
  { id: '都市', label: '都市' },
  { id: '熟女', label: '熟女' },
];

export default function (hg) {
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
      const u = new URL(value.trim(), origin());
      return /^https?:$/.test(u.protocol) ? u.href : '';
    } catch (err) {
      return '';
    }
  }

  function validId(id) {
    return /^[a-z0-9]{10,40}$/.test(id);
  }

  async function fetchText(path, opts) {
    const o = opts || {};
    const res = await hg.http.fetch({
      url: origin() + path,
      method: 'GET',
      headers: headers(),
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

  // 卡片是 <a href="/s/<id>">，内含 h3 标题与封面 img，文本带 AI短劇 标记
  function cardsOf(root) {
    const out = [];
    const seen = {};
    const nodes = (root && root.select('a')) || [];
    for (let i = 0; i < nodes.length && out.length < 100; i++) {
      const a = nodes[i];
      const m = String(a.attr('href') || '').match(/^\/s\/([a-z0-9]+)$/);
      if (!m || seen[m[1]]) continue;
      const title = textOf(a.first('h3'));
      const img = a.first('img');
      const cover = absolute(img && (img.attr('src') || img.attr('data-src')));
      if (!title || !cover) continue;
      if (textOf(a).indexOf('AI短劇') < 0) continue;
      seen[m[1]] = true;
      out.push({ id: m[1], title: title, type: 'short', cover: cover });
    }
    return out;
  }

  function pagerNext(html, page) {
    let total = page;
    const re = /[?&]page=(\d+)/g;
    let m;
    while ((m = re.exec(String(html)))) total = Math.max(total, Number(m[1]));
    return total > page ? String(page + 1) : null;
  }

  async function seriesList(tag, page, ctx) {
    const got = await fetchDoc('/series', {
      query: { tag: tag, page: page },
      ctx: ctx,
      label: '列表',
    });
    const items = cardsOf(got.doc);
    return { items: items, next: items.length ? pagerNext(got.html, page) : null };
  }

  async function recommendItems(ctx) {
    const got = await fetchDoc('/home', { ctx: ctx, label: '首页' });
    const sections = got.doc.select('section') || [];
    for (let i = 0; i < sections.length; i++) {
      if (textOf(sections[i].first('h2')) === 'AI短劇') return cardsOf(sections[i]);
    }
    return cardsOf(got.doc);
  }

  function inflateZlib(bytes) {
    let pos = 0, bitBuf = 0, bitCnt = 0;
    const out = [];
    function bits(n) {
      while (bitCnt < n) { bitBuf |= bytes[pos++] << bitCnt; bitCnt += 8; }
      const v = bitBuf & ((1 << n) - 1); bitBuf >>>= n; bitCnt -= n; return v;
    }
    function huffman(lengths) {
      const max = Math.max.apply(null, lengths);
      const blCount = new Array(max + 1).fill(0);
      lengths.forEach(l => { if (l) blCount[l]++; });
      const next = new Array(max + 1).fill(0);
      let code = 0;
      for (let i = 1; i <= max; i++) { code = (code + blCount[i - 1]) << 1; next[i] = code; }
      const map = {};
      lengths.forEach((l, sym) => { if (l) map[l + ':' + (next[l]++)] = sym; });
      return function () {
        let c = 0;
        for (let l = 1; l <= max; l++) { c = (c << 1) | bits(1); const s = map[l + ':' + c]; if (s !== undefined) return s; }
        throw new Error('bad huffman code');
      };
    }
    const LEN_BASE = [3,4,5,6,7,8,9,10,11,13,15,17,19,23,27,31,35,43,51,59,67,83,99,115,131,163,195,227,258];
    const LEN_EXT = [0,0,0,0,0,0,0,0,1,1,1,1,2,2,2,2,3,3,3,3,4,4,4,4,5,5,5,5,0];
    const DIST_BASE = [1,2,3,4,5,7,9,13,17,25,33,49,65,97,129,193,257,385,513,769,1025,1537,2049,3073,4097,6145,8193,12289,16385,24577];
    const DIST_EXT = [0,0,0,0,1,1,2,2,3,3,4,4,5,5,6,6,7,7,8,8,9,9,10,10,11,11,12,12,13,13];
    // zlib header 2 bytes
    pos = 2;
    let last = 0;
    while (!last) {
      last = bits(1);
      const type = bits(2);
      if (type === 0) {
        bitBuf = 0; bitCnt = 0;
        const len = bytes[pos] | (bytes[pos + 1] << 8); pos += 4;
        for (let i = 0; i < len; i++) out.push(bytes[pos++]);
        continue;
      }
      let litDec, distDec;
      if (type === 1) {
        const lit = [];
        for (let i = 0; i < 288; i++) lit.push(i < 144 ? 8 : i < 256 ? 9 : i < 280 ? 7 : 8);
        litDec = huffman(lit);
        distDec = huffman(new Array(30).fill(5));
      } else if (type === 2) {
        const hlit = bits(5) + 257, hdist = bits(5) + 1, hclen = bits(4) + 4;
        const order = [16,17,18,0,8,7,9,6,10,5,11,4,12,3,13,2,14,1,15];
        const clen = new Array(19).fill(0);
        for (let i = 0; i < hclen; i++) clen[order[i]] = bits(3);
        const cDec = huffman(clen);
        const lengths = [];
        while (lengths.length < hlit + hdist) {
          const s = cDec();
          if (s < 16) lengths.push(s);
          else if (s === 16) { const prev = lengths[lengths.length - 1]; const rep = 3 + bits(2); for (let i = 0; i < rep; i++) lengths.push(prev); }
          else if (s === 17) { const rep = 3 + bits(3); for (let i = 0; i < rep; i++) lengths.push(0); }
          else { const rep = 11 + bits(7); for (let i = 0; i < rep; i++) lengths.push(0); }
        }
        litDec = huffman(lengths.slice(0, hlit));
        distDec = huffman(lengths.slice(hlit));
      } else throw new Error('bad deflate block');
      for (;;) {
        const sym = litDec();
        if (sym < 256) out.push(sym);
        else if (sym === 256) break;
        else {
          const li = sym - 257;
          const len = LEN_BASE[li] + bits(LEN_EXT[li]);
          const ds = distDec();
          const dist = DIST_BASE[ds] + bits(DIST_EXT[ds]);
          let start = out.length - dist;
          for (let i = 0; i < len; i++) out.push(out[start++]);
        }
      }
    }
    return new Uint8Array(out);
  }

  // 站点把 m3u8 与 TS 分片包进 PNG 自定义块 roUd：首字节标志位，bit0=deflate 压缩
  function unwrapPng(data) {
    const bytes = data instanceof Uint8Array ? data : new Uint8Array(data || []);
    const sig = [137, 80, 78, 71, 13, 10, 26, 10];
    for (let i = 0; i < sig.length; i++) if (bytes[i] !== sig[i]) return bytes;
    let off = sig.length;
    while (off + 8 <= bytes.length) {
      const len = ((bytes[off] << 24) | (bytes[off + 1] << 16) | (bytes[off + 2] << 8) | bytes[off + 3]) >>> 0;
      const type = String.fromCharCode(bytes[off + 4], bytes[off + 5], bytes[off + 6], bytes[off + 7]);
      const start = off + 8;
      if (start + len > bytes.length) break;
      if (type === 'roUd' && len > 1) {
        const payload = bytes.subarray(start + 1, start + len);
        return (bytes[start] & 1) ? inflateZlib(payload) : new Uint8Array(payload);
      }
      off = start + len + 4;
    }
    fail('UPSTREAM_CHANGED', '播放数据结构已变化');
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
            return seriesList(c.id, 1, ctx).catch(function () { return { items: [] }; });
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
        if (id.indexOf('cate:') === 0) return seriesList(id.slice(5), page, ctx);
        return { items: [], next: null };
      },
    },

    feed: {
      async list(params, ctx) {
        const page = pageOf(params && params.cursor);
        return seriesList('AI短劇', page, ctx);
      },
    },

    catalog: {
      async getCategories() {
        return CATEGORIES.map(function (c) {
          return { id: c.id, label: c.label };
        });
      },

      getFilters() {
        return {};
      },

      async list(params, ctx) {
        const id = String((params && params.categoryId) || 'AI短劇');
        const page = pageOf(params && params.cursor);
        const known = CATEGORIES.some(function (c) { return c.id === id; });
        return seriesList(known ? id : 'AI短劇', page, ctx);
      },
    },

    search: {
      async search(params, ctx) {
        const q = String((params && params.query) || '').trim();
        if (!q) return { items: [], next: null };
        const page = pageOf(params && params.cursor);
        const got = await fetchDoc('/search', {
          query: { q: q, tab: 'series', page: page },
          ctx: ctx,
          label: '搜索',
        });
        const items = cardsOf(got.doc);
        return { items: items, next: items.length ? pagerNext(got.html, page) : null };
      },
    },

    media: {
      async getDetail(params, ctx) {
        const id = String((params && params.id) || '').trim();
        if (!validId(id)) fail('INVALID_ARGUMENT', '缺少作品 ID');

        const got = await fetchDoc('/s/' + id, { ctx: ctx, label: '详情' });
        const doc = got.doc;
        const title = textOf(doc.first('h1'));
        if (!title) fail('UPSTREAM_CHANGED', '详情结构已变化');

        const detail = { id: id, title: title, type: 'short' };

        const og = got.html.match(/<meta[^>]*property="og:image"[^>]*content="([^"]+)"/) ||
          got.html.match(/<meta[^>]*content="([^"]+)"[^>]*property="og:image"/);
        const cover = absolute(og && og[1]);
        if (cover) detail.cover = cover;

        const desc = got.html.match(/<meta[^>]*name="description"[^>]*content="([^"]*)"/) ||
          got.html.match(/<meta[^>]*content="([^"]*)"[^>]*name="description"/);
        if (desc && desc[1]) detail.description = desc[1];

        // 选集：每集是独立视频 ID，链接 /v/<videoId>，文本「第N集」
        const epMap = {};
        const epRe = /href="\/v\/([a-z0-9]{10,40})"[^>]*>([\s\S]{0,200}?)<\/a>/g;
        let em;
        while ((em = epRe.exec(got.html))) {
          const label = em[2].replace(/<[^>]+>/g, '');
          const num = label.match(/第\s*(\d+)\s*集/);
          if (!num) continue;
          epMap[Number(num[1])] = em[1];
        }
        const epNums = Object.keys(epMap).map(Number).sort(function (a, b) { return a - b; });
        if (!epNums.length) fail('UPSTREAM_CHANGED', '详情选集解析失败');
        const episodes = epNums.map(function (n, i) {
          return { id: epMap[n], index: i + 1, episodeNumber: n, label: String(n) };
        });
        detail.entryEpisodeId = episodes[0].id;
        detail.episodeCount = episodes.length;
        detail.totalEpisodes = episodes.length;
        detail.playlists = [{ id: 'main', label: '正片', kind: 'main', episodes: episodes }];
        return detail;
      },

      async resolvePlayback(params, ctx) {
        // episodeId 即该集的独立视频 ID（详情选集里给出）
        let videoId = String((params && params.episodeId) || '').trim();
        if (!validId(videoId)) {
          // 没给分集 ID 时取详情第一集
          const mediaId = String((params && params.mediaId) || '').trim();
          if (!validId(mediaId)) fail('INVALID_ARGUMENT', '缺少作品 ID');
          const got = await fetchDoc('/s/' + mediaId, { ctx: ctx, label: '详情' });
          const first = got.html.match(/href="\/v\/([a-z0-9]{10,40})"/);
          if (!first) fail('CONTENT_LOCKED', '该作品暂无可用播放地址');
          videoId = first[1];
        }
        return {
          streams: [{
            url: origin() + '/api/hls/' + videoId,
            kind: 'media',
            format: 'hls',
            label: '原画',
            headers: headers({ Referer: origin() + '/v/' + videoId }),
            transforms: {
              playlist: { type: 'plugin', name: 'rou-png' },
              segment: { type: 'plugin', name: 'rou-png' },
            },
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
        if (host !== 'rou.video') return null;
        const m = u.pathname.match(/^\/s\/([a-z0-9]{10,40})\/?$/);
        if (!m) return null;
        return { mediaId: m[1] };
      },
    },

    transformResource(params) {
      const out = unwrapPng(params && params.data);
      return {
        data: out,
        contentType: params && params.kind === 'playlist'
          ? 'application/vnd.apple.mpegurl'
          : 'video/mp2t',
      };
    },
  };
}
