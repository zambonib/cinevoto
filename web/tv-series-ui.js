// ============================================================
//  tv-series-ui.js — Controlador da Tela de Séries de TV & Feed
//  Integrado ao Firestore (usuarios/{uid}.seriesTv) e TMDb API
// ============================================================

import {
    buscarSeriesTmdb,
    buscarDetalhesSerieTmdb,
    buscarTemporadaTmdb,
    limparCacheSeries
} from './tv-api.js';

/** Formata YYYY-MM-DD para DD/MM/AAAA */
function formatarDataPtBr(isoDate) {
    if (!isoDate || !/^\d{4}-\d{2}-\d{2}/.test(isoDate)) return 'Data a confirmar';
    const [ano, mes, dia] = isoDate.substring(0, 10).split('-');
    return `${dia}/${mes}/${ano}`;
}

/** Calcula diferença em dias entre hoje (meia-noite local) e a data YYYY-MM-DD */
function calcularDiasAte(isoDate) {
    if (!isoDate || !/^\d{4}-\d{2}-\d{2}/.test(isoDate)) return null;
    const [ano, mes, dia] = isoDate.substring(0, 10).split('-').map(Number);
    const alvo = new Date(ano, mes - 1, dia);
    const agora = new Date();
    const hoje = new Date(agora.getFullYear(), agora.getMonth(), agora.getDate());
    return Math.round((alvo - hoje) / (1000 * 60 * 60 * 24));
}

/** Retorna badge HTML de status de lançamento de um episódio */
function getBadgeLancamento(isoDate) {
    const dias = calcularDiasAte(isoDate);
    if (dias === null) {
        return { text: 'Data a confirmar', cls: 'ep-badge-tba', isFuture: false };
    }
    if (dias < 0) {
        return { text: 'Já disponível', cls: 'ep-badge-aired', isFuture: false };
    }
    if (dias === 0) {
        return { text: 'Sai Hoje!', cls: 'ep-badge-today', isFuture: true };
    }
    if (dias === 1) {
        return { text: 'Sai Amanhã!', cls: 'ep-badge-soon', isFuture: true };
    }
    return { text: `Em ${dias} dias`, cls: 'ep-badge-future', isFuture: true };
}

function pad2(n) {
    return String(n).padStart(2, '0');
}

/** Retorna true se a série estiver Finalizada ou Cancelada no TMDb */
function isSerieEncerrada(details) {
    const st = (details?.status || '').trim();
    return st === 'Ended' || st === 'Canceled';
}

/** Escapa texto para o formato padrão iCalendar (.ics - RFC 5545) */
function escapeIcsText(str) {
    return String(str || '')
        .replace(/\\/g, '\\\\')
        .replace(/\r?\n/g, '\\n')
        .replace(/,/g, '\\,')
        .replace(/;/g, '\\;');
}

/** Converte YYYY-MM-DD em YYYYMMDD e calcula o dia seguinte (DTEND all-day) */
function formatarDatasIcs(isoDate) {
    const [ano, mes, dia] = isoDate.substring(0, 10).split('-').map(Number);
    const dtStart = `${ano}${pad2(mes)}${pad2(dia)}`;
    const nextDay = new Date(Date.UTC(ano, mes - 1, dia + 1));
    const dtEnd = `${nextDay.getUTCFullYear()}${pad2(nextDay.getUTCMonth() + 1)}${pad2(nextDay.getUTCDate())}`;
    return { dtStart, dtEnd };
}

export function initSeriesModule({
    db,
    doc,
    updateDoc,
    showToast,
    escapeHtml,
    abrirModalTrailer,
    getCurrentUser
}) {
    // Estado interno
    let userSeries = [];          // Lista salva no Firestore
    let enrichedCache = [];       // Lista enriquecida com detalhes + temporada atual da TMDb
    let selectedSeriesDetails = null;
    let activeTab = 'my-series';  // 'my-series' | 'series-feed'
    let isLoadingSeries = false;

    // Referências DOM
    const tabBtnMySeries      = document.getElementById('tab-btn-my-series');
    const tabBtnSeriesFeed    = document.getElementById('tab-btn-series-feed');
    const seriesTabList       = document.getElementById('series-tab-list');
    const seriesTabFeed       = document.getElementById('series-tab-feed');
    const seriesCountBadge    = document.getElementById('series-count-badge');
    const feedCountBadge      = document.getElementById('feed-count-badge');
    const refreshSeriesBtn    = document.getElementById('refresh-series-btn');
    const exportCalendarBtn   = document.getElementById('export-calendar-btn');
    const exportCalendarFeedBtn = document.getElementById('export-calendar-feed-btn');
    const copySeriesLinkBtn   = document.getElementById('copy-series-link-btn');
    const copyFeedLinkBtn     = document.getElementById('copy-feed-link-btn');

    const searchInput         = document.getElementById('series-search-input');
    const searchBtn           = document.getElementById('series-search-btn');
    const searchResultsEl     = document.getElementById('series-search-results');

    const selectedBox         = document.getElementById('series-selected-box');
    const selectedPoster      = document.getElementById('selected-series-poster');
    const selectedTitle       = document.getElementById('selected-series-title');
    const selectedInfo        = document.getElementById('selected-series-info');
    const clearSelectedBtn    = document.getElementById('clear-selected-series-btn');
    const seasonSelect        = document.getElementById('series-season-select');
    const episodeSelect       = document.getElementById('series-episode-select');
    const saveSeriesBtn       = document.getElementById('save-series-btn');

    const seriesLoadingEl     = document.getElementById('series-loading');
    const seriesEmptyEl       = document.getElementById('series-empty-state');
    const mySeriesListEl      = document.getElementById('my-series-list');
    const mySeriesEndedSec    = document.getElementById('my-series-ended-section');
    const mySeriesEndedList   = document.getElementById('my-series-ended-list');
    const endedSeriesCountEl  = document.getElementById('ended-series-count');

    const feedEmptyEl         = document.getElementById('series-feed-empty');
    const feedUpcomingSec     = document.getElementById('series-feed-upcoming-section');
    const feedUpcomingEl      = document.getElementById('series-feed-upcoming');
    const feedNewsSec         = document.getElementById('series-feed-news-section');
    const feedNewsEl          = document.getElementById('series-feed-news');
    const feedEndedSec        = document.getElementById('series-feed-ended-section');
    const feedEndedList       = document.getElementById('series-feed-ended-list');
    const feedEndedCountEl    = document.getElementById('feed-ended-series-count');

    // ============================================================
    // ABAS & LINK DIRETO
    // ============================================================
    function switchTab(tabName) {
        activeTab = tabName === 'series-feed' ? 'series-feed' : 'my-series';
        tabBtnMySeries?.classList.toggle('active', activeTab === 'my-series');
        tabBtnSeriesFeed?.classList.toggle('active', activeTab === 'series-feed');
        seriesTabList?.classList.toggle('hidden', activeTab !== 'my-series');
        seriesTabFeed?.classList.toggle('hidden', activeTab !== 'series-feed');
    }

    tabBtnMySeries?.addEventListener('click', () => switchTab('my-series'));
    tabBtnSeriesFeed?.addEventListener('click', () => switchTab('series-feed'));

    function copiarLinkSeries() {
        const url = `${window.location.origin}${window.location.pathname}?view=series`;
        navigator.clipboard.writeText(url).then(() => {
            showToast('Link da página de Séries e Feed copiado!', 'success');
        }).catch(() => {
            showToast(`Link: ${url}`, 'info', 6000);
        });
    }

    copySeriesLinkBtn?.addEventListener('click', copiarLinkSeries);
    copyFeedLinkBtn?.addEventListener('click', copiarLinkSeries);

    // ============================================================
    // COLETA DE PRÓXIMOS EPISÓDIOS & EXPORTAÇÃO DE CALENDÁRIO (.ICS)
    // ============================================================
    function coletarProximosEpisodiosFuturos() {
        const upcomingEvents = [];
        const seenKeys = new Set();

        for (const { item, details, seasonData } of enrichedCache) {
            // Episódios futuros da temporada que o usuário está assistindo
            const eps = (seasonData.episodes || []).filter(ep => ep.episodeNumber > (Number(item.episodioAtual) || 0));
            for (const ep of eps) {
                const dias = calcularDiasAte(ep.airDate);
                if (dias !== null && dias >= 0) {
                    const key = `${details.id}_s${ep.seasonNumber}e${ep.episodeNumber}`;
                    if (!seenKeys.has(key)) {
                        seenKeys.add(key);
                        upcomingEvents.push({
                            tvId: details.id,
                            seriesName: details.name,
                            posterUrl: details.posterUrl,
                            network: details.networks[0] || '',
                            seasonNumber: ep.seasonNumber,
                            episodeNumber: ep.episodeNumber,
                            episodeName: ep.name,
                            airDate: ep.airDate,
                            dias,
                            overview: ep.overview
                        });
                    }
                }
            }

            // Próximo episódio global da série informado pela TMDb (pode ser de uma próxima temporada!)
            if (details.nextEpisodeToAir && details.nextEpisodeToAir.airDate) {
                const ne = details.nextEpisodeToAir;
                const dias = calcularDiasAte(ne.airDate);
                if (dias !== null && dias >= 0) {
                    const key = `${details.id}_s${ne.seasonNumber}e${ne.episodeNumber}`;
                    if (!seenKeys.has(key)) {
                        seenKeys.add(key);
                        upcomingEvents.push({
                            tvId: details.id,
                            seriesName: details.name,
                            posterUrl: details.posterUrl,
                            network: details.networks[0] || '',
                            seasonNumber: ne.seasonNumber,
                            episodeNumber: ne.episodeNumber,
                            episodeName: ne.name,
                            airDate: ne.airDate,
                            dias,
                            overview: ne.overview
                        });
                    }
                }
            }
        }

        upcomingEvents.sort((a, b) => a.dias - b.dias);
        return upcomingEvents;
    }

    function exportarCalendarioIcs() {
        if (!enrichedCache.length) {
            showToast('Cadastre pelo menos uma série antes de exportar o calendário.', 'warning');
            return;
        }

        const eventos = coletarProximosEpisodiosFuturos();
        if (!eventos.length) {
            showToast('Nenhum próximo episódio com data futura confirmada no TMDb para exportar.', 'info', 5000);
            return;
        }

        const nowStamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
        const seriesUrl = `${window.location.origin}${window.location.pathname}?view=series`;

        const linhas = [
            'BEGIN:VCALENDAR',
            'VERSION:2.0',
            'PRODID:-//CineVoto//Series de TV TMDb//PT-BR',
            'CALSCALE:GREGORIAN',
            'METHOD:PUBLISH',
            'X-WR-CALNAME:CineVoto - Proximos Episodios'
        ];

        for (const ev of eventos) {
            const { dtStart, dtEnd } = formatarDatasIcs(ev.airDate);
            const code = `T${pad2(ev.seasonNumber)}E${pad2(ev.episodeNumber)}`;
            const summary = `${ev.seriesName} (${code}) - ${ev.episodeName}`;
            const descParts = [
                `Série: ${ev.seriesName}`,
                `Episódio: ${code} — ${ev.episodeName}`
            ];
            if (ev.network) descParts.push(`Onde assistir: ${ev.network}`);
            if (ev.overview) descParts.push(`Sinopse: ${ev.overview}`);
            descParts.push(`Acompanhe no CineVoto: ${seriesUrl}`);

            linhas.push('BEGIN:VEVENT');
            linhas.push(`UID:cinevoto-tv-${ev.tvId}-s${ev.seasonNumber}e${ev.episodeNumber}@dalzam.com.br`);
            linhas.push(`DTSTAMP:${nowStamp}`);
            linhas.push(`DTSTART;VALUE=DATE:${dtStart}`);
            linhas.push(`DTEND;VALUE=DATE:${dtEnd}`);
            linhas.push(`SUMMARY:${escapeIcsText(summary)}`);
            linhas.push(`DESCRIPTION:${escapeIcsText(descParts.join('\n'))}`);
            linhas.push('BEGIN:VALARM');
            linhas.push('ACTION:DISPLAY');
            linhas.push(`DESCRIPTION:${escapeIcsText(`Hoje estreia ${ev.seriesName} (${code})!`)}`);
            linhas.push('TRIGGER:PT9H');
            linhas.push('END:VALARM');
            linhas.push('END:VEVENT');
        }

        linhas.push('END:VCALENDAR');

        const icsContent = linhas.join('\r\n') + '\r\n';
        const blob = new Blob([icsContent], { type: 'text/calendar;charset=utf-8' });
        const blobUrl = URL.createObjectURL(blob);

        const a = document.createElement('a');
        a.href = blobUrl;
        a.download = 'cinevoto-proximos-episodios.ics';
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(blobUrl), 1500);

        showToast(
            `Calendário exportado com ${eventos.length} próximo${eventos.length > 1 ? 's' : ''} episódio${eventos.length > 1 ? 's' : ''}! Importe o arquivo .ics no seu calendário.`,
            'success',
            5500
        );
    }

    exportCalendarBtn?.addEventListener('click', exportarCalendarioIcs);
    exportCalendarFeedBtn?.addEventListener('click', exportarCalendarioIcs);

    // ============================================================
    // BUSCA E CADASTRO DE SÉRIE
    // ============================================================
    async function executarBuscaSeries() {
        const query = (searchInput?.value || '').trim();
        if (!query) {
            showToast('Digite o nome da série para buscar.', 'warning');
            searchInput?.focus();
            return;
        }

        searchBtn.disabled = true;
        searchBtn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Buscando...';
        searchResultsEl.classList.remove('hidden');
        searchResultsEl.innerHTML = '<div class="series-search-loading"><i class="fa-solid fa-spinner fa-spin"></i> Buscando séries no TMDb...</div>';

        try {
            const results = await buscarSeriesTmdb(query);
            if (!results.length) {
                searchResultsEl.innerHTML = '<div class="series-search-empty">Nenhuma série encontrada para este nome. Tente o título original ou verifique a grafia.</div>';
                return;
            }

            searchResultsEl.innerHTML = results.map(s => `
                <button type="button" class="series-search-item" data-tv-id="${s.id}">
                    ${s.posterUrl
                        ? `<img src="${escapeHtml(s.posterUrl)}" alt="${escapeHtml(s.name)}" class="series-search-thumb">`
                        : `<div class="series-search-thumb series-thumb-placeholder"><i class="fa-solid fa-tv"></i></div>`
                    }
                    <div class="series-search-item-info">
                        <strong>${escapeHtml(s.name)}</strong>
                        <span class="series-search-meta">
                            ${s.year ? `<i class="fa-regular fa-calendar"></i> ${escapeHtml(s.year)}` : ''}
                            ${s.voteAverage ? ` • <i class="fa-solid fa-star" style="color:#f5c518"></i> ${escapeHtml(s.voteAverage)}` : ''}
                        </span>
                        ${s.overview ? `<p>${escapeHtml(s.overview.substring(0, 110))}${s.overview.length > 110 ? '...' : ''}</p>` : ''}
                    </div>
                </button>
            `).join('');

            searchResultsEl.querySelectorAll('.series-search-item').forEach(btn => {
                btn.addEventListener('click', () => {
                    const tvId = Number(btn.dataset.tvId);
                    selecionarSerieParaCadastro(tvId);
                });
            });
        } catch (err) {
            console.error(err);
            searchResultsEl.innerHTML = `<div class="series-search-empty">${escapeHtml(err.message || 'Erro ao buscar no TMDb.')}</div>`;
            showToast(err.message || 'Erro ao buscar séries no TMDb.', 'error');
        } finally {
            searchBtn.disabled = false;
            searchBtn.innerHTML = '<i class="fa-solid fa-search"></i> Buscar Série';
        }
    }

    searchBtn?.addEventListener('click', executarBuscaSeries);
    searchInput?.addEventListener('keypress', (e) => {
        if (e.key === 'Enter') {
            e.preventDefault();
            executarBuscaSeries();
        }
    });

    async function selecionarSerieParaCadastro(tvId, initialSeason = null, initialEpisode = null) {
        searchResultsEl.classList.add('hidden');
        selectedBox.classList.remove('hidden');
        selectedTitle.textContent = 'Carregando detalhes da série...';
        selectedInfo.textContent = '';
        seasonSelect.innerHTML = '<option>Carregando...</option>';
        episodeSelect.innerHTML = '<option>Carregando...</option>';
        saveSeriesBtn.disabled = true;

        try {
            const details = await buscarDetalhesSerieTmdb(tvId);
            selectedSeriesDetails = details;

            if (details.posterUrl) {
                selectedPoster.src = details.posterUrl;
                selectedPoster.classList.remove('hidden');
            } else {
                selectedPoster.classList.add('hidden');
            }

            selectedTitle.textContent = details.name;
            const infoParts = [];
            infoParts.push(`${details.numberOfSeasons} temporada${details.numberOfSeasons > 1 ? 's' : ''}`);
            if (details.networks.length) infoParts.push(details.networks.join(', '));
            infoParts.push(details.statusInfo.label);
            selectedInfo.textContent = infoParts.join(' • ');

            // Preenche seletor de temporadas
            const seasons = details.seasons.length
                ? details.seasons
                : [{ seasonNumber: 1, name: 'Temporada 1', episodeCount: 10 }];

            seasonSelect.innerHTML = seasons.map(s =>
                `<option value="${s.seasonNumber}">Temporada ${s.seasonNumber}${s.episodeCount ? ` (${s.episodeCount} eps)` : ''}</option>`
            ).join('');

            // Se já existe na lista do usuário, pré-seleciona o progresso atual
            const existente = userSeries.find(s => Number(s.tvId) === Number(tvId));
            const targetSeason = initialSeason || existente?.temporadaAtual || seasons[0].seasonNumber;
            seasonSelect.value = String(targetSeason);
            if (!seasonSelect.value) {
                seasonSelect.value = String(seasons[0].seasonNumber);
            }

            await carregarEpisodiosNoSelect(tvId, Number(seasonSelect.value), initialEpisode ?? existente?.episodioAtual ?? 1);
            saveSeriesBtn.disabled = false;
            selectedBox.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        } catch (err) {
            console.error(err);
            showToast('Erro ao carregar temporadas da série.', 'error');
            limparSelecaoCadastro();
        }
    }

    async function carregarEpisodiosNoSelect(tvId, seasonNumber, selectedEp = 1) {
        episodeSelect.innerHTML = '<option>Carregando episódios...</option>';
        try {
            const seasonData = await buscarTemporadaTmdb(tvId, seasonNumber);
            const eps = seasonData.episodes || [];
            if (!eps.length) {
                episodeSelect.innerHTML = '<option value="1">Episódio 1</option>';
                return;
            }
            const optionsHtml = [
                `<option value="0">Ainda vou começar (Ep. 0)</option>`,
                ...eps.map(ep => {
                    const dataStr = ep.airDate ? ` — ${formatarDataPtBr(ep.airDate)}` : '';
                    return `<option value="${ep.episodeNumber}">Ep. ${ep.episodeNumber} — ${escapeHtml(ep.name)}${dataStr}</option>`;
                })
            ].join('');
            episodeSelect.innerHTML = optionsHtml;
            episodeSelect.value = String(selectedEp);
            if (!episodeSelect.value) {
                episodeSelect.value = String(eps[0].episodeNumber);
            }
        } catch (err) {
            episodeSelect.innerHTML = '<option value="1">Episódio 1</option>';
        }
    }

    seasonSelect?.addEventListener('change', () => {
        if (!selectedSeriesDetails) return;
        carregarEpisodiosNoSelect(selectedSeriesDetails.id, Number(seasonSelect.value), 1);
    });

    function limparSelecaoCadastro() {
        selectedSeriesDetails = null;
        selectedBox.classList.add('hidden');
        searchResultsEl.classList.add('hidden');
        if (searchInput) searchInput.value = '';
    }

    clearSelectedBtn?.addEventListener('click', limparSelecaoCadastro);

    async function salvarSerieNoFirestore(tvId, nome, posterUrl, temporadaAtual, episodioAtual) {
        const user = getCurrentUser();
        if (!user) return;

        const novaEntrada = {
            tvId: Number(tvId),
            nome: nome,
            posterUrl: posterUrl || '',
            temporadaAtual: Number(temporadaAtual),
            episodioAtual: Number(episodioAtual),
            atualizadoEm: new Date().toISOString()
        };

        const filtradas = userSeries.filter(s => Number(s.tvId) !== Number(tvId));
        const novaLista = [novaEntrada, ...filtradas];

        const userRef = doc(db, 'usuarios', user.uid);
        await updateDoc(userRef, { seriesTv: novaLista });
    }

    saveSeriesBtn?.addEventListener('click', async () => {
        if (!selectedSeriesDetails) return;
        const temp = Number(seasonSelect.value) || 1;
        const ep = Number(episodeSelect.value);

        saveSeriesBtn.disabled = true;
        saveSeriesBtn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Salvando...';
        try {
            await salvarSerieNoFirestore(
                selectedSeriesDetails.id,
                selectedSeriesDetails.name,
                selectedSeriesDetails.posterUrl,
                temp,
                isNaN(ep) ? 1 : ep
            );
            showToast(`"${selectedSeriesDetails.name}" salva (T${pad2(temp)}E${pad2(isNaN(ep) ? 1 : ep)})!`, 'success');
            limparSelecaoCadastro();
        } catch (err) {
            console.error('Erro ao salvar série:', err);
            showToast('Erro ao salvar a série. Tente novamente.', 'error');
        } finally {
            saveSeriesBtn.disabled = false;
            saveSeriesBtn.innerHTML = '<i class="fa-solid fa-bookmark"></i> Salvar Série';
        }
    });

    // ============================================================
    // AÇÕES NOS CARDS DAS SÉRIES (Avançar, Editar, Remover)
    // ============================================================
    async function avancarEpisodio(tvId, novaTemp, novoEp) {
        const serie = userSeries.find(s => Number(s.tvId) === Number(tvId));
        if (!serie) return;
        try {
            await salvarSerieNoFirestore(serie.tvId, serie.nome, serie.posterUrl, novaTemp, novoEp);
            showToast(`Progresso de "${serie.nome}" atualizado para T${pad2(novaTemp)}E${pad2(novoEp)}!`, 'success');
        } catch (err) {
            showToast('Erro ao atualizar progresso.', 'error');
        }
    }

    async function removerSerie(tvId) {
        const user = getCurrentUser();
        if (!user) return;
        const serie = userSeries.find(s => Number(s.tvId) === Number(tvId));
        if (!serie) return;
        if (!confirm(`Remover "${serie.nome}" da sua lista de séries?`)) return;

        try {
            const novaLista = userSeries.filter(s => Number(s.tvId) !== Number(tvId));
            await updateDoc(doc(db, 'usuarios', user.uid), { seriesTv: novaLista });
            showToast(`"${serie.nome}" removida da sua lista.`, 'info');
        } catch (err) {
            showToast('Erro ao remover série.', 'error');
        }
    }

    // ============================================================
    // CARREGAMENTO E RENDERIZAÇÃO (MINHAS SÉRIES + FEED)
    // ============================================================
    async function carregarERenderizarSeries(forceRefresh = false) {
        if (forceRefresh) {
            limparCacheSeries();
        }
        if (seriesCountBadge) seriesCountBadge.textContent = String(userSeries.length);

        if (!userSeries.length) {
            enrichedCache = [];
            seriesLoadingEl?.classList.add('hidden');
            seriesEmptyEl?.classList.remove('hidden');
            if (mySeriesListEl) mySeriesListEl.innerHTML = '';
            mySeriesEndedSec?.classList.add('hidden');
            renderizarFeedSeries();
            return;
        }

        if (isLoadingSeries && !forceRefresh) return;
        isLoadingSeries = true;

        seriesEmptyEl?.classList.add('hidden');
        seriesLoadingEl?.classList.remove('hidden');

        try {
            const settled = await Promise.allSettled(
                userSeries.map(async (item) => {
                    const details = await buscarDetalhesSerieTmdb(item.tvId, forceRefresh);
                    const seasonData = await buscarTemporadaTmdb(item.tvId, item.temporadaAtual, forceRefresh);
                    return { item, details, seasonData };
                })
            );

            enrichedCache = settled
                .filter(r => r.status === 'fulfilled')
                .map(r => r.value);

            renderizarMinhasSeries();
            renderizarFeedSeries();
        } catch (err) {
            console.error('Erro ao carregar séries:', err);
            showToast('Erro ao consultar a API do TMDb.', 'error');
        } finally {
            isLoadingSeries = false;
            seriesLoadingEl?.classList.add('hidden');
        }
    }

    /** Renderiza lista compacta (somente nome + status) para séries Finalizadas ou Canceladas */
    function renderizarListaCompactaEncerradas(encerradas, sectionEl, listEl, countEl, permitirRemover = false) {
        if (!sectionEl || !listEl) return;
        if (!encerradas.length) {
            sectionEl.classList.add('hidden');
            listEl.innerHTML = '';
            if (countEl) countEl.textContent = '0';
            return;
        }

        sectionEl.classList.remove('hidden');
        if (countEl) countEl.textContent = String(encerradas.length);

        listEl.innerHTML = encerradas.map(({ item, details }) => {
            const isCanceled = details.status === 'Canceled';
            const tagText = isCanceled ? 'Cancelada' : 'Finalizada';
            const tagCls = isCanceled ? 'ended-tag-canceled' : 'ended-tag-finished';
            return `
                <li class="series-ended-item">
                    <span class="series-ended-name">${escapeHtml(details.name)}</span>
                    <div class="series-ended-right">
                        <span class="series-ended-tag ${tagCls}">${tagText}</span>
                        ${permitirRemover
                            ? `<button type="button" class="btn-ended-remove" data-tv-id="${item.tvId}" title="Remover da lista">
                                   <i class="fa-solid fa-xmark"></i>
                               </button>`
                            : ''
                        }
                    </div>
                </li>
            `;
        }).join('');

        if (permitirRemover) {
            listEl.querySelectorAll('.btn-ended-remove').forEach(btn => {
                btn.addEventListener('click', () => removerSerie(Number(btn.dataset.tvId)));
            });
        }
    }

    function renderizarMinhasSeries() {
        if (!mySeriesListEl) return;
        if (!enrichedCache.length) {
            mySeriesListEl.innerHTML = '';
            mySeriesEndedSec?.classList.add('hidden');
            return;
        }

        // Separa séries em evidência (Renovadas / Em Exibição) das Finalizadas / Canceladas
        const ativas = enrichedCache.filter(({ details }) => !isSerieEncerrada(details));
        const encerradas = enrichedCache.filter(({ details }) => isSerieEncerrada(details));

        // Atualiza lista compacta no final da página
        renderizarListaCompactaEncerradas(encerradas, mySeriesEndedSec, mySeriesEndedList, endedSeriesCountEl, true);

        if (!ativas.length) {
            mySeriesListEl.innerHTML = `
                <div class="card series-only-ended-notice">
                    <i class="fa-solid fa-tv"></i>
                    <p>Nenhuma série <strong>Em Exibição</strong> ou <strong>Renovada</strong> cadastrada no momento. Suas séries finalizadas/canceladas aparecem na lista compacta abaixo.</p>
                </div>
            `;
            return;
        }

        mySeriesListEl.innerHTML = ativas.map(({ item, details, seasonData }) => {
            const allEps = seasonData.episodes || [];
            const totalEps = allEps.length || 1;
            const currentEpNum = Number(item.episodioAtual) || 0;
            const pct = Math.min(100, Math.round((currentEpNum / totalEps) * 100));

            // Próximos episódios até o encerramento da temporada
            const remainingEps = allEps.filter(ep => ep.episodeNumber > currentEpNum);
            const hasNextSeason = details.numberOfSeasons > item.temporadaAtual;
            const nextEpInSeason = remainingEps[0] || null;

            const posterHtml = details.posterUrl
                ? `<img src="${escapeHtml(details.posterUrl)}" alt="${escapeHtml(details.name)}" class="series-card-poster">`
                : `<div class="series-card-poster series-poster-placeholder"><i class="fa-solid fa-tv"></i></div>`;

            const networksHtml = details.networks.length
                ? details.networks.map(n => `<span class="series-network-pill"><i class="fa-solid fa-tower-broadcast"></i> ${escapeHtml(n)}</span>`).join('')
                : '';

            let nextEpisodesHtml = '';
            if (remainingEps.length > 0) {
                nextEpisodesHtml = `
                    <div class="series-episodes-section">
                        <div class="series-episodes-header">
                            <h4><i class="fa-regular fa-calendar-days"></i> Próximos episódios até o fim da Temporada ${item.temporadaAtual} (${remainingEps.length} restante${remainingEps.length > 1 ? 's' : ''})</h4>
                        </div>
                        <div class="series-episodes-list">
                            ${remainingEps.map(ep => {
                                const badge = getBadgeLancamento(ep.airDate);
                                const isFinale = ep.episodeNumber === allEps[allEps.length - 1]?.episodeNumber;
                                return `
                                    <div class="series-episode-row ${isFinale ? 'episode-finale' : ''}">
                                        <div class="episode-code-wrap">
                                            <span class="episode-code">T${pad2(item.temporadaAtual)}E${pad2(ep.episodeNumber)}</span>
                                            ${isFinale ? `<span class="finale-tag"><i class="fa-solid fa-flag-checkered"></i> Final da Temporada</span>` : ''}
                                        </div>
                                        <div class="episode-main-info">
                                            <div class="episode-title-line">
                                                <strong>${escapeHtml(ep.name)}</strong>
                                                <span class="ep-status-badge ${badge.cls}">${escapeHtml(badge.text)}</span>
                                            </div>
                                            <div class="episode-date-line">
                                                <span><i class="fa-regular fa-calendar"></i> ${formatarDataPtBr(ep.airDate)}</span>
                                                ${ep.runtime ? `<span>• <i class="fa-regular fa-clock"></i> ${ep.runtime} min</span>` : ''}
                                            </div>
                                            ${ep.overview ? `<p class="episode-overview">${escapeHtml(ep.overview)}</p>` : ''}
                                        </div>
                                    </div>
                                `;
                            }).join('')}
                        </div>
                    </div>
                `;
            } else {
                nextEpisodesHtml = `
                    <div class="series-season-done-box">
                        <i class="fa-solid fa-circle-check"></i>
                        <div class="season-done-text">
                            <strong>Temporada ${item.temporadaAtual} concluída!</strong>
                            <span>
                                ${hasNextSeason
                                    ? `A Temporada ${item.temporadaAtual + 1} já está disponível na TMDb.`
                                    : (details.inProduction || details.status === 'Returning Series'
                                        ? 'Série renovada! Confira novidades sobre a próxima temporada na aba Feed & Novidades.'
                                        : `Status da série: ${details.statusInfo.label}.`)
                                }
                            </span>
                        </div>
                        ${hasNextSeason
                            ? `<button type="button" class="btn btn-primary btn-sm btn-next-season" data-tv-id="${item.tvId}" data-next-season="${item.temporadaAtual + 1}">
                                   <i class="fa-solid fa-forward"></i> Ir para Temp. ${item.temporadaAtual + 1}
                               </button>`
                            : ''
                        }
                    </div>
                `;
            }

            return `
                <article class="card series-tracked-card" data-tv-id="${item.tvId}">
                    <div class="series-card-top">
                        ${posterHtml}
                        <div class="series-card-info">
                            <div class="series-card-title-row">
                                <h3>${escapeHtml(details.name)}</h3>
                                <span class="series-status-badge ${details.statusInfo.badgeClass}">
                                    <i class="fa-solid ${details.statusInfo.icon}"></i> ${escapeHtml(details.statusInfo.label)}
                                </span>
                            </div>

                            <div class="series-card-meta">
                                ${details.voteAverage ? `<span><i class="fa-solid fa-star" style="color:#f5c518"></i> ${escapeHtml(details.voteAverage)}</span>` : ''}
                                <span><i class="fa-solid fa-layer-group"></i> ${details.numberOfSeasons} temp.</span>
                                ${networksHtml}
                            </div>

                            <div class="series-progress-block">
                                <div class="series-progress-label">
                                    <span>Assistindo: <strong>Temporada ${item.temporadaAtual} • Episódio ${currentEpNum}</strong> de ${totalEps}</span>
                                    <span class="series-progress-pct">${pct}%</span>
                                </div>
                                <div class="progress-bar-bg series-progress-bar">
                                    <div class="progress-bar-fill" style="width:${pct}%"></div>
                                </div>
                            </div>

                            <div class="series-card-actions">
                                ${nextEpInSeason
                                    ? `<button type="button" class="btn btn-primary btn-sm btn-ep-plus" data-tv-id="${item.tvId}" data-season="${item.temporadaAtual}" data-ep="${nextEpInSeason.episodeNumber}">
                                           <i class="fa-solid fa-check"></i> Marcar Ep. ${nextEpInSeason.episodeNumber}
                                       </button>`
                                    : ''
                                }
                                <button type="button" class="btn btn-secondary btn-sm btn-edit-series" data-tv-id="${item.tvId}" data-season="${item.temporadaAtual}" data-ep="${currentEpNum}">
                                    <i class="fa-solid fa-pen"></i> Alterar T/Ep
                                </button>
                                ${details.trailerUrl
                                    ? `<button type="button" class="btn btn-secondary btn-sm btn-series-trailer" data-title="${escapeHtml(details.name)}" data-url="${escapeHtml(details.trailerUrl)}">
                                           <i class="fa-brands fa-youtube"></i> Trailer
                                       </button>`
                                    : ''
                                }
                                <button type="button" class="btn btn-danger-outline btn-sm btn-remove-series" data-tv-id="${item.tvId}" title="Remover série">
                                    <i class="fa-solid fa-trash"></i>
                                </button>
                            </div>
                        </div>
                    </div>

                    ${nextEpisodesHtml}
                </article>
            `;
        }).join('');

        // Bind botões dos cards
        mySeriesListEl.querySelectorAll('.btn-ep-plus').forEach(btn => {
            btn.addEventListener('click', () => {
                avancarEpisodio(Number(btn.dataset.tvId), Number(btn.dataset.season), Number(btn.dataset.ep));
            });
        });

        mySeriesListEl.querySelectorAll('.btn-next-season').forEach(btn => {
            btn.addEventListener('click', () => {
                avancarEpisodio(Number(btn.dataset.tvId), Number(btn.dataset.nextSeason), 0);
            });
        });

        mySeriesListEl.querySelectorAll('.btn-edit-series').forEach(btn => {
            btn.addEventListener('click', () => {
                selecionarSerieParaCadastro(
                    Number(btn.dataset.tvId),
                    Number(btn.dataset.season),
                    Number(btn.dataset.ep)
                );
            });
        });

        mySeriesListEl.querySelectorAll('.btn-series-trailer').forEach(btn => {
            btn.addEventListener('click', () => {
                abrirModalTrailer(btn.dataset.title, btn.dataset.url);
            });
        });

        mySeriesListEl.querySelectorAll('.btn-remove-series').forEach(btn => {
            btn.addEventListener('click', () => {
                removerSerie(Number(btn.dataset.tvId));
            });
        });
    }

    function renderizarFeedSeries() {
        if (!feedEmptyEl || !feedUpcomingEl || !feedNewsEl) return;

        if (!enrichedCache.length) {
            feedEmptyEl.classList.remove('hidden');
            feedUpcomingSec?.classList.add('hidden');
            feedNewsSec?.classList.add('hidden');
            feedEndedSec?.classList.add('hidden');
            if (feedCountBadge) feedCountBadge.textContent = '0';
            return;
        }

        feedEmptyEl.classList.add('hidden');

        // Separa ativas (em evidência) das encerradas (lista compacta no final)
        const ativas = enrichedCache.filter(({ details }) => !isSerieEncerrada(details));
        const encerradas = enrichedCache.filter(({ details }) => isSerieEncerrada(details));

        renderizarListaCompactaEncerradas(encerradas, feedEndedSec, feedEndedList, feedEndedCountEl, false);

        // 1. Coleta todos os próximos episódios futuros (ou saindo hoje) das séries do usuário
        const upcomingEvents = coletarProximosEpisodiosFuturos();

        if (upcomingEvents.length > 0) {
            feedUpcomingSec?.classList.remove('hidden');
            feedUpcomingEl.innerHTML = upcomingEvents.map(ev => {
                const badge = getBadgeLancamento(ev.airDate);
                return `
                    <div class="card feed-upcoming-card">
                        ${ev.posterUrl
                            ? `<img src="${escapeHtml(ev.posterUrl)}" alt="${escapeHtml(ev.seriesName)}" class="feed-thumb">`
                            : `<div class="feed-thumb series-thumb-placeholder"><i class="fa-solid fa-tv"></i></div>`
                        }
                        <div class="feed-upcoming-content">
                            <div class="feed-upcoming-top">
                                <span class="episode-code">T${pad2(ev.seasonNumber)}E${pad2(ev.episodeNumber)}</span>
                                <span class="ep-status-badge ${badge.cls}">${escapeHtml(badge.text)}</span>
                            </div>
                            <h4>${escapeHtml(ev.seriesName)}</h4>
                            <p class="feed-ep-name">${escapeHtml(ev.episodeName)}</p>
                            <div class="feed-ep-meta">
                                <span><i class="fa-regular fa-calendar"></i> ${formatarDataPtBr(ev.airDate)}</span>
                                ${ev.network ? `<span>• <i class="fa-solid fa-tower-broadcast"></i> ${escapeHtml(ev.network)}</span>` : ''}
                            </div>
                        </div>
                    </div>
                `;
            }).join('');
        } else {
            feedUpcomingSec?.classList.add('hidden');
        }

        // 2. Feed de Notícias & Status de Próximas Temporadas (apenas séries Renovadas / Em Exibição em evidência)
        if (ativas.length > 0) {
            feedNewsSec?.classList.remove('hidden');
            feedNewsEl.innerHTML = ativas.map(({ item, details }) => {
            const googleNewsUrl = `https://news.google.com/search?q=${encodeURIComponent(`${details.name} série nova temporada episódios`)}&hl=pt-BR&gl=BR&ceid=BR:pt-419`;

            // Monta manchete dinâmica baseada nos dados reais da TMDb
            let headline = '';
            let subtext = '';
            if (details.nextEpisodeToAir) {
                const ne = details.nextEpisodeToAir;
                const dataFmt = formatarDataPtBr(ne.airDate);
                headline = `Próximo lançamento confirmado: Temporada ${ne.seasonNumber}, Episódio ${ne.episodeNumber}`;
                subtext = `"${ne.name}" tem previsão de estreia para ${dataFmt}.`;
            } else if (details.numberOfSeasons > item.temporadaAtual) {
                headline = `Novas temporadas já disponíveis! (Até a Temporada ${details.numberOfSeasons})`;
                subtext = `Você está na Temporada ${item.temporadaAtual}. Há ${details.numberOfSeasons - item.temporadaAtual} temporada(s) seguinte(s) cadastrada(s) no TMDb.`;
            } else if (details.inProduction || details.status === 'Returning Series' || details.status === 'Planned') {
                headline = `Série ativa / renovada — aguarde novidades da próxima temporada`;
                subtext = `Segundo o TMDb, "${details.name}" segue com status "${details.statusInfo.label}" (${details.numberOfSeasons} temporada${details.numberOfSeasons > 1 ? 's' : ''} até o momento).`;
            } else if (details.status === 'Canceled') {
                headline = `Série encerrada / cancelada após ${details.numberOfSeasons} temporada${details.numberOfSeasons > 1 ? 's' : ''}`;
                subtext = details.lastAirDate ? `Último episódio exibido em ${formatarDataPtBr(details.lastAirDate)}.` : 'Não há previsão de novas temporadas.';
            } else {
                headline = `Série finalizada com ${details.numberOfSeasons} temporada${details.numberOfSeasons > 1 ? 's' : ''} completa${details.numberOfSeasons > 1 ? 's' : ''}`;
                subtext = details.lastAirDate ? `Encerrada em ${formatarDataPtBr(details.lastAirDate)}.` : 'Todos os episódios oficiais já foram lançados.';
            }

            return `
                <article class="card feed-news-card">
                    <div class="feed-news-header">
                        ${details.posterUrl
                            ? `<img src="${escapeHtml(details.posterUrl)}" alt="${escapeHtml(details.name)}" class="feed-news-poster">`
                            : `<div class="feed-news-poster series-thumb-placeholder"><i class="fa-solid fa-tv"></i></div>`
                        }
                        <div class="feed-news-title-wrap">
                            <div class="feed-news-badges">
                                <span class="series-status-badge ${details.statusInfo.badgeClass}">
                                    <i class="fa-solid ${details.statusInfo.icon}"></i> ${escapeHtml(details.statusInfo.label)}
                                </span>
                                ${details.networks[0] ? `<span class="series-network-pill">${escapeHtml(details.networks[0])}</span>` : ''}
                            </div>
                            <h4>${escapeHtml(details.name)}</h4>
                            <p class="feed-news-headline">${escapeHtml(headline)}</p>
                            <p class="feed-news-subtext">${escapeHtml(subtext)}</p>
                        </div>
                    </div>

                    <div class="feed-news-links">
                        <a href="${escapeHtml(googleNewsUrl)}" target="_blank" rel="noopener noreferrer" class="btn btn-copy btn-sm">
                            <i class="fa-solid fa-newspaper"></i> Notícias Recentes
                        </a>
                        <a href="${escapeHtml(details.tmdbUrl)}" target="_blank" rel="noopener noreferrer" class="btn btn-secondary btn-sm">
                            <i class="fa-solid fa-arrow-up-right-from-square"></i> Página TMDb
                        </a>
                        ${details.homepage
                            ? `<a href="${escapeHtml(details.homepage)}" target="_blank" rel="noopener noreferrer" class="btn btn-secondary btn-sm">
                                   <i class="fa-solid fa-globe"></i> Site Oficial
                               </a>`
                            : ''
                        }
                        ${details.trailerUrl
                            ? `<button type="button" class="btn btn-secondary btn-sm btn-feed-trailer" data-title="${escapeHtml(details.name)}" data-url="${escapeHtml(details.trailerUrl)}">
                                   <i class="fa-brands fa-youtube"></i> Trailer
                               </button>`
                            : ''
                        }
                    </div>
                </article>
            `;
            }).join('');

            feedNewsEl.querySelectorAll('.btn-feed-trailer').forEach(btn => {
                btn.addEventListener('click', () => {
                    abrirModalTrailer(btn.dataset.title, btn.dataset.url);
                });
            });
        } else {
            feedNewsSec?.classList.add('hidden');
            feedNewsEl.innerHTML = '';
        }

        const totalFeedHighlights = upcomingEvents.length + ativas.length;
        if (feedCountBadge) feedCountBadge.textContent = String(totalFeedHighlights);
    }

    refreshSeriesBtn?.addEventListener('click', async () => {
        refreshSeriesBtn.disabled = true;
        refreshSeriesBtn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Atualizando...';
        await carregarERenderizarSeries(true);
        refreshSeriesBtn.disabled = false;
        refreshSeriesBtn.innerHTML = '<i class="fa-solid fa-rotate"></i> Atualizar TMDb';
        showToast('Dados de séries e feed atualizados via TMDb!', 'success');
    });

    // API pública do módulo
    return {
        setUserSeriesList(list, isScreenVisible = false) {
            userSeries = Array.isArray(list) ? list : [];
            if (seriesCountBadge) seriesCountBadge.textContent = String(userSeries.length);
            if (isScreenVisible) {
                carregarERenderizarSeries(false);
            }
        },
        async abrirTelaSeries(tab = 'my-series') {
            switchTab(tab);
            await carregarERenderizarSeries(false);
        },
        recarregarSeries(forceRefresh = false) {
            return carregarERenderizarSeries(forceRefresh);
        }
    };
}
