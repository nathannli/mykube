const DATA_URL = 'api/listings';
const TREND_URL = 'api/price-trend';
const TREND_EXCLUDED_KEY = 'condo-listings:trend-excluded';
const DEFAULT_TREND_BEDS = ['2+1', '3'];

const SOURCE_LABELS = {
  housesigma: 'HouseSigma',
  'condos-ca': 'condos.ca',
};

const state = {
  type: 'all',
  query: '',
  sort: 'price-desc',
  trendBeds: new Set(),
  trendParking: new Set(),
  trendSqftMin: null,
  trendSqftMax: null,
  trendExcluded: loadExcludedKeys(),
};

const els = {
  summary: document.getElementById('summary'),
  tabs: document.getElementById('type-tabs'),
  search: document.getElementById('search'),
  sort: document.getElementById('sort'),
  count: document.getElementById('result-count'),
  listings: document.getElementById('listings'),
  empty: document.getElementById('empty'),
  trend: document.getElementById('price-trend'),
  trendFilters: document.getElementById('trend-filters'),
  trendSub: document.getElementById('trend-sub'),
  trendBeds: document.getElementById('trend-beds'),
  trendParking: document.getElementById('trend-parking'),
  trendSqftMin: document.getElementById('trend-sqft-min'),
  trendSqftMax: document.getElementById('trend-sqft-max'),
  trendSqftWarning: document.getElementById('trend-sqft-warning'),
  trendReset: document.getElementById('trend-reset'),
  trendSummary: document.getElementById('trend-summary'),
  trendTrack: document.getElementById('trend-track'),
  trendList: document.getElementById('trend-list'),
  trendEmpty: document.getElementById('trend-empty'),
  trendPropertiesSub: document.getElementById('trend-properties-sub'),
  trendRestore: document.getElementById('trend-restore'),
  trendPropertyList: document.getElementById('trend-property-list'),
};

let groups = [];
let trackedTrend = null;
let trendBedValues = [];
let trendParkingValues = [];

function loadExcludedKeys() {
  try {
    const parsed = JSON.parse(localStorage.getItem(TREND_EXCLUDED_KEY) || '[]');
    if (!Array.isArray(parsed)) return new Set();
    return new Set(parsed.filter((key) => typeof key === 'string' && key));
  } catch (error) {
    return new Set();
  }
}

function saveExcludedKeys() {
  try {
    localStorage.setItem(TREND_EXCLUDED_KEY, JSON.stringify([...state.trendExcluded]));
  } catch (error) {
    // Storage can be blocked or full. The removal still works for this page.
  }
}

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
const AGE_LINE_RE = /^\s*(\d+\s+(?:minute|min|hour|hr|day|week|month|year)s?)(?:\s+ago)?\s*$/i;
const ISO_DATE_RE = /^\s*(\d{4})-(\d{2})-(\d{2})\s*$/;
const IGNORED_IMAGE_RE = /coming-soon|placeholder|spacer|blank\.gif|avatar|logo|icon/i;
const PHOTO_COUNT_RE = /^\s*1\/(\d+)\s*$/;
const HOUSESIGMA_PHOTO_RE = /(https?:\/\/[^?#]*\/file\/pix-[^/]+\/[^/]+\/[^/_]+_)(\d+)(_\d+\.[a-z0-9]+(?:\?[^#]*)?)/i;
const REPLIERS_PHOTO_RE = /(https?:\/\/cdn\.repliers\.io\/IMG-[^/_]+_)(\d+)(\.[a-z0-9]+(?:\?[^#]*)?)/i;
const MAX_GALLERY_IMAGES = 100;

function validImageUrl(value) {
  const url = String(value ?? '').trim();
  if (!/^https?:\/\//i.test(url)) return '';
  if (IGNORED_IMAGE_RE.test(url)) return '';
  return url;
}

function extractPhotoCount(rawLines) {
  if (!Array.isArray(rawLines)) return null;
  for (const line of rawLines) {
    const match = PHOTO_COUNT_RE.exec(String(line ?? ''));
    if (match) {
      const count = Number(match[1]);
      if (Number.isInteger(count) && count > 0) return count;
    }
  }
  return null;
}

function expandListingImages(urls, photoCount) {
  const unique = [...new Set(urls.map(validImageUrl).filter(Boolean))];
  if (!unique.length) return [];
  const sequential = unique.map((url) => HOUSESIGMA_PHOTO_RE.exec(url)).find(Boolean)
    || unique.map((url) => REPLIERS_PHOTO_RE.exec(url)).find(Boolean);
  if (!sequential) return unique.slice(0, MAX_GALLERY_IMAGES);
  const limit = Math.min(photoCount || 30, MAX_GALLERY_IMAGES);
  const expanded = [];
  for (let index = 1; index <= limit; index += 1) {
    expanded.push(`${sequential[1]}${index}${sequential[3]}`);
  }
  return expanded;
}

function extractListingAge(rawLines) {
  if (!Array.isArray(rawLines)) return '';
  for (const line of rawLines) {
    const match = AGE_LINE_RE.exec(String(line ?? ''));
    if (match) return match[1].replace(/\s+/g, ' ').trim();
  }
  for (const line of rawLines) {
    const text = String(line ?? '').trim();
    if (/^yesterday$/i.test(text)) return '1 day';
    if (/^(?:today|just\s+listed)$/i.test(text)) return 'Today';
  }
  return '';
}

function extractListedDate(rawLines, priceHistory) {
  if (Array.isArray(rawLines)) {
    for (const line of rawLines) {
      const match = ISO_DATE_RE.exec(String(line ?? ''));
      if (match) return `${match[1]}-${match[2]}-${match[3]}`;
    }
  }
  return priceHistory[0]?.date || '';
}

function formatDaysSince(isoDate, referenceTime) {
  const match = ISO_DATE_RE.exec(String(isoDate ?? ''));
  if (!match) return '';
  const listedMs = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  const ref = Number.isFinite(referenceTime) ? new Date(referenceTime) : new Date();
  const refMs = Date.UTC(ref.getUTCFullYear(), ref.getUTCMonth(), ref.getUTCDate());
  const days = Math.max(0, Math.round((refMs - listedMs) / 86400000));
  if (days === 0) return 'Today';
  return `${days} day${days === 1 ? '' : 's'}`;
}

function parseAreaRange(value) {
  const cleaned = String(value ?? '').replace(/,/g, '').toLowerCase();
  const numbers = [];
  for (const match of cleaned.matchAll(/(\d+(?:\.\d+)?)\s*(k?)/g)) {
    numbers.push(Number(match[1]) * (match[2] === 'k' ? 1000 : 1));
  }
  if (!numbers.length) return null;
  const low = Math.min(...numbers);
  const high = Math.max(...numbers);
  return { low, high };
}

function bedScore(value) {
  const match = String(value ?? '').match(/(\d+)(?:\s*\+\s*(\d+))?/);
  if (!match) return -1;
  return Number(match[1]) + (match[2] ? Number(match[2]) / 2 : 0);
}

function cleanAddress(value) {
  return String(value ?? '').split(',')[0].replace(/\s+/g, ' ').trim();
}

function normalizeUrlBase(value) {
  return String(value ?? '').split('?')[0].replace(/\/+$/, '').toLowerCase();
}

function groupKeyFor(listingType, mls, url, address) {
  const cleanMls = String(mls ?? '').trim().toUpperCase();
  if (cleanMls) return `${listingType}:${cleanMls}`;
  const baseUrl = normalizeUrlBase(url);
  if (baseUrl) return `${listingType}:${baseUrl}`;
  const clean = String(address ?? '').split(',')[0].replace(/\s+/g, ' ').trim().toLowerCase();
  return `${listingType}:addr:${clean}`;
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
  const priceHistory = normalizeHistory(raw.price_history);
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
    maintenanceFee: String(raw.maintenance_fee ?? '').trim(),
    image: validImageUrl(raw.image),
    images: Array.isArray(raw.images) ? raw.images.map(validImageUrl).filter(Boolean) : [],
    photoCount: extractPhotoCount(raw.raw_lines),
    priceHistory,
    listedAge: extractListingAge(raw.raw_lines),
    listedDate: extractListedDate(raw.raw_lines, priceHistory),
    scrapedAt: Date.parse(raw.scraped_at),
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
  const area = areaItem ? areaItem.area : '';
  const areaRange = parseAreaRange(area);
  const condosAge = items.find((item) => item.source === 'condos-ca' && item.listedAge)?.listedAge || '';
  const anyAge = items.find((item) => item.listedAge)?.listedAge || '';
  const dateItem = items.find((item) => item.listedDate) || null;
  const listedAge = condosAge || anyAge || (dateItem ? formatDaysSince(dateItem.listedDate, dateItem.scrapedAt) : '');
  const photoCount = items.map((item) => item.photoCount).find((count) => Number.isInteger(count) && count > 0) || null;
  const rawImages = sorted.flatMap((item) => (item.images.length ? item.images : item.image ? [item.image] : []));
  const images = expandListingImages(rawImages, photoCount);
  const group = {
    listingType: primary.listingType || first('listingType'),
    mls: primary.mls || first('mls'),
    price: primary.price || prices[0] || '',
    priceValue: parsePrice(primary.price || prices[0] || ''),
    address: primary.address || first('address') || 'Unknown address',
    beds: primary.beds || first('beds'),
    baths: primary.baths || first('baths'),
    parking: primary.parking || first('parking'),
    area,
    areaRange,
    areaValue: areaRange ? areaRange.high : null,
    maintenanceFee: primary.maintenanceFee || first('maintenanceFee'),
    image: images[0] || '',
    images,
    listedAge,
    sources,
    priceHistory,
    priceChanges,
  };
  const fallbackUrl = items.map((item) => item.url).find(Boolean) || '';
  group.key = groupKeyFor(group.listingType, group.mls, primary.url || fallbackUrl, group.address);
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

function bedCategory(group) {
  return String(group?.beds ?? '').trim() || 'Unknown';
}

function parkingCategoryValue(value) {
  const match = String(value ?? '').match(/\d+/);
  if (!match) return 'Unknown';
  const spots = Number(match[0]);
  return spots >= 2 ? '2+' : String(spots);
}

function parkingCategory(group) {
  return parkingCategoryValue(group?.parking);
}

function bedCategoryOrder(value) {
  if (value === 'Unknown') return Infinity;
  const score = bedScore(value);
  return score < 0 ? Infinity : score;
}

function parkingCategoryOrder(value) {
  if (value === 'Unknown') return Infinity;
  return value === '2+' ? 2 : Number(value);
}

function compareBedCategories(a, b) {
  const ao = bedCategoryOrder(a);
  const bo = bedCategoryOrder(b);
  if (ao !== bo) return ao < bo ? -1 : 1;
  return a.localeCompare(b);
}

function compareParkingCategories(a, b) {
  const ao = parkingCategoryOrder(a);
  const bo = parkingCategoryOrder(b);
  if (ao !== bo) return ao < bo ? -1 : 1;
  return a.localeCompare(b);
}

function sqftRangeInvalid() {
  return state.trendSqftMin !== null && state.trendSqftMax !== null && state.trendSqftMin > state.trendSqftMax;
}

function categorySelected(category, options, selected) {
  if (options.includes(category)) return selected.has(category);
  return selected.size === options.length;
}

function sqftFilteredOut(range) {
  if (state.trendSqftMin === null && state.trendSqftMax === null) return false;
  if (sqftRangeInvalid()) return true;
  if (!range) return true;
  if (state.trendSqftMin !== null && range.high < state.trendSqftMin) return true;
  if (state.trendSqftMax !== null && range.low > state.trendSqftMax) return true;
  return false;
}

function trendFilterExcluded(group) {
  if (!state.trendBeds.has(bedCategory(group))) return true;
  if (!state.trendParking.has(parkingCategory(group))) return true;
  return sqftFilteredOut(group.areaRange);
}

function trendExcluded(group) {
  return state.trendExcluded.has(group.key) || trendFilterExcluded(group);
}

function trackedListingExcluded(listing) {
  if (state.trendExcluded.has(String(listing.key || ''))) return true;
  const bed = String(listing.beds ?? '').trim() || 'Unknown';
  if (!categorySelected(bed, trendBedValues, state.trendBeds)) return true;
  if (!categorySelected(parkingCategoryValue(listing.parking), trendParkingValues, state.trendParking)) return true;
  return sqftFilteredOut(parseAreaRange(listing.area));
}

function hasTrendFilters() {
  return state.trendBeds.size !== trendBedValues.length
    || state.trendParking.size !== trendParkingValues.length
    || state.trendSqftMin !== null
    || state.trendSqftMax !== null;
}

function isTrendNarrowed() {
  return hasTrendFilters() || state.trendExcluded.size > 0;
}

function collectPriceChanges(items) {
  return items
    .flatMap((group) => group.priceChanges.map((change) => ({ ...change, group })))
    .sort((a, b) => b.date.localeCompare(a.date) || a.group.address.localeCompare(b.group.address));
}

function renderTrendCard(type, tabGroups) {
  const meta = typeMeta(type);
  const typeGroups = tabGroups.filter((group) => group.listingType === type);
  const items = typeGroups.filter((group) => !trendExcluded(group));
  const medianValue = median(items.map((group) => group.priceValue));
  const changes = collectPriceChanges(items);
  const cuts = changes.filter((change) => change.diff < 0).length;
  const raises = changes.filter((change) => change.diff > 0).length;
  const latest = changes[0] || null;
  const countText = items.length === typeGroups.length
    ? `${items.length} listing${items.length === 1 ? '' : 's'}`
    : `${items.length} of ${typeGroups.length} listings`;
  let note;
  if (!items.length) {
    note = typeGroups.length ? 'No listings match the trend filters' : 'No listings';
  } else {
    const notes = [];
    if (cuts) notes.push(`${cuts} individual price cut${cuts === 1 ? '' : 's'}`);
    if (raises) notes.push(`${raises} individual price increase${raises === 1 ? '' : 's'}`);
    note = notes.length ? notes.join(' · ') : 'No individual listing repricings';
  }
  const medianText = medianValue === null
    ? '—'
    : `${displayPrice(medianValue)}${type === 'rent' ? '/mo' : ''}`;
  return el('article', { class: 'trend-card' },
    el('div', { class: 'trend-card-top' },
      el('span', { class: meta.badgeClass }, meta.label),
      el('span', { class: 'trend-count' }, countText),
    ),
    el('p', { class: 'trend-median' }, 'Median asking ', el('strong', {}, medianText)),
    el('p', { class: 'trend-note' }, note),
    latest
      ? el('p', { class: 'trend-latest' },
          `Latest: ${latest.group.address} `,
          el('span', { class: `trend-change ${changeClass(latest.diff)}` }, changeText(latest.diff, latest.pct)),
          ` on ${formatDate(latest.date)}`,
        )
      : null,
  );
}

const SVG_NS = 'http://www.w3.org/2000/svg';

function svgEl(tag, attrs, ...children) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [key, value] of Object.entries(attrs || {})) {
    if (value === null || value === undefined || value === false) continue;
    node.setAttribute(key, value === true ? '' : String(value));
  }
  for (const child of children.flat(Infinity)) {
    if (child === null || child === undefined || child === false) continue;
    node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return node;
}

function formatShortDate(value, includeYear = false) {
  const text = String(value ?? '').trim();
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  if (!match) return text || '—';
  const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  const options = includeYear
    ? { month: 'short', day: 'numeric', year: '2-digit' }
    : { month: 'short', day: 'numeric' };
  return new Intl.DateTimeFormat(undefined, options).format(date);
}

function formatAxisPrice(value) {
  if (!Number.isFinite(value)) return '';
  if (Math.abs(value) >= 1000000) return `$${(value / 1000000).toFixed(2).replace(/\.?0+$/, '')}M`;
  if (Math.abs(value) >= 10000) return `$${Math.round(value / 1000).toLocaleString('en-CA')}k`;
  return `$${Math.round(value).toLocaleString('en-CA')}`;
}

function renderTrendChart(type, series) {
  const meta = typeMeta(type);
  const suffix = type === 'rent' ? '/mo' : '';
  const valid = series.filter((point) => Number.isFinite(point.price));
  const readout = el('span', { class: 'trend-chart-readout' });
  const card = el('div', { class: `trend-chart-card is-${type}` },
    el('div', { class: 'trend-chart-head' },
      el('span', { class: meta.badgeClass }, `${meta.label} median`),
      readout,
    ),
  );
  if (!valid.length) {
    readout.textContent = 'No data';
    card.append(el('p', { class: 'trend-chart-empty' }, 'No matching listings in tracked scrapes.'));
    return card;
  }

  const formatReadout = (point, prevPoint) => {
    const parts = [formatShortDate(point.date)];
    if (Number.isFinite(point.price)) parts.push(`${displayPrice(point.price)}${suffix}`);
    if (Number.isFinite(point.count)) {
      let countLabel = `${point.count} listing${point.count === 1 ? '' : 's'}`;
      if (prevPoint && Number.isFinite(prevPoint.count) && point.count !== prevPoint.count) {
        const delta = point.count - prevPoint.count;
        countLabel += ` (${delta > 0 ? '+' : ''}${delta})`;
      }
      parts.push(countLabel);
    }
    return parts.join(' · ');
  };
  const latestIndex = series.reduce((acc, point, idx) => (Number.isFinite(point.price) ? idx : acc), -1);
  const latestPoint = series[latestIndex];
  const latestPrev = latestIndex > 0 ? series[latestIndex - 1] : null;
  readout.textContent = formatReadout(latestPoint, latestPrev);

  const width = 420;
  const height = 166;
  const pad = { left: 56, right: 14, top: 14, bottom: 26 };
  const plotW = width - pad.left - pad.right;
  const plotH = height - pad.top - pad.bottom;

  const prices = valid.map((point) => point.price);
  const rawMin = Math.min(...prices);
  const rawMax = Math.max(...prices);
  let yMin;
  let yMax;
  if (rawMin === rawMax) {
    const delta = Math.max(Math.round(rawMin * 0.05), type === 'rent' ? 100 : 10000);
    yMin = Math.max(0, rawMin - delta);
    yMax = rawMax + delta;
  } else {
    const span = rawMax - rawMin;
    const margin = span * 0.14;
    yMin = Math.max(0, rawMin - margin);
    yMax = rawMax + margin;
  }

  const xFor = (index) => (
    series.length === 1
      ? pad.left + plotW / 2
      : pad.left + (index / (series.length - 1)) * plotW
  );
  const yFor = (value) => pad.top + ((yMax - value) / (yMax - yMin || 1)) * plotH;

  const svg = svgEl('svg', {
    class: 'trend-chart-svg',
    viewBox: `0 0 ${width} ${height}`,
    role: 'img',
    'aria-label': `${meta.label} median asking price and listing count over ${series.length} scraped day${series.length === 1 ? '' : 's'}`,
  });

  const yTicks = [yMax, (yMax + yMin) / 2, yMin];
  for (const tick of yTicks) {
    const y = yFor(tick);
    svg.append(
      svgEl('line', {
        class: 'trend-chart-grid',
        x1: pad.left,
        x2: width - pad.right,
        y1: y.toFixed(1),
        y2: y.toFixed(1),
      }),
      svgEl('text', {
        class: 'trend-chart-label',
        x: pad.left - 8,
        y: (y + 3.5).toFixed(1),
        'text-anchor': 'end',
      }, formatAxisPrice(tick)),
    );
  }

  const years = new Set(series.map((point) => String(point.date || '').slice(0, 4)).filter(Boolean));
  const includeYear = years.size > 1;
  const xTickIndices = series.length === 1
    ? [0]
    : series.length === 2
      ? [0, 1]
      : [0, Math.floor((series.length - 1) / 2), series.length - 1];
  for (const idx of xTickIndices) {
    const anchor = series.length === 1
      ? 'middle'
      : idx === 0
        ? 'start'
        : idx === series.length - 1
          ? 'end'
          : 'middle';
    svg.append(
      svgEl('text', {
        class: 'trend-chart-label',
        x: xFor(idx).toFixed(1),
        y: height - 6,
        'text-anchor': anchor,
      }, formatShortDate(series[idx].date, includeYear)),
    );
  }

  const baselineY = pad.top + plotH;
  const counts = series.map((point) => (Number.isFinite(point.count) ? point.count : 0));
  const maxCount = Math.max(...counts, 0);
  const barWidth = Math.min(22, Math.max(4, Math.floor((plotW / Math.max(series.length, 1)) * 0.32)));
  const maxBarH = plotH * 0.32;
  const barByIndex = new Map();
  if (maxCount > 0) {
    series.forEach((point, index) => {
      const count = Number.isFinite(point.count) ? point.count : 0;
      if (count <= 0) return;
      const barH = Math.max(4, (count / maxCount) * maxBarH);
      const x = xFor(index);
      const barX = Math.max(pad.left, Math.min(width - pad.right - barWidth, x - barWidth / 2));
      const barY = baselineY - barH;
      const bar = svgEl('rect', {
        class: 'trend-chart-bar',
        x: barX.toFixed(1),
        y: barY.toFixed(1),
        width: barWidth.toFixed(1),
        height: barH.toFixed(1),
        rx: 2,
      });
      barByIndex.set(index, bar);
      svg.append(bar);
      if (series.length <= 14) {
        const prevCount = index > 0 && Number.isFinite(series[index - 1].count) ? series[index - 1].count : null;
        const deltaText = prevCount !== null && count !== prevCount
          ? ` (${count > prevCount ? '+' : ''}${count - prevCount})`
          : '';
        svg.append(
          svgEl('text', {
            class: `trend-chart-count-label${deltaText ? ' is-changed' : ''}`,
            x: (barX + barWidth / 2).toFixed(1),
            y: (barY - 3).toFixed(1),
            'text-anchor': 'middle',
          }, `${count}${deltaText}`),
        );
      }
    });
  }

  const segments = [];
  let currentSeg = [];
  series.forEach((point, index) => {
    if (Number.isFinite(point.price)) {
      currentSeg.push({ index, x: xFor(index), y: yFor(point.price), point });
    } else if (currentSeg.length) {
      segments.push(currentSeg);
      currentSeg = [];
    }
  });
  if (currentSeg.length) segments.push(currentSeg);

  for (const seg of segments) {
    if (seg.length > 1) {
      const linePoints = seg.map((item) => `${item.x.toFixed(1)},${item.y.toFixed(1)}`).join(' ');
      const areaPoints = `${seg[0].x.toFixed(1)},${baselineY.toFixed(1)} ${linePoints} ${seg[seg.length - 1].x.toFixed(1)},${baselineY.toFixed(1)}`;
      svg.append(
        svgEl('polygon', { class: 'trend-chart-area', points: areaPoints }),
        svgEl('polyline', { class: 'trend-chart-line', points: linePoints }),
      );
    }
  }

  for (const seg of segments) {
    for (const item of seg) {
      const prevPoint = item.index > 0 ? series[item.index - 1] : null;
      const label = formatReadout(item.point, prevPoint);
      const dot = svgEl('circle', {
        class: 'trend-chart-dot',
        cx: item.x.toFixed(1),
        cy: item.y.toFixed(1),
        r: 3.75,
      });
      const hit = svgEl('circle', {
        class: 'trend-chart-hit',
        cx: item.x.toFixed(1),
        cy: item.y.toFixed(1),
        r: 12,
        tabindex: 0,
        'aria-label': label,
      }, svgEl('title', {}, label));
      const bar = barByIndex.get(item.index) || null;
      const showPoint = () => {
        dot.classList.add('is-active');
        if (bar) bar.classList.add('is-active');
        readout.textContent = label;
      };
      const resetPoint = () => {
        dot.classList.remove('is-active');
        if (bar) bar.classList.remove('is-active');
        readout.textContent = formatReadout(latestPoint, latestPrev);
      };
      hit.addEventListener('mouseenter', showPoint);
      hit.addEventListener('mouseleave', resetPoint);
      hit.addEventListener('focus', showPoint);
      hit.addEventListener('blur', resetPoint);
      svg.append(dot, hit);
    }
  }

  card.append(
    svg,
    maxCount > 0 ? el('p', { class: 'trend-chart-legend' }, 'Line: median asking · Bars: listing count') : null,
  );
  return card;
}

function renderTrendCharts(seriesByType, types) {
  return el('div', { class: `trend-charts${types.length === 1 ? ' is-single' : ''}` },
    ...types.map((type) => renderTrendChart(type, seriesByType[type] || [])),
  );
}

function renderTrackedAggregates(points, types) {
  const first = points[0];
  const latest = points[points.length - 1];
  const parts = [];
  for (const type of types) {
    const current = latest[type];
    if (!current || !Number.isFinite(current.median_price)) continue;
    const label = type === 'sale' ? 'Sale' : 'Rent';
    const suffix = type === 'rent' ? '/mo' : '';
    const start = first[type];
    const countText = Number.isFinite(current.count)
      ? points.length > 1 && start && Number.isFinite(start.count) && start.count !== current.count
        ? `${start.count} → ${current.count} listings; `
        : `${current.count} listing${current.count === 1 ? '' : 's'}; `
      : '';
    let note = 'baseline';
    if (points.length > 1 && start && Number.isFinite(start.median_price)) {
      const diff = current.median_price - start.median_price;
      const pct = start.median_price ? (diff / start.median_price) * 100 : null;
      note = diff === 0
        ? `no change since ${formatDate(first.date)}`
        : `${changeText(diff, pct)} since ${formatDate(first.date)}`;
    }
    parts.push(`${label} median ${displayPrice(current.median_price)}${suffix} (${countText}${note})`);
  }
  if (!parts.length) {
    els.trendTrack.replaceChildren();
    return;
  }
  const seriesByType = {};
  for (const type of types) {
    seriesByType[type] = points.map((point) => ({
      date: point.date,
      price: point[type]?.median_price ?? null,
      count: point[type]?.count ?? null,
    }));
  }
  els.trendTrack.replaceChildren(
    el('p', { class: 'trend-track-title' },
      `Tracked scrapes · ${points.length} day${points.length === 1 ? '' : 's'} · latest ${formatDate(latest.date)}`,
    ),
    el('p', { class: 'trend-track-detail' }, parts.join(' · ')),
    renderTrendCharts(seriesByType, types),
  );
}

function renderTrackedTrend(types) {
  if (!els.trendTrack) return;
  const rawPoints = Array.isArray(trackedTrend?.points) ? trackedTrend.points : [];
  if (!rawPoints.length) {
    els.trendTrack.replaceChildren();
    return;
  }
  const narrowed = isTrendNarrowed();
  const points = rawPoints.filter((point) => Array.isArray(point.listings));
  if (!points.length) {
    if (narrowed) {
      els.trendTrack.replaceChildren(
        el('p', { class: 'trend-track-title' }, 'Tracked scrapes'),
        el('p', { class: 'trend-track-detail' }, 'This history has no per-listing data. Run a new scrape to filter it.'),
      );
      return;
    }
    renderTrackedAggregates(rawPoints, types);
    return;
  }
  const computed = points.map((point) => {
    const rows = point.listings.filter((listing) =>
      types.includes(String(listing.listing_type || '').trim().toLowerCase())
      && !trackedListingExcluded(listing),
    );
    const stats = {};
    for (const type of types) {
      const prices = rows
        .filter((listing) => String(listing.listing_type || '').trim().toLowerCase() === type)
        .map((listing) => (typeof listing.price === 'number' ? listing.price : parsePrice(listing.price)))
        .filter((value) => value !== null && Number.isFinite(value));
      stats[type] = { count: prices.length, median_price: median(prices) };
    }
    return { date: point.date, stats };
  });
  const first = computed[0];
  const latest = computed[computed.length - 1];
  const parts = [];
  for (const type of types) {
    const label = type === 'sale' ? 'Sale' : 'Rent';
    const suffix = type === 'rent' ? '/mo' : '';
    const current = latest.stats[type];
    if (!current || !current.count || !Number.isFinite(current.median_price)) {
      parts.push(`${label}: no listings match`);
      continue;
    }
    const start = first.stats[type];
    let note = 'baseline';
    if (computed.length > 1 && start && start.count && Number.isFinite(start.median_price)) {
      const diff = current.median_price - start.median_price;
      const pct = start.median_price ? (diff / start.median_price) * 100 : null;
      note = diff === 0
        ? `no change since ${formatDate(first.date)}`
        : `${changeText(diff, pct)} since ${formatDate(first.date)}`;
    }
    const listingWord = current.count === 1 ? 'listing' : 'listings';
    const countText = computed.length > 1 && start && Number.isFinite(start.count) && start.count !== current.count
      ? `${start.count} → ${current.count} listings`
      : `${current.count} ${listingWord}`;
    parts.push(`${label} median ${displayPrice(current.median_price)}${suffix} (${countText}; ${note})`);
  }
  const titleParts = ['Tracked scrapes'];
  if (narrowed) titleParts.push('filtered');
  titleParts.push(`${computed.length} day${computed.length === 1 ? '' : 's'}`);
  titleParts.push(`latest ${formatDate(latest.date)}`);
  const seriesByType = {};
  for (const type of types) {
    seriesByType[type] = computed.map((point) => ({
      date: point.date,
      price: point.stats[type]?.count ? point.stats[type].median_price : null,
      count: point.stats[type]?.count ?? 0,
    }));
  }
  els.trendTrack.replaceChildren(
    el('p', { class: 'trend-track-title' }, titleParts.join(' · ')),
    el('p', { class: 'trend-track-detail' }, parts.join(' · ')),
    renderTrendCharts(seriesByType, types),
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

function renderTrendProperty(group) {
  const removed = state.trendExcluded.has(group.key);
  const facts = [
    group.beds ? `${group.beds} bed${group.beds === '1' ? '' : 's'}` : 'Beds n/a',
    group.parking !== '' ? `${group.parking} parking` : 'Parking n/a',
    group.area || 'Sqft n/a',
  ];
  if (group.mls) facts.push(group.mls);
  const buttonNode = removed
    ? el('button', {
        type: 'button',
        class: 'trend-property-button',
        'data-trend-action': 'restore',
        'data-key': group.key,
        'aria-label': `Add ${group.address} back to the trend`,
      }, 'Add back')
    : el('button', {
        type: 'button',
        class: 'trend-property-button',
        'data-trend-action': 'remove',
        'data-key': group.key,
        'aria-label': `Remove ${group.address} from the trend`,
      }, 'Remove');
  return el('li', { class: `trend-property${removed ? ' is-removed' : ''}` },
    el('div', { class: 'trend-property-info' },
      el('p', { class: 'trend-property-title' },
        el('strong', {}, group.address),
        el('span', { class: 'trend-property-price' }, displayPrice(group.price)),
      ),
      el('p', { class: 'trend-property-meta' }, facts.join(' · ')),
    ),
    el('div', { class: 'trend-property-action' },
      removed ? el('span', { class: 'trend-property-status' }, 'Removed') : null,
      buttonNode,
    ),
  );
}

function renderTrendPropertyGroup(type, items) {
  const meta = typeMeta(type);
  const count = items.length;
  return el('section', {
    class: 'trend-property-group',
    'aria-labelledby': `trend-property-group-${type}`,
  },
    el('div', { class: 'trend-property-group-head' },
      el('h4', { class: 'trend-property-group-title', id: `trend-property-group-${type}` },
        el('span', { class: meta.badgeClass }, meta.label),
      ),
      el('span', { class: 'trend-property-group-count' }, `${count} listing${count === 1 ? '' : 's'}`),
    ),
    el('ul', { class: 'trend-property-list' }, ...items.map(renderTrendProperty)),
  );
}

function renderTrendProperties(tabGroups, includedTab) {
  if (!els.trendPropertiesSub || !els.trendPropertyList) return;
  const total = tabGroups.length;
  const visibleGroups = tabGroups.filter((group) => !trendFilterExcluded(group));
  const removedCount = visibleGroups.filter((group) => state.trendExcluded.has(group.key)).length;
  let text = total
    ? `${includedTab.length} of ${total} listing${total === 1 ? '' : 's'} counted in the trend`
    : 'No listings in this tab';
  if (removedCount) text += ` · ${removedCount} removed`;
  els.trendPropertiesSub.textContent = text;
  if (els.trendRestore) {
    els.trendRestore.hidden = state.trendExcluded.size === 0;
    els.trendRestore.textContent = `Restore all removed (${state.trendExcluded.size})`;
    els.trendRestore.setAttribute('aria-label', 'Add all removed properties back to the trend');
  }
  const sorted = [...visibleGroups].sort((a, b) => a.address.localeCompare(b.address, undefined, { numeric: true }));
  if (!sorted.length) {
    els.trendPropertyList.replaceChildren(el('p', { class: 'trend-property-empty' },
      total ? 'No properties match these filters.' : 'No listings in this tab.'));
    return;
  }
  const propertyGroups = ['sale', 'rent']
    .map((type) => ({ type, items: sorted.filter((group) => group.listingType === type) }))
    .filter(({ items }) => items.length > 0);
  els.trendPropertyList.replaceChildren(
    ...propertyGroups.map(({ type, items }) => renderTrendPropertyGroup(type, items)),
  );
}

function fillChips(container, values) {
  if (!container) return;
  container.replaceChildren(
    el('button', { type: 'button', class: 'chip', 'data-chip': 'all', 'aria-pressed': 'false' }, 'All'),
    ...values.map((value) =>
      el('button', { type: 'button', class: 'chip', 'data-chip': value, 'aria-pressed': 'false' }, value),
    ),
  );
}

function syncChipGroup(container, selected, values) {
  if (!container) return;
  const allSelected = values.length > 0 && selected.size === values.length;
  for (const chip of container.querySelectorAll('button[data-chip]')) {
    const value = chip.dataset.chip;
    const active = value === 'all' ? allSelected : selected.has(value);
    chip.classList.toggle('is-active', active);
    chip.setAttribute('aria-pressed', String(active));
  }
}

function syncTrendFilterControls() {
  syncChipGroup(els.trendBeds, state.trendBeds, trendBedValues);
  syncChipGroup(els.trendParking, state.trendParking, trendParkingValues);
  if (els.trendReset) els.trendReset.hidden = !hasTrendFilters();
  const invalid = sqftRangeInvalid();
  if (els.trendSqftWarning) els.trendSqftWarning.hidden = !invalid;
  if (els.trendSqftMin) els.trendSqftMin.classList.toggle('is-invalid', invalid);
  if (els.trendSqftMax) els.trendSqftMax.classList.toggle('is-invalid', invalid);
}

function defaultTrendBeds(values) {
  const matched = values.filter((value) => DEFAULT_TREND_BEDS.includes(value));
  return new Set(matched.length ? matched : values);
}

function setupTrendFilters() {
  trendBedValues = [...new Set(groups.map(bedCategory))].sort(compareBedCategories);
  trendParkingValues = [...new Set(groups.map(parkingCategory))].sort(compareParkingCategories);
  state.trendBeds = defaultTrendBeds(trendBedValues);
  state.trendParking = new Set(trendParkingValues);
  state.trendSqftMin = null;
  state.trendSqftMax = null;
  fillChips(els.trendBeds, trendBedValues);
  fillChips(els.trendParking, trendParkingValues);
}

function renderTrend() {
  if (!els.trend) return;
  els.trend.hidden = false;
  if (els.trendFilters) els.trendFilters.hidden = false;
  const types = state.type === 'all' ? ['sale', 'rent'] : [state.type];
  const tabGroups = groups.filter((group) => types.includes(group.listingType));
  const includedTab = tabGroups.filter((group) => !trendExcluded(group));
  const withHistory = includedTab.some((group) => group.priceHistory.length > 0);
  const scopeNote = tabGroups.length
    ? `Based on ${includedTab.length} of ${tabGroups.length} listings.`
    : 'No listings in this tab.';
  const historyNote = !includedTab.length
    ? (tabGroups.length ? 'No listings match the current trend filters.' : '')
    : withHistory
      ? 'Source: HouseSigma listing history.'
      : 'No price history for the included listings.';
  els.trendSub.textContent = [scopeNote, historyNote].filter(Boolean).join(' ');
  els.trendSummary.replaceChildren(...types.map((type) => renderTrendCard(type, tabGroups)));
  renderTrackedTrend(types);
  const events = collectPriceChanges(includedTab);
  els.trendList.replaceChildren(...events.map(renderTrendEvent));
  els.trendList.hidden = events.length === 0;
  els.trendEmpty.hidden = events.length > 0;
  if (!events.length) {
    els.trendEmpty.textContent = !tabGroups.length
      ? 'No listings in this tab.'
      : includedTab.length === 0
        ? 'No listings match these trend filters.'
        : withHistory
          ? 'No individual listing repricings since these units were listed.'
          : 'No price history for the included listings.';
  }
  renderTrendProperties(tabGroups, includedTab);
  syncTrendFilterControls();
}

function renderCardMedia(group) {
  if (!group.images || !group.images.length) return null;
  const gallery = el('div', {
    class: 'card-gallery',
    role: 'region',
    'aria-label': `Photos of ${group.address}`,
  });
  const countEl = el('span', { class: 'card-gallery-count' });
  const prevBtn = el('button', {
    type: 'button',
    class: 'card-gallery-nav is-prev',
    'aria-label': 'Previous photo',
  }, '‹');
  const nextBtn = el('button', {
    type: 'button',
    class: 'card-gallery-nav is-next',
    'aria-label': 'Next photo',
  }, '›');
  const mediaNode = el('div', { class: 'card-media' }, gallery, prevBtn, nextBtn, countEl);

  const syncGalleryUi = () => {
    const total = gallery.children.length;
    if (!total) {
      mediaNode.remove();
      return;
    }
    const width = gallery.clientWidth || 1;
    const index = Math.min(total - 1, Math.max(0, Math.round(gallery.scrollLeft / width)));
    const multi = total > 1;
    prevBtn.hidden = !multi;
    nextBtn.hidden = !multi;
    countEl.hidden = !multi;
    if (multi) {
      prevBtn.disabled = index <= 0;
      nextBtn.disabled = index >= total - 1;
      countEl.textContent = `${index + 1} / ${total}`;
    }
  };

  for (let i = 0; i < group.images.length; i += 1) {
    const imgNode = el('img', {
      class: 'card-image',
      src: group.images[i],
      alt: `${group.address} photo ${i + 1}`,
      loading: 'lazy',
      decoding: 'async',
      referrerpolicy: 'no-referrer',
    });
    const slide = el('div', { class: 'card-slide' }, imgNode);
    imgNode.addEventListener('error', () => {
      slide.remove();
      syncGalleryUi();
    }, { once: true });
    gallery.append(slide);
  }

  prevBtn.addEventListener('click', () => {
    gallery.scrollBy({ left: -(gallery.clientWidth || 300), behavior: 'smooth' });
  });
  nextBtn.addEventListener('click', () => {
    gallery.scrollBy({ left: gallery.clientWidth || 300, behavior: 'smooth' });
  });
  gallery.addEventListener('scroll', syncGalleryUi, { passive: true });
  syncGalleryUi();
  return mediaNode;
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
  const removedFromTrend = state.trendExcluded.has(group.key);
  const topMeta = [
    removedFromTrend ? el('span', { class: 'card-removed' }, 'Removed from trend') : null,
    group.listedAge ? el('span', { class: 'card-age' }, group.listedAge) : null,
  ].filter(Boolean);
  const mediaNode = renderCardMedia(group);
  return el('article', { class: 'card' },
    mediaNode,
    el('div', { class: 'card-top' },
      el('span', { class: meta.badgeClass }, meta.label),
      topMeta.length ? el('div', { class: 'card-top-meta' }, ...topMeta) : null,
    ),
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
  if (state.query && !group.searchText.includes(state.query)) return false;
  return !trendFilterExcluded(group);
}

function render() {
  const visible = groups.filter(matchesFilters).sort(SORTERS[state.sort] || SORTERS['price-desc']);
  els.listings.replaceChildren(...visible.map(renderCard));
  els.empty.hidden = visible.length > 0;
  if (!visible.length) {
    els.empty.textContent = groups.length
      ? 'No listings match these filters.'
      : 'No listings found.';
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
  els.empty.textContent = `Could not load listings (${error.message}). Try again later.`;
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
    setupTrendFilters();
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
els.sort.addEventListener('change', () => {
  state.sort = els.sort.value;
  render();
});

els.trendBeds.addEventListener('click', (event) => {
  const chip = event.target.closest('button[data-chip]');
  if (!chip) return;
  const value = chip.dataset.chip;
  if (value === 'all') {
    state.trendBeds = new Set(trendBedValues);
  } else if (state.trendBeds.has(value)) {
    state.trendBeds.delete(value);
  } else {
    state.trendBeds.add(value);
  }
  renderTrend();
  render();
});

els.trendParking.addEventListener('click', (event) => {
  const chip = event.target.closest('button[data-chip]');
  if (!chip) return;
  const value = chip.dataset.chip;
  if (value === 'all') {
    state.trendParking = new Set(trendParkingValues);
  } else if (state.trendParking.has(value)) {
    state.trendParking.delete(value);
  } else {
    state.trendParking.add(value);
  }
  renderTrend();
  render();
});

function readSqftInput(input) {
  if (!input) return null;
  const text = input.value.trim();
  if (!text) return null;
  const value = Number(text);
  return Number.isFinite(value) && value >= 0 ? value : null;
}

function applySqftInputs() {
  state.trendSqftMin = readSqftInput(els.trendSqftMin);
  state.trendSqftMax = readSqftInput(els.trendSqftMax);
  renderTrend();
  render();
}

els.trendSqftMin.addEventListener('input', applySqftInputs);
els.trendSqftMax.addEventListener('input', applySqftInputs);

els.trendReset.addEventListener('click', () => {
  state.trendBeds = new Set(trendBedValues);
  state.trendParking = new Set(trendParkingValues);
  state.trendSqftMin = null;
  state.trendSqftMax = null;
  els.trendSqftMin.value = '';
  els.trendSqftMax.value = '';
  renderTrend();
  render();
});

els.trendRestore.addEventListener('click', () => {
  state.trendExcluded.clear();
  saveExcludedKeys();
  renderTrend();
  render();
});

els.trendPropertyList.addEventListener('click', (event) => {
  const button = event.target.closest('button[data-trend-action]');
  if (!button) return;
  const key = button.dataset.key;
  if (!key) return;
  if (button.dataset.trendAction === 'remove') state.trendExcluded.add(key);
  else state.trendExcluded.delete(key);
  saveExcludedKeys();
  renderTrend();
  render();
});

load();
