const queryElement = <ElementType extends Element>(selector: string) =>
  document.querySelector<ElementType>(selector)!;
const sleep = (milliseconds: number) =>
  new Promise<void>((resolve) =>
    setTimeout(resolve, Math.max(0, milliseconds)),
  );
const formatNumber = (number: number) => Math.round(number).toLocaleString("en-US");
const escapeHtml = (value: unknown) =>
  String(value).replace(/[&<>"']/g, (character) => "&#" + character.charCodeAt(0) + ";");
const sumNumbers = (numbers: number[]) =>
  numbers.reduce((runningTotal, number) => runningTotal + number, 0);
const MONTH_NAMES = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];
const WEEKDAY_NAMES = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
];
const formatMonthDay = (date: string | undefined) =>
  date ? MONTH_NAMES[+date.slice(5, 7) - 1] + " " + +date.slice(8, 10) : "–";
const setStatus = (message: string, isError = false) => {
  queryElement<HTMLElement>("#status").textContent = message;
  queryElement<HTMLElement>("#status").className = isError ? "err" : "";
};
const IGNORED_FILE_PATH =
  /(^|\/)(package-lock\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb|Cargo\.lock|composer\.lock|poetry\.lock|Gemfile\.lock|go\.sum)$|\.min\.(js|css)$|(^|\/)(dist|build|vendor|node_modules)\//;

const currentYear = new Date().getFullYear();
for (let year = currentYear; year >= 2008; year--)
  queryElement<HTMLSelectElement>("#year").add(
    new Option(
      year + (year === currentYear ? " (so far)" : ""),
      String(year),
    ),
  );

// ── GitHub client: localStorage cache, search pacing, rate-limit handling
const store = {
  get<ValueType>(key: string): ValueType | null {
    try {
      const cachedValue = localStorage.getItem(key);
      return cachedValue === null
        ? null
        : (JSON.parse(cachedValue) as ValueType);
    } catch {
      return null;
    }
  },
  set(key: string, value: unknown) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch {
      /* full or blocked: run uncached */
    }
  },
};
let githubToken = "";
let coreRequestsMade = 0;
let lastSearchRequestAt = 0;
class RateLimit extends Error {}

async function requestGitHub(
  path: string,
  {
    cacheTtlHours = 24,
    onlyUseCachedData = false,
    transformResponse = (responseData: any) => responseData,
  }: {
    cacheTtlHours?: number;
    onlyUseCachedData?: boolean;
    transformResponse?: (responseData: any) => any;
  } = {},
) {
  const cacheKey = "ghw:" + path;
  const cachedEntry = store.get<{ t: number; d: any }>(cacheKey);
  if (
    cachedEntry &&
    Date.now() - cachedEntry.t < cacheTtlHours * 3.6e6
  )
    return cachedEntry.d;
  if (onlyUseCachedData) return undefined;
  const isSearchRequest = path.startsWith("/search/");
  for (;;) {
    if (isSearchRequest) {
      await sleep(lastSearchRequestAt + (githubToken ? 2100 : 6100) - Date.now());
      lastSearchRequestAt = Date.now();
    } else coreRequestsMade++;
    const response = await fetch("https://api.github.com" + path, {
      headers: {
        Accept: "application/vnd.github+json",
        ...(githubToken ? { Authorization: "Bearer " + githubToken } : {}),
      },
    });
    if (response.status === 403 || response.status === 429) {
      const resetTime = Number(response.headers.get("x-ratelimit-reset") ?? 0),
        waitMilliseconds = resetTime * 1000 - Date.now();
      if (response.headers.get("x-ratelimit-remaining") === "0") {
        if (isSearchRequest && waitMilliseconds < 70000) {
          setStatus(
            `Search limit reached, continuing in ${Math.ceil(waitMilliseconds / 1000)}s…`,
          );
          await sleep(waitMilliseconds + 1000);
          continue;
        }
        throw new RateLimit(
          `GitHub’s rate limit is used up until ${new Date(resetTime * 1000).toLocaleTimeString()}. Try again then; finished requests are cached.`,
        );
      }
      const retryAfterSeconds =
        Number(response.headers.get("retry-after") ?? 0) || 30;
      setStatus(`GitHub asked to slow down, retrying in ${retryAfterSeconds}s…`);
      await sleep(retryAfterSeconds * 1000);
      continue;
    }
    if ([404, 409, 451].includes(response.status)) return null;
    if (!response.ok) throw new Error(`GitHub returned ${response.status}.`);
    const responseData = transformResponse(await response.json());
    store.set(cacheKey, { t: Date.now(), d: responseData });
    return responseData;
  }
}
const transformCommitSearchResponse = (response: any) => ({
  total_count: response.total_count,
  items: response.items.map((item: any) => ({
    sha: item.sha,
    repo: item.repository.full_name,
    date: item.commit.author.date,
    merge: (item.parents?.length ?? 0) > 1,
  })),
});
const transformIssueSearchResponse = (response: any) => ({
  total_count: response.total_count,
  items: response.items.map((item: any) => ({
    repo: item.repository_url.split("/repos/")[1],
    number: item.number,
  })),
});

async function searchGitHub(
  searchType: string,
  query: string,
  maximumPages = 10,
  stopWhenTotalExceeds = Infinity,
) {
  const items = [];
  let totalCount = 0;
  for (let pageNumber = 1; pageNumber <= maximumPages; pageNumber++) {
    const response = await requestGitHub(
      `/search/${searchType}?q=${encodeURIComponent(query)}&per_page=100&page=${pageNumber}`,
      {
        cacheTtlHours: 6,
        transformResponse:
          searchType === "commits"
            ? transformCommitSearchResponse
            : transformIssueSearchResponse,
      },
    );
    if (!response) break;
    totalCount = response.total_count;
    items.push(...response.items);
    if (
      totalCount > stopWhenTotalExceeds ||
      response.items.length < 100 ||
      items.length >= Math.min(totalCount, 1000)
    )
      break;
  }
  return { total: totalCount, items };
}

// Evenly spread order, so a partial LOC sample still covers the whole year.
function spreadEvenly<T>(values: T[]): T[] {
  const spreadValues: T[] = [];
  const usedIndexes = new Set<number>();
  for (
    let binaryIndex = 0;
    spreadValues.length < values.length && binaryIndex < values.length * 4;
    binaryIndex++
  ) {
    let fractionalPosition = 0;
    let binaryWeight = 0.5;
    for (
      let remainingBits = binaryIndex;
      remainingBits;
      remainingBits >>= 1, binaryWeight /= 2
    )
      if (remainingBits & 1) fractionalPosition += binaryWeight;
    const valueIndex = Math.floor(fractionalPosition * values.length);
    if (!usedIndexes.has(valueIndex)) {
      usedIndexes.add(valueIndex);
      spreadValues.push(values[valueIndex]);
    }
  }
  values.forEach((value, valueIndex) => {
    if (!usedIndexes.has(valueIndex)) spreadValues.push(value);
  });
  return spreadValues;
}

// ── Collection
interface YearSummary {
  login: string;
  name: string | null;
  avatar: string | null;
  year: number;
  commits: number;
  repositoryCount: number;
  pullRequests: number;
  mergedPullRequests: number;
  issues: number;
  reviews: number;
  linesAdded: number;
  linesDeleted: number;
  commitsByDay: Record<string, number>;
  commitsByHour: number[];
  topRepositories: { name: string; commits: number; language: string | null }[];
  languages: [string, number][];
  notes: string[];
}

async function collectYearSummary(username: string, year: number): Promise<YearSummary> {
  const notes: string[] = [];
  const padMonth = (monthNumber: number) => String(monthNumber).padStart(2, "0");
  const dateRange = `${year}-01-01..${year}-12-31`;
  const cacheTtlHours = year < currentYear ? Infinity : 24;
  const maximumCoreRequests = githubToken ? 4500 : 55;
  coreRequestsMade = 0;
  let stoppedByRateLimit = false;
  const requestDetails = async (
    path: string,
    transformResponse: (responseData: any) => any,
    requestLimit = maximumCoreRequests,
  ) => {
    try {
      return await requestGitHub(path, {
        cacheTtlHours,
        transformResponse,
        onlyUseCachedData:
          stoppedByRateLimit || coreRequestsMade >= requestLimit,
      });
    } catch (error) {
      if (error instanceof RateLimit) {
        stoppedByRateLimit = true;
        return undefined;
      }
      throw error;
    }
  };

  setStatus("Looking up the account…");
  const profile = await requestGitHub(`/users/${encodeURIComponent(username)}`, {
    transformResponse: (userProfile: any) => ({
      login: userProfile.login,
      name: userProfile.name,
      avatar_url: userProfile.avatar_url,
    }),
  });
  if (!profile) throw new Error(`No GitHub account called “${username}”.`);
  const githubLogin = profile.login;

  setStatus(
    "Searching commits… (GitHub allows 10 searches a minute without a token)",
  );
  const commitsBySha = new Map<string, any>();
  const collectCommits = (commitItems: any[]) =>
    commitItems.forEach((commitItem: any) =>
      commitsBySha.has(commitItem.sha) ||
      commitsBySha.set(commitItem.sha, commitItem),
    );
  const wholeYearCommits = await searchGitHub(
    "commits",
    `author:${githubLogin} author-date:${dateRange}`,
    10,
    1000,
  );
  if (wholeYearCommits.total <= 1000) collectCommits(wholeYearCommits.items);
  else
    for (let monthNumber = 1; monthNumber <= 12; monthNumber++) {
      setStatus(`Searching commits, ${MONTH_NAMES[monthNumber - 1]}…`);
      const lastDayOfMonth = new Date(Date.UTC(year, monthNumber, 0)).getUTCDate();
      const monthlyCommits = await searchGitHub(
        "commits",
        `author:${githubLogin} author-date:${year}-${padMonth(monthNumber)}-01..${year}-${padMonth(monthNumber)}-${lastDayOfMonth}`,
      );
      collectCommits(monthlyCommits.items);
      if (monthlyCommits.total > 1000)
        notes.push(
          `${MONTH_NAMES[monthNumber - 1]} has ${formatNumber(monthlyCommits.total)} commits; search returns at most 1,000.`,
        );
    }
  const allCommits = [...commitsBySha.values()];
  const nonMergeCommits = allCommits.filter((commit) => !commit.merge);
  if (allCommits.length > nonMergeCommits.length)
    notes.push(`${allCommits.length - nonMergeCommits.length} merge commits left out.`);

  const commitsByDay: Record<string, number> = {};
  const commitsByHour = Array(24).fill(0);
  const commitsByRepository = new Map();
  for (const commit of nonMergeCommits) {
    const commitDay = commit.date.slice(0, 10);
    commitsByDay[commitDay] = (commitsByDay[commitDay] || 0) + 1;
    commitsByHour[+commit.date.slice(11, 13)]++; // Author's local hour, from the date's UTC offset.
    commitsByRepository.set(
      commit.repo,
      (commitsByRepository.get(commit.repo) || 0) + 1,
    );
  }

  setStatus("Counting pull requests and issues…");
  const countIssuesAndPullRequests = async (query: string) =>
    (await searchGitHub("issues", query, 1)).total;
  const pullRequestCount = await countIssuesAndPullRequests(
    `author:${githubLogin} type:pr created:${dateRange}`,
  );
  const mergedPullRequestCount = await countIssuesAndPullRequests(
    `author:${githubLogin} type:pr is:merged created:${dateRange}`,
  );
  const issueCount = await countIssuesAndPullRequests(
    `author:${githubLogin} type:issue created:${dateRange}`,
  );

  setStatus("Checking top repositories…");
  const topRepositories = [];
  for (const [repositoryName, repositoryCommitCount] of [...commitsByRepository]
    .sort((firstRepository, secondRepository) => secondRepository[1] - firstRepository[1])
    .slice(0, 6)) {
    const repositoryDetails = await requestDetails(`/repos/${repositoryName}`, (repository: any) => ({
      language: repository.language,
    }));
    topRepositories.push({
      name: repositoryName,
      commits: repositoryCommitCount,
      language: repositoryDetails?.language ?? null,
    });
  }
  const commitsByLanguage = new Map();
  topRepositories.forEach(
    (repository) =>
      repository.language &&
      commitsByLanguage.set(
        repository.language,
        (commitsByLanguage.get(repository.language) || 0) + repository.commits,
      ),
  );
  const languages = [...commitsByLanguage].sort(
    (firstLanguage, secondLanguage) => secondLanguage[1] - firstLanguage[1],
  );

  setStatus("Counting reviews…");
  const reviewedPullRequests = await searchGitHub(
    "issues",
    `type:pr reviewed-by:${githubLogin} -author:${githubLogin} updated:>=${year}-01-01`,
  );
  const reviewRequestLimit =
    coreRequestsMade +
    Math.max(10, Math.floor((maximumCoreRequests - coreRequestsMade) * 0.3));
  let reviewCount = 0;
  let scannedPullRequestCount = 0;
  for (const pullRequest of reviewedPullRequests.items) {
    const pullRequestReviews = await requestDetails(
      `/repos/${pullRequest.repo}/pulls/${pullRequest.number}/reviews?per_page=100`,
      (reviews: any[]) =>
        reviews.map((review: any) => ({
          login: review.user?.login,
          submittedAt: review.submitted_at,
        })),
      reviewRequestLimit,
    );
    if (pullRequestReviews === undefined) continue;
    scannedPullRequestCount++;
    reviewCount += (pullRequestReviews || []).filter(
      (review: any) =>
        review.login?.toLowerCase() === githubLogin.toLowerCase() &&
        review.submittedAt?.startsWith(String(year)),
    ).length;
  }
  if (scannedPullRequestCount < reviewedPullRequests.total) {
    reviewCount = scannedPullRequestCount
      ? Math.round(
          (reviewCount * reviewedPullRequests.total) / scannedPullRequestCount,
        )
      : reviewedPullRequests.total;
    notes.push(
      scannedPullRequestCount
        ? `Reviews estimated from ${scannedPullRequestCount} of ${reviewedPullRequests.total} reviewed pull requests.`
        : "Reviews shown as the number of pull requests reviewed.",
    );
  }

  let linesAdded = 0;
  let linesDeleted = 0;
  let measuredCommitCount = 0;
  const commitsToMeasure = spreadEvenly(
    [...nonMergeCommits].sort((firstCommit, secondCommit) =>
      firstCommit.date.localeCompare(secondCommit.date),
    ),
  );
  for (const commit of commitsToMeasure) {
    setStatus(
      `Measuring lines of code… ${measuredCommitCount} of ${nonMergeCommits.length} commits`,
    );
    const commitDetails = await requestDetails(
      `/repos/${commit.repo}/commits/${commit.sha}`,
      (details: any) => ({
        files: (details.files || []).map((file: any) => [
          file.filename,
          file.additions,
          file.deletions,
        ]),
        stats: details.stats,
      }),
    );
    if (!commitDetails) continue;
    measuredCommitCount++;
    if (commitDetails.files.length)
      commitDetails.files.forEach(
        ([filePath, additions, deletions]: [string, number, number]) => {
        if (!IGNORED_FILE_PATH.test(filePath)) {
          linesAdded += additions;
          linesDeleted += deletions;
        }
        },
      );
    else {
      linesAdded += commitDetails.stats?.additions || 0;
      linesDeleted += commitDetails.stats?.deletions || 0;
    }
  }
  const measurementCoverage = nonMergeCommits.length
    ? measuredCommitCount / nonMergeCommits.length
    : 1;
  if (measurementCoverage < 1 && measuredCommitCount) {
    linesAdded = Math.round(linesAdded / measurementCoverage);
    linesDeleted = Math.round(linesDeleted / measurementCoverage);
    notes.push(
      `Lines of code estimated from ${measuredCommitCount} of ${nonMergeCommits.length} commits because of GitHub’s hourly limit. Run again later to measure more; results are saved in this browser.`,
    );
  }
  notes.push(
    "Lockfiles and build output are not counted. All figures are estimates from public data.",
  );
  return {
    login: githubLogin,
    name: profile.name,
    avatar: profile.avatar_url,
    year,
    commits: nonMergeCommits.length,
    repositoryCount: commitsByRepository.size,
    pullRequests: pullRequestCount,
    mergedPullRequests: mergedPullRequestCount,
    issues: issueCount,
    reviews: reviewCount,
    linesAdded,
    linesDeleted,
    commitsByDay,
    commitsByHour,
    topRepositories,
    languages,
    notes,
  };
}

// ── Rendering
function createContributionCalendar(year: number, commitsByDay: Record<string, number>) {
  const firstDayOfYear = Date.UTC(year, 0, 1);
  const lastDayOfYear = Date.UTC(year, 11, 31);
  const maximumDailyCommits = Math.max(1, ...Object.values(commitsByDay));
  let calendarHtml = "";
  const activeDays: string[] = [];
  let longestStreak = { count: 0, start: "", end: "" };
  let currentStreakLength = 0;
  let streakStartDate: string | undefined;
  let busiestDay = { count: 0, date: "" };
  for (
    let timestamp =
      firstDayOfYear - new Date(firstDayOfYear).getUTCDay() * 864e5;
    timestamp <=
    lastDayOfYear + (6 - new Date(lastDayOfYear).getUTCDay()) * 864e5;
    timestamp += 864e5
  ) {
    const dateKey = new Date(timestamp).toISOString().slice(0, 10);
    const dailyCommitCount = commitsByDay[dateKey] || 0;
    const isInSelectedYear =
      timestamp >= firstDayOfYear && timestamp <= lastDayOfYear;
    calendarHtml += isInSelectedYear
      ? `<i style="--l:${dailyCommitCount ? Math.ceil((dailyCommitCount / maximumDailyCommits) * 4) : 0}" title="${dateKey}: ${dailyCommitCount} commit${dailyCommitCount === 1 ? "" : "s"}"></i>`
      : '<i class="x"></i>';
    if (!isInSelectedYear) continue;
    if (dailyCommitCount) {
      currentStreakLength++;
      if (currentStreakLength === 1) streakStartDate = dateKey;
      if (currentStreakLength > longestStreak.count)
        longestStreak = {
          count: currentStreakLength,
          start: streakStartDate!,
          end: dateKey,
        };
      activeDays.push(dateKey);
    } else currentStreakLength = 0;
    if (dailyCommitCount > busiestDay.count)
      busiestDay = { count: dailyCommitCount, date: dateKey };
  }
  return {
    html: calendarHtml,
    active: activeDays.length,
    best: longestStreak,
    busiest: busiestDay,
  };
}
const createBarChart = (
  values: number[],
  getLabel: (index: number) => string | number,
  highlightedIndex: number,
) => {
  const maximumValue = Math.max(1, ...values);
  return `<div class="chart">${values.map((value, index) => `<div class="col${index === highlightedIndex ? " hi" : ""}" title="${value}"><span style="--h:${(value / maximumValue) * 100}%"></span><small>${getLabel(index)}</small></div>`).join("")}</div>`;
};

function renderYearSummary(summary: YearSummary): void {
  const calendar = createContributionCalendar(
    summary.year,
    summary.commitsByDay,
  );
  const getMaximumIndex = (values: number[]) =>
    values.indexOf(Math.max(...values));
  const monthlyCommits = Array(12).fill(0);
  const weekdayCommits = Array(7).fill(0);
  for (const [dateKey, dailyCommitCount] of Object.entries(
    summary.commitsByDay,
  )) {
    monthlyCommits[+dateKey.slice(5, 7) - 1] += dailyCommitCount;
    weekdayCommits[new Date(dateKey).getUTCDay()] += dailyCommitCount;
  }
  const totalHourlyCommits = sumNumbers(summary.commitsByHour) || 1;
  const getHourShare = (hourIndexes: number[]) =>
    hourIndexes.reduce(
      (hourTotal, hourIndex) =>
        hourTotal + summary.commitsByHour[hourIndex],
      0,
    ) / totalHourlyCommits;
  const codingTimeOfDay =
    getHourShare([22, 23, 0, 1, 2, 3, 4]) > 0.3
      ? "Night Owl"
      : getHourShare([5, 6, 7, 8, 9]) > 0.3
        ? "Early Bird"
        : "Daylight Coder";
  const developerArchetype =
    summary.reviews > summary.pullRequests * 1.5 && summary.reviews > 5
      ? "Mentor"
      : summary.linesDeleted > summary.linesAdded
        ? "Refactorer"
        : summary.pullRequests >= 20
          ? "Shipper"
          : summary.repositoryCount >= 10
            ? "Explorer"
            : calendar.best.count >= 14
              ? "Marathoner"
              : "Builder";
  const busiestMonthIndex = getMaximumIndex(monthlyCommits);
  const busiestHourIndex = getMaximumIndex(summary.commitsByHour);
  const netLinesOfCode = summary.linesAdded - summary.linesDeleted;
  const createMetricTile = (value: string, label: string, isHighlighted = false) =>
    `<div class="tile${isHighlighted ? " hot" : ""}"><b>${value}</b><span>${label}</span></div>`;

  queryElement<HTMLElement>("#out").innerHTML = `
    <div class="head">${summary.avatar ? `<img src="${escapeHtml(summary.avatar)}" alt="">` : ""}
      <div><p>${escapeHtml(summary.name || summary.login)} in ${summary.year}</p><div class="persona">The ${codingTimeOfDay} ${developerArchetype}</div></div></div>
    <div class="tiles">
      ${createMetricTile(formatNumber(summary.commits), `commits in ${summary.repositoryCount} repositor${summary.repositoryCount === 1 ? "y" : "ies"}`, true)}
      ${createMetricTile(formatNumber(summary.pullRequests), `pull requests, ${summary.pullRequests ? Math.round((summary.mergedPullRequests / summary.pullRequests) * 100) : 0}% merged`)}
      ${createMetricTile(formatNumber(summary.issues), "issues opened")}
      ${createMetricTile(formatNumber(summary.reviews), "reviews on others’ pull requests")}
      ${createMetricTile("+" + formatNumber(summary.linesAdded), "lines added")}
      ${createMetricTile("−" + formatNumber(summary.linesDeleted), "lines removed")}
      ${createMetricTile((netLinesOfCode < 0 ? "−" : "+") + formatNumber(Math.abs(netLinesOfCode)), "net lines of code")}
      ${createMetricTile(calendar.best.count + " days", calendar.best.count ? `longest streak, ${formatMonthDay(calendar.best.start)} to ${formatMonthDay(calendar.best.end)}` : "longest streak")}
    </div>
    <section class="box"><h2>Every day of ${summary.year}</h2>
      <div class="cal-wrap"><div class="cal">${calendar.html}</div></div>
      <p class="cap">${calendar.active} active days.${calendar.busiest.count ? ` Busiest: ${formatMonthDay(calendar.busiest.date)} with ${calendar.busiest.count} commits.` : ""}</p></section>
    <div class="two" style="margin-top:14px">
      <section class="box"><h2>By month</h2>${createBarChart(monthlyCommits, (monthIndex) => MONTH_NAMES[monthIndex][0], busiestMonthIndex)}
        <p class="cap">${summary.commits ? `${MONTH_NAMES[busiestMonthIndex]} was the busiest month.` : "No commits found."}</p></section>
      <section class="box"><h2>By hour</h2>${createBarChart(summary.commitsByHour, (hourIndex) => (hourIndex % 6 ? "" : hourIndex), busiestHourIndex)}
        <p class="cap">${summary.commits ? `Most commits around ${busiestHourIndex % 12 || 12} ${busiestHourIndex < 12 ? "am" : "pm"}, mostly on ${WEEKDAY_NAMES[getMaximumIndex(weekdayCommits)]}s.` : "Local time of each commit."}</p></section>
    </div>
    <section class="box"><h2>Top repositories</h2>
      ${summary.topRepositories.length ? `<ol>${summary.topRepositories.map((repository) => `<li><span><a href="https://github.com/${escapeHtml(repository.name)}" target="_blank" rel="noopener">${escapeHtml(repository.name)}</a>${repository.language ? `<small>${escapeHtml(repository.language)}</small>` : ""}</span><b>${repository.commits}</b></li>`).join("")}</ol>` : '<p class="cap">No public commits this year.</p>'}
      ${summary.languages.length ? `<p class="cap">Most-used language: ${escapeHtml(summary.languages[0][0])}.</p>` : ""}
      <ul class="notes">${summary.notes.map((note) => `<li>${escapeHtml(note)}</li>`).join("")}</ul></section>`;
  queryElement<HTMLElement>("#out").hidden = false;
}

queryElement<HTMLFormElement>("#f").addEventListener("submit", async (event) => {
  event.preventDefault();
  const username = queryElement<HTMLInputElement>("#user").value
    .trim()
    .replace(/^@/, "");
  const selectedYear = +queryElement<HTMLSelectElement>("#year").value;
  githubToken = queryElement<HTMLInputElement>("#token").value.trim();
  queryElement<HTMLButtonElement>("#go").disabled = true;
  queryElement<HTMLElement>("#out").hidden = true;
  try {
    renderYearSummary(await collectYearSummary(username, selectedYear));
    setStatus("");
  } catch (error) {
    const errorMessage =
      error instanceof TypeError
        ? "Couldn’t reach GitHub. Check your connection and try again."
        : error instanceof Error
          ? error.message
          : "An unexpected error occurred.";
    setStatus(errorMessage, true);
  } finally {
    queryElement<HTMLButtonElement>("#go").disabled = false;
  }
});
