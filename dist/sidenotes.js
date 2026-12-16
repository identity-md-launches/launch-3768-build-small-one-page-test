/*! sidenotes.js 2.0 - one file, no dependencies, no fonts loaded.
 * <script src="https://sidenotes.imd.site/sidenotes.js" defer></script>
 * <div data-sidenotes="{target}"></div>
 * Reads the Sidenotes contract through public Ethereum nodes (data-rpc on the div picks another) and shows
 * the notes about that target as plain text. Notes already read are kept for the tab (sessionStorage).
 * A wallet is asked only to post, reply, like or hide.
 * Options on the div: data-name, data-theme="light|dark|auto" (light when absent; auto follows the
 * visitor's system), data-accent, data-font="inherit",
 * data-style="none", data-limit="2". CSS variables: --sn-paper, --sn-ink, --sn-mute, --sn-line,
 * --sn-accent, --sn-border, --sn-radius.
 */
(function () {
  "use strict";
  var CONFIG = {"address":"0x6225e2eacdf209fa4c28c14e645135176b805898","chainId":1,"fromBlock":26631398,"rpcUrls":["https://rpc.mevblocker.io","https://rpc.flashbots.net","https://ethereum-rpc.publicnode.com","https://eth.drpc.org"],"recentOnly":["https://ethereum-rpc.publicnode.com","https://eth.drpc.org"],"explorer":"https://etherscan.io","addChain":{"chainId":"0x1","chainName":"Ethereum","rpcUrls":["https://ethereum-rpc.publicnode.com","https://eth.drpc.org"],"nativeCurrency":{"name":"Ether","symbol":"ETH","decimals":18},"blockExplorerUrls":["https://etherscan.io"]},"priceFeed":{"address":"0x5f4eC3Df9cbd43714FE2740f5E3616155c5b8419","description":"ETH / USD","decimals":8},"ens":"0x00000000000C2E074eC69A0dFb2997BA6C7d2e1e","ensUniversal":"0xeeeeeeee14d718c2b47d9923deab1335e144eeee"};
  var PAGE = 20; // notes read per "show older notes"
  var MAX_BYTES = 4000;

  // ---- Keccak-256 (64-bit lanes as BigInt) ----
  var M64 = (BigInt(1) << BigInt(64)) - BigInt(1);
  var RC = ["0000000000000001", "0000000000008082", "800000000000808a", "8000000080008000", "000000000000808b",
    "0000000080000001", "8000000080008081", "8000000000008009", "000000000000008a", "0000000000000088",
    "0000000080008009", "000000008000000a", "000000008000808b", "800000000000008b", "8000000000008089",
    "8000000000008003", "8000000000008002", "8000000000000080", "000000000000800a", "800000008000000a",
    "8000000080008081", "8000000000008080", "0000000080000001", "8000000080008008"].map(function (h) { return BigInt("0x" + h); });
  var ROT = [0, 1, 62, 28, 27, 36, 44, 6, 55, 20, 3, 10, 43, 25, 39, 41, 45, 15, 21, 8, 18, 2, 61, 56, 14];
  function rotl(x, n) { if (!n) return x; var b = BigInt(n); return ((x << b) | (x >> (BigInt(64) - b))) & M64; }
  function keccakF(s) {
    var c = new Array(5), b = new Array(25), x, y, r, d;
    for (r = 0; r < 24; r++) {
      for (x = 0; x < 5; x++) c[x] = s[x] ^ s[x + 5] ^ s[x + 10] ^ s[x + 15] ^ s[x + 20];
      for (x = 0; x < 5; x++) { d = c[(x + 4) % 5] ^ rotl(c[(x + 1) % 5], 1); for (y = 0; y < 25; y += 5) s[x + y] ^= d; }
      for (x = 0; x < 5; x++) for (y = 0; y < 5; y++) b[y + 5 * ((2 * x + 3 * y) % 5)] = rotl(s[x + 5 * y], ROT[x + 5 * y]);
      for (y = 0; y < 25; y += 5) for (x = 0; x < 5; x++) s[x + y] = b[x + y] ^ (~b[(x + 1) % 5 + y] & M64 & b[(x + 2) % 5 + y]);
      s[0] ^= RC[r];
    }
  }
  function keccak(bytes) {
    var rate = 136, s = [], i, j, lane, out = "";
    for (i = 0; i < 25; i++) s.push(BigInt(0));
    var padded = new Uint8Array(Math.floor(bytes.length / rate) * rate + rate);
    padded.set(bytes); padded[bytes.length] ^= 1; padded[padded.length - 1] ^= 0x80;
    for (i = 0; i < padded.length; i += rate) {
      for (j = 0; j < rate / 8; j++) {
        lane = BigInt(0);
        for (var k = 7; k >= 0; k--) lane = (lane << BigInt(8)) | BigInt(padded[i + j * 8 + k]);
        s[j] ^= lane;
      }
      keccakF(s);
    }
    for (j = 0; j < 4; j++) for (var q = 0; q < 8; q++) out += Number((s[j] >> BigInt(8 * q)) & BigInt(255)).toString(16).padStart(2, "0");
    return "0x" + out;
  }
  var enc = new TextEncoder(), dec = new TextDecoder();
  function utf8(s) { return enc.encode(s); }
  function hexOf(bytes) { var h = ""; for (var i = 0; i < bytes.length; i++) h += bytes[i].toString(16).padStart(2, "0"); return h; }
  function bytesOf(hex) { hex = hex.replace(/^0x/, ""); var a = new Uint8Array(hex.length / 2); for (var i = 0; i < a.length; i++) a[i] = parseInt(hex.substr(i * 2, 2), 16); return a; }
  function sel(sig) { return keccak(utf8(sig)).slice(0, 10); }

  // ---- ABI ----
  var TOPIC = keccak(utf8("Note(bytes32,address,bytes32,bytes32,uint8,uint64,uint64,uint64,uint256,string,string)"));
  var SEL_TARGET = sel("target(bytes32)"), SEL_POST = sel("post(string,string,bytes32,uint8)"), SEL_LAST = sel("lastGlobal()");
  function word(n) { return BigInt(n).toString(16).padStart(64, "0"); }
  function encString(s) { var b = utf8(s), h = hexOf(b); while (h.length % 64) h += "0"; return word(b.length) + h; }
  function encodePost(text, target, parent, kind) {
    var t = encString(text);
    return SEL_POST + word(128) + word(128 + t.length / 2) + parent.replace(/^0x/, "").padStart(64, "0") + word(kind) + t + encString(target);
  }
  function wordAt(hex, i) { return hex.substr(i * 64, 64); }
  function strAt(hex, off) { var len = parseInt(hex.substr(off * 2, 64), 16); return dec.decode(bytesOf(hex.substr(off * 2 + 64, len * 2))); }
  function decodeNote(log) {
    var d = log.data.replace(/^0x/, "");
    return {
      id: log.topics[1], author: "0x" + log.topics[2].slice(26), parent: "0x" + wordAt(d, 0),
      kind: parseInt(wordAt(d, 1), 16), prevBlock: parseInt(wordAt(d, 2), 16), prevGlobalBlock: parseInt(wordAt(d, 4), 16),
      nonce: BigInt("0x" + wordAt(d, 5)).toString(),
      target: strAt(d, parseInt(wordAt(d, 6), 16)), text: strAt(d, parseInt(wordAt(d, 7), 16)),
      block: parseInt(log.blockNumber, 16), logIndex: parseInt(log.logIndex, 16), tx: log.transactionHash,
    };
  }
  function decodeStr(hex) { var d = (hex || "").replace(/^0x/, ""); return d.length < 128 ? "" : strAt(d, parseInt(d.substr(0, 64), 16)); }
  var ZERO = "0x" + word(0);

  // ---- RPC: at most 2 requests in flight per page. Nodes are asked in order (CONFIG.rpcUrls: the history
  // nodes first, then the public fallbacks). A 403, a 429, a 400 (such as a range limit), a json error, a
  // network failure or 8 s without an answer moves the call to the next node at once. A node that refuses a
  // method (403, "archive") is skipped for that method; a node that answered 429 is asked last for 10 s.
  // The nodes in CONFIG.recentOnly are asked only about recent blocks ("latest", or within 100 blocks of the
  // head). When every node failed for a passing reason (429, 5xx, network), the call is tried again twice. ----
  var skip = {}, cool = {}, active = 0, queue = [];
  function slot() { return new Promise(function (res) { if (active < 2) { active++; res(); } else queue.push(res); }); }
  function release() { var n = queue.shift(); if (n) n(); else active--; }
  function pause(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
  var RECENT = 100, head = null, headAsk = null;
  function hex(n) { return "0x" + n.toString(16); }
  // Which block a call is about: "latest" (true), a block number, or unknown (false).
  function about(method, params, opts) {
    if (opts && opts.recent) return true;
    if (opts && opts.block) return opts.block;
    var p = params || [];
    if (method === "eth_blockNumber" || method === "eth_chainId") return true;
    if (method === "eth_call" || method === "eth_getBalance") return p[p.length - 1] === "latest" || p[p.length - 1] === "pending";
    if (method === "eth_getLogs") return p[0] && /^0x/.test(p[0].fromBlock) ? parseInt(p[0].fromBlock, 16) : p[0] && p[0].fromBlock === "latest";
    if (method === "eth_getBlockByNumber" || method === "eth_getBlockReceipts") return /^0x/.test(p[0]) ? parseInt(p[0], 16) : p[0] === "latest";
    return false;
  }
  function recentOnly(url) { return (CONFIG.recentOnly || []).indexOf(url) >= 0; }
  // One request to one node. Resolves to the result, or rejects with { retry, refused, message }.
  function ask(url, method, params) {
    var ctl = window.AbortController ? new AbortController() : null;
    var timer = ctl ? setTimeout(function () { ctl.abort(); }, 8000) : 0;
    return fetch(url, { method: "POST", headers: { "content-type": "application/json" }, signal: ctl ? ctl.signal : undefined,
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: method, params: params }) })
      .then(function (r) {
        return r.json().then(null, function () { return {}; }).then(function (j) {
          var msg = j && j.error && (j.error.message || String(j.error)) || "";
          if (r.status === 403 || /archive|personal token|pruned/i.test(msg)) { skip[url + " " + method] = 1; throw { message: "rpc refused " + method }; }
          if (r.status === 429) { cool[url] = Date.now() + 10000; throw { retry: true, message: "rpc answered 429" }; }
          if (r.status >= 500) throw { retry: true, message: "rpc answered " + r.status };
          if (!r.ok) throw { message: "rpc answered " + r.status + (msg ? ": " + msg : "") };
          if (j.error) throw { message: msg || "rpc error" };
          if (!("result" in j)) throw { message: "rpc gave no result" };
          return j.result;
        });
      }, function (e) { throw { retry: true, message: (e && e.name === "AbortError") ? "rpc did not answer in time" : String((e && e.message) || e) }; })
      .then(function (v) { clearTimeout(timer); return v; }, function (e) { clearTimeout(timer); throw e; });
  }
  // The chain head, for deciding what is recent. Read from the same nodes, kept for 30 s.
  function headOf(urls) {
    if (head && Date.now() - head.at < 30000) return Promise.resolve(head.n);
    if (headAsk) return headAsk;
    return (headAsk = tryNodes(urls, "eth_blockNumber", [], null).then(function (h) {
      headAsk = null; head = { n: parseInt(h, 16), at: Date.now() }; return head.n;
    }, function () { headAsk = null; return null; }));
  }
  function tryNodes(urls, method, params, opts) {
    var round = 0, last = null, again = false, recent = null;
    function order() {
      var now = Date.now(), warm = [], cold = [];
      urls.forEach(function (u) { if (!skip[u + " " + method]) ((cool[u] || 0) > now ? cold : warm).push(u); });
      return warm.concat(cold);
    }
    function isRecent(urls) {
      if (recent !== null) return Promise.resolve(recent);
      var b = about(method, params, opts);
      if (typeof b === "boolean") return Promise.resolve(recent = b);
      return headOf(urls).then(function (h) { return (recent = h != null && b >= h - RECENT); });
    }
    function from(list, i) {
      if (i >= list.length) {
        if (!again || round >= 2) throw new Error(last ? last.message : "no rpc answered");
        round++; again = false;
        return pause(1000 * round).then(function () { return from(order(), 0); });
      }
      var url = list[i];
      var go = recentOnly(url) ? isRecent(urls) : Promise.resolve(true);
      return go.then(function (ok) {
        if (!ok) return from(list, i + 1);
        return ask(url, method, params).then(null, function (e) { last = e; if (e.retry) again = true; return from(list, i + 1); });
      });
    }
    return from(order(), 0);
  }
  // quick is kept for callers that passed it; every call now moves through the nodes at once.
  function rpcCall(urls, method, params, quick, opts) {
    return slot().then(function () {
      return tryNodes(urls, method, params, opts).then(function (v) { release(); return v; }, function (e) { release(); throw e; });
    });
  }
  function pub(method, params) { return rpcCall(CONFIG.rpcUrls, method, params); }

  // ---- History reader ----
  // blockNotes: the Note logs of one block. eth_getLogs for that block; when every node refuses it, the
  // block's receipts (eth_getBlockReceipts) filtered by contract, event and target. Receipts read this way
  // are kept for the cost line.
  var receiptsByTx = {};
  function sameHex(a, b) { return String(a || "").toLowerCase() === String(b || "").toLowerCase(); }
  function blockNotes(urls, block, targetHash) {
    var h = "0x" + block.toString(16);
    var topics = targetHash ? [TOPIC, null, null, targetHash] : [TOPIC];
    return rpcCall(urls, "eth_getLogs", [{ address: CONFIG.address, fromBlock: h, toBlock: h, topics: topics }]).then(null, function (first) {
      return rpcCall(urls, "eth_getBlockReceipts", [h]).then(function (rs) {
        if (!Array.isArray(rs)) throw first;
        var out = [];
        rs.forEach(function (r) {
          if (!r) return;
          (r.logs || []).forEach(function (l) {
            if (!sameHex(l.address, CONFIG.address) || !l.topics || !sameHex(l.topics[0], TOPIC)) return;
            if (targetHash && !sameHex(l.topics[3], targetHash)) return;
            receiptsByTx[String(r.transactionHash).toLowerCase()] = r;
            out.push({ data: l.data, topics: l.topics, blockNumber: l.blockNumber || r.blockNumber || h,
              logIndex: l.logIndex, transactionHash: l.transactionHash || r.transactionHash });
          });
        });
        return out;
      }).then(null, function () { throw first; });
    }).then(function (logs) { return (logs || []).map(decodeNote); });
  }
  // readBack: one step back through a history (one target's notes, or all notes when targetHash is null).
  // Reads every Note log in at most SPAN blocks ending at `block` (a block known to hold a note), never
  // below `floor` or the contract's first block. Resolves to { notes, next }: next is the block to read
  // after this one (the earliest note's prevBlock, or prevGlobalBlock for all notes), 0 at the start.
  // A range that fails on every node, or that lacks `block` itself (a node behind the head), is read again
  // as that single block, with the receipts fallback.
  var SPAN = 2000;
  function readBack(urls, block, targetHash, floor) {
    var lo = Math.min(block, Math.max(block - SPAN + 1, floor || 0, CONFIG.fromBlock || 0));
    var topics = targetHash ? [TOPIC, null, null, targetHash] : [TOPIC];
    function has(ns) { return ns.some(function (n) { return n.block === block; }); }
    var range = lo < block
      ? rpcCall(urls, "eth_getLogs", [{ address: CONFIG.address, fromBlock: hex(lo), toBlock: hex(block), topics: topics }]).then(function (logs) {
        var ns = (logs || []).map(decodeNote);
        if (!has(ns)) throw new Error("rpc is behind block " + block);
        return ns;
      })
      : Promise.reject(new Error("one block"));
    return range.then(null, function () {
      return blockNotes(urls, block, targetHash).then(function (ns) {
        if (!has(ns)) throw new Error("no notes found in block " + block);
        return ns;
      });
    }).then(function (ns) {
      ns.sort(function (a, b) { return a.block - b.block || a.logIndex - b.logIndex; });
      var e = ns[0], prev = targetHash ? e.prevBlock : e.prevGlobalBlock;
      return { notes: ns, next: prev < e.block ? prev : 0 };
    });
  }
  // A note's receipt. Its block is known, so the recent-only nodes can answer it when it is recent.
  function receipt(hash, block) {
    var r = receiptsByTx[String(hash).toLowerCase()];
    return r ? Promise.resolve(r) : rpcCall(CONFIG.rpcUrls, "eth_getTransactionReceipt", [hash], false, block ? { block: block } : null);
  }

  // ---- Wallet: window.ethereum, or the first wallet announced by EIP-6963. Never asked before an action. ----
  var announced = [], threads = [];
  window.addEventListener("eip6963:announceProvider", function (e) {
    var d = e && e.detail;
    if (!d || !d.provider || typeof d.provider.request !== "function") return;
    if (announced.some(function (w) { return w.provider === d.provider; })) return;
    announced.push(d);
    threads.forEach(function (t) { if (!t.account) t.readAccount(); });
  });
  try { window.dispatchEvent(new Event("eip6963:requestProvider")); } catch (e) { /* old browser */ }
  function wallet() {
    var eth = window.ethereum;
    if (eth && typeof eth.request === "function") return eth;
    return announced[0] ? announced[0].provider : null;
  }

  // ---- Names (ENS only: reverse record, checked forward) ----
  var NULL_ADDR = /^0x0{40}$/;
  function namehash(name) {
    var node = word(0);
    if (name) { var ls = name.split("."); for (var i = ls.length - 1; i >= 0; i--) node = keccak(bytesOf(node + keccak(utf8(ls[i])).slice(2))).slice(2); }
    return "0x" + node;
  }
  function addrWord(r) { return ("0x" + (r || "").replace(/^0x/, "").substr(24, 40)).toLowerCase(); }
  function resolverOf(node) { return pub("eth_call", [{ to: CONFIG.ens, data: "0x0178b8bf" + node.slice(2) }, "latest"]).then(addrWord); }
  var names = {}, nameAsks = {};
  // Only a plain lowercase name is shown.
  function plainName(name) { return !!name && name.length <= 80 && name === name.toLowerCase() && !/[\s<>"'`]/.test(name) && name.indexOf(".") >= 1; }
  // The registry path: the reverse record, then the name's own resolver must give back the same address.
  function registryName(addr) {
    var rnode = namehash(addr.slice(2) + ".addr.reverse");
    return resolverOf(rnode).then(function (res) {
      if (NULL_ADDR.test(res)) return null;
      return pub("eth_call", [{ to: res, data: "0x691f3431" + rnode.slice(2) }, "latest"]).then(function (r) {
        var name = decodeStr(r);
        if (!plainName(name)) return null;
        var fnode = namehash(name);
        return resolverOf(fnode).then(function (fr) {
          if (NULL_ADDR.test(fr)) return null;
          return pub("eth_call", [{ to: fr, data: "0x3b3b57de" + fnode.slice(2) }, "latest"]).then(function (a) { return addrWord(a) === addr ? name : null; });
        });
      });
    });
  }
  // The ENS universal resolver's reverse(bytes,uint256) finds primary names wherever they are set
  // (including the default reverse registrar) and checks that the name resolves back to the address.
  var SEL_REVERSE = sel("reverse(bytes,uint256)");
  function universalName(addr) {
    if (!CONFIG.ensUniversal) return Promise.resolve(null);
    var data = SEL_REVERSE + word(64) + word(60) + word(20) + addr.slice(2).padEnd(64, "0");
    return pub("eth_call", [{ to: CONFIG.ensUniversal, data: data }, "latest"]).then(function (r) {
      var name = decodeStr(r);
      return plainName(name) ? name : null;
    }, function () { return null; });
  }
  function ensName(addr) {
    addr = String(addr).toLowerCase();
    if (nameAsks[addr]) return nameAsks[addr];
    if (!CONFIG.ens || CONFIG.chainId !== 1) return (nameAsks[addr] = Promise.resolve(null));
    return (nameAsks[addr] = universalName(addr).then(function (n) { return n || registryName(addr); })
      .then(function (n) { names[addr] = n; return n; }, function () { names[addr] = null; return null; }));
  }

  // ---- Identity mark: a 3x3 grid drawn from the address, ink on the accent ----
  var SVG = "http://www.w3.org/2000/svg";
  function svgEl(tag, attrs) { var e = document.createElementNS(SVG, tag); for (var k in attrs) e.setAttribute(k, attrs[k]); return e; }
  var markBits = {};
  function mark(addr) {
    addr = String(addr).toLowerCase();
    var bits = markBits[addr];
    if (bits == null) { bits = parseInt(keccak(utf8(addr)).slice(2, 5), 16) & 511; if (!bits) bits = 16; markBits[addr] = bits; }
    var s = svgEl("svg", { "class": "sn-mark", width: "20", height: "20", viewBox: "0 0 3 3", "aria-hidden": "true", "shape-rendering": "crispEdges" });
    s.appendChild(svgEl("rect", { "class": "sn-mark-bg", width: "3", height: "3", fill: "#BFE3FF" }));
    for (var i = 0; i < 9; i++) if (bits & (1 << i)) s.appendChild(svgEl("rect", { "class": "sn-mark-on", x: String(i % 3), y: String(Math.floor(i / 3)), width: "1", height: "1", fill: "#0B0B0B" }));
    return s;
  }
  function icon(d) {
    var s = svgEl("svg", { width: "18", height: "18", viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", "stroke-width": "1.8",
      "stroke-linecap": "square", "aria-hidden": "true", "class": "sn-icon" });
    s.appendChild(svgEl("path", { d: d }));
    return s;
  }
  var BUBBLE = "M4 5h16v11H11l-4 4v-4H4z", HEART = "M12 20l-7.5-7.3a4.6 4.6 0 0 1 6.5-6.5l1 1 1-1a4.6 4.6 0 0 1 6.5 6.5z";

  // ---- Words ----
  function ago(sec) {
    var d = Math.max(0, Math.floor(Date.now() / 1000 - sec));
    if (d < 60) return "just now";
    if (d < 3600) return Math.floor(d / 60) + "m ago";
    if (d < 86400) return Math.floor(d / 3600) + "h ago";
    if (d < 30 * 86400) return Math.floor(d / 86400) + "d ago";
    return new Date(sec * 1000).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }).toLowerCase();
  }
  function group(n) { return n.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ","); }
  function short(a) { return a.slice(0, 6) + "…" + a.slice(-4); }
  function el(tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
  // What a target is, from its shape alone.
  function kindOf(t, account) {
    var m = /^eip155:\d+:(0x[0-9a-f]{40})(\/.+)?$/.exec(t);
    if (m) return m[2] ? "token" : account && m[1] === account ? "profile" : "app";
    if (/^eip155:\d+:tx:0x[0-9a-f]{64}$/.test(t)) return "transaction";
    if (/^https?:\/\//.test(t)) return "site";
    if (/^imd:job:/.test(t)) return "job";
    if (/^imd:launch:/.test(t)) return "launch";
    return null;
  }

  // ---- What recent notes really cost: receipts of the newest notes on the contract ----
  function usdPrice() {
    var f = CONFIG.priceFeed;
    if (!f) return Promise.resolve(null);
    return Promise.all([
      pub("eth_call", [{ to: f.address, data: "0x7284e416" }, "latest"]), // description()
      pub("eth_call", [{ to: f.address, data: "0xfeaf968c" }, "latest"]), // latestRoundData()
    ]).then(function (r) {
      var d = r[1].replace(/^0x/, ""), answer = BigInt("0x" + d.substr(64, 64)), updated = parseInt(d.substr(192, 64), 16);
      var ok = decodeStr(r[0]) === f.description && d.substr(64, 1) < "8" && answer > BigInt(0) && Date.now() / 1000 - updated < 86400;
      return ok ? { answer: answer, decimals: f.decimals } : null;
    }, function () { return null; });
  }
  var costAsk = null;
  // Resolves to { cents: [..] } for up to 10 of the newest kind-0 notes, or null when it cannot tell.
  function recentCosts() {
    if (costAsk) return costAsk;
    var txs = [], blocks = {};
    // Pages back along prevGlobalBlock, up to 2,000 blocks per read, until it has 10 kind-0 notes or
    // reaches the start of the history.
    function step(block) {
      if (!block || txs.length >= 10) return;
      return readBack(CONFIG.rpcUrls, block, null, 0).then(function (r) {
        r.notes.slice().reverse().forEach(function (n) { if (n.kind === 0 && txs.length < 10 && txs.indexOf(n.tx) < 0) { txs.push(n.tx); blocks[n.tx] = n.block; } });
        return step(r.next);
      });
    }
    costAsk = pub("eth_call", [{ to: CONFIG.address, data: SEL_LAST }, "latest"]).then(function (r) {
      var last = parseInt(r, 16);
      if (!last) return;
      // A failed older block ends the walk but keeps the notes already found: their receipts still count.
      return step(last).then(null, function () {});
    })
      .then(function () {
        return Promise.all([usdPrice(), Promise.all(txs.map(function (h) { return receipt(h, blocks[h]).then(null, function () { return null; }); }))]);
      }).then(function (r) {
        var usd = r[0], wei = r[1].filter(function (x) { return x && x.gasUsed && x.effectiveGasPrice; })
          .map(function (x) { return BigInt(x.gasUsed) * BigInt(x.effectiveGasPrice); });
        if (!usd || wei.length < 3) return null;
        var scale = BigInt(10) ** BigInt(18 + usd.decimals);
        return { cents: wei.map(function (w) { return Number(w * usd.answer * BigInt(10000) / scale) / 100; }) };
      }).then(null, function () { costAsk = null; return null; });
    return costAsk;
  }
  function money(c) { return c < 1 ? "under 1 cent" : c < 99.5 ? Math.round(c) + (Math.round(c) === 1 ? " cent" : " cents") : "$" + (c / 100).toFixed(2); }
  function costText(r) {
    var tail = " · public forever";
    if (!r) return "posting costs gas" + tail;
    var lo = Math.min.apply(null, r.cents), hi = Math.max.apply(null, r.cents), a = money(lo), b = money(hi);
    if (a === b) return "recent notes cost about " + a + tail;
    if (lo >= 1 && hi < 99.5) return "recent notes cost " + Math.round(lo) + " to " + b + tail;
    return "recent notes cost " + a + " to " + b + tail;
  }

  // ---- Styles: only for threads without data-style="none"; every colour can be set with --sn-* ----
  var STYLE = [
    ".sn-s{--_p:var(--sn-paper,#fff);--_i:var(--sn-ink,#0B0B0B);--_e:#B3261E;--_m:var(--sn-mute,#636363);--_l:var(--sn-line,#DDDDD9);--_a:var(--sn-accent,#BFE3FF);",
    "--_b:var(--sn-border,var(--_i));--_r:var(--sn-radius,0);--_sans:Inter,system-ui,sans-serif;--_mono:\"IBM Plex Mono\",ui-monospace,monospace;",
    "display:block;box-sizing:border-box;max-width:100%;background:var(--_p);color:var(--_i);border:1px solid var(--_b);border-radius:var(--_r);",
    "font:400 16px/1.5 var(--_sans);text-align:left;overflow-wrap:anywhere;color-scheme:light}",
    ".sn-s[data-theme=dark]{--_p:var(--sn-paper,#0B0B0B);--_i:var(--sn-ink,#F4F4F2);--_m:var(--sn-mute,#A3A39E);--_l:var(--sn-line,#33332F);--_e:#FF7F72;color-scheme:dark}",
    "@media (prefers-color-scheme:dark){.sn-s[data-theme=auto]{--_p:var(--sn-paper,#0B0B0B);--_i:var(--sn-ink,#F4F4F2);--_m:var(--sn-mute,#A3A39E);--_l:var(--sn-line,#33332F);--_e:#FF7F72;color-scheme:dark}}",
    ".sn-s.sn-fi{font-family:inherit}.sn-s *{box-sizing:border-box}",
    ".sn-s ol{list-style:none;margin:0;padding:0}.sn-s p{margin:0}",
    ".sn-s a{color:inherit;text-decoration:underline;text-underline-offset:3px;text-decoration-thickness:1px}",
    ".sn-s button{font:inherit;color:inherit;background:none;border:0;margin:0;padding:0;cursor:pointer;-webkit-tap-highlight-color:transparent}",
    ".sn-s button:disabled{cursor:default;opacity:.55}",
    ".sn-s :focus-visible{outline:2px solid var(--_i);outline-offset:2px}",
    ".sn-s .sn-mono{font-family:var(--_mono)}",
    ".sn-s .sn-small{font:400 12px/1.5 var(--_mono);color:var(--_m)}",
    ".sn-s .sn-hd{display:flex;align-items:baseline;justify-content:space-between;gap:12px;padding:12px 16px;border-bottom:1px solid var(--_b)}",
    ".sn-s .sn-hd strong{font-weight:600}",
    ".sn-s .sn-box{padding:16px;border-bottom:1px solid var(--_b)}",
    ".sn-s textarea{display:block;width:100%;min-height:96px;margin:0;padding:10px 12px;resize:vertical;font:inherit;font-size:16px;line-height:1.5;",
    "color:var(--_i);background:var(--_p);border:1px solid var(--_b);border-radius:var(--_r)}",
    ".sn-s textarea::placeholder{color:var(--_m);opacity:1}",
    ".sn-s .sn-row{display:flex;align-items:center;justify-content:space-between;gap:12px;margin-top:8px}",
    ".sn-s .sn-over{color:var(--_e)}",
    ".sn-s .sn-vh{position:absolute;width:1px;height:1px;margin:-1px;padding:0;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap;border:0}",
    ".sn-s .sn-go{min-height:44px;padding:0 20px;font-weight:600;font-size:15px;color:var(--_p);background:var(--_i);border:1px solid var(--_i);border-radius:var(--_r);white-space:nowrap}",
    ".sn-s .sn-go:hover:not(:disabled){background:var(--_p);color:var(--_i)}",
    ".sn-s .sn-cost{margin-top:12px}",
    ".sn-s .sn-status:empty{display:none}.sn-s .sn-status{margin-top:8px;color:var(--_i)}.sn-s .sn-err{color:var(--_e)}",
    ".sn-s .sn-note{padding:16px;border-bottom:1px solid var(--_l)}",
    ".sn-s .sn-who{display:flex;align-items:center;gap:8px;min-width:0}",
    ".sn-s .sn-mark{flex:none;display:block;width:20px;height:20px;outline:1px solid var(--_b);outline-offset:-1px;border-radius:var(--_r)}",
    ".sn-s .sn-mark-bg{fill:var(--_a)}.sn-s .sn-mark-on{fill:#0B0B0B}",
    ".sn-s .sn-name{font:600 15px/1.4 var(--_mono);overflow-wrap:anywhere;min-width:0}",
    ".sn-s .sn-time{flex:none}",
    ".sn-s .sn-text{margin-top:8px;white-space:pre-wrap}",
    ".sn-s .sn-bar{display:flex;flex-wrap:nowrap;align-items:center;justify-content:space-between;gap:8px;margin:8px -10px -8px}",
    ".sn-s .sn-bar>div{display:flex;flex-wrap:nowrap;align-items:center;gap:0;min-width:0}",
    ".sn-s .sn-act{display:inline-flex;align-items:center;gap:6px;min-height:40px;min-width:40px;padding:0 10px;font:400 12px/1 var(--_mono);color:var(--_i);text-decoration:none;white-space:nowrap}",
    ".sn-s .sn-act .sn-icon{flex:none}",
    ".sn-s .sn-act[aria-pressed=true] .sn-icon{fill:currentColor}",
    ".sn-s .sn-quiet{color:var(--_m)}",
    ".sn-s .sn-act:hover:not(:disabled){text-decoration:underline;text-underline-offset:3px}",
    ".sn-s .sn-replies{margin:16px 0 0 8px;padding-left:16px;border-left:2px solid var(--_l)}",
    ".sn-s .sn-replies .sn-note{padding:12px 0 12px;border:0}",
    ".sn-s .sn-replies .sn-replies{margin-left:0;padding-left:12px}",
    // Four levels of inset at most: deeper replies stay nested in the list, inside the fourth level's rule.
    ".sn-s .sn-replies.sn-flat{margin-left:0;padding-left:0;border-left:0}",
    ".sn-s .sn-reply{margin-top:12px;padding:0;border:0}",
    ".sn-s .sn-reply textarea{min-height:64px}.sn-s .sn-reply .sn-go{min-height:40px;padding:0 16px}",
    ".sn-s .sn-more:empty{display:none}",
    ".sn-s .sn-more button{display:block;width:100%;min-height:44px;padding:0 16px;text-align:left;font:400 12px/1 var(--_mono);border-bottom:1px solid var(--_l)}",
    ".sn-s .sn-more button:hover:not(:disabled){text-decoration:underline;text-underline-offset:3px}",
    ".sn-s .sn-more p{padding:8px 16px 0}",
    ".sn-s .sn-empty{padding:16px;border-bottom:1px solid var(--_l)}",
    ".sn-s .sn-ft{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:0 16px;min-height:44px;border-top:1px solid var(--_b);margin-top:-1px}",
    ".sn-s .sn-ft a{display:inline-flex;align-items:center;min-height:44px;text-decoration:none}.sn-s .sn-ft a:hover{text-decoration:underline}",
  ].join("");
  function injectStyle() {
    if (document.getElementById("sidenotes-style")) return;
    var st = document.createElement("style");
    st.id = "sidenotes-style";
    st.textContent = STYLE;
    (document.head || document.documentElement).appendChild(st);
  }

  // data-rpc: an absolute https URL, or a path or URL resolved against the page that stays on the page's
  // own origin (http or https). Absent or anything else: the configured public RPCs.
  function rpcOf(v) {
    if (!v || !String(v).trim()) return CONFIG.rpcUrls;
    try {
      var u = new URL(String(v).trim(), document.baseURI);
      if (u.protocol === "https:" || (u.protocol === "http:" && u.origin === location.origin)) return [u.href];
    } catch (e) { /* invalid */ }
    return CONFIG.rpcUrls;
  }

  // ---- One thread ----
  function Thread(root) {
    var self = this;
    this.root = root;
    this.target = (root.getAttribute("data-sidenotes") || "").trim().toLowerCase();
    this.name = (root.getAttribute("data-name") || "").trim();
    this.rpc = rpcOf(root.getAttribute("data-rpc"));
    this.hash = keccak(utf8(this.target));
    this.limit = Math.max(0, parseInt(root.getAttribute("data-limit") || "0", 10) || 0);
    this.expanded = false;
    this.notes = [];
    this.next = null; // next block to read, 0 when the history is complete
    this.hi = 0; // the newest block read: every note for this target in (next, hi] is in notes
    this.total = null; // the contract's count of notes (kind 0) for this target, hidden ones included
    this.ids = {}; // note ids already read
    this.reading = null; // the read in progress
    this.pageError = null; // why the last read of older notes failed; the cursor stays for a retry
    this.wantAll = false; // "all N notes" was opened: keep reading until the history is complete
    this.pending = {}; // "note id:kind" of actions waiting on the wallet or the chain
    this.account = null;
    this.times = {}; // block -> unix seconds
    this.flash = null; // { at: note id, text, hash, error }: one line beside what changed
    this.open = null; // id of the note whose reply box is open
    this.drafts = {}; // reply drafts by note id, kept across redraws
    this.seq = 0;
    this.loaded = false;
    root.classList.add("sn");
    if (root.getAttribute("data-style") !== "none") {
      injectStyle();
      root.classList.add("sn-s");
      var theme = root.getAttribute("data-theme");
      if (theme !== "dark" && theme !== "auto") root.setAttribute("data-theme", "light");
      if (root.getAttribute("data-font") === "inherit") root.classList.add("sn-fi");
      var accent = root.getAttribute("data-accent");
      if (accent && window.CSS && window.CSS.supports && window.CSS.supports("color", accent)) root.style.setProperty("--sn-accent", accent);
    }
    root.textContent = "";
    // The head, box and foot stay mounted; a redraw replaces only the head's count, the list and paging.
    var hd = el("div", "sn-hd");
    hd.appendChild(el("strong", null, "notes"));
    this.head = el("span", "sn-small", "reading…"); hd.appendChild(this.head);
    root.appendChild(hd);
    this.box = this.compose(null);
    root.appendChild(this.box);
    this.status = this.box.querySelector(".sn-status");
    this.list = el("ol", "sn-list"); root.appendChild(this.list);
    this.paging = el("div", "sn-more"); root.appendChild(this.paging);
    var ft = el("div", "sn-ft sn-small");
    ft.appendChild(el("span", null, "public · stored on ethereum"));
    var home = el("a", null, "sidenotes ↗"); home.href = "https://sidenotes.imd.site"; home.target = "_blank"; home.rel = "noopener";
    ft.appendChild(home);
    root.appendChild(ft);
    threads.push(this);
    this.restore();
    this.readAccount();
    var eth = wallet();
    if (eth && eth.on) eth.on("accountsChanged", function (a) { self.setAccount(a); });
    this.render();
    this.load(true).then(function () { return recentCosts(); }).then(function (r) { self.costLine.textContent = costText(r); });
  }
  Thread.prototype.call = function (m, p, opts) { return rpcCall(this.rpc, m, p, false, opts); };
  // eth_accounts never opens the wallet: it only tells which notes are the visitor's own.
  Thread.prototype.readAccount = function () {
    var self = this, eth = wallet();
    if (eth) eth.request({ method: "eth_accounts" }).then(function (a) { self.setAccount(a); }, function () {});
  };
  Thread.prototype.setAccount = function (accs) {
    var a = accs && accs[0] ? String(accs[0]).toLowerCase() : null;
    if (a === this.account) return;
    this.account = a;
    this.render();
  };

  // ---- Notes already read, per target, for this browser tab: sessionStorage, or memory when it is not
  // available. Notes never change, so a saved note is never read again; the next visit reads newer blocks.
  var memo = {};
  function cacheKey(target) { return "sidenotes:" + CONFIG.chainId + ":" + CONFIG.address + ":" + target; }
  function remember(key, value) {
    var s = JSON.stringify(value);
    try { window.sessionStorage.setItem(key, s); delete memo[key]; return; } catch (e) { /* storage blocked or full */ }
    memo[key] = s;
  }
  function recall(key) {
    var s = null;
    try { s = window.sessionStorage.getItem(key); } catch (e) { /* storage blocked */ }
    if (s == null) s = memo[key] || null;
    try { return s ? JSON.parse(s) : null; } catch (e) { return null; }
  }
  var HEX32 = /^0x[0-9a-f]{64}$/i;
  function goodNote(n, target) {
    return n && typeof n === "object" && HEX32.test(n.id) && /^0x[0-9a-f]{40}$/.test(n.author) && HEX32.test(n.parent) &&
      typeof n.text === "string" && n.target === target && [0, 1, 2].indexOf(n.kind) >= 0 && n.kind === (n.kind | 0) &&
      n.block > 0 && n.block === Math.floor(n.block) && n.logIndex >= 0 && typeof n.prevBlock === "number" && typeof n.tx === "string";
  }
  Thread.prototype.restore = function () {
    var c = recall(cacheKey(this.target)), self = this;
    if (!c || c.v !== 1 || !Array.isArray(c.notes) || !(c.hi > 0) || !(c.next >= 0) || c.next > c.hi) return;
    var notes = c.notes.filter(function (n) { return goodNote(n, self.target); });
    if (notes.length !== c.notes.length) return;
    notes.forEach(function (n) { if (!self.ids[n.id]) { self.ids[n.id] = 1; self.notes.push(n); } });
    this.hi = c.hi; this.next = c.next; this.loaded = true;
    if (c.times && typeof c.times === "object") for (var b in c.times) if (/^\d+$/.test(b) && c.times[b] > 0) this.times[b] = c.times[b];
  };
  Thread.prototype.save = function () {
    if (!this.hi) return;
    var times = {}, self = this;
    this.notes.forEach(function (n) { if (self.times[n.block]) times[n.block] = self.times[n.block]; });
    remember(cacheKey(this.target), { v: 1, hi: this.hi, next: this.next || 0, notes: this.notes, times: times });
  };

  // Newest first. What has been read is (next, hi]: every note for this target in those blocks. A fresh read
  // (first load, a later visit, after a post) asks the contract for target(hash).last. With nothing read yet
  // it starts there; otherwise it reads only the blocks above hi. An older read continues from next. Each
  // read covers up to 2,000 blocks and follows the earliest note's prevBlock. An older read stops after PAGE
  // notes or MAX_BLOCKS reads. Each read is shown as soon as it arrives and saved for the tab.
  var MAX_BLOCKS = 60;
  Thread.prototype.load = function (fresh) {
    var self = this;
    if (!this.target || utf8(this.target).length > 200) { this.say("this target is empty or longer than 200 bytes.", true); this.head.textContent = ""; return Promise.resolve(); }
    if (this.reading) return this.reading.then(function () { return fresh ? self.load(true) : undefined; });
    var got = 0, blocks = 0, phase = "older";
    this.pageError = null;
    function add(ns) {
      ns.forEach(function (n) { if (!self.ids[n.id]) { self.ids[n.id] = 1; self.notes.push(n); } if (n.kind === 0) got++; });
    }
    // Newer notes: from last down to hi + 1, then (next, last] is read.
    function newer(last) {
      var hi = self.hi;
      phase = "newer";
      return (function step(block) {
        return readBack(self.rpc, block, self.hash, hi + 1).then(function (r) {
          add(r.notes); self.render();
          if (r.next > hi) return step(r.next);
          self.hi = last; self.save();
        });
      })(last);
    }
    function older() {
      var block = self.next;
      if (!block) return;
      if (got >= PAGE || blocks >= MAX_BLOCKS) return;
      blocks++;
      return readBack(self.rpc, block, self.hash, 0).then(function (r) {
        add(r.notes);
        self.next = r.next; // a failed read leaves the cursor where it was, for a retry
        self.loaded = true; self.save(); self.render();
        return older();
      });
    }
    var start = fresh
      ? this.call("eth_call", [{ to: CONFIG.address, data: SEL_TARGET + this.hash.slice(2) }, "latest"]).then(function (r) {
        var d = String(r || "").replace(/^0x/, "");
        if (d.length >= 192) { self.total = Number(BigInt("0x" + wordAt(d, 2))); self.render(); }
        var last = parseInt(wordAt(d, 1) || "0", 16) || 0;
        if (self.hi) return last > self.hi ? newer(last) : undefined;
        if (!last) { self.next = 0; return; }
        self.hi = last; self.next = last; // nothing read yet: (last, last] is empty
        return older();
      })
      : Promise.resolve().then(older);
    this.reading = start.then(function () {
      self.reading = null; self.loaded = true; self.render();
    }, function (e) {
      self.reading = null;
      var msg = String((e && e.message) || e).toLowerCase();
      if (!self.loaded) { self.head.textContent = "unavailable"; self.say("unable to read notes: " + msg, true); }
      else if (phase === "newer") self.say("unable to read new notes: " + msg, true);
      else self.pageError = "unable to read older notes: " + msg;
      self.render();
    });
    this.render();
    return this.reading;
  };
  // "all N notes": keep reading older pages until the history is complete or a read fails.
  Thread.prototype.loadAll = function () {
    var self = this;
    this.wantAll = true;
    if (this.walking) return;
    this.walking = true;
    (function more() {
      if (!self.next || self.pageError) { self.walking = false; self.render(); return; }
      self.load(false).then(more);
    })();
  };

  Thread.prototype.say = function (msg, error) {
    this.status.textContent = msg || "";
    this.status.className = "sn-status sn-small" + (error ? " sn-err" : "");
  };
  // "posted · tx ↗": the link is built from a checked hash, never from note text.
  Thread.prototype.fill = function (p, text, hash, error) {
    p.textContent = text;
    p.className = "sn-status sn-small" + (error ? " sn-err" : "");
    if (hash && /^0x[0-9a-fA-F]{64}$/.test(hash) && /^https:\/\//.test(CONFIG.explorer)) {
      p.appendChild(document.createTextNode(" · "));
      var a = el("a", null, "tx ↗"); a.href = CONFIG.explorer + "/tx/" + hash; a.target = "_blank"; a.rel = "noopener";
      p.appendChild(a);
    }
  };
  Thread.prototype.show = function (at, text, hash, error) {
    if (at === "compose") { this.flash = null; this.fill(this.status, text, hash, error); return; }
    this.say("");
    this.flash = { at: at, text: text, hash: hash, error: error };
    var p = this.list.querySelector('[data-sn-flash="' + at + '"]');
    if (p) this.fill(p, text, hash, error); else this.render();
  };

  // Block times for "2h ago", read once per block and written in place. Each block is asked once (a failed
  // read is not retried, so this cannot loop); blocks added while a batch is in flight get the next batch.
  Thread.prototype.loadTimes = function () {
    var self = this, need = [];
    this.timeAsked = this.timeAsked || {};
    if (this.timing) return;
    this.notes.forEach(function (n) { if (!self.times[n.block] && !self.timeAsked[n.block] && need.indexOf(n.block) < 0) need.push(n.block); });
    if (!need.length) return;
    this.timing = true;
    need.forEach(function (b) { self.timeAsked[b] = 1; });
    Promise.all(need.map(function (b) {
      return self.call("eth_getBlockByNumber", ["0x" + b.toString(16), false]).then(function (blk) { if (blk) self.times[b] = parseInt(blk.timestamp, 16); }, function () {});
    })).then(function () { self.timing = false; self.fillTimes(); self.save(); self.loadTimes(); });
  };
  Thread.prototype.fillTimes = function () {
    var spans = this.list.querySelectorAll("[data-sn-block]");
    for (var i = 0; i < spans.length; i++) { var t = this.times[spans[i].getAttribute("data-sn-block")]; if (t) spans[i].textContent = ago(t); }
  };
  Thread.prototype.fillNames = function () {
    var spans = this.list.querySelectorAll("[data-sn-addr]");
    Array.prototype.forEach.call(spans, function (s) {
      var a = s.getAttribute("data-sn-addr");
      if (names[a]) { s.textContent = names[a]; return; }
      if (names[a] === null) return;
      ensName(a).then(function (n) { if (n) s.textContent = n; });
    });
  };

  Thread.prototype.render = function () {
    var self = this, acct = this.account;
    var byId = {}, likes = {}, liked = {}, hidden = {}, top = [], replies = {};
    this.notes.forEach(function (n) { byId[n.id] = n; });
    this.notes.forEach(function (n) {
      if (n.kind === 1 && n.parent !== ZERO) { (likes[n.parent] = likes[n.parent] || {})[n.author] = 1; if (n.author === acct) liked[n.parent] = 1; }
      // A hide counts only when it comes from the author of the note it names.
      if (n.kind === 2 && byId[n.parent] && byId[n.parent].author === n.author) hidden[n.parent] = 1;
    });
    this.notes.slice().sort(function (a, b) { return a.block - b.block || a.logIndex - b.logIndex; }).forEach(function (n) {
      if (n.kind !== 0 || hidden[n.id]) return;
      // Nest only under a parent that is shown; a reply to a hidden or unloaded note stays at the top.
      var p = n.parent !== ZERO ? byId[n.parent] : null;
      if (p && p.kind === 0 && !hidden[p.id]) (replies[n.parent] = replies[n.parent] || []).push(n); else top.push(n);
    });
    top.reverse();
    var visible = this.notes.filter(function (n) { return n.kind === 0 && !hidden[n.id]; }).length;
    var complete = this.loaded && !this.next && !this.reading;
    // Until the history is read, the contract's count less the hides read so far; then the notes shown.
    var count = complete || this.total == null ? visible : Math.max(visible, this.total - Object.keys(hidden).length);
    if (this.loaded || this.total != null) {
      var kind = kindOf(this.target, acct);
      this.head.textContent = group(count) + " about " + (this.name || (kind ? "this " + kind : this.target));
    }
    // Keep reply drafts and focus across the redraw.
    var ae = document.activeElement, focused = null;
    if (ae && (this.list.contains(ae) || this.paging.contains(ae))) focused = ae.getAttribute("data-sn-for") || ae.getAttribute("data-sn-key");

    function item(n, depth) {
      var li = el("li", "sn-note");
      var who = el("div", "sn-who");
      who.appendChild(mark(n.author));
      var nm = el("span", "sn-name", names[n.author] || short(n.author)); nm.title = n.author; nm.setAttribute("data-sn-addr", n.author);
      who.appendChild(nm);
      var when = el("span", "sn-time sn-small", self.times[n.block] ? ago(self.times[n.block]) : "…");
      when.title = "block " + n.block; when.setAttribute("data-sn-block", String(n.block));
      who.appendChild(when);
      li.appendChild(who);
      li.appendChild(el("p", "sn-text", n.text));

      var bar = el("div", "sn-bar"), left = el("div"), right = el("div");
      var kids = replies[n.id] || [], lc = Object.keys(likes[n.id] || {}).length;
      var rb = el("button", "sn-act"); rb.type = "button"; rb.setAttribute("data-sn-key", n.id + ":reply");
      rb.appendChild(icon(BUBBLE)); if (kids.length) rb.appendChild(el("span", null, group(kids.length)));
      rb.setAttribute("aria-label", "reply" + (kids.length ? ", " + kids.length + (kids.length === 1 ? " reply" : " replies") : ""));
      rb.setAttribute("aria-expanded", self.open === n.id ? "true" : "false");
      rb.onclick = function () {
        self.open = self.open === n.id ? null : n.id; self.flash = null; self.render();
        var t = self.open && self.list.querySelector('[data-sn-for="' + self.open + '"]'); if (t) t.focus();
      };
      left.appendChild(rb);
      var hb = el("button", "sn-act"); hb.type = "button"; hb.setAttribute("data-sn-key", n.id + ":like");
      hb.appendChild(icon(HEART)); if (lc) hb.appendChild(el("span", null, group(lc)));
      hb.setAttribute("aria-label", "like" + (lc ? ", " + lc + (lc === 1 ? " like" : " likes") : ""));
      hb.setAttribute("aria-pressed", liked[n.id] ? "true" : "false");
      if (liked[n.id] || self.pending[n.id + ":1"]) hb.disabled = true;
      hb.onclick = function () { self.send("", n.id, 1, hb, null, null, n.id); };
      left.appendChild(hb);
      if (acct && acct === n.author) {
        var hide = el("button", "sn-act sn-quiet", "hide"); hide.type = "button"; hide.setAttribute("data-sn-key", n.id + ":hide");
        if (self.pending[n.id + ":2"]) hide.disabled = true;
        hide.onclick = function () { self.send("", n.id, 2, hide, n.author, null, n.id); };
        right.appendChild(hide);
      }
      if (/^https:\/\//.test(CONFIG.explorer) && /^0x[0-9a-fA-F]{64}$/.test(n.tx)) {
        var tx = el("a", "sn-act sn-quiet", "tx ↗"); tx.href = CONFIG.explorer + "/tx/" + n.tx; tx.target = "_blank"; tx.rel = "noopener";
        right.appendChild(tx);
      }
      bar.appendChild(left); bar.appendChild(right);
      li.appendChild(bar);
      if (self.flash && self.flash.at === n.id) {
        var fp = el("p", "sn-status sn-small"); fp.setAttribute("role", "status"); fp.setAttribute("data-sn-flash", n.id);
        self.fill(fp, self.flash.text, self.flash.hash, self.flash.error); li.appendChild(fp);
      }
      if (self.open === n.id) li.appendChild(self.compose(n));
      var under = nest[n.id] || [];
      if (under.length) {
        var ol = el("ol", depth >= 4 ? "sn-replies sn-flat" : "sn-replies");
        under.forEach(function (r) { ol.appendChild(item(r, depth + 1)); });
        li.appendChild(ol);
      }
      return li;
    }
    this.list.textContent = "";
    // Collapsed (data-limit): the `limit` newest visible notes by block and log index, replies included.
    // A picked reply sits under its parent when the parent is picked too, else it is a row of its own.
    var nest = replies, shown = top, preview = this.limit && !this.expanded, picked = [];
    if (preview) {
      var pick = {}; nest = {}; shown = [];
      picked = this.notes.filter(function (n) { return n.kind === 0 && !hidden[n.id]; })
        .sort(function (a, b) { return b.block - a.block || b.logIndex - a.logIndex; }).slice(0, this.limit);
      picked.forEach(function (n) { pick[n.id] = 1; });
      picked.slice().reverse().forEach(function (n) {
        if (n.parent !== ZERO && pick[n.parent]) (nest[n.parent] = nest[n.parent] || []).push(n); else shown.push(n);
      });
      shown.reverse();
    }
    shown.forEach(function (n) { self.list.appendChild(item(n, 0)); });
    if (this.loaded && !top.length) this.list.appendChild(el("li", "sn-empty sn-small", this.next ? "no visible notes in this batch." : "no notes yet. the first one starts the thread."));
    this.paging.textContent = "";
    var more = null, older = this.loaded && this.next && count > visible;
    if (preview && (picked.length < visible || older)) {
      more = el("button", null, "all " + group(count) + " notes ↓");
      more.onclick = function () {
        self.expanded = true; self.render();
        // Focus moves to the first note the preview did not show.
        var keys = self.list.querySelectorAll("[data-sn-key$=':reply']");
        for (var i = 0; i < keys.length; i++) {
          var nid = keys[i].getAttribute("data-sn-key").split(":")[0];
          if (!picked.some(function (n) { return n.id === nid; })) { keys[i].focus(); break; }
        }
        self.loadAll();
      };
    } else if (this.loaded && this.next && this.pageError) {
      more = el("button", null, "retry older notes ↓");
      more.onclick = function () { self.pageError = null; if (self.wantAll) self.loadAll(); else self.load(false); };
    } else if (this.loaded && this.next && (this.reading || this.walking)) {
      more = el("button", null, "reading… " + group(visible) + " of " + group(count) + " notes");
      more.disabled = true;
    } else if (this.loaded && this.next) {
      more = el("button", null, "show older notes ↓");
      more.onclick = function () { self.load(false); };
    }
    if (more) { more.type = "button"; more.setAttribute("data-sn-key", "more"); this.paging.appendChild(more); }
    if (this.pageError && this.loaded) { var pe = el("p", "sn-status sn-small sn-err", this.pageError); pe.setAttribute("role", "status"); this.paging.appendChild(pe); }
    if (focused) {
      var f = this.list.querySelector('[data-sn-for="' + focused + '"]') || this.root.querySelector('[data-sn-key="' + focused + '"]');
      if (f && !f.disabled) f.focus();
    }
    this.loadTimes();
    this.fillTimes();
    this.fillNames();
  };

  // The post box, or a smaller reply box under a note.
  Thread.prototype.compose = function (parent) {
    var self = this;
    var form = el("form", parent ? "sn-box sn-reply" : "sn-box");
    var id = "sn-" + Math.random().toString(36).slice(2);
    var label = el("label", null, parent ? "reply to " + (names[parent.author] || short(parent.author)) : "write a note about " + (this.name || this.target));
    label.htmlFor = id;
    label.className = "sn-label sn-vh";
    var ta = el("textarea"); ta.id = id; ta.placeholder = parent ? "write a reply" : "write a note"; ta.rows = parent ? 2 : 3;
    ta.setAttribute("data-sn-for", parent ? parent.id : "top");
    if (parent && this.drafts[parent.id]) ta.value = this.drafts[parent.id];
    var row = el("div", "sn-row");
    var counter = el("span", "sn-small"); counter.setAttribute("aria-live", "polite");
    var btn = el("button", "sn-go", parent ? "reply" : "post note"); btn.type = "submit";
    if (this.pending[(parent ? parent.id : "compose") + ":0"]) btn.disabled = true;
    row.appendChild(counter); row.appendChild(btn);
    form.appendChild(label); form.appendChild(ta); form.appendChild(row);
    function count() {
      var b = utf8(ta.value).length;
      counter.textContent = group(b) + " / " + group(MAX_BYTES) + " bytes";
      counter.classList.toggle("sn-over", b > MAX_BYTES);
      if (parent) self.drafts[parent.id] = ta.value;
    }
    ta.oninput = count; count();
    if (!parent) {
      this.costLine = el("p", "sn-cost sn-small", "posting costs gas · public forever");
      form.appendChild(this.costLine);
      var st = el("p", "sn-status sn-small"); st.setAttribute("role", "status"); form.appendChild(st);
    }
    form.onsubmit = function (e) {
      e.preventDefault();
      var msg = !ta.value.trim() ? "write something first." : utf8(ta.value).length > MAX_BYTES ? "a note holds up to 4,000 bytes." : "";
      if (msg) { self.show(parent ? parent.id : "compose", msg, null, true); ta.focus(); return; }
      var sent = ta.value;
      self.send(sent, parent ? parent.id : ZERO, 0, btn, null, function () {
        if (ta.value === sent) { ta.value = ""; count(); }
        if (parent) { delete self.drafts[parent.id]; self.open = null; }
      }, parent ? parent.id : "compose");
    };
    return form;
  };

  // Asks the wallet to send post(text, target, parent, kind) to this contract (no ether, no
  // approvals, no signatures), then reports what the receipt shows.
  // A hide passes the note's author: the wallet's account must be that author before anything is sent.
  Thread.prototype.send = function (text, parent, kind, btn, author, onPosted, at) {
    var self = this, eth = wallet();
    var mine = ++this.seq;
    if (!eth) { this.show(at, "posting needs a browser wallet. open this page in a wallet app's browser. reading works without one.", null, true); return; }
    var chainHex = "0x" + CONFIG.chainId.toString(16);
    // One request per note and action at a time: the control stays disabled across redraws until it ends.
    var key = at + ":" + kind;
    if (this.pending[key]) return;
    this.pending[key] = 1;
    btn.__sending = true; btn.disabled = true;
    function ensureChain() {
      return eth.request({ method: "eth_chainId" }).then(function (c) {
        if (parseInt(c, 16) === CONFIG.chainId) return;
        return eth.request({ method: "wallet_switchEthereumChain", params: [{ chainId: chainHex }] }).catch(function (e) {
          if (e && (e.code === 4902 || /unrecognized|unknown chain/i.test(e.message || "")) && CONFIG.addChain)
            return eth.request({ method: "wallet_addEthereumChain", params: [CONFIG.addChain] }).then(function () {
              return eth.request({ method: "wallet_switchEthereumChain", params: [{ chainId: chainHex }] });
            });
          throw e;
        });
      });
    }
    this.show(at, "open your wallet to continue.", null, false);
    eth.request({ method: "eth_requestAccounts" }).then(function (accs) {
      var a = (accs && accs[0] || "").toLowerCase();
      if (a !== self.account) { self.account = a || null; }
      if (author && a !== author) throw new Error("the wallet's account " + short(a || "0x0000000000") + " did not write this note, so it cannot hide it");
      return ensureChain();
    }).then(function () {
      if (mine === self.seq) self.show(at, "confirm in your wallet.", null, false);
      return eth.request({ method: "eth_sendTransaction", params: [{ from: self.account, to: CONFIG.address, data: encodePost(text, self.target, parent, kind) }] });
    }).then(function (hash) {
      if (mine === self.seq) self.show(at, "waiting for the block…", hash, false);
      return new Promise(function (res, rej) {
        var tries = 0;
        (function poll() {
          self.call("eth_getTransactionReceipt", [hash], { recent: true }).then(function (r) {
            if (r) return res(r);
            if (++tries > 100) return rej(new Error("no receipt yet for " + hash + ". check the explorer."));
            setTimeout(poll, 3000);
          }, rej);
        })();
      });
    }).then(function (r) {
      var note = (r.logs || []).filter(function (l) { return l.address.toLowerCase() === CONFIG.address.toLowerCase() && l.topics[0] === TOPIC; })[0];
      var block = parseInt(r.blockNumber, 16);
      var failed = r.status !== "0x1" ? "the transaction failed in block " + block + ". nothing was posted."
        : !note ? "the transaction was included in block " + block + " but posted no note." : "";
      if (!failed && onPosted) onPosted();
      // A hidden note leaves the list, so its result shows under the post box.
      var where = kind === 2 && !failed ? "compose" : at;
      return self.load(true).then(function () {
        if (mine !== self.seq && failed) return;
        self.show(where, failed || (kind === 1 ? "liked" : kind === 2 ? "hidden" : "posted"), r.transactionHash, !!failed);
      });
    }).catch(function (e) {
      if (mine !== self.seq) return;
      self.show(at, e && e.code === 4001 ? "you rejected the request in your wallet. nothing was sent." : "unable to post: " + String((e && e.message) || e).toLowerCase(), null, true);
    }).then(function () {
      delete self.pending[key];
      btn.__sending = false;
      if (btn.isConnected) btn.disabled = false;
      if (at !== "compose") self.render();
    });
  };

  function init() {
    var nodes = document.querySelectorAll("[data-sidenotes]");
    for (var i = 0; i < nodes.length; i++) if (!nodes[i].__sidenotes) nodes[i].__sidenotes = new Thread(nodes[i]);
  }
  window.Sidenotes = {
    init: init, keccak: function (s) { return keccak(utf8(s)); }, encodePost: encodePost, decodeNote: decodeNote, config: CONFIG,
    topic: TOPIC, call: pub, blockNotes: function (block, targetHash) { return blockNotes(CONFIG.rpcUrls, block, targetHash || null); }, name: ensName, mark: mark, ago: ago, short: short, kindOf: kindOf, costText: costText,
  };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init); else init();
})();
