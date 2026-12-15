// Admin view of stored sessions. The token stays in sessionStorage for this tab only.
(() => {
  const KEY = 'heartglass-admin-token';
  const $ = (s) => document.querySelector(s);
  const status = (t) => { $('#status').textContent = t; };
  const token = () => sessionStorage.getItem(KEY);
  const auth = () => ({ authorization: `Bearer ${token()}` });

  const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  function deviceText(d) {
    if (!d) return '—';
    const ch = d.clientHints ?? {};
    const model = ch.model ? `${ch.model} · ` : '';
    const os = ch.platform ? `${ch.platform} ${ch.platformVersion ?? ''}`.trim() : (d.platform ?? '');
    return `${model}${os}<br><span class="small">${esc(d.camera?.label ?? 'no camera label')} · ${d.screen?.width}×${d.screen?.height}@${d.screen?.pixelRatio}x</span>`;
  }

  async function download(id, file) {
    const res = await fetch(`./api/sessions/${id}/${file}`, { headers: auth() });
    if (!res.ok) return status(`Download failed (${res.status})`);
    const url = URL.createObjectURL(await res.blob());
    const a = Object.assign(document.createElement('a'), { href: url, download: `heartglass-${id}-${file}` });
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  async function remove(id) {
    if (!confirm(`Delete session ${id} permanently?`)) return;
    const res = await fetch(`./api/sessions/${id}`, { method: 'DELETE', headers: auth() });
    status(res.ok ? `Deleted ${id}` : `Delete failed (${res.status})`);
    load();
  }

  async function load() {
    status('Loading…');
    const res = await fetch('./api/sessions', { headers: auth() });
    if (res.status === 401) { sessionStorage.removeItem(KEY); $('#table').hidden = true; return status('Wrong token.'); }
    if (!res.ok) return status((await res.json().catch(() => ({}))).error ?? `Error ${res.status}`);
    const { sessions } = await res.json();
    const tbody = $('#table tbody');
    tbody.innerHTML = sessions.map((s) => {
      const geo = s.network?.geo ?? {};
      const place = [geo.city, geo.countryCode ?? geo.country].filter(Boolean).join(', ');
      const ses = s.session ?? {};
      const files = ['meta.json', 'summary.csv', ...(s.sizes?.diagnosticsBytes ? ['diagnostics.csv'] : [])];
      return `<tr>
        <td>${esc(new Date(s.receivedAt).toLocaleString())}<br><span class="small">expires ${esc(s.expiresAt.slice(0, 10))}</span></td>
        <td class="mono">${esc(s.id)}<br><span class="small">${esc(ses.mode)} · ${esc(ses.source)}${s.partial ? ' · partial' : ''}</span></td>
        <td class="mono">${esc(s.network?.ip ?? '—')}<br><span class="small">${esc(place || '—')}</span></td>
        <td>${deviceText(s.device)}</td>
        <td>${ses.medianBpm ? `<b>${esc(ses.medianBpm)}</b> bpm median` : 'no reading'}<br><span class="small">${esc(ses.durationS)} s · ${esc(ses.endReason)}</span></td>
        <td>${files.map((f) => `<button type="button" class="link" data-dl="${esc(s.id)}|${f}">${f}</button>`).join(' ')}</td>
        <td><button type="button" class="link danger" data-del="${esc(s.id)}">Delete</button></td>
      </tr>`;
    }).join('');
    $('#table').hidden = false;
    status(`${sessions.length} session${sessions.length === 1 ? '' : 's'}`);
  }

  $('#login').addEventListener('submit', (e) => {
    e.preventDefault();
    sessionStorage.setItem(KEY, $('#token').value);
    $('#token').value = '';
    load();
  });
  $('#table').addEventListener('click', (e) => {
    const dl = e.target.dataset.dl;
    if (dl) download(...dl.split('|'));
    if (e.target.dataset.del) remove(e.target.dataset.del);
  });
  if (token()) load();
})();
