/**
 * The hand-passport MCP Apps card (spec 5, decisions 2026-12-13 #13–#16 and
 * red-team 10–13; candidate, 未拍板). One self-contained HTML page served as
 * the `ui://` resource that `recommend`, `check_fit`, `get_hand_profile` and
 * `start_scan` point at; the host renders it in a sandboxed iframe.
 *
 * - Everything is inline (CSS, a classic script, the logo SVG); no fetch, no
 *   module script. It carries NO token, user id or user data: the data only
 *   arrives through `ui/notifications/tool-result`.
 * - Handshake (SDK behaviour, spec 2026-01-26): listen → `ui/initialize`
 *   request → on its result `ui/notifications/initialized` → only THEN
 *   `ui/notifications/size-changed` (red-team 11) and a ResizeObserver.
 * - Rendering uses `createElement` / `textContent` only, never `innerHTML`
 *   (red-team 13); an `<img src>` must start with `${origin}/images/`, the
 *   fixed origin the resource's CSP `resourceDomains` lists (red-team 12).
 * - Links go through `ui/open-link`; a custom connector always shows a
 *   confirmation first, and whether a cancel comes back as `isError` is not
 *   known, so the destination URL is ALWAYS shown as small text under each
 *   link button (red-team 10, 2026-12-13); when the host cannot open it (no
 *   capability, cancelled, error) a "copy this" hint is put in front of it.
 * - `start_scan` (Pencil AU-5): the `signIn` line (sign in on the phone with
 *   the same Google account first) is drawn above the steps.
 * - The card is always the dark Palmate card (decisions #13); the host theme
 *   only switches its border and `color-scheme`.
 * - Compact inline layout (hardening 2026-12-13, candidate): Claude caps an
 *   inline app's height and clips the rest, so `recommend` shows the top pick
 *   in full (photo, band, two reason rows) and the others as one-line rows,
 *   about 600 px for the default three. The two rows (top pick, and the
 *   `check_fit` mouse) follow the caveat rule of 2026-12-14 (candidate, 未拍板):
 *   no caveat, or `very_good` whose first caveat is mild → up to two "why"
 *   rows (a watch-out fills a row only when there are fewer); `fair` / `poor`
 *   with two or more caveats → both rows are watch-outs; otherwise one "why"
 *   row and one watch-out row. A watch-out row carries a tag between the key
 *   and the sentence: 「要注意」 (amber, strong) or 「小提醒」 (grey, mild).
 *   `recommend`'s subline is 「適合你的滑鼠型：<hand type>」 (the grip only when
 *   there is no hand type) with the hand-type note as a small line; the
 *   profile shows the kicker above its title and the note below it.
 *   The host's `containerDimensions`
 *   (`maxHeight` or a fixed `height`, from the `ui/initialize` result and
 *   `host-context-changed`) caps the body, which then scrolls instead of being
 *   cut; under 480 px the photo is dropped. The reported size never exceeds it.
 * - Typed sizes (v6; candidate, 未拍板 (2026-12-15)): when `recommend` or
 *   `check_fit` scored sizes the person typed, its `typedNote` (the results
 *   page's manual-entry sentence plus "not a scan, not stored") is drawn as a
 *   small line above the mice, so the card never reads as a scan result.
 * - Scan numbers (v7; candidate, 未拍板 (2026-12-15), option A): the
 *   profile's `measurementsNote` (the scan's 掌寬 is smaller than a ruler
 *   width; written for the person, no parameter names) is drawn as a small
 *   line under the hand rows. Null for typed sizes, so nothing is drawn there.
 *
 * Bump the version in `PASSPORT_CARD_URI` whenever the HTML changes: hosts may
 * cache a UI resource.
 */

export const PASSPORT_CARD_URI = "ui://passport/card-v7.html";
export const PASSPORT_CARD_MIME = "text/html;profile=mcp-app";
/** MCP Apps spec version the card speaks in `ui/initialize`. */
export const CARD_PROTOCOL_VERSION = "2026-01-26";

/** An origin is scheme + host (+ port), no path, no trailing slash. */
const ORIGIN_RE = /^https?:\/\/[a-z0-9.-]+(?::\d{1,5})?$/i;

// Palmate mark (public/images/brand/palmate-mark.svg), inlined.
const LOGO =
  '<svg viewBox="10 10 70 70" fill="none" aria-hidden="true"><path d="M38 48c0 4 4 6 7 4 3-2 3-8-1-11-6-4-16 1-18 11-2 12 10 20 22 20 12 0 22-8 24-22 1-12-4-24-8-28-2-2-5-1-5 2 0 8 4 20 3 30m-4-16c0-12-2-22-6-24-2-2-5-1-6 2-2 8 0 20 0 30m-2-14c-1-8-3-14-7-16-2-2-5-1-6 2-2 8 1 20 3 28m-4-10c-2-6-5-12-8-12-3 0-4 3-3 8 1 8 3 16 5 22" stroke="#7FA8FF" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/><circle cx="45" cy="53.5" r="1.6" fill="#CFE0FF"/></svg>';

const CSS = `:root{color-scheme:dark}[data-theme=light]{color-scheme:light}
html,body{margin:0;padding:0;background:transparent}
body{box-sizing:border-box;font:15px/1.45 var(--font-sans,system-ui),"PingFang TC","Noto Sans TC","Microsoft JhengHei",sans-serif}
.card{position:relative;overflow:hidden;background:#060709;color:#fff;border-radius:18px;border:1px solid #ffffff14;padding:16px 16px 14px}
[data-theme=light] .card{border-color:#0000001f}
.card:before{content:"";position:absolute;left:calc(50% - 220px);top:-130px;width:440px;height:240px;background:radial-gradient(closest-side,rgba(59,123,255,.32),rgba(36,99,235,0));pointer-events:none}
.hd,#app{position:relative}
.hd{display:flex;align-items:center;gap:8px;margin-bottom:10px}
.hd svg{width:24px;height:24px}
.hd b{font-weight:600}
.hd span{margin-left:auto;color:#8A8A8F;font-size:13px}
h2{margin:0 0 4px;font-size:20px;font-weight:700;line-height:1.3}
h3{margin:0;font-size:17px;font-weight:600}
p{margin:4px 0;color:#B5B5BD}
.m{padding:10px 0;border-top:1px solid #ffffff14}
.c{padding:0}.c h3,.c .lk{font-size:15px;font-weight:600}
.c .lk{color:#fff;text-align:left;flex:1}
.ph{background:#0F1116;border-radius:14px;margin-bottom:8px;display:flex;justify-content:center}
.ph img{display:block;max-width:100%;max-height:130px;width:auto;height:auto}
[data-c] .ph{display:none}
.top{display:flex;align-items:center;gap:10px}
.pill{border:1px solid currentColor;border-radius:999px;padding:1px 10px;font-size:13px;font-weight:600;color:#8A8A8F;white-space:nowrap}
.very_good{color:#6FE39C}.good{color:#7FA8FF}.fair{color:#F0C34D}.poor{color:#FF9D90}
.rs{list-style:none;margin:6px 0 0;padding:0}
.rs li{display:flex;gap:12px;padding:3px 0;font-size:14px}
.k{flex:0 0 5.5em;font-weight:600;color:#fff}
.s{color:#A1A1A6}
.tg{color:#F0C34D;white-space:nowrap}.mi{color:#8A8A8F}
ol{margin:8px 0;padding-left:1.3em;color:#B5B5BD}
dl{display:grid;grid-template-columns:auto 1fr;gap:6px 16px;margin:12px 0}
dt{color:#A1A1A6}dd{margin:0;font-weight:600}
.btn{display:block;width:100%;height:52px;margin-top:12px;border:0;border-radius:999px;background:#F5F5F7;color:#060709;font:inherit;font-size:16px;font-weight:600;cursor:pointer}
.lk{display:inline-flex;align-items:center;min-height:44px;padding:0;border:0;background:none;color:#7FA8FF;font:inherit;cursor:pointer}
button:focus-visible{outline:2px solid #7FA8FF;outline-offset:2px}
.url{margin:0;font-size:12px;color:#8A8A8F;word-break:break-all;user-select:all}
.si{color:#fff;font-weight:600}
.sm{font-size:12px;color:#8A8A8F;margin-top:8px}
.skel{min-height:96px}`;

/*
 * The card's script. ES5-style on purpose (classic script, no build step).
 * Every user-facing string in `T` is a zh-TW DRAFT (candidate, 未拍板):
 * Kirby confirms the wording before release. `T.wo` / `T.mi` (2026-12-14) are
 * `zhTW.caveatLabel` of `src/lib/copy/fit-bands.ts`; a test pins that.
 */
const SCRIPT = `(function(){"use strict";
var O=__ORIGIN__,IMG=O+"/images/";
var T={kRec:"滑鼠建議",kChk:"合手檢查",kPro:"手型護照",kScan:"手型掃描",
scanTitle:"用手機掃描你的手",
cancelled:"這次沒有完成。",noData:"沒有可以顯示的內容。",
detail:"看這支的詳細頁",shell:"同款殼：",sameAs:"和這支同殼：",
alt:"更合手的選擇：",excluded:"不評估",hidden:"不標分級",notFound:"找不到這支滑鼠",
didYou:"你是不是要找：",signin:"先登入「我的檔案」",start:"開始掃描",rescan:"重新掃描",
rescanHint:"這次掃描已經有一段時間，建議重新掃描。",
len:"手長",pw:"掌寬",grip:"握法",hand:"慣用手",date:"掃描日期",typed:"（手動輸入）",
copy:"沒辦法直接打開，請複製這個網址：",wo:"要注意",mi:"小提醒"};
var J="2.0",N="ui/notifications/",P=window.parent,seq=0,wait={},ready=false,ctx={},caps={},lw=0,lh=0,mh=0;
var D=document,HE=D.documentElement,app=D.getElementById("app"),kind=D.getElementById("kind");
function post(m){P.postMessage(m,"*")}
function req(method,params){var id=++seq;post({jsonrpc:J,id:id,method:method,params:params});
return new Promise(function(ok,no){wait[id]=[ok,no]})}
function note(method,params){var m={jsonrpc:J,method:N+method};if(params!==undefined)m.params=params;post(m)}
function merge(x){if(o(x))for(var k in x)if(Object.prototype.hasOwnProperty.call(x,k))ctx[k]=x[k]}
function o(v){return !!v&&typeof v==="object"}
function str(v){return typeof v==="string"&&v.length>0}
function arr(v){return Array.isArray(v)?v.filter(str):[]}
function el(t,c,x,parent){var e=D.createElement(t);if(c)e.className=c;
if(x!==null&&x!==undefined)e.textContent=String(x);if(parent)parent.appendChild(e);return e}
function okUrl(u){return str(u)&&/^https?:\\/\\/[^\\s"<>]+$/.test(u)}
function okImg(u){return str(u)&&u.indexOf(IMG)===0&&u.indexOf("..")<0&&/^[\\w:\\/.\\-]+$/.test(u)}
function size(){if(!ready)return;var h=HE,prev=h.style.height;
h.style.height="max-content";var r=h.getBoundingClientRect();h.style.height=prev;
var W=Math.ceil(r.width),H=Math.ceil(r.height);if(mh&&H>mh)H=mh;if(H<1||(W===lw&&H===lh))return;lw=W;lh=H;
note("size-changed",{width:W,height:H})}
function theme(){var t=ctx.theme;if(t!=="light"&&t!=="dark")
t=window.matchMedia&&window.matchMedia("(prefers-color-scheme: light)").matches?"light":"dark";
HE.setAttribute("data-theme",t);var s=ctx.safeAreaInsets,b=D.body.style;
if(o(s))b.padding=[s.top,s.right,s.bottom,s.left].map(function(n){return (+n||0)+"px"}).join(" ");
var d=o(ctx.containerDimensions)?ctx.containerDimensions:{};mh=Math.floor(+d.maxHeight||+d.height||0);if(!(mh>0))mh=0;
b.maxHeight=mh?mh+"px":"";b.overflowY=mh?"auto":"";
if(mh&&mh<480)HE.setAttribute("data-c","1");else HE.removeAttribute("data-c")}
function openLink(url,f){function show(){f.textContent=T.copy+" "+url;size()}
if(!o(caps.openLinks)){show();return}
req("ui/open-link",{url:url}).then(function(r){if(o(r)&&r.isError)show()},show)}
function link(p,label,url,cls,host){if(!okUrl(url))return null;
var b=el("button",cls,label,p);b.setAttribute("type","button");
var f=el("p","url",url,host||p);
b.addEventListener("click",function(){openLink(url,f)});return b}
function nm(v){return str(v)?v:""}
function pill(parent,key,label){
el("span","pill "+(["very_good","good","fair","poor"].indexOf(key)<0?"":key),str(label)?label:T.hidden,parent)}
function rows(ul,keys,texts,lv,n){var k=Array.isArray(keys)?keys:[];
texts.slice(0,n).forEach(function(t,i){var li=el("li",null,null,ul);
el("span","k",str(k[i])?k[i]:"",li);if(lv){var m=lv[i]==="mild";el("b",m?"tg mi":"tg",m?T.mi:T.wo,li)}el("span","s",t,li)})}
function foot(t){if(str(t))el("p","sm",t,app)}
function mouse(parent,m,check){var a=el("article","m",null,parent);
if(okImg(m.image)){var ph=el("div","ph",null,a),im=el("img",null,null,ph);
im.setAttribute("width","555");im.setAttribute("height","480");
im.setAttribute("alt",nm(m.name));im.addEventListener("load",size);im.setAttribute("src",m.image)}
var top=el("div","top",null,a);el("h3",null,nm(m.name),top);
pill(top,m.bandKey,m.band);
if(check&&str(m.meaning))el("p",null,m.meaning,a);var ul=el("ul","rs",null,a);
var w=arr(m.why),wo=arr(m.watchOut),lv=arr(m.watchOutLevels),b=m.bandKey,
r=wo.length&&!(b==="very_good"&&lv[0]!=="strong"),nw=Math.min(w.length,r?(wo.length>1&&(b==="fair"||b==="poor")?0:1):2);
rows(ul,m.whyKeys,w,null,nw);rows(ul,m.watchOutKeys,wo,lv,2-nw);
var ss=arr(m.sameShell);if(check&&ss.length)el("p",null,T.shell+ss.join("、"),a);
link(a,T.detail,m.page,"lk")}
function line(parent,m){var a=el("article","m c",null,parent),top=el("div","top",null,a);
if(!link(top,nm(m.name),m.page,"lk",a))el("h3",null,nm(m.name),top);pill(top,m.bandKey,m.band)}
function rec(sc){kind.textContent=T.kRec;
var ht=str(sc.handType),sub=ht?[sc.handTypeKicker,sc.handType].filter(str).join("："):nm(sc.gripUsed);
if(sub)el("p",null,sub,app);if(ht&&str(sc.handTypeNote))el("p","sm",sc.handTypeNote,app);foot(sc.typedNote);
if(str(sc.scoresHiddenNote))el("p",null,sc.scoresHiddenNote,app);
var items=sc.items.filter(o);if(items.length)mouse(app,items[0],false);
items.slice(1).forEach(function(m){line(app,m)});
foot([sc.reminder,sc.note].filter(str).join(" "))}
function chk(sc){kind.textContent=T.kChk;
if(!sc.found){el("h2",null,T.notFound,app);if(str(sc.message))el("p",null,sc.message,app);
var d=arr(sc.didYouMean);if(d.length)el("p",null,T.didYou+d.join("、"),app);return}
if(sc.status==="excluded"){var a=el("article","m",null,app),t=el("div","top",null,a);
el("h3",null,nm(sc.name),t);pill(t,"",T.excluded);if(str(sc.reason))el("p",null,sc.reason,a);return}foot(sc.typedNote);
if(str(sc.scoresHiddenNote))el("p",null,sc.scoresHiddenNote,app);mouse(app,sc,true);
if(str(sc.sameShellAs))el("p",null,T.sameAs+sc.sameShellAs,app);
var al=arr(sc.alternatives);if(al.length)el("p",null,T.alt+al.join("、"),app);foot(sc.note)}
function pro(sc){kind.textContent=T.kPro;var ht=str(sc.handType);
if(ht&&str(sc.handTypeKicker))el("p",null,sc.handTypeKicker,app);el("h2",null,ht?sc.handType:T.kPro,app);
if(ht&&str(sc.handTypeNote))el("p","sm",sc.handTypeNote,app);
var dl=el("dl",null,null,app),mm=o(sc.measurementsMm)?sc.measurementsMm:{};
function row(k,v){if(!str(v))return;el("dt",null,k,dl);el("dd",null,v,dl)}
function mmText(v){return typeof v==="number"&&isFinite(v)?v+" mm":null}
row(T.len,mmText(mm.handLength));row(T.pw,mmText(mm.palmWidth));
if(o(sc.grip)&&str(sc.grip.used))row(T.grip,sc.grip.used+(str(sc.grip.source)?"（"+sc.grip.source+"）":""));
row(T.hand,sc.hand);if(str(sc.scannedOn))row(T.date,sc.scannedOn+(sc.typedByHand===true?T.typed:""));
foot(sc.measurementsNote);
if(sc.suggestRescan===true)el("p",null,T.rescanHint,app);
link(app,T.rescan,sc.scanUrl,sc.suggestRescan===true?"btn":"lk");foot(sc.note)}
function scan(s,title){kind.textContent=T.kScan;el("h2",null,str(title)?title:T.scanTitle,app);
if(str(s.signIn))el("p","si",s.signIn,app);link(app,T.signin,s.signInUrl,"lk");
var st=arr(s.steps);if(st.length){var ol=el("ol",null,null,app);st.forEach(function(x){el("li",null,x,ol)})}
link(app,T.start,s.url,"btn");foot(s.note)}
function render(r){app.textContent="";var sc=o(r)?r.structuredContent:null;
var c=o(r)&&Array.isArray(r.content)&&o(r.content[0])?r.content[0].text:null;
if(!o(sc)||r.isError===true){kind.textContent=T.kPro;
el("p",null,str(c)?c:o(sc)&&str(sc.error)?sc.error:T.noData,app)}
else if(Array.isArray(sc.items))rec(sc);
else if(typeof sc.found==="boolean")chk(sc);
else if(sc.hasProfile===true)pro(sc);
else if(sc.hasProfile===false)scan(o(sc.scan)?sc.scan:{},sc.message);
else if(str(sc.url)&&Array.isArray(sc.steps))scan(sc,null);
else el("p",null,T.noData,app);size()}
window.addEventListener("message",function(e){if(e.source!==P)return;var m=e.data;
if(!o(m)||m.jsonrpc!==J)return;
if(typeof m.method!=="string"){var w=wait[m.id];if(w){delete wait[m.id];
if(o(m.error))w[1](m.error);else w[0](m.result)}return}
if(m.id!==undefined&&m.id!==null){
post(m.method==="ping"||m.method==="ui/resource-teardown"?{jsonrpc:J,id:m.id,result:{}}:
{jsonrpc:J,id:m.id,error:{code:-32601,message:"Method not found"}});return}
var p=o(m.params)?m.params:{},n=m.method;
if(n===N+"tool-result")render(p);
else if(n===N+"tool-cancelled"){app.textContent="";el("p",null,T.cancelled,app);size()}
else if(n===N+"host-context-changed"){merge(p);theme();size()}});
theme();
req("ui/initialize",{protocolVersion:"${CARD_PROTOCOL_VERSION}",appInfo:{name:"palmate-passport-card",version:"2.0.0"},
appCapabilities:{availableDisplayModes:["inline"]}}).then(function(r){
if(o(r)){merge(r.hostContext);if(o(r.hostCapabilities))caps=r.hostCapabilities}
ready=true;theme();note("initialized");size();
if(typeof ResizeObserver==="function"){var ro=new ResizeObserver(size);
ro.observe(HE);ro.observe(D.body)}},function(){ready=true;size()})})();`;

const cache = new Map<string, string>();

/**
 * The card page for one FIXED origin (SITE_URL or the OAuth issuer, never a
 * request's origin). Throws on anything that is not a bare origin, so nothing
 * but an origin can ever be written into the script.
 */
export function buildCardHtml(origin: string): string {
  if (!ORIGIN_RE.test(origin)) {
    throw new Error("buildCardHtml needs a bare origin");
  }
  const hit = cache.get(origin);
  if (hit) return hit;
  const script = SCRIPT.replace(
    "__ORIGIN__",
    JSON.stringify(origin).replace(/</g, "\\u003c"),
  );
  // zh-TW draft (candidate, 未拍板): the header's right-hand label and the
  // placeholder shown until the tool result arrives.
  const html =
    '<!DOCTYPE html><html lang="zh-Hant-TW"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width,initial-scale=1">' +
    `<title>Palmate 手型護照</title><style>${CSS}</style></head><body>` +
    `<div class="card"><header class="hd">${LOGO}<b>Palmate</b><span id="kind">手型護照</span></header>` +
    '<main id="app"><p class="skel">讀取中…</p></main></div>' +
    `<script>${script}</script></body></html>`;
  cache.set(origin, html);
  return html;
}
