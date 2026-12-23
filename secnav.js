(() => {
  const header = document.querySelector('.mkm-topbar');
  const track = header.querySelector('.mkm-secnav-track');
  const slider = track.querySelector('.mkm-secnav-slider');
  const tablist = track.querySelector('[role="tablist"]');
  const tabs = Array.from(tablist.querySelectorAll('[role="tab"]'));
  const panels = tabs.map(tab => document.getElementById(tab.getAttribute('aria-controls')));
  const links = Array.from(track.querySelectorAll('a[href^="#"]'));
  const sections = links.map(link => document.getElementById(link.hash.slice(1)));
  let selected = tabs.findIndex(tab => tab.getAttribute('aria-selected') === 'true');
  let active;
  let offset;
  let frame;

  function moveSlider() {
    slider.style.width = `${active.offsetWidth}px`;
    slider.style.transform = `translateX(${active.offsetLeft - slider.offsetLeft}px)`;
    track.classList.add('has-slider');
  }

  function highlight(control) {
    if (active === control) return;
    if (active) {
      active.classList.remove('is-active');
      active.removeAttribute('aria-current');
    }
    active = control;
    active.classList.add('is-active');
    active.setAttribute('aria-current', 'location');
    moveSlider();
  }

  function update() {
    frame = undefined;
    const scroller = document.scrollingElement;
    const atBottom = scroller.scrollTop > 0 &&
      scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop <= 2;
    const requested = sections.find(section => location.hash === `#${section.id}`);
    const section = atBottom
      ? (requested && requested.getBoundingClientRect().top > offset ? requested : sections.at(-1))
      : sections.findLast(section => section.getBoundingClientRect().top <= offset + 2);
    highlight(section ? links[sections.indexOf(section)] : tabs[selected]);
  }

  function scheduleUpdate() {
    frame ??= requestAnimationFrame(update);
  }

  function select(index) {
    selected = index;
    tabs.forEach((tab, position) => {
      const current = position === index;
      tab.setAttribute('aria-selected', String(current));
      tab.tabIndex = current ? 0 : -1;
      panels[position].hidden = !current;
    });
    if (sections.some(section => location.hash === `#${section.id}`)) {
      history.replaceState(null, '', location.pathname + location.search);
    }
    highlight(tabs[index]);
    panels[index].scrollIntoView();
  }

  tabs.forEach((tab, index) => tab.addEventListener('click', () => select(index)));
  tablist.addEventListener('keydown', event => {
    const next = {
      ArrowRight: (selected + 1) % tabs.length,
      ArrowLeft: (selected + tabs.length - 1) % tabs.length,
      Home: 0,
      End: tabs.length - 1
    }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    select(next);
    tabs[next].focus({ preventScroll: true });
  });
  const resize = new ResizeObserver(() => {
    offset = Math.max(112, Math.ceil(header.getBoundingClientRect().height) + 4);
    document.documentElement.style.setProperty('--mkm-secnav-extra-offset', `${offset - 112}px`);
    moveSlider();
    scheduleUpdate();
  });
  highlight(tabs[selected]);
  [header, ...tabs, ...links].forEach(element => resize.observe(element));
  window.addEventListener('scroll', scheduleUpdate, { passive: true });
  window.addEventListener('hashchange', scheduleUpdate);
})();

// Keep section links shareable while leaving in-page navigation out of history.
document.addEventListener('click', event => {
  const link = event.target.closest('.mkm-secnav a[href^="#"], .hero a[href^="#"], a[href="#prototype"]');
  if (!link || event.defaultPrevented || event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  const section = document.getElementById(link.hash.slice(1));
  if (!section) return;
  event.preventDefault();
  if (location.hash) history.replaceState(history.state, '', location.pathname + location.search);
  section.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' });
});
