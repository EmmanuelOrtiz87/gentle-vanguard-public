// Catalog navigation changes page height without requiring a scroll event.
(() => {
  const root = document.documentElement;
  const top = document.querySelector('#academy-top');
  function progress() {
    const distance = root.scrollHeight - innerHeight;
    top.style.setProperty('--page-progress', distance > 0 ? scrollY / distance : 0);
  }
  addEventListener('scroll', progress, {passive:true});
  addEventListener('resize', progress);
  new ResizeObserver(progress).observe(document.body);
  progress();
})();
