// ===== ROOM 2 · CLIP TO SHORTS · quick clip screen =====
// Preview in the browser, render on this computer with FFmpeg (utils/quick-clip-service.js).
// The 9:16 framing math is shared with the server in clip-geometry.js.
/* global api, apiKey, requestApiKey, showToast, escapeHTML, clipGeometry, XMLHttpRequest, FontFace */
(() => {
  'use strict';

  const root = document.querySelector('#clip-view');
  if (!root) return;
  const q = selector => root.querySelector(selector);
  const video = q('#qc-video');
  const canvas = q('#qc-canvas');
  const paint = canvas.getContext('2d');
  const wave = q('#qc-wave');

  const MIN_SECONDS = 5;
  const MAX_SECONDS = 60;
  const state = { sources: [], source: null, suggestions: [], waveform: [], scoreBox: null, scoreDraft: null, scoreBoxMode: false, scoreStart: null, start: 0, length: 30, layout: 'fill', captions: [], cuts: [], cutsFor: null, stopAt: null, localUrls: new Map(), busy: false, transcribing: false, transcription: 0, drawing: false, analysis: 0 };

  // ----- remembered work (this browser only) -----
  const STORE = 'clipRoom.v1';
  const STYLE_FIELDS = ['#qc-pan', '#qc-zoom', '#qc-banner', '#qc-watermark', '#qc-style', '#qc-size', '#qc-y', '#qc-length', '#qc-max'];
  // Storage can be blocked or full. The room still works, it just forgets.
  const recall = key => {
    try { return JSON.parse(localStorage.getItem(`${STORE}.${key}`)); } catch (_error) { return null; }
  };
  const remember = (key, value) => {
    try {
      if (value === null) localStorage.removeItem(`${STORE}.${key}`);
      else localStorage.setItem(`${STORE}.${key}`, JSON.stringify(value));
    } catch (_error) { /* storage unavailable */ }
  };

  function save() {
    remember('style', {
      layout: state.layout,
      bar: q('#qc-bar').checked,
      safe: q('#qc-safe-toggle').checked,
      fields: Object.fromEntries(STYLE_FIELDS.map(id => [id, q(id).value]))
    });
    const source = state.source;
    if (!source) return;
    remember('last', source.id);
    remember(`video.${source.id}`, {
      start: state.start,
      length: state.length,
      captions: state.captions,
      cuts: state.cuts,
      cutsFor: state.cutsFor,
      script: q('#qc-script').value,
      suggestions: state.suggestions,
      waveform: state.waveform,
      scoreBox: state.scoreBox
    });
  }

  function showLayout() {
    root.querySelectorAll('[data-qc-layout]').forEach(item => item.classList.toggle('active', item.dataset.qcLayout === state.layout));
  }

  function restoreStyle() {
    const saved = recall('style');
    if (!saved) return;
    if (clipGeometry.LAYOUTS.includes(saved.layout)) state.layout = saved.layout;
    for (const id of STYLE_FIELDS) if (typeof saved.fields?.[id] === 'string') q(id).value = saved.fields[id];
    q('#qc-bar').checked = Boolean(saved.bar);
    q('#qc-safe-toggle').checked = Boolean(saved.safe);
    q('.qc-safe').classList.toggle('hidden', !saved.safe);
    showLayout();
  }

  const fmt = seconds => {
    const value = Math.max(0, Number(seconds) || 0);
    return `${String(Math.floor(value / 60)).padStart(2, '0')}:${(value % 60).toFixed(1).padStart(4, '0')}`;
  };
  const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
  const round1 = value => Math.round(value * 10) / 10;
  const fail = error => showToast(error.message || String(error), 'error');
  const sourceUrl = id => `/api/clips/sources/${encodeURIComponent(id)}`;

  function settings() {
    return {
      layout: state.layout,
      panX: Number(q('#qc-pan').value),
      zoom: Number(q('#qc-zoom').value) / 100,
      banner: q('#qc-banner').value.trim(),
      watermark: q('#qc-watermark').value.trim(),
      progressBar: q('#qc-bar').checked,
      captionStyle: q('#qc-style').value,
      captionSize: Number(q('#qc-size').value),
      captionY: Number(q('#qc-y').value),
      captions: state.captions.filter(caption => caption.text.trim()),
      cuts: state.cuts.filter(cut => cut.on).map(({ start, end, kind }) => ({ start, end, kind }))
    };
  }

  // ----- videos -----
  async function loadSources(selectId) {
    const { sources } = await api('/api/clips/sources');
    state.sources = sources;
    const wanted = selectId || state.source?.id || recall('last') || sources[0]?.id;
    q('#qc-source').innerHTML = sources.length
      ? sources.map(source => `<option value="${escapeHTML(source.id)}">${escapeHTML(source.name)} · ${fmt(source.duration)}</option>`).join('')
      : '<option value="">No videos yet</option>';
    const source = sources.find(item => item.id === wanted) || sources[0] || null;
    if (source) q('#qc-source').value = source.id;
    if (source?.id !== state.source?.id) selectSource(source);
    else state.source = source;
    renderClips();
  }

  function selectSource(source) {
    state.source = source;
    state.suggestions = [];
    state.waveform = [];
    state.scoreBox = null;
    state.scoreDraft = null;
    state.scoreBoxMode = false;
    state.scoreStart = null;
    state.captions = [];
    state.cuts = [];
    state.cutsFor = null;
    state.stopAt = null;
    state.start = 0;
    state.length = source ? Math.min(Number(q('#qc-length').value), source.duration, MAX_SECONDS) : 30;
    state.analysis += 1; // drops a "loud moments" reply meant for the previous video
    state.transcription += 1;
    state.transcribing = false;
    q('#qc-auto-caption').textContent = 'Auto captions';
    const saved = source ? recall(`video.${source.id}`) : null;
    q('#qc-script').value = saved?.script || '';
    if (saved) {
      state.captions = Array.isArray(saved.captions) ? saved.captions : [];
      state.cuts = Array.isArray(saved.cuts) ? saved.cuts : [];
      state.cutsFor = saved.cutsFor || null;
      state.suggestions = Array.isArray(saved.suggestions)
        ? saved.suggestions.filter(item => item && typeof item.thumbnail === 'string' && item.thumbnail.startsWith('data:image/jpeg;base64,'))
        : [];
      state.waveform = Array.isArray(saved.waveform) ? saved.waveform : [];
      state.scoreBox = saved.scoreBox && typeof saved.scoreBox === 'object' ? saved.scoreBox : null;
      state.length = clamp(Number(saved.length) || state.length, Math.min(MIN_SECONDS, source.duration), Math.min(MAX_SECONDS, source.duration));
      state.start = clamp(Number(saved.start) || 0, 0, Math.max(0, source.duration - state.length));
    }
    q('#qc-suggestions').classList.remove('hidden');
    q('#qc-analysis-note').textContent = '';
    q('#qc-analyze').textContent = 'Find loud moments';
    q('#qc-empty').classList.toggle('hidden', Boolean(source));
    q('#qc-empty').textContent = source ? '' : 'Add a video to start.';
    q('.qc-source-controls').classList.toggle('hidden', !source);
    wave.classList.toggle('hidden', !source);
    video.pause();
    if (source) {
      video.src = state.localUrls.get(source.id) || `${sourceUrl(source.id)}/video`;
    } else {
      video.removeAttribute('src');
      video.load();
    }
    for (const id of ['#qc-analyze', '#qc-delete', '#qc-play', '#qc-render', '#qc-here', '#qc-end-here', '#qc-auto-caption', '#qc-find-cuts']) q(id).disabled = !source;
    q('#qc-score-mode').disabled = !source;
    q('#qc-score-detect').disabled = !source || !state.scoreBox;
    q('#qc-score-mode').setAttribute('aria-pressed', 'false');
    q('#qc-score-status').textContent = state.scoreBox ? 'Score box selected. You can draw it again or find changes.' : 'No score box selected.';
    q('#qc-render').textContent = source ? 'Make clip' : 'Add a video first';
    syncTrim();
    renderSuggestions();
    renderCaptions();
    renderClips();
    drawWave();
  }

  function upload(file, retry = true) {
    const bar = q('#qc-upload-bar');
    q('#qc-upload-progress').classList.remove('hidden');
    q('#qc-file').disabled = true;
    const request = new XMLHttpRequest();
    const done = () => {
      q('#qc-upload-progress').classList.add('hidden');
      q('#qc-file').disabled = false;
      q('#qc-file').value = '';
      bar.style.width = '0';
    };
    request.open('PUT', '/api/clips/sources');
    request.setRequestHeader('Content-Type', 'application/octet-stream');
    request.setRequestHeader('x-file-name', encodeURIComponent(file.name));
    if (apiKey()) request.setRequestHeader('x-api-key', apiKey());
    request.upload.onprogress = event => { if (event.lengthComputable) bar.style.width = `${Math.round(event.loaded / event.total * 100)}%`; };
    request.onerror = () => { done(); fail(new Error('Upload failed. Is the app still running?')); };
    request.onload = async () => {
      done();
      if (request.status === 401 && retry && requestApiKey() !== null) return upload(file, false);
      let data = {};
      try { data = JSON.parse(request.responseText); } catch (_error) { /* not JSON */ }
      if (request.status !== 201) return fail(new Error(data.error || 'Upload failed'));
      state.localUrls.set(data.source.id, URL.createObjectURL(file));
      showToast('Video added. Finding loud moments…');
      try {
        await loadSources(data.source.id);
        await analyze();
      } catch (error) { fail(error); }
      return null;
    };
    request.send(file);
  }

  // ----- YouTube link -----
  async function importLink() {
    const input = q('#qc-link');
    const button = q('#qc-link-get');
    const bar = q('#qc-link-bar');
    const url = input.value.trim();
    if (!url || button.disabled) return;
    button.disabled = true;
    input.disabled = true;
    q('#qc-link-progress').classList.remove('hidden');
    try {
      let { job } = await api('/api/clips/sources/link', { method: 'POST', body: JSON.stringify({ url }) });
      while (job.status === 'queued' || job.status === 'downloading') {
        button.textContent = job.status === 'queued' ? 'Waiting…' : `${job.progress}%`;
        bar.style.width = `${job.progress}%`;
        await new Promise(resolve => setTimeout(resolve, 700));
        ({ job } = await api(`/api/clips/jobs/${encodeURIComponent(job.id)}`));
      }
      if (job.status !== 'done') throw new Error(job.error || 'Download failed');
      input.value = '';
      showToast('Video added. Finding loud moments…');
      await loadSources(job.sourceId);
      await analyze();
    } catch (error) {
      fail(error);
    } finally {
      button.disabled = false;
      input.disabled = false;
      button.textContent = 'Get video';
      bar.style.width = '0';
      q('#qc-link-progress').classList.add('hidden');
    }
  }

  // ----- moments -----
  async function analyze({ keepSelection = false, mode = 'audio' } = {}) {
    const source = state.source;
    if (!source) return;
    state.analysis += 1;
    const request = state.analysis;
    // Old suggestions have the old length, so hide them until the new ones arrive.
    q('#qc-suggestions').classList.toggle('hidden', keepSelection);
    const button = mode === 'scoreboard' ? q('#qc-score-detect') : q('#qc-analyze');
    button.disabled = true;
    const originalText = button.textContent;
    button.textContent = mode === 'scoreboard' ? 'Checking score…' : 'Listening…';
    try {
      const body = mode === 'scoreboard'
        ? { mode, scoreBox: state.scoreBox, maxClips: Number(q('#qc-max').value) }
        : { clipSeconds: Number(q('#qc-length').value), maxClips: Number(q('#qc-max').value) };
      const result = await api(`${sourceUrl(source.id)}/analyze`, { method: 'POST', body: JSON.stringify(body) });
      if (request !== state.analysis) return;
      state.suggestions = result.suggestions;
      if (Array.isArray(result.waveform)) state.waveform = result.waveform;
      q('#qc-analysis-note').textContent = result.note || (result.method === 'scenes'
        ? 'Suggestions use this video’s saved scene timings.'
        : result.method === 'replayed' ? "Using YouTube's most replayed parts." : '');
      if (result.note) showToast(result.note, 'error');
      renderSuggestions();
      if (result.suggestions.length && !keepSelection) choose(result.suggestions[0]);
      else drawWave();
      save();
    } finally {
      if (request === state.analysis) {
        button.disabled = !state.source || (mode === 'scoreboard' && !state.scoreBox);
        button.textContent = originalText;
        q('#qc-suggestions').classList.remove('hidden');
      }
    }
  }

  function choose(window) {
    state.start = window.start;
    state.length = window.duration;
    syncTrim();
    seek(state.start);
    renderSuggestions();
  }

  function renderSuggestions() {
    q('#qc-suggestions').innerHTML = state.suggestions.map((item, index) => {
      const thumbnail = typeof item.thumbnail === 'string' && item.thumbnail.startsWith('data:image/jpeg;base64,')
        ? `<img src="${escapeHTML(item.thumbnail)}" alt="Video frame at ${fmt(item.start)}">`
        : '<span class="qc-suggestion-placeholder" aria-hidden="true"></span>';
      return `<button type="button" class="qc-item qc-suggestion${Math.abs(item.start - state.start) < 0.05 ? ' active' : ''}" data-qc-moment="${index}">${thumbnail}<span class="qc-suggestion-copy"><strong>Moment ${index + 1} · ${fmt(item.start)} – ${fmt(item.start + item.duration)}</strong><small>${escapeHTML(item.reason || '')}</small></span></button>`;
    }).join('');
  }

  // ----- trim -----
  function setTrim(start, length) {
    const total = state.source?.duration || 0;
    const shortest = Math.min(MIN_SECONDS, total);
    state.length = round1(clamp(length, shortest, Math.min(MAX_SECONDS, total)));
    state.start = round1(clamp(start, 0, Math.max(0, total - state.length)));
    syncTrim();
    renderSuggestions();
    drawWave();
  }

  function syncTrim() {
    q('#qc-start').value = round1(state.start);
    q('#qc-duration').value = round1(state.length);
    drawWave();
    updateCaptionWarning();
    renderCuts();
  }

  // ----- cuts: pauses and filler words -----
  // The ticked cuts, as they apply to the chosen moment.
  const activeCuts = () => clipGeometry.mergeCuts(state.cuts.filter(cut => cut.on), state.start, state.length);
  const removedSeconds = merged => merged.reduce((total, cut) => total + cut.end - cut.start, 0);

  function renderCuts() {
    const found = state.cutsFor;
    const moved = found && (Math.abs(found.start - state.start) > 0.05 || Math.abs(found.length - state.length) > 0.05);
    const shown = state.cuts.map((cut, index) => ({ cut, index }))
      .filter(({ cut }) => cut.end > state.start && cut.start < state.start + state.length);
    q('#qc-cuts').innerHTML = shown.map(({ cut, index }) => {
      const name = cut.kind === 'filler' ? `“${cut.label}”` : 'Pause';
      return `<div class="qc-cut"><label><input type="checkbox" data-qc-cut="${index}"${cut.on ? ' checked' : ''}><span>Cut ${escapeHTML(name)} · ${(cut.end - cut.start).toFixed(1)} s<small>at ${fmt(Math.max(0, cut.start - state.start))}</small></span></label><button type="button" class="button ghost small" data-qc-listen="${index}">Listen</button></div>`;
    }).join('');
    let note = 'Optional. You check every cut before the clip is made.';
    if (found) {
      const removed = removedSeconds(activeCuts());
      note = shown.length
        ? `Clip goes from ${state.length.toFixed(1)} s to ${(state.length - removed).toFixed(1)} s. Untick any cut you want to keep.`
        : 'No pauses or filler words to cut here.';
      if (moved) note = 'The moment changed. Press the button again to check all of it.';
      else if (!found.wordsTimed) note += ' Run Auto captions first to also find filler words.';
    }
    q('#qc-cuts-note').textContent = note;
  }

  async function findCuts() {
    const source = state.source;
    if (!source) return;
    const { start, length } = state;
    const button = q('#qc-find-cuts');
    button.disabled = true;
    button.textContent = 'Listening…';
    try {
      const result = await api(`${sourceUrl(source.id)}/cuts`, { method: 'POST', body: JSON.stringify({ start, duration: length, captions: settings().captions }) });
      if (source.id !== state.source?.id) return;
      state.cuts = result.cuts.map(cut => ({ ...cut, on: true }));
      state.cutsFor = { start, length, wordsTimed: result.wordsTimed };
      renderCuts();
      drawWave();
      save();
    } finally {
      button.disabled = !state.source;
      button.textContent = 'Find pauses and filler words';
    }
  }

  // Plays a moment either side of one cut: joined if it is ticked, as recorded if not.
  function listen(cut) {
    seek(Math.max(state.start, cut.start - 1.5));
    state.stopAt = Math.min(state.start + state.length, cut.end + 1.5);
    video.play().catch(() => fail(new Error("This browser can't play this file. Rendering still works.")));
  }

  // While playing, jump over the ticked cuts so the preview sounds like the finished clip.
  function skipCuts() {
    if (video.paused || video.seeking) return;
    if (state.stopAt !== null && video.currentTime >= state.stopAt) {
      state.stopAt = null;
      video.pause();
      return;
    }
    const cut = activeCuts().find(item => video.currentTime >= item.start - 0.02 && video.currentTime < item.end - 0.02);
    if (cut) video.currentTime = cut.end >= state.start + state.length - 0.05 ? state.start : cut.end;
  }

  // Captions keep their place in the source video, so a new moment can leave them behind.
  function captionReach() {
    const written = state.captions.filter(caption => caption.text.trim());
    const end = state.start + state.length;
    const outside = state.source ? written.filter(caption => caption.end <= state.start + 0.05 || caption.start >= end - 0.05) : [];
    return { written, outside };
  }

  function updateCaptionWarning() {
    const { written, outside } = captionReach();
    const all = outside.length > 0 && outside.length === written.length;
    q('#qc-caption-warning').classList.toggle('hidden', !outside.length);
    q('#qc-move-captions').classList.toggle('hidden', !all);
    q('#qc-caption-warning span').textContent = all
      ? 'Your captions belong to a different moment, so this clip has none.'
      : `${outside.length} of ${written.length} caption lines are outside this clip and won't show.`;
  }

  function moveCaptions() {
    const { written } = captionReach();
    if (!written.length) return;
    const first = Math.min(...written.map(caption => caption.start));
    const span = Math.max(...written.map(caption => caption.end)) - first;
    const scale = span > state.length ? state.length / span : 1;
    state.captions = state.captions.map(caption => ({
      ...caption,
      start: state.start + (caption.start - first) * scale,
      end: state.start + (caption.end - first) * scale,
      ...(caption.wordStarts && { wordStarts: caption.wordStarts.map(time => state.start + (time - first) * scale) })
    }));
    renderCaptions();
  }

  function seek(time) {
    if (video.readyState >= 1) video.currentTime = time;
  }

  function drawWave() {
    const context = wave.getContext('2d');
    const { width, height } = wave;
    context.clearRect(0, 0, width, height);
    const total = state.source?.duration;
    if (!total) return;
    context.fillStyle = 'rgba(61,220,151,.18)';
    context.fillRect(state.start / total * width, 0, state.length / total * width, height);
    const peak = Math.max(...state.waveform, 0.0001);
    context.fillStyle = '#6ea8ff';
    const step = width / (state.waveform.length || 1);
    state.waveform.forEach((level, index) => {
      const bar = Math.max(1, level / peak * (height - 8));
      context.fillRect(index * step, (height - bar) / 2, Math.max(1, step - 1), bar);
    });
    context.fillStyle = 'rgba(255,59,92,.75)';
    for (const cut of activeCuts()) context.fillRect(cut.start / total * width, 0, Math.max(2, (cut.end - cut.start) / total * width), height);
    context.fillStyle = '#ffffff';
    context.fillRect(video.currentTime / total * width, 0, 2, height);
  }

  // ----- preview (sizes are half of the 1080x1920 render) -----
  const previewFont = (font, size) => `700 ${size}px "${font.preview}", sans-serif`;

  function wrap(text, maxWidth) {
    const lines = [];
    let line = '';
    for (const word of text.split(/\s+/).filter(Boolean)) {
      const next = line ? `${line} ${word}` : word;
      if (line && paint.measureText(next).width > maxWidth) {
        lines.push(line);
        line = word;
      } else line = next;
    }
    if (line) lines.push(line);
    return lines;
  }

  function drawPicture(options) {
    const width = state.source?.width;
    const height = state.source?.height;
    if (!width || video.readyState < 2) return;
    const frame = clipGeometry.frame(width, height, options);
    if (options.layout === 'blur') {
      const cover = Math.max(canvas.width / width, canvas.height / height);
      paint.filter = 'blur(22px) brightness(0.55)';
      paint.drawImage(video, (canvas.width - width * cover) / 2, (canvas.height - height * cover) / 2, width * cover, height * cover);
      paint.filter = 'none';
    }
    paint.drawImage(video, (frame.padX - frame.cropX) / 2, (frame.padY - frame.cropY) / 2, frame.width / 2, frame.height / 2);
    q('#qc-pan').disabled = !frame.canPan;
  }

  function drawCaption(options, time) {
    const caption = clipGeometry.dropCutFillers(options.captions, options.cuts).find(item => time >= item.start && time < item.end);
    if (!caption) return;
    const size = options.captionSize / 2;
    const text = caption.text.trim().toUpperCase();
    const font = clipGeometry.fontFor(text);
    const lineHeight = size * font.box;
    paint.font = previewFont(font, size);
    const lines = wrap(text, (1080 - 152) / 2);
    // The export centres the line box on this height, so its capital letters sit a little lower.
    const capDrop = size * font.drop;
    const top = canvas.height * options.captionY / 100 - (lines.length - 1) * lineHeight / 2 + capDrop;
    const words = text.split(/\s+/);
    const rightToLeft = clipGeometry.RIGHT_TO_LEFT.test(text);
    const bounds = clipGeometry.wordBounds(caption, words.length);
    let active = 0;
    while (active < words.length - 1 && time >= bounds[active + 1]) active += 1;
    let wordIndex = 0;
    paint.lineJoin = 'round';
    lines.forEach((line, row) => {
      const y = top + row * lineHeight;
      const lineWidth = paint.measureText(line).width;
      if (options.captionStyle === 'pill') {
        paint.fillStyle = 'rgba(10,12,18,.86)';
        paint.fillRect((canvas.width - lineWidth) / 2 - 8, y - capDrop - lineHeight / 2 - 4, lineWidth + 16, lineHeight + 8);
      } else {
        paint.strokeStyle = options.captionStyle === 'neon' ? '#ff3b5c' : '#000';
        paint.lineWidth = options.captionStyle === 'pop' ? 8 : 6;
        paint.shadowColor = '#ff3b5c';
        paint.shadowBlur = options.captionStyle === 'neon' ? 12 : 0;
        paint.strokeText(line, canvas.width / 2, y);
        paint.shadowBlur = 0;
      }
      paint.fillStyle = '#fff';
      if (options.captionStyle !== 'pop' || rightToLeft) {
        paint.fillText(line, canvas.width / 2, y);
        return;
      }
      let x = (canvas.width - lineWidth) / 2;
      paint.textAlign = 'left';
      for (const word of line.split(' ')) {
        paint.fillStyle = wordIndex === active ? '#facc15' : '#fff';
        paint.fillText(word, x, y);
        x += paint.measureText(`${word} `).width;
        wordIndex += 1;
      }
      paint.textAlign = 'center';
    });
  }

  // Wraps and boxes each line the way the export does.
  function drawBanner(banner) {
    const text = banner.toUpperCase();
    const font = clipGeometry.fontFor(text);
    const lineHeight = 22 * font.box;
    paint.font = previewFont(font, 22);
    const lines = wrap(text, (1080 - 152) / 2);
    paint.fillStyle = '#ff3b5c';
    lines.forEach((line, row) => {
      const width = paint.measureText(line).width;
      paint.fillRect((canvas.width - width) / 2 - 10, 45 + row * lineHeight, width + 20, lineHeight + 20);
    });
    paint.fillStyle = '#fff';
    lines.forEach((line, row) => paint.fillText(line, canvas.width / 2, 55 + row * lineHeight + lineHeight / 2 + 22 * font.drop * 0.4));
  }

  function canvasPoint(event) {
    const bounds = canvas.getBoundingClientRect();
    return {
      x: clamp((event.clientX - bounds.left) * canvas.width / bounds.width, 0, canvas.width),
      y: clamp((event.clientY - bounds.top) * canvas.height / bounds.height, 0, canvas.height)
    };
  }

  function previewBox(box) {
    const source = state.source;
    if (!source || !box) return null;
    const frame = clipGeometry.frame(source.width, source.height, settings());
    const x = (box.x * frame.width + frame.cropX - frame.padX) / 2;
    const y = (box.y * frame.height + frame.cropY - frame.padY) / 2;
    return {
      x,
      y,
      width: box.width * frame.width / 2,
      height: box.height * frame.height / 2
    };
  }

  function setScoreBox(rect) {
    const source = state.source;
    if (!source || rect.width < 8 || rect.height < 8) throw new Error('Make the score box bigger, then try again.');
    const frame = clipGeometry.frame(source.width, source.height, settings());
    const left = (rect.x * 2 - frame.padX + frame.cropX) / frame.width;
    const top = (rect.y * 2 - frame.padY + frame.cropY) / frame.height;
    const right = ((rect.x + rect.width) * 2 - frame.padX + frame.cropX) / frame.width;
    const bottom = ((rect.y + rect.height) * 2 - frame.padY + frame.cropY) / frame.height;
    if (left < 0 || top < 0 || right > 1 || bottom > 1 || right <= left || bottom <= top) {
      throw new Error('Keep the box over the video picture, not the empty sides.');
    }
    state.scoreBox = { x: left, y: top, width: right - left, height: bottom - top };
    state.scoreDraft = null;
    state.scoreStart = null;
    state.scoreBoxMode = false;
    q('#qc-score-detect').disabled = false;
    q('#qc-score-status').textContent = 'Score box selected. Find score changes when you are ready.';
    q('#qc-score-mode').setAttribute('aria-pressed', 'false');
    q('#qc-score-mode').textContent = 'Draw score box';
    canvas.classList.remove('score-box-selecting');
    save();
  }

  function drawScoreBox() {
    const box = state.scoreDraft || previewBox(state.scoreBox);
    if (!box || box.width <= 0 || box.height <= 0) return;
    paint.save();
    paint.strokeStyle = '#ffc247';
    paint.lineWidth = 2;
    paint.setLineDash([6, 4]);
    paint.strokeRect(box.x, box.y, box.width, box.height);
    paint.restore();
  }

  function drawFrame() {
    const options = settings();
    paint.fillStyle = '#000';
    paint.fillRect(0, 0, canvas.width, canvas.height);
    paint.textAlign = 'center';
    paint.textBaseline = 'middle';
    drawPicture(options);
    const time = video.currentTime;
    const merged = activeCuts();
    const played = clipGeometry.keptTime(time, merged) - state.start;
    const total = state.length - removedSeconds(merged);
    drawCaption(options, time);
    if (options.banner) drawBanner(options.banner);
    if (options.watermark) {
      paint.font = previewFont(clipGeometry.fontFor(options.watermark), 16);
      paint.fillStyle = 'rgba(255,255,255,.7)';
      paint.fillText(options.watermark, canvas.width / 2, 913);
    }
    if (options.progressBar) {
      paint.fillStyle = 'rgba(255,255,255,.22)';
      paint.fillRect(0, 952, canvas.width, 8);
      paint.fillStyle = '#ff3b5c';
      paint.fillRect(0, 952, canvas.width * clamp(played / total, 0, 1), 8);
    }
    drawScoreBox();
    q('#qc-time').textContent = `${fmt(played)} / ${fmt(total)}`;
  }

  function loop() {
    if (!root.classList.contains('active')) {
      video.pause();
      state.drawing = false;
      return;
    }
    if (!video.paused && (video.currentTime >= state.start + state.length || video.currentTime < state.start - 0.5)) video.currentTime = state.start;
    skipCuts();
    drawFrame();
    drawWave();
    requestAnimationFrame(loop);
  }

  // ----- captions (typed by the user; nothing is filled in automatically) -----
  function renderCaptions() {
    q('#qc-captions').innerHTML = state.captions.map((caption, index) => `<div class="qc-caption" data-qc-index="${index}">
      <input type="number" step="0.1" min="0" aria-label="Start second" data-qc-field="start" value="${round1(caption.start)}">
      <input type="number" step="0.1" min="0" aria-label="End second" data-qc-field="end" value="${round1(caption.end)}">
      <input type="text" maxlength="200" aria-label="Caption text" data-qc-field="text" value="${escapeHTML(caption.text)}" placeholder="Words">
      <button type="button" class="text-button danger-text" data-qc-remove aria-label="Remove caption">×</button></div>`).join('');
    updateCaptionWarning();
  }

  function addCaption() {
    if (!state.source) return;
    const start = round1(clamp(video.currentTime || state.start, 0, state.source.duration));
    state.captions.push({ start, end: round1(Math.min(state.source.duration, start + 2.5)), text: '' });
    renderCaptions();
    q('#qc-captions .qc-caption:last-child [data-qc-field="text"]').focus();
  }

  function splitText() {
    const words = q('#qc-script').value.trim().split(/\s+/).filter(Boolean);
    if (!words.length || !state.source) return fail(new Error('Paste or type the words first'));
    const size = 5;
    const step = state.length / words.length;
    state.captions = [];
    for (let index = 0; index < words.length; index += size) {
      const group = words.slice(index, index + size);
      state.captions.push({ start: state.start + index * step, end: state.start + (index + group.length) * step, text: group.join(' ') });
    }
    renderCaptions();
    return showToast('Captions spread evenly across the clip. Adjust the times if they drift.');
  }

  async function autoCaption() {
    const source = state.source;
    if (!source || state.busy || state.transcribing) return;
    const start = state.start;
    const duration = state.length;
    const end = start + duration;
    const request = ++state.transcription;
    const button = q('#qc-auto-caption');
    const originalText = button.textContent;
    state.transcribing = true;
    button.disabled = true;
    q('#qc-render').disabled = true;
    button.textContent = 'Transcribing…';
    try {
      const result = await api(`${sourceUrl(source.id)}/transcribe`, {
        method: 'POST',
        body: JSON.stringify({ start, duration, language: q('#qc-caption-language').value })
      });
      if (request !== state.transcription || source.id !== state.source?.id) return;
      if (!Array.isArray(result.captions)) throw new Error('The transcription response did not contain caption lines.');
      const captions = result.captions
        .filter(caption => caption && Number.isFinite(caption.start) && Number.isFinite(caption.end) &&
          caption.end > caption.start && typeof caption.text === 'string' && caption.text.trim())
        .map(caption => ({
          start: caption.start,
          end: caption.end,
          text: caption.text.trim(),
          ...(Array.isArray(caption.wordStarts) && { wordStarts: caption.wordStarts })
        }));
      if (!captions.length) return showToast('No speech was found in this clip.');
      const existing = state.captions.filter(caption => caption.text.trim() && caption.start < end && caption.end > start);
      if (existing.length && !confirm(`Replace ${existing.length} caption line(s) in this clip with auto captions?`)) return;
      state.captions = state.captions.filter(caption => caption.end <= start || caption.start >= end);
      state.captions.push(...captions);
      state.captions.sort((a, b) => a.start - b.start);
      renderCaptions();
      save();
      showToast('Auto captions added. Review and edit every line before making the clip.');
    } catch (error) {
      if (request === state.transcription) fail(error);
    } finally {
      if (request === state.transcription) {
        state.transcribing = false;
        button.disabled = !state.source;
        button.textContent = originalText;
        q('#qc-render').disabled = !state.source || state.busy;
      }
    }
  }

  // ----- render -----
  async function renderClip() {
    const source = state.source;
    if (!source || state.busy || state.transcribing) return;
    const lost = captionReach().outside.length;
    if (lost && !confirm(`${lost} caption line(s) are outside this clip and won't appear. Make the clip anyway?`)) return;
    await followRender(async () => {
      const { job } = await api(`${sourceUrl(source.id)}/render`, { method: 'POST', body: JSON.stringify({ ...settings(), start: state.start, duration: state.length }) });
      remember('job', job.id);
      return job;
    });
  }

  // A clip still being made when the page was refreshed: pick its progress back up.
  async function resumeRender() {
    const id = recall('job');
    if (!id || state.busy) return;
    await followRender(async () => {
      try {
        return (await api(`/api/clips/jobs/${encodeURIComponent(id)}`)).job;
      } catch (_error) {
        remember('job', null); // the app was restarted, so the job is gone
        return null;
      }
    });
  }

  async function followRender(begin) {
    state.busy = true;
    const button = q('#qc-render');
    q('#qc-auto-caption').disabled = true;
    const bar = q('#qc-render-bar');
    button.disabled = true;
    q('#qc-render-progress').classList.remove('hidden');
    try {
      let job = await begin();
      if (!job) return;
      while (job.status === 'queued' || job.status === 'rendering') {
        button.disabled = true;
        button.textContent = job.status === 'queued' ? 'Waiting…' : `Rendering ${job.progress}%`;
        bar.style.width = `${job.progress}%`;
        await new Promise(resolve => setTimeout(resolve, 700));
        ({ job } = await api(`/api/clips/jobs/${encodeURIComponent(job.id)}`));
      }
      remember('job', null);
      if (job.status !== 'done') throw new Error(job.error || 'Render failed');
      showToast('Clip ready. Download it below.');
      await loadSources();
    } catch (error) {
      fail(error);
    } finally {
      state.busy = false;
      button.disabled = !state.source;
      button.textContent = state.source ? 'Make clip' : 'Add a video first';
      q('#qc-auto-caption').disabled = !state.source;
      bar.style.width = '0';
      q('#qc-render-progress').classList.add('hidden');
    }
  }

  function renderClips() {
    const source = state.sources.find(item => item.id === state.source?.id);
    q('#qc-clips').innerHTML = source?.clips.length
      ? source.clips.map((file, index) => `<a class="qc-item" href="${sourceUrl(source.id)}/clips/${encodeURIComponent(file)}?download=1"><span>Clip ${source.clips.length - index}</span><small>Download</small></a>`).join('')
      : '<p class="meta-line">Rendered clips show up here.</p>';
  }

  // ----- events -----
  const dropZone = q('.qc-dropzone');
  for (const eventName of ['dragenter', 'dragover']) {
    dropZone.addEventListener(eventName, event => {
      event.preventDefault();
      dropZone.classList.add('dragover');
    });
  }
  dropZone.addEventListener('dragleave', event => {
    if (!dropZone.contains(event.relatedTarget)) dropZone.classList.remove('dragover');
  });
  dropZone.addEventListener('drop', event => {
    event.preventDefault();
    dropZone.classList.remove('dragover');
    if (q('#qc-file').disabled) return;
    const file = event.dataTransfer?.files[0];
    if (!file) return;
    if (!/\.(mp4|mov|m4v|webm)$/i.test(file.name)) return fail(new Error('Choose an MP4, MOV, M4V, or WebM video.'));
    upload(file);
  });
  q('#qc-link-form').addEventListener('submit', event => {
    event.preventDefault();
    importLink();
  });
  q('#qc-file').addEventListener('change', event => { if (event.target.files[0]) upload(event.target.files[0]); });
  q('#qc-source').addEventListener('change', event => selectSource(state.sources.find(source => source.id === event.target.value) || null));
  q('#qc-delete').addEventListener('click', async () => {
    const source = state.source;
    if (!source || !confirm(`Delete "${source.name}" and its rendered clips?`)) return;
    try {
      video.removeAttribute('src');
      video.load();
      await api(sourceUrl(source.id), { method: 'DELETE' });
      remember(`video.${source.id}`, null);
      state.source = null;
      await loadSources();
      if (!state.source) selectSource(null);
    } catch (error) { fail(error); }
  });
  q('#qc-analyze').addEventListener('click', () => analyze().catch(fail));
  q('#qc-score-mode').addEventListener('click', () => {
    state.scoreBoxMode = !state.scoreBoxMode;
    state.scoreStart = null;
    state.scoreDraft = null;
    q('#qc-score-mode').setAttribute('aria-pressed', String(state.scoreBoxMode));
    q('#qc-score-mode').textContent = state.scoreBoxMode ? 'Cancel drawing' : 'Draw score box';
    q('#qc-score-status').textContent = state.scoreBoxMode ? 'Drag around the score in the preview.' : state.scoreBox ? 'Score box selected.' : 'No score box selected.';
    canvas.classList.toggle('score-box-selecting', state.scoreBoxMode);
    if (state.scoreBoxMode) canvas.focus();
  });
  q('#qc-score-coordinate-form').addEventListener('submit', event => {
    event.preventDefault();
    const x = Number(q('#qc-score-x').value);
    const y = Number(q('#qc-score-y').value);
    const width = Number(q('#qc-score-width').value);
    const height = Number(q('#qc-score-height').value);
    if (x + width > 100 || y + height > 100) return fail(new Error('Keep the score box inside the preview.'));
    try {
      setScoreBox({
        x: x / 100 * canvas.width,
        y: y / 100 * canvas.height,
        width: width / 100 * canvas.width,
        height: height / 100 * canvas.height
      });
    } catch (error) { fail(error); }
  });
  q('#qc-score-detect').addEventListener('click', () => analyze({ mode: 'scoreboard' }).catch(fail));
  canvas.addEventListener('pointerdown', event => {
    if (!state.scoreBoxMode || !state.source) return;
    event.preventDefault();
    state.scoreStart = canvasPoint(event);
    state.scoreDraft = { ...state.scoreStart, width: 0, height: 0 };
    canvas.setPointerCapture(event.pointerId);
  });
  canvas.addEventListener('pointermove', event => {
    if (!state.scoreBoxMode || !state.scoreStart) return;
    const point = canvasPoint(event);
    state.scoreDraft = {
      x: Math.min(state.scoreStart.x, point.x),
      y: Math.min(state.scoreStart.y, point.y),
      width: Math.abs(point.x - state.scoreStart.x),
      height: Math.abs(point.y - state.scoreStart.y)
    };
  });
  canvas.addEventListener('pointerup', event => {
    if (!state.scoreBoxMode || !state.scoreStart) return;
    const point = canvasPoint(event);
    const rect = {
      x: Math.min(state.scoreStart.x, point.x),
      y: Math.min(state.scoreStart.y, point.y),
      width: Math.abs(point.x - state.scoreStart.x),
      height: Math.abs(point.y - state.scoreStart.y)
    };
    try {
      setScoreBox(rect);
      state.scoreBoxMode = false;
    } catch (error) {
      state.scoreDraft = null;
      state.scoreStart = null;
      fail(error);
    }
  });
  canvas.addEventListener('pointercancel', () => {
    state.scoreDraft = null;
    state.scoreStart = null;
  });
  q('#qc-suggestions').addEventListener('click', event => {
    const item = event.target.closest('[data-qc-moment]');
    if (item) choose(state.suggestions[Number(item.dataset.qcMoment)]);
  });
  q('#qc-start').addEventListener('change', event => { setTrim(Number(event.target.value), state.length); seek(state.start); });
  q('#qc-duration').addEventListener('change', event => setTrim(state.start, Number(event.target.value)));
  q('#qc-length').addEventListener('change', event => {
    if (!state.source) return;
    const hasMoments = state.suggestions.length > 0;
    setTrim(state.start, Number(event.target.value));
    if (hasMoments) analyze({ keepSelection: true }).catch(fail);
  });
  q('#qc-move-captions').addEventListener('click', moveCaptions);
  q('#qc-here').addEventListener('click', () => setTrim(video.currentTime, state.length));
  q('#qc-end-here').addEventListener('click', () => setTrim(state.start, video.currentTime - state.start));
  q('#qc-play').addEventListener('click', () => {
    state.stopAt = null;
    if (!video.paused) return video.pause();
    if (video.currentTime < state.start || video.currentTime >= state.start + state.length - 0.1) seek(state.start);
    return video.play().catch(() => fail(new Error("This browser can't play this file. Rendering still works.")));
  });
  for (const [event, label] of [['play', 'Pause'], ['pause', 'Play']]) video.addEventListener(event, () => { q('#qc-play').textContent = label; });
  video.addEventListener('loadedmetadata', () => seek(state.start));
  video.addEventListener('error', () => {
    if (!video.getAttribute('src')) return;
    q('#qc-empty').textContent = "This browser can't preview this file. Rendering still works.";
    q('#qc-empty').classList.remove('hidden');
  });
  wave.addEventListener('click', event => {
    if (!state.source) return;
    const box = wave.getBoundingClientRect();
    seek((event.clientX - box.left) / box.width * state.source.duration);
  });
  q('.qc-layouts').addEventListener('click', event => {
    const button = event.target.closest('[data-qc-layout]');
    if (!button) return;
    state.layout = button.dataset.qcLayout;
    showLayout();
  });
  q('#qc-safe-toggle').addEventListener('change', event => q('.qc-safe').classList.toggle('hidden', !event.target.checked));
  q('#qc-add-caption').addEventListener('click', addCaption);
  q('#qc-split').addEventListener('click', splitText);
  q('#qc-auto-caption').addEventListener('click', autoCaption);
  q('#qc-captions').addEventListener('input', event => {
    const row = event.target.closest('[data-qc-index]');
    const field = event.target.dataset.qcField;
    if (row && field) state.captions[Number(row.dataset.qcIndex)][field] = field === 'text' ? event.target.value : Number(event.target.value);
    updateCaptionWarning();
  });
  q('#qc-captions').addEventListener('click', event => {
    const row = event.target.closest('[data-qc-index]');
    if (!row || !event.target.closest('[data-qc-remove]')) return;
    state.captions.splice(Number(row.dataset.qcIndex), 1);
    renderCaptions();
  });
  q('#qc-render').addEventListener('click', renderClip);
  q('#qc-find-cuts').addEventListener('click', () => findCuts().catch(fail));
  q('#qc-cuts').addEventListener('change', event => {
    const cut = state.cuts[Number(event.target.dataset.qcCut)];
    if (!cut) return;
    cut.on = event.target.checked;
    renderCuts();
    drawWave();
  });
  q('#qc-cuts').addEventListener('click', event => {
    const button = event.target.closest('[data-qc-listen]');
    if (button) listen(state.cuts[Number(button.dataset.qcListen)]);
  });
  // These run after the handlers above, so what gets saved is the new state.
  for (const eventName of ['input', 'change', 'click']) root.addEventListener(eventName, save);
  window.addEventListener('pagehide', save);

  function enter() {
    if (document.body.dataset.room === 'clip') {
      const title = document.querySelector('#view-title');
      if (title) title.textContent = 'Clip';
      window.scrollTo(0, 0);
    }
    if (location.hash !== '#clip') return video.pause();
    loadSources().catch(fail);
    if (!state.drawing) {
      state.drawing = true;
      requestAnimationFrame(loop);
    }
    return null;
  }
  for (const font of Object.values(clipGeometry.FONTS)) {
    new FontFace(font.preview, `url(/fonts/${font.file})`, { weight: '700' }).load()
      .then(face => document.fonts.add(face))
      .catch(() => {});
  }
  window.addEventListener('hashchange', enter);
  restoreStyle();
  selectSource(null);
  enter();
  resumeRender().catch(fail);
})();
