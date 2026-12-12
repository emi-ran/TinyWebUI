// Installed only in Peyk's main document. No native methods are exposed to JS.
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
