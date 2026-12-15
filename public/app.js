(() => {
  let state = null;
  let activeStatus = 'all';
  let openDetails = new Set();
  let loadingDetails = new Set();
  let activePitchJobId = null;

  const $ = (sel, ctx = document) => ctx.querySelector(sel);
  const $$ = (sel, ctx = document) => [...ctx.querySelectorAll(sel)];

  const icon = (name) => `<svg class="icon" aria-hidden="true"><use href="#i-${name}"/></svg>`;

  const themeButton = $('#btn-theme');
  function syncThemeButton() {
    const dark = document.documentElement.dataset.theme === 'dark';
    themeButton.setAttribute('aria-pressed', String(dark));
    themeButton.title = dark ? 'Usar tema claro' : 'Usar tema escuro';
  }
  syncThemeButton();
  themeButton.addEventListener('click', () => {
    const root = document.documentElement;
    const theme = root.dataset.theme === 'dark' ? 'light' : 'dark';
    root.dataset.theme = theme;
    root.style.colorScheme = theme;
    syncThemeButton();
    try {
      localStorage.setItem('radar-vagas-theme', theme);
    } catch {
      toast('Tema alterado apenas nesta página. O navegador bloqueou o armazenamento local.');
    }
  });

  const MODE_LABEL = {
    remote: 'Remoto',
    hybrid: 'Híbrido',
    onsite: 'Presencial',
    unknown: 'Modalidade n/d',
  };

  const STATUS_OPTIONS = [
    ['new', 'Nova'],
    ['saved', 'Salva'],
    ['applied', 'Candidatada'],
    ['interview', 'Entrevista'],
    ['rejected', 'Recusada'],
    ['ignored', 'Ignorada'],
  ];

  const SOURCE_HINTS = {
    greenhouse: [
      'Slug da empresa ou URL do board Greenhouse',
      'Ex.: ebanx, gympass, brex, quintoandar (ou cole https://job-boards.greenhouse.io/empresa)',
    ],
    lever: [
      'Slug da empresa ou URL do board Lever',
      'Ex.: jobgether (ou cole https://jobs.lever.co/empresa)',
    ],
    ashby: [
      'Slug da empresa ou URL do board Ashby',
      'Ex.: savvy, supabase (ou cole https://jobs.ashbyhq.com/empresa)',
    ],
    linkedin: [
      'Termo de busca extra no LinkedIn',
      'Ex.: "PHP Laravel" ou "Node.js NestJS" (usa a mesma localidade e modalidade configuradas)',
    ],
    'custom-url': [
      'URL completa da página de carreiras ou feed RSS',
      'Ex.: https://empresa.com/carreiras ou https://portal.com/vagas.rss',
    ],
  };

  let toastTimer = null;
  function toast(msg) {
    const el = $('#toast');
    // Native dialogs sit above the document, including its fixed notifications.
    const host = $('dialog[open]') || document.body;
    if (el.parentElement !== host) host.append(el);
    el.textContent = msg;
    el.classList.add('is-on');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('is-on'), String(msg).length > 75 ? 5500 : 3200);
  }

  function esc(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  async function api(path, options = {}) {
    const res = await fetch(path, {
      headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
      ...options,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `Erro HTTP ${res.status}`);
    return data;
  }

  function formatDate(iso) {
    if (!iso) return '';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso.slice(0, 10);
    return d.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit', year: '2-digit' });
  }

  function formatDateTime(iso) {
    if (!iso) return 'Ainda não executada';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    return d.toLocaleString('pt-BR', {
      day: '2-digit',
      month: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    });
  }

  function buildPitchText(job, profileOverride) {
    const p = profileOverride || state.profile || {};
    const tpl = p.pitchTemplate || '';
    const vars = {
      vaga: (job.title || '').trim(),
      empresa: (job.company || '').trim(),
      nome: (p.name || '').trim(),
      cargo: (p.role || 'Desenvolvedor(a)').trim(),
      email: (p.email || '').trim(),
      telefone: (p.phone || '').trim(),
      portfolio: (p.portfolioUrl || '').trim(),
      linkedin: (p.linkedinUrl || '').trim(),
    };

    const lines = tpl.split('\n');
    const out = [];
    for (const rawLine of lines) {
      // If a line references only optional profile fields that are currently empty, omit the line cleanly
      const optionalMatches = rawLine.match(/\{\{(portfolio|linkedin|telefone|email)\}\}/g);
      if (optionalMatches && optionalMatches.every((tok) => !vars[tok.slice(2, -2)])) {
        continue;
      }
      const rendered = rawLine.replace(/\{\{(vaga|empresa|nome|cargo|email|telefone|portfolio|linkedin)\}\}/g, (_, k) => {
        if (k === 'nome' && !vars.nome) return '[Seu Nome]';
        return vars[k] ?? '';
      });
      out.push(rendered);
    }

    return out.join('\n').replace(/\n{3,}/g, '\n\n').trim();
  }

  function buildMailtoHref(email, subject, body) {
    const params = new URLSearchParams();
    if (subject) params.set('subject', subject);
    if (body) params.set('body', body);
    return `mailto:${encodeURIComponent(email)}?${params.toString().replace(/\+/g, '%20')}`;
  }

  function renderStats() {
    const jobs = state.jobs || [];
    const byStatus = { new: 0, saved: 0, applied: 0, interview: 0, rejected: 0, ignored: 0 };
    for (const j of jobs) {
      if (j.status in byStatus) byStatus[j.status] += 1;
    }
    $('#stat-total').textContent = String(jobs.length);
    $('#stat-new').textContent = String(byStatus.new);
    $('#stat-saved').textContent = String(byStatus.saved);
    $('#stat-applied').textContent = String(byStatus.applied);
    $('#stat-interview').textContent = String(byStatus.interview);
    $('#stat-lastrun').textContent = state.lastRun ? formatDateTime(state.lastRun.ranAt) : 'Ainda não executada';

    $('#pill-count-all').textContent = String(jobs.length);
    $('#pill-count-new').textContent = String(byStatus.new);
    $('#pill-count-saved').textContent = String(byStatus.saved);
    $('#pill-count-applied').textContent = String(byStatus.applied);
    $('#pill-count-interview').textContent = String(byStatus.interview);
    $('#pill-count-rejected').textContent = String(byStatus.rejected);
    $('#pill-count-ignored').textContent = String(byStatus.ignored);

    $('#badge-jobs').textContent = String(jobs.length);
    $('#badge-sources').textContent = String((state.sources || []).filter((s) => s.enabled).length);

    if (state.helpers) {
      $('#link-li-direct').href = state.helpers.linkedInSearchUrl;
      $('#link-li-easy').href = state.helpers.linkedInEasyApplyUrl;
    }
  }

  function renderBanner(report) {
    const el = $('#crawl-banner');
    if (!report) {
      el.classList.add('is-hidden');
      return;
    }
    el.classList.remove('is-hidden');
    const errors = report.sources.filter((s) => !s.ok).length;
    const expanded = $('details', el)?.open;
    el.innerHTML = `
      <details ${expanded ? 'open' : ''}>
        <summary>
          ${icon('check')}
          <span>
            <strong>Última busca · ${esc(formatDateTime(report.ranAt))}</strong>
            <span class="banner__summary">${report.totalFound} vagas lidas · ${report.totalKept} compatíveis · ${report.newAdded} novas · ${report.updated} atualizadas</span>
            ${errors ? `<strong class="banner__error">Falhas em ${errors} de ${report.sources.length} fontes</strong>` : ''}
          </span>
          <span class="banner__toggle">Fontes ${icon('down')}</span>
        </summary>
        <div class="banner__sources">
          ${report.sources
            .map(
              (s) => `
              <span class="src-pill ${s.ok ? 'src-pill--ok' : 'src-pill--err'}" title="${esc(s.error || `${s.durationMs} ms`)}">
                ${esc(s.sourceLabel)}: ${s.ok ? `${s.kept}/${s.found}` : `erro (${esc(s.error || 'falha')})`}
              </span>`
            )
            .join('')}
        </div>
      </details>
      <button type="button" class="icon-btn" id="btn-hide-banner" aria-label="Fechar aviso">✕</button>
    `;
    $('#btn-hide-banner')?.addEventListener('click', () => el.classList.add('is-hidden'));
  }

  function renderSourceFilterOptions() {
    const sel = $('#filter-source');
    const current = sel.value;
    const labels = [...new Set((state.jobs || []).map((j) => j.sourceLabel))].sort();
    sel.innerHTML = `<option value="">Todas as fontes</option>${labels
      .map((l) => `<option value="${esc(l)}">${esc(l)}</option>`)
      .join('')}`;
    if (labels.includes(current)) sel.value = current;
  }

  function getFilteredJobs() {
    const q = ($('#filter-q').value || '').trim().toLowerCase();
    const src = $('#filter-source').value;
    const mode = $('#filter-mode').value;
    const sort = $('#filter-sort').value;

    let list = (state.jobs || []).filter((j) => {
      if (activeStatus !== 'all' && j.status !== activeStatus) return false;
      if (src && j.sourceLabel !== src) return false;
      if (mode && j.workMode !== mode) return false;
      if (q) {
        const hay = `${j.title} ${j.company} ${j.location} ${j.description} ${j.notes} ${j.matchedKeywords.join(' ')}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    list = [...list];
    if (sort === 'recent') {
      list.sort((a, b) => (b.publishedAt || b.foundAt).localeCompare(a.publishedAt || a.foundAt));
    } else if (sort === 'company') {
      list.sort((a, b) => a.company.localeCompare(b.company, 'pt-BR'));
    } else {
      list.sort((a, b) => b.score - a.score || b.foundAt.localeCompare(a.foundAt));
    }
    return list;
  }

  function renderJobs() {
    const container = $('#jobs-list');
    if (!state) return;
    const focused = document.activeElement;
    const focusedId = focused.closest('.job-card')?.dataset.id;
    const jobs = getFilteredJobs();
    const total = state.jobs.length;
    const options = $$('#filter-options select').filter((select) => select.selectedIndex > 0);
    $('#btn-filters span').textContent = options.length ? `Filtros (${options.length})` : 'Filtros';
    $('#jobs-count').textContent = jobs.length === total
      ? `${total} ${total === 1 ? 'vaga exibida' : 'vagas exibidas'}`
      : `Mostrando ${jobs.length} de ${total}`;

    if (jobs.length === 0) {
      const hasAny = (state.jobs || []).length > 0;
      container.innerHTML = `
        <div class="empty">
          ${icon(hasAny ? 'search' : 'radar')}
          <h3>${hasAny ? 'Nenhuma vaga com esses filtros' : 'Nenhuma vaga coletada ainda'}</h3>
          <p>${
            hasAny
              ? 'Tente outro termo ou limpe os filtros para ver todas as vagas.'
              : 'Busque nas fontes ativas com as palavras-chave atuais ou ajuste seus filtros antes de começar.'
          }</p>
          ${hasAny
            ? '<button type="button" class="btn" id="btn-reset-filters">Limpar filtros</button>'
            : `<button type="button" class="btn btn--pri" id="btn-empty-crawl" ${$('#btn-crawl-top').disabled ? 'disabled' : ''}>${icon('refresh')} Buscar vagas agora</button>`}
        </div>
      `;
      $('#btn-empty-crawl')?.addEventListener('click', runCrawlFromUi);
      if (focusedId) $('#btn-reset-filters, #btn-empty-crawl')?.focus({ preventScroll: true });
      $('#btn-reset-filters')?.addEventListener('click', () => {
        $('#filter-q').value = $('#filter-source').value = $('#filter-mode').value = '';
        setStatus('all');
        $('#filter-q').focus();
      });
      return;
    }

    container.innerHTML = jobs
      .map((j) => {
        const isOpen = openDetails.has(j.id);
        const isLoadingDetails = loadingDetails.has(j.id);
        const scoreCls = j.score >= 70 ? 'badge--score-hi' : j.score >= 40 ? 'badge--score-mid' : '';
        const modeCls = j.workMode !== 'unknown' ? `badge--${j.workMode}` : '';
        const emailLabel = j.contactEmail ? 'Enviar e-mail' : 'E-mail / Pitch';

        return `
          <article class="job-card job-card--${esc(j.status)}" data-id="${esc(j.id)}">
            <div class="job-head">
              <h3 class="job-title">
                <a href="${esc(j.url)}" target="_blank" rel="noopener noreferrer">${esc(j.title)}</a>
              </h3>
              <span class="badge badge--score ${scoreCls}">${icon('target')} ${j.score}% de aderência</span>
            </div>
            <div class="job-company">
              ${j.company ? `<strong>${icon('briefcase')} ${esc(j.company)}</strong>` : ''}
              ${j.location ? `<span>${icon('pin')} ${esc(j.location)}</span>` : ''}
              ${j.publishedAt ? `<span>${icon('calendar')} ${esc(formatDate(j.publishedAt))}</span>` : ''}
              ${j.salary ? `<strong>${esc(j.salary)}</strong>` : ''}
            </div>
            <div class="job-meta">
              <span class="badge ${modeCls}">${esc(MODE_LABEL[j.workMode] || 'n/d')}</span>
              <span class="badge">${esc(j.sourceLabel)}</span>
              ${j.contactEmail ? `<span class="badge badge--email">${icon('mail')} ${esc(j.contactEmail)}</span>` : ''}
              ${(j.matchedKeywords || [])
                .slice(0, 5)
                .map((kw) => `<span class="badge badge--kw">${esc(kw)}</span>`)
                .join('')}
            </div>

            <div class="job-actions job-actions--main">
              <a class="btn btn--pri btn--sm" href="${esc(j.applyUrl || j.url)}" target="_blank" rel="noopener noreferrer" data-act="open-apply">
                Candidatar-se ↗
              </a>
              <button type="button" class="btn btn--sm" data-act="open-pitch">
                ${icon('mail')} ${emailLabel}
              </button>
              <button type="button" class="btn btn--sm" data-act="toggle-details" aria-expanded="${isOpen}">
                ${isOpen ? 'Ocultar' : 'Detalhes'} ${icon('down')}
              </button>
              <select class="job-status-select" data-act="status" aria-label="Status da vaga">
                ${STATUS_OPTIONS.map(
                  ([val, label]) =>
                    `<option value="${val}" ${j.status === val ? 'selected' : ''}>${label}</option>`
                ).join('')}
              </select>
            </div>

            ${
              isOpen
                ? `
              <div class="job-details">
                <div class="job-desc">${
                  isLoadingDetails
                    ? 'Carregando detalhes da vaga...'
                    : j.description
                      ? esc(j.description)
                      : 'Descrição ainda não carregada. Clique em "↻ Ler página" abaixo ou abra o link da vaga.'
                }</div>
                <div class="job-notes-row">
                  <input type="text" class="input" data-field="notes" aria-label="Anotações" value="${esc(j.notes)}" placeholder="Suas anotações (pretensão, etapa, contato...)">
                  <input type="email" class="input" data-field="email" aria-label="E-mail do recrutador" value="${esc(j.contactEmail)}" placeholder="E-mail do recrutador (opcional)">
                  <div class="job-actions">
                    <button type="button" class="btn btn--sm" data-act="save-notes">Salvar nota</button>
                    <button type="button" class="btn btn--sm" data-act="reload-details" ${isLoadingDetails ? 'disabled' : ''}>${isLoadingDetails ? 'Carregando...' : '↻ Ler página'}</button>
                    <button type="button" class="btn btn--sm btn--ghost-danger" data-act="delete-job">Excluir</button>
                  </div>
                </div>
              </div>
            `
                : ''
            }
          </article>
        `;
      })
      .join('');

    // Keep keyboard focus when a card is rebuilt after a status or details update.
    if (focusedId && focused.dataset.act) {
      const card = $(`.job-card[data-id="${CSS.escape(focusedId)}"]`, container);
      card?.querySelector(`[data-act="${focused.dataset.act}"]`)?.focus({ preventScroll: true });
    }
  }

  function syncMinScore() {
    const slider = $('#cfg-minscore');
    $('#cfg-minscore-val').textContent = `${slider.value}%`;
    slider.style.setProperty('--progress', `${100 * slider.value / slider.max}%`);
  }

  function renderSearchForm() {
    const s = state.search;
    $('#cfg-keywords').value = (s.keywords || []).join(', ');
    $('#cfg-exclude').value = (s.excludeKeywords || []).join(', ');
    $('#cfg-location').value = s.location || '';
    $('#cfg-time').value = s.linkedinTimeRange || '';
    $('#cfg-minscore').value = String(s.minScore ?? 15);
    syncMinScore();
    $$('input[name="workMode"]').forEach((cb) => {
      cb.checked = (s.workModes || []).includes(cb.value);
    });
  }

  function renderSources() {
    const list = $('#sources-list');
    list.innerHTML = (state.sources || [])
      .map(
        (s) => `
      <div class="source-row" data-src-id="${esc(s.id)}">
        <div class="source-row__info">
          <div class="source-row__title">
            <span>${esc(s.label)}</span>
            <span class="badge">${esc(s.type)}</span>
          </div>
          <div class="source-row__target">${esc(s.target)}</div>
          ${s.note ? `<div class="source-row__note">${esc(s.note)}</div>` : ''}
        </div>
        <div class="source-row__ctrl">
          <label class="check">
            <input type="checkbox" data-act="toggle-src" ${s.enabled ? 'checked' : ''}>
            <span>${s.enabled ? 'Ativa' : 'Pausada'}</span>
          </label>
          <button type="button" class="btn btn--sm btn--ghost-danger" data-act="del-src">Remover</button>
        </div>
      </div>`
      )
      .join('');
  }

  function renderProfileForm() {
    const p = state.profile || {};
    $('#prof-name').value = p.name || '';
    $('#prof-role').value = p.role || '';
    $('#prof-email').value = p.email || '';
    $('#prof-phone').value = p.phone || '';
    $('#prof-portfolio').value = p.portfolioUrl || '';
    $('#prof-linkedin').value = p.linkedinUrl || '';
    $('#prof-pitch').value = p.pitchTemplate || '';
  }

  function renderAll() {
    renderStats();
    renderSourceFilterOptions();
    renderJobs();
    renderSearchForm();
    renderSources();
    renderProfileForm();
    if (state.lastRun) renderBanner(state.lastRun);
  }

  async function loadState() {
    state = await api('/api/state');
    renderAll();
  }

  async function saveSearchConfig() {
    const workModes = $$('input[name="workMode"]:checked').map((cb) => cb.value);
    state = await api('/api/search', {
      method: 'PUT',
      body: JSON.stringify({
        keywords: $('#cfg-keywords').value,
        excludeKeywords: $('#cfg-exclude').value,
        location: $('#cfg-location').value,
        linkedinTimeRange: $('#cfg-time').value,
        workModes,
        minScore: Number($('#cfg-minscore').value),
      }),
    });
    renderAll();
  }

  async function runCrawlFromUi() {
    const btnTop = $('#btn-crawl-top');
    const btn2 = $('#btn-save-and-crawl');
    btnTop.disabled = true;
    btn2.disabled = true;
    if ($('#btn-empty-crawl')) $('#btn-empty-crawl').disabled = true;
    $('span', btnTop).textContent = 'Buscando vagas...';

    const banner = $('#crawl-banner');
    banner.classList.remove('is-hidden');
    banner.innerHTML = '<strong>Varrendo LinkedIn público, Greenhouse, Lever, Ashby e portais ativos...</strong> Aguarde alguns segundos.';

    try {
      const res = await api('/api/crawl', { method: 'POST' });
      state = res.state;
      renderAll();
      renderBanner(res.report);
      toast(`Busca concluída: ${res.report.newAdded} novas vagas adicionadas!`);
      switchTab('jobs');
    } catch (err) {
      toast(err.message);
      banner.innerHTML = `<strong>Erro na busca:</strong> ${esc(err.message)}`;
    } finally {
      btnTop.disabled = false;
      btn2.disabled = false;
      if ($('#btn-empty-crawl')) $('#btn-empty-crawl').disabled = false;
      $('span', btnTop).textContent = 'Buscar vagas agora';
    }
  }

  function switchTab(name) {
    $$('.tab').forEach((t) => {
      const on = t.dataset.tab === name;
      t.classList.toggle('is-active', on);
      t.setAttribute('aria-selected', String(on));
      t.tabIndex = on ? 0 : -1;
    });
    $$('.panel').forEach((p) => {
      p.classList.toggle('is-hidden', p.id !== `tab-${name}`);
    });
  }

  let pitchProfileSaveTimer = null;

  function readModalProfile() {
    return {
      ...(state.profile || {}),
      name: ($('#pitch-prof-name').value || '').trim(),
      role: ($('#pitch-prof-role').value || '').trim(),
      portfolioUrl: ($('#pitch-prof-portfolio').value || '').trim(),
      linkedinUrl: ($('#pitch-prof-linkedin').value || '').trim(),
      phone: ($('#pitch-prof-phone').value || '').trim(),
      email: ($('#pitch-prof-email').value || '').trim(),
    };
  }

  function refreshPitchPreviewFromProfile() {
    const job = (state.jobs || []).find((j) => j.id === activePitchJobId);
    if (!job) return;
    const p = readModalProfile();
    state.profile = p;
    $('#pitch-subject').value = `Candidatura — ${job.title}${p.name ? ` — ${p.name}` : ''}`;
    $('#pitch-body').value = buildPitchText(job, p);
    syncMailtoButton();
    renderProfileForm();

    clearTimeout(pitchProfileSaveTimer);
    pitchProfileSaveTimer = setTimeout(() => {
      api('/api/profile', { method: 'PUT', body: JSON.stringify(p) }).catch(() => {});
    }, 450);
  }

  function openPitchModal(job) {
    activePitchJobId = job.id;
    const p = state.profile || {};
    $('#pitch-modal-title').textContent = `${job.company} — ${job.title}`;
    $('#pitch-prof-name').value = p.name || '';
    $('#pitch-prof-role').value = p.role || '';
    $('#pitch-prof-portfolio').value = p.portfolioUrl || '';
    $('#pitch-prof-linkedin').value = p.linkedinUrl || '';
    $('#pitch-prof-phone').value = p.phone || '';
    $('#pitch-prof-email').value = p.email || '';
    $('#pitch-email').value = job.contactEmail || '';
    $('#pitch-subject').value = `Candidatura — ${job.title}${p.name ? ` — ${p.name}` : ''}`;
    $('#pitch-body').value = buildPitchText(job, p);
    syncMailtoButton();
    $('#modal-pitch').showModal();
  }

  function syncMailtoButton() {
    const email = ($('#pitch-email').value || '').trim();
    const subject = $('#pitch-subject').value || '';
    const body = $('#pitch-body').value || '';
    const btn = $('#btn-mailto-go');
    if (email) {
      btn.href = buildMailtoHref(email, subject, body);
      btn.classList.remove('is-hidden');
    } else {
      btn.href = '#';
      btn.classList.add('is-hidden');
    }
  }

  // Event bindings
  const tabs = $$('.tab');
  tabs.forEach((tab, index) => {
    tab.addEventListener('click', () => switchTab(tab.dataset.tab));
    tab.addEventListener('keydown', (event) => {
      const next = {
        ArrowRight: (index + 1) % tabs.length,
        ArrowLeft: (index + tabs.length - 1) % tabs.length,
        Home: 0,
        End: tabs.length - 1,
      }[event.key];
      if (next === undefined) return;
      event.preventDefault();
      switchTab(tabs[next].dataset.tab);
      tabs[next].focus();
    });
  });

  $('#btn-crawl-top').addEventListener('click', runCrawlFromUi);

  const filters = $$('.stats button[data-status], #status-pills button[data-status]');
  function setStatus(status) {
    activeStatus = status;
    filters.forEach((button) => {
      const selected = button.dataset.status === activeStatus;
      button.classList.toggle('is-active', selected);
      button.setAttribute('aria-pressed', String(selected));
    });
    switchTab('jobs');
    renderJobs();
  }
  filters.forEach((button) => button.addEventListener('click', () => setStatus(button.dataset.status)));
  setStatus(activeStatus);

  $('#btn-filters').addEventListener('click', (event) => {
    const button = event.currentTarget;
    button.setAttribute('aria-expanded', String(button.getAttribute('aria-expanded') !== 'true'));
  });

  ['#filter-q', '#filter-source', '#filter-mode', '#filter-sort'].forEach((sel) => {
    const control = $(sel);
    let lastInput;
    control.addEventListener('input', () => {
      lastInput = control.value;
      renderJobs();
    });
    control.addEventListener('change', () => {
      // A duplicate change on blur would replace the job button being clicked.
      if (lastInput !== control.value) renderJobs();
      lastInput = undefined;
    });
  });

  $('#btn-clear-new').addEventListener('click', async () => {
    if (!confirm('Remover todas as vagas com status "Nova" ou "Ignorada"? (Salvas, Candidatadas e Entrevistas serão mantidas.)')) {
      return;
    }
    state = await api('/api/jobs/clear-new', { method: 'POST' });
    openDetails.clear();
    renderAll();
    toast('Vagas não salvas removidas.');
  });

  // Delegated job card actions
  $('#jobs-list').addEventListener('click', async (e) => {
    const card = e.target.closest('.job-card');
    if (!card) return;
    const id = card.dataset.id;
    const job = state.jobs.find((j) => j.id === id);
    if (!job) return;

    const btn = e.target.closest('[data-act]');
    if (!btn) return;
    const act = btn.dataset.act;

    if (act === 'open-apply') {
      if (job.status === 'new') {
        toast('Vaga aberta em nova aba — quando enviar, mude o status para "Candidatada".');
      }
      return;
    }

    if (act === 'open-pitch') {
      openPitchModal(job);
      return;
    }

    async function loadJobDetails(jobId, onSuccessText) {
      if (loadingDetails.has(jobId)) return;
      loadingDetails.add(jobId);
      renderJobs();
      try {
        const res = await api(`/api/jobs/${encodeURIComponent(jobId)}/details`, { method: 'POST' });
        state = res.state;
        loadingDetails.delete(jobId);
        renderAll();
        toast(
          res.job.contactEmail
            ? `Detalhes carregados (e-mail encontrado: ${res.job.contactEmail})`
            : onSuccessText
        );
      } catch (err) {
        loadingDetails.delete(jobId);
        renderJobs();
        toast(err.message || 'Não foi possível ler a página da vaga.');
      }
    }

    if (act === 'toggle-details') {
      if (openDetails.has(id)) {
        openDetails.delete(id);
        renderJobs();
        return;
      }
      openDetails.add(id);
      if (!job.detailsLoaded) {
        await loadJobDetails(id, 'Detalhes da vaga carregados.');
      } else {
        renderJobs();
      }
      return;
    }

    if (act === 'reload-details') {
      await loadJobDetails(id, 'Página da vaga atualizada.');
      return;
    }

    if (act === 'save-notes') {
      const notes = card.querySelector('[data-field="notes"]')?.value || '';
      const contactEmail = card.querySelector('[data-field="email"]')?.value || '';
      const res = await api(`/api/jobs/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        body: JSON.stringify({ notes, contactEmail }),
      });
      state = res.state;
      renderAll();
      toast('Anotações salvas.');
      return;
    }

    if (act === 'delete-job') {
      state = await api(`/api/jobs/${encodeURIComponent(id)}`, { method: 'DELETE' });
      openDetails.delete(id);
      renderAll();
      toast('Vaga removida.');
    }
  });

  $('#jobs-list').addEventListener('change', async (e) => {
    const sel = e.target.closest('select[data-act="status"]');
    if (!sel) return;
    const id = sel.closest('.job-card')?.dataset.id;
    if (!id) return;
    const res = await api(`/api/jobs/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify({ status: sel.value }),
    });
    state = res.state;
    renderAll();
    toast('Status atualizado.');
  });

  // Search config form
  $('#cfg-minscore').addEventListener('input', syncMinScore);

  $('#form-search').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await saveSearchConfig();
      toast('Filtros e palavras-chave salvos!');
    } catch (err) {
      toast(err.message);
    }
  });

  $('#btn-save-and-crawl').addEventListener('click', async () => {
    try {
      await saveSearchConfig();
      await runCrawlFromUi();
    } catch (err) {
      toast(err.message);
    }
  });

  // Sources tab
  $('#src-type').addEventListener('change', (e) => {
    const [label, hint] = SOURCE_HINTS[e.target.value] || SOURCE_HINTS['custom-url'];
    $('#src-target-label').textContent = label;
    $('#src-target-hint').textContent = hint;
  });

  $('#form-add-source').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const res = await api('/api/sources', {
        method: 'POST',
        body: JSON.stringify({
          type: $('#src-type').value,
          label: $('#src-label').value,
          target: $('#src-target').value,
          note: $('#src-note').value,
        }),
      });
      state = res.state;
      $('#form-add-source').reset();
      $('#src-type').dispatchEvent(new Event('change'));
      renderAll();
      toast('Fonte adicionada!');
    } catch (err) {
      toast(err.message);
    }
  });

  $('#sources-list').addEventListener('change', async (e) => {
    const cb = e.target.closest('input[data-act="toggle-src"]');
    if (!cb) return;
    const id = cb.closest('.source-row')?.dataset.srcId;
    if (!id) return;
    state = await api(`/api/sources/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify({ enabled: cb.checked }),
    });
    renderAll();
    toast(cb.checked ? 'Fonte ativada.' : 'Fonte pausada.');
  });

  $('#sources-list').addEventListener('click', async (e) => {
    const btn = e.target.closest('button[data-act="del-src"]');
    if (!btn) return;
    const id = btn.closest('.source-row')?.dataset.srcId;
    if (!id) return;
    state = await api(`/api/sources/${encodeURIComponent(id)}`, { method: 'DELETE' });
    renderAll();
    toast('Fonte removida.');
  });

  // Profile tab
  $('#form-profile').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      state = await api('/api/profile', {
        method: 'PUT',
        body: JSON.stringify({
          name: $('#prof-name').value,
          role: $('#prof-role').value,
          email: $('#prof-email').value,
          phone: $('#prof-phone').value,
          portfolioUrl: $('#prof-portfolio').value,
          linkedinUrl: $('#prof-linkedin').value,
          pitchTemplate: $('#prof-pitch').value,
        }),
      });
      renderAll();
      toast('Perfil e template salvos localmente.');
    } catch (err) {
      toast(err.message);
    }
  });

  // Manual job modal
  const manualModal = $('#modal-manual');
  $('#btn-open-manual').addEventListener('click', () => manualModal.showModal());
  $('#btn-close-manual').addEventListener('click', () => manualModal.close());
  $('#btn-cancel-manual').addEventListener('click', () => manualModal.close());
  $('#form-manual').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const res = await api('/api/jobs', {
        method: 'POST',
        body: JSON.stringify({
          title: $('#man-title').value,
          company: $('#man-company').value,
          location: $('#man-location').value,
          url: $('#man-url').value,
          workMode: $('#man-mode').value,
          contactEmail: $('#man-email').value,
          notes: $('#man-notes').value,
        }),
      });
      state = res.state;
      $('#form-manual').reset();
      manualModal.close();
      renderAll();
      switchTab('jobs');
      toast('Vaga adicionada ao painel.');
    } catch (err) {
      toast(err.message);
    }
  });

  // Pitch / Email modal
  const pitchModal = $('#modal-pitch');
  $('#btn-close-pitch').addEventListener('click', () => pitchModal.close());
  [
    '#pitch-prof-name',
    '#pitch-prof-role',
    '#pitch-prof-portfolio',
    '#pitch-prof-linkedin',
    '#pitch-prof-phone',
    '#pitch-prof-email',
  ].forEach((s) => $(s).addEventListener('input', refreshPitchPreviewFromProfile));
  ['#pitch-email', '#pitch-subject', '#pitch-body'].forEach((s) =>
    $(s).addEventListener('input', syncMailtoButton)
  );
  $('#btn-copy-pitch').addEventListener('click', async () => {
    const p = readModalProfile();
    api('/api/profile', { method: 'PUT', body: JSON.stringify(p) }).catch(() => {});
    const field = $('#pitch-body');
    try {
      await navigator.clipboard.writeText(field.value);
    } catch {
      field.focus();
      field.select();
      document.execCommand('copy');
    }
    toast('Mensagem copiada e seus dados salvos!');
  });
  $('#btn-mailto-go').addEventListener('click', async () => {
    const p = readModalProfile();
    api('/api/profile', { method: 'PUT', body: JSON.stringify(p) }).catch(() => {});
    const email = ($('#pitch-email').value || '').trim();
    if (activePitchJobId && email) {
      const res = await api(`/api/jobs/${encodeURIComponent(activePitchJobId)}`, {
        method: 'PATCH',
        body: JSON.stringify({ contactEmail: email }),
      });
      state = res.state;
      renderAll();
    }
  });

  loadState().catch((err) => toast(err.message));
})();
