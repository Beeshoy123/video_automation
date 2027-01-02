const DEFAULT_OVERLAP_THRESHOLD = 0.8;

function validateRange(range) {
  if (!range || typeof range.sourceId !== 'string' || !range.sourceId.trim() ||
    !Number.isFinite(range.start) || !Number.isFinite(range.end) || range.start < 0 || range.end <= range.start) {
    throw new RangeError('A source time range requires a sourceId and finite start/end with end after start');
  }
}

function overlapRatio(left, right) {
  const overlap = Math.max(0, Math.min(left.end, right.end) - Math.max(left.start, right.start));
  return overlap / Math.min(left.end - left.start, right.end - right.start);
}

function validateThreshold(threshold) {
  if (!Number.isFinite(threshold) || threshold <= 0 || threshold > 1) {
    throw new RangeError('Overlap threshold must be greater than 0 and at most 1');
  }
}

function findDuplicateRange(candidate, ranges, threshold = DEFAULT_OVERLAP_THRESHOLD) {
  validateRange(candidate);
  if (!Array.isArray(ranges)) throw new TypeError('Ranges must be an array');
  validateThreshold(threshold);
  for (const range of ranges) {
    validateRange(range);
    if (range.sourceId === candidate.sourceId && overlapRatio(range, candidate) >= threshold) return range;
  }
  return null;
}

function deduplicateSourceRanges(ranges, threshold = DEFAULT_OVERLAP_THRESHOLD) {
  if (!Array.isArray(ranges)) throw new TypeError('Ranges must be an array');
  validateThreshold(threshold);
  const unique = [];
  for (const range of ranges) {
    validateRange(range);
    if (!findDuplicateRange(range, unique, threshold)) unique.push(range);
  }
  return unique;
}

module.exports = {
  DEFAULT_OVERLAP_THRESHOLD,
  overlapRatio,
  findDuplicateRange,
  deduplicateSourceRanges
};
