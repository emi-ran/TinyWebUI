// Save links and detached blob anchors through the origin-scoped Android picker.
(() => {
  const bridge = window.peykSave;
  if (!bridge || location.origin !== 'https://peyk.emirhanc.com' || window.__saveInstalled) return;
  window.__saveInstalled = true;
  let busy = false;
  const send = data => new Promise((resolve, reject) => {
    bridge.onmessage = e => e.data === 'ok' ? resolve() : reject(e.data);
    bridge.postMessage(data);
  });
  function handles(a) {
    if (!a?.hasAttribute('download') || !a.href) return false;
    const u = new URL(a.href);
    return u.origin === location.origin || u.protocol === 'blob:' || u.protocol === 'data:';
  }
  async function save(a) {
    if (busy) return;
    busy = true;
    try {
      const res = await fetch(a.href, {redirect:'error'});
      if (!res.ok) throw Error();
      await send('save:' + (a.download || 'Peyk'));
      const reader = res.body.getReader();
      for (;;) {
        const {value, done} = await reader.read();
        if (done) break;
        for (let i=0; i<value.length; i+=65536) await send(value.slice(i,i+65536).buffer);
      }
      await send('end');
    } catch (err) {
      if (err !== 'cancel') bridge.postMessage('abort');
    } finally { busy = false; }
  }
  const click = HTMLAnchorElement.prototype.click;
  HTMLAnchorElement.prototype.click = function() {
    if (handles(this)) return save(this);
    return click.call(this);
  };
  document.addEventListener('click', e => {
    const a = e.target.closest?.('a[download]');
    if (!handles(a) || e.defaultPrevented) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    save(a);
  }, true);
})();
(() => {
  if (location.origin !== 'https://peyk.emirhanc.com' || window.__peykAttach) return;
  let pending;
  const target = () => document.activeElement?.matches('.composer-input')
    ? document.activeElement.closest('form.composer')?.querySelector('input[type=file][accept="image/*"][multiple]:not([capture])')
    : null;
  window.__peykAttach = id => {
    const field = target();
    pending = field && { field, id, url: location.href };
    return !!pending;
  };
  window.addEventListener('message', event => {
    if (!pending || typeof event.data !== 'string' || !event.data.startsWith(pending.id + ':')) return;
    const { field, id, url } = pending;
    pending = null;
    if (field !== target() || url !== location.href || !field.isConnected) return;
    const [type, base64] = event.data.slice(id.length + 1).split(',');
    const bytes = Uint8Array.from(atob(base64), c => c.charCodeAt(0));
    const file = new File([bytes], 'keyboard-' + Date.now() + '.' + type.slice(6), { type });
    const transfer = new DataTransfer();
    transfer.items.add(file);
    field.files = transfer.files;
    field.dispatchEvent(new Event('change', { bubbles: true }));
  });
})();
