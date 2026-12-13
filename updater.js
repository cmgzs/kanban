/**
 * 服务端自动更新器 —— 多路数据源聚合版（与 APK 保持一致的 5 源策略）
 * 数据源：人民网反腐、央视网搜索、央视新闻App、央视新闻微博、央视新闻公众号
 * 每路独立抓取、独立超时、独立解析；成功的合并，失败/被反爬的跳过，不影响整体。
 * 使用 Node 原生 fetch，无第三方依赖。
 */
const fs = require('fs');
const path = require('path');

const DATA_FILE = path.join(__dirname, 'data.json');
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36';

const SOURCES = [
  { id: 'people', name: '人民网反腐', url: 'http://fanfu.people.com.cn/', type: 'people', base: 'http://fanfu.people.com.cn/' },
  { id: 'cctv_web', name: '央视网', url: 'https://search.cctv.com/search.php?qtext=%E4%B8%A5%E9%87%8D%E8%BF%9D%E7%BA%AA%E8%BF%9D%E6%B3%95&type=web&sort=date', type: 'cctv' },
  { id: 'cctv_app', name: '央视新闻App', url: 'https://search.cctv.com/search.php?qtext=%E5%AE%A1%E6%9F%A5%E8%B0%83%E6%9F%A5&type=web&sort=date', type: 'cctv' },
  { id: 'cctv_weibo', name: '央视新闻微博', url: 'https://m.weibo.cn/api/container/getIndex?type=uid&value=2803301701', type: 'loose' },
  { id: 'cctv_wechat', name: '央视新闻公众号', url: 'https://weixin.sogou.com/weixin?type=2&query=%E5%A4%AE%E8%A7%86%E6%96%B0%E9%97%BB%20%E4%B8%A5%E9%87%8D%E8%BF%9D%E7%BA%AA%E8%BF%9D%E6%B3%95', type: 'loose' }
];

function clean(s) {
  if (!s) return '';
  return s.replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ').trim();
}
function pad(s) { return String(s).length === 1 ? '0' + s : String(s); }
function isRelevant(t) {
  return /违纪违法|审查调查|开除党籍|双开|受贿|被查|涉黑|恶势力/.test(t);
}
function rankGroup(post) {
  if (/副国/.test(post)) return '副国级';
  if (/省委常委|省长|省委书记|部长|副总理|政协副主席|省.*书记|省.*长/.test(post)) return '省部级';
  if (/市|厅|局|大学|学院/.test(post)) return '厅局级';
  if (/县|区长|处长/.test(post)) return '县处级';
  return '省部级';
}
function fieldGroup(post) {
  if (/金融|银行|证券|保险|证监会|银监|投资集团/.test(post)) return '金融保险';
  if (/大学|学院|校长|教育|科学|中科院/.test(post)) return '高校科研';
  if (/医院|卫生|医疗|医保|药监|药品/.test(post)) return '医疗医药';
  if (/公安|法院|检察|政法|纪委|监委|司法/.test(post)) return '纪检司法';
  if (/国防科工|航天|航空|铁路|能源|电力|石油|国企|集团/.test(post)) return '国企央企';
  return '地方党政';
}
function detectStage(t) {
  if (/开除党籍和公职|双开/.test(t)) return '双开';
  if (/开除党籍/.test(t)) return '开除党籍';
  if (/移送/.test(t)) return '移送司法';
  if (/执行死刑/.test(t)) return '执行死刑';
  if (/一审宣判|判处/.test(t)) return '一审宣判';
  return '接受审查调查';
}

// 分层权威域名策略：优先央视新闻系列+人民网系列(tier1)，其次其他权威网站(tier2)，拒绝商业聚合站
// tier1：央视新闻(cctv.com/cctv.cn/cntv.cn) 与 人民网(people.com.cn/people.cn/peopleapp.com)
// tier2：政府/纪检监察/司法/央媒/官方党媒等权威站点（新华网、光明网、中国新闻网、中央纪委国家监委、最高检、各级纪委监委等）
// 商业聚合站（腾讯/搜狐/新浪/今日头条/搜狗百科/地方广电等）一律拒绝
const TIER1_HOST = /(^|\.)(cctv\.(com|cn)|cntv\.cn|people\.(com\.cn|cn)|peopleapp\.com)$/;
const TIER2_HOST = /(^|\.)(gov\.cn|xinhuanet\.com|news\.cn|xinhua\.com|gmw\.cn|chinanews\.com(\.cn)?|china\.com\.cn|china\.com|bjd\.com\.cn|jfdaily\.com\.cn|shobserver\.cn|hljnews\.cn|qianlong\.com|hebnews\.cn|stcn\.com|chinacourt\.(cn|net)|cnr\.cn|youth\.cn|cri\.cn|cs\.com\.cn|cqrb\.cn)$/;
// 返回 1=tier1优先, 2=tier2兜底, 0=非权威(拒绝)
function authorityTier(u) {
  let h = '';
  try { h = new URL(u, 'http://x').hostname.toLowerCase(); } catch (e) { return 0; }
  if (TIER1_HOST.test(h)) return 1;
  if (TIER2_HOST.test(h)) return 2;
  return 0;
}
function isAuthoritativeUrl(u) { return authorityTier(u) > 0; }

// 只接受"文章级内容页"URL，拒绝首页/搜索页/栏目页/列表页/客户端引导页，确保"查看原文"直达正文
// 策略：先排除索引特征（含 index.html?item_id 这类引导页），再要求内容页正向特征
function isArticleUrl(u) {
  if (!u) return false;
  if (!isAuthoritativeUrl(u)) return false;
  if (/search\.php|weixin\.sogou|getIndex(?:Info)?|[?&]qtext=/i.test(u)) return false; // 搜索页/API
  let path = '';
  try { path = new URL(u, 'http://x').pathname.replace(/\/+$/, ''); } catch (e) { return false; }
  const segs = path.split('/').filter(Boolean);
  if (!segs.length) return false;                                   // 首页 /
  const last = segs[segs.length - 1] || '';
  // —— 索引/非内容页特征（命中即拒绝）——
  if (/^index\.(s?html?|php)$/i.test(last)) return false;           // index.html/index.php（含 snow-book/index.html?item_id= 客户端引导页）
  if (/^\d{4}\/?\d{0,2}\/?\d{0,2}$/.test(path.replace(/^\//,''))) return false; // 纯日期目录
  if (/(?:^|\/)(?:more|mores|staticmores|list|node|channel|category|catalog|zt|topic|special)[^/]*$/i.test(path)) return false; // 栏目/列表目录
  if (/^\d+-\d+\.s?html?$/i.test(last)) return false; // 纯数字分页列表（如 908-1.shtml）
  if (/^(scdcn|yaowenn|fanfu|index|default)$/i.test(last) && !/\.[a-z0-9]+$/i.test(last)) return false; // 栏目首页 /scdcn
  // —— 内容页正向特征（满足其一）——
  // 1) 带文章 ID 参数：路径须为内容页文件（article.html/article.php/content...），拒绝无扩展名的引导路径
  if (/[?&](?:item_id|id|articleid|url)=/i.test(u)) {
    if (/article\.(s?html?|php)$/i.test(last) || /content/i.test(last)) return true;
    if (/\.(s?html?|php)$/i.test(last) && !/^index\./i.test(last)) return true;
    return false;
  }
  // 2) 明确文章文件扩展名（非 index）
  if (/\.(s?html?|php)$/i.test(last) && !/^index\./i.test(last)) return true;
  // 3) 文章 ID 特征（ARTIxxx / content_ / t20260101_xxx / 日期路径）
  if (/content[-_]|ARTI[A-Za-z0-9]|t\d{8}_\d+|\/\d{4}[-/]\d{1,2}[-/]/i.test(u)) return true;
  // 4) 末段为长字母数字 ID
  if (/^[A-Za-z0-9_-]{10,}$/.test(last)) return true;
  return false;
}

// 从标题提取姓名+职务：从"涉嫌严重违纪违法/被查"等动作词前的部分，末尾取2~3字姓名
function parseTitle(title, date, srcName, url) {
  if (!isArticleUrl(url)) return null;
  const kws = ['涉嫌严重违纪违法', '严重违纪违法', '被开除党籍和公职', '被开除党籍',
    '被双开', '移送检察机关', '一审宣判', '被执行死刑', '接受审查调查', '被查'];
  let cut = title.length;
  for (const kw of kws) {
    const i = title.indexOf(kw);
    if (i > 0 && i < cut) cut = i;
  }
  const head = title.slice(0, cut).replace(/[，,、\s]+$/, '');
  if (head.length < 4) return null;
  let name = '', post = head;
  for (const len of [3, 2]) {
    if (head.length <= len) continue;
    const tail = head.slice(head.length - len);
    if ('[长员席记书任理]'.includes(tail[0])) continue;
    if (!/^[\u4e00-\u9fa5]+$/.test(tail)) continue;
    name = tail;
    post = head.slice(0, head.length - len).replace(/[，,、\s]+$/, '');
    break;
  }
  if (!name || post.length < 2) return null;
  const r = rankGroup(post);
  return {
    n: name, p: post, r, s: detectStage(title), d: date,
    c: /严重违纪违法/.test(title) ? '涉嫌严重违纪违法' : '涉嫌违纪违法',
    a: '', v: '', src: srcName, u: url,
    _rank: r, _field: fieldGroup(post), _kind: '公职人员'
  };
}

// 人民网列表：<li><a href=...>标题</a><i>[YYYY年M月D日]</i></li>
function parsePeople(html, src) {
  const items = [];
  const re = /<li><a href=['"]([^'"]+)['"][^>]*>([^<]+?)<\/a>\s*<i>\[?(\d{4})年(\d{1,2})月(\d{1,2})日\]?<\/i>/g;
  let m;
  while ((m = re.exec(html)) !== null && items.length < 40) {
    const title = clean(m[2]);
    if (!isRelevant(title)) continue;
    let url = m[1];
    if (url.startsWith('/')) url = src.base + url;
    const date = m[3] + '-' + pad(m[4]) + '-' + pad(m[5]);
    const rec = parseTitle(title, date, src.name, url);
    if (rec) items.push(rec);
  }
  return items;
}

// 央视网搜索页：lanmu1=真实链接 → <a id="web_content_N">标题</a> → 发布时间
function parseCCTV(html, src) {
  const items = [];
  const re = /<span lanmu1="([^"]+)"[^>]*>[\s\S]*?<a[^>]*id="web_content_\d+"[^>]*>([\s\S]*?)<\/a>[\s\S]*?发布时间：\s*(\d{4})-(\d{1,2})-(\d{1,2})/g;
  let m;
  while ((m = re.exec(html)) !== null && items.length < 30) {
    const title = clean(m[2]);
    if (!isRelevant(title)) continue;
    const date = m[3] + '-' + pad(m[4]) + '-' + pad(m[5]);
    const rec = parseTitle(title, date, src.name, m[1]);
    if (rec) items.push(rec);
  }
  return items;
}

// 微博/公众号宽松解析（当前多被反爬，保留接口）
function parseLoose(html, src) {
  const items = [];
  const re = />([^<>]{8,100}(?:严重违纪违法|审查调查|被查|开除党籍|双开|涉黑)[^<>]{0,100})</g;
  let m;
  const today = new Date().toISOString().slice(0, 10);
  while ((m = re.exec(html)) !== null && items.length < 10) {
    const title = clean(m[1]);
    if (!isRelevant(title)) continue;
    const rec = parseTitle(title, today, src.name, src.url);
    if (rec) items.push(rec);
  }
  return items;
}

async function fetchSource(src) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 12000);
  try {
    const res = await fetch(src.url, {
      headers: { 'User-Agent': UA, 'Accept-Language': 'zh-CN,zh;q=0.9' },
      signal: ctrl.signal
    });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const html = await res.text();
    if (/访问行为存在异常|验证码|captchaPage/i.test(html)) throw new Error('反爬拦截');
    let items = [];
    if (src.type === 'people') items = parsePeople(html, src);
    else if (src.type === 'cctv') items = parseCCTV(html, src);
    else items = parseLoose(html, src);
    return { ok: items.length > 0, count: items.length, items, error: items.length ? null : 'no records' };
  } catch (e) {
    return { ok: false, error: e.message, items: [] };
  } finally {
    clearTimeout(timer);
  }
}

function dedupKey(x) {
  return (x.n || '') + '|' + String(x.p || '').slice(0, 8);
}

// 并行抓取全部源，再统一去重合并
// 云端仓库镜像（多用户/多端同源）：GitHub raw + jsDelivr CDN
const REPO_JSON_URLS = [
  'https://raw.githubusercontent.com/cmgzs/kanban/main/data.json',
  'https://cdn.jsdelivr.net/gh/cmgzs/kanban@main/data.json'
];
async function fetchRepoStore() {
  for (const url of REPO_JSON_URLS) {
    try {
      const ctl = new AbortController();
      const t = setTimeout(() => ctl.abort(), 9000);
      const res = await fetch(url, { cache: 'no-store', signal: ctl.signal, headers: { 'User-Agent': UA } });
      clearTimeout(t);
      if (!res.ok) continue;
      const j = await res.json();
      if (j && Array.isArray(j.records) && j.records.length) return j;
    } catch (e) { /* 本源失败，试下一个 */ }
  }
  return null;
}

async function runUpdate() {
  let store = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
  // 仓库优先：拉到云端那份就以它为准，保证服务端也与所有客户端同源一致
  const repoStore = await fetchRepoStore();
  if (repoStore) store = repoStore;
  const existing = new Set(store.records.map(dedupKey));
  const added = [];
  const results = await Promise.all(SOURCES.map(src => fetchSource(src)));
  const sourceReport = [];

  // 同一人可能被多源抓到：先按 key 聚合成候选，再优先保留 tier1(央视/人民网)链接
  const candidate = new Map();
  SOURCES.forEach((src, i) => {
    const r = results[i];
    sourceReport.push({ source: src.name, ok: r.ok, count: r.count || 0, error: r.error || null });
    for (const item of r.items) {
      const k = dedupKey(item);
      if (existing.has(k)) continue;
      const prev = candidate.get(k);
      if (!prev) { candidate.set(k, item); continue; }
      const prevTier = authorityTier(prev.u);
      const curTier = authorityTier(item.u);
      if (curTier < prevTier || (curTier === prevTier && String(item.d || '') > String(prev.d || ''))) {
        candidate.set(k, item); // 权威层级更高者优先；同级取更新者
      }
    }
  });
  for (const [k, item] of candidate) {
    if (existing.has(k)) continue;
    existing.add(k);
    added.push(item);
  }

  if (added.length > 0) {
    store.records = store.records.concat(added);
    store.records.sort((a, b) => String(b.d || '').localeCompare(String(a.d || '')));
    store.count = store.records.length;
    store.version = (store.version || 1) + 1;
  }
  // updatedAt 反映"最后成功同步时间"，每次运行都刷新：
  // 即使本轮 added=0，用户也能从"数据更新于"看到今天已检查过，避免误以为数据停在昨天。
  const syncedAt = new Date().toISOString();
  store.updatedAt = syncedAt;
  store.lastSync = {
    at: syncedAt,
    added: added.length,
    sources: sourceReport
  };
  const tmp = DATA_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(store, null, 2), 'utf8');
  fs.renameSync(tmp, DATA_FILE);

  return { added: added.length, total: store.count, version: store.version, sources: sourceReport, names: added.map(x => x.n) };
}

module.exports = { runUpdate, parsePeople, parseCCTV, parseLoose, parseTitle, detectStage, SOURCES, authorityTier, isAuthoritativeUrl, isArticleUrl };

if (require.main === module) {
  runUpdate().then(r => {
    console.log('[updater] 更新完成:', JSON.stringify(r, null, 2));
  }).catch(e => {
    console.error('[updater] 更新失败:', e.message);
    process.exit(1);
  });
}
