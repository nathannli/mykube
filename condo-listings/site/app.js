const DATA_URL = 'data/488-university-both.json';
const TREND_URL = 'data/price-trend.json';

const SOURCE_LABELS = {
  housesigma: 'HouseSigma',
  'condos-ca': 'condos.ca',
};

const state = {
  type: 'all',
  query: '',
  beds: 'all',
  sort: 'price-desc',
};

const els = {
  summary: document.getElementById('summary'),
  tabs: document.getElementById('type-tabs'),
  search: document.getElementById('search'),
  beds: document.getElementById('beds'),
  sort: document.getElementById('sort'),
  count: document.getElementById('result-count'),
  listings: document.getElementById('listings'),
  empty: document.getElementById('empty'),
  trend: document.getElementById('price-trend'),
  trendSub: document.getElementById('trend-sub'),
  trendSummary: document.getElementById('trend-summary'),
  trendTrack: document.getElementById('trend-track'),
  trendList: document.getElementById('trend-list'),
  trendEmpty: document.getElementById('trend-empty'),
};

let groups = [];
let trackedTrend = null;

function el(tag, attrs, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs || {})) {
    if (value === null || value === undefined || value === false) continue;
    if (key === 'class') node.className = value;
    else node.setAttribute(key, value === true ? '' : String(value));
  }
  for (const child of children.flat(Infinity)) {
    if (child === null || child === undefined || child === false) continue;
    node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return node;
}

function parsePrice(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  const match = String(value ?? '').replace(/,/g, '').match(/\d+(?:\.\d+)?/);
  return match ? Number(match[0]) : null;
}

const EXACT_AREA_RE = /^\s*\d[\d,]*(?:\.\d+)?\s*(?:sq\.?\s*ft|sqft|sf)\s*$/i;

function parseArea(value) {
  const cleaned = String(value ?? '').replace(/,/g, '').toLowerCase();
  const numbers = [];
  for (const match of cleaned.matchAll(/(\d+(?:\.\d+)?)\s*(k?)/g)) {
    numbers.push(Number(match[1]) * (match[2] === 'k' ? 1000 : 1));
  }
  return numbers.length ? Math.max(...numbers) : null;
}

function bedScore(value) {
  const match = String(value ?? '').match(/(\d+)(?:\s*\+\s*(\d+))?/);
  if (!match) return -1;
  return Number(match[1]) + (match[2] ? Number(match[2]) / 2 : 0);
}

function cleanAddress(value) {
  return String(value ?? '').split(',')[0].replace(/\s+/g, ' ').trim();
}

function typeMeta(type) {
  if (type === 'sale') return { label: 'For sale', badgeClass: 'badge badge-sale' };
  if (type === 'rent') return { label: 'For rent', badgeClass: 'badge badge-rent' };
  return { label: type || 'Listing', badgeClass: 'badge badge-other' };
}

function normalizeHistory(raw) {
  if (!Array.isArray(raw)) return [];
  return raw
    .map((entry) => {
      if (!entry || typeof entry !== 'object') return null;
      const date = String(entry.date ?? '').trim();
      const price = String(entry.price ?? '').trim();
      const priceValue = parsePrice(price);
      if (!date || priceValue === null) return null;
      return { date, price, priceValue };
    })
    .filter(Boolean)
    .sort((a, b) => a.date.localeCompare(b.date));
}

function normalizeListing(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const source = String(raw.source || '').trim().toLowerCase() || 'unknown';
  const area = String(raw.area ?? '').trim();
  return {
    source,
    sourceLabel: SOURCE_LABELS[source] || source,
    listingType: String(raw.listing_type || '').trim().toLowerCase(),
    mls: String(raw.mls_number ?? '').trim(),
    url: String(raw.url ?? '').trim(),
    price: String(raw.price ?? '').trim(),
    address: cleanAddress(raw.address || raw.title || ''),
    title: String(raw.title ?? '').trim(),
    beds: String(raw.beds ?? '').trim(),
    baths: String(raw.baths ?? '').trim(),
    parking: String(raw.parking ?? '').trim(),
    area,
    exactArea: EXACT_AREA_RE.test(area),
    areaValue: parseArea(area),
    maintenanceFee: String(raw.maintenance_fee ?? '').trim(),
    priceHistory: normalizeHistory(raw.price_history),
  };
}

function buildGroup(items) {
  const rank = (item) => (item.source === 'housesigma' ? 0 : 1);
  const sorted = [...items].sort((a, b) => rank(a) - rank(b));
  const primary = sorted[0];
  const first = (field) => items.map((item) => item[field]).find(Boolean) || '';
  const prices = [...new Set(items.map((item) => item.price).filter(Boolean))];
  const areaItem = items.find((item) => item.exactArea) || items.find((item) => item.area) || null;
  const historyItem = [...items]
    .filter((item) => item.priceHistory.length)
    .sort((a, b) => b.priceHistory.length - a.priceHistory.length || rank(a) - rank(b))[0] || null;
  const priceHistory = historyItem ? historyItem.priceHistory : [];
  const priceChanges = [];
  for (let index = 1; index < priceHistory.length; index += 1) {
    const previous = priceHistory[index - 1];
    const current = priceHistory[index];
    const diff = current.priceValue - previous.priceValue;
    if (!diff) continue;
    priceChanges.push({
      date: current.date,
      fromDate: previous.date,
      from: previous.price,
      to: current.price,
      diff,
      pct: previous.priceValue ? (diff / previous.priceValue) * 100 : null,
    });
  }
  const sources = [];
  const seenSources = new Set();
  for (const item of sorted) {
    if (!item.url || seenSources.has(item.source)) continue;
    seenSources.add(item.source);
    sources.push({ label: item.sourceLabel, url: item.url });
  }
  const group = {
    listingType: primary.listingType || first('listingType'),
    mls: primary.mls || first('mls'),
    price: primary.price || prices[0] || '',
    priceValue: parsePrice(primary.price || prices[0] || ''),
    address: primary.address || first('address') || 'Unknown address',
    beds: primary.beds || first('beds'),
    baths: primary.baths || first('baths'),
    parking: primary.parking || first('parking'),
    area: areaItem ? areaItem.area : '',
    areaValue: areaItem ? areaItem.areaValue : null,
    maintenanceFee: primary.maintenanceFee || first('maintenanceFee'),
    sources,
    priceHistory,
    priceChanges,
  };
  group.bedValue = bedScore(group.beds);
  group.searchText = [group.address, group.mls, ...items.map((item) => `${item.title} ${item.sourceLabel} ${item.source}`)]
    .join(' ')
    .toLowerCase();
  return group;
}

function displayPrice(value) {
  if (typeof value === 'number') return `$${value.toLocaleString('en-CA')}`;
  return String(value ?? '').trim() || '—';
}

function formatDate(value) {
  const text = String(value ?? '').trim();
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  if (!match) return text || '—';
  const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' }).format(date);
}

function formatPct(value) {
  if (!Number.isFinite(value)) return '';
  return `${Math.abs(value).toFixed(1).replace(/\.0$/, '')}%`;
}

function formatChange(diff, pct) {
  const money = `$${Math.abs(diff).toLocaleString('en-CA')}`;
  const pctText = formatPct(pct);
  if (!pctText) return money;
  return `${money} (${diff < 0 ? '-' : '+'}${pctText})`;
}

function changeText(diff, pct) {
  return `${diff < 0 ? '↓' : '↑'} ${formatChange(diff, pct)}`;
}

function changeClass(diff) {
  return diff < 0 ? 'trend-down' : 'trend-up';
}

function median(values) {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (!sorted.length) return null;
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

function collectPriceChanges(types) {
  return groups
    .filter((group) => !types || types.includes(group.listingType))
    .flatMap((group) => group.priceChanges.map((change) => ({ ...change, group })))
    .sort((a, b) => b.date.localeCompare(a.date) || a.group.address.localeCompare(b.group.address));
}

function renderTrendCard(type) {
  const meta = typeMeta(type);
  const items = groups.filter((group) => group.listingType === type);
  const medianValue = median(items.map((group) => group.priceValue));
  const changes = collectPriceChanges([type]);
  const cuts = changes.filter((change) => change.diff < 0).length;
  const raises = changes.filter((change) => change.diff > 0).length;
  const latest = changes[0] || null;
  const notes = [];
  if (cuts) notes.push(`${cuts} price cut${cuts === 1 ? '' : 's'}`);
  if (raises) notes.push(`${raises} price increase${raises === 1 ? '' : 's'}`);
  const medianText = medianValue === null
    ? '—'
    : `${displayPrice(medianValue)}${type === 'rent' ? '/mo' : ''}`;
  return el('article', { class: 'trend-card' },
    el('div', { class: 'trend-card-top' },
      el('span', { class: meta.badgeClass }, meta.label),
      el('span', { class: 'trend-count' }, `${items.length} listing${items.length === 1 ? '' : 's'}`),
    ),
    el('p', { class: 'trend-median' }, 'Median asking ', el('strong', {}, medianText)),
    el('p', { class: 'trend-note' }, notes.length ? notes.join(' · ') : 'No price changes on current listings'),
    latest
      ? el('p', { class: 'trend-latest' },
          `Latest: ${latest.group.address} `,
          el('span', { class: `trend-change ${changeClass(latest.diff)}` }, changeText(latest.diff, latest.pct)),
          ` on ${formatDate(latest.date)}`,
        )
      : null,
  );
}

function renderTrackedTrend(types) {
  if (!els.trendTrack) return;
  const points = Array.isArray(trackedTrend?.points) ? trackedTrend.points : [];
  if (!points.length) {
    els.trendTrack.replaceChildren();
    return;
  }
  const first = points[0];
  const latest = points[points.length - 1];
  const parts = [];
  for (const type of types) {
    const current = latest[type];
    if (!current || !Number.isFinite(current.median_price)) continue;
    const label = type === 'sale' ? 'Sale' : 'Rent';
    const suffix = type === 'rent' ? '/mo' : '';
    const start = first[type];
    let note = 'baseline';
    if (points.length > 1 && start && Number.isFinite(start.median_price)) {
      const diff = current.median_price - start.median_price;
      const pct = start.median_price ? (diff / start.median_price) * 100 : null;
      note = diff === 0
        ? `no change since ${formatDate(first.date)}`
        : `${changeText(diff, pct)} since ${formatDate(first.date)}`;
    }
    parts.push(`${label} median ${displayPrice(current.median_price)}${suffix} (${note})`);
  }
  els.trendTrack.replaceChildren(
    el('p', { class: 'trend-track-title' },
      `Tracked scrapes · ${points.length} day${points.length === 1 ? '' : 's'} · latest ${formatDate(latest.date)}`,
    ),
    el('p', { class: 'trend-track-detail' }, parts.join(' · ')),
  );
}

function renderTrendEvent(change) {
  const { group } = change;
  const meta = typeMeta(group.listingType);
  return el('li', { class: 'trend-event' },
    el('span', { class: meta.badgeClass }, meta.label),
    el('div', { class: 'trend-event-body' },
      el('p', { class: 'trend-event-head' },
        el('strong', {}, group.address),
        el('span', { class: `trend-change ${changeClass(change.diff)}` }, changeText(change.diff, change.pct)),
      ),
      el('p', { class: 'trend-event-detail' },
        `${displayPrice(change.from)} on ${formatDate(change.fromDate)} → ${displayPrice(change.to)} on ${formatDate(change.date)}`,
      ),
    ),
  );
}

function renderTrend() {
  if (!els.trend) return;
  els.trend.hidden = false;
  const types = state.type === 'all' ? ['sale', 'rent'] : [state.type];
  const withHistory = groups.filter((group) => group.priceHistory.length).length;
  const events = collectPriceChanges(types);
  const sourceNote = withHistory
    ? 'Source: HouseSigma listing history.'
    : 'No price history in the current data yet.';
  els.trendSub.textContent = `Asking-price changes on current listings. ${sourceNote}`;
  els.trendSummary.replaceChildren(...types.map(renderTrendCard));
  renderTrackedTrend(types);
  els.trendList.replaceChildren(...events.map(renderTrendEvent));
  els.trendList.hidden = events.length === 0;
  els.trendEmpty.hidden = events.length > 0;
  if (!events.length) {
    els.trendEmpty.textContent = withHistory
      ? 'No price changes on current listings since they were listed.'
      : 'No price history in the current data yet.';
  }
}

function renderCard(group) {
  const meta = typeMeta(group.listingType);
  const facts = [
    ['Beds', group.beds],
    ['Baths', group.baths],
    ['Parking', group.parking],
    ['Area', group.area],
    ['Maint. fee', group.maintenanceFee],
    ['MLS#', group.mls],
  ];
  const links = group.sources.map((source) =>
    el('a', { class: 'source-link', href: source.url, target: '_blank', rel: 'noopener noreferrer' },
      source.label,
      el('span', { 'aria-hidden': 'true' }, ' ↗'),
    ),
  );
  const first = group.priceHistory[0];
  const latestChange = group.priceChanges[group.priceChanges.length - 1];
  let trendLine = null;
  if (latestChange) {
    trendLine = el('p', { class: `card-trend ${changeClass(latestChange.diff)}` },
      `${changeText(latestChange.diff, latestChange.pct)} from ${displayPrice(latestChange.from)} · ${formatDate(latestChange.date)}`,
    );
  } else if (first) {
    trendLine = el('p', { class: 'card-listed' },
      `Listed ${displayPrice(first.price)} on ${formatDate(first.date)}`,
    );
  }
  return el('article', { class: 'card' },
    el('div', { class: 'card-top' }, el('span', { class: meta.badgeClass }, meta.label)),
    el('p', { class: 'price' }, displayPrice(group.price)),
    trendLine,
    el('h2', { class: 'address' }, group.address),
    el('dl', { class: 'facts' },
      ...facts.map(([label, value]) =>
        el('div', { class: 'fact' },
          el('dt', {}, label),
          el('dd', {}, value || '—'),
        ),
      ),
    ),
    el('div', { class: 'links' }, ...links),
  );
}

const SORTERS = {
  'price-desc': (a, b) => (b.priceValue ?? -1) - (a.priceValue ?? -1),
  'price-asc': (a, b) => (a.priceValue ?? Infinity) - (b.priceValue ?? Infinity),
  'beds-desc': (a, b) => b.bedValue - a.bedValue || (b.priceValue ?? -1) - (a.priceValue ?? -1),
  'area-desc': (a, b) => (b.areaValue ?? -1) - (a.areaValue ?? -1) || (b.priceValue ?? -1) - (a.priceValue ?? -1),
  'unit-asc': (a, b) => a.address.localeCompare(b.address, undefined, { numeric: true }),
};

function matchesFilters(group) {
  if (state.type !== 'all' && group.listingType !== state.type) return false;
  if (state.beds !== 'all' && group.beds !== state.beds) return false;
  if (state.query && !group.searchText.includes(state.query)) return false;
  return true;
}

function render() {
  const visible = groups.filter(matchesFilters).sort(SORTERS[state.sort] || SORTERS['price-desc']);
  els.listings.replaceChildren(...visible.map(renderCard));
  els.empty.hidden = visible.length > 0;
  if (!visible.length) {
    els.empty.textContent = groups.length
      ? 'No listings match these filters.'
      : `No listings found in ${DATA_URL}.`;
  }
  els.count.textContent = `Showing ${visible.length} of ${groups.length} listing${groups.length === 1 ? '' : 's'}`;
}

function setupFilters() {
  const counts = {
    all: groups.length,
    sale: groups.filter((group) => group.listingType === 'sale').length,
    rent: groups.filter((group) => group.listingType === 'rent').length,
  };
  for (const node of els.tabs.querySelectorAll('[data-count]')) {
    node.textContent = counts[node.dataset.count] ?? '';
  }
  const bedOptions = [...new Set(groups.map((group) => group.beds).filter(Boolean))]
    .sort((a, b) => bedScore(a) - bedScore(b) || a.localeCompare(b));
  for (const beds of bedOptions) {
    els.beds.append(el('option', { value: beds }, `${beds} bed${beds === '1' ? '' : 's'}`));
  }
}

function updateSummary(updatedAt) {
  const sale = groups.filter((group) => group.listingType === 'sale').length;
  const rent = groups.filter((group) => group.listingType === 'rent').length;
  const parts = [
    `${groups.length} listing${groups.length === 1 ? '' : 's'}`,
    `${sale} for sale`,
    `${rent} for rent`,
  ];
  if (Number.isFinite(updatedAt)) {
    const formatted = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(updatedAt);
    parts.push(`Updated ${formatted}`);
  }
  els.summary.textContent = parts.join(' · ');
}

function showLoadError(error) {
  els.summary.textContent = 'Listings could not be loaded.';
  els.count.textContent = '';
  els.empty.hidden = false;
  els.empty.textContent = `Could not load ${DATA_URL} (${error.message}). Check that the data file exists.`;
}

async function load() {
  try {
    const [response, trendResponse] = await Promise.all([
      fetch(DATA_URL, { cache: 'no-store' }),
      fetch(TREND_URL, { cache: 'no-store' }).catch(() => null),
    ]);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const payload = await response.json();
    trackedTrend = null;
    if (trendResponse && trendResponse.ok) {
      try {
        trackedTrend = await trendResponse.json();
      } catch (error) {
        trackedTrend = null;
      }
    }
    const rawListings = Array.isArray(payload)
      ? payload
      : Array.isArray(payload?.listings)
        ? payload.listings
        : [];
    const buckets = new Map();
    for (const raw of rawListings) {
      const item = normalizeListing(raw);
      if (!item) continue;
      const key = item.mls ? `${item.listingType}:${item.mls}` : `${item.listingType}:${item.source}:${item.url}`;
      if (!buckets.has(key)) buckets.set(key, []);
      buckets.get(key).push(item);
    }
    groups = [...buckets.values()].map(buildGroup);

    const scrapedTimes = rawListings.map((raw) => Date.parse(raw?.scraped_at)).filter(Number.isFinite);
    const capturedAt = Date.parse(payload?.captured_at);
    const updatedAt = scrapedTimes.length ? Math.max(...scrapedTimes) : Number.isFinite(capturedAt) ? capturedAt : NaN;

    setupFilters();
    updateSummary(updatedAt);
    renderTrend();
    render();
  } catch (error) {
    console.error(error);
    showLoadError(error);
  }
}

els.tabs.addEventListener('click', (event) => {
  const button = event.target.closest('button[data-type]');
  if (!button) return;
  state.type = button.dataset.type;
  for (const tab of els.tabs.querySelectorAll('button[data-type]')) {
    const active = tab === button;
    tab.classList.toggle('is-active', active);
    tab.setAttribute('aria-pressed', String(active));
  }
  renderTrend();
  render();
});
els.search.addEventListener('input', () => {
  state.query = els.search.value.trim().toLowerCase();
  render();
});
els.beds.addEventListener('change', () => {
  state.beds = els.beds.value;
  render();
});
els.sort.addEventListener('change', () => {
  state.sort = els.sort.value;
  render();
});

load();
