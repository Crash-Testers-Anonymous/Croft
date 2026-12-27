const baseUrlInput = document.getElementById('base-url');
const tokenInput = document.getElementById('token');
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
  if (document.activeElement !== tokenInput) {
    tokenInput.value = state.token;
  }

  renderKeyHelper(state.keyHelper);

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

    const bounds = document.createElement('form');
    bounds.className = 'bounds';
    for (const key of ['x', 'y', 'width', 'height']) {
      const field = document.createElement('label');
      const input = document.createElement('input');
      input.type = 'number';
      input.name = key;
      input.value = overlay[key];
      input.required = true;
      field.append(document.createTextNode(key), input);
      bounds.append(field);
    }
    const apply = document.createElement('button');
    apply.textContent = 'Apply';
    bounds.append(apply);
    bounds.addEventListener('submit', async (event) => {
      event.preventDefault();
      const values = Object.fromEntries(
        [...new FormData(bounds)].map(([key, value]) => [key, Number(value)]),
      );
      try {
        renderState(await window.streamtool.setBounds(overlay.id, values));
      } catch (err) {
        setStatus(availableStatus, err.message ?? String(err), true);
      }
    });

    li.append(name, visibleBtn, clickThroughBtn, removeBtn, bounds);
    overlayList.append(li);
  }
}

const keyToken = document.getElementById('key-token');
const keyWindow = document.getElementById('key-window');
const keyList = document.getElementById('key-list');
const keyStatus = document.getElementById('key-status');

function renderKeyHelper(helper) {
  if (document.activeElement !== keyToken) keyToken.value = helper.token;
  if (document.activeElement !== keyWindow) keyWindow.value = helper.windowTitle;
  if (keyList.querySelectorAll('input').length === 0) {
    for (const key of helper.allowed) {
      const label = document.createElement('label');
      const box = document.createElement('input');
      box.type = 'checkbox';
      box.value = key;
      box.checked = helper.keys.includes(key);
      label.append(box, document.createTextNode(key));
      keyList.append(label);
    }
  }
  setStatus(keyStatus, helper.on ? `On: ${helper.status}` : 'Off', false);
}

async function setKeyHelper(on) {
  const keys = [...keyList.querySelectorAll('input:checked')].map((box) => box.value);
  const settings = { token: keyToken.value, windowTitle: keyWindow.value, keys };
  try {
    renderState(await window.streamtool.setKeyHelper(settings, on));
  } catch (err) {
    setStatus(keyStatus, String(err.message ?? err).replace(/^.*Error: /, ''), true);
  }
}

document.getElementById('key-on').addEventListener('click', () => setKeyHelper(true));
document.getElementById('key-off').addEventListener('click', () => setKeyHelper(false));

document.getElementById('save-base-url').addEventListener('click', async () => {
  setStatus(baseUrlStatus, 'Saving…', false);
  try {
    const state = await window.streamtool.setConnection(
      baseUrlInput.value.trim(),
      tokenInput.value.trim(),
    );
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
