import { NextRequest, NextResponse } from 'next/server';
import { getServiceClient, isServerSupabaseConfigured } from '@/lib/serverSupabase';
import { sessionFromRequest } from '@/lib/session';
import { executarSyncDfe } from '@/lib/dfe';

/**
 * BLOCO 261 — SYNC DAS NOTAS DE ENTRADA (SEFAZ DFe direto / Caminho B).
 *
 * GET /api/dfe-sync  (CRON — mesmo padrão de autorização do boletos-sync)
 *   a) header `Authorization: Bearer ${CRON_SECRET}` (Vercel Cron envia);
 *   b) header `x-vercel-cron: 1` (Vercel SEMPRE marca a invocação própria);
 *   c) ADMIN logado (botão "buscar agora").
 *   Rodada FORÇADA (ignora o throttle de 4 min — roda 1x/dia no cron).
 *
 * POST /api/dfe-sync  [ADMIN]  { force?: boolean }
 *   force=true (botão BUSCAR AGORA) ignora o throttle;
 *   force=false (chamada automática ao abrir a aba XML → Produtos) respeita
 *   o throttle de 4 min — o app fica "ligado" nas notas sem queimar SEFAZ.
 *
 * A rodada: consNSU → resumos para a fila → drenagem de até 12 XML completos
 * por chave → esteira do Bloco 95 (xml_importacoes/xml_itens origem
 * SEFAZ_DFE) → vinculação automática (EAN/histórico) → aviso de nota nova.
 * Idempotente: dedupe por chave de acesso (UNIQUE no banco).
 */

const BAD = (status: number, erro: string) =>
  NextResponse.json({ ok: false, erro }, { status });

export async function GET(req: NextRequest) {
  const auth = req.headers.get('authorization') || '';
  const secret = process.env.CRON_SECRET || '';
  const viaCronSecret = !!secret && auth === `Bearer ${secret}`;
  const viaCronHeader = req.headers.get('x-vercel-cron') === '1';
  const session = sessionFromRequest(req);
  const viaAdmin = session?.perfil === 'ADMIN';
  if (!viaCronSecret && !viaCronHeader && !viaAdmin) {
    return BAD(401, 'Nao autorizado (cron ou admin).');
  }
  try {
    const r = await executarSyncDfe({ force: true });
    return NextResponse.json(r, { status: r.ok ? 200 : 500 });
  } catch (e) {
    return BAD(500, `Erro no sync DFe: ${(e as Error).message.slice(0, 200)}`);
  }
}

export async function POST(req: NextRequest) {
  if (!isServerSupabaseConfigured()) {
    return BAD(503, 'Indisponivel no preview local.');
  }
  const session = sessionFromRequest(req);
  if (session?.perfil !== 'ADMIN') return BAD(401, 'Somente admin.');
  let force = true;
  try {
    const body = (await req.json()) as { force?: boolean };
    if (body && typeof body.force === 'boolean') force = body.force;
  } catch { /* corpo vazio = force (botão) */ }
  try {
    const r = await executarSyncDfe({ force });
    return NextResponse.json(r, { status: r.ok ? 200 : (r.motivo === 'MUITO_RECENTE' ? 200 : 500) });
  } catch (e) {
    const msg = String((e as Error)?.message || '');
    if (/dfe_config|does not exist|schema cache|PGRST205|42P01/i.test(msg)) {
      return BAD(503, 'Banco desatualizado: rode sql/bloco261_dfe_notas_entrada.sql no Supabase.');
    }
    return BAD(500, `Erro no sync DFe: ${msg.slice(0, 200)}`);
  }
}
