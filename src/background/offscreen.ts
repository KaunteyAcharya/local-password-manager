const sec = Math.min(120, Math.max(5, Number(new URLSearchParams(location.search).get('s')) || 20));
document.addEventListener('copy', e => { e.preventDefault(); e.clipboardData?.setData('text/plain', ''); });
setTimeout(() => {
  // An event-driven copy with an empty payload clears the clipboard without needing document focus.
  document.execCommand('copy');
  window.close();
}, sec * 1000);
