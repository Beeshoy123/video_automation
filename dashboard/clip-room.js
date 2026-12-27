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
  const state = { sources: [], source: null, suggestions: [], waveform: [], start: 0, length: 30, layout: 'fill', captions: [], localUrls: new Map(), busy: false, drawing: false };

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
      captions: state.captions.filter(caption => caption.text.trim())
    };
  }

  // ----- videos -----
  async function loadSources(selectId) {
    const { sources } = await api('/api/clips/sources');
    state.sources = sources;
    const wanted = selectId || state.source?.id || sources[0]?.id;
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
    state.captions = [];
    state.start = 0;
    state.length = source ? Math.min(Number(q('#qc-length').value), source.duration, MAX_SECONDS) : 30;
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
    for (const id of ['#qc-analyze', '#qc-delete', '#qc-play', '#qc-render', '#qc-here', '#qc-end-here']) q(id).disabled = !source;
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
  async function analyze() {
    const source = state.source;
    if (!source) return;
    const button = q('#qc-analyze');
    button.disabled = true;
    button.textContent = 'Listening…';
    try {
      const result = await api(`${sourceUrl(source.id)}/analyze`, { method: 'POST', body: JSON.stringify({ clipSeconds: Number(q('#qc-length').value), maxClips: Number(q('#qc-max').value) }) });
      if (state.source?.id !== source.id) return;
      state.suggestions = result.suggestions;
      state.waveform = result.waveform;
      if (result.note) showToast(result.note, 'error');
      renderSuggestions();
      if (result.suggestions.length) choose(result.suggestions[0]);
      else drawWave();
    } finally {
      button.disabled = !state.source;
      button.textContent = 'Find loud moments';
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
    q('#qc-suggestions').innerHTML = state.suggestions.map((item, index) =>
      `<button type="button" class="qc-item${Math.abs(item.start - state.start) < 0.05 ? ' active' : ''}" data-qc-moment="${index}"><span>Moment ${index + 1}<br><small>${fmt(item.start)} – ${fmt(item.start + item.duration)}</small></span><small title="Loudness compared with the loudest moment">${item.loudness}% loud</small></button>`
    ).join('');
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
    context.fillStyle = '#ffffff';
    context.fillRect(video.currentTime / total * width, 0, 2, height);
  }

  // ----- preview (sizes are half of the 1080x1920 render) -----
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
    const caption = options.captions.find(item => time >= item.start && time < item.end);
    if (!caption) return;
    const size = options.captionSize / 2;
    const lineHeight = size * 1.526;
    const text = caption.text.trim().toUpperCase();
    paint.font = `700 ${size}px "Be Vietnam Pro", sans-serif`;
    const lines = wrap(text, (1080 - 152) / 2);
    // The export centres the line box on this height, so its capital letters sit a little lower.
    const capDrop = size * 0.25;
    const top = canvas.height * options.captionY / 100 - (lines.length - 1) * lineHeight / 2 + capDrop;
    const words = text.split(/\s+/);
    const rightToLeft = /[\u0590-\u08FF\uFB1D-\uFEFC]/.test(text);
    const active = Math.floor((time - caption.start) / (caption.end - caption.start) * words.length);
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

  function drawFrame() {
    const options = settings();
    paint.fillStyle = '#000';
    paint.fillRect(0, 0, canvas.width, canvas.height);
    paint.textAlign = 'center';
    paint.textBaseline = 'middle';
    drawPicture(options);
    const time = video.currentTime;
    drawCaption(options, time);
    if (options.banner) {
      paint.font = '700 22px "Be Vietnam Pro", sans-serif';
      const text = options.banner.toUpperCase();
      const width = Math.min(canvas.width - 40, paint.measureText(text).width + 20);
      paint.fillStyle = '#ff3b5c';
      paint.fillRect((canvas.width - width) / 2, 45, width, 54);
      paint.fillStyle = '#fff';
      paint.fillText(text, canvas.width / 2, 72, width - 20);
    }
    if (options.watermark) {
      paint.font = '700 16px "Be Vietnam Pro", sans-serif';
      paint.fillStyle = 'rgba(255,255,255,.7)';
      paint.fillText(options.watermark, canvas.width / 2, 913);
    }
    if (options.progressBar) {
      paint.fillStyle = 'rgba(255,255,255,.22)';
      paint.fillRect(0, 952, canvas.width, 8);
      paint.fillStyle = '#ff3b5c';
      paint.fillRect(0, 952, canvas.width * clamp((time - state.start) / state.length, 0, 1), 8);
    }
    q('#qc-time').textContent = `${fmt(time - state.start)} / ${fmt(state.length)}`;
  }

  function loop() {
    if (!root.classList.contains('active')) {
      video.pause();
      state.drawing = false;
      return;
    }
    if (!video.paused && (video.currentTime >= state.start + state.length || video.currentTime < state.start - 0.5)) video.currentTime = state.start;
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

  // ----- render -----
  async function renderClip() {
    const source = state.source;
    if (!source || state.busy) return;
    state.busy = true;
    const button = q('#qc-render');
    const bar = q('#qc-render-bar');
    button.disabled = true;
    q('#qc-render-progress').classList.remove('hidden');
    try {
      let { job } = await api(`${sourceUrl(source.id)}/render`, { method: 'POST', body: JSON.stringify({ ...settings(), start: state.start, duration: state.length }) });
      while (job.status === 'queued' || job.status === 'rendering') {
        button.textContent = job.status === 'queued' ? 'Waiting…' : `Rendering ${job.progress}%`;
        bar.style.width = `${job.progress}%`;
        await new Promise(resolve => setTimeout(resolve, 700));
        ({ job } = await api(`/api/clips/jobs/${encodeURIComponent(job.id)}`));
      }
      if (job.status !== 'done') throw new Error(job.error || 'Render failed');
      showToast('Clip ready. Download it below.');
      await loadSources();
    } catch (error) {
      fail(error);
    } finally {
      state.busy = false;
      button.disabled = !state.source;
      button.textContent = state.source ? 'Make clip' : 'Add a video first';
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
      state.source = null;
      await loadSources();
      if (!state.source) selectSource(null);
    } catch (error) { fail(error); }
  });
  q('#qc-analyze').addEventListener('click', () => analyze().catch(fail));
  q('#qc-suggestions').addEventListener('click', event => {
    const item = event.target.closest('[data-qc-moment]');
    if (item) choose(state.suggestions[Number(item.dataset.qcMoment)]);
  });
  q('#qc-start').addEventListener('change', event => { setTrim(Number(event.target.value), state.length); seek(state.start); });
  q('#qc-duration').addEventListener('change', event => setTrim(state.start, Number(event.target.value)));
  q('#qc-here').addEventListener('click', () => setTrim(video.currentTime, state.length));
  q('#qc-end-here').addEventListener('click', () => setTrim(state.start, video.currentTime - state.start));
  q('#qc-play').addEventListener('click', () => {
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
    root.querySelectorAll('[data-qc-layout]').forEach(item => item.classList.toggle('active', item === button));
  });
  q('#qc-safe-toggle').addEventListener('change', event => q('.qc-safe').classList.toggle('hidden', !event.target.checked));
  q('#qc-add-caption').addEventListener('click', addCaption);
  q('#qc-split').addEventListener('click', splitText);
  q('#qc-captions').addEventListener('input', event => {
    const row = event.target.closest('[data-qc-index]');
    const field = event.target.dataset.qcField;
    if (row && field) state.captions[Number(row.dataset.qcIndex)][field] = field === 'text' ? event.target.value : Number(event.target.value);
  });
  q('#qc-captions').addEventListener('click', event => {
    const row = event.target.closest('[data-qc-index]');
    if (!row || !event.target.closest('[data-qc-remove]')) return;
    state.captions.splice(Number(row.dataset.qcIndex), 1);
    renderCaptions();
  });
  q('#qc-render').addEventListener('click', renderClip);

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
  new FontFace('Be Vietnam Pro', 'url(/fonts/BeVietnamPro-Bold.ttf)', { weight: '700' }).load()
    .then(font => document.fonts.add(font))
    .catch(() => {});
  window.addEventListener('hashchange', enter);
  selectSource(null);
  enter();
})();
