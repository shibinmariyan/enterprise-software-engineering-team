// Converts reported token usage to a monetary estimate. It cannot change a
// workflow decision and leaves missing usage and prices unavailable.
const TOKEN_FIELDS = ['tokensIn', 'tokensOut', 'cacheRead', 'cacheWrite'];
const RATE_FIELDS = ['input', 'output', 'cacheRead', 'cacheWrite'];
const MILLION = 1_000_000;

const object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const exactKeys = (value, required, optional = []) =>
  object(value) && required.every((key) => Object.hasOwn(value, key)) &&
  Object.keys(value).every((key) => required.includes(key) || optional.includes(key));
const amount = (value) => typeof value === 'number' && Number.isFinite(value) && value >= 0;
const tokenCount = (value) => Number.isSafeInteger(value) && value >= 0;
const label = (value) => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,199}$/.test(value);

export function processedTokenCount(row) {
  if (!TOKEN_FIELDS.every((field) => tokenCount(row[field]))) return null;
  const cache = row.cacheRead + row.cacheWrite;
  const { inputAccounting, tokensIn, tokensOut } = row;
  if (inputAccounting === 'includes-cache' && cache > tokensIn) return null;
  if (inputAccounting !== 'includes-cache' && inputAccounting !== 'uncached') return null;
  const total = tokensIn + tokensOut + (inputAccounting === 'uncached' ? cache : 0);
  return tokenCount(total) ? total : null;
}

function calendarDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const millis = Date.parse(value);
  return Number.isFinite(millis) && new Date(millis).toISOString().slice(0, 10) === value;
}

function checkSchedule(config, date) {
  if (!exactKeys(config, ['version', 'currency', 'unit', 'effectiveDate', 'rates'], ['budgets']) ||
      config.version !== 1 || typeof config.currency !== 'string' || !/^[A-Z]{3}$/.test(config.currency) ||
      config.unit !== 'per-million-tokens' || !calendarDate(config.effectiveDate) ||
      !Array.isArray(config.rates) || !config.rates.length) {
    return { error: 'Invalid version 1 price schedule, currency, unit, effective date, or rates.' };
  }
  if (!calendarDate(date)) return { error: 'The delivery run date is unavailable.' };
  if (config.effectiveDate > date) return { error: 'The price schedule was not effective on the delivery run date.' };
  const rates = new Map();
  for (const rate of config.rates) {
    if (!exactKeys(rate, ['provider', 'model', 'inputAccounting', ...RATE_FIELDS], ['cacheWrite1h']) ||
        !label(rate.provider) || !label(rate.model) ||
        !['uncached', 'includes-cache'].includes(rate.inputAccounting) ||
        !RATE_FIELDS.every((field) => amount(rate[field])) ||
        (Object.hasOwn(rate, 'cacheWrite1h') && !amount(rate.cacheWrite1h))) {
      return { error: 'Invalid model rate. Provide exact provider and model IDs, input accounting, and four nonnegative rates.' };
    }
    const key = JSON.stringify([rate.provider, rate.model]);
    if (rates.has(key)) return { error: 'The price schedule contains duplicate provider and model rates.' };
    rates.set(key, rate);
  }
  const budgets = config.budgets ?? {};
  if ((Object.hasOwn(config, 'budgets') && !exactKeys(config.budgets, [], ['run', 'invocation', 'warningPercent'])) ||
      !['run', 'invocation'].every((key) => !Object.hasOwn(budgets, key) || (amount(budgets[key]) && budgets[key] > 0)) ||
      (Object.hasOwn(budgets, 'warningPercent') &&
        (!amount(budgets.warningPercent) || budgets.warningPercent <= 0 || budgets.warningPercent > 100 ||
          (!Object.hasOwn(budgets, 'run') && !Object.hasOwn(budgets, 'invocation'))))) {
    return { error: 'Invalid advisory budget. Limits must be positive and the optional warning percent must be within (0, 100].' };
  }
  return { rates, budgets };
}

function priceRecord(row, rates, provider) {
  if (row.source !== 'measured') return { reason: 'Reported usage is unavailable.' };
  if (row.modelsComplete === false) return { reason: 'The exact model was not reported for every reply.' };
  if (!TOKEN_FIELDS.every((field) => tokenCount(row[field]))) return { reason: 'One or more reported token categories are unavailable.' };

  let breakdown;
  if (Array.isArray(row.usageByModel) && row.usageByModel.length) {
    breakdown = row.usageByModel;
    if (!breakdown.every((entry) => object(entry) && TOKEN_FIELDS.every((field) => tokenCount(entry[field]))) ||
        !TOKEN_FIELDS.every((field) => breakdown.reduce((sum, entry) => sum + entry[field], 0) === row[field])) {
      return { reason: 'Reported per-model counts do not match the invocation totals.' };
    }
  } else if (Array.isArray(row.models) && row.models.length === 1) {
    breakdown = [{ ...row, model: row.models[0] }];
  } else {
    return { reason: 'Exact per-model counts are unavailable.' };
  }

  let estimate = 0;
  for (const entry of breakdown) {
    const usedProvider = entry.provider ?? row.provider ?? provider;
    const rate = rates.get(JSON.stringify([usedProvider, entry.model]));
    if (!rate) return { reason: 'No matching rate for the reported provider and model.' };
    if (row.inputAccounting && rate.inputAccounting !== row.inputAccounting) return { reason: 'The price schedule input accounting does not match the host counters.' };
    const ordinaryInput = rate.inputAccounting === 'includes-cache'
      ? entry.tokensIn - entry.cacheRead - entry.cacheWrite
      : entry.tokensIn;
    if (!tokenCount(ordinaryInput)) return { reason: 'Cache counts do not fit the declared input accounting.' };
    const longWrite = entry.cacheWrite === 0 ? 0 : entry.cacheWrite1h;
    if (longWrite != null && (!tokenCount(longWrite) || longWrite > entry.cacheWrite)) return { reason: 'Cache creation breakdown is invalid.' };
    if (longWrite > 0 && rate.cacheWrite1h === undefined) return { reason: 'Reported one-hour cache creation has no matching rate.' };
    if (rate.cacheWrite1h !== undefined && longWrite == null) return { reason: 'Cache creation durations were not reported for differentiated rates.' };
    const cacheCost = (entry.cacheWrite - (longWrite ?? 0)) / MILLION * rate.cacheWrite + (longWrite ?? 0) / MILLION * (rate.cacheWrite1h ?? 0);
    estimate += ordinaryInput / MILLION * rate.input + entry.tokensOut / MILLION * rate.output +
      entry.cacheRead / MILLION * rate.cacheRead + cacheCost;
  }
  return amount(estimate) ? { estimate } : { reason: 'The estimate exceeds the supported numeric range.' };
}

function groupedEstimates(rows, key) {
  const totals = new Map();
  for (const row of rows) {
    if (row.estimate === null || !row[key]) continue;
    const total = (totals.get(row[key]) ?? 0) + row.estimate;
    totals.set(row[key], total);
  }
  return Object.fromEntries([...totals].filter(([, total]) => amount(total)));
}

/**
 * A version 1 schedule is explicitly supplied by the user. Amounts are in its
 * currency per million tokens. "includes-cache" means the input count already
 * contains both cache read and cache write tokens.
 *
 * complete is an attestation from the usage collector about attempt coverage.
 * Invocation warnings apply only to rows identified as one invocation.
 */
export function estimateUsageCost(rows, config, { complete = false, date, provider } = {}) {
  const unavailable = (reason) => ({
    status: 'unavailable', reason, currency: null, effectiveDate: null,
    total: null, subtotal: null, rows: [], byRole: {}, byStage: {}, warnings: [],
  });
  if (config == null) return unavailable('No approved price schedule was supplied.');
  const schedule = checkSchedule(config, date);
  if (schedule.error) return unavailable(schedule.error);

  const priced = rows.map((row, index) => {
    const { estimate = null, reason = null } = priceRecord(row, schedule.rates, provider);
    return {
      index, who: row.who ?? null, stage: row.stage ?? null,
      attemptId: row.attemptId ?? row.invocationId ?? null, estimate, reason,
    };
  });
  const known = priced.filter((row) => row.estimate !== null);
  const sum = known.reduce((total, row) => total + row.estimate, 0);
  const subtotal = known.length && amount(sum) ? sum : null;
  const total = complete && known.length === priced.length ? subtotal : null;
  const warnings = [];
  const thresholdPercent = schedule.budgets.warningPercent ?? 100;
  function warn(scope, estimate, limit, attemptId = null) {
    if (estimate === null || limit === undefined || estimate < limit * (thresholdPercent / 100)) return;
    warnings.push({
      scope, attemptId, estimate, limit, thresholdPercent, currency: config.currency,
      severity: estimate >= limit ? 'limit-reached' : 'warning-threshold',
      basis: scope === 'run' && total === null ? 'measured-subtotal' : 'estimate',
    });
  }
  warn('run', subtotal, schedule.budgets.run);
  for (const row of known) {
    const source = rows[row.index];
    if (source.invocation === true || source.invocationId != null) {
      warn('invocation', row.estimate, schedule.budgets.invocation, row.attemptId);
    }
  }

  return {
    status: total !== null ? 'estimated' : subtotal !== null ? 'partial' : 'unavailable',
    reason: total !== null ? null : subtotal !== null ? 'Invocation coverage or pricing is incomplete.'
      : 'No finite estimate can be calculated from the available usage.',
    currency: config.currency, effectiveDate: config.effectiveDate, total, subtotal,
    rows: priced, byRole: groupedEstimates(priced, 'who'), byStage: groupedEstimates(priced, 'stage'), warnings,
  };
}
