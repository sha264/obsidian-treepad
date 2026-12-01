import {access, appendFile, mkdir, readFile, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

const repository = 'sha264/obsidian-treepad';
const csvHeader = 'observed_at_utc,downloads\n';
const versionCsvHeader = 'observed_at_utc,version,downloads\n';
const minuteMs = 60 * 1000;
const hourMs = 60 * minuteMs;
const dayMs = 24 * hourMs;
const collectionIntervalHours = 2;
const chartDays = 30;
const hour = time => Math.floor(time / hourMs);

export async function fetchDownloads(fetchPage = fetch) {
  const headers = {Accept: 'application/vnd.github+json'};
  if (process.env.GITHUB_TOKEN) headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
  const downloadsByVersion = new Map();
  for (let page = 1; ; page++) {
    const url = `https://api.github.com/repos/${repository}/releases?per_page=100&page=${page}`;
    const response = await fetchPage(url, {headers, signal: AbortSignal.timeout(20_000)});
    if (!response.ok) throw new Error(`GitHub Releases API returned HTTP ${response.status} on page ${page}`);
    const releases = await response.json();
    for (const release of releases) {
      if (release.draft) continue;
      const asset = release.assets.find(({name}) => name === 'main.js');
      if (!asset) continue;
      if (typeof release.tag_name !== 'string' || !release.tag_name || downloadsByVersion.has(release.tag_name)) {
        throw new Error(`Invalid or duplicate release tag on page ${page}`);
      }
      if (!Number.isSafeInteger(asset.download_count) || asset.download_count < 0) {
        throw new Error(`Invalid main.js download count for release ${release.tag_name}`);
      }
      downloadsByVersion.set(release.tag_name, asset.download_count);
    }
    if (!response.headers.get('link')?.includes('rel="next"')) break;
  }
  if (!downloadsByVersion.size) throw new Error('No main.js release assets found');
  return downloadsByVersion;
}

function readHistory(csv) {
  if (!csv.startsWith(csvHeader)) throw new Error('Unexpected download history header');
  const history = [];
  for (const line of csv.slice(csvHeader.length).trimEnd().split('\n').filter(Boolean)) {
    const [observedAt, count, extra] = line.split(',');
    const time = Date.parse(observedAt);
    const downloads = Number(count);
    if (!Number.isFinite(time) || new Date(time).toISOString() !== observedAt ||
        !/^\d+$/.test(count) || !Number.isSafeInteger(downloads) || extra !== undefined ||
        time <= (history.at(-1)?.time ?? -Infinity)) {
      throw new Error(`Invalid download history row: ${line}`);
    }
    history.push({observedAt, time, downloads});
  }
  return history;
}

function chartX(start, end) {
  return time => (84 + 772 * (time - start) / (end - start)).toFixed(2);
}

function ticks(start, end, step) {
  const values = [];
  for (let value = start; value <= end; value += step) values.push(value);
  return values;
}

function countAxis(counts) {
  const min = Math.min(0, ...counts);
  const max = Math.max(0, ...counts);
  const roughStep = Math.max(1, Math.floor((max - min) / 5));
  const magnitude = 10 ** Math.floor(Math.log10(roughStep));
  const step = magnitude * [1, 2, 5, 10].find(unit => unit * magnitude >= roughStep);
  const bottom = Math.floor(min / step) * step;
  const top = Math.ceil((max + 1) / step) * step;
  const y = count => (216 - 174 * (count - bottom) / (top - bottom)).toFixed(2);
  const grid = ticks(bottom, top, step).map(count =>
    `<path d="M84 ${y(count)}H856" fill="none" stroke="${count === 0 ? '#8c959f' : '#d0d7de'}"/><text x="75" y="${y(count)}" dy=".35em" text-anchor="end">${count}</text>`);
  return {y, grid};
}

function dateLabels(positions, x, format) {
  return positions.map(time =>
    `<text x="${x(time)}" y="242" text-anchor="middle">${format(new Date(time).toISOString())}</text>`);
}

function chartSvg(title, grid, dates, series, timeLabel) {
  const height = dates.length ? 280 : 112;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="940" height="${height}" viewBox="0 0 940 ${height}" role="img" aria-labelledby="title">
  <title id="title">${title}</title>
  <rect width="940" height="${height}" rx="8" fill="#fff"/>
  <g fill="#24292f" font-family="system-ui,sans-serif" font-size="13">
    <text x="84" y="26" font-weight="600">${title}</text>
    ${grid.join('\n    ')}
    ${dates.join('\n    ')}
    ${series}
    ${timeLabel ? `<text x="470" y="263" text-anchor="middle" fill="#57606a">${timeLabel}</text>` : ''}
  </g>
</svg>
`;
}

function renderCumulativeChart(history) {
  const latest = history.at(-1).time;
  const points = history.filter(({time}) => time >= latest - chartDays * dayMs);
  const first = points[0].time;
  const padding = Math.max(0, hourMs - (latest - first)) / 2;
  const start = first - padding;
  const end = latest + padding;
  const x = chartX(start, end);
  const {y, grid} = countAxis(points.map(({downloads}) => downloads));
  const step = [15, 30, 60, 120, 240, 360, 720, 1440, 2880, 4320, 7200, 10080]
    .map(minutes => minutes * minuteMs).find(interval => interval * 5 >= end - start);
  const date = new Date(start).toISOString().slice(0, 10);
  const oneDay = date === new Date(end).toISOString().slice(0, 10);
  const dates = dateLabels(ticks(Math.ceil(start / step) * step, end, step), x, iso => {
    if (step >= dayMs) return iso.slice(0, 10);
    if (oneDay) return iso.slice(11, 16);
    return iso.slice(5, 16).replace('T', ' ');
  });
  const path = [];
  const markers = [];
  for (const [index, point] of points.entries()) {
    const joinsPrevious = index > 0 && hour(point.time) - hour(points[index - 1].time) <= collectionIntervalHours;
    const cx = x(point.time);
    const cy = y(point.downloads);
    path.push(`${joinsPrevious ? 'L' : 'M'}${cx} ${cy}`);
    if (!joinsPrevious || index === points.length - 1) markers.push(`<circle cx="${cx}" cy="${cy}" r="3"/>`);
  }
  const series = `<path d="${path.join(' ')}" fill="none" stroke="#0969da" stroke-width="2" stroke-linejoin="round"/>
    <g fill="#0969da">${markers.join('')}</g>`;
  return chartSvg('Cumulative downloads', grid, dates, series, oneDay ? `${date} UTC` : 'UTC');
}

export function dailyChanges(history) {
  const closingReadings = history.filter(({time}) => hour(time) % 24 === 23);
  const changes = [];
  for (const [index, reading] of closingReadings.entries()) {
    const previous = closingReadings[index - 1];
    if (previous && hour(reading.time) - hour(previous.time) === 24) {
      const time = Math.floor(reading.time / dayMs) * dayMs;
      changes.push({time, downloads: reading.downloads - previous.downloads});
    }
  }
  return changes;
}

function renderDailyChart(history) {
  const cutoff = Math.floor(history.at(-1).time / dayMs) * dayMs - (chartDays - 1) * dayMs;
  const changes = dailyChanges(history.filter(({time}) => time >= cutoff - dayMs))
    .filter(({time}) => time >= cutoff);
  if (!changes.length) {
    return chartSvg('Daily download change', [], [],
      '<text x="470" y="72" text-anchor="middle">Waiting for two consecutive daily readings</text>');
  }
  const start = changes[0].time;
  const end = changes.at(-1).time + dayMs;
  const x = chartX(start, end);
  const {y, grid} = countAxis(changes.map(({downloads}) => downloads));
  const step = Math.ceil((end - start) / (6 * dayMs)) * dayMs;
  const dates = dateLabels(ticks(start + dayMs / 2, end - dayMs / 2, step), x, iso => iso.slice(0, 10));
  const zero = Number(y(0));
  const width = Math.min(50, (Number(x(start + dayMs)) - Number(x(start))) * 0.65);
  const bars = changes.map(({time, downloads}) => {
    const value = Number(y(downloads));
    const top = downloads === 0 ? zero - 2 : Math.min(zero, value);
    const height = downloads === 0 ? 2 : Math.abs(value - zero);
    const color = downloads < 0 ? '#bc4c00' : '#0969da';
    return `<rect x="${(Number(x(time + dayMs / 2)) - width / 2).toFixed(2)}" y="${top.toFixed(2)}" width="${width.toFixed(2)}" height="${height.toFixed(2)}" fill="${color}"><title>${new Date(time).toISOString().slice(0, 10)} UTC: ${downloads}</title></rect>`;
  });
  return chartSvg('Daily download change', grid, dates, bars.join('\n    '), 'UTC');
}

function renderReadme(history) {
  const latest = history.at(-1);
  const rows = history.slice(-24).reverse().map(({observedAt, downloads}) =>
    `| ${observedAt.slice(0, 19).replace('T', ' ')} | ${downloads} |`).join('\n');
  return `# Treepad plugin downloads

**${latest.downloads} downloads** as of ${latest.observedAt.slice(0, 19).replace('T', ' ')} UTC.

![Cumulative downloads from the available readings, up to 30 days (UTC)](downloads.svg)

![Daily download changes from the available readings, up to 30 days (UTC)](daily-downloads.svg)

[Cumulative CSV](downloads.csv) · [Per-version CSV](downloads-by-version.csv) · [Collection runs](https://github.com/${repository}/actions/workflows/download-stats.yml)

Each observation sums the GitHub download counters for \`main.js\` across all published [releases](https://github.com/${repository}/releases), including prereleases. The counters include updates and direct GitHub downloads. Deleted or replaced assets can reduce the total.

GitHub Actions is scheduled every two hours at minute 17 of odd-numbered UTC hours. The timestamps record when the API was read, in UTC. Daily changes compare the readings from the 23:00 UTC hour on two consecutive days. A missing reading leaves a gap.

## Latest observations

| Observed at (UTC) | Downloads |
| --- | ---: |
${rows}
`;
}

async function writeDashboard(directory, history) {
  await writeFile(join(directory, 'README.md'), renderReadme(history));
  await writeFile(join(directory, 'downloads.svg'), renderCumulativeChart(history));
  await writeFile(join(directory, 'daily-downloads.svg'), renderDailyChart(history));
}

export async function recordDownloads(directory, downloadsByVersion, observed = new Date()) {
  let downloads = 0;
  for (const count of downloadsByVersion.values()) downloads += count;
  if (!downloadsByVersion.size || !Number.isSafeInteger(downloads) || downloads < 0) {
    throw new Error('Invalid download total');
  }
  const csvPath = join(directory, 'downloads.csv');
  const versionCsvPath = join(directory, 'downloads-by-version.csv');
  let csv = csvHeader;
  try {
    csv = await readFile(csvPath, 'utf8');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  const history = readHistory(csv);
  const time = observed.getTime();
  const observedAt = observed.toISOString();
  const previous = history.at(-1);
  if (previous && hour(time) <= hour(previous.time)) {
    await writeDashboard(directory, history);
    return false;
  }
  history.push({observedAt, time, downloads});
  const versionRows = Array.from(downloadsByVersion, ([version, count]) =>
    `${observedAt},"${version.replaceAll('"', '""')}",${count}\n`).join('');
  await mkdir(directory, {recursive: true});
  if (previous) await access(versionCsvPath);
  await writeDashboard(directory, history);
  if (previous) await appendFile(versionCsvPath, versionRows);
  else await writeFile(versionCsvPath, versionCsvHeader + versionRows);
  await writeFile(csvPath, `${csv.trimEnd()}\n${observedAt},${downloads}\n`);
  return true;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const directory = process.argv[2];
  if (!directory) throw new Error('Usage: node scripts/record-downloads.mjs <history-directory>');
  const downloads = await fetchDownloads();
  const recorded = await recordDownloads(directory, downloads);
  console.log(recorded ? `Recorded downloads for ${downloads.size} releases` : 'This UTC hour is already recorded');
}
