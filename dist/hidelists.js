/*! hidelists.js v1. Load before sidenotes.js.
 * Settings on this script tag are data-lists, data-tokens, data-show and data-fallback.
 * data-lists mixes list file URLs and IMD heartbeat ids (a heartbeat whose brief starts "hidelist:").
 * check(ref, author, block[, emitter]) returns a Promise for {action, reason}.
 * line(answers) formats counts. drawRuns(host) displays each scheduled list with a link to its runs.
 */
(function (G) {
  "use strict";
  var VERSION = 1;
  // Public Ethereum nodes, in order. The first two serve old blocks to a browser; publicnode and drpc
  // (which refuse archive reads with 403 and rate-limit with 429) are later fallbacks.
  var RPCS = ["https://rpc.mevblocker.io", "https://rpc.flashbots.net", "https://ethereum-rpc.publicnode.com", "https://eth.drpc.org"];
  var SCHEDULES = "https://api.imd.fun/schedules/";
  var HEARTBEATS = "https://explorer.imd.fun/heartbeats/";
  var RAW = "https://raw.githubusercontent.com/Identity-md/research/main/jobs/";
  var WAIT = 12000; // a list that cannot be read in this time falls back (data-fallback)
  var NEWEST = 7;   // a heartbeat list is the union of its 7 newest valid runs
  var SIDENOTES = "0x6225e2eacdf209fa4c28c14e645135176b805898";
  var REASONS = ["threat", "doxxing", "scam", "illegal", "spam"];
  var MODES = ["all", "holders-first", "holders-only"];
  var UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  var ADDR = /^0x[0-9a-f]{40}$/;
  var NO_WAY_IN = "hidelists: sidenotes.js gives no way in here, so this thread is not filtered.";

  // ---- Settings from this script's own tag ----
  var doc = G.document;
  var me = doc && doc.currentScript;
  function attr(name) { return me && me.getAttribute ? (me.getAttribute(name) || "") : ""; }
  function splitList(s) { return String(s || "").split(",").map(function (x) { return x.trim(); }).filter(Boolean); }
  function parseTokens(s) {
    var out = [];
    splitList(s).forEach(function (part) {
      var m = /^(0x[0-9a-fA-F]{40})(?:\s*:\s*(\d+))?$/.exec(part);
      if (m) out.push({ contract: m[1].toLowerCase(), min: m[2] ? BigInt(m[2]) : BigInt(0) });
    });
    return out;
  }
  var showAttr = attr("data-show").trim().toLowerCase();
  var settings = {
    lists: splitList(attr("data-lists")),
    tokens: parseTokens(attr("data-tokens")),
    show: MODES.indexOf(showAttr) >= 0 ? showAttr : "all",
    fallback: attr("data-fallback").trim().toLowerCase() === "hold" ? "hold" : "show",
  };

  // ---- Lists ----
  var loaded = null; // Promise<{lists: [...], skipped: [url]}>
  var state = { lists: [], skipped: [] };
  function str(v) { return v == null ? "" : String(v); }
  function chainOf(v) { var m = /(\d+)$/.exec(str(v).trim()); return m ? m[1] : ""; }
  function normList(url, j) {
    if (!j || typeof j !== "object" || j.hidelists !== 1 || !Array.isArray(j.entries)) return null;
    var sources = (Array.isArray(j.sources) ? j.sources : []).filter(function (s) { return s && typeof s === "object"; }).map(function (s) {
      var c = Number(s.checked);
      return { kind: str(s.kind), chain: chainOf(s.chain), contract: str(s.contract).toLowerCase(), checked: s.checked != null && Number.isSafeInteger(c) && c >= 0 ? c : -1 };
    });
    var hides = Object.create(null);
    j.entries.forEach(function (e) {
      if (!e || typeof e !== "object" || e.action !== "hide" || REASONS.indexOf(e.reason) < 0) return;
      var ref = str(e.ref).trim().toLowerCase();
      if (ref && !hides[ref]) hides[ref] = e.reason;
    });
    var sched = str(j.schedule).trim();
    return { url: url, name: str(j.name) || url, policy: str(j.policy), made: j.made, schedule: UUID.test(sched) ? sched.toLowerCase() : "", sources: sources, hides: hides };
  }
  // ---- Heartbeats: a list is a repeating IMD report job ----
  // A heartbeat is a list when its action is job.open and the first line of its objective starts
  // with "hidelist:". The rest of that line is the list's name. Returns null for any other heartbeat.
  function heartbeatInfo(s) {
    if (!s || typeof s !== "object" || s.action !== "job.open" || !s.input || typeof s.input.objective !== "string") return null;
    var brief = s.input.objective, first = brief.split(/\r?\n/)[0];
    if (first.slice(0, 9).toLowerCase() !== "hidelist:") return null;
    // The policy is the text after "policy." on its line, or, for a heading on its own line,
    // the next line that is not empty.
    var policy = "", lines = brief.split(/\r?\n/);
    for (var i = 0; i < lines.length; i++) {
      var m = /^\s*policy\.\s*(.*)$/i.exec(lines[i]);
      if (!m) continue;
      policy = m[1].trim();
      for (var k = i + 1; !policy && k < lines.length; k++) policy = lines[k].trim();
      break;
    }
    return { id: str(s.id).toLowerCase(), name: first.slice(9).trim() || "unnamed list", policy: policy, brief: brief };
  }
  // A deadline that works in every browser: a plain timer, plus an AbortController (where there is
  // one) that cancels the fetches still running when the deadline passes or the read settles.
  function deadline(ms) {
    var ctl = G.AbortController ? new G.AbortController() : null, timer = null;
    var d = { signal: ctl ? ctl.signal : null, done: false };
    function stop() {
      d.done = true;
      if (timer != null && G.clearTimeout) G.clearTimeout(timer);
      if (ctl) { try { ctl.abort(); } catch (e) { /* already aborted */ } }
    }
    var expired = new Promise(function (_, no) {
      if (!G.setTimeout) return;
      timer = G.setTimeout(function () { stop(); no(new Error("timeout")); }, ms);
      if (timer && timer.unref) timer.unref();
    });
    expired.catch(function () {});
    d.race = function (p) { return Promise.race([p, expired]).finally(stop); };
    return d;
  }
  function opts(signal) { return signal ? { cache: "no-cache", signal: signal } : { cache: "no-cache" }; }
  function getJSON(url, signal) {
    return Promise.resolve().then(function () { return G.fetch(url, opts(signal)); })
      .then(function (r) { if (!r.ok) { var e = new Error("HTTP " + r.status); e.status = r.status; throw e; } return r.json(); });
  }
  // SHA-256 in this browser, or null. Without it (crypto.subtle exists only in secure contexts, so a
  // page served over plain HTTP has none) no run can be verified, and a heartbeat list is unreadable.
  function canVerify() {
    var subtle = G.crypto && G.crypto.subtle;
    return subtle && typeof subtle.digest === "function" ? subtle : null;
  }
  function hex(buf) { return Array.from(new Uint8Array(buf), function (b) { return b.toString(16).padStart(2, "0"); }).join(""); }
  // The json block a run's report ends with: the last fenced block marked json. Fences are whole
  // Markdown lines (``` or ~~~, closed by the same character at least as long), so backticks inside
  // the JSON, such as in a list's name, stay part of the JSON.
  function lastJsonBlock(text) {
    var fence = null, info = "", body = [], last = null;
    String(text).split(/\r?\n/).forEach(function (l) {
      if (!fence) {
        var m = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(l);
        if (m && !(m[1][0] === "`" && m[2].indexOf("`") >= 0)) { fence = m[1]; info = m[2].trim().toLowerCase(); body = []; }
        return;
      }
      var c = /^ {0,3}(`{3,}|~{3,})\s*$/.exec(l);
      if (c && c[1][0] === fence[0] && c[1].length >= fence.length) {
        if (/^json(\s|$)/.test(info)) last = body.join("\n");
        fence = null;
        return;
      }
      body.push(l);
    });
    if (last == null) throw new Error("no json block");
    return JSON.parse(last);
  }
  // A run's block must be list format v1 as documented: hidelists 1, a name, entries, and sources
  // that each have kind, chain, contract and checked. Every entry must be a documented ref with
  // action "hide" and one of the five reasons; an empty entries array is valid. A block with any
  // malformed entry is invalid as a whole, so it cannot take one of the 7 places. (List files keep
  // the older, looser reading.)
  var V1_REF = /^eip155:(?:1:0x[0-9a-f]{40}\/0x[0-9a-f]{64}|\d+:tx:0x[0-9a-f]{64}#\d+)$/i;
  function isEntry(e) {
    return !!e && typeof e === "object" && !Array.isArray(e) && typeof e.ref === "string" && V1_REF.test(e.ref.trim()) &&
      e.action === "hide" && REASONS.indexOf(e.reason) >= 0;
  }
  function isV1(j) {
    if (!j || typeof j !== "object" || Array.isArray(j) || j.hidelists !== 1) return false;
    if (typeof j.name !== "string" || !j.name.trim() || !Array.isArray(j.entries) || !j.entries.every(isEntry)) return false;
    return Array.isArray(j.sources) && j.sources.length > 0 && j.sources.every(function (s) {
      if (!s || typeof s !== "object") return false;
      var c = typeof s.checked === "number" || (typeof s.checked === "string" && /^\d+$/.test(s.checked)) ? Number(s.checked) : -1;
      return typeof s.kind === "string" && s.kind.trim() !== "" &&
        ((typeof s.chain === "number" && Number.isSafeInteger(s.chain) && s.chain > 0) || (typeof s.chain === "string" && /^(eip155:)?[1-9]\d*$/.test(s.chain.trim()))) &&
        typeof s.contract === "string" && ADDR.test(s.contract.toLowerCase()) && Number.isSafeInteger(c) && c >= 0;
    });
  }
  // One run: its manifest names a "report" artifact with a sha-256. The report's bytes must match it
  // and its last json block must parse as list format v1. Resolves {status: "valid"|"invalid"|"missing"|"error"}.
  function readRun(job, signal) {
    var base = RAW + job + "/";
    return getJSON(base + "_identitymd/manifest.json", signal).then(function (m) {
      var a = m && Array.isArray(m.artifacts) ? m.artifacts.filter(function (x) { return x && x.name === "report"; })[0] : null;
      var path = a && str(a.path).replace(/^\/+/, "");
      if (!a || !/^[\w.\/-]+$/.test(path) || path.split("/").indexOf("..") >= 0 || !/^[0-9a-f]{64}$/i.test(str(a.hash))) return { status: "invalid", job: job };
      var subtle = canVerify();
      if (!subtle) throw new Error("sha-256 unavailable"); // cannot verify: not the same as invalid
      return Promise.resolve().then(function () { return G.fetch(base + "files/" + path, opts(signal)); }).then(function (r) {
        if (r.status === 404) return { status: "missing", job: job };
        if (!r.ok) throw new Error("HTTP " + r.status);
        return r.arrayBuffer().then(function (buf) {
          return subtle.digest("SHA-256", buf).then(function (d) {
            var report = base + "files/" + path;
            if (hex(d) !== str(a.hash).toLowerCase()) return { status: "invalid", job: job, report: report, why: "its sha-256 does not match the manifest" };
            var j = null;
            try { j = lastJsonBlock(new G.TextDecoder().decode(buf)); } catch (e) { j = null; }
            if (j == null) return { status: "invalid", job: job, report: report, why: "it has no JSON block that parses" };
            var list = isV1(j) ? normList(job, j) : null;
            return list ? { status: "valid", job: job, list: list, report: report } : { status: "invalid", job: job, report: report, why: "its JSON block is not list format v1" };
          });
        });
      });
    }).catch(function (e) { return { status: e && e.status === 404 ? "missing" : "error", job: job }; });
  }
  var beats = {};
  var RETRY = 1500; // a run that failed in transit is read again after this, until the deadline
  // Settles as soon as the 7 newest valid runs are known: every run newer than the 7th valid one has
  // been read (valid, invalid or missing). Older runs still being read cannot change the list and are
  // not waited for. A run that failed in transit is retried; while one that could still count has
  // not been read, the list is not settled, and the deadline makes the whole list unreadable.
  function newestValid(runs, d) {
    return new Promise(function (resolve) {
      var outs = runs.map(function () { return null; }), settled = false;
      function evaluate() {
        if (settled) return;
        var valid = [], i;
        for (i = 0; i < outs.length && valid.length < NEWEST; i++) {
          if (!outs[i] || outs[i].status === "error") return;
          if (outs[i].status === "valid") valid.push(outs[i]);
        }
        settled = true;
        resolve({ valid: valid, outs: outs.slice(0, i) });
      }
      runs.forEach(function (job, i) {
        (function attempt() {
          if (settled || d.done) return;
          readRun(job, d.signal).then(function (o) {
            outs[i] = o;
            evaluate();
            if (o.status === "error" && !settled && !d.done && G.setTimeout) G.setTimeout(attempt, RETRY);
          });
        })();
      });
      evaluate();
    });
  }
  // Reads a heartbeat list: its schedule, then the union of its 7 newest valid runs, all within one
  // 12 second deadline. "checked" is the highest any of them reached. Unfinished, missing and
  // invalid runs are skipped. The result also names the newest published report, counted or not.
  // Each heartbeat list's merged result is remembered for 10 minutes in sessionStorage, keyed by
  // its id, so the next page load in this tab reads it instead of the 7 newest runs again (about 15
  // requests per list). Storage can be missing, full or refused: every use is inside try/catch, with
  // an in-memory copy as the fallback. A stale or unreadable copy is ignored. File lists are not kept.
  var KEEP = 10 * 60 * 1000, KEY = "hidelists:heartbeat:", kept = Object.create(null);
  function keepList(id, l) {
    var rec = { at: Date.now(), list: l };
    kept[id] = rec;
    try { G.sessionStorage.setItem(KEY + id, JSON.stringify(rec)); } catch (e) { /* the in-memory copy stays */ }
  }
  function keptList(id) {
    var rec = null;
    try { var raw = G.sessionStorage.getItem(KEY + id); if (raw) rec = JSON.parse(raw); } catch (e) { rec = null; }
    if (!usable(id, rec)) rec = kept[id];
    if (!usable(id, rec)) return null;
    var l = rec.list, hides = Object.create(null);
    Object.keys(l.hides).forEach(function (ref) {
      if (REASONS.indexOf(l.hides[ref]) >= 0) hides[ref] = l.hides[ref];
    });
    var sources = l.sources.filter(function (src) {
      return src && typeof src === "object" && typeof src.kind === "string" && typeof src.chain === "string" &&
        typeof src.contract === "string" && typeof src.checked === "number" && Number.isSafeInteger(src.checked);
    });
    return Object.assign({}, l, { hides: hides, sources: sources });
  }
  function usable(id, rec) {
    if (!rec || typeof rec !== "object" || typeof rec.at !== "number") return false;
    var age = Date.now() - rec.at, l = rec.list;
    return age >= 0 && age < KEEP && !!l && typeof l === "object" && l.url === id && l.heartbeat === true &&
      !!l.hides && typeof l.hides === "object" && Array.isArray(l.sources) && Array.isArray(l.runs) && Array.isArray(l.used);
  }
  // `fresh` (optional) skips the remembered copy: the page passes it when a list has run since.
  function heartbeat(id, fresh) {
    id = str(id).trim().toLowerCase();
    if (fresh) { delete beats[id]; delete kept[id]; try { G.sessionStorage.removeItem(KEY + id); } catch (e) { /* none kept */ } }
    if (!beats[id]) {
      var hit = keptList(id);
      if (hit) beats[id] = Promise.resolve(hit);
    }
    if (!beats[id] && !canVerify()) {
      // Unreadable, not empty: data-fallback decides (hold holds every note, show skips the list).
      var no = Promise.reject(new Error("sha-256 unavailable: reports cannot be verified"));
      no.catch(function () {});
      return no;
    }
    if (!beats[id]) {
      var d = deadline(WAIT);
      beats[id] = d.race(getJSON(SCHEDULES + id, d.signal).then(function (s) {
        var info = heartbeatInfo(s);
        if (!info) throw new Error("not a list");
        var runs = (Array.isArray(s.latest) ? s.latest : []).filter(function (r) { return r && r.result && UUID.test(str(r.result.id)); })
          .slice().sort(function (a, b) { return (Number(b.seq) || 0) - (Number(a.seq) || 0); })
          .map(function (r) { return str(r.result.id).toLowerCase(); });
        return newestValid(runs, d).then(function (u) {
          var valid = u.valid, hides = Object.create(null), sources = {};
          valid.forEach(function (o) {
            Object.keys(o.list.hides).forEach(function (ref) { if (!hides[ref]) hides[ref] = o.list.hides[ref]; });
            o.list.sources.forEach(function (src) {
              var k = src.kind + "|" + src.chain + "|" + src.contract;
              if (!sources[k] || src.checked > sources[k].checked) sources[k] = src;
            });
          });
          var published = u.outs.filter(function (o) { return o.report; })[0] || null;
          var left = s.runs && typeof s.runs === "object" ? s.runs.remaining : null;
          return {
            url: id, name: info.name, policy: info.policy, brief: info.brief, made: s.lastRunAt || null, schedule: id, heartbeat: true,
            sources: Object.keys(sources).map(function (k) { return sources[k]; }), hides: hides,
            runs: u.outs, used: valid.map(function (o) { return o.job; }), report: valid.length ? valid[0].report : "",
            newest: published ? { job: published.job, report: published.report, counted: published.status === "valid", why: published.why || "" } : null,
            remaining: typeof left === "number" && Number.isSafeInteger(left) && left >= 0 ? left : null,
            detail: s,
          };
        });
      }).then(function (l) { keepList(id, l); return l; }));
      beats[id].catch(function () { delete beats[id]; });
    }
    return beats[id];
  }
  // A list that is not read within WAIT counts as unreadable; data-fallback decides what happens then.
  // Each list has one deadline (a plain timer) that bounds all of its reads together, even a stalled body.
  function load() {
    if (loaded) return loaded;
    loaded = Promise.all(settings.lists.map(function (url) {
      var read;
      if (UUID.test(url)) read = heartbeat(url);
      else {
        var d = deadline(WAIT);
        read = d.race(getJSON(url, d.signal).then(function (j) { return normList(url, j); }));
      }
      return read.catch(function () { return null; })
        .then(function (l) { return { url: url, list: l }; });
    })).then(function (rs) {
      state = { lists: [], skipped: [] };
      rs.forEach(function (r) { if (r.list) state.lists.push(r.list); else state.skipped.push(r.url); });
      return state;
    });
    return loaded;
  }

  // ---- Refs ----
  // eip155:1:<contract>/<note id>  or  eip155:<chain>:tx:<hash>#<log index>
  function parseRef(ref, contract) {
    ref = str(ref).trim().toLowerCase();
    var m = /^eip155:(\d+):tx:(0x[0-9a-f]{64})#(\d+)$/.exec(ref);
    if (m) return { ref, kind: "events", chain: m[1], tx: m[2], index: Number(m[3]), contract: str(contract).trim().toLowerCase() };
    m = /^eip155:(\d+):(0x[0-9a-f]{40})\/(.+)$/.exec(ref);
    return m ? { ref, kind: "sidenotes", chain: m[1], contract: m[2] } : { ref };
  }

  // An event ref contains no address. Look up the exact Ethereum log only if
  // a review could apply. Other chains need a caller-supplied emitter.
  function reviewed(lists, p, block) {
    const b = Number(block);
    if (!p.chain || block == null || !Number.isSafeInteger(b) || b < 0) return false;
    const sources = lists.flatMap(l => l.sources).filter(s =>
      s.kind === p.kind && s.chain === p.chain && s.checked >= b && ADDR.test(s.contract));
    if (!sources.length) return false;
    const matches = address => sources.some(s => s.contract === address);
    if (p.contract) return matches(p.contract);
    if (!p.tx || p.chain !== "1" || !Number.isSafeInteger(p.index)) return false;
    return rpc("eth_getTransactionReceipt", [p.tx], receipt => {
      if (str(receipt.transactionHash).toLowerCase() !== p.tx || Number(receipt.blockNumber) !== b)
        throw new Error("Wrong receipt");
      const log = receipt.logs.find(l => !l.removed && l.logIndex != null && Number(l.logIndex) === p.index);
      if (!log || !ADDR.test(str(log.address).toLowerCase())) throw new Error("Missing event");
      return matches(log.address.toLowerCase());
    }).catch(() => false);
  }

  // A slow provider must not hold up the next one, even during JSON decoding. Any refusal (403, 429,
  // 400 such as a range limit, another non-2xx status, a body that is not JSON, or a JSON-RPC error)
  // moves the same call to the next node at once; only a node that does not answer waits 12 s.
  async function rpc(method, params, decode) {
    for (const url of RPCS) {
      const controller = G.AbortController && new G.AbortController();
      let timer;
      try {
        const request = G.fetch(url, {
          method: "POST", headers: { "content-type": "application/json" },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
          signal: controller && controller.signal
        }).then(r => {
          if (!r.ok) throw new Error("RPC " + r.status);
          return r.json();
        });
        const deadline = new Promise((_, reject) => {
          if (!G.setTimeout) return;
          timer = G.setTimeout(() => {
            if (controller) controller.abort();
            reject(new Error("RPC timeout"));
          }, 12000);
          if (timer && timer.unref) timer.unref();
        });
        const reply = await Promise.race([request, deadline]);
        if (!reply || reply.error || reply.result == null) continue;
        return (decode || uint)(reply.result);
      } catch {
        // Try the same read on the next provider.
      } finally {
        if (G.clearTimeout) G.clearTimeout(timer);
      }
    }
    throw new Error("RPC unavailable");
  }
  // One ABI word: exactly 32 bytes of hex. Anything else ("0x", short, long, not hex) is malformed.
  function uint(hex) { hex = str(hex); if (!/^0x[0-9a-f]{64}$/i.test(hex)) throw new Error("bad result"); return BigInt(hex); }
  var decimalsCache = {}, inFlight = new Map();
  // decimals() of an ERC-20, or 0 for a contract positively identified as ERC-721 by ERC-165.
  // A transport failure or malformed result is never read as 0 decimals: the scale stays unknown,
  // the promise rejects and the minimum is not met (fail closed). Unknown is not cached.
  var ERC165 = "0x01ffc9a7", ERC721_ID = "80ac58cd";
  function decimals(token) {
    if (!decimalsCache[token]) decimalsCache[token] = rpc("eth_call", [{ to: token, data: "0x313ce567" }, "latest"])
      .then(function (d) { if (d > BigInt(255)) throw new Error("bad decimals"); return d; })
      .catch(function () {
        return rpc("eth_call", [{ to: token, data: ERC165 + ERC721_ID.padEnd(64, "0") }, "latest"]).then(function (r) {
          if (r === BigInt(1)) return BigInt(0);
          throw new Error("decimals unknown");
        });
      })
      .catch(function (e) { delete decimalsCache[token]; throw e; });
    return decimalsCache[token];
  }
  function holds(token, author) {
    var data = "0x70a08231" + author.slice(2).padStart(64, "0");
    return rpc("eth_call", [{ to: token.contract, data: data }, "latest"]).then(function (bal) {
      if (bal === BigInt(0)) return false;
      if (token.min === BigInt(0)) return true; // no minimum: any positive balance, no decimals needed
      return decimals(token.contract).then(function (d) { return bal >= token.min * (BigInt(10) ** d); });
    }).catch(function () { return false; });
  }
  // Accept the first positive answer without waiting for slower alternatives.
  function anyTrue(reads) {
    return Promise.any(reads.map(async read => {
      if (await read) return true;
      throw new Error("No match");
    })).catch(() => false);
  }
  function isHolder(author) {
    author = str(author).trim().toLowerCase();
    if (!ADDR.test(author) || !settings.tokens.length) return Promise.resolve(false);
    if (!inFlight.has(author)) {
      const active = anyTrue(settings.tokens.map(t => holds(t, author)));
      inFlight.set(author, active.finally(() => inFlight.delete(author)));
    }
    return inFlight.get(author);
  }

  async function check(ref, author, block, contract) {
    const st = await load();
    // data-fallback="hold": while any list is unreadable, no note is shown.
    if (settings.fallback === "hold" && st.skipped.length) return { action: "hide", reason: "list unreadable" };
    const p = parseRef(ref, contract);
    for (const list of st.lists) {
      const reason = list.hides[p.ref];
      if (reason) return { action: "hide", reason };
    }
    const show = { action: "show", reason: "" };
    if (settings.show === "all") return show;
    if (settings.show === "holders-only")
      return await isHolder(author) ? show : { action: "hide", reason: "not a holder" };
    const review = reviewed(st.lists, p, block);
    if (review === true || await anyTrue([review, isHolder(author)])) return show;
    return { action: "hide", reason: "waiting for review" };
  }

  // ---- line: one line of counts, no reveal ----
  function line(answers) {
    var hidden = 0, reasons = {}, waiting = 0, notHolder = 0, held = 0, parts = [];
    (Array.isArray(answers) ? answers : []).forEach(function (a) {
      if (!a || a.action !== "hide") return;
      if (a.reason === "waiting for review") waiting++;
      else if (a.reason === "not a holder") notHolder++;
      else if (a.reason === "list unreadable") held++;
      else { hidden++; reasons[a.reason] = 1; }
    });
    if (hidden) {
      var rs = REASONS.filter(function (r) { return reasons[r]; });
      parts.push(hidden + (hidden === 1 ? " note" : " notes") + " hidden" + (rs.length ? ": " + rs.join(", ") : ""));
    }
    if (waiting) parts.push(waiting + " waiting for review");
    if (notHolder) parts.push(notHolder + (notHolder === 1 ? " not from a holder" : " not from holders"));
    if (held) return "Notes are held because a list could not be read. Reload to try again.";
    if (state.skipped.length) parts.push((state.skipped.length === 1 ? "list skipped: " : "lists skipped: ") + state.skipped.join(", "));
    return parts.join("; ");
  }

  // ---- sidenotes.js threads ----
  function el(tag, text) { var e = doc.createElement(tag); if (text != null) e.textContent = text; return e; }
  function noteRef(contract, id) { return "eip155:1:" + contract + "/" + str(id).toLowerCase(); }
  function sidenotesContract() {
    var c = G.Sidenotes && G.Sidenotes.config && str(G.Sidenotes.config.address).toLowerCase();
    return ADDR.test(c || "") ? c : SIDENOTES;
  }
  var runsCache = {};
  function runsLeft(id) {
    if (runsCache[id]) return runsCache[id];
    var d = deadline(WAIT);
    runsCache[id] = d.race(Promise.resolve().then(function () { return G.fetch(SCHEDULES + id, d.signal ? { signal: d.signal } : {}); })
      .then(function (r) { if (!r.ok) throw new Error("HTTP " + r.status); return r.json(); }))
      // Only a whole number >= 0 counts; missing, null, strings, fractions and the rest are unknown.
      .then(function (j) { var n = j && typeof j === "object" && j.runs && typeof j.runs === "object" ? j.runs.remaining : null; return typeof n === "number" && Number.isSafeInteger(n) && n >= 0 ? n : null; })
      .catch(function () { return null; });
    return runsCache[id];
  }
  function noWayIn(root) {
    if (root.__hidelistsNote) return;
    var p = el("p", NO_WAY_IN); p.className = "hl-line";
    root.__hidelistsNote = p;
    if (root.parentNode) root.parentNode.insertBefore(p, root.nextSibling);
  }
  // A thread element found before sidenotes.js has set it up is masked (hidden) until it can be
  // wrapped, so nothing unfiltered is drawn in between. Its prior "hidden" value is kept and put back
  // on success, or after the bounded wait together with the unfiltered-thread line.
  function mask(root) {
    if (root.__hidelistsMask) return;
    root.__hidelistsMask = { prior: root.hidden };
    root.hidden = true;
  }
  function unmask(root) {
    var m = root.__hidelistsMask;
    if (!m) return;
    root.__hidelistsMask = null;
    root.hidden = m.prior;
  }
  function authorRemoved(all) {
    var byId = {}, out = {};
    all.forEach(function (n) { byId[n.id] = n; });
    all.forEach(function (n) { if (n.kind === 2 && byId[n.parent] && byId[n.parent].author === n.author) out[n.parent] = 1; });
    return out;
  }
  function wrap(root) {
    var t = root.__sidenotes;
    if (!t) return false;
    if (t.__hidelists) { unmask(root); return true; }
    if (!Array.isArray(t.notes) || typeof t.render !== "function") { unmask(root); noWayIn(root); return true; }
    var orig = t.render, answers = {}, pending = {}, queued = false;
    var box = el("div"); box.className = "hl-line";
    var counts = el("p"); box.appendChild(counts);
    var runs = el("p"); box.appendChild(runs);
    var contract = sidenotesContract();
    t.__hidelists = true;
    // A render from Sidenotes can bring new messages or changed holdings.
    // Our own partial redraws reuse the answers from that render.
    t.render = function () {
      if (settings.show !== "all") answers = {};
      paint();
    };
    function settle(id, answer) {
      delete pending[id];
      answers[id] = answer;
      if (queued) return;
      queued = true;
      Promise.resolve().then(() => { queued = false; paint(); });
    }
    function paint() {
      const all = t.notes;
      const removed = authorRemoved(all);
      const decided = [];
      let waiting = 0;
      const visible = all.filter(n => {
        if (n.kind !== 0) return true;
        if (removed[n.id]) return false;
        if (answers[n.id]) {
          decided.push(answers[n.id]);
          return answers[n.id].action === "show";
        }
        waiting++;
        if (!pending[n.id]) {
          pending[n.id] = true;
          check(noteRef(contract, n.id), n.author, n.block).then(
            answer => settle(n.id, answer),
            () => settle(n.id, { action: "hide", reason: "waiting for review" })
          );
        }
        return false;
      });
      t.notes = visible;
      try { orig.call(t); } finally { t.notes = all; }
      const progress = waiting ? "Checking " + waiting + (waiting === 1 ? " note" : " notes") + " against the lists." : "";
      counts.textContent = [line(decided), progress].filter(Boolean).join(" · ");
      if (box.parentNode !== root) root.insertBefore(box, t.paging && t.paging.parentNode === root ? t.paging : null);
    }
    t.render();
    drawRuns(runs);
    const warning = root.__hidelistsNote;
    if (warning) {
      if (warning.parentNode) warning.parentNode.removeChild(warning);
      delete root.__hidelistsNote;
    }
    unmask(root);
    return true;
  }
  async function drawRuns(host) {
    const st = await load();
    host.textContent = "";
    await Promise.all(st.lists.filter(l => l.schedule).map(async (list, i) => {
      if (i) host.appendChild(doc.createTextNode(" · "));
      const runsText = n => n + (n === 1 ? " run left" : " runs left");
      if (list.heartbeat) {
        // A heartbeat's name is a stranger's text: plain text beside the link, never inside it.
        host.appendChild(doc.createTextNode(list.name + ": "));
        const a = el("a", list.remaining !== null ? runsText(list.remaining) : "Runs left unknown");
        a.href = HEARTBEATS + list.schedule;
        host.appendChild(a);
        return;
      }
      // A file list's name is plain text too: only the run count is the link.
      host.appendChild(doc.createTextNode(list.name + ": "));
      const a = el("a", "Runs left unknown");
      a.href = HEARTBEATS + list.schedule;
      host.appendChild(a);
      const n = await runsLeft(list.schedule);
      if (n !== null) a.textContent = runsText(n);
    }));
  }
  // Hook a thread element that sidenotes.js has not set up yet: sidenotes.js 1.1 runs
  // "node.__sidenotes = new Thread(node)", and the constructor only draws an empty thread before it
  // starts its (asynchronous) read. A setter on the element wraps the thread synchronously at that
  // assignment, before any note can be drawn.
  function hook(root) {
    if (root.__sidenotes || root.__hidelistsHooked) return;
    root.__hidelistsHooked = true;
    try {
      Object.defineProperty(root, "__sidenotes", {
        configurable: true, enumerable: true,
        get: function () { return undefined; },
        set: function (v) {
          Object.defineProperty(root, "__sidenotes", { value: v, writable: true, configurable: true, enumerable: true });
          wrap(root);
        },
      });
    } catch (e) { /* not hookable: the scan below still finds it */ }
  }
  // Wrap every ready thread now; hook and mask the rest.
  function sweep() {
    var nodes = doc.querySelectorAll("[data-sidenotes]"), waiting = [];
    for (var i = 0; i < nodes.length; i++) if (!wrap(nodes[i])) { hook(nodes[i]); mask(nodes[i]); waiting.push(nodes[i]); }
    return waiting;
  }
  var scanning = false;
  function scan(tries) {
    var waiting = sweep();
    if (!waiting.length) { scanning = false; return; }
    if (tries > 0) { scanning = true; setTimeout(function () { scan(tries - 1); }, 250); return; }
    scanning = false;
    waiting.forEach(function (n) { unmask(n); noWayIn(n); });
  }
  function start() { if (!scanning) scan(20); }
  // hidelists.js before sidenotes.js: sidenotes.js 1.1 assigns window.Sidenotes and then, in the
  // same synchronous run, calls init() on every [data-sidenotes] element. Hooking that assignment
  // installs the element setters first; Sidenotes.init() called later is hooked the same way.
  function hookInit(sn) {
    if (!sn || typeof sn.init !== "function" || sn.init.__hidelists) return;
    var orig = sn.init;
    sn.init = function () { sweep(); var r = orig.apply(this, arguments); start(); return r; };
    sn.init.__hidelists = true;
  }
  function watchSidenotes() {
    if (G.Sidenotes) { hookInit(G.Sidenotes); return; }
    var held;
    try {
      Object.defineProperty(G, "Sidenotes", {
        configurable: true, enumerable: true,
        get: function () { return held; },
        set: function (v) {
          Object.defineProperty(G, "Sidenotes", { value: v, writable: true, configurable: true, enumerable: true });
          held = v;
          sweep();
          hookInit(v);
        },
      });
    } catch (e) { /* fall back to the scan */ }
  }

  var api = { version: VERSION, check: check, line: line, drawRuns: drawRuns, settings: settings, heartbeat: heartbeat, heartbeatInfo: heartbeatInfo };
  G.hidelists = api;
  if (doc && doc.querySelectorAll) {
    watchSidenotes();
    // Synchronously, while this script runs: no timer gap before the first wrap.
    if (doc.readyState === "loading") {
      if (doc.addEventListener) doc.addEventListener("DOMContentLoaded", start);
    } else start();
  }
})(globalThis);
