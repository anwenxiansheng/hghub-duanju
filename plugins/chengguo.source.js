export const meta = {
  id: 'chengguo.source',
  name: '橙果短剧',
  version: '1.0.4',
  protocol: 1,
  description: '橙果短剧（chengguodj.com）：首页分区、五个频道分页、搜索、详情分集与 HLS 播放。接口 AES+签名插件内自解；封面是 AES-CBC 加密图床（与黄果同协议），由宿主按 transform 解密，不走站点代理。',
  author: 'community',
  kind: 'source',
  mature: true,
  linkDomains: ['chengguodj.com', 'www.chengguodj.com'],
  defaultHeaders: {
    Referer: 'https://chengguodj.com/',
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
  },
  timeouts: { read: 20, playback: 30 },
};

const SITE = 'https://chengguodj.com';
const API = 'https://api2.chengguodj.com';

// 接口信封：请求体 AES-128-CBC 加密后 base64 放进表单 data 字段，
// sign = md5(hex(sha256(排序后的 k=v&... + SIGN_KEY)))，响应 data 同样加密。
const CRYPT_KEY = '2acf7e91e9864673';
const CRYPT_IV = '1c29882d3ddfcfd6';
const SIGN_KEY = '5589d41f92a597d016b037ac37db243d';
const CRYPT_VER = 'v0';

// 封面图床协议：AES-128-CBC + PKCS7，key/iv 为 16 字节 ASCII，
// 与黄果图床同一套。图床域名经常换（gyezbp/mmgbaa → utukdp），
// 所以按接口给的 encrypted 标记识别，不写死域名。
const IMAGE_KEY_ASCII = 'f5d965df75336270';
const IMAGE_IV_ASCII = '97b60394abc2fbe1';
const CRYPT_PIC_HOSTS = /(?:gyezbp\.cn|mmgbaa\.cn|utukdp\.cn|chengguopic\.|cglive\.)/i;

const CHANNELS = [
  { code: 'yuanchuang', name: '橙果原创' },
  { code: 'aiduanju', name: 'AI短剧' },
  { code: 'zhenren', name: '真人短剧' },
  { code: 'mogai', name: 'AI魔改' },
  { code: 'manju', name: 'AI漫剧' },
];

const HOME_SECTIONS = [
  { title: '热播榜', path: '/api/v1/dramas?page=1' },
  { title: '橙果原创', path: '/api/v1/channels/yuanchuang?page=1' },
  { title: 'AI短剧', path: '/api/v1/channels/aiduanju?page=1' },
  { title: '真人短剧', path: '/api/v1/channels/zhenren?page=1' },
  { title: 'AI魔改', path: '/api/v1/channels/mogai?page=1' },
  { title: 'AI漫剧', path: '/api/v1/channels/manju?page=1' },
];

const DRAMA_RE = /^https?:\/\/(?:www\.)?chengguodj\.com\/(?:drama|play)\/([A-Za-z0-9\-_]+)/i;

const norm = s => (typeof s === 'string' ? s : '');
const trim = s => norm(s).replace(/\s+/g, ' ').trim();
const pageNo = cursor => {
  const n = Number(cursor);
  return Number.isInteger(n) && n > 0 ? n : 1;
};

export default function (hg) {
  let imageCrypto = null;

  function fail(code, message) {
    throw new hg.PluginError(code, message);
  }

  function hexOf(bytes) {
    let out = '';
    for (let i = 0; i < bytes.length; i++) {
      const b = bytes[i];
      out += b < 16 ? '0' + b.toString(16) : b.toString(16);
    }
    return out;
  }

  function aesEncode(obj) {
    const cipher = hg.crypto.aesEncrypt(
      { mode: 'cbc', key: hg.codec.utf8Encode(CRYPT_KEY), iv: hg.codec.utf8Encode(CRYPT_IV), padding: 'pkcs7' },
      hg.codec.utf8Encode(JSON.stringify(obj)),
    );
    return hg.codec.base64Encode(cipher);
  }

  function aesDecode(text) {
    const data = hg.codec.base64Decode(norm(text).replace(/ /g, '+'));
    return hg.codec.utf8Decode(
      hg.crypto.aesDecrypt(
        { mode: 'cbc', key: hg.codec.utf8Encode(CRYPT_KEY), iv: hg.codec.utf8Encode(CRYPT_IV), padding: 'pkcs7' },
        data,
      ),
    );
  }

  function signature(fields) {
    const parts = Object.keys(fields)
      .filter(k => k !== 'sign' && k !== '_ver' && fields[k] !== null && fields[k] !== undefined)
      .sort()
      .map(k => k + '=' + (k === 'data' ? String(fields[k]).replace(/ /g, '+') : fields[k]));
    const sha = hexOf(hg.crypto.digest('sha256', parts.join('&') + SIGN_KEY));
    return hexOf(hg.crypto.digest('md5', sha));
  }

  // jsonBody=true 时发空 JSON（取流接口），否则发加密表单。
  async function apiData(path, ctx, jsonBody) {
    const headers = { Accept: 'application/json', Origin: SITE };
    let payload;
    if (jsonBody) {
      headers['Content-Type'] = 'application/json';
      payload = '{}';
    } else {
      const fields = {
        _ver: CRYPT_VER,
        data: aesEncode({}),
        timestamp: Math.floor(Date.now() / 1000),
        client: 'ios',
      };
      fields.sign = signature(fields);
      headers['Content-Type'] = 'application/x-www-form-urlencoded';
      payload = ['_ver', 'client', 'data', 'sign', 'timestamp']
        .map(k => encodeURIComponent(k) + '=' + encodeURIComponent(fields[k]))
        .join('&');
    }
    const res = await hg.http.fetch({
      url: API + path,
      method: 'POST',
      headers,
      body: payload,
      signal: ctx && ctx.signal,
    });
    if (!res.ok) fail('UPSTREAM_ERROR', '橙果接口返回 ' + res.status);
    let envelope;
    try {
      envelope = JSON.parse(res.data);
    } catch (err) {
      fail('UPSTREAM_CHANGED', '橙果接口返回格式已变化');
    }
    if (!envelope || typeof envelope.data !== 'string') {
      fail('UPSTREAM_CHANGED', '橙果接口返回格式已变化');
    }
    let parsed;
    try {
      parsed = JSON.parse(aesDecode(envelope.data));
    } catch (err) {
      fail('UPSTREAM_CHANGED', '橙果接口数据解密失败');
    }
    if (!parsed || parsed.success === false) {
      const message = (parsed && parsed.error && parsed.error.message) || '橙果接口请求失败';
      fail('UPSTREAM_ERROR', message);
    }
    return parsed.data || {};
  }

  // ---- 封面 ---------------------------------------------------------------
  // 加密图床只吐 AES 密文。旧版把封面改走站点 /_img/<base64url> 解密代理，
  // 且靠写死图床域名正则识别；图床换到 pic.utukdp.cn 后正则没命中，
  // 密文原样交给宿主，封面全是破图。现在按 encrypted 标记识别，
  // 用 transform 让宿主直接解密，图床再换域名也不受影响。
  function coverRef(row) {
    const cover = row && row.cover;
    const url = typeof cover === 'string' ? cover : (cover && cover.url) || '';
    const fallback = typeof cover === 'string' ? row.cover_fallback_url : cover && cover.fallback_url;
    const raw = trim(url);
    if (raw && /^https?:\/\//i.test(raw)) {
      let host = '';
      try {
        host = new URL(raw).hostname.toLowerCase();
      } catch (err) {
        return raw;
      }
      const encrypted = (cover && cover.encrypted === true)
        || host.indexOf('pic.') === 0
        || CRYPT_PIC_HOSTS.test(host);
      if (!encrypted) return raw;
      if (!imageCrypto) {
        imageCrypto = {
          key: hg.codec.base64Encode(IMAGE_KEY_ASCII),
          iv: hg.codec.base64Encode(IMAGE_IV_ASCII),
        };
      }
      return { url: raw, transform: { type: 'aes-cbc', key: imageCrypto.key, iv: imageCrypto.iv, padding: 'pkcs7' } };
    }
    const fb = trim(fallback);
    if (!fb) return undefined;
    return /^https?:\/\//i.test(fb) ? fb : SITE + (fb.charAt(0) === '/' ? '' : '/') + fb;
  }

  // ---- 数据映射 -------------------------------------------------------------

  function tagsOf(row) {
    const tags = [];
    if (Array.isArray(row.tags)) {
      for (const t of row.tags) {
        const name = trim(typeof t === 'string' ? t : t && t.name);
        if (name && name.length <= 30 && tags.indexOf(name) < 0) tags.push(name);
      }
    }
    return tags.length ? tags.slice(0, 20) : undefined;
  }

  function itemOf(row) {
    if (!row || !row.slug) return null;
    const title = trim(row.title);
    if (!title) return null;
    const item = { id: trim(row.slug), title, type: 'short' };
    const cover = coverRef(row);
    if (cover) item.cover = cover;
    const intro = trim(row.intro);
    if (intro) item.description = intro.slice(0, 2000);
    const channel = row.channel || row.line;
    if (channel && channel.name) item.badge = trim(channel.name).slice(0, 8);
    const total = Number(row.total_episode_count != null ? row.total_episode_count : row.total_episodes);
    if (Number.isInteger(total) && total > 0) item.totalEpisodes = total;
    const published = Number(row.published_episode_count != null ? row.published_episode_count : row.latest_episode_number);
    if (Number.isInteger(published) && published > 0) item.episodeCount = published;
    if (row.serial_status === 'completed' || row.status === 'completed') item.status = 'finished';
    else if (row.serial_status === 'ongoing' || row.status === 'ongoing') item.status = 'ongoing';
    const tags = tagsOf(row);
    if (tags) item.tags = tags;
    return item;
  }

  function itemsOf(data) {
    const rows = Array.isArray(data.items) ? data.items : Array.isArray(data.dramas) ? data.dramas : [];
    const out = [];
    const seen = new Set();
    for (const row of rows) {
      const item = itemOf(row);
      if (!item || seen.has(item.id)) continue;
      seen.add(item.id);
      out.push(item);
    }
    return out;
  }

  async function probeMedia(url, ctx) {
    try {
      let res = await hg.http.fetch({ url, method: 'HEAD', signal: ctx && ctx.signal });
      if (!res.ok) {
        res = await hg.http.fetch({ url, headers: { Range: 'bytes=0-1' }, signal: ctx && ctx.signal });
      }
      return res;
    } catch (err) {
      return null;
    }
  }

  return {
    home: {
      async getSections(params, ctx) {
        const sections = [];
        for (const sec of HOME_SECTIONS) {
          let data;
          try {
            data = await apiData(sec.path, ctx, false);
          } catch (err) {
            if (hg.log && hg.log.warn) hg.log.warn('橙果首页分区失败：' + sec.title);
            continue;
          }
          const items = itemsOf(data);
          if (!items.length) continue;
          sections.push({ id: 's' + sections.length, title: sec.title, layout: 'grid', imageAspect: 'portrait', items });
        }
        if (!sections.length) fail('UPSTREAM_CHANGED', '橙果首页没有取到内容');
        return { items: sections, next: null };
      },
    },

    catalog: {
      async getCategories() {
        return [{ id: 'all', label: '全部' }].concat(CHANNELS.map(c => ({ id: c.code, label: c.name })));
      },

      async list(params, ctx) {
        const id = trim(params.categoryId) || 'all';
        if (id !== 'all' && !CHANNELS.some(c => c.code === id)) {
          fail('INVALID_ARGUMENT', '分类 ID 不合法');
        }
        const want = pageNo(params.cursor);
        const path = id === 'all'
          ? '/api/v1/dramas?page=' + want
          : '/api/v1/channels/' + id + '?page=' + want;
        let data;
        try {
          data = await apiData(path, ctx, false);
        } catch (err) {
          // 频道翻过头会 404，按没有更多处理
          if (want > 1) return { items: [], next: null };
          throw err;
        }
        const items = itemsOf(data);
        const out = { items };
        const totalPages = Number(data.pagination && data.pagination.total_pages);
        if (items.length && Number.isFinite(totalPages) && totalPages > want) out.next = String(want + 1);
        return out;
      },
    },

    search: {
      async search(params, ctx) {
        const query = trim(params.query);
        if (!query) return { items: [], next: null };
        const want = pageNo(params.cursor);
        const path = '/api/v1/search?q=' + encodeURIComponent(query) + '&page=' + want;
        let data;
        try {
          data = await apiData(path, ctx, false);
        } catch (err) {
          if (want > 1) return { items: [], next: null };
          throw err;
        }
        const items = itemsOf(data);
        const out = { items };
        if (items.length && data.pagination && data.pagination.dramas_has_more) out.next = String(want + 1);
        return out;
      },
    },

    media: {
      async getDetail(params, ctx) {
        const id = trim(params.id);
        if (!/^[A-Za-z0-9\-_]+$/.test(id)) fail('INVALID_ARGUMENT', '作品 ID 不合法');
        const data = await apiData('/api/v1/dramas/' + encodeURIComponent(id), ctx, false);
        if (!data.slug && !data.title) fail('UPSTREAM_CHANGED', '橙果详情结构已变化');

        const detail = itemOf(Object.assign({}, data, { slug: data.slug || id }))
          || { id, title: id, type: 'short' };
        detail.type = 'short';

        const channelName = trim(data.channel && data.channel.name);
        const tags = tagsOf(data) || [];
        if (channelName && tags.indexOf(channelName) < 0) tags.unshift(channelName);
        if (tags.length) detail.tags = tags.slice(0, 20);

        const rows = Array.isArray(data.episodes) ? data.episodes : [];
        const episodes = [];
        for (const row of rows) {
          const number = Number(row.number);
          if (!Number.isFinite(number) || number < 0) continue;
          const ep = { id: String(number), index: episodes.length + 1, label: trim(row.title) || String(number) };
          const dur = Number(row.duration_seconds);
          if (Number.isFinite(dur) && dur > 0) ep.durationSec = dur;
          episodes.push(ep);
        }
        if (!episodes.length) fail('CONTENT_LOCKED', '这部剧还没有可播放的分集');
        detail.playlists = [{ id: 'main', label: '正片', kind: 'main', episodes }];
        detail.episodeCount = episodes.length;
        return detail;
      },

      async resolvePlayback(params, ctx) {
        const id = trim(params.mediaId);
        if (!/^[A-Za-z0-9\-_]+$/.test(id)) fail('INVALID_ARGUMENT', '作品 ID 不合法');
        const episode = trim(params.episodeId);
        if (!/^\d+$/.test(episode)) fail('INVALID_ARGUMENT', '分集 ID 不合法');

        // 取流接口偶发 503，重试一次再判失败
        const path = '/api/v1/dramas/' + encodeURIComponent(id) + '/episodes/' + episode;
        let data = null;
        let lastError = null;
        for (let attempt = 0; attempt < 2; attempt++) {
          try {
            data = await apiData(path, ctx, true);
            lastError = null;
            break;
          } catch (err) {
            lastError = err;
          }
        }
        if (lastError) {
          if (hg.log && hg.log.warn) hg.log.warn('橙果取流失败：' + (lastError && lastError.message));
          if (lastError instanceof hg.PluginError) {
            fail('CONTENT_LOCKED', '这一集暂时取不到地址，换一集试试');
          }
          throw lastError;
        }

        const media = data.media || {};
        const url = trim(media.source_url);
        if (!/^https?:\/\//i.test(url)) fail('CONTENT_LOCKED', '这一集没有播放地址');

        const probe = await probeMedia(url, ctx);
        if (probe && !probe.ok) fail('CONTENT_LOCKED', '取流地址不可用（' + probe.status + '）');

        const finalUrl = (probe && probe.url) || url;
        const headers = (probe && probe.headers) || {};
        const contentType = norm(headers['content-type']).toLowerCase();
        const isHls = norm(media.format) === 'hls'
          || /\.m3u8(\?|$)/i.test(finalUrl)
          || /mpegurl/.test(contentType);

        return { streams: [{ url: finalUrl, kind: 'media', format: isHls ? 'hls' : 'progressive' }] };
      },

      async matchUrl(params) {
        const m = norm(params.url).match(DRAMA_RE);
        if (!m) return null;
        const play = norm(params.url).match(/\/play\/[A-Za-z0-9\-_]+\/(\d+)/i);
        return play ? { mediaId: m[1], episodeId: play[1] } : { mediaId: m[1] };
      },
    },
  };
}
