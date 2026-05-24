const baseUrlInput = document.getElementById('base-url');
const baseUrlStatus = document.getElementById('base-url-status');
const availableSelect = document.getElementById('available-overlays');
const availableStatus = document.getElementById('available-status');
const overlayList = document.getElementById('overlay-list');
const emptyState = document.getElementById('empty-state');

function setStatus(el, message, isError) {
  el.textContent = message ?? '';
  el.classList.toggle('error', !!isError);
}

function renderState(state) {
  if (document.activeElement !== baseUrlInput) {
    baseUrlInput.value = state.baseUrl;
  }

  overlayList.innerHTML = '';
  emptyState.style.display = state.overlays.length === 0 ? 'block' : 'none';

  for (const overlay of state.overlays) {
    const li = document.createElement('li');
    li.className = 'overlay-item';

    const name = document.createElement('div');
    name.className = 'name';
    const path = document.createElement('span');
    path.className = 'path';
    path.textContent = overlay.path;
    name.append(document.createTextNode(overlay.label), path);

    const visibleBtn = document.createElement('button');
    visibleBtn.type = 'button';
    visibleBtn.textContent = overlay.visible ? 'Hide' : 'Show';
    visibleBtn.className = overlay.visible ? 'active' : 'inactive';
    visibleBtn.addEventListener('click', async () => {
      renderState(await window.streamtool.toggleVisible(overlay.id));
    });

    const clickThroughBtn = document.createElement('button');
    clickThroughBtn.type = 'button';
    clickThroughBtn.textContent = 'Click-through';
    clickThroughBtn.className = overlay.clickThrough ? 'active' : 'inactive';
    clickThroughBtn.addEventListener('click', async () => {
      renderState(await window.streamtool.toggleClickThrough(overlay.id));
    });

    const removeBtn = document.createElement('button');
    removeBtn.type = 'button';
    removeBtn.textContent = 'Remove';
    removeBtn.addEventListener('click', async () => {
      renderState(await window.streamtool.removeOverlay(overlay.id));
    });

    li.append(name, visibleBtn, clickThroughBtn, removeBtn);
    overlayList.append(li);
  }
}

document.getElementById('save-base-url').addEventListener('click', async () => {
  setStatus(baseUrlStatus, 'Saving…', false);
  try {
    const state = await window.streamtool.setBaseUrl(baseUrlInput.value.trim());
    renderState(state);
    setStatus(baseUrlStatus, 'Saved. Reloaded any open overlay windows.', false);
  } catch (err) {
    setStatus(baseUrlStatus, `Failed to save: ${err.message ?? err}`, true);
  }
});

async function refreshAvailable() {
  setStatus(availableStatus, 'Loading overlays…', false);
  availableSelect.innerHTML = '';
  const result = await window.streamtool.fetchAvailableOverlays();
  if (result.error) {
    setStatus(availableStatus, `Could not reach overlays service: ${result.error}`, true);
    return;
  }
  for (const item of result.overlays ?? []) {
    const option = document.createElement('option');
    option.value = item.url;
    option.textContent = `${item.name} (${item.type})`;
    availableSelect.append(option);
  }
  setStatus(availableStatus, `${result.overlays?.length ?? 0} overlays found.`, false);
}

document.getElementById('refresh-available').addEventListener('click', refreshAvailable);

document.getElementById('add-overlay').addEventListener('click', async () => {
  const option = availableSelect.selectedOptions[0];
  if (!option) {
    setStatus(availableStatus, 'Refresh the list and pick an overlay first.', true);
    return;
  }
  const state = await window.streamtool.addOverlay(option.value, option.textContent);
  renderState(state);
});

window.streamtool.onStateChanged(renderState);

window.streamtool.getState().then(renderState);
refreshAvailable();
