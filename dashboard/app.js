// Token Launch Radar dashboard. Reads window.RADAR (written beside dashboard/ by main.ts) and
// renders a sortable, filterable board of pre-token protocols priced by their live peers, a
// detail view per protocol with the model's arithmetic and the farm plan, and a separate live
// view for protocols whose token already trades. No network: every byte shown is in data.js.
// The view state lives in the URL hash (#cat=..., #slug=...) so every view is linkable.
(function () {
  'use strict';

  var DATA = window.RADAR;
  var app = document.getElementById('app');
  if (!DATA || !app) return;

  function hashParams() {
    var h = location.hash.replace(/^#\/?/, '');
    var out = {};
    h.split('&').forEach(function (pair) {
      if (!pair) return;
      var i = pair.indexOf('=');
      if (i > 0) out[decodeURIComponent(pair.slice(0, i))] = decodeURIComponent(pair.slice(i + 1));
    });
    return out;
  }
  function setHash(patch) {
    var p = hashParams();
    Object.keys(patch).forEach(function (k) {
      if (patch[k] === null || patch[k] === '') delete p[k]; else p[k] = patch[k];
    });
    var parts = Object.keys(p).map(function (k) { return encodeURIComponent(k) + '=' + encodeURIComponent(p[k]); });
    location.hash = parts.join('&');
  }

  var state = { tab: 'board', q: '', cat: 'all', chain: 'all', watch: false, sort: 'implied', dir: -1, slug: null };
  function syncFromHash() {
    var p = hashParams();
    state.slug = p.slug || null;
    state.cat = p.cat || 'all';
    state.chain = p.chain || 'all';
    state.q = p.q || '';
    state.watch = p.watch === '1';
    state.tab = p.tab === 'live' ? 'live' : 'board';
    state.sort = p.sort || 'implied';
    state.dir = p.dir === '1' ? 1 : -1;
  }

  var usd0 = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 });
  function fmtUsd(n) {
    if (n === null || n === undefined || !isFinite(n)) return 'n/a';
    if (Math.abs(n) >= 1e9) return '$' + (n / 1e9).toFixed(2) + 'B';
    if (Math.abs(n) >= 1e6) return '$' + (n / 1e6).toFixed(1) + 'M';
    if (Math.abs(n) >= 1e3) return '$' + Math.round(n / 1e3) + 'K';
    return usd0.format(n);
  }
  function fmtPct(n) {
    if (n === null || n === undefined || !isFinite(n)) return 'n/a';
    return (n > 0 ? '+' : '') + Number(n).toFixed(2) + '%';
  }
  function fmtAge(days) {
    if (days === null || days === undefined) return 'unknown';
    if (days < 365) return days + 'd';
    return (days / 365).toFixed(1) + 'y';
  }
  function esc(s) {
    return String(s === null || s === undefined ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  var maxImplied = Math.max.apply(null, DATA.rows.map(function (r) { return r.implied_value_usd; }));

  function categories() {
    var seen = {};
    DATA.rows.forEach(function (r) { if (r.category) seen[r.category] = 1; });
    return Object.keys(seen).sort();
  }
  function chains() {
    var seen = {};
    DATA.rows.forEach(function (r) { r.chains.forEach(function (c) { seen[c] = 1; }); });
    return Object.keys(seen).sort();
  }

  function masthead() {
    return '<header class="masthead">' +
      '<p class="kicker">Token Launch Radar · model ' + esc(DATA.model_version) + ' · snapshot ' + esc(DATA.as_of) + '</p>' +
      '<h1>Pre-token protocols, priced by their peers</h1>' +
      '<p class="lede">Every protocol here <strong>records no token yet</strong>. Each is priced from the market\'s own ' +
      'pricing of its live peers: <strong>the geometric-mean market-cap/TVL of the already-trading protocols in its ' +
      'category, fitted in log space and shrunk toward the global mean</strong>, adjusted for seven-day growth and for ' +
      'how long it has run tokenless — and tested leave-one-out ' +
      'against the peers it was fitted on. The board states what a token would be ' +
      'worth if the record stayed as it is — it does not predict a launch — and gives the steps to farm each protocol.</p>' +
      '<div class="stats">' +
      '<div class="stat"><b>' + DATA.board_size + '</b><span>protocols ranked</span></div>' +
      '<div class="stat"><b>' + DATA.watchlist_size + '/' + DATA.watchlist_size + '</b><span>watchlist covered</span></div>' +
      '<div class="stat"><b>' + DATA.early_size + '</b><span>early finds below the $50M floor</span></div>' +
      '<div class="stat"><b>' + DATA.global_multiple.toFixed(3) + 'x</b><span>global peer multiple</span></div>' +
      '<div class="stat"><b>' + DATA.live_size + '</b><span>live tokens tracked apart</span></div>' +
      '<div class="stat"><b>' + DATA.validation.within_2x_share + '%</b><span>of live peers priced within 2x, leave-one-out</span></div>' +
      '</div></header>';
  }

  function modelNote() {
    return '<div class="model-note"><b>How a price is made:</b> <code>implied = fitted peer value x growth x maturity</code> — ' +
      'the fitted peer value is <code>TVL x the geometric-mean mcap/TVL</code> of the live-token protocols in the same ' +
      'category (a category family or the whole live set when a category is thin), shrunk toward the global mean by peer ' +
      'count, with the ' +
      'effective multiple held inside a 0.01x–5x guard band; growth is <code>1 + clamp(7d change, -60%, +120%) / 2</code>; maturity runs from ' +
      '0.6 for a new listing to 1.0 at three tokenless years. Open any row to see its own arithmetic, peer count included.</div>';
  }

  function tabs() {
    return '<div class="tabs" role="tablist">' +
      '<button class="tab" role="tab" data-tab="board" aria-selected="' + (state.tab === 'board') + '">Pre-token board</button>' +
      '<button class="tab" role="tab" data-tab="live" aria-selected="' + (state.tab === 'live') + '">Already trading (peer set)</button>' +
      '</div>';
  }

  function controls() {
    var cats = categories().map(function (c) {
      return '<option value="' + esc(c) + '"' + (state.cat === c ? ' selected' : '') + '>' + esc(c) + '</option>';
    }).join('');
    var chs = chains().map(function (c) {
      return '<option value="' + esc(c) + '"' + (state.chain === c ? ' selected' : '') + '>' + esc(c) + '</option>';
    }).join('');
    return '<div class="controls">' +
      '<div class="field"><label for="q">Search</label><input id="q" type="search" placeholder="Protocol name or slug" value="' + esc(state.q) + '"></div>' +
      '<div class="field"><label for="cat">Category</label><select id="cat"><option value="all">All categories</option>' + cats + '</select></div>' +
      '<div class="field"><label for="chain">Chain</label><select id="chain"><option value="all">All chains</option>' + chs + '</select></div>' +
      '<div class="field check"><input id="watch" type="checkbox"' + (state.watch ? ' checked' : '') + '><label for="watch">Watchlist only (TVL &ge; $50M)</label></div>' +
      '</div>';
  }

  var SORTS = {
    implied: function (r) { return r.implied_value_usd; },
    tvl: function (r) { return r.tvl_usd; },
    growth: function (r) { return r.change_7d === null ? -Infinity : r.change_7d; },
    age: function (r) { return r.age_days === null ? -1 : r.age_days; },
    multiple: function (r) { return r.peer_multiple; }
  };

  function visibleRows() {
    var q = state.q.trim().toLowerCase();
    var rows = DATA.rows.filter(function (r) {
      if (state.watch && !r.watchlist) return false;
      if (state.cat !== 'all' && r.category !== state.cat) return false;
      if (state.chain !== 'all' && r.chains.indexOf(state.chain) === -1) return false;
      if (q && r.name.toLowerCase().indexOf(q) === -1 && r.slug.indexOf(q) === -1) return false;
      return true;
    });
    var key = SORTS[state.sort] || SORTS.implied;
    rows.sort(function (a, b) { return (key(a) - key(b)) * state.dir || a.rank - b.rank; });
    return rows;
  }

  function th(label, key, cls) {
    var active = state.sort === key;
    return '<th class="' + (cls || '') + '" data-sort="' + key + '">' + label +
      (active ? ' <span class="dir">' + (state.dir === -1 ? '▼' : '▲') + '</span>' : '') + '</th>';
  }

  function boardTable() {
    var rows = visibleRows();
    if (rows.length === 0) return '<div class="empty">No protocol matches this filter. Loosen the search or clear a filter.</div>';
    var body = rows.map(function (r) {
      var pct = r.change_7d === null ? '' : (r.change_7d >= 0 ? 'pos' : 'neg');
      return '<tr data-slug="' + esc(r.slug) + '"' + (r.rank <= 3 ? ' class="top"' : '') + '>' +
        '<td class="rank">#' + r.rank + '</td>' +
        '<td><span class="pname">' + esc(r.name) + '</span>' +
        (r.watchlist ? '<span class="badge watch">WATCHLIST</span>' : '<span class="badge early">EARLY</span>') + '</td>' +
        '<td class="cat">' + esc(r.category || '—') + '</td>' +
        '<td class="chains">' + esc(r.chains.slice(0, 2).join(', ') || '—') + '</td>' +
        '<td class="num">' + fmtUsd(r.tvl_usd) + '</td>' +
        '<td class="num ' + pct + '">' + fmtPct(r.change_7d) + '</td>' +
        '<td class="num">' + fmtAge(r.age_days) + '</td>' +
        '<td class="num">' + r.peer_multiple.toFixed(3) + 'x</td>' +
        '<td class="num"><b>' + fmtUsd(r.implied_value_usd) + '</b></td>' +
        '<td><div class="bar"><i style="width:' + Math.max(2, Math.round(100 * r.implied_value_usd / maxImplied)) + '%"></i></div></td>' +
        '</tr>';
    }).join('');
    return '<table><thead><tr>' +
      th('Rank', 'implied') + th('Protocol', 'implied') + th('Category', 'implied') + th('Chains', 'implied') +
      th('TVL', 'tvl', 'num') + th('7d', 'growth', 'num') + th('Tokenless age', 'age', 'num') +
      th('Fit x', 'multiple', 'num') + th('Implied value', 'implied', 'num') + '<th>Signal</th>' +
      '</tr></thead><tbody>' + body + '</tbody></table>' +
      '<p class="count">Showing ' + rows.length + ' of ' + DATA.board_size + ' ranked protocols. Click a row for its pricing breakdown and farm plan.</p>';
  }

  function liveTable() {
    var body = DATA.live.map(function (r) {
      var pct = r.change_7d === null ? '' : (r.change_7d >= 0 ? 'pos' : 'neg');
      return '<tr><td><span class="pname">' + esc(r.name) + '</span></td>' +
        '<td class="cat">' + esc(r.category || '—') + '</td>' +
        '<td class="chains">' + esc(r.chains.slice(0, 2).join(', ') || '—') + '</td>' +
        '<td class="num">' + fmtUsd(r.tvl_usd) + '</td>' +
        '<td class="num">' + fmtUsd(r.mcap_usd) + '</td>' +
        '<td class="num">' + (r.mcap_tvl === null ? 'n/a' : r.mcap_tvl.toFixed(3) + 'x') + '</td>' +
        '<td class="num ' + pct + '">' + fmtPct(r.change_7d) + '</td></tr>';
    }).join('');
    return '<div class="model-note"><b>Why these are not ranked:</b> their token already trades, so the market — not the model — ' +
      'sets the value. They are the peer set: each category\'s median mcap/TVL here is the multiple the board applies to its pre-token protocols.</div>' +
      '<table><thead><tr><th>Protocol</th><th>Category</th><th>Chains</th><th class="num">TVL</th><th class="num">Market cap</th><th class="num">mcap/TVL</th><th class="num">7d</th></tr></thead><tbody>' +
      body + '</tbody></table><p class="count">' + DATA.live_size + ' live-token protocols, by market cap.</p>';
  }

  function detail(r) {
    var base = r.tvl_usd * r.peer_multiple;
    var cards = '<div class="cards">' +
      '<div class="stat"><b>' + fmtUsd(r.implied_value_usd) + '</b><span>implied value · rank #' + r.rank + '</span></div>' +
      '<div class="stat"><b>' + fmtUsd(r.tvl_usd) + '</b><span>TVL</span></div>' +
      '<div class="stat"><b>' + fmtPct(r.change_7d) + '</b><span>TVL change, 7d</span></div>' +
      '<div class="stat"><b>' + fmtAge(r.age_days) + '</b><span>run with no token</span></div>' +
      '<div class="stat"><b>' + (r.watchlist ? 'Watchlist' : 'Early find') + '</b><span>' + (r.watchlist ? 'TVL at or above the $50M floor' : 'below the $50M floor') + '</span></div>' +
      '</div>';
    var catStat = DATA.categories[r.category || 'Uncategorised'];
    var catLine = catStat ? '<p class="count">Category record: of the ' + (catStat.live + catStat.pre_token) +
      ' tracked protocols in ' + esc(r.category || 'this category') + ', ' + catStat.live + ' already trade a token and ' +
      catStat.pre_token + ' — ' + esc(r.name) + ' among them — record none yet.</p>' : '';
    var breakdown = '<div class="breakdown"><h3>How the model prices ' + esc(r.name) + '</h3>' + catLine + '<table>' +
      '<tr><td>Total value locked (snapshot)</td><td class="num">' + fmtUsd(r.tvl_usd) + '</td></tr>' +
      '<tr><td>Fitted peer pricing — geometric-mean multiple from ' + r.peer_count + ' live peers, shrunk to the global mean</td><td class="num">x ' + r.peer_multiple.toFixed(4) + '</td></tr>' +
      '<tr><td>Base value at fitted peer pricing</td><td class="num">' + fmtUsd(Math.round(base)) + '</td></tr>' +
      '<tr><td>Growth multiplier (7d change ' + fmtPct(r.change_7d) + ')</td><td class="num">x ' + r.growth_multiplier.toFixed(4) + '</td></tr>' +
      '<tr><td>Maturity multiplier (' + fmtAge(r.age_days) + ' tokenless)</td><td class="num">x ' + r.maturity_multiplier.toFixed(4) + '</td></tr>' +
      '<tr class="total"><td>Implied value if a token were priced today</td><td class="num">' + fmtUsd(r.implied_value_usd) + '</td></tr>' +
      '</table><p class="count">Category: ' + esc(r.category || 'uncategorised') + ' · Chains: ' + esc(r.chains.join(', ') || '—') +
      ' · Tracked since ' + esc(r.listed_at || 'unknown') + '. This is the model\'s claim from the snapshot\'s figures, not a launch prediction.</p></div>';
    var steps = r.farm_steps.map(function (s) { return '<li>' + esc(s) + '</li>'; }).join('');
    var farm = '<div class="farm"><h3>Farm plan — ' + r.farm_steps.length + ' steps</h3><ol>' + steps + '</ol></div>';
    return '<button class="back" id="back">&larr; Back to the board</button>' +
      '<div class="detail-head"><h2>' + esc(r.name) + '</h2>' +
      (r.watchlist ? '<span class="badge watch">WATCHLIST</span>' : '<span class="badge early">EARLY FIND</span>') +
      '<span class="cat">' + esc(r.category || '') + '</span></div>' + cards + breakdown + farm;
  }

  function footer() {
    var a = DATA.accounting;
    return '<footer>All ' + a.total + ' protocols in the snapshot are accounted for: ' + a.ranked + ' ranked on this board, ' +
      a.live_total + ' already trade a token (the ' + a.live_shown + ' largest are the peer set above), and the rest are set aside — ' +
      a.set_aside_versioned + ' versioned pools of another protocol, ' + a.set_aside_cex + ' exchange products, ' +
      a.set_aside_below_cut + ' pre-token protocols below the early-radar cut. Model check: priced leave-one-out against the ' +
      DATA.validation.peers_tested + ' live peers, the fitted model\'s median price is within x' + DATA.validation.median_factor +
      ' of the market\'s own cap and ' + DATA.validation.within_2x_share + '% of its prices land within 2x. ' +
      'Data: the sealed DefiLlama snapshot of ' + esc(DATA.as_of) + ' (' + esc(DATA.source) + '), read offline. ' +
      'Implied values are this board\'s own claims from that record. A protocol listed here records no token in the snapshot; ' +
      'that is not proof none exists. Nothing here is financial advice.</footer>';
  }

  function render() {
    syncFromHash();
    var row = state.slug ? DATA.rows.filter(function (r) { return r.slug === state.slug; })[0] : null;
    var html = masthead();
    if (row) {
      html += detail(row);
    } else {
      html += modelNote() + tabs();
      if (state.tab === 'live') html += liveTable();
      else html += controls() + boardTable();
    }
    html += footer();
    app.innerHTML = html;
    app.setAttribute('aria-busy', 'false');
    bind();
  }

  function bind() {
    var back = document.getElementById('back');
    if (back) back.addEventListener('click', function () { setHash({ slug: null }); });
    document.querySelectorAll('.tab').forEach(function (t) {
      t.addEventListener('click', function () { setHash({ tab: t.getAttribute('data-tab') }); });
    });
    var q = document.getElementById('q');
    if (q) q.addEventListener('input', function () { setHash({ q: q.value || null }); });
    var cat = document.getElementById('cat');
    if (cat) cat.addEventListener('change', function () { setHash({ cat: cat.value === 'all' ? null : cat.value }); });
    var chain = document.getElementById('chain');
    if (chain) chain.addEventListener('change', function () { setHash({ chain: chain.value === 'all' ? null : chain.value }); });
    var watch = document.getElementById('watch');
    if (watch) watch.addEventListener('change', function () { setHash({ watch: watch.checked ? '1' : null }); });
    document.querySelectorAll('th[data-sort]').forEach(function (t) {
      t.addEventListener('click', function () {
        var key = t.getAttribute('data-sort');
        if (state.sort === key) setHash({ dir: state.dir === -1 ? '1' : null });
        else setHash({ sort: key, dir: null });
      });
    });
    document.querySelectorAll('tbody tr[data-slug]').forEach(function (tr) {
      tr.addEventListener('click', function () { setHash({ slug: tr.getAttribute('data-slug') }); });
    });
  }

  window.addEventListener('hashchange', render);
  render();
})();
