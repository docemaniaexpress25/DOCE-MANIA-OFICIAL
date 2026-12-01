import { createHash } from 'crypto';
import { NextResponse } from 'next/server';

/**
 * BLOCO 248 — HTTP LEVE: escudo contra o limite do plano FREE do Supabase.
 * BLOCO 249 — FIM DO 304 (o 304 quebrava o fetch do navegador — causa real
 * dos erros "quase toda hora" nas telas a partir do 248).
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
 *    corpo+expira em globalThis (sobrevive entre invocações quentes da
 *    mesma instância; instância fria recomeça — inofensivo, só não pega
 *    cache). Qualquer POST/mutação na mesma rota chama invalidarCacheLeve()
 *    — o dado na tela continua honesto: mudou, a próxima leitura é fresca;
 *    não mudou, no máximo fica velho até o TTL (30–300 s, por rota).
 *
 * 2) CACHE NO NAVEGADOR (Cache-Control: private, max-age) — BLOCO 249:
 *    o 248 usava ETag/304 — o 304 chega ao fetch() com res.ok = false e
 *    corpo VAZIO, então todo "if (!res.ok) erro" / "res.json()" das telas
 *    explode em erro a cada poll sem mudança ("Não foi possível carregar o
 *    caixa", "Erro 304 no servidor", "Falha ao calcular", sino parado).
 *    O 304 só é transparente para o JS com XHR — com fetch() não existe
 *    forma de ler o corpo em cache na resposta 304. A forma CORRETA é
 *    max-age: dentro da janela o browser NEM ENVIA a request (0 request,
 *    0 egress, 0 log — melhor que o 304) e serve o corpo do cache com
 *    status 200; fora da janela a request chega e recebe 200 SEMPRE.
 *    Vary: Authorization garante que a troca de usuário no mesmo browser
 *    nunca sirva cache do anterior.
 *    Recarregar depois de POST/botão manual usa fetch(..., {cache:'reload'})
 *    — o dado mutado chega fresco na hora, sem esperar o max-age.
 *
 * Segurança: a chave do cache SEMPRE inclui o id da sessão (sub) — nunca
 * há vazamento entre usuários; e os gates de perfil rodam ANTES do cache,
 * como já rodavam.
 */

export interface CorpoCacheLeve {
  corpo: string;        // JSON já serializado
  etag: string;         // sha1 curto do corpo (identificação interna da versão)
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

/**
 * BLOCO 249: 200 SEMPRE com Cache-Control: private, max-age + Vary.
 * max-age é a janela de frescura no navegador — nunca maior que o TTL da
 * instância (aí o dado velho do browser sairia mais velho que o do servidor)
 * e teto de 120 s (telas de dinheiro não podem ficar 5 min no passado).
 */
function responder200Leve(corpo: string, ttlMs: number, status = 200): NextResponse {
  const maxAgeSeg = Math.max(5, Math.min(Math.round(ttlMs / 1000), 120));
  return new NextResponse(corpo, {
    status,
    headers: new Headers({
      'content-type': 'application/json',
      'cache-control': `private, max-age=${maxAgeSeg}`,
      vary: 'Authorization',
    }),
  });
}

/** Responde do cache (sem tocar o banco) com a MESMA janela de frescura. */
export function respostaDoCacheLeve(_req: Request, hit: CorpoCacheLeve): NextResponse {
  // A janela no navegador acompanha o que sobrou do TTL da instância —
  // assim o browser nunca segura um corpo mais velho que a própria memória.
  const restanteMs = Math.max(hit.expira - Date.now(), 5_000);
  return responder200Leve(hit.corpo, restanteMs);
}

/**
 * Caminho feliz do GET de polling:
 *   const hit = lerCacheLeve(chave);
 *   if (hit) return respostaDoCacheLeve(req, hit);
 *   ... (queries normais) ...
 *   return respostaLeve(req, chave, TTL_MS, payload);
 *
 * Serializa UMA vez, grava no cache da instância e responde 200 sempre.
 */
export function respostaLeve(
  req: Request,
  chave: string,
  ttlMs: number,
  payload: unknown,
  status = 200,
): NextResponse {
  void req; // mantido na assinatura para não mudar as 7 rotas que já chamam
  const corpo = JSON.stringify(payload);
  const etag = etagDe(corpo);
  mapa().set(chave, { corpo, etag, expira: Date.now() + ttlMs });
  return responder200Leve(corpo, ttlMs, status);
}
