// public/app.js
// - loads index-manifest.json, then progressively loads index pages in the background
// - filtering/sorting runs over whatever is loaded so far; auto re-renders when new pages arrive
// - infinite scroll renders cards lazily, fetching detail shards on demand
(function () {
  'use strict';

  const PAGE_SIZE     = 48;          // cards per infinite-scroll page
  const INDEX_CONCUR  = 4;           // parallel index-page fetches

  const $ = id => document.getElementById(id);
  const grid       = $('cardContainer');
  const sentinel   = $('sentinel');
  const statusEl   = $('indexStatus');
  const countEl    = $('resultCount');
  const titleEl    = $('resultTitle');
  const totalStats = $('totalStats');

  const state = {
    manifest: null,
    entries: [],             // all loaded index entries (flat)
    loadedPages: new Set(),
    indexDone: false,
    shardCache: new Map(),
    filtered: [],
    rendered: 0,
    loading: false,
    done: false,
    renderToken: 0,          // to cancel stale renders on filter change
  };

  // ---------- helpers ----------
  const escapeHtml = s => String(s ?? '').replace(/[&<>"']/g, c =>
    ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[c]));

  function shuffleNoop() {}

  // ---------- index loading (progressive) ----------
  async function fetchIndexPage(page) {
    if (state.loadedPages.has(page)) return;
    state.loadedPages.add(page);
    try {
      const res = await fetch(`data/index-${page}.json`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const arr = await res.json();
      if (Array.isArray(arr)) {
        state.entries.push(...arr);
        // new data → re-filter (coalesced)
        scheduleRecompute();
      }
    } catch (e) {
      console.warn(`index page ${page} failed`, e);
      state.loadedPages.delete(page);   // allow retry later
    }
  }

  async function loadIndexProgressively() {
    const res = await fetch('data/index-manifest.json');
    if (!res.ok) throw new Error('manifest fetch failed');
    state.manifest = await res.json();

    const { pageCount } = state.manifest;
    totalStats.textContent = `${state.manifest.total} titles`;
    statusEl.textContent = `(0/${pageCount} pages loaded)`;

    // load page 0 first so the UI fills fast
    await fetchIndexPage(0);
    updateIndexStatus();

    // then queue the rest with limited concurrency
    const remaining = [];
    for (let p = 1; p < pageCount; p++) remaining.push(p);

    let cursor = 0;
    const workers = Array.from({ length: Math.min(INDEX_CONCUR, remaining.length) }, async () => {
      while (cursor < remaining.length) {
        const p = remaining[cursor++];
        await fetchIndexPage(p);
        updateIndexStatus();
      }
    });

    await Promise.all(workers);
    state.indexDone = true;
    updateIndexStatus(true);
    // final pass to ensure all data is used
    scheduleRecompute();
  }

  function updateIndexStatus(done = false) {
    if (!state.manifest) return;
    const loaded = state.loadedPages.size;
    const total  = state.manifest.pageCount;
    if (done || loaded >= total) {
      statusEl.textContent = `(all ${state.manifest.total} titles indexed)`;
      statusEl.style.color = '#6b7a8f';
    } else {
      statusEl.textContent = `(${state.entries.length} / ${state.manifest.total} indexed…)`;
    }
  }

  // ---------- filter/sort ----------
  let recomputeTimer = null;
  function scheduleRecompute() {
    if (recomputeTimer) return;
    recomputeTimer = setTimeout(() => {
      recomputeTimer = null;
      recompute();
    }, 60);
  }

  function recompute() {
    const term    = $('searchInput').value.trim().toLowerCase();
    const type    = $('typeSelect').value;
    const country = $('countrySelect').value;
    const sort    = $('sortSelect').value;

    let arr = state.entries;

    if (term) {
      arr = arr.filter(e =>
        e.t.toLowerCase().includes(term) ||
        (e.n && e.n.toLowerCase().includes(term))
      );
    }
    if (type !== 'all')    arr = arr.filter(e => e.k === type);
    if (country !== 'all') arr = arr.filter(e => e.c === country);

    // sort
    const cmp = {
      popularity: (a, b) => (b.p || 0) - (a.p || 0),
      score:      (a, b) => {
        const as = a.s == null ? -1 : a.s;
        const bs = b.s == null ? -1 : b.s;
        return bs - as;
      },
      year:  (a, b) => (b.y || 0) - (a.y || 0),
      title: (a, b) => a.t.localeCompare(b.t),
    }[sort] || (() => 0);

    // copy before sort to keep state.entries ordering stable-ish
    state.filtered = arr.slice().sort(cmp);
    state.rendered = 0;
    state.done     = false;
    state.renderToken++;

    renderHeaderCount();

    // reset grid and load first page
    grid.innerHTML = '';
    if (!state.filtered.length) {
      grid.innerHTML = `<div class="no-results">🔍 No media found. Try adjusting your filters.</div>`;
      return;
    }
    loadNextPage();
  }

  function renderHeaderCount() {
    const n = state.filtered.length;
    countEl.textContent = `${n} item${n === 1 ? '' : 's'}`;
    const country = $('countrySelect').value;
    const type    = $('typeSelect').value;
    const term    = $('searchInput').value.trim();

    let t = 'All media';
    if (country !== 'all') t = country === 'KR' ? 'Korean manga' : country === 'JP' ? 'Japanese manga & anime' : `${country} media`;
    if (type    !== 'all') t = `${type}${country !== 'all' ? ` (${country})` : ''}`;
    if (term)              t += ` matching "${term}"`;
    titleEl.firstChild.nodeValue = t + ' ';
  }

  // ---------- card rendering (infinite scroll) ----------
  async function loadNextPage() {
    if (state.loading || state.done) return;
    if (!state.filtered.length) return;

    state.loading = true;
    const token = state.renderToken;

    const slice = state.filtered.slice(state.rendered, state.rendered + PAGE_SIZE);
    if (!slice.length) {
      state.done = true;
      state.loading = false;
      return;
    }

    // group needed shards
    const needed = new Map();
    for (const e of slice) {
      if (!needed.has(e.q)) needed.set(e.q, new Set());
      needed.get(e.q).add(e.o);
    }

    // fetch missing shards
    const shardIds = [...needed.keys()].filter(id => !state.shardCache.has(id));
    await Promise.all(shardIds.map(async id => {
      try {
        const res = await fetch(`data/shards/${id}.json`);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const arr = await res.json();
        state.shardCache.set(id, arr);
      } catch (err) {
        console.warn(`shard ${id} failed`, err);
        state.shardCache.set(id, []); // avoid refetch loops
      }
    }));

    // stale render? drop it
    if (token !== state.renderToken) {
      state.loading = false;
      return;
    }

    const frag = document.createDocumentFragment();
    for (const e of slice) {
      const shard = state.shardCache.get(e.q);
      const full  = shard && shard[e.o];
      if (full) frag.appendChild(renderCard(full));
    }
    grid.appendChild(frag);

    state.rendered += slice.length;
    state.loading = false;

    // fill viewport if still short
    if (sentinel.getBoundingClientRect().top < window.innerHeight + 600) {
      loadNextPage();
    }
  }

  function renderCard(item) {
    const div = document.createElement('div');
    div.className = 'media-card';
    const score = item._score != null ? `★ ${item._score}` : '—';
    const genres = (item.genres || []).slice(0, 2).join(', ') || '—';
    div.innerHTML = `
      <div class="cover-wrapper">
        <img src="${escapeHtml(item._cover)}" alt="" loading="lazy"
             onerror="this.src='https://via.placeholder.com/200x280?text=No+cover'">
        <span class="type-badge">${escapeHtml(item._type)}</span>
        <span class="score-badge">${escapeHtml(String(score))}</span>
      </div>
      <div class="card-body">
        <div class="title">${escapeHtml(item._title)}</div>
        ${item._native ? `<div class="title-native">${escapeHtml(item._native)}</div>` : ''}
        <div class="meta-row">
          <span class="genre-tag">${escapeHtml(genres)}</span>
          <span class="year-badge">${item._year ?? '—'}</span>
        </div>
      </div>`;
    return div;
  }

  // ---------- options populated from data ----------
  function populateSelects() {
    const types    = new Set();
    const countries = new Set();
    for (const e of state.entries) {
      if (e.k) types.add(e.k);
      if (e.c) countries.add(e.c);
    }
    const typeSel = $('typeSelect');
    const cSel    = $('countrySelect');

    // Preserve existing selection
    const curType = typeSel.value;
    const curC    = cSel.value;

    typeSel.innerHTML = '<option value="all">All types</option>' +
      [...types].sort().map(v => `<option value="${escapeHtml(v)}">${escapeHtml(v)}</option>`).join('');

    cSel.innerHTML = '<option value="all">All countries</option>' +
      [...countries].sort().map(v => `<option value="${escapeHtml(v)}">${escapeHtml(v)}</option>`).join('');

    if ([...types].includes(curType))    typeSel.value = curType;
    if ([...countries].includes(curC))   cSel.value    = curC;
  }

  // ---------- events ----------
  let searchTimer = null;
  $('searchInput').addEventListener('input', () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => { recompute(); }, 180);
  });
  $('typeSelect').addEventListener('change', recompute);
  $('countrySelect').addEventListener('change', recompute);
  $('sortSelect').addEventListener('change', recompute);
  $('resetBtn').addEventListener('click', () => {
    $('searchInput').value = '';
    $('typeSelect').value  = 'all';
    $('countrySelect').value = 'all';
    $('sortSelect').value  = 'popularity';
    recompute();
  });

  // infinite scroll
  new IntersectionObserver(entries => {
    if (entries[0].isIntersecting) loadNextPage();
  }, { rootMargin: '600px' }).observe(sentinel);

  // ---------- boot ----------
  (async function boot() {
    try {
      await loadIndexProgressively();
      // After all pages loaded, populate select options and re-run
      populateSelects();
      // Optionally: if user hasn't changed filters, re-sort globally
      recompute();
    } catch (e) {
      console.error(e);
      grid.innerHTML = `<div class="no-results">Failed to load index. Check console.</div>`;
    }
  })();
})();
