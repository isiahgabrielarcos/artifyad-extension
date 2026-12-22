/* Light / dark theme. Loaded in <head> so the saved theme is applied before
 * the page paints, then adds the toggle button to the header. The choice is
 * kept in localStorage, shared by every ArtifyAD page. Dark is the default. */
(function(){
  const KEY = 'artifyad_theme';
  // The light / dark button is hidden. While it is, every page is dark whatever
  // an earlier visit saved, so nobody can be left in light mode with no way
  // back. Set to true to bring the button and the saved choice back.
  const SHOW_TOGGLE = false;
  let theme = 'dark';
  if(SHOW_TOGGLE){ try { theme = localStorage.getItem(KEY) || 'dark'; } catch(e){} }
  document.documentElement.dataset.theme = theme;

  function set(t){
    document.documentElement.dataset.theme = t;
    try { localStorage.setItem(KEY, t); } catch(e){}
    const b = document.querySelector('.theme-btn');
    if(b){
      const label = t === 'light' ? 'Switch to dark mode' : 'Switch to light mode';
      b.setAttribute('aria-label', label);
      b.title = label;
    }
  }

  document.addEventListener('DOMContentLoaded', () => {
    if(!SHOW_TOGGLE) return;
    const nav = document.querySelector('.site-nav');
    if(!nav) return;
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'theme-btn';
    b.innerHTML =
        '<svg class="ic-moon" viewBox="0 0 24 24" aria-hidden="true"><path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z"/></svg>'
      + '<svg class="ic-sun" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="4"/>'
      + '<path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>';
    b.addEventListener('click', () =>
      set(document.documentElement.dataset.theme === 'light' ? 'dark' : 'light'));
    nav.appendChild(b);
    set(document.documentElement.dataset.theme);
  });
})();
