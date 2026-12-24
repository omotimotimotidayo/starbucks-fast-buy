// ==UserScript==
// @name スターバックス オンラインストア 最速検知＆自動カート投入
// @namespace https://www.starbucks.co.jp/onlinestore/
// @version 1.1.7
// @description 開閉式・ドラッグ移動式横長パネル（キーワード／商品コード欄2つ〜・各欄数量1〜10）。商品ページ・検索結果を取得して在庫を検知し、カート投入してカート画面へ移行します。支払いは手動です（自動支払いはしません）。仮想待合室の回避はしません。
// @author Muse
// @updateURL https://raw.githubusercontent.com/omotimotimotidayo/starbucks-fast-buy/main/starbucks-fast-buy.meta.js
// @downloadURL https://raw.githubusercontent.com/omotimotimotidayo/starbucks-fast-buy/main/starbucks-fast-buy.user.js
// @match https://*.starbucks.co.jp/*
// @grant GM_getValue
// @grant GM_setValue
// @grant GM_xmlhttpRequest
// @grant unsafeWindow
// @connect menu.starbucks.co.jp
// @connect product.starbucks.co.jp
// @connect cart.starbucks.co.jp
// @connect www.starbucks.co.jp
// @run-at document-start
// @noframes
// ==/UserScript==

/* ============================================================
* スターバックス オンラインストア 最速検知＆自動カート投入
* Version: 1.1.7
* Author: Muse (signed build)
*
* 仕組み（Salesforce Commerce Cloud製サイト向け）:
* - 検知: 商品ページ /<商品コード>.html と検索 /search/?q= を
* バックグラウンド取得し、「品切れ」バッジと数量セレクトの
* 有効/無効で在庫を判定する（表示文言ベース）。
* - 投入: まず商品ページのフォームをそのまま送信して試み、
* 駄目なら商品ページへ移動して数量設定→「カートに入れる」を押す。
* - 投入後はカート画面 /cart/ へ移動。支払いは手動。
* - 仮想待合室・アクセス制限の回避はしない。制限を検知したら止まる。
* ============================================================ */

(function () {
'use strict';
const VERSION = '1.1.7';
const ORIGIN = location.origin;
const clampQty = (n) => Math.min(10, Math.max(1, parseInt(n, 10) || 1));
const MENU = 'https://menu.starbucks.co.jp';
const PRODUCT = 'https://product.starbucks.co.jp';
const CART = 'https://cart.starbucks.co.jp/cart';

const store = {
get(k, d) { try { const v = GM_getValue(k); return v === undefined? d: v;}
catch (_) { try { const v = localStorage.getItem('sb_' + k); return v === null? d: JSON.parse(v);} catch (_) { return d;}}},
set(k, v) { try { GM_setValue(k, v);} catch (_) {}
try { localStorage.setItem('sb_' + k, JSON.stringify(v));} catch (_) {}}
};

const state = {
running: false, buying: false, timer: null, checks: 0, backoffMs: 0,
seen: new Set(), boughtKws: new Set(), batchTimer: null,
kwItems: (() => {
const saved = store.get('kwItems', null);
if (Array.isArray(saved) && saved.length)
return saved.slice(0, 10).map(x => ({ kw: String((x && x.kw) || ''), qty: clampQty(x && x.qty)}));
return [{ kw: '', qty: 1}, { kw: '', qty: 1}];
})(),
interval: Math.max(500, parseInt(store.get('interval', 1000), 10) || 1000),
matchMode: store.get('matchMode', 'any'),
excludeKw: store.get('excludeKw', ''),
maxPrice: parseInt(store.get('maxPrice', 0), 10) || 0,
clearCartFirst: store.get('clearCartFirst', false),
autoStart: store.get('autoStart', false),
scheduleTime: store.get('scheduleTime', '10:00'),
armedTarget: 0, buyNotBefore: 0, armTimer: null, scheduleStopTimer: null,
candidates: new Map(), // code -> title
};
const kwItems = () => (state.kwItems || [])
.map(x => ({ kw: String(x.kw || '').trim(), qty: clampQty(x.qty)})).filter(x => x.kw);
const keywords = () => kwItems().map(x => x.kw);
// 欄が商品コード（13桁数字）か商品URLなら直接指定として扱う
const codeOf = (kw) => {
const m = String(kw).match(/(\d{13})/);
return m? m[1]: null;
};

const norm = (t) => String(t || '').normalize('NFKC').toLowerCase()
.replace(/[ァ-ヶ]/g, c => String.fromCharCode(c.charCodeAt(0) - 0x60))
.replace(/[\s　・,、。．.\-ー―_/\\|()（）\[\]「」『』:：;；!！?？~〜+＋&＆'’"”]/g, '');
function titleMatches(title, kw) {
const hay = norm(title);
const exToks = String(state.excludeKw || '').split(/\s+/).filter(Boolean).map(norm).filter(Boolean);
if (exToks.some(t => hay.includes(t))) return false;
const toks = kw.split(/\s+/).filter(Boolean).map(norm).filter(Boolean);
return toks.length && (toks.every(t => hay.includes(t)) || hay.includes(toks.join('')));
}

// ---------- UI ----------
let el = {};
function buildUI() {
if (document.getElementById('sb-panel')) return;
if (!document.body) { document.addEventListener('DOMContentLoaded', buildUI); return;}
const style = document.createElement('style');
style.textContent = `
#sb-panel{position:fixed!important;right:10px;bottom:10px;z-index:999999;width:min(580px,calc(100vw - 16px));
display:flex!important;flex-direction:column!important;max-height:calc(100dvh - 90px)!important;overflow:hidden!important;box-sizing:border-box;background:#eef6f1;border:2px solid #00704a;border-radius:14px;
box-shadow:0 8px 28px rgba(0,0,0,.25);font-family:-apple-system,sans-serif;color:#333;padding:10px 12px;font-size:14px}
#sb-panel.collapsed #sb-body{display:none}
#sb-body{overflow-y:auto!important;overflow-x:hidden!important;min-height:0!important;flex:1 1 auto!important}
#sb-head{display:flex!important;flex:none!important;align-items:center;gap:8px;cursor:grab;touch-action:none;user-select:none;-webkit-user-select:none;flex:none;background:#eef6f1;padding:0 0 8px}
#sb-dot{width:10px;height:10px;border-radius:50%;background:#bbb;flex:none}
#sb-dot.on{background:#2ecc71}
#sb-head b{font-size:15px}
#sb-ver{background:#00704a;color:#fff;border-radius:999px;padding:1px 8px;font-size:12px;font-weight:700}
#sb-toggle{margin-left:auto;width:36px;height:32px;border:none;border-radius:8px;background:#d8ecdf;font-size:16px}
#sb-panel label{display:block;margin-top:8px;font-size:12px;font-weight:700;color:#00573a}
#sb-panel input[type=text],#sb-panel input[type=number],#sb-panel select{width:100%;box-sizing:border-box;
padding:9px;border:1px solid #b7d8c4;border-radius:8px;font-size:14px;background:#fff}
.sb-kw-row{display:flex;gap:6px;margin-top:6px}
#sb-panel .sb-kw-row input{flex:1 1 auto;min-width:0;width:auto}#sb-panel .sb-kw-row select{width:84px;flex:0 0 84px}
.sb-kw-del{width:40px;flex:0 0 40px;border:none;border-radius:8px;background:#d8ecdf;font-size:15px}
#sb-kw-add{width:100%;margin-top:6px;padding:9px;border:none;border-radius:8px;background:#d8ecdf;font-weight:700;color:#00573a}
#sb-panel .row{display:flex;gap:8px}#sb-panel .row>div{flex:1;min-width:0}
#sb-panel .chk{display:inline-flex;align-items:center;gap:6px;margin-top:8px;font-size:12px;font-weight:400;
width:calc(50% - 4px);vertical-align:top;color:#333}
.sb-btn-row{display:grid;grid-template-columns:1fr 1fr;gap:6px;margin-top:6px}
.sb-btn-row button{width:100%;padding:12px 6px;border:none;border-radius:10px;font-size:14px;font-weight:700}
#sb-start{background:#00704a;color:#fff}#sb-start.stop{background:#555}
#sb-schedule-btn{background:#1e3932;color:#fff}#sb-schedule-btn.armed{background:#d50000}
#sb-request{background:#ff9f43;color:#fff}
#sb-once{background:#d8ecdf;color:#00573a}
.sb-sched-row{display:flex;align-items:center;gap:8px;margin-top:8px}
.sb-sched-row label{margin:0;white-space:nowrap}
.sb-sched-row input{flex:1;width:auto}
#sb-status{margin-top:8px;font-size:12px;color:#00573a;min-height:16px}
#sb-log{margin-top:6px;height:84px;overflow:auto;background:#f6fbf8;border:1px solid #b7d8c4;border-radius:8px;
padding:6px;font-size:11px;white-space:pre-wrap;word-break:break-all}`;
document.head.appendChild(style);

const panel = document.createElement('div');
panel.id = 'sb-panel';
panel.innerHTML = `
<div id="sb-head"><span id="sb-dot"></span><b>スタバ 検知</b><span id="sb-ver">v${VERSION}</span>
<button id="sb-toggle" type="button">－</button></div>
<div id="sb-body">
<label>キーワード／商品コード（13桁）／商品URL</label>
<div id="sb-kws"></div>
<button id="sb-kw-add" type="button">＋ キーワード検索欄を追加</button>
<div class="row">
<div><label>除外キーワード（任意）</label><input type="text" id="sb-exclude" placeholder="例: セット 再販"></div>
<div><label>価格上限 円（0=無制限）</label><input type="number" id="sb-maxprice" min="0" step="100" inputmode="numeric"></div>
</div>
<div class="row">
<div><label>検知間隔 ms（最小500）</label><input type="number" id="sb-interval" min="500" step="100"></div>
<div><label>キーワード一致方式</label>
<select id="sb-mode"><option value="any">いずれかを含む</option><option value="all">すべてを含む</option></select></div>
</div>
<label class="chk"><input type="checkbox" id="sb-auto"> ページを開いたら自動で監視開始</label>
<div class="sb-sched-row"><label>予約時刻（時間指定）</label>
<input type="text" id="sb-schedule" inputmode="numeric" placeholder="10:00"></div>
<div class="sb-btn-row">
<button id="sb-start" type="button">▶ 今すぐ検知スタート</button>
<button id="sb-schedule-btn" type="button">⏰ 予約検知（指定時刻に自動開始）</button>
</div>
<div class="sb-btn-row">
<button id="sb-request" type="button">🚀 リクエスト購入</button>
<button id="sb-once" type="button">今すぐ1回だけチェック</button>
</div>
<div id="sb-status">待機中（支払いは手動です。仮想待合室の回避はしません）</div>
<div id="sb-log"></div>
</div>`;
document.body.appendChild(panel);

const $ = id => panel.querySelector('#' + id);
el = { kws: $('sb-kws'), kwAdd: $('sb-kw-add'), interval: $('sb-interval'), mode: $('sb-mode'),
exclude: $('sb-exclude'), maxPrice: $('sb-maxprice'), auto: $('sb-auto'),
schedule: $('sb-schedule'), scheduleBtn: $('sb-schedule-btn'),
start: $('sb-start'), request: $('sb-request'), once: $('sb-once'),
status: $('sb-status'), log: $('sb-log'), dot: $('sb-dot')};

const addKwRow = (value, qty) => {
const rows = el.kws.querySelectorAll('.sb-kw-row');
if (rows.length >= 10) { log('キーワード検索欄は最大10欄までです'); return null;}
const row = document.createElement('div'); row.className = 'sb-kw-row';
const inp = document.createElement('input'); inp.type = 'text'; inp.className = 'sb-kw-input';
inp.placeholder = 'キーワード' + (rows.length + 1) + '（例: ぬいぐるみ ピカチュウ）';
inp.value = value || '';
inp.addEventListener('input', save);
const sel = document.createElement('select'); sel.className = 'sb-kw-qty';
for (let i = 1; i <= 10; i++) {
const o = document.createElement('option'); o.value = i; o.textContent = i + '個';
if (i === clampQty(qty)) o.selected = true;
sel.appendChild(o);
}
sel.addEventListener('change', save);
const del = document.createElement('button'); del.type = 'button';
del.className = 'sb-kw-del'; del.textContent = '×';
del.addEventListener('click', () => {
if (el.kws.querySelectorAll('.sb-kw-row').length <= 2) inp.value = '';
else row.remove();
save();
});
row.appendChild(inp); row.appendChild(sel); row.appendChild(del);
el.kws.appendChild(row);
return inp;
};
const init = state.kwItems.slice();
while (init.length < 2) init.push({ kw: '', qty: 1});
init.slice(0, 10).forEach(it => addKwRow(it.kw, it.qty));
el.kwAdd.addEventListener('click', () => { const i = addKwRow('', 1); if (i) i.focus();});

el.interval.value = String(state.interval); el.mode.value = state.matchMode;
el.exclude.value = state.excludeKw || ''; el.maxPrice.value = String(state.maxPrice || 0);
el.auto.checked =!!state.autoStart; el.schedule.value = state.scheduleTime || '10:00';
[el.interval, el.mode, el.exclude, el.maxPrice, el.auto, el.schedule]
.forEach(x => { x.addEventListener('change', save); x.addEventListener('input', save);});

el.start.addEventListener('click', () => {
if (state.running) { stop(); log('監視を停止しました');}
else { disarmSchedule(); start();}
});
el.scheduleBtn.addEventListener('click', () => {
if (state.armedTarget) { stop(); log('⏰ 予約検知を解除しました');}
else armSchedule();
});
el.request.addEventListener('click', () => {
save(); disarmSchedule();
if (!keywords().length) { log('⚠ キーワードを1つ以上入力してください'); return;}
log('🚀 リクエスト購入: ' + kwItems().map(x => x.kw + '×' + x.qty + '個').join(' / ') +
'。検知次第カート投入→カート画面へ。支払いは手動です');
if (!state.running) start(); else void pollOnce('リクエスト');
});
el.once.addEventListener('click', async () => {
save();
if (!keywords().length) { log('⚠ キーワードを1つ以上入力してください'); return;}
log('手動チェック…');
const was = state.running;
if (!was) state.running = true;
await pollOnce('手動');
if (!was &&!state.buying) state.running = false;
});

// 開閉＋ドラッグ移動
(() => {
const head = panel.querySelector('#sb-head'), tog = panel.querySelector('#sb-toggle');
const clampPos = () => {
if (!panel.style.left) return;
const w = panel.offsetWidth, h = Math.min(panel.offsetHeight, window.innerHeight);
panel.style.left = Math.min(Math.max(0, parseFloat(panel.style.left) || 0),
Math.max(0, window.innerWidth - w)) + 'px';
panel.style.top = Math.min(Math.max(0, parseFloat(panel.style.top) || 0),
Math.max(0, window.innerHeight - h)) + 'px';
};
const applyPos = (x, y) => {
panel.style.right = 'auto'; panel.style.bottom = 'auto';
panel.style.left = x + 'px'; panel.style.top = y + 'px'; clampPos();
};
const setC = (c) => {
panel.classList.toggle('collapsed', c);
tog.textContent = c? '＋': '－';
store.set('collapsed', c); clampPos();
};
tog.addEventListener('click', (e) => { e.stopPropagation(); setC(!panel.classList.contains('collapsed'));});
setC(!!store.get('collapsed', false));
const saved = store.get('panelPos', null);
if (saved && isFinite(saved.x) && isFinite(saved.y)) applyPos(saved.x, saved.y);
window.addEventListener('resize', clampPos);
let drag = null, suppressUntil = 0;
head.addEventListener('pointerdown', (e) => {
if (e.target === tog) return;
const r = panel.getBoundingClientRect();
drag = { id: e.pointerId, sx: e.clientX, sy: e.clientY, left: r.left, top: r.top, moved: false};
try { head.setPointerCapture(e.pointerId);} catch (_) {}
});
head.addEventListener('pointermove', (e) => {
if (!drag || e.pointerId!== drag.id) return;
const dx = e.clientX - drag.sx, dy = e.clientY - drag.sy;
if (!drag.moved && Math.hypot(dx, dy) < 5) return;
drag.moved = true; applyPos(drag.left + dx, drag.top + dy); e.preventDefault();
});
const end = (e) => {
if (!drag || e.pointerId!== drag.id) return;
if (drag.moved) {
suppressUntil = Date.now() + 350;
store.set('panelPos', { x: parseFloat(panel.style.left) || 0, y: parseFloat(panel.style.top) || 0});
}
drag = null;
};
head.addEventListener('pointerup', end);
head.addEventListener('pointercancel', end);
head.addEventListener('click', (e) => {
if (e.target === tog || Date.now() < suppressUntil) return;
setC(!panel.classList.contains('collapsed'));
});
head.addEventListener('dblclick', (e) => {
if (e.target === tog) return;
panel.style.left = ''; panel.style.top = ''; panel.style.right = ''; panel.style.bottom = '';
store.set('panelPos', null); log('パネル位置を右下に戻しました');
});
})();

log('準備完了 v' + VERSION + ' by Muse。検知は商品ページの在庫表示判定です。');
const savedArm = +store.get('armedTarget', 0);
if (savedArm > Date.now() && keywords().length) {
log('⏰ 保存されていた予約検知を復元します');
armSchedule(savedArm);
} else if (savedArm) store.set('armedTarget', 0);
if (state.autoStart &&!state.armedTarget) start();
void runIntent(); // 投入のために商品ページへ移動してきた場合の続き
// 決済画面の自動進行は未対応（手動）
}

function save() {
if (!el.kws) return;
state.kwItems = Array.from(el.kws.querySelectorAll('.sb-kw-row')).map(r => ({
kw: r.querySelector('.sb-kw-input').value.trim(),
qty: clampQty(r.querySelector('.sb-kw-qty').value),
}));
state.interval = Math.max(500, parseInt(el.interval.value, 10) || 1000);
state.matchMode = el.mode.value;
state.excludeKw = el.exclude.value.trim();
state.maxPrice = Math.max(0, parseInt(el.maxPrice.value, 10) || 0);
state.autoStart = el.auto.checked;
state.scheduleTime = el.schedule.value.trim();
Object.entries({ kwItems: state.kwItems, interval: state.interval, matchMode: state.matchMode,
excludeKw: state.excludeKw, maxPrice: state.maxPrice, autoStart: state.autoStart,
scheduleTime: state.scheduleTime}).forEach(([k, v]) => store.set(k, v));
}
function log(msg) {
if (!el.log) { console.log('[PC]', msg); return;}
const t = new Date();
el.log.textContent += '[' + t.toTimeString().slice(0, 8) + '] ' + msg + '\n';
el.log.scrollTop = el.log.scrollHeight;
el.status.textContent = msg;
}
function beep() { try {
const ctx = new (window.AudioContext || window.webkitAudioContext)();
[880, 1320].forEach((f, i) => { const o = ctx.createOscillator(), g = ctx.createGain();
o.frequency.value = f; o.connect(g); g.connect(ctx.destination);
o.start(ctx.currentTime + i * 0.12); o.stop(ctx.currentTime + i * 0.12 + 0.15);});
} catch (_) {}}

// ---------- ページ取得と解析 ----------
function gmFetchText(url) {
return new Promise((resolve, reject) => {
if (typeof GM_xmlhttpRequest !== 'function') { reject(new Error('GM_xmlhttpRequest unavailable')); return;}
GM_xmlhttpRequest({ method: 'GET', url, headers: { Accept: 'text/html'},
onload: (res) => resolve({ status: res.status, text: res.responseText || ''}),
onerror: () => reject(new Error('GM request failed')),
ontimeout: () => reject(new Error('GM request timeout')), timeout: 15000});
});
}
async function fetchDoc(url) {
let r;
try {
r = await fetch(url, { cache: 'no-store', credentials: 'include',
headers: { Accept: 'text/html'}});
} catch (e) {
// サブドメイン跨ぎ（CORS）で失敗したらTampermonkey経由で取得
const g = await gmFetchText(url);
r = { status: g.status, ok: g.status >= 200 && g.status < 300,
text: async () => g.text };
}
if (r.status === 429 || r.status === 403 || r.status === 503) {
state.backoffMs = Math.min(30000, (state.backoffMs || 2000) * 2);
log('⚠ アクセス制限の可能性（HTTP ' + r.status + '）。' + state.backoffMs + 'ms待機します');
throw new Error('rate ' + r.status);
}
state.backoffMs = 0;
if (!r.ok) throw new Error('HTTP ' + r.status);
const html = await r.text();
if (/access has been restricted|仮想待合室|waiting room/i.test(html)) {
log('⚠ アクセス制限／待合室ページが返りました。監視を止めます（回避はしません）');
stop();
throw new Error('restricted');
}
return new DOMParser().parseFromString(html, 'text/html');
}
const productUrl = (code) => MENU + '/' + code;
function qtySelectOf(doc) {
const sels = Array.from(doc.querySelectorAll('select'));
return sels.find(s => {
const vals = Array.from(s.options).map(o => o.value);
return vals.includes('1') && vals.includes('10');
}) || null;
}
function addButtonOf(doc) {
return Array.from(doc.querySelectorAll('a,button,input[type=submit],input[type=button]'))
.find(e => ((e.textContent || e.value || '').includes('カートに入れる'))) || null;
}
function parseProduct(doc, code) {
const title = (doc.querySelector('h1') || {}).textContent?.trim().replace(/\s+/g, ' ') || '';
const bodyText = doc.body? doc.body.textContent: '';
const priceM = bodyText.match(/[¥￥]\s*([\d,]+)/);
const price = priceM? parseInt(priceM[1].replace(/,/g, ''), 10): null;
const sel = qtySelectOf(doc);
const btn = addButtonOf(doc);
// 品切れバッジ（要素テキストがちょうど「品切れ」）の有無
const soldOutBadge = /オンラインストア在庫[:：]\s*[×✕]|在庫なし|品切れ|SOLD OUT/i.test(bodyText);
const stockMark = /オンラインストア在庫[:：]\s*[○◯]/.test(bodyText);
const inStock = (!!btn || stockMark) && !soldOutBadge && !(sel && sel.disabled) &&
!(btn && btn.disabled);
return { code, title, price, inStock, soldOutBadge, hasBtn:!!btn, qtyDisabled:!!(sel && sel.disabled)};
}
async function checkProduct(code) {
const doc = await fetchDoc(productUrl(code) + '?_sb=' + Date.now());
return {...parseProduct(doc, code), doc};
}
// ページ自身の内部API通信を横取りして学習する
(function hookApi() {
try {
const seen = new Set(store.get('apiUrls', []));
const note = (url) => {
try {
const u = String(url || '');
if (/\.(png|jpe?g|gif|svg|css|woff2?|ico)(\?|$)/i.test(u)) return;
if (/(clarity\.ms|google-analytics|googletagmanager|doubleclick|facebook\.net)/i.test(u)) return;
if (u.includes('_sb=')) return;
if (!seen.has(u)) { seen.add(u); store.set('apiUrls', Array.from(seen).slice(-50)); log('📡 内部API発見: ' + u.slice(0, 140)); }
} catch (_) {}
};
const W = (typeof unsafeWindow !== 'undefined') ? unsafeWindow : window;
const origFetch = W.fetch;
W.fetch = function (...args) { note(args[0] && (args[0].url || args[0])); return origFetch.apply(this, args); };
const origOpen = W.XMLHttpRequest.prototype.open;
W.XMLHttpRequest.prototype.open = function (method, url, ...rest) { note(url); return origOpen.call(this, method, url, ...rest); };
} catch (_) {}
})();
function learnFromPage() {
const out = []; const seen = new Set();
document.querySelectorAll('a[href]').forEach(a => {
const m = (a.getAttribute('href') || '').match(/menu\.starbucks\.co\.jp\/(\d{13})/);
if (!m || seen.has(m[1])) return;
seen.add(m[1]);
const img = a.querySelector('img');
const title = ((a.textContent || '') + ' ' + (img ? (img.alt || '') : '') + ' ' + (a.getAttribute('aria-label') || '') + ' ' + (a.title || '')).trim().replace(/\s+/g, ' ');
out.push({ code: m[1], title });
});
if (out.length) {
const prev = store.get('learned', []);
const map = new Map(prev.map(x => [x.code, x]));
out.forEach(x => map.set(x.code, x));
store.set('learned', Array.from(map.values()).slice(-300));
}
return out;
}
async function searchCodes(kw) {
const learned = learnFromPage();
const stored = store.get('learned', []);
if (stored.length) { log('🔎 ページ学習候補' + stored.length + '件'); return stored; }
const queries = [kw];
const short = kw.replace(/[0-9０-９]+(ml|ｍｌ)?/gi, '').slice(0, 12);
if (short && short !== kw) queries.push(short);
const head = kw.slice(0, 8);
if (head && !queries.includes(head)) queries.push(head);
for (const q of queries) {
const doc = await fetchDoc(PRODUCT + '/s/?query=' + encodeURIComponent(q) + '&sort=new&search_go=1&_sb=' + Date.now());
const out = [];
const seenCode = new Set();
doc.querySelectorAll('a[href]').forEach(a => {
const m = (a.getAttribute('href') || '').match(/menu\.starbucks\.co\.jp\/(\d{13})/) || (a.getAttribute('href') || '').match(/\/(\d{13})(?:[/?#]|$)/);
if (!m || seenCode.has(m[1])) return;
seenCode.add(m[1]);
out.push({ code: m[1], title: (a.textContent || '').trim().replace(/\s+/g, ' ')});
});
if (out.length) { log('🔎 検索「' + q + '」候補' + out.length + '件'); return out;}
const bodyText = (doc.body ? doc.body.textContent : '').trim().replace(/\s+/g, ' ').slice(0, 80);
log('🔎 検索「' + q + '」候補0件 ページ: ' + bodyText);
}
const cats = ['tumblermug', 'beans', 'goods', 'gift', 'food', 'drinkware'];
const out = []; const seenCode = new Set();
for (const c of cats) {
try {
const doc = await fetchDoc(PRODUCT + '/' + c + '/');
doc.querySelectorAll('a[href]').forEach(a => {
const m = (a.getAttribute('href') || '').match(/menu\.starbucks\.co\.jp\/(\d{13})/);
if (!m || seenCode.has(m[1])) return;
seenCode.add(m[1]);
out.push({ code: m[1], title: (a.textContent || '').trim().replace(/\s+/g, ' ')});
});
} catch (e) {}
}
log('🔎 カテゴリ一覧から候補' + out.length + '件');
return out;
}

// ---------- 検知ループ ----------
const noStockLogAt = new Map();
async function pollOnce(source) {
if (!state.running || state.buying) return;
state.checks++;
const items = kwItems();
for (const item of items) {
if (!state.running || state.buying) return;
if (state.matchMode === 'any' && state.boughtKws.has(item.kw)) continue;
try {
let targets = [];
const direct = codeOf(item.kw);
if (direct) targets = [{ code: direct, title: state.candidates.get(direct) || ''}];
else {
const found = await searchCodes(item.kw);
targets = found.filter(t =>!t.title || titleMatches(t.title, item.kw)).slice(0, 5);
if (!targets.length && found.length) targets = found.slice(0, 3);
}
for (const t of targets) {
if (!state.running || state.buying) return;
if (state.seen.has(t.code)) continue;
const p = await checkProduct(t.code);
if (p.title) state.candidates.set(t.code, p.title);
const titleOk = direct? true
: (state.matchMode === 'all'
? items.every(x => codeOf(x.kw) || titleMatches(p.title, x.kw))
: titleMatches(p.title, item.kw));
if (!titleOk) {
const k = 'title:' + t.code;
if (Date.now() - (noStockLogAt.get(k) || 0) > 60000) {
noStockLogAt.set(k, Date.now());
log('🔍 候補の商品名がキーワードと不一致: ' + (p.title || '(商品名取得できず)') + ' / 在庫' + (p.inStock ? 'あり' : 'なし'));
}
continue;
}
if (state.maxPrice > 0 && p.price!= null && p.price > state.maxPrice) {
const k = 'price:' + t.code;
if (Date.now() - (noStockLogAt.get(k) || 0) > 60000) {
noStockLogAt.set(k, Date.now());
log('💴 一致したが価格上限（' + state.maxPrice + '円）超えのため買いません: ' +
p.title + '（' + p.price + '円）');
}
continue;
}
if (!p.inStock) {
const k = 'stock:' + t.code;
if (Date.now() - (noStockLogAt.get(k) || 0) > 60000) {
noStockLogAt.set(k, Date.now());
log('🔍 一致（在庫なし・監視継続）: ' + (p.title || t.code) + '［' + source + '］');
}
continue;
}
if (Date.now() < state.buyNotBefore) {
const k = 'wait:' + t.code;
if (Date.now() - (noStockLogAt.get(k) || 0) > 60000) {
noStockLogAt.set(k, Date.now());
log('⏰ 一致・在庫あり（予約時刻まで待機中）: ' + (p.title || t.code));
}
continue;
}
await buy(p, item);
return;
}
} catch (e) {
if (e.message!== 'restricted') log('⚠ チェック失敗（' + item.kw + '）: ' + e.message);
return;
}
}
if (el.status && state.running &&!state.armedTarget)
el.status.textContent = '監視中… ' + state.checks + '回 / 候補' + state.candidates.size + '件';
}
async function loop() {
if (!state.running) return;
await pollOnce('監視');
if (!state.running) return;
state.timer = setTimeout(loop, state.backoffMs || state.interval);
}

// ---------- カート投入 ----------
async function cartContains(code, title) {
try {
const doc = await fetchDoc(CART + '?_sb=' + Date.now());
const text = (doc.body? doc.body.textContent: '').replace(/\s+/g, '');
const t = (title || '').replace(/\s+/g, '').slice(0, 20);
return text.includes(code) || (t && text.includes(t));
} catch (_) { return false;}
}
function findCsrf(doc) {
if (!doc) return '';
const inp = doc.querySelector('input[name="csrf_token"], input[name="csrfToken"]');
if (inp && inp.value) return inp.value;
const meta = doc.querySelector('meta[name="csrf-token"], meta[name="csrf_token"]');
if (meta) return meta.getAttribute('content') || '';
const el = doc.querySelector('[data-csrf-token], [data-csrftoken]');
if (el) return el.getAttribute('data-csrf-token') || el.getAttribute('data-csrftoken') || '';
return '';
}
// 1) 内部 Cart-AddProduct へPOST
async function tryInternalAdd(p, qty, docHint) {
let csrf = findCsrf(docHint) || findCsrf(document);
if (!csrf) {
try { csrf = findCsrf(await fetchDoc(productUrl(p.code) + '?_sb=' + Date.now())); } catch (_) {}
}
const fd = new FormData();
fd.set('pid', p.code);
fd.set('quantity', String(qty));
if (csrf) fd.set('csrf_token', csrf);
const r = await fetch(DW + 'Cart-AddProduct', { method: 'POST',
credentials: 'same-origin', body: fd,
headers: { Accept: 'application/json', 'X-Requested-With': 'XMLHttpRequest' } });
const text = await r.text().catch(() => '');
log('内部投入: HTTP ' + r.status + (csrf? '（csrf有）': '（csrf無）') +
(text? ' 応答: ' + text.replace(/\s+/g, ' ').slice(0, 120): ''));
if (!r.ok) return false;
const ok = await cartContains(p.code, p.title);
log('カート確認: ' + (ok? '入っています': '見つかりません'));
return ok;
}
// 2) バックグラウンドでフォーム送信を試す
async function tryFormAdd(p, qty) {
const doc = p.doc || (await fetchDoc(productUrl(p.code) + '?_sb=' + Date.now()));
const btn = addButtonOf(doc);
const sel = qtySelectOf(doc);
const form = (btn && btn.closest('form')) || (sel && sel.closest('form')) ||
doc.querySelector('form[action*="Cart"], form[action*="cart"]');
if (!form) { log('フォーム投入: フォームが見つかりません'); return false;}
const action = new URL(form.getAttribute('action') || location.href, ORIGIN).href;
const fd = new FormData();
form.querySelectorAll('input[name], select[name]').forEach(inp => {
if (inp.type === 'checkbox' || inp.type === 'radio') { if (inp.checked) fd.set(inp.name, inp.value);}
else fd.set(inp.name, inp.value);
});
if (sel && sel.name) fd.set(sel.name, String(qty));
if (![...fd.keys()].some(k => /pid|product/i.test(k))) fd.set('pid', p.code);
if (![...fd.keys()].some(k => /quantity|qty/i.test(k))) fd.set('quantity', String(qty));
const r = await fetch(action, { method: (form.method || 'POST').toUpperCase(),
credentials: 'same-origin', body: fd, headers: { Accept: 'text/html,application/json'}});
log('フォーム投入: ' + new URL(action).pathname + ' HTTP ' + r.status);
if (!r.ok) return false;
const ok = await cartContains(p.code, p.title);
log('カート確認: ' + (ok? '入っています': '見つかりません'));
return ok;
}
function collapsePanel() {
const panel = document.getElementById('sb-panel');
if (!panel) return;
panel.classList.add('collapsed');
const tog = document.getElementById('sb-toggle');
if (tog) tog.textContent = '＋';
store.set('collapsed', true);
}
async function buy(p, item) {
if (state.buying) return;
state.buying = true; state.seen.add(p.code);
collapsePanel();
try {
log('🎯 検知: ' + (p.title || p.code) + ' ×' + item.qty + '個' +
(p.price? '（' + p.price + '円）': ''));
beep();
// 商品ページへ移動してボタンを押す方式
log('商品ページへ移動して投入します…');
const queue = kwItems()
.filter(x => state.matchMode === 'any' && x.kw!== item.kw &&!state.boughtKws.has(x.kw))
.map(x => ({ kw: x.kw, qty: x.qty}));
store.set('intent', { code: p.code, qty: item.qty, kw: item.kw, title: p.title,
queue, ts: Date.now()});
location.assign(productUrl(p.code));
} catch (e) {
log('❌ 投入エラー: ' + e.message + '（監視を続けます）');
state.seen.delete(p.code);
state.buying = false;
}
}
function afterAdd(item) {
const remaining = state.matchMode === 'any'
? kwItems().filter(x =>!state.boughtKws.has(x.kw)): [];
if (remaining.length && state.running) {
log('🧺 残り' + remaining.length + '欄（' + remaining.map(x => x.kw).join('、') +
'）を最大5秒待ちます');
if (!state.batchTimer) state.batchTimer = setTimeout(() => {
state.batchTimer = null;
if (state.boughtKws.size &&!state.buying) goCart('残りの欄が見つからなかったため');
}, 5000);
return;
}
goCart(kwItems().length > 1? '全欄そろいました': '');
}
async function goCart(reason) {
if (state.batchTimer) { clearTimeout(state.batchTimer); state.batchTimer = null;}
try { stop();} catch (_) {}
log('決済画面へ移動します' + (reason? '（' + reason + '）': '') + '。支払い方法でクレジットカードを選択します');
store.set('checkoutIntent', { ts: Date.now()});
// カートページから注文手続き（決済）へのリンクを探して直接進む
try {
const doc = await fetchDoc(CART + '?_sb=' + Date.now());
const links = Array.from(doc.querySelectorAll('a[href]'));
const hit = links.find(a => /checkout/i.test(a.getAttribute('href') || '')) ||
links.find(a => /注文手続き|レジに進む|購入手続き|ご注文手続き/.test(a.textContent || ''));
if (hit) {
const url = new URL(hit.getAttribute('href'), ORIGIN).href;
log('注文手続きへ: ' + new URL(url).pathname);
location.assign(url);
return;
}
log('注文手続きリンクが見つからないためカート画面へ移動します');
} catch (e) { log('決済画面の取得失敗（' + e.message + '）。カート画面へ移動します');}
location.assign(CART);
}
// 決済画面: 支払い方法を開いてクレジットカードを選択する（注文確定はしない）
function findClickableByText(re, maxLen) {
const els = Array.from(document.querySelectorAll(
'label, button, a, [role="button"], [role="radio"], input[type="radio"], input[type="submit"], input[type="button"]'));
let best = null;
for (const e of els) {
if (e.closest && e.closest('#sb-panel')) continue;
const t = ((e.textContent || '') + ' ' + (e.value || '')).replace(/\s+/g, ' ').trim();
if (!re.test(t)) continue;
if (/注文を確定|注文確定|購入する|注文する/.test(t)) continue;
if (t.length > (maxLen || 60)) continue;
if (!best || t.length < best.t.length) best = { e, t };
}
return best;
}
async function clickOrderConfirmButton() {
for (let i = 0; i < 20; i++) {
const els = Array.from(document.querySelectorAll(
'button, a, input, div, span, [role="button"]'));
let best = null;
for (const e of els) {
if (e.closest && e.closest('#sb-panel')) continue;
const t = ((e.textContent || '') + ' ' + (e.value || '')).replace(/\s+/g, ' ').trim();
if (t !== 'ご注文内容を確認する' && t !== '注文内容を確認する') continue;
const r = e.getBoundingClientRect();
const area = r.width * r.height;
if (!best || area > best.area) best = { e, area };
}
if (best) {
const target = (best.e.closest && best.e.closest('button, a, input, [role="button"]')) || best.e;
log('「ご注文内容を確認する」を押します（' + target.tagName + '）（注文確定は手動です）');
try { target.scrollIntoView({ block: 'center'});} catch (_) {}
target.click();
return true;
}
await new Promise(r => setTimeout(r, 500));
}
log('⚠ 「ご注文内容を確認する」が見つかりません');
return false;
}
async function runCheckoutSelect() {
const intent = store.get('checkoutIntent', null);
if (!intent || Date.now() - intent.ts > 300000) return;
let openedPayment = false;
for (let i = 0; i < 60; i++) {
await new Promise(r => setTimeout(r, 500));
// お届け先ステップなら「お支払い方法選択へ進む」を押す
const next = findClickableByText(/お支払い方法選択へ進む|支払い方法選択へ進む/, 40);
if (next) {
log('「お支払い方法選択へ進む」を押します');
try { next.e.scrollIntoView({ block: 'center'});} catch (_) {}
next.e.click();
return; // 次の画面で再度この処理が走る
}
// ②お支払い画面（確認ボタンあり）なら、クレジット選択を確認して確認ボタンへ
const confirmBtn = findClickableByText(/ご注文内容を確認する|注文内容を確認する/, 40);
if (confirmBtn) {
const radios = Array.from(document.querySelectorAll('input[type="radio"]'));
for (const r of radios) {
let el = r;
for (let d = 0; d < 6 && el; d++) {
const t = (el.textContent || '').replace(/\s+/g, ' ');
if (/クレジットカード/.test(t) && !/代金引換|コンビニ/.test(t)) {
if (!r.checked) { log('💳 クレジットカードを選択します'); r.click();
await new Promise(res => setTimeout(res, 800)); }
break;
}
el = el.parentElement;
}
}
log('②お支払い画面です。確認ボタンへ進みます');
store.set('checkoutIntent', null);
await clickOrderConfirmButton();
return;
}
// クレジットカード選択肢を探す
const hit = findClickableByText(/クレジットカード/, 80);
if (hit) {
const e = hit.e;
const radio = e.matches && e.matches('input[type="radio"]') ? e :
(e.querySelector ? e.querySelector('input[type="radio"]') : null);
if (radio && radio.checked) {
log('💳 クレジットカード選択済みです');
store.set('checkoutIntent', null);
clickOrderConfirmButton();
return;
}
log('💳 支払い方法: クレジットカードを選択します（「' + hit.t.slice(0, 40) + '」）');
try { e.scrollIntoView({ block: 'center'});} catch (_) {}
if (radio) radio.click(); else e.click();
await new Promise(r => setTimeout(r, 800));
const again = findClickableByText(/クレジットカード/, 80);
const r2 = again && again.e.querySelector ? again.e.querySelector('input[type="radio"]') : null;
if (!r2 || r2.checked) {
log('💳 クレジットカードを選択しました');
store.set('checkoutIntent', null);
clickOrderConfirmButton();
return;
}
continue;
}
// まだ出ていなければ「支払い方法」を開く
if (!openedPayment) {
const pay = findClickableByText(/支払い方法|お支払い方法|決済方法/, 40);
if (pay) {
log('支払い方法を開きます（「' + pay.t.slice(0, 40) + '」）');
try { pay.e.scrollIntoView({ block: 'center'});} catch (_) {}
pay.e.click();
openedPayment = true;
}
}
}
log('⚠ クレジットカードの選択肢が見つかりませんでした。手動で選択してください');
store.set('checkoutIntent', null);
}
// 商品ページへ移動してきた場合の投入実行
async function runIntent() {
const intent = store.get('intent', null);
if (!intent || Date.now() - intent.ts > 180000) return;
const m = location.pathname.match(/\/(\d{13})(?:\/|$)/);
if (!m || m[1]!== intent.code) return;
store.set('intent', null);
log('🎯 商品ページで投入します: ' + (intent.title || intent.code) + ' ×' + intent.qty + '個');

// DOMが揃うまで少し待つ
for (let i = 0; i < 40 &&!addButtonOf(document); i++)
await new Promise(r => setTimeout(r, 250));
const sel = qtySelectOf(document);
if (sel &&!sel.disabled) {
sel.value = String(intent.qty);
sel.dispatchEvent(new Event('change', { bubbles: true}));
sel.dispatchEvent(new Event('input', { bubbles: true}));
}
const btn = addButtonOf(document);
if (!btn) { log('⚠ 「カートに入れる」が見つかりません。手動で押してください'); return;}
log('「カートに入れる」を押します');
btn.click();
// カートに入ったか確認
for (let i = 0; i < 12; i++) {
await new Promise(r => setTimeout(r, 700));
if (await cartContains(intent.code, intent.title)) {
log('✅ カート投入成功');
const queue = intent.queue || [];
if (queue.length) {
log('🧺 次の欄（' + queue[0].kw + '）を探します');
state.boughtKws.add(intent.kw);
start();
setTimeout(() => { if (state.boughtKws.size &&!state.buying) goCart('残りの欄が見つからなかったため');}, 15000);
} else goCart('');
return;
}
}
log('⚠ カート投入を確認できませんでした。画面を確認してください（カート画面へ移動します）');
location.assign(CART);
}

// ---------- 予約検知 ----------
function parseScheduleTime(str) {
const m = String(str || '').trim().match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
if (!m) return null;
const h = +m[1], mi = +m[2], sec = +(m[3] || 0);
if (h > 23 || mi > 59 || sec > 59) return null;
const t = new Date(); t.setHours(h, mi, sec, 0);
if (t.getTime() <= Date.now() + 1000) t.setDate(t.getDate() + 1);
return t.getTime();
}
function fmtRemain(ms) {
const s = Math.max(0, Math.ceil(ms / 1000));
const h = Math.floor(s / 3600), mi = Math.floor((s % 3600) / 60), sec = s % 60;
return (h? h + '時間': '') + mi + '分' + String(sec).padStart(2, '0') + '秒';
}
function disarmSchedule() {
if (state.armTimer) clearInterval(state.armTimer);
state.armTimer = null; state.armedTarget = 0; state.buyNotBefore = 0;
store.set('armedTarget', 0);
if (el.scheduleBtn) {
el.scheduleBtn.textContent = '⏰ 予約検知（指定時刻に自動開始）';
el.scheduleBtn.classList.remove('armed');
}
}
function armSchedule(targetOverride) {
save();
if (!keywords().length) { log('⚠ キーワードを1つ以上入力してください'); return;}
const target = targetOverride || parseScheduleTime(state.scheduleTime);
if (!target) { log('⚠ 予約時刻の形式が違います（例: 10:00）'); return;}
disarmSchedule();
state.armedTarget = target; state.buyNotBefore = target;
store.set('armedTarget', target);
log('⏰ 予約検知セット: ' +
new Date(target).toLocaleString('ja-JP', { month: 'numeric', day: 'numeric',
hour: '2-digit', minute: '2-digit', second: '2-digit'}) +
' に自動開始します（あと' + fmtRemain(target - Date.now()) +
'）。それまでは候補確認のみで購入しません。このページを開いたままにしてください');
if (el.scheduleBtn) {
el.scheduleBtn.textContent = '⏰ 予約検知中…（タップで解除）';
el.scheduleBtn.classList.add('armed');
}
if (!state.running) start();
// 事前確認
void (async () => {
await pollOnce('事前確認');
if (!state.armedTarget) return;
const titles = [...state.candidates.values()].filter(Boolean);
if (state.candidates.size)
log('✅ 事前確認OK: 候補' + state.candidates.size + '件' +
(titles.length? '（' + titles.slice(0, 3).join(' / ') + '）': '') +
'。予約時刻に在庫が出れば即投入します');
else
log('⚠ 事前確認: 候補がまだ見つかっていません。キーワードか商品コードを確認してください（探索は続けます）');
})();
state.armTimer = setInterval(() => {
const remain = state.armedTarget - Date.now();
if (remain <= 0) {
const at = state.armedTarget;
disarmSchedule();
log('⏰ 予約時刻になりました（' + new Date(at).toLocaleTimeString('ja-JP') +
'）。在庫がなければそのまま3分間継続して検知します');
beep();
if (!state.running) start(); else void pollOnce('予約時刻');
state.scheduleStopTimer = setTimeout(() => {
if (state.running &&!state.buying &&!state.boughtKws.size) {
stop();
log('⏰ 予約時刻から3分経過。在庫がなかったため予約検知を終了しました（続けたい場合は今すぐ検知を押してください）');
}
}, 180000);
return;
}
if (el.status)
el.status.textContent = '⏰ 予約検知 待機中… あと' + fmtRemain(remain) +
' / 候補' + state.candidates.size + '件';
}, 250);
}

// ---------- 開始 / 停止 ----------
function start() {
save();
if (state.running) return;
if (!keywords().length) { log('⚠ キーワードを1つ以上入力してください'); return;}
state.running = true; state.checks = 0; state.seen.clear();
state.boughtKws.clear();
if (state.batchTimer) { clearTimeout(state.batchTimer); state.batchTimer = null;}
if (el.dot) el.dot.classList.add('on');
if (el.start) { el.start.textContent = '■ 監視ストップ'; el.start.classList.add('stop');}
log('監視開始 ' + kwItems().map(x => x.kw + '×' + x.qty + '個').join(' / ') +
'（' + (state.matchMode === 'any'? 'いずれかを含む': 'すべてを含む') +
'）/ 間隔' + state.interval + 'ms');
void loop();
}
function stop() {
if (state.batchTimer) { clearTimeout(state.batchTimer); state.batchTimer = null;}
if (state.scheduleStopTimer) { clearTimeout(state.scheduleStopTimer); state.scheduleStopTimer = null;}
disarmSchedule();
state.running = false;
if (state.timer) clearTimeout(state.timer);
if (el.dot) el.dot.classList.remove('on');
if (el.start) { el.start.textContent = '▶ 今すぐ検知スタート'; el.start.classList.remove('stop');}
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', buildUI);
else buildUI();
})();
