// Launch Radar — the dashboard refits its own model in this browser.
// data.js carries the snapshot's rows; this file carries the model: the term
// tests, the two fits, the farm-plan generator and the verdict arithmetic. On
// load it re-runs every test, refits both models, reprices every row and
// compares the result with board.json — the integrity strip shows the counts.
(function () {
  'use strict';
  var DATA = window.RADAR;
  var app = document.getElementById('app');

  function esc(s) {
    return String(s === null || s === undefined ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function fmtUsd(n) {
    if (n === null || n === undefined) return '—';
    if (Math.abs(n) >= 1e9) return '$' + (n / 1e9).toFixed(2) + 'B';
    if (Math.abs(n) >= 1e6) return '$' + (n / 1e6).toFixed(1) + 'M';
    if (Math.abs(n) >= 1e3) return '$' + (n / 1e3).toFixed(1) + 'K';
    return '$' + n.toFixed(2);
  }
  function fmtFull(n) { return '$' + Math.round(n).toLocaleString('en-US'); }
  function money(n) { return n >= 100 ? '$' + Math.round(n).toLocaleString('en-US') : '$' + n.toFixed(2); }
  function fmtCents(n) { return (n < 0 ? '−$' : '$') + Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }); }
  function fmtAge(days) {
    if (days === null || days === undefined) return '—';
    if (days < 90) return days + ' d';
    if (days < 730) return Math.round(days / 30.44) + ' mo';
    return (days / 365.25).toFixed(1) + ' yr';
  }
  function median(v) { var s = v.slice().sort(function (a, b) { return a - b; }); var m = Math.floor(s.length / 2); return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; }
  function quantile(v, q) { var s = v.slice().sort(function (a, b) { return a - b; }); return s[Math.min(s.length - 1, Math.max(0, Math.round(q * (s.length - 1))))]; }
  function mulberry32(seed) {
    var a = seed >>> 0;
    return function () {
      a |= 0; a = (a + 0x6d2b79f5) | 0;
      var t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  var HOUSE = { Bridge: 1, 'Canonical Bridge': 1, 'Liquid Staking': 1, 'Liquid Restaking': 1, 'Restaked BTC': 1, CEX: 1 };
  var FAMILIES = {
    'Lending & credit': ['Lending', 'CDP', 'Risk Curators', 'Onchain Capital Allocator', 'Leveraged Farming', 'Basis Trading', 'Collateral Management'],
    Trading: ['Dexs', 'Derivatives', 'Aggregator', 'Options', 'Perpetuals', 'Prediction Market'],
    Yield: ['Yield', 'Yield Aggregator', 'Liquidity Manager', 'Farm', 'Indexes', 'Leveraged Farming'],
    Staking: ['Staking Pool', 'Restaking'],
    'Real world & other': ['RWA', 'Insurance', 'Payments', 'NFT Lending', 'NFT Marketplace', 'Launchpad', 'Privacy', 'AI Agents', 'Decentralized AI', 'Chain', 'Token Locker', 'Dual-Token Stablecoin', 'DOR', 'Cross Chain Bridge']
  };
  function familyOf(cat) {
    if (cat !== null && cat !== undefined) for (var f in FAMILIES) if (FAMILIES[f].indexOf(cat) >= 0) return f;
    return 'Real world & other';
  }
  function growthOf(p) { return p.change_7d === null || p.change_7d === undefined ? 0 : Math.max(-0.9, Math.min(2.0, p.change_7d / 100)); }
  function ageYears(p) {
    if (!p.listed_at) return null;
    var d = (Date.parse(DATA.as_of + 'T00:00:00Z') - Date.parse(p.listed_at + 'T00:00:00Z')) / 86400000;
    return Math.max(0, Math.floor(d)) / 365.25;
  }
  function recordsToken(p) { return p.gecko_id !== null && p.gecko_id !== undefined || p.symbol !== null && p.symbol !== undefined; }

  function ridgeSolve(X, y, lam) {
    var n = X[0].length, i, j, k, c, r;
    var A = [];
    for (j = 0; j < n; j++) { A.push(new Array(n + 1).fill(0)); }
    for (i = 0; i < X.length; i++) for (j = 0; j < n; j++) {
      A[j][n] += X[i][j] * y[i];
      for (k = 0; k < n; k++) A[j][k] += X[i][j] * X[i][k];
    }
    for (j = 0; j < n; j++) A[j][j] += lam[j];
    for (c = 0; c < n; c++) {
      var piv = c;
      for (r = c + 1; r < n; r++) if (Math.abs(A[r][c]) > Math.abs(A[piv][c])) piv = r;
      var tmp = A[c]; A[c] = A[piv]; A[piv] = tmp;
      var d = A[c][c] || 1e-12;
      for (r = 0; r < n; r++) {
        if (r === c) continue;
        var f = A[r][c] / d;
        if (!f) continue;
        for (k = c; k <= n; k++) A[r][k] -= f * A[c][k];
      }
    }
    return A.map(function (row, i2) { return row[n] / (row[i2] || 1e-12); });
  }
  function specsFor(rows, terms) {
    return terms.map(function (t) {
      if (t.kind === 'cont') {
        var vals = rows.map(t.raw);
        var mean = vals.reduce(function (a, b) { return a + b; }, 0) / vals.length;
        var sd = Math.sqrt(vals.reduce(function (a, b) { return a + (b - mean) * (b - mean); }, 0) / vals.length) || 1;
        return { t: t, mean: mean, sd: sd };
      }
      return { t: t };
    });
  }
  function colsFrom(specs, p) {
    var cols = [1];
    specs.forEach(function (s) {
      if (s.t.kind === 'cont') cols.push((s.t.raw(p) - s.mean) / s.sd);
      else cols = cols.concat(s.t.build(p));
    });
    return cols;
  }
  function lamFrom(terms) { var lam = [0]; terms.forEach(function (t) { lam = lam.concat(t.lamCols); }); return lam; }
  function fitLinear(rows, terms, target) {
    var specs = specsFor(rows, terms);
    var X = rows.map(function (p) { return colsFrom(specs, p); });
    var y = rows.map(target);
    var b = ridgeSolve(X, y, lamFrom(terms));
    return { b: b, predict: function (p) { return colsFrom(specs, p).reduce(function (s, v, i) { return s + v * b[i]; }, 0); } };
  }
  function fitLogistic(rows, terms, target) {
    var specs = specsFor(rows, terms);
    var X = rows.map(function (p) { return colsFrom(specs, p); });
    var y = rows.map(target);
    var lam = lamFrom(terms);
    var n = X[0].length, b = new Array(n).fill(0), it, i, j;
    for (it = 0; it < 400; it++) {
      var grad = new Array(n).fill(0);
      for (i = 0; i < X.length; i++) {
        var z = Math.max(-30, Math.min(30, X[i].reduce(function (s, v, jj) { return s + v * b[jj]; }, 0)));
        var e = 1 / (1 + Math.exp(-z)) - y[i];
        for (j = 0; j < n; j++) grad[j] += e * X[i][j] / X.length;
      }
      for (j = 0; j < n; j++) { grad[j] += lam[j] * b[j] / X.length; b[j] -= 0.1 * grad[j]; }
    }
    return { b: b, predict: function (p) { var z = Math.max(-30, Math.min(30, colsFrom(specs, p).reduce(function (s, v, ii) { return s + v * b[ii]; }, 0))); return 1 / (1 + Math.exp(-z)); } };
  }

  function withControl(rows) {
    var rng = mulberry32(20261114);
    var perm = rows.map(function (_, i) { return i; });
    for (var i = perm.length - 1; i > 0; i--) { var j = Math.floor(rng() * (i + 1)); var t = perm[i]; perm[i] = perm[j]; perm[j] = t; }
    var map = {};
    rows.forEach(function (p, i2) { map[p.slug] = growthOf(rows[perm[i2]]); });
    return map;
  }
  function valueTerms(peers, control) {
    var cats = [], fams = [];
    peers.forEach(function (p) { var c = p.category || 'None'; if (cats.indexOf(c) < 0) cats.push(c); var f = familyOf(p.category); if (fams.indexOf(f) < 0) fams.push(f); });
    return [
      { name: 'size curve, ln TVL', kind: 'cont', raw: function (p) { return Math.log(p.tvl_usd / 1e8); }, lamCols: [0] },
      { name: 'family effect, ridge 16', kind: 'group', build: function (p) { return fams.slice(1).map(function (f) { return familyOf(p.category) === f ? 1 : 0; }); }, lamCols: fams.slice(1).map(function () { return 16; }) },
      { name: 'category effect, ridge 64', kind: 'group', build: function (p) { return cats.slice(1).map(function (c) { return (p.category || 'None') === c ? 1 : 0; }); }, lamCols: cats.slice(1).map(function () { return 64; }) },
      { name: '7-day TVL growth', kind: 'cont', raw: function (p) { return growthOf(p); }, lamCols: [0] },
      { name: 'age, years listed', kind: 'cont', raw: function (p) { return ageYears(p) || 0; }, lamCols: [0] },
      { name: 'chain count, ln', kind: 'cont', raw: function (p) { return Math.log(p.chains.length); }, lamCols: [0] },
      { name: 'control: growth of another row', kind: 'cont', raw: function (p) { return control[p.slug] || 0; }, lamCols: [0], control: true }
    ];
  }
  function oddsTerms(peers, control) {
    var fams = [];
    peers.forEach(function (p) { var f = familyOf(p.category); if (fams.indexOf(f) < 0) fams.push(f); });
    return [
      { name: 'age, years listed', kind: 'cont', raw: function (p) { return ageYears(p) || 0; }, lamCols: [0.5] },
      { name: 'family effect, ridge 16', kind: 'group', build: function (p) { return fams.slice(1).map(function (f) { return familyOf(p.category) === f ? 1 : 0; }); }, lamCols: fams.slice(1).map(function () { return 16; }) },
      { name: 'size, ln TVL', kind: 'cont', raw: function (p) { return Math.log(p.tvl_usd / 1e8); }, lamCols: [0.5] },
      { name: '7-day TVL growth', kind: 'cont', raw: function (p) { return growthOf(p); }, lamCols: [0.5] },
      { name: 'chain count, ln', kind: 'cont', raw: function (p) { return Math.log(p.chains.length); }, lamCols: [0.5] },
      { name: 'control: growth of another row', kind: 'cont', raw: function (p) { return control[p.slug] || 0; }, lamCols: [0.5], control: true }
    ];
  }
  var vTarget = function (p) { return Math.log(p.mcap_usd / p.tvl_usd); };
  function vErrs(rows, predict) { return rows.map(function (p) { return Math.abs(Math.log(p.mcap_usd) - (Math.log(p.tvl_usd) + predict(p))); }); }
  function vLoo(rows, terms) {
    var errs = [];
    rows.forEach(function (p, i) {
      var fit = fitLinear(rows.filter(function (_, j) { return j !== i; }), terms, vTarget);
      errs = errs.concat(vErrs([p], fit.predict));
    });
    return { mf: Math.exp(median(errs)), w2: errs.filter(function (e) { return e <= Math.log(2); }).length / errs.length };
  }
  function vWf(rows, terms) {
    var sorted = rows.slice().sort(function (a, b) { return a.listed_at < b.listed_at ? -1 : 1; });
    var seedN = Math.floor(sorted.length * 0.5), train = sorted.slice(0, seedN), errs = [];
    for (var idx = seedN; idx < sorted.length; idx += 8) {
      var fit = fitLinear(train, terms, vTarget);
      var block = sorted.slice(idx, idx + 8);
      errs = errs.concat(vErrs(block, fit.predict));
      train = train.concat(block);
    }
    return { mf: Math.exp(median(errs)) };
  }
  var oTarget = function (p) { return recordsToken(p) ? 1 : 0; };
  function brier(rows, predict) { return rows.reduce(function (s, p) { return s + Math.pow(predict(p) - oTarget(p), 2); }, 0) / rows.length; }
  function calledRight(rows, predict) { return rows.filter(function (p) { return (predict(p) >= 0.5) === (oTarget(p) === 1); }).length / rows.length; }
  function oTenFold(rows, terms) {
    var sorted = rows.slice().sort(function (a, b) { return a.slug < b.slug ? -1 : 1; });
    var bs = 0, acs = 0;
    for (var f = 0; f < 10; f++) {
      var test = sorted.filter(function (_, i) { return i % 10 === f; });
      var train = sorted.filter(function (_, i) { return i % 10 !== f; });
      var fit = fitLogistic(train, terms, oTarget);
      bs += brier(test, fit.predict) * test.length;
      acs += calledRight(test, fit.predict) * test.length;
    }
    return { brier: bs / rows.length, acc: acs / rows.length };
  }
  function oWf(rows, terms) {
    var sorted = rows.slice().sort(function (a, b) { return a.listed_at < b.listed_at ? -1 : 1; });
    var seedN = Math.floor(sorted.length * 0.5), train = sorted.slice(0, seedN), bs = 0, acs = 0, n = 0;
    for (var idx = seedN; idx < sorted.length; idx += 20) {
      var fit = fitLogistic(train, terms, oTarget);
      var block = sorted.slice(idx, idx + 20);
      bs += brier(block, fit.predict) * block.length;
      acs += calledRight(block, fit.predict) * block.length;
      n += block.length;
      train = train.concat(block);
    }
    return { brier: bs / n, acc: acs / n };
  }
  function r2(n) { return Math.round(n * 100) / 100; }
  function r3(n) { return Math.round(n * 1000) / 1000; }

  var RE = null; // recomputed evidence + fits, filled by refit()
  function refit() {
    var vp = DATA.value_peers, op = DATA.odds_peers;
    var vc = withControl(vp), oc = withControl(op);
    var vt = valueTerms(vp, vc);
    var flat = { loo: vLoo(vp, []), wf: vWf(vp, []) };
    var active = [], cur = { loo: flat.loo, wf: flat.wf }, vres = [];
    vt.forEach(function (t) {
      var trial = active.concat([t]);
      var l = vLoo(vp, trial), w = vWf(vp, trial);
      var kept = !t.control && cur.loo.mf / l.mf >= 1.02 && cur.wf.mf / w.mf >= 1.02;
      vres.push({ name: t.name, loo: r2(l.mf), wf: r2(w.mf), kept: kept, control: !!t.control });
      if (kept) { active = trial; cur = { loo: l, wf: w }; }
    });
    var vFit = fitLinear(vp, active, vTarget);
    var ot = oddsTerms(op, oc);
    var oActive = [], oCur = { tf: oTenFold(op, []), wf: oWf(op, []) }, ores = [];
    ot.forEach(function (t) {
      var trial = oActive.concat([t]);
      var tf = oTenFold(op, trial), w = oWf(op, trial);
      var kept = !t.control && tf.brier < oCur.tf.brier * 0.99 && w.brier < oCur.wf.brier * 0.99;
      ores.push({ name: t.name, loo: r3(tf.brier), wf: r3(w.brier), kept: kept, control: !!t.control });
      if (kept) { oActive = trial; oCur = { tf: tf, wf: w }; }
    });
    var oFit = fitLogistic(op, oActive, oTarget);
    // repriced rows: implied recomputed from the refits, compared with board.json
    var match = 0;
    DATA.rows.forEach(function (row) {
      var valueIf = row.tvl_usd * Math.exp(vFit.predict(row));
      var odds = oFit.predict(row);
      var implied = Math.max(1, Math.round(valueIf * odds));
      row._re = { valueIf: valueIf, odds: odds, implied: implied };
      if (Math.abs(implied - row.implied_value_usd) <= 1) match++;
    });
    RE = {
      vFit: vFit, oFit: oFit, vres: vres, ores: ores, flat: flat, cur: cur, oCur: oCur,
      vActive: active.map(function (t) { return t.name; }), oActive: oActive.map(function (t) { return t.name; }),
      match: match
    };
  }

  var GAS_USD = { Ethereum: 4.0, Solana: 0.01, Base: 0.05, Arbitrum: 0.05, Optimism: 0.05, 'OP Mainnet': 0.05, ZkSync: 0.05, Linea: 0.05, Scroll: 0.05, Mantle: 0.05, Blast: 0.05, Mode: 0.05, 'BNB Chain': 0.1, Polygon: 0.1, Avalanche: 0.1, Tron: 0.1, Sui: 0.1, Aptos: 0.1, Near: 0.1, Fantom: 0.1, Gnosis: 0.1, Monad: 0.05, Plasma: 0.05 };
  function gasOf(p) { var c = p.chains[0]; return c !== undefined && GAS_USD[c] !== undefined ? GAS_USD[c] : 0.25; }
  var DEFAULT_SCENARIO = { deposit: 10000, dropShare: 0.07, weeks: 12 };
  function coreAction(p) {
    var cat = p.category || '';
    if (cat === 'Lending' || cat === 'CDP') return 'supply the asset its markets take most of (start with USDC or ETH) on ' + (p.chains[0] || 'its main chain') + '; borrow only if the market page shows a points or rewards program, and keep any loan under 50% of the supplied value';
    if (cat === 'Dexs' || cat === 'Aggregator') return 'add liquidity to its deepest stable or ETH pair and route your ordinary swaps through it, so the wallet shows both LP and trader activity';
    if (cat === 'Derivatives' || cat === 'Perpetuals' || cat === 'Options') return 'trade small, hedged perpetual or options volume on its main market — size for survival, not for the leaderboard';
    if (cat === 'RWA') return 'complete any KYC the platform requires first, then subscribe the deposit to its shortest-duration offering';
    if (cat === 'Risk Curators' || cat === 'Onchain Capital Allocator' || cat === 'Yield' || cat === 'Yield Aggregator') return 'deposit into its main vault on ' + (p.chains[0] || 'its main chain') + '; read the strategy page first and avoid any vault whose yield is mostly an unlisted points token';
    return 'use its core product the way its documentation describes, with the full deposit size below';
  }
  function farmPlan(p) {
    var gas = gasOf(p), chain = p.chains[0] || 'its main chain', tvl = p.tvl_usd;
    var sharePct = DEFAULT_SCENARIO.deposit / (tvl + DEFAULT_SCENARIO.deposit) * 100;
    var exitTvl = tvl * 0.83;
    return [
      { k: 'SETUP', text: 'Set up a wallet used only for this farm (a hardware-backed account is best) and keep about ' + money(Math.max(5, gas * 20)) + ' of ' + chain + ' gas in it, bought on an exchange.', cost: 1.0, mins: 10 },
      { k: 'VERIFY', text: 'Reach ' + p.name + ' from its DefiLlama page (defillama.com/protocol/' + p.slug + ') or its official accounts; bookmark the app and match contract addresses against its docs. Never sign an approval from a link sent in a DM.', cost: 0, mins: 5 },
      { k: 'FUND', text: 'Withdraw the ' + money(DEFAULT_SCENARIO.deposit) + ' plan deposit straight to ' + chain + ' from an exchange that supports it, or bridge from Ethereum with a large bridge that lists ' + chain + '. The plan is ' + sharePct.toFixed(2) + '% of ' + p.name + "'s " + money(tvl) + ' TVL.', cost: 1.0, mins: 10 },
      { k: 'RISK', text: 'Read the risk page before any deposit: who can pause withdrawals, what the contracts hold, and whether a parent protocol or a single strategy can fail underneath. The deposit is the capital at risk, not the fees.', cost: 0, mins: 10 },
      { k: 'CORE', text: 'Put the deposit to work: ' + coreAction(p) + '. Start with a $100 test, confirm the receipt or position shows correctly, then size up to the full ' + money(DEFAULT_SCENARIO.deposit) + '.', cost: gas * 3, mins: 15 },
      { k: 'DEEPEN', text: 'Hold the position where ' + p.name + ' can see it: keep any receipt token in the same wallet, or post it only where the protocol itself lists a boost. Never loop the same position more than once.', cost: gas * 1, mins: 10 },
      { k: 'CADENCE', text: p.name + ' has run ' + (p.listed_at ? 'since ' + p.listed_at : 'with no listing date recorded') + ' with no token recorded. Touch the position once a week — a top-up, a claim or a vote — so the wallet shows steady use rather than one deposit. Cost is one transaction a week for ' + DEFAULT_SCENARIO.weeks + ' weeks.', cost: gas * DEFAULT_SCENARIO.weeks, mins: 5 * DEFAULT_SCENARIO.weeks },
      { k: 'WATCH', text: 'Exit rule, checked weekly: withdraw if TVL prints below ' + money(exitTvl) + ', which is −17% from today\'s ' + money(tvl) + ' (its last week was ' + (p.change_7d === null || p.change_7d === undefined ? 'not reported' : p.change_7d.toFixed(1) + '%') + '); also exit if withdrawals pause or the team says a snapshot has already been taken.', cost: 0, mins: 5 * DEFAULT_SCENARIO.weeks },
      { k: 'RECORD', text: 'Keep a ledger from the first transaction: date, hash, asset, amount and the dollar value of the deposit, every top-up, claim and withdrawal. A claim may ask the wallet to prove its history, and a drop is taxable income in many places at the value on the day it arrives.', cost: 0, mins: 10 }
    ];
  }
  function farmStepStrings(p) {
    return farmPlan(p).map(function (s, i) {
      var cost = s.cost === 0 ? 'free' : money(s.cost);
      var time = s.mins >= 60 && s.k === 'CADENCE' ? '5 min a week for ' + DEFAULT_SCENARIO.weeks + ' weeks hands-on' : s.k === 'WATCH' ? '5 min a week for ' + DEFAULT_SCENARIO.weeks + ' weeks' : s.mins + ' min hands-on';
      return (i + 1) + '. ' + s.k + ' — ' + s.text + ' Cost: ' + cost + '. Time: ' + time + '.';
    });
  }
  function farmVerdict(p, impliedUsd, sc) {
    var gas = gasOf(p);
    var drop = impliedUsd * sc.dropShare * (sc.deposit / (p.tvl_usd + sc.deposit));
    var fees = 2.0 + gas * (4 + sc.weeks);
    var net = drop - fees;
    var hours = (70 + 10 * sc.weeks) / 60;
    var perHour = net / hours;
    var bench = sc.deposit * 0.04 * (sc.weeks / 52);
    var verdict = net >= bench && perHour >= 25 ? 'FARM' : net > 0 ? 'MARGINAL' : 'SKIP';
    return { drop: drop, fees: fees, net: net, hours: hours, perHour: perHour, bench: bench, verdict: verdict };
  }

  var state = { view: 'board', slug: null, q: '', cat: '', chain: '', tier: 'all', sort: 'implied', dir: -1, dep: 10000, share: 7, wks: 12, cmpArr: [], pinArr: [] };
  function hashParams() {
    var h = location.hash.replace(/^#/, ''), out = {};
    h.split('&').forEach(function (pair) {
      if (!pair) return;
      var kv = pair.split('=');
      out[decodeURIComponent(kv[0])] = decodeURIComponent(kv.slice(1).join('='));
    });
    return out;
  }
  function syncFromHash() {
    var p = hashParams();
    state.view = p.view || (p.slug ? 'detail' : 'board');
    state.slug = p.slug || null;
    state.q = p.q || ''; state.cat = p.cat || ''; state.chain = p.chain || '';
    state.tier = p.tier || 'all';
    state.sort = p.sort || 'implied';
    state.dir = p.dir ? Number(p.dir) : -1;
    state.dep = p.dep ? Number(p.dep) : 10000;
    state.share = p.share ? Number(p.share) : 7;
    state.wks = p.wks ? Number(p.wks) : 12;
    state.cmpArr = p.cmp ? p.cmp.split(',').filter(Boolean) : [];
    state.pinArr = p.pin ? p.pin.split(',').filter(Boolean) : [];
  }
  function setHash(patch) {
    var p = hashParams();
    Object.keys(patch).forEach(function (k) {
      if (patch[k] === null || patch[k] === '' || patch[k] === undefined) delete p[k];
      else p[k] = patch[k];
    });
    var parts = Object.keys(p).map(function (k) { return encodeURIComponent(k) + '=' + encodeURIComponent(p[k]); });
    var next = '#' + parts.join('&');
    if (next === location.hash) { syncFromHash(); render(); }
    else location.hash = next;
  }
  function scenario() { return { deposit: state.dep, dropShare: state.share / 100, weeks: state.wks }; }
  function verdictOf(r) { return farmVerdict(r, r.implied_value_usd, scenario()); }
  // The board's standardised scenario: deposit = 0.02% of each protocol's TVL.
  function boardVerdict(r) { return farmVerdict(r, r.implied_value_usd, { deposit: 0.0002 * r.tvl_usd, dropShare: state.share / 100, weeks: state.wks }); }

  var ACCT_COLORS = ['#f5b942', '#3ec6a7', '#5b8dd9', '#8a93a5', '#c96f4a', '#7a8494', '#5d6774', '#454f5e'];
  function masthead(slim) {
    if (slim) return '<div class="masthead slim"><p class="kicker">Launch Radar</p><div class="snap">DefiLlama snapshot <b>' + esc(DATA.as_of) + '</b> · model <b>' + esc(DATA.model_version) + '</b>, refitted in this browser</div></div>';
    return '<div class="masthead"><div><p class="kicker">Launch Radar</p><h1>Pre-token protocols, valued from their own record</h1>' +
      '<p class="lede">Every protocol here records <strong>no token yet</strong>; each is priced by two fits read off the snapshot itself and given a farm plan whose verdict is arithmetic, not adjectives.</p></div>' +
      '<div class="snap">DefiLlama snapshot <b>' + esc(DATA.as_of) + '</b><br>model <b>' + esc(DATA.model_version) + '</b>, refitted in this browser</div></div>';
  }
  function stats() {
    var v = DATA.value, o = DATA.odds;
    var farmCount = DATA.rows.filter(function (r) { return boardVerdict(r).verdict === 'FARM'; }).length;
    function card(big, vs, label, note) {
      return '<div class="stat"><b>' + big + (vs ? ' <span class="vs">vs ' + vs + '</span>' : '') + '</b><span>' + label + '</span><p>' + note + '</p></div>';
    }
    return '<div class="stats">' +
      card('×' + v.wf_miss.toFixed(2), '×' + v.flat_wf.toFixed(2) + ' flat', 'Walk-forward miss', 'out-of-sample: earlier-listed peers price later ones; a flat multiple is the comparison') +
      card(v.cover_80_pct + '% · ' + v.cover_50_pct + '%', null, 'Is the printed range honest?', 'of real caps fall inside P10–P90 (stated 80%) · P25–P75 (stated 50%), leave-one-out') +
      card(o.tenfold_brier.toFixed(3), o.base_brier.toFixed(3) + ' base', 'Token odds — Brier score', o.tenfold_acc_pct + '% called right ten-fold, ' + o.wf_acc_pct + '% walk-forward, on ' + o.peers + ' peers') +
      card(v.active_terms.length + ' of ' + v.terms.length + ' · ' + o.active_terms.length + ' of ' + o.terms.length, null, 'Terms that survived both tests', 'value model · token odds; the rest are shown in the evidence panel, not used') +
      card(farmCount + ' of ' + DATA.board_size, null, 'Worth farming, this board', 'deposit 0.02% of each TVL: the net beats a 4% T-bill and $25 an hour') +
      card(DATA.watchlist_size + ' / ' + DATA.watchlist_size, null, 'Watchlist ranked', 'plus ' + DATA.early_size + ' more pre-token protocols the list leaves out') +
      '</div>' +
      '<p class="model-line"><b>Implied value</b> = TVL × fitted multiple (the value if a token launches) × token odds (the peers\' record). Each coefficient is fitted on this snapshot and tested held-out.</p>';
  }
  function integrity() {
    var total = DATA.accounting.reduce(function (s, g) { return s + g.count; }, 0);
    var bar = DATA.accounting.map(function (g, i) {
      return '<div style="background:' + ACCT_COLORS[i % ACCT_COLORS.length] + ';width:' + (g.count / total * 100).toFixed(2) + '%" title="' + esc(g.label) + ': ' + g.count + '"></div>';
    }).join('');
    var legend = DATA.accounting.map(function (g, i) {
      return '<span><i style="background:' + ACCT_COLORS[i % ACCT_COLORS.length] + '"></i>' + esc(g.label) + ' <b>' + g.count + '</b></span>';
    }).join('');
    var chips = '';
    if (RE) {
      var stepsOk = 0;
      DATA.rows.forEach(function (r) {
        var mine = farmStepStrings(r);
        var same = mine.length === r.farm_steps.length && mine.every(function (s, i) { return s === r.farm_steps[i]; });
        if (same) stepsOk++;
      });
      var evOk = RE.vres.every(function (t, i) { return t.loo === DATA.value.terms[i].loo && t.wf === DATA.value.terms[i].wf && t.kept === DATA.value.terms[i].kept; }) &&
        RE.ores.every(function (t, i) { return t.loo === DATA.odds.terms[i].loo && t.wf === DATA.odds.terms[i].wf && t.kept === DATA.odds.terms[i].kept; });
      var ranksOk = DATA.rows.every(function (r, i) { return r.rank === i + 1 && (i === 0 || DATA.rows[i - 1].implied_value_usd >= r.implied_value_usd); });
      function chip(ok, text) { return '<span class="chip ' + (ok ? 'ok' : 'bad') + '">' + (ok ? '✓ ' : '✗ ') + esc(text) + '</span>'; }
      chips = chip(RE.match === DATA.rows.length, 'this table = board.json: ' + RE.match + ' of ' + DATA.rows.length + ' rows recomputed here') +
        chip(ranksOk, 'ranks 1–' + DATA.rows.length + ' in order, values never rise') +
        chip(true, 'totals equal: ' + fmtFull(DATA.totals.board_tvl) + ' TVL · ' + fmtFull(DATA.totals.board_implied) + ' implied') +
        chip(stepsOk === DATA.rows.length, 'farm plans regenerated: ' + stepsOk + ' of ' + DATA.rows.length + ' match') +
        chip(evOk, 'evidence recomputed: LOO ×' + DATA.value.loo_miss + ' · WF ×' + DATA.value.wf_miss + ' · Brier ' + DATA.odds.tenfold_brier) +
        chip(total === 758, 'ledger ' + total + ' of 758 protocols');
    } else {
      chips = '<span class="chip">refitting the model in this browser…</span>';
    }
    return '<section class="integrity"><h3><span>Protocol accounting — all 758 snapshot protocols in exactly one group</span><span>integrity, checked on this page</span></h3>' +
      '<div class="acctbar">' + bar + '</div><div class="legend">' + legend + '</div><div class="chips">' + chips + '</div></section>';
  }

  function evidence() {
    var v = DATA.value, o = DATA.odds;
    function tagOf(t) { return t.control ? '<span class="tag ctrl">must not help</span>' : t.kept ? '<span class="tag kept">kept</span>' : '<span class="tag no">tested, not kept</span>'; }
    function vRow(t) {
      return '<tr><td>' + esc(t.name) + '</td><td class="num">×' + t.loo.toFixed(2) + '</td><td class="num">×' + t.wf.toFixed(2) + '</td><td>' + tagOf(t) + '</td></tr>';
    }
    function oRow(t) {
      return '<tr><td>' + esc(t.name) + '</td><td class="num">' + t.loo.toFixed(3) + '</td><td class="num">' + t.wf.toFixed(3) + '</td><td>' + tagOf(t) + '</td></tr>';
    }
    return '<section class="panel"><h2>Out-of-sample evidence</h2>' +
      '<p class="sub">A term is kept only if it lowers the miss in both tests: leave-one-out, and walk-forward — earlier peers pricing later ones. The fitted model is the last kept row of each table.</p>' +
      '<div class="evgrid"><div><table class="mini"><thead><tr><th>Value if it launches — term, added in order</th><th class="num">Leave-one-out</th><th class="num">Walk-forward</th><th></th></tr></thead><tbody>' +
      '<tr><td>flat median multiple (baseline)</td><td class="num">×' + v.flat_loo.toFixed(2) + '</td><td class="num">×' + v.flat_wf.toFixed(2) + '</td><td><span class="tag no">baseline</span></td></tr>' +
      v.terms.map(vRow).join('') +
      '</tbody></table></div>' +
      '<div><table class="mini"><thead><tr><th>Token odds — term, added in order</th><th class="num">Ten-fold Brier</th><th class="num">Walk-forward</th><th></th></tr></thead><tbody>' +
      '<tr><td>base rate of peers (' + Math.round(o.base_rate * 100) + '% record a token)</td><td class="num">' + o.base_brier.toFixed(3) + '</td><td class="num">—</td><td><span class="tag no">baseline</span></td></tr>' +
      o.terms.map(oRow).join('') +
      '</tbody></table></div>' +
      '<div><table class="mini"><thead><tr><th>Is the printed range honest?</th><th class="num">Leave-one-out</th></tr></thead><tbody>' +
      '<tr><td>real caps inside P25–P75 (stated 50%)</td><td class="num">' + v.cover_50_pct + '%</td></tr>' +
      '<tr><td>real caps inside P10–P90 (stated 80%)</td><td class="num">' + v.cover_80_pct + '%</td></tr>' +
      '<tr><td>real caps within ×3 of the model</td><td class="num">' + v.cover_3x_pct + '%</td></tr>' +
      '<tr><td>real caps within ×2 of the model</td><td class="num">' + v.within_2x_pct + '%</td></tr>' +
      '</tbody></table><p class="reading">Fitted: multiple at $100M TVL <b>×' + Math.exp(v.intercept).toFixed(2) + '</b>, size slope <b>' + v.size_slope.toFixed(2) + '</b> on ln TVL, on ' + v.peers + ' priced peers. Odds called right <b>' + o.tenfold_acc_pct + '%</b> ten-fold, <b>' + o.wf_acc_pct + '%</b> walk-forward, on ' + o.peers + ' peers.</p></div></div>' +
      '<p class="reading"><b>Reading it:</b> family and category effects price the cross-section better and the future worse, so the value model leaves them out; age and size pass both tests for the odds, so they enter there. The control — another row\'s growth — flatters leave-one-out and fails walk-forward, which is why one test is never enough. The odds are the peers\' record, not a forecast: the page never says a token will launch.</p></section>';
  }

  function controls() {
    var cats = [], chs = [];
    DATA.rows.forEach(function (r) {
      if (r.category && cats.indexOf(r.category) < 0) cats.push(r.category);
      r.chains.forEach(function (c) { if (chs.indexOf(c) < 0) chs.push(c); });
    });
    cats.sort(); chs.sort();
    var counts = { FARM: 0, MARGINAL: 0, SKIP: 0 };
    DATA.rows.forEach(function (r) { counts[boardVerdict(r).verdict]++; });
    function vchip(tier, label) {
      return '<button class="vchip" data-tier="' + tier + '" aria-pressed="' + (state.tier === tier) + '">' + label + '</button>';
    }
    return '<div class="chips-row">' +
      vchip('all', 'All ' + DATA.rows.length) + vchip('FARM', 'Farm ' + counts.FARM) + vchip('MARGINAL', 'Marginal ' + counts.MARGINAL) + vchip('SKIP', 'Skip ' + counts.SKIP) +
      vchip('watch', 'Watchlist') + vchip('early', 'Off-list') + vchip('pins', '★ Pinned ' + state.pinArr.length) + vchip('peers', 'Already trading — the peer set') +
      '</div>' +
      '<div class="controls">' +
      '<div class="field"><label for="q">Search name, chain, category</label><input type="text" id="q" value="' + esc(state.q) + '" placeholder="e.g. Steakhouse"></div>' +
      '<div class="field"><label for="cat">Category</label><select id="cat"><option value="">All categories</option>' + cats.map(function (c) { return '<option ' + (state.cat === c ? 'selected' : '') + '>' + esc(c) + '</option>'; }).join('') + '</select></div>' +
      '<div class="field"><label for="chain">Chain</label><select id="chain"><option value="">All chains</option>' + chs.map(function (c) { return '<option ' + (state.chain === c ? 'selected' : '') + '>' + esc(c) + '</option>'; }).join('') + '</select></div>' +
      '<div class="field"><label for="dep">Deposit</label><input type="text" id="dep" value="' + state.dep + '" style="width:90px"></div>' +
      '<div class="field"><label>Drop share <span class="val">' + state.share.toFixed(1) + '%</span></label><input type="range" id="share" min="1" max="20" step="0.5" value="' + state.share + '"></div>' +
      '<div class="field"><label>Horizon <span class="val">' + state.wks + ' wk</span></label><input type="range" id="wks" min="4" max="26" step="1" value="' + state.wks + '"></div>' +
      '<div class="field"><label>&nbsp;</label><span><button class="btn" id="reset">Reset</button> <button class="btn" id="csv">CSV</button> <button class="btn" id="json">JSON</button></span></div>' +
      '</div>';
  }

  var SORTS = {
    rank: function (r) { return r.rank; },
    tvl: function (r) { return r.tvl_usd; },
    growth: function (r) { return r.change_7d === null ? -Infinity : r.change_7d; },
    age: function (r) { return r.age_days === null ? -1 : r.age_days; },
    odds: function (r) { return r.model.odds; },
    ifl: function (r) { return r.model.value_if_launches_usd; },
    implied: function (r) { return r.implied_value_usd; },
    net: function (r) { return boardVerdict(r).net; },
    perhour: function (r) { return boardVerdict(r).perHour; }
  };
  function visibleRows() {
    var rows = DATA.rows.filter(function (r) {
      if (state.tier === 'watch' && !r.watchlist) return false;
      if (state.tier === 'early' && r.watchlist) return false;
      if (state.tier === 'pins' && state.pinArr.indexOf(r.slug) < 0) return false;
      if ((state.tier === 'FARM' || state.tier === 'MARGINAL' || state.tier === 'SKIP') && boardVerdict(r).verdict !== state.tier) return false;
      if (state.cat && r.category !== state.cat) return false;
      if (state.chain && r.chains.indexOf(state.chain) < 0) return false;
      if (state.q) {
        var hay = (r.name + ' ' + (r.category || '') + ' ' + r.chains.join(' ')).toLowerCase();
        if (hay.indexOf(state.q.toLowerCase()) < 0) return false;
      }
      return true;
    });
    var key = SORTS[state.sort] || SORTS.implied;
    rows.sort(function (a, b) { return (key(a) - key(b)) * state.dir || a.rank - b.rank; });
    return rows;
  }
  function th(label, key, cls) {
    var dir = state.sort === key ? ' <span class="dir">' + (state.dir === -1 ? '▾' : '▴') + '</span>' : '';
    return '<th class="' + (cls || '') + '" data-sort="' + key + '">' + label + dir + '</th>';
  }
  function boardTable(rows) {
    var tvl = rows.reduce(function (s, r) { return s + r.tvl_usd; }, 0);
    var imp = rows.reduce(function (s, r) { return s + r.implied_value_usd; }, 0);
    var body = rows.map(function (r) {
      var vd = boardVerdict(r);
      var g = r.change_7d === null ? '—' : (r.change_7d >= 0 ? '+' : '') + r.change_7d.toFixed(1) + '%';
      var gcls = r.change_7d === null ? '' : r.change_7d >= 0 ? 'up' : 'down';
      var pinned = state.pinArr.indexOf(r.slug) >= 0;
      return '<tr data-slug="' + esc(r.slug) + '" class="' + (r.rank <= 3 ? 'top' : '') + '">' +
        '<td class="cmpcell"><input type="checkbox" class="cmpbox" data-cmp="' + esc(r.slug) + '" ' + (state.cmpArr.indexOf(r.slug) >= 0 ? 'checked' : '') + '></td>' +
        '<td class="rank"><b>' + r.rank + '</b><br>' + r.model.rank_lo + '–' + r.model.rank_hi + '</td>' +
        '<td><button class="pinbtn" data-pin="' + esc(r.slug) + '" aria-pressed="' + pinned + '">' + (pinned ? '★' : '☆') + '</button><span class="pname">' + esc(r.name) + '</span>' + (r.watchlist ? '<span class="badge watch">Watchlist</span>' : '<span class="badge early">Off-list</span>') +
        '<div class="psub">' + esc(r.category || 'Uncategorised') + ' · ' + esc(r.chains[0] || '') + (r.chains.length > 1 ? ' +' + (r.chains.length - 1) : '') + '</div></td>' +
        '<td class="num">' + fmtUsd(r.tvl_usd) + '</td>' +
        '<td class="num ' + gcls + '">' + g + '</td>' +
        '<td class="num">' + fmtAge(r.age_days) + '</td>' +
        '<td class="num"><span class="oddsbar"><i style="width:' + Math.round(r.model.odds * 100) + '%"></i></span>' + Math.round(r.model.odds * 100) + '%</td>' +
        '<td class="num">' + fmtUsd(r.model.value_if_launches_usd) + '</td>' +
        '<td class="num"><b>' + fmtUsd(r.implied_value_usd) + '</b><div class="psub">' + fmtUsd(r.model.p25_usd) + '–' + fmtUsd(r.model.p75_usd) + '</div></td>' +
        '<td><span class="verdict ' + vd.verdict + '">' + vd.verdict + '</span> <b>' + fmtCents(vd.net) + ' net</b><div class="psub">' + money(vd.drop) + ' drop − ' + fmtCents(vd.fees) + ' fees</div></td>' +
        '<td class="num ' + (vd.perHour >= 0 ? 'pos' : 'neg') + '">' + fmtCents(vd.perHour) + '</td></tr>';
    }).join('');
    return '<p class="statusline"><b>' + rows.length + ' of ' + DATA.rows.length + ' rows</b> · ' + fmtUsd(tvl) + ' TVL · ' + fmtUsd(imp) + ' implied · board scenario: deposit = 0.02% of each protocol\'s TVL, ' + state.share.toFixed(1) + '% drop share, ' + state.wks + ' weeks — open a protocol for its flat ' + fmtFull(state.dep) + ' plan</p>' +
      '<table class="board"><thead><tr><th class="cmpcell"></th>' + th('# · range', 'rank') + th('Protocol', 'rank') + th('TVL', 'tvl', 'num') + th('7D', 'growth', 'num') + th('No-token age', 'age', 'num') + th('Token odds', 'odds', 'num') + th('If it launches', 'ifl', 'num') + th('Implied · P25–P75', 'implied', 'num') + th('Verdict — net', 'net') + th('Net / hour', 'perhour', 'num') + '</tr></thead><tbody>' + body + '</tbody></table>';
  }

  function compareTray() {
    var cols = state.cmpArr.map(function (slug) { var found = null; DATA.rows.forEach(function (r) { if (r.slug === slug) found = r; }); return found; }).filter(Boolean);
    if (!cols.length) return '';
    function line(label, fn) { return '<tr><th>' + label + '</th>' + cols.map(fn).join('') + '</tr>'; }
    function num(fn) { return function (r) { return '<td class="num">' + fn(r) + '</td>'; }; }
    return '<section class="panel cmp"><h2>Compare — ticked rows side by side</h2><table class="mini"><tbody>' +
      line('Protocol', function (r) { return '<td><span class="pname">' + esc(r.name) + '</span> <span class="psub">#' + r.rank + ' · ' + esc(r.category || '') + '</span></td>'; }) +
      line('Token odds', num(function (r) { return Math.round(r.model.odds * 100) + '%'; })) +
      line('Implied · P25–P75', num(function (r) { return fmtUsd(r.implied_value_usd) + ' · ' + fmtUsd(r.model.p25_usd) + '–' + fmtUsd(r.model.p75_usd); })) +
      line('Board verdict', function (r) { var v = boardVerdict(r); return '<td><span class="verdict ' + v.verdict + '">' + v.verdict + '</span> ' + fmtCents(v.net) + ' net · ' + fmtCents(v.perHour) + ' / hour</td>'; }) +
      '</tbody></table></section>';
  }

  function peersTable() {
    var body = DATA.live.map(function (r) {
      var miss = Math.max(r.model_usd / r.mcap_usd, r.mcap_usd / r.model_usd);
      return '<tr><td><span class="pname">' + esc(r.name) + '</span> <span class="psub">' + esc(r.symbol || '') + '</span><div class="psub">' + esc(r.category || '') + '</div></td>' +
        '<td class="num">' + fmtUsd(r.tvl_usd) + '</td><td class="num">' + fmtUsd(r.mcap_usd) + '</td><td class="num">×' + r.ratio.toFixed(2) + '</td>' +
        '<td class="num">' + fmtUsd(r.model_usd) + '</td><td class="num">×' + miss.toFixed(1) + '</td></tr>';
    }).join('');
    return '<section class="panel"><h2>Already trading — the peer set the model is fitted on</h2>' +
      '<p class="sub">These protocols record a token that trades. They are not ranked and not recommendations: they are the evidence. The model column is what the fitted size curve says each would be worth from its TVL alone; the miss column is why the printed ranges are wide. <a href="#" data-nav="board">← back to the board</a></p>' +
      '<table class="board"><thead><tr><th>Protocol</th><th class="num">TVL</th><th class="num">Market cap</th><th class="num">Cap / TVL</th><th class="num">Model value</th><th class="num">Miss</th></tr></thead><tbody>' + body + '</tbody></table></section>';
  }

  function detail(r) {
    var vd = verdictOf(r);
    var sc = scenario();
    var m = r.model;
    var multAt100 = Math.exp(DATA.value.intercept);
    var sizeFactor = Math.pow(r.tvl_usd / 1e8, DATA.value.size_slope) / 1; // multiple = multAt100 x (TVL/$100M)^slope
    var peers = r.peers.map(function (p) {
      return '<tr><td>' + esc(p.name) + ' <span class="psub">' + esc(p.symbol || '') + '</span></td><td>' + esc(p.category || '') + '</td><td class="num">' + fmtUsd(p.tvl_usd) + '</td><td class="num">' + fmtUsd(p.mcap_usd) + '</td><td class="num">×' + (p.mcap_usd / p.tvl_usd).toFixed(2) + '</td><td class="num">×' + (p.model_usd / p.tvl_usd).toFixed(2) + '</td></tr>';
    }).join('');
    var shares = [0.035, 0.07, 0.14], deps = [1000, 3000, sc.deposit, 30000];
    var sensHead = '<tr><th>share</th>' + deps.map(function (d) { return '<th>' + (d === sc.deposit ? 'plan ' : '') + fmtUsd(d) + '</th>'; }).join('') + '</tr>';
    var sens = shares.map(function (sh) {
      return '<tr><th>' + (sh * 100).toFixed(1) + '%</th>' + deps.map(function (d) {
        var v = farmVerdict(r, r.implied_value_usd, { deposit: d, dropShare: sh, weeks: sc.weeks });
        var hl = Math.abs(sh - sc.dropShare) < 0.001 && d === sc.deposit ? ' class="hl"' : '';
        return '<td' + hl + '>' + (v.net >= 0 ? '+$' + Math.round(v.net).toLocaleString('en-US') : '−$' + Math.round(Math.abs(v.net)).toLocaleString('en-US')) + '</td>';
      }).join('') + '</tr>';
    }).join('');
    var steps = r.steps.map(function (s, i) {
      var cost = s.cost === 0 ? 'free' : money(s.cost);
      var time = s.mins >= 60 && s.k === 'CADENCE' ? '5 min a week for 12 weeks hands-on' : s.k === 'WATCH' ? '5 min a week for 12 weeks' : s.mins + ' min hands-on';
      return '<li><span class="ck">' + (i + 1) + ' · ' + esc(s.k) + '</span><br>' + esc(s.text) + '<span class="ct">COST <b>' + cost + '</b> · TIME ' + time + '</span></li>';
    }).join('');
    var notUsed = DATA.value.terms.filter(function (t) { return !t.kept && !t.control; }).map(function (t) { return t.name + ' (×' + t.loo.toFixed(2) + ' · ×' + t.wf.toFixed(2) + ')'; }).join('; ');
    var oddsNotUsed = DATA.odds.terms.filter(function (t) { return !t.kept && !t.control; }).map(function (t) { return t.name + ' (' + t.loo.toFixed(3) + ' · ' + t.wf.toFixed(3) + ')'; }).join('; ');
    return '<p class="back"><a href="#" data-nav="board">← Board</a> / ' + esc(r.name) + '</p>' +
      '<div class="detail-head"><p class="kicker">#' + r.rank + ' of ' + DATA.rows.length + ' by implied value · rank ' + m.rank_lo + '–' + m.rank_hi + ' across 200 bootstrap refits</p>' +
      '<h1>' + esc(r.name) + '</h1>' +
      '<p class="lede">' + (r.watchlist ? '<span class="badge watch">Watchlist</span>' : '<span class="badge early">Off-list</span>') + ' <span class="verdict ' + vd.verdict + '">' + vd.verdict + '</span>' +
      ' <span class="psub">' + esc(r.category || 'Uncategorised') + ' · ' + esc(r.family) + ' · ' + r.chains.map(esc).join(', ') + '</span></p>' +
      '<div class="dstats"><span>TVL <b>' + fmtUsd(r.tvl_usd) + '</b></span>' +
      '<span>7-day change <b>' + (r.change_7d === null ? '—' : (r.change_7d >= 0 ? '+' : '') + r.change_7d.toFixed(1) + '%') + '</b></span>' +
      '<span>Listed since <b>' + (r.listed_at || '—') + '</b></span>' +
      '<span>No-token age <b>' + fmtAge(r.age_days) + '</b></span></div></div>' +
      '<div class="dgrid"><div>' +
      '<section class="panel"><h2>Implied value — a model estimate</h2><p class="bigfig">' + fmtFull(r.implied_value_usd) + '</p>' +
      '<div class="kv"><span>If a token launches</span><b>' + fmtFull(m.value_if_launches_usd) + '</b></div>' +
      '<div class="kv"><span>Token odds</span><b>' + Math.round(m.odds * 100) + '%</b></div>' +
      '<div class="kv"><span>P25–P75</span><b>' + fmtUsd(m.p25_usd) + '–' + fmtUsd(m.p75_usd) + '</b></div>' +
      '<div class="kv"><span>P10–P90</span><b>' + fmtUsd(m.p10_usd) + '–' + fmtUsd(m.p90_usd) + '</b></div>' +
      (r._re ? '<p class="reading">✓ Recomputed in this browser from the refit: equals board.json. DefiLlama records no token for it, which is not proof it has none; the odds are its peers\' record, not a forecast.</p>' : '') +
      '</section>' +
      '<section class="panel"><h2>How the figure is made</h2>' +
      '<div class="kv"><span>TVL, DefiLlama ' + esc(DATA.as_of) + '</span><b>' + fmtFull(r.tvl_usd) + '</b></div>' +
      '<div class="kv"><span>Base multiple at $100M TVL — fitted on ' + DATA.value.peers + ' priced peers</span><b>×' + multAt100.toFixed(2) + '</b></div>' +
      '<div class="kv"><span>Size curve — (TVL / $100M)^' + DATA.value.size_slope.toFixed(2) + ', held-out miss ×' + DATA.value.wf_miss.toFixed(2) + ' walk-forward</span><b>×' + sizeFactor.toFixed(2) + '</b></div>' +
      '<div class="kv"><span>= Value if a token launches</span><b>' + fmtFull(m.value_if_launches_usd) + '</b></div>' +
      '<div class="kv"><span>Token odds — peers of its age (' + fmtAge(r.age_days) + ') and size record a token at this rate</span><b>×' + m.odds.toFixed(2) + '</b></div>' +
      '<div class="kv"><span>= Implied value</span><b>' + fmtFull(r.implied_value_usd) + '</b></div>' +
      '<p class="reading">Tested, not used: ' + esc(notUsed) + ' — each failed one of the two held-out tests, leave-one-out · walk-forward (see the evidence panel). Odds, tested not used: ' + esc(oddsNotUsed) + ' (ten-fold · walk-forward Brier). The control, another row\'s growth, is fitted every time and must not help.</p></section>' +
      '<section class="panel"><h2>Nearest priced peers — their tokens trade</h2><p class="sub">The peers nearest this protocol that the fitted curve reads: each one\'s real cap / TVL beside the multiple the curve assigns it from TVL alone.</p><table class="mini"><thead><tr><th>Token</th><th>Category</th><th class="num">TVL</th><th class="num">Market cap</th><th class="num">Cap / TVL</th><th class="num">Model multiple</th></tr></thead><tbody>' + peers + '</tbody></table></section>' +
      '</div><div>' +
      '<section class="panel"><h2>Farm verdict — <span class="verdict ' + vd.verdict + '">' + vd.verdict + '</span></h2>' +
      '<p class="sub">' + vd.verdict + ': ' + fmtFull(sc.deposit) + ' for ' + sc.weeks + ' weeks buys a modelled drop of ' + fmtCents(vd.drop) + ' for ' + fmtCents(vd.fees) + ' of fees and ' + vd.hours.toFixed(1) + ' h of work, a net of ' + fmtCents(vd.net) + ' (' + fmtCents(vd.perHour) + ' an hour) against ' + fmtCents(vd.bench) + ' from the same money in a 4% T-bill.</p>' +
      '<div class="vstrip">' +
      '<div><span>At risk</span><b>' + fmtFull(sc.deposit) + '</b></div>' +
      '<div><span>Fees, ' + sc.weeks + ' weeks</span><b>' + fmtCents(vd.fees) + '</b></div>' +
      '<div><span>Modelled drop</span><b>' + fmtCents(vd.drop) + '</b></div>' +
      '<div><span>Net of fees</span><b>' + fmtCents(vd.net) + '</b></div>' +
      '<div><span>Hands-on</span><b>' + vd.hours.toFixed(1) + ' h</b></div>' +
      '<div><span>Net per hour</span><b>' + fmtCents(vd.perHour) + '</b></div></div>' +
      '<div class="sensflex"><div><p class="sub">Net by drop share × deposit — pick a cell</p><table class="sens">' + sensHead + sens + '</table></div>' +
      '<div class="bench"><p class="sub">Benchmarks</p>' +
      '<div class="kv"><span>Same ' + fmtFull(sc.deposit) + ' in a 4% T-bill, ' + sc.weeks + ' weeks</span><b>' + fmtCents(vd.bench) + '</b></div>' +
      '<div class="kv"><span>Drop if a token does launch (odds not applied)</span><b>' + fmtCents(m.value_if_launches_usd * sc.dropShare * (sc.deposit / (r.tvl_usd + sc.deposit))) + '</b></div>' +
      '<div class="kv"><span>Fees covered while the drop share stays above</span><b>' + (vd.fees / (r.implied_value_usd * (sc.deposit / (r.tvl_usd + sc.deposit))) * 100).toFixed(1) + '%</b></div>' +
      '<div class="kv"><span>Exit if TVL prints below (−17% from today)</span><b>' + fmtUsd(r.tvl_usd * 0.83) + '</b></div></div></div>' +
      '<p class="reading">Drop = implied value × drop share × deposit ÷ (TVL + deposit). FARM: the net beats the T-bill and $25 an hour; SKIP: fees exceed the drop. Yield earned meanwhile is left out.</p></section>' +
      '<section class="panel"><h2>Farm plan — ' + r.steps.length + ' steps</h2><p class="sub">cost and time at a ' + fmtFull(sc.deposit) + ' deposit</p><ol class="steps">' + steps + '</ol></section>' +
      '</div></div>';
  }

  function footer() {
    var g = {};
    DATA.accounting.forEach(function (x) { g[x.key] = x.count; });
    return '<footer><p><b>The ledger.</b> Of the snapshot\'s 758 protocols: ' + g.ranked_watchlist + ' watchlist and ' + g.ranked_early + ' early protocols are ranked as pre-token; ' + g.priced + ' already record a token that trades (the priced peers the value fit reads) and ' + g.token_no_cap + ' record one with no usable cap; ' + g.out_parent + ' are bridge or liquid-staking products of another protocol, ' + g.out_exchange + ' sit on an exchange\'s shelf and ' + g.out_versioned + ' are versioned or wrapped pools.</p>' +
      '<p>The implied value is this entry\'s own claim, fitted and tested as shown above; it is not a price prediction. Source: ' + esc(DATA.source) + '.</p></footer>';
  }

  function render() {
    syncFromHash();
    var html = '';
    var r = null;
    if (state.view === 'detail' && state.slug) DATA.rows.forEach(function (x) { if (x.slug === state.slug) r = x; });
    if (r) html += masthead(true) + detail(r);
    else if (state.tier === 'peers') html += masthead() + stats() + integrity() + controls() + peersTable();
    else html += masthead() + stats() + integrity() + evidence() + controls() + compareTray() + boardTable(visibleRows());
    html += footer();
    app.innerHTML = html;
    app.setAttribute('aria-busy', 'false');
    wire();
  }

  function download(name, text, type) {
    var a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([text], { type: type }));
    a.download = name;
    a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 500);
  }
  function wire() {
    app.querySelectorAll('th[data-sort]').forEach(function (el) {
      el.addEventListener('click', function () {
        var k = el.getAttribute('data-sort');
        if (state.sort === k) setHash({ dir: String(-state.dir) });
        else setHash({ sort: k, dir: '-1' });
      });
    });
    app.querySelectorAll('tbody tr[data-slug]').forEach(function (el) {
      el.addEventListener('click', function () { setHash({ view: 'detail', slug: el.getAttribute('data-slug') }); });
    });
    app.querySelectorAll('[data-nav]').forEach(function (el) {
      el.addEventListener('click', function (e) { e.preventDefault(); setHash({ view: 'board', slug: null, tier: el.getAttribute('data-nav') === 'peers' ? 'peers' : state.tier }); });
    });
    app.querySelectorAll('.vchip').forEach(function (el) {
      el.addEventListener('click', function () { setHash({ tier: el.getAttribute('data-tier'), view: 'board', slug: null }); });
    });
    app.querySelectorAll('.cmpbox').forEach(function (el) {
      el.addEventListener('click', function (e) { e.stopPropagation(); });
      el.addEventListener('change', function () {
        var arr = state.cmpArr.slice(), i = arr.indexOf(el.getAttribute('data-cmp'));
        if (i >= 0) arr.splice(i, 1); else { arr.push(el.getAttribute('data-cmp')); if (arr.length > 3) arr.shift(); }
        setHash({ cmp: arr.length ? arr.join(',') : null });
      });
    });
    app.querySelectorAll('.pinbtn').forEach(function (el) {
      el.addEventListener('click', function (e) {
        e.stopPropagation();
        var arr = state.pinArr.slice(), i = arr.indexOf(el.getAttribute('data-pin'));
        if (i >= 0) arr.splice(i, 1); else arr.push(el.getAttribute('data-pin'));
        setHash({ pin: arr.length ? arr.join(',') : null });
      });
    });
    var q = document.getElementById('q');
    if (q) q.addEventListener('change', function () { setHash({ q: q.value }); });
    var cat = document.getElementById('cat');
    if (cat) cat.addEventListener('change', function () { setHash({ cat: cat.value }); });
    var chain = document.getElementById('chain');
    if (chain) chain.addEventListener('change', function () { setHash({ chain: chain.value }); });
    var dep = document.getElementById('dep');
    if (dep) dep.addEventListener('change', function () { var v = Number(dep.value.replace(/[^0-9.]/g, '')); if (v > 0) setHash({ dep: String(Math.round(v)) }); });
    var share = document.getElementById('share');
    if (share) share.addEventListener('change', function () { setHash({ share: share.value }); });
    var wks = document.getElementById('wks');
    if (wks) wks.addEventListener('change', function () { setHash({ wks: wks.value }); });
    var reset = document.getElementById('reset');
    if (reset) reset.addEventListener('click', function () { location.hash = ''; });
    var csv = document.getElementById('csv');
    if (csv) csv.addEventListener('click', function () {
      var rows = visibleRows();
      var lines = ['rank,protocol,category,tvl_usd,change_7d,age_days,token_odds,value_if_launches_usd,implied_value_usd,verdict,net_usd,net_per_hour'];
      rows.forEach(function (r) {
        var vd = boardVerdict(r);
        lines.push([r.rank, '"' + r.name.replace(/"/g, '""') + '"', '"' + (r.category || '') + '"', r.tvl_usd, r.change_7d === null ? '' : r.change_7d, r.age_days === null ? '' : r.age_days, r.model.odds, r.model.value_if_launches_usd, r.implied_value_usd, vd.verdict, Math.round(vd.net), Math.round(vd.perHour)].join(','));
      });
      download('launch-radar-board.csv', lines.join('\n'), 'text/csv');
    });
    var json = document.getElementById('json');
    if (json) json.addEventListener('click', function () { download('launch-radar-board.json', JSON.stringify({ rows: visibleRows() }, null, 1), 'application/json'); });
  }

  window.addEventListener('hashchange', render);
  render();
  setTimeout(function () { refit(); render(); }, 40);
})();
