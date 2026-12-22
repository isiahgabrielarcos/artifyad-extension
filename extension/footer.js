/* The site footer, shared by every ArtifyAD page. It is added here rather than
 * written into each page, so a change to it is made once. */
(function(){
  const LOGO = '<svg class="ft-logo" viewBox="0 0 46 32" fill="currentColor" aria-hidden="true"><path d="M0.4,27 C0.2,12.5 8.6,0 20.6,0 C31,0 38.8,9 43.2,23.6 L41.6,24 C36.6,11.2 29.6,4.1 20.6,4.1 C12.2,4.1 7,12 6.8,21.6 Z"/><path d="M21.6,8 C23.2,10 24.6,12.8 26.6,17 C28.6,20.4 31,23.2 32.2,25.8 C32,27.8 30.6,29.8 29.3,31 C28.4,29.5 27.4,26.8 26.2,23.6 C25.1,20.4 24,17.6 22.3,14.6 C19.8,17.6 15.8,22 11.6,26.2 C8.8,28.9 6.2,31.2 3.2,31.6 C1.2,31.7 0.2,30 0.2,27 L0.4,21.6 C3,20.2 6.6,19.6 9,18.8 C13.4,16.4 17.8,12.4 21.6,8 Z"/><circle cx="44.9" cy="26.7" r="1.1"/></svg>';
  const PAGES = [['dashboard.html', 'Home'], ['batch.html', 'Batch'],
                 ['extra.html', 'Extra'], ['contact.html', 'Contact']];
  const PEOPLE = ['Isiah Gabriel A. Arcos', 'Alron David V. Mendoza', 'Drixelle L. Morales',
                  'Denelle Rose D. Nava', 'Natasha Julia S. Yabut'];

  document.addEventListener('DOMContentLoaded', () => {
    if(document.querySelector('.site-footer')) return;
    const here = (location.pathname.split('/').pop() || '').toLowerCase();
    const f = document.createElement('footer');
    f.className = 'site-footer';
    f.innerHTML =
        '<div class="ft-inner">'
      +   '<div class="ft-brand">'
      +     '<div class="ft-name">' + LOGO + '<span>ArtifyAD</span></div>'
      +     '<p>A lightweight dual-branch forensic system for detecting AI-generated '
      +     'digital drawings.</p>'
      +     '<p class="ft-note">It gives a probability, not proof.</p>'
      +     '<div class="ft-status" id="ft-status"><span class="ft-dot"></span><span>Checking the detector&hellip;</span></div>'
      +   '</div>'
      +   '<nav class="ft-col" aria-label="Footer">'
      +     '<div class="ft-h">Pages</div>'
      +     PAGES.map(([href, label]) => '<a href="' + href + '"'
              + (href === here ? ' aria-current="page"' : '') + '>' + label + '</a>').join('')
      +   '</nav>'
      +   '<div class="ft-col">'
      +     '<div class="ft-h">The Researchers</div>'
      +     '<span class="ft-chip">BSCS 4-3 &middot; Group 9</span>'
      +     PEOPLE.map(n => '<span>' + n + '</span>').join('')
      +   '</div>'
      + '</div>'
      + '<div class="ft-bottom">'
      +   '<div class="ft-legal">'
      +     '<span>&copy; 2026 ArtifyAD &middot; BSCS Thesis &middot; S.Y. 2026&ndash;2027</span>'
      +     '<span>College of Computer and Information Sciences, Polytechnic University of the Philippines, Sta. Mesa, Manila</span>'
      +   '</div>'
      +   '<button type="button" class="ft-top" id="ft-top">Back to top <span aria-hidden="true">&uarr;</span></button>'
      + '</div>';
    document.body.append(f);

    // Match the width of the page's own content (the main column without its
    // side padding), so the footer's edges line up with the cards above it.
    const fit = () => {
      const m = document.querySelector('main');
      if(!m) return;
      const cs = getComputedStyle(m);
      const w = m.getBoundingClientRect().width - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
      if(w > 0) f.style.setProperty('--ft-w', w + 'px');
    };
    fit();
    window.addEventListener('resize', fit);

    f.querySelector('#ft-top').addEventListener('click', () => {
      const reduce = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
      window.scrollTo({ top: 0, behavior: reduce ? 'auto' : 'smooth' });
    });

    // Whether the local detection service is answering, checked once on load.
    const st = f.querySelector('#ft-status');
    fetch(ARTIFYAD_SERVER + '/health', { signal: AbortSignal.timeout(90000) })
      .then(r => { if(!r.ok) throw 0; return r.json(); })
      .then(() => { st.classList.add('on'); st.lastChild.textContent = 'Detector online'; })
      .catch(() => { st.classList.add('off'); st.lastChild.textContent = 'Detector offline'; });
  });
})();
