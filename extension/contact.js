// The Contact page's report form. "Report it here" in the overlay, the popup and
// the Home page opens this page. Reports go to the detection service's /feedback
// endpoint, which appends them to pilot-system/runs/feedback.jsonl.
const BACKEND = ARTIFYAD_SERVER;

const form = document.getElementById('fb-form');
const status = document.getElementById('fb-status');

form.addEventListener('submit', async (e) => {
  e.preventDefault();
  const type = document.getElementById('fb-type').value;
  const email = document.getElementById('fb-email').value.trim();
  const message = document.getElementById('fb-msg').value.trim();
  if(!message){
    status.textContent = 'Please describe what happened before sending.';
    status.className = 'fb-status err';
    return;
  }
  status.textContent = 'Sending…';
  status.className = 'fb-status';
  try {
    const r = await fetch(`${BACKEND}/feedback`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type, email: email || null, message, from: 'contact page' })
    });
    if(!r.ok) throw new Error(`HTTP ${r.status}`);
    status.textContent = 'Thank you. Your report was sent to the researchers.';
    status.className = 'fb-status ok';
    form.reset();
  } catch(err){
    status.textContent = 'Could not send the report. The detection service is not answering. Wait a minute, then try again.';
    status.className = 'fb-status err';
  }
});
