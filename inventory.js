(() => {
  const STORAGE_KEY = 'akore-inventory-count-v1';
  const inventoryList = document.querySelector('#inventory-list');
  const emptyState = document.querySelector('#empty-state');
  const totalUnits = document.querySelector('#total-units');
  const uniqueCodes = document.querySelector('#unique-codes');
  const filter = document.querySelector('#filter');
  const status = document.querySelector('#status');
  const video = document.querySelector('#camera');
  const cameraBox = document.querySelector('#camera-box');
  const cameraToggle = document.querySelector('#camera-toggle');
  const cameraSupport = document.querySelector('#camera-support');
  const scanConfirmation = document.querySelector('#scan-confirmation');
  const lastReadCode = document.querySelector('#last-read-code');
  let inventory = loadInventory();
  let stream = null;
  let detector = null;
  let zxingControls = null;
  let scanFrame = null;
  let detecting = false;
  let lastScan = { code: '', time: 0 };
  let lastSeenAt = 0;
  let blankSince = 0;
  let confirmationTimer = null;

  function loadInventory() {
    try {
      const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || '[]');
      if (!Array.isArray(saved)) return [];
      return saved.filter(item => item && typeof item.code === 'string' && /^[\x21-\x7E]{1,80}$/.test(item.code) && Number.isInteger(item.quantity) && item.quantity > 0);
    } catch { return []; }
  }

  function saveInventory() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(inventory));
      return true;
    } catch {
      setStatus('No se pudo guardar. Revisa el espacio disponible del navegador.', 'error');
      return false;
    }
  }

  function setStatus(message, type = '') {
    status.textContent = message;
    status.className = 'updated' + (type ? ' ' + type : '');
  }

  function confirmScan(code) {
    lastReadCode.textContent = code;
    scanConfirmation.hidden = false;
    cameraBox.classList.add('confirmed');
    if (confirmationTimer) clearTimeout(confirmationTimer);
    confirmationTimer = setTimeout(() => {
      scanConfirmation.hidden = true;
      cameraBox.classList.remove('confirmed');
    }, 1700);
    try { navigator.vibrate?.(70); } catch { /* La vibración no está disponible en todos los iPhone. */ }
  }

  function addCode(value, source = 'Lectura') {
    const code = String(value).trim();
    if (!/^[\x21-\x7E]{1,80}$/.test(code)) {
      setStatus('Ingresa un código de barras válido.', 'error');
      return false;
    }
    const existing = inventory.find(item => item.code === code);
    if (existing) existing.quantity += 1;
    else inventory.unshift({ code, quantity: 1 });
    saveInventory();
    render();
    setStatus(existing ? code + ' · cantidad ' + existing.quantity : code + ' agregado al conteo', 'good');
    if (source === 'Cámara') confirmScan(code);
    return true;
  }

  function render() {
    const query = filter.value.trim();
    const visible = inventory.filter(item => item.code.includes(query));
    const units = inventory.reduce((sum, item) => sum + item.quantity, 0);
    totalUnits.textContent = units.toLocaleString('es-CO');
    uniqueCodes.textContent = inventory.length.toLocaleString('es-CO');
    emptyState.hidden = visible.length > 0;
    emptyState.innerHTML = query
      ? '<span>⌕</span><strong>Sin resultados</strong><span>Prueba con otro código.</span>'
      : '<span>▦</span><strong>Aún no hay productos</strong><span>Los códigos que leas aparecerán aquí.</span>';
    inventoryList.innerHTML = visible.map(item => '<tr><td>' + escapeHtml(item.code) + '</td><td><div class="quantity-control"><button type="button" data-action="minus" data-code="' + escapeHtml(item.code) + '" aria-label="Restar una unidad a ' + escapeHtml(item.code) + '">−</button><strong>' + item.quantity + '</strong><button type="button" data-action="plus" data-code="' + escapeHtml(item.code) + '" aria-label="Sumar una unidad a ' + escapeHtml(item.code) + '">+</button></div></td><td><button type="button" class="remove-button" data-action="remove" data-code="' + escapeHtml(item.code) + '" aria-label="Quitar ' + escapeHtml(item.code) + '">×</button></td></tr>').join('');
    document.querySelector('#export-button').disabled = inventory.length === 0;
    document.querySelector('#clear-button').disabled = inventory.length === 0;
  }

  function escapeHtml(value) {
    return value.replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
  }

  async function startCamera() {
    if (!navigator.mediaDevices?.getUserMedia) {
      setStatus('La cámara necesita una página HTTPS o localhost.', 'error');
      return;
    }
    try {
      const isIOS = /iPhone|iPad|iPod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
      if (window.ZXingBrowser?.BrowserMultiFormatReader && (isIOS || !('BarcodeDetector' in window))) {
        const reader = new ZXingBrowser.BrowserMultiFormatReader();
        zxingControls = await reader.decodeFromConstraints({ audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } } }, video, (result, error) => {
          if (result) {
            const code = result.getText();
            const now = Date.now();
            blankSince = 0;
            if (code && code !== lastScan.code) {
              lastScan = { code, time: now };
              addCode(code, 'Cámara');
            }
          } else if (error?.name === 'NotFoundException') {
            if (!blankSince) blankSince = Date.now();
            if (Date.now() - blankSince > 650) lastScan.code = '';
          }
        });
        stream = video.srcObject;
      } else if ('BarcodeDetector' in window) {
        const formats = await BarcodeDetector.getSupportedFormats();
        const preferred = ['ean_13', 'ean_8', 'upc_a', 'upc_e', 'code_128', 'code_39', 'itf', 'codabar'];
        const supported = preferred.filter(format => formats.includes(format));
        detector = new BarcodeDetector({ formats: supported.length ? supported : formats });
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } }, audio: false });
        video.srcObject = stream;
        await video.play();
        detecting = true;
        detectLoop();
      } else if (window.ZXingBrowser?.BrowserMultiFormatReader) {
        const reader = new ZXingBrowser.BrowserMultiFormatReader();
        zxingControls = await reader.decodeFromConstraints({ audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } } }, video, (result, error) => {
          if (result) {
            const code = result.getText();
            const now = Date.now();
            lastSeenAt = now;
            blankSince = 0;
            if (code && code !== lastScan.code) {
              lastScan = { code, time: now };
              addCode(code, 'Cámara');
            }
          } else if (error?.name === 'NotFoundException') {
            if (!blankSince) blankSince = Date.now();
            if (Date.now() - blankSince > 650) lastScan.code = '';
          }
        });
        stream = video.srcObject;
      } else {
        throw new Error('Lector no disponible. Revisa la conexión e inténtalo de nuevo.');
      }
      
      cameraBox.classList.add('active');
      cameraToggle.textContent = 'Cerrar cámara';
      cameraToggle.classList.add('stop');
      cameraSupport.textContent = 'Centra el código completo; retira y vuelve a mostrar para repetirlo';
      setStatus('Cámara activa · centra un código de barras');
    } catch (error) {
      stopCamera();
      const message = error.name === 'NotAllowedError' ? 'Da permiso para usar la cámara y vuelve a intentarlo.' : error.name === 'NotFoundError' ? 'No se encontró una cámara disponible.' : error.message === 'Lector no disponible. Revisa la conexión e inténtalo de nuevo.' ? error.message : 'No se pudo iniciar la cámara. Prueba con ingreso manual.';
      setStatus(message, 'error');
    }
  }

  async function detectLoop() {
    if (!detecting || !detector || video.readyState < 2) {
      if (detecting) scanFrame = requestAnimationFrame(detectLoop);
      return;
    }
    try {
      const results = await detector.detect(video);
      const now = Date.now();
      if (results.length) {
        const code = results[0].rawValue;
        lastSeenAt = now;
        blankSince = 0;
        if (code && code !== lastScan.code) {
          lastScan = { code, time: now };
          addCode(code, 'Cámara');
        }
      } else {
        if (!blankSince) blankSince = now;
        if (now - blankSince > 650) lastScan.code = '';
      }
    } catch { /* Espera el siguiente fotograma si la cámara aún está ajustando foco. */ }
    if (detecting) scanFrame = requestAnimationFrame(detectLoop);
  }

  function stopCamera() {
    detecting = false;
    if (zxingControls) zxingControls.stop();
    zxingControls = null;
    if (scanFrame !== null) cancelAnimationFrame(scanFrame);
    scanFrame = null;
    if (stream) stream.getTracks().forEach(track => track.stop());
    stream = null;
    video.srcObject = null;
    cameraBox.classList.remove('active');
    cameraToggle.textContent = 'Abrir cámara';
    cameraToggle.classList.remove('stop');
  }

  document.querySelector('#manual-form').addEventListener('submit', event => {
    event.preventDefault();
    const input = document.querySelector('#manual-code');
    if (addCode(input.value, 'Manual')) {
      input.value = '';
      input.focus();
    }
  });

  cameraToggle.addEventListener('click', () => stream ? stopCamera() : startCamera());
  filter.addEventListener('input', render);
  inventoryList.addEventListener('click', event => {
    const button = event.target.closest('button[data-action]');
    if (!button) return;
    const item = inventory.find(entry => entry.code === button.dataset.code);
    if (!item) return;
    if (button.dataset.action === 'plus') item.quantity += 1;
    if (button.dataset.action === 'minus') item.quantity -= 1;
    if (button.dataset.action === 'remove' || item.quantity <= 0) inventory = inventory.filter(entry => entry.code !== item.code);
    saveInventory();
    render();
  });

  document.querySelector('#clear-button').addEventListener('click', () => {
    if (!inventory.length || !window.confirm('¿Vaciar todo el conteo guardado en este navegador?')) return;
    inventory = [];
    saveInventory();
    render();
    setStatus('Conteo vacío. Puedes iniciar una nueva revisión.');
  });

  document.querySelector('#export-button').addEventListener('click', () => {
    if (!inventory.length) return;
    const csvCell = value => '"' + String(value).replace(/"/g, '""') + '"';
    const rows = [['codigo_barras', 'cantidad'], ...inventory.map(item => [item.code, item.quantity])];
    const csv = '\uFEFF' + rows.map(row => row.map(csvCell).join(',')).join('\r\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'akore-inventario-' + new Date().toISOString().slice(0, 10) + '.csv';
    link.click();
    URL.revokeObjectURL(url);
    setStatus('CSV descargado · ' + inventory.length + ' códigos y ' + inventory.reduce((sum, item) => sum + item.quantity, 0) + ' unidades', 'good');
  });

  cameraSupport.textContent = 'La cámara trasera se activa al tocar el botón';
  render();
  window.addEventListener('pagehide', stopCamera);
})();
