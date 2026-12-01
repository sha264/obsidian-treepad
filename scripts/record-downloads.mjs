import {mkdir, readFile, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

const repository = 'sha264/obsidian-treepad';
const csvHeader = 'observed_at_utc,downloads\n';
const hourMs = 60 * 60 * 1000;
const chartWindowMs = 30 * 24 * hourMs;

export async function fetchDownloadTotal(fetchPage = fetch) {
  const headers = {Accept: 'application/vnd.github+json'};
  if (process.env.GITHUB_TOKEN) headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
  let total = 0;
  let foundAsset = false;
  for (let page = 1; ; page++) {
    const url = `https://api.github.com/repos/${repository}/releases?per_page=100&page=${page}`;
    const response = await fetchPage(url, {headers, signal: AbortSignal.timeout(20_000)});
    if (!response.ok) throw new Error(`GitHub Releases API returned HTTP ${response.status} on page ${page}`);
    const releases = await response.json();
    for (const release of releases) {
      if (release.draft || release.prerelease) continue;
      const asset = release.assets.find(({name}) => name === 'main.js');
      if (!asset) continue;
      if (!Number.isSafeInteger(asset.download_count) || asset.download_count < 0) {
        throw new Error(`Invalid main.js download count for release ${release.tag_name}`);
      }
      total += asset.download_count;
      foundAsset = true;
    }
    if (!response.headers.get('link')?.includes('rel="next"')) break;
  }
  if (!foundAsset || !Number.isSafeInteger(total)) throw new Error('No valid main.js download total');
  return total;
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

function renderChart(history) {
  const end = history.at(-1).time;
  const start = end - chartWindowMs;
  const points = history.filter(({time}) => time >= start);
  const counts = points.map(({downloads}) => downloads);
  const min = Math.max(0, Math.min(...counts) - 1);
  const max = Math.max(...counts) + 1;
  const x = time => (84 + 772 * (time - start) / chartWindowMs).toFixed(2);
  const y = count => (216 - 174 * (count - min) / (max - min)).toFixed(2);
  const hour = time => Math.floor(time / hourMs);
  const path = [];
  const markers = [];
  for (const [index, point] of points.entries()) {
    const joinsPrevious = index > 0 && hour(point.time) - hour(points[index - 1].time) === 1;
    const cx = x(point.time);
    const cy = y(point.downloads);
    path.push(`${joinsPrevious ? 'L' : 'M'}${cx} ${cy}`);
    if (!joinsPrevious || index === points.length - 1) markers.push(`<circle cx="${cx}" cy="${cy}" r="3"/>`);
  }
  const dates = [start, start + chartWindowMs / 2, end].map(time =>
    `<text x="${x(time)}" y="242" text-anchor="middle">${new Date(time).toISOString().slice(0, 10)}</text>`);
  const ticks = new Set([min, Math.round((min + max) / 2), max]);
  const grid = [...ticks].map(count =>
    `<path d="M84 ${y(count)}H856" fill="none" stroke="#d0d7de"/><text x="75" y="${y(count)}" dy=".35em" text-anchor="end">${count}</text>`);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="940" height="270" viewBox="0 0 940 270" role="img" aria-labelledby="title">
  <title id="title">Cumulative Treepad downloads over the last 30 days (UTC)</title>
  <rect width="940" height="270" rx="8" fill="#fff"/>
  <g fill="#24292f" font-family="system-ui,sans-serif" font-size="13">
    <text x="84" y="26" font-weight="600">Downloads</text>
    ${grid.join('\n    ')}
    ${dates.join('\n    ')}
  </g>
  <path d="${path.join(' ')}" fill="none" stroke="#0969da" stroke-width="2" stroke-linejoin="round"/>
  <g fill="#0969da">${markers.join('')}</g>
</svg>
`;
}

function renderReadme(history) {
  const latest = history.at(-1);
  const rows = history.slice(-24).reverse().map(({observedAt, downloads}) =>
    `| ${observedAt.slice(0, 19).replace('T', ' ')} | ${downloads} |`).join('\n');
  return `# Treepad plugin downloads

**${latest.downloads} downloads** as of ${latest.observedAt.slice(0, 19).replace('T', ' ')} UTC.

![Cumulative downloads over the past 30 days (UTC)](downloads.svg)

[Full CSV history](downloads.csv) · [Collection runs](https://github.com/${repository}/actions/workflows/download-stats.yml)

Each observation sums the GitHub download counters for \`main.js\` across all published stable [releases](https://github.com/${repository}/releases). The counters include updates and direct GitHub downloads. Deleted or replaced assets can reduce the total.

GitHub Actions is scheduled at minute 17 of every hour. The timestamps record when the API was read, in UTC. Missing hours appear as gaps in the chart.

## Latest observations

| Observed at (UTC) | Downloads |
| --- | ---: |
${rows}
`;
}

export async function recordDownloads(directory, downloads, observed = new Date()) {
  if (!Number.isSafeInteger(downloads) || downloads < 0) throw new Error('Invalid download total');
  const csvPath = join(directory, 'downloads.csv');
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
  if (previous && Math.floor(time / hourMs) <= Math.floor(previous.time / hourMs)) return false;
  history.push({observedAt, time, downloads});
  await mkdir(directory, {recursive: true});
  await writeFile(join(directory, 'README.md'), renderReadme(history));
  await writeFile(join(directory, 'downloads.svg'), renderChart(history));
  await writeFile(csvPath, `${csv.trimEnd()}\n${observedAt},${downloads}\n`);
  return true;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const directory = process.argv[2];
  if (!directory) throw new Error('Usage: node scripts/record-downloads.mjs <history-directory>');
  const total = await fetchDownloadTotal();
  const recorded = await recordDownloads(directory, total);
  console.log(recorded ? `Recorded ${total} downloads` : 'This UTC hour is already recorded');
}
