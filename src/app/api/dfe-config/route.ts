import { NextRequest, NextResponse } from 'next/server';
import { devBridge, getServiceClient, isServerSupabaseConfigured } from '@/lib/serverSupabase';
import { isAdminSession } from '@/lib/session';
import { carregarConfigDfe, salvarConfigDfe, testeConexaoDfe } from '@/lib/dfe';

/**
 * BLOCO 261 — CONFIG DO CAMINHO B (SEFAZ DFe direto com o certificado A1).
 *
 * GET /api/dfe-config                        [ADMIN]
 *   Estado mascarado (NUNCA devolve .pfx nem senha): configurado?, CNPJ,
 *   ambiente, UF autor, último NSU consumido, última busca, vencimento do A1.
 *   Se o SQL 261 não rodou, responde 503 com o recado amigável.
 *
 * POST /api/dfe-config  { acao: 'SALVAR', cnpj, pfxBase64?, senha?, tpAmb?, cufAutor? }
 *   Salva (upsert linha 1). pfxBase64/senha opcionais na reedição (mantém os
 *   anteriores). Valida o .pfx de verdade antes de gravar (senha errada =
 *   erro claro na hora, não na SEFAZ). Retorna vencimento do certificado.
 *
 * POST /api/dfe-config  { acao: 'TESTAR' }
 *   Consulta REAL na SEFAZ (consNSU com o cursor atual) e devolve cStat/
 *   xMotivo — 137 "sem documentos" é SUCESSO (está em dia); 138 = tem notas.
 */

const BAD = (status: number, erro: string, extra: Record<string, unknown> = {}) =>
  NextResponse.json({ ok: false, erro, ...extra }, { status });

const erroSql261 = (e: unknown): NextResponse | null => {
  const msg = String((e as Error)?.message || e || '');
  if (/dfe_config|does not exist|schema cache|PGRST205|42P01/i.test(msg)) {
    return BAD(503, 'Banco desatualizado: rode sql/bloco261_dfe_notas_entrada.sql no Supabase (tabelas dfe_config/dfe_resumos/dfe_vinculos).');
  }
  return null;
};

export async function GET(request: NextRequest) {
  if (!isServerSupabaseConfigured()) {
    const bridged = await devBridge(request);
    if (bridged) return bridged;
    return BAD(503, 'Indisponivel no preview local.');
  }
  if (!isAdminSession(request)) return BAD(401, 'Sessao invalida.');
  try {
    const cfg = await carregarConfigDfe(getServiceClient());
    return NextResponse.json({
      ok: true,
      config: {
        configurado: Boolean(cfg?.pfx && cfg?.senha && cfg?.cnpj),
        cnpj: cfg?.cnpj || '',
        tpAmb: cfg?.tp_amb || 1,
        cufAutor: cfg?.cuf_autor || '43',
        ultNsu: Number(cfg?.ult_nsu || 0),
        ultimaSincro: cfg?.ultima_sincro || null,
        ativo: cfg?.ativo !== false,
        certSubject: cfg?.cert_subject || null,
        certValidade: cfg?.cert_validade || null,
        temCert: Boolean(cfg?.pfx),
      },
    });
  } catch (e) {
    const sql = erroSql261(e);
    if (sql) return sql;
    return BAD(500, `Erro lendo a config DFe: ${(e as Error).message.slice(0, 200)}`);
  }
}

export async function POST(request: NextRequest) {
  if (!isServerSupabaseConfigured()) {
    const bridged = await devBridge(request);
    if (bridged) return bridged;
    return BAD(503, 'Indisponivel no preview local.');
  }
  if (!isAdminSession(request)) return BAD(401, 'Sessao invalida.');

  let body: { acao?: string; cnpj?: string; pfxBase64?: string; senha?: string; tpAmb?: number; cufAutor?: string } = {};
  try {
    body = await request.json();
  } catch {
    return BAD(400, 'Corpo JSON invalido.');
  }
  const acao = String(body.acao || 'SALVAR').toUpperCase();

  try {
    if (acao === 'TESTAR') {
      const r = await testeConexaoDfe();
      return NextResponse.json({
        ok: r.ok,
        mensagem: r.ok
          ? `SEFAZ respondeu: cStat ${r.cStat} — ${r.xMotivo || 'ok'}. ${r.cStat === 138 ? 'Há documentos para baixar.' : 'Tudo em dia (nenhum documento novo).'}`
          : r.mensagem,
        cStat: r.cStat,
        xMotivo: r.xMotivo,
      }, { status: r.ok ? 200 : 502 });
    }
    if (acao === 'SALVAR') {
      const r = await salvarConfigDfe(getServiceClient(), body);
      if (!r.ok) return BAD(400, r.erro || 'Falha salvando.');
      return NextResponse.json({
        ok: true,
        mensagem: 'Certificado configurado — agora toque TESTAR para a SEFAZ validar o acesso.',
        certInfo: r.certInfo || null,
      });
    }
    return BAD(400, `Acao desconhecida: ${acao}`);
  } catch (e) {
    const sql = erroSql261(e);
    if (sql) return sql;
    return BAD(500, `Erro inesperado: ${(e as Error).message.slice(0, 200)}`);
  }
}
