// ============================================================
//  tv-api.js — Integração CineVoto com TMDb para Séries de TV
//  Busca de séries, detalhes, temporadas, episódios e novidades
// ============================================================

import { getTmdbKey } from './movie-api.js';

const detailsCache = new Map();
const seasonCache = new Map();

const STATUS_MAP_PT = {
    'Returning Series': { label: 'Em Exibição / Renovada', badgeClass: 'status-returning', icon: 'fa-rotate' },
    'In Production':    { label: 'Em Produção', badgeClass: 'status-production', icon: 'fa-clapperboard' },
    'Planned':          { label: 'Nova Temporada Planejada', badgeClass: 'status-planned', icon: 'fa-calendar-plus' },
    'Ended':            { label: 'Finalizada', badgeClass: 'status-ended', icon: 'fa-flag-checkered' },
    'Canceled':         { label: 'Cancelada', badgeClass: 'status-canceled', icon: 'fa-ban' },
    'Pilot':            { label: 'Piloto', badgeClass: 'status-planned', icon: 'fa-flask' }
};

export function traduzirStatusSerie(status) {
    return STATUS_MAP_PT[status] || {
        label: status || 'Status desconhecido',
        badgeClass: 'status-ended',
        icon: 'fa-circle-info'
    };
}

export function limparCacheSeries() {
    detailsCache.clear();
    seasonCache.clear();
}

/**
 * Busca séries de TV na TMDb pelo nome (em pt-BR)
 */
export async function buscarSeriesTmdb(query) {
    const tmdbKey = getTmdbKey();
    if (!tmdbKey) {
        throw new Error('Chave da API TMDb não configurada.');
    }
    const q = (query || '').trim();
    if (!q) return [];

    const url = `https://api.themoviedb.org/3/search/tv?api_key=${tmdbKey}&query=${encodeURIComponent(q)}&language=pt-BR&include_adult=false`;
    const res = await fetch(url);
    if (!res.ok) {
        throw new Error('Erro ao buscar séries na API do TMDb.');
    }
    const data = await res.json();
    const results = (data.results || []).slice(0, 6);

    return results.map(item => ({
        id: item.id,
        name: item.name || item.original_name || 'Sem título',
        originalName: item.original_name || '',
        firstAirDate: item.first_air_date || '',
        year: (item.first_air_date || '').substring(0, 4),
        posterUrl: item.poster_path ? `https://image.tmdb.org/t/p/w300${item.poster_path}` : '',
        overview: (item.overview || '').trim(),
        voteAverage: item.vote_average ? item.vote_average.toFixed(1) : ''
    }));
}

/**
 * Busca detalhes completos de uma série na TMDb (incluindo temporadas, próximo episódio e trailers)
 */
export async function buscarDetalhesSerieTmdb(tvId, forceRefresh = false) {
    const tmdbKey = getTmdbKey();
    if (!tmdbKey) {
        throw new Error('Chave da API TMDb não configurada.');
    }

    const cacheKey = String(tvId);
    if (!forceRefresh && detailsCache.has(cacheKey)) {
        return detailsCache.get(cacheKey);
    }

    const url = `https://api.themoviedb.org/3/tv/${tvId}?api_key=${tmdbKey}&language=pt-BR&append_to_response=videos`;
    const res = await fetch(url);
    if (!res.ok) {
        throw new Error('Não foi possível carregar os detalhes da série no TMDb.');
    }
    const d = await res.json();

    // Trailer do YouTube (prioriza pt-BR)
    const videos = d.videos?.results || [];
    const trailerPt = videos.find(v => v.site === 'YouTube' && (v.type === 'Trailer' || v.type === 'Teaser') && (v.iso_639_1 === 'pt' || v.iso_3166_1 === 'BR'));
    const trailerAny = videos.find(v => v.site === 'YouTube' && (v.type === 'Trailer' || v.type === 'Teaser'));
    const videoYoutube = videos.find(v => v.site === 'YouTube');
    const chosenVideo = trailerPt || trailerAny || videoYoutube;
    const trailerKey = chosenVideo ? chosenVideo.key : '';

    // Temporadas regulares (season_number > 0)
    const seasons = (d.seasons || [])
        .filter(s => s.season_number > 0)
        .map(s => ({
            seasonNumber: s.season_number,
            name: s.name || `Temporada ${s.season_number}`,
            episodeCount: s.episode_count || 0,
            airDate: s.air_date || '',
            overview: (s.overview || '').trim(),
            posterUrl: s.poster_path ? `https://image.tmdb.org/t/p/w300${s.poster_path}` : ''
        }));

    const nextEp = d.next_episode_to_air ? {
        seasonNumber: d.next_episode_to_air.season_number,
        episodeNumber: d.next_episode_to_air.episode_number,
        name: d.next_episode_to_air.name || `Episódio ${d.next_episode_to_air.episode_number}`,
        overview: (d.next_episode_to_air.overview || '').trim(),
        airDate: d.next_episode_to_air.air_date || '',
        runtime: d.next_episode_to_air.runtime || null
    } : null;

    const lastEp = d.last_episode_to_air ? {
        seasonNumber: d.last_episode_to_air.season_number,
        episodeNumber: d.last_episode_to_air.episode_number,
        name: d.last_episode_to_air.name || `Episódio ${d.last_episode_to_air.episode_number}`,
        overview: (d.last_episode_to_air.overview || '').trim(),
        airDate: d.last_episode_to_air.air_date || '',
        runtime: d.last_episode_to_air.runtime || null
    } : null;

    const formatted = {
        id: d.id,
        name: d.name || d.original_name || 'Sem título',
        originalName: d.original_name || '',
        overview: (d.overview || '').trim() || 'Sinopse não disponível em português.',
        posterUrl: d.poster_path ? `https://image.tmdb.org/t/p/w500${d.poster_path}` : '',
        backdropUrl: d.backdrop_path ? `https://image.tmdb.org/t/p/w1280${d.backdrop_path}` : '',
        voteAverage: d.vote_average ? d.vote_average.toFixed(1) : '',
        status: d.status || '',
        statusInfo: traduzirStatusSerie(d.status),
        inProduction: Boolean(d.in_production),
        numberOfSeasons: d.number_of_seasons || seasons.length || 1,
        numberOfEpisodes: d.number_of_episodes || 0,
        firstAirDate: d.first_air_date || '',
        lastAirDate: d.last_air_date || '',
        homepage: d.homepage || '',
        tmdbUrl: `https://www.themoviedb.org/tv/${d.id}?language=pt-BR`,
        networks: (d.networks || []).map(n => n.name).slice(0, 3),
        genres: (d.genres || []).map(g => g.name).slice(0, 3),
        seasons,
        nextEpisodeToAir: nextEp,
        lastEpisodeToAir: lastEp,
        trailerKey,
        trailerUrl: trailerKey ? `https://www.youtube-nocookie.com/embed/${trailerKey}?autoplay=1` : ''
    };

    detailsCache.set(cacheKey, formatted);
    return formatted;
}

/**
 * Busca todos os episódios de uma temporada específica na TMDb
 */
export async function buscarTemporadaTmdb(tvId, seasonNumber, forceRefresh = false) {
    const tmdbKey = getTmdbKey();
    if (!tmdbKey) {
        throw new Error('Chave da API TMDb não configurada.');
    }

    const cacheKey = `${tvId}_s${seasonNumber}`;
    if (!forceRefresh && seasonCache.has(cacheKey)) {
        return seasonCache.get(cacheKey);
    }

    const url = `https://api.themoviedb.org/3/tv/${tvId}/season/${seasonNumber}?api_key=${tmdbKey}&language=pt-BR`;
    const res = await fetch(url);
    if (!res.ok) {
        throw new Error(`Não foi possível carregar os episódios da Temporada ${seasonNumber}.`);
    }
    const data = await res.json();

    const episodes = (data.episodes || []).map(ep => ({
        episodeNumber: ep.episode_number,
        seasonNumber: ep.season_number,
        name: ep.name || `Episódio ${ep.episode_number}`,
        overview: (ep.overview || '').trim(),
        airDate: ep.air_date || '',
        runtime: ep.runtime || null,
        stillUrl: ep.still_path ? `https://image.tmdb.org/t/p/w300${ep.still_path}` : '',
        voteAverage: ep.vote_average ? ep.vote_average.toFixed(1) : ''
    }));

    const formatted = {
        seasonNumber: data.season_number ?? seasonNumber,
        name: data.name || `Temporada ${seasonNumber}`,
        overview: (data.overview || '').trim(),
        airDate: data.air_date || '',
        posterUrl: data.poster_path ? `https://image.tmdb.org/t/p/w300${data.poster_path}` : '',
        episodes
    };

    seasonCache.set(cacheKey, formatted);
    return formatted;
}
