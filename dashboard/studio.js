// Named Clip steps and choice cards for the warm studio theme.
(() => {
  function initializeStudio() {
    initializeClipStudio();
    initializeGenerateStudio();
  }

  function createStepList(host, labels, currentIndex, navigate, ariaLabel, prepend = false) {
    const list = document.createElement('ol');
    list.className = 'studio-steps';
    list.setAttribute('aria-label', ariaLabel);

    labels.forEach((label, index) => {
      const item = document.createElement('li');
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = `${index + 1}. ${label}`;
      button.addEventListener('click', () => navigate(index));
      item.append(button);
      list.append(item);
    });

    if (prepend) host.insertBefore(list, host.firstChild);
    else host.append(list);

    const update = () => {
      const current = currentIndex();
      list.querySelectorAll('button').forEach((button, index) => {
        if (index === current) button.setAttribute('aria-current', 'step');
        else button.removeAttribute('aria-current');
      });
    };
    update();
    return update;
  }

  function moveWithControls(targetIndex, currentIndex, back, next, maxSteps) {
    let attempts = 0;
    while (currentIndex() !== targetIndex && attempts < maxSteps) {
      attempts += 1;
      const before = currentIndex();
      const control = before < targetIndex ? next : back;
      if (control.disabled) break;
      control.click();
      if (currentIndex() === before) break;
    }
  }

  function initializeClipStudio() {
    const root = document.querySelector('#clip-view');
    const header = root?.querySelector('.qc-wizard-header');
    const actions = header?.querySelector('.qc-wizard-actions');
    const panels = Array.from(root?.querySelectorAll('.qc-step-panel[data-clip-step]') || []);
    const steps = [...new Set(panels.map(panel => Number(panel.dataset.clipStep)))];
    const back = actions?.querySelector('[data-qc-wizard-back]');
    const next = actions?.querySelector('[data-qc-wizard-next]');
    if (!root || !header || !actions || !panels.length || !steps.length || !back || !next) return;

    const currentIndex = () => {
      const index = Number(root.dataset.qcWizardStep || 0);
      return Math.max(0, Math.min(steps.length - 1, Number.isFinite(index) ? index : 0));
    };
    const labels = steps.map(step => {
      const panel = panels.find(item => Number(item.dataset.clipStep) === step);
      return panel?.querySelector('h3')?.textContent.trim().replace(/^\d+\s*/, '') || 'Step';
    });
    const updateNavigation = createStepList(
      header,
      labels,
      currentIndex,
      targetIndex => moveWithControls(targetIndex, currentIndex, back, next, steps.length),
      'Clip creation steps'
    );

    const updateStudioStep = () => {
      const index = currentIndex();
      updateNavigation();
      const activeStep = steps[index];
      const actionPanel = panels.filter(panel => Number(panel.dataset.clipStep) === activeStep).at(-1);
      if (actionPanel && actions.parentElement !== actionPanel) {
        const renderProgress = actionPanel.querySelector('#qc-render-progress');
        if (renderProgress) actionPanel.insertBefore(actions, renderProgress);
        else actionPanel.append(actions);
      }
    };

    new window.MutationObserver(updateStudioStep).observe(root, {
      attributes: true,
      attributeFilter: ['data-qc-wizard-step']
    });
    updateStudioStep();

    const modeSelect = root.querySelector('#qc-mode');
    if (modeSelect?.options.length === 2 && /^free/i.test(modeSelect.options[0].text)) {
      const choices = document.createElement('div');
      choices.className = 'studio-choices';
      choices.setAttribute('role', 'group');
      choices.setAttribute('aria-label', 'Clip type');
      const syncChoices = () => {
        Array.from(choices.children).forEach((button, index) => {
          button.setAttribute('aria-pressed', String(index === modeSelect.selectedIndex));
        });
      };

      Array.from(modeSelect.options).forEach((option, index) => {
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = option.text;
        button.addEventListener('click', event => {
          event.preventDefault();
          modeSelect.selectedIndex = index;
          modeSelect.dispatchEvent(new Event('change', { bubbles: true }));
          syncChoices();
        });
        choices.append(button);
      });

      modeSelect.hidden = true;
      modeSelect.style.display = 'none';
      modeSelect.after(choices);
      modeSelect.addEventListener('change', syncChoices);
      syncChoices();
    }
  }

  function initializeGenerateStudio() {
    const dialog = document.querySelector('#generate-dialog');
    const form = dialog?.querySelector('#generate-form');
    const content = form?.querySelector('.create-form-content');
    if (!dialog || !form || !content) return;

    const attachNavigation = () => {
      if (form.dataset.studioStepsReady) return true;
      const sections = Array.from(content.querySelectorAll(':scope > .form-section'));
      const controls = form.querySelector('.wizard-controls');
      const back = controls?.querySelector('[data-wizard-back]');
      const next = controls?.querySelector('[data-wizard-next]');
      if (!sections.length || !controls || !back || !next) return false;

      const currentIndex = () => {
        const index = Number(form.dataset.wizardStep || 0);
        return Math.max(0, Math.min(sections.length - 1, Number.isFinite(index) ? index : 0));
      };
      const labels = sections.map(section =>
        section.querySelector('.form-section-heading h3')?.textContent.trim() || 'Step'
      );
      const updateNavigation = createStepList(
        content,
        labels,
        currentIndex,
        targetIndex => moveWithControls(targetIndex, currentIndex, back, next, sections.length),
        'Video generation steps',
        true
      );

      form.dataset.studioStepsReady = 'true';
      new window.MutationObserver(updateNavigation).observe(form, {
        attributes: true,
        attributeFilter: ['data-wizard-step']
      });
      updateNavigation();
      return true;
    };

    if (attachNavigation()) return;
    const observer = new window.MutationObserver(() => {
      if (attachNavigation()) observer.disconnect();
    });
    observer.observe(dialog, { childList: true, subtree: true });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initializeStudio, { once: true });
  } else {
    initializeStudio();
  }
})();
