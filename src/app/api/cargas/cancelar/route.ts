import { NextRequest, NextResponse } from 'next/server';
import { getServiceClient, isServerSupabaseConfigured, devBridge } from '@/lib/serverSupabase';
import { sessionFromRequest } from '@/lib/session';
// BLOCO 283: cancelar/recusar carga pendente devolve ao estoque central o que
// foi debitado no envio (casa_baixada + casa_delta) — regra do dono: "se acaso
// for devolvido da van retorna ao estoque central".
import { lerPendenciaCarga, cancelarPendenciaCarga } from '@/lib/cargaPendente';

/**
 * POST /api/cargas/cancelar  { pendenciaId }
 *
 * BLOCO 283 — CANCELAMENTO/RECUSA da carga pendente:
 *  - ADMIN cancela qualquer pendência.
 *  - VENDEDOR recusa a PRÓPRIA pendência (botão RECUSAR CARGA).
 *
 * A carga nova já descontou o ESTOQUE CENTRAL no ENVIO (casa_baixada=true +
 * casa_delta com o rastro por produto): cancelar/recusar DEVOLVE exatamente o
 * que foi debitado, kardex origem CARGA. Pendências legadas (sem rastro) são
 * apenas marcadas CANCELADA (elas nunca descontaram — o desconto delas era no
 * aceite).
 */
export async function POST(req: NextRequest) {
  if (!isServerSupabaseConfigured()) {
    const bridged = await devBridge(req);
    if (bridged) return bridged;
    return NextResponse.json({ ok: false, erro: 'Servidor nao configurado.' }, { status: 503 });
  }

  const session = sessionFromRequest(req);
  if (!session) {
    return NextResponse.json({ ok: false, erro: 'Sessao expirada. Entre novamente.' }, { status: 401 });
  }

  const body = await req.json().catch(() => ({}));
  const pendenciaId = String(body.pendenciaId || '');
  if (!pendenciaId) {
    return NextResponse.json({ ok: false, erro: 'Carga nao informada.' }, { status: 400 });
  }

  try {
    const supabase = getServiceClient();
    const pend = await lerPendenciaCarga(supabase, pendenciaId);

    if (!pend) {
      return NextResponse.json({ ok: false, erro: 'Carga pendente nao encontrada (ja aceita ou cancelada?). Atualize a tela.' }, { status: 404 });
    }
    if (pend.status !== 'PENDENTE') {
      return NextResponse.json({ ok: false, erro: 'Esta carga nao esta mais pendente. Atualize a tela.' }, { status: 409 });
    }
    // ADMIN cancela qualquer; VENDEDOR recusa somente a PROPRIA carga
    if (session.perfil !== 'ADMIN' && pend.vendedor_id !== session.sub) {
      return NextResponse.json({ ok: false, erro: 'Esta carga pertence a outro vendedor.' }, { status: 403 });
    }

    const referencia = session.perfil === 'ADMIN'
      ? 'carga pendente cancelada pelo admin'
      : 'carga pendente recusada pelo vendedor';
    const { devolvido } = await cancelarPendenciaCarga(supabase, pend, referencia);

    return NextResponse.json({
      ok: true,
      devolvido,
      mensagem: devolvido > 0
        ? `Carga cancelada — ${devolvido} un. devolvida(s) ao estoque central.`
        : 'Carga cancelada.',
    });
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : String(e);
    console.error('[api/cargas/cancelar] erro:', msg);
    return NextResponse.json({ ok: false, erro: 'Erro ao cancelar a carga. Tente novamente.', detalhe: msg }, { status: 500 });
  }
}
