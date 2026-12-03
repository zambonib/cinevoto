// ============================================================
//  plex-webhook/server.js — Receptor de Webhooks Plex Pass -> CineVoto
//  Roda na OCI atrás do Nginx (/cinevoto/api/plex-webhook)
//  Isolado por token exclusivo de usuário CineVoto + conta Plex
// ============================================================

const fs = require('fs');
const path = require('path');
const express = require('express');
const multer = require('multer');
const admin = require('firebase-admin');

const PORT = Number(process.env.PORT || 3095);
const HOST = process.env.HOST || '127.0.0.1';
const SERVICE_ACCOUNT_PATH = process.env.FIREBASE_SERVICE_ACCOUNT_PATH
    || path.join(__dirname, 'serviceAccountKey.json');

const app = express();
const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 10 * 1024 * 1024 } // 10MB (Plex pode anexar thumb)
});

app.use(express.json({ limit: '2mb' }));
app.use(express.urlencoded({ extended: true, limit: '2mb' }));

// ============================================================
// INICIALIZAÇÃO DO FIREBASE ADMIN SDK
// ============================================================
let db = null;
let firebaseReady = false;

function initFirebase() {
    if (!fs.existsSync(SERVICE_ACCOUNT_PATH)) {
        console.warn(`[CineVoto Plex] Aguardando chave de serviço em: ${SERVICE_ACCOUNT_PATH}`);
        return;
    }
    try {
        const serviceAccount = JSON.parse(fs.readFileSync(SERVICE_ACCOUNT_PATH, 'utf8'));
        admin.initializeApp({
            credential: admin.credential.cert(serviceAccount)
        });
        db = admin.firestore();
        firebaseReady = true;
        console.log('[CineVoto Plex] Firebase Admin SDK inicializado com sucesso!');
    } catch (err) {
        console.error('[CineVoto Plex] Erro ao inicializar Firebase Admin SDK:', err.message);
    }
}

initFirebase();

// ============================================================
// UTILITÁRIOS (TMDb + Normalização)
// ============================================================

/** Decodifica chave ofuscada XOR + Base64 (mesma lógica do movie-api.js) */
function decodeObfuscatedKey(val) {
    if (!val || typeof val !== 'string') return '';
    const clean = val.trim();
    if (/^[a-f0-9]{8}$|^[a-f0-9]{32}$/i.test(clean)) return clean;
    try {
        const bin = Buffer.from(clean, 'base64').toString('binary');
        return bin.split('').map((c, i) => String.fromCharCode(c.charCodeAt(0) ^ (42 + (i % 7)))).join('').trim();
    } catch {
        return clean;
    }
}

/** Obtém a chave da API TMDb (env ou web/firebase-config.js no servidor) */
function getTmdbKey() {
    if (process.env.TMDB_API_KEY) {
        return decodeObfuscatedKey(process.env.TMDB_API_KEY);
    }
    try {
        const cfgPath = path.join(__dirname, '..', 'web', 'firebase-config.js');
        if (fs.existsSync(cfgPath)) {
            const txt = fs.readFileSync(cfgPath, 'utf8');
            const m = txt.match(/tmdbConfig\s*=\s*\{[\s\S]*?apiKey\s*:\s*['"]([^'"]+)['"]/);
            if (m && m[1]) {
                return decodeObfuscatedKey(m[1]);
            }
        }
    } catch (err) {
        console.warn('[CineVoto Plex] Não foi possível ler tmdbConfig de firebase-config.js:', err.message);
    }
    return '';
}

/** Mesma normalização de títulos usada no CineVoto web/app.js */
function normalizarTitulo(str) {
    if (!str) return '';
    return String(str)
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .trim()
        .replace(/\s+/g, ' ');
}

/** Busca série no TMDb pelo nome para obter tvId, nome oficial pt-BR e pôster */
async function buscarSerieTmdbPorNome(nomeSerie) {
    const tmdbKey = getTmdbKey();
    if (!tmdbKey || !nomeSerie) return null;
    try {
        const url = `https://api.themoviedb.org/3/search/tv?api_key=${tmdbKey}&query=${encodeURIComponent(nomeSerie.trim())}&language=pt-BR&include_adult=false`;
        const res = await fetch(url);
        if (!res.ok) return null;
        const data = await res.json();
        const match = (data.results || [])[0];
        if (!match) return null;
        return {
            tvId: Number(match.id),
            nome: match.name || match.original_name || nomeSerie,
            posterUrl: match.poster_path ? `https://image.tmdb.org/t/p/w500${match.poster_path}` : ''
        };
    } catch (err) {
        console.warn('[CineVoto Plex] Erro ao consultar TMDb:', err.message);
        return null;
    }
}

// ============================================================
// ROTAS HTTP
// ============================================================

app.get('/api/health', (req, res) => {
    res.json({
        ok: true,
        service: 'cinevoto-plex-webhook',
        firebaseReady,
        tmdbConfigured: Boolean(getTmdbKey()),
        timestamp: new Date().toISOString()
    });
});

app.get('/api/plex-webhook', async (req, res) => {
    const token = String(req.query.token || '').trim();
    if (!token || !firebaseReady || !db) {
        return res.status(200).json({
            ok: true,
            service: 'cinevoto-plex-webhook',
            message: 'Endpoint ativo! Cole esta URL no Plex Web (Configurações → Webhooks).'
        });
    }
    try {
        const userSnap = await db.collection('usuarios')
            .where('plexWebhookToken', '==', token)
            .limit(1)
            .get();
        if (userSnap.empty) {
            return res.status(404).json({ ok: false, message: 'Token não encontrado. Gere uma URL válida no CineVoto.' });
        }
        const u = userSnap.docs[0].data() || {};
        return res.status(200).json({
            ok: true,
            conectado: true,
            usuarioCineVoto: u.nome || u.email || 'Autenticado',
            filtroUsuarioPlex: u.plexAccountTitle || '(todos os usuários do servidor)',
            ultimoEvento: u.plexUltimoEvento || null,
            instrucao: 'Webhook pronto! No Plex, assista a um filme/episódio até 90%+ para disparar o evento media.scrobble.'
        });
    } catch (err) {
        return res.status(500).json({ ok: false, error: err.message });
    }
});

app.post('/api/plex-webhook', upload.any(), async (req, res) => {
    try {
        if (!firebaseReady || !db) {
            return res.status(503).json({
                ok: false,
                error: 'Serviço aguardando arquivo serviceAccountKey.json do Firebase.'
            });
        }

        // 1. Valida token secreto exclusivo do usuário CineVoto
        const token = String(req.query.token || '').trim();
        if (!token || token.length < 16) {
            return res.status(401).json({ ok: false, error: 'Token de webhook ausente ou inválido.' });
        }

        const userSnap = await db.collection('usuarios')
            .where('plexWebhookToken', '==', token)
            .limit(1)
            .get();

        if (userSnap.empty) {
            return res.status(403).json({ ok: false, error: 'Token não reconhecido.' });
        }

        const userDoc = userSnap.docs[0];
        const userRef = userDoc.ref;
        const userData = userDoc.data() || {};

        // 2. Extrai o JSON enviado pelo Plex (multipart/form-data campo 'payload' ou JSON direto)
        let payload = null;
        if (req.body && typeof req.body.payload === 'string') {
            payload = JSON.parse(req.body.payload);
        } else if (req.body && typeof req.body === 'object' && req.body.event) {
            payload = req.body;
        }

        // Quando o Plex Web valida/salva a URL do webhook, ele pode enviar um POST vazio de verificação
        if (!payload || !payload.event) {
            console.log(`[CineVoto Plex] POST de verificação recebido (User-Agent: ${req.headers['user-agent'] || 'N/A'}) para ${userData.email || userDoc.id}`);
            return res.status(200).json({ ok: true, verified: true });
        }

        console.log(`[CineVoto Plex] Evento recebido: ${payload.event} | Conta Plex: "${payload.Account?.title || ''}" | Tipo: ${payload.Metadata?.type || ''} | Título: "${payload.Metadata?.grandparentTitle || payload.Metadata?.title || ''}"`);

        // 3. Processa apenas media.scrobble (assistiu >= 90% ou marcou como visto)
        if (payload.event !== 'media.scrobble') {
            return res.status(200).json({ ok: true, ignored: true, reason: `event:${payload.event}` });
        }

        // 4. Isolamento por usuário do Plex (evita que outros perfis do Plex Home alterem esta conta)
        const plexUserRecebido = String(payload.Account?.title || '').trim();
        const plexUserConfigurado = String(userData.plexAccountTitle || '').trim();

        if (plexUserConfigurado && plexUserRecebido.toLowerCase() !== plexUserConfigurado.toLowerCase()) {
            console.log(`[CineVoto Plex] Ignorado: usuário Plex "${plexUserRecebido}" != configurado "${plexUserConfigurado}"`);
            return res.status(200).json({ ok: true, ignored: true, reason: 'different_plex_user' });
        }

        const meta = payload.Metadata || {};
        const mediaType = meta.type;
        const agoraIso = new Date().toISOString();

        // 5A. FILME ASSISTIDO
        if (mediaType === 'movie') {
            const tituloFilme = String(meta.title || '').trim();
            if (!tituloFilme) {
                return res.status(200).json({ ok: true, ignored: true, reason: 'empty_movie_title' });
            }

            const tituloNorm = normalizarTitulo(tituloFilme);
            const assistidosAtuais = Array.isArray(userData.filmesAssistidos) ? userData.filmesAssistidos : [];
            const jaExiste = assistidosAtuais.some(f => (f.tituloNorm || normalizarTitulo(f.titulo)) === tituloNorm);

            const updates = {
                plexUltimoEvento: {
                    tipo: 'movie',
                    titulo: tituloFilme,
                    detalhe: jaExiste ? 'Já estava na lista de assistidos' : 'Adicionado aos Filmes Assistidos',
                    plexUser: plexUserRecebido,
                    data: agoraIso
                }
            };

            if (!jaExiste) {
                updates.filmesAssistidos = admin.firestore.FieldValue.arrayUnion({
                    titulo: tituloFilme,
                    tituloNorm,
                    data: agoraIso,
                    origem: 'plex'
                });
            }

            await userRef.update(updates);
            console.log(`[CineVoto Plex] Filme sincronizado para ${userData.email || userDoc.id}: "${tituloFilme}" (novo=${!jaExiste})`);
            return res.status(200).json({ ok: true, type: 'movie', title: tituloFilme, added: !jaExiste });
        }

        // 5B. EPISÓDIO DE SÉRIE ASSISTIDO
        if (mediaType === 'episode') {
            const nomeSerie = String(meta.grandparentTitle || '').trim();
            const temporada = Number(meta.parentIndex) || 1;
            const episodio = Number(meta.index) || 1;

            if (!nomeSerie) {
                return res.status(200).json({ ok: true, ignored: true, reason: 'empty_series_title' });
            }

            const seriesAtuais = Array.isArray(userData.seriesTv) ? [...userData.seriesTv] : [];
            const nomeNorm = normalizarTitulo(nomeSerie);

            let idxExistente = seriesAtuais.findIndex(s => normalizarTitulo(s.nome) === nomeNorm);
            let tmdbInfo = null;

            if (idxExistente === -1) {
                tmdbInfo = await buscarSerieTmdbPorNome(nomeSerie);
                if (tmdbInfo) {
                    idxExistente = seriesAtuais.findIndex(s => Number(s.tvId) === Number(tmdbInfo.tvId));
                }
            }

            let novaLista = [];
            let nomeFinal = nomeSerie;

            if (idxExistente >= 0) {
                const atual = seriesAtuais[idxExistente];
                nomeFinal = atual.nome || nomeSerie;
                const atualizada = {
                    ...atual,
                    temporadaAtual: temporada,
                    episodioAtual: episodio,
                    atualizadoEm: agoraIso,
                    origem: 'plex'
                };
                seriesAtuais.splice(idxExistente, 1);
                novaLista = [atualizada, ...seriesAtuais];
            } else if (tmdbInfo) {
                nomeFinal = tmdbInfo.nome;
                const novaSerie = {
                    tvId: tmdbInfo.tvId,
                    nome: tmdbInfo.nome,
                    posterUrl: tmdbInfo.posterUrl,
                    temporadaAtual: temporada,
                    episodioAtual: episodio,
                    atualizadoEm: agoraIso,
                    origem: 'plex'
                };
                novaLista = [novaSerie, ...seriesAtuais];
            } else {
                console.warn(`[CineVoto Plex] Série "${nomeSerie}" não encontrada no TMDb.`);
                return res.status(200).json({ ok: true, ignored: true, reason: 'series_not_found_tmdb' });
            }

            const epCode = `T${String(temporada).padStart(2, '0')}E${String(episodio).padStart(2, '0')}`;
            await userRef.update({
                seriesTv: novaLista,
                plexUltimoEvento: {
                    tipo: 'episode',
                    titulo: nomeFinal,
                    detalhe: `${epCode}${meta.title ? ` — ${meta.title}` : ''}`,
                    plexUser: plexUserRecebido,
                    data: agoraIso
                }
            });

            console.log(`[CineVoto Plex] Série sincronizada para ${userData.email || userDoc.id}: "${nomeFinal}" ${epCode}`);
            return res.status(200).json({ ok: true, type: 'episode', series: nomeFinal, season: temporada, episode: episodio });
        }

        return res.status(200).json({ ok: true, ignored: true, reason: `unsupported_type:${mediaType}` });
    } catch (err) {
        console.error('[CineVoto Plex] Erro ao processar webhook:', err);
        return res.status(500).json({ ok: false, error: 'Erro interno ao processar webhook do Plex.' });
    }
});

app.listen(PORT, HOST, () => {
    console.log(`[CineVoto Plex] Servidor webhook rodando em http://${HOST}:${PORT}`);
});
