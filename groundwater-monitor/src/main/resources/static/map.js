const BASIN_COLORS = {
  Musi: '#38bdf8',
  Manjira: '#a78bfa',
  Krishna: '#fbbf24',
  Godavari: '#34d399'
};

const MAP_BOUNDS = {
  minLat: 16.0,
  maxLat: 19.1,
  minLon: 77.6,
  maxLon: 81.1
};

const MAP_PADDING = 44;

function projectPoint(lat, lon, width, height) {
  const plotW = width - MAP_PADDING * 2;
  const plotH = height - MAP_PADDING * 2;
  const x = MAP_PADDING + ((lon - MAP_BOUNDS.minLon) / (MAP_BOUNDS.maxLon - MAP_BOUNDS.minLon)) * plotW;
  const y = height - MAP_PADDING - ((lat - MAP_BOUNDS.minLat) / (MAP_BOUNDS.maxLat - MAP_BOUNDS.minLat)) * plotH;
  return { x, y };
}

function renderStationMap(canvas, stations, selectedStationId) {
  const ctx = canvas.getContext('2d');
  const { width, height } = canvas;

  ctx.clearRect(0, 0, width, height);

  // Coordinate grid
  ctx.strokeStyle = '#1e293b';
  ctx.lineWidth = 1;
  ctx.fillStyle = '#64748b';
  ctx.font = '11px system-ui, sans-serif';

  for (let lat = 16.5; lat <= 19.0; lat += 0.5) {
    const p = projectPoint(lat, MAP_BOUNDS.minLon, width, height);
    ctx.beginPath();
    ctx.moveTo(MAP_PADDING, p.y);
    ctx.lineTo(width - MAP_PADDING, p.y);
    ctx.stroke();
    ctx.fillText(lat.toFixed(1) + '°N', 6, p.y + 4);
  }

  for (let lon = 78.0; lon <= 81.0; lon += 0.5) {
    const p = projectPoint(MAP_BOUNDS.minLat, lon, width, height);
    ctx.beginPath();
    ctx.moveTo(p.x, MAP_PADDING);
    ctx.lineTo(p.x, height - MAP_PADDING);
    ctx.stroke();
    ctx.fillText(lon.toFixed(1) + '°E', p.x - 16, height - 16);
  }

  // Plot stations
  const hitTargets = [];
  for (const station of stations) {
    const { x, y } = projectPoint(station.latitude, station.longitude, width, height);
    const isSelected = station.id === selectedStationId;

    ctx.beginPath();
    ctx.arc(x, y, isSelected ? 8 : 5.5, 0, Math.PI * 2);
    ctx.fillStyle = BASIN_COLORS[station.basin] || '#e2e8f0';
    ctx.fill();

    if (isSelected) {
      ctx.lineWidth = 2.5;
      ctx.strokeStyle = '#ffffff';
      ctx.stroke();
    }

    ctx.fillStyle = '#cbd5e1';
    ctx.font = '10px system-ui, sans-serif';
    ctx.fillText(station.stationCode, x + 9, y + 3);

    hitTargets.push({ station, x, y });
  }

  return hitTargets;
}

function findNearestStation(canvas, hitTargets, clientX, clientY) {
  const rect = canvas.getBoundingClientRect();
  const scaleX = canvas.width / rect.width;
  const scaleY = canvas.height / rect.height;
  const clickX = (clientX - rect.left) * scaleX;
  const clickY = (clientY - rect.top) * scaleY;

  let closest = null;
  let bestDist = 16;

  for (const item of hitTargets) {
    const dist = Math.hypot(item.x - clickX, item.y - clickY);
    if (dist < bestDist) {
      bestDist = dist;
      closest = item.station;
    }
  }
  return closest;
}