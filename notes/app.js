
(function(){
/* ===== KaTeX 按需加载 =====
   公式只是个别人的个别节点，没必要每次开页都拉 270KB js + 23KB css + 20 个字体文件。
   打开笔记时先看这棵树里有没有 $，有才注入；编辑时临时用到了再补装。 */
var _katexP = null, _katexDead = false;
function katexReady(){ return !!(window.katex && typeof window.katex.renderToString === 'function'); }
function ensureKatex(){
  if(katexReady()) return Promise.resolve(true);
  if(_katexDead) return Promise.resolve(false);
  if(_katexP) return _katexP;
  _katexP = new Promise(function(res){
    var css = document.createElement('link');
    css.rel = 'stylesheet'; css.href = './vendor/katex/katex.min.css?v=20261228c';
    document.head.appendChild(css);
    var s = document.createElement('script');
    s.src = './vendor/katex/katex.min.js?v=20261228c';
    s.onload = function(){ res(true); };
    s.onerror = function(){ _katexDead = true; _katexP = null; res(false); };
    document.head.appendChild(s);
  });
  return _katexP;
}
/* 这棵树里有没有公式（只看 $，便宜且够准） */
function needKatex(data){
  try{ return JSON.stringify(data || {}).indexOf('$') >= 0; }catch(e){ return false; }
}
/* 渲染时撞到没装库：先出原文，装好后重绘一次（失败只重试一次，不循环） */
var _katexRepaint = false;
function maybeLoadKatex(){
  if(katexReady() || _katexDead || _katexRepaint) return;
  _katexRepaint = true;
  ensureKatex().then(function(ok){
    if(ok){ try{ if(mind && mind.refresh) mind.refresh(); }catch(e){} }
  });
}

var LS_LIST='mm_notes_list', LS_PFX='mm_notes:';
var mind=null, curNote=null, notes=[], timer=null, lastHit=null, curFolder=null, curTag=null;

/* ===== 本地库归属（按账号隔离）=====
   匿名态沿用历史库名（mm_notes_list / mm-notes-db / mm-imgs / mm-ink-db），
   登录后库名统一加后缀 @u<id>，两套数据物理隔离、互相看不见。
   applyScope() 只换名字；把匿名数据并入某个账号由 mergeAnonIntoScope() 显式执行。 */
var SCOPE='anon';
var NOTE_DB='mm-notes-db', IMG_DB='mm-imgs';
function scopeSuffix(){ return SCOPE==='anon' ? '' : '@'+SCOPE; }
function scopeOfUser(u){ return (u && u.id) ? ('u'+u.id) : 'anon'; }
function applyScope(){
  SCOPE = scopeOfUser(AUTH);
  var s = scopeSuffix();
  LS_LIST = 'mm_notes_list' + s;
  LS_PFX  = 'mm_notes:' + s;
  NOTE_DB = 'mm-notes-db' + s;
  IMG_DB  = 'mm-imgs' + s;
  INK_DB  = 'mm-ink-db' + s;
  /* 连接按库名缓存，换库必须丢掉旧连接，否则会继续读写上一个账号的库 */
  try{ if(_idbDB) _idbDB.close(); }catch(e){}
  try{ if(_imgDB) _imgDB.close(); }catch(e){}
  try{ if(_inkDB) _inkDB.close(); }catch(e){}
  try{ if(_baseDB) _baseDB.close(); }catch(e){}
  _idbDB = null; _imgDB = null; _inkDB = null; _baseDB = null;
  try{ localStorage.setItem('mm_scope', SCOPE); }catch(e){}
  scheduleAnonImgMerge();
}
function scopeMatchesAuth(){ return !!AUTH && SCOPE === ('u'+AUTH.id); }
function lsLastSync(){ return 'mm_notes_last_sync' + scopeSuffix(); }
/* 每篇云端的 rev（做乐观锁 baseRev）与云端篇数（做清理闸门），都按账号隔离 */
function lsRevs(){ return 'mm_revs' + scopeSuffix(); }
function lsCloudCount(){ return 'mm_cloud_count' + scopeSuffix(); }
function readRevs(){ try{ return JSON.parse(localStorage.getItem(lsRevs())||'{}')||{}; }catch(e){ return {}; } }
function writeRev(id, rev){ try{ var m=readRevs(); if(rev===null||rev===undefined||isNaN(Number(rev))) delete m[id]; else m[id]=Number(rev); localStorage.setItem(lsRevs(), JSON.stringify(m)); }catch(e){} }
function saveRevsMap(map){ try{ var m=readRevs(); for(var k in map){ if(map.hasOwnProperty(k)) m[k]=Number(map[k]); } localStorage.setItem(lsRevs(), JSON.stringify(m)); }catch(e){} }
function lsImgMig(){ return 'mm_img_mig_v1' + scopeSuffix(); }
function lsMigKey(){ return lsImgMig(); }

function $(id){ return document.getElementById(id); }
/* 外观：只保留 light / dark 两态，存在 localStorage['mm_theme']；没选过时按系统先定一次。
   以前只跟系统走：PC 系统是深色 → 画布黑底，平板是浅色 → 白底，同一篇笔记两端看着完全不一样。 */
var LS_THEME='mm_theme';
function themeMode(){
  var m='';
  try{ m=localStorage.getItem(LS_THEME)||''; }catch(e){}
  if(m === 'light' || m === 'dark') return m;
  /* 没有明确选择时按系统定一次，但对外只呈现「浅色/深色」两态，不再有「跟随系统」这一档 */
  try{ return window.matchMedia('(prefers-color-scheme:dark)').matches ? 'dark' : 'light'; }catch(e){ return 'light'; }
}
function isDark(){
  var m=themeMode();
  if(m!=='auto') return m==='dark';
  return window.matchMedia('(prefers-color-scheme:dark)').matches;
}
function applyThemeClass(){
  var d=isDark();
  var de=document.documentElement;
  if(d) de.classList.add('dark'); else de.classList.remove('dark');
  de.setAttribute('data-theme', d?'dark':'light');
  try{ syncThemeBtn(); }catch(e){}
}
applyThemeClass();
/* 系统主题变了（且处于跟随系统）时，实时跟上 */
try{
  var _mq=window.matchMedia('(prefers-color-scheme:dark)');
  var _mqHandler=function(){
    var m=''; try{ m=localStorage.getItem(LS_THEME)||''; }catch(e){}
    if(m!=='light' && m!=='dark'){ applyThemeClass(); refreshMindTheme(); }   /* 只对没手动选过的用户生效 */
  };
  if(_mq.addEventListener) _mq.addEventListener('change',_mqHandler);
  else if(_mq.addListener) _mq.addListener(_mqHandler);
}catch(e){}
function refreshMindTheme(){
  if(!mind || !mind.changeTheme) return;
  try{ mind.changeTheme(isDark()? MindElixir.DARK_THEME : MindElixir.THEME, true); }catch(e){}
}
function setThemeMode(m){
  m = (m === 'dark') ? 'dark' : 'light';
  try{ localStorage.setItem(LS_THEME, m); }catch(e){}
  applyThemeClass();
  refreshMindTheme();
  syncThemeBtn();
  setStatus('已切换为'+(m === 'dark' ? '深色' : '浅色')+'外观', false);
  /* 提示已在上一步给出 */
}

function syncThemeBtn(){
  var b = $('btnTheme'); if(!b) return;
  var d = isDark();
  b.textContent = d ? '☾' : '☀';
  b.title = d ? '当前：深色 · 点击切到浅色' : '当前：浅色 · 点击切到深色';
}
/* 提示条：所有提示都自动消失，不再有"永远挂在那儿"的句子。
   普通提示 4 秒，标了 keep 的（较长/较重要）6 秒；点一下也能立刻关掉。 */
var statusTimer = 0;
function setStatus(t,keep){
  var el = $('status');
  if(!el) return;
  el.textContent = (t == null ? '' : String(t));
  clearTimeout(statusTimer);
  if(!el.textContent) return;
  statusTimer = setTimeout(function(){ el.textContent = ''; }, keep ? 6000 : 4000);
}
function initStatusDismiss(){
  var el = $('status');
  if(!el || el._dismissBound) return;
  el._dismissBound = true;
  el.title = '点击关闭提示';
  el.addEventListener('click', function(){ clearTimeout(statusTimer); el.textContent = ''; });
}

function loadScript(src){
  return new Promise(function(res,rej){
    var s=document.createElement('script');
    s.src=src; s.onload=function(){ if(s.parentNode) s.parentNode.removeChild(s); res(); };
    s.onerror=function(){ rej(new Error('无法加载 '+src)); };
    document.head.appendChild(s);
  });
}

/* ===== Markdown → nodeData ===== */
/* 行内链接：target=笔记名（空表示「本篇」），kw=节点关键词（跳到该节点） */
function noteLinkHtml(target, label, kw){
  var t = String(target==null?'':target).replace(/"/g,'&quot;');
  var k = String(kw==null?'':kw).replace(/"/g,'&quot;');
  var l = String(label==null?'':label).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
  return '<a data-note="'+t+'"'+(k?' data-kw="'+k+'"':'')+' title="'+(k?'跳转到节点：'+k:t)+'" style="color:#f59e0b;text-decoration:underline;cursor:pointer;font-weight:600">'+l+'</a>';
}

/* 从 data URL 读取图片原始尺寸（PNG/GIF/JPEG），用于渲染时写死宽高，
   避免图片尺寸未就绪导致 MindElixir 布局错位（收起再展开才正常的老问题） */
function imgSizeFromDataUrl(url){
  try{
    if(!/^data:image\//i.test(url)) return null;
    var comma = url.indexOf(',');
    if(comma < 0 || !/;base64/i.test(url.slice(0, comma))) return null;
    var bin = atob(url.slice(comma+1, comma+1+16000));
    /* PNG：89 50 4E 47，IHDR 起始 16，宽高各 4 字节大端 */
    if(bin.charCodeAt(0)===0x89 && bin.charCodeAt(1)===0x50){
      var p = 16, w = 0, h = 0, k;
      for(k=0;k<4;k++){ w = (w<<8) | (bin.charCodeAt(p+k)&0xff); }
      for(k=0;k<4;k++){ h = (h<<8) | (bin.charCodeAt(p+4+k)&0xff); }
      if(w>0 && h>0) return { w:w, h:h };
    }
    /* GIF */
    if(bin.slice(0,4)==='GIF8'){
      var gw = (bin.charCodeAt(6)&0xff) | ((bin.charCodeAt(7)&0xff)<<8);
      var gh = (bin.charCodeAt(8)&0xff) | ((bin.charCodeAt(9)&0xff)<<8);
      if(gw>0 && gh>0) return { w:gw, h:gh };
    }
    /* JPEG：SOFn 段里的高/宽 */
    if(bin.charCodeAt(0)===0xFF && bin.charCodeAt(1)===0xD8){
      var i = 2;
      while(i > 0 && i < bin.length - 9){
        if(bin.charCodeAt(i) !== 0xFF){ i++; continue; }
        var mk = bin.charCodeAt(i+1);
        if(mk >= 0xC0 && mk <= 0xCF && mk !== 0xC4 && mk !== 0xC8 && mk !== 0xCC){
          var jh = (bin.charCodeAt(i+5)<<8) | bin.charCodeAt(i+6);
          var jw = (bin.charCodeAt(i+7)<<8) | bin.charCodeAt(i+8);
          if(jw>0 && jh>0) return { w:jw, h:jh };
        }
        var seg = (bin.charCodeAt(i+2)<<8) | bin.charCodeAt(i+3);
        i += 2 + seg;
      }
    }
    /* WebP：RIFF....WEBP，VP8 有损 / VP8X 容器读取画布宽高 */
    if(bin.slice(0,4)==='RIFF' && bin.slice(8,12)==='WEBP'){
      var fmt = bin.slice(12,16), ww = 0, hh = 0;
      if(fmt==='VP8X'){
        ww = 1 + ((bin.charCodeAt(24)&0xff) | ((bin.charCodeAt(25)&0xff)<<8) | ((bin.charCodeAt(26)&0xff)<<16));
        hh = 1 + ((bin.charCodeAt(27)&0xff) | ((bin.charCodeAt(28)&0xff)<<8) | ((bin.charCodeAt(29)&0xff)<<16));
      } else if(fmt==='VP8 '){
        ww = (bin.charCodeAt(26) | (bin.charCodeAt(27)<<8)) & 0x3fff;
        hh = (bin.charCodeAt(28) | (bin.charCodeAt(29)<<8)) & 0x3fff;
      }
      if(ww>0 && hh>0) return { w:ww, h:hh };
    }
  }catch(e){}
  return null;
}

/* ===== B 站链接 → 视频卡片 =====
   节点正文里的 B 站视频链接（裸 URL 或 [标题](URL)）不再显示成一大串蓝色下划线，
   而是渲染成一枚卡片：▶ + 标题 + BV 号。
   标题规则：写了 Markdown 链接文字的用你自己的标题（想改标题就改节点文字），
   没写标题的用「视频 BVxxxx」兜底。
   点开还是走 openWebview → player.bilibili.com，在右侧抽屉里播，和以前一致。 */
function biliVideoInfo(url){
  var s = String(url || '');
  var m = s.match(/(BV[0-9A-Za-z]{10})/);
  var page = (s.match(/[?&](?:page|p)=(\d+)/i) || [])[1] || '';
  if(m) return { id: 'BV' + m[1].slice(2), page: page };
  var a = s.match(/(?:^|[?&/])av(\d{3,})/i);
  if(a) return { id: 'av' + a[1], page: page };
  return null;
}
function biliChipHtml(url, label){
  var info = biliVideoInfo(url);
  if(!info) return '';
  var u = toBiliPlayer(url) || url;
  var esc = function(v){ return String(v == null ? '' : v).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;'); };
  var t = String(label == null ? '' : label).trim();
  if(!t || /^https?:\/\//i.test(t) || t === info.id) t = '视频 ' + info.id;
  var pg = (info.page && info.page !== '1') ? (' · P' + info.page) : '';
  return '<a class="mm-bili" href="' + esc(u) + '" target="_blank" rel="noopener"'
    + ' title="点一下在右侧抽屉里播放 ' + esc(info.id + pg) + '">'
    + '<span class="mm-bili-ic">▶</span><span class="mm-bili-t">' + esc(t) + '</span>'
    + '<span class="mm-bili-id">' + esc(info.id + pg) + '</span></a>';
}
function inlineHtml(text){
  text = String(text==null?'':text);
  var ph = [];
  function put(html){ ph.push(html); return '\u0000'+(ph.length-1)+'\u0000'; }
  var escL = function(s){ return String(s==null?'':s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;'); };
  /* Markdown 表格块（≥2 行连续的 | 行）：整块抽成真表格，再走行内语法。
     必须在图片/链接之前，否则 | 与换行会被压平成一行文字 */
  if(text.indexOf('\n') >= 0 && text.indexOf('|') >= 0){
    var ls0 = text.split('\n'), out0 = [], buf0 = [];
    var flush0 = function(){
      if(buf0.length >= 2) out0.push(put(mdTableHtml(buf0)));
      else if(buf0.length === 1) out0.push(buf0[0]);
      buf0 = [];
    };
    for(var z0=0; z0<ls0.length; z0++){
      var L0 = ls0[z0];
      if(/^\s*\|/.test(L0) && L0.indexOf('|', L0.indexOf('|')+1) >= 0) buf0.push(L0);
      else { flush0(); out0.push(L0); }
    }
    flush0();
    text = out0.join('\n');
  }
  /* Markdown 图片 ![alt](url) 或 ![alt](url =300x200)（必须在链接之前）
     url 支持 mmimg://<id>（图片库引用）：渲染时转 objectURL，拿不到先占位 */
  text = text.replace(/!\[([^\]]*)\]\(([^)\s]+)(?:\s*=(\d+)x(\d+))?\)/g, function(_, alt, u, w, h){
    var isStore = u.indexOf(IMG_PREFIX) === 0;
    var url = isStore ? mmImgSrc(String(u).slice(IMG_PREFIX.length)).replace(/"/g,'&quot;')
                      : u.replace(/"/g,'&quot;');
    var a = escL(alt).replace(/"/g,'&quot;');
    var st = 'max-width:100%;border-radius:6px;display:block;margin:2px 0;';
    if(isStore && !(w && h)){
      /* 图片库里取不到原始像素，未写尺寸时按上限约束，避免占位图撑成一行 */
      st += 'max-width:340px;max-height:170px;object-fit:contain;';
    } else if(w && h){
      /* 显式声明的尺寸同样按 340×170 上限等比收缩，避免早期写了原始像素的大图撑爆节点 */
      var ew = Number(w), eh = Number(h);
      var esc = Math.min(1, 340/ew, 170/eh);
      var edw = Math.max(40, Math.round(ew*esc)), edh = Math.max(24, Math.round(eh*esc));
      st += 'width:'+edw+'px;height:'+edh+'px;object-fit:contain;';
    } else {
      var sz = imgSizeFromDataUrl(u);
      if(sz){
        /* 按原图比例缩到 340x170 以内，并写死宽高：布局阶段就有确定尺寸，展开不再错位 */
        var sc = Math.min(1, 340/sz.w, 170/sz.h);
        var dw = Math.max(40, Math.round(sz.w*sc)), dh = Math.max(24, Math.round(sz.h*sc));
        st += 'width:'+dw+'px;height:'+dh+'px;object-fit:contain;';
      } else {
        /* 尺寸解析不出时也限死宽高上限，避免未压缩原图按原始像素撑爆节点 */
        st += 'max-width:340px;max-height:170px;object-fit:contain;';
      }
    }
    return put('<img '+(isStore ? 'data-mmimg="'+escL(String(u).slice(IMG_PREFIX.length))+'" ' : '')
      + 'src="'+url+'" alt="'+a+'" style="'+st+'" decoding="async">');
  });
  /* 笔记/节点跳转 [[目标笔记名]]、[[目标笔记名#关键词]]、[[#关键词]]（本篇内跳转） */
  text = text.replace(/\[\[([^\]]+)\]\]/g, function(_, nm){
    nm = String(nm||'').trim();
    var hp = nm.indexOf('#');
    if(hp >= 0){
      var nName = nm.slice(0, hp).trim();
      var kw = nm.slice(hp+1).trim();
      if(!kw) return put(noteLinkHtml(nName, nName || '本节点'));
      if(!nName) return put(noteLinkHtml('', '↪ '+kw, kw));   /* 本篇内跳 */
      return put(noteLinkHtml(nName, nName+' · '+kw, kw));      /* 跨笔记跳 */
    }
    return put(noteLinkHtml(nm, nm));
  });
  /* Markdown 链接 [text](url)：note: 前缀 → 笔记跳转 */
  text = text.replace(/\[([^\]]+)\]\(([^)]+)\)/g, function(_, t, u){
    var uu = String(u).trim();
    if(/^note:/.test(uu)){
      var rest = uu.slice(5).trim(), hp2 = rest.indexOf('#');
      if(hp2 >= 0){
        var nn = rest.slice(0, hp2).trim(), kk = rest.slice(hp2+1).trim();
        if(kk) return put(noteLinkHtml(nn, t, kk));
        return put(noteLinkHtml(nn, t));
      }
      return put(noteLinkHtml(rest, t));
    }
    /* B 站视频链接 → 卡片（标题就是方括号里的文字，可自定义） */
    if(biliVideoInfo(uu)) return put(biliChipHtml(uu, t));
    return put('<a href="'+u.replace(/"/g,'&quot;')+'" target="_blank" rel="noopener" style="color:#667eea;text-decoration:underline">'+escL(t)+'</a>');
  });
  /* 裸 URL（B 站视频也在这里转成卡片） */
  text = text.replace(/(https?:\/\/[^\s<>"\'\)\]]+)/g, function(_, u){
    if(biliVideoInfo(u)) return put(biliChipHtml(u, ''));
    return put('<a href="'+u.replace(/"/g,'&quot;')+'" target="_blank" rel="noopener" style="color:#667eea;text-decoration:underline">'+escL(u)+'</a>');
  });
  /* LaTeX */
  text = text.replace(/\$\$([\s\S]+?)\$\$|\$([^$\n]+?)\$/g, function(_, disp, inl){
    var tex = disp!==undefined ? disp : inl;
    var isDisp = disp!==undefined;
    try{
      if(window.katex) return put(katex.renderToString(tex,{throwOnError:false,displayMode:isDisp}));
      maybeLoadKatex();
      return put(escL('$'+tex+'$'));
    }
    catch(e){ return put(escL('$'+tex+'$')); }
  });
  /* 内联格式：删除线 ~~文字~~ / 粗体 **文字** / 斜体 *文字*（先占位，再 HTML 转义） */
  text = text.replace(/~~([\s\S]+?)~~/g, function(_, s){
    return put('<del style="text-decoration:line-through;opacity:.6">'+escL(s)+'</del>');
  });
  text = text.replace(/\*\*([\s\S]+?)\*\*/g, function(_, s){
    return put('<b style="font-weight:700">'+escL(s)+'</b>');
  });
  text = text.replace(/\*([^*\n]+?)\*/g, function(_, s){
    return put('<i style="font-style:italic">'+escL(s)+'</i>');
  });
  text = escL(text);
  text = text.replace(/\u0000(\d+)\u0000/g, function(_, i){ return ph[+i]||''; });
  return text;
}

/* 拆一行表格：`| a | b |` → ['a','b'] */
function parseTableRow(row){
  var cells = row.split('|');
  var out = [];
  for(var i=0;i<cells.length;i++){
    var c = cells[i].trim();
    if(i===0 && c==='') continue;
    if(i===cells.length-1 && c==='') continue;
    out.push(c);
  }
  return out;
}
/* 表格单元格：走一遍行内语法（粗体/公式/标签），拿到的已是成品 HTML */
function mdCellHtml(s){
  var v = String(s==null?'':s).trim();
  if(!v) return '';
  return inlineHtml(v) || v.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
}
/* Markdown 表格块 → 节点内可读的真表格（不压缩、不糊，可直接选中复制） */
function mdTableHtml(lines){
  if(!lines || !lines.length) return '';
  var header = parseTableRow(lines[0]);
  var start = 1;
  if(lines.length > 1){
    var sep = lines[1].replace(/^\s*\|/, '').replace(/\|\s*$/, '');
    if(sep.indexOf('-') >= 0 && /^[\s:|\-]+$/.test(sep)) start = 2;
  }
  if(!header.length) return lines.join('\n');
  var cols = header.length, rows = [], i, r;
  for(i=start;i<lines.length;i++){
    r = parseTableRow(lines[i]);
    if(r.length > cols) cols = r.length;
    rows.push(r);
  }
  while(header.length < cols) header.push('');
  var h = '<div class="md-tb-wrap">'
    + '<div class="md-tb-bar"><span>表格 · '+cols+' 列 × '+rows.length+' 行</span>'
    + '<span class="md-tb-zoom">放大编辑</span></div>'
    + '<table class="md-tb"><thead><tr>';
  for(i=0;i<cols;i++) h += '<th>'+mdCellHtml(header[i])+'</th>';
  h += '</tr></thead><tbody>';
  for(var k=0;k<rows.length;k++){
    h += '<tr>';
    for(i=0;i<cols;i++) h += '<td>'+mdCellHtml(rows[k][i])+'</td>';
    h += '</tr>';
  }
  h += '</tbody></table></div>';
  return h;
}
/* 判断一段粘贴文本是不是 Markdown 表格（≥2 行以 | 开头） */
function isMdTableText(t){
  if(!t) return false;
  var ls = String(t).replace(/\r/g,'').split('\n');
  var n = 0;
  for(var i=0;i<ls.length;i++){
    if(/^\s*\|/.test(ls[i]) && ls[i].indexOf('|', ls[i].indexOf('|')+1) >= 0) n++;
  }
  return n >= 2;
}
function mdToNodeData(md){
  var counter = 0;
  function gid(){ counter++; return 'n'+counter; }
  function esc(s){ return String(s==null?'':s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;'); }

  function mkNode(text){
    text = String(text==null?'':text).trim();
    var n = { id: gid(), topic: text, expanded: true, children: [] };
    var h = inlineHtml(text);
    var plain = esc(text);
    if(h && h !== plain) n.dangerouslySetInnerHTML = h;
    return n;
  }
  function pushNode(parent, text){ var n=mkNode(text); parent.children.push(n); return n; }
  /* 表格内容挂到 parent 下：每行一个节点，其余列按表头生成「列名：值」孙节点 */
  function fillTable(parent, it){
    it.rows.forEach(function(row){
      var rowNode = pushNode(parent, row[0] || '行');
      for(var c=1;c<it.header.length;c++){
        var lab = it.header[c] || '';
        var val = row[c] !== undefined ? row[c] : '';
        pushNode(rowNode, (lab ? lab+'：' : '') + val);
      }
    });
  }

  var lines = String(md||'').split(/\r?\n/);
  var items = [];
  var curTitle = '';
  for(var i=0;i<lines.length;i++){
    var line = lines[i];
    if(!line || !line.trim()) continue;
    if(/^\s*<!--/.test(line)) continue;
    if(/^\s*---+\s*$/.test(line)) continue;   /* 分隔线 */
    var s = line.replace(/\t/g, '  ');

    /* 连续的 | 行 → 表格块 */
    if(/^\s*\|/.test(s)){
      var block = [];
      while(i<lines.length){
        var sl = String(lines[i]||'').replace(/\t/g,'  ').trim();
        if(!/^\|/.test(sl)) break;
        block.push(sl); i++;
      }
      i--;
      if(block.length >= 2){
        var header = parseTableRow(block[0]);
        var start = 1;
        if(/^\|?[\s\-:|]+\|?$/.test(block[1])) start = 2;   /* 跳过分隔线 |---|---| */
        var rows = [];
        for(var r=start;r<block.length;r++) rows.push(parseTableRow(block[r]));
        if(rows.length) items.push({ kind:'table', title:curTitle||'对比表', md:block.join('\n'), header:header, rows:rows, indent:0, underHeading:!!curTitle });
      }
      continue;
    }

    var mh = s.match(/^(\s*)(#+)\s+(.+?)\s*$/);
    if(mh){ items.push({ indent: mh[1].length, text: mh[3], kind:'h', lvl: mh[2].length }); curTitle = mh[3]; continue; }
    var ml = s.match(/^(\s*)(?:[-*+]|\d+[.)])\s+(.+?)\s*$/);
    if(ml){ items.push({ indent: ml[1].length, text: ml[2], kind:'l' }); continue; }
    /* 普通段落也收为节点，避免 AI 正文被整段丢掉；引用块去掉行首 > **/
    items.push({ indent: 0, text: s.replace(/^\s*>+\s*/,'').trim(), kind:'p' });
  }
  if(!items.length) return { nodeData: mkNode('空笔记'), firstH1: '' };

  /* depth 计算：标题按 # 层级归一；列表/段落/表格挂在最近标题下 */
  var lvls = [], listInds = [];
  items.forEach(function(it){ if(it.kind==='h' && lvls.indexOf(it.lvl)<0) lvls.push(it.lvl); });
  lvls.sort(function(a,b){return a-b;});
  items.forEach(function(it){ if(it.kind!=='h' && listInds.indexOf(it.indent)<0) listInds.push(it.indent); });
  listInds.sort(function(a,b){return a-b;});
  var curH = -1, firstTitle = '';
  items.forEach(function(it){
    if(it.kind==='h'){ it.depth = lvls.indexOf(it.lvl); curH = it.depth; if(!firstTitle) firstTitle = it.text; }
    else if(it.kind==='table'){ it.depth = curH<0 ? 0 : curH+1; }
    else { it.depth = (curH<0?0:curH)+1+listInds.indexOf(it.indent); }
  });

  /* 建树：第一个节点作根 */
  var first = items[0];
  var root;
  if(first.kind==='table'){
    root = mkNode(first.title || '对比表');
    fillTable(root, first);
  } else {
    root = mkNode(first.text);
  }
  var stack = [{ depth: first.depth, node: root }];
  for(var k=1;k<items.length;k++){
    var it = items[k];
    while(stack.length>1 && stack[stack.length-1].depth >= it.depth) stack.pop();
    var parent = stack[stack.length-1].node;
    var node;
    if(it.kind==='table'){
      /* 表格整块当一个节点（topic 存 Markdown 原文，渲染成真表格）。
         以前拆成「行节点 + 列名：值孙节点」，对比表被拆散后看不出横向对照 */
      node = pushNode(parent, it.md);
    } else {
      node = pushNode(parent, it.text);
    }
    if(node !== parent) stack.push({ depth: it.depth, node: node });
  }
  return { nodeData: root, firstH1: firstTitle || first.text || '' };
}

/* ===== IndexedDB 笔记存储 =====
   localStorage 约 5MB 装不下大图（base64），笔记数据迁到 IndexedDB（配额 GB 级），
   索引列表仍在 localStorage；不支持 IndexedDB 时自动回退 localStorage（容量受限）。 */
var _idbDB = null, _idbWait = [];
function _idbOpen(cb){
  if(_idbDB || !window.indexedDB){ cb&&cb(); return; }
  var req = indexedDB.open(NOTE_DB, 1);
  req.onupgradeneeded = function(e){
    var db = e.target.result;
    if(!db.objectStoreNames.contains('notes')) db.createObjectStore('notes', { keyPath:'id' });
  };
  req.onsuccess = function(e){
    _idbDB = e.target.result;
    var q = _idbWait; _idbWait = [];
    for(var i=0;i<q.length;i++) q[i]();
    cb&&cb();
  };
  req.onerror = function(){ console.error('IndexedDB 打开失败，回退 localStorage'); cb&&cb(); };
}
function _idbOk(){ return !!_idbDB; }
function noteStoreGet(id, cb){
  _idbOpen(function(){
    if(_idbOk()){
      try{
        var rq = _idbDB.transaction('notes','readonly').objectStore('notes').get(id);
        rq.onsuccess = function(){ cb&&cb(rq.result ? rq.result.data : null); };
        rq.onerror = function(){ cb&&cb(null); };
      }catch(e){ cb&&cb(null); }
    } else {
      var d = null;
      try{ d = JSON.parse(localStorage.getItem(LS_PFX+id)||'null'); }catch(e){ d = null; }
      cb&&cb(d);
    }
  });
}
function noteStoreGetAll(cb){
  _idbOpen(function(){
    if(_idbOk()){
      try{
        var rq = _idbDB.transaction('notes','readonly').objectStore('notes').getAll();
        rq.onsuccess = function(){
          var map = {};
          (rq.result||[]).forEach(function(r){ map[r.id] = r.data; });
          cb&&cb(map);
        };
        rq.onerror = function(){ cb&&cb({}); };
      }catch(e){ cb&&cb({}); }
    } else {
      var map = {}, arr = loadNotes();
      for(var i=0;i<arr.length;i++){
        try{ map[arr[i].id] = JSON.parse(localStorage.getItem(LS_PFX+arr[i].id)||'null'); }catch(e){ map[arr[i].id] = null; }
      }
      cb&&cb(map);
    }
  });
}
function noteStorePut(id, obj, cb){
  if(!obj) return cb&&cb();
  try{ sanitizeTree(obj.nodeData); }catch(e){}
  _idbOpen(function(){
    if(_idbOk()){
      try{
        var tx = _idbDB.transaction('notes','readwrite');
        tx.objectStore('notes').put({ id:id, data:obj });
        tx.oncomplete = function(){
          try{ localStorage.removeItem(LS_PFX+id); }catch(e){}
          cb&&cb();
        };
        tx.onerror = function(){ cb&&cb(); };
      }catch(e){ cb&&cb(); }
    } else {
      try{ localStorage.setItem(LS_PFX+id, JSON.stringify(obj)); }catch(e){ setStatus('保存失败：本地存储容量不足', true); }
      cb&&cb();
    }
  });
}
function noteStoreDel(id){
  _idbOpen(function(){
    if(_idbOk()){
      try{ _idbDB.transaction('notes','readwrite').objectStore('notes').delete(id); }catch(e){}
    } else {
      try{ localStorage.removeItem(LS_PFX+id); }catch(e){}
    }
  });
}
/* ===== 图片库（图片与导图数据分离）=====
   节点 topic 里只存 ![alt](mmimg://id =WxH) 引用，图片字节放 IndexedDB 的 imgs store。
   这样每次保存/撤销深拷贝的树只有 KB 级，不会因为几张截图把内存吃爆。 */
var IMG_PREFIX = 'mmimg://';
function newImgId(){ return 'i'+Date.now().toString(36)+Math.random().toString(36).slice(2,8); }
/* 图片库单独一个 DB：不动笔记库的版本号，避免同源其它标签页占着连接把版本升级 block 住
   打开请求排队串行：一屏几十张图同时各开一次连接会让后续请求全挂住（实测） */
var _imgDB = null, _imgOpening = false, _imgWait = [];
function _imgOpen(cb){
  if(!window.indexedDB){ cb&&cb(); return; }
  if(_imgDB){ cb&&cb(); return; }
  _imgWait.push(cb||function(){});
  if(_imgOpening) return;
  _imgOpening = true;
  function flush(){
    _imgOpening = false;
    var q = _imgWait; _imgWait = [];
    for(var i=0;i<q.length;i++){ try{ q[i](); }catch(e){} }
  }
  var req = indexedDB.open(IMG_DB, 1);
  req.onupgradeneeded = function(e){
    var db = e.target.result;
    if(!db.objectStoreNames.contains('imgs')) db.createObjectStore('imgs', { keyPath:'id' });
  };
  req.onsuccess = function(e){ _imgDB = e.target.result; flush(); };
  req.onerror = function(){ console.warn('图片库打开失败，截图将退回 base64'); flush(); };
}
function _imgOk(){ return !!_imgDB; }
function imgStorePut(id, blob, cb){
  _imgOpen(function(){
    if(!_imgOk()){ cb&&cb(false); return; }
    try{
      var tx = _imgDB.transaction('imgs','readwrite');
      tx.objectStore('imgs').put({ id:id, blob:blob, t:Date.now() });
      tx.oncomplete = function(){ cb&&cb(true); };
      tx.onerror = function(){ cb&&cb(false); };
    }catch(e){ cb&&cb(false); }
  });
}
function imgStoreGet(id, cb){
  _imgOpen(function(){
    if(!_imgOk()){ cb&&cb(null); return; }
    try{
      var rq = _imgDB.transaction('imgs','readonly').objectStore('imgs').get(id);
      rq.onsuccess = function(){ cb&&cb(rq.result ? rq.result.blob : null); };
      rq.onerror = function(){ cb&&cb(null); };
    }catch(e){ cb&&cb(null); }
  });
}
function imgStoreGetAll(cb){
  _imgOpen(function(){
    if(!_imgOk()){ cb&&cb({}); return; }
    try{
      var rq = _imgDB.transaction('imgs','readonly').objectStore('imgs').getAll();
      rq.onsuccess = function(){
        var map = {};
        (rq.result||[]).forEach(function(r){ map[r.id] = r.blob; });
        cb&&cb(map);
      };
      rq.onerror = function(){ cb&&cb({}); };
    }catch(e){ cb&&cb({}); }
  });
}
/* Blob → base64 */
function blobToBase64(blob, cb){
  var fr = new FileReader();
  fr.onload = function(){ cb&&cb(fr.result); };
  fr.onerror = function(){ cb&&cb(null); };
  fr.readAsDataURL(blob);
}
/* base64(data URL) → Blob */
function base64ToBlob(dataUrl){
  try{
    var m = /^data:([^;,]+)(;base64)?,([\s\S]*)$/.exec(String(dataUrl||''));
    if(!m) return null;
    var mime = m[1] || 'image/png';
    var bin = m[3];
    if(!m[2]){
      bin = decodeURIComponent(bin);
      var bytes = new Uint8Array(bin.length);
      for(var i=0;i<bin.length;i++) bytes[i] = bin.charCodeAt(i) & 0xff;
      return new Blob([bytes], { type:mime });
    }
    var bstr = atob(bin);
    var arr = new Uint8Array(bstr.length);
    for(var j=0;j<bstr.length;j++) arr[j] = bstr.charCodeAt(j);
    return new Blob([arr], { type:mime });
  }catch(e){ return null; }
}
/* data URL → Blob（迁移历史截图用，无需网络） */
function dataUrlToBlob(u){
  try{
    var m = /^data:([^;,]*)(;base64)?,[\s\S]*$/.exec(String(u||''));
    if(!m) return null;
    var mime = m[1] || 'image/png';
    var body = String(u).slice(String(u).indexOf(',')+1);
    if(m[2]){
      var bin = atob(body), n = bin.length, arr = new Uint8Array(n);
      for(var i=0;i<n;i++) arr[i] = bin.charCodeAt(i);
      return new Blob([arr], {type:mime});
    }
    return new Blob([decodeURIComponent(body)], {type:mime});
  }catch(e){ return null; }
}
/* mmimg 引用 → 可显示的 src：命中缓存直接给 objectURL，否则占位并异步加载后回填 */
var PLACEHOLDER_IMG = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
/* 图片只在本机 / 云端没拉到时，给一块能认出来的小横条（以前是纯白占位，看着像节点坏了） */
var MISS_IMG = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" width="220" height="56"><rect width="220" height="56" rx="8" fill="#f1f5f9" stroke="#e2e8f0"/>' +
  '<text x="110" y="25" font-size="12" fill="#94a3b8" text-anchor="middle" font-family="-apple-system,sans-serif">图片未在本机</text>' +
  '<text x="110" y="41" font-size="11" fill="#cbd5e1" text-anchor="middle" font-family="-apple-system,sans-serif">同步后可再拉一次</text></svg>');
var _imgMiss = {};
var _imgUrlCache = {}, _imgPending = {}, _hydrateRaf = 0;
function mmImgSrc(id){
  if(_imgUrlCache[id]) return _imgUrlCache[id];
  if(!_imgPending[id]){
    _imgPending[id] = 1;
    imgStoreGet(id, function(blob){
      delete _imgPending[id];
      if(!blob){ fetchImgFromCloud(id); return; }   /* 本地没有就去云端拿这一张 */
      try{ _imgUrlCache[id] = URL.createObjectURL(blob); }catch(e){ return; }
      scheduleHydrate();
    });
  }
  return PLACEHOLDER_IMG;
}
/* 图片按需从云端取（换设备、增量拉取后不必一次性下几十 MB 图片） */
var _imgCloudTry = {};
function fetchImgFromCloud(id){
  if(!id || _imgCloudTry[id] || !navigator.onLine) return;
  _imgCloudTry[id] = 1;
  apiFetch(SYNC_URL.replace('/notes/sync','/notes/img/')+encodeURIComponent(id)+'?raw=1')
    .then(function(r){ return r.ok ? r.blob() : null; })
    .then(function(blob){
      if(!blob){ _imgMiss[id] = 1; scheduleHydrate(); return; }
      imgStorePut(id, blob, function(){
        try{ _imgUrlCache[id] = URL.createObjectURL(blob); }catch(e){ return; }
        scheduleHydrate();
      });
    }).catch(function(){ _imgMiss[id] = 1; scheduleHydrate(); });
}
function scheduleHydrate(){
  if(_hydrateRaf) return;
  var raf = window.requestAnimationFrame || function(f){ return setTimeout(f, 16); };
  _hydrateRaf = raf(function(){ _hydrateRaf = 0; hydrateImages(); });
}
/* 点「图片未在本机」的小条就重拉一次：清掉失败标记与重试锁，再走一遍本地/云端取图 */
document.addEventListener('click', function(ev){
  var im = ev.target;
  if(!im || im.tagName !== 'IMG' || im.getAttribute('data-mmimg') == null) return;
  var id = im.getAttribute('data-mmimg');
  if(!id) return;
  if(im.getAttribute('data-mmmiss') !== '1') return;
  ev.preventDefault(); ev.stopPropagation();
  delete _imgMiss[id]; delete _imgCloudTry[id]; delete _imgPending[id];
  try{ delete _imgUrlCache[id]; }catch(e){}
  imgStoreGet(id, function(blob){
    if(blob){
      try{ _imgUrlCache[id] = URL.createObjectURL(blob); }catch(e){}
      im.removeAttribute('data-mmmiss');
      scheduleHydrate();
    }else{
      fetchImgFromCloud(id);
      setTimeout(scheduleHydrate, 600);
    }
  });
  setStatus('正在重新拉取这张图…', false);
}, true);

function hydrateImages(){
  var imgs = document.querySelectorAll('img[data-mmimg]');
  for(var i=0;i<imgs.length;i++){
    var id = imgs[i].getAttribute('data-mmimg');
    var u = id && _imgUrlCache[id];
    if(u && imgs[i].getAttribute('src') !== u) imgs[i].setAttribute('src', u);
    else if(id && !u && _imgMiss[id] && imgs[i].getAttribute('data-mmmiss') !== '1'){
      imgs[i].setAttribute('data-mmmiss', '1');
      imgs[i].setAttribute('src', MISS_IMG);
      imgs[i].setAttribute('title', '这张图不在本机（等同步拉下来再刷新）');
    }
  }
}
/* 打开笔记前把本篇所有图片一次性读进来：渲染时缓存已热，不会出现占位图/白框 */
function preloadNoteImages(data, cb){
  var ids = [];
  (function walk(n){
    if(!n) return;
    var t = String(n.topic||'');
    if(t.indexOf(IMG_PREFIX) >= 0){
      var re = /mmimg:\/\/([A-Za-z0-9_-]+)/g, m;
      while((m = re.exec(t))) ids.push(m[1]);
    }
    (n.children||[]).forEach(walk);
  })(data.nodeData);
  var uniq = [];
  for(var i=0;i<ids.length;i++) if(uniq.indexOf(ids[i]) < 0 && !_imgUrlCache[ids[i]]) uniq.push(ids[i]);
  if(!uniq.length || !window.indexedDB){ cb&&cb(); return; }
  var pending = uniq.length, stopped = false;
  /* 兜底：库里迟迟不返回（比如被别的标签页占着）也不卡住打开流程 */
  var timer = setTimeout(function(){ if(!stopped){ stopped = true; cb&&cb(); } }, 3000);
  uniq.forEach(function(id){
    imgStoreGet(id, function(blob){
      if(!stopped){
        if(blob && !_imgUrlCache[id]){ try{ _imgUrlCache[id] = URL.createObjectURL(blob); }catch(e){} }
        if(--pending === 0){ stopped = true; clearTimeout(timer); cb&&cb(); }
      }
    });
  });
}
/* 把一段 topic 里的 base64 截图搬进图片库，返回替换后的文本 */
function migrateTopicImages(topic, cb){
  var txt = String(topic||'');
  if(txt.indexOf('data:image') < 0){ cb(txt, 0); return; }
  var re = /!\[([^\]]*)\]\((data:image\/[^ )]+)(?: =(\d+)x(\d+))?\)/g;
  var list = [], m;
  while((m = re.exec(txt))) list.push({ alt:m[1], data:m[2], w:m[3], h:m[4], start:m.index, end:re.lastIndex });
  if(!list.length){ cb(txt, 0); return; }
  var reps = new Array(list.length), pending = list.length, migrated = 0;
  function maybeDone(){
    if(pending > 0) return;
    if(!migrated){ cb(txt, 0); return; }
    var out = '', last = 0;
    list.forEach(function(it, i){
      if(!reps[i]) return;
      out += txt.slice(last, it.start) + reps[i];
      last = it.end;
    });
    out += txt.slice(last);
    cb(out, migrated);
  }
  list.forEach(function(it, i){
    var blob = dataUrlToBlob(it.data);
    if(!blob){ pending--; maybeDone(); return; }
    var dw = Number(it.w)||0, dh = Number(it.h)||0;
    if(!dw || !dh){
      var sz = imgSizeFromDataUrl(it.data);
      if(sz){
        var sc = Math.min(1, 340/sz.w, 170/sz.h);
        dw = Math.max(40, Math.round(sz.w*sc)); dh = Math.max(24, Math.round(sz.h*sc));
      }
    }
    var iid = newImgId();
    imgStorePut(iid, blob, function(ok){
      if(ok){
        reps[i] = '!['+it.alt+']('+IMG_PREFIX+iid+(dw&&dh?' ='+dw+'x'+dh:'')+')';
        migrated++;
        try{ _imgUrlCache[iid] = URL.createObjectURL(blob); }catch(e){}   /* 预热，渲染时直接可用 */
      }
      pending--; maybeDone();
    });
  });
}
/* 整篇笔记迁移；有改动返回数量（调用方负责落盘） */
function hasBase64Image(data){
  if(!data || !data.nodeData) return false;
  var found = false;
  (function walk(n){
    if(found || !n) return;
    if(String(n.topic||'').indexOf('data:image') >= 0){ found = true; return; }
    (n.children||[]).forEach(walk);
  })(data.nodeData);
  return found;
}
function migrateNoteImages(data, cb){
  if(!data || !data.nodeData){ cb(0); return; }
  var nodes = [];
  (function walk(n){ if(!n) return; nodes.push(n); (n.children||[]).forEach(walk); })(data.nodeData);
  var list = nodes.filter(function(n){ return String(n.topic||'').indexOf('data:image') >= 0; });
  if(!list.length){ cb(0); return; }
  var pending = list.length, cnt = 0;
  list.forEach(function(n){
    migrateTopicImages(n.topic, function(newTopic, c){
      if(c){ n.topic = newTopic; delete n.dangerouslySetInnerHTML; cnt += c; }
      if(--pending === 0) cb(cnt);
    });
  });
}
/* 启动后静默整理其余笔记：一篇一篇读、一篇一篇写，不渲染不建树，
   内存峰值只有单篇数据。这样「一打开就 OOM」的大笔记能先被瘦下来 */
function autoMigrateAll(){
  if(!window.indexedDB) return;
  try{ if(localStorage.getItem(lsMigKey()) === 'done') return; }catch(e){}
  var arr = loadNotes(), i = 0, done = 0;
  function next(){
    if(i >= arr.length){
      try{ localStorage.setItem(lsMigKey(),'done'); }catch(e){}
      if(done) setStatus('已整理 '+done+' 篇笔记的截图，之后打开更快', true);
      return;
    }
    var note = arr[i++];
    if(curNote && curNote.id === note.id){ next(); return; }   /* 当前笔记由 loadNote 处理，避免并发写 */
    noteStoreGet(note.id, function(data){
      if(!data || !hasBase64Image(data)){ next(); return; }
      migrateNoteImages(data, function(cnt){
        /* 回写前再看一眼：用户可能已经切到这篇并开始编辑 */
        if(!cnt || (curNote && curNote.id === note.id)){ next(); return; }
        noteStorePut(note.id, data, function(){
          done++;
          setTimeout(next, 250);
        });
      });
    });
  }
  next();
}

/* 旧数据迁移：localStorage → IndexedDB（仅在 IndexedDB 可用时执行） */
function migrateLocalToIDB(){
  if(!window.indexedDB) return;
  _idbOpen(function(){
    if(!_idbOk()) return;
    var keys = [];
    for(var k in localStorage) if(k.indexOf(LS_PFX)===0) keys.push(k);
    for(var i=0;i<keys.length;i++){
      (function(key){
        try{
          var d = JSON.parse(localStorage.getItem(key)||'null');
          if(d && d.nodeData){
            var id = key.slice(LS_PFX.length);
            var tx = _idbDB.transaction('notes','readwrite');
            tx.objectStore('notes').put({ id:id, data:d });
            tx.oncomplete = function(){ try{ localStorage.removeItem(key); }catch(e){} };
          }
        }catch(e){}
      })(keys[i]);
    }
  });
}

/* ===== 笔记管理 ===== */
function loadNotes(){
  var arr;
  try{ arr = JSON.parse(localStorage.getItem(LS_LIST)||'[]'); }catch(e){ arr = []; }
  for(var i=0;i<arr.length;i++){ if(!arr[i].folder) arr[i].folder = '未分类'; }
  return arr;
}

function collectTags(data){
  /* 标签只来自节点 tags 数组（正文不再支持 #标签 文本标记） */
  var tags = {};
  (function walk(n){
    if(!n) return;
    if(n.tags && n.tags.length) for(var j=0;j<n.tags.length;j++) tags[n.tags[j]] = 1;
    (n.children||[]).forEach(walk);
  })(data.nodeData);
  var hidden = getHiddenTags();
  return Object.keys(tags).filter(function(t){ return hidden.indexOf(t) < 0; }).sort();
}
function saveNotes(arr){
  localStorage.setItem(LS_LIST, JSON.stringify(arr));
}
function newNodeData(){
  return { nodeData:{ id:'n'+Math.random().toString(36).slice(2,9), topic:'新笔记', expanded:true, children:[] } };
}
function bindViewControls(){
  function on(id, fn){ var b = $(id); if(b) b.onclick = function(e){ e.stopPropagation(); fn(); }; }
  on('btnExpandAll', function(){ setAllExpanded(true); });
  on('btnCollapseAll', function(){ setAllExpanded(false); });
  on('btnFoldAll', function(){ toggleAllFolders(true); });
  on('btnUnfoldAll', function(){ toggleAllFolders(false); });
  on('btnOutline', function(){ toggleOutline(); });
  on('btnUndo', function(){ if(mind && mind.undo) mind.undo(); else setStatus('无可撤销'); });
  on('btnRedo', function(){ if(mind && mind.redo) mind.redo(); else setStatus('无可重做'); });
  on('btnZoomIn', function(){ setZoom(getZoom() + 0.15); });
  on('btnZoomOut', function(){ setZoom(getZoom() - 0.15); });
  on('btnFit', function(){ fitView(); });
  on('btnFocus', function(){ focusSelected(); });   /* 只往下钻，退出交给「返回」 */

  /* Ctrl+滚轮缩放（原生 Ctrl+滚轮已被库拦截，这里补一层防止浏览器缩放） */
  var map = document.getElementById('map');
  if(map && !map._zoomWheel){
    map._zoomWheel = true;
    map.addEventListener('wheel', function(e){
      if(!(e.ctrlKey || e.metaKey)) return;
      e.preventDefault();
      var d = e.deltaY > 0 ? -0.1 : 0.1;
      setZoom(getZoom() + d);
    }, { passive:false });
  }
}


var _keepSideOnce = false;   /* 首屏第一次载入不做「载入即收起侧栏」，避免刚展开又收起、来回重排 */
function loadNote(note, cb){
  curNote = note;
  try{ inkSwitchNote(note); }catch(e){}   /* 手写草稿：切笔记就关抽屉、重载角标 */
  /* 切换笔记时重置标签过滤（临时视图不跨笔记，且过滤期间的数据是剪枝副本不能走保存流程） */
  if(filterBackup){ filterBackup = null; try{ if(mind && mind.enableEdit) mind.enableEdit(); }catch(e){} }
  if(filterTags.length){ filterTags = []; updateFilterBadge(); }
  $('cur').textContent = note.name;
  var els = document.querySelectorAll('.note');
  for(var i=0;i<els.length;i++) els[i].classList.toggle('on', els[i].dataset.id===note.id);
  if(_keepSideOnce) _keepSideOnce = false; else $('sidebar').classList.add('hide');
  try{ if(location.hash !== '#'+note.id) history.replaceState(null,'', '#'+note.id); }catch(e){}
  setStatus('加载中…', true);
  noteStoreGet(note.id, function(data){
    if(!data) data = newNodeData();
    function render(){
      /* 先把图片读进缓存再渲染，避免先出一排 1px 占位再回填 */
      preloadNoteImages(data, function(){
        function go(){
          initMind(data);
          setStatus('已载入「'+note.name+'」', true);
          cb&&cb();
        }
        if(needKatex(data)) ensureKatex().then(go, go);   /* 有公式才补装 katex，装失败也照常渲染 */
        else go();
      });
    }
    if(!hasBase64Image(data)){ render(); return; }
    /* 首次打开旧笔记：先把 base64 截图搬进图片库再渲染，
       这样整树只有一份（渲染后 mind 还会再持一份副本），不会两倍峰值 */
    setStatus('首次打开：正在把截图移入图片库…', true);
    var seq0 = _saveSeq, cnt0 = 0;
    migrateNoteImages(data, function(cnt){
      cnt0 = cnt;
      /* 迁移期间用户若已编辑过，存储里是新树，不能拿迁移后的旧树覆盖回去 */
      if(cnt && _saveSeq === seq0) noteStorePut(note.id, data);
      render();
      setStatus(cnt ? ('已把 '+cnt+' 张截图移入图片库，下次打开更快') : ('已载入「'+note.name+'」'), true);
    });
  });
}

/* ===== 侧栏笔记排序 ===== */
var SORT_KEY = 'mm_notes_sort';
var FOLD_KEY = 'mm_sidebar_fold';
function getSortMode(){
  try{ return localStorage.getItem(SORT_KEY) || 'default'; }catch(e){ return 'default'; }
}
function setSortMode(m){
  try{ localStorage.setItem(SORT_KEY, m); }catch(e){}
}
/* 侧栏文件夹折叠状态：{ 文件夹名: true(collapsed) } */
function getFoldState(){
  try{ return JSON.parse(localStorage.getItem(FOLD_KEY) || '{}'); }catch(e){ return {}; }
}
function setFoldState(st){
  try{ localStorage.setItem(FOLD_KEY, JSON.stringify(st)); }catch(e){}
}
function toggleAllFolders(collapsed){
  var st = getFoldState();
  var heads = document.querySelectorAll('#list .folder');
  for(var i=0;i<heads.length;i++){
    var fname = heads[i].getAttribute('data-folder');
    heads[i].classList.toggle('collapsed', !!collapsed);
    if(collapsed) st[fname] = true; else st[fname] = false;
  }
  setFoldState(st);
  setStatus(collapsed ? '已折叠全部文件夹' : '已展开全部文件夹', true);
}
/* 自定义排序顺序：{ 文件夹名: [笔记id...] }，只在「自定义（可拖拽）」模式下使用 */
var ORDER_KEY = 'mm_notes_order';
function getOrderMap(){
  try{ var m = JSON.parse(localStorage.getItem(ORDER_KEY) || '{}'); return (m && typeof m === 'object') ? m : {}; }catch(e){ return {}; }
}
function setOrderMap(m){
  try{ localStorage.setItem(ORDER_KEY, JSON.stringify(m)); }catch(e){}
}
function getFolderOrder(folder){
  var m = getOrderMap(); var a = m[folder];
  return Array.isArray(a) ? a : [];
}
function saveFolderOrder(folder, ids){
  var m = getOrderMap(); m[folder] = ids; setOrderMap(m);
}
/* 对文件夹内的笔记数组按当前排序方式返回新副本 */
function sortNotesArr(arr, folder){
  var m = getSortMode();
  var copy = arr.slice();
  if(m==='name'){
    copy.sort(function(a,b){ return String(a.name).localeCompare(String(b.name),'zh-CN'); });
  } else if(m==='edited'){
    copy.sort(function(a,b){ return (b.updated||0)-(a.updated||0); });
  } else if(m==='created'){
    copy.sort(function(a,b){ return (b.created||0)-(a.created||0); });
  } else if(m==='custom'){
    var ord = getFolderOrder(folder);
    var rank = {};
    for(var i=0;i<ord.length;i++) rank[ord[i]] = i;
    copy.sort(function(a,b){
      var ia = rank[a.id], ib = rank[b.id];
      var ka = (ia===undefined) ? 1e9 : ia, kb = (ib===undefined) ? 1e9 : ib;
      if(ka !== kb) return ka - kb;
      return String(a.name).localeCompare(String(b.name),'zh-CN');   /* 未登记过的按名字排 */
    });
  }
  return copy;
}
/* 清掉拖拽过程中的高亮标记 */
function clearDragMarks(){
  var a = document.querySelectorAll('#list .note.drag-over');
  for(var i=0;i<a.length;i++) a[i].classList.remove('drag-over');
  var b = document.querySelectorAll('#list .note.dragging');
  for(var j=0;j<b.length;j++) b[j].classList.remove('dragging');
}
function renderList(){
  var list = $('list');
  notes = loadNotes();  $('cnt').textContent = notes.length ? notes.length+' 篇' : '';
  if(!notes.length){
    list.innerHTML = '<div class="empty-tip">还没有笔记<br><br>点下方「新建」或「导入」开始<br><br><button id="emptyPull" class="pri">从云端拉取</button></div>';
    return;
  }
  var k, q;
  var folders = {}, order = [];
  for(k=0;k<notes.length;k++){
    var f = notes[k].folder || '未分类';
    if(!folders[f]){ folders[f] = []; order.push(f); }
    folders[f].push(notes[k]);
  }
  order.sort(function(a,b){
    if(a==='未分类') return 1;
    if(b==='未分类') return -1;
    return a.localeCompare(b,'zh-CN');
  });
  var h = '';
  var foldState = getFoldState();
  for(var fi=0;fi<order.length;fi++){
    var fname = order[fi], arr = sortNotesArr(folders[fname], fname);
    h += '<div class="folder'+(foldState[fname]?' collapsed':'')+'" data-folder="'+escapeHtml(fname)+'">';
    h += '<div class="f-head" data-folder="'+escapeHtml(fname)+'">';
    h += '<span class="f-arrow">▾</span>';
    h += '<span class="f-icon">'+(fname==='未分类'?'📥':'📁')+'</span>';
    h += '<span style="flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">'+escapeHtml(fname)+'</span>';
    h += '<span class="f-count">'+arr.length+'</span>';
    h += '<button class="f-act" data-folder="'+escapeHtml(fname)+'" title="删除文件夹">×</button>';
    h += '</div><div class="f-notes">';
    for(var ni=0;ni<arr.length;ni++){
      var n = arr[ni];
      h += '<div class="note'+(curNote&&curNote.id===n.id?' on':'')+'" data-id="'+n.id+'"'+(getSortMode()==='custom'?' draggable="true"':'')+'>';
      h += '<span class="n-name">'+escapeHtml(n.name)+'</span>';
      h += '<button class="note-move" data-id="'+n.id+'" title="移动文件夹">📁</button>';
      h += '<button class="n-del" data-id="'+n.id+'" title="删除">×</button>';
      h += '</div>';
    }
    h += '</div></div>';
  }
  list.innerHTML = h;

  var fheads = list.querySelectorAll('.f-head');
  for(k=0;k<fheads.length;k++){
    (function(el){
      el.onclick = function(ev){
        if(ev.target.classList.contains('f-act')){
          var fn = ev.target.getAttribute('data-folder');
          if(confirm('删除文件夹「'+fn+'」？笔记会移到「未分类」。')){
            notes = loadNotes();
            for(var z=0;z<notes.length;z++) if(notes[z].folder===fn){ notes[z].folder = '未分类'; notes[z].updated = Date.now(); }
            saveNotes(notes); renderList();
          }
          ev.stopPropagation(); return;
        }
        el.parentNode.classList.toggle('collapsed');
        var st = getFoldState();
        st[el.getAttribute('data-folder')] = el.parentNode.classList.contains('collapsed');
        setFoldState(st);
      };
    })(fheads[k]);
  }
  var els = list.querySelectorAll('.note');
  for(k=0;k<els.length;k++){
    (function(el){
      el.onclick = function(ev){
        if(ev.target.classList.contains('n-del')||ev.target.classList.contains('note-move')) return;
        var id = el.dataset.id;
        for(var z=0;z<notes.length;z++) if(notes[z].id===id){ curFolder = notes[z].folder; loadNote(notes[z]); }
      };
    })(els[k]);
  }
  var dels = list.querySelectorAll('.n-del');
  for(k=0;k<dels.length;k++){
    (function(btn){
      btn.onclick = function(ev){
        ev.stopPropagation();
        var id = btn.dataset.id;
        for(var z=0;z<notes.length;z++) if(notes[z].id===id){
          if(confirm('删除「'+notes[z].name+'」？此操作不可撤销。')){
            notes.splice(z,1); saveNotes(notes); noteStoreDel(id);
            removePresentPos(id);
            renderList(); setStatus('已删除', true);
          }
          return;
        }
      };
    })(dels[k]);
  }
  var moves = list.querySelectorAll('.note-move');
  for(k=0;k<moves.length;k++){
    (function(btn){
      btn.onclick = function(ev){
        ev.stopPropagation();
        var id = btn.dataset.id, n = null;
        for(var z=0;z<notes.length;z++) if(notes[z].id===id) n = notes[z];
        if(!n) return;
        var opts = order.slice();
        var menu = opts.map(function(o,i){ return (i+1)+'. '+o; }).join('\n');
        var choice = prompt('移到哪个文件夹？\n\n'+menu+'\n\n输入编号或新文件夹名（留空=未分类）', '');
        if(choice === null) return;
        choice = choice.trim();
        if(choice === '') n.folder = '未分类';
        else if(/^\d+$/.test(choice) && +choice>=1 && +choice<=opts.length) n.folder = opts[+choice-1];
        else n.folder = choice;
        n.updated = Date.now();   /* 改文件夹也算改过，选择性推送才会把它带上云端 */
        saveNotes(notes); renderList(); setStatus('已移到「'+n.folder+'」', true);
      };
    })(moves[k]);
  }
  /* 自定义排序：拖拽调整同文件夹内的顺序（顺序存 localStorage，换设备不同步） */
  if(getSortMode()==='custom'){
    var dragId = null;
    for(k=0;k<els.length;k++){
      (function(el){
        el.ondragstart = function(ev){
          dragId = el.dataset.id;
          el.classList.add('dragging');
          try{ ev.dataTransfer.effectAllowed = 'move'; ev.dataTransfer.setData('text/plain', dragId); }catch(e){}
        };
        el.ondragend = function(){ el.classList.remove('dragging'); dragId = null; clearDragMarks(); };
        el.ondragover = function(ev){
          if(!dragId || dragId === el.dataset.id) return;
          ev.preventDefault();
          clearDragMarks(); el.classList.add('drag-over');
        };
        el.ondrop = function(ev){
          ev.preventDefault(); ev.stopPropagation();
          var toId = el.dataset.id;
          if(!dragId || dragId === toId) return;
          var owner = el.closest('.folder');
          var folder = owner ? owner.getAttribute('data-folder') : null;
          var box = el.parentNode;              /* .f-notes */
          var ids = [];
          for(var z=0;z<box.children.length;z++) ids.push(box.children[z].dataset.id);
          var from = ids.indexOf(dragId), to = ids.indexOf(toId);
          if(from < 0 || to < 0) return;
          ids.splice(from,1);
          ids.splice(to,0,dragId);
          if(folder !== null) saveFolderOrder(folder, ids);
          renderList();
          setStatus('顺序已保存（仅自定义排序模式生效）', true);
        };
      })(els[k]);
    }
  }
  /* 标签：入口在工具栏「标签」面板（打标签 + 按标签过滤） */
}

function renderTagsAsync(){
  /* 侧栏标签区已移除，标签入口统一在工具栏「标签」面板（打标签 + 按标签过滤） */
}

function escapeHtml(s){ return String(s||'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;'); }

/* ===== 导图 ===== */
/* 清理节点正文里历史误写入的标签徽标 HTML（旧实现曾把徽标插进节点内容并被保存） */
var _badgeFixCount = 0;
function stripBadgeHtml(s){
  s = String(s==null?'':s);
  if(s.indexOf('nd-tag') < 0) return s;
  s = s.replace(/<span[^>]*class\s*=\s*["'][^"']*\bnd-tags\b[^"']*["'][^>]*>[\s\S]*?<\/span>/gi, '');
  s = s.replace(/<i[^>]*class\s*=\s*["'][^"']*\bnd-tag\b[^"']*["'][^>]*>[\s\S]*?<\/i>/gi, '');
  s = s.replace(/<span[^>]*class\s*=\s*["'][^"']*\bnd-tag\b[^"']*["'][^>]*>[\s\S]*?<\/span>/gi, '');
  return s.replace(/<span[^>]*>\s*<\/span>/gi, '').replace(/[ \t]+$/gm, '').replace(/\n{3,}/g, '\n\n').trim();
}

/* 递归为每个节点根据 topic 重新生成 dangerouslySetInnerHTML（编辑后 HTML 不丢失）
   公式节点的 KaTeX 渲染很贵，合并成整本书后节点上千：按「节点 id + topic」缓存，
   只有内容真的变了才重算（缓存不写进节点对象，避免被 getData 拷进存储） */
var _inhCache = Object.create(null);
function applyInlineHtml(data){
  var changed = false;
  (function walk(n){
    if(!n) return;
    var raw = stripBadgeHtml(String(n.topic||''));
    if(raw !== String(n.topic||'')){ n.topic = raw; _badgeFixCount++; changed = true; }
    var plain = raw.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
    /* 标签徽标必须和正文一起拼进 dangerouslySetInnerHTML：库的 ge() 遇到 innerHTML
       直接 return、不建 .tags，之后再由 decorateNodeTags 追加会让节点高度在布局测量
       之后才变化 —— 连线（SVG 按旧高度算）就会穿过文字，必须折叠再展开才恢复。
       放进 HTML 里，测量时高度已正确，链接线自然对齐。 */
    var tags = (n.tags && n.tags.length) ? n.tags : null;
    var sig = tags ? tags.join('\u0001') : '';
    var key = raw + '\u0002' + sig;
    var hit = _inhCache[n.id], h;
    /* 带图片引用的节点不缓存：图片 src 取决于图片库缓存是否就绪，缓存 HTML 会把占位固化 */
    if(hit && hit.src === key && raw.indexOf(IMG_PREFIX) < 0) h = hit.html;
    else {
      h = inlineHtml(raw);
      if(h && h !== plain && tags){
        var tHtml = '';
        for(var ti=0;ti<tags.length;ti++){
          var cls = tags[ti] === '重点' ? ' class="nt-key"' : (tags[ti] === '易错' ? ' class="nt-err"' : '');
          tHtml += '<span'+cls+'>'+escapeHtml(tags[ti])+'</span>';
        }
        h += '<div class="tags">' + tHtml + '</div>';
      }
      if(raw.indexOf(IMG_PREFIX) < 0) _inhCache[n.id] = { src:key, html:h };
    }
    if(h && h !== plain){
      if(n.dangerouslySetInnerHTML !== h){ n.dangerouslySetInnerHTML = h; changed = true; }
    } else if(n.dangerouslySetInnerHTML){ delete n.dangerouslySetInnerHTML; changed = true; }
    (n.children||[]).forEach(walk);
  })(data.nodeData);
  return changed;
}

/* nodeData → Markdown（保留原始 topic 文本，含链接与公式语法） */
function nodeDataToMd(data){
  var root = data.nodeData || {};
  var out = ['# ' + String(root.topic||'')];
  (function walk(n, lvl){
    (n.children||[]).forEach(function(c){
      out.push('  '.repeat(lvl) + '- ' + String(c.topic||''));
      walk(c, lvl+1);
    });
  })(root, 0);
  return out.join('\n');
}

/* 笔记查找 / 跳转 / 返回 */
/* 导航历史：每条记「来源笔记 + 来源节点」，返回时能回到原来那个节点，
   [[#关键词]] 的本篇内跳转和跨笔记跳转都走同一套栈 */
var navStack = [];
var NAV_STACK_MAX = 50;
function curSelNodeId(){
  var id = '';
  try{
    var sel = document.querySelector('#map .selected');
    if(sel && sel.getAttribute) id = sel.getAttribute('data-nodeid') || '';
  }catch(e){}
  if(id) return String(id).replace(/^me/,'');
  try{
    var cn = mind && (mind.currentNodes && mind.currentNodes[0]);
    if(cn){
      if(cn.id) return cn.id;
      if(cn.dataset && cn.dataset.nodeid) return String(cn.dataset.nodeid).replace(/^me/,'');
    }
    var c1 = mind && mind.currentNode;
    if(c1){
      if(c1.id) return c1.id;
      if(c1.dataset && c1.dataset.nodeid) return String(c1.dataset.nodeid).replace(/^me/,'');
    }
  }catch(e){}
  return '';
}
function pushNavPos(){
  if(!curNote || !curNote.id) return;
  navStack.push({ note: curNote.id, node: curSelNodeId() });
  while(navStack.length > NAV_STACK_MAX) navStack.shift();
  syncBackBtn();
}
/* 返回按钮上的小提示：还有几次可返回 */
function syncBackBtn(){
  var b = document.getElementById('btnBack');
  if(!b) return;
  var n = navStack.length;
  b.title = n ? ('返回上一个跳转位置（还可返回 '+n+' 次）') : '没有可返回的位置';
  b.style.opacity = n ? '1' : '.55';
}
function allNotes(){ try{ return JSON.parse(localStorage.getItem(LS_LIST)||'[]'); }catch(e){ return []; } }
function findNoteByName(name){
  var ns = allNotes(); name = String(name||'').trim();
  if(!name) return null;
  for(var i=0;i<ns.length;i++) if(ns[i].name === name) return ns[i];
  for(var j=0;j<ns.length;j++) if(ns[j].name.indexOf(name)>=0 || name.indexOf(ns[j].name)>=0) return ns[j];
  return null;
}
function findNoteById(id){
  var ns = allNotes();
  for(var i=0;i<ns.length;i++) if(ns[i].id === id) return ns[i];
  return null;
}
function goToNote(name, kw){
  var t = findNoteByName(name);
  if(!t){
    /* 宽容写法：[[某个节点全名]] 没写 # 时，先在本篇里按节点关键词找一次，
       找到就当作本篇内跳转（很多节点名本身就很长，很容易漏掉 #） */
    if(gotoNodeByKeyword(name, { hint: '本篇内已定位（没找到同名笔记；本篇内跳转规范写法是 [[#关键词]]）' })) return;
    setStatus('未找到笔记「'+name+'」，本篇内也没有这个节点；本篇内跳转请写 [[#关键词]]', true);
    return;
  }
  pushNavPos();          /* 同一篇笔记内换节点也记一条，返回时能回到原节点 */
  loadNote(t, kw ? function(){ setTimeout(function(){ gotoNodeByKeyword(kw, { noPush:true }); }, 120); } : null);
}
/* 节点文本用于关键词匹配：折叠图片 base64，并剔除跳转链接本身
   （否则「概念引出：[[#OSPF]]」这种节点会被自己的链接词命中，跳回自己） */
function jumpText(n){
  return String((n && n.topic) || '')
    .replace(/!\[[^\]]*\]\([^)]*\)/g,'图片')
    .replace(/\[\[[^\]]*\]\]/g,'')
    .replace(/\[([^\]]+)\]\([^)]*\)/g,'$1')
    .replace(/\s+/g,' ')
    .trim();
}
/* 在当前笔记里按关键词跳到节点：打分选最优 → 展开父链 → 选中 → 镜头居中 */
function gotoNodeByKeyword(kw, opts){
  kw = String(kw||'').trim();
  if(!kw){ setStatus('跳转关键词为空'); return false; }
  if(!mind || !mind.nodeData){ setStatus('请先打开一篇笔记', true); return false; }
  if(filterActive()){ setStatus('过滤视图中节点已剪枝，先取消过滤再跳转', true); return false; }
  var low = kw.toLowerCase();
  var best = null;
  (function walk(n, path){
    if(!n) return;
    var p = path.concat([n.id]);
    /* 两套文本：去链接的原文（优先）、纯文本化（兜底跨标记匹配） */
    var cands = [jumpText(n), String(plainTopic(n.topic)||'')];
    var score = 0, txt = '';
    for(var c=0;c<cands.length;c++){
      var s = String(cands[c]||'').toLowerCase();
      if(!s) continue;
      var sc = 0;
      if(s === low) sc = 100;
      else if(s.indexOf(low) === 0) sc = 85;
      else if(s.indexOf(low) >= 0) sc = 60;
      if(sc > score){ score = sc; txt = cands[c]; }
    }
    if(score){
      score -= Math.min(40, p.length * 2);   /* 同样命中时浅层节点优先 */
      if(!best || score > best.score) best = { id:n.id, path:p, topic:txt, score:score };
    }
    (n.children||[]).forEach(function(c){ walk(c, p); });
  })(mind.nodeData, []);
  if(!best){ return false; }
  if(!(opts && opts.noPush)) pushNavPos();   /* 跳之前先记下当前位置，返回键能回来 */
  var hit = best;
  var hint = (opts && opts.hint) || '已跳到';
  var rootPath = hit.path.slice(0, -1);
  expandAllOnPath(rootPath);
  setTimeout(function(){
    var el = document.querySelector('#map [data-nodeid="me'+hit.id+'"]') || document.querySelector('[data-nodeid="me'+hit.id+'"]');
    if(!el){ setStatus('节点已定位但未渲染出来', true); return; }
    try{ mind.selectNode(el); }catch(e){}
    animateCameraToNode(el);
    el.classList.add('mm-jump-flash');
    setTimeout(function(){ try{ el.classList.remove('mm-jump-flash'); }catch(e){} }, 1400);
    setStatus(hint + '「' + String(hit.topic||'').slice(0,20) + '」', true);
  }, 160);
  return true;
}
/* 按节点 id 定位（返回键用）：展开父链 → 选中 → 居中 → 闪烁 */
function gotoNodeById(id){
  if(!id || !mind || !mind.nodeData) return false;
  var path = null;
  (function walk(n, p){
    if(!n || path) return;
    var q = p.concat([n.id]);
    if(n.id === id){ path = q; return; }
    (n.children||[]).forEach(function(c){ walk(c, q); });
  })(mind.nodeData, []);
  if(!path){ setStatus('要返回的节点已不存在', true); return false; }
  expandAllOnPath(path.slice(0, -1));
  setTimeout(function(){
    var el = document.querySelector('#map [data-nodeid="me'+id+'"]');
    if(!el){ setStatus('要返回的节点未渲染出来', true); return; }
    try{ mind.selectNode(el); }catch(e){}
    animateCameraToNode(el);
    el.classList.add('mm-jump-flash');
    setTimeout(function(){ try{ el.classList.remove('mm-jump-flash'); }catch(e){} }, 1400);
    setStatus('已返回原节点', true);
  }, 160);
  return true;
}
function goBack(){
  /* 聚焦状态下「返回」= 退出一层聚焦（和工具条 / 焦点徽章一致） */
  if(mind && mind.isFocusMode){ exitFocus(); return; }
  while(navStack.length){
    var it = navStack.pop();
    if(typeof it === 'string') it = { note: it, node: '' };   /* 兼容旧格式 */
    var t = findNoteById(it.note);
    if(!t) continue;                                          /* 笔记删了，继续往前找 */
    if(curNote && curNote.id === t.id){
      syncBackBtn();
      if(it.node) gotoNodeById(it.node); else setStatus('已回到原位置', true);
      return;
    }
    syncBackBtn();
    loadNote(t, it.node ? function(){ setTimeout(function(){ gotoNodeById(it.node); }, 150); } : null);
    return;
  }
  syncBackBtn();
  setStatus('没有可返回的位置');
}

/* ===== 视图控制 ===== */
function setZoom(v, fire){
  v = Math.max(0.2, Math.min(4, v));
  if(mind && mind.scale) mind.scale(v);
  var z = $('zoomVal'); if(z) z.textContent = Math.round(v*100) + '%';
}
function getZoom(){
  try{ return mind && mind.scaleVal ? mind.scaleVal : 1; }catch(e){ return 1; }
}

/* 递归设置所有节点 expanded，并把结果传回 refresh()。
   聚焦模式下只作用于聚焦子树（mind.nodeData 即当前聚焦的节点对象），
   不退出聚焦、隔离全局（焦点外的其他分支完全不受影响） */
function setAllExpanded(val){
  if(!mind || !mind.getData) return;
  /* 记录当前选中，刷新后恢复（refresh 重建 DOM 会丢选中态） */
  var selId = null;
  try{
    var cur = mind.currentNode || (mind.currentNodes && mind.currentNodes[0]);
    if(cur && cur.dataset && cur.dataset.nodeid) selId = cur.dataset.nodeid;
  }catch(e){}
  if(mind.isFocusMode){
    var sub = mind.nodeData;
    if(!sub) return;
    (function walk(n){
      if(!n) return;
      n.expanded = !!val;
      if(n.children) for(var i=0;i<n.children.length;i++) walk(n.children[i]);
    })(sub);
    /* 无参 refresh：沿用当前 this.nodeData（聚焦子树）重绘，不触碰全局 */
    try{ mind.refresh(); }catch(e){}
  }else{
    var root = mind.nodeData;
    if(!root) return;
    (function walk(n){
      if(!n) return;
      n.expanded = !!val;
      if(n.children) for(var i=0;i<n.children.length;i++) walk(n.children[i]);
    })(root);
    try{ mind.refresh(); }catch(e){}
  }
  /* 恢复选中 */
  if(selId){
    var el = document.querySelector('#map [data-nodeid="'+selId+'"]');
    if(el && mind.selectNode){ try{ mind.selectNode(el); }catch(e2){} }
  }
  updateFocusBadge();
  setStatus(mind.isFocusMode
    ? (val ? '已展开聚焦内全部节点' : '已折叠聚焦内全部节点')
    : (val ? '已展开全部' : '已折叠全部'), true);
  setTimeout(fitView, 60);
}

/* 适配视图：把当前可见节点的包围盒缩放到视口并居中
   库结构：.map-container(overflow:scroll) > .map-canvas(20000x20000, transform-origin 在中心)
   关键：transform 围绕画布中心 (10000,10000) 缩放，所以滚动要用绝对值，不能累加。 */
function fitView(){
  try{
    var ct = mind.container, cv = mind.map;
    if(!ct || !cv) return;
    var nodes = cv.querySelectorAll('me-tpc, me-root');
    if(!nodes.length) return;
    var cw = ct.clientWidth, ch = ct.clientHeight;
    if(!cw || !ch) return;

    /* 直接在当前缩放下量屏幕包围盒：不再 scale(1) 重排一次，避免展开后先闪一帧再跳 */
    var v0 = (mind.scaleVal || 1);
    var cRect = ct.getBoundingClientRect();
    var sl = ct.scrollLeft, st = ct.scrollTop;
    var minX=1e9, minY=1e9, maxX=-1e9, maxY=-1e9, cnt=0;
    for(var i=0;i<nodes.length;i++){
      var r = nodes[i].getBoundingClientRect();
      if(!r.width || !r.height) continue;
      cnt++;
      var x1 = r.left - cRect.left, y1 = r.top - cRect.top;
      if(x1 < minX) minX = x1;
      if(y1 < minY) minY = y1;
      if(x1 + r.width  > maxX) maxX = x1 + r.width;
      if(y1 + r.height > maxY) maxY = y1 + r.height;
    }
    if(!cnt) return;

    var bw = Math.max(1, maxX-minX), bh = Math.max(1, maxY-minY);
    var pad = 50;
    var v = Math.min((cw-pad*2)/bw, (ch-pad*2)/bh);
    v = Math.max(0.25, Math.min(1.25, v));

    /* 屏幕坐标 ↔ 布局坐标：x = O + (X - O) * v0 - scrollLeft，反解后按新缩放算绝对滚动 */
    var O = 10000;
    var cxS = (minX+maxX)/2, cyS = (minY+maxY)/2;
    var Xl = O + (cxS + sl - O) / v0;
    var Yl = O + (cyS + st - O) / v0;
    cv.style.transition = 'none';
    mind.scale(v);
    ct.scrollLeft = O + (Xl - O) * v - cw/2;
    ct.scrollTop  = O + (Yl - O) * v - ch/2;
    void ct.offsetWidth;
    cv.style.transition = '';
    var z = $('zoomVal'); if(z) z.textContent = Math.round(v*100) + '%';
  }catch(e){}
}

/* ===== 大纲模式（导图 ↔ 大纲列表快速浏览）===== */
/* 大纲内折叠状态独立于导图：只记录被用户手动折叠的节点 id（默认展开前 2 层） */
var _olCollapsed = {};
function toggleOutline(){
  var ol = $('outline'), mp = $('map');
  if(!ol || !mp) return;
  var on = ol.classList.contains('hidden');
  if(on){
    /* 演示模式中先退出演示，避免两个全屏视图叠加 */
    if(document.body.classList.contains('present-mode')){ try{ exitPresent(); }catch(e){} }
    renderOutline();
    mp.classList.add('ol-hidden');
    ol.classList.remove('hidden');
    setStatus('大纲模式：点击条目定位到导图对应节点', true);
  }else{
    ol.classList.add('hidden');
    mp.classList.remove('ol-hidden');
    setStatus('已退出大纲模式', true);
  }
}
function renderOutline(){
  var ol = $('outline');
  if(!ol) return;
  if(!mind || !mind.getData){ ol.innerHTML = '<div class="ol-head">请先载入笔记</div>'; return; }
  var d;
  try{ d = mind.isFocusMode ? { nodeData: mind.nodeData } : mind.getData(); }catch(e){ try{ d = mind.getData(); }catch(e2){ d = null; } }
  if(!d || !d.nodeData){ ol.innerHTML = '<div class="ol-head">暂无内容</div>'; return; }
  var cnt = 0;
  (function c(n){ if(!n) return; cnt++; if(n.children) for(var i=0;i<n.children.length;i++) c(n.children[i]); })(d.nodeData);
  var html = '<div class="ol-head">大纲 · <span class="ol-count">'+cnt+'</span> 个节点 · 点击条目定位到导图</div><ul class="ol-tree">';
  html += _olNode(d.nodeData, 0);
  html += '</ul>';
  ol.innerHTML = html;
  /* 事件绑定：箭头折叠/展开；条目点击定位 */
  var items = ol.querySelectorAll('.ol-item');
  for(var i=0;i<items.length;i++){
    (function(it){
      it.addEventListener('click', function(e){
        if(e.target.closest('.ol-caret')) return;
        locateOutlineNode(it.getAttribute('data-id'));
      });
    })(items[i]);
  }
  var cares = ol.querySelectorAll('.ol-caret');
  for(var j=0;j<cares.length;j++){
    (function(cr){
      cr.addEventListener('click', function(){
        var li = cr.closest('li');
        var sub = li ? li.querySelector(':scope > ul') : null;
        if(!sub) return;
        var id = cr.getAttribute('data-id');
        var collapsed = sub.style.display === 'none';
        sub.style.display = collapsed ? '' : 'none';
        cr.classList.toggle('open', collapsed);
        if(id) _olCollapsed[id] = !collapsed;
      });
    })(cares[j]);
  }
}
/* 递归生成大纲条目：默认展开前 2 层（根=0 层），更深默认折叠 */
function _olNode(n, dep){
  if(!n) return '';
  var hasKids = n.children && n.children.length;
  var hasImg = (n.images && n.images.length) || /!\[[^\]]*\]\(data:image\//.test(n.topic||'');
  var collapsed = _olCollapsed[n.id] === true;
  var expanded = hasKids && !collapsed && dep < 2;
  var caret = hasKids
    ? '<span class="ol-caret'+(expanded?' open':'')+'" data-id="'+n.id+'">▶</span>'
    : '<span class="ol-caret ol-empty"></span>';
  var img = hasImg ? '<span class="ol-img" title="含图片">🖼</span>' : '';
  /* 标签 chips（标签只在摘要类视图里显示，导图节点不再挂徽标） */
  var tagHtml = '';
  var tagArr = (n.tags || []).slice(0, 4);
  for(var ti=0; ti<tagArr.length; ti++){
    tagHtml += '<span class="ol-tag" data-t="'+escapeHtml(tagArr[ti])+'">'+escapeHtml(tagArr[ti])+'</span>';
  }
  var cls = 'ol-item' + (dep===0 ? ' ol-root' : (dep===1 ? ' ol-depth1' : ''));
  var html = '<li><div class="'+cls+'" data-id="'+n.id+'" title="点击定位到导图">'+caret+'<span class="ol-topic">'+escapeHtml(plainTopic(n.topic))+'</span>'+tagHtml+img+'</div>';
  if(hasKids){
    html += '<ul'+(expanded?'':' style="display:none"')+'>';
    for(var i=0;i<n.children.length;i++) html += _olNode(n.children[i], dep+1);
    html += '</ul>';
  }
  html += '</li>';
  return html;
}
/* 定位：展开父链 → 刷新 → 选中 → 平移到视口中心 */
function locateOutlineNode(id){
  var ol = $('outline'), mp = $('map');
  if(ol) ol.classList.add('hidden');
  if(mp) mp.classList.remove('ol-hidden');
  try{ if(window.__mmSyncSeg) window.__mmSyncSeg(); }catch(e){}   /* 左侧「导图 / 大纲」跟着翻到导图 */
  if(!mind) return;
  try{
    var root = mind.nodeData;
    var path = _findPath(root, id);
    if(!path){ setStatus('节点不存在或已删除', true); return; }
    for(var i=0;i<path.length;i++) path[i].expanded = true;
    mind.refresh();
    var el = document.querySelector('#map [data-nodeid="me'+id+'"]');
    if(!el){ setStatus('定位失败', true); return; }
    if(mind.selectNode) mind.selectNode(el);
    setTimeout(function(){
      try{
        var s = document.querySelector('#map .map-container') || (mind.mindElixirBox && mind.mindElixirBox.querySelector('.map-container'));
        if(!s) return;
        var sc = mind.scaleVal || 1;
        /* 循环逼近：最多 3 轮，把选中节点移到视口中心 */
        for(var t=0;t<3;t++){
          var b = el.getBoundingClientRect();
          var c = s.getBoundingClientRect();
          var dx = b.left + b.width/2 - (c.left + c.width/2);
          var dy = b.top + b.height/2 - (c.top + c.height/2);
          if(Math.abs(dx) < 30 && Math.abs(dy) < 30) break;
          s.scrollBy(dx / sc, dy / sc);
        }
      }catch(e){}
    }, 80);
    setStatus('已定位到导图', true);
  }catch(e){ setStatus('定位失败', true); }
}
function _findPath(node, id, path){
  if(!node) return null;
  var np = (path||[]).concat([node]);
  if(node.id === id) return np;
  if(node.children) for(var i=0;i<node.children.length;i++){
    var r = _findPath(node.children[i], id, np);
    if(r) return r;
  }
  return null;
}

/* 聚焦选中节点（库内置 focusNode） */
/* 聚焦栈：支持一层层往下钻，点「聚焦」才返回上一层；退出最外层时还原进来前的缩放/位置（不做 fitView） */
var _fStack = [], _fFull = null, _fView = null, _fDir = null;
/* 视野快照（载入/同步后用来还原，避免每次都回到中心） */
function _mmViewState(){
  try{ var c = mind && mind.container; return { scale: (mind && mind.scaleVal) || 1, x: c ? c.scrollLeft : 0, y: c ? c.scrollTop : 0 }; }catch(e){ return null; }
}
function _mmSetViewState(v){
  if(!mind || !v) return;
  function apply(){
    try{ mind.scale(Math.max(0.2, Math.min(2, Number(v.scale) || 1))); }catch(e){}
    try{ var c = mind.container; if(c){ c.scrollLeft = v.x || 0; c.scrollTop = v.y || 0; } }catch(e){}
    try{ if(typeof updateZoomLabel === 'function') updateZoomLabel(); }catch(e){}
  }
  apply();
  setTimeout(apply, 90);   /* 画布刚重建时容器尺寸还没落定，补一次 */
}
function _fClone(d){ try{ return JSON.parse(JSON.stringify(d)); }catch(e){ return null; } }
/* 从整棵树的干净副本里按 id 取子树：库聚焦后 mind.nodeData 是带 parent 循环引用的内部结构，
   直接 clone 会失败得到 null，再塞回 refresh() 就会把画面清空、后续操作全部失灵 */
function _subtreeById(root, id){
  if(!root) return null;
  if(String(root.id) === String(id)) return root;
  var ch = root.children || [];
  for(var i = 0; i < ch.length; i++){ var r = _subtreeById(ch[i], id); if(r) return r; }
  return null;
}
function focusSelected(){
  if(!mind) return;
  try{
    var cn = mind.currentNodes, cur = mind.currentNode;
    if((!cn || !cn.length) && !cur){ setStatus('请先点选一个节点', true); return; }
    var target = (cn && cn.length) ? cn[0] : cur;
    var tid = String((target.nodeObj && target.nodeObj.id) || '');
    /* 已经聚焦在这一层：再点聚焦不做任何事，避免被当成「返回」 */
    if(mind.isFocusMode && _fStack.length && tid && tid === String(_fStack[_fStack.length-1].id)){
      setStatus('已聚焦 · 点「返回」退出', true);
      return;
    }
    if(!mind.isFocusMode){
      var _full0 = null;
      try{ _full0 = _fClone((mind.getData() || {}).nodeData); }catch(e){}
      _fFull = _full0 || _fFull;
      _fView = _mmViewState();
      _fDir = mind.direction;
      _fStack = [];
    }
    mind.focusNode(target);
    /* 库对「根节点」不做任何处理，得先确认真的进入了聚焦，别把没生效也说成已聚焦 */
    var nowId = String((mind.nodeData && mind.nodeData.id) || '');
    if(!mind.isFocusMode || !nowId || nowId !== tid){
      setStatus('当前节点已是顶层，不能再聚焦', true);
      return;
    }
    _fStack.push({ id: tid });   /* 只记 id；退出时从 _fFull 里取子树，别存库内部结构 */
    var fb = $('focusBadge'); if(fb) fb.title = '点「返回」退出一层';
    updateFocusBadge();
    setStatus('已聚焦 · 点「返回」退出', true);
    try{ refreshInkMarks(); }catch(e){}
  }catch(e){ setStatus('聚焦失败', true); }
}
function exitFocus(){
  if(!mind) return;
  try{
    if(!mind.isFocusMode) return;
    _fStack.pop();
    if(_fStack.length){
      var prev = _fStack[_fStack.length-1];
      var sub = _subtreeById(_fFull, prev.id);
      if(sub){
        mind.nodeDataBackup = _fFull;
        mind.nodeData = _fClone(sub);
        mind.isFocusMode = true;
        try{ mind.refresh(); }catch(e){}
        try{ mind.toCenter(); }catch(e){}
        var fb1 = $('focusBadge'); if(fb1) fb1.classList.remove('hidden');
        updateFocusBadge();
        setStatus('已返回上一层', true);
        try{ refreshInkMarks(); }catch(e){}
        return;
      }
      _fStack = [];   /* 找不到上一层就按「退出聚焦」处理，绝不留一个空树 */
    }
    if(_fFull) mind.nodeData = _fClone(_fFull);
    mind.isFocusMode = false;
    mind.nodeDataBackup = null;
    mind.tempDirection = null;
    if(_fDir !== null && _fDir !== undefined) mind.direction = _fDir;
    try{ mind.refresh(); }catch(e){}
    var fb2 = $('focusBadge'); if(fb2) fb2.classList.add('hidden');
    updateFocusBadge();
    if(_fView) _mmSetViewState(_fView);   /* 立刻还原视野：之前等 40ms 才设，会先回中心再跳回去 */
    setStatus('已退出聚焦', true);
    try{ refreshInkMarks(); }catch(e){}
  }catch(e){ setStatus('退出聚焦失败', true); }
}
try{
  var _fbx = document.getElementById('focusBadge');
  if(_fbx && !_fbx._clk){ _fbx._clk = 1; _fbx.style.cursor = 'pointer'; _fbx.onclick = function(){ exitFocus(); }; }
}catch(e){}
function updateFocusBadge(){
  var fb = $('focusBadge');
  if(!fb) return;
  try{ fb.classList.toggle('hidden', !(mind && mind.isFocusMode)); }catch(e){}
}
function updateZoomLabel(){
  var z = $('zoomVal');
  if(z && mind) z.textContent = Math.round(getZoom()*100) + '%';
}

/* ===== 全局快捷键 ===== */
document.addEventListener('keydown', function(e){
  if(!mind) return;
  var t = e.target;
  /* 输入框/文本域/可编辑元素内不触发 */
  var tag = (t.tagName || '').toLowerCase();
  var inEdit = tag === 'input' || tag === 'textarea' || t.isContentEditable;
  var mod = e.ctrlKey || e.metaKey;

  if(e.key === 'Escape'){
    if(mind.isFocusMode){ exitFocus(); return; }
    return;
  }
  if(!mod || inEdit) return;

  var k = e.key.toLowerCase();
  if(k === 'e' && !e.shiftKey){ e.preventDefault(); setAllExpanded(true); return; }
  if(k === 'e' && e.shiftKey){ e.preventDefault(); setAllExpanded(false); return; }
  if(k === 'f' && e.shiftKey){
    e.preventDefault();
    $('sidebar').classList.remove('hide');
    var gf = $('globalFind'); if(gf) gf.focus();
    return;
  }
  if(k === 'f' && !e.shiftKey){
    e.preventDefault();
    if(mind.isFocusMode) exitFocus(); else focusSelected();
    return;
  }
  if(k === '0'){ e.preventDefault(); fitView(); return; }
  if(k === 'o'){ e.preventDefault(); toggleOutline(); return; }
  if(k === 'p'){ e.preventDefault(); enterPresent(); return; }
  if(k === 'm' && e.shiftKey){ e.preventDefault(); toggleMarkErr(); return; }
  if(k === 'j'){ e.preventDefault(); jumpNextTagged(); return; }
  if(k === 'm'){ e.preventDefault(); toggleMark(); return; }
  if(k === 'v' && e.shiftKey){ e.preventDefault(); pasteLinkAsChild(); return; }
  if(k === '=' || k === '+'){ e.preventDefault(); setZoom(getZoom() + 0.15); return; }
  if(k === '-'){ e.preventDefault(); setZoom(getZoom() - 0.15); return; }
});

/* 监听选中变化 → 更新焦点徽标 */
if(window.addEventListener){
  document.addEventListener('mouseup', function(){ setTimeout(updateFocusBadge, 30); }, true);
}



/* ===== 演示模式（XMind 漫游式复习）===== */
var present = { on:false, list:[], idx:0, backup:null, zoom:1, timer:null, raf:0, noteId:null, canvasTrans:'' };
var PRESENT_POS_KEY='mm_present_pos';
var CANVAS_O=10000;

function plainTopic(s){
  return String(s==null?'':s)
    .replace(/\$\$[\s\S]+?\$\$/g,'公式')
    .replace(/\$[^$\n]+?\$/g,'公式')
    .replace(/!\[[^\]]*\]\([^)]*\)/g,'图片')
    .replace(/\[\[([^\]]+)\]\]/g,'$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g,'$1')
    .replace(/#[\u4e00-\u9fa5A-Za-z0-9_\-]+/g,'')
    .replace(/\s+/g,' ').trim();
}

/* 先序遍历收集 {id, path, topic}（从根开始） */
function collectPreorder(data){
  var out = [];
  (function walk(n, path){
    if(!n) return;
    var p = path.concat([n.id]);
    out.push({ id:n.id, path:p, topic: plainTopic(n.topic) });
    var cs = n.children || [];
    for(var i=0;i<cs.length;i++) walk(cs[i], p);
  })(data.nodeData, []);
  return out;
}

/* 在节点树上按 id 查找节点对象 */
function findNodeData(root, id){
  var res=null;
  (function f(n){
    if(res||!n) return;
    if(n.id===id){ res=n; return; }
    (n.children||[]).forEach(f);
  })(root);
  return res;
}

/* ===== 拖拽 / 粘贴截图 → 图片节点 =====
   图片不再转 base64 塞进节点文本：压缩后直接存 IndexedDB 图片库，节点只留 mmimg://id 引用。
   GIF 保留原帧（不压缩），其余经 canvas 降采样转 WebP（长边 ≤1600，质量 0.85——题目截图文字仍清晰，体积约为 0.9 的三分之二）。 */
function fileToImgRef(file, cb){
  if(!/^image\//.test(file.type || '')){ setStatus('不是图片文件', true); return; }
  function store(blob, w, h){
    if(!blob){ setStatus('图片编码失败', true); return; }
    var iid = newImgId();
    imgStorePut(iid, blob, function(ok){
      if(!ok){ setStatus('图片保存失败：本地数据库不可用', true); return; }
      try{ _imgUrlCache[iid] = URL.createObjectURL(blob); }catch(e){}  /* 缓存命中，免去再读一次库 */
      cb(IMG_PREFIX + iid, w || 0, h || 0);
    });
  }
  var url = URL.createObjectURL(file);
  var img = new Image();
  img.onload = function(){
    var w = img.naturalWidth || 1, h = img.naturalHeight || 1;
    if((file.type||'') === 'image/gif'){
      /* 动图不能用 canvas（会丢帧），直接存原文件 */
      URL.revokeObjectURL(url);
      store(file, w, h);
      return;
    }
    try{
      URL.revokeObjectURL(url);
      var MAX = 1600;
      var sc = Math.min(1, MAX / Math.max(w, h));
      var c = document.createElement('canvas');
      c.width = Math.max(1, Math.round(w*sc));
      c.height = Math.max(1, Math.round(h*sc));
      var g = c.getContext('2d');
      g.fillStyle = '#ffffff';
      g.fillRect(0, 0, c.width, c.height);
      g.drawImage(img, 0, 0, c.width, c.height);
      var done = function(blob){
        if(blob){ store(blob, c.width, c.height); return; }
        var fb = dataUrlToBlob(c.toDataURL('image/webp', 0.85));
        store(fb, c.width, c.height);
      };
      if(c.toBlob) c.toBlob(done, 'image/webp', 0.85);
      else done(null);
    }catch(e){
      setStatus('图片处理失败：'+e.message, true);
    }
  };
  img.onerror = function(){ URL.revokeObjectURL(url); setStatus('图片读取失败', true); };
  img.src = url;
}
/* 兼容旧调用名（内部已改为图片库引用） */
function fileToDataUrl(file, cb){ fileToImgRef(file, cb); }
/* 在选中节点下插入一个图片节点（srcRef 为图片库引用 mmimg://id 或外链 URL）。
   targetEl 可显式指定父节点（拖放落到哪个节点、选图前记下的那个节点）；
   都没给才退回"当前选中"，再没有就挂中心主题末尾。 */
function insertImageNode(dataUrl, alt, w, h, targetEl){
  if(!mind || !mind.nodeData || !curNote){ setStatus('请先打开一篇笔记', true); return null; }
  if(filterBackup){ setStatus('过滤视图中不能加图片，取消过滤后再操作', true); return null; }
  var anchorEl = (targetEl && targetEl.nodeObj) ? targetEl : null;
  if(!anchorEl){
    var selEl0 = getSelectedEl();
    if(selEl0 && selEl0.nodeObj) anchorEl = selEl0;
  }
  var parent = mind.nodeData;
  if(anchorEl){
    var found = findNodeData(mind.nodeData, anchorEl.nodeObj.id);
    if(found) parent = found; else anchorEl = null;
  }
  if(!parent.children) parent.children = [];
  var parentName = '';
  try{ parentName = String(inlineHtml(parent.topic||'')).replace(/<[^>]*>/g,'').slice(0,14); }catch(e){ parentName=''; }
  var safeAlt = String(alt||'截图').replace(/[\]\[()]/g,'').trim() || '截图';
  var id = 'n' + Date.now().toString(36) + Math.random().toString(36).slice(2,7);
  /* 压缩后的像素尺寸仅用于等比缩到导图显示上限 340×170，避免节点内图片过宽 */
  var dw = 0, dh = 0;
  if(w && h){
    var sc = Math.min(1, 340/w, 170/h);
    dw = Math.max(40, Math.round(w*sc)); dh = Math.max(24, Math.round(h*sc));
  }
  var size = (dw && dh) ? ' ='+dw+'x'+dh : '';
  var node = { id:id, topic:'!['+safeAlt+']('+dataUrl+size+')', expanded:true, children:[] };
  parent.children.push(node);
  /* 父节点要是收起的，先展开，否则新图片藏在里头看不见 */
  try{ parent.expanded = true; }catch(e){}
  try{ mind.bus.fire('operation', {name:'addChild', obj:node}); }catch(e){}
  queueSave();
  setTimeout(function(){
    var dom = document.querySelector('#map [data-nodeid="'+id+'"]');
    if(dom){
      try{ mind.selectNode(dom); }catch(e){}
      try{ centerElInMap(dom); }catch(e2){}
    }
  }, 260);
  setStatus(anchorEl ? ('已插入图片，挂在「' + (parentName || '所选节点') + '」下面')
                     : '已插入图片（没选节点，先挂到中心主题末尾；点选节点后再插图就会挂在它下面）', true);
  return node;
}
/* 在选中节点下插入一个 Markdown 表格节点：清晰不糊、可双击编辑，替代表格截图 */
function insertTableNode(mdText){
  if(!mind || !mind.nodeData || !curNote){ setStatus('请先打开一篇笔记', true); return null; }
  if(filterBackup){ setStatus('过滤视图中不能加表格，取消过滤后再操作', true); return null; }
  var t = String(mdText||'').replace(/\r/g,'').replace(/^\s*\n+/,'').replace(/\n+\s*$/,'');
  if(!isMdTableText(t)){ setStatus('没识别到 Markdown 表格：需要至少两行以 | 开头', true); return null; }
  var parent = mind.nodeData;
  var selEl = getSelectedEl();
  if(selEl && selEl.nodeObj){
    var found = findNodeData(mind.nodeData, selEl.nodeObj.id);
    if(found) parent = found;
  }
  if(!parent.children) parent.children = [];
  var id = 'n' + Date.now().toString(36) + Math.random().toString(36).slice(2,7);
  var node = { id:id, topic:t, expanded:true, children:[] };
  var h = inlineHtml(t);
  if(h && h !== escapeHtml(t)) node.dangerouslySetInnerHTML = h;
  parent.children.push(node);
  /* 父链展开：否则插在折叠节点下时表格不可见（看起来像没插入） */
  var up = parent;
  while(up && up !== mind.nodeData){ up.expanded = true; up = up.parent; }
  try{ mind.bus.fire('operation', {name:'addChild', obj:node}); }catch(e){}
  try{ mind.refresh(); }catch(e){}      /* 不重建 DOM 的话要手动刷新页面才看得到新表格 */
  queueSave();
  setTimeout(function(){
    var dom = findNodeDom(id);
    if(dom){
      try{ mind.selectNode(dom); }catch(e){}
      try{ centerElInMap(dom); }catch(e2){}
    }
  }, 260);
  setStatus('已插入表格节点（双击可改内容）', true);
  return node;
}
/* 把剪贴板里的链接挂成选中节点的子节点：B 站链接直接换成播放器地址，
   节点文字用 [▶ 视频] 兜底，想改标题双击（或选中按 E）改名即可 */
function pasteLinkAsChild(){
  if(!mind || !mind.nodeData || !curNote){ setStatus('请先打开一篇笔记', true); return; }
  if(filterBackup){ setStatus('过滤视图中不能加节点，取消过滤后再操作', true); return; }
  if(!navigator.clipboard || !navigator.clipboard.readText){
    setStatus('当前环境读不到剪贴板（需 https 与授权），手动粘进节点即可', true); return;
  }
  navigator.clipboard.readText().then(function(txt){
    var raw = String(txt || '').trim();
    if(!raw){ setStatus('剪贴板是空的', true); return; }
    var md = raw.match(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/);
    var url = md ? md[2] : ((raw.match(/https?:\/\/[^\s<>"']+/) || [])[0] || raw);
    var bv = (raw.match(/(BV[0-9A-Za-z]{10})/) || [])[1];
    if(!/^https?:\/\//i.test(url) && !bv){ setStatus('剪贴板里没找到链接', true); return; }
    var pg = (raw.match(/[?&]p=(\d+)/i) || [])[1];
    var play = toBiliPlayer(url);
    var label = md ? md[1].replace(/[\[\]()]/g, '')
                   : (bv ? ('▶ 视频' + (pg && pg !== '1' ? ' P' + pg : '')) : '链接');
    var parent = mind.nodeData;
    var selEl = getSelectedEl();
    if(selEl && selEl.nodeObj){
      var found = findNodeData(mind.nodeData, selEl.nodeObj.id);
      if(found) parent = found;
    }
    if(!parent.children) parent.children = [];
    var id = 'n' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
    var topic = '[' + label + '](' + play + ')';
    var node = { id:id, topic:topic, expanded:true, children:[] };
    var h = inlineHtml(topic);
    if(h && h !== escapeHtml(topic)) node.dangerouslySetInnerHTML = h;
    parent.children.push(node);
    var up = parent;
    while(up && up !== mind.nodeData){ up.expanded = true; up = up.parent; }
    try{ mind.bus.fire('operation', {name:'addChild', obj:node}); }catch(e){}
    try{ mind.refresh(); }catch(e){}
    queueSave();
    setTimeout(function(){
      var dom = findNodeDom(id);
      if(dom){
        try{ mind.selectNode(dom); }catch(e){}
        try{ centerElInMap(dom); }catch(e2){}
      }
    }, 260);
    setStatus(bv ? ('已挂视频节点：' + bv + (pg && pg !== '1' ? (' · P' + pg) : '') + '（点一下就在抽屉里播）')
                 : '已挂链接节点（点一下在抽屉里打开）', true);
  }).catch(function(err){
    setStatus('读剪贴板失败：' + (err && err.message ? err.message : '未授权'), true);
  });
}
/* 节点 id 与 DOM 上 data-nodeid 的对应（库给 DOM 加了 me 前缀） */
function findNodeDom(id){
  if(!id) return null;
  return document.querySelector('#map [data-nodeid="'+id+'"]')
      || document.querySelector('#map [data-nodeid="me'+id+'"]');
}
/* 判断一段粘贴文本的形态：纯表格 / 含结构的 Markdown / 普通文字 */
function classifyPasteMarkdown(t){
  if(!t) return '';
  var ls = String(t).replace(/\r/g,'').split('\n');
  var pipe = 0, hash = 0, other = 0, i, L;
  for(i=0;i<ls.length;i++){
    L = ls[i];
    if(!L.trim()) continue;
    if(/^\s*\|/.test(L) && L.indexOf('|', L.indexOf('|')+1) >= 0) pipe++;
    else if(/^\s*#{1,6}\s+\S/.test(L)) hash++;
    else other++;
  }
  if(pipe >= 2 && other === 0 && hash === 0) return 'table';   /* 整段就是一张表 */
  if(pipe >= 2 || hash >= 1) return 'md';                       /* 标题/表格混排 → 按 Markdown 拆成子树 */
  return '';
}
/* 整段 Markdown（AI 输出那种标题+表格+列表）→ 挂成选中节点下的子树，
   而不是把原文全塞进一个节点里（那样 ### / > / --- 会裸露成文字） */
function insertMarkdownSubtree(md){
  if(!mind || !mind.nodeData || !curNote){ setStatus('请先打开一篇笔记', true); return null; }
  if(filterBackup){ setStatus('过滤视图中不能加内容，取消过滤后再操作', true); return null; }
  var parsed = null;
  try{ parsed = mdToNodeData(String(md||'').replace(/\r/g,'')); }catch(e){ parsed = null; }
  var root = parsed && parsed.nodeData;
  if(!root){ setStatus('这段内容没解析出节点', true); return null; }
  reidTree(root);
  var parent = mind.nodeData;
  var selEl = getSelectedEl();
  if(selEl && selEl.nodeObj){
    var found = findNodeData(mind.nodeData, selEl.nodeObj.id);
    if(found) parent = found;
  }
  if(!parent.children) parent.children = [];
  parent.children.push(root);
  var up = parent;
  while(up && up !== mind.nodeData){ up.expanded = true; up = up.parent; }
  root.expanded = true;
  try{ mind.bus.fire('operation', {name:'addChild', obj:root}); }catch(e){}
  try{ mind.refresh(); }catch(e){}      /* 立即重建 DOM，不用手动刷新 */
  queueSave();
  setTimeout(function(){
    var dom = findNodeDom(root.id);
    if(dom){ try{ mind.selectNode(dom); }catch(e){} try{ centerElInMap(dom); }catch(e2){} }
  }, 300);
  setStatus('已按 Markdown 生成节点树（标题/表格/列表各成节点）', true);
  return root;
}
/* mdToNodeData 生成的 id 是 n1、n2… 会与已有节点撞车 → 全部换新 */
function reidTree(n){
  if(!n) return;
  n.id = 'n' + Date.now().toString(36) + Math.random().toString(36).slice(2,7);
  var ch = n.children || [];
  for(var i=0;i<ch.length;i++) reidTree(ch[i]);
}
/* 同一次粘贴可能被多个监听重复触发：同文本 500ms 内只落一次 */
var _tblPasteTxt = '', _tblPasteTs = 0;

/* ===== 复习进度记忆（按笔记分别记录，方便一天天复习）===== */
function loadPosAll(){
  try{ return JSON.parse(localStorage.getItem(PRESENT_POS_KEY)||'{}'); }catch(e){ return {}; }
}
function getPresentPos(noteId){
  var a=loadPosAll();
  return a[noteId]||null;
}
function savePresentPos(){
  if(!present.on || !present.noteId) return;
  try{
    var a=loadPosAll();
    a[present.noteId]={ idx:present.idx, total:present.list.length, t:Date.now() };
    localStorage.setItem(PRESENT_POS_KEY, JSON.stringify(a));
  }catch(e){}
}
/* 看到最后一张 → 标记「已完成」（保留记录供统计面板展示） */
function markPresentDone(){
  if(!present.noteId) return;
  try{
    var a=loadPosAll();
    a[present.noteId]={ idx:present.list.length-1, total:present.list.length, completed:true, t:Date.now() };
    localStorage.setItem(PRESENT_POS_KEY, JSON.stringify(a));
  }catch(e){}
}
/* 删除笔记时清理进度记录 */
function removePresentPos(noteId){
  if(!noteId) return;
  try{
    var a=loadPosAll();
    if(a[noteId]){ delete a[noteId]; localStorage.setItem(PRESENT_POS_KEY, JSON.stringify(a)); }
  }catch(e){}
}

/* 取当前选中的节点元素（兼容单选 currentNode 与多选 currentNodes） */
function getSelectedEl(){
  try{
    var cn = mind.currentNodes;
    if(cn && cn.length) return cn[0];
    if(mind.currentNode) return mind.currentNode;
  }catch(e){}
  return null;
}

function enterPresent(){
  if(!mind || !mind.getData) return;
  if(present.on) return;
  var d0 = mind.getData();
  if(!d0 || !d0.nodeData) return;

  present.list = collectPreorder(d0);
  if(!present.list.length){ setStatus('没找到节点', true); return; }

  /* 起点：选中节点 → 从该节点开始；否则继续上次保存的进度 */
  var selEl = getSelectedEl();
  var startIdx = 0;
  if(selEl && selEl.nodeObj){
    for(var i=0;i<present.list.length;i++){
      if(present.list[i].id===selEl.nodeObj.id){ startIdx=i; break; }
    }
  } else if(curNote){
    var saved = getPresentPos(curNote.id);
    if(saved && saved.idx>0 && saved.idx<present.list.length){
      if(confirm('继续上次复习？\n\n上次看到第 '+(saved.idx+1)+' / '+present.list.length+' 张。\n确定=继续，取消=从第一张开始。')){
        startIdx = saved.idx;
      }
    }
  }

  present.backup = JSON.parse(JSON.stringify(d0));
  present.zoom = getZoom();
  present.noteId = curNote ? curNote.id : null;

  /* 演示期间关闭画布 CSS 过渡，相机由 requestAnimationFrame 统一驱动 */
  try{ present.canvasTrans = mind.map.style.transition; mind.map.style.transition='none'; }catch(e){}

  present.idx = startIdx;
  present.on = true;
  document.body.classList.add('present-mode');
  $('presentBar').classList.remove('hidden');
  $('presentProg').classList.remove('hidden');
  $('prTotal').textContent = present.list.length;
  try{ mind.clearSelection(); }catch(e){}
  presentGo(startIdx, true);
  setStatus('演示开始，共 '+present.list.length+' 张', true);
}

/* 当前节点面板：当前话题 + 其直接子话题（XMind 一页聚焦一个主题） */
function panelElements(item){
  var cv=mind.map;
  var hit=cv.querySelector('[data-nodeid="me'+item.id+'"]');
  var els=hit?[hit]:[];
  if(!hit) return els;
  var tops=null;
  var box=hit.parentElement;
  if(box && box.tagName==='ME-ROOT'){
    var mains=cv.querySelectorAll('me-nodes > me-main');
    var host=null;
    for(var m=0;m<mains.length;m++){ if(mains[m].children.length){ host=mains[m]; break; } }
    if(host) tops=host.querySelectorAll(':scope > me-wrapper > me-parent > me-tpc');
  } else {
    var wrapper=hit.closest('me-wrapper');
    if(wrapper){
      var ch=wrapper.querySelector(':scope > me-children');
      if(ch) tops=ch.querySelectorAll(':scope > me-wrapper > me-parent > me-tpc');
    }
  }
  if(tops) for(var i=0;i<tops.length;i++) els.push(tops[i]);
  return els;
}

/* 测话题真实包围盒：KaTeX 等不可拆行内容可能溢出 35em 的盒子，用 Range 一并测量 */
function realRect(el, cRect, sl, st){
  var r=el.getBoundingClientRect();
  var x1=r.left,y1=r.top,x2=r.right,y2=r.bottom;
  try{
    var rg=document.createRange();
    rg.selectNodeContents(el);
    var rr=rg.getBoundingClientRect();
    if(rr && rr.width){
      if(rr.left<x1)x1=rr.left;
      if(rr.top<y1)y1=rr.top;
      if(rr.right>x2)x2=rr.right;
      if(rr.bottom>y2)y2=rr.bottom;
    }
  }catch(e){}
  return { x:x1-cRect.left+sl, y:y1-cRect.top+st, w:x2-x1, h:y2-y1 };
}

/* 相机：v=缩放，(cx,cy)=视口中心对准的布局坐标 */
function applyCamera(v,cx,cy){
  var ct=mind.container, cw=ct.clientWidth, ch=ct.clientHeight;
  mind.scale(v);
  ct.scrollLeft=CANVAS_O+(cx-CANVAS_O)*v-cw/2;
  ct.scrollTop=CANVAS_O+(cy-CANVAS_O)*v-ch/2;
}
function presentRafCancel(){
  if(present.raf){ cancelAnimationFrame(present.raf); present.raf=0; }
}
function animateCamera(from,to){
  presentRafCancel();
  applyCamera(from.v,from.x,from.y);          /* 先同步到起始态，避免测量态闪一帧 */
  var dur=460, t0=performance.now();
  function ease(k){ return k<.5?2*k*k:1-Math.pow(-2*k+2,2)/2; }
  function step(t){
    var k=Math.min(1,(t-t0)/dur), e=ease(k);
    applyCamera(from.v+(to.v-from.v)*e, from.x+(to.x-from.x)*e, from.y+(to.y-from.y)*e);
    if(k<1) present.raf=requestAnimationFrame(step); else present.raf=0;
  }
  present.raf=requestAnimationFrame(step);
}

function presentCamera(item, immediate){
  var ct=mind.container, cv=mind.map;
  var cw=ct.clientWidth, ch=ct.clientHeight;
  if(!cw||!ch) return;

  /* 记录起始相机（中心用布局坐标表示，缩放过程中不漂移） */
  var fromV=mind.scaleVal||1;
  var fromCx=CANVAS_O+(ct.scrollLeft+cw/2-CANVAS_O)/fromV;
  var fromCy=CANVAS_O+(ct.scrollTop+ch/2-CANVAS_O)/fromV;

  /* 回到 1:1 测真实布局坐标 */
  cv.style.transition='none';
  mind.scale(1);
  void ct.offsetWidth;
  var cRect=ct.getBoundingClientRect(), sl=ct.scrollLeft, st=ct.scrollTop;
  var els=panelElements(item);
  var minX=1e9,minY=1e9,maxX=-1e9,maxY=-1e9,cnt=0;
  for(var i=0;i<els.length;i++){
    var rc=realRect(els[i],cRect,sl,st);
    if(rc.w<=0||rc.h<=0) continue;
    cnt++;
    if(rc.x<minX)minX=rc.x;
    if(rc.y<minY)minY=rc.y;
    if(rc.x+rc.w>maxX)maxX=rc.x+rc.w;
    if(rc.y+rc.h>maxY)maxY=rc.y+rc.h;
  }
  if(!cnt) return;
  var bw=Math.max(1,maxX-minX), bh=Math.max(1,maxY-minY);
  /* 允许充分缩小（最低 0.2），保证长公式链也完整在屏内；为演示栏预留底部空间 */
  var v=Math.min((cw-160)/bw,(ch-190)/bh);
  v=Math.max(0.2,Math.min(1.5,v));
  var px=(minX+maxX)/2, py=(minY+maxY)/2;
  var to={v:v,x:px,y:py};
  if(immediate) applyCamera(v,px,py);
  else animateCamera({v:fromV,x:fromCx,y:fromCy}, to);
  var z=$('zoomVal'); if(z) z.textContent=Math.round(v*100)+'%';
}

/* 高亮当前节点；路径与直接子节点标为上下文；其余淡化 */
function markPresentClasses(item){
  var tops=mind.map.querySelectorAll('me-tpc');
  var ctx={};
  for(var p=0;p<item.path.length;p++) ctx[item.path[p]]=1;
  var cur=findNodeData(mind.nodeData, item.id);
  if(cur && cur.children){
    for(var k=0;k<cur.children.length;k++) ctx[cur.children[k].id]=1;
  }
  for(var i=0;i<tops.length;i++){
    var dn=tops[i].dataset.nodeid ? tops[i].dataset.nodeid.slice(2) : '';
    tops[i].classList.remove('present-hit','present-ctx','present-dim');
    if(dn===item.id) tops[i].classList.add('present-hit');
    else if(ctx[dn]) tops[i].classList.add('present-ctx');
    else tops[i].classList.add('present-dim');
  }
}

function presentGo(i, immediate){
  if(!present.on) return;
  var n = present.list.length;
  if(i<0) i=0;
  if(i>n-1) i=n-1;
  present.idx = i;
  var item = present.list[i];

  /* 折叠全部，只展开到当前节点的路径（当前节点也展开，露出其直接子节点） */
  var d = mind.getData();
  (function collapse(x){
    if(!x) return;
    x.expanded = false;
    (x.children||[]).forEach(collapse);
  })(d.nodeData);
  var pathSet={};
  for(var p=0;p<item.path.length;p++) pathSet[item.path[p]]=1;
  (function expand(x){
    if(!x) return;
    if(pathSet[x.id]) x.expanded=true;
    (x.children||[]).forEach(expand);
  })(d.nodeData);

  presentRafCancel();
  mind.refresh(d);
  markPresentClasses(item);
  presentCamera(item, immediate);

  $('prIdx').textContent=i+1;
  $('prFirst').disabled=(i===0);
  $('prPrev').disabled=(i===0);
  $('prNext').disabled=(i===n-1);
  $('prLast').disabled=(i===n-1);
  $('presentProg').style.width=((i+1)/n*100).toFixed(2)+'%';

  /* 进度记忆：到达最后一张视为本轮复习完成并标记；否则保存当前位置 */
  if(i===n-1) markPresentDone();
  else savePresentPos();
}

function exitPresent(){
  if(!present.on) return;
  stopAuto();
  presentRafCancel();
  if(present.idx < present.list.length-1) savePresentPos();
  var backup=present.backup, zoom=present.zoom, canvasTrans=present.canvasTrans;
  present.on=false;
  document.body.classList.remove('present-mode');
  $('presentBar').classList.add('hidden');
  $('presentProg').classList.add('hidden');
  present.backup=null;
  present.list=[];
  present.noteId=null;

  /* 清除高亮/淡化标记，恢复画布过渡 */
  try{
    var marks=mind.map.querySelectorAll('me-tpc');
    for(var i=0;i<marks.length;i++) marks[i].classList.remove('present-hit','present-ctx','present-dim');
    mind.map.style.transition=canvasTrans||'';
  }catch(e){}

  /* 恢复完整树 */
  if(backup){ try{ mind.refresh(backup); }catch(e){} }
  mind.scale(zoom||1);
  setTimeout(fitView, 80);
  setStatus('已退出演示，复习进度已保存', true);
}

var PRESENT_SPEED_KEY='mm_present_speed';
function loadSpeed(){
  try{
    var v=localStorage.getItem(PRESENT_SPEED_KEY);
    if(v && $('prSpeed') && $('prSpeed').querySelector('option[value="'+v+'"]')) $('prSpeed').value=v;
  }catch(e){}
}
function saveSpeed(){
  try{ if($('prSpeed')) localStorage.setItem(PRESENT_SPEED_KEY, $('prSpeed').value); }catch(e){}
}
function startAuto(){
  stopAuto();
  var sp = parseFloat($('prSpeed') ? $('prSpeed').value : '1') || 1;
  var interval = Math.round(4200 / sp);
  present.timer = setInterval(function(){
    if(!present.on) return stopAuto();
    if(present.idx >= present.list.length-1) return stopAuto();
    presentGo(present.idx+1);
  }, interval);
  var b = $('prPlay'); if(b){ b.classList.add('on'); b.textContent = '暂停'; }
}
function stopAuto(){
  if(present.timer){ clearInterval(present.timer); present.timer = null; }
  var b = $('prPlay'); if(b && b.textContent === '暂停'){ b.classList.remove('on'); b.textContent = '自动'; }
}

function bindPresent(){
  function on(id, fn){ var b = $(id); if(b) b.onclick = function(e){ e.stopPropagation(); fn(); }; }
  on('btnPresent', enterPresent);
  on('prExit', exitPresent);
  on('prPrev', function(){ presentGo(present.idx-1); });
  on('prNext', function(){ presentGo(present.idx+1); });
  on('prFirst', function(){ presentGo(0); });
  on('prLast', function(){ presentGo(present.list.length-1); });
  on('prPlay', function(){ present.timer ? stopAuto() : startAuto(); });
  /* 切换速度：保存选择；自动播放中则按新间隔重启 */
  var sp = $('prSpeed');
  if(sp){
    sp.onchange = function(){
      saveSpeed();
      if(present.timer) startAuto();
    };
    loadSpeed();
  }
}

/* ===== 图片点击放大预览（Lightbox）===== */
var lbScale = 1, lbX = 0, lbY = 0, lbDragging = false, lbSX = 0, lbSY = 0;
var lbTipTimer = null;
/* 放大后底部操作提示：显示片刻自动淡出，不长期压在大图上 */
function showLightboxTip(){
  var tip = document.querySelector('#imgLightbox .lb-tip');
  if(!tip) return;
  tip.classList.remove('fade');
  if(lbTipTimer) clearTimeout(lbTipTimer);
  lbTipTimer = setTimeout(function(){ tip.classList.add('fade'); }, 2600);
}
function lbApply(){
  var img = $('lbImg');
  if(!img) return;
  img.style.transform = 'translate('+lbX+'px,'+lbY+'px) scale('+lbScale+')';
}
function lbReset(){ lbScale = 1; lbX = 0; lbY = 0; lbApply(); }
function openLightbox(src, alt){
  if(!src) return;
  var img = $('lbImg');
  if(!img) return;
  img.src = src; img.alt = alt || '';
  lbReset();
  $('imgLightbox').classList.add('show');
  showLightboxTip();
}
function closeLightbox(){
  $('imgLightbox').classList.remove('show');
  if(lbTipTimer){ clearTimeout(lbTipTimer); lbTipTimer = null; }
}

/* ===== 内嵌网页预览面板（demo）：全屏 / 右侧抽屉两种形态 =====
   抽屉形态为后续右侧笔记卡片、Anki 背诵面板预留：贴右边缘、宽度随窗口自适应、左侧导图仍可操作 */
var WV_MODE_KEY = 'mm_webview_mode';
var WV_W_KEY = 'mm_webview_w';       /* 抽屉拖拽后的宽度（px），空 = 用自适应默认值 */
function getWvMode(){ try{ return localStorage.getItem(WV_MODE_KEY) === 'dock' ? 'dock' : 'full'; }catch(e){ return 'full'; } }
function getWvW(){ var v = parseInt(localStorage.getItem(WV_W_KEY)||'', 10); return (v > 240 ? v : 0); }
/* 把记忆的宽度套到抽屉上；没有记忆就交还给 CSS 的 clamp 自适应。
   只在抽屉形态用 px 宽度，全屏形态交回 flex:1（否则 inline width 会干扰铺满 */
function applyWvWidth(){
  var modal = $('modalWeb');
  var shell = document.querySelector('#modalWeb .wv-shell');
  if(!shell) return;
  var dock = !!(modal && modal.classList.contains('dock'));
  var w = dock ? getWvW() : 0;
  if(w){
    /* 上限按视口 92% 收，避免拖到把导图完全盖住 */
    var capped = Math.min(w, Math.round(window.innerWidth * 0.92));
    shell.style.width = capped + 'px';
    shell.style.maxWidth = '92vw';
  } else {
    shell.style.width = '';
    shell.style.maxWidth = '';
  }
}
function showWvBadge(w){
  var b = $('wvWBadge'); if(!b) return;
  b.textContent = Math.round(w) + 'px · ' + Math.round(w / window.innerWidth * 100) + '%';
  b.classList.add('show');
}
function hideWvBadge(){
  var b = $('wvWBadge'); if(b) b.classList.remove('show');
}
function applyWvMode(mode){
  var m = $('modalWeb'); if(!m) return;
  m.classList.toggle('dock', mode === 'dock');
  m.classList.remove('collapsed');   /* 切换形态时总是先展开 */
  var b = $('wvDock');
  if(b){ b.textContent = mode === 'dock' ? '全屏' : '右侧抽屉'; b.title = mode === 'dock' ? '切换回全屏预览' : '切换为右侧贴边抽屉，导图仍可操作'; }
  try{ localStorage.setItem(WV_MODE_KEY, mode); }catch(e){}
  applyWvWidth();
  /* 切到抽屉形态后画布又能操作了，把底部节点操作条重新算一次（切回全屏则自动收起） */
  try{ scheduleNodeOps(); }catch(e){}
}
/* 抽屉左边缘拖拽调宽（只在 dock 形态生效）：pointer 事件，鼠标和手指同一套；
   触摸屏没有 hover，手柄在 pointer:coarse 下常显；另有「宽度」按钮切档位，比拖更稳 */
function bindWvResize(){
  var r = $('wvResizer'); if(!r || r._resizeBound) return; r._resizeBound = true;
  var drag = null;
  r.addEventListener('pointerdown', function(e){
    var modal = $('modalWeb');
    if(!modal || !modal.classList.contains('dock')) return;
    if(e.pointerType === 'mouse' && e.button !== 0) return;
    var shell = modal.querySelector('.wv-shell');
    if(!shell) return;
    e.preventDefault(); e.stopPropagation();
    try{ r.setPointerCapture(e.pointerId); }catch(err){}
    drag = { id:e.pointerId, x:e.clientX, w:shell.getBoundingClientRect().width, shell:shell, modal:modal };
    modal.classList.add('resizing');
    document.body.style.userSelect = 'none';
    showWvBadge(drag.w);
  }, { passive:false });
  r.addEventListener('pointermove', function(e){
    if(!drag || e.pointerId !== drag.id) return;
    e.preventDefault();
    /* 手柄在左边缘：手指往左 → 抽屉变宽 */
    var w = Math.round(drag.w + (drag.x - e.clientX));
    var min = 280, max = Math.round(window.innerWidth * 0.92);
    w = Math.max(min, Math.min(max, w));
    drag.shell.style.width = w + 'px';
    drag.shell.style.maxWidth = '92vw';
    showWvBadge(w);
  });
  function endDrag(e){
    if(!drag || (e && e.pointerId !== undefined && e.pointerId !== drag.id)) return;
    try{ r.releasePointerCapture(drag.id); }catch(err){}
    drag.modal.classList.remove('resizing');
    document.body.style.userSelect = '';
    hideWvBadge();
    var w = Math.round(drag.shell.getBoundingClientRect().width);
    try{ localStorage.setItem(WV_W_KEY, String(w)); }catch(err){}
    setStatus('抽屉宽度已记住：' + w + 'px（点「宽度」可切档位）', true);
    drag = null;
  }
  r.addEventListener('pointerup', endDrag);
  r.addEventListener('pointercancel', endDrag);
  r.addEventListener('dblclick', function(e){
    e.preventDefault(); e.stopPropagation();
    try{ localStorage.removeItem(WV_W_KEY); }catch(err){}
    var shell = document.querySelector('#modalWeb .wv-shell');
    if(shell){ shell.style.width = ''; shell.style.maxWidth = ''; }
    hideWvBadge();
    setStatus('已恢复自适应宽度', true);
  });
  /* 宽度档位按钮：50% → 65% → 80% → 92% → 回到 50%，平板上一按就准 */
  var wb = $('wvWidth');
  if(wb){
    wb.onclick = function(ev){
      ev.stopPropagation();
      var modal = $('modalWeb'); if(!modal) return;
      if(!modal.classList.contains('dock')) applyWvMode('dock');
      var shell = modal.querySelector('.wv-shell'); if(!shell) return;
      var steps = [0.5, 0.65, 0.8, 0.92];
      var cur = shell.getBoundingClientRect().width / window.innerWidth;
      var next = steps[0];
      for(var i=0;i<steps.length;i++){ if(cur < steps[i] - 0.04){ next = steps[i]; break; } }
      var px = Math.round(window.innerWidth * next);
      shell.style.width = px + 'px';
      shell.style.maxWidth = '92vw';
      try{ localStorage.setItem(WV_W_KEY, String(px)); }catch(err){}
      wb.textContent = '宽度 ' + Math.round(next * 100) + '%';
      setStatus('抽屉宽度 ' + Math.round(next * 100) + '%', true);
      setTimeout(function(){ wb.textContent = '宽度'; }, 1500);
    };
  }
}
function toggleWvMode(){
  var m = $('modalWeb'); if(!m) return;
  applyWvMode(m.classList.contains('dock') ? 'full' : 'dock');
}
/* 抽屉折叠：收起为右侧窄条，点窄条重新展开（仅抽屉形态可用） */
function setWvCollapsed(v){
  var m = $('modalWeb'); if(!m) return;
  if(!m.classList.contains('dock')){ m.classList.remove('collapsed'); return; }
  m.classList.toggle('collapsed', !!v);
}
/* B 站视频页禁止被 iframe 内嵌（X-Frame-Options），统一换成官方播放器地址；
   支持 /video/BVxxx、裸 BV 号、?bvid=、av 号，并保留选集 ?p= */
function toBiliPlayer(url){
  var u = String(url || '').trim();
  if(!u) return u;
  if(/player\.bilibili\.com/i.test(u)) return u;
  var m = u.match(/[\/=](BV[0-9A-Za-z]{10})(?:[\/?#&]|$)/i) || u.match(/^(BV[0-9A-Za-z]{10})$/i);
  if(m){
    var p = (u.match(/[?&]p=(\d+)/i) || [])[1] || 1;
    return 'https://player.bilibili.com/player.html?bvid=BV' + m[1].slice(2) +
           '&page=' + p + '&high_quality=1&danmaku=1&autoplay=1';
  }
  var a = u.match(/(?:[\/=]|^)av(\d+)/i);
  if(a) return 'https://player.bilibili.com/player.html?aid=' + a[1] + '&high_quality=1&danmaku=1&autoplay=1';
  return u;
}
/* B 站链接 → 第一方视频页（带登录态，可手动选 1080P）；非 B 站返回空 */
function biliPageUrl(url){
  url = String(url || '');
  var bv = (url.match(/(BV[0-9A-Za-z]{10})/i) || [])[1];
  if(!bv) return '';
  bv = 'BV' + bv.slice(2);
  var pg = (url.match(/[?&](?:page|p)=(\d+)/i) || [])[1];
  return 'https://www.bilibili.com/video/' + bv + (pg && pg !== '1' ? ('?p=' + pg) : '');
}
var wvPageUrl = '';
function openWebview(url){
  var m = $('modalWeb'), f = $('wvFrame');
  if(!m || !f) return;
  wvPageUrl = biliPageUrl(url);
  url = toBiliPlayer(url);
  $('wvUrl').textContent = url;
  f.src = url;
  m.classList.add('show');
  applyWvMode(getWvMode());
  bindWvResize();
  var hi = $('wvHi');
  if(hi){ hi.style.display = wvPageUrl ? '' : 'none'; }
  $('wvOpen').onclick = function(){ try{ window.open(url, '_blank','noopener'); }catch(e){} };
}
function closeWebview(){
  var m = $('modalWeb'), f = $('wvFrame');
  if(!m) return;
  m.classList.remove('show');
  /* 关闭即置空 src，释放外部页面的内存与进程 */
  if(f){ f.src = 'about:blank'; }
  try{ scheduleNodeOps(); }catch(e){}
  /* 焦点交还画布：在 iframe 里点过之后焦点会被它拿走，快捷键（Tab/Enter/Delete）全靠画布收 keydown */
  try{ ensureMapFocus(); }catch(e){}
}

/* ===== 卡片复习（Anki 模式）=====
   数据：./cards/yy2-english2.json —— apkg 预先转好的静态 JSON（同源取，不碰笔记库）
   排期：日粒度 SM-2 简化版。每张卡记 due(YYYY-MM-DD) / ivl(天) / ease / reps / lapses，
         状态写 localStorage：mm_srs_state_v1；卡型与新卡上限写 mm_srs_cfg_v1
   形态：右侧贴边抽屉（和网页抽屉同一套拖宽手感），左侧导图仍可操作 */
var SRS_INDEX_URL = 'cards/index.json';        /* 卡组清单：id / file / name / count */
var SRS_DEFAULT_DECK = 'yy2-english2';         /* 旧版唯一卡组，用来迁移旧进度 */
var SRS_LEGACY_KEY = 'mm_srs_state_v1';        /* 旧版单卡组的进度键，只读一次搬走 */
var SRS_CFG_KEY = 'mm_srs_cfg_v1';
var SRS_W_KEY = 'mm_srs_w';
var SRS_DECK_KEY = 'mm_srs_deck_v1';           /* 上次打开的卡组 id */
var srsDeck = null, srsQueue = [], srsCur = null, srsRevealed = false;
var srsState = null, srsCfg = null, srsToday = '', srsStartN = 0;
var srsDeckId = '', srsIndex = null;
var _srsSaveTimer = 0;
/* 每个卡组一份进度：mm_srs_state_v1::<deckId> */
function srsStateKey(id){ return SRS_LEGACY_KEY + '::' + (id || srsDeckId || 'default'); }

function srsTodayStr(){
  var d = new Date(), m = d.getMonth() + 1, dd = d.getDate();
  return d.getFullYear() + '-' + (m < 10 ? '0' : '') + m + '-' + (dd < 10 ? '0' : '') + dd;
}
function srsDayShift(n){
  var d = new Date();
  d.setHours(12, 0, 0, 0);       /* 用正午做基准，避开换日与夏令时的边界 */
  d.setDate(d.getDate() + n);
  var m = d.getMonth() + 1, dd = d.getDate();
  return d.getFullYear() + '-' + (m < 10 ? '0' : '') + m + '-' + (dd < 10 ? '0' : '') + dd;
}
function srsStateLoad(){
  var s = null, key = srsStateKey();
  try{ s = JSON.parse(localStorage.getItem(key) || 'null'); }catch(e){}
  /* 第一次进默认卡组：把旧版单卡组的进度搬过来 */
  if(!s && srsDeckId === SRS_DEFAULT_DECK){
    try{
      var old = JSON.parse(localStorage.getItem(SRS_LEGACY_KEY) || 'null');
      if(old && old.cards){ s = old; localStorage.setItem(key, JSON.stringify(old)); }
    }catch(e){}
  }
  if(!s || !s.cards) s = { v:1, cards:{}, day:'', cnt:{ new:0, rev:0 } };
  if(!s.cnt) s.cnt = { new:0, rev:0 };
  srsState = s;
  srsToday = srsTodayStr();
  if(s.day !== srsToday){ s.day = srsToday; s.cnt = { new:0, rev:0 }; }   /* 跨天重置今日计数 */
}
function srsStateSave(){
  if(_srsSaveTimer) clearTimeout(_srsSaveTimer);
  _srsSaveTimer = setTimeout(function(){
    _srsSaveTimer = 0;
    try{ localStorage.setItem(srsStateKey(), JSON.stringify(srsState)); }catch(e){}
  }, 240);
}
/* ---- 账号级同步：本地是离线缓存，登录后与服务端按 last_review 取新者合并 ---- */
var _srsPushTimer = 0, _srsPushQueue = {};
function srsPackCard(id, st){
  return {
    id: id,
    S: Math.round((st.S || 1) * 1000) / 1000,
    D: Math.round((st.D || 5) * 100) / 100,
    due: st.d || '', reps: st.r || 0, lapses: st.l || 0,
    ivl: st.i || 0, last: st.lr || ''
  };
}
function srsCloudPull(cb){
  if(!AUTH || !srsDeckId){ if(cb) cb(); return; }
  var deck = srsDeckId, url = API_BASE + '/api/srs/state?deck=' + encodeURIComponent(deck);
  apiFetch(url, { cache:'no-store' }).then(function(r){
    return r.ok ? r.json() : null;
  }).then(function(j){
    if(!j || !j.items) return;
    var push = [];
    for(var i = 0; i < j.items.length; i++){
      var it = j.items[i], lid = it.id, lc = srsState.cards[lid], ts = it.last || '';
      if(!lc || (lc.lr || '') < ts){
        /* 云端更新：直接接管（没学过的卡 r=0 也保留，排队时按 d 判断） */
        srsState.cards[lid] = { S: it.S, D: it.D, d: it.due || ts, r: it.reps || 0, l: it.lapses || 0,
                                i: it.ivl || 0, lr: ts, s: (it.reps ? 'rev' : 'new') };
      } else if((lc.lr || '') > ts){
        push.push(srsPackCard(lid, lc));      /* 本地更新：反向补上去 */
      }
    }
    if(push.length) srsCloudPush(push, deck);
    srsStateSave();
  }).catch(function(){}).then(function(){ if(cb) cb(); });
}
function srsCloudPush(items, deck){
  if(!AUTH || !items || !items.length) return;
  deck = deck || srsDeckId;
  if(!deck) return;
  for(var i = 0; i < items.length; i++) _srsPushQueue[deck + '|' + items[i].id] = items[i];
  if(_srsPushTimer) clearTimeout(_srsPushTimer);
  _srsPushTimer = setTimeout(srsCloudFlush, 1500);
}
function srsCloudFlush(){
  _srsPushTimer = 0;
  var keys = [], byDeck = {};
  for(var k in _srsPushQueue) keys.push(k);
  for(var i = 0; i < keys.length; i++){
    var it = _srsPushQueue[keys[i]], d = keys[i].split('|')[0];
    delete _srsPushQueue[keys[i]];
    (byDeck[d] = byDeck[d] || { items: [], logs: [] }).items.push(it);
  }
  for(var d in byDeck){
    (function(deck, bag){
      var logs = [];
      for(var j = 0; j < bag.items.length; j++) if(bag.items[j].log){ logs.push(bag.items[j].log); delete bag.items[j].log; }
      apiFetch(API_BASE + '/api/srs/state', {
        method:'POST', headers:{'Content-Type':'application/json'},
        body: JSON.stringify({ deck: deck, items: bag.items, logs: logs })
      }).catch(function(){});
    })(d, byDeck[d]);
  }
}
var SRS_LIM_KEY = 'mm_srs_lim_v1';   /* 复习/新学数量做成全局默认：在哪填都算数，不再被卡组配置覆盖 */
function srsLimLoad(){
  var d = { revLimit: 50, newLimit: 20 };
  try{
    var g = JSON.parse(localStorage.getItem(SRS_LIM_KEY) || 'null');
    if(g){
      if(g.revLimit != null) d.revLimit = g.revLimit;
      if(g.newLimit != null) d.newLimit = g.newLimit;
    }
  }catch(e){}
  return { revLimit: Math.max(0, parseInt(d.revLimit, 10) || 0), newLimit: Math.max(0, parseInt(d.newLimit, 10) || 0) };
}
function srsLimSave(){
  try{ localStorage.setItem(SRS_LIM_KEY, JSON.stringify({ revLimit: srsCfg.revLimit, newLimit: srsCfg.newLimit })); }catch(e){}
}
function srsCfgKey(){ return SRS_CFG_KEY + '::' + (srsDeckId || 'default'); }
function srsCfgLoad(){
  var L = srsLimLoad();                       /* 数量永远读全局设置 */
  var d = { mode:'mem', revLimit:L.revLimit, newLimit:L.newLimit };
  try{
    var r = JSON.parse(localStorage.getItem(srsCfgKey()) || 'null');
    if(r){
      if(r.mode) d.mode = r.mode;             /* 卡型仍是每个卡组各记一份 */
      if(r.revLimit != null && localStorage.getItem(SRS_LIM_KEY) == null) d.revLimit = Math.max(0, parseInt(r.revLimit, 10) || 0);
      if(r.newLimit != null && localStorage.getItem(SRS_LIM_KEY) == null) d.newLimit = Math.max(0, parseInt(r.newLimit, 10) || 0);
    }
  }catch(e){}
  srsCfg = d;
}
function srsSyncCfgInputs(){
  if($('srsRevLimit')) $('srsRevLimit').value = String(srsCfg.revLimit);
  if($('srsNewLimit')) $('srsNewLimit').value = String(srsCfg.newLimit);
}
function srsCfgSave(){ try{ localStorage.setItem(srsCfgKey(), JSON.stringify(srsCfg)); }catch(e){} }

function srsDeckEntry(id){
  var list = (srsIndex && srsIndex.decks) || [];
  for(var i = 0; i < list.length; i++) if(list[i].id === id) return list[i];
  return null;
}
/* 只读本地排期算「今日到期」，不下载卡组本体，列表才开得快 */
function srsDeckDue(id){
  var st = null;
  try{ st = JSON.parse(localStorage.getItem(srsStateKey(id)) || 'null'); }catch(e){}
  var due = 0, seen = 0, today = srsTodayStr();
  if(st && st.cards){
    for(var k in st.cards){
      var c = st.cards[k];
      if(!c || !c.s || c.s === 'new' || !c.r) continue;
      seen++;
      if(c.d && c.d <= today) due++;
    }
  }
  return { due: due, seen: seen };
}
function srsIndexLoad(cb){
  if(srsIndex){ cb(); return; }
  var xhr = new XMLHttpRequest();
  xhr.open('GET', SRS_INDEX_URL + '?v=' + Date.now(), true);
  xhr.onload = function(){
    var d = null;
    try{ d = JSON.parse(xhr.responseText); }catch(e){}
    srsIndex = (d && d.decks && d.decks.length) ? d : { decks: [] };
    cb();
  };
  xhr.onerror = function(){ srsIndex = { decks: [] }; cb(); };
  xhr.send();
}
/* 抽屉里的卡组列表：点一项进入该卡组 */
function srsShowDeckList(){
  srsDeckId = ''; srsDeck = null; srsCur = null; srsQueue = []; srsRevealed = false;
  try{ localStorage.removeItem(SRS_DECK_KEY); }catch(e){}   /* 记住「现在停在列表」 */
  var dl = $('srsDeckList'); if(!dl) return;
  $('srsCard').classList.add('hidden');
  $('srsDone').classList.add('hidden');
  $('srsShow').classList.add('hidden');
  $('srsTip').classList.add('hidden');
  $('srsGrades').classList.add('hidden');
  if($('srsLoading')) $('srsLoading').classList.add('hidden');
  if($('srsProgBar')) $('srsProgBar').style.width = '0%';
  if($('srsCounter')) $('srsCounter').textContent = '—';
  if($('srsSub')) $('srsSub').textContent = '选择卡组';
  if($('srsBack')) $('srsBack').classList.add('hidden');
  dl.classList.remove('hidden');
  dl.innerHTML = '<div class="srs-dl-hint">正在读取卡组清单…</div>';
  srsIndexLoad(function(){
    var list = (srsIndex && srsIndex.decks) || [];
    if(!list.length){
      dl.innerHTML = '<div class="srs-dl-hint">还没有卡组。<br>把导出的 JSON 放到 <code>notes/cards/</code>，并在 <code>cards/index.json</code> 里登记一行。</div>';
      return;
    }
    var h = '<div class="srs-dl-hint">选一个卡组，再选复习方式</div><div class="srs-dl">';
    for(var i = 0; i < list.length; i++){
      var d = list[i], due = srsDeckDue(d.id), id = escapeHtml(d.id || '');
      h += '<div class="srs-dl-card">' +
           '<div class="srs-dl-name">' + escapeHtml(d.name || d.id || '') + '</div>' +
           '<div class="srs-dl-meta">' + (d.count ? d.count + ' 张' : '') + (d.note ? ' · ' + escapeHtml(d.note) : '') + '</div>' +
           '<div class="srs-dl-due">今日到期 <b>' + due.due + '</b> · 已学 ' + due.seen + '</div>' +
           '<div class="srs-dl-modes">' +
             '<button class="srs-dl-mode" data-deck="' + id + '" data-mode="mem">记忆卡</button>' +
             '<button class="srs-dl-mode" data-deck="' + id + '" data-mode="spell">拼写卡</button>' +
             '<button class="srs-dl-mode" data-deck="' + id + '" data-mode="all">混合</button>' +
           '</div></div>';
    }
    dl.innerHTML = h + '</div>';
  });
}
function srsPickDeck(id, mode){
  if(!id) return;
  srsDeckId = id;
  try{ localStorage.setItem(SRS_DECK_KEY, id); }catch(e){}
  srsDeck = null;
  var dl = $('srsDeckList');
  if(dl){ dl.classList.add('hidden'); dl.innerHTML = ''; }
  srsStateLoad();
  srsCfgLoad();
  var _rvIn = $('srsRevLimit'), _nwIn = $('srsNewLimit');
  if(_rvIn && _rvIn.value !== '') srsCfg.revLimit = Math.max(0, parseInt(_rvIn.value, 10) || 0);
  if(_nwIn && _nwIn.value !== '') srsCfg.newLimit = Math.max(0, parseInt(_nwIn.value, 10) || 0);
  srsLimSave();
  if(mode) srsCfg.mode = mode;          /* 卡型跟着这次选择记进该卡组的配置 */
  srsCfgSave();
  srsSyncCfgInputs();
  srsLoadDeck(function(){ srsCloudPull(function(){ srsQueueBuild(); }); });
}
function srsLoadDeck(cb){
  if(srsDeck){ cb(); return; }
  var entry = srsDeckEntry(srsDeckId);
  var file = (entry && entry.file) ? entry.file : (srsDeckId || SRS_DEFAULT_DECK) + '.json';
  srsLoadingShow('正在加载卡组…');
  var xhr = new XMLHttpRequest();
  xhr.open('GET', 'cards/' + file + '?v=' + Date.now(), true);
  xhr.onload = function(){
    var d = null;
    if(xhr.status >= 200 && xhr.status < 300){ try{ d = JSON.parse(xhr.responseText); }catch(e){} }
    if(!d || !d.cards || !d.cards.length){
      srsLoadingShow('');
      setStatus('卡组加载失败：cards/' + file + ' 没取到或格式不对', true);
      srsShowDeckList();
      return;
    }
    srsDeck = d;
    if(!srsDeckId) srsDeckId = d.deck || SRS_DEFAULT_DECK;
    srsLoadingShow('');
    var dl0 = $('srsDeckList');
    if(dl0){ dl0.classList.add('hidden'); dl0.innerHTML = ''; }
    if(d.name && $('srsSub')) $('srsSub').textContent = d.name;
    if($('srsBack')) $('srsBack').classList.remove('hidden');
    cb();
  };
  xhr.onerror = function(){ srsLoadingShow('卡组加载失败（网络 / 部署里缺文件）'); };
  xhr.send();
}
/* 加载态单独一个元素，不能覆盖 #srsCard —— 卡面那几个 id 都在它里面 */
function srsLoadingShow(msg){
  var l = $('srsLoading'), box = $('srsCard');
  if(!l) return;
  if(msg){
    l.textContent = msg;
    l.classList.remove('hidden');
    if(box) box.classList.add('hidden');
    $('srsShow').classList.add('hidden');
    $('srsTip').classList.add('hidden');
    $('srsGrades').classList.add('hidden');
  } else {
    l.classList.add('hidden');
    l.textContent = '';
  }
}

/* 队列：到期复习卡在前（按 due 早的优先），再补今天的新卡（按 Day1→Day3 顺序，受上限约束） */
function srsQueueBuild(){
  var mode = srsCfg.mode, rev = [], fresh = [], cards = (srsDeck && srsDeck.cards) || [];
  for(var i = 0; i < cards.length; i++){
    var c = cards[i];
    if(mode === 'mem' && c.t !== 'mem') continue;
    if(mode === 'spell' && c.t !== 'spell') continue;
    var st = srsState.cards[c.id];
    if(!st || !st.s || st.s === 'new' || !st.d) fresh.push(c);
    else if(st.d <= srsToday) rev.push(c);
  }
  rev.sort(function(a, b){
    var A = srsState.cards[a.id], BB = srsState.cards[b.id];
    if(A.d !== BB.d) return A.d < BB.d ? -1 : 1;
    return (a.day || 0) - (b.day || 0);
  });
  fresh.sort(function(a, b){ return (a.day || 0) - (b.day || 0) || (a.id < b.id ? -1 : 1); });
  var lim = Math.max(0, parseInt(srsCfg.newLimit, 10) || 0);
  var rlim = Math.max(0, parseInt(srsCfg.revLimit, 10) || 0);
  srsQueue = rev.slice(0, rlim).concat(fresh.slice(0, lim));
  srsStartN = srsQueue.length;
  var dl1 = $('srsDeckList');
  if(dl1 && srsQueue.length){ dl1.classList.add('hidden'); dl1.innerHTML = ''; }
  srsCur = null;
  srsRevealed = false;
  srsNext();
}

function srsNext(){
  srsRevealed = false;
  srsCur = srsQueue.length ? srsQueue.shift() : null;
  if(!srsCur){ srsPaintDone(); return; }
  srsPaintCard();
}

function srsPaintCard(){
  var c = srsCur;
  $('srsDone').classList.add('hidden');
  $('srsCard').classList.remove('hidden');
  var tag = [c.meta || '', c.cat || ''].filter(function(x){ return !!x; }).join(' · ');
  $('srsTag').textContent = (c.t === 'spell' ? '拼写 · ' : '') + (tag || '');
  $('srsFront').textContent = c.zh || c.en || '';
  var hint = $('srsHint');
  if(c.hint){ hint.textContent = '提示：' + c.hint; hint.classList.remove('hidden'); }
  else hint.classList.add('hidden');
  var ans = $('srsAns'), diff = $('srsDiff'), inp = $('srsInput');
  ans.classList.add('hidden'); ans.innerHTML = '';
  diff.classList.add('hidden'); diff.innerHTML = '';
  inp.classList.toggle('hidden', c.t !== 'spell');
  if(c.t === 'spell'){ inp.value = ''; setTimeout(function(){ try{ inp.focus(); }catch(e){} }, 40); }
  $('srsShow').classList.toggle('hidden', c.t === 'spell');
  $('srsTip').classList.toggle('hidden', c.t !== 'spell');
  $('srsGrades').classList.add('hidden');
  var gs = $('srsGrades').children;
  for(var i = 0; i < gs.length; i++) gs[i].classList.remove('srs-rec');
  srsPaintMeta();
}

function srsReveal(){
  if(!srsCur || srsRevealed) return;
  srsRevealed = true;
  var c = srsCur, ans = $('srsAns');
  ans.textContent = c.en || '';
  if(c.t === 'spell' && c.zh){
    var ph = document.createElement('span');
    ph.className = 'srs-ph';
    ph.textContent = '中文：' + c.zh;
    ans.appendChild(ph);
  }
  ans.classList.remove('hidden');
  $('srsShow').classList.add('hidden');
  $('srsTip').classList.add('hidden');
  $('srsInput').classList.add('hidden');
  $('srsGrades').classList.remove('hidden');
  var g = $('srsGrades').querySelector('.g-good');
  if(g) g.classList.add('srs-rec');
  srsPaintMeta();
}

/* 拼写校验：只比字母/数字/连字符/撇号，忽略大小写与多余空格，逐词对齐判对错 */
function srsNorm(s){
  return String(s || '').toLowerCase()
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[^a-z0-9'\- ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}
function srsSubmitSpell(){
  if(!srsCur || srsRevealed) return;
  var c = srsCur, val = $('srsInput').value;
  if(!String(val).trim()){ srsReveal(); return; }     /* 空提交 = 看答案 */
  var at = srsNorm(c.en || '').split(' '), it = srsNorm(val).split(' ');
  var html = '', okAll = true;
  for(var i = 0; i < at.length; i++){
    var same = (i < it.length) && it[i] === at[i];
    if(!same) okAll = false;
    html += '<span class="' + (same ? 'w-ok' : 'w-bad') + '">' + escapeHtml(at[i]) + '</span> ';
  }
  if(it.length > at.length) okAll = false;
  var diff = $('srsDiff');
  diff.innerHTML = '<div class="w-ans">正确：' + html + '</div><div class="w-you">你的：' + escapeHtml(String(val)) + '</div>';
  diff.classList.remove('hidden');
  $('srsInput').classList.add('hidden');
  $('srsShow').classList.add('hidden');
  $('srsTip').classList.add('hidden');
  $('srsGrades').classList.remove('hidden');
  srsRevealed = true;
  var g = $('srsGrades').querySelector(okAll ? '.g-good' : '.g-again');
  if(g) g.classList.add('srs-rec');
  srsPaintMeta();
}

/* ===== FSRS-4.5（官方默认权重，目标留存 0.9）=====
   每张卡只存两个记忆量：S 稳定性（天）/ D 难度（1-10），到期日由 S 反算。
   评级沿用三档：again=1 / hard=2 / good=3（FSRS 的第 4 档「完全会」暂时不开放）。 */
var FSRS_W = [0.4872,1.4003,3.7145,13.8206,5.1618,1.2298,0.8975,0.031,1.6474,0.1367,1.0461,2.1072,0.0793,0.3246,1.587,0.2272,2.8755];
var FSRS_DR = 0.9, FSRS_F = 19 / 81, FSRS_DEC = -0.5, SRS_FIRST_CAP = 3;
var SRS_GROWTH_CAP = 2.2, SRS_IVL_MAX = 3650;      /* 单次最多涨到 2.2 倍、间隔封顶 10 年 */
function srsClampD(v){ return Math.max(1, Math.min(10, v)); }
function srsFsrsR(t, sv){ if(!sv || sv <= 0) return 0; return Math.pow(1 + FSRS_F * t / sv, FSRS_DEC); }
function srsFsrsIvl(sv){ return Math.max(1, Math.round(sv / FSRS_F * (Math.pow(FSRS_DR, 1 / FSRS_DEC) - 1))); }
function srsFsrsSFromIvl(i){ return Math.max(0.1, FSRS_F * Math.max(1, i) / (Math.pow(FSRS_DR, 1 / FSRS_DEC) - 1)); }
function srsDaysBetween(a, b){
  if(!a || !b) return 0;
  var t = (new Date(a + 'T12:00:00').getTime() - new Date(b + 'T12:00:00').getTime()) / 86400000;
  return Math.max(0, Math.round(t));
}

function srsGrade(g){
  if(!srsCur || !srsRevealed) return;
  var c = srsCur, id = c.id, grade = (g === 'again') ? 1 : ((g === 'hard') ? 2 : 3);
  var st = srsState.cards[id];
  if(!st) st = srsState.cards[id] = { i:0, r:0, l:0, s:'new', d:srsToday, lr:'', S:0, D:5 };
  var wasNew = (st.s === 'new') || !st.r;
  /* 老数据迁移：只有 i/e 的，把间隔反解成稳定性 S，难度按 5 起 */
  if(st.S == null){
    st.S = (st.i > 0) ? srsFsrsSFromIvl(st.i) : 0;
    if(st.D == null) st.D = 5;
  }
  var S = st.S || 0, D = srsClampD(st.D || 5);
  var S0 = S, D0 = D;                       /* 评前快照，给复习日志用 */
  var elapsed = st.lr ? srsDaysBetween(srsToday, st.lr) : 0;
  /* 同一天重复评（忘了后当场再来）没有「间隔」，按目标留存处理，不然 R=0 会把稳定性算飞 */
  var R = (S > 0 && elapsed > 0) ? srsFsrsR(elapsed, S) : FSRS_DR;
  if(!wasNew && S > 0){
    /* 记住过：先更新难度（含向「标准难度」回归），再算新的稳定性 */
    var D0 = srsClampD(FSRS_W[4] - (4 - 3) * FSRS_W[5]);
    var Dp = srsClampD(D - FSRS_W[6] * (grade - 3));
    D = srsClampD(FSRS_W[7] * D0 + (1 - FSRS_W[7]) * Dp);
    if(grade === 1){
      /* 忘了：稳定性按遗忘公式大幅回撤，而不是把 ease 磨一点 */
      S = Math.max(0.3, FSRS_W[11] * Math.pow(D, -FSRS_W[12]) * (Math.pow(S + 1, FSRS_W[13]) - 1) * Math.exp(FSRS_W[14] * (1 - R)));
      st.l = (st.l || 0) + 1;
    } else {
      S = Math.max(0.3, S * (1 + Math.exp(FSRS_W[8]) * (11 - D) * Math.pow(S, -FSRS_W[9]) * (Math.exp(FSRS_W[10] * (1 - R)) - 1)));
      S = Math.min(S, (st.S || S) * SRS_GROWTH_CAP);   /* 一次只允许涨 2.2 倍，避免长间隔滚雪球 */
    }
  } else {
    /* 第一次见这张卡：S/D 由评级直接给初值 */
    S = FSRS_W[grade - 1];
    D = srsClampD(FSRS_W[4] - (grade - 3) * FSRS_W[5]);
  }
  st.S = S; st.D = srsClampD(D); st.r = (st.r || 0) + 1; st.lr = srsToday;
  try{ delete st.e; }catch(e){}
  if(grade === 1){
    /* 忘了：今天再来（本轮第 3 张后重逢），S 已经回撤，明天到期 */
    st.i = 0; st.d = srsToday; st.s = 'rev'; st.ag = (st.ag || 0) + 1;
    if(st.ag <= 2) srsQueue.splice(Math.min(3, srsQueue.length), 0, c);
  } else {
    var ivl = Math.min(SRS_IVL_MAX, srsFsrsIvl(st.S));
    if(wasNew) ivl = Math.min(ivl, SRS_FIRST_CAP);       /* 新卡首刷压到 3 天内，词表冲刺才追得上 */
    st.i = ivl; st.d = srsDayShift(ivl); st.s = 'rev'; st.ag = 0;
  }
  srsState.cnt[wasNew ? 'new' : 'rev'] = (srsState.cnt[wasNew ? 'new' : 'rev'] || 0) + 1;
  srsStateSave();
  var _it = srsPackCard(id, st);
  /* 二期：留一条复习日志（评前 S/D → 评后 S/D），以后能用它训练自己的 FSRS 权重 */
  _it.log = { id: id, grade: grade, at: srsToday, elapsed: elapsed,
              s0: Math.round(S0 * 1000) / 1000, d0: Math.round(D0 * 100) / 100,
              s1: Math.round(st.S * 1000) / 1000, d1: Math.round(st.D * 100) / 100, ivl: st.i || 0 };
  srsCloudPush([_it]);
  srsNext();
}

function srsPaintMeta(){
  var cnt = srsState.cnt || { new:0, rev:0 };
  var lim = Math.max(0, parseInt(srsCfg.newLimit, 10) || 0);
  var rlim = Math.max(0, parseInt(srsCfg.revLimit, 10) || 0);
  var left = srsQueue.length + (srsCur ? 1 : 0);
  $('srsCounter').innerHTML = '今日 <b>' + (cnt.new + cnt.rev) + '</b> · 复习 <b>' + cnt.rev + '</b>/' + rlim +
    ' · 新学 <b>' + cnt.new + '</b>/' + lim + ' · 剩 <b>' + left + '</b>';
  var pct = srsStartN ? Math.round((srsStartN - left) / srsStartN * 100) : 0;
  $('srsProgBar').style.width = Math.max(0, Math.min(100, pct)) + '%';
}

function srsPaintDone(){
  $('srsCard').classList.add('hidden');
  $('srsShow').classList.add('hidden');
  $('srsTip').classList.add('hidden');
  $('srsGrades').classList.add('hidden');
  var tmr = srsDayShift(1), dueTmr = 0, total = 0, seen = 0;
  var cards = (srsDeck && srsDeck.cards) || [];
  for(var i = 0; i < cards.length; i++){
    var c = cards[i];
    if(srsCfg.mode === 'mem' && c.t !== 'mem') continue;
    if(srsCfg.mode === 'spell' && c.t !== 'spell') continue;
    total++;
    var st = srsState.cards[c.id];
    if(st && st.s && st.s !== 'new'){ seen++; if(st.d === tmr) dueTmr++; }
  }
  var d = $('srsDone');
  d.innerHTML = '<b>✓</b>这一轮刷完了<br><span style="font-size:12.6px">明天到期 <b style="display:inline;font-size:13px;color:var(--pri)">' +
    dueTmr + '</b> 张 · 已进排期 ' + seen + ' / ' + total + ' 张<br>明天再点「卡片」接着来，忘了的会自动重排</span>';
  d.classList.remove('hidden');
  srsPaintMeta();
}

function srsGetW(){
  var v = 0;
  try{ v = parseInt(localStorage.getItem(SRS_W_KEY) || '', 10); }catch(e){}
  return v > 260 ? v : 0;
}
function srsApplyWidth(){
  var el = $('srs'); if(!el) return;
  var w = srsGetW();
  if(w){
    el.style.width = Math.min(w, Math.round(window.innerWidth * 0.92)) + 'px';
    el.style.maxWidth = '92vw';
  } else {
    el.style.width = '';
    el.style.maxWidth = '';
  }
}
function srsShowBadge(w){
  var b = $('srsWBadge'); if(!b) return;
  b.textContent = Math.round(w) + 'px · ' + Math.round(w / window.innerWidth * 100) + '%';
  b.classList.add('show');
}
function srsBindResize(){
  var r = $('srsResizer');
  if(!r || r._bound) return;
  r._bound = true;
  var drag = null;
  r.addEventListener('pointerdown', function(e){
    if(e.pointerType === 'mouse' && e.button !== 0) return;
    var el = $('srs'); if(!el) return;
    e.preventDefault(); e.stopPropagation();
    try{ r.setPointerCapture(e.pointerId); }catch(err){}
    drag = { id:e.pointerId, x:e.clientX, w:el.getBoundingClientRect().width };
    el.classList.add('resizing');
    document.body.style.userSelect = 'none';
    srsShowBadge(drag.w);
  }, { passive:false });
  r.addEventListener('pointermove', function(e){
    if(!drag || e.pointerId !== drag.id) return;
    e.preventDefault();
    var el = $('srs'); if(!el) return;
    var w = Math.round(drag.w + (drag.x - e.clientX));
    var min = 280, max = Math.round(window.innerWidth * 0.92);
    w = Math.max(min, Math.min(max, w));
    el.style.width = w + 'px';
    el.style.maxWidth = '92vw';
    srsShowBadge(w);
  });
  function endDrag(e){
    if(!drag || (e && e.pointerId !== undefined && e.pointerId !== drag.id)) return;
    try{ r.releasePointerCapture(drag.id); }catch(err){}
    var el = $('srs');
    if(el) el.classList.remove('resizing');
    document.body.style.userSelect = '';
    var b = $('srsWBadge'); if(b) b.classList.remove('show');
    if(el){ try{ localStorage.setItem(SRS_W_KEY, String(Math.round(el.getBoundingClientRect().width))); }catch(err){} }
    drag = null;
  }
  r.addEventListener('pointerup', endDrag);
  r.addEventListener('pointercancel', endDrag);
  r.addEventListener('dblclick', function(e){
    e.preventDefault(); e.stopPropagation();
    try{ localStorage.removeItem(SRS_W_KEY); }catch(err){}
    var el = $('srs'); if(el){ el.style.width = ''; el.style.maxWidth = ''; }
    var b = $('srsWBadge'); if(b) b.classList.remove('show');
  });
}

function srsIsOpen(){ var el = $('srs'); return !!(el && el.classList.contains('open')); }
/* 面板打开且焦点在面板里（或焦点已丢到 body）时，快捷键归面板所有 */
function srsOwnsKey(){
  if(!srsIsOpen()) return false;
  var el = $('srs'), a = document.activeElement;
  return !a || a === document.body || el.contains(a);
}
function srsOpen(){
  var el = $('srs'); if(!el) return;
  if(el.classList.contains('open')) return;
  el.classList.add('open');
  document.body.classList.add('srs-open');
  srsApplyWidth();
  srsBindResize();
  if(!srsDeckId){ try{ srsDeckId = localStorage.getItem(SRS_DECK_KEY) || ''; }catch(e){} }
  srsCfgLoad();
  srsSyncCfgInputs();
  if(!srsDeckId){
    srsShowDeckList();
  } else {
    srsStateLoad();
    srsIndexLoad(function(){ srsLoadDeck(function(){ srsCloudPull(function(){ srsQueueBuild(); }); }); });
  }
  setTimeout(function(){ try{ el.focus(); }catch(e){} }, 60);
}
function srsClose(){
  if(_srsPushTimer) srsCloudFlush();
  var el = $('srs'); if(!el) return;
  el.classList.remove('open');
  document.body.classList.remove('srs-open');
  try{ el.blur(); }catch(e){}
  setStatus('已收起', true);
}

/* 面板内的键盘：空格翻面、1/2/3 评分、Esc 收起；输入框里回车提交拼写 */
function srsOnKey(e){
  if(!srsOwnsKey()) return;
  var t = e.target || {};
  var inInput = t.tagName === 'INPUT';
  if(e.key === 'Escape'){ e.preventDefault(); e.stopPropagation(); srsClose(); return; }
  if(inInput && t.id !== 'srsInput') return;      /* 顶部数量输入框不接管键盘 */
  if(inInput){
    if(e.key === 'Enter'){
      e.preventDefault(); e.stopPropagation();
      if(srsCur && !srsRevealed) srsSubmitSpell();
      else if(srsCur && srsRevealed) srsGrade('good');
    }
    return;
  }
  if(e.key === ' ' || e.key === 'Spacebar' || e.key === 'Enter'){
    if(!srsCur) return;
    e.preventDefault(); e.stopPropagation();
    if(!srsRevealed) srsReveal();
    else if(e.key === 'Enter') srsGrade('good');
    return;
  }
  if(srsCur && srsRevealed && (e.key === '1' || e.key === '2' || e.key === '3')){
    e.preventDefault(); e.stopPropagation();
    srsGrade(e.key === '1' ? 'again' : (e.key === '2' ? 'hard' : 'good'));
  }
}
document.addEventListener('keydown', srsOnKey, true);

(function srsBindUI(){
  var b = $('btnSrs');
  if(b) b.addEventListener('click', function(){ if(srsIsOpen()) srsClose(); else srsOpen(); });
  var c = $('srsClose');
  if(c) c.addEventListener('click', srsClose);
  var sh = $('srsShow');
  if(sh) sh.addEventListener('click', function(){ srsReveal(); });
  var gs = $('srsGrades');
  if(gs) gs.addEventListener('click', function(e){
    var t = e.target;
    while(t && t !== gs && !(t.getAttribute && t.getAttribute('data-g'))) t = t.parentElement;
    if(t && t.getAttribute){ var g = t.getAttribute('data-g'); if(g) srsGrade(g); }
  });
  var sb = $('srsSub');
  if(sb) sb.addEventListener('click', function(){ srsShowDeckList(); });
  var bk = $('srsBack');
  if(bk) bk.addEventListener('click', function(){ srsShowDeckList(); });
  var dlist = $('srsDeckList');
  if(dlist) dlist.addEventListener('click', function(e){
    var m = e.target.closest ? e.target.closest('[data-mode]') : null;
    if(m){ srsPickDeck(m.getAttribute('data-deck'), m.getAttribute('data-mode')); return; }
    var t = e.target.closest ? e.target.closest('[data-deck]') : null;
    if(t) srsPickDeck(t.getAttribute('data-deck'));
  });
  function srsCfgChanged(){
    srsCfg.revLimit = Math.max(0, parseInt($('srsRevLimit').value, 10) || 0);
    srsCfg.newLimit = Math.max(0, parseInt($('srsNewLimit').value, 10) || 0);
    srsLimSave();          /* 立刻写全局，选卡组时不会再被盖回默认 */
    srsCfgSave();
    if(srsDeck && srsState) srsQueueBuild();
  }
  var rv = $('srsRevLimit'); if(rv){ rv.addEventListener('input', srsCfgChanged); rv.addEventListener('change', srsCfgChanged); }
  var nw = $('srsNewLimit'); if(nw){ nw.addEventListener('input', srsCfgChanged); nw.addEventListener('change', srsCfgChanged); }
})();
/* 图片节点：第一下只负责「选中节点」（不然单图节点根本点不出操作条），选中后再点同一张图才放大。
   pointerdown 捕获阶段判断当时是否已选中；click 兜底合成点击。 */
document.addEventListener('pointerdown', function(e){
  var t = e.target;
  if(!t || t.tagName !== 'IMG') return;
  var nodeEl = t.closest ? t.closest('me-tpc') : null;
  if(nodeEl && !nodeEl.classList.contains('selected')){ t.__mmFirstTap = true; return; }   /* 交给库去选中节点 */
  /* 手指按下不算点击：交给后面的 click 兜底（滑动时浏览器不会生成 click，才不会「一滑就弹大图」） */
  if(e.pointerType === 'touch') return;
  var lb = $('imgLightbox');
  if(lb && lb.classList.contains('show') && lb.contains(t)) return; /* 预览中的大图拖拽不受影响 */
  var src = t.getAttribute('src') || '';
  var mmid = t.getAttribute('data-mmimg') || '';
  if(mmid && !_imgUrlCache[mmid]){ mmImgSrc(mmid); return; }  /* 图片还没从库里读出来，先触发加载 */
  if(src && (src.indexOf('data:image')===0 || src.indexOf('blob:')===0 || src.indexOf('mmimg://')===0 || /^https?:\/\//.test(src))){
    e.preventDefault(); e.stopImmediatePropagation();
    openLightbox(src, t.getAttribute('alt'));
  }
}, true);
/* click 兜底（合成点击等场景）：第一次点只选中，不再弹大图 */
document.addEventListener('click', function(e){
  var t = e.target;
  if(!t || t.tagName !== 'IMG') return;
  if(t.__mmFirstTap){ t.__mmFirstTap = false; return; }
  var lb = $('imgLightbox');
  if(lb && lb.classList.contains('show') && lb.contains(t)) return;
  var src = t.getAttribute('src') || '';
  var mmid = t.getAttribute('data-mmimg') || '';
  if(mmid && !_imgUrlCache[mmid]){ mmImgSrc(mmid); return; }
  if(src && (src.indexOf('data:image')===0 || src.indexOf('blob:')===0 || src.indexOf('mmimg://')===0 || /^https?:\/\//.test(src))){
    e.preventDefault(); e.stopImmediatePropagation();
    openLightbox(src, t.getAttribute('alt'));
  }
}, true);
/* 外链点击 → 内嵌预览面板（抽屉 / 全屏，按记忆的模式）；内部笔记链接 data-note 不受影响
   注意：这里必须无条件 preventDefault —— 节点里的 <a> 带 target="_blank"，
   只要有一次没拦，浏览器就会再开一个新标签页（旧版"第一下只选中"分支就是漏拦的那次）。 */
document.addEventListener('click', function(e){
  var a = e.target.closest && e.target.closest('a[href]');
  if(!a) return;
  var href = a.getAttribute('href') || '';
  if(!/^https?:\/\//i.test(href)) return;
  if(a.hasAttribute('data-note')) return;
  e.preventDefault();
  e.stopImmediatePropagation();
  openWebview(href);
}, true);
/* 内嵌面板按钮与遮罩关闭 */
(function(){
  var m = $('modalWeb'); if(!m) return;
  $('wvClose').onclick = closeWebview;
  var dockBtn = $('wvDock'); if(dockBtn) dockBtn.onclick = function(e){ e.stopPropagation(); toggleWvMode(); };
  var cBtn = $('wvCollapse'); if(cBtn) cBtn.onclick = function(e){ e.stopPropagation(); setWvCollapsed(true); };
  var hiBtn = $('wvHi'); if(hiBtn) hiBtn.onclick = function(e){
    e.stopPropagation();
    if(wvPageUrl) window.open(wvPageUrl, '_blank', 'noopener');
  };
  var rBtn = $('wvReopen'); if(rBtn) rBtn.onclick = function(e){ e.stopPropagation(); setWvCollapsed(false); };
  bindWvResize();                       /* 拖拽调宽手柄：初始化就绑好，不依赖先打开过一次 */
  window.addEventListener('resize', function(){
    /* 窗口变窄时把记忆宽度收进 92vw，避免抽屉盖住整个导图 */
    if($('modalWeb') && $('modalWeb').classList.contains('dock')) applyWvWidth();
  });
  m.addEventListener('click', function(e){ if(e.target===m) closeWebview(); });
})();
/* Lightbox 内部交互 */
(function(){
  var lb = $('imgLightbox'), img = $('lbImg');
  if(!lb || !img) return;
  $('lbClose').onclick = closeLightbox;
  $('lbMask').onclick = closeLightbox;
  lb.addEventListener('wheel', function(e){
    if(!lb.classList.contains('show')) return;
    e.preventDefault();
    var d = e.deltaY < 0 ? 1.15 : 1/1.15;
    lbScale = Math.min(6, Math.max(0.5, lbScale*d));
    lbApply();
  }, { passive:false });
  img.addEventListener('dblclick', function(){ lbReset(); });
  img.addEventListener('pointerdown', function(e){
    lbDragging = true; lbSX = e.clientX - lbX; lbSY = e.clientY - lbY;
    img.classList.add('drag');
    try{ img.setPointerCapture(e.pointerId); }catch(err){}
  });
  img.addEventListener('pointermove', function(e){
    if(!lbDragging) return;
    lbX = e.clientX - lbSX; lbY = e.clientY - lbSY;
    lbApply();
  });
  img.addEventListener('pointerup', function(){ lbDragging = false; img.classList.remove('drag'); });
  img.addEventListener('pointercancel', function(){ lbDragging = false; img.classList.remove('drag'); });
})();
/* Esc 关闭 Lightbox / 内嵌面板（优先于演示模式退出） */
document.addEventListener('keydown', function(e){
  if(e.key !== 'Escape') return;
  var lb = $('imgLightbox');
  if(lb && lb.classList.contains('show')){
    e.preventDefault(); e.stopImmediatePropagation();
    closeLightbox();
    return;
  }
  var wv = $('modalWeb');
  if(wv && wv.classList.contains('show')){
    e.preventDefault(); e.stopImmediatePropagation();
    closeWebview();
    return;
  }
  /* 最后：全屏状态用 Esc 退出（板端没有 Esc，用右下角那颗 ⛶ 再点一次） */
  if(document.body.classList.contains('fs-on')){
    e.preventDefault(); e.stopImmediatePropagation();
    exitFs();
  }
}, true);

/* 演示模式键盘（捕获阶段，优先于库的快捷键） */
document.addEventListener('keydown', function(e){
  if(!present.on || !mind) return;
  var handled = true;
  if(e.key === 'Escape') exitPresent();
  else if(e.key === 'ArrowRight' || e.key === ' ' || e.key === 'PageDown') presentGo(present.idx+1);
  else if(e.key === 'ArrowLeft' || e.key === 'PageUp') presentGo(present.idx-1);
  else if(e.key === 'Home') presentGo(0);
  else if(e.key === 'End') presentGo(present.list.length-1);
  else handled = false;
  if(handled){ e.preventDefault(); e.stopPropagation(); }
}, true);

/* ===== 重点标记 ===== */
function pickTargetNodes(){
  if(!mind) return [];
  var els = (mind.currentNodes && mind.currentNodes.length) ? mind.currentNodes
          : (mind.currentNode ? [mind.currentNode] : []);
  var out = [], seen = {};
  for(var i=0;i<els.length;i++){
    var o = els[i] && els[i].nodeObj;
    if(o && !seen[o.id]){ seen[o.id] = 1; out.push(o); }
  }
  return out;
}
/* 多选后重绘会丢选中：按 id 重新选回来，多选就还原成多选 */
function reselectByIds(ids){
  if(!ids || !ids.length) return;
  setTimeout(function(){
    var els = [];
    for(var i=0;i<ids.length;i++){
      var el = document.querySelector('#map [data-nodeid="'+ids[i]+'"]');
      if(el) els.push(el);
    }
    if(!els.length) return;
    try{
      if(els.length === 1 && mind.selectNode) mind.selectNode(els[0]);
      else if(mind.selectNodes) mind.selectNodes(els);
    }catch(e){}
    mselRefresh();
  }, 70);
}
/* 批量开关一个标签（重点/易错等）：全都有 → 全部取消；否则全部加上 */
function batchToggleTag(objs, t){
  if(filterActive()){ setStatus('过滤视图中不能改标签，点顶部「过滤」徽标取消后再操作', true); return; }
  if(!objs || !objs.length){ setStatus('请先点选一个节点', true); return; }
  var allOn = true;
  for(var k=0;k<objs.length;k++){ if((objs[k].tags||[]).indexOf(t) < 0){ allOn = false; break; } }
  var on = !allOn, c = TAG_COLORS[t], ids = [];
  for(var j=0;j<objs.length;j++){
    var o = objs[j], arr = (o.tags||[]).slice(), i = arr.indexOf(t);
    if(on && i < 0) arr.push(t);
    if(!on && i >= 0) arr.splice(i,1);
    if(arr.length) o.tags = arr; else delete o.tags;
    if(c){
      if(on) o.style = { background:c[0], color:c[1], fontWeight:'600' };
      else if(o.style && o.style.background === c[0]) delete o.style;
    }
    ids.push('me' + o.id);
  }
  queueSave();
  refreshWithTags(null);
  reselectByIds(ids);
  setStatus((on ? '已标记「' : '已取消「') + t + '」 × ' + objs.length, false);
}
function pickTargetNode(){
  var a = pickTargetNodes();
  return a.length ? a[0] : null;
}
/* 固定标签分类（重点/易错一键标记，颜色区分；其他标签走面板） */
var TAG_COLORS = { '重点':['#fef3c7','#92400e'], '易错':['#dbeafe','#1e3a8a'] };
/* 改完标签后重建视图：先把 tags 并进 dangerouslySetInnerHTML 再 refresh，
   这样节点高度在布局测量时就已包含标签行（否则标签是布局后追加的，
   连线会停在旧高度、穿过文字）；refresh 重建 DOM 会丢选中，按 id 恢复 */
function refreshWithTags(selId){
  if(!mind || !mind.refresh) return;
  try{ applyInlineHtml(mind); }catch(e){}
  try{ mind.refresh(); }catch(e){ return; }
  if(selId){
    setTimeout(function(){
      var el = document.querySelector('#map [data-nodeid="'+selId+'"]');
      if(el && mind.selectNode){ try{ mind.selectNode(el); }catch(e){} }
    }, 60);
  }
}
function toggleTagQuick(nodeObj, t){
  if(filterActive()){ setStatus('过滤视图中不能改标签，点顶部「过滤」徽标取消后再操作', true); return; }
  var arr = (nodeObj.tags || []).slice();
  var i = arr.indexOf(t);
  if(i>=0){ arr.splice(i,1); } else { arr.push(t); }
  if(arr.length) nodeObj.tags = arr; else delete nodeObj.tags;
  var has = arr.indexOf(t) >= 0;
  var c = TAG_COLORS[t];
  if(c){
    if(has){
      nodeObj.style = { background:c[0], color:c[1], fontWeight:'600' };
    } else {
      if(nodeObj.style && nodeObj.style.background === c[0]) delete nodeObj.style;
    }
  }
  queueSave();
  refreshWithTags('me' + nodeObj.id);
  setStatus(has ? '已标记「'+t+'」' : '已取消「'+t+'」', true);
}
function toggleMark(){
  var objs = pickTargetNodes();
  if(!objs.length){ setStatus('请先点选一个节点', true); return; }
  /* 兼容旧数据：老的重点标记是 style.background=#fef3c7（无 tags） */
  var legacy = objs[0].style && objs[0].style.background === '#fef3c7' && ((objs[0].tags||[]).indexOf('重点') < 0);
  if(legacy && objs.length === 1){
    delete objs[0].style;
    queueSave();
    if(mind && mind.refresh) mind.refresh();
    setStatus('已取消重点', true);
    return;
  }
  batchToggleTag(objs, '重点');
}
function toggleMarkErr(){
  var objs = pickTargetNodes();
  if(!objs.length){ setStatus('请先点选一个节点', true); return; }
  batchToggleTag(objs, '易错');
}

/* ===== 节点自定义标签 ===== */
var PRESET_TAGS = ['定义','不熟','重点','易错','公式','结论','真题','背诵','扩展'];
var CUSTOM_TAGS_KEY = 'mm_tags_custom';
var tagTargetNode = null;
var tagTargetNodes = null;   /* 多选时同时作用于多个节点 */

/* ===== 标签分两层：标记 mark（短词，参与过滤/跳转）与附注 note（长句，只做助记） ===== */
var MARK_EXTRA_KEY = 'mm_tags_mark';   /* 用户显式升为标记的自定义标签 */
function getMarkExtras(){
  try{ var a = JSON.parse(localStorage.getItem(MARK_EXTRA_KEY)||'[]'); return Array.isArray(a)?a:[]; }catch(e){ return []; }
}
function setMarkExtras(a){ try{ localStorage.setItem(MARK_EXTRA_KEY, JSON.stringify(a)); }catch(e){} }
function addMarkExtra(t){
  t = String(t||'').trim(); if(!t) return;
  var a = getMarkExtras();
  if(a.indexOf(t) < 0){ a.push(t); setMarkExtras(a); }
  unhideTag(t);
}
function removeMarkExtra(t){
  var a = getMarkExtras(), i = a.indexOf(t);
  if(i >= 0){ a.splice(i,1); setMarkExtras(a); }
}
/* 标记集合 = 9 个预设 + 用户升为标记的自定义标签 */
function markTagSet(){
  var set = {};
  for(var i=0;i<PRESET_TAGS.length;i++) set[PRESET_TAGS[i]] = 1;
  var ex = getMarkExtras();
  for(var j=0;j<ex.length;j++) set[ex[j]] = 1;
  return set;
}
function isMarkTag(t){ if(!t) return false; return !!markTagSet()[t]; }
/* 短词（≤4 字、无标点）自动当标记 */
function isShortMark(t){
  var v = String(t||'').replace(/\s+/g,'');
  if(!v || v.length > 4) return false;
  if(/[\u3000-\u303f\uff00-\uffef]/.test(v)) return false;
  if(/[.,;:!?()\[\]\u0027\u0022-]/.test(v)) return false;
  return true;
}
function markTagOptions(){
  var set = markTagSet(), h = getHiddenTags();
  return Object.keys(set).filter(function(t){ return h.indexOf(t) < 0; });
}
/* 附注 = 自定义标签里不属于标记集合的那些 */
function noteTagOptions(){
  var cs = getCustomTags(), h = getHiddenTags(), out = [], set = markTagSet();
  for(var i=0;i<cs.length;i++){ var t = cs[i]; if(!set[t] && h.indexOf(t) < 0) out.push(t); }
  return out;
}

function getCustomTags(){
  try{ var a = JSON.parse(localStorage.getItem(CUSTOM_TAGS_KEY)||'[]'); return Array.isArray(a)?a:[]; }catch(e){ return []; }
}
function addCustomTag(t){
  t = String(t||'').trim();
  if(!t) return;
  var a = getCustomTags();
  if(a.indexOf(t) < 0){ a.push(t); try{ localStorage.setItem(CUSTOM_TAGS_KEY, JSON.stringify(a)); }catch(e){} }
  unhideTag(t);   /* 重新添加曾被删掉的标签时解除隐藏 */
  if(isShortMark(t)) addMarkExtra(t);   /* 短词自动当标记，长句留作附注 */
}
/* 被删掉的标签（预设标签删不掉常量，只能隐藏；自定义标签直接移除） */
var HIDDEN_TAGS_KEY = 'mm_tags_hidden';
function getHiddenTags(){
  try{ var a = JSON.parse(localStorage.getItem(HIDDEN_TAGS_KEY)||'[]'); return Array.isArray(a)?a:[]; }catch(e){ return []; }
}
function setHiddenTags(a){
  try{ localStorage.setItem(HIDDEN_TAGS_KEY, JSON.stringify(a)); }catch(e){}
}
function hideTag(t){
  var a = getHiddenTags();
  if(a.indexOf(t) < 0){ a.push(t); setHiddenTags(a); }
}
function unhideTag(t){
  var a = getHiddenTags(), i = a.indexOf(t);
  if(i >= 0){ a.splice(i,1); setHiddenTags(a); }
}
function removeCustomTag(t){
  var a = getCustomTags(), i = a.indexOf(t);
  if(i >= 0){ a.splice(i,1); try{ localStorage.setItem(CUSTOM_TAGS_KEY, JSON.stringify(a)); }catch(e){} }
}
/* 删除一个标签：清掉当前笔记所有节点上的它，再从可选列表里去掉 */
function deleteTagEverywhere(t){
  if(filterActive()){ setStatus('过滤视图中不能删标签，先点顶部徽标取消过滤', true); return 0; }
  if(!mind || !mind.nodeData) return 0;
  var n = 0;
  (function walk(x){
    if(!x) return;
    if(x.tags && x.tags.length){
      var i = x.tags.indexOf(t);
      while(i >= 0){ x.tags.splice(i,1); n++; i = x.tags.indexOf(t); }
      if(!x.tags.length) delete x.tags;
    }
    (x.children||[]).forEach(walk);
  })(mind.nodeData);
  removeCustomTag(t);
  hideTag(t);            /* 预设标签是常量，删不掉，只能隐藏起来不再出现在选项里 */
  queueSave();
  try{ applyInlineHtml(mind); }catch(e){}
  try{ mind.refresh(); }catch(e){}
  scheduleTagDeco();
  return n;
}
function allTagOptions(){
  var set = {};
  for(var i=0;i<PRESET_TAGS.length;i++) set[PRESET_TAGS[i]]=1;
  var cs = getCustomTags();
  for(var j=0;j<cs.length;j++) set[cs[j]]=1;
  var hidden = getHiddenTags();
  return Object.keys(set).filter(function(t){ return hidden.indexOf(t) < 0; });
}
function openTagModal(){
  if(!mind) return;
  var arr = pickTargetNodes();
  /* 不强制先选节点：没选中时也能打开面板，直接用下半部分的「按标签过滤」 */
  tagTargetNodes = arr;
  tagTargetNode = arr.length ? arr[0] : null;
  document.getElementById('tag-node-topic').textContent = !arr.length
    ? '（未选中节点：可直接用下方「按标记过滤」；想打标记请先在导图上点一个节点）'
    : (arr.length > 1 ? '已选 '+arr.length+' 个节点：点标签会同时应用到全部'
                      : String(arr[0].topic||'').slice(0,60));
  document.getElementById('tag-msg').textContent = '';
  renderTagChips();
  renderTagFilter();
  document.getElementById('modalTag').classList.add('show');
  setTimeout(function(){ var inp = document.getElementById('tag-new'); if(inp) inp.focus(); }, 50);
}
/* 多选时：只有全部选中节点都有的标签才算「已选」 */
function tagChipOn(t){
  var arr = tagTargetNodes || (tagTargetNode ? [tagTargetNode] : []);
  if(!arr.length) return false;
  for(var i=0;i<arr.length;i++){ if((arr[i].tags||[]).indexOf(t) < 0) return false; }
  return true;
}
function applyTagToTargets(t){
  var arr = tagTargetNodes || (tagTargetNode ? [tagTargetNode] : []);
  if(!arr.length){ $('tag-msg').textContent = '请先选择节点'; return; }
  if(arr.length === 1){ toggleNodeTag(arr[0], t); return; }
  batchToggleTag(arr, t);
}
function renderTagChips(){
  var opts = markTagOptions();
  var h = '';
  for(var i=0;i<opts.length;i++){
    var t = opts[i];
    h += '<span class="tag-chip'+(tagChipOn(t)?' on':'')+'" data-tag="'+escapeHtml(t)+'">'+escapeHtml(t)+'<i class="tag-x" data-del="'+escapeHtml(t)+'" title="删除这个标签">✕</i></span>';
  }
  h += '<span class="tag-chip tag-add" id="tagChipAdd" title="添加一个自定义标记">＋</span>';
  document.getElementById('tag-chips').innerHTML = h;
  var addBtn = document.getElementById('tagChipAdd');
  if(addBtn) addBtn.onclick = function(){ var inp = document.getElementById('tag-new'); if(inp) inp.focus(); };
  var chips = document.getElementById('tag-chips').querySelectorAll('.tag-chip');
  for(var k=0;k<chips.length;k++){
    (function(el){
      el.onclick = function(ev){
        var delBtn = ev.target && ev.target.classList && ev.target.classList.contains('tag-x') ? ev.target : null;
        if(delBtn){
          ev.stopPropagation();
          var t2 = delBtn.getAttribute('data-del');
          if(!confirm('删除标签「'+t2+'」？\n会从当前笔记所有节点上移除这个标签，之后选项里也不再出现。')){
            return;
          }
          var cnt = deleteTagEverywhere(t2);
          renderTagChips(); renderTagFilter();
          document.getElementById('tag-msg').textContent = '已删除标签「'+t2+'」，从 '+cnt+' 处移除';
          setStatus('已删除标签「'+t2+'」', true);
          return;
        }
        applyTagToTargets(el.getAttribute('data-tag'));
        renderTagChips();
      };
    })(chips[k]);
  }
  renderTagNotes();
}
/* 附注区：默认折叠，点 ↗ 升为标记，点 ✕ 从本篇移除 */
function renderTagNotes(){
  var wrap = document.getElementById('tag-notes-wrap');
  var box = document.getElementById('tag-notes');
  if(!wrap || !box) return;
  var notes = noteTagOptions();
  if(!notes.length){ wrap.style.display = 'none'; box.innerHTML = ''; return; }
  wrap.style.display = 'block';
  var h = '';
  for(var i=0;i<notes.length;i++){
    var t = notes[i];
    h += '<span class="tag-chip note" data-tag="'+escapeHtml(t)+'" title="点一下给节点加/去这个附注">'+escapeHtml(t)
       + '<i class="tag-up" data-up="'+escapeHtml(t)+'" title="升为标记：参与过滤和「下一标记」跳转">↑</i>'
       + '<i class="tag-x" data-del2="'+escapeHtml(t)+'" title="从本篇所有节点移除">✕</i></span>';
  }
  box.innerHTML = h;
  var els = box.querySelectorAll('.tag-chip');
  for(var k=0;k<els.length;k++){
    (function(el){
      el.onclick = function(ev){
        var tg = el.getAttribute('data-tag');
        var up = ev.target.getAttribute && ev.target.getAttribute('data-up');
        var dl = ev.target.getAttribute && ev.target.getAttribute('data-del2');
        if(up){
          ev.stopPropagation();
          addMarkExtra(up); removeCustomTag(up);
          renderTagChips(); renderTagNotes(); renderTagFilter();
          document.getElementById('tag-msg').textContent = '已把「'+up+'」升为标记，现在可以过滤和跳转了';
          return;
        }
        if(dl){
          ev.stopPropagation();
          if(!confirm('删除附注「'+dl+'」？\n会从当前笔记所有节点上移除。')) return;
          var cnt = deleteTagEverywhere(dl);
          renderTagChips(); renderTagNotes(); renderTagFilter();
          document.getElementById('tag-msg').textContent = '已删除附注「'+dl+'」，从 '+cnt+' 处移除';
          return;
        }
        applyTagToTargets(tg);
        renderTagChips(); renderTagNotes();
      };
    })(els[k]);
  }
  var cntEl = document.getElementById('tagNotesCount');
  if(cntEl) cntEl.textContent = '共 '+notes.length+' 条';
  var head = document.getElementById('tagNotesHead');
  if(head && !head._bd){
    head._bd = true;
    head.onclick = function(){
      var b = document.getElementById('tag-notes');
      var shown = b.style.display !== 'none';
      b.style.display = shown ? 'none' : 'block';
      head.firstChild.textContent = shown ? '▸ 本篇附注 ' : '▾ 本篇附注 ';
    };
  }
}
function toggleNodeTag(nodeObj, t){
  if(!nodeObj) return;
  if(filterActive()){ setStatus('过滤视图中不能改标签，点顶部「过滤」徽标取消后再操作', true); return; }
  var arr = (nodeObj.tags || []).slice();
  var i = arr.indexOf(t);
  if(i>=0) arr.splice(i,1); else arr.push(t);
  if(arr.length) nodeObj.tags = arr; else delete nodeObj.tags;
  queueSave();
  if(mind && mind.refresh){
    var selId = 'me' + nodeObj.id;
    applyInlineHtml(mind);
    mind.refresh();
    setTimeout(function(){
      var el = document.querySelector('#map [data-nodeid="'+selId+'"]');
      if(el && mind.selectNode){ try{ mind.selectNode(el); }catch(e){} }
    }, 60);
  }
  setStatus(nodeObj.tags && nodeObj.tags.length ? '已打标签：'+nodeObj.tags.join('、') : '已移除标签「'+t+'」', true);
}
/* 节点标签徽标注入：监听 me-nodes 重建，refresh/展开/初始化后自动补徽标
   标签不再显示在导图节点上（改到大纲 / 统计面板里查看），此处只负责清理旧徽标 */
var tagObs = null, tagDecoTimer = null, TAG_MAP_BADGE = false;
/* 连线重绘：库的连线是 SVG，按绘制那一刻的节点盒尺寸算好坐标；
   之后节点尺寸再变（补标签、字体/KateX 字形换挡、图片解码）连线就停在旧位置，
   表现为线穿过文字、必须折叠再展开才恢复。这里只在尺寸真变了时调库的 linkDiv()
   重画连线——不重建 DOM，不动选中态，不跳镜头。 */
var _linkTimer = null;
function scheduleLinkRedraw(){
  if(_linkTimer) return;
  _linkTimer = setTimeout(function(){
    _linkTimer = null;
    try{ if(mind && typeof mind.linkDiv === 'function') mind.linkDiv(); }catch(e){}
  }, 60);
}
/* 尺寸监听：任何 me-tpc 尺寸变化（标签补上、公式字形换挡）→ 重画连线。
   注意两点，否则会和「连线重绘 → DOM 变动 → 装饰 → 重挂观察器」形成死循环：
   ① 观察器建一次复用，只有节点元素换了才重挂；
   ② observe() 会立刻回调一次，这一轮跳过。 */
var _tpcRO = null, _tpcROSkip = 0, _tpcObserved = [];
function attachSizeObserver(){
  try{
    if(typeof ResizeObserver !== 'function') return;
    var tps = document.querySelectorAll('#map me-tpc');
    var same = tps.length === _tpcObserved.length;
    for(var i=0; same && i<tps.length; i++) if(tps[i] !== _tpcObserved[i]) same = false;
    if(same && _tpcRO) return;
    if(!_tpcRO){
      _tpcRO = new ResizeObserver(function(){
        if(_tpcROSkip > 0){ _tpcROSkip--; return; }
        scheduleLinkRedraw();
      });
    }
    _tpcRO.disconnect();
    _tpcROSkip = 1;
    for(var j=0;j<tps.length;j++) _tpcRO.observe(tps[j]);
    _tpcObserved = [].slice.call(tps);
  }catch(e){}
}
function attachTagDeco(){
  try{
    if(tagObs){ try{ tagObs.disconnect(); }catch(e){} tagObs = null; }
    decorateNodeTags();
    attachSizeObserver();
    var nodesEl = document.querySelector('#map me-nodes');
    if(!nodesEl) return;
    tagObs = new MutationObserver(function(){ scheduleTagDeco(); });
    tagObs.observe(nodesEl, { childList:true, subtree:true });
  }catch(e){}
}
function scheduleTagDeco(){
  if(tagDecoTimer) clearTimeout(tagDecoTimer);
  tagDecoTimer = setTimeout(decorateNodeTags, 120);
}
function decorateNodeTags(){
  if(tagDecoTimer){ clearTimeout(tagDecoTimer); tagDecoTimer = null; }
  if(tagObs){ try{ tagObs.disconnect(); }catch(e){} }
  var _tagsAppended = false;
  try{
    if(!mind || !mind.nodeData) return;
    var mapEl = document.getElementById('map'); if(!mapEl) return;
    var tagsBy = {};
    (function walk(n){
      if(!n) return;
      if(n.tags && n.tags.length) tagsBy[n.id] = n.tags.slice();
      (n.children||[]).forEach(walk);
    })(mind.nodeData);
    var tps = mapEl.querySelectorAll('me-tpc');
    for(var i=0;i<tps.length;i++){
      var no = tps[i].nodeObj;
      var arr = TAG_MAP_BADGE && (no && no.id) ? tagsBy[no.id] : null;
      var old = tps[i].querySelector('.nd-tags');
      if(old) old.remove();
      /* 防御：清掉正文里散落的旧徽标（不在 .nd-tags 容器内的 .nd-tag） */
      var stray = tps[i].querySelectorAll('.nd-tag');
      for(var s=0;s<stray.length;s++){ if(!stray[s].closest('.nd-tags')) stray[s].remove(); }
      /* 库的 ge() 在有 dangerouslySetInnerHTML 时直接 return，不会渲染 .tags
         → 含公式 / 图片 / Markdown 表格 / 链接的节点标签会被库吞掉。
         这里按 nodeObj（缺失时退回 data-nodeid）自己补一个 .tags，标签与内容不再互斥 */
      var nid = (no && no.id) || (tps[i].dataset && tps[i].dataset.nodeid ? String(tps[i].dataset.nodeid).replace(/^me/,'') : '');
      var noTags = (no && no.tags && no.tags.length) ? no.tags : (nid ? tagsBy[nid] : null);
      var tagsBox = tps[i].querySelector('.tags');
      if(!tagsBox && noTags && noTags.length){
        tagsBox = document.createElement('div');
        tagsBox.className = 'tags';
        var tHtml = '';
        for(var ti=0;ti<noTags.length;ti++) tHtml += '<span>'+escapeHtml(noTags[ti])+'</span>';
        tagsBox.innerHTML = tHtml;
        tps[i].appendChild(tagsBox);
        _tagsAppended = true;      /* 高度变了 → 结束前重画连线，否则连线穿过文字 */
      }
      if(tagsBox && tagsBox.style.display) tagsBox.style.display = '';
      /* 库原生 tags 的 span 无 class，这里按标签名补配色 class（重点黄 / 易错蓝 / 其余灰） */
      var nsp = tps[i].querySelectorAll('.tags span');
      for(var q=0;q<nsp.length;q++){
        var txt = String(nsp[q].textContent||'').trim();
        if(txt === '重点') nsp[q].className = 'nt-key';
        else if(txt === '易错') nsp[q].className = 'nt-err';
        else if(nsp[q].className) nsp[q].className = '';
      }
      /* 标签过滤时，自身没标签、只为撑结构的父链节点淡化显示 */
      if(no && no.__chain) tps[i].classList.add('mm-chain');
      else if(tps[i].classList.contains('mm-chain')) tps[i].classList.remove('mm-chain');
      if(arr && arr.length){
        var span = document.createElement('span');
        span.className = 'nd-tags';
        for(var j=0;j<arr.length;j++){
          var b = document.createElement('i');
          b.className = 'nd-tag';
          b.setAttribute('data-t', arr[j]);
          b.textContent = arr[j];
          span.appendChild(b);
        }
        tps[i].appendChild(span);
      }
    }
  }catch(e){}
  if(_tagsAppended) scheduleLinkRedraw();   /* 补标签让节点变高 → 连线必须跟着重画 */
  try{
    var n2 = document.querySelector('#map me-nodes');
    if(tagObs && n2) tagObs.observe(n2, { childList:true, subtree:true });
  }catch(e){}
  /* refresh / 展开都会重建节点 DOM，旧的 ResizeObserver 盯的是已脱离文档的旧元素
     → 每次装饰后重新挂一遍，尺寸变化才收得到 */
  attachSizeObserver();
}
/* 找从根开始第一个含指定标签的节点（仅 nodeObj.tags，正文 #标签 不再识别） */
function findTaggedNode(root, t){
  var res = null;
  (function walk(n){
    if(res || !n) return;
    if(n.tags && n.tags.indexOf(t)>=0){ res = n; return; }
    (n.children||[]).forEach(walk);
  })(root);
  return res;
}

/* ===== 跳到下一个标记节点（复用演示模式的平滑镜头动画） ===== */
function taggedNodeList(){
  var out = [];
  (function walk(n, path){
    if(!n) return;
    var p = path.concat([n.id]);
    var mks = (n.tags||[]).filter(isMarkTag);
    if(mks.length){ out.push({ id:n.id, path:p, tags:mks, topic:plainTopic(n.topic) }); }
    (n.children||[]).forEach(function(c){ walk(c, p); });
  })(mind.nodeData, []);
  return out;
}
/* 展开目标节点整条父链（保留其他分支当前展开状态，不折叠）
   直接改当前渲染根（聚焦模式下是子树根，因此不会破坏聚焦视图，也不会覆盖 nodeDataBackup） */
function expandAllOnPath(path){
  var root = (mind && mind.nodeData) ? mind.nodeData : null;
  if(!root) return;
  (function walk(n){
    if(!n) return;
    if(path.indexOf(n.id) >= 0) n.expanded = true;
    (n.children||[]).forEach(walk);
  })(root);
  try{ mind.refresh(); }catch(e){}
}
/* 平滑移动镜头到单个节点（与演示模式同一套 animateCamera：460ms ease 移动 + 缩放） */
function animateCameraToNode(el){
  var ct = mind.container, cw = ct.clientWidth, ch = ct.clientHeight;
  if(!cw || !ch) return;
  var fromV = mind.scaleVal || 1;
  var fromCx = CANVAS_O + (ct.scrollLeft + cw/2 - CANVAS_O)/fromV;
  var fromCy = CANVAS_O + (ct.scrollTop + ch/2 - CANVAS_O)/fromV;
  var cv = mind.map;
  cv.style.transition = 'none';
  mind.scale(1);
  void ct.offsetWidth;
  var cRect = ct.getBoundingClientRect(), sl = ct.scrollLeft, st = ct.scrollTop;
  var rc = realRect(el, cRect, sl, st);
  var targetV = Math.max(0.85, Math.min(1.25, fromV));
  animateCamera({v:fromV,x:fromCx,y:fromCy}, {v:targetV, x:rc.x+rc.w/2, y:rc.y+rc.h/2});
}
function jumpNextTagged(){
  if(!mind || !mind.nodeData){ setStatus('请先打开一篇笔记', true); return; }
  /* 聚焦模式下 collected 只覆盖当前子树（nodeData 已被替换为子树根） */
  var list = taggedNodeList();
  var scope = '';
  try{ if(mind.isFocusMode) scope = '（聚焦范围内）'; }catch(e){}
  if(!list.length){
    setStatus(scope ? '当前聚焦范围里没有标记节点（Ctrl+F 退出聚焦后再试）' : '这篇笔记还没有标记节点（先用「重点」「易错」或「标记」打一下）', true);
    return;
  }
  var curId = null, curEl = mind.currentNode;
  if(curEl && curEl.nodeObj) curId = curEl.nodeObj.id;
  else if(mind.currentNodes && mind.currentNodes.length && mind.currentNodes[0].nodeObj) curId = mind.currentNodes[0].nodeObj.id;
  var idx = -1;
  for(var i=0;i<list.length;i++){ if(list[i].id === curId){ idx = i; break; } }
  var next = (idx + 1) % list.length;
  var item = list[next];
  expandAllOnPath(item.path);
  setTimeout(function(){
    var el = document.querySelector('#map [data-nodeid="me'+item.id+'"]') || document.querySelector('[data-nodeid="me'+item.id+'"]');
    if(!el){ setStatus('没找到节点元素', true); return; }
    try{ mind.selectNode(el); }catch(e){}
    animateCameraToNode(el);
    setStatus('标记 '+(next+1)+'/'+list.length+scope+'：'+String(item.topic||'').slice(0,20), true);
  }, 140);
}

/* ===== 按标签过滤（当前笔记导图剪枝显示，支持多标签组合） =====
   实现方式：从完整数据深拷贝一份，只保留「含标签的节点 + 其祖先链」再交给导图渲染。
   过滤期间禁用编辑且不自动保存，取消过滤即恢复原数据，避免过滤视图污染笔记。 */
var filterTags = [], filterBackup = null;
function filterActive(){ return filterBackup !== null; }
/* 节点对象带 parent / el 等运行时引用（有循环），不能用 JSON 深拷贝 */
function cloneNodeData(n){
  if(!n) return null;
  var o = {};
  for(var k in n){
    if(k === 'parent' || k === 'el' || k === 'nodeObj' || k === 'children') continue;
    var v = n[k];
    if(v && typeof v === 'object'){
      try{ o[k] = JSON.parse(JSON.stringify(v)); }catch(e){ }
    } else o[k] = v;
  }
  if(n.children && n.children.length){
    o.children = [];
    for(var i=0;i<n.children.length;i++){
      var c = cloneNodeData(n.children[i]);
      if(c) o.children.push(c);
    }
  }
  return o;
}
function cloneFullData(n){ var c = cloneNodeData(n); return c; }
/* 从完整树剪出「命中标签的节点 + 祖先链」；返回 null 表示整棵树没有命中 */
function pruneForFilter(root, tags){
  function build(n){
    if(!n) return null;
    var hit = false;
    if(n.tags){ for(var i=0;i<tags.length;i++){ if(n.tags.indexOf(tags[i])>=0){ hit = true; break; } } }
    var kids = [];
    (n.children||[]).forEach(function(c){ var r = build(c); if(r) kids.push(r); });
    if(!hit && !kids.length) return null;
    var copy = {};
    for(var k in n){
      if(k === 'children' || k === 'parent' || k === 'el' || k === 'nodeObj') continue;
      var v = n[k];
      if(k === 'style' || k === 'tags'){ try{ copy[k] = v ? JSON.parse(JSON.stringify(v)) : v; }catch(e){} }
      else copy[k] = v;
    }
    if(kids.length){ copy.children = kids; copy.expanded = true; }
    else { delete copy.children; copy.expanded = false; }
    copy.__chain = !hit;   /* 自身没有标签、只是父链：渲染时淡化 */
    return copy;
  }
  var pruned = build(root);
  if(pruned) pruned.__chain = false;   /* 根节点不淡化 */
  return pruned;
}
function applyTagFilter(tags){
  if(!mind) return;
  tags = (tags||[]).filter(function(t){ return !!String(t||'').trim(); });
  if(!tags.length){ cancelFilter(); return; }
  /* 首次进入过滤：备份完整数据（含 arrows / summaries），并冻结编辑 */
  if(!filterBackup){
    filterBackup = {
      nodeData: cloneFullData(mind.nodeData),
      arrows: mind.arrows || [],
      summaries: mind.summaries || []
    };
    try{ if(mind.disableEdit) mind.disableEdit(); }catch(e){}
  }
  var hitCount = 0;
  (function count(n){
    if(!n) return;
    if(n.tags){ for(var i=0;i<tags.length;i++){ if(n.tags.indexOf(tags[i])>=0){ hitCount++; break; } } }
    (n.children||[]).forEach(count);
  })(filterBackup.nodeData);
  var pruned = pruneForFilter(filterBackup.nodeData, tags);
  if(!pruned){
    filterTags = tags.slice();
    updateFilterBadge();
    setStatus('这篇笔记没有节点带 ' + tags.map(function(t){ return '#'+t; }).join(' '), true);
    return;
  }
  filterTags = tags.slice();
  mind.nodeData = pruned;
  mind.arrows = [];
  mind.summaries = [];
  try{ applyInlineHtml(mind); }catch(e){}   /* 徽标跟着正文一起进 innerHTML，尺寸测量才准 */
  try{ mind.refresh(); }catch(e){ setStatus('过滤渲染失败：'+e.message); return; }
  try{ if(mind.toCenter) mind.toCenter(); }catch(e){}   /* 剪枝后节点变少，回到视图中心 */
  decorateNodeTags();       /* 立即给父链节点加淡化样式 */
  updateFilterBadge();
  setStatus('过滤：' + tags.map(function(t){ return '#'+t; }).join(' ') + '（'+hitCount+' 个标记节点，淡色为父链）', true);
}
/* 兼容单标签调用：切换该标签的选中状态 */
function filterByTag(tag){
  var cur = filterTags.slice();
  var i = cur.indexOf(tag);
  if(i>=0) cur.splice(i,1); else cur.push(tag);
  applyTagFilter(cur);
}
function cancelFilter(){
  filterTags = [];
  if(!filterBackup){ updateFilterBadge(); return; }
  var bk = filterBackup;
  filterBackup = null;
  if(!mind){ updateFilterBadge(); return; }
  mind.nodeData = bk.nodeData;
  mind.arrows = bk.arrows || [];
  mind.summaries = bk.summaries || [];
  try{ applyInlineHtml(mind); }catch(e){}
  try{ if(mind.enableEdit) mind.enableEdit(); }catch(e){}
  try{ mind.refresh(); }catch(e){}
  try{ if(mind.toCenter) mind.toCenter(); }catch(e){}
  updateFilterBadge();
  setStatus('已取消标签过滤', true);
}
function updateFilterBadge(){
  var b = $('filterBadge');
  if(!b) return;
  if(filterTags.length){ b.textContent = '过滤：' + filterTags.map(function(t){ return '#'+t; }).join(' ') + ' ✕'; b.classList.remove('hidden'); }
  else b.classList.add('hidden');
  if(!b._fb){
    b._fb = true;
    b.title = '点击取消过滤';
    b.onclick = function(){ cancelFilter(); };
  }
}
function renderTagFilter(){
  var box = $('tag-filter');
  if(!box) return;
  if(!curNote){
    box.innerHTML = '<div class="tag-empty">请先打开一篇笔记</div>';
    return;
  }
  noteStoreGet(curNote.id, function(data){
    if(!data || !data.nodeData){ box.innerHTML = '<div class="tag-empty">暂无标签</div>'; return; }
    var names = collectTags(data).filter(isMarkTag);
    if(!names.length){ box.innerHTML = '<div class="tag-empty">这篇笔记还没有标记（先给节点打「重点」「易错」等标记）</div>'; return; }
    var h = '<div class="tags">';
    for(var i=0;i<names.length;i++){
      var t = names[i];
      h += '<span class="tag'+(filterTags.indexOf(t)>=0?' on':'')+'" data-tag="'+escapeHtml(t)+'" title="点击加入/移出过滤（可多选）">#'+escapeHtml(t)+'</span>';
    }
    if(filterTags.length) h += '<span class="tag-clear" data-clear="1" title="清除全部过滤">✕ 清除</span>';
    h += '</div><div class="tag-hint">可累计多选：勾选后立即应用到导图并回到导图查看，再次打开本面板可继续增减；顶部徽标或「清除」可取消过滤</div>';
    box.innerHTML = h;
    var els = box.querySelectorAll('.tag[data-tag]');
    for(var j=0;j<els.length;j++){
      (function(el){
        el.onclick = function(){
          var tg = el.getAttribute('data-tag');
          var cur = filterTags.slice();
          var k = cur.indexOf(tg);
          if(k>=0) cur.splice(k,1); else cur.push(tg);
          applyTagFilter(cur);
          document.getElementById('modalTag').classList.remove('show');  /* 关掉面板，立刻看到导图过滤结果 */
        };
      })(els[j]);
    }
    var clr = box.querySelector('.tag-clear');
    if(clr) clr.onclick = function(){ cancelFilter(); document.getElementById('modalTag').classList.remove('show'); };
  });
}

/* ===== 富文本节点编辑（公式/链接节点双击弹出编辑框） ===== */
var rtEditTarget = null;
function wrapRtSelection(pre, post, holder){
  var ta = document.getElementById('rt-topic-input');
  if(!ta) return;
  var s = ta.selectionStart, e = ta.selectionEnd;
  var v = ta.value;
  var sel = v.slice(s, e) || holder || '文字';
  ta.value = v.slice(0,s) + pre + sel + post + v.slice(e);
  ta.focus();
  ta.selectionStart = s + pre.length;
  ta.selectionEnd = s + pre.length + sel.length;
  updateRtPreview();
}
/* 在光标处插入一段 LaTeX 片段：有选中内容就先填进第一个 {}，
   否则插完后选中第一个 {…} 里的内容，直接打字就能覆盖（不用自己删花括号） */
function insertRtTex(tex){
  var ta = document.getElementById('rt-topic-input');
  if(!ta) return;
  tex = String(tex||'');
  var s = ta.selectionStart, e = ta.selectionEnd, v = ta.value;
  var sel = v.slice(s, e);
  /* 光标不在 $…$ 里（$ 出现奇数次才算在里面）就自动补一层 $，否则插进去只是纯文本、预览不渲染 */
  var inMath = ((v.slice(0, s).match(/\$/g) || []).length % 2) === 1;
  var pre = inMath ? '' : '$', post = inMath ? '' : '$';
  var holeA = -1, holeB = -1;
  var m = tex.match(/\{([^{}]*)\}/);
  if(m){ holeA = m.index + 1; holeB = holeA + m[1].length; }
  if(sel && holeA >= 0) tex = tex.slice(0, holeA) + sel + tex.slice(holeB);
  var payload = pre + tex + post;
  ta.value = v.slice(0,s) + payload + v.slice(e);
  ta.focus();
  if(holeA >= 0){
    /* 有选中内容且已填进去 → 光标落到片段末尾；否则选中占位符方便直接覆盖 */
    if(sel){ var c0 = s + payload.length; ta.selectionStart = c0; ta.selectionEnd = c0; }
    else {
      var ha = s + pre.length + holeA, hb = s + pre.length + holeB;
      ta.selectionStart = ha; ta.selectionEnd = hb;
    }
  }else{
    var c1 = s + payload.length; ta.selectionStart = c1; ta.selectionEnd = c1;
  }
  updateRtPreview();
}
/* 把一张图片按 Markdown 插图语法插进节点文本（走本地图片库，节点里只留 mmimg:// 引用） */
function insertRtImageRef(ref, alt, w, h){
  var ta = document.getElementById('rt-topic-input');
  if(!ta) return;
  var dw = 0, dh = 0;
  if(w && h){
    var sc = Math.min(1, 340/w, 170/h);
    dw = Math.max(40, Math.round(w*sc)); dh = Math.max(24, Math.round(h*sc));
  }
  var size = (dw && dh) ? ' ='+dw+'x'+dh : '';
  var safeAlt = String(alt||'图片').replace(/[\]\[()]/g,'').trim() || '图片';
  insertRtTextSimple('!['+safeAlt+']('+ref+size+')');
}
function insertRtTextSimple(txt){
  var ta = document.getElementById('rt-topic-input');
  if(!ta) return;
  var s = ta.selectionStart, e = ta.selectionEnd, v = ta.value;
  ta.value = v.slice(0,s) + txt + v.slice(e);
  ta.focus();
  var c = s + txt.length;
  ta.selectionStart = c; ta.selectionEnd = c;
  updateRtPreview();
}

/* ===== 移动端插图：相册 / 拍照 =====
   PC 靠拖拽和 Ctrl+V，手机平板没有这两样，走系统文件选择器（会带出相机）。
   target='node' → 落成图片节点；target='rt' → 插进编辑框光标处 */
var imgPickTarget = null, imgPickNodeId = null;
function openImgPick(target){
  imgPickTarget = target || 'node';
  /* 记住"点按钮那一刻"选中的是哪个节点：iOS 调起相机/相册会打断页面，
     回来后库的选中态可能已经没了，只靠插入时再读选中会一路退到根节点（插到最底部） */
  imgPickNodeId = null;
  if(imgPickTarget !== 'rt'){
    var se = (typeof getSelectedEl === 'function') ? getSelectedEl() : null;
    var t = (typeof nodeOpsTarget !== 'undefined' && nodeOpsTarget) ? nodeOpsTarget : null;
    imgPickNodeId = (se && se.nodeObj) ? se.nodeObj.id : (t && t.nodeObj ? t.nodeObj.id : null);
  }
  var f = $('imgPick');
  if(!f){ setStatus('当前浏览器不支持选图', true); return; }
  try{ f.value = ''; }catch(e){}
  f.click();
}
function bindImgPick(){
  var f = $('imgPick');
  if(!f || f._imgBound) return;
  f._imgBound = true;
  f.addEventListener('change', function(){
    var file = f.files && f.files[0];
    if(!file) return;
    if(!/^image\//.test(file.type)){ setStatus('只能选图片文件（jpg/png/heic）', true); return; }
    var tgt = imgPickTarget; imgPickTarget = null;
    var anchorDom = imgPickNodeId ? findNodeDom(imgPickNodeId) : null;
    imgPickNodeId = null;
    setStatus('正在压缩并保存图片…', false);
    fileToImgRef(file, function(ref, w, h){
      if(!ref){ setStatus('图片读取失败，换一张试试', true); return; }
      if(tgt === 'rt'){
        insertRtImageRef(ref, file.name || '图片', w, h);
        setStatus('已插入图片，记得点「保存」', true);
      }else{
        insertImageNode(ref, file.name || '图片', w, h, anchorDom);
      }
    });
  });
}

/* ===== 节点长按菜单已移除：长按节点留给浏览器原生拖放（长按就是拖节点），
   编辑 / 加子节点 / 加同级 / 插图 / 删除 全部走「选中节点后的底部操作条」和原生工具栏的「子节点」图标 ===== */
function openRichTextEdit(nodeObj, nodeEle){
  if(!nodeObj) return;
  rtEditTarget = nodeObj;
  var ta = document.getElementById('rt-topic-input');
  var pv = document.getElementById('rt-preview');
  if(!ta || !pv) return;
  ta.value = String(nodeObj.topic || '');
  updateRtPreview();
  ta.oninput = updateRtPreview;
  /* 内联格式快捷按钮（幂等绑定） */
  var bB = document.getElementById('rtBtnB');
  if(bB) bB.onclick = function(){ wrapRtSelection('**','**'); };
  var bI = document.getElementById('rtBtnI');
  if(bI) bI.onclick = function(){ wrapRtSelection('*','*'); };
  var bS = document.getElementById('rtBtnS');
  if(bS) bS.onclick = function(){ wrapRtSelection('~~','~~'); };
  var bT = document.getElementById('rtBtnTable');
  if(bT) bT.onclick = function(){ insertRtTableTemplate(); };
  /* 公式：$ … $ 行内、$$ … $$ 独立；选中内容直接包进去，没选就给个占位符 */
  var bM = document.getElementById('rtBtnMath');
  if(bM) bM.onclick = function(){ wrapRtSelection('$','$','x'); };
  var bMD = document.getElementById('rtBtnMathD');
  if(bMD) bMD.onclick = function(){ wrapRtSelection('$$','$$','\\frac{a}{b}'); };
  /* 公式符号面板：一个委托搞定，按钮多也不用逐个绑 */
  var bar = document.getElementById('rtMathBar');
  if(bar && !bar._texBound){
    bar._texBound = true;
    bar.addEventListener('click', function(ev){
      var b = ev.target && ev.target.closest ? ev.target.closest('button[data-tex]') : null;
      if(!b) return;
      ev.preventDefault();
      insertRtTex(b.getAttribute('data-tex'));
    });
  }
  /* 编辑框里插图：相册/拍照 → 压缩进图片库 → 在光标处落一段 ![..](mmimg://..) */
  var bImg = document.getElementById('rtBtnImg');
  if(bImg) bImg.onclick = function(){ openImgPick('rt'); };
  document.getElementById('modalEditRt').classList.add('show');
  hideNodeOps();   /* 弹窗盖住了画布，底下那条操作条先收起来 */
  setTimeout(function(){ ta.focus(); }, 50);
}
/* 在编辑框光标处插入一个空白 Markdown 表格模板 */
function insertRtTableTemplate(){
  var ta = document.getElementById('rt-topic-input');
  if(!ta) return;
  var tpl = '| 维度 | 概念 A | 概念 B |\n|---|---|---|\n| 作用层级 |  |  |\n| 核心原理 |  |  |';
  var s = ta.selectionStart, e = ta.selectionEnd, v = ta.value;
  var pre = (s > 0 && v.slice(0, s).slice(-1) !== '\n') ? '\n\n' : '';
  var post = (v.slice(e) && v.slice(e).charAt(0) !== '\n') ? '\n' : '';
  ta.value = v.slice(0,s) + pre + tpl + post + v.slice(e);
  ta.focus();
  var caret = s + pre.length + tpl.length;
  ta.selectionStart = caret; ta.selectionEnd = caret;
  updateRtPreview();
}
function updateRtPreview(){  var ta = document.getElementById('rt-topic-input');
  var pv = document.getElementById('rt-preview');
  if(!ta || !pv) return;
  var val = ta.value;
  if(!val.trim()){ pv.innerHTML = '<span class="hint">输入内容后自动预览</span>'; return; }
  var h = inlineHtml(val);
  pv.innerHTML = h || escapeHtml(val);
}
function saveRichTextEdit(){
  var ta = document.getElementById('rt-topic-input');
  var pv = document.getElementById('rt-preview');
  if(!ta || !pv) return;
  var val = ta.value;
  var modal = document.getElementById('modalEditRt');
  modal.classList.remove('show');
  if(!rtEditTarget) return;
  rtEditTarget.topic = val;
  /* 统一走 applyInlineHtml：节点可能带标签，徽标必须和正文一起拼进 innerHTML，
     否则保存后徽标消失、且重新追加会让高度在布局之后变化（连线穿字） */
  try{ applyInlineHtml({ nodeData: rtEditTarget }); }catch(e){}
  rtEditTarget = null;
  try{ mind.refresh(); }catch(e){}
  scheduleLayoutRefresh();
  setStatus('节点已更新', true);
  scheduleNodeOps();
}
function cancelRichTextEdit(){
  var modal = document.getElementById('modalEditRt');
  if(modal) modal.classList.remove('show');
  rtEditTarget = null;
  scheduleNodeOps();
}
function installDblClickInterceptor(){  try{
    var mapEl = document.querySelector('#map .map-canvas');
    if(!mapEl){ mapEl = document.querySelector('#map'); if(!mapEl) return; } if(mapEl._dblClickInstalled) return;    mapEl._dblClickInstalled = true;
    mapEl.addEventListener('dblclick', function(e){
      if(!mind || !mind.editable) return;
      var t = e.target;
      while(t && t !== mapEl && t.tagName !== 'ME-TPC') t = t.parentElement;
      if(!t || t === mapEl || t.tagName !== 'ME-TPC') return;
      var no = t.nodeObj;
      if(!no) return;
      if(no.dangerouslySetInnerHTML){
        e.stopPropagation();
        e.preventDefault();
        e.stopImmediatePropagation();
        openRichTextEdit(no, t);
      }
    }, true);
    /* 快捷键 E：选中节点后按 E 直接开编辑弹窗（双击容易被图片放大/lightbox 抢走） */
    if(!document._editKeyBound){
      document._editKeyBound = true;
      document.addEventListener('keydown', function(e){
        if(e.key !== 'e' && e.key !== 'E') return;
        if(e.ctrlKey || e.metaKey || e.altKey) return;
        if(srsOwnsKey()) return;      /* 卡片抽屉打开时，键盘归面板（避免复习时误开编辑弹窗） */
        var t = e.target;
        if(t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
        if(!mind || !mind.editable) return;
        if(blockingModal()) return;
        var selEl = getSelectedEl();
        if(!selEl || !selEl.nodeObj) return;
        e.preventDefault();
        e.stopPropagation();
        openRichTextEdit(selEl.nodeObj, selEl);
      }, true);
    }
    /* 表格角标「放大编辑」：点一下直接开编辑弹窗（不用记双击） */
    if(!document._tbZoomBound){
      document._tbZoomBound = true;
      document.addEventListener('click', function(e){
        var b = e.target;
        while(b && b !== document.body && !(b.classList && b.classList.contains('md-tb-zoom'))) b = b.parentElement;
        if(!b || b === document.body) return;
        var t = b;
        while(t && t !== document.body && t.tagName !== 'ME-TPC') t = t.parentElement;
        if(!t || t.tagName !== 'ME-TPC') return;
        e.stopPropagation();
        e.preventDefault();
        if(t.nodeObj) openRichTextEdit(t.nodeObj, t);
      }, true);
    }
    /* 选中节点后把焦点交还画布：库的 Tab/Enter 只在 keydown 的 target 是 #map 本身时才处理，
       点在节点（尤其跳转链接）上时焦点落在节点/链接上，快捷键会整个失效。
       注意只在点击落在 #map 区域内时才回填：侧栏（排序下拉、笔记列表）和弹窗里的点击
       不能被抢焦点，否则 select 的下拉刚弹出就被关掉（表现为「单击闪一下就消失，得按住不放」） */
    if(!document._mapFocusBound){
      document._mapFocusBound = true;
      document.addEventListener('mouseup', function(e){
        var t = e.target;
        if(!t || !t.closest) return;
        if(!t.closest('#map')) return;
        setTimeout(ensureMapFocus, 0);
      }, true);
    }
  }catch(err){}
}
/* 焦点不在输入类控件时，把焦点还给导图画布。
   注意目标必须是库内部的 .map-canvas（MindElixir 把 onkeydown 绑在它身上，并已给它 tabindex=0），
   聚焦 #map 外层容器没用 —— Tab/Enter/Delete/Ctrl+Z 一律得靠 .map-canvas 收到 keydown */
function ensureMapFocus(){
  try{
    var ae = document.activeElement;
    /* 输入类与下拉控件都不能抢焦点（SELECT 被抢会立刻收起原生下拉菜单） */
    if(ae && (ae.tagName === 'INPUT' || ae.tagName === 'TEXTAREA' || ae.tagName === 'SELECT' || ae.isContentEditable)) return;
    if(blockingModal()) return;
    var m = document.querySelector('#map .map-canvas');
    if(!m){ m = document.getElementById('map'); }
    if(m && ae !== m) m.focus({preventScroll:true});
  }catch(e){}
}
/* Tab/Enter/Delete/Ctrl+Z/方向键全部交给库自己处理：只要焦点落在 .map-canvas 上，
   库的 onkeydown 就会接管（见 ensureMapFocus）。这里只保留点击后回填焦点。 */

/* ===== 触摸手势：单指滑动画布，不误触节点 =====
   平板上原有的交互问题：
     ① 手指一滑，库的框选（DragSelect 绑在 document 的 touchstart）当成「拖出选择框」，
        一滑就把滑过的节点全选中，看起来就是「一碰就选中」；
     ② 误拖节点会真的改掉父子结构（最危险）。
   做法：
     · 单指 touchstart 在 #map 捕获阶段就 stopPropagation —— 框选永远起不来，
       但合成出来的 click 不受影响，轻点仍走库原生选中；
     · 触摸设备把 draggable 关掉（节点不再能被手指拖走），编辑/加节点照旧；
     · 自己接管单指滑动 → 直接滚动 .map-container 的 scrollLeft/Top
       （这正是 centerElInMap 用的同一套画布坐标系，1 手指 px = 1 滚动 px）；
     · 超过 8px 才算滑动，滑完 400ms 内吃掉那次 click，避免顺手把链接/抽屉打开；
     · 链接、按钮、输入框、正在编辑的节点：只挡框选，不接管滑动。 */
function isTouchUI(){
  try{ return !!(window.matchMedia && window.matchMedia('(pointer: coarse)').matches); }catch(e){ return false; }
}
/* ===== 全屏：整页（含工具栏）进全屏，进出都用原生那颗 ⛶ =====
   库自带的「全屏」只对 #map 那个盒子 requestFullscreen，工具栏在盒子外 → 全屏后什么工具都点不到。
   这里拦下那个按钮，改成 documentElement 全屏 + body.fs-on 兜底（浏览器不支持就只铺满视口），
   并且让同一颗图标变成开关：点一次进、再点一次退。不再单独做「✕ 退出全屏」按钮。 */
function fsIsOn(){
  return !!(document.fullscreenElement || document.webkitFullscreenElement || document.msFullscreenElement);
}
function fsApplyUi(on){
  document.body.classList.toggle('fs-on', !!on);
  setTimeout(function(){
    try{ if(mind && mind.scale && mind.scaleVal) mind.scale(mind.scaleVal); }catch(e){}
  }, 140);
}
function enterFs(){
  if(document.body.classList.contains('fs-on')) return;
  fsApplyUi(true);
  var el = document.documentElement;
  try{
    var p = el.requestFullscreen ? el.requestFullscreen({ navigationUI:'hide' })
          : el.webkitRequestFullscreen ? el.webkitRequestFullscreen()
          : el.msRequestFullscreen ? el.msRequestFullscreen() : null;
    if(p && p.then) p.catch(function(){ /* 不支持就停在伪全屏 */ });
  }catch(e){}
  setStatus('已进入全屏：再点一次右下角 ⛶ 退出');
}
function exitFs(){
  fsApplyUi(false);
  try{
    if(document.exitFullscreen) document.exitFullscreen();
    else if(document.webkitExitFullscreen) document.webkitExitFullscreen();
    else if(document.msExitFullscreen) document.msExitFullscreen();
  }catch(e){}
  setStatus('已退出全屏');
}
function toggleFs(){
  if(document.body.classList.contains('fs-on')) exitFs(); else enterFs();
}
function bindFs(){
  var map = $('map');
  if(map && !map._fsBound){
    map._fsBound = true;
    /* 库的 #fullscreen 在 #map 里，捕获阶段抢过来：改成整页全屏，并做成开关 */
    map.addEventListener('click', function(e){
      var t = e.target;
      if(t && t.closest && t.closest('#fullscreen')){
        e.preventDefault(); e.stopPropagation();
        toggleFs();
      }
    }, true);
  }
  if(!document._fsChangeBound){
    document._fsChangeBound = true;
    function onChange(){
      /* 用户按 Esc / 系统手势退出原生全屏时，UI 一起收回来 */
      if(!fsIsOn() && document.body.classList.contains('fs-on')) fsApplyUi(false);
    }
    document.addEventListener('fullscreenchange', onChange);
    document.addEventListener('webkitfullscreenchange', onChange);
  }
}

/* ===== 多选 =====
   平板：空白处长按 550ms → 拖出矩形框选（initTouchPan 里的 boxStart），之后轻点节点加/减选；
   点空白处或「完成」退出。PC：Ctrl/Shift/⌘ + 点节点。节点上的长按不再被拦截，留给库。 */
var msel = { on:false };
var touchEatUntil = 0;   /* 触摸处理完手势后，吃掉紧跟的那次合成 click */
function mselEls(){
  try{
    if(mind && mind.currentNodes && mind.currentNodes.length) return mind.currentNodes.slice();
    if(mind && mind.currentNode) return [mind.currentNode];
  }catch(e){}
  return [];
}
function mselRefresh(){
  var n = mselEls().length;
  var c = $('mselCount');
  if(c) c.textContent = n;
  if(!msel.on) return;
  if(!n){ exitMsel(); return; }
  $('mselBar').classList.remove('hidden');
}
function enterMsel(el){
  msel.on = true;
  document.body.classList.add('msel-on');
  hideNodeOps();               /* 单选框操作条和多选条互斥 */
  try{ if(el && mind.selectNodes) mind.selectNodes([el]); }catch(e){}
  $('mselBar').classList.remove('hidden');
  mselRefresh();
  setStatus('多选：点节点加/减，点空白处或「完成」退出', false);
}
function toggleMselNode(el){
  var cur = mselEls(), hit = -1;
  for(var i=0;i<cur.length;i++){
    if(cur[i] === el || (cur[i] && cur[i].nodeObj && el && el.nodeObj && cur[i].nodeObj.id === el.nodeObj.id)){ hit = i; break; }
  }
  if(hit >= 0) cur.splice(hit,1); else cur.push(el);
  if(!cur.length){ exitMsel(); return; }
  try{ if(mind.selectNodes) mind.selectNodes(cur); }catch(e){}
  mselRefresh();
}
function exitMsel(){
  msel.on = false;
  document.body.classList.remove('msel-on');
  var b = $('mselBar'); if(b) b.classList.add('hidden');
  try{ if(mind && mind.clearSelection) mind.clearSelection(); }catch(e){}
  scheduleNodeOps();
}
/* ===== 单选节点操作条 + 常驻「＋」=====
   平板长按节点的 600ms 会被浏览器原生拖放抢走（长按就是拖节点），
   所以节点菜单的常驻入口放在这里：选中一个节点 → 底部出条。 */
var nodeOpsTarget = null, nodeOpsTimer = 0;
function hideNodeOps(){
  var b = $('nodeOps'); if(b) b.classList.add('hidden');
  var hadSel = false;
  try{ hadSel = document.body.classList.contains('sel-ops'); }catch(e){}
  try{ document.body.classList.remove('sel-ops'); }catch(e){}
  nodeOpsTarget = null;
  /* 跟着选中态一起开的上拉面板，这里一起收；
     手动点圆球开的面板（没有选中态）不动它，否则点一下就没了 */
  if(hadSel){
    try{
      var f = $('nodeFab'); if(f) f.classList.remove('open');
      document.body.classList.remove('fab-open');
    }catch(e){}
  }
}
/* 有没有「真正挡住画布」的弹窗。
   右侧贴边抽屉（#modalWeb.dock）只盖住右边一条、左边导图照样能点能编辑，
   所以它不算挡住 —— 否则一开侧边网页，快捷键焦点回填和底部操作条都会被误判成"弹窗打开"而失效 */
function blockingModal(){
  var list = document.querySelectorAll('.modal.show');
  for(var i=0;i<list.length;i++){
    var m = list[i];
    if(m.id === 'modalWeb' && m.classList.contains('dock')) continue;
    return m;
  }
  return null;
}
function refreshNodeOps(){
  var bar = $('nodeOps');
  if(!bar) return;
  var modalOpen = !!blockingModal();
  var els = mselEls();
  var single = !msel.on && els.length === 1 && els[0] && els[0].nodeObj;
  if(!single || !curNote || modalOpen || present.on){ hideNodeOps(); return; }
  nodeOpsTarget = els[0];
  bar.classList.remove('hidden');
  document.body.classList.add('sel-ops');
  /* 选中节点＝入口：上拉面板同时展开（两者永远同进同出） */
  try{
    var f2 = $('nodeFab'); if(f2) f2.classList.add('open');
    document.body.classList.add('fab-open');
  }catch(e){}
  var isRoot = !els[0].nodeObj.parent;
  var d = $('noDel'); if(d) d.disabled = isRoot;
  var s = $('noSib'); if(s) s.disabled = isRoot;
}
function scheduleNodeOps(){
  clearTimeout(nodeOpsTimer);
  nodeOpsTimer = setTimeout(function(){ refreshNodeOps(); try{ refreshInkMarks(); }catch(e){} }, 60);
}
/* 给当前选中节点加子节点（操作条的「＋子节点」和右下角常驻「＋」共用） */
function addChildToSelected(){
  if(!mind || !curNote){ setStatus('请先打开一篇笔记', true); return; }
  var els = mselEls(), el = els.length ? els[0] : null;
  if(!el || !el.nodeObj){ setStatus('先点选一个节点，再加子节点', true); return; }
  try{
    mind.selectNode(el);
    mind.addChild(el);          /* 库会自动把新节点切进编辑态，直接打字即可 */
    queueSave();
    setStatus('已加子节点，直接打字即可', true);
  }catch(e){
    setStatus('加子节点失败：' + (e && e.message), true);
  }
  scheduleNodeOps();
}
/* 往库自带的右下角工具栏里塞一颗「加子节点」图标。
   库的工具栏是 Mt() 写死的 4 个图标（全屏/居中/缩小/放大），没有自定义入口，
   所以直接把 span 插进去、复用它的 iconfont 与 icon-zijiedian 图标，视觉上和原生完全一致。
   库每次 initMind()/换主题都会重建工具栏，这里用 MutationObserver 兜底补插。 */
function injectToolbarAdd(){
  var tb = document.querySelector('.mind-elixir-toolbar.rb');
  if(!tb) return false;
  if(tb.querySelector('#tbAddChild')) return false;
  var s = document.createElement('span');
  s.id = 'tbAddChild';
  s.title = '给选中节点加子节点（先点选一个节点）';
  s.innerHTML = '<svg class="icon" aria-hidden="true"><use xlink:href="#icon-zijiedian"></use></svg>';
  s.onclick = function(e){ if(e){ e.preventDefault(); e.stopPropagation(); } addChildToSelected(); };
  tb.insertBefore(s, tb.firstChild);
  return true;
}
function watchToolbar(){
  var map = $('map');
  if(!map || map._tbWatch) return;
  map._tbWatch = true;
  injectToolbarAdd();
  try{
    var mo = new MutationObserver(function(){
      if(!document.querySelector('#tbAddChild')) injectToolbarAdd();
    });
    mo.observe(map, { childList:true, subtree:true });
    map._tbMo = mo;
  }catch(e){}
}

/* ===== 手写草稿（选中节点 → ✎ 草稿 → 右侧抽屉书写）=====
   笔迹独立存放：IndexedDB 'mm-ink-db' / store 'pages'，key = <笔记id>::<节点id>。
   不写进节点树、不进 mind.getData()，所以不动导图的 rev 乐观锁；
   以后要上云，把一条记录整体 PUT 过去就行。 */
var INK_DB='mm-ink-db', INK_STORE='pages', INK_W_KEY='mm_ink_w', INK_PREF_KEY='mm_ink_pref';
var _inkDB=null, _inkWait=[], ink=null, inkOpen=false, inkKey='', inkNote='', inkNode='';
var inkHas={}, inkSaveTimer=0, inkCfg=null, inkSeq=0;

function inkDB(cb){
  if(_inkDB){ cb(_inkDB); return; }
  if(!window.indexedDB){ cb(null); return; }
  _inkWait.push(cb);
  if(_inkWait.length>1) return;
  try{
    var req=indexedDB.open(INK_DB,1);
    req.onupgradeneeded=function(e){
      var db=e.target.result;
      if(!db.objectStoreNames.contains(INK_STORE)){
        var st=db.createObjectStore(INK_STORE,{keyPath:'key'});
        st.createIndex('noteId','noteId',{unique:false});
      }
    };
    req.onsuccess=function(e){
      _inkDB=e.target.result;
      var q=_inkWait; _inkWait=[];
      for(var i=0;i<q.length;i++){ try{ q[i](_inkDB); }catch(err){} }
    };
    req.onerror=function(){
      var q=_inkWait; _inkWait=[];
      for(var i=0;i<q.length;i++){ try{ q[i](null); }catch(err){} }
    };
  }catch(e){ _inkWait=[]; cb(null); }
}
/* localStorage 兜底（隐私模式 / 无 IndexedDB）：容量小，只保证不丢 */
function inkLSKey(key){ return 'mm_ink:'+key+scopeSuffix(); }
function inkGetRec(key,cb){
  inkDB(function(db){
    if(!db){ var raw=null; try{ raw=localStorage.getItem(inkLSKey(key)); }catch(e){} var o=null; if(raw){ try{ o=JSON.parse(raw); }catch(e){} } cb(o); return; }
    try{
      var rq=db.transaction(INK_STORE,'readonly').objectStore(INK_STORE).get(key);
      rq.onsuccess=function(){ cb(rq.result||null); };
      rq.onerror=function(){ cb(null); };
    }catch(e){ cb(null); }
  });
}
function inkPutRec(rec,cb){
  inkDB(function(db){
    if(!db){ try{ localStorage.setItem(inkLSKey(rec.key),JSON.stringify(rec)); }catch(e){} cb&&cb(); return; }
    try{
      var tx=db.transaction(INK_STORE,'readwrite');
      tx.objectStore(INK_STORE).put(rec);
      tx.oncomplete=function(){ cb&&cb(); };
      tx.onerror=function(){ cb&&cb(); };
    }catch(e){ cb&&cb(); }
  });
}
function inkDelRec(key,cb){
  inkDB(function(db){
    if(!db){ try{ localStorage.removeItem(inkLSKey(key)); }catch(e){} cb&&cb(); return; }
    try{
      var tx=db.transaction(INK_STORE,'readwrite');
      tx.objectStore(INK_STORE).delete(key);
      tx.oncomplete=function(){ cb&&cb(); };
      tx.onerror=function(){ cb&&cb(); };
    }catch(e){ cb&&cb(); }
  });
}
/* 一篇笔记里哪些节点有草稿 → { nodeId: 1 }，只用来挂角标 */
function inkKeysOfNote(noteId,cb){
  var out={};
  inkDB(function(db){
    if(!db){
      try{
        for(var i=0;i<localStorage.length;i++){
          var k=localStorage.key(i);
          if(!k||k.indexOf('mm_ink:')!==0) continue;
          var r=null; try{ r=JSON.parse(localStorage.getItem(k)); }catch(e){}
          if(r&&r.noteId===noteId&&inkRecHasInk(r.data)) out[r.nodeId]=1;
        }
      }catch(e){}
      cb(out); return;
    }
    try{
      var rq=db.transaction(INK_STORE,'readonly').objectStore(INK_STORE).index('noteId').openCursor(IDBKeyRange.only(noteId));
      rq.onsuccess=function(e){
        var cur=e.target.result;
        if(!cur){ cb(out); return; }
        var v=cur.value;
        if(v&&inkRecHasInk(v.data)) out[v.nodeId]=1;
        cur.continue();
      };
      rq.onerror=function(){ cb(out); };
    }catch(e){ cb(out); }
  });
}

/* ---------- 笔迹云端同步 ----------
   本地 IndexedDB 仍是权威副本，云端只是同一份数据的副本 + 跨设备通道。
   一个节点一条记录：note_key = 'note:<笔记id>'，node_id = 导图节点 id。
   本地记录带 rev（云端版本号）：改完先落盘，再推；409 以本机为准强制覆盖
   —— 笔迹只有一个人在写，冲突基本都是「另一台机器先推过一版」。 */
function inkCloudKey(noteId){ return 'note:' + String(noteId); }
/* 后端 KEY_RE 只认 [A-Za-z0-9._:~-]，节点 id 里若有别的字符先换掉，保证两边键一致 */
function inkSafeId(v){
  var t = String(v == null ? '' : v).replace(/[^A-Za-z0-9._:~-]/g,'_').slice(0,64);
  return t || '_';
}
function inkApiUrl(noteId, nodeId){
  var u = API_BASE + '/api/ink/' + encodeURIComponent(inkCloudKey(noteId));
  if(nodeId != null) u += '/' + encodeURIComponent(inkSafeId(nodeId));
  return u;
}
function inkApiList(noteId){
  return API_BASE + '/api/ink?noteKey=' + encodeURIComponent(inkCloudKey(noteId));
}
function inkGetRecP(key){ return new Promise(function(res){ inkGetRec(key,res); }); }
function inkPutRecP(rec){ return new Promise(function(res){ inkPutRec(rec,function(){ res(rec); }); }); }

/* 一篇笔记下所有本地笔迹记录 */
function inkRecsOfNote(noteId, cb){
  var out=[];
  inkDB(function(db){
    if(!db){
      try{
        for(var i=0;i<localStorage.length;i++){
          var k=localStorage.key(i);
          if(!k||k.indexOf('mm_ink:')!==0) continue;
          var r=null; try{ r=JSON.parse(localStorage.getItem(k)); }catch(e){}
          if(r&&r.noteId===noteId) out.push(r);
        }
      }catch(e){}
      cb(out); return;
    }
    try{
      var rq=db.transaction(INK_STORE,'readonly').objectStore(INK_STORE).index('noteId').openCursor(IDBKeyRange.only(noteId));
      rq.onsuccess=function(e){
        var cur=e.target.result;
        if(!cur){ cb(out); return; }
        out.push(cur.value);
        cur.continue();
      };
      rq.onerror=function(){ cb(out); };
    }catch(e){ cb(out); }
  });
}

/* 推一个节点。409 = 云端被别的设备改过，直接 force 覆盖（笔迹没有合并可言） */
async function inkPushRec(rec){
  if(!rec || !rec.noteId || rec.nodeId == null) return { ok:false, skip:true };
  if(!scopeMatchesAuth()) return { ok:false, skip:true, needScope:true };
  if(!inkRecHasInk(rec.data)) return { ok:false, skip:true };
  var url = inkApiUrl(rec.noteId, rec.nodeId);
  var opt = {
    method:'PUT',
    headers:{'Content-Type':'application/json'},
    body: JSON.stringify({ content: JSON.stringify(rec.data), baseRev: Number(rec.rev)||0 })
  };
  var r = await apiFetch(url, opt);
  if(r.status === 409) r = await apiFetch(url + '?force=1', opt);
  if(!r.ok) return { ok:false, status:r.status };
  var j=null; try{ j = await r.json(); }catch(e){}
  if(j && j.rev){
    rec.rev = Number(j.rev);
    /* 把 rev 写回本地记录：下次推才知道基线版本，不用每次都撞 409 */
    await inkPutRecP({ key:rec.key, noteId:rec.noteId, nodeId:rec.nodeId, data:rec.data, updated:rec.updated||Date.now(), rev:rec.rev });
  }
  return { ok:true, rev:rec.rev };
}

/* 推一篇笔记的全部笔迹 */
async function inkPushNote(noteId){
  if(!noteId || !AUTH || !scopeMatchesAuth()) return { ok:0, fail:0 };
  var recs = await new Promise(function(res){ inkRecsOfNote(noteId,res); });
  var ok=0, fail=0;
  for(var i=0;i<recs.length;i++){
    if(!inkRecHasInk(recs[i].data)) continue;
    var r=null;
    try{ r = await inkPushRec(recs[i]); }catch(e){ r=null; }
    if(r && r.ok) ok++; else fail++;
  }
  return { ok:ok, fail:fail };
}

/* 本机清空了笔迹 → 云端也删掉（墓碑，rev+1） */
async function inkCloudDelete(noteId, nodeId){
  if(!AUTH || !scopeMatchesAuth()) return false;
  try{
    var r = await apiFetch(inkApiUrl(noteId,nodeId), { method:'DELETE' });
    return r.ok;
  }catch(e){ return false; }
}

/* 取单个节点的正文 */
async function inkFetchOne(noteId, nodeId){
  try{
    var r = await apiFetch(inkApiUrl(noteId,nodeId), { cache:'no-store' });
    if(!r.ok) return null;
    var j = await r.json();
    var data=null;
    try{ data = (typeof j.content === 'string') ? JSON.parse(j.content) : j.content; }catch(e){ data=null; }
    if(!data || !inkRecHasInk(data)) return null;
    return { data:data, rev:Number(j.rev)||0, updated: Date.parse(j.updatedAt) || Date.now() };
  }catch(e){ return null; }
}

/* 抽屉打开时本机没有这份笔迹：按节点去云端捞一次 */
function inkPullNode(noteId, nodeId, cb){
  if(!AUTH || !scopeMatchesAuth() || !noteId || nodeId == null){ cb(false); return; }
  inkFetchOne(noteId,nodeId).then(function(got){
    if(!got){ cb(false); return; }
    inkPutRecP({ key:noteId+'::'+nodeId, noteId:noteId, nodeId:nodeId, data:got.data, updated:got.updated, rev:got.rev })
      .then(function(){
        (inkHas[noteId]||(inkHas[noteId]={}))[nodeId]=1;
        try{ refreshInkMarks(); }catch(e){}
        cb(true);
      });
  }).catch(function(){ cb(false); });
}

/* 拉一篇笔记的全部笔迹：只补「本机没有」和「云端更晚」的；
   本机改得更晚的留着，等下次推送覆盖上去 */
async function inkPullNote(noteId, quiet){
  if(!AUTH || !scopeMatchesAuth() || !noteId) return { ok:false, reason:'noauth' };
  var items=[];
  try{
    var r = await apiFetch(inkApiList(noteId), { cache:'no-store' });
    if(!r.ok) return { ok:false, status:r.status };
    var j = await r.json();
    items = (j && j.items) || [];
  }catch(e){ return { ok:false, error:String(e&&e.message) }; }

  var got=0, removed=0;
  for(var i=0;i<items.length;i++){
    var it = items[i];
    var nid = String(it.nodeId||'');
    if(!nid) continue;
    var key = noteId + '::' + nid;
    var rec = await inkGetRecP(key);
    if(it.deleted){
      if(rec && Number(rec.rev||0) <= Number(it.rev||0)){
        await new Promise(function(res){ inkDelRec(key,res); });
        if(inkHas[noteId]) delete inkHas[noteId][nid];
        removed++;
      }
      continue;
    }
    if(rec && Number(it.rev) <= Number(rec.rev||0)) continue;          /* 本地不比云端旧 */
    var cloudT = Date.parse(it.updatedAt) || 0;
    if(rec && Number(rec.updated||0) > cloudT + 2000) continue;        /* 本地改得更晚，等它推上去 */
    var one = await inkFetchOne(noteId,nid);
    if(!one) continue;
    await inkPutRecP({ key:key, noteId:noteId, nodeId:nid, data:one.data, updated:one.updated, rev:one.rev });
    (inkHas[noteId]||(inkHas[noteId]={}))[nid]=1;
    got++;
  }
  if(got || removed){
    try{ refreshInkMarks(); }catch(e){}
    if(!quiet) setStatus('笔迹：补下 '+got+' 个节点'+(removed?('，清掉 '+removed+' 个'):''), true);
  }
  return { ok:true, got:got, removed:removed };
}

/* ---------- 题目图 ----------
   写草稿多半是对着题目写，所以把节点里的截图提到抽屉上方。
   插图默认挂在选中节点下面，所以既看自己 topic 里的图，
   也看子节点里“整节点就是一张图”的那种。 */
var inkSrcOpen = true, inkSrcImgs = [];

function inkCollectImages(nodeObj){
  var out = [];
  function take(topic){
    var re = /!\[([^\]]*)\]\(([^)\s]+)(?:\s*=\d+x\d+)?\)/g, m;
    while ((m = re.exec(String(topic || '')))) out.push({ alt: m[1] || '', src: m[2] });
  }
  if (!nodeObj) return out;
  take(nodeObj.topic);
  var kids = nodeObj.children || [];
  for (var i = 0; i < kids.length; i++){
    var tp = String(kids[i].topic || '');
    if (/^\s*!\[[^\]]*\]\([^)]*\)\s*$/.test(tp)) take(tp);
  }
  return out;
}
/* mmimg:// → objectURL：借用页面的图片缓存，同一张图不重复建 URL */
function inkSrcUrl(src, cb){
  var s = String(src || '');
  if (s.indexOf(IMG_PREFIX) !== 0){ cb(s); return; }
  var id = s.slice(IMG_PREFIX.length);
  try{ if (_imgUrlCache[id]){ cb(_imgUrlCache[id]); return; } }catch(e){}
  imgStoreGet(id, function(blob){
    if (!blob){ cb(''); return; }
    var u = '';
    try{ u = URL.createObjectURL(blob); _imgUrlCache[id] = u; }catch(e){}
    cb(u);
  });
}
function inkRenderSrc(){
  var box = $('inkSrc'), btn = $('inkSrcBtn');
  if (!box || !btn) return;
  var n = inkSrcImgs.length;
  btn.style.display = n ? '' : 'none';
  btn.textContent = n ? ('题目 ' + n) : '题目';
  if (btn.classList) btn.classList.toggle('on', n > 0 && inkSrcOpen);
  box.innerHTML = '';
  box.classList.toggle('show', n > 0 && inkSrcOpen);
  if (!n) return;
  for (var i = 0; i < n; i++){
    (function(it, idx){
      var fig = document.createElement('figure');
      var img = document.createElement('img');
      img.alt = it.alt || ('题目' + (idx + 1));
      img.title = '点一下放大：可滚轮缩放、拖动、双击复位';
      var cap = document.createElement('figcaption');
      cap.textContent = it.alt || ('题目' + (idx + 1));
      /* 说明文字放在图上方：长截图会滚到看不见底部 */
      fig.appendChild(cap);
      fig.appendChild(img);
      box.appendChild(fig);
      inkSrcUrl(it.src, function(url){
        if (!url){ cap.textContent = '图片暂时取不到（联网后会从云端补下来）'; return; }
        img.src = url;
        img.onclick = function(){ try{ openLightbox(url, img.alt); }catch(e){} };
      });
    })(inkSrcImgs[i], i);
  }
}
function inkShowSrc(nodeObj){
  inkSrcImgs = inkCollectImages(nodeObj);
  inkRenderSrc();
}
/* ---------- 偏好（工具/颜色/粗细/仅笔） ---------- */
function inkCfgLoad(){
  if(inkCfg) return inkCfg;
  var d={ tool:'pen', color:'#1f2430', size:4, penOnly:false, snap:true, gsnap:false };
  try{ if(navigator.maxTouchPoints>0) d.penOnly=true; }catch(e){}
  try{
    var s=JSON.parse(localStorage.getItem(INK_PREF_KEY)||'null');
    if(s) for(var k in d) if(s[k]!==undefined) d[k]=s[k];
  }catch(e){}
  inkCfg=d;
  return inkCfg;
}
function inkCfgSave(){ try{ localStorage.setItem(INK_PREF_KEY,JSON.stringify(inkCfg)); }catch(e){} }

function inkPaintUI(){
  if(!inkCfg) return;
  var i, els;
  els=document.querySelectorAll('#inkTools [data-tool]');
  for(i=0;i<els.length;i++) els[i].classList.toggle('on', els[i].getAttribute('data-tool')===inkCfg.tool);
  els=document.querySelectorAll('#inkTools [data-color]');
  for(i=0;i<els.length;i++) els[i].classList.toggle('on', els[i].getAttribute('data-color')===inkCfg.color);
  els=document.querySelectorAll('#inkTools [data-size]');
  for(i=0;i<els.length;i++) els[i].classList.toggle('on', Number(els[i].getAttribute('data-size'))===Number(inkCfg.size));
  var pn=$('inkPen'); if(pn) pn.classList.toggle('on', !!inkCfg.penOnly);
  var sn=$('inkSnap'); if(sn) sn.classList.toggle('on', inkCfg.snap!==false);
  var gs=$('inkGSnap'); if(gs) gs.classList.toggle('on', inkCfg.gsnap===true);
  var u=$('inkUndo'), r=$('inkRedo');
  if(u) u.disabled=!(ink&&ink.canUndo());
  if(r) r.disabled=!(ink&&ink.canRedo());
}
function inkInfo(){
  var pg = inkPages.length>1 ? ('第'+(inkPageIdx+1)+'/'+inkPages.length+'页') : '';
  if($('inkInfo')) $('inkInfo').textContent = pg || '空白页 · 直接在纸上写';
  if($('inkSub')) $('inkSub').textContent = inkCfg&&inkCfg.penOnly ? '仅触控笔' : '手指/鼠标也能写';
}

/* ---------- 节点角标：哪些节点已经有草稿 ---------- */
function refreshInkMarks(){
  if(!curNote) return;
  var m=inkHas[curNote.id]||{};
  var els=document.querySelectorAll('#map me-tpc[data-nodeid]');
  for(var i=0;i<els.length;i++){
    var el=els[i];
    var id=(el.nodeObj&&el.nodeObj.id) || String(el.getAttribute('data-nodeid')||'').replace(/^me/,'');
    el.classList.toggle('ink-has', !!m[id]);
  }
  var ni=$('noInk');
  if(ni) ni.classList.toggle('has', !!(nodeOpsTarget&&nodeOpsTarget.nodeObj&&m[nodeOpsTarget.nodeObj.id]));
}
function inkLoadMarks(noteId){
  if(!noteId) return;
  inkKeysOfNote(noteId,function(map){ inkHas[noteId]=map||{}; refreshInkMarks(); });
}
/* 切笔记：先把上一页的草稿落盘再关抽屉 */
function inkSwitchNote(note){
  if(inkOpen) closeInk();
  inkHas={};
  if(note){
    inkLoadMarks(note.id);
    /* 换到一篇笔记就顺手补一次笔迹：平板写在另一个设备上的，这边也能拿到 */
    if(AUTH){ try{ inkPullNote(note.id,true).catch(function(){}); }catch(e){} }
  }
}

/* ---------- 抽屉宽度：拖左沿改宽，记进 localStorage ---------- */
function applyInkWidth(){
  var dock=$('inkDock'); if(!dock) return;
  var w=parseInt(localStorage.getItem(INK_W_KEY)||'',10);
  if(w>240){
    dock.style.width=Math.min(w,Math.round(window.innerWidth*0.92))+'px';
    dock.style.maxWidth='92vw';
  }else{
    dock.style.width='';
    dock.style.maxWidth='';
  }
}

/* ---------- 打开 / 关闭 ---------- */
function openInk(el){
  if(!window.Ink){ setStatus('手写模块没加载成功：shared/ink.js', true); return; }
  if(!el||!el.nodeObj){ setStatus('先点选一个节点，再点「✎ 草稿」', true); return; }
  if(!curNote){ setStatus('请先打开一篇笔记', true); return; }
  var dock=$('inkDock'); if(!dock) return;

  inkNote=curNote.id; inkNode=el.nodeObj.id; inkKey=inkNote+'::'+inkNode; inkSeq++;
  inkPages=[[]]; inkPageIdx=0; inkSelMap={}; inkCrossUndo=null;
  var seq=inkSeq;
  inkCfgLoad();

  /* 换节点就重建引擎：省得把上一页的笔迹、历史、橡皮状态带过来 */
  if(ink){ try{ ink.destroy(); }catch(e){} ink=null; }
  $('inkPage').innerHTML='';
  ink=Ink.create({
    container:$('inkPage'), bg:'grid',
    tool:inkCfg.tool, color:inkCfg.color, size:inkCfg.size, penOnly:inkCfg.penOnly,
    shapeSnap:inkCfg.snap!==false, gridSnap:inkCfg.gsnap===true
  });
  ink.on('change', function(){ if(inkCrossUndo){ inkCrossUndo=null; inkSelUI(); } onInkChange(); });
  ink.on('tool', inkPaintUI);
  /* 一旦检测到触控笔，自动切「仅笔」（手掌压屏不落笔、也不滚动），并记住这个偏好 */
  ink.on('penmode', function(){
    try{ inkCfg = inkCfg || {}; inkCfg.penOnly = true; inkCfgSave(); }catch(e){}
    try{ inkPaintUI(); }catch(e){}
    try{ setStatus('检测到触控笔：已自动切到「仅笔」，手掌压屏不会落笔也不会滚动', true); }catch(e){}
  });
  ink.on('select', function(){ inkSelSync(); inkSelUI(); });
  inkSelMap={}; inkCrossUndo=null;
  inkSelUI();

  try{ if(typeof srsClose==='function') srsClose(); }catch(e){}   /* 右侧同时只留一个抽屉 */
  dock.classList.add('open');
  dock.setAttribute('aria-hidden','false');
  document.body.classList.add('ink-open');
  inkOpen=true;
  applyInkWidth();

  var topic=String(el.nodeObj.topic||'')
    .replace(/!\[[^\]]*\]\([^)]*\)/g,'[图]')
    .replace(/\[\$[^\]]*\]/g,'[公式]')
    .replace(/[*_~`#>]/g,'').replace(/\s+/g,' ').trim();
  $('inkTitle').textContent='草稿 · '+(topic.slice(0,18)||'节点');
  $('inkSave').textContent='';
  try{ inkShowSrc(el.nodeObj); }catch(e){}

  inkPaintUI(); inkInfo();
  var applyRec=function(rec){
    if(seq!==inkSeq||!ink) return;
    inkPages=inkRecToPages(rec&&rec.data);
    inkPageIdx=Math.min(Math.max(0,((rec&&rec.data&&rec.data.cur)||0)), inkPages.length-1);
    ink.load({ w:ink.doc.width, h:ink.doc.height, strokes:inkPages[inkPageIdx]||[] });
    inkPaintUI(); inkInfo(); inkPageUI();
    if($('inkSave')) $('inkSave').textContent = inkAllStrokeCount() ? '已载入' : '新的一页';
  };
  inkGetRec(inkKey,function(rec){
    if(seq!==inkSeq||!ink) return;   // 已经切到别的节点了
    if(rec){ applyRec(rec); return; }
    /* 本机没有这份笔迹：问一次云端（平板写的、这台机器刚拉下来的） */
    if(!AUTH){ applyRec(null); return; }
    inkPullNode(inkNote,inkNode,function(got){
      if(seq!==inkSeq||!ink) return;
      if(!got){ applyRec(null); return; }
      inkGetRec(inkKey,applyRec);
    });
  });
  /* 抽屉滑入动画（.26s）结束后再量一次容器宽度，避免按收缩前的宽度铺纸 */
  setTimeout(function(){ if(seq===inkSeq&&ink){ try{ ink.relayout(); }catch(e){} } }, 320);
}
function closeInk(noFlush){
  var dock=$('inkDock'); if(!dock) return;
  if(inkOpen&&!noFlush){ try{ inkFlush(); }catch(e){} }
  inkOpen=false;
  dock.classList.remove('open');
  dock.setAttribute('aria-hidden','true');
  document.body.classList.remove('ink-open');
  clearTimeout(inkSaveTimer);
  if(ink){ try{ ink.destroy(); }catch(e){} ink=null; }
  $('inkPage').innerHTML='';
  inkKey=''; inkNote=''; inkNode='';
  inkSeq++;
}
function openInkForSelected(){
  var el=nodeOpsTarget;
  if(!el){
    var list=(typeof mselEls==='function')?mselEls():[];
    el=list.length?list[0]:null;
  }
  if(!el){ setStatus('先点选一个节点，再点「✎ 草稿」', true); return; }
  openInk(el);
}

/* ---------- 落盘 ---------- */
function onInkChange(){
  inkPaintUI(); inkInfo();
  if(!inkOpen||!ink||!inkKey) return;
  if($('inkSave')) $('inkSave').textContent='保存中…';
  clearTimeout(inkSaveTimer);
  inkSaveTimer=setTimeout(inkFlush,450);
}
function inkFlush(){
  if(!ink||!inkKey) return;
  clearTimeout(inkSaveTimer);
  var key=inkKey, nid=inkNote, node=inkNode;
  inkSyncPage();
  var total=0, pi;
  for(pi=0;pi<inkPages.length;pi++) total+=inkPages[pi].length;
  if(!total){
    inkGetRec(key,function(old){
      var oldRev=(old&&old.rev)||0;
      inkDelRec(key,function(){
        if(inkHas[nid]) delete inkHas[nid][node];
        refreshInkMarks();
        if($('inkSave')) $('inkSave').textContent='已清空';
      });
      /* 本机清空了 → 云端那份也删掉，免得下次拉取又把它补回来 */
      if(AUTH&&oldRev>0){ try{ inkCloudDelete(nid,node).catch(function(){}); }catch(e){} }
    });
    return;
  }
  var data={ v:2, w:ink.doc.width, h:ink.doc.height, pages:inkPages, cur:inkPageIdx };
  inkGetRec(key,function(old){
    var rec={ key:key, noteId:nid, nodeId:node, data:data, updated:Date.now(), rev:(old&&old.rev)||0 };
    inkPutRec(rec,function(){
      (inkHas[nid]||(inkHas[nid]={}))[node]=1;
      refreshInkMarks();
      var d=new Date();
      var hh=('0'+d.getHours()).slice(-2), mm=('0'+d.getMinutes()).slice(-2), ss=('0'+d.getSeconds()).slice(-2);
      if($('inkSave')) $('inkSave').textContent='已保存 '+hh+':'+mm+':'+ss;
      /* 本地落盘成功后再推云端：本地失败也不影响云端，云端失败下次同步补 */
      if(AUTH){ try{ inkPushRec(rec).catch(function(){}); }catch(e){} }
    });
  });
}
/* ---------- 多页 ----------
   一个节点的草稿可能写成好几页。记录结构 v2：
   { v:2, w, h, pages:[[stroke,...],...], cur:0 }
   老记录（v1，只有 strokes）按单页读，不丢笔迹。 */
var inkPages = [[]], inkPageIdx = 0;
var inkSelMap = {};       /* 页码 -> 选中的笔画下标（跨页累积） */
var inkCrossUndo = null;  /* 跨页操作的快照，只能撤一步 */

function inkRecToPages(data){
  if(!data) return [[]];
  if(data.pages && data.pages.length){
    return data.pages.map(function(pg){ return Array.isArray(pg) ? pg : []; });
  }
  return [Array.isArray(data.strokes) ? data.strokes : []];
}
function inkRecHasInk(data){
  if(!data) return false;
  if(data.pages && data.pages.length){
    for(var i=0;i<data.pages.length;i++){ if(data.pages[i] && data.pages[i].length) return true; }
    return false;
  }
  return !!(data.strokes && data.strokes.length);
}
/* 把画布上当前的笔迹写回 inkPages[inkPageIdx] */
function inkSyncPage(){
  if(!ink || !inkPages.length) return;
  if(inkPageIdx<0 || inkPageIdx>=inkPages.length) inkPageIdx=0;
  var j = ink.toJSON();
  inkPages[inkPageIdx] = (j && j.strokes) || [];
}
function inkAllStrokeCount(){
  inkSyncPage();
  var n=0;
  for(var i=0;i<inkPages.length;i++) n+=inkPages[i].length;
  return n;
}
function inkLoadPage(i){
  if(!ink) return;
  inkPageIdx = Math.max(0, Math.min(i, inkPages.length-1));
  ink.load({ w:ink.doc.width, h:ink.doc.height, strokes:inkPages[inkPageIdx]||[] });
  /* 还原这一页之前的选中（跨页累积） */
  var keep=inkSelMap[inkPageIdx];
  if(keep && keep.length && ink.setSelection){
    if(!ink.setSelection(keep)) delete inkSelMap[inkPageIdx];
  }
  inkSelUI();
  inkPageUI(); inkInfo(); inkPaintUI();
}
function inkGoPage(i){
  if(!ink) return;
  if(i<0 || i>=inkPages.length || i===inkPageIdx) return;
  inkSyncPage();
  inkLoadPage(i);
  onInkChange();
}
function inkAddPage(){
  if(!ink) return;
  inkSyncPage();
  inkPages.splice(inkPageIdx+1, 0, []);
  inkSelShift(inkPageIdx+1, 1);
  inkCrossUndo=null;
  inkLoadPage(inkPageIdx+1);
  onInkChange();
  setStatus('加了一页，写不下的接着写', true);
}
function inkDelPage(){
  if(!ink) return;
  inkSyncPage();
  if(inkPages.length<=1){
    inkPages=[[]];
    inkLoadPage(0);
    onInkChange();
    return;
  }
  appConfirm('删掉第 '+(inkPageIdx+1)+' 页？这一页的笔迹会一起没掉', function(){
    delete inkSelMap[inkPageIdx];
    inkSelShift(inkPageIdx+1, -1);
    inkCrossUndo=null;
    inkPages.splice(inkPageIdx,1);
    inkLoadPage(Math.min(inkPageIdx, inkPages.length-1));
    onInkChange();
    setStatus('删掉了一页', true);
  }, '删掉', '删除这一页');
}
function inkPageUI(){
  if($('inkPnum')) $('inkPnum').textContent = (inkPageIdx+1)+'/'+inkPages.length;
  if($('inkPrev')) $('inkPrev').disabled = inkPageIdx<=0;
  if($('inkNext')) $('inkNext').disabled = inkPageIdx>=inkPages.length-1;
  if($('inkDelP')) $('inkDelP').disabled = inkPages.length<=1;
}

/* ---------- 存为节点图 ----------
   把这一页导出成图 → 压进图片库 → 插成当前节点的子节点图片。
   草稿直接变成导图里的一张图，不用先存桌面再拖回来。 */
function inkInsertNode(){
  if(!ink || !ink.strokeCount()){ setStatus('这一页还是空白', true); return; }
  if(!curNote){ setStatus('请先打开一篇笔记', true); return; }
  if(filterBackup){ setStatus('过滤视图里不能插图，先取消过滤', true); return; }
  var url='';
  try{ url = ink.toDataURL({ scale:2, bg:'#ffffff' }); }catch(e){ setStatus('生成图片失败：'+(e&&e.message), true); return; }
  var blob=null;
  try{ blob = dataUrlToBlob(url); }catch(e){}
  if(!blob){ setStatus('生成图片失败', true); return; }
  var alt = '草稿' + (inkPages.length>1 ? (' 第'+(inkPageIdx+1)+'页') : '');
  var host=null;
  try{ host = document.querySelector('#map me-tpc[data-nodeid="me'+inkNode+'"]'); }catch(e){}
  fileToImgRef(blob, function(ref, w, h){
    if(!ref){ setStatus('图片入库失败', true); return; }
    insertImageNode(ref, alt, w, h, host || null);
    setStatus('已存成节点图片，挂在所选节点下面', true);
  });
}
function inkExport(){
  if(!ink||!ink.strokeCount()){ setStatus('这一页还是空白', true); return; }
  var url='';
  try{ url=ink.toDataURL({ scale:2, bg:'#ffffff' }); }catch(e){ setStatus('导出失败：'+(e&&e.message), true); return; }
  var pgTag=inkPages.length>1?('-p'+(inkPageIdx+1)):'';
  var name=(curNote?String(curNote.name).replace(/[\\/:*?"<>|]/g,'_').slice(0,20)+'-':'')+inkNode+pgTag;
  var a=document.createElement('a');
  a.href=url; a.download='草稿-'+name+'.png';
  document.body.appendChild(a); a.click(); a.remove();
  setStatus('已导出 PNG', true);
}

/* ---------- 绑定 ---------- */
function bindInkResize(){
  var r=$('inkResizer'); if(!r||r._bound) return; r._bound=true;
  var dock=$('inkDock'), badge=$('inkWBadge'), drag=null;
  function showW(w){ if(!badge) return; badge.textContent=Math.round(w)+'px · '+Math.round(w/window.innerWidth*100)+'%'; badge.classList.add('show'); }
  function hideW(){ if(badge) badge.classList.remove('show'); }
  r.addEventListener('pointerdown',function(e){
    if(!dock) return;
    if(e.pointerType==='mouse'&&e.button!==0) return;
    e.preventDefault(); e.stopPropagation();
    try{ r.setPointerCapture(e.pointerId); }catch(err){}
    drag={ id:e.pointerId, x:e.clientX, w:dock.getBoundingClientRect().width };
    dock.classList.add('resizing');
    document.body.style.userSelect='none';
    showW(drag.w);
  },{ passive:false });
  r.addEventListener('pointermove',function(e){
    if(!drag||e.pointerId!==drag.id) return;
    e.preventDefault();
    var w=Math.round(drag.w+(drag.x-e.clientX));
    w=Math.max(280,Math.min(Math.round(window.innerWidth*0.92),w));
    dock.style.width=w+'px'; dock.style.maxWidth='92vw';
    showW(w);
  });
  function end(e){
    if(!drag||(e&&e.pointerId!==undefined&&e.pointerId!==drag.id)) return;
    try{ r.releasePointerCapture(drag.id); }catch(err){}
    dock.classList.remove('resizing');
    document.body.style.userSelect='';
    hideW();
    try{ localStorage.setItem(INK_W_KEY,String(Math.round(dock.getBoundingClientRect().width))); }catch(err){}
    drag=null;
  }
  r.addEventListener('pointerup',end);
  r.addEventListener('pointercancel',end);
  r.addEventListener('dblclick',function(e){
    e.preventDefault();
    try{ localStorage.removeItem(INK_W_KEY); }catch(err){}
    applyInkWidth();
  });
}
/* 框选浮条：选中几笔就露出来几个操作。
   选中按页记在 inkSelMap 里，所以切页不丢，能跨页删/换色。 */
function inkSelSync(){
  if(!ink||!ink.getSelection) return;
  var cur=ink.getSelection();
  if(cur && cur.length) inkSelMap[inkPageIdx]=cur; else delete inkSelMap[inkPageIdx];
}
function inkSelTotal(){
  var n=0, pages=0, k;
  for(k in inkSelMap){
    var pi=Number(k), arr=inkSelMap[k];
    if(!arr||!arr.length) continue;
    if(pi<0||pi>=inkPages.length){ delete inkSelMap[k]; continue; }
    n+=arr.length; pages++;
  }
  return { n:n, pages:pages };
}
function inkSelUI(){
  var bar=$('inkSelBar'); if(!bar) return;
  var t=inkSelTotal();
  bar.hidden = t.n<=0;
  var el=$('inkSelN');
  if(el) el.textContent='已选 '+t.n+' 笔'+(t.pages>1?(' · '+t.pages+' 页'):'');
  var un=$('inkSelUndo'); if(un) un.hidden = !inkCrossUndo;
}
/* 选中要跟着页码挪：加页/删页之后把 key 整体平移 */
function inkSelShift(at, delta){
  var m={}, k;
  for(k in inkSelMap){
    var i=Number(k);
    var ni = i>=at ? i+delta : i;
    if(ni>=0) m[ni]=inkSelMap[k];
  }
  inkSelMap=m;
}
/* 跨页删除/换色前先拍个快照，能一次性撤销 */
function inkSelSnapshot(){
  var snap={ pages:{} }, k;
  for(k in inkSelMap){
    var pi=Number(k);
    if(inkSelMap[k] && inkSelMap[k].length && inkPages[pi]) snap.pages[pi]=inkPages[pi].slice();
  }
  return snap;
}
function inkCrossRestore(){
  if(!inkCrossUndo) return;
  var k;
  for(k in inkCrossUndo.pages) inkPages[Number(k)] = inkCrossUndo.pages[k].slice();
  inkCrossUndo=null;
  inkSelMap={};
  ink.load({ w:ink.doc.width, h:ink.doc.height, strokes:inkPages[inkPageIdx]||[] });
  inkSelUI(); inkInfo(); inkPageUI();
  onInkChange();
  setStatus('撤销完成', true);
}
/* 删除：单页走引擎（可逐笔撤销），多页直接改各页并给一次快照 */
function inkDelSelection(){
  if(!ink) return;
  var t=inkSelTotal();
  if(t.n<=0) return;
  inkSyncPage();
  if(t.pages>1){
    var snap=inkSelSnapshot(), k;
    for(k in inkSelMap){
      var pi=Number(k), arr=(inkSelMap[k]||[]).slice().sort(function(a,b){ return b-a; });
      var pg=inkPages[pi]; if(!pg) continue;
      for(var i=0;i<arr.length;i++) pg.splice(arr[i],1);
    }
    inkCrossUndo=snap;
    inkSelMap={};
    ink.load({ w:ink.doc.width, h:ink.doc.height, strokes:inkPages[inkPageIdx]||[] });
    inkSelUI(); inkInfo();
    onInkChange();
    setStatus('删掉了 '+t.n+' 笔（'+t.pages+' 页），浮条上能撤销这一次', true);
    return;
  }
  if(ink.deleteSelection()){ inkSelSync(); inkSelUI(); inkInfo(); }
}
/* 剪切到下一页：把当前页选中的笔画搬到下页末尾，挪完翻过去并保持选中。
   跨页选中时不做（会同时改动多页，容易搬乱），先提示取消。 */
function inkCutToNextPage(){
  if(!ink) return;
  var cur=ink.getSelection();
  if(!cur || !cur.length){ setStatus('先在当前页框选要挪的笔画', true); return; }
  if(inkSelTotal().pages>1){ setStatus('跨页选中时不能剪切：先点「取消」，只选当前页的笔画', true); return; }
  inkSyncPage();
  var from=inkPageIdx, to=from+1;
  if(to>=inkPages.length) inkPages.push([]);        /* 没有下一页就补一页 */
  var src=inkPages[from]||[], dst=inkPages[to]||(inkPages[to]=[]);
  var snap={ pages:{} };
  snap.pages[from]=src.slice();
  snap.pages[to]=dst.slice();

  var idx=cur.slice().sort(function(a,b){ return a-b; });
  var moved=[], i;
  for(i=idx.length-1;i>=0;i--){ moved.unshift(src.splice(idx[i],1)[0]); }
  var base=dst.length;
  for(i=0;i<moved.length;i++) dst.push(moved[i]);

  inkCrossUndo=snap;
  inkSelMap={};
  ink.load({ w:ink.doc.width, h:ink.doc.height, strokes:src });   /* 先把引擎的当前页同步掉 */
  inkLoadPage(to);
  var sel=[];
  for(i=0;i<moved.length;i++) sel.push(base+i);
  ink.setSelection(sel);
  inkSelMap[to]=sel;
  inkSelUI(); inkPageUI(); inkInfo();
  onInkChange();
  setStatus('把 '+moved.length+' 笔挪到第 '+(to+1)+' 页了，还选着，可以接着拖/缩放', true);
}

/* 换色：同样分单页/多页 */
function inkRecolorSelection(c){
  if(!ink||!c) return;
  var t=inkSelTotal();
  if(t.n<=0) return;
  inkSyncPage();
  if(t.pages>1){
    var snap=inkSelSnapshot(), k;
    for(k in inkSelMap){
      var pi=Number(k), arr=inkSelMap[k]||[], pg=inkPages[pi];
      if(!pg) continue;
      for(var i=0;i<arr.length;i++){
        var s=pg[arr[i]];
        if(s) pg[arr[i]]={ t:s.t, c:c, w:s.w, p:s.p, shape:s.shape };
      }
    }
    inkCrossUndo=snap;
    ink.load({ w:ink.doc.width, h:ink.doc.height, strokes:inkPages[inkPageIdx]||[] });
    inkSelUI();
    onInkChange();
    setStatus('换了 '+t.n+' 笔的颜色（'+t.pages+' 页）', true);
    return;
  }
  if(ink.recolorSelection(c)) inkInfo();
}
function bindInkDock(){
  var dock=$('inkDock'); if(!dock||dock._bound) return; dock._bound=true;
  inkCfgLoad();
  $('inkClose').onclick=function(){ closeInk(); };
  $('inkExp').onclick=inkExport;
  if($('inkSrcBtn')) $('inkSrcBtn').onclick=function(){
    inkSrcOpen=!inkSrcOpen;
    inkRenderSrc();
  };
  if($('inkIns')) $('inkIns').onclick=inkInsertNode;
  if($('inkSnap')) $('inkSnap').onclick=function(){
    inkCfgLoad(); inkCfg.snap = inkCfg.snap===false; inkCfgSave();
    if(ink) ink.setShapeSnap(inkCfg.snap);
    inkPaintUI();
    setStatus(inkCfg.snap?'一笔成形已打开：歪的一笔会变成直线/矩形/椭圆':'一笔成形已关闭，手写原样保留', true);
  };
  if($('inkGSnap')) $('inkGSnap').onclick=function(){
    inkCfgLoad(); inkCfg.gsnap = inkCfg.gsnap!==true; inkCfgSave();
    if(ink) ink.setGridSnap(inkCfg.gsnap);
    inkPaintUI();
    setStatus(inkCfg.gsnap?'吸附打开：拖动会贴到网格上':'吸附关闭：拖动按手感自由移', true);
  };
  if($('inkPrev')) $('inkPrev').onclick=function(){ inkGoPage(inkPageIdx-1); };
  if($('inkNext')) $('inkNext').onclick=function(){ inkGoPage(inkPageIdx+1); };
  if($('inkAddP')) $('inkAddP').onclick=inkAddPage;
  if($('inkDelP')) $('inkDelP').onclick=inkDelPage;
  $('inkUndo').onclick=function(){ if(ink) ink.undo(); };
  $('inkRedo').onclick=function(){ if(ink) ink.redo(); };
  $('inkClear').onclick=function(){
    if(!ink||!ink.strokeCount()) return;
    appConfirm('清空这一页的手写？（可以撤销）', function(){ ink.clear(); }, '清空', '清空这一页');
  };
  $('inkPen').onclick=function(){
    inkCfgLoad(); inkCfg.penOnly=!inkCfg.penOnly; inkCfgSave();
    if(ink) ink.setPenOnly(inkCfg.penOnly);
    inkPaintUI(); inkInfo();
    setStatus(inkCfg.penOnly?'只认触控笔：手指导航、手掌不落笔':'手指也可以写（平板拿笔时建议开「仅笔」）', true);
  };
  var i, els;
  els=dock.querySelectorAll('[data-tool]');
  for(i=0;i<els.length;i++) els[i].onclick=function(){
    inkCfgLoad(); inkCfg.tool=this.getAttribute('data-tool'); inkCfgSave();
    if(ink) ink.setTool(inkCfg.tool);
    inkPaintUI();
    if(inkCfg.tool==='select') setStatus('框选：框内按住=移动，四角白块=等比缩放，顶上圆点=旋转（每 15° 吸附）；切页后选中还在，能跨页删/换色', true);
  };
  els=dock.querySelectorAll('[data-color]');
  for(i=0;i<els.length;i++) els[i].onclick=function(){
    inkCfgLoad(); inkCfg.color=this.getAttribute('data-color'); inkCfgSave();
    if(ink) ink.setColor(inkCfg.color);
    inkPaintUI();
  };
  els=dock.querySelectorAll('[data-size]');
  for(i=0;i<els.length;i++) els[i].onclick=function(){
    inkCfgLoad(); inkCfg.size=Number(this.getAttribute('data-size'))||4; inkCfgSave();
    if(ink) ink.setSize(inkCfg.size);
    inkPaintUI();
  };
  /* 框选浮条：有选中才出现 */
  var sb=$('inkSelBar');
  if(sb){
    $('inkSelNone').onclick=function(){
      if(ink) ink.clearSelection();
      inkSelMap={}; inkCrossUndo=null; inkSelUI();
    };
    $('inkSelDel').onclick=inkDelSelection;
    if($('inkSelCut')) $('inkSelCut').onclick=inkCutToNextPage;
    if($('inkSelUndo')) $('inkSelUndo').onclick=inkCrossRestore;
    var sc=sb.querySelectorAll('[data-selcolor]');
    for(i=0;i<sc.length;i++) sc[i].onclick=function(){
      var c=this.getAttribute('data-selcolor');
      inkCfgLoad(); inkCfg.color=c; inkCfgSave(); inkPaintUI();
      if(ink) ink.setColor(c);
      inkRecolorSelection(c);
    };
  }
  bindInkResize();
  /* 抽屉里 Ctrl/⌘+Z 撤销、加 Shift 重做；别让导图或浏览器抢走 */
  dock.addEventListener('keydown',function(e){
    if(!ink) return;
    if((e.key==='Delete'||e.key==='Backspace') && ink.selectCount && ink.selectCount()>0){
      e.preventDefault(); e.stopPropagation(); inkDelSelection(); return;
    }
    if((e.ctrlKey||e.metaKey)&&(e.key==='z'||e.key==='Z')){
      e.preventDefault(); e.stopPropagation();
      if(e.shiftKey) ink.redo(); else ink.undo();
    }
  });
  /* 点画布不会给抽屉焦点，所以删除键挂到 document 上；只在这个抽屉开着且有选中时接管 */
  document.addEventListener('keydown',function(e){
    if(!inkOpen||!ink||!document.getElementById('inkDock').classList.contains('open')) return;
    if(!ink.selectCount||ink.selectCount()<=0) return;
    var tg=e.target, tag=(tg&&tg.tagName||'').toUpperCase();
    if(tag==='INPUT'||tag==='TEXTAREA'||(tg&&tg.isContentEditable)) return;
    if(e.key==='Delete'||e.key==='Backspace'){ e.preventDefault(); inkDelSelection(); }
    else if(e.key==='Escape'){ e.preventDefault(); ink.clearSelection(); }
  });
  /* 关窗口/切后台前把没落盘的一笔补上 */
  window.addEventListener('visibilitychange',function(){ if(document.hidden&&inkOpen&&ink) inkFlush(); });
  window.addEventListener('beforeunload',function(){ if(inkOpen&&ink) inkFlush(); });
}

function bindNodeOps(){
  var bar = $('nodeOps');
  if(!bar || bar._nodeOpsBound) return;
  bar._nodeOpsBound = true;
  var noEdit = $('noEdit');
  if(noEdit) noEdit.onclick = function(){ var t = nodeOpsTarget; if(t) openRichTextEdit(t.nodeObj, t); };
  var noChild = $('noChild');
  if(noChild) noChild.onclick = function(){ addChildToSelected(); };
  var noSib = $('noSib');
  if(noSib) noSib.onclick = function(){
    var t = nodeOpsTarget;
    if(!t || !mind) return;
    if(!t.nodeObj.parent){ setStatus('中心主题没有同级', true); return; }
    try{ mind.selectNode(t); mind.insertSibling('after'); queueSave(); }catch(e){ setStatus('加同级失败：'+(e && e.message), true); }
    scheduleNodeOps();
  };
  var noImg = $('noImg');
  if(noImg) noImg.onclick = function(){
    var t = nodeOpsTarget;
    if(t && mind){ try{ mind.selectNode(t); }catch(e){} }
    openImgPick('node');
    scheduleNodeOps();
  };
  var noInk = $('noInk');
  if(noInk) noInk.onclick = function(){ openInkForSelected(); };
  var noDel = $('noDel');
  if(noDel) noDel.onclick = function(){
    var t = nodeOpsTarget;
    if(!t || !mind) return;
    if(!t.nodeObj.parent){ setStatus('中心主题不能删，只能删它下面的节点', true); return; }
    try{ mind.removeNode(t); queueSave(); setStatus('已删除（Ctrl+Z 可撤销）', true); }
    catch(e){ setStatus('删除失败：'+(e && e.message), true); }
    scheduleNodeOps();
  };
  var fab = $('tbAddChild');   /* 原生工具栏里的那颗「加子节点」：注入时已绑过，这里只兜一次 */
  if(fab && !fab._bound){ fab._bound = true; fab.onclick = function(e){ if(e) e.preventDefault(); addChildToSelected(); }; }
  /* 选中状态变化的几个入口：画布点击、键盘方向键/Tab、库的 operation、缩放刷新 */
  document.addEventListener('keyup', function(e){
    if(!mind) return;
    if(/^(Arrow|Tab|Home|End|Page|Enter|Escape|Esc)/.test(e.key || '')) scheduleNodeOps();
  }, true);
  document.addEventListener('click', function(e){
    if(!mind) return;
    var t = e.target;
    if(t && t.closest && t.closest('#nodeOps,#mselBar,#tbAddChild,.modal,#map .me-menu')) return;
    scheduleNodeOps();
  }, false);
  window.addEventListener('resize', scheduleNodeOps);
}

function bindMsel(){
  var bar = $('mselBar');
  if(!bar || bar._mselBound) return;
  bar._mselBound = true;
  $('mselErr').onclick = function(){ batchToggleTag(pickTargetNodes(), '易错'); };
  $('mselKey').onclick = function(){ batchToggleTag(pickTargetNodes(), '重点'); };
  $('mselTag').onclick = function(){ openTagModal(); };
  $('mselDone').onclick = function(){ exitMsel(); };
  /* 画布上的 click 总入口（在 initTouchPan 之前绑好，先于库的单击处理）：
     1) 手势刚结束时的那一次合成 click 直接吃掉，避免顺手选中节点；
     2) Ctrl/Shift/⌘ + 点 = 多选加/减；
     3) 多选模式下的普通点击 = 加/减，点空白退出——这样库的单击不会把多选冲掉。 */
  var map = $('map');
  if(map) map.addEventListener('click', function(e){
    if(Date.now() < touchEatUntil){ touchEatUntil = 0; e.stopPropagation(); e.preventDefault(); return; }
    var t = e.target, nd = (t && t.closest) ? t.closest('me-tpc') : null;
    if(e.ctrlKey || e.metaKey || e.shiftKey){
      if(!nd) return;
      e.preventDefault(); e.stopPropagation();
      if(!msel.on) enterMsel(nd); else toggleMselNode(nd);
      return;
    }
    if(msel.on){
      e.preventDefault(); e.stopPropagation();
      if(nd) toggleMselNode(nd); else exitMsel();
    }
  }, true);
  /* 多选时别让双击进编辑态（会把选中全部清掉） */
  if(map) map.addEventListener('dblclick', function(e){
    if(msel.on){ e.preventDefault(); e.stopPropagation(); }
  }, true);
  document.addEventListener('keydown', function(e){
    if((e.key === 'Escape' || e.key === 'Esc') && msel.on){ exitMsel(); }
  });
}

function initTouchPan(){
  var map = $('map');
  if(!map || map._touchPanBound) return;
  map._touchPanBound = true;
  var st = null, pinch = null, lp = null, boxStart = null;
  /* 框选的矩形层：只建一次，用 fixed + 屏幕坐标，滚动/缩放都不用换算 */
  function boxEl(){
    var d = document.getElementById('boxSel');
    if(!d){ d = document.createElement('div'); d.id = 'boxSel'; d.className = 'box-sel'; document.body.appendChild(d); }
    return d;
  }
  function drawBox(){
    if(!boxStart) return;
    var d = boxEl(), b = boxStart;
    d.style.display = 'block';
    d.style.left = Math.min(b.x0, b.x1) + 'px';
    d.style.top = Math.min(b.y0, b.y1) + 'px';
    d.style.width = Math.abs(b.x1 - b.x0) + 'px';
    d.style.height = Math.abs(b.y1 - b.y0) + 'px';
  }
  /* 中心点落在框内即算选中（比"相交"更符合手指画框的直觉） */
  function elsInRect(r){
    var out = [], els = map.querySelectorAll('me-tpc');
    for(var i=0;i<els.length;i++){
      var b = els[i].getBoundingClientRect();
      var cx = (b.left + b.right) / 2, cy = (b.top + b.bottom) / 2;
      if(cx >= r.left && cx <= r.right && cy >= r.top && cy <= r.bottom) out.push(els[i]);
    }
    return out;
  }
  function finishBox(){
    var b = boxStart; boxStart = null;
    var d = document.getElementById('boxSel'); if(d) d.style.display = 'none';
    touchEatUntil = Date.now() + 500;   /* 松手后那一次合成 click 别把刚框好的选择冲掉 */
    if(!b) return;
    if(!b.moved){ setStatus('已取消框选', false); return; }
    var r = { left:Math.min(b.x0,b.x1), top:Math.min(b.y0,b.y1), right:Math.max(b.x0,b.x1), bottom:Math.max(b.y0,b.y1) };
    var hit = elsInRect(r);
    if(!hit.length){ setStatus('框选没框到节点', false); return; }
    msel.on = true;
    document.body.classList.add('msel-on');
    try{ if(mind && mind.selectNodes) mind.selectNodes(hit); }catch(e){}
    mselRefresh();
    setStatus('已选 ' + hit.length + ' 个：可批量易错 / 重点 / 标签', false);
  }
  function box(){ return map.querySelector('.map-container') || map; }
  function twoDist(a, b){
    var dx = a.clientX - b.clientX, dy = a.clientY - b.clientY;
    return Math.sqrt(dx*dx + dy*dy) || 1;
  }
  function curScale(){ try{ return (mind && mind.scaleVal) || 1; }catch(e){ return 1; } }
  /* .map-canvas 是 20000×20000、transform-origin 在正中心（库默认），
     所以缩放时按「中心点」换算滚动，不能按左上角算，否则一捏就往对角线跑 */
  function canvasEl(){ return map.querySelector('.map-canvas'); }
  function originOf(){
    var cv = canvasEl();
    return cv ? { x: cv.offsetWidth / 2, y: cv.offsetHeight / 2, el: cv } : null;
  }
  function midOf(e){
    var t1 = e.touches[0], t2 = e.touches[1];
    return { x: (t1.clientX + t2.clientX) / 2, y: (t1.clientY + t2.clientY) / 2 };
  }
  map.addEventListener('touchstart', function(e){
    st = null;
    if(e.touches.length >= 2){
      /* 双指：捏合缩放 + 双指平移。必须这里就掐掉，否则库会把它当框选 */
      e.stopPropagation();
      if(e.cancelable) e.preventDefault();
      var c = box(), r = c.getBoundingClientRect();
      var m = midOf(e), o = originOf();
      pinch = {
        d0: twoDist(e.touches[0], e.touches[1]), s0: curScale(),
        mx: m.x - r.left, my: m.y - r.top,   /* 双指中点（相对滚动容器可视区） */
        sl: c.scrollLeft, st: c.scrollTop, c: c, o: o,
        zooming: false, last: curScale()
      };
      /* 库给 .map-canvas 加了 transition:transform .3s，捏合时会拖泥带水、看着特别灵敏，先关掉 */
      if(o && o.el) o.el.style.transition = 'none';
      return;
    }
    pinch = null;
    if(e.touches.length !== 1) return;
    e.stopPropagation();                             /* 关键：掐掉库的框选，不然一滑就选中一片节点 */
    var t = e.touches[0], tg = e.target;
    if(tg && tg.closest && tg.closest('a[href],button,input,textarea,select,iframe,[contenteditable],[contenteditable="true"],#input-box,.me-menu,.mind-elixir-toolbar')) return;
    var c2 = box();
    var nd = (tg && tg.closest) ? tg.closest('me-tpc') : null;
    if(nd){
      /* 手指落在节点上：完全不接管，交给库自己的拖动/长按移动节点。
         （节点菜单已经删掉，长按节点不会再弹任何东西，就是单纯拖着走） */
      st = null;
      return;
    }
    st = { x:t.clientX, y:t.clientY, l:c2.scrollLeft, tp:c2.scrollTop, moved:false, c:c2, nd:null, lpFired:false };
    /* 空白处按住 550ms → 进入框选：之后手指拖出矩形，松手按框内节点选中。
       （平板没有 Ctrl 键，拖动已被平移占用，只能靠"长按空白"把两种手势切开） */
    lp = { x:t.clientX, y:t.clientY };
    lp.timer = setTimeout(function(){
      lp = null;
      if(!st || st.moved) return;
      st.lpFired = true;
      boxStart = { x0:st.x, y0:st.y, x1:st.x, y1:st.y, moved:false };
      drawBox();   /* 立刻亮出一个点，告诉用户"已经進框选了" */
      try{ if(navigator.vibrate) navigator.vibrate(12); }catch(e2){}
      setStatus('框选：拖动手指框住节点，松手完成', false);
    }, 550);
  }, {capture:true, passive:false});
  map.addEventListener('touchmove', function(e){
    if(pinch){
      e.stopPropagation();
      if(e.cancelable) e.preventDefault();
      if(e.touches.length < 2) return;
      var c = pinch.c, r = c.getBoundingClientRect();
      var m = midOf(e), px = m.x - r.left, py = m.y - r.top;
      var d = twoDist(e.touches[0], e.touches[1]);
      if(!pinch.zooming){
        /* 指间距变化不到 8% 就当纯平移：两指一起挪 = 拖画布，不会因为手抖突然缩放 */
        if(Math.abs(d / pinch.d0 - 1) < 0.08){
          c.scrollLeft = pinch.sl - (px - pinch.mx);
          c.scrollTop = pinch.st - (py - pinch.my);
          return;
        }
        /* 真的要缩放了：就地重设基准，从这里开始 1:1 跟手 */
        pinch.zooming = true;
        pinch.d0 = d; pinch.s0 = curScale(); pinch.last = pinch.s0;
        pinch.sl = c.scrollLeft; pinch.st = c.scrollTop;
        pinch.mx = px; pinch.my = py;
      }
      var ns = Math.max(0.4, Math.min(2.0, pinch.s0 * (d / pinch.d0)));
      ns = Math.round(ns * 200) / 200;                 /* 0.005 步进，去掉微抖 */
      if(Math.abs(ns - pinch.last) >= 0.005){
        pinch.last = ns;
        if(mind && mind.scale) mind.scale(ns);
      }
      /* 绕画布中心缩放：中点下的内容保持在手指之间 */
      var o = pinch.o || originOf();
      if(o){
        var k = ns / pinch.s0;
        c.scrollLeft = o.x + (pinch.sl + pinch.mx - o.x) * k - px;
        c.scrollTop = o.y + (pinch.st + pinch.my - o.y) * k - py;
      }
      return;
    }
    if(boxStart){
      /* 框选中：手指只管画矩形，不平移 */
      e.stopPropagation();
      if(e.cancelable) e.preventDefault();
      if(e.touches.length !== 1) return;
      var tb = e.touches[0];
      boxStart.x1 = tb.clientX; boxStart.y1 = tb.clientY;
      if(!boxStart.moved && (Math.abs(boxStart.x1 - boxStart.x0) + Math.abs(boxStart.y1 - boxStart.y0)) > 4) boxStart.moved = true;
      drawBox();
      return;
    }
    if(lp && e.touches.length === 1){
      var t1 = e.touches[0];
      if(Math.abs(t1.clientX - lp.x) + Math.abs(t1.clientY - lp.y) > 10){ clearTimeout(lp.timer); lp = null; }
    }
    if(!st || e.touches.length !== 1) return;
    var t = e.touches[0];
    var dx = t.clientX - st.x, dy = t.clientY - st.y;
    if(!st.moved && Math.abs(dx) + Math.abs(dy) < 8) return;   /* 手抖不算滑动 */
    st.moved = true;
    if(e.cancelable) e.preventDefault();
    e.stopPropagation();
    st.c.scrollLeft = st.l - dx;
    st.c.scrollTop = st.tp - dy;
  }, {capture:true, passive:false});
  /* Safari 的页面级双指缩放（gesture*）也挡掉，否则会和捏合抢手势 */
  map.addEventListener('gesturestart', function(e){ if(e.cancelable) e.preventDefault(); }, { passive:false });
  map.addEventListener('gesturechange', function(e){ if(e.cancelable) e.preventDefault(); }, { passive:false });
  function endTouch(e){
    if(lp){ clearTimeout(lp.timer); lp = null; }
    if(pinch && (!e.touches || e.touches.length < 2)){
      /* 捏合结束：把库的过渡动画还回去（单指/滚轮缩放时还想保留那点顺滑） */
      if(pinch.o && pinch.o.el) pinch.o.el.style.transition = '';
      pinch = null;
      touchEatUntil = Date.now() + 400;   /* 捏合结束后别让合成的 click 选中节点 */
    }
    if(boxStart){ finishBox(); st = null; return; }
    if(!st) return;
    /* 多选模式下：轻点节点 = 加/减选，轻点空白 = 退出（都不交给库的单击选中） */
    if(!st.moved && !st.lpFired && msel.on){
      if(st.nd){ toggleMselNode(st.nd); touchEatUntil = Date.now() + 400; }
      else { exitMsel(); touchEatUntil = Date.now() + 400; }
      st = null;
      return;
    }
    if(st.moved) touchEatUntil = Date.now() + 400;
    st = null;
  }
  map.addEventListener('touchend', endTouch, {capture:true, passive:true});
  map.addEventListener('touchcancel', endTouch, {capture:true, passive:true});
  /* 长按选节点时别弹系统的右键菜单（挡住手指） */
  map.addEventListener('contextmenu', function(e){
    if(isTouchUI()){ e.preventDefault(); e.stopPropagation(); }
  }, true);
  map.addEventListener('click', function(e){
    /* 只吃掉滑动后紧跟的那一次 click；吃完立刻失效，避免 0.3s 内的正常轻点被连坐 */
    if(Date.now() < touchEatUntil){
      touchEatUntil = 0;
      e.stopPropagation(); e.preventDefault();
    }
  }, true);
}

/* 工具栏「⋯ 更多」下拉：必须不依赖「有没有打开笔记」——
   以前这段绑在 initMind() 里，笔记列表为空时 initMind 根本不会被调用，
   点 ⋯ 毫无反应（云同步、使用说明这些恰恰是空列表时最需要的入口） */
/* 索引丢了但正文还在库里时的自救：IndexedDB 里有多少篇就重建多少篇索引。
   典型场景：早先拉取只写了正文没写索引、或清过 localStorage。 */
function recoverIndexFromStore(cb){
  noteStoreGetAll(function(map){
    var ids = Object.keys(map || {});
    if(!ids.length){ cb && cb(0); return; }
    var list = [], now = Date.now();
    for(var i=0;i<ids.length;i++){
      var d = map[ids[i]] || {}, root = d.nodeData || {};
      list.push({
        id: ids[i],
        name: String(plainTopic(root.topic) || '').trim() || ('本地笔记 ' + (i+1)),
        folder: '未分类', created: now, updated: now
      });
    }
    saveNotes(list);
    cb && cb(list.length);
  });
}

/* ---------- 全量备份 / 恢复 ----------
   轻量云同步只带笔记树，图片在图片库、笔迹在另一个库、标签偏好散在 localStorage，
   换域名（origin 变了 IndexedDB 就读不到）时会整批丢。这里把整个 origin 的本地数据
   打成一份 JSON：localStorage 全部键 + 每个 IndexedDB 库每条记录（Blob 转 data URL）。
   恢复时按备份里的版本重建库和对象仓库，再逐条写回。 */
var BK_APP = 'mindmap-notes', BK_V = 1;
var BK_KNOWN_DB = ['mm-notes-db', 'mm-imgs', 'mm-ink-db'];

/* 把一条记录里的 Blob 换成 data URL（图片库的 blob 字段），其余原样 */
function bkPackRecord(v, cb){
  if(v instanceof Blob){
    blobToBase64(v, function(u){ cb({ __blob:1, dataUrl:u||'', type:v.type||'' }); });
    return;
  }
  if(v && typeof v==='object' && !Array.isArray(v)){
    var keys=Object.keys(v), out={}, i=0;
    (function step(){
      if(i>=keys.length){ cb(out); return; }
      var k=keys[i++], val=v[k];
      if(val instanceof Blob){
        blobToBase64(val, function(u){ out[k]={ __blob:1, dataUrl:u||'', type:val.type||'' }; step(); });
      } else { out[k]=val; step(); }
    })();
    return;
  }
  cb(v);
}
function bkUnpackRecord(v){
  if(!v || typeof v!=='object') return v;
  if(v.__blob) return base64ToBlob(v.dataUrl) || new Blob([]);
  if(Array.isArray(v)) return v;
  var out={}, k;
  for(k in v){
    if(v[k] && typeof v[k]==='object' && v[k].__blob) out[k]=base64ToBlob(v[k].dataUrl) || new Blob([]);
    else out[k]=v[k];
  }
  return out;
}

/* 把一个库整体读出来：{version, stores:{名字:{keyPath,autoIncrement,records:[]}}} */
function bkDumpDB(name, cb){
  if(!window.indexedDB){ cb(null); return; }
  var req;
  try{ req=indexedDB.open(name); }catch(e){ cb(null); return; }
  req.onerror=function(){ cb(null); };
  req.onsuccess=function(e){
    var db=e.target.result, out={ version:db.version, stores:{} }, names=[], i;
    for(i=0;i<db.objectStoreNames.length;i++) names.push(db.objectStoreNames[i]);
    if(!names.length){ db.close(); cb(out); return; }
    var idx=0;
    (function nextStore(){
      if(idx>=names.length){ db.close(); cb(out); return; }
      var sname=names[idx++], st, rq;
      try{ st=db.transaction(sname,'readonly').objectStore(sname); rq=st.getAll(); }
      catch(err){ nextStore(); return; }
      rq.onerror=function(){ nextStore(); };
      rq.onsuccess=function(){
        var recs=rq.result||[], packed=[];
        out.stores[sname]={ keyPath:(st.keyPath===undefined?null:st.keyPath), autoIncrement:!!st.autoIncrement, records:packed };
        var j=0;
        (function nextRec(){
          if(j>=recs.length){ nextStore(); return; }
          bkPackRecord(recs[j++], function(v){ packed.push(v); nextRec(); });
        })();
      };
    })();
  };
}

function bkCountRecords(idb){
  var n=0, k, s;
  for(k in (idb||{})){
    var stores=(idb[k]&&idb[k].stores)||{};
    for(s in stores) n += ((stores[s]&&stores[s].records)||[]).length;
  }
  return n;
}

function bkExportAll(){
  setStatus('正在打包本地数据（含图片，可能要几秒）…', false);
  var ls={}, i;
  try{
    for(i=0;i<localStorage.length;i++){
      var k=localStorage.key(i);
      ls[k]=localStorage.getItem(k);
    }
  }catch(e){}
  var names=BK_KNOWN_DB.slice(), idb={}, qi=0;
  (function nextDB(){
    if(qi>=names.length){
      var dump={ app:BK_APP, v:BK_V, at:new Date().toISOString(), origin:location.origin,
                 ua:(navigator.userAgent||'').slice(0,140), ls:ls, idb:idb };
      var txt;
      try{ txt=JSON.stringify(dump); }catch(e){ setStatus('打包失败：'+((e&&e.message)||e), true); return; }
      var stamp=new Date().toISOString().slice(0,16).replace(/[-:T]/g,'');
      var fname='mindmap-backup-'+stamp+'.json';
      try{
        var blob=new Blob([txt], { type:'application/json' });
        var url=URL.createObjectURL(blob), a=document.createElement('a');
        a.href=url; a.download=fname;
        document.body.appendChild(a); a.click(); a.remove();
        setTimeout(function(){ try{ URL.revokeObjectURL(url); }catch(e){} }, 5000);
        var kb=Math.max(1, Math.round(txt.length/1024));
        setStatus('已导出 '+fname+'（约 '+kb+' KB，'+Object.keys(ls).length+' 个本地键、'+bkCountRecords(idb)+' 条库记录）', true);
      }catch(e){ setStatus('下载失败：'+((e&&e.message)||e), true); }
      return;
    }
    var name=names[qi++];
    bkDumpDB(name, function(d){ if(d) idb[name]=d; nextDB(); });
  })();
}

/* Promise 版 open，恢复流程里用 */
function bkIdbOpen(name, ver, upgrade){
  return new Promise(function(res, rej){
    var req = ver ? indexedDB.open(name, ver) : indexedDB.open(name);
    if(upgrade) req.onupgradeneeded = upgrade;
    req.onsuccess=function(){ res(req.result); };
    req.onerror=function(){ rej(req.error || new Error('open failed')); };
    req.onblocked=function(){ rej(new Error('数据库被占用，先关掉其它标签页')); };
  });
}

/* 按备份重建库/仓库，逐条写回；返回写入条数 */
async function bkRestoreIDB(idbDump){
  var names=Object.keys(idbDump||{}), total=0, n;
  for(n=0;n<names.length;n++){
    var name=names[n], d=idbDump[name]||{}, stores=d.stores||{}, snames=Object.keys(stores);
    if(!snames.length) continue;
    var db;
    try{ db=await bkIdbOpen(name); }catch(e){ continue; }
    var missing=snames.filter(function(s){ return !db.objectStoreNames.contains(s); });
    if(missing.length){
      var ver=db.version+1;
      db.close();
      db=await bkIdbOpen(name, ver, function(ev){
        var dd=ev.target.result;
        missing.forEach(function(s){
          var m=stores[s]||{};
          var opt=(m.keyPath===null||m.keyPath===undefined) ? { autoIncrement:!!m.autoIncrement }
                                                              : { keyPath:m.keyPath, autoIncrement:!!m.autoIncrement };
          try{ dd.createObjectStore(s, opt); }catch(e){}
        });
      });
    }
    for(var s2=0;s2<snames.length;s2++){
      var sname=snames[s2], recs=(stores[sname]&&stores[sname].records)||[];
      await new Promise(function(res){
        var tx, st;
        try{ tx=db.transaction(sname,'readwrite'); st=tx.objectStore(sname); st.clear(); }
        catch(e){ res(); return; }
        for(var r=0;r<recs.length;r++){
          try{ st.put(bkUnpackRecord(recs[r])); }catch(e){}
        }
        tx.oncomplete=function(){ total+=recs.length; res(); };
        tx.onerror=function(){ res(); };
        tx.onabort=function(){ res(); };
      });
    }
    db.close();
  }
  return total;
}

async function bkImportFile(file){
  var txt=await file.text();
  var dump=JSON.parse(txt);
  if(!dump || dump.app!==BK_APP) throw new Error('不是本应用的备份文件');
  var ls=dump.ls||{}, k;
  for(k in ls){ try{ localStorage.setItem(k, ls[k]); }catch(e){} }
  return await bkRestoreIDB(dump.idb);
}

function bindBackupUI(){
  var box = $('btnBackupBox'), fi = $('bkFile');
  if(box && !box._bk){ box._bk = 1; box.onclick = function(e){ e.stopPropagation(); var mm = $('moreMenu'); if(mm) mm.classList.add('hidden'); $('modalBackup').classList.add('show'); }; }
  var exp = $('bkBoxExport');
  if(exp) exp.onclick = function(){ try{ bkExportAll(); setStatus('已开始导出本地快照', false); }catch(e){ setStatus('导出失败：' + ((e && e.message) || e), true); } };
  var imp = $('bkBoxImport');
  if(imp) imp.onclick = function(){ if(fi) fi.click(); };
  var zp = $('bkBoxZip');
  if(zp) zp.onclick = function(){
    if(!AUTH){ setStatus('先登录账号再导出云端副本', false); openAuthDialog(); return; }
    $('modalBackup').classList.remove('show');
    try{ doCloudExport(); }catch(e){ setStatus('导出失败：' + ((e && e.message) || e), true); }
  };
  var cl = $('bkBoxClose');
  if(cl) cl.onclick = function(){ $('modalBackup').classList.remove('show'); };
  var mb = $('modalBackup');
  if(mb) mb.addEventListener('click', function(e){ if(e.target === this) this.classList.remove('show'); });
  if(fi && !fi._bk){
    fi._bk = 1;
    fi.onchange = function(){
      var f = fi.files && fi.files[0];
      if(!f) return;
      if(!confirm('导入会覆盖本机当前的笔记 / 图片 / 笔迹（' + f.name + '），继续？')){ fi.value = ''; return; }
      setStatus('正在恢复，别关页面…', false);
      bkImportFile(f).then(function(n2){
        setStatus('恢复完成：写入 ' + n2 + ' 条记录，正在刷新…', true);
        setTimeout(function(){ location.reload(); }, 900);
      }).catch(function(e){ setStatus('恢复失败：' + ((e && e.message) || e), true); });
      fi.value = '';
    };
  }
}

function bindMoreMenu(){
  var mb = $('btnMore'), mm = $('moreMenu');
  if(!mb || !mm || mb._moreBound) return;
  mb._moreBound = true;
  mb.addEventListener('click', function(e){
    e.stopPropagation();
    mm.classList.toggle('hidden');
    var lm3 = document.getElementById('layoutMenu'); if(lm3) lm3.classList.add('hidden');
  });
  document.addEventListener('click', function(e){
    if(!mm.classList.contains('hidden') && !mm.contains(e.target) && !mb.contains(e.target)) mm.classList.add('hidden');
  });
  mm.addEventListener('click', function(e){ if(e.target.closest('button')) mm.classList.add('hidden'); });
  /* 外观：单图标按钮，点一下就在深色 / 浅色之间切（已去掉「跟随系统」这一档） */
  var bt = $('btnTheme');
  if(bt){
    bt.addEventListener('click', function(){ setThemeMode(isDark() ? 'light' : 'dark'); });
  }
  syncThemeBtn();
  /* 移动端插图入口（PC 也能用，只是 PC 更方便直接拖/粘） */
  var bi = $('btnInsertImg');
  if(bi) bi.addEventListener('click', function(){ openImgPick('node'); });
  /* 分享 */
  var bsh = $('btnShare');
  if(bsh && !bsh._sb){ bsh._sb = 1; bsh.addEventListener('click', function(){ shareCurrentNote(); }); }
  var shc = $('shareClose');
  if(shc && !shc._sb){ shc._sb = 1; shc.addEventListener('click', function(){ $('modalShare').classList.remove('show'); }); }
  var shcp = $('shareCopy');
  if(shcp && !shcp._sb){ shcp._sb = 1; shcp.addEventListener('click', function(){ shareCopy(); }); }
  var shg = $('shareGen');
  if(shg && !shg._sb){ shg._sb = 1; shg.addEventListener('click', function(){ shareCurrentNote(); }); }
  var sho = $('shareOpen');
  if(sho && !sho._sb){ sho._sb = 1; sho.addEventListener('click', function(){ var v=$('shareUrl') && $('shareUrl').value; if(!v){ setStatus('先生成链接', true); return; } window.open(v, '_blank'); }); }
}

/* 云端/历史数据里可能混进 null 标签（库的 escapeHtml 直接 .replace 会炸整棵树），
   渲染和落盘前统一清洗：tags 只留非空字符串，topic/children 形态兜底 */
/* ===== 布局方向（视图级偏好，存 localStorage，跨笔记保持） ===== */
var _LAYOUT_IDX = { left:0, right:1, side:2 };
function layoutPref(){
  var v = "right";
  try{ v = localStorage.getItem("mm_layout") || "right"; }catch(e){}
  return _LAYOUT_IDX[v] === undefined ? "right" : v;
}
function layoutDirConst(){
  var p = layoutPref();
  return p === "left" ? MindElixir.LEFT : (p === "side" ? MindElixir.SIDE : MindElixir.RIGHT);
}
function curLayoutName(){
  if(mind && typeof mind.direction === "number"){
    if(mind.direction === 0) return "left";
    if(mind.direction === 2) return "side";
    if(mind.direction === 1) return "right";
  }
  return layoutPref();
}
function syncLayoutBtn(){
  var b = document.getElementById("btnLayout");
  if(!b) return;
  var n = curLayoutName();
  var LAB = { left:"左向", right:"右向", side:"双向" };
  b.textContent = LAB[n] + " ▾";
  b.title = "布局方向：" + LAB[n] + "（点开可切换 右向 / 左向 / 双向）";
  var items = document.querySelectorAll("#layoutMenu button[data-dir]");
  for(var i=0;i<items.length;i++){
    items[i].classList.toggle("on", items[i].getAttribute("data-dir") === n);
  }
}
function setLayout(dir, center){
  if(dir !== "left" && dir !== "right" && dir !== "side") dir = "right";
  try{ localStorage.setItem("mm_layout", dir); }catch(e){}
  if(mind){
    var ok = false;
    try{
      if(dir === "left" && typeof mind.initLeft === "function"){ mind.initLeft(); ok = true; }
      else if(dir === "side" && typeof mind.initSide === "function"){ mind.initSide(); ok = true; }
      else if(typeof mind.initRight === "function"){ mind.initRight(); ok = true; }
    }catch(e){ ok = false; }
    if(!ok){ try{ mind.direction = _LAYOUT_IDX[dir]; if(mind.refresh) mind.refresh(); }catch(e){} }
    if(center !== false){ try{ if(mind.toCenter) mind.toCenter(); }catch(e){} }
    try{ scheduleLinkRedraw(); }catch(e){}
    try{ attachTagDeco(); }catch(e){}
  }
  syncLayoutBtn();
  return dir;
}
function bindLayoutMenu(){
  var lb = document.getElementById("btnLayout"), lm = document.getElementById("layoutMenu");
  if(!lb || !lm){ return; }
  if(lb._layoutBound){ syncLayoutBtn(); return; }
  lb._layoutBound = true;
  lb.addEventListener("click", function(e){
    e.stopPropagation();
    lm.classList.toggle("hidden");
    var mm2 = document.getElementById("moreMenu"); if(mm2) mm2.classList.add("hidden");
    syncLayoutBtn();
  });
  document.addEventListener("click", function(e){
    if(!lm.classList.contains("hidden") && !lm.contains(e.target) && !lb.contains(e.target)) lm.classList.add("hidden");
  });
  lm.addEventListener("click", function(e){
    var it = e.target && e.target.closest ? e.target.closest("button[data-dir]") : null;
    if(!it) return;
    setLayout(it.getAttribute("data-dir"), true);
    lm.classList.add("hidden");
  });
  /* 库自带的左上三向工具条（左 / 右 / 双向）被点时，同步顶栏按钮上的当前状态 */
  document.addEventListener("click", function(e){
    try{ if(e.target && e.target.closest && e.target.closest(".mind-elixir-toolbar.lt")) setTimeout(syncLayoutBtn, 30); }catch(err){}
  });
  syncLayoutBtn();
}
function sanitizeTree(t){
  if(!t || typeof t !== 'object') return t;
  if(t.topic === null || t.topic === undefined) t.topic = '';
  else if(typeof t.topic !== 'string') t.topic = String(t.topic);
  if(t.tags !== undefined){
    if(!Array.isArray(t.tags)) delete t.tags;
    else {
      var keep = [];
      for(var i=0;i<t.tags.length;i++){
        var v = t.tags[i];
        if(typeof v === 'string'){ if(v.trim()) keep.push(v); }
        else if(v && typeof v === 'object'){
          var nm = v.name || v.text || v.label;
          if(nm !== null && nm !== undefined && String(nm).trim()) keep.push(String(nm));
        }
      }
      t.tags = keep;
    }
  }
  if(t.children !== undefined){
    if(!Array.isArray(t.children)) delete t.children;
    else for(var j=0;j<t.children.length;j++) sanitizeTree(t.children[j]);
  }
  return t;
}
function initMind(data){
  try{ sanitizeTree(data && data.nodeData); }catch(e){}
  if(mind){ try{ mind.destroy(); }catch(e){} }
  applyInlineHtml(data);
  mind = new MindElixir({
    el:'#map', direction:layoutDirConst(), draggable:true, editable:true,
    contextMenu:true, toolBar:true, keypress:true, overflowHidden:false, allowUndo:true,
    theme: isDark()? MindElixir.DARK_THEME : MindElixir.THEME
  });
  mind.init(data);
  /* 库里 init() 会自己套一遍 theme，但刷新/切主题后容器可能残留旧主题的底色：
     统按当前 isDark() 再刷一次，避免「浅色外壳 + 深色画布」 */
  refreshMindTheme();
  if(mind.toCenter) mind.toCenter();
  initTouchPan();
  attachTagDeco();
  /* 字体（含 KaTeX 字体）晚到时字形宽度会变 → 连线坐标失效；字体就绪后补一次重画 */
  try{
    if(document.fonts && document.fonts.ready) document.fonts.ready.then(function(){ scheduleLinkRedraw(); });
  }catch(e){}
  setTimeout(function(){ scheduleLinkRedraw(); }, 900);
  /* 历史数据里的徽标残留已清洗：立即回写一次，避免导出/编辑源带上垃圾 HTML */
  if(_badgeFixCount){ _badgeFixCount = 0; try{ queueSave(); }catch(e){} }
  mind.bus.addListener('operation', function(){ queueSave(); scheduleNodeOps(); });
  /* 换笔记 / 重新渲染后选中状态是空的，把底下的操作条复位 */
  hideNodeOps(); scheduleNodeOps();
  watchToolbar();   /* 往库的原生工具栏里补上「加子节点」图标（重建后会自己补回来） */
  try{ syncLayoutBtn(); }catch(e){}
  /* 撤销/重做：原生栈覆盖删除/编辑/移动/添加，完成后同步保存与标签徽标；
     库 refresh(prev) 会重新布局导致视图跳走，撤销后自动把镜头拉回操作节点 */
  if(!mind._undoWrapped){
    mind._undoWrapped = true;
    var _u = mind.undo, _r = mind.redo;
    function wrapUndoRedo(orig){
      return function(){
        var selEl = mind.currentNode || (mind.currentNodes && mind.currentNodes[0]);
        var selId = selEl && selEl.nodeObj ? selEl.nodeObj.id : null;
        if(orig) orig.call(mind);
        queueSave(); attachTagDeco();
        setTimeout(function(){
          if(selId){
            var el = document.querySelector('[data-nodeid="'+selId+'"]');
            if(el) { try{ centerElInMap(el); }catch(e){} }
          }
        }, 120);
      };
    }
    mind.undo = wrapUndoRedo(_u);
    mind.redo = wrapUndoRedo(_r);
  }
  /* 节点内联格式快捷键：Ctrl+B 粗体 / Ctrl+I 斜体 / Ctrl+D 删除线（toggle 包裹；
     Ctrl+S 与浏览器保存冲突，改用 Ctrl+D = delete/删除线）；
     修改后 fire operation 事件，让库 undo 栈能撤销这些快捷修改。
     监听绑在 document 上，去重标记也必须放 document：放 mind 上会随每次切换笔记
     重复绑定，一次按键触发 N 次 toggle，表现为「提示已取消但实际没变」 */
  if(!document._inlineHotkeyCapture){
    document._inlineHotkeyCapture = true;
    /* 必须用捕获阶段：库给节点编辑框 #input-box 的 keydown 里做了 stopPropagation，
       冒泡阶段收不到；捕获阶段先于它执行，才能接管 Ctrl+B/I/D */
    document.addEventListener('keydown', function(e){
      if(!mind || !mind.editable) return;
      if(!(e.ctrlKey || e.metaKey)) return;
      var k = (e.key || '').toLowerCase();
      if(k !== 'b' && k !== 'i' && k !== 'd') return;
      var tag = (e.target && e.target.tagName) || '';
      if(/INPUT|TEXTAREA/.test(tag)) return;   /* 富文本弹窗的 textarea：交给弹窗内 B/I/S 按钮 */
      var wrap = k === 'b' ? '**' : (k === 'i' ? '*' : '~~');
      var nm = k === 'b' ? '粗体' : (k === 'i' ? '斜体' : '删除线');

      /* ① 节点正处于库的 contenteditable 编辑框里 → 对「选中的那几段字」包裹语法，
         插入的是纯文本 **...**，blur 时库按 textContent 存回 topic，随后被 inlineHtml 渲染 */
      var editor = document.getElementById('input-box');
      if(editor && editor.isContentEditable){
        var sel = window.getSelection();
        if(sel && sel.rangeCount && !sel.isCollapsed){
          var range = sel.getRangeAt(0);
          if(editor.contains(range.commonAncestorContainer)){
            var txt = sel.toString();
            if(txt){
              e.preventDefault();
              range.deleteContents();
              var tn = document.createTextNode(wrap + txt + wrap);
              range.insertNode(tn);
              var r2 = document.createRange();
              r2.setStart(tn, wrap.length);
              r2.setEnd(tn, wrap.length + txt.length);
              sel.removeAllRanges(); sel.addRange(r2);
              setStatus('选中文字已加' + nm + '，按 Enter 结束编辑后生效', true);
              return;
            }
          }
        }
        e.preventDefault();
        setStatus('编辑中：先框选要加' + nm + '的文字，或按 Enter 结束后用 Ctrl+B/I/D 作用于整行', true);
        return;
      }

      /* ② 未编辑：作用于整行（首尾包裹 / 已有则取消） */
      var el = mind.currentNode || (mind.currentNodes && mind.currentNodes[0]);
      if(!el || !el.nodeObj) return;
      var no = el.nodeObj;
      if(!no.topic) return;
      e.preventDefault();
      var t = String(no.topic || '');
      /* 判据用 no.topic（DOM textContent 里标签语法已被吃掉，不能用） */
      var has = (t.length >= wrap.length * 2 && t.slice(0, wrap.length) === wrap && t.slice(-wrap.length) === wrap);
      if(has) no.topic = t.slice(wrap.length, -wrap.length);
      else no.topic = wrap + t + wrap;
      /* fire operation 进 undo 栈（与双击编辑完成同一事件），Ctrl+Z 可撤销 */
      try{ mind.bus.fire('operation', {name:'finishEdit', obj:no, origin:t}); }catch(err){}
      queueSave();
      setStatus('整行' + nm + (has ? '已取消' : '已应用') + '（Ctrl+Z 可撤销）', true);
    }, true);
  }
  /* 拖拽图片文件到画布 / 粘贴剪贴板截图 → 生成图片节点（监听 document 去重，跨笔记不重复绑定） */
  if(!document._imgDropBound){
    document._imgDropBound = true;
    var mapEl0 = document.getElementById('map');
    var lastDropNode = null;
    function pickImageFile(files){
      for(var i=0;i<files.length;i++){
        if(/^image\//.test(files[i].type)) return files[i];
      }
      return null;
    }
    if(mapEl0){
      mapEl0.addEventListener('dragover', function(e){
        if(e.dataTransfer && Array.prototype.indexOf.call(e.dataTransfer.types, 'Files') >= 0){
          e.preventDefault(); e.dataTransfer.dropEffect = 'copy';
          /* 高亮手指/鼠标下方那个节点：告诉用户"松手会挂到它下面" */
          try{
            var under = document.elementFromPoint(e.clientX, e.clientY);
            var tpc = under && under.closest ? under.closest('me-tpc') : null;
            if(tpc !== lastDropNode){
              if(lastDropNode) lastDropNode.classList.remove('mm-drop-into');
              lastDropNode = tpc;
              if(tpc) tpc.classList.add('mm-drop-into');
            }
          }catch(err){}
        }
      });
      function clearDropHint(){
        if(lastDropNode){ lastDropNode.classList.remove('mm-drop-into'); lastDropNode = null; }
      }
      mapEl0.addEventListener('dragleave', function(e){
        if(!e.relatedTarget || !mapEl0.contains(e.relatedTarget)) clearDropHint();
      });
      mapEl0.addEventListener('drop', function(e){
        if(!e.dataTransfer || !e.dataTransfer.files || !e.dataTransfer.files.length) return;
        var f = pickImageFile(e.dataTransfer.files);
        if(!f) return;
        e.preventDefault();
        /* 落在哪个节点上就挂到哪个节点下（iPad 从相册拖图进来时靠这个定位，
           以前一律挂根节点 → 看起来永远插在最底部） */
        var targetEl = null;
        try{
          var under = document.elementFromPoint(e.clientX, e.clientY);
          var tpc = under && under.closest ? under.closest('me-tpc') : null;
          if(tpc && tpc.nodeObj) targetEl = tpc;
        }catch(err){}
        if(!targetEl && lastDropNode) targetEl = lastDropNode;
        clearDropHint();
        fileToDataUrl(f, function(url, w, h){ insertImageNode(url, f.name, w, h, targetEl); });
      });
    }
    /* 结束可能激活的编辑框，并移除浏览器原生插进去的 <img>：
       contenteditable 失焦时库只按 textContent 回写 topic，img 会被直接丢弃（图片“点一下就消失”的根因） */
    function flushEditorIfPasted(){
      var ed = document.getElementById('input-box');
      if(ed && ed.isContentEditable){
        var ims = ed.querySelectorAll('img');
        for(var i=0;i<ims.length;i++) ims[i].remove();
        try{ ed.blur(); }catch(e){}
      }
      setTimeout(ensureMapFocus, 0);   /* 粘贴后焦点回到画布，Tab/Enter 才能继续用 */
    }
    /* 捕获阶段先于浏览器默认行为：剪贴板里有图片就拦截，不往编辑框/页面里原生插入 */
    document.addEventListener('paste', function(e){
      if(blockingModal()) return;   /* 弹窗打开时粘贴交给弹窗（侧边抽屉不算，导图照常贴） */
      var items = e.clipboardData && e.clipboardData.items;
      if(!items) return;
      var file = null;
      for(var i=0;i<items.length;i++){
        if(items[i].type && /^image\//.test(items[i].type)){ file = items[i].getAsFile(); if(file) break; }
      }
      if(!file){
        /* 纯文本里有结构的 Markdown：直接落成节点（编辑框会把换行压平、语法失效） */
        var txt = e.clipboardData && e.clipboardData.getData ? e.clipboardData.getData('text/plain') : '';
        var kind = txt ? classifyPasteMarkdown(txt) : '';
        if(kind){
          e.preventDefault();
          e.stopPropagation();
          if(_tblPasteTxt === txt && Date.now() - _tblPasteTs < 500) return;   /* 同一次粘贴只落一次 */
          _tblPasteTxt = txt; _tblPasteTs = Date.now();
          try{
            flushEditorIfPasted();
            if(kind === 'table') insertTableNode(txt);
            else insertMarkdownSubtree(txt);
          }catch(err){
            setStatus('粘贴失败：'+(err && err.message ? err.message : err), true);
          }
        }
        return;   /* 其它纯文本：放行给输入框/编辑框默认行为 */
      }
      e.preventDefault();
      e.stopPropagation();
      flushEditorIfPasted();
      fileToDataUrl(file, function(url, w, h){ insertImageNode(url, file.name || '粘贴截图', w, h); });
    }, true);
  }
  /* 图片异步加载 → 节点宽度会变，重算布局（防溢出）。
     事件委托在 #map 上捕获所有 img 的 load/error：折叠节点展开时动态渲染的新图片也能覆盖到。
     同一 src 只触发一次布局刷新：refresh 重建 DOM 后同源图片会重新 load，
     不去重会导致「load → refresh → 重建 → 再 load」无限循环（节点反复重建、选中被清） */
  try{
    var mapEl = document.getElementById('map');
    if(mapEl && !mapEl._imgLoadDeleg){
      mapEl._imgLoadDeleg = true;
      mapEl._imgLoadSeen = mapEl._imgLoadSeen || {};
      mapEl.addEventListener('load', function(e){
        if(e.target && e.target.tagName === 'IMG'){
          var src = e.target.getAttribute('src');
          if(src && mapEl._imgLoadSeen[src]) return;
          if(src) mapEl._imgLoadSeen[src] = true;
          scheduleLayoutRefresh();
        }
      }, true);
      mapEl.addEventListener('error', function(e){
        if(e.target && e.target.tagName === 'IMG'){
          var src = e.target.getAttribute('src');
          if(src && mapEl._imgLoadSeen[src]) return;
          if(src) mapEl._imgLoadSeen[src] = true;
          e.target.style.display = 'none';
          scheduleLayoutRefresh();
        }
      }, true);
    }
  }catch(e){}
  /* 视图控制绑定 + 缩放标签 */
  bindViewControls();
  bindPresent();
  var mb = $('btnMark'); if(mb) mb.onclick = function(e){ e.stopPropagation(); toggleMark(); };
  var eb = $('btnErr'); if(eb) eb.onclick = function(e){ e.stopPropagation(); toggleMarkErr(); };
  var nb = $('btnNextTag'); if(nb) nb.onclick = function(e){ e.stopPropagation(); jumpNextTagged(); };
  bindMoreMenu();
  installDblClickInterceptor();
  var _rtSave = document.getElementById('btnRtSave'); if(_rtSave) _rtSave.onclick = function(e){ e.stopPropagation(); saveRichTextEdit(); };
  var _rtCancel = document.getElementById('btnRtCancel'); if(_rtCancel) _rtCancel.onclick = function(e){ e.stopPropagation(); cancelRichTextEdit(); };
  var _rtModal = document.getElementById('modalEditRt'); if(_rtModal) _rtModal.onclick = function(e){ if(e.target===this) cancelRichTextEdit(); };
  var _z = $('zoomVal'); if(_z) _z.textContent = '100%';
  /* 监听缩放事件 → 更新标签（bus.fire('scale', v)） */
  try{ mind.bus.addListener('scale', updateZoomLabel); }catch(e){}
  updateFocusBadge();
}
var _refreshTimer = null;
function scheduleLayoutRefresh(){
  if(_refreshTimer) return;
  _refreshTimer = setTimeout(function(){
    _refreshTimer = null;
    try{
      if(mind && mind.refresh){
        /* refresh 会重建节点 DOM，选中状态（.selected class）会随之丢失。
           先记住当前选中节点 id，刷新后按 id 找回新元素并恢复选中 */
        var selId = null;
        try{
          var cur = mind.currentNode || (mind.currentNodes && mind.currentNodes[0]);
          if(cur && cur.dataset && cur.dataset.nodeid) selId = cur.dataset.nodeid;
        }catch(e2){}
        mind.refresh();
        if(selId){
          var el = document.querySelector('#map [data-nodeid="'+selId+'"]');
          if(el && mind.selectNode){ try{ mind.selectNode(el); }catch(e3){} }
        }
      }
    }catch(e){}
  }, 150);
}
var _saveSeq = 0;   /* 每次落盘自增，供图片迁移判断「期间是否有过编辑」 */
function queueSave(){
  if(!curNote) return;
  /* 过滤视图是剪枝后的临时渲染，任何写入都会丢节点：过滤期间一律不保存 */
  if(filterBackup){ setStatus('过滤视图中不保存，点顶部「过滤」徽标取消后再编辑', true); return; }
  clearTimeout(queueSave._t);
  queueSave._t = setTimeout(function(){
    try{
      /* 先直接在当前实时数据上跑内联解析（mind.nodeData），让 refresh 能用到新 HTML；
         再 getData() 深拷贝存盘（getData 本身是 JSON 深拷贝，改拷贝不会影响 mind.nodeData） */
      var htmlChanged = applyInlineHtml(mind);
      var data = mind.getData();
      /* 派生字段不带进存储：dangerouslySetInnerHTML 是 KaTeX/插图渲染出来的 HTML，
         每个节点几十 KB，存了也是打开时重建，纯属给 IndexedDB 和内存加负担 */
      (function strip(n){
        if(!n) return;
        if(n.dangerouslySetInnerHTML) delete n.dangerouslySetInnerHTML;
        (n.children||[]).forEach(strip);
      })(data.nodeData);
      noteStorePut(curNote.id, data, function(){ _saveSeq++; });
      /* 记录最近编辑时间（供统计面板展示） */
      curNote.updated = Date.now();
      var arr = loadNotes();
      for(var i=0;i<arr.length;i++) if(arr[i].id===curNote.id) arr[i].updated = curNote.updated;
      saveNotes(arr);
      /* 只在 HTML 真的变化时重建 DOM，避免 undo/redo 后库已 refresh 过我们又重复刷新导致视图乱跑 */
      if(htmlChanged){ try{ mind.refresh(); }catch(e){} hydrateImages(); }
      /* 自动保存很频繁，别去抢别的提示：只有当前没有任何提示时才闪一下 */
      if(!$('status').textContent) setStatus('已自动保存');
      try{ scheduleAutoSync(1200); }catch(e){}   /* 改完 1.2 秒自动上传（自动同步关掉时不做事） */
    }catch(e){ setStatus('保存失败：'+e.message); }
  }, 800);
}

/* ===== 模糊匹配（同 408） ===== */
function norm(s){
  return String(s||'').replace(/[\s\u3000]/g,'').replace(/[·、，,。.：:；;()（）\[\]【】《》"'\/\\-—_]/g,'').toLowerCase();
}
function matchScore(topic, kw, loose){
  var a=norm(topic), b=norm(kw);
  if(!a||!b) return 0;
  if(a===b) return 1000;
  if(a.indexOf(b)>=0) return 600 + Math.min(b.length,40)*4;
  if(b.indexOf(a)>=0) return 450 + Math.min(a.length,40)*4;
  var set={}, i, hit=0;
  for(i=0;i<b.length;i++) set[b[i]]=1;
  for(i=0;i<a.length;i++) if(set[a[i]]) hit++;
  var r = hit/Math.max(a.length,b.length);
  if(r>=0.55) return Math.round(400*r);
  if(loose && b.length>=4){
    var all=true;
    for(i=0;i<b.length;i++){ if(a.indexOf(b[i])<0){ all=false; break; } }
    if(all) return 250 + Math.min(b.length,20)*3;
  }
  return 0;
}
function splitKeywords(kw){
  return String(kw||'').split(/[\u548c\u4e0e\u53ca\u3001,+;\uff1b]/).map(function(s){ return s.trim(); }).filter(function(s){ return norm(s).length>=3; });
}
function locateOne(rootNode, kw, loose){
  var best=null;
  (function walk(n, path){
    if(!n) return;
    var sc=matchScore(n.topic, kw, loose);
    if(sc>0){
      var cand={node:n, path:path.concat([n]), score:sc, depth:path.length};
      if(!best || cand.score>best.score || (cand.score>=best.score*0.95 && cand.depth>best.depth)) best=cand;
    }
    var ch=n.children||[];
    for(var i=0;i<ch.length;i++) walk(ch[i], path.concat([n]));
  })(rootNode, []);
  return best;
}
function locateInData(rootNode, keyword){
  var full=locateOne(rootNode, keyword, false);
  if(full) return full;
  var best=null, subs=splitKeywords(keyword);
  for(var i=0;i<subs.length;i++){
    var r=locateOne(rootNode, subs[i], true);
    if(r && (!best || r.score>best.score)) best=r;
  }
  return best;
}
function applyFocus(rootNode, hit){
  var onPath={};
  for(var i=0;i<hit.path.length;i++) onPath[hit.path[i].id]=1;
  (function walk(n, depth){
    if(n.children && n.children.length) n.expanded = (depth<2) || !!onPath[n.id];
    var ch=n.children||[];
    for(var j=0;j<ch.length;j++) walk(ch[j], depth+1);
  })(rootNode, 0);
  hit.node.style = Object.assign({}, hit.node.style||{}, { background:'#fde047', color:'#1f2937', fontWeight:'600', border:'2px solid #eab308' });
}
function focusNodeElement(nodeId){
  setTimeout(function(){
    var el=document.querySelector('[data-nodeid="me'+nodeId+'"]');
    if(!el) return;
    centerElInMap(el);
    el.classList.add('mm-hit');
  }, 500);
}
/* 把指定节点平移到导图可视区中心（循环逼近，考虑缩放；scrollIntoView 在 MindElixir transform 容器内不可靠） */
function centerElInMap(el){
  var s = document.querySelector('#map .map-container') || (mind && mind.mindElixirBox && mind.mindElixirBox.querySelector('.map-container'));
  if(!s){ try{ el.scrollIntoView({block:'center',inline:'center'}); }catch(e){} return; }
  var sc = (mind && mind.scaleVal) || 1;
  for(var t=0;t<3;t++){
    var b = el.getBoundingClientRect();
    var c = s.getBoundingClientRect();
    var dx = b.left + b.width/2 - (c.left + c.width/2);
    var dy = b.top + b.height/2 - (c.top + c.height/2);
    if(Math.abs(dx) < 30 && Math.abs(dy) < 30) break;
    s.scrollBy(dx / sc, dy / sc);
  }
}

/* ===== 统计与复习进度 ===== */
function countNodes(nodeData){
  if(!nodeData) return 0;
  var c = 1;
  (nodeData.children||[]).forEach(function(ch){ c += countNodes(ch); });
  return c;
}
function fmtTime(t){
  if(!t) return '';
  var d = new Date(t);
  function p(n){ return n<10 ? '0'+n : ''+n; }
  return (d.getMonth()+1)+'/'+d.getDate()+' '+p(d.getHours())+':'+p(d.getMinutes());
}
function openStats(){
  var ns = loadNotes();
  $('stats-body').innerHTML = '<div class="empty-tip">统计中…</div>';
  $('modalStats').classList.add('show');
  noteStoreGetAll(function(map){
    var totalNodes = 0, doneN = 0, runN = 0, newN = 0, rows = [];
    for(var i=0;i<ns.length;i++){
      var n = ns[i], d = map[n.id] || null;
      var cnt = (d && d.nodeData) ? countNodes(d.nodeData) : 0;
      totalNodes += cnt;
      var pos = getPresentPos(n.id);
      var badge = '未开始', cls = 'new';
      if(pos && pos.completed){ badge = '已完成'; cls = 'done'; doneN++; }
      else if(pos && pos.total){ badge = '复习到 '+(Math.min(pos.idx,pos.total-1)+1)+'/'+pos.total; cls = 'run'; runN++; }
      else newN++;
      rows.push({ n:n, cnt:cnt, badge:badge, cls:cls });
    }
    var h = '';
    h += '<div class="stat-cards">';
    h += '<div class="stat-card"><b>'+ns.length+'</b><span>笔记</span></div>';
    h += '<div class="stat-card"><b>'+totalNodes+'</b><span>节点</span></div>';
    h += '<div class="stat-card"><b>'+doneN+'/'+ns.length+'</b><span>已复习完成</span></div>';
    h += '</div>';

    /* 标签总览：跨笔记聚合全部标签；点击标签展开节点清单，点条目直接跳转定位 */
    var tagAgg = {};
    for(var k=0;k<ns.length;k++){
      var nt = ns[k], dd = map[nt.id];
      if(!dd || !dd.nodeData) continue;
      (function walkTag(x, crumbs){
        if(!x) return;
        var c = crumbs.concat([plainTopic(x.topic)]);
        if(x.tags && x.tags.length){
          for(var q=0;q<x.tags.length;q++){
            var tg = x.tags[q];
            if(!tagAgg[tg]) tagAgg[tg] = [];
            tagAgg[tg].push({ noteId:nt.id, noteName:nt.name, nodeId:x.id, topic:plainTopic(x.topic), path:c.slice(0,-1).slice(-2).join(' / ') });
          }
        }
        (x.children||[]).forEach(function(ch){ walkTag(ch, c); });
      })(dd.nodeData, []);
    }
    var tagKeys = Object.keys(tagAgg).sort(function(a,b){ return tagAgg[b].length - tagAgg[a].length; });
    if(tagKeys.length){
      h += '<div class="stat-sec">标签总览<span class="stat-hint">点击标签展开节点清单，点条目跳转定位</span></div>';
      h += '<div class="tag-stat" id="tagStat">';
      for(var tk=0; tk<tagKeys.length; tk++){
        var tg2 = tagKeys[tk], list = tagAgg[tg2];
        h += '<div class="ts-row" data-idx="'+tk+'"><span class="ts-dot" data-t="'+escapeHtml(tg2)+'"></span><span class="ts-name">'+escapeHtml(tg2)+'</span><span class="ts-count">'+list.length+'</span><span class="ts-caret">▸</span></div>';
        h += '<div class="ts-list" data-idx="'+tk+'" style="display:none">';
        var lim = Math.min(list.length, 40);
        for(var li2=0; li2<lim; li2++){
          var rec = list[li2];
          h += '<div class="ts-item" data-snote="'+escapeHtml(rec.noteId)+'" data-snode="'+escapeHtml(rec.nodeId)+'" title="'+escapeHtml((rec.path?rec.path+' / ':'')+rec.topic)+'">'
            + '<span class="ts-topic">'+escapeHtml(String(rec.topic||'').slice(0,32)||'（无标题）')+'</span>'
            + '<span class="ts-note">'+escapeHtml(rec.noteName)+'</span></div>';
        }
        if(list.length > lim) h += '<div class="ts-more">…还有 '+(list.length-lim)+' 条</div>';
        h += '</div>';
      }
      h += '</div>';
    }

    if(!rows.length){
      h += '<div class="empty-tip">还没有笔记<br>点侧栏「新建」或「导入」开始</div>';
    } else {
      h += '<div class="stat-list">';
      for(var r=0;r<rows.length;r++){
        var it = rows[r];
        var meta = it.cnt+' 节点 · '+escapeHtml(it.n.folder||'未分类');
        var t = fmtTime(it.n.updated || it.n.created);
        if(t) meta += ' · '+t;
        h += '<div class="stat-item">';
        h += '<span class="s-badge '+it.cls+'">'+it.badge+'</span>';
        h += '<span class="s-name" title="'+escapeHtml(it.n.name)+'">'+escapeHtml(it.n.name)+'</span>';
        h += '<span class="s-meta">'+meta+'</span>';
        h += '</div>';
      }
      h += '</div>';
    }
    var body = $('stats-body');
    if(body) body.innerHTML = h;
    if(body && !body._tagBound){
      body._tagBound = true;
      body.addEventListener('click', function(e){
        var row = e.target.closest('.ts-row');
        if(row){
          var lst = body.querySelector('.ts-list[data-idx="'+row.getAttribute('data-idx')+'"]');
          if(lst){
            var willOpen = !row.classList.contains('open');
            lst.style.display = willOpen ? '' : 'none';
            row.classList.toggle('open', willOpen);
          }
          return;
        }
        var item = e.target.closest('.ts-item');
        if(item){
          var note = findNoteById(item.getAttribute('data-snote'));
          var nodeId = item.getAttribute('data-snode');
          $('modalStats').classList.remove('show');
          if(note) jumpToNote(note, nodeId);
          else setStatus('笔记不存在（可能已删除）', true);
        }
      });
    }
  });
}

/* ===== 全局搜索与双链反查（P0）===== */
/* 找从根到指定 id 的节点路径（对象数组） */
function findPathInData(root, id){
  var res = null;
  (function walk(n, path){
    if(res || !n) return;
    var p = path.concat([n]);
    if(n.id===id){ res=p; return; }
    (n.children||[]).forEach(function(c){ walk(c,p); });
  })(root, []);
  return res;
}
/* 加载笔记并定位到指定节点（复用应用的高亮逻辑） */
function jumpToNote(note, nodeId){
  if(!note) return;
  loadNote(note, function(){
    setTimeout(function(){
      try{
        if(!mind) return;
        var d = mind.getData();
        var root = d.nodeData;
        var path = findPathInData(root, nodeId);
        if(!path){ setStatus('节点未找到', true); return; }
        applyFocus(root, { node:path[path.length-1], path:path });
        initMind(d);
        setTimeout(function(){
          var el = document.querySelector('[data-nodeid="me'+nodeId+'"]');
          if(!el) return;
          centerElInMap(el);
          el.classList.add('mm-hit');
        }, 400);
        setStatus('已定位「'+String(path[path.length-1].topic).slice(0,24)+'」', true);
      }catch(e){ setStatus('定位失败', true); }
    }, 100);
  });
}
var gsSeq = 0;
function renderGlobalResults(kw){
  var box = $('globalResults');
  kw = String(kw||'').trim();
  if(!kw){ box.classList.remove('show'); box.innerHTML=''; return; }
  var mySeq = ++gsSeq;
  box.innerHTML = '<div class="gs-empty">搜索中…</div>';
  box.classList.add('show');
  noteStoreGetAll(function(map){
    if(mySeq !== gsSeq) return; /* 过期请求丢弃 */
    var ns = loadNotes(), hits = [];
    for(var i=0;i<ns.length;i++){
      var d = map[ns[i].id] || null;
      if(!d || !d.nodeData) continue;
      var h = locateInData(d.nodeData, kw);
      if(h) hits.push({ note:ns[i], node:h.node, path:h.path, score:h.score });
    }
    hits.sort(function(a,b){ return b.score-a.score; });
    hits = hits.slice(0,15);
    var h = '';
    if(!hits.length){
      h = '<div class="gs-empty">未找到「'+escapeHtml(kw)+'」</div>';
    } else {
      for(var j=0;j<hits.length;j++){
        var it = hits[j];
        var pathStr = it.path.slice(0,-1).map(function(n){ return plainTopic(n.topic); }).join(' / ');
        h += '<div class="gs-hit" data-id="'+it.note.id+'" data-node="'+it.node.id+'">';
        h += '<span class="gs-note">'+escapeHtml(it.note.name)+'</span>';
        h += '<span class="gs-topic">'+escapeHtml(plainTopic(it.node.topic))+'</span>';
        if(pathStr) h += '<span class="gs-path">'+escapeHtml(pathStr)+'</span>';
        h += '</div>';
      }
    }
    box.innerHTML = h;
    box.classList.add('show');
    var els = box.querySelectorAll('.gs-hit');
    for(var k=0;k<els.length;k++){
      (function(el){
        el.onclick = function(){
          var note = findNoteById(el.getAttribute('data-id'));
          if(note) jumpToNote(note, el.getAttribute('data-node'));
        };
      })(els[k]);
    }
  });
}
/* 反查：匹配 [[名]] / [文字](note:名) / (note:名) 三种引用写法 */
function noteRefMatch(name){
  name = String(name||'').trim();
  if(!name || !curNote) return false;
  if(name===curNote.name) return true;
  return curNote.name.indexOf(name)>=0 || name.indexOf(curNote.name)>=0;
}
function openBacklinks(){
  if(!curNote){ setStatus('请先选择笔记', true); return; }
  var ns = loadNotes();
  $('backlinks-body').innerHTML = '<div class="empty-tip">检索中…</div>';
  $('modalBacklinks').classList.add('show');
  noteStoreGetAll(function(map){
    var rows = [];
    var refRe = /\[\[([^\]]+)\]\]|\[[^\]]*\]\(note:([^)\s]+)\)|\(note:([^)\s]+)\)/g;
    for(var i=0;i<ns.length;i++){
      var n = ns[i];
      if(n.id===curNote.id) continue;
      var d = map[n.id] || null;
      if(!d || !d.nodeData) continue;
      (function walk(node){
        if(!node) return;
        var t = String(node.topic||'');
        refRe.lastIndex = 0;
        var m;
        while((m=refRe.exec(t))!==null){
          var refName = m[1]||m[2]||m[3]||'';
          if(noteRefMatch(refName)){ rows.push({ note:n, node:node }); break; }
        }
        (node.children||[]).forEach(walk);
      })(d.nodeData);
    }
    var h = '';
    if(!rows.length){
      h = '<div class="empty-tip">还没有笔记引用「'+escapeHtml(curNote.name)+'」<br><br>在其他笔记里写 <code>[[当前笔记名]]</code> 即可建立引用</div>';
    } else {
      h = '<div class="stat-list">';
      for(var r=0;r<rows.length;r++){
        var it = rows[r];
        h += '<div class="stat-item bl-item" data-id="'+it.note.id+'" data-node="'+it.node.id+'">';
        h += '<span class="s-name"><b>'+escapeHtml(it.note.name)+'</b></span>';
        h += '<span class="s-meta" style="flex:1">'+escapeHtml(plainTopic(it.node.topic).slice(0,32))+'</span>';
        h += '</div>';
      }
      h += '</div>';
    }
    var body = $('backlinks-body');
    if(!body) return;
    body.innerHTML = h;
    var els = body.querySelectorAll('.bl-item');
    for(var k=0;k<els.length;k++){
      (function(el){
        el.onclick = function(){
          var note = findNoteById(el.getAttribute('data-id'));
          if(note){
            $('modalBacklinks').classList.remove('show');
            jumpToNote(note, el.getAttribute('data-node'));
          }
        };
      })(els[k]);
    }
  });
}

/* ===== XMind 导入（.xmind = zip，解析 content.json）===== */
function xmGenId(){
  return 'x'+Date.now().toString(36)+Math.random().toString(36).slice(2,7);
}
function b64FromBytes(bytes){
  var bin='', CHUNK=0x8000;
  for(var i=0;i<bytes.length;i+=CHUNK){
    bin += String.fromCharCode.apply(null, bytes.subarray(i, Math.min(i+CHUNK, bytes.length)));
  }
  return btoa(bin);
}
/* 递归转换 XMind topic → MindElixir 节点（图片全部 base64 内嵌） */
function xmTopicToNode(topic, files, stats){
  stats.nodes++;
  var parts = [];
  if(topic.title) parts.push(String(topic.title));
  var imgTxt = '';
  if(topic.image){
    var src = topic.image.src || (topic.image.xlink && topic.image.xlink.href) || '';
    var m = /^(?:xap:)?(resources\/[^:]+)$/.exec(src);
    var key = m ? m[1] : src;
    var data = files[key] || files['resources/'+src.replace(/^xap:resources\//,'')] || null;
    if(data){
      var ext = (key.match(/\.(\w+)$/)||[])[1]||'png';
      imgTxt = '![图片](data:image/'+ext+';base64,'+b64FromBytes(data)+')';
      stats.imgIn++;
    }
  }
  var topicText = parts.join(' ');
  if(imgTxt) topicText = imgTxt + (topicText ? ' '+topicText : '');
  /* 标签 → #标签 */
  var labels = topic.labels || [];
  for(var li=0;li<labels.length;li++){
    var lb = String(labels[li]).trim();
    if(lb) topicText += ' #'+lb.replace(/\s+/g,'');
  }
  /* 备注 notes → 「📝」子节点 */
  var noteTxt = '';
  if(topic.notes){
    if(topic.notes.plain && topic.notes.plain.content) noteTxt = String(topic.notes.plain.content).trim();
    else if(topic.notes.html && topic.notes.html.content) noteTxt = String(topic.notes.html.content).replace(/<[^>]+>/g,'').replace(/&nbsp;/g,' ').trim();
  }
  var kids = [];
  /* 子主题 attached + 自由主题 detached（追加为普通子节点，保留内容） */
  var attached = (topic.children && topic.children.attached) || [];
  for(var j=0;j<attached.length;j++) kids.push(xmTopicToNode(attached[j], files, stats));
  var detached = (topic.children && topic.children.detached) || [];
  for(var dj=0;dj<detached.length;dj++) kids.push(xmTopicToNode(detached[dj], files, stats));
  if(noteTxt) kids.unshift({ id:xmGenId(), topic:'📝 '+noteTxt, expanded:false, children:[] });
  return { id:xmGenId(), topic: topicText || '（空节点）', expanded:true, children: kids };
}
/* 入口：读取并导入 .xmind 文件 */
function importXmindFile(file){
  var rd = new FileReader();
  rd.onload = function(){
    try{
      if(!window.fflate) throw new Error('fflate 未加载');
      var files = fflate.unzipSync(new Uint8Array(rd.result));
      var cj = files['content.json'];
      if(!cj) throw new Error('文件里没有 content.json（可能是 XMind 26.02 新版格式，暂不支持）');
      var sheets = JSON.parse(fflate.strFromU8(cj));
      if(!sheets.length || !sheets[0].rootTopic) throw new Error('content.json 结构异常');
      var notesArr = loadNotes();
      var made = [];
      var pending = 0;
      for(var s=0;s<sheets.length;s++){
        var sheet = sheets[s];
        var stats = { nodes:0, imgIn:0 };
        var nodeData = xmTopicToNode(sheet.rootTopic, files, stats);
        /* 笔记名：画布名（非占位）优先，占位则用中心主题名，再回退文件名 */
        var sheetTitle = String(sheet.title||'').trim();
        var rootTitle = (sheet.rootTopic && sheet.rootTopic.title) ? String(sheet.rootTopic.title).trim() : '';
        var name = '';
        if(sheetTitle && !/^(画布\s*\d+|sheet\s*\d+|未命名|untitled)/i.test(sheetTitle)) name = sheetTitle;
        if(!name) name = rootTitle;
        if(!name) name = file.name.replace(/\.xmind$/i,'');
        var base = name, k2 = 2;
        while(notesArr.some(function(n){ return n.name===name; })) name = base+' ('+(k2++)+')';
        var id = 'n'+Date.now().toString(36)+Math.random().toString(36).slice(2,6);
        var now = Date.now();
        notesArr.push({ id:id, name:name, folder:'未分类', created:now, updated:now });
        pending++;
        (function(nid, nd, nm, st){
          noteStorePut(nid, { nodeData:nd, arrows:[], summaries:[], direction:'right' }, function(){
            made.push({ name:nm, stats:st });
            if(--pending === 0) finishImport();
          });
        })(id, nodeData, name, stats);
      }
      function finishImport(){
        saveNotes(notesArr);
        renderList();
        if(made.length){
          var rep = made.map(function(m){
            return '• '+m.name+'：'+m.stats.nodes+' 节点，图片全部内嵌（'+m.stats.imgIn+' 张）';
          }).join('\n');
          alert('导入完成，共 '+made.length+' 张画布 → '+made.length+' 篇笔记：\n\n'+rep);
          loadNote(notesArr[notesArr.length-1]);
        }
        $('modalImport').classList.remove('show');
      }
    }catch(e){
      setStatus('导入失败：'+e.message, true);
      console.error(e);
    }
  };
  rd.onerror = function(){ setStatus('读取文件失败', true); };
  rd.readAsArrayBuffer(file);
}

/* ===== 合并多篇笔记 → 一篇总图 =====
   典型用法：各章分别用 XMind 导入成笔记，复习前合并成「全书总图」，
   每章的中心主题成为总图下一个并列分支，后续可按概念/协议自行归并、用 [[#关键词]] 互跳。 */
function mgNewId(){ return 'n'+Date.now().toString(36)+Math.random().toString(36).slice(2,7); }
function renewNodeIds(n){
  if(!n) return;
  n.id = mgNewId();
  (n.children||[]).forEach(renewNodeIds);
}
function openMergeModal(){
  var list = $('mg-list');
  if(!list) return;
  var ns = allNotes();
  if(!ns.length){ setStatus('还没有笔记可以合并', true); return; }
  var h = '';
  for(var i=0;i<ns.length;i++){
    h += '<label class="mg-row"><input type="checkbox" value="'+ns[i].id+'">'
       + '<span class="mg-name" title="'+escapeHtml(ns[i].name)+'">'+escapeHtml(ns[i].name)+'</span>'
       + '<span class="mg-folder" title="'+escapeHtml(ns[i].folder||'未分类')+'">'+escapeHtml(ns[i].folder||'未分类')+'</span></label>';
  }
  list.innerHTML = h;
  $('mg-name').value = curNote ? (curNote.name + ' 总图') : '总复习';
  $('mg-hint').textContent = '共 '+ns.length+' 篇；按列表顺序依次挂到总图下，原笔记不受影响。';
  $('modalMerge').classList.add('show');
}
function doMerge(){
  var ids = [];
  var boxes = document.querySelectorAll('#mg-list input[type=checkbox]');
  for(var i=0;i<boxes.length;i++) if(boxes[i].checked) ids.push(boxes[i].value);
  if(ids.length < 2){ setStatus('至少勾选 2 篇笔记', true); return; }
  var name = String($('mg-name').value||'').trim() || '总复习';
  var notesArr = loadNotes();
  /* 按侧栏列表顺序取，勾选先后不影响结果 */
  var ordered = [];
  for(var a=0;a<notesArr.length;a++) if(ids.indexOf(notesArr[a].id)>=0) ordered.push(notesArr[a]);
  /* 重名自动加序号 */
  var base = name, k2 = 2;
  while(notesArr.some(function(x){ return x.name === name; })) name = base+' ('+(k2++)+')';
  var root = { id:mgNewId(), topic:name, expanded:true, children:[] };
  var pending = ordered.length;
  var empty = 0;
  var okBtn = $('mgOk');
  if(okBtn) okBtn.disabled = true;
  ordered.forEach(function(note){
    noteStoreGet(note.id, function(data){
      var d = data && data.nodeData;
      if(d){
        var rt = String(d.topic||'');
        /* 章节默认折叠：MindElixir 折叠节点的子孙不生成 DOM，整本书合并后 DOM 数骤降 */
        var br = { id:mgNewId(), topic:note.name, expanded:false, children:[] };
        if(d.children && d.children.length){
          if(rt && rt !== note.name){
            /* 中心主题与笔记名不同：保留原中心主题，再挂其子节点 */
            br.children.push({ id:mgNewId(), topic:rt, expanded:true, children:d.children });
          } else {
            br.children = d.children;   /* 同名：直接接管子节点，少一层 */
          }
        } else if(rt){
          br.children.push({ id:mgNewId(), topic:rt, expanded:false, children:[] });
        }
        if(br.children.length) root.children.push(br);
        else empty++;
      } else empty++;
      if(--pending === 0) finish();
    });
  });
  function finish(){
    if(okBtn) okBtn.disabled = false;
    if(!root.children.length){ setStatus('选中的笔记都是空的，没东西可合并', true); return; }
    /* 跨笔记可能有重复 id，全部重生成，避免 DOM 定位串台 */
    renewNodeIds(root);
    var id = 'n'+Date.now().toString(36)+Math.random().toString(36).slice(2,6);
    var now = Date.now();
    var data = { nodeData:root, arrows:[], summaries:[], direction:'right' };
    /* 合并会把几篇的截图堆到同一棵树：先迁进图片库，避免新笔记一出生就背着几十 MB base64 */
    migrateNoteImages(data, function(cnt){
      if(cnt) setStatus('正在把 '+cnt+' 张截图移入图片库…', true);
      noteStorePut(id, data, function(){
        var arr = loadNotes();
        arr.push({ id:id, name:name, folder:'未分类', created:now, updated:now });
        saveNotes(arr);
        renderList();
        $('modalMerge').classList.remove('show');
        for(var z=0;z<arr.length;z++) if(arr[z].id===id){ loadNote(arr[z]); break; }
        setStatus('已合并 '+root.children.length+' 篇为新笔记「'+name+'」'+(empty?'（跳过 '+empty+' 篇空笔记':'')+'，各章默认折叠，点节点左侧三角展开', true);
      });
    });
  }
}

/* ===== 导出文本大纲（raw，给 AI 重新梳理层级） =====
   输出缩进列表，保留节点原文（含 **粗体** / $公式$ / #标签 / [[链接]]），
   只把 base64 图片折叠成 [图片]，并把节点内的换行压平，避免破坏缩进结构 */
function rawTopicText(s){
  return String(s==null?'':s)
    .replace(/!\[[^\]]*\]\(data:[^)]*\)/g,'[图片]')
    .replace(/!\[[^\]]*\]\([^)]*\)/g,'[图片]')
    .replace(/\r?\n/g,' ')
    .replace(/\s+/g,' ')
    .trim();
}
function outlineTextOf(data, headPrefix, headText){
  var root = (data && data.nodeData) || {};
  var rt = rawTopicText(root.topic);
  var name = headText == null ? rt : rawTopicText(headText);
  var out = [headPrefix + name];
  var base = 0;
  /* 笔记名与根节点文字不一致时，根节点文字单独占一层，避免信息丢失 */
  if(headText != null && rt && rt !== name){ out.push('- ' + rt); base = 1; }
  (function walk(n, lvl){
    (n.children||[]).forEach(function(c){
      out.push('  '.repeat(lvl + base) + '- ' + rawTopicText(c.topic));
      walk(c, lvl+1);
    });
  })(root, 0);
  return out.join('\n');
}
function openRawModal(){
  $('rw-scope').value = 'cur';
  $('modalRaw').classList.add('show');
  refreshRawPreview();
}
function refreshRawPreview(){
  var ta = $('rw-text'), hint = $('rw-hint');
  if(!ta) return;
  hint.textContent = '';
  if($('rw-scope').value === 'cur'){
    if(!mind || !curNote){ ta.value = '请先打开一篇笔记'; return; }
    if(filterActive()){ ta.value = '当前处于过滤视图，导出的是剪枝数据；请先取消过滤再导出'; return; }
    ta.value = outlineTextOf(mind.getData(), '# ');
    hint.textContent = '当前笔记：' + (curNote.name||'') + '，' + (ta.value.split('\n').length) + ' 行';
  } else {
    ta.value = '读取中…';
    noteStoreGetAll(function(map){
      var ns = loadNotes(), parts = [];
      ns.forEach(function(n){
        var d = map && map[n.id];
        if(!d || !d.nodeData) return;
        parts.push(outlineTextOf(d, '## ', n.name));
      });
      ta.value = parts.length ? parts.join('\n\n') : '没有可导出的笔记';
      hint.textContent = '共 ' + parts.length + ' 篇，' + ta.value.split('\n').length + ' 行';
    });
  }
}
function downloadRawText(){
  var txt = $('rw-text').value || '';
  if(!txt) return;
  var nm = ($('rw-scope').value === 'cur' && curNote ? curNote.name : '全部笔记') + '-大纲.md';
  var blob = new Blob([txt], {type:'text/markdown;charset=utf-8'});
  var url = URL.createObjectURL(blob);
  var a = document.createElement('a');
  a.href = url; a.download = nm; a.click();
  setTimeout(function(){ URL.revokeObjectURL(url); }, 2000);
  setStatus('已下载 ' + nm, true);
}
function copyRawText(){
  var ta = $('rw-text'); if(!ta) return;
  var txt = ta.value || '';
  if(!txt) return;
  function done(ok){ setStatus(ok ? '全文已复制，直接粘给 AI 即可' : '复制失败，请手动全选复制', !ok); }
  if(navigator.clipboard && navigator.clipboard.writeText){
    navigator.clipboard.writeText(txt).then(function(){ done(true); }, function(){ fallback(); });
  } else fallback();
  function fallback(){
    try{ ta.removeAttribute('readonly'); ta.focus(); ta.select(); var ok = document.execCommand('copy'); ta.setAttribute('readonly',''); done(!!ok); }
    catch(e){ done(false); }
  }
}

/* ===== 云同步 ===== */
var SYNC_CONFIG_KEY='mm_notes_sync_config';
var syncConfig = { keyId:'', accessKey:'', binId:'' };
function loadSyncConfig(){
  var saved = localStorage.getItem(SYNC_CONFIG_KEY);
  if(saved) try{ syncConfig = JSON.parse(saved); }catch(e){}
}
function saveSyncConfigLocal(){ localStorage.setItem(SYNC_CONFIG_KEY, JSON.stringify(syncConfig)); }
function updateSyncStatus(type, msg){
  var el=$('sync-status');
  el.className='mm-status'+(type?' '+type:'');
  if(msg){ el.textContent=msg; el.classList.add('show'); }
  else{ el.textContent=''; el.classList.remove('show'); }
}
function syncProgressShow(){ var w=$('sync-progress-wrap'); if(w) w.style.display='block'; }
function syncProgressHide(){ var w=$('sync-progress-wrap'); if(w) w.style.display='none'; }
function syncProgressSet(done, total, extra){
  var bar=$('sync-progress-bar'), label=$('sync-progress-label');
  if(!bar||!label) return;
  var pct = total>0 ? Math.round(done/total*100) : 0;
  bar.style.width = pct+'%';
  label.textContent = (done+'/'+total+(extra?(' '+extra):''));
}

function stripHtml(n){
  if(!n) return n;
  if(n.dangerouslySetInnerHTML) delete n.dangerouslySetInnerHTML;
  if(n.children) for(var i=0;i<n.children.length;i++) stripHtml(n.children[i]);
  return n;
}
function buildSyncPayload(onlyIds){
  return new Promise(function(resolve){
    noteStoreGetAll(function(map){
      var payload={}, n=0;
      var metaById = {};
      localNoteList().forEach(function(x){ if(x && x.id) metaById[x.id] = x; });
      var ids = Object.keys(map);
      if(onlyIds){ ids = ids.filter(function(x){ return onlyIds.indexOf(x) >= 0; }); }
      /* 收集所有用到的图片引用 */
      var imgRefs = {};
      function collectImgIds(node){
        if(!node) return;
        var t = String(node.topic||'');
        var m, re = /mmimg:\/\/([A-Za-z0-9_\-]+)/g;
        while((m = re.exec(t))) imgRefs[m[1]] = 1;
        (node.children||[]).forEach(collectImgIds);
      }
      for(var i=0;i<ids.length;i++){
        var d = map[ids[i]];
        if(d && d.nodeData){
          stripHtml(d.nodeData);
          /* 名字/文件夹/修改时间一起塞进 data 跟着走：服务器原样保存整个 data，
             拉取的设备才能还原「分类」，也能判断哪篇更新 */
          var mt = metaById[ids[i]] || {};
          payload[ids[i]] = {
            nodeData: d.nodeData,
            name: mt.name || '',
            folder: mt.folder || '未分类',
            updated: mt.updated || d.updated || 0
          };
          n++;
          collectImgIds(d.nodeData);
        }
      }
      var imgIds = Object.keys(imgRefs);
      imgStoreGetAll(function(imgMap){
        var imgs = {}, got = 0, done = 0;
        if(!imgIds.length){ resolve({ payload:payload, count:n, imgs:imgs }); return; }
        imgIds.forEach(function(iid){
          var blob = imgMap[iid];
          if(!blob){ done++; if(++got === imgIds.length) resolve({ payload:payload, count:n, imgs:imgs }); return; }
          blobToBase64(blob, function(b64){
            if(b64) imgs[iid] = b64;
            done++;
            if(done === imgIds.length) resolve({ payload:payload, count:n, imgs:imgs });
          });
        });
      });
    });
  });
}

/* ---------- 账号与接口地址 ----------
   站点在 GitHub Pages、接口在宝塔时是跨子域：apiFetch 统一带 credentials，
   服务端 CORS_ORIGINS 要放行本站来源。整站搬到宝塔后自动走同源。
   临时换地址可在 URL 加 ?api=https://xxx 调试。 */
var API_BASE = (function(){
  try{
    var q = new URLSearchParams(location.search).get('api');
    if(q) return String(q).replace(/\/+$/,'');
  }catch(e){}
  var h = String(location.hostname || '');
  if(/^(localhost|127\.0\.0\.1|\[::1\])$/i.test(h)) return location.origin;
  if(/^api\./i.test(h) || /^mind\./i.test(h)) return location.origin;
  return 'https://api.lonemonk.xyz';
})();
function apiFetch(url, opts){
  opts = opts || {};
  opts.credentials = 'include';
  return fetch(url, opts);
}
var SYNC_URL = API_BASE + '/api/notes/sync';

/* ===== 分享笔记（只读链接） =====
   生成快照时把节点里的 mmimg:// 图片先传到服务器、改写成 /api/img/<sha>，
   这样分享页不登录也能看图；笔迹草稿不进快照。 */
function shareWalk(root, fn){ (function w(n){ if(!n) return; fn(n); (n.children||[]).forEach(w); })(root); }
function shareBlobDataUrl(blob){
  return new Promise(function(res){ try{ var fr=new FileReader(); fr.onload=function(){ res(String(fr.result||'')); }; fr.onerror=function(){ res(''); }; fr.readAsDataURL(blob); }catch(e){ res(''); } });
}
function shareImgBlob(id){
  return new Promise(function(res){ try{ imgStoreGet(id, function(b){ res(b||null); }); }catch(e){ res(null); } });
}
async function shareUploadImg(id){
  var blob = await shareImgBlob(id); if(!blob) return '';
  var durl = await shareBlobDataUrl(blob); if(!durl) return '';
  try{
    var r = await apiFetch(API_BASE + '/api/img', { method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({ dataUrl: durl }) });
    if(!r.ok) return '';
    var j = await r.json();
    return (j && j.url) || '';
  }catch(e){ return ''; }
}
async function shareCurrentNote(){
  if(!curNote || !mind){ setStatus('先打开一篇笔记再分享', true); return; }
  var u = await ensureAuth(); if(!u) return;
  var modal = $('modalShare'); if(modal) modal.classList.add('show');
  shareListLoad();
  var msg = $('shareMsg'), inp = $('shareUrl');
  if(inp) inp.value = '';
  if(msg) msg.textContent = '正在准备快照…';
  try{
    var data = JSON.parse(JSON.stringify(mind.getData() || {}));
    var root = data && data.nodeData;
    if(!root) throw new Error('这篇笔记没有内容');
    var ids = [];
    shareWalk(root, function(n){ var t=String(n.topic||''); var re=/mmimg:\/\/([A-Za-z0-9_-]+)/g, m; while((m=re.exec(t))){ if(ids.indexOf(m[1])<0) ids.push(m[1]); } });
    var map = {}, upN = 0;
    for(var i=0;i<ids.length;i++){
      if(msg) msg.textContent = '正在上传图片 ' + (i+1) + '/' + ids.length + '…';
      var url = await shareUploadImg(ids[i]);
      if(url){ map[ids[i]] = url; upN++; }
    }
    shareWalk(root, function(n){
      var t = String(n.topic || '');
      if(t.indexOf('mmimg://') >= 0){
        n.topic = t.replace(/mmimg:\/\/([A-Za-z0-9_-]+)/g, function(all, id){ return map[id] || all; });
      }
      try{ delete n.dangerouslySetInnerHTML; }catch(e){}
      try{ delete n.parent; }catch(e){}
    });
    if(msg) msg.textContent = '正在生成链接…';
    var payload = JSON.stringify({ nodeData: root, direction: (mind.direction===undefined?1:mind.direction) });
    var days = 30;
    try{ var ds = $('shareDays'); if(ds && ds.value) days = parseInt(ds.value, 10) || 30; }catch(e){}
    var r2 = await apiFetch(API_BASE + '/api/share', { method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({ noteKey: curNote.id, title: curNote.name || '', content: payload, days: days }) });
    var j2 = null; try{ j2 = await r2.json(); }catch(e){}
    if(!r2.ok) throw new Error((j2 && j2.message) || ('生成失败（HTTP ' + r2.status + '）'));
    var dir = location.pathname.replace(/[^/]*$/,'');
    var link = location.origin + dir + 'share.html?t=' + j2.token;
    if(inp) inp.value = link;
    if(msg) msg.textContent = '已生成只读链接' + (upN ? ('（含 ' + upN + ' 张图片）') : '') + '：拿到链接的人不用登录，也改不了内容' + (j2 && j2.expiresDay ? ('；有效期至 ' + j2.expiresDay) : '') + '。';
    setStatus('分享链接已生成', true);
    shareListLoad();
  }catch(e){
    if(msg) msg.textContent = (e && e.message ? e.message : '生成失败');
  }
}
/* 分享链接列表：只显示自己的，带到期日与剩余天数，可复制/撤回 */
/* 应用内确认框：替代 window.confirm。
   平板上 confirm/alert 会打断全屏（草稿抽屉里删页、清空一按就掉全屏），这里用页面内的弹窗 */
function appConfirm(msg, onOk, okText, title){
  var m = $('modalAsk');
  if(!m){ try{ if(window.confirm(msg)) onOk && onOk(); }catch(e){} return; }
  $('askMsg').textContent = String(msg == null ? '' : msg);
  $('askTitle').textContent = title || '确认';
  $('askYes').textContent = okText || '确定';
  m.classList.add('show');
  var done = false;
  function close(v){
    if(done) return; done = true;
    m.classList.remove('show');
    $('askYes').onclick = null; $('askNo').onclick = null; m.onclick = null;
    if(v && onOk) setTimeout(onOk, 0);
  }
  $('askYes').onclick = function(){ close(true); };
  $('askNo').onclick = function(){ close(false); };
  m.onclick = function(e){ if(e.target === m) close(false); };
}
function shareDayLeft(dayStr){
  if(!dayStr) return null;
  var p = String(dayStr).split('-');
  var t = new Date(Number(p[0]), Number(p[1]) - 1, Number(p[2]));
  var now = new Date(); var a = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  return Math.round((t - a) / 86400000);
}
async function shareListLoad(){
  var wrap = $('shareMine'), box = $('shareList');
  if(!wrap || !box || !curNote) return;
  try{
    if(!AUTH){ wrap.style.display = 'none'; return; }
    var r = await apiFetch(API_BASE + '/api/shares', { cache:'no-store' });
    if(!r.ok){ wrap.style.display = 'none'; return; }
    var j = await r.json();
    var arr = (j && j.shares) || [];
    arr = arr.filter(function(x){ return x && !x.revoked && x.noteKey === curNote.id; });
    box.innerHTML = '';
    if(!arr.length){ wrap.style.display = 'none'; return; }
    wrap.style.display = 'block';
    arr.slice(0, 20).forEach(function(x){
      var left = shareDayLeft(x.expiresDay);
      var expired = !!x.expired || (left !== null && left < 0);
      var tag = expired ? '已过期' : (left === 0 ? '今天到期' : (left === null ? '长期有效' : ('剩余 ' + left + ' 天')));
      var host = location.pathname.replace(/[^/]*$/, '');
      var link = location.origin + host + 'share.html?t=' + x.token;
      var row = document.createElement('div');
      row.style.cssText = 'display:flex;align-items:center;gap:8px;padding:8px 10px;border:1px solid var(--bd);border-radius:8px;font-size:12px';
      row.innerHTML = '<div style="flex:1;min-width:0">' +
        '<div style="display:flex;gap:8px;align-items:center"><b style="font-weight:600;color:' + (expired ? 'var(--text2)' : 'var(--text)') + '">' + escAuth(x.expiresDay || '') + ' 到期</b>' +
        '<span style="color:' + (expired ? 'var(--text2)' : 'var(--pri)') + '">' + tag + '</span></div>' +
        '<div style="color:var(--text2);font-size:11px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">' + escAuth(link) + '</div></div>';
      var b1 = document.createElement('button'); b1.textContent = '复制'; b1.style.cssText = 'flex:none;height:28px;padding:0 10px;font-size:12px';
      b1.addEventListener('click', function(){ try{ navigator.clipboard.writeText(link); }catch(e){} setStatus('链接已复制', true); });
      var b2 = document.createElement('button'); b2.textContent = '撤回'; b2.style.cssText = 'flex:none;height:28px;padding:0 10px;font-size:12px;color:var(--text2)';
      b2.addEventListener('click', async function(){
        try{
          var rr = await apiFetch(API_BASE + '/api/share/' + x.token, { method:'DELETE' });
          if(!rr.ok) throw new Error('撤回失败');
          shareListLoad(); setStatus('已撤回这条分享', true);
        }catch(e){ setStatus((e && e.message) || '撤回失败', true); }
      });
      row.appendChild(b1); row.appendChild(b2);
      box.appendChild(row);
    });
  }catch(e){ try{ wrap.style.display = 'none'; }catch(_){} }
}
function shareCopy(){
  var inp = $('shareUrl'); if(!inp || !inp.value) return;
  var done = function(){ var m=$('shareMsg'); if(m) m.textContent='已复制到剪贴板'; setStatus('链接已复制', true); };
  try{
    if(navigator.clipboard && navigator.clipboard.writeText){ navigator.clipboard.writeText(inp.value).then(done, function(){ inp.select(); try{ document.execCommand('copy'); }catch(e){} done(); }); return; }
  }catch(e){}
  inp.select(); try{ document.execCommand('copy'); }catch(e){} done();
}
var AUTH = null;
function escAuth(s){
  return String(s == null ? '' : s).replace(/[&<>"']/g, function(c){
    return ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c];
  });
}
async function authMe(){
  try{
    var r = await apiFetch(API_BASE + '/api/auth/me', { cache:'no-store' });
    if(!r.ok){ AUTH = null; return null; }
    var j = await r.json();
    AUTH = (j && j.user) || null;
    return AUTH;
  }catch(e){ AUTH = null; return null; }
}
async function ensureAuth(){
  if(AUTH) return AUTH;
  var u = await authMe();
  if(u) return u;
  openAuthDialog();
  return null;
}
function authPaint(){
  var b = $('btnAuth');
  if(b) b.textContent = AUTH ? ('账号：' + (AUTH.displayName || AUTH.username)) : '登录账号';
}
function closeAuthDialog(){
  var d = document.getElementById('authDlg');
  if(d) d.remove();
}
function openAuthDialog(){
  closeAuthDialog();
  var logged = !!AUTH;
  var btn = 'padding:8px 14px;border-radius:8px;border:1px solid var(--bd);background:#fff;font-size:14px;cursor:pointer;color:#1f2937';
  var pri = btn + ';background:#2563eb;border-color:#2563eb;color:#fff';
  var inp = 'width:100%;box-sizing:border-box;padding:9px 11px;border:1px solid var(--bd);border-radius:8px;margin-bottom:8px;font-size:15px;background:var(--card);color:var(--text)';
  var body = logged
    ? '<div style="font-size:12.5px;color:var(--text2);margin-bottom:14px">当前账号：<b>' + escAuth(AUTH.username) + '</b>'
        + (AUTH.role === 'admin' ? ' <span style="color:#2563eb">管理员</span>' : '') + '</div>'
      + '<div style="display:flex;flex-wrap:wrap;gap:8px;margin-bottom:10px">'
      + '<button id="authPwd" style="' + btn + '">修改密码</button>'
      + '<button id="authProf" style="' + btn + '">昵称/邮箱</button>'
      + '<button id="authExport" style="' + btn + '">云端备份</button>'
      + '<button id="authSync" style="' + btn + '">云同步</button>'
      + (AUTH.role === 'admin' ? '<button id="authInvite" style="' + btn + '">生成邀请码</button>' : '')
      + (AUTH.role === 'admin' ? '<button id="authAdmin" style="' + btn + '">管理后台</' + 'button>' : '')
      + '</div>'
      + '<div id="authMsg2" style="color:var(--text2);font-size:12.5px;min-height:18px;margin-bottom:6px"></div>'
      + '<div style="display:flex;gap:8px;justify-content:space-between">'
      + '<button id="authDel" style="' + btn + ';color:#b91c1c;border-color:#fca5a5">注销账号</button>'
      + '<div style="display:flex;gap:8px">'
      + '<button id="authOut" style="' + btn + '">退出登录</button>'
      + '</div></div>'
    : '<input id="authU" placeholder="账号" autocomplete="username" style="' + inp + '">'
      + '<input id="authP" type="password" placeholder="密码" autocomplete="current-password" style="' + inp + '">'
      + '<input id="authInviteCode" placeholder="邀请码（有就填）" autocomplete="off" style="' + inp + '">'
      + '<div id="authMsg" style="color:#ef4444;font-size:12.5px;min-height:18px"></div>'
      + '<div style="display:flex;gap:8px;justify-content:flex-end;margin-top:4px">'
      + '<button id="authCancel" style="' + btn + '">取消</button>'
      + '<button id="authReg" style="' + btn + '">注册</button>'
      + '<button id="authGo" style="' + pri + '">登录</button></div>';
  var d = document.createElement('div');
  d.id = 'authDlg';
  d.style.cssText = 'position:fixed;inset:0;z-index:99999;background:rgba(15,23,42,.45);display:flex;align-items:center;justify-content:center;padding:16px';
  d.innerHTML = '<div style="position:relative;width:min(360px,92vw);background:var(--card);border-radius:14px;padding:18px;box-shadow:0 20px 50px rgba(0,0,0,.25);font:14px/1.6 -apple-system,\'Segoe UI\',system-ui,sans-serif;color:var(--text)">'
    + '<button id="authX" title="关闭" style="position:absolute;top:6px;right:10px;border:none;background:transparent;font-size:20px;line-height:1;color:var(--text2);cursor:pointer;padding:2px 6px">×</button>'
    + '<div style="font-weight:700;font-size:15px;margin-bottom:8px">' + (logged ? '账号' : '登录同步账号') + '</div>'
    + body + '</div>';
  document.body.appendChild(d);
  d.addEventListener('click', function(e){ if(e.target === d) closeAuthDialog(); });
  var cancel = document.getElementById('authCancel');
  if(cancel) cancel.onclick = closeAuthDialog;
  var close = document.getElementById('authX');
  if(close) close.onclick = closeAuthDialog;
  var out = document.getElementById('authOut');
  if(out) out.onclick = function(){ doAuthLogout(); };
  var go = document.getElementById('authGo');
  if(go) go.onclick = function(){ doAuthLogin(); };
  var reg = document.getElementById('authReg');
  if(reg) reg.onclick = function(){ doAuthRegister(); };
  var asy = document.getElementById('authSync');
  if(asy) asy.onclick = function(){ closeAuthDialog(); try{ openSyncModal(); }catch(e){} };
  var pwd = document.getElementById('authPwd');
  if(pwd) pwd.onclick = function(){ doAuthChangePwd(); };
  var prof = document.getElementById('authProf');
  if(prof) prof.onclick = function(){ doAuthProfile(); };
  var exp = document.getElementById('authExport');
  if(exp) exp.onclick = function(){ doCloudExport(); };
  var del = document.getElementById('authDel');
  if(del) del.onclick = function(){ doAuthDelete(); };
  var inv = document.getElementById('authInvite');
  if(inv && inv.tagName === 'BUTTON') inv.onclick = function(){ doGenInvite(); };
    var adm = document.getElementById('authAdmin');
    if(adm) adm.onclick = function(){ location.href = 'admin.html'; };
  var p = document.getElementById('authP');
  if(p) p.addEventListener('keydown', function(e){ if(e.key === 'Enter') doAuthLogin(); });
  var u = document.getElementById('authU');
  if(u){
    try{ u.focus(); }catch(e){}
  }
}
/* 轻量成功反馈：中间浮一个 ✓ 卡片，1.6s 后自己淡出，不用用户再点关闭 */
function flashOk(text, ms){
  var old = document.getElementById('flashOk');
  if(old && old.parentNode) old.parentNode.removeChild(old);
  var d = document.createElement('div');
  d.id = 'flashOk';
  d.style.cssText = 'position:fixed;left:50%;top:50%;transform:translate(-50%,-50%) scale(.94);'
    + 'z-index:100002;background:#fff;border-radius:14px;padding:16px 20px;'
    + 'box-shadow:0 18px 50px rgba(15,23,42,.26);display:flex;align-items:center;gap:10px;'
    + "font:14px/1.5 -apple-system,'Segoe UI',system-ui,sans-serif;color:#1f2937;"
    + 'opacity:0;transition:opacity .18s ease,transform .18s ease;pointer-events:none';
  var ic = document.createElement('span');
  ic.textContent = '✓';
  ic.style.cssText = 'flex:0 0 auto;width:26px;height:26px;border-radius:50%;background:#059669;color:#fff;'
    + 'display:flex;align-items:center;justify-content:center;font-size:15px;font-weight:700';
  var tx = document.createElement('span');
  tx.style.cssText = 'font-weight:600;max-width:min(62vw,340px)';
  tx.textContent = String(text == null ? '' : text);
  d.appendChild(ic); d.appendChild(tx);
  document.body.appendChild(d);
  requestAnimationFrame(function(){
    d.style.opacity = '1';
    d.style.transform = 'translate(-50%,-50%) scale(1)';
  });
  setTimeout(function(){
    d.style.opacity = '0';
    setTimeout(function(){ if(d.parentNode) d.parentNode.removeChild(d); }, 240);
  }, ms || 1600);
}

/* ---------- 阶段3：账号面板（改密 / 资料 / 云端备份 / 注销 / 邀请码） ---------- */
function acctSheet(title, html, mount){
  var old = document.getElementById('acctDlg'); if(old) old.remove();
  var d = document.createElement('div');
  d.id = 'acctDlg';
  d.style.cssText = 'position:fixed;inset:0;z-index:100000;background:rgba(15,23,42,.45);display:flex;align-items:center;justify-content:center;padding:16px';
  var inp = 'width:100%;box-sizing:border-box;padding:9px 11px;border:1px solid #dbe2ea;border-radius:8px;margin-bottom:8px;font-size:15px;background:#fff;color:#1f2937';
  var btn = 'padding:8px 14px;border-radius:8px;border:1px solid #dbe2ea;background:#fff;font-size:14px;cursor:pointer;color:#1f2937';
  d.innerHTML = '<div style="position:relative;width:min(400px,94vw);background:#fff;border-radius:14px;padding:18px;box-shadow:0 20px 50px rgba(0,0,0,.25);font:14px/1.6 -apple-system,\'Segoe UI\',system-ui,sans-serif;color:#1f2937">'
    + '<button id="acctX" title="关闭" style="position:absolute;top:6px;right:10px;border:none;background:transparent;font-size:20px;line-height:1;color:#94a3b8;cursor:pointer;padding:2px 6px">×</button>'
    + '<div style="font-weight:700;font-size:15px;margin-bottom:10px">' + title + '</div>'
    + html
    + '</div>';
  document.body.appendChild(d);
  d.addEventListener('click', function(e){ if(e.target === d) d.remove(); });
  var c = document.getElementById('acctX');
  if(c) c.onclick = function(){ d.remove(); };
  if(mount) mount(d, inp, btn);
  return d;
}

function doAuthChangePwd(){
  acctSheet('修改密码',
    '<input id="pwdOld" type="password" placeholder="原密码" style="width:100%;box-sizing:border-box;padding:9px 11px;border:1px solid #dbe2ea;border-radius:8px;margin-bottom:8px;font-size:15px">'
    + '<input id="pwdNew" type="password" placeholder="新密码（至少 8 位）" style="width:100%;box-sizing:border-box;padding:9px 11px;border:1px solid #dbe2ea;border-radius:8px;margin-bottom:8px;font-size:15px">'
    + '<input id="pwdNew2" type="password" placeholder="再输一次新密码" style="width:100%;box-sizing:border-box;padding:9px 11px;border:1px solid #dbe2ea;border-radius:8px;margin-bottom:8px;font-size:15px">'
    + '<div id="pwdMsg" style="color:#ef4444;font-size:12.5px;min-height:18px;margin-bottom:8px"></div>'
    + '<button id="pwdGo" style="width:100%;padding:10px;border-radius:8px;border:1px solid #2563eb;background:#2563eb;color:#fff;font-size:15px;cursor:pointer">提交</button>',
    function(){
      var go = document.getElementById('pwdGo');
      if(go) go.onclick = async function(){
        var o = document.getElementById('pwdOld'), n = document.getElementById('pwdNew'), n2 = document.getElementById('pwdNew2');
        var msg = document.getElementById('pwdMsg');
        if(!o || !n || !n2 || !msg) return;
        if(n.value.length < 8){ msg.textContent = '新密码至少 8 位'; return; }
        if(n.value !== n2.value){ msg.textContent = '两次输入不一致'; return; }
        msg.style.color = '#6b7280'; msg.textContent = '提交中…';
        try{
          var r = await apiFetch(API_BASE + '/api/auth/password', { method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({ oldPassword:o.value, newPassword:n.value }) });
          var j = {}; try{ j = await r.json(); }catch(e){}
          if(!r.ok){ msg.style.color = '#ef4444'; msg.textContent = j.message || ('失败 HTTP ' + r.status); return; }
          var dlg = document.getElementById('acctDlg'); if(dlg) dlg.remove();
          flashOk('密码已修改，其它设备需重新登录');
          setStatus('密码已修改', true);
        }catch(e){ msg.style.color = '#ef4444'; msg.textContent = '网络错误：' + ((e && e.message) || e); }
      };
    });
}

function doAuthProfile(){
  var cur = (AUTH && AUTH.displayName) || '';
  acctSheet('昵称 / 邮箱',
    '<input id="profName" value="' + escAuth(cur) + '" placeholder="昵称" style="width:100%;box-sizing:border-box;padding:9px 11px;border:1px solid #dbe2ea;border-radius:8px;margin-bottom:8px;font-size:15px">'
    + '<input id="profMail" type="email" placeholder="邮箱（可空，便于以后找回）" style="width:100%;box-sizing:border-box;padding:9px 11px;border:1px solid #dbe2ea;border-radius:8px;margin-bottom:8px;font-size:15px">'
    + '<div id="profMsg" style="color:#ef4444;font-size:12.5px;min-height:18px;margin-bottom:8px"></div>'
    + '<button id="profGo" style="width:100%;padding:10px;border-radius:8px;border:1px solid #2563eb;background:#2563eb;color:#fff;font-size:15px;cursor:pointer">保存</button>',
    function(){
      var go = document.getElementById('profGo');
      if(go) go.onclick = async function(){
        var nm = document.getElementById('profName'), ml = document.getElementById('profMail'), msg = document.getElementById('profMsg');
        if(!nm || !ml || !msg) return;
        msg.style.color = '#6b7280'; msg.textContent = '保存中…';
        try{
          var r = await apiFetch(API_BASE + '/api/auth/profile', { method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({ displayName:nm.value, email:ml.value }) });
          var j = {}; try{ j = await r.json(); }catch(e){}
          if(!r.ok){ msg.style.color = '#ef4444'; msg.textContent = j.message || ('失败 HTTP ' + r.status); return; }
          AUTH = AUTH || {}; if(j.user) AUTH.displayName = j.user.displayName;
          authPaint();
          msg.style.color = '#059669'; msg.textContent = '已保存';
        }catch(e){ msg.style.color = '#ef4444'; msg.textContent = '网络错误：' + ((e && e.message) || e); }
      };
    });
}

async function doCloudExport(){
  var msg = document.getElementById('authMsg2');
  if(msg){ msg.style.color = '#6b7280'; msg.textContent = '正在打包（含全部图片，稍等）…'; }
  setStatus('正在打包云端数据…', true);
  try{
    var r = await apiFetch(API_BASE + '/api/export.zip', { method:'GET' });
    if(!r.ok){ var j = {}; try{ j = await r.json(); }catch(e){}; throw new Error(j.message || ('HTTP ' + r.status)); }
    var blob = await r.blob();
    var cd = r.headers.get('Content-Disposition') || '';
    var m = /filename="([^"]+)"/.exec(cd);
    var name = m ? m[1] : ('mind-export-' + new Date().toISOString().slice(0,10) + '.zip');
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = name;
    document.body.appendChild(a); a.click();
    setTimeout(function(){ try{ URL.revokeObjectURL(a.href); }catch(e){} a.remove(); }, 2000);
    if(msg){ msg.style.color = '#059669'; msg.textContent = '已导出 ' + name + '（' + (blob.size/1048576).toFixed(1) + ' MB）'; }
    setStatus('云端数据已导出：' + name, true);
  }catch(e){
    if(msg){ msg.style.color = '#ef4444'; msg.textContent = '导出失败：' + ((e && e.message) || e); }
    setStatus('导出失败：' + ((e && e.message) || e), true);
  }
}

function doAuthDelete(){
  acctSheet('注销账号',
    '<div style="font-size:13px;color:#b91c1c;line-height:1.6;margin-bottom:10px">会删除这个账号在云端的全部笔记、笔迹、图片，不可恢复。建议先「云端备份」。</div>'
    + '<input id="delPwd" type="password" placeholder="账号密码" style="width:100%;box-sizing:border-box;padding:9px 11px;border:1px solid #dbe2ea;border-radius:8px;margin-bottom:8px;font-size:15px">'
    + '<input id="delWord" placeholder="输入 DELETE 确认" style="width:100%;box-sizing:border-box;padding:9px 11px;border:1px solid #dbe2ea;border-radius:8px;margin-bottom:8px;font-size:15px">'
    + '<div id="delMsg" style="color:#ef4444;font-size:12.5px;min-height:18px;margin-bottom:8px"></div>'
    + '<button id="delGo" style="width:100%;padding:10px;border-radius:8px;border:1px solid #b91c1c;background:#b91c1c;color:#fff;font-size:15px;cursor:pointer">确认注销</button>',
    function(){
      var go = document.getElementById('delGo');
      if(go) go.onclick = async function(){
        var p = document.getElementById('delPwd'), w = document.getElementById('delWord'), msg = document.getElementById('delMsg');
        if(!p || !w || !msg) return;
        if(String(w.value).trim().toUpperCase() !== 'DELETE'){ msg.textContent = '请输入 DELETE 确认'; return; }
        msg.style.color = '#6b7280'; msg.textContent = '处理中…';
        try{
          var r = await apiFetch(API_BASE + '/api/auth/delete', { method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({ password:p.value, confirm:'DELETE' }) });
          var j = {}; try{ j = await r.json(); }catch(e){}
          if(!r.ok){ msg.style.color = '#ef4444'; msg.textContent = j.message || ('失败 HTTP ' + r.status); return; }
          closeAuthDialog();
          var od = document.getElementById('acctDlg'); if(od) od.remove();
          AUTH = null; authPaint();
          setStatus('账号已注销，本机笔记仍在本地（匿名库）', true);
          setTimeout(function(){ location.reload(); }, 800);
        }catch(e){ msg.style.color = '#ef4444'; msg.textContent = '网络错误：' + ((e && e.message) || e); }
      };
    });
}

function doGenInvite(){
  acctSheet('生成邀请码',
    '<input id="ivN" type="number" min="1" max="20" value="3" placeholder="生成数量" style="width:100%;box-sizing:border-box;padding:9px 11px;border:1px solid #dbe2ea;border-radius:8px;margin-bottom:8px;font-size:15px">'
    + '<input id="ivNote" placeholder="备注（给谁用）" style="width:100%;box-sizing:border-box;padding:9px 11px;border:1px solid #dbe2ea;border-radius:8px;margin-bottom:8px;font-size:15px">'
    + '<button id="ivGo" style="width:100%;padding:10px;border-radius:8px;border:1px solid #2563eb;background:#2563eb;color:#fff;font-size:15px;cursor:pointer">生成</button>'
    + '<div id="ivOut" style="margin-top:10px;font-size:14px;line-height:1.9;word-break:break-all"></div>',
    function(){
      var go = document.getElementById('ivGo');
      if(go) go.onclick = async function(){
        var n = document.getElementById('ivN'), note = document.getElementById('ivNote'), out = document.getElementById('ivOut');
        if(!out) return;
        out.textContent = '生成中…';
        try{
          var r = await apiFetch(API_BASE + '/api/admin/invites', { method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({ count: Number(n && n.value) || 1, note: String((note && note.value) || '') }) });
          var j = {}; try{ j = await r.json(); }catch(e){}
          if(!r.ok){ out.textContent = j.message || ('失败 HTTP ' + r.status); return; }
          out.innerHTML = (j.codes || []).map(function(c){ return '<div style="font-family:ui-monospace,monospace;font-size:15px"><b>' + escAuth(c.code) + '</b></div>'; }).join('') || '没有生成（可能撞码，重试一次）';
        }catch(e){ out.textContent = '网络错误：' + ((e && e.message) || e); }
      };
    });
}

async function doAuthRegister(){
  var uel = document.getElementById('authU'), pel = document.getElementById('authP'), iel = document.getElementById('authInviteCode');
  var msg = document.getElementById('authMsg'), go = document.getElementById('authReg');
  if(!uel || !pel || !msg) return;
  var name = String(uel.value || '').trim(), pass = String(pel.value || '');
  var invite = String((iel && iel.value) || '').trim();
  if(!name || !pass){ msg.style.color = '#ef4444'; msg.textContent = '请填写账号和密码'; return; }
  if(go) go.disabled = true;
  msg.style.color = '#6b7280'; msg.textContent = '注册中…';
  try{
    var r = await apiFetch(API_BASE + '/api/auth/register', {
      method:'POST', headers:{'Content-Type':'application/json'},
      body: JSON.stringify({ username:name, password:pass, invite:invite })
    });
    var j = {}; try{ j = await r.json(); }catch(e){}
    if(!r.ok){
      msg.style.color = '#ef4444';
      msg.textContent = j.message || ('注册失败（HTTP ' + r.status + '）');
      if(go) go.disabled = false;
      return;
    }
    AUTH = j.user || null; authPaint(); closeAuthDialog();
    afterLogin(name);
  }catch(e){
    msg.style.color = '#ef4444'; msg.textContent = '网络错误：' + ((e && e.message) || e);
    if(go) go.disabled = false;
  }
}

async function doAuthLogin(){
  var uel = document.getElementById('authU'), pel = document.getElementById('authP');
  var msg = document.getElementById('authMsg'), go = document.getElementById('authGo');
  if(!uel || !pel || !msg) return;
  var name = String(uel.value || '').trim(), pass = String(pel.value || '');
  if(!name || !pass){ msg.style.color = '#ef4444'; msg.textContent = '请填写账号和密码'; return; }
  if(go) go.disabled = true;
  msg.style.color = '#6b7280'; msg.textContent = '登录中…';
  try{
    var r = await apiFetch(API_BASE + '/api/auth/login', {
      method:'POST', headers:{'Content-Type':'application/json'},
      body: JSON.stringify({ username:name, password:pass })
    });
    var j = {};
    try{ j = await r.json(); }catch(e){}
    if(!r.ok){
      msg.style.color = '#ef4444';
      msg.textContent = j.message || ('登录失败（HTTP ' + r.status + '）');
      if(go) go.disabled = false;
      return;
    }
    AUTH = j.user || null;
    authPaint();
    closeAuthDialog();
    afterLogin(name);
  }catch(e){
    msg.style.color = '#ef4444';
    msg.textContent = '网络错误：' + e.message;
    if(go) go.disabled = false;
  }
}
async function doAuthLogout(){
  try{ await apiFetch(API_BASE + '/api/auth/logout', { method:'POST' }); }catch(e){}
  AUTH = null;
  authPaint();
  closeAuthDialog();
  setStatus('已退出登录', true);
  /* 退出后回到匿名库：重载一次，别让界面上还留着上一个账号的笔记 */
  setTimeout(function(){ location.reload(); }, 300);
}
function bindAuthUI(){
  var b = $('btnAuth');
  if(b && !b._authBound){
    b._authBound = 1;
    /* 先弹面板，不等网络：平板弱网时 authMe() 要等好几秒，以前点一下没反应就是这个原因 */
    b.onclick = function(){
      openAuthDialog();
      authMe().then(function(){
        authPaint();
        if(document.getElementById('authDlg')) openAuthDialog();  /* 拿到结果后按登录态重画一次 */
      });
    };
  }
  authMe().then(authPaint);
}

/* ---------- 登录后的本地库归属决策 ----------
   本机只有一套匿名库；登录后如果这个账号的库是空的，
   让用户自己决定：并入此账号 / 只拉云端 / 先不登录。 */
function anonNoteCount(){
  try{ return (JSON.parse(localStorage.getItem('mm_notes_list')||'[]')||[]).length; }catch(e){ return 0; }
}
function scopedNoteCount(uid){
  try{ return (JSON.parse(localStorage.getItem('mm_notes_list@u'+uid)||'[]')||[]).length; }catch(e){ return 0; }
}

/* 单店计数。库不存在时按 0 处理，绝不因为"探测"把空库建出来吓人 */
function idbCountStore(dbName, storeName, cb){
  if(!window.indexedDB){ cb(-1); return; }
  var done = false;
  function fin(n){ if(done) return; done = true; cb(n); }
  try{
    var rq = indexedDB.open(dbName, 1);
    rq.onupgradeneeded = function(e){
      var db = e.target.result;
      if(!db.objectStoreNames.contains(storeName)) db.createObjectStore(storeName, {keyPath:'id'});
    };
    rq.onsuccess = function(e){
      var db = e.target.result;
      try{
        if(!db.objectStoreNames.contains(storeName)){ db.close(); fin(0); return; }
        var c = db.transaction(storeName,'readonly').objectStore(storeName).count();
        c.onsuccess = function(){ var n = c.result; db.close(); fin(n); };
        c.onerror = function(){ db.close(); fin(-1); };
      }catch(err){ try{ db.close(); }catch(e2){} fin(-1); }
    };
    rq.onerror = function(){ fin(-1); };
  }catch(e){ fin(-1); }
}

/* 登录后的图片并库兜底。
   事故路径：匿名期把图写进 mm-imgs → 登录后应用只读 mm-imgs@u1 → 图看不见、
   推送打包也只从 @u1 取图，于是云端永远是 0 张。以前 afterLogin 只看笔记篇数，
   账号库已有笔记就直接 reload，这条路径被完全绕过。
   现在：账号库一张图都没有、匿名库有图时，静默搬一次（只搬一次，搬完打标记）。 */
var _anonImgMergeStarted = 0;
function scheduleAnonImgMerge(){
  if(SCOPE === 'anon' || _anonImgMergeStarted) return;
  var uid = (AUTH && AUTH.id) || 0;
  if(!uid) return;
  _anonImgMergeStarted = 1;
  var skipKey = 'mm_anon_img_skip@u' + uid, doneKey = 'mm_anon_img_merged@u' + uid;
  try{ if(localStorage.getItem(skipKey) || localStorage.getItem(doneKey)) return; }catch(e){}
  setTimeout(function(){
    idbCountStore('mm-imgs','imgs', function(anonN){
      if(anonN <= 0) return;
      idbCountStore(IMG_DB,'imgs', function(scopedN){
        if(scopedN < 0) return;
        if(scopedN > 0){ try{ localStorage.setItem(doneKey,'1'); }catch(e){} return; }
        setStatus('正在把本机 ' + anonN + ' 张图片并入账号库…', false);
        idbCopyStore('mm-imgs','imgs', IMG_DB,'imgs','id', function(ok){
          try{ localStorage.setItem(doneKey, ok ? '1' : '0'); }catch(e){}
          if(ok) setStatus('已并入 ' + anonN + ' 张图片，建议同步一次把图推到云端', true);
        });
      });
    });
  }, 2000);
}

/* IndexedDB 整店复制：登录时把匿名库搬进账号库 */
function idbCopyStore(srcDb, srcStore, dstDb, dstStore, keyPath, cb){
  if(!window.indexedDB){ cb(false); return; }
  var src=null, dst=null, rows=null, settled=false;
  function finish(ok){
    if(settled) return;
    settled = true;
    try{ if(src) src.close(); }catch(e){}
    try{ if(dst) dst.close(); }catch(e){}
    cb(ok);
  }
  function run(){
    if(!src || !dst || !rows) return;
    try{
      var tx = dst.transaction(dstStore,'readwrite'), os = tx.objectStore(dstStore);
      for(var i=0;i<rows.length;i++) os.put(rows[i]);
      tx.oncomplete = function(){ finish(true); };
      tx.onerror = function(){ finish(false); };
    }catch(e){ finish(false); }
  }
  try{
    var r1 = indexedDB.open(srcDb,1);
    r1.onupgradeneeded = function(e){ var db=e.target.result; if(!db.objectStoreNames.contains(srcStore)) db.createObjectStore(srcStore,{keyPath:keyPath}); };
    r1.onsuccess = function(e){
      src = e.target.result;
      try{
        var g = src.transaction(srcStore,'readonly').objectStore(srcStore).getAll();
        g.onsuccess = function(){ rows = g.result||[]; run(); };
        g.onerror = function(){ finish(false); };
      }catch(err){ finish(false); }
    };
    r1.onerror = function(){ finish(false); };
    var r2 = indexedDB.open(dstDb,1);
    r2.onupgradeneeded = function(e){ var db=e.target.result; if(!db.objectStoreNames.contains(dstStore)) db.createObjectStore(dstStore,{keyPath:keyPath}); };
    r2.onsuccess = function(e){ dst = e.target.result; run(); };
    r2.onerror = function(){ finish(false); };
  }catch(e){ finish(false); }
}

function mergeAnonIntoScope(uid, done){
  var suf = '@u'+uid, left = 3, bad = 0;
  function step(){ if(--left > 0) return; done(bad === 0); }
  function copy(a, b, keyPath){
    idbCopyStore(a, b, a+suf, b, keyPath, function(ok){ if(!ok) bad++; step(); });
  }
  copy('mm-notes-db','notes','id');
  copy('mm-imgs','imgs','id');
  copy('mm-ink-db','pages','key');
  try{
    var anon = JSON.parse(localStorage.getItem('mm_notes_list')||'[]')||[];
    localStorage.setItem('mm_notes_list'+suf, JSON.stringify(anon));
    for(var i=0;i<anon.length;i++){
      var raw = localStorage.getItem('mm_notes:'+anon[i].id);
      if(raw) localStorage.setItem('mm_notes:'+anon[i].id+suf, raw);
    }
    /* rev 与云端篇数一并复制：并库后的首推应当能正常带上 baseRev，不该被误判冲突 */
    var _rv = localStorage.getItem('mm_revs');
    if(_rv) localStorage.setItem('mm_revs'+suf, _rv);
    var _cc2 = localStorage.getItem('mm_cloud_count');
    if(_cc2) localStorage.setItem('mm_cloud_count'+suf, _cc2);
    /* 清掉同步时间戳：并库后要全量推一次，而不是只推「上次之后改过的」 */
    localStorage.removeItem('mm_notes_last_sync'+suf);
    /* 并库后第一次同步必须先拉再推：否则 keep 清理会把云端独有的笔记当成本机已删 */
    localStorage.setItem('mm_need_pull_first'+suf, 'merge');
  }catch(e){ bad++; }
}

function afterLogin(name){
  setStatus('已登录：' + ((AUTH && (AUTH.displayName || AUTH.username)) || name), true);
  var uid = AUTH && AUTH.id;
  if(!uid){ location.reload(); return; }
  if(scopedNoteCount(uid) > 0 || anonNoteCount() === 0){
    setTimeout(function(){ location.reload(); }, 300);
    return;
  }
  openScopeDialog(anonNoteCount());
}

function openScopeDialog(anonN){
  var old = document.getElementById('scopeDlg'); if(old) old.remove();
  var d = document.createElement('div');
  d.id = 'scopeDlg';
  d.style.cssText = 'position:fixed;inset:0;z-index:99999;background:rgba(15,23,42,.45);display:flex;align-items:center;justify-content:center;padding:16px';
  var btn = 'width:100%;box-sizing:border-box;text-align:left;padding:11px 13px;margin-top:8px;border-radius:10px;border:1px solid #dbe2ea;background:#fff;font-size:14px;cursor:pointer;color:#1f2937;line-height:1.5';
  var sub = 'font-size:12.5px;color:#6b7280';
  d.innerHTML = '<div style="width:min(420px,94vw);background:#fff;border-radius:14px;padding:18px;box-shadow:0 20px 50px rgba(0,0,0,.25);font:14px/1.65 -apple-system,Segoe UI,system-ui,sans-serif;color:#1f2937">'
    + '<div style="font-weight:700;font-size:15px;margin-bottom:6px">这台设备上的 '+anonN+' 篇笔记怎么处理？</div>'
    + '<div style="font-size:13px;color:#6b7280;margin-bottom:4px">登录后本地库会按账号分开存放，本机现有笔记属于「未登录」状态，请选择：</div>'
    + '<button id="scopeMerge" style="'+btn+'"><b>并入这个账号</b><br><span style="'+sub+'">把本机 '+anonN+' 篇复制进账号库，随后推到云端</span></button>'
    + '<button id="scopeCloud" style="'+btn+'"><b>只拉云端数据</b><br><span style="'+sub+'">本机匿名笔记保持原样，账号库从云端开始</span></button>'
    + '<button id="scopeCancel" style="'+btn+'"><b>先不登录</b><br><span style="'+sub+'">退回未登录状态，稍后再决定</span></button>'
    + '</div>';
  document.body.appendChild(d);
  var m = document.getElementById('scopeMerge'); if(m) m.onclick = function(){ d.remove(); doScopeMerge(); };
  var c = document.getElementById('scopeCloud'); if(c) c.onclick = function(){ d.remove(); try{ if(AUTH && AUTH.id){ localStorage.setItem('mm_need_pull_first@u'+AUTH.id,'pull'); localStorage.setItem('mm_anon_img_skip@u'+AUTH.id,'1'); } }catch(e){} location.reload(); };
  var x = document.getElementById('scopeCancel'); if(x) x.onclick = function(){ d.remove(); doAuthLogout(); };
}

function doScopeMerge(){
  var uid = AUTH && AUTH.id;
  if(!uid){ location.reload(); return; }
  setStatus('正在把本机笔记并入账号…', true);
  mergeAnonIntoScope(uid, function(ok){
    setStatus(ok ? '已并入，正在重载…' : '并入有部分失败，原数据未删，请重试', true);
    setTimeout(function(){ location.reload(); }, 700);
  });
}

async function syncPush(){
  return syncPushAll(false);
}

/* 逐篇推送。silent=true 时不弹状态、不确认，用于后台静默同步 */
/* 全局推送状态：即使弹窗关闭，推送仍在后台进行 */
var _syncRunning = false;
var _syncCancel = false;

/* 全局推送状态：即使弹窗关闭，推送仍在后台进行 */
var _syncRunning = false;
var _syncCancel = false;

/* 服务器上已有哪些图片（避免重复上传） */
var _serverImgs = null;

/* 全局推送状态：即使弹窗关闭，推送仍在后台进行 */
var _syncRunning = false;
var _syncCancel = false;

/* 云端是否已有数据（决定首次同步是否全量） */
async function syncGetServerState(){
  try{
    var r = await apiFetch(SYNC_URL,{ method:'GET' });
    if(!r.ok) return { imgs:{}, noteIds:[] };
    var j = await r.json();
    return { imgs: j.imgs || {}, noteIds: Object.keys(j.payload || {}) };
  }catch(e){ return { imgs:{}, noteIds:[] }; }
}

/* 本地全部笔记里出现过的图片 id（不只是"这次要推的笔记"）。
   图片上传必须和"笔记有没有改动"解耦，否则笔记一旦推送过，
   之后就永远不会再触发图片上传，云端 imgs 永远是 0。 */
function allImgRefsAsync(){
  return new Promise(function(resolve){
    noteStoreGetAll(function(map){
      var set = {};
      var re = /mmimg:\/\/([A-Za-z0-9_\-]+)/g;
      Object.keys(map || {}).forEach(function(id){
        var d = (map[id] || {}).nodeData;
        if(!d) return;
        (function walk(n){
          if(!n) return;
          var t = String(n.topic || ''), m;
          re.lastIndex = 0;
          while((m = re.exec(t))) set[m[1]] = 1;
          (n.children || []).forEach(walk);
        })(d);
      });
      resolve(Object.keys(set));
    });
  });
}
function _imgStoreAll(){
  return new Promise(function(resolve){ imgStoreGetAll(function(m){ resolve(m || {}); }); });
}
function _blobB64(blob){
  return new Promise(function(resolve){ blobToBase64(blob, function(b64){ resolve(b64 || null); }); });
}

/* 把"本机有、云端没有"的图补上去。
   按累计 base64 约 6MB 切块（压缩后单张 ~120KB，约 30–40 张一批），
   一请求传一批，服务端逐项落盘 —— 689 张从 689 次请求降到 20 次左右。
   失败项自动重试，最多 3 轮；接口幂等（服务端按 sha 去重）。 */
var IMG_BATCH_BYTES = 6 * 1024 * 1024;

async function syncUploadMissingImages(){
  var refs = await allImgRefsAsync();
  if(!refs.length) return { total:0, ok:0, fail:0, skipped:0 };
  var imgMap = await _imgStoreAll();
  var local = refs.filter(function(id){ return !!imgMap[id]; });
  if(!local.length) return { total:0, ok:0, fail:0, skipped:0 };
  var sv = await syncGetServerState();
  var pending = local.filter(function(id){ return !sv.imgs[id]; });
  var skipN = local.length - pending.length;
  var total = pending.length;
  var ok = 0, fail = 0, round = 0;

  while(pending.length && round < 8){
    if(_syncCancel) break;
    round++;

    /* 切块：按 blob 大小估 base64（1.4 倍 + 少量头开销） */
    var chunk = [], bytes = 0, i;
    for(i=0;i<pending.length;i++){
      var estBlob = imgMap[pending[i]];
      var est = Math.ceil(((estBlob && estBlob.size) || 0) * 1.4) + 64;
      if(chunk.length && bytes + est > IMG_BATCH_BYTES) break;
      chunk.push(pending[i]);
      bytes += est;
    }
    if(!chunk.length) break;

    var items = [], dead = {}, c;
    for(c=0;c<chunk.length;c++){
      var b64 = await _blobB64(imgMap[chunk[c]]);
      if(b64) items.push({ id:chunk[c], base64:b64 });
      else { dead[chunk[c]] = 1; fail++; }
    }

    var okIds = {};
    if(items.length){
      try{
        var ir = await apiFetch(SYNC_URL.replace('/notes/sync','/notes/img/batch'), {
          method:'POST', headers:{'Content-Type':'application/json'},
          body: JSON.stringify({ items: items })
        });
        if(ir.ok){
          var jr = {}; try{ jr = await ir.json(); }catch(e){}
          (jr.items || []).forEach(function(x){ if(x && x.id) okIds[x.id] = 1; });
        }else if(ir.status === 413){
          /* 整批被 bodyLimit 拒了：把批量砍半，下一轮重来 */
          IMG_BATCH_BYTES = Math.max(512 * 1024, Math.floor(IMG_BATCH_BYTES / 2));
        }else if(ir.status === 401 || ir.status === 403){
          try{ setSyncState('err', '登录已过期，重新登录后再补传'); }catch(e){}
          fail += pending.length;
          return { total:total, ok:ok, fail:fail, skipped:skipN };
        }
      }catch(e){}
    }

    var next = [];
    for(i=0;i<pending.length;i++){
      var pid = pending[i];
      if(dead[pid]) continue;                 /* 读不出 base64，已计失败 */
      if(chunk.indexOf(pid) < 0){ next.push(pid); continue; }  /* 这轮没轮到 */
      if(okIds[pid]){ ok++; continue; }
      next.push(pid);
    }
    pending = next;

    var seen = ok + fail;
    try{ syncProgressSet(seen, total, '补传图片 ' + seen + '/' + total); }catch(e){}
    try{ setSyncState('syncing', '补传图片 ' + seen + '/' + total + '（成功 ' + ok + '，失败 ' + fail + '）'); }catch(e){}
    if(window._syncToast) _syncToast('补传图片 ' + seen + '/' + total + '…');
    if(!items.length && !chunk.length) break;
  }

  fail += pending.length;
  return { total:total, ok:ok, fail:fail, skipped:skipN };
}

/* 「只补传图片」：不碰笔记，专门把本机独有的图推上去，便于反复重跑 */
async function syncImagesOnly(){
  if(!AUTH){ var _au = await authMe(); if(!_au){ setStatus('先登录账号再补传图片', false); openAuthDialog(); return; } }
  if(!scopeMatchesAuth()){ setStatus('本地库不属于当前账号，刷新页面后再试', true); return; }
  if(_syncRunning){ setStatus('正在同步，稍等…', false); return; }
  _syncRunning = true; _syncCancel = false;
  try{
    try{ syncProgressShow(); }catch(e){}
    setSyncState('syncing', '正在统计本机待补传的图片…');
    var r = await syncUploadMissingImages();
    if(r.total === 0){
      setSyncState('ok', r.skipped ? ('云端已有 ' + r.skipped + ' 张，没有要补的') : '本机没有可补传的图片');
    }else if(r.fail){
      setSyncState('err', '补传完成：成功 ' + r.ok + ' 张，失败 ' + r.fail + ' 张（可再点一次续传）');
    }else{
      setSyncState('ok', '补传完成：' + r.ok + ' 张已上传');
    }
  }catch(e){
    setSyncState('err', (e && e.message) || '补传失败');
  }finally{
    _syncRunning = false;
  }
}

/* 把云端有、本机没有的图批量拉下来（和上传对称：30 张一批） */
var IMG_FETCH_CHUNK = 10;
async function syncDownloadMissingImages(){
  var refs = await allImgRefsAsync();
  if(!refs.length) return { total:0, ok:0, fail:0, cached:0 };
  var imgMap = await _imgStoreAll();
  var missing = refs.filter(function(id){ return !imgMap[id]; });
  var cached = refs.length - missing.length;
  if(!missing.length) return { total:0, ok:0, fail:0, cached:cached };

  var total = missing.length, ok = 0, fail = 0, pending = missing, round = 0, i;
  while(pending.length && round < 8){
    if(_syncCancel) break;
    round++;
    var chunk = pending.slice(0, IMG_FETCH_CHUNK);
    var got = {};
    try{
      var ir = await apiFetch(SYNC_URL.replace('/notes/sync','/notes/img/gather'), {
        method:'POST', headers:{'Content-Type':'application/json'},
        body: JSON.stringify({ ids: chunk })
      });
      if(ir.ok){
        var jr = {}; try{ jr = await ir.json(); }catch(e){}
        var items = jr.items || [];
        for(i=0;i<items.length;i++){
          var it = items[i];
          var blob = base64ToBlob('data:' + (it.mime || 'image/webp') + ';base64,' + it.base64);
          if(!blob) continue;
          await new Promise(function(res){ imgStorePut(it.id, blob, function(){ res(); }); });
          got[it.id] = 1;
        }
      }else if(ir.status === 401 || ir.status === 403){
        try{ setSyncState('err', '登录已过期，重新登录后再补拉'); }catch(e){}
        fail += pending.length;
        return { total:total, ok:ok, fail:fail, cached:cached };
      }
    }catch(e){ try{ setSyncState('syncing', '补拉图片网络异常(' + (e && e.message || '未知') + ')，重试…'); }catch(_e){}
    }

    var next = [];
    for(i=0;i<pending.length;i++){
      if(got[pending[i]]){ ok++; continue; }
      next.push(pending[i]);
    }
    pending = next;
    try{ syncProgressSet(ok, total, '补拉图片 ' + ok + '/' + total); }catch(e){}
    try{ setSyncState('syncing', '补拉图片 ' + ok + '/' + total + '（没取到 ' + pending.length + ' 张）'); }catch(e){}
  }
  fail += pending.length;
  if(fail){ try{ setSyncState('err', '补拉完成：成功 ' + ok + ' 张，' + fail + ' 张网络持续超时（再点一次可续传）'); }catch(e){}
  }
  try{ scheduleHydrate(); }catch(e){}
  return { total:total, ok:ok, fail:fail, cached:cached };
}

/* 「只补拉图片」：只下载，不覆盖笔记 */
async function syncPullImagesOnly(){
  if(!AUTH){ var _au = await authMe(); if(!_au){ setStatus('先登录账号再补拉图片', false); openAuthDialog(); return; } }
  if(!scopeMatchesAuth()){ setStatus('本地库不属于当前账号，刷新页面后再试', true); return; }
  if(_syncRunning){ setStatus('正在同步，稍等…', false); return; }
  _syncRunning = true; _syncCancel = false;
  try{
    try{ syncProgressShow(); }catch(e){}
    setSyncState('syncing', '正在统计本机缺哪些图…');
    var r = await syncDownloadMissingImages();
    if(r.total === 0) setSyncState('ok', r.cached ? ('本机已有 ' + r.cached + ' 张，没有要补的') : '本机笔记里没有图片引用');
    else if(r.fail) setSyncState('err', '补拉完成：成功 ' + r.ok + ' 张，' + r.fail + ' 张没取到（可再点一次续传）');
    else setSyncState('ok', '补拉完成：' + r.ok + ' 张已下载');
    if(curNote){ try{ loadNote(curNote); }catch(e){} }
  }catch(e){
    setSyncState('err', (e && e.message) || '补拉失败');
  }finally{
    _syncRunning = false;
  }
}

/* ===== 节点级三路合并（base / local / server） =====
   两台设备同时改同一篇时不再整篇二选一：按节点 id 逐字段合并。
   同一节点两边改了同一字段 → 保留本地，并把云端版挂成兄弟节点「（云端版）」。
   base = 上次与云端一致时的正文，存独立库 mm-base<scope>（不动 NOTES_DB 版本）。 */
var _baseDB = null;
function _baseDbName(){ return 'mm-base' + (SCOPE === 'anon' ? '' : '@' + SCOPE); }
function baseOpen(cb){
  if(!window.indexedDB){ cb(null); return; }
  if(_baseDB){ cb(_baseDB); return; }
  try{
    var req = indexedDB.open(_baseDbName(), 1);
    req.onupgradeneeded = function(e){
      var db = e.target.result;
      if(!db.objectStoreNames.contains('bases')) db.createObjectStore('bases', { keyPath:'id' });
    };
    req.onsuccess = function(e){ _baseDB = e.target.result; cb(_baseDB); };
    req.onerror = function(){ cb(null); };
  }catch(e){ cb(null); }
}
function basePut(id, nodeData, cb){
  baseOpen(function(db){
    if(!db){ if(cb) cb(false); return; }
    try{
      var tx = db.transaction('bases','readwrite');
      tx.objectStore('bases').put({ id:id, nodeData:nodeData, t:Date.now() });
      tx.oncomplete = function(){ if(cb) cb(true); };
      tx.onerror = function(){ if(cb) cb(false); };
    }catch(e){ if(cb) cb(false); }
  });
}
function baseGetAsync(id){
  return new Promise(function(res){
    baseOpen(function(db){
      if(!db){ res(null); return; }
      try{
        var r = db.transaction('bases','readonly').objectStore('bases').get(id);
        r.onsuccess = function(){ res(r.result && r.result.nodeData ? r.result.nodeData : null); };
        r.onerror = function(){ res(null); };
      }catch(e){ res(null); }
    });
  });
}
/* 稳定序列化：键顺序无关，用来判断"哪一边动过这个字段" */
function _ss(v){
  if(v === null || typeof v !== 'object') return JSON.stringify(v);
  if(Object.prototype.toString.call(v) === '[object Array]') return '[' + v.map(_ss).join(',') + ']';
  var ks = Object.keys(v).sort();
  return '{' + ks.map(function(k){ return JSON.stringify(k) + ':' + _ss(v[k]); }).join(',') + '}';
}
function _nidOf(n){ return n && n.id ? String(n.id) : ''; }
function _deepClone(o){ try{ return JSON.parse(JSON.stringify(o)); }catch(e){ return o; } }
function _cfNewId(){ return 'cf' + Date.now().toString(36) + Math.random().toString(36).slice(2,7); }
function _cfClone(node){
  var c = {};
  for(var k in node){ if(node.hasOwnProperty(k) && k !== 'children') c[k] = node[k]; }
  c.id = _cfNewId();
  c.children = (node.children || []).map(_cfClone);
  return c;
}

function merge3(baseRoot, localRoot, serverRoot){
  if(!localRoot || !serverRoot) return null;
  var conflicts = [];

  function mergeFields(b, l, s, id){
    var out = {}, keys = {};
    [b,l,s].forEach(function(o){ if(o) Object.keys(o).forEach(function(k){ if(k !== 'children') keys[k] = 1; }); });
    Object.keys(keys).forEach(function(k){
      var bv = b ? b[k] : undefined, lv = l ? l[k] : undefined, sv = s ? s[k] : undefined;
      var bs = _ss(bv), ls = _ss(lv), ss = _ss(sv), pick;
      if(ls === bs) pick = sv;            /* 本地没动 → 用云端 */
      else if(ss === bs) pick = lv;       /* 云端没动 → 用本地 */
      else if(ls === ss) pick = lv;       /* 两边改成一样 */
      else { pick = lv; conflicts.push({ id:id, field:k }); }
      if(pick !== undefined) out[k] = pick;
    });
    return out;
  }

  function mergeKids(b, l, s){
    var lb = (b && b.children) || [], ll = (l && l.children) || [], lsv = (s && s.children) || [];
    function idx(arr, id){ for(var i=0;i<arr.length;i++){ if(_nidOf(arr[i]) === id) return i; } return -1; }
    var order = [], id;
    ll.forEach(function(n){ id = _nidOf(n); if(id && order.indexOf(id) < 0) order.push(id); });
    lsv.forEach(function(n){ id = _nidOf(n); if(id && order.indexOf(id) < 0) order.push(id); });

    var out = [];
    order.forEach(function(id){
      var bN = lb[idx(lb,id)] || null, lN = ll[idx(ll,id)] || null, sN = lsv[idx(lsv,id)] || null;
      if(!lN && !sN) return;                              /* 两边都删了 */
      if(!lN){                                            /* 本地删、云端还在 */
        if(!bN){ out.push(_deepClone(sN)); return; }      /* 云端新增、本地从未有 → 直接收 */
        if(_ss(bN) === _ss(sN)) return;                   /* 云端没动 → 承认删除 */
        conflicts.push({ id:id, kind:'del_edit' });
        var keepS = _cfClone(sN);                         /* 云端有改动 → 保留，改名避免再次撞 id */
        keepS.topic = String(keepS.topic || '') + '（云端版）';
        out.push(keepS);
        return;
      }
      if(!sN){                                            /* 云端删、本地还在 */
        if(bN && _ss(bN) !== _ss(lN)) conflicts.push({ id:id, kind:'del_edit' });
        out.push(_deepClone(lN));
        return;
      }
      out.push(mergeNode(bN, lN, sN, id));
    });
    return out;
  }

  function mergeNode(b, l, s, id){
    var out = mergeFields(b, l, s, id);
    out.id = id || (s && s.id) || (l && l.id) || _cfNewId();
    out.children = mergeKids(b, l, s);
    /* 同一节点两边改同一字段：本地为准，云端版挂成兄弟 */
    var hard = false;
    for(var i=0;i<conflicts.length;i++){ if(conflicts[i] && conflicts[i].id === id && conflicts[i].field){ hard = true; break; } }
    if(hard && s){
      var sib = _cfClone(s);
      sib.topic = String(sib.topic || '') + '（云端版）';
      out.children.push(sib);
    }
    return out;
  }

  var root = mergeNode(baseRoot, localRoot, serverRoot, _nidOf(serverRoot) || _nidOf(localRoot));
  return { root: root, conflicts: conflicts };
}

/* 冲突时自动合并；没有基线或合并失败就返回 null，交回原来的"逐篇二选一" */
async function tryAutoMerge(nid, serverData){
  try{
    if(!serverData || !serverData.nodeData) return null;
    var base = await baseGetAsync(nid);
    if(!base) return null;
    var rec = await new Promise(function(res){ noteStoreGet(nid, function(o){ res(o || null); }); });
    var local = rec && rec.nodeData ? rec.nodeData : null;
    if(!local) return null;
    stripHtml(local);
    stripHtml(serverData.nodeData);
    var m = merge3(base, local, serverData.nodeData);
    if(!m || !m.root) return null;
    var putObj = {};
    for(var rk in rec){ if(rec.hasOwnProperty(rk)) putObj[rk] = rec[rk]; }
    putObj.nodeData = m.root;
    await new Promise(function(res){ noteStorePut(nid, putObj, function(){ res(); }); });
    return { root: m.root, conflicts: m.conflicts || [] };
  }catch(e){ return null; }
}

/* 本地笔记 ID + 修改时间 */
function localNoteList(){
  var arr = [];
  try{
    arr = JSON.parse(localStorage.getItem(LS_LIST) || '[]');
  }catch(e){}
  return arr;
}

async function syncPushAll(silent, selective){
  if(!AUTH){ var _au = await authMe(); if(!_au){ if(!silent) updateSyncStatus('error','请先用 ⋯ → 登录账号，再同步'); return {ok:false, count:0, needLogin:true}; } }
  if(!scopeMatchesAuth()){ if(!silent) updateSyncStatus('error','本地库不属于当前账号，刷新页面后再同步'); return {ok:false, count:0, needScope:true}; }
  if(_syncRunning){ return {ok:false, count:0, fail:0, busy:true}; }
  _syncRunning = true;
  _syncCancel = false;
  var localNotes = localNoteList();
  if(!localNotes.length){
    if(!silent) updateSyncStatus('error','本机还没有任何笔记数据');
    _syncRunning = false;
    return {ok:false, count:0};
  }
  /* 选择性推送：只推上次同步后修改过的笔记 */
  /* 先补传图片：不管这次有没有笔记改动 */
  var uImg = { total:0, ok:0, fail:0, skipped:0 };
  try{ uImg = await syncUploadMissingImages(); }catch(e){ uImg = { total:0, ok:0, fail:0 }; }
  var pushIds = localNotes.map(function(x){ return x.id; });
  if(selective){
    var last = localStorage.getItem(lsLastSync()) || '';
    if(last){
      var lastMs = new Date(last).getTime();
      var newer = localNotes.filter(function(x){ return (x.updated||x.created||0) > lastMs; }).map(function(x){ return x.id; });
      pushIds = newer;
    }
  }
  var p = await buildSyncPayload(pushIds);
  if(!p.count){
    if(!silent) updateSyncStatus('info', selective && localStorage.getItem(lsLastSync()) ? '自上次同步后没有新修改的笔记' : '本机还没有任何笔记数据');
    _syncRunning = false;
    return {ok:true, count:0, imgOk:(uImg.ok||0), imgFail:(uImg.fail||0)};
  }
  var ids = Object.keys(p.payload);
  var conflictList = [];
  var revMap = readRevs();
  var nImg = Object.keys(p.imgs||{}).length;
  if(!silent){
    syncProgressShow();
    syncProgressSet(0, ids.length + nImg, '（准备同步 '+ids.length+' 篇、'+nImg+' 张图）');
    updateSyncStatus('info','正在同步 '+ids.length+' 篇笔记（含 '+nImg+' 张图片）…');
  } else if(window._syncToast){
    _syncToast('后台同步 '+ids.length+' 篇、'+nImg+' 张图…');
  }

  /* ===== 第一步：先上传所有图片（逐张独立请求） ===== */
  var imgIds = Object.keys(p.imgs||{});
  var imgOk = 0, imgFail = 0, imgDone = 0;
  if(imgIds.length){
    var sv = await syncGetServerState();
    var exist = sv.imgs;
    for(var k=0;k<imgIds.length;k++){
      if(_syncCancel) break;
      var iid = imgIds[k];
      if(exist[iid]){ imgOk++; imgDone++; continue; } /* 云端已有，跳过 */
      var b64 = p.imgs[iid];
      var okFlag = false;
      for(var att=0; att<3; att++){
        if(att>0){ await new Promise(function(r){ setTimeout(r, 800*att); }); }
        try{
          var ir = await apiFetch(SYNC_URL.replace('/notes/sync','/notes/img/')+encodeURIComponent(iid),{
            method:'POST', headers:{'Content-Type':'application/json'},
            body: JSON.stringify({ base64:b64 })
          });
          if(ir.ok){ okFlag = true; break; }
        }catch(e){}
      }
      if(okFlag){ imgOk++; } else { imgFail++; }
      imgDone++;
      var il = '图片 '+imgDone+'/'+imgIds.length+'（成功 '+imgOk+'，失败 '+imgFail+'）';
      if(!silent) syncProgressSet(imgDone, ids.length + imgIds.length, il);
      else if(window._syncToast && imgDone % 5 === 0) _syncToast('上传图片 '+imgDone+'/'+imgIds.length+'…');
    }
  }

  /* ===== 第二步：逐篇上传笔记（纯文字结构，小请求） ===== */
  var ok = 0, fail = 0, done = 0, failList = [];
  var autoMerged = 0, autoMergeCf = 0, autoMergeIds = [];
  for(var i=0;i<ids.length;i++){
    if(_syncCancel) break;
    var nid = ids[i];
    var d = p.payload[nid];
    /* 带上上次拉到的 rev：服务端对不上就 409，避免覆盖别的设备的改动 */
    var body = JSON.stringify({ id:nid, data:d, imgs:{}, baseRev: (revMap[nid] === undefined ? undefined : revMap[nid]) });
    var success = false;
    for(var attempt=0; attempt<3; attempt++){
      if(attempt>0){ await new Promise(function(r){ setTimeout(r, 1000*attempt); }); }
      try{
        var resp = await apiFetch(SYNC_URL,{ method:'POST', headers:{'Content-Type':'application/json'}, body:body });
        if(resp.status === 409){
          /* 云端这篇已被别的设备改过。先按 base/local/server 三路合并节点，
             合得上就带云端 rev 立刻重推；合不上才回落到逐篇二选一。 */
          var cj = null, sData = null, sRev = 0;
          try{ cj = await resp.json(); sData = (cj && cj.data) || null; sRev = (cj && cj.rev); }catch(e){}
          var mg = await tryAutoMerge(nid, sData);
          if(mg){
            d.nodeData = mg.root;
            if(typeof d.updated === 'number') d.updated = Date.now();
            body = JSON.stringify({ id:nid, data:d, imgs:{}, baseRev: sRev });
            autoMerged++;
            autoMergeCf += mg.conflicts.length;
            autoMergeIds.push(nid);
            continue;   /* 用合并后的正文再推一次 */
          }
          _syncConflicts.push({ id:nid, name:noteNameById(nid), serverData:sData, serverRev:sRev });
          conflictList.push(nid);
          break;
        }
        if(resp.ok){
          success = true;
          try{ var rj = await resp.json(); if(rj && rj.rev !== undefined) writeRev(nid, rj.rev); }catch(e){}
          basePut(nid, d.nodeData);
          break;
        }
        throw new Error('HTTP '+resp.status);
      }catch(e){
        if(attempt === 2){ console.warn('同步失败 '+nid+'（3次）', e.message); }
      }
    }
    if(success){ ok++; }
    else{ fail++; failList.push(nid); }
    done++;
    var label = '笔记 '+done+'/'+ids.length+'（成功 '+ok+'，失败 '+fail+'）' + (failList.length?(' 失败: '+failList.length+' 篇'):'');
    if(!silent) syncProgressSet(imgDone + done, ids.length + imgIds.length, label);
    else if(window._syncToast && done % 3 === 0) _syncToast('同步笔记 '+done+'/'+ids.length+'…');
  }

  /* ===== 第二步半：笔迹（一个节点一条，量比整篇小得多） ===== */
  var inkOk = 0, inkFail = 0;
  if(!_syncCancel && ids.length && AUTH){
    for(var vi=0; vi<ids.length; vi++){
      if(_syncCancel) break;
      if(!silent) syncProgressSet(imgDone + done, ids.length + imgIds.length, '（笔迹 '+(vi+1)+'/'+ids.length+'）');
      try{
        var vr = await inkPushNote(ids[vi]);
        inkOk += vr.ok; inkFail += vr.fail;
      }catch(e){ inkFail++; }
    }
  }

  /* ===== 第三步：清理云端孤儿笔记（本地已删除的） ======
     两道闸门，避免把别的设备的笔记清掉：
     ① 只有手动推送才清理，后台静默同步永不清理；
     ② 必须带着「上次拉取时看到的云端篇数」，服务端对不上就 409 拒绝。 */
  var removed = -1;
  var cloudCnt = null;
  try{
    var _cc = localStorage.getItem(lsCloudCount());
    cloudCnt = (_cc === null || _cc === '') ? null : Number(_cc);
  }catch(e){ cloudCnt = null; }
  if(!silent && !fail && !imgFail && cloudCnt !== null && !isNaN(cloudCnt)){
    try{
      var keepIds = localNotes.map(function(x){ return x.id; });
      var dr = await apiFetch(SYNC_URL+'/delete',{
        method:'POST', headers:{'Content-Type':'application/json'},
        body: JSON.stringify({ keep: keepIds, expect: cloudCnt })
      });
      if(dr.ok){
        var dj = await dr.json();
        removed = dj.removed || 0;
        try{ localStorage.setItem(lsCloudCount(), String(keepIds.length)); }catch(e){}
      }else if(dr.status === 409){
        if(!silent) updateSyncStatus('info','云端篇数已变化（可能有别的设备在改），本次跳过清理；先拉取一次再推送');
      }
    }catch(e){ console.warn('[同步] 清理云端失败', e); }
  }

  _syncRunning = false;
  var totalFail = fail + imgFail;
  if(!silent){
    syncProgressHide();
    if(totalFail === 0){
      var msg = '推送成功！'+ok+' 篇笔记、'+imgOk+' 张图片已同步';
      if(autoMerged) msg += '；其中 '+autoMerged+' 篇自动合并了别的设备的改动'
        + (autoMergeCf ? ('（'+autoMergeCf+' 处节点两边都改过，云端版已挂成「（云端版）」节点）') : '');
      if(inkOk) msg += '、'+inkOk+' 份笔迹';
      if(inkFail) msg += '（笔迹失败 '+inkFail+' 份，可重推）';
      if(removed > 0) msg += '；云端已删除 '+removed+' 篇本地已不存在的笔记';
      updateSyncStatus('success', msg);
    }else updateSyncStatus('error','推送完成：'+ok+' 篇笔记、'+imgOk+' 张图成功；'+fail+' 篇、'+imgFail+' 张图失败'+(failList.length?'。可重新推送重试':''));
  } else if(window._syncToast){
    if(totalFail === 0) _syncToast('同步完成：'+ok+' 篇'+(removed>0?('，云端删 '+removed+' 篇'):''));
    else _syncToast('同步完成：'+ok+' 篇成功，'+totalFail+' 项失败（可重新推送）');
  }
  if(conflictList.length){
    var cmsg = conflictList.length + ' 篇云端已被其它设备改过，已保留云端版本；请先「拉取」再改';
    if(!silent) updateSyncStatus('info', cmsg);
    else if(window._syncToast) _syncToast(cmsg);
  }
  /* 当前打开的这篇被自动合并了 → 重载画布，直接看到合并结果 */
  if(!silent && autoMergeIds.length && curNote && autoMergeIds.indexOf(curNote.id) >= 0){
    var keepM = (notes.filter(function(x){ return x.id === curNote.id; })[0]) || curNote;
    try{ loadNote(keepM); }catch(e){}
  }
  /* 用 ISO 存时间：new Date(locale 字符串) 在部分浏览器解析失败会让「只推改过的」永远推 0 篇 */
  var now = new Date().toISOString();
  localStorage.setItem(lsLastSync(), now);
  var lt=$('sync-last-time'); if(lt) lt.textContent = '上次同步: ' + new Date(now).toLocaleString('zh-CN');
  return {ok: totalFail===0 && !conflictList.length, count: ok, fail: totalFail, failList: failList, removed: removed, conflicts: conflictList};
}

/* ===== 拉取：流式取正文，不把几十 MB 图片一起下回来 =====
   服务器 GET 返回 {"payload":{正文…},"imgs":{图片 base64…}}，正文在前、图片在后。
   读到 "imgs" 就掐断连接：正文约几百 KB，图片按需走 /notes/img/<id>。 */
async function fetchCloudPayload(){
  var resp = await apiFetch(SYNC_URL, { method:'GET', cache:'no-store' });
  if(resp.status === 401){ AUTH = null; authPaint(); openAuthDialog(); throw new Error('登录已过期，请重新登录后再拉取'); }
  if(!resp.ok) throw new Error('拉取失败: '+resp.status);
  if(!resp.body || !resp.body.getReader || typeof TextDecoder === 'undefined'){
    return await resp.json();
  }
  var reader = resp.body.getReader(), dec = new TextDecoder('utf-8'), buf = '', parsed = null;
  try{
    while(true){
      var r = await reader.read();
      if(r.done) break;
      buf += dec.decode(r.value, {stream:true});
      var cut = buf.indexOf(',"imgs":');
      if(cut > 0){
        try{ parsed = JSON.parse(buf.slice(0, cut) + '}'); }catch(e){ parsed = null; }
        if(parsed) break;      /* 正文里恰好出现 ,"imgs": 时解析会失败，继续往下读 */
      }
      if(buf.length > 40*1024*1024) break;   /* 兜底，别把整包读进内存 */
    }
  }catch(e){ /* 连接被中断就按已读内容处理 */ }
  try{ reader.cancel(); }catch(e){}
  if(parsed) return parsed;
  try{ return JSON.parse(buf); }catch(e){ throw new Error('云端数据解析失败，请重试'); }
}

/* 增量拉取：只写云端新增/改过的笔记；本地独有的保留，不删不覆盖 */
async function syncPull(){
  if(!(await ensureAuth())){ updateSyncStatus('error','请先登录账号再拉取'); return; }
  if(!scopeMatchesAuth()){ updateSyncStatus('error','本地库不属于当前账号，刷新页面后再拉取'); return; }
  if(_syncRunning){ updateSyncStatus('error','正在同步中，请稍候'); return; }
  _syncRunning = true;
  updateSyncStatus('info','正在读取云端正文（跳过图片）…');
  syncProgressShow(); syncProgressSet(0, 1, '（读取云端正文）');
  var cloud;
  try{ cloud = await fetchCloudPayload(); }
  catch(e){ _syncRunning = false; syncProgressHide(); updateSyncStatus('error', e.message); return; }
  var payload = (cloud && cloud.payload) || {};
  var cloudRevs = (cloud && cloud.revs) || {};
  var ids = Object.keys(payload);
  if(!ids.length){
    _syncRunning = false; syncProgressHide();
    updateSyncStatus('error','服务器没有笔记数据，请先从有数据的设备推送');
    return;
  }

  var localMap = {};
  await new Promise(function(res){ noteStoreGetAll(function(m){ localMap = m || {}; res(); }); });

  var oldList = loadNotes(), oldById = {};
  for(var oi=0; oi<oldList.length; oi++) oldById[oldList[oi].id] = oldList[oi];
  var nowMs = Date.now();
  var stat = { add:0, upd:0, same:0, conflict:0, bad:0 };
  var writes = [], listEntries = [], handled = {};

  for(var pi=0; pi<ids.length; pi++){
    var cid = ids[pi], cn = payload[cid] || {}, croot = cn.nodeData;
    if(!croot){ stat.bad++; continue; }
    stripHtml(croot);
    basePut(cid, croot);   /* 云端这份就是"双方的共同基线" */
    var localData = localMap[cid] && localMap[cid].nodeData;
    if(localData) stripHtml(localData);   /* 与云端同样去掉内联 HTML 再比，避免每次都被判成「改过」 */
    var prev = oldById[cid] || null;
    var cloudU = Number(cn.updated) || 0, locU = Number(prev && prev.updated) || 0;
    var action;
    if(!localData) action = 'add';
    else if(JSON.stringify(localData) === JSON.stringify(croot)) action = 'same';
    else if(cloudU && locU && cloudU < locU) action = 'conflict';   /* 本机改得更晚，别被旧云端盖掉 */
    else action = 'upd';
    if(action === 'add') stat.add++;
    else if(action === 'upd') stat.upd++;
    else if(action === 'same') stat.same++;
    else stat.conflict++;
    if(action === 'add' || action === 'upd'){
      applyInlineHtml(cn);
      writes.push({ id:cid, data:{ nodeData: cn.nodeData }, action:action });
    }
    /* 云端的名字/文件夹优先：推送时本地是最新的，云端即最后一次推送的快照；
       老数据没有这两个字段时回落到本机索引、再回落到根节点文字 */
    var plain = String(plainTopic(croot.topic) || '').trim();
    listEntries.push({
      id: cid,
      name: cn.name || (prev && prev.name) || plain || ('云端笔记 ' + (pi+1)),
      folder: cn.folder || (prev && prev.folder) || '未分类',
      created: (prev && prev.created) || nowMs,
      updated: Math.max(locU, cloudU, action === 'same' ? 0 : nowMs)
    });
    handled[cid] = 1;
  }

  var total = writes.length || 1, wDone = 0;
  for(var wi=0; wi<writes.length; wi++){
    await new Promise(function(res){
      noteStorePut(writes[wi].id, writes[wi].data, function(){ wDone++; syncProgressSet(wDone, total, '（载入 '+wDone+'/'+total+'）'); res(); });
    });
  }

  /* 正文落盘后再把笔迹补下来（一篇一批请求，量小） */
  var inkGot = 0;
  if(AUTH){
    for(var qx=0; qx<ids.length; qx++){
      try{
        var qr = await inkPullNote(ids[qx], true);
        if(qr && qr.got) inkGot += qr.got;
      }catch(e){}
    }
  }

  /* 本地独有的笔记继续留在列表里（不再像全量覆盖那样把它们移出） */
  var keepLocal = 0;
  for(var li=0; li<oldList.length; li++){
    if(!handled[oldList[li].id]){ listEntries.push(oldList[li]); keepLocal++; }
  }

  /* 记住云端 rev 与总篇数：推送时带 baseRev、清理时当闸门 */
  try{
    saveRevsMap(cloudRevs);
    localStorage.setItem(lsCloudCount(), String(ids.length));
  }catch(e){}
  saveNotes(listEntries);
  notes = listEntries;
  renderList();
  syncProgressHide();
  var msg = '增量拉取完成：新增 '+stat.add+' 篇、更新 '+stat.upd+' 篇、'+stat.same+' 篇无变化';
  if(inkGot) msg += '；补下 '+inkGot+' 份笔迹';
  if(keepLocal) msg += '；本地独有 '+keepLocal+' 篇保留';
  if(stat.conflict) msg += '；'+stat.conflict+' 篇本机更新更晚，未覆盖（可推送上去）';
  updateSyncStatus(stat.conflict ? 'info' : 'success', msg);
  var keep = curNote ? listEntries.filter(function(x){ return x.id === curNote.id; })[0] : null;
  /* 同步完不要动视野：当前这篇没变就完全不重载（否则会把聚焦/抽屉/滚动位置全打回中心） */
  var curChanged = false;
  for(var wq=0; wq<writes.length; wq++){ if(curNote && writes[wq].id === curNote.id){ curChanged = true; break; } }
  if(keep && !curChanged){
    /* 当前笔记没变：只更新列表，不重载画布 */
  }else if(keep){
    var vsPull = _mmViewState();
    loadNote(keep, function(){ _mmSetViewState(vsPull); });
  }else{
    loadNote(listEntries[0]);
  }
  var nowIso = new Date().toISOString();
  localStorage.setItem(lsLastSync(), nowIso);
  var lt = $('sync-last-time'); if(lt) lt.textContent = '上次同步: ' + new Date(nowIso).toLocaleString('zh-CN');
  _syncRunning = false;
}

/* 全量覆盖：把本机清成云端的样子（老行为，谨慎使用） */
async function syncPullFull(){
  if(!(await ensureAuth())){ updateSyncStatus('error','请先登录账号再拉取'); return; }
  if(!scopeMatchesAuth()){ updateSyncStatus('error','本地库不属于当前账号，刷新页面后再拉取'); return; }
  if(_syncRunning){ updateSyncStatus('error','正在同步中，请稍候'); return; }
  updateSyncStatus('info','正在全量拉取（含所有图片，较慢）…');
  try{
    var response = await apiFetch(SYNC_URL,{
      method:'GET'
    });
    if(!response.ok) throw new Error('拉取失败: '+response.status);
    var result = await response.json();
    if(!result.payload) throw new Error('数据格式不正确');
    var pullIds = Object.keys(result.payload);
    if(pullIds.length === 0){
      updateSyncStatus('error','服务器没有笔记数据，请先从有数据的设备推送');
      return;
    }
    try{
      saveRevsMap(result.revs || {});
      localStorage.setItem(lsCloudCount(), String(pullIds.length));
    }catch(e){}
    if(!confirm('用服务器数据覆盖本地？共 '+pullIds.length+' 篇笔记，本地不在云端的笔记会被移出列表（数据仍留在本机库里，可用同步推送找回）。此操作不可撤销。')){
      updateSyncStatus('info','已取消');
      return;
    }
    syncProgressShow();
    syncProgressSet(0, pullIds.length, '（恢复图片中…）');
    /* 先把图片恢复到图片库（mm-imgs），再覆盖笔记 */
    var imgMap = result.imgs || {};
    var imgIds = Object.keys(imgMap);
    var nImg = 0;
    if(imgIds.length){
      var imgDone = 0;
      await Promise.all(imgIds.map(function(iid){
        return new Promise(function(res){
          var blob = base64ToBlob(imgMap[iid]);
          if(!blob){ imgDone++; syncProgressSet(imgDone, imgIds.length, '（恢复图片 '+imgDone+'/'+imgIds.length+'）'); res(); return; }
          imgStorePut(iid, blob, function(){ nImg++; imgDone++; syncProgressSet(imgDone, imgIds.length, '（恢复图片 '+imgDone+'/'+imgIds.length+'）'); res(); });
        });
      }));
    }
    var n=0, nDone=0;
    await Promise.all(pullIds.map(function(f){
      return new Promise(function(res){
        var d = result.payload[f];
        if(d && d.nodeData){ applyInlineHtml(d); basePut(f, d.nodeData); }
        noteStorePut(f, d, function(){ n++; nDone++; syncProgressSet(nDone, pullIds.length, '（载入 '+nDone+'/'+pullIds.length+'）'); res(); });
      });
    }));
    /* 必须重建 localStorage 的笔记索引，否则数据进了 IndexedDB 但侧栏一篇都不显示；
       云端带 name/folder 时直接用云端（文件夹能跨设备还原），老数据回落到本机索引 */
    var oldList = loadNotes(), oldById = {};
    for(var oi=0; oi<oldList.length; oi++) oldById[oldList[oi].id] = oldList[oi];
    var nowMs = Date.now(), newList = [];
    for(var pi=0; pi<pullIds.length; pi++){
      var pid = pullIds[pi], prev = oldById[pid] || null, d2 = result.payload[pid] || {};
      var root = d2.nodeData || {};
      var name = d2.name || (prev && prev.name) || String(plainTopic(root.topic) || '').trim() || ('云端笔记 ' + (pi+1));
      newList.push({
        id: pid,
        name: name,
        folder: d2.folder || (prev && prev.folder) || '未分类',
        created: (prev && prev.created) || nowMs,
        updated: nowMs
      });
    }
    saveNotes(newList);
    notes = newList;
    var dImg = { ok:0, fail:0, total:0, cached:0 };
    try{ dImg = await syncDownloadMissingImages(); }catch(e){}
    syncProgressHide();
    updateSyncStatus('success','拉取成功！已载入 '+n+' 篇笔记'
      + (dImg.ok ? ('，补下 '+dImg.ok+' 张图片') : '')
      + (dImg.fail ? ('，'+dImg.fail+' 张没取到（可再点一次续传）') : ''));
    renderList();
    /* 覆盖后当前笔记可能已不在列表里：优先保留同 id，否则打开第一篇 */
    var keep = curNote ? newList.filter(function(x){ return x.id === curNote.id; })[0] : null;
    if(keep){ var vsFull = _mmViewState(); loadNote(keep, function(){ _mmSetViewState(vsFull); }); }
    else loadNote(newList[0]);
    var nowIso = new Date().toISOString();
    localStorage.setItem(lsLastSync(), nowIso);
    $('sync-last-time').textContent = '上次同步: ' + new Date(nowIso).toLocaleString('zh-CN');
  }catch(e){
    console.error(e);
    updateSyncStatus('error','拉取失败: '+e.message);
  }
}

/* 页面级轻提示：弹窗关闭后推送进度仍可见 */
function _syncToast(msg){
  var t = document.getElementById('syncToast');
  if(!t){
    t = document.createElement('div');
    t.id = 'syncToast';
    t.style.cssText = 'position:fixed;top:14px;right:14px;z-index:200;background:var(--card);color:var(--text);border:1px solid var(--bd);padding:8px 14px;border-radius:8px;font-size:13px;box-shadow:0 4px 16px #0003;opacity:0;transition:opacity .3s;max-width:70vw;pointer-events:none';
    document.body.appendChild(t);
  }
  t.textContent = msg;
  t.style.opacity = '1';
  clearTimeout(t._t);
  t._t = setTimeout(function(){ t.style.opacity = '0'; }, 4000);
}

/* ===== 同步：状态机 + 立即同步 + 自动同步 + 冲突处理（v3） =====
   面板只是一个视图，同步本身在后台跑：编辑保存后自动上传，切回页面时与云端对齐。 */
var SYNC_STATE = 'idle';        /* idle | syncing | ok | err */
var _syncConflicts = [];        /* [{id,name,serverData,serverRev}] 推上去被 409 挡下的那几篇 */
var _autoSyncTimer = 0;
var _syncTickTimer = 0;

function autoSyncOn(){ try{ return localStorage.getItem('mm_silent_sync') !== '0'; }catch(e){ return true; } }
function syncClass(st){ return st === 'ok' ? 'on-ok' : st === 'syncing' ? 'on-sync' : st === 'err' ? 'on-err' : ''; }
function syncRel(iso){
  if(!iso) return '还没同步过';
  var t = new Date(iso).getTime();
  if(isNaN(t)) return '未知时间';
  var d = Math.max(0, Date.now() - t);
  if(d < 45000) return '刚刚';
  if(d < 3600000) return Math.floor(d / 60000) + ' 分钟前';
  if(d < 86400000) return Math.floor(d / 3600000) + ' 小时前';
  return Math.floor(d / 86400000) + ' 天前';
}
function syncRecently(){
  var iso = ''; try{ iso = localStorage.getItem(lsLastSync()) || ''; }catch(e){}
  var t = new Date(iso).getTime();
  return !isNaN(t) && (Date.now() - t) < 20000;   /* 20 秒内同步过就别再来一次 */
}
function syncPaintHead(msg){
  var d1 = $('syncDot'); if(d1) d1.className = 'sync-dot ' + syncClass(SYNC_STATE);
  var d2 = $('sync-state-dot'); if(d2) d2.className = 'sync-state-dot ' + syncClass(SYNC_STATE);
  var t1 = $('sync-state-text');
  if(t1) t1.textContent = ({ idle:'未同步', syncing:'正在同步…', ok:'已同步', err:'同步失败' })[SYNC_STATE] || '未同步';
  var t2 = $('sync-state-sub');
  if(t2){
    var iso = ''; try{ iso = localStorage.getItem(lsLastSync()) || ''; }catch(e){}
    var cc = null;
    try{ var v = localStorage.getItem(lsCloudCount()); cc = (v === null || v === '') ? null : Number(v); }catch(e){}
    var parts = [];
    if(msg) parts.push(msg);
    parts.push('上次同步 ' + syncRel(iso));
    if(cc !== null && !isNaN(cc)) parts.push('云端 ' + cc + ' 篇');
    t2.textContent = parts.join(' · ');
  }
  var lt = $('sync-last-time');
  if(lt){
    var iso2 = ''; try{ iso2 = localStorage.getItem(lsLastSync()) || ''; }catch(e){}
    lt.textContent = iso2 ? ('上次成功同步：' + new Date(iso2).toLocaleString('zh-CN')) : '还没有成功同步过';
  }
  try{ syncConflictPaint(); }catch(e){}
}
function setSyncState(st, msg){ SYNC_STATE = st; syncPaintHead(msg); }
function syncEsc(t){ return String(t == null ? '' : t).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;'); }
function syncConflictPaint(){
  var box = $('sync-conflict-box'), list = $('sync-conflict-list'), cnt = $('sync-conflict-count');
  if(!box || !list) return;
  if(!_syncConflicts.length){ box.style.display = 'none'; list.innerHTML = ''; if(cnt) cnt.textContent = '0'; return; }
  box.style.display = 'block';
  if(cnt) cnt.textContent = String(_syncConflicts.length);
  var h = '';
  for(var i=0;i<_syncConflicts.length;i++){
    var c = _syncConflicts[i];
    h += '<div class="sync-cf"><span class="sync-cf-name" title="' + syncEsc(c.name || c.id) + '">' + syncEsc(c.name || c.id) + '</span>'
      +  '<span><button data-cf="' + i + '" data-choice="local">用本机</button> '
      +  '<button class="pri" data-cf="' + i + '" data-choice="cloud">用云端</button></span></div>';
  }
  list.innerHTML = h;
}
function noteNameById(id){
  var arr = localNoteList();
  for(var i=0;i<arr.length;i++) if(arr[i].id === id) return arr[i].name || '';
  return '';
}
async function syncNow(opt){
  opt = opt || {};
  if(_syncRunning) return { busy:true };
  if(!AUTH){ if(!opt.silent) openAuthDialog(); setSyncState('err','还没登录，先登录账号'); return { needLogin:true }; }
  if(!scopeMatchesAuth()){ setSyncState('err','本地库不属于当前账号，刷新页面后再同步'); return { needScope:true }; }
  if(!opt.keepConflicts){ _syncConflicts = []; syncConflictPaint(); }
  setSyncState('syncing', opt.pull ? '正在与云端对齐…' : '正在上传本机改动…');
  try{
    if(opt.pull) await syncPull();
    var r = await syncPushAll(true, true);
    if(r && r.busy) return r;
    if(r && r.needLogin){ setSyncState('err','登录已过期，请重新登录'); return r; }
    if(!opt.silent){
      try{ var _pd = await syncDownloadMissingImages(); if(_pd && _pd.fail) setStatus('还有 ' + _pd.fail + ' 张图没取到，可点「只补拉图片」续传', true); }catch(e){}
    }
    var failN = (r && r.fail) || 0;
    var cfN = _syncConflicts.length;
    if(cfN) setSyncState('err', cfN + ' 篇有冲突，需要选保留哪一份');
    else if(failN) setSyncState('err', failN + ' 项没同步成功');
    else {
      setSyncState('ok', opt.pull ? '本机与云端已一致' : '本机改动已上传');
      var up = (r && r.count) || 0;
      var upImg = (r && r.imgOk) || 0;
      if(!opt.silent){
        updateSyncStatus('success', (opt.pull ? '同步完成' : '已上传')
          + (up ? '：本次上传 ' + up + ' 篇' : '：没有待上传的改动')
          + (upImg ? '，补传 ' + upImg + ' 张图片' : ''));
      }
    }
    return r;
  }catch(e){
    setSyncState('err', (e && e.message) || '同步失败');
    return { ok:false, error:e };
  }
}
if(/[?&]debug=1/.test(location.search)){
  window.__mmDbg = { now: syncNow, auto: scheduleAutoSync, conflicts: function(){ return _syncConflicts; }, running: function(){ return _syncRunning; } };
}
function scheduleAutoSync(delay, pull){
  if(!AUTH || !scopeMatchesAuth() || !autoSyncOn() || _syncRunning) return;
  clearTimeout(_autoSyncTimer);
  _autoSyncTimer = setTimeout(function(){ syncNow({ silent:true, pull:!!pull }); }, delay || 1500);
}
async function syncResolveConflict(c, choice){
  if(!c) return;
  try{
    if(choice === 'cloud'){
      if(!c.serverData || !c.serverData.nodeData){ setStatus('没拿到云端版本，先点一下「立即同步」再处理', true); return; }
      var cd = { nodeData: c.serverData.nodeData };
      await new Promise(function(res){ noteStorePut(c.id, cd, res); });
      writeRev(c.id, c.serverRev);
      if(curNote && curNote.id === c.id){ try{ applyInlineHtml(c.serverData); loadNote(curNote); }catch(e){} }
      setStatus('已改用云端版本：' + (c.name || c.id), true);
    }else{
      var bp = await buildSyncPayload([c.id]);
      if(!bp || !bp.payload[c.id]){ setStatus('本机找不到这篇，无法上传', true); return; }
      var resp2 = await apiFetch(SYNC_URL, { method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({ id:c.id, data:bp.payload[c.id], imgs:{} }) });
      if(!resp2.ok){ setStatus('上传失败：HTTP ' + resp2.status, true); return; }
      try{ var rj2 = await resp2.json(); if(rj2 && rj2.rev !== undefined) writeRev(c.id, rj2.rev); }catch(e){}
      setStatus('已用本机版本覆盖云端：' + (c.name || c.id), true);
    }
    _syncConflicts = _syncConflicts.filter(function(x){ return x.id !== c.id; });
    syncConflictPaint();
    if(!_syncConflicts.length) setSyncState('ok','冲突都处理完了');
    else syncPaintHead();
  }catch(e){ setStatus('处理冲突失败：' + ((e && e.message) || e), true); }
}
async function syncCleanCloud(){
  if(!AUTH || !scopeMatchesAuth()){ setStatus('先登录再用', true); return; }
  var cc = null;
  try{ var v = localStorage.getItem(lsCloudCount()); cc = (v === null || v === '') ? null : Number(v); }catch(e){}
  if(cc === null){ setStatus('还没对齐过云端，先「立即同步」一次', true); return; }
  if(!confirm('把本地已删除的笔记从云端一起删掉？其它设备上也会消失。')) return;
  try{
    var keep = localNoteList().map(function(x){ return x.id; });
    var dr = await apiFetch(SYNC_URL + '/delete', { method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({ keep:keep, expect:cc }) });
    if(dr.ok){
      var dj = await dr.json();
      try{ localStorage.setItem(lsCloudCount(), String(keep.length)); }catch(e){}
      setStatus('云端已清理 ' + ((dj && dj.removed) || 0) + ' 篇', true);
    }else if(dr.status === 409) setStatus('云端篇数变过（别的设备在改），先「立即同步」再来', true);
    else setStatus('清理失败：HTTP ' + dr.status, true);
  }catch(e){ setStatus('清理失败：' + ((e && e.message) || e), true); }
}

/* 后台自动同步：打开页面、编辑保存后、切回页面时各触发一次（受「自动同步」开关控制） */
var _silentSyncDone = false;
function silentSync(){
  if(_silentSyncDone) return;
  _silentSyncDone = true;
  if(!AUTH || !scopeMatchesAuth()) return;          /* 没登录 / 库不属于当前账号：绝不自动动数据 */
  var pf = ''; try{ pf = localStorage.getItem('mm_need_pull_first' + scopeSuffix()) || ''; }catch(e){}
  if(pf){
    try{ localStorage.removeItem('mm_need_pull_first' + scopeSuffix()); }catch(e){}
    setTimeout(function(){ syncNow({ silent:true, pull:true }); }, 1200);
    return;
  }
  if(!autoSyncOn()){ return; }
  if(!localStorage.getItem('mm_notes_list')) return;
  setTimeout(function(){ syncNow({ silent:true, pull:true }); }, 2500);
}

function openSyncModal(){
  updateSyncStatus('','');
  var st = $('sync-silent-toggle'); if(st) st.checked = autoSyncOn();
  syncPaintHead();
  $('modalSync').classList.add('show');
  clearInterval(_syncTickTimer);
  _syncTickTimer = setInterval(function(){ var m = $('modalSync'); if(m && m.classList.contains('show')) syncPaintHead(); }, 20000);
}
function closeSyncModal(){
  $('modalSync').classList.remove('show');
  clearInterval(_syncTickTimer);
}

function saveSyncConfig(){}

/* ===== 初始化 ===== */
function initPage(){
  /* 使用说明：静态面板，不依赖是否打开笔记，进页面即可查看 */
  (function(){
    var hModal = $('modalHelp');
    if(!hModal) return;
    var fi = $('helpFind'), cnt = $('helpCount'), empty = $('helpEmpty');
    function openHelp(){
      var mm = document.getElementById('moreMenu'); if(mm) mm.classList.add('hidden');
      var body = $('helpBody'); if(body) body.scrollTop = 0;
      hModal.classList.add('show');
      if(fi){
        fi.value = '';
        fi.dispatchEvent(new Event('input'));
        setTimeout(function(){ try{ fi.focus(); }catch(e){} }, 60);
      }
    }
    var hb = $('btnHelp'); if(hb) hb.onclick = function(e){ e.stopPropagation(); openHelp(); };
    var hbc = $('btnHelpClose'); if(hbc) hbc.onclick = function(){ hModal.classList.remove('show'); };
    hModal.onclick = function(e){ if(e.target === this) hModal.classList.remove('show'); };
    if(!fi) return;
    fi.addEventListener('input', function(){
      var q = fi.value.trim().toLowerCase();
      var secs = hModal.querySelectorAll('.help-sec');
      var shownRow = 0;
      for(var i=0;i<secs.length;i++){
        var sec = secs[i], sib = sec.nextElementSibling, any = false;
        while(sib && !sib.classList.contains('help-sec')){
          if(sib.classList.contains('help-tb')){
            var trs = sib.querySelectorAll('tr'), tShow = 0;
            for(var j=0;j<trs.length;j++){
              var tr = trs[j];
              if(tr.classList.contains('hd')) continue;          /* 表头不参与过滤 */
              var show = !q || tr.textContent.toLowerCase().indexOf(q) >= 0;
              tr.style.display = show ? '' : 'none';
              if(show) tShow++;
            }
            sib.style.display = (tShow || !q) ? '' : 'none';
            if(tShow){ any = true; shownRow += tShow; }
          } else if(sib.classList.contains('help-note')){
            var nshow = !q || sib.textContent.toLowerCase().indexOf(q) >= 0;
            sib.style.display = nshow ? '' : 'none';
            if(nshow) any = true;
          }
          sib = sib.nextElementSibling;
        }
        sec.style.display = any ? '' : 'none';
      }
      if(cnt) cnt.textContent = q ? ('匹配 ' + shownRow + ' 条') : '';
      if(empty) empty.style.display = (q && !shownRow) ? 'block' : 'none';
    });
  })();

  $('btnSide').onclick = function(){
    $('sidebar').classList.toggle('hide');
  };

  $('btnNew').onclick = function(){
    $('new-name').value = '';
    $('modalNew').classList.add('show');
    setTimeout(function(){ $('new-name').focus(); }, 50);
  };
  $('btnNewConfirm').onclick = function(){
    var name = $('new-name').value.trim() || '未命名笔记';
    var folder = prompt('放到哪个文件夹？', curFolder || '未分类');
    if(folder === null) return;
    folder = folder.trim() || '未分类';
    curFolder = folder;
    var id = 'n'+Date.now().toString(36)+Math.random().toString(36).slice(2,6);
    var note = { id:id, name:name, folder:folder, created:Date.now() };
    notes = loadNotes();
    notes.unshift(note);
    saveNotes(notes);
    renderList();
    loadNote(note);
    $('modalNew').classList.remove('show');
  };
  $('btnNewCancel').onclick = function(){ $('modalNew').classList.remove('show'); };

  var editMode = false;
  $('btnImport').onclick = function(){
    editMode = false;
    $('imp-title').textContent = '从 Markdown 导入';
    $('imp-desc').innerHTML = '粘贴 AI 生成的 Markdown 大纲，自动转成思维导图。<br>第一个节点作为根，缩进自动识别。';
    $('btnImpConfirm').textContent = '导入';
    $('imp-name').value = '';
    $('imp-md').value = '';
    $('modalImport').classList.add('show');
    setTimeout(function(){ $('imp-md').focus(); }, 50);
  };

  $('btnEditSrc').onclick = function(){
    if(!curNote || !mind){ setStatus('请先选择笔记'); return; }
    editMode = true;
    $('imp-title').textContent = '编辑 Markdown 源';
    $('imp-desc').innerHTML = '直接修改本笔记的 Markdown 源，保存后覆盖当前导图。<br>修改会同时更新笔记名。';
    $('btnImpConfirm').textContent = '保存';
    $('imp-name').value = curNote.name || '';
    $('imp-md').value = nodeDataToMd(mind.getData());
    $('modalImport').classList.add('show');
    setTimeout(function(){ $('imp-md').focus(); }, 50);
  };

  $('btnBack').onclick = goBack;
  syncBackBtn();
  $('btnImpCancel').onclick = function(){ $('modalImport').classList.remove('show'); };
  $('btnImpConfirm').onclick = function(){
    var md = $('imp-md').value.trim();
    if(!md){ alert('请粘贴 Markdown 内容'); return; }
    try{
      var result = mdToNodeData(md);
      /* 保留当前概要和连线（编辑源只改节点结构） */
      if(editMode && curNote && mind){
        var cur = mind.getData();
        if(cur && cur.summaries) result.summaries = cur.summaries;
        if(cur && cur.arrows) result.arrows = cur.arrows;
      }
      var name = $('imp-name').value.trim() || result.firstH1 || ('笔记 '+(notes.length+1));
      if(editMode && curNote){
        /* 覆盖当前笔记 */
        curNote.name = name;
        notes = loadNotes();
        for(var i=0;i<notes.length;i++) if(notes[i].id===curNote.id) notes[i].name = name;
        saveNotes(notes);
        noteStorePut(curNote.id, result, function(){
          $('modalImport').classList.remove('show');
          renderList();
          loadNote(curNote);
          setStatus('已保存「'+name+'」', true);
        });
      } else {
        var folder = prompt('放到哪个文件夹？', curFolder || '未分类');
        if(folder === null){ $('modalImport').classList.remove('show'); return; }
        folder = folder.trim() || '未分类';
        curFolder = folder;
        var id = 'n'+Date.now().toString(36)+Math.random().toString(36).slice(2,6);
        var note = { id:id, name:name, folder:folder, created:Date.now() };
        notes = loadNotes();
        notes.unshift(note);
        saveNotes(notes);
        noteStorePut(id, result, function(){
          renderList();
          loadNote(note);
          $('modalImport').classList.remove('show');
          setStatus('已导入「'+name+'」', true);
        });
      }
    }catch(e){
      alert('操作失败: '+e.message);
    }
  };

  $('btnRename').onclick = function(){
    if(!curNote) return;
    var name = prompt('新名称', curNote.name);
    if(name && name !== curNote.name){
      curNote.name = name;
      notes = loadNotes();
      for(var i=0;i<notes.length;i++) if(notes[i].id===curNote.id) notes[i].name=name;
      saveNotes(notes);
      $('cur').textContent = curNote.name;
      renderList();
    }
  };
  $('btnMerge').onclick = openMergeModal;
  $('btnRaw').onclick = openRawModal;
  bindBackupUI();
  $('rw-close').onclick = function(){ $('modalRaw').classList.remove('show'); };
  $('rw-scope').onchange = refreshRawPreview;
  $('rw-dl').onclick = downloadRawText;
  $('rw-copy').onclick = copyRawText;
  $('mgCancel').onclick = function(){ $('modalMerge').classList.remove('show'); };
  $('mgOk').onclick = doMerge;
  $('btnReset').onclick = function(){
    if(!curNote) return;
    if(!confirm('放弃本机修改，重置为空？')) return;
    noteStoreDel(curNote.id);
    loadNote(curNote);
  };
  var _bsSync = $('btnSync'); if(_bsSync) _bsSync.onclick = openSyncModal;   /* 入口已收进账号面板，按钮可能不存在 */
  bindAuthUI();
  bindFs();                    /* 全屏按钮 / 退出按钮：进页面就绑好，库的工具栏一出就能用 */
  bindMsel();                  /* 多选浮动条 / Ctrl+点加选：纯 DOM 绑定，不用等笔记加载 */
  bindNodeOps();                /* 单选框操作条 + 常驻「＋」：选中节点即出条 */
  bindImgPick();                /* 相册/拍照插图：文件选择器 + 压缩入库 */
  initStatusDismiss();         /* 提示条：点一下关掉 + 自动消失 */
  /* 首屏那句「新建笔记开始」也挂上自动消失，不再一直停在左下角 */
  if($('status') && $('status').textContent) setStatus($('status').textContent, true);
  $('btnCloseSync').onclick = closeSyncModal;
  $('modalSync').addEventListener('click', function(e){ if(e.target === this) closeSyncModal(); });
  $('btnSyncState').onclick = function(){ if(!AUTH){ setStatus('先登录账号再用同步', false); openAuthDialog(); return; } openSyncModal(); };
  var _bsImg = $('btnSyncImgs'); if(_bsImg) _bsImg.onclick = function(){ syncImagesOnly(); };
  var _bpImg = $('btnPullImgs'); if(_bpImg) _bpImg.onclick = function(){ syncPullImagesOnly(); };
  $('btnSyncNow').onclick = function(){ if(_syncRunning){ setStatus('正在同步，稍等…', false); return; } syncNow({ pull:true }); };
  $('btnCleanCloud').onclick = syncCleanCloud;
  var _adv = $('sync-adv-toggle'), _advB = $('sync-adv-body');
  if(_adv && _advB) _adv.onclick = function(){
    var open = _advB.style.display === 'none';
    _advB.style.display = open ? 'block' : 'none';
    _adv.textContent = open ? '高级选项 ▴' : '高级选项 ▾';
  };
  var _st = $('sync-silent-toggle');
  if(_st){
    _st.onchange = function(){
      localStorage.setItem('mm_silent_sync', _st.checked ? '1' : '0');
      setSyncState(SYNC_STATE, _st.checked ? '自动同步已开启' : '自动同步已关闭');
      if(_st.checked) scheduleAutoSync(600, true);
    };
  }
  $('sync-conflict-list').onclick = function(e){
    var b = e.target && e.target.closest ? e.target.closest('button[data-cf]') : null;
    if(!b) return;
    var c = _syncConflicts[Number(b.getAttribute('data-cf'))];
    if(c) syncResolveConflict(c, b.getAttribute('data-choice'));
  };
  $('btnStats').onclick = openStats;
  $('btnCloseStats').onclick = function(){ $('modalStats').classList.remove('show'); };
  /* 点统计面板外部（遮罩）自动关闭，省去滚到底部找关闭按钮 */
  $('modalStats').addEventListener('click', function(e){
    if(e.target === this) this.classList.remove('show');
  });
  $('btnBacklinks').onclick = openBacklinks;
  $('btnCloseBacklinks').onclick = function(){ $('modalBacklinks').classList.remove('show'); };

  /* 节点自定义标签 */
  $('btnTag').onclick = openTagModal;
  $('btnTagClose').onclick = function(){ $('modalTag').classList.remove('show'); };
  $('modalTag').onclick = function(e){ if(e.target===this) this.classList.remove('show'); };
  $('btnTagAdd').onclick = function(){
    var inp = $('tag-new');
    var t = String(inp.value||'').trim();
    if(!t){ $('tag-msg').textContent = '请输入标签名'; return; }
    if(!tagTargetNode){ $('tag-msg').textContent = '请先选择节点'; return; }
    addCustomTag(t);
    inp.value = '';
    applyTagToTargets(t);
    renderTagChips();
  };
  $('tag-new').addEventListener('keydown', function(e){
    if(e.key === 'Enter'){ e.preventDefault(); $('btnTagAdd').click(); }
  });

  /* 全局搜索：输入实时搜，Enter 再搜一次，Esc 清空 */
  $('globalFind').addEventListener('input', function(){ renderGlobalResults(this.value); });
  $('globalFind').addEventListener('keydown', function(e){
    if(e.key === 'Enter'){ renderGlobalResults(this.value); e.preventDefault(); return; }
    if(e.key === 'Escape'){ this.value=''; renderGlobalResults(''); }
  });

  /* 侧栏排序 */
  $('sortSel').value = getSortMode();
  $('sortSel').addEventListener('change', function(){
    setSortMode(this.value);
    renderList();
    if(this.value === 'custom') setStatus('已切到自定义排序：直接拖动侧栏笔记可调整顺序', true);
  });

  /* XMind 导入 */
  $('btnImpXmind').onclick = function(){ $('xmindFile').click(); };
  $('xmindFile').addEventListener('change', function(){
    if(this.files && this.files[0]) importXmindFile(this.files[0]);
    this.value = '';
  });
  var _bdf = $('btnDownFull');
  if(_bdf) _bdf.onclick = function(){
    if(!confirm('把本机清成云端的样子？本机独有的笔记会消失，先「导出本地快照」再操作。')) return;
    syncPullFull();
  };

  document.addEventListener('click', function(e){
    var el = e.target && e.target.closest ? e.target.closest('[data-note]') : null;
    if(!el) return;
    e.preventDefault(); e.stopPropagation();
    var noteName = el.getAttribute('data-note') || '';
    var kw = el.getAttribute('data-kw') || '';
    if(kw && !noteName) gotoNodeByKeyword(kw);   /* [[#关键词]]：本篇内跳 */
    else goToNote(noteName, kw);                 /* 跨笔记跳，可带关键词 */
  }, true);

  /* 顶部搜索：收集全部匹配，Enter 循环下一个 / Shift+Enter 上一个；平滑镜头 + 高亮框 */
  var _findMatches = [], _findKw = '', _findIdx = -1;
  function collectTopicMatches(root, kw){
    var out = [], k = kw.toLowerCase();
    (function walk(n, path){
      if(!n) return;
      var p = path.concat([n]);
      if(String(plainTopic(n.topic)||'').toLowerCase().indexOf(k) >= 0) out.push({ node:n, path:p });
      (n.children||[]).forEach(function(c){ walk(c, p); });
    })(root, []);
    return out;
  }
  function clearFindMarks(){
    var els = document.querySelectorAll('#map me-tpc.mm-match, #map me-tpc.mm-match-cur');
    for(var i=0;i<els.length;i++) els[i].classList.remove('mm-match', 'mm-match-cur');
  }
  function findJump(dir){
    var kw = ($('find') ? $('find').value : '').trim();
    if(!kw || !mind || !curNote){ setStatus('请先选择笔记', true); return; }
    /* 聚焦模式下导图只渲染子树，全局搜索会搜到子树外的节点导致找不到元素：先退出聚焦 */
    try{ if(mind.isFocusMode){ exitFocus(); _findKw = ''; _findMatches = []; _findIdx = -1; } }catch(e){}
    if(_findKw !== kw){
      _findKw = kw;
      try{ _findMatches = collectTopicMatches(mind.nodeData, kw); }catch(e){ _findMatches = []; }
      _findIdx = -1;
    }
    if(!_findMatches.length){ setStatus('未找到「'+kw+'」'); return; }
    var n = _findMatches.length;
    _findIdx = ((_findIdx + dir) % n + n) % n;
    var hit = _findMatches[_findIdx];
    var ids = hit.path.map(function(x){ return x.id; });
    expandAllOnPath(ids);
    setTimeout(function(){
      var el = document.querySelector('[data-nodeid="me'+hit.node.id+'"]');
      if(!el){ setStatus('没找到节点元素', true); return; }
      /* 所有匹配框出来，当前匹配用更醒目的框 */
      clearFindMarks();
      for(var i=0;i<_findMatches.length;i++){
        var e2 = document.querySelector('[data-nodeid="me'+_findMatches[i].node.id+'"]');
        if(e2) e2.classList.add('mm-match');
      }
      el.classList.add('mm-match-cur');
      try{ mind.selectNode(el); }catch(e){}
      /* selectNode 会重置该元素的 className，选中后再补一次高亮框 */
      el.classList.add('mm-match', 'mm-match-cur');
      animateCameraToNode(el);
      setStatus('匹配 '+(_findIdx+1)+'/'+n+'：'+String(plainTopic(hit.node.topic)||'').slice(0,20), true);
    }, 140);
  }
  $('find').addEventListener('input', function(){
    _findKw = ''; _findMatches = []; _findIdx = -1; clearFindMarks();
  });
  $('find').addEventListener('keydown', function(e){
    if(e.key !== 'Enter') return;
    e.preventDefault();
    findJump(e.shiftKey ? -1 : 1);
  });

  renderList();
  try{ bindInkDock(); applyInkWidth(); }catch(e){ console.error('ink bind failed', e); }
  /* 「⋯ 更多」下拉在这里先绑一次：没有笔记时也要能打开云同步 / 使用说明 */
  bindMoreMenu();
  try{ bindLayoutMenu(); }catch(e){}
  /* 空列表里的「从云端拉取」入口（列表每次重绘都会重建，用委托） */
  document.addEventListener('click', function(e){
    if(e.target && e.target.id === 'emptyPull'){ e.preventDefault(); openSyncModal(); }
  });
  /* 旧数据迁移：localStorage → IndexedDB（完成后刷新列表） */
  migrateLocalToIDB();
  /* 升级到「按账号分库」后，老数据还留在匿名库：登录态下若账号库为空而匿名库有货，
     先问怎么处理。这里不能 return——静默同步（含「首次先拉」）挂在后面的 setTimeout 上 */
  if(!notes.length && AUTH && AUTH.id && anonNoteCount() > 0 && !localStorage.getItem('mm_need_pull_first@u' + AUTH.id)){
    setTimeout(function(){ openScopeDialog(anonNoteCount()); }, 600);
  }
  if(!notes.length){
    /* 索引空但正文还在库里（早先拉取只写了正文）：先自救，救不回来才算真·空 */
    recoverIndexFromStore(function(n){
      if(n > 0){
        renderList();
        setStatus('已从本地库恢复 '+n+' 篇笔记的列表', true);
        if(notes.length) loadNote(notes[0]);
      } else {
        setStatus('还没有笔记：可以从云端拉取，或点左侧「新建」「导入」', true);
      }
    });
    return;
  }
  /* 先把侧栏摆到最终宽度（无动画），再初始化导图：否则地图布局会和宽度动画逐帧抢主线程 */
  if(window.innerWidth > 768){
    var _sb0 = $('sidebar');
    if(_sb0){
      var _rail0 = document.getElementById('viewRail');
      _sb0.classList.add('no-anim');
      if(_rail0) _rail0.classList.add('no-anim');
      _sb0.classList.remove('hide');
      document.body.classList.add('side-open');
      void _sb0.offsetWidth;
      setTimeout(function(){
        try{ _sb0.classList.remove('no-anim'); }catch(e){}
        try{ if(_rail0) _rail0.classList.remove('no-anim'); }catch(e){}
      }, 420);
    }
  }
  _keepSideOnce = true;
  var want = decodeURIComponent((location.hash||'').replace('#',''));
  if(want){
    for(var i=0;i<notes.length;i++){
      if(notes[i].id===want){ loadNote(notes[i]); break; }
    }
  } else {
    loadNote(notes[0]);
  }
  /* 首屏稳定后再静默整理其余笔记的截图（一次性，标记记在 mm_img_mig_v1） */
  setTimeout(function(){ try{ autoMigrateAll(); }catch(e){} }, 1800);
  /* 首屏稳定后后台静默同步 */
  setTimeout(silentSync, 2000);
  /* 切回这个页面时对齐一次云端（20 秒内刚同步过就不重复） */
  function _onBack(){
    try{ if(syncRecently()) return; if(AUTH && scopeMatchesAuth() && autoSyncOn()) scheduleAutoSync(900, true); }catch(e){}
  }
  window.addEventListener('focus', _onBack);
  document.addEventListener('visibilitychange', function(){ if(!document.hidden) _onBack(); });
}

/* 本地库归属由账号决定：必须先把登录态拿到，再读笔记 */
document.addEventListener('DOMContentLoaded', function(){
  authMe().then(function(){ applyScope(); initPage(); }, function(){ applyScope(); initPage(); });
  setTimeout(function(){ try{ initUiShell(); }catch(e){} }, 0);
});
/* ===== UI 重组：左上视图栏 + 右下节点工具条 ===== */
function initUiShell(){
  /* 弹窗打开时统一收掉画布上的浮动控件：层级靠 z-index 永远会漏，直接不显示最稳 */
  try{
    var syncModalChrome = function(){
      var on = false;
      var mods = document.querySelectorAll('.modal');
      for(var i=0;i<mods.length;i++){ if(mods[i].classList.contains('show')){ on = true; break; } }
      var lb = document.getElementById('imgLightbox');
      if(lb && lb.classList.contains('show')) on = true;
      try{ document.body.classList.toggle('modal-open', on); }catch(e){}
    };
    syncModalChrome();
    if(window.MutationObserver){
      var mo = new MutationObserver(syncModalChrome);
      var ms = document.querySelectorAll('.modal');
      for(var i2=0;i2<ms.length;i2++) mo.observe(ms[i2], { attributes:true, attributeFilter:['class'] });
      document.addEventListener('click', function(){ setTimeout(syncModalChrome, 0); }, true);
    }
  }catch(e){}
  var HIDE = ['btnExpandAll','btnCollapseAll','btnZoomIn','btnZoomOut','btnFit','btnFocus','btnPresent','btnOutline','btnTag','btnMark','btnErr','btnNextTag'];
  for(var i=0;i<HIDE.length;i++){ var hb = document.getElementById(HIDE[i]); if(hb) hb.classList.add('hide-in-bar'); }

  var rail = document.getElementById('viewRail');
  var mapEl = document.getElementById('map');
  if(!rail || !mapEl) return;

  /* 视图栏位置交给 CSS：侧栏宽度是常量 260px，只用一个 body.side-open 类切换左右位置。
     不再每帧 / 每次事件量 getBoundingClientRect —— 之前「视图栏跟着侧栏跑、收起后停在画布中间」都是这种 JS 测位置造成的 */
  try{
    var _sb2 = document.querySelector('.sidebar');
    function syncRailSide(){
      try{ document.body.classList.toggle('side-open', !!_sb2 && !/\bhide\b/.test(_sb2.className)); }catch(e){}
    }
    syncRailSide();
    if(_sb2 && window.MutationObserver){
      new MutationObserver(function(){ syncRailSide(); }).observe(_sb2, { attributes:true, attributeFilter:['class'] });
    }
  }catch(e){}

  /* 顶栏高度写进 --tbar-h：触控模式下侧栏从顶栏下面开始，不再把 ☰ 和搜索一起盖住 */
  try{
    var syncTbarH = function(){
      var tb = document.querySelector('.topbar');
      var h = tb ? Math.round(tb.getBoundingClientRect().height) : 52;
      document.documentElement.style.setProperty('--tbar-h', h + 'px');
    };
    syncTbarH();
    window.addEventListener('resize', function(){ setTimeout(syncTbarH, 60); });
    window.addEventListener('orientationchange', function(){ setTimeout(syncTbarH, 200); });
  }catch(e){}

  var sbC = document.getElementById('sbClose'), sbM = document.getElementById('sbMask');
  if(sbC && !sbC._sb){ sbC._sb = 1; sbC.addEventListener('click', function(){ if(_sb2) _sb2.classList.add('hide'); }); }
  if(sbM && !sbM._sb){ sbM._sb = 1; sbM.addEventListener('click', function(){ if(_sb2) _sb2.classList.add('hide'); }); }

  function wireMMGroup(hid, sid){
    var h = document.getElementById(hid), s = document.getElementById(sid);
    if(!h || !s) return;
    h.addEventListener('click', function(ev){
      ev.stopPropagation();
      var on = s.classList.toggle('on');
      var g = h.parentNode; if(g) g.classList.toggle('on', on);
    });
  }
  wireMMGroup('mmExportH','mmExportSub');
  wireMMGroup('mmResetH','mmResetSub');

  var ACT = { expandAll:'btnExpandAll', collapseAll:'btnCollapseAll', zoomIn:'btnZoomIn', zoomOut:'btnZoomOut', fit:'btnFit', focus:'btnFocus', present:'btnPresent' };
  function fire(id){ var b = document.getElementById(id); if(b) b.click(); }

  function olOpen(){ var ol = document.getElementById('outline'); return !!ol && !ol.classList.contains('hidden'); }
  function syncSeg(){
    var segs = rail.querySelectorAll('.vr-segbtn');
    for(var k=0;k<segs.length;k++){
      var sg = segs[k].getAttribute('data-seg');
      segs[k].classList.toggle('on', sg === 'ol' ? olOpen() : !olOpen());
    }
  }
  function setViewSeg(mode){
    var isOl = olOpen();
    if(mode === 'ol' && !isOl) toggleOutline();
    else if(mode === 'map' && isOl) toggleOutline();
    syncSeg();
  }
  rail.addEventListener('click', function(ev){
    var t = ev.target;
    if(!t || t.tagName !== 'BUTTON') return;
    var seg = t.getAttribute('data-seg');
    var act = t.getAttribute('data-act');
    if(seg){ setViewSeg(seg); return; }
    if(act && ACT[act]) fire(ACT[act]);
  });
  document.getElementById('vrToggle').onclick = function(){
    rail.classList.toggle('collapsed');
    this.textContent = rail.classList.contains('collapsed') ? '›' : '‹';
  };
  var _toggleOutline = toggleOutline;
  toggleOutline = function(){ var r = _toggleOutline.apply(this, arguments); try{ syncSeg(); }catch(e){} return r; };
  syncSeg();
  try{ window.__mmSyncSeg = syncSeg; }catch(e){}

  /* 右下节点工具条：选中节点自动展开，2 秒无操作收回 */
  var fab = document.getElementById('nodeFab');
  var fabActs = { tag:'btnTag', mark:'btnMark', err:'btnErr', nextTag:'btnNextTag' };
  var fabTimer = null, fabHover = false, fabManual = false;
  /* 圆球只管自己的上拉面板：开/收都不去动底部操作条（底部条只跟“选中节点”走） */
  function openFab(){ fab.classList.add('open'); try{ document.body.classList.add('fab-open'); }catch(e){} }
  function closeFab(){
    if(fabTimer) clearTimeout(fabTimer);
    fab.classList.remove('open');
    try{ document.body.classList.remove('fab-open'); }catch(e){}
    fabManual = false;
  }
  function hasSel(){
    try{ var els = mselEls(); return !msel.on && els.length === 1 && !!els[0] && !!els[0].nodeObj; }catch(e){ return false; }
  }
  function scheduleClose(ms){
    if(fabTimer) clearTimeout(fabTimer);
    if(fabHover) return;                 /* 鼠标/手指还在球上或面板上，先别收 */
    fabTimer = setTimeout(closeFab, ms || 5000);
  }
  function wake(){ fabManual = true; openFab(); scheduleClose(6000); }
  fab.addEventListener('pointerenter', function(){ fabHover = true; if(fabTimer) clearTimeout(fabTimer); });
  fab.addEventListener('pointerleave', function(){
    fabHover = false;
    /* 手动开的（没选中节点）＝悬浮型：指针一离开就毫秒级收起；选中态开的则留着 */
    if(fabManual && !hasSel()) scheduleClose(300); else scheduleClose(6000);
  });
  document.getElementById('fabMain').onclick = function(){
    /* 主动点圆球：只切换面板自己，不唤起底部操作条 */
    if(fab.classList.contains('open')){ closeFab(); return; }
    fabManual = true;
    openFab();
    scheduleClose(6000);
  };
  /* 进入节点编辑（库会插入 textarea / 可编辑节点）时把右下工具条收掉，别挡着输入 */
  document.addEventListener('focusin', function(ev){
    var t = ev.target;
    if(!t || !fab.classList.contains('open')) return;
    var tag = (t.tagName || '').toLowerCase();
    var inMap = !!(t.closest && t.closest('#map'));
    if(inMap && (tag === 'textarea' || tag === 'input' || t.isContentEditable)) closeFab();
  });
  document.getElementById('fabPanel').addEventListener('click', function(ev){
    var t = ev.target;
    if(!t || t.tagName !== 'BUTTON') return;
    var a2 = t.getAttribute('data-act');
    if(!a2 || !fabActs[a2]) return;
    fire(fabActs[a2]);
    if(a2 === 'tag'){ closeFab(); return; }   /* 标记面板已经弹出来，球先收 */
    scheduleClose(1500);
  });
  /* 点画布空白才收面板；右键/双指“拖动平移”不算点空白 —— 以前 pointerdown 就收，
     一拖画布面板就没了 */
  var pdX = 0, pdY = 0, pdPending = false;
  mapEl.addEventListener('pointerdown', function(ev){
    var n = ev.target && ev.target.closest ? ev.target.closest('[data-nodeid]') : null;
    if(n){ pdPending = false; return; }
    pdX = ev.clientX || 0; pdY = ev.clientY || 0;
    pdPending = true;
  }, true);
  window.addEventListener('pointerup', function(ev){
    if(!pdPending) return;
    pdPending = false;
    var dx = (ev.clientX || 0) - pdX, dy = (ev.clientY || 0) - pdY;
    if(Math.abs(dx) < 9 && Math.abs(dy) < 9) closeFab();   /* 只有“原地点一下”才收起 */
  }, true);
  window.addEventListener('pointercancel', function(){ pdPending = false; }, true);
  mapEl.addEventListener('wheel', function(){ if(fab.classList.contains('open')) scheduleClose(3000); }, { passive: true });
}
})();
