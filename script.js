(function () {
  'use strict';

  const INITIAL_LOG_COUNT = 50000;
  const STREAM_RATE_PER_SEC = 25;
  const ROW_HEIGHT = 32;
  const MAX_DOM_ROWS = 60;
  const OVERSCAN = 5;
  // Cap viewport height so visible rows + 2*overscan + 1 partial row never exceed the 60-node pool.
  const MAX_VISIBLE_ROWS = MAX_DOM_ROWS - OVERSCAN * 2 - 1;
  const MAX_VIEWPORT_HEIGHT = MAX_VISIBLE_ROWS * ROW_HEIGHT;
  const BOTTOM_THRESHOLD_PX = 16;
  const SEARCH_DEBOUNCE_MS = 120;
  const GRAPH_WINDOW_SECONDS = 60;
  const GRAPH_CSS_WIDTH = 120;
  const GRAPH_CSS_HEIGHT = 24;

  const rootStyle = document.documentElement.style;
  rootStyle.setProperty('--row-height', ROW_HEIGHT + 'px');
  rootStyle.setProperty('--max-viewport-height', MAX_VIEWPORT_HEIGHT + 'px');

  const logViewport = document.getElementById('log-viewport');
  const logSpacer = document.getElementById('log-spacer');
  const logRowsEl = document.getElementById('log-rows');
  const logHeader = document.getElementById('log-header');
  const logHeaderGutter = document.getElementById('log-header-gutter');
  const emptyStateEl = document.getElementById('empty-state');

  const statTotalEl = document.getElementById('stat-total');
  const statFilteredEl = document.getElementById('stat-filtered');
  const statDomNodesEl = document.getElementById('stat-dom-nodes');
  const statRateEl = document.getElementById('stat-rate');
  const statChartEl = document.getElementById('stat-chart');
  const errorRateLabelEl = document.getElementById('error-rate-label');
  const statErrorRateEl = document.getElementById('stat-error-rate');
  const errorCanvas = document.getElementById('error-sparkline');
  const errorCtx = errorCanvas.getContext('2d');
  const visibleRangeEl = document.getElementById('visible-range');

  const toggleStreamBtn = document.getElementById('toggle-stream-btn');
  const toggleStreamLabel = document.getElementById('toggle-stream-label');
  const streamStatusEl = document.getElementById('stream-status');
  const streamStatusTextEl = document.getElementById('stream-status-text');

  const searchInput = document.getElementById('search-input');
  const searchClearBtn = document.getElementById('search-clear-btn');
  const filterButtons = Array.from(document.querySelectorAll('#filter-group .chip-btn'));
  const filterCountEls = {
    ALL: document.getElementById('count-all'),
    INFO: document.getElementById('count-info'),
    WARN: document.getElementById('count-warn'),
    ERROR: document.getElementById('count-error'),
    DEBUG: document.getElementById('count-debug')
  };

  const prevMatchBtn = document.getElementById('prev-match-btn');
  const nextMatchBtn = document.getElementById('next-match-btn');
  const matchCountEl = document.getElementById('match-count');
  const jumpLatestBtn = document.getElementById('jump-latest-btn');
  const jumpLatestLabel = document.getElementById('jump-latest-label');

  const allLogs = window.LogGenerator.generateInitialLogs(INITIAL_LOG_COUNT);
  const severityCounts = { ALL: allLogs.length, INFO: 0, WARN: 0, ERROR: 0, DEBUG: 0 };
  for (let i = 0; i < allLogs.length; i++) {
    severityCounts[allLogs[i].level]++;
  }

  let activeLevel = 'ALL';
  let filteredIndices = [];
  let searchPhraseLower = '';
  let searchTokens = [];
  let matchViewIndices = [];
  const matchLogIds = new Set();
  let activeMatchPos = -1;
  let activeMatchLogId = -1;
  let renderEpoch = 1;

  const rowPool = createRowPool(MAX_DOM_ROWS);
  const renderedIds = new Array(MAX_DOM_ROWS).fill(-1);
  const renderedEpochs = new Array(MAX_DOM_ROWS).fill(0);
  const renderedLevels = new Array(MAX_DOM_ROWS).fill('');
  const rateSamples = [];

  const errorBuckets = [];
  let bucketIncoming = 0;
  let bucketErrors = 0;
  let chartTimerId = null;
  let lastCanvasDpr = 0;

  let viewportHeight = 0;
  let isFollowing = true;
  let unreadCount = 0;
  let programmaticTargetTop = null;
  let programmaticUntilMs = 0;
  let lastObservedScrollTop = 0;
  let touchStartY = 0;

  let lastStart = -1;
  let lastEnd = -1;
  let lastTotal = -1;
  let lastAllCount = -1;
  let lastRangeKey = '';
  let lastDomCount = -1;
  let lastStatsUpdateMs = 0;
  let streamStartedMs = performance.now();
  let isPaused = false;
  let rafId = 0;
  let searchDebounceId = 0;

  function createRowPool(size) {
    const pool = new Array(size);

    for (let i = 0; i < size; i++) {
      const row = document.createElement('div');
      row.className = 'log-row';

      const idEl = document.createElement('span');
      idEl.className = 'log-cell log-cell-id';

      const timeEl = document.createElement('span');
      timeEl.className = 'log-cell log-cell-time';

      const levelWrap = document.createElement('span');
      levelWrap.className = 'log-cell';
      const badgeEl = document.createElement('span');
      badgeEl.className = 'log-badge';
      levelWrap.appendChild(badgeEl);

      const serviceEl = document.createElement('span');
      serviceEl.className = 'log-cell log-cell-service';

      const messageEl = document.createElement('span');
      messageEl.className = 'log-cell log-cell-message';

      row.append(idEl, timeEl, levelWrap, serviceEl, messageEl);
      pool[i] = { row, idEl, timeEl, badgeEl, serviceEl, messageEl };
    }

    return pool;
  }

  function getViewLength() {
    return activeLevel === 'ALL' ? allLogs.length : filteredIndices.length;
  }

  function getViewLog(viewIndex) {
    return activeLevel === 'ALL' ? allLogs[viewIndex] : allLogs[filteredIndices[viewIndex]];
  }

  function getViewportHeight() {
    return viewportHeight || logViewport.clientHeight;
  }

  function syncPoolLength(needed) {
    const target = Math.min(needed, MAX_DOM_ROWS);
    const current = logRowsEl.children.length;

    if (current < target) {
      const fragment = document.createDocumentFragment();
      for (let i = current; i < target; i++) {
        renderedIds[i] = -1;
        renderedEpochs[i] = 0;
        renderedLevels[i] = '';
        fragment.appendChild(rowPool[i].row);
      }
      logRowsEl.appendChild(fragment);
    } else if (current > target) {
      for (let i = current - 1; i >= target; i--) {
        logRowsEl.removeChild(rowPool[i].row);
        renderedIds[i] = -1;
        renderedEpochs[i] = 0;
        renderedLevels[i] = '';
      }
    }
  }

  function scrollProgrammatically(targetTop) {
    const maxTop = Math.max(0, getViewLength() * ROW_HEIGHT - getViewportHeight());
    const clamped = Math.max(0, Math.min(maxTop, targetTop));

    if (Math.abs(logViewport.scrollTop - clamped) <= 0.5) {
      programmaticTargetTop = null;
      lastObservedScrollTop = logViewport.scrollTop;
      return;
    }

    programmaticTargetTop = clamped;
    programmaticUntilMs = performance.now() + 180;
    logViewport.scrollTop = clamped;
    lastObservedScrollTop = logViewport.scrollTop;
  }

  function updateJumpButton() {
    if (isFollowing) {
      jumpLatestBtn.hidden = true;
      return;
    }

    jumpLatestBtn.hidden = false;
    jumpLatestLabel.textContent =
      unreadCount > 0 ? 'Jump to Latest · ' + unreadCount.toLocaleString() + ' new' : 'Jump to Latest';
  }

  function setFollowing(follow) {
    if (follow) {
      unreadCount = 0;
    }
    if (isFollowing === follow) {
      updateJumpButton();
      return;
    }
    isFollowing = follow;
    updateJumpButton();
  }

  function jumpToLatest() {
    setFollowing(true);
    const totalCount = getViewLength();
    if (totalCount !== lastTotal) {
      logSpacer.style.height = totalCount * ROW_HEIGHT + 'px';
      lastTotal = totalCount;
    }
    scrollProgrammatically(Math.max(0, totalCount * ROW_HEIGHT - getViewportHeight()));
    renderFrame();
  }

  function parseSearchTokens(raw) {
    const trimmed = raw.trim().toLowerCase();
    if (!trimmed) return [];
    const parts = trimmed.split(/\s+/);
    const unique = [];
    for (let i = 0; i < parts.length; i++) {
      if (parts[i] && unique.indexOf(parts[i]) === -1) {
        unique.push(parts[i]);
      }
    }
    return unique;
  }

  function matchesLog(log, tokens) {
    const msg = log.message.toLowerCase();
    const svc = log.service.toLowerCase();
    const lvl = log.level.toLowerCase();
    const ts = log.timestamp.toLowerCase();
    const idStr = '#' + log.id;

    for (let i = 0; i < tokens.length; i++) {
      const tok = tokens[i];
      if (
        msg.indexOf(tok) === -1 &&
        svc.indexOf(tok) === -1 &&
        lvl.indexOf(tok) === -1 &&
        ts.indexOf(tok) === -1 &&
        idStr.indexOf(tok) === -1
      ) {
        return false;
      }
    }
    return true;
  }

  function renderHighlightedText(el, text) {
    if (searchTokens.length === 0) {
      el.textContent = text;
      return;
    }

    const lower = text.toLowerCase();
    let terms = null;

    if (searchPhraseLower && lower.indexOf(searchPhraseLower) !== -1) {
      terms = [searchPhraseLower];
    } else {
      for (let i = 0; i < searchTokens.length; i++) {
        if (lower.indexOf(searchTokens[i]) !== -1) {
          if (terms === null) terms = [];
          terms.push(searchTokens[i]);
        }
      }
    }

    if (terms === null) {
      el.textContent = text;
      return;
    }

    const fragment = document.createDocumentFragment();
    let pos = 0;

    while (pos < text.length) {
      let bestIdx = -1;
      let bestLen = 0;

      for (let t = 0; t < terms.length; t++) {
        const term = terms[t];
        const idx = lower.indexOf(term, pos);
        if (idx !== -1 && (bestIdx === -1 || idx < bestIdx || (idx === bestIdx && term.length > bestLen))) {
          bestIdx = idx;
          bestLen = term.length;
        }
      }

      if (bestIdx === -1) break;

      if (bestIdx > pos) {
        fragment.appendChild(document.createTextNode(text.slice(pos, bestIdx)));
      }

      const mark = document.createElement('mark');
      mark.className = 'search-hit';
      mark.textContent = text.slice(bestIdx, bestIdx + bestLen);
      fragment.appendChild(mark);
      pos = bestIdx + bestLen;
    }

    if (pos < text.length) {
      fragment.appendChild(document.createTextNode(text.slice(pos)));
    }

    el.textContent = '';
    el.appendChild(fragment);
  }

  function updateMatchUI() {
    const count = matchViewIndices.length;

    if (searchTokens.length === 0) {
      matchCountEl.textContent = '0 / 0';
      matchCountEl.classList.remove('is-empty');
      prevMatchBtn.disabled = true;
      nextMatchBtn.disabled = true;
      return;
    }

    if (count === 0) {
      matchCountEl.textContent = 'No matches';
      matchCountEl.classList.add('is-empty');
      prevMatchBtn.disabled = true;
      nextMatchBtn.disabled = true;
      return;
    }

    matchCountEl.classList.remove('is-empty');
    prevMatchBtn.disabled = false;
    nextMatchBtn.disabled = false;
    matchCountEl.textContent =
      activeMatchPos >= 0
        ? (activeMatchPos + 1).toLocaleString() + ' of ' + count.toLocaleString()
        : count === 1
          ? '1 match'
          : count.toLocaleString() + ' matches';
  }

  function rebuildSearchMatches() {
    matchViewIndices = [];
    matchLogIds.clear();
    activeMatchPos = -1;
    activeMatchLogId = -1;

    if (searchTokens.length === 0) {
      updateMatchUI();
      return;
    }

    const total = getViewLength();
    for (let i = 0; i < total; i++) {
      const log = getViewLog(i);
      if (matchesLog(log, searchTokens)) {
        matchViewIndices.push(i);
        matchLogIds.add(log.id);
      }
    }

    updateMatchUI();
  }

  function applySearch(rawValue) {
    searchPhraseLower = rawValue.trim().toLowerCase();
    searchTokens = parseSearchTokens(rawValue);
    searchClearBtn.hidden = rawValue.length === 0;

    rebuildSearchMatches();
    renderEpoch++;
    renderFrame();
  }

  function flushPendingSearch() {
    if (searchDebounceId !== 0) {
      clearTimeout(searchDebounceId);
      searchDebounceId = 0;
      applySearch(searchInput.value);
    }
  }

  function navigateMatch(delta) {
    flushPendingSearch();
    const count = matchViewIndices.length;
    if (count === 0) return;

    if (activeMatchPos === -1) {
      activeMatchPos = delta > 0 ? 0 : count - 1;
    } else {
      activeMatchPos = (((activeMatchPos + delta) % count) + count) % count;
    }

    const targetViewIndex = matchViewIndices[activeMatchPos];
    activeMatchLogId = getViewLog(targetViewIndex).id;

    // Suspend auto-follow so incoming logs do not move a selected match offscreen.
    setFollowing(false);

    const vh = getViewportHeight();
    const maxTop = Math.max(0, getViewLength() * ROW_HEIGHT - vh);
    const rowTop = targetViewIndex * ROW_HEIGHT;
    const targetTop = Math.max(0, Math.min(maxTop, rowTop - Math.floor((vh - ROW_HEIGHT) / 2)));

    scrollProgrammatically(targetTop);
    renderEpoch++;
    updateMatchUI();
    renderFrame();
  }

  function findNearestViewIndexById(targetId) {
    const len = getViewLength();
    if (len === 0) return 0;

    let lo = 0;
    let hi = len - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (getViewLog(mid).id < targetId) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  function setSeverityFilter(level) {
    if (activeLevel === level) return;

    const prevLen = getViewLength();
    const anchorId =
      !isFollowing && prevLen > 0
        ? getViewLog(Math.min(prevLen - 1, Math.floor(logViewport.scrollTop / ROW_HEIGHT))).id
        : null;

    activeLevel = level;
    for (let i = 0; i < filterButtons.length; i++) {
      const btn = filterButtons[i];
      const active = btn.dataset.level === level;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    }

    if (level === 'ALL') {
      filteredIndices = [];
    } else {
      filteredIndices = [];
      for (let i = 0; i < allLogs.length; i++) {
        if (allLogs[i].level === level) {
          filteredIndices.push(i);
        }
      }
    }

    unreadCount = 0;
    updateJumpButton();
    rebuildSearchMatches();
    renderEpoch++;

    const newLen = getViewLength();
    logSpacer.style.height = newLen * ROW_HEIGHT + 'px';
    lastTotal = newLen;
    statFilteredEl.textContent = newLen.toLocaleString();

    const vh = getViewportHeight();
    const maxTop = Math.max(0, newLen * ROW_HEIGHT - vh);

    if (isFollowing) {
      scrollProgrammatically(maxTop);
    } else if (anchorId !== null && newLen > 0) {
      const nearestIdx = findNearestViewIndexById(anchorId);
      scrollProgrammatically(Math.min(maxTop, nearestIdx * ROW_HEIGHT));
    } else {
      scrollProgrammatically(0);
    }

    renderFrame();
  }

  function updateFilterCounts() {
    filterCountEls.ALL.textContent = severityCounts.ALL.toLocaleString();
    filterCountEls.INFO.textContent = severityCounts.INFO.toLocaleString();
    filterCountEls.WARN.textContent = severityCounts.WARN.toLocaleString();
    filterCountEls.ERROR.textContent = severityCounts.ERROR.toLocaleString();
    filterCountEls.DEBUG.textContent = severityCounts.DEBUG.toLocaleString();
  }

  function updateVisibleRangeFooter(scrollTop, vh, totalCount) {
    if (totalCount === 0) {
      if (lastRangeKey !== 'empty') {
        visibleRangeEl.textContent = 'Visible rows 0 – 0 of 0';
        lastRangeKey = 'empty';
      }
      return;
    }

    const firstRow = Math.min(totalCount, Math.floor(scrollTop / ROW_HEIGHT) + 1);
    const lastRow = Math.min(totalCount, Math.max(firstRow, Math.ceil((scrollTop + vh) / ROW_HEIGHT)));
    const key = firstRow + ':' + lastRow + ':' + totalCount;

    if (key !== lastRangeKey) {
      visibleRangeEl.textContent =
        'Visible rows ' +
        firstRow.toLocaleString() +
        ' – ' +
        lastRow.toLocaleString() +
        ' of ' +
        totalCount.toLocaleString();
      lastRangeKey = key;
    }
  }

  function computeIncomingRate(now) {
    if (isPaused) return 0;

    const cutoff = now - 1000;
    while (rateSamples.length > 0 && rateSamples[0].time < cutoff) {
      rateSamples.shift();
    }

    let count = 0;
    for (let i = 0; i < rateSamples.length; i++) {
      count += rateSamples[i].count;
    }

    const windowSec = Math.min(1, Math.max(0.25, (now - streamStartedMs) / 1000));
    return Math.round(count / windowSec);
  }

  function updateStats(force) {
    const activeDomCount = document.querySelectorAll('.log-row').length;
    if (activeDomCount !== lastDomCount) {
      statDomNodesEl.textContent = activeDomCount + ' / ' + MAX_DOM_ROWS;
      lastDomCount = activeDomCount;
    }

    const now = performance.now();
    if (!force && now - lastStatsUpdateMs < 200) return;
    lastStatsUpdateMs = now;

    statRateEl.textContent = computeIncomingRate(now) + ' /s';
  }

  function drawErrorSparkline() {
    const dpr = window.devicePixelRatio || 1;
    if (dpr !== lastCanvasDpr) {
      errorCanvas.width = Math.round(GRAPH_CSS_WIDTH * dpr);
      errorCanvas.height = Math.round(GRAPH_CSS_HEIGHT * dpr);
      lastCanvasDpr = dpr;
    }

    const w = GRAPH_CSS_WIDTH;
    const h = GRAPH_CSS_HEIGHT;
    errorCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    errorCtx.clearRect(0, 0, w, h);

    errorCtx.fillStyle = '#FAFBFC';
    errorCtx.fillRect(0, 0, w, h);

    errorCtx.strokeStyle = '#E4E9F0';
    errorCtx.lineWidth = 1;
    errorCtx.beginPath();
    errorCtx.moveTo(0, h - 2.5);
    errorCtx.lineTo(w, h - 2.5);
    errorCtx.stroke();

    if (errorBuckets.length === 0) return;

    let maxRate = 20;
    for (let i = 0; i < errorBuckets.length; i++) {
      if (errorBuckets[i].rate > maxRate) maxRate = errorBuckets[i].rate;
    }
    maxRate = Math.min(100, Math.ceil(maxRate * 1.15));

    const padX = 2;
    const padY = 3;
    const plotW = w - padX * 2;
    const plotH = h - padY * 2;
    const stepX = errorBuckets.length > 1 ? plotW / (GRAPH_WINDOW_SECONDS - 1) : 0;
    const startX = w - padX - (errorBuckets.length - 1) * stepX;

    errorCtx.beginPath();
    let lastX = startX;
    let lastY = h - padY;

    for (let i = 0; i < errorBuckets.length; i++) {
      const x = startX + i * stepX;
      const ratio = Math.min(1, errorBuckets[i].rate / maxRate);
      const y = h - padY - ratio * plotH;
      if (i === 0) errorCtx.moveTo(x, y);
      else errorCtx.lineTo(x, y);
      lastX = x;
      lastY = y;
    }

    errorCtx.strokeStyle = isPaused ? '#A15C00' : '#C43232';
    errorCtx.lineWidth = 1.5;
    errorCtx.lineJoin = 'round';
    errorCtx.lineCap = 'round';
    errorCtx.stroke();

    errorCtx.lineTo(lastX, h - padY);
    errorCtx.lineTo(startX, h - padY);
    errorCtx.closePath();
    errorCtx.fillStyle = isPaused ? 'rgba(161, 92, 0, 0.08)' : 'rgba(196, 50, 50, 0.10)';
    errorCtx.fill();

    errorCtx.beginPath();
    errorCtx.arc(lastX, lastY, 2, 0, Math.PI * 2);
    errorCtx.fillStyle = isPaused ? '#A15C00' : '#C43232';
    errorCtx.fill();
  }

  function updateErrorRateDisplay() {
    let totalIn = 0;
    let totalErr = 0;
    for (let i = 0; i < errorBuckets.length; i++) {
      totalIn += errorBuckets[i].incoming;
      totalErr += errorBuckets[i].errors;
    }
    const pct = totalIn > 0 ? (totalErr / totalIn) * 100 : 0;
    const text = pct.toFixed(1) + '%';

    statErrorRateEl.textContent = text;
    statChartEl.classList.toggle('is-paused', isPaused);
    errorRateLabelEl.textContent = isPaused ? 'Error rate · Paused' : 'Error rate · 60s';
    errorCanvas.setAttribute(
      'aria-label',
      'Live error rate over ' + errorBuckets.length + ' seconds: ' + text + (isPaused ? ' (paused)' : '')
    );
    drawErrorSparkline();
  }

  function sampleErrorBucket() {
    const rate = bucketIncoming > 0 ? (bucketErrors / bucketIncoming) * 100 : 0;
    errorBuckets.push({ incoming: bucketIncoming, errors: bucketErrors, rate: rate });
    if (errorBuckets.length > GRAPH_WINDOW_SECONDS) {
      errorBuckets.shift();
    }
    bucketIncoming = 0;
    bucketErrors = 0;
    updateErrorRateDisplay();
  }

  function startChartSampling() {
    if (chartTimerId !== null) return;
    bucketIncoming = 0;
    bucketErrors = 0;
    chartTimerId = setInterval(sampleErrorBucket, 1000);
  }

  function stopChartSampling() {
    if (chartTimerId !== null) {
      clearInterval(chartTimerId);
      chartTimerId = null;
    }
    bucketIncoming = 0;
    bucketErrors = 0;
    updateErrorRateDisplay();
  }

  function renderFrame() {
    rafId = 0;

    const totalCount = getViewLength();
    const vh = getViewportHeight();

    if (totalCount !== lastTotal || allLogs.length !== lastAllCount) {
      if (totalCount !== lastTotal) {
        logSpacer.style.height = totalCount * ROW_HEIGHT + 'px';
        lastTotal = totalCount;
      }
      statTotalEl.textContent = allLogs.length.toLocaleString();
      statFilteredEl.textContent = totalCount.toLocaleString();
      updateFilterCounts();
      lastAllCount = allLogs.length;
    }

    if (isFollowing && totalCount > 0) {
      scrollProgrammatically(Math.max(0, totalCount * ROW_HEIGHT - vh));
    }

    emptyStateEl.hidden = totalCount !== 0;

    const scrollTop = logViewport.scrollTop;
    const firstVisibleIndex = Math.floor(scrollTop / ROW_HEIGHT);
    const visibleCount = Math.ceil(vh / ROW_HEIGHT);
    const start = totalCount === 0 ? 0 : Math.max(0, firstVisibleIndex - OVERSCAN);
    const end =
      totalCount === 0
        ? 0
        : Math.min(totalCount, start + MAX_DOM_ROWS, firstVisibleIndex + visibleCount + OVERSCAN + 1);

    if (start !== lastStart || end !== lastEnd || renderedEpochs[0] !== renderEpoch) {
      const offsetY = start * ROW_HEIGHT;
      logRowsEl.style.transform = 'translate3d(0, ' + offsetY + 'px, 0)';

      const needed = end - start;
      syncPoolLength(needed);

      const hasSearch = searchTokens.length > 0;

      for (let i = 0; i < needed; i++) {
        const log = getViewLog(start + i);
        if (renderedIds[i] === log.id && renderedEpochs[i] === renderEpoch) continue;

        const slot = rowPool[i];
        const isMatch = hasSearch && matchLogIds.has(log.id);
        const isActiveMatch = hasSearch && log.id === activeMatchLogId;

        if (hasSearch) {
          renderHighlightedText(slot.idEl, '#' + log.id);
          renderHighlightedText(slot.timeEl, log.timestamp);
          renderHighlightedText(slot.serviceEl, log.service);
          renderHighlightedText(slot.messageEl, log.message);
          renderHighlightedText(slot.badgeEl, log.level);
        } else {
          slot.idEl.textContent = '#' + log.id;
          slot.timeEl.textContent = log.timestamp;
          slot.serviceEl.textContent = log.service;
          slot.messageEl.textContent = log.message;
          if (renderedLevels[i] !== log.level || renderedEpochs[i] !== renderEpoch) {
            slot.badgeEl.textContent = log.level;
          }
        }

        const levelClass = 'is-' + log.level.toLowerCase();
        if (renderedLevels[i] !== log.level) {
          slot.badgeEl.className = 'log-badge ' + levelClass;
          renderedLevels[i] = log.level;
        }

        let rowClass = 'log-row ' + levelClass;
        if (isActiveMatch) rowClass += ' is-active-match';
        else if (isMatch) rowClass += ' is-search-match';
        slot.row.className = rowClass;

        renderedIds[i] = log.id;
        renderedEpochs[i] = renderEpoch;
      }

      lastStart = start;
      lastEnd = end;
    }

    updateVisibleRangeFooter(scrollTop, vh, totalCount);
    updateStats(false);
  }

  function scheduleRender() {
    if (rafId === 0) {
      rafId = requestAnimationFrame(renderFrame);
    }
  }

  function syncViewportMetrics() {
    viewportHeight = logViewport.clientHeight;
    const scrollbarWidth = Math.max(0, logViewport.offsetWidth - logViewport.clientWidth);
    logHeaderGutter.style.width = scrollbarWidth + 'px';
    scheduleRender();
  }

  function handleScroll() {
    if (logHeader.scrollLeft !== logViewport.scrollLeft) {
      logHeader.scrollLeft = logViewport.scrollLeft;
    }

    const currentTop = logViewport.scrollTop;
    const vh = logViewport.clientHeight;
    viewportHeight = vh;
    const maxTop = Math.max(0, getViewLength() * ROW_HEIGHT - vh);
    const now = performance.now();

    if (programmaticTargetTop !== null && now <= programmaticUntilMs) {
      if (Math.abs(currentTop - programmaticTargetTop) <= 2) {
        programmaticTargetTop = null;
        lastObservedScrollTop = currentTop;
        scheduleRender();
        return;
      }
      if (currentTop < programmaticTargetTop - 2) {
        programmaticTargetTop = null;
      }
    } else {
      programmaticTargetTop = null;
    }

    const movedUp = currentTop < lastObservedScrollTop - 1;
    const distFromBottom = maxTop - currentTop;

    if (movedUp && distFromBottom > 2) {
      setFollowing(false);
    } else if (!isFollowing && !movedUp && distFromBottom <= BOTTOM_THRESHOLD_PX) {
      setFollowing(true);
    }

    lastObservedScrollTop = currentTop;
    scheduleRender();
  }

  function handleIncomingLogs(batch) {
    let addedUnread = 0;
    let addedMatches = 0;
    const hasSearch = searchTokens.length > 0;

    for (let i = 0; i < batch.length; i++) {
      const log = batch[i];
      const allIndex = allLogs.length;
      allLogs.push(log);
      severityCounts.ALL++;
      severityCounts[log.level]++;

      bucketIncoming++;
      if (log.level === 'ERROR') {
        bucketErrors++;
      }

      if (activeLevel === 'ALL' || log.level === activeLevel) {
        let viewIndex = allIndex;
        if (activeLevel !== 'ALL') {
          filteredIndices.push(allIndex);
          viewIndex = filteredIndices.length - 1;
        }
        if (!isFollowing) {
          addedUnread++;
        }
        if (hasSearch && matchesLog(log, searchTokens)) {
          matchViewIndices.push(viewIndex);
          matchLogIds.add(log.id);
          addedMatches++;
        }
      }
    }

    if (addedUnread > 0) {
      unreadCount += addedUnread;
      updateJumpButton();
    }
    if (addedMatches > 0) {
      updateMatchUI();
    }

    rateSamples.push({ time: performance.now(), count: batch.length });
    scheduleRender();
  }

  const logStream = window.LogGenerator.createLogStream({
    startId: allLogs.length + 1,
    ratePerSecond: STREAM_RATE_PER_SEC,
    onLogs: handleIncomingLogs
  });

  function setPausedState(paused) {
    isPaused = paused;

    if (paused) {
      logStream.stop();
      stopChartSampling();
      rateSamples.length = 0;
      streamStatusEl.className = 'status-pill is-paused';
      streamStatusTextEl.textContent = 'Paused';
      toggleStreamBtn.classList.add('is-paused');
      toggleStreamBtn.setAttribute('aria-pressed', 'true');
      toggleStreamBtn.title = 'Resume incoming log stream';
      toggleStreamLabel.textContent = 'Resume Stream';
    } else {
      rateSamples.length = 0;
      streamStartedMs = performance.now();
      logStream.start();
      startChartSampling();
      updateErrorRateDisplay();
      streamStatusEl.className = 'status-pill is-live';
      streamStatusTextEl.textContent = 'Live';
      toggleStreamBtn.classList.remove('is-paused');
      toggleStreamBtn.setAttribute('aria-pressed', 'false');
      toggleStreamBtn.title = 'Pause incoming log stream';
      toggleStreamLabel.textContent = 'Pause Stream';
    }

    updateStats(true);
  }

  toggleStreamBtn.addEventListener('click', function () {
    setPausedState(!isPaused);
  });

  jumpLatestBtn.addEventListener('click', jumpToLatest);

  for (let i = 0; i < filterButtons.length; i++) {
    filterButtons[i].addEventListener('click', function () {
      setSeverityFilter(this.dataset.level);
    });
  }

  searchInput.addEventListener('input', function () {
    const val = searchInput.value;
    searchClearBtn.hidden = val.length === 0;
    clearTimeout(searchDebounceId);
    searchDebounceId = setTimeout(function () {
      searchDebounceId = 0;
      applySearch(searchInput.value);
    }, SEARCH_DEBOUNCE_MS);
  });

  searchClearBtn.addEventListener('click', function () {
    clearTimeout(searchDebounceId);
    searchDebounceId = 0;
    searchInput.value = '';
    applySearch('');
    searchInput.focus();
  });

  prevMatchBtn.addEventListener('click', function () {
    navigateMatch(-1);
  });

  nextMatchBtn.addEventListener('click', function () {
    navigateMatch(1);
  });

  searchInput.addEventListener('keydown', function (e) {
    if (e.key === 'Enter') {
      e.preventDefault();
      navigateMatch(e.shiftKey ? -1 : 1);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      if (searchInput.value !== '') {
        clearTimeout(searchDebounceId);
        searchDebounceId = 0;
        searchInput.value = '';
        applySearch('');
      } else {
        searchInput.blur();
        logViewport.focus();
      }
    }
  });

  document.addEventListener('keydown', function (e) {
    if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 'f') {
      e.preventDefault();
      searchInput.focus();
      searchInput.select();
    }
  });

  logViewport.addEventListener(
    'wheel',
    function (e) {
      if (e.deltaY < 0 && isFollowing) {
        setFollowing(false);
      }
    },
    { passive: true }
  );

  logViewport.addEventListener(
    'touchstart',
    function (e) {
      if (e.touches.length > 0) {
        touchStartY = e.touches[0].clientY;
      }
    },
    { passive: true }
  );

  logViewport.addEventListener(
    'touchmove',
    function (e) {
      if (e.touches.length > 0 && isFollowing && e.touches[0].clientY - touchStartY > 4) {
        setFollowing(false);
      }
    },
    { passive: true }
  );

  logViewport.addEventListener('keydown', function (e) {
    if (e.key === 'ArrowUp' || e.key === 'PageUp' || e.key === 'Home') {
      if (isFollowing) setFollowing(false);
    } else if (e.key === 'End') {
      e.preventDefault();
      jumpToLatest();
    }
  });

  logViewport.addEventListener('scroll', handleScroll, { passive: true });

  if (typeof ResizeObserver === 'function') {
    const observer = new ResizeObserver(syncViewportMetrics);
    observer.observe(logViewport);
  }
  window.addEventListener('resize', syncViewportMetrics, { passive: true });

  viewportHeight = logViewport.clientHeight;
  logHeaderGutter.style.width = Math.max(0, logViewport.offsetWidth - logViewport.clientWidth) + 'px';
  renderFrame();
  updateStats(true);
  updateErrorRateDisplay();

  streamStartedMs = performance.now();
  logStream.start();
  startChartSampling();
})();
