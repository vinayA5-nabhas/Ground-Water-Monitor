const mapCanvas = document.getElementById('station-map');
const basinFilter = document.getElementById('basin-filter');
const basinCardsEl = document.getElementById('basin-cards');
const stationsBody = document.getElementById('stations-body');
const stationCountEl = document.getElementById('station-count');
const detailTitle = document.getElementById('detail-title');
const detailEmpty = document.getElementById('detail-empty');
const detailContent = document.getElementById('detail-content');
const stationMeta = document.getElementById('station-meta');
const readingsBody = document.getElementById('readings-body');
const readingForm = document.getElementById('reading-form');
const waterLevelInput = document.getElementById('water-level-input');
const sourceInput = document.getElementById('source-input');
const formStatus = document.getElementById('form-status');

let currentStations = [];
let mapHitTargets = [];
let selectedStationId = null;

async function loadBasins() {
  const res = await fetch('/api/stations/basins');
  const basins = await res.json();

  basinCardsEl.innerHTML = '';
  for (const b of basins) {
    const card = document.createElement('div');
    card.className = 'basin-card';
    card.innerHTML = `<strong>${b.basin}</strong>: ${b.stationCount} wells (avg ${b.averageWellDepthMeters}m)`;
    basinCardsEl.appendChild(card);

    const opt = document.createElement('option');
    opt.value = b.basin;
    opt.textContent = b.basin;
    basinFilter.appendChild(opt);
  }
}

async function loadStations(basin = '') {
  const url = basin ? `/api/stations?basin=${encodeURIComponent(basin)}` : '/api/stations';
  const res = await fetch(url);
  currentStations = await res.json();

  stationCountEl.textContent = currentStations.length;
  renderStationsTable();
  mapHitTargets = renderStationMap(mapCanvas, currentStations, selectedStationId);
}

function renderStationsTable() {
  stationsBody.innerHTML = '';

  for (const s of currentStations) {
    const tr = document.createElement('tr');
    if (s.id === selectedStationId) {
      tr.classList.add('selected');
    }

    const cells = [
      s.stationCode,
      s.name,
      s.basin,
      s.latitude.toFixed(4),
      s.longitude.toFixed(4),
      s.wellDepthMeters.toFixed(1),
      s.latestWaterLevelMeters != null ? s.latestWaterLevelMeters.toFixed(2) : '—',
      s.latestRecordedAt ? s.latestRecordedAt.replace('T', ' ').replace('Z', '') : '—'
    ];

    for (const val of cells) {
      const td = document.createElement('td');
      td.textContent = val;
      tr.appendChild(td);
    }

    tr.addEventListener('click', () => selectStation(s.id));
    stationsBody.appendChild(tr);
  }
}

async function selectStation(id) {
  selectedStationId = id;
  formStatus.textContent = '';

  const res = await fetch(`/api/stations/${id}`);
  if (!res.ok) return;

  const detail = await res.json();
  const st = detail.station;

  detailTitle.textContent = `${st.stationCode} — ${st.name}`;
  detailEmpty.classList.add('hidden');
  detailContent.classList.remove('hidden');

  stationMeta.innerHTML = '';
  const metaItems = [
    ['Basin', st.basin],
    ['Coordinates', `${st.latitude.toFixed(4)}, ${st.longitude.toFixed(4)}`],
    ['Well Depth', `${st.wellDepthMeters} m`],
    ['Thresholds (Warn / Crit)', `${st.warningThresholdMeters} m / ${st.criticalThresholdMeters} m`]
  ];

  for (const [label, value] of metaItems) {
    const div = document.createElement('div');
    div.className = 'meta-item';
    const span = document.createElement('span');
    span.textContent = label;
    div.appendChild(span);
    div.appendChild(document.createTextNode(value));
    stationMeta.appendChild(div);
  }

  readingsBody.innerHTML = '';
  const reversed = [...detail.readings].reverse();
  for (const r of reversed) {
    const tr = document.createElement('tr');
    const rowVals = [
      r.recordedAt.replace('T', ' ').replace('Z', ''),
      r.waterLevelMeters.toFixed(2),
      r.source
    ];
    for (const val of rowVals) {
      const td = document.createElement('td');
      td.textContent = val;
      tr.appendChild(td);
    }
    readingsBody.appendChild(tr);
  }

  renderStationsTable();
  mapHitTargets = renderStationMap(mapCanvas, currentStations, selectedStationId);
}

mapCanvas.addEventListener('click', (e) => {
  const hit = findNearestStation(mapCanvas, mapHitTargets, e.clientX, e.clientY);
  if (hit) {
    selectStation(hit.id);
  }
});

basinFilter.addEventListener('change', () => {
  loadStations(basinFilter.value);
});

readingForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!selectedStationId) return;

  const level = parseFloat(waterLevelInput.value);
  const source = sourceInput.value.trim() || 'MANUAL';

  const res = await fetch(`/api/stations/${selectedStationId}/readings`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ waterLevelMeters: level, source })
  });

  if (!res.ok) {
    formStatus.textContent = 'Failed to save reading.';
    return;
  }

  waterLevelInput.value = '';
  formStatus.textContent = 'Reading saved.';
  await loadStations(basinFilter.value);
  await selectStation(selectedStationId);
});

(async function init() {
  await loadBasins();
  await loadStations();
})();