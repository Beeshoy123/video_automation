// ENGINE: Shared plumbing · used by: Studio tools (settings save and config import)
const CHOICES = {
  video_provider: ['Unsupported video provider', ['slideshow', 'auto', 'seedance', 'minimax_h3', 'google_omni', 'kling', 'wan']],
  video_engine: ['Unsupported video engine', ['standard', 'faceless_stock', 'narrative_story']],
  video_generation_mode: ['Unsupported video generation mode', ['hybrid', 'slideshow']]
};
const INTEGERS = {
  max_daily_posts: [1, 100, 'Maximum posts per day must be between 1 and 100'],
  content_buffer_days: [1, 90, 'Content buffer must be between 1 and 90 days'],
  video_clip_duration: [3, 30, 'Clip duration must be between 3 and 30 seconds'],
  video_max_generated_seconds: [0, 600, 'Generated seconds cap must be between 0 and 600']
};
const BOOLEANS = ['approval_required', 'notification_enabled'];

const invalid = message => Object.assign(new Error(message), { status: 400 });

function isTimezone(value) {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value });
    return true;
  } catch (_error) {
    return false;
  }
}

// Checks every supplied setting before anything is saved. Unknown keys are ignored.
function cleanSettings(input = {}) {
  const clean = {};
  for (const [key, value] of Object.entries(input || {})) {
    if (value === undefined) continue;
    if (BOOLEANS.includes(key)) {
      if (![true, false, 'true', 'false'].includes(value)) throw invalid(`${key} must be true or false`);
    } else if (Object.hasOwn(INTEGERS, key)) {
      const [min, max, message] = INTEGERS[key];
      const number = (typeof value === 'number' || (typeof value === 'string' && value.trim())) ? Number(value) : NaN;
      if (!Number.isInteger(number) || number < min || number > max) throw invalid(message);
      clean[key] = String(number);
      continue;
    } else if (Object.hasOwn(CHOICES, key)) {
      const [message, supported] = CHOICES[key];
      if (!supported.includes(value)) throw invalid(message);
    } else if (key === 'channel_timezone') {
      if (typeof value !== 'string' || (value && !isTimezone(value))) {
        throw invalid('Timezone must be a name like Africa/Cairo or America/Chicago');
      }
    } else {
      continue;
    }
    clean[key] = String(value);
  }
  return clean;
}

module.exports = { cleanSettings };
