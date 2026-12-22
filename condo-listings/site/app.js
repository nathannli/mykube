const DATA_URL = 'data/488-university-both.json';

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
};

let groups = [];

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
  };
}

function buildGroup(items) {
  const rank = (item) => (item.source === 'housesigma' ? 0 : 1);
  const sorted = [...items].sort((a, b) => rank(a) - rank(b));
  const primary = sorted[0];
  const first = (field) => items.map((item) => item[field]).find(Boolean) || '';
  const prices = [...new Set(items.map((item) => item.price).filter(Boolean))];
  const areaItem = items.find((item) => item.exactArea) || items.find((item) => item.area) || null;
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

function renderCard(group) {
  const typeLabel = group.listingType === 'sale' ? 'For sale' : group.listingType === 'rent' ? 'For rent' : group.listingType || 'Listing';
  const badgeClass = group.listingType === 'sale' || group.listingType === 'rent' ? `badge badge-${group.listingType}` : 'badge badge-other';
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
  return el('article', { class: 'card' },
    el('div', { class: 'card-top' }, el('span', { class: badgeClass }, typeLabel)),
    el('p', { class: 'price' }, displayPrice(group.price)),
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
    const response = await fetch(DATA_URL, { cache: 'no-store' });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const payload = await response.json();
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
