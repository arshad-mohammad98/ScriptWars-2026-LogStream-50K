// Fallback log generator (official starter generator.js was unavailable).
// Isolated behind window.LogGenerator so the official file can be swapped in cleanly.
(function (global) {
  'use strict';

  const LEVELS = ['INFO', 'INFO', 'INFO', 'INFO', 'INFO', 'DEBUG', 'DEBUG', 'WARN', 'WARN', 'ERROR'];
  const SERVICES = [
    'API Gateway',
    'Authentication',
    'Database',
    'Payments',
    'Cache',
    'Worker',
    'Notifications'
  ];

  const MESSAGES = {
    INFO: [
      'Request completed in 124ms',
      'Database connection established',
      'Background job completed',
      'Session successfully renewed',
      'Health check returned 200 OK',
      'Webhook delivery confirmed for event_id=98421',
      'TLS handshake completed for upstream pool',
      'Configuration snapshot reloaded in 8ms'
    ],
    DEBUG: [
      'Token claims validated for scope=read:logs',
      'Pool idle connections: 14/32 active',
      'Cache lookup key=session:user_4829 hit=true',
      'Parsed XML attribute <token id="42"> & verified signature',
      'Worker batch window flushed 48 items',
      'SQL plan cached for query=select_recent_orders'
    ],
    WARN: [
      'Cache entry expired',
      'Retrying upstream connection',
      'Slow query detected: 842ms on orders_idx',
      'Rate limit threshold at 82% for client_19',
      'Rejected HTML-like input <script>alert(1)</script> in query field',
      'Queue depth exceeded 500 pending tasks'
    ],
    ERROR: [
      'Payment processing timeout',
      'Upstream connection refused on port 5432',
      'Failed to acquire distributed lock after 3 attempts',
      'Deadlock detected while updating ledger balance',
      'Signature verification failed for <webhook-event status="500">'
    ]
  };

  const sharedDate = new Date();

  function pad2(value) {
    return value < 10 ? '0' + value : String(value);
  }

  function pad3(value) {
    if (value < 10) return '00' + value;
    if (value < 100) return '0' + value;
    return String(value);
  }

  function formatTimestamp(ms) {
    sharedDate.setTime(ms);
    return (
      pad2(sharedDate.getHours()) +
      ':' +
      pad2(sharedDate.getMinutes()) +
      ':' +
      pad2(sharedDate.getSeconds()) +
      '.' +
      pad3(sharedDate.getMilliseconds())
    );
  }

  function createLogEntry(id, timestampMs) {
    const level = LEVELS[(id * 7 + (id % 5)) % LEVELS.length];
    const service = SERVICES[(id * 3 + (id % 7)) % SERVICES.length];
    const pool = MESSAGES[level];
    const message = pool[(id * 11 + (id % 13)) % pool.length];

    return {
      id: id,
      timestamp: formatTimestamp(timestampMs),
      level: level,
      service: service,
      message: message
    };
  }

  function generateInitialLogs(count) {
    const logs = new Array(count);
    const now = Date.now();
    // Spread initial records backwards by 40ms each so timestamps ascend chronologically.
    const startMs = now - count * 40;

    for (let i = 0; i < count; i++) {
      logs[i] = createLogEntry(i + 1, startMs + i * 40);
    }
    return logs;
  }

  function createLogStream(options) {
    const ratePerSecond = options.ratePerSecond || 25;
    const onLogs = options.onLogs;
    let nextId = options.startId || 1;
    let timerId = null;
    let lastTickMs = 0;
    let pendingFraction = 0;

    function tick() {
      const nowPerf = performance.now();
      const elapsedMs = nowPerf - lastTickMs;
      lastTickMs = nowPerf;

      // Accumulate fractional logs over elapsed time to maintain steady 25 logs/sec.
      pendingFraction += (elapsedMs * ratePerSecond) / 1000;
      const emitCount = Math.min(Math.floor(pendingFraction), ratePerSecond);
      if (emitCount <= 0) return;

      pendingFraction -= emitCount;
      const nowWall = Date.now();
      const batch = new Array(emitCount);

      for (let i = 0; i < emitCount; i++) {
        batch[i] = createLogEntry(nextId, nowWall);
        nextId++;
      }

      onLogs(batch);
    }

    function start() {
      if (timerId !== null) return;
      lastTickMs = performance.now();
      pendingFraction = 0;
      timerId = setInterval(tick, 40);
    }

    function stop() {
      if (timerId === null) return;
      clearInterval(timerId);
      timerId = null;
      pendingFraction = 0;
    }

    function isRunning() {
      return timerId !== null;
    }

    return {
      start: start,
      stop: stop,
      isRunning: isRunning
    };
  }

  global.LogGenerator = {
    generateInitialLogs: generateInitialLogs,
    createLogStream: createLogStream
  };
})(window);
