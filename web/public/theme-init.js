// Applies the saved theme before first paint (a file, not inline, so strict-CSP hosts allow it).
try {
  var t = localStorage.getItem('ct-theme');
  if (t) document.documentElement.dataset.theme = t;
} catch (e) {}
