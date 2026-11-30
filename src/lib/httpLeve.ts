import { createHash } from 'crypto';
import { NextResponse } from 'next/server';

/**
 * BLOCO 248 — HTTP LEVE: escudo contra o limite do plano FREE do Supabase.
 *
 * O painel do Supabase apitou: Egress 3.56/5 GB e Log Ingestion 0.90/1 GB.
 * Causa raiz: TELAS COM POLLING (caixa a cada 20 s, sino a cada 60 s etc.)
 * refazendo AS MESMAS queries PostgREST e rebaixando O MESMO payload em
 * loop — cada poll = N queries ao banco (cada uma vira LOG no Supabase)
 * + o JSON completo voltando pela rede (EGRESS). Uma tela aberta o dia
 * inteiro gastava gigabytes.
 *
 * Duas alavancas, aplicadas nas rotas de polling:
 *
 * 1) CACHE LEVE DE INSTÂNCIA (corta LOG INGESTION na raiz):
 *    dentro da janela TTL, o GET responde da memória da própria instância
 *    serverless SEM tocar o Supabase (0 queries, 0 logs). Escrito como
 *    Promise em globalThis (sobrevive entre invocações quentes da mesma
 *    instância; instância fria recomeça — inofensivo, só não pega cache).
 *    Qualquer POST/mutação na mesma rota chama invalidarCacheLeve() — o
 *    dado na tela continua honesto: mudou, a próxima leitura é fresca;
 *    não mudou, no máximo fica velho até o TTL (30–300 s, por rota).
 *
 * 2) ETag/304 (corta EGRESS do payload repetido):
 *    toda resposta GET leve sai com ETag (sha1 curto do corpo) e
 *    Cache-Control: private, no-cache. O browser revalida mandando
 *    If-None-Match; se nada mudou, respondemos 304 SEM CORPO — os
 *    quilobytes do JSON deixam de viajar a cada poll (o front não muda
 *    uma linha: o HTTP cache entrega o corpo que ele já tem).
 *
 *    (Por isso os fetches de polling NÃO podem usar cache:'no-store' —
 *    com no-store o browser nem guarda o corpo para reutilizar.)
 *
 * Segurança: a chave do cache SEMPRE inclui o id da sessão (sub) — nunca
 * há vazamento entre usuários; e os gates de perfil rodam ANTES do cache,
 * como já rodavam.
 */

export interface CorpoCacheLeve {
  corpo: string;        // JSON já serializado
  etag: string;         // W/"..." para If-None-Match
  expira: number;       // epoch ms
}

type G = typeof globalThis & { __dmCacheLeve?: Map<string, CorpoCacheLeve> };

function mapa(): Map<string, CorpoCacheLeve> {
  const g = globalThis as G;
  if (!g.__dmCacheLeve) g.__dmCacheLeve = new Map();
  return g.__dmCacheLeve;
}

/** Chave padronizada: prefixo da rota + sessão + variante (query). */
export function chaveCache(prefixo: string, sub: string, variante = ''): string {
  return `${prefixo}|${sub}|${variante}`;
}

/** Cache fresco para a chave (ou null). Já limpa o que venceu. */
export function lerCacheLeve(chave: string): CorpoCacheLeve | null {
  const hit = mapa().get(chave);
  if (!hit) return null;
  if (hit.expira < Date.now()) {
    mapa().delete(chave);
    return null;
  }
  return hit;
}

/** Invalida por chave exata ou por PREFIXO ('cx|' derruba todo o caixa). */
export function invalidarCacheLeve(prefixo: string): void {
  const m = mapa();
  for (const k of Array.from(m.keys())) {
    if (k.startsWith(prefixo)) m.delete(k);
  }
}

function etagDe(corpo: string): string {
  return `W/"${createHash('sha1').update(corpo).digest('base64url').slice(0, 20)}"`;
}

/** 200 com ETag ou 304 sem corpo, conforme o If-None-Match do chamador. */
function responderComEtag(req: Request, corpo: string, etag: string, status = 200): NextResponse {
  const inm = req.headers.get('if-none-match');
  const headers = new Headers({
    'content-type': 'application/json',
    'cache-control': 'private, no-cache',
    etag,
  });
  if (status === 200 && inm && inm === etag) {
    // 304: nada de corpo — é AQUI que o egress do polling morre.
    return new NextResponse(null, { status: 304, headers });
  }
  return new NextResponse(corpo, { status, headers });
}

/** Responde do cache (sem tocar o banco) + ETag/304. */
export function respostaDoCacheLeve(req: Request, hit: CorpoCacheLeve): NextResponse {
  return responderComEtag(req, hit.corpo, hit.etag);
}

/**
 * Caminho feliz do GET de polling:
 *   const hit = lerCacheLeve(chave);
 *   if (hit) return respostaDoCacheLeve(req, hit);
 *   ... (queries normais) ...
 *   return respostaLeve(req, chave, TTL_MS, payload);
 *
 * Serializa UMA vez, grava no cache da instância e responde com ETag.
 */
export function respostaLeve(
  req: Request,
  chave: string,
  ttlMs: number,
  payload: unknown,
  status = 200,
): NextResponse {
  const corpo = JSON.stringify(payload);
  const etag = etagDe(corpo);
  mapa().set(chave, { corpo, etag, expira: Date.now() + ttlMs });
  return responderComEtag(req, corpo, etag, status);
}
